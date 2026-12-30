import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CantripApiError, CantripClient } from "../src/main/cantrip/client";
import { HostedRunOrchestrator, translatePickToObject } from "../src/main/cantrip/hosted";
import { readHostedSidecar, writeHostedSidecar, type HostedSegmentMapEntry, type HostedSidecar } from "../src/main/cantrip/hosted-sidecar";
import { HighlightsJobStore, runsRoot } from "../src/main/highlights/job-store";
import { HighlightsService } from "../src/main/highlights/service";
import { writeSelection } from "../src/main/highlights/selection";
import { readReview, updateReview } from "../src/main/highlights/review";
import { defaultHighlights } from "../src/shared/highlights";
import type { MediaRunner } from "../src/main/highlights/media";
import type { JobManifest } from "../src/shared/highlights";
import type { CantripJobResult, CantripResultLine } from "../src/shared/cantrip";
import { fetchRouter, json } from "./helpers/fetch-router";
import { tempDir } from "./helpers/tmp";

const BASE = "https://api.cantriplabs.com";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function makeDir(): string {
  const dir = tempDir("cleric-hosted-return-");
  dirs.push(dir);
  return dir;
}

/** A concat-only media runner: it joins the list's bytes in order and records the calls. */
function concatMedia(): { media: MediaRunner; concats: string[][] } {
  const state: { concats: string[][] } = { concats: [] };
  const media = {
    probe: async () => ({ ok: true as const, info: { durationMs: 120_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true } }),
    run: async (_binary: string, args: string[]) => {
      const out = args[args.length - 1] ?? "";
      if (args.includes("concat")) {
        const list = fs.readFileSync(args[args.indexOf("-i") + 1] ?? "", "utf8");
        const parts = [...list.matchAll(/file '(.+)'/g)].map((match) => match[1]!);
        state.concats.push(parts);
        fs.writeFileSync(out, Buffer.concat(parts.map((file) => fs.readFileSync(file))));
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      }
      fs.writeFileSync(out, Buffer.from("stub"));
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
  return {
    get media() { return media; },
    get concats() { return state.concats; },
  };
}

interface ServerState {
  phase: "selection" | "render" | "cancelled";
  renderPolls: number;
  picksCalls: number;
  cancelCalls: number;
  statusCalls: number;
  segmentCalls: string[];
  picksError?: { status: number; code: string; extras?: Record<string, unknown> };
  result?: { sources: CantripResultLine[]; gaps: string[]; releasedCounts?: number };
  jobView?: Record<string, unknown>;
  cancelResult?: Record<string, unknown>;
}

function newState(): ServerState {
  return {
    phase: "selection",
    renderPolls: 0,
    picksCalls: 0,
    cancelCalls: 0,
    statusCalls: 0,
    segmentCalls: [],
  };
}

function line(sourceKey: string, extra: Partial<CantripResultLine> = {}): CantripResultLine {
  return {
    sourceKey,
    outcome: "rendered",
    counts: { render: 1 },
    resultRef: `results/${sourceKey}.mp4`,
    downloadUrl: `https://objects.example/seg/${sourceKey}?signature=1`,
    ...extra,
  };
}

function jobView(state: ServerState): Record<string, unknown> {
  if (state.jobView) return state.jobView;
  if (state.phase === "selection") {
    return { id: "job-1", status: "awaiting_selection", sources: [{ key: "s1", state: "awaiting_selection", counts: null, chargedCounts: null }], countsCharged: 0, releasedCounts: 0, resultPrefix: null, materialExpiresAt: null, reportLines: [] };
  }
  state.renderPolls += 1;
  const status = state.renderPolls <= 1 ? "rendering" : "completed";
  return {
    id: "job-1",
    status,
    sources: [{ key: "s1", state: status, counts: { render: 1 }, chargedCounts: { render: 1 } }],
    countsCharged: 1,
    releasedCounts: 0,
    resultPrefix: "results/job-1/",
    materialExpiresAt: "2027-01-05T00:00:00.000Z",
    reportLines: [],
  };
}

function resultFor(state: ServerState): CantripJobResult {
  const configured = state.result;
  return {
    jobId: "job-1",
    status: "completed",
    resultPrefix: "results/job-1/",
    releasedCounts: configured?.releasedCounts ?? 0,
    sources: configured?.sources ?? [line("s1")],
    gaps: configured?.gaps ?? [],
  };
}

function server(state: ServerState) {
  return fetchRouter(async (request) => {
    if (request.where === "api.cantriplabs.com/jobs/preflight") {
      const manifest = JSON.parse(request.body) as { sources: { key: string }[] };
      return json({
        quoteId: "quote-1",
        countsNeeded: manifest.sources.length,
        sources: manifest.sources.map((source) => ({ key: source.key, freshOrKept: "fresh", mediaSeconds: 30 })),
        expiresAt: "2026-12-30T13:00:00.000Z",
      });
    }
    if (request.where === "api.cantriplabs.com/jobs" && request.method === "POST") {
      return json({ id: "job-1", status: "awaiting_media", sources: [], countsCharged: 0, releasedCounts: 0, resultPrefix: null, materialExpiresAt: null, reportLines: [] }, 201);
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/uploads") {
      return json([{ key: "s1", uploadUrl: "https://objects.example/put/s1?signature=1", objectKey: "objects/s1" }]);
    }
    if (request.url.startsWith("https://objects.example/put/")) {
      return new Response(null, { status: 200 });
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/uploads/complete") {
      return new Response(null, { status: 204 });
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/picks") {
      state.picksCalls += 1;
      if (state.picksError) {
        return json({ error: state.picksError.code, ...state.picksError.extras }, state.picksError.status);
      }
      state.phase = "render";
      return json(jobView(state));
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/cancel") {
      state.cancelCalls += 1;
      state.phase = "cancelled";
      return json(state.cancelResult ?? {
        job: { id: "job-1", status: "cancelled", sources: [{ key: "s1", state: "cancelled", counts: null, chargedCounts: { render: 1 } }], countsCharged: 1, releasedCounts: 2, resultPrefix: null, materialExpiresAt: null, reportLines: ["Cancelled by the person."] },
        chargedSources: [{ sourceKey: "s1", counts: { render: 1 } }],
        releasedCounts: 2,
      });
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/result") {
      return json(resultFor(state));
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1") {
      state.statusCalls += 1;
      return json(jobView(state));
    }
    if (request.where === "api.cantriplabs.com/jobs/job-1/candidates") {
      return json({ jobId: "job-1", sources: [{ key: "s1", downloadUrl: "https://objects.example/get/s1.json?signature=1", expiresAt: null }] });
    }
    if (request.url.startsWith("https://objects.example/get/")) {
      return json({
        protocol: 1,
        unitId: "unit-1",
        jobId: "job-1",
        sourceKey: "s1",
        stage: "transcribe",
        transcript: { segments: [{ start: 0, end: 1, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] }] },
        scan: { peaks: [], silence: [], scenes: [] },
        candidates: { candidates: [{ startSec: 0, endSec: 1, score: 0.9, reasons: { loudness: 0.9, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] }], quiet: false },
      });
    }
    if (request.url.startsWith("https://objects.example/seg/")) {
      const key = decodeURIComponent(new URL(request.url).pathname.split("/").pop() ?? "unknown");
      state.segmentCalls.push(key);
      return new Response(Buffer.from(`segment-${key}`), { status: 200 });
    }
    return undefined;
  });
}

function orchestratorFor(
  root: string,
  fetchImpl: typeof fetch,
  media: MediaRunner,
  resumeLocal?: (runId: string) => Promise<JobManifest>,
): HostedRunOrchestrator {
  const store = new HighlightsJobStore({ root });
  const client = new CantripClient({ baseUrl: BASE, fetchImpl, accessToken: async () => "access-1" });
  return new HostedRunOrchestrator({
    store,
    media,
    client,
    createRun: async (sourcePaths) => store.createRunFromSources(sourcePaths.map((sourcePath) => ({ kind: "file", path: sourcePath, startMs: 0 }))),
    resumeLocal: (runId) => (resumeLocal ? resumeLocal(runId) : Promise.resolve(store.read(runId)!)),
    settings: () => ({ leadInSkipSec: 0 }),
    pollIntervalMs: 1,
    sleep: async () => undefined,
  });
}

const MAP_ONE: HostedSegmentMapEntry[] = [{ objectStartSec: 0, objectEndSec: 10, sourceStartSec: 100, sourceEndSec: 110 }];

interface Seeded {
  root: string;
  runId: string;
  dir: string;
  store: HighlightsJobStore;
}

async function seedRun(
  root: string,
  sources: { key: string; map: HostedSegmentMapEntry[] }[],
  picks: { startSec: number; endSec: number; sourceKey?: string }[],
  stage: HostedSidecar["stage"] = "awaiting-selection",
  flags: { picksSubmitted?: boolean; result?: CantripJobResult; segmentFiles?: Record<string, string> } = {},
): Promise<Seeded> {
  fs.mkdirSync(root, { recursive: true });
  const store = new HighlightsJobStore({ root });
  const manifest = await store.createRunFromSources(sources.map((source) => ({ kind: "file", path: path.join(root, `${source.key}.mp4`), startMs: 0 })));
  const dir = store.dirOf(manifest.runId);
  for (const source of sources) fs.writeFileSync(path.join(root, `${source.key}.mp4`), Buffer.from("recording"));
  const sidecar: HostedSidecar = {
    version: 1,
    jobId: "job-1",
    clientReference: manifest.runId,
    stage,
    quote: null,
    detail: "",
    sources: Object.fromEntries(sources.map((source) => [source.key, {
      segmentMap: source.map,
      fingerprint: null,
      bundleFile: null,
      uploaded: true,
      quiet: false,
    }])),
    ...(flags.picksSubmitted ? { picksSubmitted: true } : {}),
    ...(flags.result ? { result: flags.result } : {}),
    ...(flags.segmentFiles ? { segmentFiles: flags.segmentFiles } : {}),
  };
  await writeHostedSidecar(dir, sidecar);
  await writeSelection(dir, picks);
  return { root, runId: manifest.runId, dir, store };
}

describe("hosted picks translation", () => {
  it("maps a source range into object time, including a seam", () => {
    expect(translatePickToObject({ startSec: 102, endSec: 104 }, MAP_ONE)).toEqual({ startSec: 2, endSec: 4 });
    expect(translatePickToObject({ startSec: 102, endSec: 118 }, [
      { objectStartSec: 0, objectEndSec: 10, sourceStartSec: 100, sourceEndSec: 110 },
      { objectStartSec: 10, objectEndSec: 20, sourceStartSec: 110, sourceEndSec: 120 },
    ])).toEqual({ startSec: 2, endSec: 18 });
  });

  it("refuses a pick that crosses an uploaded gap", () => {
    expect(translatePickToObject({ startSec: 105, endSec: 125 }, [
      { objectStartSec: 0, objectEndSec: 10, sourceStartSec: 100, sourceEndSec: 110 },
      { objectStartSec: 10, objectEndSec: 20, sourceStartSec: 120, sourceEndSec: 130 },
    ])).toBeNull();
  });

  it("submits covered picks in selection order with the exact body", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    const { fetchImpl, calls } = server(state);
    const seeded = await seedRun(root, [
      { key: "s1", map: MAP_ONE },
      { key: "s2", map: [{ objectStartSec: 0, objectEndSec: 10, sourceStartSec: 40, sourceEndSec: 50 }] },
    ], [
      { startSec: 43, endSec: 45, sourceKey: "s2" },
      { startSec: 101, endSec: 103, sourceKey: "s1" },
    ]);
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    await orchestrator.submitPicksAndDrive(seeded.runId);
    await orchestrator.awaitHostedRun(seeded.runId);

    const pickCall = calls.find((call) => call.where === "api.cantriplabs.com/jobs/job-1/picks");
    expect(pickCall).toBeDefined();
    expect(JSON.parse(pickCall!.body)).toEqual({
      picks: [
        { sourceKey: "s2", startSec: 3, endSec: 5 },
        { sourceKey: "s1", startSec: 1, endSec: 3 },
      ],
    });
  });

  it("refuses an uncovered pick by name before any server call", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    const { fetchImpl, calls } = server(state);
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 200, endSec: 202, sourceKey: "s1" }]);
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);
    const before = calls.length;

    await expect(orchestrator.submitPicksAndDrive(seeded.runId)).rejects.toThrow(/not fully inside the material uploaded to Cantrip/);
    expect(calls.length).toBe(before);
    expect(state.picksCalls).toBe(0);
  });

  it("treats a 409 already_approved re-drive as submitted", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.picksError = { status: 409, code: "already_approved" };
    const { fetchImpl } = server(state);
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }]);
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    await expect(orchestrator.submitPicksAndDrive(seeded.runId)).resolves.toBeTruthy();
    expect(readHostedSidecar(seeded.dir)?.picksSubmitted).toBe(true);
  });

  it("surfaces a server pick_out_of_range verbatim", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.picksError = { status: 422, code: "pick_out_of_range", extras: { sourceKey: "s1" } };
    const { fetchImpl } = server(state);
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }]);
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    const error = await orchestrator.submitPicksAndDrive(seeded.runId).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CantripApiError);
    expect((error as CantripApiError).code).toBe("pick_out_of_range");
    expect((error as CantripApiError).extras).toMatchObject({ sourceKey: "s1" });
  });
});

