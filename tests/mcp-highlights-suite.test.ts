import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { McpService } from "../src/main/mcp-service";
import {
  candidateIdFor,
  createMcpRouteHandler,
  mediaIdForPath,
  syncMcpRoute,
  type McpConfirmer,
  type McpReadDesk,
} from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { defaultHighlights } from "../src/shared/highlights";
import { HIGHLIGHTS_READ_TOOL_NAMES, HIGHLIGHTS_RUN_READ_TOOL_NAMES, READ_TOOL_NAMES } from "../src/shared/mcp-tools";
import { toolClass } from "../src/shared/mcp-policy";
import { defaultReview, type ReviewState } from "../src/shared/highlights-review";
import type { ShortlistCandidate } from "../src/shared/highlights-shortlist";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

const RUN = "run-1";
const CANDIDATE_A = candidateIdFor(RUN, { startSec: 10, endSec: 40 });
const CANDIDATE_B = candidateIdFor(RUN, { startSec: 50, endSec: 80 });
const SOURCE_PATH = "/Users/alice/Recordings/Secret Folder/stream.mp4";
/** The id is secret-derived, so it is read after the store that owns the install has loaded. */
const sourceId = () => mediaIdForPath(SOURCE_PATH);

interface RawRun {
  runId: string;
  sourcePath: string;
  sourceName: string;
  sourceKind: "file" | "twitch-vod";
  createdAt: number;
  step: string;
  status: string;
  heartbeat: number;
  stepDetail?: string;
  report?: Record<string, unknown>;
}

interface RawReview {
  runId: string;
  state: ReviewState;
  reelTitleLine: string;
  vodTitleLine: string;
  previews: string[];
  outputs: { reel: string } | null;
  chosenThumbnail: "option-a" | "option-b" | null;
  thumbnails: { "option-a": string | null; "option-b": string | null };
  reviewError?: string;
  renderError?: string;
}

function review(state: ReviewState, over: Partial<RawReview> = {}): RawReview {
  return { ...defaultReview(1), runId: RUN, state, previews: [], outputs: null, chosenThumbnail: null, thumbnails: { "option-a": null, "option-b": null }, ...over };
}

function run(status: string, over: Partial<RawRun> = {}): RawRun {
  return { runId: RUN, sourcePath: SOURCE_PATH, sourceName: "stream.mp4", sourceKind: "file", createdAt: 10, step: "shortlist", status, heartbeat: 20, ...over };
}

function candidates(): ShortlistCandidate[] {
  return [
    { startSec: 10, endSec: 40, score: 0.8, reasons: { loudness: 0.7, chat: 0.2, events: 0.1, keywords: 0.4 }, seeds: ["loudness"] },
    { startSec: 50, endSec: 80, score: 0.6, reasons: { loudness: 0.3, chat: 0.5, events: 0.2, keywords: 0 }, seeds: ["signal"] },
  ];
}

interface Fake {
  desk: McpReadDesk;
  runs: Map<string, RawRun>;
  reviews: Map<string, RawReview>;
  selections: Map<string, { version: 1; picks: { startSec: number; endSec: number }[]; updatedAt: number }>;
  sources: { folder: string; files: { name: string; path: string; sizeBytes: number; modifiedAt: number; hasSignals: boolean }[] };
  start: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  retry: ReturnType<typeof vi.fn>;
  discard: ReturnType<typeof vi.fn>;
  saveSelection: ReturnType<typeof vi.fn>;
  propose: ReturnType<typeof vi.fn>;
  draftTitles: ReturnType<typeof vi.fn>;
  startReview: ReturnType<typeof vi.fn>;
  approve: ReturnType<typeof vi.fn>;
  reject: ReturnType<typeof vi.fn>;
  render: ReturnType<typeof vi.fn>;
  generateThumbs: ReturnType<typeof vi.fn>;
  chooseThumb: ReturnType<typeof vi.fn>;
  saveSettings: ReturnType<typeof vi.fn>;
  setPreferences: (value: string) => void;
}

