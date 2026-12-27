// AP2 Wave 3 Batch 3D — Highlights & pool Minors/Nits + SUSPECT fixes.
//
// Every behavioral fix lands a regression test that fails on the base commit
// `3d9af75` and passes after:
//   #821 self-contained entries do not protect their origin recording
//   #822 a save cannot land a born-dead entry; the sweep re-reads pool protection
//   #823 discard removes a tombstoned directory even when the flush throws
//   #824 the close guard settles every active run, not only the newest
//   #825 a pre-MS-3 export keeps its original firstExportedAt through upconversion
//   #855 a steps record missing a step is malformed, never a fresh run
//   #856 manifest v3 sources must be s1..sN
//   #857 corrupt pool load prunes orphan pins and re-establishes poolId uniqueness
//   #858 a post-copy export failure tells the truth and a retry reuses its bundle
//   #862 highlights IPC handlers are gated on the startup reconcile/sweep
//   #863 overlapping sweeps are serialized so neither cleanup event is lost
//   #864 recording identity is canonical (symlink/case spelling)
//   T4-S3 a discard during a pool save wins: the save rolls back and saves nothing
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { HighlightsJobStore, emptySteps, parseManifest } from "../src/main/highlights/job-store";
import { HighlightsPoolStore, readProtectedRecordingPaths } from "../src/main/highlights/pool";
import { POOL_PROTECTED_REASON, sweepAutoDelete } from "../src/main/highlights/auto-delete";
import { createCloseGuard } from "../src/main/highlights/close-guard";
import type { ActiveJob } from "../src/main/highlights/job-state";
import { registerHighlightsIpc } from "../src/main/ipc/highlights";
import type { WindowIpc } from "../src/main/ipc/types";
import { planTiles } from "../src/main/highlights/clips";
import { setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import {
  defaultHighlights,
  type CleanupEvent,
  type HighlightStepId,
  type HighlightsSettings,
  type JobManifest,
  type JobSource,
  type RunSource,
  type StepRecord,
} from "../src/shared/highlights";
import { HIGHLIGHTS_REVIEW_FILE, parseReview } from "../src/shared/highlights-review";
import type { PoolEntry } from "../src/shared/highlights-pool";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];
const BASE = 1_000;
const NOW = 5_000;

afterEach(() => {
  setDurablePerformer(null);
  vi.restoreAllMocks();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ap2-3d-"));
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

function fakeMedia(): MediaRunner {
  return {} as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {} as unknown as WhisperHelper;
}

function makeService(configDir: string, settings: () => HighlightsSettings = defaultHighlights, now = 9_000): HighlightsService {
  return new HighlightsService({
    configDir,
    settings,
    media: fakeMedia(),
    whisper: fakeWhisper(),
    now: () => now,
  });
}

const ALL_DONE = (): Record<HighlightStepId, StepRecord> => {
  const steps = emptySteps();
  for (const step of Object.keys(steps) as HighlightStepId[]) steps[step] = { status: "done" };
  return steps;
};

function fileSource(filePath: string, startMs = 1_000): Extract<JobSource, { kind: "file" }> {
  return { kind: "file", path: filePath, startMs };
}

function vodSource(sessionStartedAtMs = 111_222_333): Extract<JobSource, { kind: "twitch-vod" }> {
  return {
    kind: "twitch-vod",
    vodId: "vod-1",
    broadcasterId: "1234",
    sessionStartedAtMs,
    vodCreatedAtMs: 1_000,
    vodDurationSec: 3600,
    mutedSegments: null,
  };
}

interface WriteRunOptions {
  report?: false | "success" | "partial" | "failed" | "cancelled" | "interrupted";
  steps?: Record<HighlightStepId, StepRecord>;
  exportedAt?: number;
  firstExportedAt?: number;
  previews?: string[];
  cleanup?: CleanupEvent[];
}

/** Lay a finished (reported by default) run on disk and return its directory. */
function writeRun(configDir: string, runId: string, sources: RunSource[], options: WriteRunOptions = {}): string {
  const runDir = path.join(runsRoot(configDir), runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources,
    createdAt: BASE,
    updatedAt: BASE,
    step: "render",
    steps: options.steps ?? ALL_DONE(),
    heartbeat: BASE,
    ...(options.report === false
      ? {}
      : { report: { status: options.report ?? "success", summary: "Done.", artifacts: {}, finishedAt: BASE } }),
    ...(options.cleanup ? { cleanup: options.cleanup } : {}),
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  if (options.exportedAt !== undefined || options.firstExportedAt !== undefined) {
    const review: Record<string, unknown> = {
      version: 1,
      state: "rendered",
      reelTitleLine: "",
      vodTitleLine: "",
      updatedAt: BASE,
    };
    if (options.exportedAt !== undefined) review.exportedAt = options.exportedAt;
    if (options.firstExportedAt !== undefined) review.firstExportedAt = options.firstExportedAt;
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_REVIEW_FILE), JSON.stringify(review));
  }
  if (options.previews && options.previews.length > 0) {
    fs.mkdirSync(path.join(runDir, "previews"), { recursive: true });
    for (const name of options.previews) fs.writeFileSync(path.join(runDir, "previews", name), "x".repeat(20));
  }
  return runDir;
}

function writeSelection(runDir: string, picks: { startSec: number; endSec: number; sourceKey?: string }[]): void {
  fs.writeFileSync(path.join(runDir, "selection.json"), JSON.stringify({ version: 1, picks, updatedAt: BASE }));
}

function readManifest(configDir: string, runId: string): JobManifest {
  return JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), runId, "job.json"), "utf8")) as JobManifest;
}

