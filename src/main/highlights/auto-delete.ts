/**
 * The auto-delete-after-export cleanup sweep (#444).
 *
 * Once a run has been exported (`review.json` carries an `exportedAt`), the
 * sweep can remove the run's `previews/` intermediates and, once the retention
 * window has passed, the source recording — each behind its own settings
 * toggle. Nothing is ever deleted for a run that was only rendered or
 * approved: export is the one terminal delivery trigger.
 *
 * The sweep never throws. Every run is processed in its own try/catch, a
 * failed delete is recorded as a skipped entry with its reason, and any other
 * failure is logged and the run left alone.
 */

import fs from "node:fs";
import path from "node:path";
import type { CleanupDeleted, CleanupEvent, CleanupSkipped, HighlightsSettings, JobManifest } from "../../shared/highlights";
import { parseReview, type HighlightsReview } from "../../shared/highlights-review";
import { HighlightsJobStore } from "./job-store";
import { readReview, reviewPath } from "./review";
import { primarySourceOf, sourcePathOf } from "./source";

const MS_PER_DAY = 86_400_000;

export interface SweepAutoDeleteOptions {
  /** The folder of run folders, read for the reference check. */
  runsRoot: string;
  /** The job store, for reading and durably writing manifests. */
  store: HighlightsJobStore;
  /** The settings the sweep acts on, read at sweep time. */
  settings: HighlightsSettings;
  /** The clock. */
  now: () => number;
  /** Failure logging (the same log the store uses). */
  log?: (message: string) => void;
}

/**
 * Process every run dir once. A run that is not eligible (no `exportedAt`) or
 * already cleaned for a rule is left alone. Per-run failures are logged, never
 * thrown, so one bad run cannot stop the rest.
 */
export async function sweepAutoDelete(options: SweepAutoDeleteOptions): Promise<void> {
  const log = options.log ?? (() => undefined);
  let names: string[] = [];
  try {
    names = fs.readdirSync(options.runsRoot);
  } catch {
    return;
  }
  for (const runId of names) {
    try {
      await processRun(options, runId);
    } catch (error) {
      log(`auto-delete sweep could not process highlights run ${runId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

async function processRun(options: SweepAutoDeleteOptions, runId: string): Promise<void> {
  const manifest = options.store.read(runId);
  if (!manifest) return;
  const runDir = options.store.dirOf(runId);
  const review = readReview(runDir);
  // Only an exported run is eligible. A rendered or approved run is not.
  if (typeof review.exportedAt !== "number") return;

  const deleted: CleanupDeleted[] = [];
  const skipped: CleanupSkipped[] = [];

  if (options.settings.autoDeleteIntermediates && !hasDeletion(manifest, "intermediates")) {
    deleteIntermediates(runDir, deleted, skipped);
  }

  const source = primarySourceOf(manifest);
  if (options.settings.autoDeleteSource && source.kind === "file" && sourcePathOf(source) !== "" && !hasDeletion(manifest, "source")) {
    const eligibleAt = review.exportedAt + options.settings.autoDeleteSourceRetentionDays * MS_PER_DAY;
    if (options.now() >= eligibleAt) {
      deleteSource(options, manifest, deleted, skipped);
    }
  }

  if (deleted.length === 0 && skipped.length === 0) return;

  const event: CleanupEvent = { at: options.now(), deleted, skipped };
  const cleanup = [...(manifest.cleanup ?? []), event];
  await options.store.write({ ...manifest, cleanup });
}

/** Whether an earlier sweep already recorded a deletion for this rule. */
function hasDeletion(manifest: JobManifest, rule: CleanupDeleted["rule"]): boolean {
  return (manifest.cleanup ?? []).some((event) => event.deleted.some((item) => item.rule === rule));
}

/** Delete the run's `previews/` folder contents, then the folder. Only files are recorded. */
function deleteIntermediates(runDir: string, deleted: CleanupDeleted[], skipped: CleanupSkipped[]): void {
  const previewsDir = path.join(runDir, "previews");
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(previewsDir);
  } catch {
    return; // No previews folder: nothing to delete.
  }
  for (const name of entries) {
    const file = path.join(previewsDir, name);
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
  // The folder itself goes last, once it is empty. A leftover empty folder is
  // harmless and is not recorded as a file deletion.
  try {
    fs.rmSync(previewsDir, { recursive: true, force: true });
  } catch {
    // Nothing is recorded for the folder; the files are already gone.
  }
}

/**
 * Delete the source recording, or record why it stayed. The source goes only
 * when no other run still needs it (the reference check) and, if it is already
 * gone, the deletion is recorded with size 0 so the sweep never revisits it.
 */
function deleteSource(options: SweepAutoDeleteOptions, manifest: JobManifest, deleted: CleanupDeleted[], skipped: CleanupSkipped[]): void {
  const sourcePath = sourcePathOf(primarySourceOf(manifest));
  const blocker = sourceBlocked(options, manifest);
  if (blocker) {
    // A block is remembered once: the same path + reason is not appended again
    // to the run's latest cleanup event.
    const latest = manifest.cleanup?.[manifest.cleanup.length - 1];
    const already = latest?.skipped.some((s) => s.path === sourcePath && s.reason === blocker);
    if (!already) skipped.push({ path: sourcePath, reason: blocker });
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

/**
 * Whether another run still needs this source, as a plain-words reason, or
 * null when the source is clear. A run with no report is still going; a run
 * with a report but a review that is not rendered-and-exported still holds the
 * recording. A run with a report and no review, or a rendered-and-exported
 * review, does not block; nor does a published review — it is past rendered and
 * delivered, so it never blocks. A discarded run has no dir and cannot block.
 */
function sourceBlocked(options: SweepAutoDeleteOptions, manifest: JobManifest): string | null {
  let names: string[] = [];
  try {
    names = fs.readdirSync(options.runsRoot);
  } catch {
    return null;
  }
  for (const otherId of names) {
    if (otherId === manifest.runId) continue;
    const other = options.store.read(otherId);
    if (!other) continue;
    if (sourcePathOf(primarySourceOf(other)) !== sourcePathOf(primarySourceOf(manifest))) continue;
    if (!other.report) {
      return `Another run for this recording is still going (${otherId}).`;
    }
    const otherReview = readReviewIfPresent(options.store.dirOf(otherId));
    if (!otherReview) continue; // A report with no review does not block.
    // A published run is past rendered and delivered — the reel is on its way
    // out, so it no longer holds the recording and never blocks.
    if (otherReview.state === "published") continue;
    if (otherReview.state !== "rendered") {
      return `Another run for this recording has not been rendered yet (${otherId}).`;
    }
    if (typeof otherReview.exportedAt !== "number") {
      return `Another run for this recording has not been exported yet (${otherId}).`;
    }
  }
  return null;
}

/** The persisted review, or null when the file is missing or malformed. */
function readReviewIfPresent(runDir: string): HighlightsReview | null {
  const file = reviewPath(runDir);
  if (!fs.existsSync(file)) return null;
  try {
    return parseReview(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}
