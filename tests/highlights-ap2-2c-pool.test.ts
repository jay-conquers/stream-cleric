// AP2 Wave 2 Batch 2C — pool & sweep integrity (#780, #785–#790).
//
// Each fix lands a regression test that fails on the base commit and passes
// after: the self-contained assembly substitution (#780), the discard tombstone
// guard on the clips path (#785), crash-atomic tile staging (#786), the
// pending-compilation reference check on removal (#787), the atomic re-save
// replace (#788), the reconcile re-verify (#789), and save() failure
// propagation (#790).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { HEARTBEAT_STALE_MS, HighlightsJobStore } from "../src/main/highlights/job-store";
import { HighlightsPoolStore } from "../src/main/highlights/pool";
import { HighlightsRunner } from "../src/main/highlights/runner";
import { HighlightsRunIndex } from "../src/main/highlights/run-index";
import { planTiles } from "../src/main/highlights/clips";
import { setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import { defaultHighlights, type JobManifest, type JobSource, type RunSource } from "../src/shared/highlights";
import { readSelection } from "../src/main/highlights/selection";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import { HIGHLIGHTS_REVIEW_FILE } from "../src/shared/highlights-review";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import type { ClipsProvider } from "../src/main/highlights/service";
import type { HelixClip, ClipDownload } from "../src/main/twitch/helix";

const dirs: string[] = [];
const BASE = Date.parse("2026-12-25T12:00:00Z");

afterEach(() => {
  setDurablePerformer(null);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ap2-2c-"));
  dirs.push(dir);
  return dir;
}

function runsRoot(configDir: string): string {
  return path.join(configDir, "highlights", "runs");
}

function poolIndexPath(configDir: string): string {
  return path.join(configDir, "highlights", "pool", "pool.json");
}

function poolMediaRoot(configDir: string): string {
  return path.join(configDir, "highlights", "pool", "media");
}

function fileSource(filePath: string, startMs = 1_000): Extract<JobSource, { kind: "file" }> {
  return { kind: "file", path: filePath, startMs };
}

function vodSource(overrides: Partial<Extract<JobSource, { kind: "twitch-vod" }>> = {}): Extract<JobSource, { kind: "twitch-vod" }> {
  return {
    kind: "twitch-vod",
    vodId: "vod-1",
    broadcasterId: "broadcaster-123",
    sessionStartedAtMs: BASE,
    vodCreatedAtMs: BASE,
    vodDurationSec: 3600,
    mutedSegments: null,
    title: "Past Broadcast",
    ...overrides,
  };
}

function fakeMedia(options: { writeOutputs?: boolean; probeDurationMs?: number } = {}): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs: options.probeDurationMs ?? 60_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async (_binary: string, args: string[]) => {
      if (options.writeOutputs !== false) {
        const out = args[args.length - 1];
        if (typeof out === "string") {
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, "fake-media");
        }
      }
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
}

function noopWhisper(): WhisperHelper {
  return { transcribe: async () => ({ ok: true as const, segments: [] }) } as unknown as WhisperHelper;
}

function makeService(configDir: string, media: MediaRunner = fakeMedia()): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => defaultHighlights(),
    media,
    whisper: noopWhisper(),
    now: () => BASE,
  });
}

const DONE_STEPS = {
  source: { status: "done" },
  transcribe: { status: "done" },
  scan: { status: "done" },
  shortlist: { status: "done" },
  clips: { status: "done" },
  render: { status: "done" },
  review: { status: "done" },
  upload: { status: "done" },
} as JobManifest["steps"];

/** Lay a finished run on disk with a manifest, selection, and per-source artifacts. */
function writeRun(configDir: string, runId: string, sources: RunSource[], picks: { startSec: number; endSec: number; sourceKey?: string }[]): string {
  const runDir = path.join(runsRoot(configDir), runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources,
    createdAt: BASE,
    updatedAt: BASE,
    step: "review",
    steps: { ...DONE_STEPS },
    heartbeat: BASE,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: BASE },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks, updatedAt: BASE }));
  for (const runSource of sources) {
    const sourceDir = sources.length > 1 ? path.join(runDir, "sources", runSource.key) : runDir;
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, "probe.json"), JSON.stringify({ durationMs: 300_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true }));
    fs.writeFileSync(path.join(sourceDir, "transcript.json"), JSON.stringify({ segments: [] }));
    fs.writeFileSync(path.join(sourceDir, "scan.json"), JSON.stringify({ peaks: [], silence: [], scenes: [] }));
  }
  return runDir;
}