function sweep(configDir: string, settings: HighlightsSettings, now = NOW, options: { poolIndexPath?: string; store?: HighlightsJobStore; log?: (message: string) => void } = {}): Promise<void> {
  const root = runsRoot(configDir);
  return sweepAutoDelete({
    runsRoot: root,
    store: options.store ?? new HighlightsJobStore({ root }),
    settings,
    now: () => now,
    ...(options.poolIndexPath ? { poolIndexPath: options.poolIndexPath } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
}

function poolEntry(overrides: {
  poolId: string;
  source: JobSource;
  mediaFile?: string;
  runId?: string;
}): PoolEntry {
  return {
    poolId: overrides.poolId,
    createdAt: BASE,
    origin: {
      runId: overrides.runId ?? "pool-run",
      runLabel: "rec.mp4",
      source: overrides.source,
      startSec: 10,
      endSec: 20,
    },
    collectionIds: [],
    ...(overrides.mediaFile ? { mediaFile: overrides.mediaFile } : {}),
  };
}

function writePoolIndex(configDir: string, entries: PoolEntry[], sessionPins: Record<string, number> = {}): string {
  const poolDir = path.join(configDir, "highlights", "pool");
  fs.mkdirSync(poolDir, { recursive: true });
  fs.writeFileSync(poolIndexPath(configDir), JSON.stringify({ version: 1, entries, collections: [], sessionPins }));
  return poolIndexPath(configDir);
}

// #821 -----------------------------------------------------------------------

describe("#821 — self-contained pool entries do not protect their origin recording", () => {
  it("protects a reference entry's path, not a self-contained entry's copy source, and never a VOD", () => {
    const configDir = tempDir();
    const referenced = path.join(tempDir(), "referenced.mp4");
    const copied = path.join(tempDir(), "copied.mp4");
    writePoolIndex(configDir, [
      poolEntry({ poolId: "p-ref", source: fileSource(referenced) }),
      poolEntry({ poolId: "p-copy", source: fileSource(copied), mediaFile: "self-contained.mp4" }),
      poolEntry({ poolId: "p-vod", source: vodSource() }),
    ]);

    const result = readProtectedRecordingPaths(poolIndexPath(configDir));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Only the reference entry protects a recording: the self-contained copy
    // source and the VOD contribute nothing.
    expect(result.paths.size).toBe(1);
    expect([...result.paths][0]?.endsWith("referenced.mp4")).toBe(true);

    // The store's own method agrees.
    const store = new HighlightsPoolStore({ configDir });
    const paths = store.protectedRecordingPaths();
    expect(paths.size).toBe(1);
    expect([...paths][0]?.endsWith("referenced.mp4")).toBe(true);
  });
});

// #822 -----------------------------------------------------------------------

describe("#822 — pool save cannot land a born-dead entry", () => {
  it("refuses the save after a retention-0 export deleted the recording, saving nothing", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: fileSource(recording) }], { exportedAt: BASE });
    writeSelection(runDir, [{ startSec: 10, endSec: 40 }]);

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 });
    expect(fs.existsSync(recording)).toBe(false);

    const service = makeService(configDir);
    await expect(service.saveRunToPool("run-1")).rejects.toThrow(/not there any more, so nothing was saved/i);
    const material = await service.listPoolMaterial();
    expect(material.entries).toHaveLength(0);
  });

  it("a save landing after the sweep has started still protects its recording in that same sweep", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeRun(configDir, "run-a", [{ key: "s1", source: fileSource(recording) }], { exportedAt: BASE });
    const indexPath = poolIndexPath(configDir);

    // The sweep has already started (its snapshot would have been read) when
    // the run's manifest is read; the save's index write lands here.
    class MidSweepStore extends HighlightsJobStore {
      private injected = false;
      override read(runId: string): JobManifest | null {
        const manifest = super.read(runId);
        if (!this.injected && runId === "run-a") {
          this.injected = true;
          writePoolIndex(configDir, [poolEntry({ poolId: "p-mid", source: fileSource(recording) })]);
        }
        return manifest;
      }
    }
    const store = new MidSweepStore({ root: runsRoot(configDir) });

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, NOW, {
      store,
      poolIndexPath: indexPath,
    });

    expect(fs.existsSync(recording)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: recording, reason: POOL_PROTECTED_REASON });
  });
});

