// #444 — auto-delete after export. Settings defaults/merge, the durable export
// record, and the cleanup sweep (intermediates + source, reference check,
// retention), plus the service's export and startup hooks.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { sweepAutoDelete } from "../src/main/highlights/auto-delete";
import {
  defaultHighlights,
  highlightsFromPatch,
  HIGHLIGHTS_AUTO_DELETE_RETENTION_MAX,
  type CleanupEvent,
  type HighlightsSettings,
  type JobManifest,
} from "../src/shared/highlights";
import { HIGHLIGHTS_REVIEW_FILE } from "../src/shared/highlights-review";
import { HIGHLIGHTS_EXPORT_REEL } from "../src/main/highlights/export";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-auto-delete-"));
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
  sourcePath?: string;
  /** A report is present unless this is explicitly false (an active run). */
  report?: boolean;
  /** The report's status (defaults to a success report). */
  reportStatus?: "success" | "partial" | "failed" | "cancelled" | "interrupted";
  reviewState?: "draft" | "in-review" | "approved" | "rendered";
  /** Omit to leave the review unexported; set to stamp `exportedAt`. */
  exportedAt?: number;
  previews?: string[];
  cleanup?: CleanupEvent[];
}

/** Lay a finished (reported) run down on disk, ready to export or sweep. */
function writeRun(configDir: string, runId: string, options: RunOptions = {}): string {
  const runDir = path.join(runsRoot(configDir), runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources: [{ key: "s1", source: { kind: "file", path: options.sourcePath ?? `/recordings/${runId}.mp4`, startMs: 0 } }],
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "render",
    steps: DONE_STEPS,
    heartbeat: 2_000,
    ...(options.report === false ? {} : { report: { status: options.reportStatus ?? "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 } }),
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

function readReview(configDir: string, runId: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), runId, HIGHLIGHTS_REVIEW_FILE), "utf8")) as Record<string, unknown>;
}

function sweep(configDir: string, settings: HighlightsSettings, now: () => number): Promise<void> {
  const root = runsRoot(configDir);
  return sweepAutoDelete({ runsRoot: root, store: new HighlightsJobStore({ root }), settings, now });
}

function makeService(configDir: string, settings: Partial<HighlightsSettings>, destination: string): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => ({ ...defaultHighlights(), ...settings, exportFolder: destination }),
    media: fakeMedia(),
    whisper: fakeWhisper(),
  });
}

describe("auto-delete settings (#444)", () => {
  it("defaults both toggles off and the retention to seven days", () => {
    expect(defaultHighlights().autoDeleteIntermediates).toBe(false);
    expect(defaultHighlights().autoDeleteSource).toBe(false);
    expect(defaultHighlights().autoDeleteSourceRetentionDays).toBe(7);
  });

  it("falls back to the saved value for wrong types", () => {
    expect(highlightsFromPatch(defaultHighlights(), { autoDeleteIntermediates: "yes" }).autoDeleteIntermediates).toBe(false);
    expect(highlightsFromPatch(defaultHighlights(), { autoDeleteSource: 1 }).autoDeleteSource).toBe(false);
    expect(highlightsFromPatch(defaultHighlights(), { autoDeleteSourceRetentionDays: "9" }).autoDeleteSourceRetentionDays).toBe(7);
  });

  it("clamps the retention to a whole number 0..365", () => {
    expect(highlightsFromPatch(defaultHighlights(), { autoDeleteSourceRetentionDays: -5 }).autoDeleteSourceRetentionDays).toBe(0);
    expect(highlightsFromPatch(defaultHighlights(), { autoDeleteSourceRetentionDays: 400 }).autoDeleteSourceRetentionDays).toBe(HIGHLIGHTS_AUTO_DELETE_RETENTION_MAX);
    expect(highlightsFromPatch(defaultHighlights(), { autoDeleteSourceRetentionDays: 7.9 }).autoDeleteSourceRetentionDays).toBe(7);
    expect(highlightsFromPatch(defaultHighlights(), { autoDeleteSourceRetentionDays: 0 }).autoDeleteSourceRetentionDays).toBe(0);
  });

  it("keeps the two toggles independent", () => {
    const intermediates = highlightsFromPatch(defaultHighlights(), { autoDeleteIntermediates: true });
    expect(intermediates.autoDeleteIntermediates).toBe(true);
    expect(intermediates.autoDeleteSource).toBe(false);
    const source = highlightsFromPatch(defaultHighlights(), { autoDeleteSource: true });
    expect(source.autoDeleteSource).toBe(true);
    expect(source.autoDeleteIntermediates).toBe(false);
  });
});