/** Write a ready segment map + clip files for one vod pick, returning the tile ids. */
function writeReadyVodMedia(runDir: string, pick: { startSec: number; endSec: number }, vodDurationSec: number, clipIdPrefix = "clip"): string[] {
  const tiles = planTiles([pick], vodDurationSec, "", "");
  const clipsDir = path.join(runDir, "clips");
  fs.mkdirSync(clipsDir, { recursive: true });
  const segments: Record<string, unknown> = {};
  for (const tile of tiles) {
    const localFile = path.join(clipsDir, `${tile.id}.mp4`);
    fs.writeFileSync(localFile, "clip-bytes");
    segments[tile.id] = { state: "ready", clipId: `${clipIdPrefix}-${tile.id}`, localFile, durationSec: tile.durationSec };
  }
  fs.writeFileSync(path.join(runDir, "clips.json"), JSON.stringify({ version: 1, segments }));
  return tiles.map((tile) => tile.id);
}

function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  return new Promise((resolve) => {
    const poll = (): void => {
      if (condition() || Date.now() >= deadline) return resolve();
      setTimeout(poll, 5);
    };
    poll();
  });
}

describe("#780 — assembly reads a self-contained entry's pool copy", () => {
  function picks(configDir: string, runId: string): { startSec: number; endSec: number; sourceKey?: string }[] {
    return readSelection(path.join(runsRoot(configDir), runId)).picks;
  }

  it("assembles a self-contained entry whose recording is gone to a file source at the pool copy, with its pick rebased to the copy timeline", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "recording");
    writeRun(configDir, "origin-1", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 30 }]);
    const service = makeService(configDir, fakeMedia({ writeOutputs: true }));
    await service.saveRunToPool("origin-1");
    const entry = (await service.listPoolMaterial()).entries[0].entry;
    await service.makePoolEntrySelfContained(entry.poolId);
    fs.rmSync(recording, { force: true });

    const run = await service.assembleFromPool([entry.poolId]);
    const manifest = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), run.runId, "job.json"), "utf8")) as JobManifest;
    expect(manifest.sources).toHaveLength(1);
    expect(manifest.sources[0].source.kind).toBe("file");
    expect((manifest.sources[0].source as Extract<JobSource, { kind: "file" }>).path).toBe(
      path.join(poolMediaRoot(configDir), entry.poolId, "self-contained.mp4"),
    );
    expect(picks(configDir, run.runId)).toEqual([{ startSec: 0, endSec: 20 }]);
  });

  it("assembles a non-self-contained entry to the origin path and an unchanged origin-timeline pick", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "recording");
    writeRun(configDir, "origin-2", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 30 }]);
    const service = makeService(configDir);
    await service.saveRunToPool("origin-2");
    const entry = (await service.listPoolMaterial()).entries[0].entry;

    const run = await service.assembleFromPool([entry.poolId]);
    const manifest = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), run.runId, "job.json"), "utf8")) as JobManifest;
    expect((manifest.sources[0].source as Extract<JobSource, { kind: "file" }>).path).toBe(recording);
    expect(picks(configDir, run.runId)).toEqual([{ startSec: 10, endSec: 30 }]);
  });

  it("assembles two self-contained entries from one origin into two distinct sources, each with its own copy and its own rebased pick", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "recording");
    writeRun(configDir, "origin-3", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 30 }, { startSec: 40, endSec: 65 }]);
    const service = makeService(configDir, fakeMedia({ writeOutputs: true }));
    await service.saveRunToPool("origin-3");
    const entries = (await service.listPoolMaterial()).entries.map((item) => item.entry);
    expect(entries).toHaveLength(2);
    for (const entry of entries) await service.makePoolEntrySelfContained(entry.poolId);

    const run = await service.assembleFromPool(entries.map((entry) => entry.poolId));
    const manifest = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), run.runId, "job.json"), "utf8")) as JobManifest;
    expect(manifest.sources).toHaveLength(2);
    expect(manifest.sources.map((runSource) => (runSource.source as Extract<JobSource, { kind: "file" }>).path)).toEqual([
      path.join(poolMediaRoot(configDir), entries[0].poolId, "self-contained.mp4"),
      path.join(poolMediaRoot(configDir), entries[1].poolId, "self-contained.mp4"),
    ]);
    expect(picks(configDir, run.runId)).toEqual([
      { startSec: 0, endSec: 20 },
      { startSec: 0, endSec: 25, sourceKey: "s2" },
    ]);
  });

  it("assembles a self-contained entry plus a plain entry from one origin into two sources, leaving the plain pick on the origin timeline", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "recording");
    writeRun(configDir, "origin-4", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 30 }, { startSec: 40, endSec: 65 }]);
    const service = makeService(configDir, fakeMedia({ writeOutputs: true }));
    await service.saveRunToPool("origin-4");
    const entries = (await service.listPoolMaterial()).entries.map((item) => item.entry);
    expect(entries).toHaveLength(2);
    // Make only the first entry self-contained; the second stays a plain origin entry.
    await service.makePoolEntrySelfContained(entries[0].poolId);

    const run = await service.assembleFromPool(entries.map((entry) => entry.poolId));
    const manifest = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), run.runId, "job.json"), "utf8")) as JobManifest;
    expect(manifest.sources).toHaveLength(2);
    expect((manifest.sources[0].source as Extract<JobSource, { kind: "file" }>).path).toBe(
      path.join(poolMediaRoot(configDir), entries[0].poolId, "self-contained.mp4"),
    );
    expect((manifest.sources[1].source as Extract<JobSource, { kind: "file" }>).path).toBe(recording);
    expect(picks(configDir, run.runId)).toEqual([
      { startSec: 0, endSec: 20 },
      { startSec: 40, endSec: 65, sourceKey: "s2" },
    ]);
  });
});

