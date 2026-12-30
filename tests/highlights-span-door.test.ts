import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultHighlights, type HighlightsSettings } from "../src/shared/highlights";
import type { ShortlistCandidate, ShortlistSegment } from "../src/shared/highlights-shortlist";
import type { AskFetchResult } from "../src/main/ask-service";
import type { HighlightsConnection, HighlightsConnections } from "../src/main/highlights/connections";
import { emptySteps } from "../src/main/highlights/job-store";
import { HighlightsService } from "../src/main/highlights/service";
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

const TRANSCRIPT: ShortlistSegment[] = [
  { start: 0, end: 8, text: "before the joke", words: [{ start: 0, end: 1, word: "before" }] },
  { start: 12, end: 30, text: "that joke landed", words: [{ start: 12, end: 13, word: "that" }, { start: 13, end: 14, word: "joke" }] },
  { start: 62, end: 95, text: "and then the payoff", words: [{ start: 62, end: 63, word: "and" }, { start: 90, end: 91, word: "payoff" }] },
];

const dirs: string[] = [];
const services: HighlightsService[] = [];

afterEach(() => {
  services.length = 0;
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-span-"));
  dirs.push(dir);
  return dir;
}

function connection(): HighlightsConnection {
  return {
    id: "meta",
    label: "meta",
    model: "profile-model",
    endpoint: ENDPOINT,
    apiKey: FAKE_KEY,
    hasKey: true,
  };
}

function connectionsFor(item: HighlightsConnection): HighlightsConnections {
  return {
    list: () => [{ id: item.id, label: item.label, model: item.model, hasKey: true }],
    resolve: () => ({ ...item, hasKey: true }),
  };
}

function settings(): HighlightsSettings {
  return {
    ...defaultHighlights(),
    selectionModel: { connectionId: "meta", model: "Ember 1.1" },
    titlingModel: { connectionId: "meta", model: "Ember 1.1" },
  };
}

function reply(content: string, status = 200): AskFetchResult {
  return { status, json: { choices: [{ message: { content } }] }, timedOut: false };
}

function timeout(): AskFetchResult {
  return { status: null, json: null, timedOut: true };
}

type PromptKind = "span" | "summary" | "refinement" | "candidate" | "other";

function promptKind(body: Record<string, unknown>): PromptKind {
  const messages = body.messages as { role: string; content: string }[] | undefined;
  const system = messages?.[0]?.content ?? "";
  if (system.includes("reading the recording's transcript")) return "span";
  if (system.includes("summarise part of a stream recording")) return "summary";
  if (system.includes("refine the boundaries")) return "refinement";
  if (system.toLowerCase().includes("choose highlight moments")) return "candidate";
  return "other";
}

function writeSingleRun(configDir: string): { runId: string; runDir: string } {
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
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(runDir, "probe.json"), JSON.stringify({ durationMs: 1_000_000 }));
  fs.writeFileSync(path.join(runDir, "scan.json"), JSON.stringify({
    peaks: [
      { start: 10, end: 11, db: -20 },
      { start: 11, end: 12, db: -10 },
      { start: 60, end: 61, db: -30 },
    ],
    silence: [],
    scenes: [5, 35],
  }));
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ candidates: CANDIDATES }));
  fs.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({ segments: TRANSCRIPT }));
  return { runId, runDir };
}

function singleHarness(replyFor: (body: Record<string, unknown>) => AskFetchResult): {
  service: HighlightsService;
  runId: string;
  runDir: string;
  calls: { body: Record<string, unknown> }[];
  logs: string[];
} {
  const configDir = tempDir();
  const { runId, runDir } = writeSingleRun(configDir);
  const calls: { body: Record<string, unknown> }[] = [];
  const logs: string[] = [];
  const service = new HighlightsService({
    configDir,
    settings,
    connections: connectionsFor(connection()),
    fetchCompletion: async (input) => {
      calls.push({ body: input.body });
      return replyFor(input.body as Record<string, unknown>);
    },
    now: () => 4_000,
    log: (message) => logs.push(message),
  });
  services.push(service);
  return { service, runId, runDir, calls, logs };
}

