import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultHighlights, type HighlightsSettings } from "../src/shared/highlights";
import { HIGHLIGHTS_LLM_TIMEOUT_MS, type DraftTitlesOutcome, type HighlightsProposal, type ProposeSelectionOutcome, type ProposeSelectionResult } from "../src/shared/highlights-proposal";
import type { ShortlistCandidate } from "../src/shared/highlights-shortlist";
import type { AskFetchResult } from "../src/main/ask-service";
import { readAskConnections } from "../src/main/ask-service";
import type { HighlightsConnection, HighlightsConnections } from "../src/main/highlights/connections";
import { askHighlightsConnections } from "../src/main/highlights/connections";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import type { JobManifest } from "../src/shared/highlights";

const FAKE_KEY = "fake-key-for-tests-0000";
const ENDPOINT = "https://example.test/v1/chat/completions";

const CANDIDATES: ShortlistCandidate[] = [
  {
    startSec: 10,
    endSec: 40,
    score: 0.7,
    reasons: { loudness: 0.8, chat: 0, events: 0, keywords: 0 },
    seeds: ["loudness"],
  },
  {
    startSec: 60,
    endSec: 100,
    score: 0.9,
    reasons: { loudness: 0.4, chat: 0.6, events: 0, keywords: 0.2 },
    seeds: ["loudness", "signal"],
  },
];

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-model-"));
  dirs.push(dir);
  return dir;
}

function connection(patch: Partial<HighlightsConnection> = {}): HighlightsConnection {
  return {
    id: "meta",
    label: "meta",
    model: "profile-model",
    endpoint: ENDPOINT,
    apiKey: FAKE_KEY,
    hasKey: true,
    ...patch,
  };
}

function connectionsFor(item: HighlightsConnection | null): HighlightsConnections {
  return {
    list: () => (item ? [{ id: item.id, label: item.label, model: item.model, hasKey: item.apiKey !== "" }] : []),
    resolve: () => (item ? { ...item, hasKey: item.apiKey !== "" } : null),
  };
}

function settings(patch: Partial<HighlightsSettings> = {}): HighlightsSettings {
  return {
    ...defaultHighlights(),
    selectionModel: { connectionId: "meta", model: "Ember 1.1" },
    titlingModel: { connectionId: "meta", model: "Ember 1.1" },
    ...patch,
  };
}

function reply(content: string, status = 200): AskFetchResult {
  return { status, json: { choices: [{ message: { content } }] }, timedOut: false };
}

interface HarnessOptions {
  connection?: HighlightsConnection | null;
  settings?: HighlightsSettings;
  result?: AskFetchResult;
}

function harness(options: HarnessOptions = {}) {
  const configDir = tempDir();
  const runId = "run-1";
  const runDir = path.join(configDir, "highlights", "runs", runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources: [{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 0 } }],
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "shortlist",
    steps: { ...emptySteps(), shortlist: { status: "done" } },
    heartbeat: 2_000,
    // #938: this suite exercises the script door, which is the model's
    // candidate picker. A model-connected run without this deliberate fallback
    // would be LLM-first and read the transcript itself.
    scriptFallback: true,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ candidates: CANDIDATES }));
  fs.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({
    segments: [
      { start: 0, end: 8, text: "before the joke", words: [] },
      { start: 12, end: 30, text: "that joke landed", words: [] },
      { start: 62, end: 95, text: "and then the payoff", words: [] },
    ],
  }));

  const calls: { url: string; apiKey: string; body: Record<string, unknown>; timeoutMs: number }[] = [];
  const service = new HighlightsService({
    configDir,
    settings: () => options.settings ?? settings(),
    connections: connectionsFor(options.connection === undefined ? connection() : options.connection),
    fetchCompletion: async (input) => {
      calls.push(input);
      return options.result ?? reply(JSON.stringify({
        picks: [{ candidateIndex: 1, startSec: 62, endSec: 95, reason: "the payoff of the story" }],
      }));
    },
    now: () => 4_000,
  });
  return { service, configDir, runId, runDir, calls };
}