function fake(over: { run?: RawRun | null; review?: RawReview | null } = {}): Fake {
  const runs = new Map<string, RawRun>();
  const reviews = new Map<string, RawReview>();
  const selections = new Map<string, { version: 1; picks: { startSec: number; endSec: number }[]; updatedAt: number }>();
  if (over.run !== null) runs.set(RUN, over.run ?? run("success"));
  if (over.review !== null) reviews.set(RUN, over.review ?? review("draft"));

  const start = vi.fn(async (sourcePath: string) => {
    const created = run("running", { sourcePath });
    runs.set(RUN, created);
    return created;
  });
  const cancel = vi.fn(async (runId: string) => {
    const row = runs.get(runId);
    if (!row) throw new Error("That run could not be found.");
    const next = { ...row, status: "cancelled" };
    runs.set(runId, next);
    return next;
  });
  const retry = vi.fn(async (runId: string) => {
    const row = runs.get(runId);
    if (!row) throw new Error("That run could not be found.");
    return row;
  });
  const discard = vi.fn((runId: string) => {
    runs.delete(runId);
  });
  const saveSelection = vi.fn(async (runId: string, picks: { startSec: number; endSec: number }[]) => {
    const saved = { version: 1 as const, picks, updatedAt: 100 };
    selections.set(runId, saved);
    return saved;
  });
  const propose = vi.fn(async () => ({
    selection: { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 100 },
    proposal: {
      version: 1,
      selection: { connectionLabel: "Ask", model: "grok-4.7", createdAt: 100, picks: [{ startSec: 10, endSec: 40, reason: "the payoff" }] },
    },
  }));
  const draftTitles = vi.fn(async () => ({
    version: 1,
    titling: { connectionLabel: "Ask", model: "grok-4.7", createdAt: 100, titles: ["One"], reelThumbnailLines: ["R"], vodThumbnailLines: ["V"] },
  }));
  const startReview = vi.fn(async (runId: string) => reviews.get(runId) ?? review("in-review"));
  const approve = vi.fn(async (runId: string) => {
    const next = review("approved");
    reviews.set(runId, next);
    return next;
  });
  const reject = vi.fn(async (runId: string) => {
    const next = review("draft");
    reviews.set(runId, next);
    return next;
  });
  const render = vi.fn(async (runId: string) => {
    const next = review("rendered");
    reviews.set(runId, next);
    return next;
  });
  const generateThumbs = vi.fn(async (runId: string, input: { reelTitleLine: string; vodTitleLine: string }) => {
    const next = review("draft", {
      reelTitleLine: input.reelTitleLine,
      vodTitleLine: input.vodTitleLine,
      thumbnails: { "option-a": "/Users/alice/run/thumbnails/option-a.jpg", "option-b": "/Users/alice/run/thumbnails/option-b.jpg" },
    });
    reviews.set(runId, next);
    return next;
  });
  const chooseThumb = vi.fn(async (runId: string, option: "option-a" | "option-b") => {
    const current = reviews.get(runId) ?? review("draft");
    const next = { ...current, chosenThumbnail: option };
    reviews.set(runId, next);
    return next;
  });
  let aiPreferences = "";
  const saveSettings = vi.fn(async (patch: unknown) => {
    const row = patch as { highlights?: { aiPreferences?: unknown } };
    if (typeof row.highlights?.aiPreferences === "string") aiPreferences = row.highlights.aiPreferences;
    return { highlights: { ...defaultHighlights(), aiPreferences } };
  });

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
    highlightsSettings: () => ({
      ...defaultHighlights(),
      sourceFolder: "/Users/alice/Recordings",
      exportFolder: "/Users/alice/Exports",
      autoPrepare: true,
      aiPreferences,
      selectionModel: { connectionId: "ask", model: "grok-4.7" },
      titlingModel: { connectionId: "ask", model: "" },
    }),
    highlightsRuns: () => [...runs.values()],
    highlightsRun: (runId) => {
      const row = runs.get(runId);
      if (!row) throw new Error("That run could not be found.");
      return row;
    },
    highlightsSources: () => ({
      folder: "/Users/alice/Recordings",
      files: [{ name: "stream.mp4", path: SOURCE_PATH, sizeBytes: 1024, modifiedAt: 30, hasSignals: true }],
    }),
    highlightsCandidateList: (runId) => {
      if (!runs.has(runId)) throw new Error("That run could not be found.");
      return candidates();
    },
    highlightsCandidates: async (runId) => ({
      runId,
      durationSec: 120,
      candidates: candidates().map((candidate) => ({
        ...candidate,
        transcript: "hello /Users/alice/Recordings/secret.txt",
        thumbnail: { mime: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) },
      })),
    }),
    highlightsTranscript: (runId, page) => {
      const rows = Array.from({ length: 70 }, (_, index) => ({
        sourceKey: "s2",
        sourceName: "Second /Users/alice/Recordings/secret.mp4",
        startSec: index,
        endSec: index + 1,
        text: `line ${index} /Users/alice/Recordings/secret.txt`,
      }));
      const pageCount = 2;
      const bounded = Math.min(Math.max(1, page), pageCount);
      const start = (bounded - 1) * 60;
      return {
        runId,
        page: bounded,
        pageCount,
        hasMore: bounded < pageCount,
        durationSec: 70,
        segments: rows.slice(start, start + 60),
      };
    },
    highlightsSelection: (runId) => selections.get(runId) ?? { version: 1, picks: [], updatedAt: 0 },
    highlightsProposal: () => ({
      version: 1,
      selection: {
        connectionLabel: "Ask /Users/alice/no",
        model: "grok-4.7",
        createdAt: 5,
        picks: [{ startSec: 10, endSec: 40, reason: "see https://evil.example/a and /Users/alice/x" }],
      },
      titling: { connectionLabel: "Ask", model: "grok-4.7", createdAt: 6, titles: ["Title /Users/alice/x"], reelThumbnailLines: ["R"], vodThumbnailLines: ["V"] },
    }),
    highlightsReview: (runId) => reviews.get(runId) ?? review("draft"),
    highlightsModelTarget: () => ({ connectionLabel: "Ask", model: "grok-4.7" }),
    // These runs use a model for both steps, the brain they had before agent mode (#539).
    highlightsBrains: () => ({ selection: "model", titling: "model" }),
    startHighlightRun: start,
    cancelHighlightRun: cancel,
    retryHighlightRun: retry,
    discardHighlightRun: discard,
    saveHighlightsSelection: saveSelection,
    proposeHighlightsSelection: propose,
    draftHighlightsTitles: draftTitles,
    startHighlightsReview: startReview,
    approveHighlightsReview: approve,
    rejectHighlightsReview: reject,
    renderHighlightsReview: render,
    generateHighlightsThumbnails: generateThumbs,
    chooseHighlightsThumbnail: chooseThumb,
    saveSettings,
  };

  return {
    desk,
    runs,
    reviews,
    selections,
    sources: { folder: "/Users/alice/Recordings", files: [{ name: "stream.mp4", path: SOURCE_PATH, sizeBytes: 1024, modifiedAt: 30, hasSignals: true }] },
    start,
    cancel,
    retry,
    discard,
    saveSelection,
    propose,
    draftTitles,
    startReview,
    approve,
    reject,
    render,
    generateThumbs,
    chooseThumb,
    saveSettings,
    setPreferences: (value: string) => { aiPreferences = value; },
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

async function raw(port: number, token: string, method: string, params: unknown = {}): Promise<unknown> {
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
  const response = await raw(port, token, "tools/call", { name, arguments: args }) as { status: number; body: unknown };
  expect(response.status).toBe(200);
  return toolText(response.body);
}

async function start(
  read: McpReadDesk,
  confirm: McpConfirmer = async () => "allow",
  grants: Parameters<McpStore["setGrants"]>[1] = { highlights: true, deletes: true },
): Promise<{ port: number; token: string; store: McpStore; audit: McpAudit }> {
  const dir = tempDir("cleric-mcp-highlights-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  const id = store.state().tokens[0]?.id ?? "";
  await store.setGrants(id, grants);
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: read,
    tokens: () => store.records(),
    log,
    version: "0.38.0",
    confirm,
    audit,
  }));
  const port = await server.start(0);
  return { port, token: created.secret, store, audit };
}

