import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { McpService } from "../src/main/mcp-service";
import { candidateIdFor } from "../src/main/mcp-server";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { redactHighlightsPending } from "../src/shared/mcp-tools";
import { planMcpCall } from "../src/shared/mcp-policy";
import { HIGHLIGHTS_AWAITING_FILE, parseAwaiting } from "../src/shared/highlights-awaiting";
import { flushDurableWrites, setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import {
  defaultHighlights,
  highlightsBrainFor,
  highlightsFromPatch,
  type HighlightsAgentStep,
  type HighlightsPatch,
  type HighlightsSettings,
} from "../src/shared/highlights";
import {
  isAgentProposal,
  MAX_PROPOSED_PICKS,
  MAX_TITLE_OPTIONS,
  parseProposal,
  TITLE_LINE_MAX,
  parseSelectionReply,
  parseTitlingReply,
  validateSelectionPicks,
  validateTitlingLines,
  type SelectionPickInput,
  type SelectionProposal,
} from "../src/shared/highlights-proposal";
import type { ShortlistCandidate } from "../src/shared/highlights-shortlist";
import type { HighlightsConnection, HighlightsConnections } from "../src/main/highlights/connections";
import { parkStep, readAwaiting, unparkStep } from "../src/main/highlights/awaiting";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import { Runtime } from "../src/main/runtime";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

/**
 * P2-11 (#539): Highlights agent mode. Every test here drives the real
 * `HighlightsService` through the real MCP route, so a call covers the
 * planner, the state check before the dialog, the state check at dispatch,
 * the service's own gate, the shared validator, and the files the run keeps.
 * The one thing standing in for the app is the settings save, which merges a
 * patch the way the settings store does and then tells the service what
 * changed, the way `Runtime.updateSettings` does.
 */

const servers: OverlayServer[] = [];
const runtimes: Runtime[] = [];
const dirs: string[] = [];
const RUN = "run-1";
const TOKEN_LABEL = "Cursor";
const ENDPOINT = "https://example.test/v1/chat/completions";
/** A recording path with a folder worth stealing, for the no-path fixtures. */
const SOURCE_PATH = "/Users/alice/Recordings/Secret Folder/stream.mp4";

afterEach(async () => {
  // Runtime.stop() flushes its durable writes and its log, so it goes first; the folders cannot go while either is still writing.
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.stop()));
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  // The token store's last-used write is fire-and-forget; drain it before the folders go, as the other MCP suites do.
  await flushDurableWrites();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

/** Candidate `index`: from 10 + 100·index seconds, thirty seconds long. */
function candidate(index: number): ShortlistCandidate {
  const startSec = 10 + index * 100;
  return { startSec, endSec: startSec + 30, score: 0.5, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] };
}

function shortlist(count = 3): ShortlistCandidate[] {
  return Array.from({ length: count }, (_, index) => candidate(index));
}

function connection(over: Partial<HighlightsConnection> = {}): HighlightsConnection {
  return { id: "meta", label: "meta", model: "profile-model", endpoint: ENDPOINT, apiKey: "fake-key-for-tests-0000", hasKey: true, ...over };
}

interface ModelCall {
  url: string;
  apiKey: string;
  body: Record<string, unknown>;
}

interface Harness {
  configDir: string;
  runDir: string;
  service: HighlightsService;
  desk: McpReadDesk;
  /** The settings save as the app runs it: merge the patch, then tell the service what changed. */
  save(patch: HighlightsPatch): Promise<void>;
  /** A settings file edited outside the app: the service reads the change, and the save hook never runs. */
  handEdit(patch: HighlightsPatch): void;
  settings(): HighlightsSettings;
  /** Every model call the service made. */
  calls: ModelCall[];
  setReply(text: string): void;
  tick(ms: number): void;
  /** The candidate id of candidate `index` in this run. */
  id(index: number): string;
  writeShortlist(candidates: unknown[]): void;
  setReviewState(state: "draft" | "in-review" | "approved" | "rendered"): void;
}

/** A finished run on disk: a manifest with a success report, and a transcript. */
function writeRun(runDir: string): void {
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify({
    version: 1,
    runId: RUN,
    sourcePath: SOURCE_PATH,
    sourceStartMs: 0,
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "shortlist",
    steps: { ...emptySteps(), shortlist: { status: "done" } },
    heartbeat: 2_000,
    // #938: keep this suite on the script (candidate) door. An LLM-first run
    // would read the transcript itself and have no candidate list at all.
    scriptFallback: true,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
  }));
  fs.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({ segments: [{ start: 12, end: 30, text: "that joke landed", words: [] }] }));
}

function harness(options: { settings?: Partial<HighlightsSettings>; connections?: HighlightsConnection[]; reply?: string } = {}): Harness {
  const configDir = tempDir("cleric-highlights-agent-");
  dirs.push(configDir);
  const runDir = path.join(configDir, "highlights", "runs", RUN);
  writeRun(runDir);

  let settings: HighlightsSettings = { ...defaultHighlights(), ...options.settings };
  const connections: HighlightsConnection[] = options.connections === undefined ? [connection()] : options.connections;
  const ask: HighlightsConnections = {
    list: () => connections.map(({ id, label, model, apiKey }) => ({ id, label, model, hasKey: apiKey.trim() !== "" })),
    resolve: (id) => {
      const wanted = id.trim();
      return (wanted ? connections.find((item) => item.id === wanted) : undefined) ?? connections[0] ?? null;
    },
  };
  const calls: ModelCall[] = [];
  let reply = options.reply ?? JSON.stringify({ picks: [{ candidateIndex: 0, startSec: 10, endSec: 40, reason: "the opening joke" }] });
  let clock = 5_000;

  const service = new HighlightsService({
    configDir,
    settings: () => settings,
    connections: ask,
    fetchCompletion: async (input) => {
      calls.push({ url: input.url, apiKey: input.apiKey, body: input.body });
      return { status: 200, json: { choices: [{ message: { content: reply } }] }, timedOut: false };
    },
    now: () => clock,
  });

  const writeShortlist = (rows: unknown[]): void => {
    fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ candidates: rows }));
  };
  writeShortlist(shortlist());

  const desk: McpReadDesk = {
    status: async () => ({}),
    liveValues: async () => ({}),
    events: async () => [],
    chat: async () => [],
    layouts: async () => ({}),
    actions: async () => ({ rules: [] }),
    redeems: async () => [],
    soundTimers: async () => [],
    tts: async () => ({ mode: "builtin", paused: false, queueLength: 0 }),
    bot: async () => ({ commands: [], timers: [] }),
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
    messageTarget: async () => "",
    highlightsSettings: () => ({ ...settings }),
    highlightsRuns: () => service.listRuns(),
    highlightsRun: (runId) => service.getRun(runId),
    highlightsSources: () => service.listSources(),
    highlightsCandidateList: (runId) => service.candidateList(runId),
    highlightsCandidates: (runId) => service.candidates(runId),
    highlightsSelection: (runId) => service.readSelection(runId),
    highlightsProposal: (runId) => service.readProposal(runId),
    highlightsReview: (runId) => service.getReview(runId),
    highlightsModelTarget: (feature) => service.describeModel(feature),
    highlightsBrains: () => service.brains(),
    highlightsAwaiting: (runId) => service.awaiting(runId) ?? null,
    highlightsPending: () => service.pending(),
    saveHighlightsSelection: (runId, picks) => service.saveSelection(runId, picks),
    proposeHighlightsSelection: (runId) => service.proposeSelection(runId),
    draftHighlightsTitles: (runId) => service.draftTitles(runId),
    submitHighlightsProposal: (runId, step, content, label) => service.submitProposal(runId, step, content, { kind: "agent", label }),
    reviseHighlightsProposal: (runId, step, content, label) => service.reviseProposal(runId, step, content, { kind: "agent", label }),
  };

  return {
    configDir,
    runDir,
    service,
    desk,
    save: async (patch) => {
      const before = settings;
      settings = highlightsFromPatch(settings, patch);
      await service.brainsChanged(before, settings);
    },
    handEdit: (patch) => {
      settings = highlightsFromPatch(settings, patch);
    },
    settings: () => settings,
    calls,
    setReply: (text) => {
      reply = text;
    },
    tick: (ms) => {
      clock += ms;
    },
    id: (index) => candidateIdFor(RUN, candidate(index)),
    writeShortlist,
    setReviewState: (state) => {
      fs.writeFileSync(path.join(runDir, "review.json"), JSON.stringify({ version: 1, state, reelTitleLine: "", vodTitleLine: "", updatedAt: 1 }));
    },
  };
}