describe("hosted render drive", () => {
  it("polls through rendering, downloads, assembles in first-pick order, and lands rendered", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.result = { sources: [line("s2"), line("s1")], gaps: [] };
    const { fetchImpl } = server(state);
    const concat = concatMedia();
    const seeded = await seedRun(root, [
      { key: "s1", map: MAP_ONE },
      { key: "s2", map: [{ objectStartSec: 0, objectEndSec: 10, sourceStartSec: 40, sourceEndSec: 50 }] },
    ], [
      { startSec: 43, endSec: 45, sourceKey: "s2" },
      { startSec: 101, endSec: 103, sourceKey: "s1" },
    ]);
    await updateReview(seeded.dir, (review) => ({ ...review, state: "approved" }));
    const orchestrator = orchestratorFor(root, fetchImpl, concat.media);

    await orchestrator.submitPicksAndDrive(seeded.runId);
    await orchestrator.awaitHostedRun(seeded.runId);

    // s2 has the first pick, so s2's segment comes first even though s1 is
    // listed first on the manifest and in the result record.
    expect(concat.concats).toHaveLength(1);
    expect(concat.concats[0]!.map((file) => path.basename(file))).toEqual(["hosted-s2-0.mp4", "hosted-s1-0.mp4"]);
    const reel = path.join(seeded.dir, "reel.mp4");
    expect(fs.existsSync(reel)).toBe(true);
    expect(fs.readFileSync(reel, "utf8")).toBe("segment-s2segment-s1");
    const manifest = seeded.store.read(seeded.runId)!;
    expect(manifest.steps.render.status).toBe("done");
    expect(manifest.report?.status).toBe("success");
    expect(manifest.report?.artifacts.reel).toBe(reel);
    expect(readReview(seeded.dir).state).toBe("rendered");
    expect(readHostedSidecar(seeded.dir)?.stage).toBe("completed");
    // The presigned segment GET carries no bearer.
    expect(state.segmentCalls).toEqual(["s2", "s1"]);
  });

  it("groups interleaved picks by recording and says so in the report", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.result = {
      sources: [line("s1"), line("s1"), line("s2")],
      gaps: [],
    };
    const { fetchImpl } = server(state);
    const concat = concatMedia();
    const seeded = await seedRun(root, [
      { key: "s1", map: MAP_ONE },
      { key: "s2", map: [{ objectStartSec: 0, objectEndSec: 10, sourceStartSec: 40, sourceEndSec: 50 }] },
    ], [
      { startSec: 101, endSec: 102, sourceKey: "s1" },
      { startSec: 43, endSec: 45, sourceKey: "s2" },
      { startSec: 103, endSec: 104, sourceKey: "s1" },
    ]);
    const orchestrator = orchestratorFor(root, fetchImpl, concat.media);

    await orchestrator.submitPicksAndDrive(seeded.runId);
    await orchestrator.awaitHostedRun(seeded.runId);

    expect(concat.concats[0]!.map((file) => path.basename(file))).toEqual(["hosted-s1-0.mp4", "hosted-s1-1.mp4", "hosted-s2-0.mp4"]);
    const manifest = seeded.store.read(seeded.runId)!;
    expect(manifest.report?.summary).toContain("Cantrip renders each recording's picks together, so this reel groups picks by recording.");
    expect(manifest.report?.hosted?.groupedBySource).toBe(true);
  });

  it("names a gap source and leaves it out of the reel", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.result = {
      sources: [line("s1"), line("s2", { outcome: "refunded", downloadUrl: null, counts: null })],
      gaps: ["s2"],
      releasedCounts: 1,
    };
    const { fetchImpl } = server(state);
    const concat = concatMedia();
    const seeded = await seedRun(root, [
      { key: "s1", map: MAP_ONE },
      { key: "s2", map: [{ objectStartSec: 0, objectEndSec: 10, sourceStartSec: 40, sourceEndSec: 50 }] },
    ], [
      { startSec: 43, endSec: 45, sourceKey: "s2" },
      { startSec: 101, endSec: 103, sourceKey: "s1" },
    ]);
    const orchestrator = orchestratorFor(root, fetchImpl, concat.media);

    await orchestrator.submitPicksAndDrive(seeded.runId);
    await orchestrator.awaitHostedRun(seeded.runId);

    expect(concat.concats[0]!.map((file) => path.basename(file))).toEqual(["hosted-s1-0.mp4"]);
    const manifest = seeded.store.read(seeded.runId)!;
    expect(manifest.report?.hosted?.gaps).toEqual([{ sourceKey: "s2", name: "s2.mp4", reason: "refunded" }]);
    expect(manifest.report?.summary).toContain("Cantrip left s2.mp4 out of the reel (refunded).");
    expect(manifest.report?.summary).toContain("Cantrip released 1 count.");
  });

  it("fails honestly when every source is a gap", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.result = {
      sources: [line("s1", { outcome: "refunded", downloadUrl: null, counts: null })],
      gaps: ["s1"],
    };
    const { fetchImpl } = server(state);
    const concat = concatMedia();
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }]);
    await updateReview(seeded.dir, (review) => ({ ...review, state: "approved" }));
    const orchestrator = orchestratorFor(root, fetchImpl, concat.media);

    await orchestrator.submitPicksAndDrive(seeded.runId);
    await orchestrator.awaitHostedRun(seeded.runId);

    expect(fs.existsSync(path.join(seeded.dir, "reel.mp4"))).toBe(false);
    expect(concat.concats).toHaveLength(0);
    const manifest = seeded.store.read(seeded.runId)!;
    expect(manifest.steps.render.status).toBe("failed");
    expect(manifest.report?.status).toBe("failed");
    expect(manifest.report?.summary).toContain("Cantrip could not render this reel.");
    expect(readReview(seeded.dir).state).toBe("approved");
  });

  it("maps counts, released counts, and the expiry line into the report", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.result = {
      sources: [line("s1", { counts: { render: 2, transcribe: 1 } })],
      gaps: [],
      releasedCounts: 3,
    };
    const { fetchImpl } = server(state);
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }]);
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    await orchestrator.submitPicksAndDrive(seeded.runId);
    await orchestrator.awaitHostedRun(seeded.runId);

    const report = seeded.store.read(seeded.runId)!.report!;
    expect(report.hosted?.sources[0]).toMatchObject({ sourceKey: "s1", outcome: "rendered", countsCharged: { render: 2, transcribe: 1 }, inReel: true });
    expect(report.hosted?.releasedCounts).toBe(3);
    expect(report.hosted?.materialExpiresAt).toBe("2027-01-05T00:00:00.000Z");
    expect(report.summary).toContain("Cantrip keeps the working files until 2027-01-05.");
    expect(report.summary).toContain("Cantrip released 3 counts.");
  });

  it("lands a failed job with each source's state, including a refund", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.jobView = {
      id: "job-1",
      status: "failed",
      sources: [
        { key: "s1", state: "charged", counts: null, chargedCounts: { render: 1 } },
        { key: "s2", state: "refunded", counts: null, chargedCounts: null },
      ],
      countsCharged: 1,
      releasedCounts: 1,
      resultPrefix: null,
      materialExpiresAt: "2027-01-05T00:00:00.000Z",
      reportLines: ["The worker ran out of memory."],
    };
    const { fetchImpl } = server(state);
    const seeded = await seedRun(root, [
      { key: "s1", map: MAP_ONE },
      { key: "s2", map: [{ objectStartSec: 0, objectEndSec: 10, sourceStartSec: 40, sourceEndSec: 50 }] },
    ], [{ startSec: 101, endSec: 103, sourceKey: "s1" }], "rendering", { picksSubmitted: true });
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    await orchestrator.resumeHostedRun(seeded.runId);

    const report = seeded.store.read(seeded.runId)!.report!;
    expect(report.status).toBe("failed");
    expect(report.reason).toContain("out of memory");
    expect(report.hosted?.sources.map((source) => `${source.name}:${source.outcome}`)).toEqual(["s1.mp4:charged", "s2.mp4:refunded"]);
    expect(report.hosted?.releasedCounts).toBe(1);
    expect(report.summary).toContain("Cantrip refunded s2.mp4.");
  });
});