describe("highlights reads", () => {
  it("lists the runs and one run's report with every path reduced to a file name", async () => {
    const f = fake({
      run: run("failed", {
        stepDetail: "ffmpeg failed at /Users/alice/Recordings/Secret Folder/stream.mp4",
        report: {
          status: "failed",
          summary: "The run failed at /Users/alice/Recordings/Secret Folder/stream.mp4",
          artifacts: { shortlist: "/Users/alice/runs/run-1/candidates.json", bogus: "/Users/alice/secret" },
          finishedAt: 40,
          failedStep: "scan",
          reason: "see https://evil.example/a",
        },
      }),
    });
    const started = await start(f.desk);
    const runs = await call(started.port, started.token, "highlights_runs_read");
    expect(runs).toContain(RUN);
    expect(runs).toContain("stream.mp4");
    expect(runs).not.toContain("/Users/alice");
    const one = await call(started.port, started.token, "highlights_run_read", { runId: RUN });
    expect(one).toContain("candidates.json");
    expect(one).toContain("scan");
    expect(one).not.toContain("/Users/alice");
    expect(one).not.toContain("https://evil.example/a");
    expect(one).not.toContain("bogus");
  });

  it("lists sources by id and name, never the folder or a path", async () => {
    const f = fake();
    const started = await start(f.desk);
    const text = await call(started.port, started.token, "highlights_sources_read");
    const parsed = JSON.parse(text) as { folderSet: boolean; sources: { id: string; name: string }[] };
    expect(parsed.folderSet).toBe(true);
    expect(parsed.sources[0]?.name).toBe("stream.mp4");
    expect(parsed.sources[0]?.id).toMatch(/^[a-f0-9]{16}$/);
    expect(text).not.toContain("Recordings");
    expect(text).not.toContain("/Users/alice");
  });

  it("rebuilds candidates without frame bytes or paths and scrubs the transcript", async () => {
    const f = fake();
    const started = await start(f.desk);
    const text = await call(started.port, started.token, "highlights_candidates_read", { runId: RUN });
    const parsed = JSON.parse(text) as { candidates: { id: string; hasFrame: boolean; transcript: string }[] };
    expect(parsed.candidates[0]?.id).toBe(CANDIDATE_A);
    expect(parsed.candidates[0]?.hasFrame).toBe(true);
    expect(parsed.candidates[0]?.transcript).not.toContain("/Users/alice");
    expect(text).not.toContain("bytes");
    expect(text).not.toContain("/Users/alice");
  });

  it("reads the transcript in bounded pages with no path, and lists the tool as a read", async () => {
    const f = fake();
    const started = await start(f.desk);
    const firstText = await call(started.port, started.token, "highlights_transcript_read", { runId: RUN });
    const first = JSON.parse(firstText) as {
      page: number;
      pageCount: number;
      hasMore: boolean;
      segments: { sourceKey?: string; sourceName?: string; startSec: number; endSec: number; text: string }[];
    };
    expect(first.page).toBe(1);
    expect(first.pageCount).toBe(2);
    expect(first.hasMore).toBe(true);
    expect(first.segments).toHaveLength(60);
    expect(first.segments[0]?.sourceKey).toBe("s2");
    expect(first.segments[0]?.text).not.toContain("/Users/alice");
    expect(firstText).not.toContain("/Users/alice");

    const secondText = await call(started.port, started.token, "highlights_transcript_read", { runId: RUN, page: 2 });
    const second = JSON.parse(secondText) as { page: number; hasMore: boolean; segments: unknown[] };
    expect(second.page).toBe(2);
    expect(second.hasMore).toBe(false);
    expect(second.segments).toHaveLength(10);

    expect(await call(started.port, started.token, "highlights_transcript_read", { runId: RUN, page: 0 }))
      .toBe("The transcript page must be a whole number from 1.");
    expect(await call(started.port, started.token, "highlights_transcript_read", { runId: RUN, extra: 1 }))
      .toBe("That call is refused.");

    // The policy lists it as a read tool, and it is one any token may call.
    expect(READ_TOOL_NAMES).toContain("highlights_transcript_read");
    expect(HIGHLIGHTS_READ_TOOL_NAMES).toContain("highlights_transcript_read");
    expect(HIGHLIGHTS_RUN_READ_TOOL_NAMES).toContain("highlights_transcript_read");
    expect(toolClass("highlights_transcript_read")).toBe("read");
  });

  it("reads the saved selection as ordered ranges and nothing else", async () => {
    const f = fake();
    f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }, { startSec: 50, endSec: 80 }], updatedAt: 9 });
    const started = await start(f.desk);
    const text = await call(started.port, started.token, "highlights_selection_read", { runId: RUN });
    expect(JSON.parse(text)).toEqual({
      runId: RUN,
      updatedAt: 9,
      picks: [
        { startSec: 10, endSec: 40, durationSec: 30 },
        { startSec: 50, endSec: 80, durationSec: 30 },
      ],
    });
    // The read takes one run id and refuses anything else.
    expect(await call(started.port, started.token, "highlights_selection_read", { runId: RUN, extra: 1 })).toBe("That call is refused.");
  });

  it("rebuilds the proposal, review, and settings with no path or folder value", async () => {
    const f = fake({
      review: review("in-review", {
        reelTitleLine: "Reel /Users/alice/x",
        vodTitleLine: "VOD https://evil.example/a",
        previews: ["/Users/alice/run/previews/one.mp4"],
        outputs: { reel: "/Users/alice/run/reel.mp4" },
        thumbnails: { "option-a": "/Users/alice/run/thumbnails/option-a.jpg", "option-b": null },
        renderError: "failed at /Users/alice/run/reel.mp4",
      }),
    });
    const started = await start(f.desk);
    for (const [name, args] of [
      ["highlights_proposal_read", { runId: RUN }],
      ["highlights_review_read", { runId: RUN }],
      ["highlights_settings_read", {}],
    ] as const) {
      const text = await call(started.port, started.token, name, args);
      expect(text, name).not.toContain("/Users/alice");
      expect(text, name).not.toContain("https://evil.example/a");
    }
    const settings = JSON.parse(await call(started.port, started.token, "highlights_settings_read")) as Record<string, unknown>;
    expect(settings.sourceFolderSet).toBe(true);
    expect(settings).not.toHaveProperty("sourceFolder");
    expect(settings).not.toHaveProperty("exportFolder");
    expect(settings).not.toHaveProperty("autoPrepareOfferSeen");
    expect(settings).not.toHaveProperty("reelBuildOfferSeen");
    const reviewView = JSON.parse(await call(started.port, started.token, "highlights_review_read", { runId: RUN })) as { previews: string[]; outputs: { reel: string } | null; thumbnails: Record<string, string | null> };
    expect(reviewView.previews).toEqual(["one.mp4"]);
    expect(reviewView.outputs?.reel).toBe("reel.mp4");
    expect(reviewView.thumbnails["option-a"]).toBe("option-a.jpg");
  });

  it("returns the stored AI preferences text in full (#633)", async () => {
    const f = fake();
    f.setPreferences("Title every episode as 'Game — Moment'. Keep thumbnail lines short.");
    const started = await start(f.desk);
    const settings = JSON.parse(await call(started.port, started.token, "highlights_settings_read")) as { aiPreferences: string };
    expect(settings.aiPreferences).toBe("Title every episode as 'Game — Moment'. Keep thumbnail lines short.");
  });

  it("refuses a run read with no id or an extra key", async () => {
    const f = fake();
    const started = await start(f.desk);
    expect(await call(started.port, started.token, "highlights_run_read", {})).toBe("That run could not be found.");
    expect(await call(started.port, started.token, "highlights_run_read", { runId: RUN, extra: 1 })).toBe("That call is refused.");
  });
});