function readFile(file: string): string {
  return fs.readFileSync(file, "utf8");
}

/** The model door's result. These runs use a model as the brain, so a park here would be the bug under test. */
function modelProposal(outcome: ProposeSelectionOutcome): ProposeSelectionResult {
  if ("parked" in outcome) throw new Error("The run was parked for an agent instead of proposed by the model.");
  return outcome;
}

function modelTitling(outcome: DraftTitlesOutcome): HighlightsProposal {
  if ("parked" in outcome) throw new Error("The run was parked for an agent instead of drafted by the model.");
  return outcome;
}

describe("highlights selection proposal", () => {
  it("writes the model's picks into selection.json and proposal.json", async () => {
    const { service, runId, runDir, calls } = harness();
    const outcome = await service.proposeSelection(runId);
    const result = modelProposal(outcome);

    // #938: with the deliberate script fallback recorded, the script door
    // runs straight away. The span door belongs to LLM-first mode only.
    expect(calls).toHaveLength(1);
    const candidateCall = calls[0]!;
    expect(candidateCall.url).toBe(ENDPOINT);
    expect(candidateCall.apiKey).toBe(FAKE_KEY);
    expect(candidateCall.timeoutMs).toBe(HIGHLIGHTS_LLM_TIMEOUT_MS);
    expect(candidateCall.body.model).toBe("Ember 1.1");
    const messages = candidateCall.body.messages as { role: string; content: string }[];
    expect(messages[1]?.content).toContain("Candidate 1:");
    expect(messages[1]?.content).toContain("and then the payoff");

    expect(result.selection).toEqual({
      version: 1,
      picks: [{ startSec: 62, endSec: 95 }],
      updatedAt: 4_000,
    });
    expect(JSON.parse(readFile(path.join(runDir, "selection.json")))).toEqual(result.selection);
    expect(result.proposal.selection).toEqual({
      connectionLabel: "meta",
      model: "Ember 1.1",
      createdAt: 4_000,
      picks: [{ startSec: 62, endSec: 95, reason: "the payoff of the story" }],
    });
    expect(service.readProposal(runId)).toEqual(result.proposal);

    // Neither run file can carry the key or the endpoint.
    for (const name of ["selection.json", "proposal.json"]) {
      const bytes = readFile(path.join(runDir, name));
      expect(bytes).not.toContain(FAKE_KEY);
      expect(bytes).not.toContain("example.test");
      expect(bytes).not.toContain("Bearer");
    }
  });

  it("uses the connection's own model when the feature's model field is empty", async () => {
    const { service, runId, calls } = harness({
      settings: settings({ selectionModel: { connectionId: "", model: "" } }),
    });
    await service.proposeSelection(runId);
    expect(calls[0]?.body.model).toBe("profile-model");
  });

  it("refuses without a connection and makes no HTTP call", async () => {
    const { service, runId, runDir, calls } = harness({ connection: null });
    // No connection resolves, so the step's brain defaults to none (#539): nothing is called and nothing lands, as before.
    await expect(service.proposeSelection(runId)).rejects.toThrow(/Selection is set to none/);
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(path.join(runDir, "selection.json"))).toBe(false);
    expect(fs.existsSync(path.join(runDir, "proposal.json"))).toBe(false);
  });

  it("refuses a connection with no saved key and makes no HTTP call", async () => {
    const { service, runId, runDir, calls } = harness({ connection: connection({ apiKey: "", hasKey: false }) });
    await expect(service.proposeSelection(runId)).rejects.toThrow(/no saved key/);
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(path.join(runDir, "selection.json"))).toBe(false);
    expect(fs.existsSync(path.join(runDir, "proposal.json"))).toBe(false);
  });

  it("leaves selection.json and proposal.json untouched on an HTTP error", async () => {
    const { service, runId, runDir } = harness({ result: reply("upstream error", 500) });
    const before = JSON.stringify({ version: 1, picks: [{ startSec: 20, endSec: 50 }], updatedAt: 111 });
    fs.writeFileSync(path.join(runDir, "selection.json"), before);
    await expect(service.proposeSelection(runId)).rejects.toThrow(/HTTP 500/);
    expect(readFile(path.join(runDir, "selection.json"))).toBe(before);
    expect(fs.existsSync(path.join(runDir, "proposal.json"))).toBe(false);
  });

  it("leaves both files untouched on a timeout", async () => {
    const { service, runId, runDir } = harness({ result: { status: null, json: null, timedOut: true } });
    const before = JSON.stringify({ version: 1, picks: [{ startSec: 20, endSec: 50 }], updatedAt: 111 });
    fs.writeFileSync(path.join(runDir, "selection.json"), before);
    await expect(service.proposeSelection(runId)).rejects.toThrow(/did not answer in time/);
    expect(readFile(path.join(runDir, "selection.json"))).toBe(before);
    expect(fs.existsSync(path.join(runDir, "proposal.json"))).toBe(false);
  });

  it("leaves both files untouched when the reply cannot be parsed", async () => {
    const { service, runId, runDir } = harness({ result: reply("I could not decide.") });
    const before = JSON.stringify({ version: 1, picks: [{ startSec: 20, endSec: 50 }], updatedAt: 111 });
    fs.writeFileSync(path.join(runDir, "selection.json"), before);
    await expect(service.proposeSelection(runId)).rejects.toThrow(/did not return a usable pick/);
    expect(readFile(path.join(runDir, "selection.json"))).toBe(before);
    expect(fs.existsSync(path.join(runDir, "proposal.json"))).toBe(false);
  });

  it("leaves both files untouched when every proposed pick is invalid", async () => {
    const { service, runId, runDir } = harness({
      result: reply(JSON.stringify({ picks: [{ candidateIndex: 99, startSec: 1, endSec: 30, reason: "nowhere" }] })),
    });
    const before = JSON.stringify({ version: 1, picks: [{ startSec: 20, endSec: 50 }], updatedAt: 111 });
    fs.writeFileSync(path.join(runDir, "selection.json"), before);
    await expect(service.proposeSelection(runId)).rejects.toThrow(/did not return a usable pick/);
    expect(readFile(path.join(runDir, "selection.json"))).toBe(before);
    expect(fs.existsSync(path.join(runDir, "proposal.json"))).toBe(false);
  });

  it("refuses a run with no candidates before calling the model", async () => {
    const { service, runId, runDir, calls } = harness();
    fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ candidates: [] }));
    await expect(service.proposeSelection(runId)).rejects.toThrow(/no shortlist/);
    expect(calls).toHaveLength(0);
  });
});

