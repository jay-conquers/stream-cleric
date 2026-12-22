/**
 * Highlights (automatic-highlights wave 1) shared surface.
 *
 * Settings are deliberately minimal: a source folder and the whisper model.
 * The run manifest and step list are also here so the persisted format is
 * single-sourced between the job store (main) and the future desk UI (#430).
 */

/** Settings block. Additive: absent keys fill in from the defaults. */
export interface HighlightsSettings {
  /** Folder the HL2 recorder (#429) writes recordings into. Empty = not configured. */
  sourceFolder: string;
  /** Whisper model used for transcription. */
  whisperModel: "small" | "base";
}

export function defaultHighlights(): HighlightsSettings {
  return { sourceFolder: "", whisperModel: "small" };
}

export function highlightsFromPatch(current: HighlightsSettings | undefined, patch: unknown): HighlightsSettings {
  const base = current ?? defaultHighlights();
  const row = patch && typeof patch === "object" && !Array.isArray(patch) ? (patch as Record<string, unknown>) : {};
  const sourceFolder = typeof row.sourceFolder === "string" ? row.sourceFolder.trim() : base.sourceFolder;
  const whisperModel = row.whisperModel === "base" || row.whisperModel === "small" ? row.whisperModel : base.whisperModel;
  return { sourceFolder, whisperModel };
}

/** Every pipeline step. This wave implements through `shortlist`; the rest exist in the type only. */
export const HIGHLIGHT_STEPS = ["source", "transcribe", "scan", "shortlist", "render", "review", "upload"] as const;

export type HighlightStepId = (typeof HIGHLIGHT_STEPS)[number];

export type StepStatus = "pending" | "running" | "done" | "failed";

/** A single step's record in the run manifest. */
export interface StepRecord {
  status: StepStatus;
  startedAt?: number;
  endedAt?: number;
  detail?: string;
}

/** Terminal statuses that a run can land in. `running` is the only non-terminal one. */
export type RunStatus = "running" | "success" | "partial" | "failed" | "cancelled" | "interrupted";

/** The delivery report. A highlights run NEVER ends without one. */
export interface RunReport {
  status: Exclude<RunStatus, "running">;
  /** One human-readable line describing the outcome. */
  summary: string;
  /** Step id → artifact path, for steps that produced one. */
  artifacts: Record<string, string>;
  finishedAt: number;
  /** Set when the run failed, was interrupted, or was cancelled. */
  failedStep?: HighlightStepId;
  /** Why the run ended the way it did. Empty for a clean success. */
  reason?: string;
  /** Last heartbeat seen when the run was reconciled to `interrupted`. */
  lastHeartbeat?: number;
}

/** The `job.json` manifest written with the durable-write pattern. */
export interface JobManifest {
  version: 1;
  runId: string;
  sourcePath: string;
  /** Recording-relative zero for session signals (file birthtime/mtime or caller-supplied). */
  sourceStartMs: number;
  createdAt: number;
  updatedAt: number;
  /** The step the runner is currently on. */
  step: HighlightStepId;
  steps: Record<HighlightStepId, StepRecord>;
  /** Written on progress heartbeats during long steps. */
  heartbeat: number;
  report?: RunReport;
}

/** The light summary the list endpoint returns (and the report the desk reads). */
export interface HighlightsRunView {
  runId: string;
  sourcePath: string;
  createdAt: number;
  step: HighlightStepId;
  status: RunStatus;
  report?: RunReport;
}
