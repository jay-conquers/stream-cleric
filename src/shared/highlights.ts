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
  /**
   * Folder the render phase also copies pool clips into. Empty (the default)
   * means no export; a live pool is never written or rotated automatically.
   */
  poolExportFolder: string;
}

export function defaultHighlights(): HighlightsSettings {
  return { sourceFolder: "", whisperModel: "small", poolExportFolder: "" };
}

export function highlightsFromPatch(current: HighlightsSettings | undefined, patch: unknown): HighlightsSettings {
  const base = current ?? defaultHighlights();
  const row = patch && typeof patch === "object" && !Array.isArray(patch) ? (patch as Record<string, unknown>) : {};
  const sourceFolder = typeof row.sourceFolder === "string" ? row.sourceFolder.trim() : base.sourceFolder;
  const whisperModel = row.whisperModel === "base" || row.whisperModel === "small" ? row.whisperModel : base.whisperModel;
  const poolExportFolder = typeof row.poolExportFolder === "string" ? row.poolExportFolder.trim() : base.poolExportFolder;
  return { sourceFolder, whisperModel, poolExportFolder };
}

/** Every pipeline step. This wave implements through `shortlist`; the rest exist in the type only. */
export const HIGHLIGHT_STEPS = ["source", "transcribe", "scan", "shortlist", "render", "review", "upload"] as const;

export type HighlightStepId = (typeof HIGHLIGHT_STEPS)[number];

/** The step names the desk shows. Render, review, and upload are named for the waves that add them. */
export const HIGHLIGHT_STEP_LABELS: Record<HighlightStepId, string> = {
  source: "Reading the recording",
  transcribe: "Transcribing",
  scan: "Scanning the audio",
  shortlist: "Building the shortlist",
  render: "Rendering",
  review: "Review",
  upload: "Upload",
};

/** Video files the source picker lists. Signals sit beside a recording as `<file>.signals.json`. */
export const HIGHLIGHTS_VIDEO_EXTENSIONS = [".mp4", ".mkv", ".mov", ".webm"] as const;

/**
 * A running run whose heartbeat is older than this reads as stalled. The
 * startup watchdog uses the same window to reconcile a dead process's runs.
 */
export const HIGHLIGHT_HEARTBEAT_STALE_MS = 30_000;

/** One recording in the remembered source folder. */
export interface HighlightsSourceFile {
  name: string;
  path: string;
  sizeBytes: number;
  modifiedAt: number;
  /** True when `<file>.signals.json` exists beside the recording. */
  hasSignals: boolean;
}

/** The source picker's list. A missing or unreadable folder is a note, never an error state. */
export interface HighlightsSourceListing {
  folder: string;
  files: HighlightsSourceFile[];
  error?: string;
}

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
  /** Last progress heartbeat. A running run older than the staleness window reads as stalled. */
  heartbeat: number;
  /** The current step's latest detail line, when it has one. */
  stepDetail?: string;
  report?: RunReport;
}