// #823 -----------------------------------------------------------------------

describe("#823 — discard does not strand a tombstoned directory when the flush throws", () => {
  it("still removes the run directory and surfaces the flush failure", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const manifest = await store.createRun({ kind: "file", path: "/recordings/rec.mp4", startMs: 0 });

    setDurablePerformer(async () => {
      throw new Error("simulated flush failure");
    });
    // Leave a write in the lane so the flush has a failure to observe.
    const pending = store.write(manifest).catch(() => undefined);

    await expect(store.discardRun(manifest.runId)).rejects.toThrow(/simulated flush failure/);
    await pending;
    expect(fs.existsSync(store.dirOf(manifest.runId))).toBe(false);
  });
});

// #824 -----------------------------------------------------------------------

describe("#824 — the close guard settles every active run", () => {
  function job(runId: string): ActiveJob {
    return { runId, sourceName: "rec.mp4", step: "render" };
  }

  it("marks the older run still in flight at quit when the newest finished first", async () => {
    const state = {
      jobs: [job("run-2"), job("run-1")],
      marked: [] as string[],
    };
    const guard = createCloseGuard({
      activeJob: () => state.jobs[0] ?? null,
      activeJobs: () => state.jobs,
      ask: async () => true,
      markInterrupted: async () => {
        state.marked.push(...state.jobs.map((active) => active.runId));
      },
    });

    await guard.ask(async () => true);
    expect(state.jobs.map((active) => active.runId)).toEqual(["run-2", "run-1"]);
    // The newest run finishes before the quit drains; the older one is still going.
    state.jobs = [job("run-1")];
    await guard.settleOnQuit();
    expect(state.marked).toEqual(["run-1"]);
  });
});

// #825 -----------------------------------------------------------------------

describe("#825 — pre-MS-3 export timestamps survive upconversion", () => {
  it("carries exportedAt into firstExportedAt when the old record has no firstExportedAt", () => {
    const review = parseReview({
      version: 1,
      state: "rendered",
      reelTitleLine: "",
      vodTitleLine: "",
      updatedAt: BASE,
      exportedAt: 2_000,
    });
    expect(review?.exportedAt).toBe(2_000);
    expect(review?.firstExportedAt).toBe(2_000);
  });

  it("a v3 re-export keeps the original first export as the retention anchor", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: fileSource("/recordings/old.mp4") }], {
      exportedAt: 2_000,
    });
    fs.writeFileSync(path.join(runDir, "reel.mp4"), "the reel");
    const service = makeService(configDir, () => ({ ...defaultHighlights(), exportFolder: destination }), 9_000);

    await service.exportRun("run-1");

    const saved = JSON.parse(fs.readFileSync(path.join(runDir, HIGHLIGHTS_REVIEW_FILE), "utf8")) as {
      exportedAt?: number;
      firstExportedAt?: number;
    };
    expect(saved.exportedAt).toBe(9_000);
    expect(saved.firstExportedAt).toBe(2_000);
  });
});