describe("#785 — discard stops in-flight clip writes", () => {
  const VOD = vodSource();
  const PICKS = [{ startSec: 10, endSec: 30 }];

  async function writeTwitchRun(root: string): Promise<{ store: HighlightsJobStore; manifest: JobManifest }> {
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const manifest = await store.createRun(VOD);
    await store.write({ ...manifest, noTranscript: true, report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: BASE } });
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks: PICKS, updatedAt: BASE }));
    return { store, manifest };
  }

  function baseClips(): ClipsProvider {
    return {
      tokenUserId: async () => "broadcaster-123",
      createClipFromVod: async () => ({ id: "clip-1", editUrl: "https://clips.twitch.tv/edit/clip-1" }),
      getClipsById: async (ids) => ids.map((id) => ({ id, vodId: null, durationSec: null, url: null, createdAt: null, viewCount: null, language: null, state: "ready" }) as HelixClip),
      getClipDownloads: async ({ clipIds }) => clipIds.map((clipId) => ({ clipId, landscapeUrl: "https://downloads.twitch.tv/clip.mp4", portraitUrl: null }) as ClipDownload),
      listClipsByBroadcaster: async () => [],
    };
  }

  it("a clip create completing after a discard does not recreate the run directory", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    let releaseCreate: (v: { id: string; editUrl: string }) => void = () => undefined;
    let createCalled = false;
    const clips = baseClips();
    clips.createClipFromVod = () => {
      createCalled = true;
      return new Promise((resolve) => {
        releaseCreate = resolve;
      });
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: noopWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips,
      fetchImpl: (async () => new Response("clip-bytes", { status: 200 })) as typeof fetch,
    });

    const pending = runner.startReview(manifest.runId);
    await waitFor(() => createCalled);
    await store.discardRun(manifest.runId);
    releaseCreate({ id: "clip-1", editUrl: "https://clips.twitch.tv/edit/clip-1" });
    await pending.catch(() => undefined);

    expect(fs.existsSync(store.dirOf(manifest.runId))).toBe(false);
  });

  it("a clip download completing after a discard does not recreate the run directory", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    let releaseFetch: (v: Response) => void = () => undefined;
    let fetchCalled = false;
    const clips = baseClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: noopWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips,
      fetchImpl: (async () => {
        fetchCalled = true;
        return await new Promise<Response>((resolve) => {
          releaseFetch = resolve;
        });
      }) as typeof fetch,
    });

    const pending = runner.startReview(manifest.runId);
    await waitFor(() => fetchCalled);
    await store.discardRun(manifest.runId);
    releaseFetch(new Response("clip-bytes", { status: 200 }));
    await pending.catch(() => undefined);

    expect(fs.existsSync(store.dirOf(manifest.runId))).toBe(false);
  });

  it("a non-discarded run's clip writes are unaffected", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = baseClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: noopWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips,
      fetchImpl: (async () => new Response("clip-bytes", { status: 200 })) as typeof fetch,
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    expect(fs.existsSync(path.join(store.dirOf(manifest.runId), "clips.json"))).toBe(true);
  });
});