describe("hosted convert and cancel", () => {
  it("names the current job view's debited counts before converting", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.jobView = {
      id: "job-1",
      status: "rendering",
      sources: [
        { key: "s1", state: "rendering", counts: null, chargedCounts: { render: 2 } },
        { key: "s2", state: "refunded", counts: null, chargedCounts: null },
      ],
      countsCharged: 2,
      releasedCounts: 0,
      resultPrefix: null,
      materialExpiresAt: null,
      reportLines: [],
    };
    const { fetchImpl } = server(state);
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }], "rendering", { picksSubmitted: true });
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    const preview = await orchestrator.convertPreview(seeded.runId);
    expect(preview).toMatchObject({ runId: seeded.runId, jobId: "job-1", debitedCounts: 2, unsubmitted: false });
    expect(preview.chargedSources).toEqual([{ sourceKey: "s1", counts: { render: 2 } }]);
  });

  it("cancels the job, detaches the sidecar, and leaves an ingested run at the local hand-off", async () => {
    const dir = makeDir();
    const root = runsRoot(dir);
    fs.mkdirSync(root, { recursive: true });
    const state = newState();
    const { fetchImpl } = server(state);
    const resumed: string[] = [];
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }]);
    // Ingested artifacts: transcript, scan, candidates in the source dir (root for one source).
    for (const name of ["transcript.json", "scan.json", "candidates.json"]) fs.writeFileSync(path.join(seeded.dir, name), JSON.stringify({}));
    await seeded.store.write({
      ...seeded.store.read(seeded.runId)!,
      step: "shortlist",
      report: { status: "success", summary: "The hosted run finished and produced its shortlist.", artifacts: {}, finishedAt: Date.now() },
    });
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media, async (runId) => {
      resumed.push(runId);
      return seeded.store.read(runId)!;
    });

    await orchestrator.convertHostedToLocal(seeded.runId);

    expect(state.cancelCalls).toBe(1);
    expect(readHostedSidecar(seeded.dir)?.converted).toBe(true);
    expect(resumed).toEqual([seeded.runId]);
    expect(seeded.store.read(seeded.runId)?.step).toBe("shortlist");
    const service = new HighlightsService({ configDir: dir, settings: () => defaultHighlights() });
    expect(service.getRun(seeded.runId).hosted).toBeUndefined();
  });

  it("resumes a converted run without local artifacts from the start through the runner door", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    const { fetchImpl } = server(state);
    const resumed: string[] = [];
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }]);
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media, async (runId) => {
      resumed.push(runId);
      const current = seeded.store.read(runId)!;
      expect(current.report).toBeUndefined();
      expect(current.step).toBe("source");
      return current;
    });

    await orchestrator.convertHostedToLocal(seeded.runId);

    expect(resumed).toEqual([seeded.runId]);
    expect(state.cancelCalls).toBe(1);
  });

  it("cancels a submitted job and carries the charged/released counts into the report", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.phase = "render";
    const { fetchImpl } = server(state);
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }], "rendering", { picksSubmitted: true });
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    const manifest = await orchestrator.cancelHostedRun(seeded.runId);

    expect(state.cancelCalls).toBe(1);
    expect(manifest.report?.status).toBe("cancelled");
    expect(manifest.report?.summary).toContain("Cantrip released 2 counts.");
    expect(manifest.report?.hosted?.releasedCounts).toBe(2);
    expect(manifest.report?.hosted?.countsCharged).toBe(1);
    expect(readHostedSidecar(seeded.dir)?.stage).toBe("cancelled");
  });

  it("cancels a prepared-but-unsubmitted run exactly as the abandon path does", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    const { fetchImpl } = server(state);
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [], "awaiting-confirmation");
    const sidecar = readHostedSidecar(seeded.dir)!;
    await writeHostedSidecar(seeded.dir, { ...sidecar, jobId: null, quote: null });
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    const manifest = await orchestrator.cancelHostedRun(seeded.runId);

    expect(state.cancelCalls).toBe(0);
    expect(manifest.report?.status).toBe("cancelled");
    expect(fs.existsSync(seeded.dir)).toBe(false);
  });
});

