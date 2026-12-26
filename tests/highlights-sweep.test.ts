// #753 Batch MS-3 — the §8.1 auto-delete sweep generalization: per-recording
// deletion, fail-closed blocker checks, pool protection, first-export retention,
// export-destination guard, and the phantom purge.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { recordingBlocked, sweepAutoDelete, POOL_PROTECTED_REASON } from "../src/main/highlights/auto-delete";
import { defaultHighlights, type CleanupEvent, type HighlightsSettings, type JobManifest, type RunSource } from "../src/shared/highlights";
import { HIGHLIGHTS_REVIEW_FILE } from "../src/shared/highlights-review";
import { HIGHLIGHTS_EXPORT_REEL } from "../src/main/highlights/export";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];
const MS_PER_DAY = 86_400_000;

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sweep-"));
  dirs.push(dir);
  return dir;
}

function fakeMedia(): MediaRunner {
  return {} as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {} as unknown as WhisperHelper;
}

function runsRoot(configDir: string): string {
  return path.join(configDir, "highlights", "runs");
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

interface RunOptions {
  sources?: RunSource[];
  report?: false | "success" | "partial" | "failed" | "cancelled" | "interrupted";
  reviewState?: "draft" | "in-review" | "approved" | "rendered" | "published";
  exportedAt?: number;
  firstExportedAt?: number;
  previews?: string[];
  cleanup?: CleanupEvent[];
}

/** Lay a finished (reported) run down on disk, ready to export or sweep. */
function writeRun(configDir: string, runId: string, options: RunOptions = {}): string {
  const runDir = path.join(runsRoot(configDir), runId);
  fs.mkdirSync(runDir, { recursive: true });
  const sources: RunSource[] = options.sources ?? [{ key: "s1", source: { kind: "file", path: `/recordings/${runId}.mp4`, startMs: 0 } }];
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources,
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "render",
    steps: DONE_STEPS,
    heartbeat: 2_000,
    ...(options.report === false
      ? {}
      : {
          report: {
            status: options.report ?? "success",
            summary: "Done.",
            artifacts: {},
            finishedAt: 2_000,
          },
        }),
    ...(options.cleanup ? { cleanup: options.cleanup } : {}),
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  const review: Record<string, unknown> = {
    version: 1,
    state: options.reviewState ?? "rendered",
    reelTitleLine: "",
    vodTitleLine: "",
    updatedAt: 2_000,
  };
  if (options.exportedAt !== undefined) review.exportedAt = options.exportedAt;
  if (options.firstExportedAt !== undefined) review.firstExportedAt = options.firstExportedAt;
  fs.writeFileSync(path.join(runDir, HIGHLIGHTS_REVIEW_FILE), JSON.stringify(review));
  if (options.previews && options.previews.length > 0) {
    fs.mkdirSync(path.join(runDir, "previews"), { recursive: true });
    for (const name of options.previews) fs.writeFileSync(path.join(runDir, "previews", name), "x".repeat(20));
  }
  return runDir;
}

function readManifest(configDir: string, runId: string): JobManifest {
  return JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), runId, "job.json"), "utf8")) as JobManifest;
}

function sweep(configDir: string, settings: HighlightsSettings, now: () => number, poolIndexPath?: string): Promise<void> {
  const root = runsRoot(configDir);
  return sweepAutoDelete({ runsRoot: root, store: new HighlightsJobStore({ root }), settings, now, ...(poolIndexPath ? { poolIndexPath } : {}) });
}

function fileSources(paths: string[]): RunSource[] {
  return paths.map((filePath, index) => ({ key: `s${index + 1}`, source: { kind: "file" as const, path: filePath, startMs: 0 } }));
}