describe("#786 — copyTileFiles stages before swapping", () => {
  it("a failed copy leaves the pre-existing media dir's files intact", async () => {
    const configDir = tempDir();
    const store = new HighlightsPoolStore({ configDir });
    const src = path.join(tempDir(), "src.mp4");
    fs.writeFileSync(src, "a");
    await store.copyTileFiles("p1", [{ from: src, to: "a.mp4" }]);

    const missing = path.join(tempDir(), "missing.mp4");
    await expect(store.copyTileFiles("p1", [{ from: missing, to: "b.mp4" }])).rejects.toThrow();

    const mediaDir = path.join(poolMediaRoot(configDir), "p1");
    expect(fs.existsSync(path.join(mediaDir, "a.mp4"))).toBe(true);
    expect(fs.existsSync(path.join(mediaDir, "b.mp4"))).toBe(false);
  });

  it("a successful re-copy replaces the contents", async () => {
    const configDir = tempDir();
    const store = new HighlightsPoolStore({ configDir });
    const srcA = path.join(tempDir(), "a.mp4");
    const srcB = path.join(tempDir(), "b.mp4");
    fs.writeFileSync(srcA, "a");
    fs.writeFileSync(srcB, "b");
    await store.copyTileFiles("p1", [{ from: srcA, to: "a.mp4" }]);
    await store.copyTileFiles("p1", [{ from: srcB, to: "b.mp4" }]);

    const mediaDir = path.join(poolMediaRoot(configDir), "p1");
    expect(fs.existsSync(path.join(mediaDir, "b.mp4"))).toBe(true);
    expect(fs.existsSync(path.join(mediaDir, "a.mp4"))).toBe(false);
    // No staging or moved-aside leftovers.
    const names = fs.readdirSync(poolMediaRoot(configDir));
    expect(names.some((name) => name.startsWith(".staging-"))).toBe(false);
    expect(names.some((name) => name.startsWith(".old-"))).toBe(false);
  });
});

describe("#787 — remove refuses while a pending compilation references the media", () => {
  it("refuses removal while a pending compilation references the entry, then allows it after discard", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "vod-run", [{ key: "s1", source: vodSource() }], [{ startSec: 10, endSec: 20 }]);
    writeReadyVodMedia(runDir, { startSec: 10, endSec: 20 }, 3600);
    const service = makeService(configDir);
    await service.saveRunToPool("vod-run");
    const entry = (await service.listPoolMaterial()).entries[0].entry;

    const compilation = await service.assembleFromPool([entry.poolId]);

    await expect(service.removePoolEntry(entry.poolId)).rejects.toThrow(/still using this saved moment/i);
    // Media intact after the refusal.
    expect(fs.existsSync(path.join(poolMediaRoot(configDir), entry.poolId))).toBe(true);

    await service.discardRun(compilation.runId);
    await service.removePoolEntry(entry.poolId);
    expect(fs.existsSync(path.join(poolMediaRoot(configDir), entry.poolId))).toBe(false);
  });

  it("does not block removal once the compilation is rendered", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "vod-run", [{ key: "s1", source: vodSource() }], [{ startSec: 10, endSec: 20 }]);
    writeReadyVodMedia(runDir, { startSec: 10, endSec: 20 }, 3600);
    const service = makeService(configDir);
    await service.saveRunToPool("vod-run");
    const entry = (await service.listPoolMaterial()).entries[0].entry;

    const compilation = await service.assembleFromPool([entry.poolId]);
    fs.writeFileSync(
      path.join(runsRoot(configDir), compilation.runId, HIGHLIGHTS_REVIEW_FILE),
      JSON.stringify({ version: 1, state: "rendered", reelTitleLine: "", vodTitleLine: "", updatedAt: BASE }),
    );

    await service.removePoolEntry(entry.poolId);
    expect(fs.existsSync(path.join(poolMediaRoot(configDir), entry.poolId))).toBe(false);
  });
});