function mcpHeaders(token: string): Record<string, string> {
  return { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` };
}

function parseMcpBody(body: string): unknown {
  const trimmed = body.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown;
  const data = trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
  return data ? JSON.parse(data) as unknown : {};
}

function toolText(body: unknown): string {
  const result = body as { result?: { content?: { text?: string }[] } };
  return result.result?.content?.[0]?.text ?? JSON.stringify(body);
}

async function raw(port: number, token: string, method: string, params: unknown = {}): Promise<{ status: number; body: unknown }> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method: "POST", path: "/mcp", headers: mcpHeaders(token) }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: parseMcpBody(Buffer.concat(chunks).toString("utf8")) }));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function call(port: number, token: string, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const response = await raw(port, token, "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  return toolText(response.body);
}

async function readResource(port: number, token: string, uri: string): Promise<unknown> {
  const response = await raw(port, token, "resources/read", { uri });
  expect(response.status).toBe(200);
  const contents = (response.body as { result?: { contents?: { text?: string }[] } }).result?.contents ?? [];
  const text = contents[0]?.text;
  return text ? (JSON.parse(text) as unknown) : null;
}

interface Started {
  port: number;
  token: string;
  audit: McpAudit;
}

async function start(desk: McpReadDesk, confirm: McpConfirmer = async () => "allow", label = TOKEN_LABEL): Promise<Started> {
  const dir = tempDir("cleric-mcp-highlights-agent-");
  dirs.push(dir);
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create(label);
  const id = store.state().tokens[0]?.id ?? "";
  await store.setGrants(id, { highlights: true });
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({ desk, tokens: () => store.records(), log, version: "0.38.0", confirm, audit }));
  const port = await server.start(0);
  return { port, token: created.secret, audit };
}

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8") as string) as unknown;
}

function parkFile(h: Harness): string {
  return path.join(h.runDir, HIGHLIGHTS_AWAITING_FILE);
}

function parkedSteps(h: Harness): Partial<Record<HighlightsAgentStep, number>> {
  return parseAwaiting(readJson(parkFile(h)))?.steps ?? {};
}

/** Both steps set to the agent. */
function agentSettings(): Partial<HighlightsSettings> {
  return { selectionBrain: "agent", titlingBrain: "agent" };
}

function titlingArgs(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { runId: RUN, step: "titling", titles: ["The run"], reelThumbnailLines: ["Best moments"], vodThumbnailLines: ["The whole story"], ...over };
}

function submitSelection(h: Harness, ...indexes: number[]): Record<string, unknown> {
  return { runId: RUN, step: "selection", candidateIds: indexes.map((index) => h.id(index)) };
}

/** The picks the run holds, as plain start/end pairs. */
function landedPicks(h: Harness): { startSec: number; endSec: number }[] {
  return (readJson(path.join(h.runDir, "selection.json")) as { picks: { startSec: number; endSec: number }[] }).picks;
}

describe("the shared proposal validator", () => {
  it("is one function for both doors: the model door keeps what passed, and the same call names every pick it refused", () => {
    const candidates = shortlist(3);
    // One row per fault the validator knows, around two good rows.
    const rows = [
      { candidateIndex: 0, startSec: 10, endSec: 40, reason: "good" },
      { candidateIndex: 9, startSec: 10, endSec: 40 },
      { candidateIndex: 1, startSec: 500, endSec: 520 },
      { candidateIndex: 1, startSec: 110, endSec: 112 },
      { candidateIndex: 1, startSec: 110, endSec: 250 },
      { candidateIndex: 1, startSec: 112, endSec: 140, reason: "second good" },
      { candidateIndex: 1, startSec: 112, endSec: 140 },
    ];
    const inputs: SelectionPickInput[] = rows.map((row) => ({ ...row, reason: row.reason ?? "" }));
    const throughModel = parseSelectionReply(JSON.stringify({ picks: rows }), candidates);
    const throughValidator = validateSelectionPicks(inputs, candidates);
    expect(throughModel).toEqual(throughValidator.picks);
    expect(throughValidator.picks.map((pick) => [pick.startSec, pick.endSec])).toEqual([[10, 40], [112, 140]]);
    expect(throughValidator.issues).toEqual([
      { at: 1, fault: "unknown-candidate" },
      { at: 2, fault: "range" },
      { at: 3, fault: "length" },
      // Past the candidate's window plus the pad, so the range rule refuses it before the length rule is reached.
      { at: 4, fault: "range" },
      { at: 6, fault: "duplicate-candidate" },
    ]);
  });

  it("keeps only the first ten valid picks on either door and names the rest", () => {
    const candidates = shortlist(12);
    const rows = candidates.map((item, index) => ({ candidateIndex: index, startSec: item.startSec, endSec: item.endSec, reason: "" }));
    const checked = validateSelectionPicks(rows, candidates);
    expect(checked.picks).toHaveLength(MAX_PROPOSED_PICKS);
    expect(checked.issues.map((issue) => issue.fault)).toEqual(["too-many-picks", "too-many-picks"]);
    expect(parseSelectionReply(JSON.stringify({ picks: rows }), candidates)).toHaveLength(MAX_PROPOSED_PICKS);
  });

  it("caps a long title and drops a repeat on either door, and refuses a submission with no title", () => {
    const long = "x".repeat(300);
    const lists = { titles: [long, "The run", "The run", "Second"], reelThumbnailLines: ["The run", "Best moments"], vodThumbnailLines: [] };
    const throughModel = parseTitlingReply(JSON.stringify(lists));
    const throughValidator = validateTitlingLines(lists);
    expect(throughModel).toEqual(throughValidator);
    expect(throughValidator?.titles).toEqual([long.slice(0, TITLE_LINE_MAX), "The run", "Second"]);
    // A thumbnail line that repeats a title is dropped, so the no-repeat rule is not left to the prompt.
    expect(throughValidator?.reelThumbnailLines).toEqual(["Best moments"]);
    expect(validateTitlingLines({ titles: [" ", ""], reelThumbnailLines: [], vodThumbnailLines: [] })).toBeNull();
  });
});

describe("the park lifecycle", () => {
  it("parks an agent-brain step: nothing is called, nothing lands, and the run and review views show the wait", async () => {
    const h = harness({ settings: { selectionBrain: "agent" } });
    expect(await h.service.proposeSelection(RUN)).toEqual({ parked: { step: "selection", since: 5_000 } });
    expect(parkedSteps(h)).toEqual({ selection: 5_000 });
    expect(h.calls).toHaveLength(0);
    expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);
    expect(fs.existsSync(path.join(h.runDir, "proposal.json"))).toBe(false);

    expect(h.service.listRuns()[0]?.awaitingAgent).toEqual([{ step: "selection", since: 5_000 }]);
    expect(h.service.getReview(RUN).awaitingAgent).toEqual([{ step: "selection", since: 5_000 }]);
    expect(h.service.pending()).toEqual([{ runId: RUN, sourceName: "stream.mp4", awaiting: [{ step: "selection", since: 5_000 }] }]);
  });

  it("does not park a model step or a none step", async () => {
    const model = harness();
    expect("parked" in await model.service.proposeSelection(RUN)).toBe(false);
    expect(fs.existsSync(parkFile(model))).toBe(false);
    // #938: the fixture records the deliberate script fallback, so the script
    // (candidate) door runs with one call.
    expect(model.calls).toHaveLength(1);

    const none = harness({ settings: { selectionBrain: "none", titlingBrain: "none" } });
    await expect(none.service.proposeSelection(RUN)).rejects.toThrow("Selection is set to none, so no model or agent proposes picks. Pick the moments by hand, or change the brain for this step in the Highlights settings.");
    await none.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
    await expect(none.service.draftTitles(RUN)).rejects.toThrow("Titling is set to none, so no model or agent drafts titles. Write the titles by hand, or change the brain for this step in the Highlights settings.");
    expect(fs.existsSync(parkFile(none))).toBe(false);
    expect(none.calls).toHaveLength(0);
  });

  it("keeps a titling park and a selection park independent on one run", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    // Titling needs picks before it can run at all, so the person picks one by hand while the agent's selection is still waited on.
    await h.service.saveSelection(RUN, [{ startSec: 250, endSec: 280 }]);
    expect(await h.service.draftTitles(RUN)).toEqual({ parked: { step: "titling", since: 5_000 } });
    expect(Object.keys(parkedSteps(h)).sort()).toEqual(["selection", "titling"]);
    expect(h.service.pending()[0]?.awaiting.map((row) => row.step)).toEqual(["selection", "titling"]);

    const started = await start(h.desk);
    expect(JSON.parse(await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 1, 0)))).toMatchObject({ ok: true });
    expect(Object.keys(parkedSteps(h))).toEqual(["titling"]);
    expect(h.service.listRuns()[0]?.awaitingAgent).toEqual([{ step: "titling", since: 5_000 }]);
    // The titling park still takes its own submission, and that one leaves nothing waiting.
    expect(JSON.parse(await call(started.port, started.token, "highlights_proposal_submit", titlingArgs()))).toMatchObject({ ok: true });
    expect(parkedSteps(h)).toEqual({});
    expect(h.service.pending()).toEqual([]);
  });

  it("refuses a titling submission when the run has no picks, as the model draft does", async () => {
    const h = harness({ settings: agentSettings() });
    const started = await start(h.desk);
    // There is no park for titling (it could not be created without picks), so the not-waiting refusal comes first.
    expect(await call(started.port, started.token, "highlights_proposal_submit", titlingArgs())).toBe(
      "This run is not waiting for the agent's titling. Run that step with the agent as its brain first.",
    );
    await h.service.proposeSelection(RUN);
    await h.service.saveSelection(RUN, []);
    await expect(h.service.submitProposal(RUN, "titling", { titles: ["The run"] }, { kind: "agent", label: TOKEN_LABEL })).rejects.toThrow(
      "Pick the moments to cut before drafting titles.",
    );
  });
});

describe("un-parking: submission, reassignment, discard and cancel", () => {
  it("clears the park for a step when the agent submits for it", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    const started = await start(h.desk);
    await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 1, 0));
    expect(parseAwaiting(readJson(parkFile(h)))).toEqual({ version: 1, steps: {} });
    expect(h.service.listRuns()[0]).not.toHaveProperty("awaitingAgent");
  });

  it("clears every park for a step, in every run, when its brain leaves the agent, and the park does not come back", async () => {
    const h = harness({ settings: agentSettings() });
    const other = path.join(h.configDir, "highlights", "runs", "run-2");
    fs.cpSync(h.runDir, other, { recursive: true });
    await h.service.proposeSelection(RUN);
    await h.service.proposeSelection("run-2");
    expect(h.service.pending()).toHaveLength(2);

    await h.save({ selectionBrain: "model" });
    expect(h.service.pending()).toEqual([]);
    expect(parseAwaiting(readJson(path.join(other, HIGHLIGHTS_AWAITING_FILE)))).toEqual({ version: 1, steps: {} });

    // Returning the brain to the agent does not resurrect the old wait.
    await h.save({ selectionBrain: "agent" });
    expect(h.service.pending()).toEqual([]);
  });

  it("keeps a park while a save touches another setting or another step's brain", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    await h.save({ whisperModel: "base" });
    await h.save({ selectionModel: { connectionId: "meta", model: "other" } });
    await h.save({ titlingBrain: "model" });
    expect(h.service.pending()).toEqual([{ runId: RUN, sourceName: "stream.mp4", awaiting: [{ step: "selection", since: 5_000 }] }]);
  });

  it("does not list a park whose step no longer has the agent as its brain, even if the park file still names it", async () => {
    // The one case a file cannot cover: the settings changed by a path that never reached the app's own save.
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    const changed = harness({ settings: { ...agentSettings(), selectionBrain: "model" } });
    fs.copyFileSync(parkFile(h), parkFile(changed));
    expect(changed.service.pending()).toEqual([]);
    expect(changed.service.listRuns()[0]).not.toHaveProperty("awaitingAgent");
    await expect(changed.service.submitProposal(RUN, "selection", { candidateIds: [changed.id(0)] }, { kind: "agent", label: TOKEN_LABEL })).rejects.toThrow(
      "The selection step is not set to your agent, so the agent cannot submit to it.",
    );
  });

  it("takes the park away with a discarded run, and with a cancelled one", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    await h.service.discardRun(RUN);
    expect(fs.existsSync(h.runDir)).toBe(false);
    expect(h.service.pending()).toEqual([]);

    const cancelled = harness({ settings: agentSettings() });
    await cancelled.service.proposeSelection(RUN);
    await cancelled.service.cancelRun(RUN);
    expect(parseAwaiting(readJson(parkFile(cancelled)))).toEqual({ version: 1, steps: {} });
    expect(cancelled.service.pending()).toEqual([]);
  });
});

describe("the agent door refuses at both checkpoints", () => {
  const NOT_WAITING = "This run is not waiting for the agent's selection. Run that step with the agent as its brain first.";
  const NOT_AGENT_SUBMIT = "The selection step is not set to your agent, so the agent cannot submit to it.";
  const NOT_AGENT_REVISE = "The selection step is not set to your agent, so the agent cannot revise it.";
  const NOT_AGENT_AUTHORED = "The selection proposal was not authored by an agent, so the agent cannot replace it.";

  it("refuses a submission when the run is not parked for that step, before any dialog", async () => {
    const h = harness({ settings: agentSettings() });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(h.desk, confirm);
    expect(await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 0))).toBe(NOT_WAITING);
    expect(confirm).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);
  });

  it("refuses at dispatch when the park clears while the dialog is open", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    const confirm = vi.fn<McpConfirmer>(async () => {
      // A second submission lands through the app's own door while the person looks at the dialog.
      await h.service.submitProposal(RUN, "selection", { candidateIds: [h.id(2)] }, { kind: "agent", label: "Other assistant" });
      return "allow";
    });
    const started = await start(h.desk, confirm);
    expect(await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 0))).toBe(NOT_WAITING);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(landedPicks(h)).toEqual([{ startSec: 210, endSec: 240 }]);
  });

  it("refuses at dispatch when the step is reassigned while the dialog is open", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    const confirm = vi.fn<McpConfirmer>(async () => {
      await h.save({ selectionBrain: "model" });
      return "allow";
    });
    const started = await start(h.desk, confirm);
    expect(await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 0))).toBe(NOT_AGENT_SUBMIT);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);
  });

  it("refuses a revision over a model's draft, before any dialog", async () => {
    const h = harness();
    const first = await start(h.desk);
    await call(first.port, first.token, "highlights_propose_selection", { runId: RUN });
    await h.save(agentSettings());
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(h.desk, confirm);
    expect(await call(started.port, started.token, "highlights_proposal_revise", submitSelection(h, 1))).toBe(NOT_AGENT_AUTHORED);
    expect(confirm).not.toHaveBeenCalled();
    expect(landedPicks(h)).toEqual([{ startSec: 10, endSec: 40 }]);
  });

  it("refuses a revision once the step is reassigned, before any dialog and again at dispatch", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    const first = await start(h.desk);
    await call(first.port, first.token, "highlights_proposal_submit", submitSelection(h, 0));

    await h.save({ selectionBrain: "model" });
    const afterReassign = await start(h.desk, vi.fn<McpConfirmer>(async () => "allow"));
    expect(await call(afterReassign.port, afterReassign.token, "highlights_proposal_revise", submitSelection(h, 1))).toBe(NOT_AGENT_REVISE);
    expect(landedPicks(h)).toEqual([{ startSec: 10, endSec: 40 }]);

    // The step is the agent's again. A revision is allowed again, unless the
    // step is reassigned once more while its dialog is open.
    await h.save({ selectionBrain: "agent" });
    const changing = vi.fn<McpConfirmer>(async () => {
      await h.save({ selectionBrain: "none" });
      return "allow";
    });
    const third = await start(h.desk, changing);
    expect(await call(third.port, third.token, "highlights_proposal_revise", submitSelection(h, 1))).toBe(NOT_AGENT_REVISE);
    expect(changing).toHaveBeenCalledTimes(1);
    expect(landedPicks(h)).toEqual([{ startSec: 10, endSec: 40 }]);
  });

  it("accepts a revision of the agent's own landed work while the review is a draft", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    const started = await start(h.desk);
    await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 0));
    expect(JSON.parse(await call(started.port, started.token, "highlights_proposal_revise", submitSelection(h, 2, 1)))).toMatchObject({ ok: true });
    expect(landedPicks(h)).toEqual([{ startSec: 210, endSec: 240 }, { startSec: 110, endSec: 140 }]);
    expect((readJson(path.join(h.runDir, "proposal.json")) as { selection: { agent: true } }).selection.agent).toBe(true);
  });

  it("refuses a submission and a revision once the review has started, as every authoring tool on this surface does", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    h.setReviewState("in-review");
    const started = await start(h.desk);
    expect(await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 0))).toBe("The picks can only be changed before the review starts.");
    expect(await call(started.port, started.token, "highlights_proposal_revise", submitSelection(h, 0))).toBe("The picks can only be changed before the review starts.");
  });

  it("refuses a submission for a step whose brain is the model or none", async () => {
    for (const brain of ["model", "none"] as const) {
      const h = harness({ settings: { selectionBrain: brain, titlingBrain: brain } });
      const confirm = vi.fn<McpConfirmer>(async () => "allow");
      const started = await start(h.desk, confirm);
      expect(await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 0))).toBe(NOT_AGENT_SUBMIT);
      expect(confirm).not.toHaveBeenCalled();
    }
  });
});

describe("the shared validator through the agent door", () => {
  it("refuses an unknown candidate, while the model door drops the same pick and keeps the reply's good ones", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(h.desk, confirm);
    expect(await call(started.port, started.token, "highlights_proposal_submit", { runId: RUN, step: "selection", candidateIds: [h.id(0), "ffffffffffffffff"] })).toBe(
      "One of those picks is not a candidate in this run.",
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);

    const model = harness();
    model.setReply(JSON.stringify({ picks: [{ candidateIndex: 0, startSec: 10, endSec: 40, reason: "kept" }, { candidateIndex: 9, startSec: 10, endSec: 40 }] }));
    const modelStarted = await start(model.desk);
    await call(modelStarted.port, modelStarted.token, "highlights_propose_selection", { runId: RUN });
    // The unknown candidate lands through the model door neither; the good pick beside it does.
    expect(landedPicks(model)).toEqual([{ startSec: 10, endSec: 40 }]);
  });

  it("refuses a pick the validator refuses for its length, and the model door drops the same pick", async () => {
    // A hostile shortlist row: a candidate five seconds long, which no proposal may hold.
    const short = { startSec: 500, endSec: 505, score: 0.9, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] };
    const shortId = candidateIdFor(RUN, short);

    const h = harness({ settings: agentSettings() });
    h.writeShortlist([...shortlist(2), short]);
    await h.service.proposeSelection(RUN);
    const started = await start(h.desk);
    expect(await call(started.port, started.token, "highlights_proposal_submit", { runId: RUN, step: "selection", candidateIds: [h.id(0), shortId] })).toBe(
      "One of those picks is not between 10 and 90 seconds long.",
    );
    expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);

    const model = harness();
    model.writeShortlist([...shortlist(2), short]);
    model.setReply(JSON.stringify({ picks: [{ candidateIndex: 0, startSec: 10, endSec: 40 }, { candidateIndex: 2, startSec: 500, endSec: 505 }, { candidateIndex: 1, startSec: 112, endSec: 140 }] }));
    await model.service.proposeSelection(RUN);
    // The same verdict from the same function: the short pick is dropped, the two good ones land.
    expect(landedPicks(model)).toEqual([{ startSec: 10, endSec: 40 }, { startSec: 112, endSec: 140 }]);
  });

  it("refuses a pick the validator refuses for its range, on either door", async () => {
    // A hostile shortlist row with no usable start. The agent door resolves the id to that row's own values and hands them to the validator, which refuses the range.
    const broken = { startSec: "soon", endSec: 540, score: 0.9, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] };
    const brokenId = candidateIdFor(RUN, { startSec: "soon" as unknown as number, endSec: 540 });
    const h = harness({ settings: agentSettings() });
    h.writeShortlist([...shortlist(2), broken]);
    await h.service.proposeSelection(RUN);
    await expect(h.service.submitProposal(RUN, "selection", { candidateIds: [brokenId] }, { kind: "agent", label: TOKEN_LABEL })).rejects.toThrow(
      "One of those picks falls outside the range a proposal may use.",
    );
    expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);

    const model = harness();
    model.setReply(JSON.stringify({ picks: [{ candidateIndex: 1, startSec: 1000, endSec: 1030 }] }));
    // The model door drops the out-of-range pick and, left with nothing, refuses the reply as it always has.
    await expect(model.service.proposeSelection(RUN)).rejects.toThrow(/did not return a usable pick/);
    expect(fs.existsSync(path.join(model.runDir, "selection.json"))).toBe(false);
  });

  it("refuses more picks than a proposal holds before the dialog, and ten land", async () => {
    const h = harness({ settings: agentSettings() });
    h.writeShortlist(shortlist(12));
    await h.service.proposeSelection(RUN);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(h.desk, confirm);
    const twelve = Array.from({ length: 12 }, (_, index) => h.id(index));
    expect(await call(started.port, started.token, "highlights_proposal_submit", { runId: RUN, step: "selection", candidateIds: twelve })).toBe("A proposal keeps at most 10 picks.");
    expect(confirm).not.toHaveBeenCalled();
    expect(await call(started.port, started.token, "highlights_proposal_submit", { runId: RUN, step: "selection", candidateIds: twelve.slice(0, 10) })).toContain("\"ok\":true");
    expect(landedPicks(h)).toHaveLength(MAX_PROPOSED_PICKS);
  });

  it("refuses a repeated candidate before the dialog", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(h.desk, confirm);
    expect(await call(started.port, started.token, "highlights_proposal_submit", { runId: RUN, step: "selection", candidateIds: [h.id(0), h.id(0)] })).toBe("A candidate can be picked once.");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("lands an over-long title cut to the artifact's own bound, exactly as the model door lands it, and refuses a submission with no title", async () => {
    const long = "x".repeat(300);
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
    await h.service.draftTitles(RUN);
    const started = await start(h.desk);
    await call(started.port, started.token, "highlights_proposal_submit", titlingArgs({ titles: [long] }));
    const agent = readJson(path.join(h.runDir, "proposal.json")) as { titling: { titles: string[]; reelThumbnailLines: string[]; vodThumbnailLines: string[] } };
    expect(agent.titling.titles).toEqual([long.slice(0, TITLE_LINE_MAX)]);
    // The same lines through the model door land the same way.
    const model = harness();
    model.setReply(JSON.stringify({ titles: [long], reelThumbnailLines: ["Best moments"], vodThumbnailLines: ["The whole story"] }));
    await model.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
    await model.service.draftTitles(RUN);
    const modelTitling = readJson(path.join(model.runDir, "proposal.json")) as { titling: { titles: string[]; reelThumbnailLines: string[]; vodThumbnailLines: string[] } };
    expect(modelTitling.titling.titles).toEqual(agent.titling.titles);
    expect(modelTitling.titling.reelThumbnailLines).toEqual(agent.titling.reelThumbnailLines);

    const empty = harness({ settings: agentSettings() });
    await empty.service.proposeSelection(RUN);
    await empty.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
    await empty.service.draftTitles(RUN);
    const emptyStarted = await start(empty.desk);
    expect(await call(emptyStarted.port, emptyStarted.token, "highlights_proposal_submit", titlingArgs({ titles: ["  "] }))).toBe("Name at least one title.");
    expect(fs.existsSync(path.join(empty.runDir, "proposal.json"))).toBe(false);
  });
});

describe("authorship", () => {
  it("keeps the agent stamp through the file's own strict parser, and only as the literal true", () => {
    const selection = { connectionLabel: TOKEN_LABEL, model: "agent", createdAt: 1, picks: [{ startSec: 10, endSec: 40, reason: "" }], agent: true };
    expect(parseProposal({ version: 1, selection })).toMatchObject({ selection: { agent: true } });
    expect(isAgentProposal(parseProposal({ version: 1, selection })?.selection)).toBe(true);
    // A model's half carries no stamp, and anything but the literal true is not one.
    const model = { ...selection, agent: undefined };
    delete (model as { agent?: true }).agent;
    expect(parseProposal({ version: 1, selection: model })?.selection).not.toHaveProperty("agent");
    expect(isAgentProposal(parseProposal({ version: 1, selection: model })?.selection)).toBe(false);
    expect(isAgentProposal(parseProposal({ version: 1, selection: { ...selection, agent: "yes" } })?.selection)).toBe(false);
    // The marker in the model field alone is not authorship: a person can name a model "agent".
    const modelNamedAgent: SelectionProposal = { connectionLabel: "meta", model: "agent", createdAt: 1, picks: [] };
    expect(isAgentProposal(modelNamedAgent)).toBe(false);
  });
  it("stamps an agent submission with the token's label and the agent marker, in the fields a model's draft uses", async () => {
    const h = harness({ settings: agentSettings() });
    const started = await start(h.desk);
    expect(JSON.parse(await call(started.port, started.token, "highlights_propose_selection", { runId: RUN }))).toMatchObject({ ok: true, parked: { step: "selection", since: 5_000 } });
    expect(JSON.parse(await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 1, 0)))).toMatchObject({ ok: true });

    const landed = readJson(path.join(h.runDir, "proposal.json")) as { selection: Record<string, unknown> };
    expect(landed.selection).toMatchObject({ connectionLabel: TOKEN_LABEL, model: "agent", agent: true });
    // The same two files a model's proposal writes, in the same shapes.
    expect(landedPicks(h)).toEqual([{ startSec: 110, endSec: 140 }, { startSec: 10, endSec: 40 }]);
    expect(h.calls).toHaveLength(0);

    const shown = JSON.parse(await call(started.port, started.token, "highlights_proposal_read", { runId: RUN })) as { selection: { agent: boolean; connectionLabel: string; model: string } };
    expect(shown.selection).toMatchObject({ agent: true, connectionLabel: TOKEN_LABEL, model: "agent" });
  });

  it("keeps a model's draft authored by the model, with no agent stamp, and the read shows both halves faithfully", async () => {
    const h = harness();
    const started = await start(h.desk);
    await call(started.port, started.token, "highlights_propose_selection", { runId: RUN });
    const model = readJson(path.join(h.runDir, "proposal.json")) as { selection: Record<string, unknown> };
    expect(model.selection).toMatchObject({ connectionLabel: "meta", model: "profile-model" });
    expect(model.selection).not.toHaveProperty("agent");

    await h.save({ titlingBrain: "agent" });
    await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
    await h.service.draftTitles(RUN);
    await call(started.port, started.token, "highlights_proposal_submit", titlingArgs());
    const both = readJson(path.join(h.runDir, "proposal.json")) as { selection: Record<string, unknown>; titling: Record<string, unknown> };
    expect(both.selection).toMatchObject({ connectionLabel: "meta", model: "profile-model" });
    expect(both.selection).not.toHaveProperty("agent");
    expect(both.titling).toMatchObject({ connectionLabel: TOKEN_LABEL, model: "agent", agent: true });

    const shown = JSON.parse(await call(started.port, started.token, "highlights_proposal_read", { runId: RUN })) as {
      selection: { agent: boolean; connectionLabel: string; model: string };
      titling: { agent: boolean; connectionLabel: string; model: string };
    };
    expect(shown.selection).toMatchObject({ agent: false, connectionLabel: "meta", model: "profile-model" });
    expect(shown.titling).toMatchObject({ agent: true, connectionLabel: TOKEN_LABEL, model: "agent" });
  });
});

describe("the highlights_pending resource", () => {
  it("lists exactly the parked runs, with no path at any depth, and reading it changes nothing", async () => {
    const h = harness({ settings: agentSettings() });
    // A second run with a park, and a third with none.
    const second = path.join(h.configDir, "highlights", "runs", "run-2");
    fs.cpSync(h.runDir, second, { recursive: true });
    fs.writeFileSync(path.join(second, "job.json"), JSON.stringify({ ...readJson(path.join(second, "job.json")) as object, runId: "run-2", sourcePath: "/Users/alice/Recordings/late night/secret-stream.mkv" }));
    const third = path.join(h.configDir, "highlights", "runs", "run-3");
    fs.mkdirSync(third, { recursive: true });
    const started = await start(h.desk);

    expect(await readResource(started.port, started.token, "streamcleric://highlights/pending")).toEqual([]);

    await h.service.proposeSelection(RUN);
    await h.service.proposeSelection("run-2");
    const before = fs.readFileSync(parkFile(h), "utf8");
    const listed = await readResource(started.port, started.token, "streamcleric://highlights/pending");
    const text = JSON.stringify(listed);
    // The recording's own file name is the only part of its path that crosses; the folder never does.
    expect(text).not.toContain("/Users/alice");
    expect(text).not.toContain("Recordings");
    expect(text).not.toContain("late night");
    expect(text).not.toContain("Users");
    expect((listed as { runId: string; sourceName: string; awaiting: { step: string; since: number }[] }[]).map((row) => [row.runId, row.sourceName, row.awaiting])).toEqual([
      ["run-1", "stream.mp4", [{ step: "selection", since: 5_000 }]],
      ["run-2", "secret-stream.mkv", [{ step: "selection", since: 5_000 }]],
    ]);
    expect(fs.readFileSync(parkFile(h), "utf8")).toBe(before);
  });

  it("is one of the server's resources and is named in its list", async () => {
    const h = harness({ settings: agentSettings() });
    const started = await start(h.desk);
    const response = await raw(started.port, started.token, "resources/list");
    const uris = (response.body as { result?: { resources?: { uri: string }[] } }).result?.resources?.map((item) => item.uri) ?? [];
    expect(uris).toContain("streamcleric://highlights/pending");
  });

  it("rebuilds every row, so a hostile desk row cannot carry a path or an unknown step out", () => {
    const hostile = redactHighlightsPending([
      { runId: RUN, sourceName: "/Users/alice/Recordings/late night/stream.mp4", awaiting: [{ step: "selection", since: 7 }], secret: "/etc/passwd" },
      { runId: "", sourceName: "no-id.mp4", awaiting: [{ step: "selection", since: 7 }] },
      { runId: "run-2", sourceName: "nothing-waiting.mp4", awaiting: [] },
      { runId: "run-3", sourceName: "bogus-step.mp4", awaiting: [{ step: "upload", since: 7 }] },
      { runId: "run-4", sourceName: "C:\\Users\\alice\\secret.mp4", awaiting: [{ step: "titling", since: Number.NaN }] },
    ]);
    expect(hostile).toEqual([
      { runId: RUN, sourceName: "stream.mp4", awaiting: [{ step: "selection", since: 7 }] },
      { runId: "run-4", sourceName: "secret.mp4", awaiting: [{ step: "titling", since: 0 }] },
    ]);
    // Only the file names of the two recordings crossed: no folder, no drive, no key the desk row held.
    const text = JSON.stringify(hostile);
    expect(text).not.toContain("/");
    expect(text).not.toContain("alice");
    expect(text).not.toContain("passwd");
  });
});

describe("reads surface the park and the brains", () => {
  it("carries the park in the run and review reads, and each step's brain in the settings read", async () => {
    const h = harness({ settings: { ...agentSettings(), selectionBrain: "model" } });
    const started = await start(h.desk);
    const settings = JSON.parse(await call(started.port, started.token, "highlights_settings_read")) as { selectionBrain: string; titlingBrain: string };
    expect(settings).toMatchObject({ selectionBrain: "model", titlingBrain: "agent" });

    // Titling needs a pick before it can park.
    await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
    await h.service.draftTitles(RUN);
    const one = JSON.parse(await call(started.port, started.token, "highlights_run_read", { runId: RUN })) as { awaitingAgent: unknown };
    expect(one.awaitingAgent).toEqual([{ step: "titling", since: 5_000 }]);
    const many = JSON.parse(await call(started.port, started.token, "highlights_runs_read")) as { awaitingAgent?: unknown }[];
    expect(many[0]?.awaitingAgent).toEqual([{ step: "titling", since: 5_000 }]);
    const review = JSON.parse(await call(started.port, started.token, "highlights_review_read", { runId: RUN })) as { state: string; awaitingAgent: unknown };
    expect(review.state).toBe("draft");
    expect(review.awaitingAgent).toEqual([{ step: "titling", since: 5_000 }]);
  });

  it("answers a run with no park with no park field at all", async () => {
    const h = harness();
    const started = await start(h.desk);
    for (const [name, args] of [["highlights_run_read", { runId: RUN }], ["highlights_runs_read", {}], ["highlights_review_read", { runId: RUN }]] as const) {
      const text = await call(started.port, started.token, name, args);
      expect(text, name).not.toContain("awaitingAgent");
    }
  });
});

describe("confirm sentences and audit rows", () => {
  it("says the run is handed to the agent, with no word of a model or of spending, when a step's brain is the agent", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
    const confirm = vi.fn<McpConfirmer>(async () => "deny");
    const started = await start(h.desk, confirm);
    for (const name of ["highlights_propose_selection", "highlights_titles_draft"]) {
      await call(started.port, started.token, name, { runId: RUN });
      const sentence = confirm.mock.calls.at(-1)?.[0].sentence ?? "";
      expect(sentence, name).toContain(`${TOKEN_LABEL} wants to hand the`);
      expect(sentence, name).toContain("to your agent");
      expect(sentence, name).toContain("no model is called and nothing is spent");
      expect(sentence, name).not.toMatch(/model money|Highlights (selection|titling) model/);
    }
    expect(h.calls).toHaveLength(0);
  });

  it("keeps naming the model and the spend when the brain is a model, and refuses before the dialog when it is none", async () => {
    const model = harness();
    await model.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
    const confirm = vi.fn<McpConfirmer>(async () => "deny");
    const started = await start(model.desk, confirm);
    for (const name of ["highlights_propose_selection", "highlights_titles_draft"]) {
      await call(started.port, started.token, name, { runId: RUN });
      const sentence = confirm.mock.calls.at(-1)?.[0].sentence ?? "";
      expect(sentence, name).toContain("spends your model money");
      expect(sentence, name).toContain('"meta"');
    }

    const none = harness({ settings: { selectionBrain: "none" } });
    const noneConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const noneStarted = await start(none.desk, noneConfirm);
    expect(await call(noneStarted.port, noneStarted.token, "highlights_propose_selection", { runId: RUN })).toContain("Selection is set to none");
    expect(noneConfirm).not.toHaveBeenCalled();
  });

  // #841: an audit row rebuild keeps the pick's source key, so an s2 pick
  // resolves to the s2 candidate id rather than defaulting to s1.
  it("records an s2 proposal pick as the s2 candidate id, not s1's", async () => {
    const h = harness();
    const s2: ShortlistCandidate = { ...candidate(0), sourceKey: "s2" };
    h.writeShortlist([s2]);
    const started = await start(h.desk);
    expect(await call(started.port, started.token, "highlights_propose_selection", { runId: RUN })).toContain("\"ok\":true");
    const row = started.audit.recent().find((entry) => entry.tool === "highlights_propose_selection");
    const s2Id = candidateIdFor(RUN, s2);
    expect(candidateIdFor(RUN, candidate(0))).not.toBe(s2Id);
    expect(row?.after).toMatchObject({ runId: RUN, pickIds: [s2Id] });
  });

  it("names the agent in the submit and revise sentences, and records the author and the content before and after", async () => {
    const h = harness({ settings: agentSettings() });
    await h.service.proposeSelection(RUN);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(h.desk, confirm);
    await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 1));
    expect(confirm.mock.calls[0]?.[0].sentence).toContain("wants to submit the picks \"1:50–2:20\" for the highlights run \"stream.mp4\" as your agent");
    const submit = started.audit.recent().find((row) => row.tool === "highlights_proposal_submit");
    expect(submit?.before).toEqual({ runId: RUN, step: "selection", author: null, pickIds: [], lines: null });
    expect(submit?.after).toEqual({
      runId: RUN,
      step: "selection",
      author: { kind: "agent", connectionLabel: TOKEN_LABEL, model: "agent" },
      pickIds: [h.id(1)],
      lines: null,
    });

    await call(started.port, started.token, "highlights_proposal_revise", submitSelection(h, 0));
    // The sentence names the work the agent submitted, and does not say this caller submitted it (F4).
    const reviseSentence = confirm.mock.calls[1]?.[0].sentence ?? "";
    expect(reviseSentence).toContain("wants to replace the picks \"0:10–0:40\" that your agent submitted for the highlights run \"stream.mp4\" as your agent");
    expect(reviseSentence).not.toContain("it submitted");
    const revise = started.audit.recent().find((row) => row.tool === "highlights_proposal_revise");
    expect(revise?.before).toMatchObject({ step: "selection", pickIds: [h.id(1)] });
    expect(revise?.after).toMatchObject({ step: "selection", pickIds: [h.id(0)] });

    // The titling step parks for the agent now that the run has picks; its submission is audited with its lines.
    await h.service.draftTitles(RUN);
    await call(started.port, started.token, "highlights_proposal_submit", titlingArgs());
    const titling = started.audit.recent().find((row) => row.tool === "highlights_proposal_submit" && (row.before as { step?: string } | null | undefined)?.step === "titling");
    expect(titling?.before).toEqual({ runId: RUN, step: "titling", author: null, pickIds: null, lines: null });
    expect(titling?.after).toEqual({
      runId: RUN,
      step: "titling",
      author: { kind: "agent", connectionLabel: TOKEN_LABEL, model: "agent" },
      pickIds: null,
      lines: { titles: ["The run"], reelThumbnailLines: ["Best moments"], vodThumbnailLines: ["The whole story"] },
    });
    const text = JSON.stringify(started.audit.recent());
    expect(text).not.toContain("/Users/alice");
    expect(text).not.toContain("fake-key");
  });
});

/**
 * The Ember review's send-back for #539: one bounded fix per finding, each
 * with the test the send-back brief names. They sit together so the
 * re-audit can find them.
 */
describe("the Ember review fixes", () => {
  const AGENT_AUTHOR = { kind: "agent", label: TOKEN_LABEL } as const;
  const NOT_WAITING = "This run is not waiting for the agent's selection. Run that step with the agent as its brain first.";
  const NOT_AGENT_AUTHORED = "The selection proposal was not authored by an agent, so the agent cannot replace it.";
  const proposalFile = (h: Harness): string => path.join(h.runDir, "proposal.json");
  const pendingSteps = (h: Harness): string[] => h.service.pending()[0]?.awaiting.map((row) => row.step) ?? [];

  describe("F1: a manual selection save leaves no stale author stamp", () => {
    it("withdraws the selection half when the saved picks are not the agent's, so no author is named for the current picks", async () => {
      const h = harness({ settings: agentSettings() });
      const confirm = vi.fn<McpConfirmer>(async () => "allow");
      const started = await start(h.desk, confirm);
      const proposalRead = async (): Promise<{ selection: { agent: boolean; connectionLabel: string } | null; titling: { agent: boolean } | null }> =>
        JSON.parse(await call(started.port, started.token, "highlights_proposal_read", { runId: RUN })) as { selection: { agent: boolean; connectionLabel: string } | null; titling: { agent: boolean } | null };
      // The run is parked for both steps; the agent's work for each lands through the tool and the service.
      await h.service.proposeSelection(RUN);
      await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 1, 0));
      await h.service.draftTitles(RUN);
      await h.service.submitProposal(RUN, "titling", titlingArgs(), AGENT_AUTHOR);
      expect(await proposalRead()).toMatchObject({ selection: { agent: true, connectionLabel: TOKEN_LABEL }, titling: { agent: true } });

      // The manual door: the picks are replaced by hand, with no park and no proposal.
      expect(JSON.parse(await call(started.port, started.token, "highlights_selection_save", { runId: RUN, candidateIds: [h.id(2)] }))).toMatchObject({ ok: true });
      expect(landedPicks(h)).toEqual([{ startSec: 210, endSec: 240 }]);
      // The read names no author for the picks any more; the titling draft keeps its own.
      expect(await proposalRead()).toMatchObject({ selection: null, titling: { agent: true, connectionLabel: TOKEN_LABEL } });
      const file = readJson(proposalFile(h)) as { version: number; selection?: unknown; titling?: unknown };
      // The file holds no selection half at all: the shape of a run picked only by hand.
      expect(file).toEqual({ version: 1, titling: expect.objectContaining({ agent: true }) });
      expect(h.service.readProposal(RUN).selection).toBeUndefined();

      // No agent-authored selection is left, so the revise gate refuses before any dialog.
      const dialogs = confirm.mock.calls.length;
      expect(await call(started.port, started.token, "highlights_proposal_revise", submitSelection(h, 0))).toBe(NOT_AGENT_AUTHORED);
      expect(confirm).toHaveBeenCalledTimes(dialogs);
      expect(landedPicks(h)).toEqual([{ startSec: 210, endSec: 240 }]);
    });

    it("leaves the proposal untouched while the saved picks are the proposal's, and withdraws it when the same picks come in another order", async () => {
      const h = harness({ settings: agentSettings() });
      const started = await start(h.desk);
      await call(started.port, started.token, "highlights_propose_selection", { runId: RUN });
      await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 1, 0));
      const file = proposalFile(h);
      const before = fs.readFileSync(file, "utf8");
      const stat = fs.statSync(file);

      // Saved again by hand with exactly the agent's picks, through the tool and through the service entry the window calls.
      await call(started.port, started.token, "highlights_selection_save", { runId: RUN, candidateIds: [h.id(1), h.id(0)] });
      await h.service.saveSelection(RUN, [{ startSec: 110, endSec: 140 }, { startSec: 10, endSec: 40 }]);
      const after = fs.statSync(file);
      expect(fs.readFileSync(file, "utf8")).toBe(before);
      // No write at all: the same file, down to its inode and time.
      expect([after.ino, after.mtimeMs]).toEqual([stat.ino, stat.mtimeMs]);
      expect(h.service.readProposal(RUN).selection).toMatchObject({ agent: true, connectionLabel: TOKEN_LABEL });

      // The same clips in another order are a different set of picks.
      await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }, { startSec: 110, endSec: 140 }]);
      expect(h.service.readProposal(RUN)).toEqual({ version: 1 });
      expect(landedPicks(h)).toEqual([{ startSec: 10, endSec: 40 }, { startSec: 110, endSec: 140 }]);
    });

    it("does the same for a model's draft: the half is kept while the picks are the model's own and withdrawn once they are edited", async () => {
      const h = harness();
      await h.service.proposeSelection(RUN);
      expect(h.service.readProposal(RUN).selection).toMatchObject({ connectionLabel: "meta", model: "profile-model" });
      await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
      expect(h.service.readProposal(RUN).selection).toMatchObject({ connectionLabel: "meta", model: "profile-model" });

      // One edge moved by hand, and the model is no longer named as the author of the picks.
      await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 42 }]);
      expect(h.service.readProposal(RUN)).toEqual({ version: 1 });
      expect(landedPicks(h)).toEqual([{ startSec: 10, endSec: 42 }]);
    });
  });

  describe("F2: the park's changes to one run are serialized", () => {
    const parkDir = (): string => {
      const dir = tempDir("cleric-highlights-park-");
      dirs.push(dir);
      return dir;
    };

    it("keeps both steps when they are parked at the same time", async () => {
      const dir = parkDir();
      const parked = await Promise.all([parkStep(dir, "selection", 1_000), parkStep(dir, "titling", 2_000)]);
      expect(parked).toEqual([{ step: "selection", since: 1_000 }, { step: "titling", since: 2_000 }]);
      expect(readAwaiting(dir).steps).toEqual({ selection: 1_000, titling: 2_000 });
    });

    it("does not write a cleared step back when an un-park races a park of the other step", async () => {
      const dir = parkDir();
      await parkStep(dir, "selection", 1_000);
      await parkStep(dir, "titling", 2_000);
      const [parked, cleared] = await Promise.all([parkStep(dir, "selection", 3_000), unparkStep(dir, "titling")]);
      // Titling stays cleared. The selection was already waiting, so its re-park kept its original time.
      expect(readAwaiting(dir).steps).toEqual({ selection: 1_000 });
      expect(parked).toEqual({ step: "selection", since: 1_000 });
      expect(cleared).toEqual([{ step: "selection", since: 1_000 }]);
    });

    it("lands two changes to the same step in the order they arrived, each reading what the one before it wrote", async () => {
      const dir = parkDir();
      await parkStep(dir, "titling", 2_000);
      await Promise.all([unparkStep(dir, "titling"), parkStep(dir, "titling", 3_000)]);
      // The clear landed, then a genuine new park: a new time, not the old wait written back.
      expect(readAwaiting(dir).steps).toEqual({ titling: 3_000 });
    });

    it("keeps both parks when the two steps of one run are run at the same time", async () => {
      const h = harness({ settings: agentSettings() });
      await h.service.saveSelection(RUN, [{ startSec: 250, endSec: 280 }]);
      await Promise.all([h.service.proposeSelection(RUN), h.service.draftTitles(RUN)]);
      expect(pendingSteps(h)).toEqual(["selection", "titling"]);
      expect(parkedSteps(h)).toEqual({ selection: 5_000, titling: 5_000 });
    });
  });

  describe("F5: a revision clears the park", () => {
    it("clears the step's park when revised content lands, as a submission does", async () => {
      const h = harness({ settings: agentSettings() });
      const started = await start(h.desk);
      await h.service.proposeSelection(RUN);
      await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 0));
      expect(h.service.pending()).toEqual([]);

      // The step runs again with the agent as its brain, which parks the run a second time.
      await h.service.proposeSelection(RUN);
      expect(pendingSteps(h)).toEqual(["selection"]);

      expect(JSON.parse(await call(started.port, started.token, "highlights_proposal_revise", submitSelection(h, 1)))).toMatchObject({ ok: true });
      expect(landedPicks(h)).toEqual([{ startSec: 110, endSec: 140 }]);
      expect(h.service.pending()).toEqual([]);
      expect(h.service.listRuns()[0]).not.toHaveProperty("awaitingAgent");
      expect(parseAwaiting(readJson(parkFile(h)))).toEqual({ version: 1, steps: {} });
      // Nothing waits now, so a further submission is refused like any unparked one.
      await expect(h.service.submitProposal(RUN, "selection", { candidateIds: [h.id(0)] }, AGENT_AUTHOR)).rejects.toThrow(NOT_WAITING);
    });

    it("clears a re-parked titling step the same way", async () => {
      const h = harness({ settings: agentSettings() });
      await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
      await h.service.draftTitles(RUN);
      await h.service.submitProposal(RUN, "titling", titlingArgs(), AGENT_AUTHOR);
      await h.service.draftTitles(RUN);
      expect(pendingSteps(h)).toEqual(["titling"]);

      await h.service.reviseProposal(RUN, "titling", titlingArgs({ titles: ["The run, revised"] }), AGENT_AUTHOR);
      expect(h.service.pending()).toEqual([]);
      expect(h.service.readProposal(RUN).titling).toMatchObject({ agent: true, titles: ["The run, revised"] });
    });
  });

  describe("F6: a park counts only while it can be submitted to", () => {
    it("stops counting a park once the review has left draft, without touching the file, and counts it again when the review returns to draft", async () => {
      const h = harness({ settings: agentSettings() });
      await h.service.proposeSelection(RUN);
      await h.service.saveSelection(RUN, [{ startSec: 250, endSec: 280 }]);
      await h.service.draftTitles(RUN);
      expect(pendingSteps(h)).toEqual(["selection", "titling"]);
      const started = await start(h.desk);

      h.setReviewState("in-review");
      expect(h.service.pending()).toEqual([]);
      expect(h.service.listRuns()[0]).not.toHaveProperty("awaitingAgent");
      expect(h.service.getReview(RUN)).not.toHaveProperty("awaitingAgent");
      expect(await readResource(started.port, started.token, "streamcleric://highlights/pending")).toEqual([]);
      // The file is untouched: the park still clears only the ways it always did.
      expect(parkedSteps(h)).toEqual({ selection: 5_000, titling: 5_000 });
      await expect(h.service.submitProposal(RUN, "selection", { candidateIds: [h.id(0)] }, AGENT_AUTHOR)).rejects.toThrow(
        "The picks can only be changed before the review starts.",
      );

      // A rejected cut returns the run to draft, and both waits count again.
      h.setReviewState("draft");
      expect(pendingSteps(h)).toEqual(["selection", "titling"]);
    });

    it("stops counting a titling park while the run has no picks, and counts it again once it has one", async () => {
      const h = harness({ settings: agentSettings() });
      await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
      await h.service.draftTitles(RUN);
      expect(pendingSteps(h)).toEqual(["titling"]);

      await h.service.saveSelection(RUN, []);
      expect(h.service.pending()).toEqual([]);
      expect(h.service.listRuns()[0]).not.toHaveProperty("awaitingAgent");
      expect(parkedSteps(h)).toEqual({ titling: 5_000 });
      await expect(h.service.submitProposal(RUN, "titling", { titles: ["The run"] }, AGENT_AUTHOR)).rejects.toThrow(
        "Pick the moments to cut before drafting titles.",
      );

      await h.service.saveSelection(RUN, [{ startSec: 250, endSec: 280 }]);
      expect(pendingSteps(h)).toEqual(["titling"]);
    });

    it("still hides a park whose step no longer has the agent as its brain, whatever the other conditions", async () => {
      const h = harness({ settings: agentSettings() });
      await h.service.proposeSelection(RUN);
      await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
      await h.service.draftTitles(RUN);
      // The review is a draft and the run has picks, so both waits would count: only the brain holds them back.
      h.handEdit({ selectionBrain: "model", titlingBrain: "none" });
      expect(parkedSteps(h)).toEqual({ selection: 5_000, titling: 5_000 });
      expect(h.service.pending()).toEqual([]);
      expect(h.service.listRuns()[0]).not.toHaveProperty("awaitingAgent");
    });
  });

  describe("F7: a change of a step's brain clears every park for it", () => {
    it("clears the park when a save moves the brain off the agent, and the run stays unlisted when a save moves it back", async () => {
      const h = harness({ settings: agentSettings() });
      await h.service.proposeSelection(RUN);
      expect(pendingSteps(h)).toEqual(["selection"]);

      await h.save({ selectionBrain: "model" });
      expect(h.service.pending()).toEqual([]);
      await h.save({ selectionBrain: "agent" });
      expect(h.service.pending()).toEqual([]);
      expect(parkedSteps(h)).toEqual({});

      // With the brain back on the agent and no park, a submission is refused as not waiting.
      const confirm = vi.fn<McpConfirmer>(async () => "allow");
      const started = await start(h.desk, confirm);
      expect(await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 0))).toBe(NOT_WAITING);
      expect(confirm).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);
    });

    it("clears a park file left behind by an edit outside the app when the brain is next saved back to the agent", async () => {
      const h = harness({ settings: agentSettings() });
      await h.service.proposeSelection(RUN);
      // The settings file is edited by hand: the brain is no longer the agent, and the app's save hook never ran.
      h.handEdit({ selectionBrain: "model" });
      expect(h.service.pending()).toEqual([]);
      expect(parkedSteps(h)).toEqual({ selection: 5_000 });

      // The next in-app save moves the brain onto the agent, and the old wait must not come back with it.
      await h.save({ selectionBrain: "agent" });
      expect(h.service.pending()).toEqual([]);
      expect(parkedSteps(h)).toEqual({});
      const started = await start(h.desk);
      expect(await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 0))).toBe(NOT_WAITING);
      expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);
    });

    it("keeps clearing the other runs when one run's clear fails, and that run's leftover park is cleared by a later save", async () => {
      const h = harness({ settings: agentSettings() });
      const other = path.join(h.configDir, "highlights", "runs", "run-2");
      fs.cpSync(h.runDir, other, { recursive: true });
      await h.service.proposeSelection(RUN);
      await h.service.proposeSelection("run-2");
      expect(h.service.pending()).toHaveLength(2);

      // One run's park file cannot be written; every other write is the real one.
      const broken = path.resolve(parkFile(h));
      setDurablePerformer(async (request) => {
        if (request.file === broken) throw new Error("The disk is full.");
        await writeAtomically(request.file, request.data);
      });
      try {
        await h.save({ selectionBrain: "model" });
      } finally {
        setDurablePerformer(null);
      }
      // The failed run keeps its park file, hidden while the brain is not the agent; the run behind it was cleared.
      expect(parkedSteps(h)).toEqual({ selection: 5_000 });
      expect(parseAwaiting(readJson(path.join(other, HIGHLIGHTS_AWAITING_FILE)))).toEqual({ version: 1, steps: {} });
      expect(h.service.pending()).toEqual([]);

      // The next save that changes the step's brain clears what the failed write left behind.
      await h.save({ selectionBrain: "agent" });
      expect(parkedSteps(h)).toEqual({});
      expect(h.service.pending()).toEqual([]);
      const started = await start(h.desk);
      expect(await call(started.port, started.token, "highlights_proposal_submit", submitSelection(h, 0))).toBe(NOT_WAITING);
    });
  });

  describe("F8: the planner caps the titling line counts", () => {
    it("refuses a list with more lines than the artifact keeps, before the dialog, and plans one at the cap", async () => {
      const h = harness({ settings: agentSettings() });
      await h.service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
      await h.service.draftTitles(RUN);
      const titles = ["First", "Second", "Third"];
      const reel = ["Hook one", "Hook two", "Hook three"];
      const vod = ["Story one", "Story two", "Story three"];

      // One line over the cap, in each list in turn: refused before any dialog.
      const refusing = vi.fn<McpConfirmer>(async () => "allow");
      const first = await start(h.desk, refusing);
      expect(await call(first.port, first.token, "highlights_proposal_submit", titlingArgs({ titles: [...titles, "Fourth"] }))).toBe(
        `A proposal keeps at most ${MAX_TITLE_OPTIONS} titles.`,
      );
      expect(await call(first.port, first.token, "highlights_proposal_submit", titlingArgs({ reelThumbnailLines: [...reel, "Fourth"] }))).toBe(
        `A proposal keeps at most ${MAX_TITLE_OPTIONS} reel thumbnail lines.`,
      );
      expect(await call(first.port, first.token, "highlights_proposal_submit", titlingArgs({ vodThumbnailLines: [...vod, "Fourth"] }))).toBe(
        `A proposal keeps at most ${MAX_TITLE_OPTIONS} VOD thumbnail lines.`,
      );
      expect(refusing).not.toHaveBeenCalled();
      // The revise planner is the same one.
      expect(planMcpCall("highlights_proposal_revise", titlingArgs({ titles: [...titles, "Fourth"] }))).toMatchObject({
        ok: false,
        message: `A proposal keeps at most ${MAX_TITLE_OPTIONS} titles.`,
      });

      // A list at the cap is planned, confirmed, and lands its three lines in each list.
      const confirming = vi.fn<McpConfirmer>(async () => "allow");
      const second = await start(h.desk, confirming);
      const landed = JSON.parse(await call(second.port, second.token, "highlights_proposal_submit", titlingArgs({ titles, reelThumbnailLines: reel, vodThumbnailLines: vod })));
      expect(landed).toMatchObject({ ok: true });
      expect(confirming).toHaveBeenCalledTimes(1);
      const saved = readJson(proposalFile(h)) as { titling: { titles: string[]; reelThumbnailLines: string[]; vodThumbnailLines: string[] } };
      expect(saved.titling).toMatchObject({ titles, reelThumbnailLines: reel, vodThumbnailLines: vod });
    });
  });

  describe("F4: the revise sentence does not claim the revising assistant submitted the work", () => {
    it("names the content the agent submitted when a second assistant revises the first one's work", async () => {
      const h = harness({ settings: agentSettings() });
      await h.service.proposeSelection(RUN);
      const first = await start(h.desk, async () => "allow", "Cursor");
      await call(first.port, first.token, "highlights_proposal_submit", submitSelection(h, 1));

      // The park and the authorship are the agent's as such, so another assistant may revise the work.
      const confirm = vi.fn<McpConfirmer>(async () => "allow");
      const second = await start(h.desk, confirm, "Gemini");
      await call(second.port, second.token, "highlights_proposal_revise", submitSelection(h, 0));
      const sentence = confirm.mock.calls[0]?.[0].sentence ?? "";
      expect(sentence).toContain("wants to replace the picks \"0:10–0:40\" that your agent submitted for the highlights run \"stream.mp4\" as your agent");
      expect(sentence).not.toMatch(/\b(it|this assistant|Gemini) submitted\b/);
      // The content is now the revising assistant's, and the stamp says so.
      expect(readJson(proposalFile(h))).toMatchObject({ selection: { agent: true, connectionLabel: "Gemini" } });
    });
  });
});

describe("defaults for a file written before agent mode", () => {
  it("round-trips the pre-batch shape: no brain is saved until one is chosen, a chosen brain is kept, and a bad one is ignored", () => {
    // Exactly the keys a settings file from before this batch holds for highlights.
    const before = {
      sourceFolder: "/recordings",
      whisperModel: "small",
      autoPrepare: false,
      autoPrepareOfferSeen: true,
      reelBuildOfferSeen: false,
      selectionModel: { connectionId: "meta", model: "Ember" },
      titlingModel: { connectionId: "", model: "" },
    };
    const loaded = highlightsFromPatch(undefined, before);
    expect(loaded).toEqual({ ...before, exportFolder: "", aiPreferences: "", autoDeleteIntermediates: false, autoDeleteSource: false, autoDeleteSourceRetentionDays: 7, targetDurationMinutes: 0, leadInSkipSec: 0 });
    expect("selectionBrain" in loaded).toBe(false);
    expect("titlingBrain" in loaded).toBe(false);

    const chosen = highlightsFromPatch(loaded, { selectionBrain: "agent" });
    expect(chosen.selectionBrain).toBe("agent");
    expect("titlingBrain" in chosen).toBe(false);
    expect(chosen.selectionModel).toEqual({ connectionId: "meta", model: "Ember" });

    // A patch that names no real brain changes nothing; a later save keeps the chosen one.
    expect(highlightsFromPatch(chosen, { selectionBrain: "telepathy" })).toEqual(chosen);
    expect(highlightsFromPatch(chosen, { whisperModel: "base" }).selectionBrain).toBe("agent");
    for (const brain of ["none", "model", "agent"] as const) {
      expect(highlightsFromPatch(loaded, { selectionBrain: brain, titlingBrain: brain })).toMatchObject({ selectionBrain: brain, titlingBrain: brain });
    }
  });

  it("loads with the behavior the file already had: model where the link names a connection, none where it names none", () => {
    const beforeAgentMode = highlightsFromPatch(undefined, { selectionModel: { connectionId: "", model: "" }, titlingModel: { connectionId: "", model: "" } });
    expect(highlightsBrainFor(beforeAgentMode, "selection", true)).toBe("model");
    expect(highlightsBrainFor(beforeAgentMode, "selection", false)).toBe("none");
    expect(highlightsBrainFor({ ...beforeAgentMode, titlingBrain: "agent" }, "titling", false)).toBe("agent");
    expect(highlightsBrainFor({ ...beforeAgentMode, titlingBrain: "none" }, "titling", true)).toBe("none");
  });

  it("runs the model where the saved link resolves, with no brain saved", async () => {
    const h = harness();
    expect(h.service.brains()).toEqual({ selection: "model", titling: "model" });
    await h.service.proposeSelection(RUN);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.apiKey).toBe("fake-key-for-tests-0000");
  });

  it("keeps using the shared default connection where the link was never set, as it did before agent mode", async () => {
    // An install with an Ask connection and an untouched link: the empty id follows the shared default.
    const shared = connection({ id: "shared", label: "Shared", model: "shared-model" });
    const h = harness({ connections: [shared] });
    expect(h.service.brains()).toEqual({ selection: "model", titling: "model" });
    await h.service.proposeSelection(RUN);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.url).toBe(shared.endpoint);
    expect(h.calls[0]?.body.model).toBe("shared-model");
  });

  it("is none where no connection resolves, and nothing is called", async () => {
    const h = harness({ connections: [] });
    expect(h.service.brains()).toEqual({ selection: "none", titling: "none" });
    await expect(h.service.proposeSelection(RUN)).rejects.toThrow(/set to none/);
    expect(h.calls).toHaveLength(0);
  });

  it("parks for the agent only when the brain is saved as the agent", async () => {
    const h = harness();
    await h.save({ titlingBrain: "agent" });
    expect(h.service.brains()).toEqual({ selection: "model", titling: "agent" });
    expect(await h.service.proposeSelection(RUN)).not.toHaveProperty("parked");
  });
});

describe("through the desk service", () => {
  it("serves the resource and the two tools from McpService", async () => {
    const h = harness({ settings: agentSettings() });
    const dir = tempDir("cleric-mcp-highlights-agent-service-");
    dirs.push(dir);
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    servers.push(server);
    const service = new McpService({ dir, log, server, version: "0.38.0", desk: () => h.desk, confirm: async () => "allow" });
    await service.setEnabled(true);
    const created = await service.generate(TOKEN_LABEL);
    const id = service.state().tokens[0]?.id ?? "";
    await service.setGrants(id, { highlights: true });
    const port = await server.start(0);

    expect(await readResource(port, created.secret, "streamcleric://highlights/pending")).toEqual([]);
    await call(port, created.secret, "highlights_propose_selection", { runId: RUN });
    expect(await readResource(port, created.secret, "streamcleric://highlights/pending")).toMatchObject([{ runId: RUN }]);
    expect(JSON.parse(await call(port, created.secret, "highlights_proposal_submit", submitSelection(h, 0)))).toMatchObject({ ok: true });
    expect((readJson(path.join(h.runDir, "proposal.json")) as { selection: { connectionLabel: string } }).selection.connectionLabel).toBe(TOKEN_LABEL);
    expect(await readResource(port, created.secret, "streamcleric://highlights/pending")).toEqual([]);
  });
});

describe("the app's own save un-parks", () => {
  it("Runtime.updateSettings tells the Highlights service when a step's brain leaves the agent", async () => {
    // The real runtime, the real settings store, and the real service: the
    // window's save, its close-time flush, and `settings_set` all pass
    // through this one entry.
    const dir = tempDir("cleric-highlights-agent-runtime-");
    dirs.push(dir);
    const runtime = new Runtime({ dir, version: "0.0.0" });
    runtimes.push(runtime);
    await runtime.updateSettings({ highlights: { selectionBrain: "agent", titlingBrain: "agent" } });
    const runDir = path.join(dir, "highlights", "runs", RUN);
    writeRun(runDir);
    fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ candidates: shortlist() }));
    const service = runtime.highlights();
    await service.proposeSelection(RUN);
    await service.saveSelection(RUN, [{ startSec: 10, endSec: 40 }]);
    await service.draftTitles(RUN);
    expect(service.pending()[0]?.awaiting.map((row) => row.step)).toEqual(["selection", "titling"]);

    await runtime.updateSettings({ highlights: { selectionBrain: "model" } });
    expect(service.pending()[0]?.awaiting.map((row) => row.step)).toEqual(["titling"]);
    // A save that leaves both brains alone keeps the park that is left.
    await runtime.updateSettings({ highlights: { whisperModel: "base" } });
    await runtime.updateSettings({ appearance: "light" });
    expect(service.pending()[0]?.awaiting.map((row) => row.step)).toEqual(["titling"]);
    await flushDurableWrites();
  });

  it("records a chosen brain in settings.json beside the model links, and nothing for a step never set", async () => {
    const dir = tempDir("cleric-highlights-agent-runtime-");
    dirs.push(dir);
    const runtime = new Runtime({ dir, version: "0.0.0" });
    runtimes.push(runtime);
    await runtime.updateSettings({ highlights: { titlingBrain: "agent" } });
    await flushDurableWrites();
    const saved = JSON.parse(fs.readFileSync(runtime.settings.file, "utf8") as string) as { highlights: Record<string, unknown> };
    expect(saved.highlights.titlingBrain).toBe("agent");
    expect("selectionBrain" in saved.highlights).toBe(false);
    expect(saved.highlights.selectionModel).toEqual({ connectionId: "", model: "" });
  });
});
