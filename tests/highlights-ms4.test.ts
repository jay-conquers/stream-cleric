// #753 Batch MS-4 — the clips step multi-source + design-fidelity preliminaries.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore, emptySteps } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import { HighlightsService, type ClipsProvider } from "../src/main/highlights/service";
import { candidateIdFor } from "../src/main/highlights/candidate-id";
import { planPickMedia, readSegmentMap } from "../src/main/highlights/clips";
import { seedSourceFromPool } from "../src/main/highlights/assembly";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import { defaultHighlights, type JobManifest, type JobSource, type RunSource } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE, previewNameForPick } from "../src/shared/highlights-selection";
import type { PoolEntry } from "../src/shared/highlights-pool";
import type { ShortlistCandidate } from "../src/shared/highlights-shortlist";
import type { HelixClip, ClipDownload } from "../src/main/twitch/helix";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ms4-"));
  dirs.push(dir);
  return dir;
}

const BASE = Date.parse("2026-12-25T12:00:00Z");

function vodSource(vodId: string, title: string): Extract<JobSource, { kind: "twitch-vod" }> {
  return { kind: "twitch-vod", vodId, broadcasterId: "broadcaster-123", sessionStartedAtMs: BASE, vodCreatedAtMs: BASE, vodDurationSec: 3600, mutedSegments: null, title };
}

function fileSource(name: string): Extract<JobSource, { kind: "file" }> {
  const dir = tempDir();
  return { kind: "file", path: path.join(dir, name), startMs: 1_000 };
}

function writeSignals(sourcePath: string, atMs: number): void {
  fs.writeFileSync(`${sourcePath}.signals.json`, JSON.stringify({ version: 1, startedAtMs: 1_000, buckets: [], events: [{ atMs, kind: "raid", magnitude: 50 }] }));
}

/** A media fake whose ffmpeg `run` writes its output file and answers loudnorm pass 1. */
function fileWritingMedia(probe?: { durationMs?: number; width?: number; height?: number }): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs: probe?.durationMs ?? 40_000, width: probe?.width ?? 1920, height: probe?.height ?? 1080, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async (_binary: string, args: string[]) => {
      const out = args[args.length - 1];
      if (typeof out === "string" && (out.endsWith(".mp4") || out.endsWith(".wav"))) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, "fake");
      }
      if (args.join(" ").includes("print_format=json")) {
        return { ok: true as const, code: 0, stdout: "", stderr: '{ "input_i":"-14.0","input_tp":"-1.0","input_lra":"11.0","input_thresh":"-24.0","target_offset":"0.0" }' };
      }
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
}

function fakeWhisper(onTranscribe?: (audio: string) => Promise<unknown>): WhisperHelper {
  return {
    transcribe: async ({ audio }: { audio: string }) =>
      (onTranscribe ?? (async () => ({ ok: true as const, segments: [{ start: 0, end: 1, text: "hello", words: [] }] })))(audio),
  } as unknown as WhisperHelper;
}

function fakeFetch(): typeof fetch {
  return (async () => new Response("fake-clip-bytes", { status: 200 })) as typeof fetch;
}

function fakeClips(create: (input: { vodId: string; title: string }) => Promise<{ id: string; editUrl: string }>): { provider: ClipsProvider; created: string[] } {
  const created: string[] = [];
  return {
    created,
    provider: {
      tokenUserId: async () => "broadcaster-123",
      createClipFromVod: async (input) => {
        const out = await create(input);
        created.push(input.vodId);
        return out;
      },
      getClipsById: async (ids) => ids.map((id) => ({ id, vodId: null, durationSec: null, url: null, createdAt: null, viewCount: null, language: null, state: "ready" } as HelixClip)),
      getClipDownloads: async ({ clipIds }) => clipIds.map((clipId) => ({ clipId, landscapeUrl: "https://downloads.twitch.tv/clip.mp4", portraitUrl: null } as ClipDownload)),
      listClipsByBroadcaster: async () => [],
    },
  };
}