describe("durable export record (#444)", () => {
  it("stamps the review with the export time and bundle name on success", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const runDir = writeRun(configDir, "run-1");
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_EXPORT_REEL), "the reel");
    const service = makeService(configDir, {}, destination);

    const result = await service.exportRun("run-1");

    const review = readReview(configDir, "run-1");
    expect(typeof review.exportedAt).toBe("number");
    expect(review.exportBundle).toBe(result.bundleName);
  });

  it("writes nothing on a failed export", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    // A reel that is a directory makes the copy fail after staging exists.
    const runDir = writeRun(configDir, "run-1");
    fs.mkdirSync(path.join(runDir, HIGHLIGHTS_EXPORT_REEL));
    const service = makeService(configDir, {}, destination);

    await expect(service.exportRun("run-1")).rejects.toThrow(/could not be written/i);
    expect(readReview(configDir, "run-1")).not.toHaveProperty("exportedAt");
  });
});

describe("intermediates cleanup (#444)", () => {
  it("deletes the previews folder on export when the toggle is on", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const runDir = writeRun(configDir, "run-1", { previews: ["preview-1.mp4", "preview-2.mp4"] });
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_EXPORT_REEL), "the reel");
    const service = makeService(configDir, { autoDeleteIntermediates: true }, destination);

    await service.exportRun("run-1");

    expect(fs.existsSync(path.join(runDir, "previews"))).toBe(false);
    const manifest = readManifest(configDir, "run-1");
    const deleted = manifest.cleanup?.flatMap((event) => event.deleted) ?? [];
    expect(deleted.filter((d) => d.rule === "intermediates")).toHaveLength(2);
    expect(deleted.every((d) => d.path.startsWith(path.join(runDir, "previews")))).toBe(true);
    expect(deleted.every((d) => d.sizeBytes === 20)).toBe(true);
  });

  it("leaves the previews folder alone when the toggle is off", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const runDir = writeRun(configDir, "run-1", { previews: ["preview-1.mp4"] });
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_EXPORT_REEL), "the reel");
    const service = makeService(configDir, {}, destination);

    await service.exportRun("run-1");

    expect(fs.existsSync(path.join(runDir, "previews", "preview-1.mp4"))).toBe(true);
  });

  it("deletes nothing for a run that was only rendered or approved", async () => {
    for (const state of ["rendered", "approved"] as const) {
      const configDir = tempDir();
      writeRun(configDir, "run-1", { reviewState: state, previews: ["preview-1.mp4"] });
      await sweep(configDir, { ...defaultHighlights(), autoDeleteIntermediates: true, autoDeleteSource: true }, () => 10_000);
      expect(fs.existsSync(path.join(runsRoot(configDir), "run-1", "previews", "preview-1.mp4"))).toBe(true);
    }
  });
});