describe("highlights state checks at both checkpoints", () => {
  it("refuses every action in a wrong state before the dialog", async () => {
    const f = fake({ run: run("cancelled"), review: review("rendered") });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const cases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ["highlights_run_cancel", { runId: RUN }],
      ["highlights_run_retry", { runId: RUN }],
      ["highlights_review_start", { runId: RUN }],
      ["highlights_review_render", { runId: RUN }],
      ["highlights_review_approve", { runId: RUN }],
      ["highlights_review_reject", { runId: RUN }],
      ["highlights_thumbnail_choose", { runId: RUN, option: "option-a" }],
    ];
    for (const [name, args] of cases) {
      const text = await call(started.port, started.token, name, args);
      expect(text, name).toMatch(/not running|not stopped|already started|cannot be rejected|already|Approve|Review|Generate/);
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(f.startReview).not.toHaveBeenCalled();
    expect(f.render).not.toHaveBeenCalled();
    expect(f.approve).not.toHaveBeenCalled();
    expect(f.reject).not.toHaveBeenCalled();
    expect(f.chooseThumb).not.toHaveBeenCalled();
  });

  it("re-checks at dispatch and refuses when the state changed during the dialog", async () => {
    const cases: ReadonlyArray<{
      name: string;
      args: Record<string, unknown>;
      setup: (f: Fake) => void;
      mutate: (f: Fake) => void;
      called: (f: Fake) => ReturnType<typeof vi.fn>;
    }> = [
      {
        name: "highlights_run_cancel",
        args: { runId: RUN },
        setup: (f) => { f.runs.set(RUN, run("running")); },
        mutate: (f) => { f.runs.set(RUN, run("success")); },
        called: (f) => f.cancel,
      },
      {
        name: "highlights_run_retry",
        args: { runId: RUN },
        setup: (f) => { f.runs.set(RUN, run("failed")); },
        mutate: (f) => { f.runs.set(RUN, run("running")); },
        called: (f) => f.retry,
      },
      {
        name: "highlights_run_discard",
        args: { runId: RUN },
        setup: (f) => { f.runs.set(RUN, run("success", { report: { status: "success", summary: "done", artifacts: {}, finishedAt: 3 } })); },
        mutate: (f) => { f.runs.set(RUN, run("running")); },
        called: (f) => f.discard,
      },
      {
        name: "highlights_review_start",
        args: { runId: RUN },
        setup: (f) => { f.runs.set(RUN, run("success")); f.reviews.set(RUN, review("draft")); f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 }); },
        mutate: (f) => { f.reviews.set(RUN, review("in-review")); },
        called: (f) => f.startReview,
      },
      {
        name: "highlights_review_approve",
        args: { runId: RUN },
        setup: (f) => { f.runs.set(RUN, run("success")); f.reviews.set(RUN, review("in-review")); f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 }); },
        mutate: (f) => { f.reviews.set(RUN, review("draft")); },
        called: (f) => f.approve,
      },
      {
        name: "highlights_review_reject",
        args: { runId: RUN },
        setup: (f) => { f.runs.set(RUN, run("success")); f.reviews.set(RUN, review("in-review")); },
        mutate: (f) => { f.reviews.set(RUN, review("rendered")); },
        called: (f) => f.reject,
      },
      {
        name: "highlights_review_render",
        args: { runId: RUN },
        setup: (f) => { f.runs.set(RUN, run("success")); f.reviews.set(RUN, review("approved")); f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 }); },
        mutate: (f) => { f.reviews.set(RUN, review("in-review")); },
        called: (f) => f.render,
      },
      {
        name: "highlights_selection_save",
        args: { runId: RUN, candidateIds: [CANDIDATE_A] },
        setup: (f) => { f.runs.set(RUN, run("success")); f.reviews.set(RUN, review("draft")); },
        mutate: (f) => { f.reviews.set(RUN, review("in-review")); },
        called: (f) => f.saveSelection,
      },
      {
        name: "highlights_propose_selection",
        args: { runId: RUN },
        setup: (f) => { f.runs.set(RUN, run("success")); f.reviews.set(RUN, review("draft")); },
        mutate: (f) => { f.reviews.set(RUN, review("in-review")); },
        called: (f) => f.propose,
      },
      {
        name: "highlights_titles_draft",
        args: { runId: RUN },
        setup: (f) => { f.runs.set(RUN, run("success")); f.reviews.set(RUN, review("draft")); f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 }); },
        mutate: (f) => { f.reviews.set(RUN, review("in-review")); },
        called: (f) => f.draftTitles,
      },
      {
        name: "highlights_thumbnail_generate",
        args: { runId: RUN, reelTitleLine: "Reel", vodTitleLine: "VOD" },
        setup: (f) => { f.runs.set(RUN, run("success")); f.reviews.set(RUN, review("draft")); f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 }); },
        mutate: (f) => { f.selections.set(RUN, { version: 1, picks: [], updatedAt: 2 }); },
        called: (f) => f.generateThumbs,
      },
      {
        name: "highlights_thumbnail_choose",
        args: { runId: RUN, option: "option-a" },
        setup: (f) => { f.runs.set(RUN, run("success")); f.reviews.set(RUN, review("in-review", { thumbnails: { "option-a": "option-a.jpg", "option-b": null } })); },
        mutate: (f) => { f.reviews.set(RUN, review("in-review", { thumbnails: { "option-a": null, "option-b": null } })); },
        called: (f) => f.chooseThumb,
      },
    ];
    for (const item of cases) {
      const f = fake({ run: null, review: null });
      item.setup(f);
      const confirm = vi.fn<McpConfirmer>(async () => {
        item.mutate(f);
        return "allow";
      });
      const started = await start(f.desk, confirm);
      const text = await call(started.port, started.token, item.name, item.args);
      expect(text, item.name).not.toContain("\"ok\":true");
      expect(confirm, item.name).toHaveBeenCalledTimes(1);
      expect(item.called(f), item.name).not.toHaveBeenCalled();
    }
  });

  it("refuses each review action from every state it does not accept, before any dialog", async () => {
    type ReviewCase = { name: string; args: Record<string, unknown>; accepts: ReviewState[] };
    const cases: ReviewCase[] = [
      { name: "highlights_review_start", args: { runId: RUN }, accepts: ["draft"] },
      { name: "highlights_review_approve", args: { runId: RUN }, accepts: ["in-review"] },
      { name: "highlights_review_reject", args: { runId: RUN }, accepts: ["in-review", "approved"] },
      { name: "highlights_review_render", args: { runId: RUN }, accepts: ["approved"] },
      { name: "highlights_selection_save", args: { runId: RUN, candidateIds: [CANDIDATE_A] }, accepts: ["draft"] },
      { name: "highlights_propose_selection", args: { runId: RUN }, accepts: ["draft"] },
      { name: "highlights_titles_draft", args: { runId: RUN }, accepts: ["draft"] },
      { name: "highlights_thumbnail_generate", args: { runId: RUN, reelTitleLine: "Reel", vodTitleLine: "VOD" }, accepts: ["draft", "in-review"] },
      { name: "highlights_thumbnail_choose", args: { runId: RUN, option: "option-a" }, accepts: ["draft", "in-review", "approved", "rendered"] },
    ];
    const states: ReviewState[] = ["draft", "in-review", "approved", "rendered"];
    for (const state of states) {
      for (const item of cases) {
        if (item.accepts.includes(state)) continue;
        const f = fake({ run: run("success"), review: review(state, { thumbnails: { "option-a": "option-a.jpg", "option-b": null } }) });
        f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 });
        const confirm = vi.fn<McpConfirmer>(async () => "allow");
        const started = await start(f.desk, confirm);
        const text = await call(started.port, started.token, item.name, item.args);
        expect(text, `${item.name} from ${state}`).not.toContain("\"ok\":true");
        expect(confirm, `${item.name} from ${state}`).not.toHaveBeenCalled();
      }
    }
  });

  it("refuses thumbnail generation once the review is approved or rendered, before any dialog", async () => {
    for (const state of ["approved", "rendered"] as const) {
      const f = fake({ run: run("success"), review: review(state, { thumbnails: { "option-a": "a.jpg", "option-b": "b.jpg" } }) });
      f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 });
      const confirm = vi.fn<McpConfirmer>(async () => "allow");
      const started = await start(f.desk, confirm);
      const text = await call(started.port, started.token, "highlights_thumbnail_generate", { runId: RUN, reelTitleLine: "Hostile", vodTitleLine: "Lines" });
      expect(text, state).toBe("The thumbnails can only be generated before the review is approved.");
      expect(confirm, state).not.toHaveBeenCalled();
      expect(f.generateThumbs, state).not.toHaveBeenCalled();
    }
  });

  it("refuses each run action from every status it does not accept, before any dialog", async () => {
    const statuses = ["running", "success", "partial", "failed", "cancelled", "interrupted"] as const;
    const cases: ReadonlyArray<{ name: string; accepts: readonly string[] }> = [
      { name: "highlights_run_cancel", accepts: ["running"] },
      { name: "highlights_run_retry", accepts: ["failed", "interrupted"] },
      { name: "highlights_run_discard", accepts: ["success", "partial", "failed", "cancelled", "interrupted"] },
    ];
    for (const status of statuses) {
      for (const item of cases) {
        if (item.accepts.includes(status)) continue;
        const withReport = status !== "running";
        const f = fake({
          run: run(status, withReport ? { report: { status, summary: "done", artifacts: {}, finishedAt: 4 } } : {}),
          review: review("draft"),
        });
        f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 });
        const confirm = vi.fn<McpConfirmer>(async () => "allow");
        const started = await start(f.desk, confirm);
        const text = await call(started.port, started.token, item.name, { runId: RUN });
        expect(text, `${item.name} from ${status}`).not.toContain("\"ok\":true");
        expect(confirm, `${item.name} from ${status}`).not.toHaveBeenCalled();
      }
    }
    // A terminal run with no report cannot be discarded either: it is still
    // being written, and the app's own discard refuses it.
    const f = fake({ run: run("success"), review: review("draft") });
    const started = await start(f.desk);
    expect(await call(started.port, started.token, "highlights_run_discard", { runId: RUN })).toBe("Cancel this run before discarding it.");
    expect(f.discard).not.toHaveBeenCalled();
  });

  it("never renders from a non-approved review, and approve starts the render", async () => {
    for (const state of ["draft", "in-review", "rendered"] as const) {
      const f = fake({ run: run("success"), review: review(state) });
      const started = await start(f.desk);
      const text = await call(started.port, started.token, "highlights_review_render", { runId: RUN });
      expect(text).not.toContain("\"ok\":true");
      expect(f.render).not.toHaveBeenCalled();
    }
    const f = fake({ run: run("success"), review: review("in-review") });
    const started = await start(f.desk);
    const text = await call(started.port, started.token, "highlights_review_approve", { runId: RUN });
    expect(text).toContain("\"ok\":true");
    expect(f.approve).toHaveBeenCalledWith(RUN);
    expect(f.render).not.toHaveBeenCalled();
  });

  it("starts a run only on a source id in the listing, checked again at dispatch", async () => {
    const f = fake({ run: null, review: null });
    const started = await start(f.desk);
    expect(await call(started.port, started.token, "highlights_run_start", { sourceId: "0000000000000000" })).toBe("That recording is not in the recordings folder.");
    expect(f.start).not.toHaveBeenCalled();

    let mutated = false;
    const changed = fake({ run: null, review: null });
    const confirm = vi.fn<McpConfirmer>(async () => {
      if (!mutated) {
        mutated = true;
        changed.desk.highlightsSources = () => ({ folder: "", files: [] });
      }
      return "allow";
    });
    const second = await start(changed.desk, confirm);
    const text = await call(second.port, second.token, "highlights_run_start", { sourceId: sourceId() });
    expect(text).toBe("That recording is not in the recordings folder.");
    expect(changed.start).not.toHaveBeenCalled();
  });
});

