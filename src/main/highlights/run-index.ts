/**
 * The Highlights run index (#485). A run's report lives inside the run's own
 * folder, and a discarded run takes its folder with it, so nothing then says
 * the run happened. This is the record that outlives it: one private file in
 * the Highlights folder, beside the `runs` folder it describes, with one row
 * per run.
 *
 * A row is written when a run ends. An ending that follows for the same run
 * replaces its row where it sits, so a run that was retried keeps one row and
 * a row that is already right is not written again. At most
 * HIGHLIGHTS_RUN_INDEX_CAP rows are kept, the oldest given up first.
 *
 * A row is redacted before it is stored. Nothing here throws and no promise
 * here rejects, so a failed save never reaches the run it describes: the rows
 * stay whole in memory, and the next row tries the file again.
 */

import path from "node:path";
import {
  HIGHLIGHTS_RUN_INDEX_CAP,
  HIGHLIGHTS_RUN_INDEX_REASON_MAX,
  HIGHLIGHT_STEPS,
  type HighlightStepId,
  type HighlightsRunIndexRow,
  type JobManifest,
  type RunReport,
} from "../../shared/highlights";
import { readJson, tightenFile, writePrivateJson } from "../../shared/private-file";
import { redactDeep } from "../../shared/redact";
import { jsonObject } from "../../shared/record";
import { primarySourceOf, runSourceLabel, sourceNameOf } from "./source";

export const HIGHLIGHTS_RUN_INDEX_FILE = "highlights-index.json";

const STATUSES: readonly HighlightsRunIndexRow["status"][] = ["success", "partial", "failed", "cancelled", "interrupted"];
/** A file name is bounded by the file systems that hold the recordings. */
const NAME_MAX = 255;

/** A manifest whose report is there: a run that has ended. */
export type FinishedManifest = JobManifest & { report: RunReport };

/** The index row for a run, from the manifest that just recorded its report. */
export function runIndexRow(run: FinishedManifest): HighlightsRunIndexRow {
  const multi = run.sources.length > 1;
  const primary = primarySourceOf(run);
  const row: HighlightsRunIndexRow = {
    runId: run.runId,
    sourceName: multi ? runSourceLabel(run) : sourceNameOf(primary),
    sourceKind: multi ? "multi" : primary.kind,
    status: run.report.status,
    startedAt: run.createdAt,
    finishedAt: run.report.finishedAt,
  };
  if (multi) row.sourceCount = run.sources.length;
  if (run.report.failedStep) row.failedStep = run.report.failedStep;
  if (run.report.reason) row.reason = run.report.reason;
  return row;
}

export class HighlightsRunIndex {
  readonly file: string;
  private entries: HighlightsRunIndexRow[] = [];
  /** The latest save. It never rejects, so a failed one is not the next one's problem. */
  private saving: Promise<void> = Promise.resolve();

  constructor(options: { dir: string }) {
    this.file = path.join(options.dir, HIGHLIGHTS_RUN_INDEX_FILE);
    this.entries = readRows(readJson(this.file));
    tightenFile(this.file);
  }

  /** Every row, oldest first. Each one is a copy. */
  rows(): HighlightsRunIndexRow[] {
    return this.entries.map((row) => ({ ...row }));
  }

  /**
   * Put one run in the index. The rows take it at once, and the file is
   * queued on the spot behind any save of it still waiting: the write queue
   * keeps saves of one file in order and merges the ones still waiting. The
   * promise settles when the row is in the file, or when its save failed. It
   * never rejects.
   */
  record(row: HighlightsRunIndexRow): Promise<void> {
    try {
      const next = storedRow(row);
      if (next) {
        const index = this.entries.findIndex((item) => item.runId === next.runId);
        // A row that is already right is not written again.
        if (index >= 0 && sameRow(this.entries[index], next)) return this.saving;
        if (index >= 0) {
          // The row stays where it is: the run keeps its place among the oldest.
          this.entries[index] = next;
        } else {
          this.entries = [...this.entries, next].slice(-HIGHLIGHTS_RUN_INDEX_CAP);
        }
        this.saving = writePrivateJson(this.file, { version: 1, rows: this.entries }).catch(() => undefined);
      }
    } catch {
      // Nothing that records may throw into the path it records.
    }
    return this.saving;
  }
}

function readRows(input: unknown): HighlightsRunIndexRow[] {
  const row = jsonObject(input);
  if (!row || row.version !== 1 || !Array.isArray(row.rows)) return [];
  const rows: HighlightsRunIndexRow[] = [];
  for (const item of row.rows) {
    const stored = storedRow(item);
    if (stored) rows.push(stored);
  }
  // One row per run: a file that says otherwise keeps the newest row for a run.
  const seen = new Set<string>();
  return rows.reverse().filter((stored) => {
    if (seen.has(stored.runId)) return false;
    seen.add(stored.runId);
    return true;
  }).reverse().slice(-HIGHLIGHTS_RUN_INDEX_CAP);
}

/**
 * The row as the file keeps it: a redacted copy with every field in shape.
 * A row with no run id, or no status this file knows, is null and is not
 * stored. `failedStep` and `reason` are kept only when they are given.
 */
function storedRow(input: unknown): HighlightsRunIndexRow | null {
  const row = jsonObject(redactDeep(input));
  const status = row?.status;
  if (!row || typeof row.runId !== "string" || !row.runId) return null;
  if (typeof status !== "string" || !STATUSES.includes(status as HighlightsRunIndexRow["status"])) return null;
  const text = (value: unknown, max: number): string => (typeof value === "string" ? value.slice(0, max) : "");
  const time = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);
  const out: HighlightsRunIndexRow = {
    runId: row.runId.slice(0, 255),
    sourceName: text(row.sourceName, NAME_MAX),
    sourceKind: row.sourceKind === "twitch-vod" || row.sourceKind === "multi" ? (row.sourceKind as "twitch-vod" | "multi") : "file",
    status: status as HighlightsRunIndexRow["status"],
    startedAt: time(row.startedAt),
    finishedAt: time(row.finishedAt),
  };
  // `failedStep` and `reason` are kept only when they were given. The redacted
  // copy cannot tell a field that holds nothing from any other value it
  // cannot keep (both come back a marker), so they are read from what was
  // handed in. A descriptor is used for it, as redactDeep does, so a getter
  // is never run.
  const given = jsonObject(input);
  const handed = (name: string): unknown => {
    const own = given ? Object.getOwnPropertyDescriptor(given, name) : undefined;
    return own && "value" in own ? own.value : undefined;
  };
  const failedStep = handed("failedStep");
  if (typeof failedStep === "string" && (HIGHLIGHT_STEPS as readonly string[]).includes(failedStep)) out.failedStep = failedStep as HighlightStepId;
  const reason = handed("reason");
  if (typeof reason === "string" && reason) out.reason = text(row.reason, HIGHLIGHTS_RUN_INDEX_REASON_MAX);
  const sourceCount = handed("sourceCount");
  if (typeof sourceCount === "number" && Number.isInteger(sourceCount) && sourceCount > 0) out.sourceCount = sourceCount;
  return out;
}

/** Whether two rows say the same thing, so the second need not be written. */
function sameRow(a: HighlightsRunIndexRow, b: HighlightsRunIndexRow): boolean {
  return a.status === b.status
    && a.sourceName === b.sourceName
    && a.sourceKind === b.sourceKind
    && a.sourceCount === b.sourceCount
    && a.startedAt === b.startedAt
    && a.finishedAt === b.finishedAt
    && a.failedStep === b.failedStep
    && a.reason === b.reason;
}
