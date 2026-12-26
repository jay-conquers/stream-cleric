/**
 * The job-state seam #640 reads: which Highlights run, if any, is still
 * going right now.
 *
 * It answers from the two sources the page itself uses — each run's `job.json`
 * manifest and the run index — and reads only. It never writes, never
 * reconciles, and never constructs the service, so a caller on the window's
 * close path can ask without starting anything. A run counts as active while
 * its manifest has no report, which is the same test `viewFromManifest` uses
 * to show a run as `running`. The run index is consulted for the one case the
 * manifest cannot settle on its own: the runner and the startup reconcile put
 * the index row out before the manifest write, so a row that already names a
 * terminal status means the run has ended even if the manifest has not caught
 * up.
 */

import fs from "node:fs";
import type { JobManifest } from "../../shared/highlights";
import { manifestPath, parseManifest } from "./job-store";
import type { HighlightsRunIndex } from "./run-index";
import { runSourceLabel } from "./source";

export interface ActiveJob {
  runId: string;
  /** The recording the run is preparing, named the way the Highlights page names it. */
  sourceName: string;
  step: string;
  /** The current step's latest detail line, when it has one. */
  detail?: string;
}

/**
 * The newest run whose manifest carries no report, or null when every run has
 * ended, the root is empty, or the root cannot be read. A corrupted manifest is
 * skipped, never thrown over.
 */
export function readActiveJob(runsRoot: string, index: HighlightsRunIndex): ActiveJob | null {
  let names: string[] = [];
  try {
    names = fs.readdirSync(runsRoot);
  } catch {
    return null;
  }
  const finished = new Set(index.rows().map((row) => row.runId));
  let newest: JobManifest | null = null;
  for (const name of names) {
    let text: string;
    try {
      text = fs.readFileSync(manifestPath(runsRoot, name), "utf8");
    } catch {
      continue;
    }
    const manifest = parseManifest(text);
    if (!manifest) continue;
    // A run with a post-report step still going (the clips phase, review, or
    // render) is active even though prep already wrote its success report and
    // index row: those steps run after the report, so the two "finished"
    // checks must not see it as ended.
    const anyRunning = Object.values(manifest.steps).some((record) => record.status === "running");
    if (!anyRunning) {
      if (manifest.report) continue;
      // The index row outlives a manifest write that lagged, and it names the
      // ending: a run in it has already finished, whatever its manifest says.
      if (finished.has(manifest.runId)) continue;
    }
    if (!newest || manifest.createdAt > newest.createdAt) newest = manifest;
  }
  if (!newest) return null;
  const detail = newest.steps[newest.step]?.detail;
  return {
    runId: newest.runId,
    sourceName: runSourceLabel(newest),
    step: newest.step,
    ...(detail ? { detail } : {}),
  };
}
