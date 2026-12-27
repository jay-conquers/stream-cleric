import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { candidateIdFor, createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpConfirmPrompt, type McpReadDesk } from "../src/main/mcp-server";
import { sourceIdForPath } from "../src/main/install-ids";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import { defaultHighlights, type HighlightsSettings } from "../src/shared/highlights";
import { defaultReview } from "../src/shared/highlights-review";
import {
  buildSelectionPrompt,
  parseSelectionReply,
  type SelectionPromptSource,
} from "../src/shared/highlights-proposal";
import type { ShortlistCandidate } from "../src/shared/highlights-shortlist";
import { redactHighlightsReview } from "../src/shared/mcp-tools";
import { planMcpCall } from "../src/shared/mcp-policy";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

/**
 * MS-8 (#753): the MCP surface reaches parity with the compilation work the
 * desk already ships. These tests drive the real planner, route, and (where a
 * run's artifacts matter) the real `HighlightsService`, and pin the four
 * shapes the batch adds: a compilation start, sessions and availability in the
 * sources read, source-qualified picks, and the small pool tools.
 */

const servers: OverlayServer[] = [];
const runtimes: HighlightsService[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  runtimes.length = 0;
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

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
  const result = body as { result?: { content?: { text?: string }[] }; error?: { message?: string } };
  return result.result?.content?.[0]?.text ?? result.error?.message ?? JSON.stringify(body);
}

async function call(port: number, token: string, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method: "POST", path: "/mcp", headers: mcpHeaders(token) }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve(toolText(parseMcpBody(Buffer.concat(chunks).toString("utf8")))));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function readTool(port: number, token: string, name: string, args: Record<string, unknown> = {}): Promise<unknown> {
  return JSON.parse(await call(port, token, name, args));
}

interface Started {
  port: number;
  token: string;
  audit: McpAudit;
}

async function start(desk: McpReadDesk, confirm: McpConfirmer = async () => "allow", grants: Record<string, boolean> = { highlights: true }, optOut: Record<string, boolean> = {}): Promise<Started> {
  const dir = tempDir("cleric-mcp-ms8-");
  dirs.push(dir);
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  const id = store.state().tokens[0]?.id ?? "";
  await store.setGrants(id, grants);
  if (Object.keys(optOut).length > 0) await store.setOptOut(id, optOut);
  const audit = new McpAudit(dir);
  const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({ desk, tokens: () => store.records(), log: new Logger(null), version: "0.45.0", confirm, audit }));
  return { port: await server.start(0), token: created.secret, audit };
}

/** The base desk every fake fills in, so each test names only the entries it exercises. */
function baseDesk(over: Partial<McpReadDesk>): McpReadDesk {
  return {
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
    ...over,
  };
}

/** A run view shaped as `viewFromManifest` returns it, for start results and preflight reads. */
function runView(runId = "run-1", over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId,
    sourceName: "rec-s1.mp4",
    sourceNames: ["rec-s1.mp4"],
    sourceCount: 1,
    sourceKind: "file",
    createdAt: 1,
    step: "shortlist",
    status: "running",
    heartbeat: 2,
    ...over,
  };
}

const FILE_A = "/Users/alice/Recordings/secret folder/rec-a.mp4";
const FILE_B = "/Users/alice/Recordings/secret folder/rec-b.mp4";
const SESSION_ONE = "1735123200000";
const SESSION_TWO = "1735126800000";
const sourceA = (): string => sourceIdForPath(FILE_A);
const sourceB = (): string => sourceIdForPath(FILE_B);

/* ---- the compilation start form ---- */