describe("#788 — atomic re-save replace", () => {
  it("a failed index write leaves the previous entries and their media as the pool's state", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "vod-run", [{ key: "s1", source: vodSource() }], [{ startSec: 10, endSec: 20 }]);
    writeReadyVodMedia(runDir, { startSec: 10, endSec: 20 }, 3600);
    const service = makeService(configDir);
    await service.saveRunToPool("vod-run");
    const first = (await service.listPoolMaterial()).entries[0].entry;

    const indexPath = path.resolve(poolIndexPath(configDir));
    setDurablePerformer(async (request) => {
      if (request.file === indexPath) throw new Error("The pool index could not be written.");
      await writeAtomically(request.file, request.data);
    });

    await expect(service.saveRunToPool("vod-run")).rejects.toThrow();

    // The on-disk index still names the first entry, and its media still exists.
    const index = JSON.parse(fs.readFileSync(poolIndexPath(configDir), "utf8")) as { entries: { poolId: string }[] };
    expect(index.entries.map((entry) => entry.poolId)).toEqual([first.poolId]);
    expect(fs.existsSync(path.join(poolMediaRoot(configDir), first.poolId))).toBe(true);
  });

  it("a successful re-save lands exactly the new entries and deletes the old media", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "vod-run", [{ key: "s1", source: vodSource() }], [{ startSec: 10, endSec: 20 }]);
    writeReadyVodMedia(runDir, { startSec: 10, endSec: 20 }, 3600);
    const service = makeService(configDir);
    await service.saveRunToPool("vod-run");
    const first = (await service.listPoolMaterial()).entries[0].entry;

    await service.saveRunToPool("vod-run");
    const second = (await service.listPoolMaterial()).entries[0].entry;
    expect(second.poolId).not.toBe(first.poolId);
    expect(fs.existsSync(path.join(poolMediaRoot(configDir), first.poolId))).toBe(false);
    expect(fs.existsSync(path.join(poolMediaRoot(configDir), second.poolId))).toBe(true);
  });
});

describe("#790 — save() propagates index-write failures", () => {
  it("saveRunToPool reports failure and leaves the on-disk index unchanged", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "recording");
    writeRun(configDir, "file-run", [{ key: "s1", source: fileSource(recording) }], [{ startSec: 10, endSec: 40 }]);
    const service = makeService(configDir);
    await service.saveRunToPool("file-run");
    const before = JSON.parse(fs.readFileSync(poolIndexPath(configDir), "utf8")) as { entries: { poolId: string }[] };

    const indexPath = path.resolve(poolIndexPath(configDir));
    setDurablePerformer(async (request) => {
      if (request.file === indexPath) throw new Error("The pool index could not be written.");
      await writeAtomically(request.file, request.data);
    });

    await expect(service.saveRunToPool("file-run")).rejects.toThrow(/could not be written/i);

    const after = JSON.parse(fs.readFileSync(poolIndexPath(configDir), "utf8")) as { entries: { poolId: string }[] };
    expect(after.entries.map((entry) => entry.poolId)).toEqual(before.entries.map((entry) => entry.poolId));
  });
});

describe("#789 — reconcile re-verifies before marking", () => {
  it("a run that completes between the snapshot and the write keeps its completed state", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const manifest = await store.createRun({ kind: "file", path: "/tmp/stale.mp4", startMs: 0 });
    await store.write({ ...manifest, heartbeat: BASE - HEARTBEAT_STALE_MS - 1, step: "transcribe" });

    const completed: JobManifest = {
      ...manifest,
      heartbeat: BASE,
      step: "shortlist",
      steps: { ...manifest.steps, shortlist: { status: "done" } },
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: BASE },
    };

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let blockFirst = true;
    setDurablePerformer(async (request) => {
      if (blockFirst) {
        blockFirst = false;
        await gate;
      }
      await writeAtomically(request.file, request.data);
    });

    // Occupy the manifest's write lane with the COMPLETED manifest, blocked in
    // the performer. The reconcile's snapshot still reads the stale in-flight
    // bytes, but its transform queues behind the blocker and, once the blocker
    // lands the completed bytes, sees a run that moved on and no-ops.
    const blocker = store.write(completed);
    const reconciling = store.reconcileInterruptedRuns();
    release();
    await blocker;
    const reconciled = await reconciling;

    expect(reconciled).toBe(0);
    const read = store.read(manifest.runId);
    expect(read?.report?.status).toBe("success");
  });

  it("a genuinely interrupted run is still marked", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const manifest = await store.createRun({ kind: "file", path: "/tmp/stale.mp4", startMs: 0 });
    await store.write({ ...manifest, heartbeat: BASE - HEARTBEAT_STALE_MS - 1, step: "transcribe" });

    const reconciled = await store.reconcileInterruptedRuns();
    expect(reconciled).toBe(1);
    expect(store.read(manifest.runId)?.report?.status).toBe("interrupted");
  });

  it("still records the index row for a run it marks", async () => {
    const root = tempDir();
    const index = new HighlightsRunIndex({ dir: path.dirname(root) });
    const store = new HighlightsJobStore({ root, now: () => BASE, index });
    const manifest = await store.createRun({ kind: "file", path: "/tmp/stale.mp4", startMs: 0 });
    await store.write({ ...manifest, heartbeat: BASE - HEARTBEAT_STALE_MS - 1, step: "transcribe" });

    await store.reconcileInterruptedRuns();
    expect(index.rows().map((row) => row.status)).toEqual(["interrupted"]);
  });
});