describe("hosted restart recovery after selection", () => {
  it("resumes at rendering without re-submitting picks", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.phase = "render";
    const { fetchImpl } = server(state);
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }], "rendering", { picksSubmitted: true });
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    await orchestrator.resumeHostedRun(seeded.runId);
    await orchestrator.awaitHostedRun(seeded.runId);

    expect(state.picksCalls).toBe(0);
    expect(seeded.store.read(seeded.runId)?.steps.render.status).toBe("done");
  });

  it("downloads and assembles a completed job that has no local reel, without re-submitting picks", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.phase = "render";
    state.renderPolls = 10;
    const { fetchImpl } = server(state);
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }], "completed", { picksSubmitted: true });
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    await orchestrator.resumeHostedRun(seeded.runId);
    await orchestrator.awaitHostedRun(seeded.runId);

    expect(state.picksCalls).toBe(0);
    expect(state.segmentCalls).toEqual(["s1"]);
    expect(fs.existsSync(path.join(seeded.dir, "reel.mp4"))).toBe(true);
  });

  it("keeps a locally assembled reel and only lands the manifest", async () => {
    const dir = makeDir();
    const root = path.join(dir, "runs");
    const state = newState();
    state.phase = "render";
    state.renderPolls = 10;
    const { fetchImpl } = server(state);
    const seeded = await seedRun(root, [{ key: "s1", map: MAP_ONE }], [{ startSec: 101, endSec: 103, sourceKey: "s1" }], "completed", { picksSubmitted: true });
    fs.writeFileSync(path.join(seeded.dir, "reel.mp4"), Buffer.from("already-assembled"));
    const orchestrator = orchestratorFor(root, fetchImpl, concatMedia().media);

    await orchestrator.resumeHostedRun(seeded.runId);
    await orchestrator.awaitHostedRun(seeded.runId);

    expect(state.picksCalls).toBe(0);
    expect(state.segmentCalls).toEqual([]);
    expect(fs.readFileSync(path.join(seeded.dir, "reel.mp4"), "utf8")).toBe("already-assembled");
    expect(seeded.store.read(seeded.runId)?.steps.render.status).toBe("done");
  });
});