describe("source cleanup (#444)", () => {
  it("deletes the source at export when the toggle is on with retention 0", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    const runDir = writeRun(configDir, "run-1", { sourcePath: source });
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_EXPORT_REEL), "the reel");
    const service = makeService(configDir, { autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, destination);

    await service.exportRun("run-1");

    expect(fs.existsSync(source)).toBe(false);
    const manifest = readManifest(configDir, "run-1");
    const deleted = manifest.cleanup?.flatMap((event) => event.deleted) ?? [];
    expect(deleted).toContainEqual({ path: source, sizeBytes: 30, rule: "source" });
  });

  it("keeps the source before retention elapses, then a later sweep deletes it", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    writeRun(configDir, "run-1", { sourcePath: source, exportedAt: 1_000 });
    const settings = { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 2 };

    // Before the window: nothing deleted.
    await sweep(configDir, settings, () => 1_000 + 2 * 86_400_000 - 1);
    expect(fs.existsSync(source)).toBe(true);

    // After the window: deleted, and recorded once.
    await sweep(configDir, settings, () => 1_000 + 2 * 86_400_000);
    expect(fs.existsSync(source)).toBe(false);
    const manifest = readManifest(configDir, "run-1");
    expect(manifest.cleanup?.flatMap((event) => event.deleted)).toContainEqual({ path: source, sizeBytes: 30, rule: "source" });
  });

  it("blocks deletion when an active (no-report) run shares the source, and records the skip", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    writeRun(configDir, "run-a", { sourcePath: source, exportedAt: 1_000 });
    writeRun(configDir, "run-b", { sourcePath: source, report: false });

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(source)).toBe(true);
    const manifest = readManifest(configDir, "run-a");
    const skipped = manifest.cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: source, reason: "Another run for this recording is still going (run-b)." });
  });

  it("blocks deletion when a rendered-but-unexported run shares the source", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    writeRun(configDir, "run-a", { sourcePath: source, exportedAt: 1_000 });
    // rendered, reported, but no exportedAt on the review.
    writeRun(configDir, "run-b", { sourcePath: source, reviewState: "rendered" });

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(source)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: source, reason: "Another run for this recording has not been exported yet (run-b)." });
  });

  it("blocks on a genuinely failed run sharing the source", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    writeRun(configDir, "run-a", { sourcePath: source, exportedAt: 1_000 });
    // A failed report is retryable, so it still holds the recording.
    writeRun(configDir, "run-b", { sourcePath: source, reportStatus: "failed" });

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(source)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: source, reason: "Another run for this recording failed and could still be retried (run-b)." });
  });

  it("does not re-skip the same block on a later sweep", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    writeRun(configDir, "run-a", { sourcePath: source, exportedAt: 1_000 });
    writeRun(configDir, "run-b", { sourcePath: source, report: false });

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);
    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 6_000);

    const manifest = readManifest(configDir, "run-a");
    const skips = manifest.cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skips).toEqual([{ path: source, reason: "Another run for this recording is still going (run-b)." }]);
  });

  it("survives a missing source file and records the deletion with size 0", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "already-gone.mp4");
    writeRun(configDir, "run-1", { sourcePath: source, exportedAt: 1_000 });

    await expect(sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000)).resolves.toBeUndefined();

    const manifest = readManifest(configDir, "run-1");
    expect(manifest.cleanup?.flatMap((event) => event.deleted)).toContainEqual({ path: source, sizeBytes: 0, rule: "source" });
  });

  it("does not re-delete intermediates once an earlier event already removed them", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "run-1", {
      exportedAt: 1_000,
      previews: ["preview-1.mp4"],
      cleanup: [{ at: 900, deleted: [{ path: "/old/preview-0.mp4", sizeBytes: 1, rule: "intermediates" }], skipped: [] }],
    });
    // The previews folder has a new file that appeared after the first sweep.
    await sweep(configDir, { ...defaultHighlights(), autoDeleteIntermediates: true }, () => 5_000);

    // Already cleaned for intermediates, so the new file stays.
    expect(fs.existsSync(path.join(runDir, "previews", "preview-1.mp4"))).toBe(true);
    expect(readManifest(configDir, "run-1").cleanup).toHaveLength(1);
  });
});

