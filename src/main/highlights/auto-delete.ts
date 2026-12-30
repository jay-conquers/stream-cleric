/**
 * The auto-delete-after-export cleanup sweep (#444), reworked per the
 * multi-stream design §8.1 (#753 Batch MS-3).
 *
 * Once a run has been exported (`review.json` carries an `exportedAt`), the
 * sweep can remove the run's `previews/` intermediates and, once the retention
 * window has passed, each of its file-source recordings — each behind its own
 * settings toggle. Nothing is ever deleted for a run that was only rendered or
 * approved: export is the one terminal delivery trigger.
 *
 * Per-recording semantics (§8.1): every file source of the exported run is its
 * own deletion candidate, keyed by path. Two file sources are the same when
 * their paths are equal; two twitch-vod sources when their vodIds are equal. A
 * recorded deletion is remembered per (rule, path); a skip is not, so it is
 * retried on later sweeps. A sibling run sharing a recording's identity blocks
 * it while the sibling is still going, retryable, unrendered, or unexported —
 * fail-closed: an unreadable runs root or a sibling whose manifest cannot be
 * read blocks rather than clears. A pool entry referencing a recording blocks
 * it with the exact reason `Saved for a future compilation.`, even after its
 * origin run was discarded. The pool check fails CLOSED too: when the index
 * exists but cannot be read, no source recording is deleted this sweep. A
 * success- or partial-report sibling whose review has not started (or whose
 * review file is malformed) also still needs its recording and blocks the
 * delete.
 *
 * The sweep never throws. Every run is processed in its own try/catch, a
 * failed delete is recorded as a skipped entry with its reason, and any other
 * failure is logged and the run left alone.
 */

import fs from "node:fs";
import path from "node:path";
import type { CleanupDeleted, CleanupEvent, CleanupSkipped, HighlightsSettings, JobManifest } from "../../shared/highlights";
import { parseReview, type HighlightsReview } from "../../shared/highlights-review";
import type { HighlightsJobStoreSeam } from "./job-store";
import { readProtectedRecordingPaths } from "./pool";
import { readReview, reviewPath } from "./review";
import { canonicalRecordingPath } from "./source";

const MS_PER_DAY = 86_400_000;

/** The exact reason a pool-referenced recording is kept (design §4). */
export const POOL_PROTECTED_REASON = "Saved for a future compilation.";

export interface SweepAutoDeleteOptions {
  /** The folder of run folders, read for the reference check. */
  runsRoot: string;
  /** The job store, for reading and durably writing manifests. */
  store: HighlightsJobStoreSeam;
  /** The settings the sweep acts on, read at sweep time. */
  settings: HighlightsSettings;
  /** The clock. */
  now: () => number;
  /** Failure logging (the same log the store uses). */
  log?: (message: string) => void;
  /** The pool index path, re-read per recording so a mid-sweep save is seen (#822b). */
  poolIndexPath?: string;
}

/**
 * Sweeps currently running or queued, keyed by runs folder (#863).
 */
const sweepsInFlight = new Map<string, Promise<void>>();

/**
 * Process every run directory once. A run that is not eligible (no
 * `exportedAt`) or already cleaned for a rule is left alone. Per-run failures
 * are logged, never thrown, so one bad run cannot stop the rest.
 *
 * Sweeps are serialized per runs folder (#863): two entry points (startup
 * reconcile and the end of every export) can call while one is still going,
 * and overlapping sweeps would read the same pre-sweep manifest and drop the
 * earlier sweep's cleanup event on the later wholesale write. A second call
 * runs after the first settles instead of processing runs beside it.
 */
export function sweepAutoDelete(options: SweepAutoDeleteOptions): Promise<void> {
  const key = path.resolve(options.runsRoot);
  const previous = sweepsInFlight.get(key) ?? Promise.resolve();
  const current = previous.then(() => runSweep(options), () => runSweep(options));
  const settled = current.then(() => undefined, () => undefined);
  sweepsInFlight.set(key, settled);
  void settled.then(() => {
    if (sweepsInFlight.get(key) === settled) sweepsInFlight.delete(key);
  });
  return current;
}