describe("highlights_run_start compilation form", () => {
  it("names the source count and total duration before anything starts, and sends the ordered list to the service door", async () => {
    const startCompilation = vi.fn(async () => runView("run-9", { sourceCount: 3 }));
    const startRun = vi.fn(async () => runView());
    const desk = baseDesk({
      highlightsSources: () => ({
        folder: "/Users/alice/Recordings/secret folder",
        files: [
          { name: "rec-a.mp4", path: FILE_A, sizeBytes: 1, modifiedAt: 2, hasSignals: false },
          { name: "rec-b.mp4", path: FILE_B, sizeBytes: 1, modifiedAt: 2, hasSignals: false },
        ],
      }),
      highlightsSessions: () => [
        { sessionId: SESSION_ONE, startedAtMs: 1_735_123_200_000, endedAtMs: 1_735_126_200_000, binding: { kind: "bound", vodId: "vod-1", vodCreatedAtMs: 1, vodDurationSec: 300, mutedSegments: null } },
      ],
      highlightsSourceDurations: async () => ({ [FILE_A]: 600, [FILE_B]: 120 }),
      startHighlightCompilation: startCompilation,
      startHighlightRun: startRun,
    });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(desk, confirm);

    const text = await call(started.port, started.token, "highlights_run_start", { sources: [sourceA(), SESSION_ONE, sourceB()] });
    expect(JSON.parse(text)).toMatchObject({ ok: true });
    expect(confirm).toHaveBeenCalledTimes(1);
    const prompt = confirm.mock.calls[0]?.[0] as McpConfirmPrompt; expect(prompt.sentence).toContain("3 streams");
    expect(prompt.sentence).toContain("17 minutes");
    expect(startCompilation).toHaveBeenCalledWith({
      sources: [
        { kind: "file", path: FILE_A },
        { kind: "session", sessionId: SESSION_ONE },
        { kind: "file", path: FILE_B },
      ],
    });
    expect(startRun).not.toHaveBeenCalled();
  });

  it("keeps a single-source start exactly as it was", async () => {
    const startRun = vi.fn(async () => runView());
    const startCompilation = vi.fn(async () => runView());
    const desk = baseDesk({
      highlightsSources: () => ({ folder: "/Users/alice/Recordings", files: [{ name: "rec-a.mp4", path: FILE_A, sizeBytes: 1, modifiedAt: 2, hasSignals: false }] }),
      startHighlightRun: startRun,
      startHighlightCompilation: startCompilation,
    });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(desk, confirm);
    await call(started.port, started.token, "highlights_run_start", { sourceId: sourceA() });
    const prompt = confirm.mock.calls[0]?.[0] as McpConfirmPrompt; expect(prompt.sentence).toContain("start a highlights run on \"rec-a.mp4\"");
    expect(startRun).toHaveBeenCalledWith(FILE_A);
    expect(startCompilation).not.toHaveBeenCalled();
  });

  it("names the duplicate VOD in the confirm sentence and dispatches the approval as confirmed (#810)", async () => {
    const startCompilation = vi.fn(async (input: { confirmDuplicateVod?: boolean }) => {
      if (!input.confirmDuplicateVod) throw new Error("This stream appears twice. Confirm that you want both copies in the compilation, or deselect one.");
      return runView("run-9", { sourceCount: 2 });
    });
    const desk = baseDesk({
      highlightsSessions: () => [
        { sessionId: SESSION_ONE, startedAtMs: 1, endedAtMs: 2, binding: { kind: "bound", vodId: "vod-1", vodCreatedAtMs: 1, vodDurationSec: 300, mutedSegments: null, title: "Night stream" } },
        { sessionId: SESSION_TWO, startedAtMs: 3, endedAtMs: 4, binding: { kind: "bound", vodId: "vod-1", vodCreatedAtMs: 1, vodDurationSec: 300, mutedSegments: null, title: "Night stream" } },
      ],
      startHighlightCompilation: startCompilation,
    });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(desk, confirm);

    const text = await call(started.port, started.token, "highlights_run_start", { sources: [SESSION_ONE, SESSION_TWO] });
    expect(JSON.parse(text)).toMatchObject({ ok: true });
    expect(confirm).toHaveBeenCalledTimes(1);
    const prompt = confirm.mock.calls[0]?.[0] as McpConfirmPrompt;
    expect(prompt.sentence).toContain("Night stream");
    expect(prompt.sentence).toContain("appears more than once");
    expect(startCompilation).toHaveBeenCalledWith({
      sources: [{ kind: "session", sessionId: SESSION_ONE }, { kind: "session", sessionId: SESSION_TWO }],
      confirmDuplicateVod: true,
    });
  });

  it("still refuses an undisclosed duplicate when the dialog is skipped (#810)", async () => {
    const duplicate = "This stream appears twice. Confirm that you want both copies in the compilation, or deselect one.";
    const startCompilation = vi.fn(async (input: { confirmDuplicateVod?: boolean }) => {
      if (!input.confirmDuplicateVod) throw new Error(duplicate);
      return runView("run-9", { sourceCount: 2 });
    });
    const desk = baseDesk({
      highlightsSessions: () => [
        { sessionId: SESSION_ONE, startedAtMs: 1, endedAtMs: 2, binding: { kind: "bound", vodId: "vod-1", vodCreatedAtMs: 1, vodDurationSec: 300, mutedSegments: null, title: "Night stream" } },
        { sessionId: SESSION_TWO, startedAtMs: 3, endedAtMs: 4, binding: { kind: "bound", vodId: "vod-1", vodCreatedAtMs: 1, vodDurationSec: 300, mutedSegments: null, title: "Night stream" } },
      ],
      startHighlightCompilation: startCompilation,
    });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(desk, confirm, { highlights: true }, { actWithoutAsking: true });

    const text = await call(started.port, started.token, "highlights_run_start", { sources: [SESSION_ONE, SESSION_TWO] });
    expect(text).toBe(duplicate);
    expect(confirm).not.toHaveBeenCalled();
    expect(startCompilation).toHaveBeenCalledWith({
      sources: [{ kind: "session", sessionId: SESSION_ONE }, { kind: "session", sessionId: SESSION_TWO }],
    });
  });

  it("passes an explicit duplicate confirmation through", async () => {
    const startCompilation = vi.fn(async () => runView("run-9", { sourceCount: 2 }));
    const desk = baseDesk({
      highlightsSessions: () => [
        { sessionId: SESSION_ONE, startedAtMs: 1, endedAtMs: 2, binding: { kind: "bound", vodId: "vod-1", vodCreatedAtMs: 1, vodDurationSec: 300, mutedSegments: null } },
        { sessionId: SESSION_TWO, startedAtMs: 3, endedAtMs: 4, binding: { kind: "bound", vodId: "vod-1", vodCreatedAtMs: 1, vodDurationSec: 300, mutedSegments: null } },
      ],
      startHighlightCompilation: startCompilation,
    });
    const started = await start(desk);
    await call(started.port, started.token, "highlights_run_start", { sources: [SESSION_ONE, SESSION_TWO], confirmDuplicateVod: true });
    expect(startCompilation).toHaveBeenCalledWith({
      sources: [{ kind: "session", sessionId: SESSION_ONE }, { kind: "session", sessionId: SESSION_TWO }],
      confirmDuplicateVod: true,
    });
  });
});

/* ---- sources, candidates, and source-qualified picks ---- */