function quickClips(): { provider: ClipsProvider; created: string[] } {
  return fakeClips(async (input) => ({ id: `clip-${input.vodId}`, editUrl: "https://clips.twitch.tv/edit" }));
}

/** Lay a finished vod run (single or multi) down on disk, ready for `startReview`. */
async function writeVodRun(root: string, sources: RunSource[], picks: { startSec: number; endSec: number; sourceKey?: string }[]): Promise<{ store: HighlightsJobStore; manifest: JobManifest }> {
  const store = new HighlightsJobStore({ root, now: () => BASE });
  const manifest = await store.createRun(sources[0].source);
  await store.write({ ...manifest, sources, noTranscript: true, report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: BASE } });
  fs.writeFileSync(path.join(store.dirOf(manifest.runId), HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks, updatedAt: BASE }));
  return { store, manifest };
}

describe("§0(a) candidate-id byte-identity", () => {
  const legacy = (runId: string, start: number, end: number): string =>
    createHash("sha256").update(`${runId}\n${start}\n${end}`).digest("hex").slice(0, 16);

  it("matches the pre-multi-stream derivation for the primary source", () => {
    expect(candidateIdFor("run-1", { startSec: 10, endSec: 20 })).toBe(legacy("run-1", 10, 20));
    expect(candidateIdFor("run-1", { startSec: 10, endSec: 20, sourceKey: "s1" })).toBe(legacy("run-1", 10, 20));
  });

  it("still keeps cross-source ids distinct", () => {
    expect(candidateIdFor("run-1", { startSec: 10, endSec: 20, sourceKey: "s2" })).not.toBe(legacy("run-1", 10, 20));
    expect(candidateIdFor("run-1", { startSec: 10, endSec: 20, sourceKey: "s2" })).not.toBe(candidateIdFor("run-1", { startSec: 10, endSec: 20, sourceKey: "s3" }));
  });
});

describe("§0(b) boundary key validation", () => {
  function makeRun(configDir: string, sources: RunSource[]): string {
    const runId = "run-1";
    const runDir = path.join(configDir, "highlights", "runs", runId);
    fs.mkdirSync(runDir, { recursive: true });
    const manifest: JobManifest = {
      version: 3,
      runId,
      sources,
      createdAt: 1_000,
      updatedAt: 2_000,
      step: "shortlist",
      steps: emptySteps() as JobManifest["steps"],
      heartbeat: 2_000,
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
    };
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    return runDir;
  }

  function service(configDir: string): HighlightsService {
    return new HighlightsService({ configDir, settings: () => defaultHighlights(), media: fileWritingMedia(), whisper: fakeWhisper() });
  }

  it("refuses a save naming an unknown source and writes nothing", async () => {
    const configDir = tempDir();
    const file = fileSource("a.mp4");
    makeRun(configDir, [{ key: "s1", source: file }]);
    const svc = service(configDir);
    await expect(Promise.resolve().then(() => svc.saveSelection("run-1", [{ startSec: 10, endSec: 30, sourceKey: "s9" }]))).rejects.toThrow(/source that is not part of this run/i);
    expect(fs.existsSync(path.join(configDir, "highlights", "runs", "run-1", "selection.json"))).toBe(false);
  });

  it("lands a save with valid keys unchanged", async () => {
    const configDir = tempDir();
    const a = fileSource("a.mp4");
    const b = fileSource("b.mp4");
    makeRun(configDir, [{ key: "s1", source: a }, { key: "s2", source: b }]);
    const svc = service(configDir);
    const selection = await svc.saveSelection("run-1", [{ startSec: 10, endSec: 30 }, { startSec: 10, endSec: 30, sourceKey: "s2" }]);
    expect(selection.picks).toEqual([{ startSec: 10, endSec: 30 }, { startSec: 10, endSec: 30, sourceKey: "s2" }]);
  });
});