describe("event-span door (#903B)", () => {
  it("lands a selection with a pick longer than 90 seconds", async () => {
    const h = singleHarness((body) => {
      const kind = promptKind(body);
      if (kind === "span") return reply(JSON.stringify({ spans: [{ startSec: 10, endSec: 700, reason: "the whole boss fight" }] }));
      if (kind === "refinement") return reply(JSON.stringify({ startSec: 12, endSec: 698 }));
      return reply(JSON.stringify({ picks: [] }));
    });

    const outcome = await h.service.proposeSelection(h.runId);
    if ("parked" in outcome) throw new Error("expected a landed proposal");
    expect(outcome.selection.picks).toEqual([{ startSec: 12, endSec: 698 }]);
    expect(outcome.selection.picks[0]!.endSec - outcome.selection.picks[0]!.startSec).toBeGreaterThan(90);
    expect(outcome.proposal.selection?.picks).toEqual([
      { startSec: 12, endSec: 698, reason: "the whole boss fight" },
    ]);
    expect(h.calls.map((call) => promptKind(call.body))).toEqual(["span", "refinement"]);
    expect(h.logs.some((line) => line.includes("transcript door:"))).toBe(true);
  });

  it("stops loudly when the model call fails instead of running the script picker", async () => {
    const h = singleHarness((body) => {
      if (promptKind(body) === "span") return timeout();
      return reply(JSON.stringify({ picks: [{ candidateIndex: 1, startSec: 62, endSec: 95, reason: "the payoff" }] }));
    });

    await expect(h.service.proposeSelection(h.runId)).rejects.toThrow(/did not answer in time/);
    // The candidate door never runs: the failure is surfaced, not papered over.
    expect(h.calls.map((call) => promptKind(call.body))).toEqual(["span"]);
    expect(h.logs.some((line) => line.includes("fell back to the candidate door"))).toBe(false);
    expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);
  });

  it("stops loudly when the span reply names no usable span, without falling back", async () => {
    const h = singleHarness((body) => {
      if (promptKind(body) === "span") return reply(JSON.stringify({ spans: [{ startSec: 10, endSec: 15, reason: "too short" }] }));
      return reply("not json");
    });
    await expect(h.service.proposeSelection(h.runId)).rejects.toThrow(/did not return a usable pick/);
    expect(h.calls.map((call) => promptKind(call.body))).toEqual(["span"]);
    expect(fs.existsSync(path.join(h.runDir, "selection.json"))).toBe(false);
  });

  it("never takes the span path on a compilation", async () => {
    const configDir = tempDir();
    const runId = "run-1";
    const runDir = path.join(configDir, "highlights", "runs", runId);
    const s1Dir = path.join(runDir, "sources", "s1");
    const s2Dir = path.join(runDir, "sources", "s2");
    fs.mkdirSync(s1Dir, { recursive: true });
    fs.mkdirSync(s2Dir, { recursive: true });
    const manifest: JobManifest = {
      version: 3,
      runId,
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 0 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 0 } },
      ],
      createdAt: 1_000,
      updatedAt: 2_000,
      step: "shortlist",
      steps: { ...emptySteps(), shortlist: { status: "done" } },
      heartbeat: 2_000,
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
    };
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    const rows = (sourceKey?: string): ShortlistCandidate[] => [{
      startSec: 10,
      endSec: 40,
      score: 0.5,
      reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 },
      seeds: ["loudness"],
      ...(sourceKey ? { sourceKey } : {}),
    }];
    fs.writeFileSync(path.join(s1Dir, "candidates.json"), JSON.stringify({ candidates: rows() }));
    fs.writeFileSync(path.join(s2Dir, "candidates.json"), JSON.stringify({ candidates: rows("s2") }));
    fs.writeFileSync(path.join(s1Dir, "transcript.json"), JSON.stringify({ segments: [{ start: 0, end: 40, text: "a", words: [] }] }));
    fs.writeFileSync(path.join(s2Dir, "transcript.json"), JSON.stringify({ segments: [{ start: 0, end: 40, text: "b", words: [] }] }));
    fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ candidates: [...rows(), ...rows("s2")] }));

    const calls: { body: Record<string, unknown> }[] = [];
    const service = new HighlightsService({
      configDir,
      settings,
      connections: connectionsFor(connection()),
      fetchCompletion: async (input) => {
        calls.push({ body: input.body as Record<string, unknown> });
        return reply(JSON.stringify({
          picks: [
            { source: "a.mp4", candidateIndex: 0, startSec: 10, endSec: 40, reason: "a" },
            { source: "b.mp4", candidateIndex: 0, startSec: 10, endSec: 40, reason: "b" },
          ],
        }));
      },
      now: () => 4_000,
    });
    services.push(service);

    const outcome = await service.proposeSelection(runId);
    if ("parked" in outcome) throw new Error("expected a landed proposal");
    expect(outcome.selection.picks).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(calls[0] && promptKind(calls[0].body)).toBe("candidate");
  });

  it("sends taste examples from earlier runs of the same recording to the span prompt only", async () => {
    const h = singleHarness((body) => {
      const kind = promptKind(body);
      if (kind === "span") return reply(JSON.stringify({ spans: [{ startSec: 10, endSec: 200, reason: "kept" }] }));
      if (kind === "refinement") return reply(JSON.stringify({ startSec: 10, endSec: 200 }));
      return reply(JSON.stringify({ picks: [] }));
    });

    // A prior run of the same recording: one kept candidate, one cut candidate.
    const priorId = "run-0";
    const priorDir = path.join(path.dirname(h.runDir), priorId);
    fs.mkdirSync(priorDir, { recursive: true });
    fs.writeFileSync(path.join(priorDir, "job.json"), JSON.stringify({
      version: 3,
      runId: priorId,
      sources: [{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 0 } }],
      createdAt: 500,
      updatedAt: 600,
      step: "shortlist",
      steps: { ...emptySteps(), shortlist: { status: "done" } },
      heartbeat: 600,
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 600 },
    }));
    fs.writeFileSync(path.join(priorDir, "candidates.json"), JSON.stringify({ candidates: [
      { startSec: 10, endSec: 40, score: 0.8, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
      { startSec: 200, endSec: 230, score: 0.1, reasons: { loudness: 0, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
    ] }));
    fs.writeFileSync(path.join(priorDir, "selection.json"), JSON.stringify({ version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 600 }));
    fs.writeFileSync(path.join(priorDir, "transcript.json"), JSON.stringify({ segments: [
      { start: 10, end: 40, text: "the keep", words: [] },
      { start: 200, end: 230, text: "the cut", words: [] },
    ] }));

    await h.service.proposeSelection(h.runId);
    const span = h.calls.find((call) => promptKind(call.body) === "span");
    expect(span).toBeDefined();
    const user = (span!.body.messages as { role: string; content: string }[])[1]?.content ?? "";
    expect(user).toContain("Kept: 0:10–0:40 — the keep");
    expect(user).toContain("Cut: 3:20–3:50 — the cut");
  });
});