describe("highlights titling proposal", () => {
  it("persists titles and both thumbnail line sets, leaving selection.json alone", async () => {
    const { service, runId, runDir, calls } = harness({
      result: reply(JSON.stringify({
        titles: ["The Run", "One More"],
        reelThumbnailLines: ["Big finish"],
        vodThumbnailLines: ["Full VOD"],
      })),
    });
    const selection = JSON.stringify({ version: 1, picks: [{ startSec: 62, endSec: 95 }], updatedAt: 111 });
    fs.writeFileSync(path.join(runDir, "selection.json"), selection);

    const outcome = await service.draftTitles(runId);
    const proposal = modelTitling(outcome);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.body.model).toBe("Ember 1.1");
    const messages = calls[0]?.body.messages as { role: string; content: string }[];
    expect(messages[1]?.content).toContain("stream.mp4");
    expect(messages[1]?.content).toContain("and then the payoff");
    expect(proposal.titling).toEqual({
      connectionLabel: "meta",
      model: "Ember 1.1",
      createdAt: 4_000,
      titles: ["The Run", "One More"],
      reelThumbnailLines: ["Big finish"],
      vodThumbnailLines: ["Full VOD"],
    });
    expect(service.readProposal(runId)).toEqual(proposal);
    expect(readFile(path.join(runDir, "selection.json"))).toBe(selection);
    const bytes = readFile(path.join(runDir, "proposal.json"));
    expect(bytes).not.toContain(FAKE_KEY);
    expect(bytes).not.toContain("example.test");
  });

  it("keeps a selection draft when a later titling call fails", async () => {
    const success = harness();
    await success.service.proposeSelection(success.runId);
    const before = readFile(path.join(success.runDir, "proposal.json"));

    const failing = new HighlightsService({
      configDir: success.configDir,
      settings: () => settings(),
      connections: connectionsFor(connection()),
      fetchCompletion: async () => reply("not json"),
      now: () => 5_000,
    });
    await expect(failing.draftTitles(success.runId)).rejects.toThrow(/did not return usable titles/);
    expect(readFile(path.join(success.runDir, "proposal.json"))).toBe(before);
  });

  it("refuses before calling the model when the run has no picks", async () => {
    const { service, runId, calls } = harness();
    await expect(service.draftTitles(runId)).rejects.toThrow(/Pick the moments to cut/);
    expect(calls).toHaveLength(0);
  });

  it("refuses a titling connection with no saved key before any HTTP call", async () => {
    const { service, runId, runDir, calls } = harness({ connection: connection({ apiKey: "", hasKey: false }) });
    fs.writeFileSync(path.join(runDir, "selection.json"), JSON.stringify({ version: 1, picks: [{ startSec: 62, endSec: 95 }], updatedAt: 1 }));
    await expect(service.draftTitles(runId)).rejects.toThrow(/no saved key/);
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(path.join(runDir, "proposal.json"))).toBe(false);
  });
});

