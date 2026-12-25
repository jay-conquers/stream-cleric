import { lstat, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface ReapSummary {
  scanned: number;
  reaped: number;
  skipped: number;
  capped: boolean;
}

/**
 * A live test's temp dir is minutes old at most (testTimeout is 20s), so an
 * hour can never reap a running suite's dirs — including a second suite
 * running concurrently on the same machine.
 */
const STALE_MS = 60 * 60_000;

/** Never spend a whole suite startup deleting a pathological temp root. */
const MAX_REAP_PER_RUN = 50_000;

/** Soft wall-clock budget for one reap pass. */
const TIME_BUDGET_MS = 30_000;

/** Small parallel batches keep a huge leak from becoming one giant Promise.all. */
const DELETE_BATCH_SIZE = 16;

/**
 * Remove stale `cleric-*` directories left in `root` when a Vitest worker is
 * killed before teardown runs. Only the exact `cleric-` prefix is considered,
 * only real directories (lstat, never following symlinks) older than
 * `STALE_MS` are touched, and per-entry failures are counted as skipped so
 * this function never throws. The caller decides whether to log the summary.
 */
export async function reapStaleClericTempDirs(root = os.tmpdir(), now = Date.now()): Promise<ReapSummary> {
  const summary: ReapSummary = { scanned: 0, reaped: 0, skipped: 0, capped: false };
  const startedAt = Date.now();
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return summary;
  }

  const cutoff = now - STALE_MS;
  const candidates: string[] = [];
  for (const name of names) {
    if (Date.now() - startedAt >= TIME_BUDGET_MS) {
      summary.capped = true;
      break;
    }
    if (!name.startsWith("cleric-")) continue;
    summary.scanned += 1;
    const full = path.join(root, name);
    try {
      const stats = await lstat(full);
      if (!stats.isDirectory() || stats.mtimeMs >= cutoff) {
        summary.skipped += 1;
        continue;
      }
      candidates.push(full);
    } catch {
      summary.skipped += 1;
    }
  }

  let index = 0;
  while (index < candidates.length) {
    if (summary.reaped >= MAX_REAP_PER_RUN || Date.now() - startedAt >= TIME_BUDGET_MS) {
      summary.capped = true;
      break;
    }
    const budgetLeft = MAX_REAP_PER_RUN - summary.reaped;
    const batch = candidates.slice(index, index + Math.min(DELETE_BATCH_SIZE, budgetLeft));
    const results = await Promise.allSettled(batch.map((dir) => rm(dir, { recursive: true })));
    for (const result of results) {
      if (result.status === "fulfilled") summary.reaped += 1;
      else summary.skipped += 1;
    }
    index += batch.length;
  }

  return summary;
}