/** Write a pool index with one file-source entry referencing `recording`. */
function writePoolIndexReferencing(configDir: string, recording: string, runId: string): string {
  const poolDir = path.join(configDir, "highlights", "pool");
  fs.mkdirSync(poolDir, { recursive: true });
  const indexFile = path.join(poolDir, "pool.json");
  fs.writeFileSync(
    indexFile,
    JSON.stringify({
      version: 1,
      entries: [{
        poolId: "p1",
        createdAt: 1,
        origin: { runId, runLabel: path.basename(recording), source: { kind: "file", path: recording, startMs: 0 }, startSec: 10, endSec: 20 },
        collectionIds: [],
      }],
      collections: [],
      sessionPins: {},
    }),
  );
  return indexFile;
}

describe("per-recording deletion (§8.1)", () => {
  it("deletes the unblocked recording and skips the blocked one, then deletes the second later", async () => {
    const configDir = tempDir();
    const a = path.join(tempDir(), "a.mp4");
    const b = path.join(tempDir(), "b.mp4");
    fs.writeFileSync(a, "x".repeat(30));
    fs.writeFileSync(b, "x".repeat(30));
    writeRun(configDir, "run-a", { sources: fileSources([a, b]), exportedAt: 1_000 });
    writeRun(configDir, "run-b", { sources: fileSources([a]), report: false });

    const settings = { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 };
    await sweep(configDir, settings, () => 5_000);

    expect(fs.existsSync(a)).toBe(true);
    expect(fs.existsSync(b)).toBe(false);
    const cleanup = readManifest(configDir, "run-a").cleanup ?? [];
    expect(cleanup.flatMap((event) => event.deleted)).toContainEqual({ path: b, sizeBytes: 30, rule: "source" });
    expect(cleanup.flatMap((event) => event.skipped)).toContainEqual({ path: a, reason: "Another run for this recording is still going (run-b)." });

    // Per-path memory: the recorded deletion of b never settles a; once run-b is
    // gone, a later sweep deletes a.
    fs.rmSync(path.join(runsRoot(configDir), "run-b"), { recursive: true, force: true });
    await sweep(configDir, settings, () => 6_000);
    expect(fs.existsSync(a)).toBe(false);
  });

  it("blocks a pool-referenced recording with the exact reason, even after its origin run was discarded", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "keep.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeRun(configDir, "run-a", { sources: fileSources([recording]), exportedAt: 1_000 });
    // The pool references the recording; its origin run is already discarded (no
    // run directory), so the protection must come from the pool index alone.
    const poolIndexPath = writePoolIndexReferencing(configDir, recording, "discarded-run");

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000, poolIndexPath);

    expect(fs.existsSync(recording)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: recording, reason: POOL_PROTECTED_REASON });
  });

  it("blocks when a sibling run directory has a corrupt manifest (fail-closed)", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeRun(configDir, "run-a", { sources: fileSources([recording]), exportedAt: 1_000 });
    const corruptDir = path.join(runsRoot(configDir), "run-b");
    fs.mkdirSync(corruptDir, { recursive: true });
    fs.writeFileSync(path.join(corruptDir, "job.json"), "not json");

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(recording)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: recording, reason: "The other runs could not be checked." });
  });

  it("blocks when the runs root cannot be read (fail-closed)", () => {
    const store = new HighlightsJobStore({ root: "/nonexistent/root" });
    const manifest: JobManifest = {
      version: 3,
      runId: "run-a",
      sources: [{ key: "s1", source: { kind: "file", path: "/rec.mp4", startMs: 0 } }],
      createdAt: 1,
      updatedAt: 2,
      step: "render",
      steps: DONE_STEPS,
      heartbeat: 2,
    };
    const blocker = recordingBlocked(
      { runsRoot: "/nonexistent/runs", store, settings: defaultHighlights(), now: () => 5_000 },
      manifest,
      "/rec.mp4",
    );
    expect(blocker).toBe("The other runs could not be checked.");
  });

  it("blocks on a retryable sibling (a failed or interrupted report)", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeRun(configDir, "run-a", { sources: fileSources([recording]), exportedAt: 1_000 });
    writeRun(configDir, "run-b", { sources: fileSources([recording]), report: "failed" });

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(recording)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: recording, reason: "Another run for this recording failed and could still be retried (run-b)." });
  });

  it("does not block on a published sibling", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeRun(configDir, "run-a", { sources: fileSources([recording]), exportedAt: 1_000 });
    const siblingDir = writeRun(configDir, "run-b", { sources: fileSources([recording]), reviewState: "published" });
    fs.writeFileSync(
      path.join(siblingDir, HIGHLIGHTS_REVIEW_FILE),
      JSON.stringify({ version: 1, state: "published", reelTitleLine: "", vodTitleLine: "", updatedAt: 2_000, publishedAt: 1_500 }),
    );

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(recording)).toBe(false);
  });
});