describe("highlights_sources_read", () => {
  it("returns sessions with their run memberships and availability, and availability on both kinds", async () => {
    const desk = baseDesk({
      highlightsSources: () => ({
        folder: "/Users/alice/Recordings/secret folder",
        files: [
          { name: "rec-a.mp4", path: FILE_A, sizeBytes: 10, modifiedAt: 20, hasSignals: true },
          { name: "rec-b.mp4", path: FILE_B, sizeBytes: 11, modifiedAt: 21, hasSignals: false },
        ],
      }),
      highlightsSessions: () => [
        {
          sessionId: SESSION_ONE,
          startedAtMs: 1_735_123_200_000,
          endedAtMs: 1_735_126_200_000,
          binding: { kind: "bound", vodId: "vod-1", vodCreatedAtMs: 1, vodDurationSec: 300, mutedSegments: null, title: "Night stream" },
          runIds: ["run-1", "run-2"],
        },
      ],
      highlightsCompilationAvailability: () => ({
        files: [
          { path: FILE_A, availability: "ready" },
          { path: FILE_B, availability: "unavailable", reason: "The recording is missing." },
        ],
        sessions: [{ sessionId: SESSION_ONE, availability: "re-derivable" }],
      }),
    });
    const started = await start(desk);
    const view = await readTool(started.port, started.token, "highlights_sources_read") as {
      sources: { id: string; availability: string; reason?: string }[];
      sessions: { id: string; runIds?: string[]; availability: string; title?: string }[];
    };
    expect(view.sources.map((row) => [row.id, row.availability])).toEqual([
      [sourceA(), "ready"],
      [sourceB(), "unavailable"],
    ]);
    expect(view.sources[1]?.reason).toBe("The recording is missing.");
    expect(view.sessions).toEqual([
      expect.objectContaining({ id: SESSION_ONE, runIds: ["run-1", "run-2"], availability: "re-derivable", title: "Night stream" }),
    ]);
    expect(JSON.stringify(view)).not.toContain("/Users/alice");
  });
});

describe("candidates and source-qualified picks", () => {
  function candidate(startSec: number, endSec: number, sourceKey?: string): ShortlistCandidate {
    return { startSec, endSec, score: 0.5, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"], ...(sourceKey ? { sourceKey } : {}) };
  }

  it("groups a multi-source shortlist as counts and status, with ids only in the root list", async () => {
    const groupOne = [candidate(10, 40), candidate(60, 90)];
    const groupTwo = [candidate(20, 50, "s2"), candidate(70, 100, "s2")];
    const view = {
      runId: "run-1",
      durationSec: 180,
      candidates: [...groupOne, ...groupTwo],
      groups: [
        { key: "s1", name: "rec-s1.mp4", kind: "file", durationSec: 90, degraded: false, pickedCount: 1, pickedDurationSec: 30, candidates: groupOne },
        { key: "s2", name: "rec-s2.mp4", kind: "file", durationSec: 90, degraded: true, pickedCount: 0, pickedDurationSec: 0, candidates: groupTwo },
      ],
    };
    const desk = baseDesk({
      highlightsCandidateList: () => view.candidates,
      highlightsCandidates: async () => view,
    });
    const started = await start(desk);
    const read = await readTool(started.port, started.token, "highlights_candidates_read", { runId: "run-1" }) as {
      candidates: { id: string; sourceKey?: string }[];
      groups: { key: string; name: string; degraded: boolean; candidateCount: number; pickedCount: number; pickedDurationSec: number; candidates?: unknown }[];
    };
    expect(read.groups.map((group) => group.key)).toEqual(["s1", "s2"]);
    expect(read.groups[1]?.degraded).toBe(true);
    // #890: group rows keep counts/status only, never pickable ids.
    expect(read.groups[0]).toMatchObject({ candidateCount: 2, pickedCount: 1, pickedDurationSec: 30, durationSec: 90 });
    expect(read.groups[1]).toMatchObject({ candidateCount: 2, pickedCount: 0, pickedDurationSec: 0, durationSec: 90 });
    expect(read.groups[0]?.candidates).toBeUndefined();
    expect(read.groups[1]?.candidates).toBeUndefined();
    expect(read.groups[0]?.candidateCount).toBe(2);
    // The root list still carries the only pickable ids.
    expect(read.candidates.map((row) => row.id)).toContain(candidateIdFor("run-1", groupOne[0]!));
    expect(read.candidates.map((row) => row.id)).toContain(candidateIdFor("run-1", groupTwo[0]!));
  });

  it("stamps a saved pick with the candidate's own source key", async () => {
    const groupOne = [candidate(10, 40)];
    const groupTwo = [candidate(20, 50, "s2")];
    const saveSelection = vi.fn(async (_runId: string, picks: unknown[]) => ({ version: 1, picks, updatedAt: 1 }));
    const desk = baseDesk({
      highlightsRun: () => runView("run-1", { sourceCount: 2 }),
      highlightsReview: () => ({ ...defaultReview(1), runId: "run-1", state: "draft", previews: [], outputs: null, chosenThumbnail: null, thumbnails: { "option-a": null, "option-b": null } }),
      highlightsCandidateList: () => [...groupOne, ...groupTwo],
      highlightsCandidates: async () => ({ runId: "run-1", durationSec: 90, candidates: [...groupOne, ...groupTwo] }),
      saveHighlightsSelection: saveSelection,
    });
    const started = await start(desk);
    const idOne = candidateIdFor("run-1", groupOne[0]!);
    const idTwo = candidateIdFor("run-1", groupTwo[0]!);
    await call(started.port, started.token, "highlights_selection_save", { runId: "run-1", candidateIds: [idOne, idTwo] });
    expect(saveSelection).toHaveBeenCalledWith("run-1", [
      { startSec: 10, endSec: 40 },
      { startSec: 20, endSec: 50, sourceKey: "s2" },
    ]);
  });
});

/* ---- Q9: the target-driven proposal, through the real service ---- */

function multiRun(configDir: string, perSource = 6): { runDir: string; fileOne: string; fileTwo: string; ids: { one: string[]; two: string[] } } {
  const runDir = path.join(configDir, "highlights", "runs", "run-1");
  const sourceDirOne = path.join(runDir, "sources", "s1");
  const sourceDirTwo = path.join(runDir, "sources", "s2");
  fs.mkdirSync(sourceDirOne, { recursive: true });
  fs.mkdirSync(sourceDirTwo, { recursive: true });
  const fileOne = path.join(configDir, "rec-s1.mp4");
  const fileTwo = path.join(configDir, "rec-s2.mp4");
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify({
    version: 3,
    runId: "run-1",
    sources: [
      { key: "s1", source: { kind: "file", path: fileOne, startMs: 0 } },
      { key: "s2", source: { kind: "file", path: fileTwo, startMs: 0 } },
    ],
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "shortlist",
    steps: { ...emptySteps(), shortlist: { status: "done" } },
    heartbeat: 2_000,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
  }));
  fs.writeFileSync(path.join(runDir, "review.json"), JSON.stringify({ ...defaultReview(1), targetDurationMinutes: 0 }));
  const one: ShortlistCandidate[] = Array.from({ length: perSource }, (_, index) => {
    const startSec = 10 + index * 100;
    return { startSec, endSec: startSec + 30, score: 0.5, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] };
  });
  const two: ShortlistCandidate[] = one.map((item) => ({ ...item, sourceKey: "s2" }));
  const write = (dir: string, rows: ShortlistCandidate[]): void => {
    fs.writeFileSync(path.join(dir, "candidates.json"), JSON.stringify({ candidates: rows }));
    fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify({
      segments: [{ start: 0, end: 600, text: dir.includes("s2") ? "the second stream's story" : "the first stream's joke", words: [] }],
    }));
  };
  write(sourceDirOne, one);
  write(sourceDirTwo, two);
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ candidates: [...one, ...two] }));
  return {
    runDir,
    fileOne,
    fileTwo,
    ids: {
      one: one.map((item) => candidateIdFor("run-1", item)),
      two: two.map((item) => candidateIdFor("run-1", item)),
    },
  };
}