describe("highlights selection and spend disclosure", () => {
  it("refuses an unknown candidate id before the dialog and at dispatch", async () => {
    const f = fake({ run: run("success"), review: review("draft") });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const text = await call(started.port, started.token, "highlights_selection_save", { runId: RUN, candidateIds: ["ffffffffffffffff"] });
    expect(text).toBe("One of those picks is not a candidate in this run.");
    expect(confirm).not.toHaveBeenCalled();
    expect(f.saveSelection).not.toHaveBeenCalled();

    let mutated = false;
    const g = fake({ run: run("success"), review: review("draft") });
    const change = vi.fn<McpConfirmer>(async () => {
      if (!mutated) {
        mutated = true;
        g.desk.highlightsCandidateList = () => [];
      }
      return "allow";
    });
    const second = await start(g.desk, change);
    const refused = await call(second.port, second.token, "highlights_selection_save", { runId: RUN, candidateIds: [CANDIDATE_A] });
    expect(refused).toBe("One of those picks is not a candidate in this run.");
    expect(g.saveSelection).not.toHaveBeenCalled();
  });

  it("saves the confirmed order and audits the prior and new pick ids", async () => {
    const f = fake({ run: run("success"), review: review("draft") });
    f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 });
    const started = await start(f.desk);
    const text = await call(started.port, started.token, "highlights_selection_save", { runId: RUN, candidateIds: [CANDIDATE_B, CANDIDATE_A] });
    expect(text).toContain("\"ok\":true");
    expect(f.saveSelection).toHaveBeenCalledWith(RUN, [{ startSec: 50, endSec: 80 }, { startSec: 10, endSec: 40 }]);
    const entry = started.audit.recent().find((row) => row.tool === "highlights_selection_save");
    expect(entry?.before).toEqual({ runId: RUN, pickIds: [CANDIDATE_A] });
    expect(entry?.after).toEqual({ runId: RUN, pickIds: [CANDIDATE_B, CANDIDATE_A] });
  });

  it("names the spend and the model in both model-call confirm sentences", async () => {
    for (const name of ["highlights_propose_selection", "highlights_titles_draft"]) {
      const f = fake({ run: run("success"), review: review("draft") });
      f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 });
      const confirm = vi.fn<McpConfirmer>(async () => "deny");
      const started = await start(f.desk, confirm);
      await call(started.port, started.token, name, { runId: RUN });
      const sentence = confirm.mock.calls[0]?.[0].sentence ?? "";
      expect(sentence, name).toContain("spends your model money");
      expect(sentence, name).toContain("Ask");
      expect(sentence, name).toContain("grok-4.7");
    }
  });

  it("audits run and review state before and after", async () => {
    const f = fake({ run: run("running"), review: review("draft") });
    const started = await start(f.desk);
    const text = await call(started.port, started.token, "highlights_run_cancel", { runId: RUN });
    expect(text).toContain("\"ok\":true");
    const cancel = started.audit.recent().find((row) => row.tool === "highlights_run_cancel");
    expect(cancel?.before).toEqual({ runId: RUN, status: "running", step: "shortlist" });
    expect(cancel?.after).toEqual({ runId: RUN, status: "cancelled", step: "shortlist" });

    f.runs.set(RUN, run("success"));
    f.reviews.set(RUN, review("in-review"));
    f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 });
    await call(started.port, started.token, "highlights_review_approve", { runId: RUN });
    const approve = started.audit.recent().find((row) => row.tool === "highlights_review_approve");
    expect(approve?.before).toMatchObject({ runId: RUN, state: "in-review" });
    expect(approve?.after).toMatchObject({ runId: RUN, state: "approved" });
    expect(JSON.stringify(approve)).not.toContain("/Users/alice");
  });
});