describe("AI preferences threading (#633)", () => {
  const guide = "Series titles start with the channel name. Thumbnail text stays under 50 characters.";

  it("sends the saved preferences to the selection model call", async () => {
    const { service, runId, calls } = harness({ settings: settings({ aiPreferences: guide }) });
    await service.proposeSelection(runId);
    // #903B: with a transcript the span door runs first and this reply falls
    // through to the candidate door, so both calls must carry the brief.
    expect(calls.length).toBeGreaterThanOrEqual(1);
    for (const call of calls) {
      const messages = call.body.messages as { role: string; content: string }[];
      expect(messages[1]?.content).toContain(guide);
    }
  });

  it("sends the saved preferences to the titling model call", async () => {
    const { service, runId, runDir, calls } = harness({
      settings: settings({ aiPreferences: guide }),
      result: reply(JSON.stringify({
        titles: ["The Run"],
        reelThumbnailLines: ["Big finish"],
        vodThumbnailLines: ["Full VOD"],
      })),
    });
    fs.writeFileSync(path.join(runDir, "selection.json"), JSON.stringify({ version: 1, picks: [{ startSec: 62, endSec: 95 }], updatedAt: 1 }));
    await service.draftTitles(runId);
    expect(calls).toHaveLength(1);
    const messages = calls[0]?.body.messages as { role: string; content: string }[];
    expect(messages[1]?.content).toContain(guide);
  });
});