function serviceHarness(options: { target?: number; agent?: boolean; reply?: string; perSource?: number } = {}): {
  configDir: string;
  runDir: string;
  service: HighlightsService;
  desk: McpReadDesk;
  ids: { one: string[]; two: string[] };
  setReply: (text: string) => void;
  calls: { body: Record<string, unknown> }[];
} {
  const configDir = tempDir("cleric-ms8-service-");
  dirs.push(configDir);
  const run = multiRun(configDir, options.perSource);
  let settings: HighlightsSettings = {
    ...defaultHighlights(),
    selectionBrain: options.agent ? "agent" : "model",
    titlingBrain: options.agent ? "agent" : "model",
  };
  const calls: { body: Record<string, unknown> }[] = [];
  let reply = options.reply ?? JSON.stringify({ picks: [] });
  const service = new HighlightsService({
    configDir,
    settings: () => settings,
    connections: {
      list: () => [],
      resolve: () => ({ id: "meta", label: "meta", model: "profile-model", endpoint: "https://example.test/v1/chat/completions", apiKey: "fake-key-for-tests-0000", hasKey: true }) as never,
    },
    fetchCompletion: async (input) => {
      calls.push({ body: input.body });
      return { status: 200, json: { choices: [{ message: { content: reply } }] }, timedOut: false };
    },
    now: () => 5_000,
  });
  runtimes.push(service);
  const target = options.target ?? 0;
  fs.writeFileSync(path.join(run.runDir, "review.json"), JSON.stringify({ ...defaultReview(1), targetDurationMinutes: target }));
  const desk = baseDesk({
    highlightsSettings: () => settings,
    highlightsRuns: () => service.listRuns(),
    highlightsRun: (runId) => service.getRun(runId),
    highlightsSources: () => service.listSources(),
    highlightsSessions: () => service.listSessions(),
    highlightsCompilationAvailability: () => service.compilationAvailability(),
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
    submitHighlightsProposal: (runId, step, content, label) => service.submitProposal(runId, step, content, { kind: "agent", label }),
    reviseHighlightsProposal: (runId, step, content, label) => service.reviseProposal(runId, step, content, { kind: "agent", label }),
  });
  return {
    configDir,
    runDir: run.runDir,
    service,
    desk,
    ids: run.ids,
    setReply: (text) => { reply = text; },
    calls,
  };
}

function twelvePicks(ids: { one: string[]; two: string[] }): Record<string, unknown> {
  return {
    runId: "run-1",
    step: "selection",
    candidateIds: [...ids.one, ...ids.two],
  };
}