async function runSweep(options: SweepAutoDeleteOptions): Promise<void> {
  const log = options.log ?? (() => undefined);
  const names = readRunDirectoryNames(options.runsRoot);
  // An unreadable runs root means there is nothing to enumerate. The fail-closed
  // reading lives in the per-recording blocker check, not here.
  if (names === null) {
    log("auto-delete sweep could not read the runs folder, so nothing was cleaned");
    return;
  }
  let warnedUnreadablePool = false;
  const warnUnreadablePool = (): void => {
    if (warnedUnreadablePool) return;
    warnedUnreadablePool = true;
    log("The pool index could not be read, so no recordings were deleted.");
  };
  for (const runId of names) {
    try {
      await processRun(options, runId, warnUnreadablePool);
    } catch (error) {
      log(`auto-delete sweep could not process highlights run ${runId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function processRun(
  options: SweepAutoDeleteOptions,
  runId: string,
  warnUnreadablePool: () => void,
): Promise<void> {
  const manifest = options.store.read(runId);
  if (!manifest) return;
  const runDir = options.store.dirOf(runId);
  const review = readReview(runDir);
  // Only an exported run is eligible. A rendered or approved run is not.
  if (typeof review.exportedAt !== "number") return;

  const deleted: CleanupDeleted[] = [];
  const skipped: CleanupSkipped[] = [];

  if (options.settings.autoDeleteIntermediates && !hasIntermediatesDeletion(manifest)) {
    deleteIntermediates(runDir, options.settings.exportFolder, deleted, skipped);
  }

  if (options.settings.autoDeleteSource) {
    for (const runSource of manifest.sources) {
      if (runSource.source.kind !== "file") continue;
      const sourcePath = runSource.source.path;
      if (!sourcePath) continue;
      if (hasSourceDeletion(manifest, sourcePath)) continue;
      const eligibleAt = (review.firstExportedAt ?? review.exportedAt) + options.settings.autoDeleteSourceRetentionDays * MS_PER_DAY;
      if (options.now() < eligibleAt) continue;
      const protection = options.poolIndexPath ? readProtectedRecordingPaths(options.poolIndexPath) : { ok: true as const, paths: new Set<string>() };
      if (!protection.ok) {
        warnUnreadablePool();
        continue;
      }
      deleteRecording(options, manifest, sourcePath, protection.paths, deleted, skipped);
    }
  }

  if (deleted.length === 0 && skipped.length === 0) return;

  const event: CleanupEvent = { at: options.now(), deleted, skipped };
  const cleanup = purgePhantomPaths(manifest.cleanup ?? []);
  await options.store.write({ ...manifest, cleanup: [...cleanup, event] });
}

/** Whether an earlier sweep already recorded an intermediates deletion. */
function hasIntermediatesDeletion(manifest: JobManifest): boolean {
  return (manifest.cleanup ?? []).some((event) => event.deleted.some((item) => item.rule === "intermediates"));
}

/** Whether an earlier sweep already recorded a source deletion for this exact path. */
function hasSourceDeletion(manifest: JobManifest, sourcePath: string): boolean {
  const identity = canonicalRecordingPath(sourcePath);
  return (manifest.cleanup ?? []).some((event) =>
    event.deleted.some((item) => item.rule === "source" && canonicalRecordingPath(item.path) === identity),
  );
}

/** Delete the run's `previews/` folder contents, never anything at or under the export folder. */
function deleteIntermediates(runDir: string, exportFolder: string, deleted: CleanupDeleted[], skipped: CleanupSkipped[]): void {
  const previewsDir = path.join(runDir, "previews");
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(previewsDir);
  } catch {
    return; // No previews folder: nothing to delete.
  }
  const exportRoot = exportFolder.trim() ? path.resolve(exportFolder.trim()) : "";
  for (const name of entries) {
    const file = path.join(previewsDir, name);
    // The intermediates rule never deletes anything at or under the export
    // folder, which may point inside a run's previews/.
    if (exportRoot && isAtOrUnder(exportRoot, file)) continue;
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(file).size;
    } catch {
      sizeBytes = 0;
    }
    try {
      fs.rmSync(file, { recursive: true, force: true });
    } catch {
      skipped.push({ path: file, reason: "This preview could not be deleted." });
      continue;
    }
    deleted.push({ path: file, sizeBytes, rule: "intermediates" });
  }
  // The folder goes last, and only when it is empty: a bundle the export guard
  // kept must survive the folder removal too.
  try {
    fs.rmdirSync(previewsDir);
  } catch {
    // A leftover empty folder, or one still holding a protected bundle, stays.
  }
}

/**
 * Delete one file-source recording, or record why it stayed. The recording goes
 * only when no pool entry references it and no other run still needs it.
 */
function deleteRecording(
  options: SweepAutoDeleteOptions,
  manifest: JobManifest,
  sourcePath: string,
  poolProtected: ReadonlySet<string>,
  deleted: CleanupDeleted[],
  skipped: CleanupSkipped[],
): void {
  if (poolProtected.has(canonicalRecordingPath(sourcePath))) {
    recordSkipOnce(manifest, skipped, sourcePath, POOL_PROTECTED_REASON);
    return;
  }
  const blocker = recordingBlocked(options, manifest, sourcePath);
  if (blocker) {
    recordSkipOnce(manifest, skipped, sourcePath, blocker);
    return;
  }
  if (!fs.existsSync(sourcePath)) {
    deleted.push({ path: sourcePath, sizeBytes: 0, rule: "source" });
    return;
  }
  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(sourcePath).size;
  } catch {
    sizeBytes = 0;
  }
  try {
    fs.rmSync(sourcePath, { force: true });
  } catch {
    skipped.push({ path: sourcePath, reason: "The source recording could not be deleted." });
    return;
  }
  deleted.push({ path: sourcePath, sizeBytes, rule: "source" });
}

/** Append a skip once: the same path + reason is not recorded again in the run's latest event. */
function recordSkipOnce(manifest: JobManifest, skipped: CleanupSkipped[], path: string, reason: string): void {
  const latest = manifest.cleanup?.[manifest.cleanup.length - 1];
  const already = latest?.skipped.some((s) => s.path === path && s.reason === reason);
  if (!already) skipped.push({ path, reason });
}

/**
 * Whether another run still needs this recording, as a plain-words reason, or
 * null when it is clear. Checks every source of every other run directory.
 *
 * Fail-closed: an unreadable runs root, or a sibling directory whose manifest
 * cannot be read, reads as BLOCKING (the other runs could not be checked),
 * never as clear.
 */
export function recordingBlocked(options: SweepAutoDeleteOptions, manifest: JobManifest, sourcePath: string): string | null {
  const identity = canonicalRecordingPath(sourcePath);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(options.runsRoot, { withFileTypes: true });
  } catch {
    return "The other runs could not be checked.";
  }
  for (const entry of entries) {
    // Directory entries only: the index file and any non-directory are not runs.
    if (!entry.isDirectory()) continue;
    if (entry.name === manifest.runId) continue;
    const other = options.store.read(entry.name);
    // A sibling run directory whose manifest cannot be read blocks (fail-closed).
    if (!other) return "The other runs could not be checked.";
    const shares = other.sources.some((runSource) =>
      runSource.source.kind === "file" && canonicalRecordingPath(runSource.source.path) === identity,
    );
    if (!shares) continue;
    const blocker = siblingBlockReason(options, other);
    if (blocker) return blocker;
  }
  return null;
}

/** Why a sibling run sharing the recording's identity blocks its deletion, or null. */
function siblingBlockReason(options: SweepAutoDeleteOptions, other: JobManifest): string | null {
  const otherId = other.runId;
  // Still going: no report yet.
  if (!other.report) {
    return `Another run for this recording is still going (${otherId}).`;
  }
  // Retryable: a failed or interrupted report means it could be resumed.
  if (other.report.status === "failed" || other.report.status === "interrupted") {
    return `Another run for this recording failed and could still be retried (${otherId}).`;
  }
  // A cancelled report is terminal and does not hold the recording.
  const otherReview = readReviewIfPresent(options.store.dirOf(otherId));
  if (otherReview.kind === "malformed") {
    // The review exists but cannot be understood, so its state is unknown.
    return `Another run for this recording has an unreadable review (${otherId}).`;
  }
  if (otherReview.kind === "missing") {
    // A successful or partial run whose review has not started still needs the
    // recording: review.json is written only when review begins (#777, BF3-SB1).
    // `partial` is a report with degradation, not a terminal status: its review
    // and render still read the file source's recording.
    if (other.report.status === "success" || other.report.status === "partial") {
      return `Another run for this recording has not been reviewed yet (${otherId}).`;
    }
    return null;
  }
  const review = otherReview.review;
  // A published run is past rendered and delivered, so it never blocks.
  if (review.state === "published") return null;
  if (review.state !== "rendered") {
    return `Another run for this recording has not been rendered yet (${otherId}).`;
  }
  if (typeof review.exportedAt !== "number") {
    return `Another run for this recording has not been exported yet (${otherId}).`;
  }
  return null;
}

/** The run directory names, or null when the runs root cannot be read. */
function readRunDirectoryNames(runsRoot: string): string[] | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(runsRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/**
 * The persisted review, distinguishing a missing file from one whose state is
 * unknown (unreadable text or a malformed shape). Both used to collapse to
 * `null`, which let a prep-complete sibling look terminal (#777).
 */
type ReviewReadResult =
  | { kind: "present"; review: HighlightsReview }
  | { kind: "missing" }
  | { kind: "malformed" };

function readReviewIfPresent(runDir: string): ReviewReadResult {
  const file = reviewPath(runDir);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { kind: "missing" };
    return { kind: "malformed" };
  }
  try {
    const review = parseReview(JSON.parse(text));
    return review ? { kind: "present", review } : { kind: "malformed" };
  } catch {
    return { kind: "malformed" };
  }
}

/** Whether `file` is at or under `root` (both resolved). */
function isAtOrUnder(root: string, file: string): boolean {
  const resolved = path.resolve(file);
  return resolved === root || resolved.startsWith(`${root}${path.sep}`);
}

/** Drop the pre-v3 `{path:""}` source-rule deletions from a run's cleanup history. */
function purgePhantomPaths(cleanup: CleanupEvent[]): CleanupEvent[] {
  return cleanup
    .map((event) => ({
      ...event,
      deleted: event.deleted.filter((item) => !(item.rule === "source" && item.path === "")),
    }))
    .filter((event) => event.deleted.length > 0 || event.skipped.length > 0);
}