// #855 / #856 ----------------------------------------------------------------

function rawManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 3,
    runId: "run-1",
    sources: [{ key: "s1", source: fileSource("/recordings/rec.mp4") }],
    createdAt: BASE,
    updatedAt: BASE,
    step: "render",
    steps: ALL_DONE(),
    heartbeat: BASE,
    ...overrides,
  };
}

describe("#855 — a truncated steps record is malformed", () => {
  it("refuses a v3 manifest whose steps is missing a step instead of inventing 'pending'", () => {
    const steps = ALL_DONE() as Record<string, StepRecord>;
    delete steps.scan;
    const parsed = parseManifest(JSON.stringify(rawManifest({ steps })));
    expect(parsed).toBeNull();
    // A complete record still parses.
    expect(parseManifest(JSON.stringify(rawManifest()))).not.toBeNull();
  });
});

describe("#856 — manifest v3 enforces the s1..sN source-key invariant", () => {
  it("refuses a lone s3 key and a non-sN key, and parses s1,s2 cleanly", () => {
    const lone = rawManifest({ sources: [{ key: "s3", source: fileSource("/recordings/c.mp4") }] });
    expect(parseManifest(JSON.stringify(lone))).toBeNull();

    const named = rawManifest({ sources: [{ key: "first", source: fileSource("/recordings/a.mp4") }] });
    expect(parseManifest(JSON.stringify(named))).toBeNull();

    const ordered = rawManifest({
      sources: [
        { key: "s1", source: fileSource("/recordings/a.mp4") },
        { key: "s2", source: fileSource("/recordings/b.mp4") },
      ],
    });
    expect(parseManifest(JSON.stringify(ordered))?.sources.map((runSource) => runSource.key)).toEqual(["s1", "s2"]);
  });
});

// #857 -----------------------------------------------------------------------

describe("#857 — corrupt pool index load repairs pins and poolId uniqueness", () => {
  it("prunes pins whose entries are gone and re-establishes unique poolIds", () => {
    const configDir = tempDir();
    writePoolIndex(
      configDir,
      [
        poolEntry({ poolId: "duplicate", source: fileSource("/recordings/a.mp4") }),
        poolEntry({ poolId: "duplicate", source: fileSource("/recordings/b.mp4") }),
        poolEntry({ poolId: "vod-entry", source: vodSource(111) }),
      ],
      { "111": 7, "999": 3 },
    );

    const store = new HighlightsPoolStore({ configDir });
    const { entries } = store.list();
    expect(entries).toHaveLength(3);
    expect(new Set(entries.map((entry) => entry.poolId)).size).toBe(3);
    expect(entries[0].poolId).toBe("duplicate");
    // The orphan pin is gone; the live session's pin is re-established from its entry.
    expect(store.isSessionPinned("999")).toBe(false);
    expect(store.isSessionPinned("111")).toBe(true);
  });
});

// #858 -----------------------------------------------------------------------

describe("#858 — export failure after the copy tells the truth and a retry reuses the bundle", () => {
  it("surfaces the landed bundle, and retrying does not mint a '-2' bundle", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: fileSource("/recordings/My Stream.mp4") }], {
      exportedAt: undefined,
    });
    fs.writeFileSync(path.join(runDir, "reel.mp4"), "the reel");
    const reviewFile = path.resolve(path.join(runDir, HIGHLIGHTS_REVIEW_FILE));
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_REVIEW_FILE), JSON.stringify({
      version: 1,
      state: "rendered",
      reelTitleLine: "",
      vodTitleLine: "",
      updatedAt: BASE,
    }));

    const service = makeService(configDir, () => ({ ...defaultHighlights(), exportFolder: destination }), 9_000);
    // The bundle copy uses fs directly; fail the later review write through the
    // durable lane, which is exactly the post-copy window.
    setDurablePerformer(async (request) => {
      if (request.file === reviewFile) throw new Error("simulated review write failure");
      await writeAtomically(request.file, request.data);
    });

    await expect(service.exportRun("run-1")).rejects.toThrow(/was copied to the export folder, but this run could not be marked exported/i);

    const bundles = fs.readdirSync(destination).filter((name) => !name.startsWith("."));
    expect(bundles).toHaveLength(1);

    setDurablePerformer(null);
    const retry = await service.exportRun("run-1");
    expect(retry.bundleName).toBe(bundles[0]);
    expect(fs.readdirSync(destination).filter((name) => !name.startsWith("."))).toEqual([bundles[0]]);
    const saved = JSON.parse(fs.readFileSync(path.join(runDir, HIGHLIGHTS_REVIEW_FILE), "utf8")) as { exportBundle?: string };
    expect(saved.exportBundle).toBe(bundles[0]);
  });
});