describe("Q9 target-driven proposals", () => {
  it("assembles per-source excerpts with source labels and resolves positions within each source", () => {
    const one: ShortlistCandidate[] = [{ startSec: 0, endSec: 30, score: 0.5, reasons: { loudness: 0, chat: 0, events: 0, keywords: 0 }, seeds: [] }];
    const two: ShortlistCandidate[] = [{ startSec: 100, endSec: 130, score: 0.5, reasons: { loudness: 0, chat: 0, events: 0, keywords: 0 }, seeds: [], sourceKey: "s2" }];
    const sources: SelectionPromptSource[] = [
      { key: "s1", label: "rec-s1.mp4", candidates: one, transcript: [{ start: 0, end: 30, text: "alpha words", words: [] }] },
      { key: "s2", label: "rec-s2.mp4", candidates: two, transcript: [{ start: 100, end: 130, text: "beta words", words: [] }] },
    ];
    const prompt = buildSelectionPrompt({ candidates: [...one, ...two], transcript: [], sources, targetMinutes: 3 });
    expect(prompt.user).toContain("Source: rec-s1.mp4");
    expect(prompt.user).toContain("Source: rec-s2.mp4");
    expect(prompt.user).toContain("alpha words");
    expect(prompt.user).toContain("beta words");
    // The number restarts at zero for each source.
    expect(prompt.user).toContain("Candidate 0: 100s–130s");
    const picks = parseSelectionReply(JSON.stringify({
      picks: [
        { source: "rec-s2.mp4", candidateIndex: 0, startSec: 100, endSec: 130, reason: "second" },
        { source: "rec-s1.mp4", candidateIndex: 0, startSec: 0, endSec: 30, reason: "first" },
      ],
    }), [...one, ...two], 5, { sources, maxPicks: 2 });
    expect(picks).toEqual([
      { startSec: 100, endSec: 130, reason: "second", sourceKey: "s2" },
      { startSec: 0, endSec: 30, reason: "first" },
    ]);
  });

  it("proposes beyond the old cap, from both sources, when the compilation has a target", async () => {
    const h = serviceHarness({ target: 3 });
    const picks = [
      ...h.ids.one.map((_, index) => ({ source: "rec-s1.mp4", candidateIndex: index, startSec: 10 + index * 100, endSec: 40 + index * 100, reason: "a moment" })),
      ...h.ids.two.map((_, index) => ({ source: "rec-s2.mp4", candidateIndex: index, startSec: 10 + index * 100, endSec: 40 + index * 100, reason: "another moment" })),
    ];
    h.setReply(JSON.stringify({ picks }));
    const outcome = await h.service.proposeSelection("run-1");
    expect("parked" in outcome).toBe(false);
    if ("parked" in outcome) return;
    expect(outcome.selection.picks).toHaveLength(12);
    expect(outcome.selection.picks.filter((pick) => pick.sourceKey === "s2")).toHaveLength(6);
    const prompt = JSON.stringify(h.calls[0]?.body ?? {});
    expect(prompt).toContain("Source: rec-s1.mp4");
    expect(prompt).toContain("Source: rec-s2.mp4");
    expect(prompt).toContain("3 minutes");
  });

  it("refuses an over-cap direct selection save with the proposal's reason (#807)", async () => {
    const h = serviceHarness({ target: 0 });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(h.desk, confirm);
    const twelve = [...h.ids.one, ...h.ids.two];
    const text = await call(started.port, started.token, "highlights_selection_save", { runId: "run-1", candidateIds: twelve });
    expect(text).toBe("A proposal keeps at most 10 picks.");
    expect(confirm).not.toHaveBeenCalled();
    expect(h.service.readSelection("run-1").picks).toHaveLength(0);
    expect(() => h.service.saveSelection("run-1", Array.from({ length: 12 }, (_, index) => ({ startSec: index * 10, endSec: index * 10 + 10 }))))
      .toThrow("A proposal keeps at most 10 picks.");
  });

  it("accepts a >100-pick shape through the direct save when the proposal door accepts it (#807)", async () => {
    const h = serviceHarness({ target: 3, perSource: 60 });
    const rows = [
      ...h.ids.one.map((_, index) => ({ source: "rec-s1.mp4", candidateIndex: index, startSec: 10 + index * 100, endSec: 40 + index * 100, reason: "" })),
      ...h.ids.two.map((_, index) => ({ source: "rec-s2.mp4", candidateIndex: index, startSec: 10 + index * 100, endSec: 40 + index * 100, reason: "" })),
    ];
    h.setReply(JSON.stringify({ picks: rows }));
    const outcome = await h.service.proposeSelection("run-1");
    expect("parked" in outcome).toBe(false);
    if ("parked" in outcome) return;
    expect(outcome.selection.picks).toHaveLength(120);

    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(h.desk, confirm);
    const text = await call(started.port, started.token, "highlights_selection_save", {
      runId: "run-1",
      candidateIds: [...h.ids.one, ...h.ids.two],
    });
    expect(JSON.parse(text)).toMatchObject({ ok: true });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(h.service.readSelection("run-1").picks).toHaveLength(120);
  });

  it("keeps the old cap when a compilation has no target", async () => {
    const h = serviceHarness({ target: 0 });
    const picks = [
      ...h.ids.one.map((_, index) => ({ source: "rec-s1.mp4", candidateIndex: index, startSec: 10 + index * 100, endSec: 40 + index * 100, reason: "" })),
      ...h.ids.two.map((_, index) => ({ source: "rec-s2.mp4", candidateIndex: index, startSec: 10 + index * 100, endSec: 40 + index * 100, reason: "" })),
    ];
    h.setReply(JSON.stringify({ picks }));
    const outcome = await h.service.proposeSelection("run-1");
    if ("parked" in outcome) throw new Error("expected a landed proposal");
    expect(outcome.selection.picks).toHaveLength(10);
  });

  it("accepts twelve source-qualified picks from the agent on a targeted compilation, and revises them", async () => {
    const h = serviceHarness({ target: 3, agent: true });
    await h.service.proposeSelection("run-1");
    const started = await start(h.desk);
    const submit = await call(started.port, started.token, "highlights_proposal_submit", twelvePicks(h.ids));
    expect(submit).toContain("\"ok\":true");
    const landed = h.service.readSelection("run-1").picks;
    expect(landed).toHaveLength(12);
    expect(landed.filter((pick) => pick.sourceKey === "s2")).toHaveLength(6);

    const reversed = { runId: "run-1", step: "selection", candidateIds: [...h.ids.two, ...h.ids.one] };
    const revised = await call(started.port, started.token, "highlights_proposal_revise", reversed);
    expect(revised).toContain("\"ok\":true");
    const after = h.service.readSelection("run-1").picks;
    expect(after).toHaveLength(12);
    expect(after.slice(0, 6).every((pick) => pick.sourceKey === "s2")).toBe(true);
  });
});

/* ---- VOD thumbnails ---- */