describe("highlights AI preferences write (#633)", () => {
  const guide = "Title every episode as 'Game — Moment'. Keep thumbnail lines short.";

  it("hides the write without the Highlights grant and refuses a direct call", async () => {
    const f = fake();
    const started = await start(f.desk, async () => "allow", {});
    const listed = await raw(started.port, started.token, "tools/list") as { body: unknown };
    const tools = (listed.body as { result?: { tools?: { name: string }[] } }).result?.tools ?? [];
    expect(tools.map((tool) => tool.name)).not.toContain("highlights_preferences_save");

    const text = await call(started.port, started.token, "highlights_preferences_save", { aiPreferences: guide });
    expect(text).not.toContain("\"ok\":true");
    expect(f.saveSettings).not.toHaveBeenCalled();
  });

  it("saves a confirmed set through the app's own settings save and audits before and after", async () => {
    const f = fake();
    f.setPreferences("Old guide");
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const text = await call(started.port, started.token, "highlights_preferences_save", { aiPreferences: guide });
    expect(text).toContain("\"ok\":true");
    expect(f.saveSettings).toHaveBeenCalledWith({ highlights: { aiPreferences: guide } });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      `Cursor wants to set the Highlights AI preferences to "${guide}" (guidance for picking and titling).`,
    );
    const entry = started.audit.recent().find((row) => row.tool === "highlights_preferences_save");
    expect(entry?.before).toEqual({ aiPreferences: "Old guide" });
    expect(entry?.after).toEqual({ aiPreferences: guide });
  });

  it("shows a long AI preferences text as an excerpt and its total character count (#808)", async () => {
    const f = fake();
    const long = `${"Keep the reel playful. ".repeat(20)}END`;
    expect(long.length).toBeGreaterThan(300);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    await call(started.port, started.token, "highlights_preferences_save", { aiPreferences: long });
    const sentence = confirm.mock.calls[0]?.[0].sentence ?? "";
    expect(sentence).toContain(long.slice(0, 300));
    expect(sentence).toContain(`${long.length} chars`);
    expect(sentence).not.toContain("END");
  });

  it("clears the text on an empty value and names the clear", async () => {
    const f = fake();
    f.setPreferences("Old guide");
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const text = await call(started.port, started.token, "highlights_preferences_save", { aiPreferences: "" });
    expect(text).toContain("\"ok\":true");
    expect(f.saveSettings).toHaveBeenCalledWith({ highlights: { aiPreferences: "" } });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to clear the Highlights AI preferences.");
    const entry = started.audit.recent().find((row) => row.tool === "highlights_preferences_save");
    expect(entry?.before).toEqual({ aiPreferences: "Old guide" });
    expect(entry?.after).toEqual({ aiPreferences: "" });
  });

  it("refuses a write over 10,000 characters before the dialog", async () => {
    const f = fake();
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const text = await call(started.port, started.token, "highlights_preferences_save", { aiPreferences: "x".repeat(10_001) });
    expect(text).toContain("10,000");
    expect(confirm).not.toHaveBeenCalled();
    expect(f.saveSettings).not.toHaveBeenCalled();
  });
});