describe("hosted render door", () => {
  it("routes a hosted render to the orchestrator instead of the local runner", async () => {
    const dir = makeDir();
    const root = runsRoot(dir);
    fs.mkdirSync(root, { recursive: true });
    const store = new HighlightsJobStore({ root });
    const manifest = await store.createRunFromSources([{ kind: "file", path: path.join(dir, "stream.mp4"), startMs: 0 }]);
    fs.writeFileSync(path.join(dir, "stream.mp4"), Buffer.from("recording"));
    const runDir = store.dirOf(manifest.runId);
    await writeHostedSidecar(runDir, {
      version: 1,
      jobId: "job-1",
      clientReference: manifest.runId,
      stage: "awaiting-selection",
      quote: null,
      detail: "",
      sources: { s1: { segmentMap: MAP_ONE, fingerprint: null, bundleFile: null, uploaded: true, quiet: false } },
    });
    await writeSelection(runDir, [{ startSec: 101, endSec: 103, sourceKey: "s1" }]);
    await updateReview(runDir, (review) => ({ ...review, state: "in-review" }));

    const renders: string[] = [];
    const service = new HighlightsService({
      configDir: dir,
      settings: () => defaultHighlights(),
      hostedResumable: () => true,
      hostedRender: async (runId) => {
        renders.push(runId);
        return store.read(runId)!;
      },
    });

    const view = await service.approve(manifest.runId);
    expect(renders).toEqual([manifest.runId]);
    expect(view.state).toBe("approved");
  });

  it("refuses an uncovered pick before the review leaves in-review", async () => {
    const dir = makeDir();
    const root = runsRoot(dir);
    fs.mkdirSync(root, { recursive: true });
    const store = new HighlightsJobStore({ root });
    const manifest = await store.createRunFromSources([{ kind: "file", path: path.join(dir, "stream.mp4"), startMs: 0 }]);
    const runDir = store.dirOf(manifest.runId);
    await writeHostedSidecar(runDir, {
      version: 1,
      jobId: "job-1",
      clientReference: manifest.runId,
      stage: "awaiting-selection",
      quote: null,
      detail: "",
      sources: { s1: { segmentMap: MAP_ONE, fingerprint: null, bundleFile: null, uploaded: true, quiet: false } },
    });
    await writeSelection(runDir, [{ startSec: 200, endSec: 202, sourceKey: "s1" }]);
    await updateReview(runDir, (review) => ({ ...review, state: "in-review" }));
    const service = new HighlightsService({
      configDir: dir,
      settings: () => defaultHighlights(),
      hostedResumable: () => true,
      hostedValidatePicks: (runId) => {
        throw new Error(`The pick in ${runId} is not fully inside the material uploaded to Cantrip, so nothing was submitted.`);
      },
      hostedRender: async () => {
        throw new Error("the render door must not be reached");
      },
    });

    await expect(service.approve(manifest.runId)).rejects.toThrow(/nothing was submitted/);
    expect(readReview(runDir).state).toBe("in-review");
  });
});