describe("first-export retention anchor (§8.1)", () => {
  it("runs the retention window from firstExportedAt, not a later re-export", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeRun(configDir, "run-a", { sources: fileSources([recording]), exportedAt: 5_000, firstExportedAt: 1_000 });
    const settings = { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 2 };

    // After the first-export window but before the re-export window.
    await sweep(configDir, settings, () => 1_000 + 2 * MS_PER_DAY + 1);
    expect(fs.existsSync(recording)).toBe(false);
  });

  it("sets firstExportedAt on the first export and never moves it on a re-export", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const runDir = writeRun(configDir, "run-1");
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_EXPORT_REEL), "the reel");
    let now = 1_000;
    const service = new HighlightsService({
      configDir,
      settings: () => ({ ...defaultHighlights(), exportFolder: destination }),
      media: fakeMedia(),
      whisper: fakeWhisper(),
      now: () => now,
    });

    await service.exportRun("run-1");
    const first = JSON.parse(fs.readFileSync(path.join(runDir, HIGHLIGHTS_REVIEW_FILE), "utf8")) as Record<string, unknown>;
    expect(first.firstExportedAt).toBe(first.exportedAt);

    now = 9_000;
    await service.exportRun("run-1");
    const second = JSON.parse(fs.readFileSync(path.join(runDir, HIGHLIGHTS_REVIEW_FILE), "utf8")) as Record<string, unknown>;
    expect(second.firstExportedAt).toBe(first.firstExportedAt);
    expect(second.exportedAt).toBe(9_000);
  });
});

describe("export-destination guard and phantom purge (§8.1)", () => {
  it("leaves a bundle at or under the export folder alone while clearing other previews", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "run-1", { exportedAt: 1_000, previews: ["preview-1.mp4"] });
    // The export folder points inside this run's previews/.
    const exportBundle = path.join(runDir, "previews", "export-bundle");
    fs.mkdirSync(exportBundle, { recursive: true });
    fs.writeFileSync(path.join(exportBundle, "reel.mp4"), "the reel");

    await sweep(configDir, { ...defaultHighlights(), exportFolder: exportBundle, autoDeleteIntermediates: true }, () => 5_000);

    expect(fs.existsSync(path.join(exportBundle, "reel.mp4"))).toBe(true);
    expect(fs.existsSync(path.join(runDir, "previews", "preview-1.mp4"))).toBe(false);
  });

  it("purges legacy {path:\"\"} source-rule records when it next writes a cleanup event", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeRun(configDir, "run-1", {
      sources: fileSources([recording]),
      exportedAt: 1_000,
      cleanup: [{ at: 900, deleted: [{ path: "", sizeBytes: 0, rule: "source" }], skipped: [] }],
    });

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    const cleanup = readManifest(configDir, "run-1").cleanup ?? [];
    const deleted = cleanup.flatMap((event) => event.deleted);
    expect(deleted.some((item) => item.path === "")).toBe(false);
    expect(deleted).toContainEqual({ path: recording, sizeBytes: 30, rule: "source" });
  });
});