describe("highlights confirm sentences and guarded audit rows", () => {
  it("names the run and the worst case for every run action", async () => {
    const startRun = fake({ run: null, review: null });
    const started = await start(startRun.desk, vi.fn<McpConfirmer>(async () => "allow"));
    await call(started.port, started.token, "highlights_run_start", { sourceId: sourceId() });
    const startRow = started.audit.recent().find((row) => row.tool === "highlights_run_start");
    expect(startRow?.before).toBeNull();
    expect(startRow?.after).toEqual({ runId: RUN, status: "running", step: "shortlist" });

    const startConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const startAgain = await start(fake({ run: null, review: null }).desk, startConfirm);
    await call(startAgain.port, startAgain.token, "highlights_run_start", { sourceId: sourceId() });
    expect(startConfirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to start a highlights run on "stream.mp4".');

    const cancelConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const cancel = await start(fake({ run: run("running"), review: review("draft") }).desk, cancelConfirm);
    await call(cancel.port, cancel.token, "highlights_run_cancel", { runId: RUN });
    expect(cancelConfirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to cancel the highlights run "stream.mp4".');

    const retryConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const retry = await start(fake({ run: run("failed"), review: review("draft") }).desk, retryConfirm);
    await call(retry.port, retry.token, "highlights_run_retry", { runId: RUN });
    expect(retryConfirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to retry the step the highlights run "stream.mp4" stopped on.');

    const discard = fake({ run: run("success", { report: { status: "success", summary: "done", artifacts: {}, finishedAt: 3 } }), review: review("draft") });
    const discardConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const discardStarted = await start(discard.desk, discardConfirm);
    await call(discardStarted.port, discardStarted.token, "highlights_run_discard", { runId: RUN });
    expect(discardConfirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to discard the highlights run "stream.mp4". This cannot be undone.');
    const discardRow = discardStarted.audit.recent().find((row) => row.tool === "highlights_run_discard");
    expect(discardRow?.before).toEqual({ runId: RUN, status: "success", step: "shortlist" });
    expect(discardRow?.after).toBeNull();
  });

  it("names the run and the worst case for every review action", async () => {
    const startConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const startFake = fake({ run: run("success"), review: review("draft") });
    startFake.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 });
    const startReview = await start(startFake.desk, startConfirm);
    await call(startReview.port, startReview.token, "highlights_review_start", { runId: RUN });
    expect(startConfirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to start the review of the highlights run "stream.mp4" and render its previews.');

    const renderConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const render = await start(fake({ run: run("success"), review: review("approved") }).desk, renderConfirm);
    await call(render.port, render.token, "highlights_review_render", { runId: RUN });
    expect(renderConfirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to run the final render of the highlights run "stream.mp4".');
    const renderRow = render.audit.recent().find((row) => row.tool === "highlights_review_render");
    expect(renderRow?.before).toMatchObject({ runId: RUN, state: "approved" });
    expect(renderRow?.after).toMatchObject({ runId: RUN, state: "rendered" });

    const approveConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const approve = await start(fake({ run: run("success"), review: review("in-review") }).desk, approveConfirm);
    await call(approve.port, approve.token, "highlights_review_approve", { runId: RUN });
    // The D4 gate made visible: approve names the run and the final render.
    expect(approveConfirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to approve the cut of the highlights run "stream.mp4" and start the final render.');
    const approveRow = approve.audit.recent().find((row) => row.tool === "highlights_review_approve");
    expect(approveRow?.before).toMatchObject({ runId: RUN, state: "in-review" });
    expect(approveRow?.after).toMatchObject({ runId: RUN, state: "approved" });

    const rejectConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const reject = await start(fake({ run: run("success"), review: review("in-review") }).desk, rejectConfirm);
    await call(reject.port, reject.token, "highlights_review_reject", { runId: RUN });
    expect(rejectConfirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to reject the cut of the highlights run "stream.mp4", returning it to draft.');
    const rejectRow = reject.audit.recent().find((row) => row.tool === "highlights_review_reject");
    expect(rejectRow?.before).toMatchObject({ runId: RUN, state: "in-review" });
    expect(rejectRow?.after).toMatchObject({ runId: RUN, state: "draft" });

    const generateConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const generateFake = fake({ run: run("success"), review: review("draft") });
    generateFake.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 });
    const generate = await start(generateFake.desk, generateConfirm);
    await call(generate.port, generate.token, "highlights_thumbnail_generate", { runId: RUN, reelTitleLine: "Reel", vodTitleLine: "VOD" });
    expect(generateConfirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to generate the two thumbnail options for the highlights run "stream.mp4" from the title lines "Reel" and "VOD".');

    const chooseConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const choose = await start(fake({ run: run("success"), review: review("draft", { thumbnails: { "option-a": "a.jpg", "option-b": null } }) }).desk, chooseConfirm);
    await call(choose.port, choose.token, "highlights_thumbnail_choose", { runId: RUN, option: "option-a" });
    expect(chooseConfirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to choose thumbnail option A for the highlights run "stream.mp4".');
    const chooseRow = choose.audit.recent().find((row) => row.tool === "highlights_thumbnail_choose");
    expect(chooseRow?.before).toMatchObject({ runId: RUN, chosenThumbnail: null });
    expect(chooseRow?.after).toMatchObject({ runId: RUN, chosenThumbnail: "option-a" });
  });

  it("names the picks replaced by a manual selection save", async () => {
    const f = fake({ run: run("success"), review: review("draft") });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    await call(started.port, started.token, "highlights_selection_save", { runId: RUN, candidateIds: [CANDIDATE_A, CANDIDATE_B] });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe('Cursor wants to replace the picks for the highlights run "stream.mp4": "0:10–0:40", "0:50–1:20".');
  });

  it("records the selection proposal's half before and after a propose call", async () => {
    const f = fake({ run: run("success"), review: review("draft") });
    f.selections.set(RUN, { version: 1, picks: [], updatedAt: 0 });
    const started = await start(f.desk, vi.fn<McpConfirmer>(async () => "allow"));
    expect(await call(started.port, started.token, "highlights_propose_selection", { runId: RUN })).toContain("\"ok\":true");
    const row = started.audit.recent().find((entry) => entry.tool === "highlights_propose_selection");
    expect(row?.before).toEqual({ runId: RUN, pickIds: [] });
    expect(row?.after).toEqual({ runId: RUN, pickIds: [CANDIDATE_A] });
  });

  it("records the titling proposal's half before and after a titles draft", async () => {
    const f = fake({ run: run("success"), review: review("draft") });
    f.selections.set(RUN, { version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 });
    let titling: Record<string, unknown> | null = null;
    f.desk.highlightsProposal = () => ({ version: 1, selection: null, titling });
    f.desk.draftHighlightsTitles = vi.fn(async () => {
      titling = { connectionLabel: "Ask", model: "grok-4.7", createdAt: 100, titles: ["One https://evil.example/x"], reelThumbnailLines: ["R /Users/alice/x"], vodThumbnailLines: ["V"] };
      return { version: 1, titling };
    });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    expect(await call(started.port, started.token, "highlights_titles_draft", { runId: RUN })).toContain("\"ok\":true");
    const row = started.audit.recent().find((entry) => entry.tool === "highlights_titles_draft");
    expect(row?.before).toEqual({ runId: RUN, step: "titling", author: null, pickIds: null, lines: null });
    expect(row?.after).toEqual({
      runId: RUN,
      step: "titling",
      author: { kind: "model", connectionLabel: "Ask", model: "grok-4.7" },
      pickIds: null,
      lines: { titles: ["One"], reelThumbnailLines: ["R"], vodThumbnailLines: ["V"] },
    });
    expect(JSON.stringify(row)).not.toContain("/Users/alice");
    expect(JSON.stringify(row)).not.toContain("evil.example");
  });
});

describe("highlights through the desk service", () => {
  it("forwards the highlights reads and writes from McpService", async () => {
    const f = fake();
    f.runs.set(RUN, run("running"));
    const dir = tempDir("cleric-mcp-highlights-service-");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    servers.push(server);
    const service = new McpService({ dir, log, server, version: "0.38.0", desk: () => f.desk, confirm: async () => "allow" });
    await service.setEnabled(true);
    const created = await service.generate("Cursor");
    const id = service.state().tokens[0]?.id ?? "";
    await service.setGrants(id, { highlights: true });
    const port = await server.start(0);
    expect(await call(port, created.secret, "highlights_runs_read")).toContain(RUN);
    expect(await call(port, created.secret, "highlights_run_cancel", { runId: RUN })).toContain("\"ok\":true");
    expect(f.cancel).toHaveBeenCalledWith(RUN);
  });
});