describe("highlights_thumbnail_choose targets", () => {
  function thumbnailDesk(over: { files?: Record<string, { "option-a": string | null; "option-b": string | null }>; multi?: boolean } = {}): {
    desk: McpReadDesk;
    reel: ReturnType<typeof vi.fn>;
    vod: ReturnType<typeof vi.fn>;
  } {
    const reel = vi.fn(async () => ({ runId: "run-1" }));
    const vod = vi.fn(async () => ({ runId: "run-1" }));
    const groups = [
      { key: "s1", name: "rec-s1.mp4", kind: "file", durationSec: 90, degraded: false, pickedCount: 0, pickedDurationSec: 0, candidates: [] },
      { key: "s2", name: "rec-s2.mp4", kind: "file", durationSec: 90, degraded: false, pickedCount: 0, pickedDurationSec: 0, candidates: [] },
    ];
    const desk = baseDesk({
      highlightsRun: () => runView("run-1", { sourceCount: over.multi ? 2 : 1, sourceName: over.multi ? "rec-s1.mp4 + 1 more stream" : "rec-s1.mp4" }),
      highlightsCandidates: async () => ({ runId: "run-1", durationSec: 180, candidates: [], ...(over.multi ? { groups } : {}) }),
      highlightsReview: () => ({
        ...defaultReview(1),
        runId: "run-1",
        previews: [],
        outputs: null,
        chosenThumbnail: null,
        thumbnails: { "option-a": "option-a.jpg", "option-b": "option-b.jpg" },
        vodThumbnailFiles: over.files ?? { s2: { "option-a": "vod-s2-option-a.jpg", "option-b": "vod-s2-option-b.jpg" } },
      }),
      chooseHighlightsThumbnail: reel,
      chooseHighlightsVodThumbnail: vod,
    });
    return { desk, reel, vod };
  }

  it("keeps the reel target unchanged", async () => {
    const f = thumbnailDesk();
    const started = await start(f.desk);
    await call(started.port, started.token, "highlights_thumbnail_choose", { runId: "run-1", option: "option-a", target: "reel" });
    expect(f.reel).toHaveBeenCalledWith("run-1", "option-a");
    expect(f.vod).not.toHaveBeenCalled();
  });

  it("routes a VOD target with a source key to the per-source door", async () => {
    const f = thumbnailDesk();
    const started = await start(f.desk);
    await call(started.port, started.token, "highlights_thumbnail_choose", { runId: "run-1", option: "option-b", target: "vod", sourceKey: "s2" });
    expect(f.vod).toHaveBeenCalledWith("run-1", "option-b", "s2");
    expect(f.reel).not.toHaveBeenCalled();
  });

  it("refuses target=vod without a sourceKey before the dialog on a multi-source run (#811)", async () => {
    const f = thumbnailDesk({ multi: true });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const text = await call(started.port, started.token, "highlights_thumbnail_choose", { runId: "run-1", option: "option-a", target: "vod" });
    expect(text).toContain("sourceKey");
    expect(text).toContain("rec-s1.mp4");
    expect(text).toContain("rec-s2.mp4");
    expect(confirm).not.toHaveBeenCalled();
    expect(f.vod).not.toHaveBeenCalled();
  });

  it("names the chosen source in the confirm sentence on a multi-source run (#811)", async () => {
    const f = thumbnailDesk({ multi: true });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const text = await call(started.port, started.token, "highlights_thumbnail_choose", { runId: "run-1", option: "option-b", target: "vod", sourceKey: "s2" });
    expect(JSON.parse(text)).toMatchObject({ ok: true });
    const prompt = confirm.mock.calls[0]?.[0] as McpConfirmPrompt;
    expect(prompt.sentence).toContain("rec-s2.mp4");
    expect(f.vod).toHaveBeenCalledWith("run-1", "option-b", "s2");
  });

  it("keeps a single-source VOD target working without a sourceKey (#811)", async () => {
    const f = thumbnailDesk();
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const text = await call(started.port, started.token, "highlights_thumbnail_choose", { runId: "run-1", option: "option-a", target: "vod" });
    expect(JSON.parse(text)).toMatchObject({ ok: true });
    expect(confirm).toHaveBeenCalledTimes(1);
    const prompt = confirm.mock.calls[0]?.[0] as McpConfirmPrompt;
    expect(prompt.sentence).toBe('Cursor wants to choose VOD thumbnail option A for the highlights run "rec-s1.mp4".');
    expect(f.vod).toHaveBeenCalledWith("run-1", "option-a", undefined);
  });

  it("refuses a source whose pair was never generated", async () => {
    const f = thumbnailDesk({ files: { s2: { "option-a": null, "option-b": null } } });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const text = await call(started.port, started.token, "highlights_thumbnail_choose", { runId: "run-1", option: "option-a", target: "vod", sourceKey: "s2" });
    expect(text).toContain("have not been generated");
    expect(confirm).not.toHaveBeenCalled();
    expect(f.vod).not.toHaveBeenCalled();
  });
});

describe("the review redactor's per-source fields", () => {
  it("exposes per-source picks, files, and outcomes beside the singular ones", () => {
    const view = redactHighlightsReview({
      runId: "run-1",
      state: "rendered",
      reelTitleLine: "Reel",
      vodTitleLine: "VOD",
      previews: [],
      outputs: null,
      chosenThumbnail: "option-a",
      thumbnails: { "option-a": "/secret/reel-a.jpg", "option-b": null },
      chosenVodThumbnail: "option-b",
      chosenVodThumbnails: { s2: "option-a" },
      vodThumbnailFiles: { s2: { "option-a": "/secret/vod-s2-option-a.jpg", "option-b": null } },
      vodThumbnails: [{ sourceKey: "s2", outcome: "set", videoId: "vid-1", note: "Set." }],
    });
    expect(view.chosenVodThumbnail).toBe("option-b");
    expect(view.chosenVodThumbnails).toEqual({ s2: "option-a" });
    expect(view.vodThumbnailFiles).toEqual({ s2: { "option-a": "vod-s2-option-a.jpg", "option-b": null } });
    expect(view.vodThumbnails).toEqual([{ sourceKey: "s2", outcome: "set", videoId: "vid-1", note: "Set." }]);
    expect(JSON.stringify(view)).not.toContain("/secret");
  });
});