// #862 -----------------------------------------------------------------------

describe("#862 — highlights IPC handlers are gated on the startup reconcile", () => {
  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((fulfill) => {
      resolve = fulfill;
    });
    return { promise, resolve };
  }

  function ipcDeps(configDir: string, service: HighlightsService, handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>): WindowIpc {
    return {
      ipc: {
        handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => handlers.set(channel, fn),
        on: () => undefined,
      },
      dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
      shell: {},
      runtime: {
        settings: { file: path.join(configDir, "settings.json"), load: () => ({ highlights: defaultHighlights() }) },
        log: { warn: () => undefined },
        highlights: () => service,
      },
      requireUpdates: () => {
        throw new Error("no updates in this harness");
      },
    } as unknown as WindowIpc;
  }

  it("does not answer a handler until reconcileAtStartup resolves", async () => {
    const configDir = tempDir();
    const service = makeService(configDir);
    const gate = deferred<number>();
    vi.spyOn(service, "reconcileAtStartup").mockReturnValue(gate.promise);
    const listRuns = vi.spyOn(service, "listRuns");
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    registerHighlightsIpc(ipcDeps(configDir, service, handlers));

    const call = handlers.get("app:highlights-list")!({}, undefined);
    let settled = false;
    void Promise.resolve(call).then(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(listRuns).not.toHaveBeenCalled();
    expect(settled).toBe(false);

    gate.resolve(0);
    await call;
    expect(listRuns).toHaveBeenCalledTimes(1);
  });
});

// #863 -----------------------------------------------------------------------

describe("#863 — overlapping sweeps are serialized", () => {
  it("leaves both sweeps' cleanup events in the run's history", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeRun(configDir, "run-a", [{ key: "s1", source: fileSource(recording) }], {
      exportedAt: BASE,
      previews: ["preview-1.mp4"],
    });

    // A slow write makes the two sweeps overlap deterministically on the base
    // commit: both read the same pre-sweep manifest before either write lands.
    class SlowStore extends HighlightsJobStore {
      override async write(manifest: JobManifest): Promise<void> {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return super.write(manifest);
      }
    }
    const store = new SlowStore({ root: runsRoot(configDir) });
    const intermediates = sweep(configDir, { ...defaultHighlights(), autoDeleteIntermediates: true }, NOW, { store });
    const sources = sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, NOW, { store });
    await Promise.all([intermediates, sources]);

    const deleted = (readManifest(configDir, "run-a").cleanup ?? []).flatMap((event) => event.deleted);
    expect(deleted.some((item) => item.rule === "intermediates")).toBe(true);
    expect(deleted.some((item) => item.rule === "source")).toBe(true);
    expect(fs.existsSync(recording)).toBe(false);
  });
});

// #864 -----------------------------------------------------------------------