describe("§0(c)+§0(d) per-source candidates + report artifact keys", () => {
  async function runPrep(store: HighlightsJobStore, runner: HighlightsRunner, sources: RunSource[]): Promise<JobManifest> {
    const manifest = await store.createRun(sources[0].source);
    await store.write({ ...manifest, sources });
    return runner.retryStep(manifest.runId);
  }

  it("writes per-source candidates whose source-order concatenation equals the merged list", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => 1_000 });
    const a = fileSource("a.mp4");
    const b = fileSource("b.mp4");
    writeSignals(a.path, 21_000);
    writeSignals(b.path, 21_000);
    const runner = new HighlightsRunner({ store, media: fileWritingMedia(), whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000 });
    const final = await runPrep(store, runner, [{ key: "s1", source: a }, { key: "s2", source: b }]);
    expect(final.report?.status).toBe("success");
    const dir = store.dirOf(final.runId);
    const s1 = JSON.parse(fs.readFileSync(path.join(dir, "sources", "s1", "candidates.json"), "utf8")) as { candidates: ShortlistCandidate[] };
    const s2 = JSON.parse(fs.readFileSync(path.join(dir, "sources", "s2", "candidates.json"), "utf8")) as { candidates: ShortlistCandidate[] };
    const merged = JSON.parse(fs.readFileSync(path.join(dir, "candidates.json"), "utf8")) as { candidates: ShortlistCandidate[] };
    expect(s1.candidates).toHaveLength(1);
    expect(s2.candidates).toHaveLength(1);
    expect(merged.candidates).toEqual([...s1.candidates, ...s2.candidates]);
  });

  it("records per-source report artifacts under `<step>:<sourceKey>` keys", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => 1_000 });
    const a = fileSource("a.mp4");
    const b = fileSource("b.mp4");
    writeSignals(a.path, 21_000);
    writeSignals(b.path, 21_000);
    const runner = new HighlightsRunner({ store, media: fileWritingMedia(), whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000 });
    const final = await runPrep(store, runner, [{ key: "s1", source: a }, { key: "s2", source: b }]);
    const artifacts = final.report?.artifacts ?? {};
    expect(artifacts["source:s1"]).toContain(path.join("sources", "s1", "probe.json"));
    expect(artifacts["source:s2"]).toContain(path.join("sources", "s2", "probe.json"));
    expect(artifacts["transcribe:s1"]).toContain(path.join("sources", "s1", "transcript.json"));
    expect(artifacts["transcribe:s2"]).toContain(path.join("sources", "s2", "transcript.json"));
    expect(artifacts["scan:s1"]).toContain(path.join("sources", "s1", "scan.json"));
    expect(artifacts["scan:s2"]).toContain(path.join("sources", "s2", "scan.json"));
  });
});

describe("§0(e) chunk-WAV lifecycle", () => {
  it("removes a chunk's WAV once its transcript chunk exists", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => 1_000 });
    const src = fileSource("long.mp4");
    // A 20-minute recording spans multiple 300s chunks.
    const runner = new HighlightsRunner({ store, media: fileWritingMedia({ durationMs: 20 * 60 * 1000 }), whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000 });
    const final = await runner.startRun(src.path);
    const dir = store.dirOf(final.runId);
    expect(final.report?.status).toBe("success");
    // The chunk transcripts exist, the chunk WAVs do not.
    expect(fs.existsSync(path.join(dir, "transcript-chunk-0.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "chunk-0.wav"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "chunk-1.wav"))).toBe(false);
  });
});