/* ---- the pool tools ---- */

function poolDesk(options: { secondAvailable?: boolean } = {}): {
  desk: McpReadDesk;
  save: ReturnType<typeof vi.fn>;
  removeEntry: ReturnType<typeof vi.fn>;
  deleteCollection: ReturnType<typeof vi.fn>;
  startFromPool: ReturnType<typeof vi.fn>;
} {
  const save = vi.fn(async () => ({ saved: 1 }));
  const removeEntry = vi.fn(async () => undefined);
  const deleteCollection = vi.fn(async () => undefined);
  const startFromPool = vi.fn(async () => runView("run-2", { sourceCount: 1 }));
  const material = {
    entries: [
      {
        entry: {
          poolId: "pool-1",
          createdAt: 10,
          origin: {
            runId: "run-1",
            runLabel: "rec-a.mp4",
            source: { kind: "file", path: "/Users/alice/Recordings/secret/rec-a.mp4", startMs: 0 },
            startSec: 10,
            endSec: 40,
            reason: "the payoff",
            transcript: "something said",
            clipRefs: [{ clipId: "clip-1", vodOffsetSec: 10, durationSec: 30 }],
          },
          collectionIds: ["collection-1"],
          mediaFile: "self-contained.mp4",
          tiles: [],
        },
        availability: "ready-copied",
      },
      {
        entry: {
          poolId: "pool-2",
          createdAt: 11,
          origin: {
            runId: "run-1",
            runLabel: "rec-b.mp4",
            source: { kind: "file", path: "/Users/alice/Recordings/secret/rec-b.mp4", startMs: 0 },
            startSec: 50,
            endSec: 80,
            clipRefs: [],
          },
          collectionIds: [],
          tiles: [],
        },
        availability: options.secondAvailable ? "ready" : "unavailable",
        reason: "The recording is missing.",
      },
    ],
    collections: [{ collectionId: "collection-1", name: "Playthrough", createdAt: 9 }],
    runs: [{ runId: "run-1", label: "rec-a.mp4", sourceNames: ["rec-a.mp4"], createdAt: 1, hasPoolEntries: true, availability: "ready" }],
    sessions: [{ sessionId: SESSION_ONE, startedAtMs: 1_735_123_200_000, startable: true }],
  };
  const desk = baseDesk({
    highlightsPool: () => material,
    highlightsRun: () => runView("run-1"),
    saveHighlightsPool: save,
    removeHighlightPoolEntry: removeEntry,
    deleteHighlightPoolCollection: deleteCollection,
    startHighlightCompilationFromPool: startFromPool,
  });
  return { desk, save, removeEntry, deleteCollection, startFromPool };
}

function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) stringsIn(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value)) stringsIn(item, out);
  return out;
}