describe("ask connection reader", () => {
  it("reads only enabled builtin profiles and their saved keys", () => {
    const dir = tempDir();
    const base = {
      v: 2,
      profiles: [
        { id: "meta", command: "meta", answerer: "builtin", enabled: true, model: "ember", preset: "xai" },
        { id: "local", command: "local", answerer: "builtin", enabled: true, model: "local-model", preset: "custom", baseUrl: "https://local.test/chat" },
        { id: "off", command: "off", answerer: "builtin", enabled: false, model: "off-model" },
        { id: "agent", command: "agent", answerer: "mcp", enabled: true, model: "agent-model" },
      ],
    };
    fs.writeFileSync(path.join(dir, "ask.json"), JSON.stringify(base));
    fs.writeFileSync(path.join(dir, "ask-keys.json"), JSON.stringify({ v: 1, keys: { meta: FAKE_KEY } }));

    const rows = readAskConnections(dir);
    expect(rows.map((row) => row.id)).toEqual(["meta", "local"]);
    expect(rows[0]).toMatchObject({ label: "xAI", model: "ember", endpoint: "https://api.x.ai/v1/chat/completions", apiKey: FAKE_KEY });
    expect(rows[1]).toMatchObject({ label: "local.test", endpoint: "https://local.test/chat", apiKey: "" });
  });

  // #454: the Highlights connection menu names the provider a connection talks to.
  it("labels a connection by its provider preset, else by the host of its base URL, else by its command", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "ask.json"), JSON.stringify({
      v: 2,
      profiles: [
        { id: "grok", command: "ask", answerer: "builtin", enabled: true, model: "grok-4", preset: "xai" },
        { id: "ember", command: "ask", answerer: "builtin", enabled: true, model: "muse-ember-1.1", preset: "custom", baseUrl: "https://api.meta.example/v1/chat/completions" },
        { id: "ollama", command: "ask", answerer: "builtin", enabled: true, model: "llama3", preset: "custom", baseUrl: " http://localhost:11434/v1/chat/completions " },
        { id: "nourl", command: "nourl", answerer: "builtin", enabled: true, model: "m", preset: "custom", baseUrl: "" },
        { id: "badurl", command: "bad", answerer: "builtin", enabled: true, model: "m", preset: "custom", baseUrl: "meta.example/v1 (no scheme)" },
      ],
    }));

    const rows = readAskConnections(dir);
    expect(rows.map((row) => [row.id, row.label])).toEqual([
      // 1. A named provider preset.
      ["grok", "xAI"],
      // 2. A custom preset names no provider; the host of its base URL does.
      ["ember", "api.meta.example"],
      // A port is part of the host: it is what tells one local server from another.
      ["ollama", "localhost:11434"],
      // 3. No base URL to read a host from: the chat command.
      ["nourl", "nourl"],
      ["badurl", "bad"],
    ]);
    // The label is the host and nothing more of the endpoint.
    expect(JSON.stringify(rows.map((row) => row.label))).not.toMatch(/https?:|\/v1|completions/);
  });

  it("falls back to the first enabled builtin profile for an empty or stale id and lists summaries only", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "ask.json"), JSON.stringify({
      v: 2,
      profiles: [
        { id: "meta", command: "meta", answerer: "builtin", enabled: true, model: "ember", preset: "xai" },
        { id: "local", command: "local", answerer: "builtin", enabled: true, model: "local-model", preset: "custom", baseUrl: "https://local.test/chat" },
      ],
    }));
    fs.writeFileSync(path.join(dir, "ask-keys.json"), JSON.stringify({ v: 1, keys: { meta: FAKE_KEY } }));

    const connections = askHighlightsConnections(() => dir);
    expect(connections.resolve("")?.id).toBe("meta");
    expect(connections.resolve("removed-profile")?.id).toBe("meta");
    expect(connections.resolve("local")?.id).toBe("local");
    expect(connections.resolve("local")?.apiKey).toBe("");
    const summaries = connections.list();
    expect(summaries).toEqual([
      { id: "meta", label: "xAI", model: "ember", hasKey: true },
      { id: "local", label: "local.test", model: "local-model", hasKey: false },
    ]);
    // A summary names the connection by its label and carries nothing else of
    // the endpoint: no scheme and no path, and no key.
    expect(JSON.stringify(summaries)).not.toContain("https://");
    expect(JSON.stringify(summaries)).not.toContain("/chat");
    expect(JSON.stringify(summaries)).not.toContain(FAKE_KEY);
  });
});