describe("§1 clips step per-source timeout re-arm", () => {
  it("a timed-out source stays not-ready with a naming detail while the other completes and the step ends done", async () => {
    const root = tempDir();
    const { store, manifest } = await writeVodRun(root,
      [{ key: "s1", source: vodSource("vod-1", "First") }, { key: "s2", source: vodSource("vod-2", "Second") }],
      [{ startSec: 10, endSec: 30 }, { startSec: 10, endSec: 30, sourceKey: "s2" }],
    );
    const clips = fakeClips(async (input) => {
      if (input.vodId === "vod-1") return new Promise<never>(() => undefined); // s1 hangs
      return { id: `clip-${input.vodId}`, editUrl: "https://clips.twitch.tv/edit" };
    });
    const runner = new HighlightsRunner({
      store,
      media: fileWritingMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
      // The budget is wall-clock while the healthy source's work is a chain
      // of awaited fs operations: on a loaded Windows CI runner that chain
      // inflates ~8x, and a 500 ms budget cut the healthy source too (#927).
      // 5 s matches the ap2 clips tests and leaves ~9x headroom; the hung
      // source still times out, which is what this test exercises.
      stepTimeoutMs: 5_000,
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    // Exact match, not a substring: if the healthy source ever times out
    // too, its own "timed out for Second." part must fail loudly (#927).
    expect(final.steps.clips.detail).toBe("Clip fetching timed out for First.");
    const dir = store.dirOf(manifest.runId);
    // Source 2 completed: its map is ready and its clip transcript written.
    const s2Map = readSegmentMap(path.join(dir, "sources", "s2"));
    expect(Object.values(s2Map.segments).every((r) => r.state === "ready")).toBe(true);
    expect(fs.existsSync(path.join(dir, "sources", "s2", "clip-transcript.json"))).toBe(true);
    // Source 1 timed out: no clip transcript, and its segments never went ready.
    expect(fs.existsSync(path.join(dir, "sources", "s1", "clip-transcript.json"))).toBe(false);
  });
});

describe("§2 tile-dimension persistence", () => {
  it("a downloaded segment's record carries its probed dimensions", async () => {
    const root = tempDir();
    const { store, manifest } = await writeVodRun(root, [{ key: "s1", source: vodSource("vod-1", "A") }], [{ startSec: 10, endSec: 30 }]);
    const clips = quickClips();
    const runner = new HighlightsRunner({
      store,
      media: fileWritingMedia({ width: 1280, height: 720 }),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    const record = Object.values(map.segments)[0];
    expect(record).toMatchObject({ state: "ready", width: 1280, height: 720 });
  });
});

describe("§3 mixed file + vod review/render", () => {
  async function writeMixedRun(root: string, file: Extract<JobSource, { kind: "file" }>, vod: Extract<JobSource, { kind: "twitch-vod" }>): Promise<{ store: HighlightsJobStore; manifest: JobManifest }> {
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const manifest = await store.createRun(file);
    await store.write({ ...manifest, sources: [{ key: "s1", source: file }, { key: "s2", source: vod }], noTranscript: true, report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: BASE } });
    const dir = store.dirOf(manifest.runId);
    fs.writeFileSync(path.join(dir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks: [{ startSec: 10, endSec: 30 }, { startSec: 10, endSec: 30, sourceKey: "s2" }], updatedAt: BASE }));
    const s1 = path.join(dir, "sources", "s1");
    fs.mkdirSync(s1, { recursive: true });
    fs.writeFileSync(path.join(s1, "probe.json"), JSON.stringify({ durationMs: 60_000 }));
    fs.writeFileSync(path.join(s1, "transcript.json"), JSON.stringify({ segments: [] }));
    fs.writeFileSync(path.join(s1, "scan.json"), JSON.stringify({ peaks: [], silence: [], scenes: [] }));
    return { store, manifest };
  }

  it("renders both a file pick and a vod pick into one previews dir and reel", async () => {
    const root = tempDir();
    const file = fileSource("rec.mp4");
    const { store, manifest } = await writeMixedRun(root, file, vodSource("vod-2", "Second"));
    const clips = quickClips();
    const runner = new HighlightsRunner({
      store,
      media: fileWritingMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    const reviewed = await runner.startReview(manifest.runId);
    expect(reviewed.steps.review.status).toBe("done");
    const dir = store.dirOf(manifest.runId);
    expect(fs.existsSync(path.join(dir, "previews", previewNameForPick(undefined, 10, 30)))).toBe(true);
    expect(fs.existsSync(path.join(dir, "previews", previewNameForPick("s2", 10, 30)))).toBe(true);

    const rendered = await runner.renderFinal(manifest.runId);
    expect(rendered.steps.render.status).toBe("done");
    expect(fs.existsSync(path.join(dir, "reel.mp4"))).toBe(true);
  });
});

describe("§4 approve gate across sources", () => {
  it("refuses a mixed run whose second (vod) source has a not-ready pick", async () => {
    const configDir = tempDir();
    const runDir = path.join(configDir, "highlights", "runs", "run-1");
    fs.mkdirSync(runDir, { recursive: true });
    const file = fileSource("rec.mp4");
    const manifest: JobManifest = {
      version: 3,
      runId: "run-1",
      sources: [{ key: "s1", source: file }, { key: "s2", source: vodSource("vod-2", "Second") }],
      createdAt: 1_000,
      updatedAt: 2_000,
      step: "shortlist",
      steps: emptySteps() as JobManifest["steps"],
      heartbeat: 2_000,
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
    };
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks: [{ startSec: 10, endSec: 30 }, { startSec: 10, endSec: 30, sourceKey: "s2" }], updatedAt: 2_000 }));
    // No clip media for source 2 → its vod pick is not-ready.
    const service = new HighlightsService({ configDir, settings: () => defaultHighlights(), media: fileWritingMedia(), whisper: fakeWhisper() });
    await expect(service.approve("run-1")).rejects.toThrow(/no clip media/i);
  });
});

describe("§5 assembly seeding — the duplicate-clip guard", () => {
  const pick = { startSec: 10, endSec: 30 };
  const sources: RunSource[] = [{ key: "s1", source: vodSource("vod-1", "A") }];

  function entryWithTiles(poolFile: string, coverageStartSec: number, coverageEndSec: number, clipId: string): PoolEntry {
    return {
      poolId: "p1",
      createdAt: 1,
      origin: { runId: "r1", runLabel: "A", source: sources[0].source, startSec: 10, endSec: 30 },
      collectionIds: [],
      tiles: [{ poolFile, clipId, coverageStartSec, coverageEndSec, clipStartSec: 0, durationSec: 30 }],
    };
  }

  function entryWithClipRefs(clipId: string, vodOffsetSec: number, durationSec: number): PoolEntry {
    return {
      poolId: "p1",
      createdAt: 1,
      origin: { runId: "r1", runLabel: "A", source: sources[0].source, startSec: 10, endSec: 30, clipRefs: [{ clipId, vodOffsetSec, durationSec }] },
      collectionIds: [],
    };
  }

  it("seeds confirmed records from clipRefs so the clips ensure re-downloads and never re-creates", async () => {
    const root = tempDir();
    const { store, manifest } = await writeVodRun(root, sources, [pick]);
    const dir = store.dirOf(manifest.runId);
    // One clip ref matching the pick's single tile (vodOffsetSec 40 for a 10–30 pick).
    const entry = entryWithClipRefs("clip-seeded", 40, 30);
    await seedSourceFromPool({ runDir: dir, manifest, sourceKey: "s1", pick, entry, poolMediaDir: path.join(tempDir(), "media") });
    const seeded = readSegmentMap(dir);
    const record = Object.values(seeded.segments)[0];
    expect(record).toMatchObject({ state: "confirmed", clipId: "clip-seeded" });

    const clips = quickClips();
    const runner = new HighlightsRunner({ store, media: fileWritingMedia(), whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => BASE, clips: clips.provider, fetchImpl: fakeFetch() });
    await runner.startReview(manifest.runId);
    // The seeded clip was never re-created, but still landed ready.
    expect(clips.created).toHaveLength(0);
    const after = readSegmentMap(dir);
    expect(Object.values(after.segments)[0]).toMatchObject({ state: "ready", clipId: "clip-seeded" });
  });

  it("seeds ready records from a tiles manifest so the plans read ready with pool files", async () => {
    const root = tempDir();
    const poolMediaDir = tempDir();
    const { store, manifest } = await writeVodRun(root, sources, [pick]);
    const dir = store.dirOf(manifest.runId);
    // The tile's coverage matches what planTiles produces for a 10–30 pick (5–35).
    const entry = entryWithTiles("t5000-35000.mp4", 5, 35, "clip-copied");
    fs.writeFileSync(path.join(poolMediaDir, "t5000-35000.mp4"), "pool-bytes");
    await seedSourceFromPool({ runDir: dir, manifest, sourceKey: "s1", pick, entry, poolMediaDir });

    const map = readSegmentMap(dir);
    const plans = planPickMedia([pick], 3600, map);
    expect(plans).toHaveLength(1);
    expect(plans[0]?.ready).toBe(true);
    expect(plans[0]?.ranges[0]?.file).toBe(path.join(poolMediaDir, "t5000-35000.mp4"));
  });
});

describe("§6 per-pick planning and seeding use a source's full pick set", () => {
  // Two close picks whose padded spans merge into ONE tile (5–59), so the
  // merged tile's id differs from what planning either pick alone produces.
  const closePicks = [{ startSec: 10, endSec: 30 }, { startSec: 34, endSec: 54 }];

  it("reads both close picks ready from one merged tile, with no reason", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const sources: RunSource[] = [{ key: "s1", source: vodSource("vod-1", "A") }];
    const { manifest } = await writeVodRun(root, sources, closePicks);
    const clips = quickClips();
    const service = new HighlightsService({
      configDir,
      settings: () => defaultHighlights(),
      media: fileWritingMedia({ durationMs: 60_000 }),
      whisper: fakeWhisper(),
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await service.startReview(manifest.runId);
    // Both picks are covered by ONE merged tile, so exactly one clip was created.
    expect(clips.created).toHaveLength(1);
    const review = service.getReview(manifest.runId);
    expect(review.picks).toHaveLength(2);
    expect(review.picks?.[0]).toMatchObject({ index: 0, ready: true });
    expect(review.picks?.[0]?.reason).toBeUndefined();
    expect(review.picks?.[1]).toMatchObject({ index: 1, ready: true });
    expect(review.picks?.[1]?.reason).toBeUndefined();
  });

  it("seeds a merged clipRef into the merged tile's id and the clips ensure never re-creates it", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const sources: RunSource[] = [{ key: "s1", source: vodSource("vod-1", "A") }];
    const { store, manifest } = await writeVodRun(root, sources, closePicks);
    // The entry's clipRef came from the origin run's merged two-pick plan: one
    // tile (5–59) whose clip ends at vodOffsetSec 64.
    const entry: PoolEntry = {
      poolId: "p1",
      createdAt: 1,
      origin: {
        runId: "r1",
        runLabel: "A",
        source: sources[0].source,
        startSec: 10,
        endSec: 30,
        clipRefs: [{ clipId: "clip-merged", vodOffsetSec: 64, durationSec: 60 }],
      },
      collectionIds: [],
    };
    const clips = quickClips();
    const service = new HighlightsService({
      configDir,
      settings: () => defaultHighlights(),
      media: fileWritingMedia({ durationMs: 60_000 }),
      whisper: fakeWhisper(),
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await service.seedSourceFromPool(manifest.runId, entry);
    const seeded = readSegmentMap(store.dirOf(manifest.runId));
    expect(seeded.segments["t5000-59000"]).toMatchObject({ state: "confirmed", clipId: "clip-merged" });
    // The clips ensure re-downloads the seeded clip and never creates a second clip for that range.
    await service.startReview(manifest.runId);
    expect(clips.created).toHaveLength(0);
  });
});

describe("§7 Ember-audit fixes — identity refusal + real pool files", () => {
  const pick = { startSec: 10, endSec: 30 };

  function serviceFor(configDir: string): HighlightsService {
    return new HighlightsService({ configDir, settings: () => defaultHighlights(), media: fileWritingMedia(), whisper: fakeWhisper() });
  }

  it("refuses seeding when the entry's origin VOD differs from the target source's VOD", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const sources: RunSource[] = [{ key: "s1", source: vodSource("vod-1", "A") }];
    const { store, manifest } = await writeVodRun(root, sources, [pick]);
    const dir = store.dirOf(manifest.runId);
    const entry: PoolEntry = {
      poolId: "p1",
      createdAt: 1,
      origin: { runId: "r1", runLabel: "B", source: vodSource("vod-2", "B"), startSec: 10, endSec: 30 },
      collectionIds: [],
    };
    const service = serviceFor(configDir);
    await expect(service.seedSourceFromPool(manifest.runId, entry)).rejects.toThrow(/different source/);
    expect(readSegmentMap(dir).segments).toEqual({});
  });

  it("seeds nothing when the entry's origin broadcaster differs even with the same vodId", async () => {
    const root = tempDir();
    const sources: RunSource[] = [{ key: "s1", source: vodSource("vod-1", "A") }];
    const { store, manifest } = await writeVodRun(root, sources, [pick]);
    const dir = store.dirOf(manifest.runId);
    const entry: PoolEntry = {
      poolId: "p1",
      createdAt: 1,
      origin: {
        runId: "r1",
        runLabel: "A",
        source: { ...vodSource("vod-1", "A"), broadcasterId: "broadcaster-other" },
        startSec: 10,
        endSec: 30,
        clipRefs: [{ clipId: "clip-x", vodOffsetSec: 40, durationSec: 30 }],
      },
      collectionIds: [],
    };
    await seedSourceFromPool({ runDir: dir, manifest, sourceKey: "s1", pick, entry, poolMediaDir: path.join(tempDir(), "media") });
    expect(readSegmentMap(dir).segments).toEqual({});
  });

  it("seeds only the valid tile, skipping a missing file and a traversing poolFile", async () => {
    const root = tempDir();
    const poolMediaDir = tempDir();
    const sources: RunSource[] = [{ key: "s1", source: vodSource("vod-1", "A") }];
    const { store, manifest } = await writeVodRun(root, sources, [pick]);
    const dir = store.dirOf(manifest.runId);
    fs.writeFileSync(path.join(poolMediaDir, "ok.mp4"), "pool-bytes");
    const entry: PoolEntry = {
      poolId: "p1",
      createdAt: 1,
      origin: { runId: "r1", runLabel: "A", source: sources[0].source, startSec: 10, endSec: 30 },
      collectionIds: [],
      tiles: [
        { poolFile: "ok.mp4", clipId: "clip-ok", coverageStartSec: 5, coverageEndSec: 15, clipStartSec: 0, durationSec: 10 },
        { poolFile: "missing.mp4", clipId: "clip-missing", coverageStartSec: 15, coverageEndSec: 25, clipStartSec: 0, durationSec: 10 },
        { poolFile: "../escape.mp4", clipId: "clip-escape", coverageStartSec: 25, coverageEndSec: 35, clipStartSec: 0, durationSec: 10 },
      ],
    };
    await seedSourceFromPool({ runDir: dir, manifest, sourceKey: "s1", pick, entry, poolMediaDir });
    const records = Object.values(readSegmentMap(dir).segments);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ state: "ready", clipId: "clip-ok", localFile: path.join(poolMediaDir, "ok.mp4") });
  });
});