describe("#864 — recording identity is canonical", () => {
  function symlinkFixture(): { recording: string; alternateSpelling: string } {
    const base = tempDir();
    const real = path.join(base, "real");
    const link = path.join(base, "link");
    fs.mkdirSync(real, { recursive: true });
    fs.symlinkSync(real, link, "dir");
    const recording = path.join(real, "rec.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    return { recording, alternateSpelling: path.join(link, "rec.mp4") };
  }

  it("recognizes a recording referenced through a symlinked folder in the sibling check", async () => {
    const configDir = tempDir();
    const { recording, alternateSpelling } = symlinkFixture();
    writeRun(configDir, "run-a", [{ key: "s1", source: fileSource(recording) }], { exportedAt: BASE });
    writeRun(configDir, "run-b", [{ key: "s1", source: fileSource(alternateSpelling) }], { report: false });

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 });

    expect(fs.existsSync(recording)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: recording, reason: "Another run for this recording is still going (run-b)." });
  });

  it("recognizes a pool index reference through a symlinked folder spelling", async () => {
    const configDir = tempDir();
    const { recording, alternateSpelling } = symlinkFixture();
    writeRun(configDir, "run-a", [{ key: "s1", source: fileSource(recording) }], { exportedAt: BASE });
    const indexPath = writePoolIndex(configDir, [poolEntry({ poolId: "p-link", source: fileSource(alternateSpelling) })]);

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, NOW, { poolIndexPath: indexPath });

    expect(fs.existsSync(recording)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: recording, reason: POOL_PROTECTED_REASON });
  });

  const caseInsensitive = (() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-case-"));
    try {
      fs.writeFileSync(path.join(dir, "Case.mp4"), "x");
      return fs.existsSync(path.join(dir, "case.mp4"));
    } catch {
      return false;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  })();

  it.skipIf(!caseInsensitive)("treats a case variant of one recording as the same identity", async () => {
    const configDir = tempDir();
    const dir = tempDir();
    const recording = path.join(dir, "Case.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeRun(configDir, "run-a", [{ key: "s1", source: fileSource(recording) }], { exportedAt: BASE });
    writeRun(configDir, "run-b", [{ key: "s1", source: fileSource(path.join(dir, "case.mp4")) }], { report: false });

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 });

    expect(fs.existsSync(recording)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: recording, reason: "Another run for this recording is still going (run-b)." });
  });
});

// T4-S3 ----------------------------------------------------------------------

describe("T4-S3 — discard wins over a pool save in flight", () => {
  const VOD_RUN = "vod-run";

  function makeVodRun(configDir: string): string {
    const source = vodSource();
    const runDir = writeRun(configDir, VOD_RUN, [{ key: "s1", source }], {});
    writeSelection(runDir, [{ startSec: 10, endSec: 20 }]);
    const tiles = planTiles([{ startSec: 10, endSec: 20 }], source.vodDurationSec, "", "");
    const clipsDir = path.join(runDir, "clips");
    fs.mkdirSync(clipsDir, { recursive: true });
    const segments: Record<string, unknown> = {};
    for (const tile of tiles) {
      const localFile = path.join(clipsDir, `${tile.id}.mp4`);
      fs.writeFileSync(localFile, "clip-bytes");
      segments[tile.id] = { state: "ready", clipId: `clip-${tile.id}`, localFile, durationSec: tile.durationSec };
    }
    fs.writeFileSync(path.join(runDir, "clips.json"), JSON.stringify({ version: 1, segments }));
    return runDir;
  }

  it("rolls back the copied media and reports nothing saved when the run is discarded mid-copy", async () => {
    const configDir = tempDir();
    makeVodRun(configDir);
    const service = makeService(configDir);
    const pool = (service as unknown as { pool: HighlightsPoolStore }).pool;
    const original = pool.copyTileFiles.bind(pool);
    vi.spyOn(pool, "copyTileFiles").mockImplementation(async (poolId, files) => {
      // Snapshot the source bytes, then let the discard land while the copy is
      // still in its async window; the copy then completes from the snapshot.
      const snapshotDir = tempDir();
      const snapshotted = files.map((file) => {
        const copy = path.join(snapshotDir, file.to);
        fs.copyFileSync(file.from, copy);
        return { from: copy, to: file.to };
      });
      await service.discardRun(VOD_RUN);
      await original(poolId, snapshotted);
    });

    const result = await service.saveRunToPool(VOD_RUN);

    expect(result.saved).toBe(0);
    const material = await service.listPoolMaterial();
    expect(material.entries.filter((state) => state.entry.origin.runId === VOD_RUN)).toHaveLength(0);
    const mediaRoot = poolMediaRoot(configDir);
    expect(fs.existsSync(mediaRoot) ? fs.readdirSync(mediaRoot) : []).toEqual([]);
  });

  it("keeps the entries of a save that completed before the discard", async () => {
    const configDir = tempDir();
    makeVodRun(configDir);
    const service = makeService(configDir);

    const result = await service.saveRunToPool(VOD_RUN);
    expect(result.saved).toBe(1);
    await service.discardRun(VOD_RUN);

    const material = await service.listPoolMaterial();
    expect(material.entries.filter((state) => state.entry.origin.runId === VOD_RUN)).toHaveLength(1);
  });
});