describe("source cleanup — sibling review state (#777)", () => {
  it("blocks when a success-report sibling has no review.json yet", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    writeRun(configDir, "run-a", { sourcePath: source, exportedAt: 1_000 });
    // Prep succeeded, but review has not started, so there is no review.json.
    const siblingDir = writeRun(configDir, "run-b", { sourcePath: source });
    fs.rmSync(path.join(siblingDir, HIGHLIGHTS_REVIEW_FILE));

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(source)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: source, reason: "Another run for this recording has not been reviewed yet (run-b)." });
  });

  it("blocks when a sibling's review.json is malformed", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    writeRun(configDir, "run-a", { sourcePath: source, exportedAt: 1_000 });
    const siblingDir = writeRun(configDir, "run-b", { sourcePath: source });
    fs.writeFileSync(path.join(siblingDir, HIGHLIGHTS_REVIEW_FILE), "{not json");

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(source)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: source, reason: "Another run for this recording has an unreadable review (run-b)." });
  });

  it("does not block on a cancelled run with no review (terminal)", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    writeRun(configDir, "run-a", { sourcePath: source, exportedAt: 1_000 });
    const siblingDir = writeRun(configDir, "run-b", { sourcePath: source, reportStatus: "cancelled" });
    fs.rmSync(path.join(siblingDir, HIGHLIGHTS_REVIEW_FILE));

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(source)).toBe(false);
  });

  it("blocks when a partial-report sibling has no review.json yet (BF3-SB1)", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    writeRun(configDir, "run-a", { sourcePath: source, exportedAt: 1_000 });
    // Prep finished with degradation and produced a report, but review has not
    // started, so there is no review.json. A partial run is reviewable and its
    // review still needs the recording, exactly like a success run (#777).
    const siblingDir = writeRun(configDir, "run-b", { sourcePath: source, reportStatus: "partial" });
    fs.rmSync(path.join(siblingDir, HIGHLIGHTS_REVIEW_FILE));

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(source)).toBe(true);
    const skipped = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.skipped) ?? [];
    expect(skipped).toContainEqual({ path: source, reason: "Another run for this recording has not been reviewed yet (run-b)." });
  });
});

describe("source cleanup — published siblings and VOD runs (regressions)", () => {
  it("does not block source deletion on a published sibling run", async () => {
    const configDir = tempDir();
    const source = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(source, "x".repeat(30));
    writeRun(configDir, "run-a", { sourcePath: source, exportedAt: 1_000 });
    const siblingDir = writeRun(configDir, "run-b", { sourcePath: source });
    // The sibling went on to publish: its review sits in the terminal
    // `published` state (past rendered), with the video id persisted. A
    // published run is delivered — it no longer holds the recording.
    fs.writeFileSync(
      path.join(siblingDir, HIGHLIGHTS_REVIEW_FILE),
      JSON.stringify({ version: 1, state: "published", reelTitleLine: "", vodTitleLine: "", updatedAt: 2_000, publishedAt: 1_500, publishedVideoId: "video-9" }),
    );

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    expect(fs.existsSync(source)).toBe(false);
    const deleted = readManifest(configDir, "run-a").cleanup?.flatMap((event) => event.deleted) ?? [];
    expect(deleted).toContainEqual({ path: source, sizeBytes: 30, rule: "source" });
  });

  it("records no phantom source deletion for VOD-only runs", async () => {
    const configDir = tempDir();
    for (const runId of ["vod-1", "vod-2"]) {
      const runDir = writeRun(configDir, runId, { exportedAt: 1_000 });
      // Rewrite the manifest source as a twitch-vod source: there is no
      // local recording file for the sweep to delete.
      const manifest = readManifest(configDir, runId);
      manifest.sources = [{
        key: "s1",
        source: {
          kind: "twitch-vod",
          vodId: `vod-${runId}`,
          broadcasterId: "1234",
          sessionStartedAtMs: 0,
          vodCreatedAtMs: 0,
          vodDurationSec: 3600,
          mutedSegments: null,
        },
      }];
      fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    }

    await sweep(configDir, { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 }, () => 5_000);

    for (const runId of ["vod-1", "vod-2"]) {
      const cleanup = readManifest(configDir, runId).cleanup ?? [];
      const deleted = cleanup.flatMap((event) => event.deleted);
      const skipped = cleanup.flatMap((event) => event.skipped);
      expect(deleted.filter((item) => item.rule === "source")).toEqual([]);
      expect(deleted.some((item) => item.path === "")).toBe(false);
      expect(skipped.some((item) => item.path === "")).toBe(false);
    }
  });
});