describe("pool tools", () => {
  it("reads the pool path-free", async () => {
    const f = poolDesk();
    const started = await start(f.desk);
    const view = await readTool(started.port, started.token, "highlights_pool_read") as {
      entries: { poolId: string; availability: string; collectionIds: string[]; hasCopiedMedia: boolean; tileCount: number }[];
      collections: { collectionId: string }[];
      runs: { runId: string }[];
      sessions: { sessionId: string }[];
    };
    expect(view.entries[0]).toMatchObject({ poolId: "pool-1", availability: "ready-copied", collectionIds: ["collection-1"], hasCopiedMedia: true, tileCount: 0 });
    expect(view.entries[1]).toMatchObject({ poolId: "pool-2", availability: "unavailable" });
    expect(view.collections[0]?.collectionId).toBe("collection-1");
    expect(view.runs[0]?.runId).toBe("run-1");
    expect(view.sessions[0]?.sessionId).toBe(SESSION_ONE);
    // Any path anywhere in the projection is a leak. Assert recursively.
    for (const text of stringsIn(view)) {
      expect(text).not.toContain("/Users/");
      expect(text).not.toContain("secret");
      expect(text.startsWith("/")).toBe(false);
      expect(text.includes("\\")).toBe(false);
    }
  });

  it("saves a first save under the live class with a confirmation", async () => {
    const f = poolDesk();
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    // run-2 has no pool entries, so this is a first save: live class, no deletes grant.
    const text = await call(started.port, started.token, "highlights_pool_save", { runId: "run-2", collectionIds: ["collection-1"] });
    expect(text).toContain("\"ok\":true");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(f.save).toHaveBeenCalledWith("run-2", ["collection-1"]);
  });

  it("refuses a replacing pool save without the deletes grant and replaces with it", async () => {
    const f = poolDesk();
    // run-1 already has pool entries, so saving it is a replace that deletes them.
    const highlightsOnly = await start(f.desk, async () => "allow", { highlights: true });
    const refused = await call(highlightsOnly.port, highlightsOnly.token, "highlights_pool_save", { runId: "run-1", collectionIds: [] });
    expect(refused).toContain("deletes permission");
    expect(f.save).not.toHaveBeenCalled();

    const withDeletes = await start(f.desk, async () => "allow", { deletes: true });
    const text = await call(withDeletes.port, withDeletes.token, "highlights_pool_save", { runId: "run-1", collectionIds: [] });
    expect(text).toContain("\"ok\":true");
    expect(f.save).toHaveBeenCalledWith("run-1", []);
  });

  it("names the deletion in the confirmation for a replacing save", async () => {
    const f = poolDesk();
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm, { deletes: true });
    await call(started.port, started.token, "highlights_pool_save", { runId: "run-1", collectionIds: [] });
    const sentence = confirm.mock.calls[0]?.[0].sentence ?? "";
    expect(sentence).toContain("replacing the run's previously saved moments and deleting their copied media");
  });

  it("refuses to remove without the deletes grant and works with it", async () => {
    const f = poolDesk();
    const highlightsOnly = await start(f.desk, async () => "allow", { highlights: true });
    const refused = await call(highlightsOnly.port, highlightsOnly.token, "highlights_pool_remove", { poolId: "pool-1" });
    expect(refused).toContain("not found");
    expect(f.removeEntry).not.toHaveBeenCalled();

    const withDeletes = await start(f.desk, async () => "allow", { deletes: true });
    const text = await call(withDeletes.port, withDeletes.token, "highlights_pool_remove", { poolId: "pool-1" });
    expect(text).toContain("\"ok\":true");
    expect(f.removeEntry).toHaveBeenCalledWith("pool-1");
    expect(f.deleteCollection).not.toHaveBeenCalled();
  });

  it("removes a collection through the collection door", async () => {
    const f = poolDesk();
    const started = await start(f.desk, async () => "allow", { deletes: true });
    await call(started.port, started.token, "highlights_pool_remove", { collectionId: "collection-1" });
    expect(f.deleteCollection).toHaveBeenCalledWith("collection-1");
    expect(f.removeEntry).not.toHaveBeenCalled();
  });

  it("refuses more than 100 collection tags and saves nothing, and accepts exactly 100 (#850)", async () => {
    const f = poolDesk();
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const over = Array.from({ length: 101 }, (_, index) => `collection-${index}`);
    const refused = await call(started.port, started.token, "highlights_pool_save", { runId: "run-2", collectionIds: over });
    expect(refused).toContain("at most 100 collections");
    expect(f.save).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();

    const atCap = Array.from({ length: 100 }, (_, index) => `collection-${index}`);
    const text = await call(started.port, started.token, "highlights_pool_save", { runId: "run-2", collectionIds: atCap });
    expect(text).toContain("\"ok\":true");
    expect(f.save).toHaveBeenCalledWith("run-2", atCap);
  });

  it("shows the compilation detail it already computes in the confirm sentence (#852)", async () => {
    const f = poolDesk({ secondAvailable: true });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    await call(started.port, started.token, "highlights_compilation_start", { entryIds: ["pool-1", "pool-2"] });
    const prompt = confirm.mock.calls[0]?.[0] as McpConfirmPrompt;
    expect(prompt.sentence).toContain("2 saved moments");
    expect(prompt.sentence).toContain("2 source streams");
    expect(prompt.sentence).toContain("1 minute");
    expect(f.startFromPool).toHaveBeenCalledWith(["pool-1", "pool-2"]);
  });

  it("records the pool before and after a save and a remove, and the run after a compilation start (#809)", async () => {
    const f = poolDesk();
    const started = await start(f.desk, async () => "allow", { deletes: true });
    await call(started.port, started.token, "highlights_pool_save", { runId: "run-1", collectionIds: [] });
    const save = started.audit.recent().find((row) => row.tool === "highlights_pool_save");
    expect(save?.before).toMatchObject({ entries: [{ poolId: "pool-1" }, { poolId: "pool-2" }] });
    expect(save?.after).toMatchObject({ entries: [{ poolId: "pool-1" }, { poolId: "pool-2" }] });

    await call(started.port, started.token, "highlights_pool_remove", { poolId: "pool-1" });
    const remove = started.audit.recent().find((row) => row.tool === "highlights_pool_remove");
    expect(((remove?.before as { entries?: { poolId: string }[] } | null)?.entries ?? []).map((entry) => entry.poolId)).toContain("pool-1");
    expect(remove?.after).toBeDefined();

    await call(started.port, started.token, "highlights_compilation_start", { entryIds: ["pool-1"] });
    const startRow = started.audit.recent().find((row) => row.tool === "highlights_compilation_start");
    expect(startRow?.before).toBeNull();
    expect(startRow?.after).toMatchObject({ runId: "run-2", status: "running", step: "shortlist" });
  });

  it("assembles from entry ids and refuses an unavailable entry", async () => {
    const f = poolDesk();
    const started = await start(f.desk);
    await call(started.port, started.token, "highlights_compilation_start", { entryIds: ["pool-1"] });
    expect(f.startFromPool).toHaveBeenCalledWith(["pool-1"]);

    const text = await call(started.port, started.token, "highlights_compilation_start", { entryIds: ["pool-1", "pool-2"] });
    expect(text).toBe("That saved moment cannot be used: The recording is missing.");
    expect(f.startFromPool).toHaveBeenCalledTimes(1);
  });
});

/* ---- planner shapes ---- */

describe("the compilation start planner", () => {
  it("refuses a list mixed with a single source, and names each stream's shape", () => {
    expect(planMcpCall("highlights_run_start", { sourceId: sourceA(), sources: [sourceA()] })).toMatchObject({ ok: false });
    expect(planMcpCall("highlights_run_start", { sources: ["not-an-id"] })).toMatchObject({ ok: false });
    expect(planMcpCall("highlights_run_start", { sources: [] })).toMatchObject({ ok: false });
    expect(planMcpCall("highlights_run_start", { sources: [sourceA(), SESSION_ONE] })).toMatchObject({
      ok: true,
      call: { tool: "highlights_run_start", sources: [sourceA(), SESSION_ONE] },
    });
  });
});
