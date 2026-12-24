/**
 * Highlights (automatic-highlights wave 1) shared surface.
 *
 * Settings are deliberately minimal: a source folder and the whisper model.
 * The run manifest and step list are also here so the persisted format is
 * single-sourced between the job store (main) and the future desk UI (#430).
 */

/**
 * One feature's model choice. The connection is an Ask profile (see
 * `src/shared/ask-ai.ts`); the model is a plain provider model name. An empty
 * connection follows the shared default, and an empty model follows the
 * connection's own model.
 */
export interface HighlightsModelLink {
  connectionId: string;
  model: string;
}

/** Settings block. Additive: absent keys fill in from the defaults. */
export interface HighlightsSettings {
  /** Folder the HL2 recorder (#429) writes recordings into. Empty = not configured. */
  sourceFolder: string;
  /** Whisper model used for transcription. */
  whisperModel: "small" | "base";
  /**
   * Start a prep run (source → transcribe → scan → shortlist) automatically
   * when an OBS recording stops. Off by default, including for files written
   * before this key existed. Render and approval never auto-run.
   */
  autoPrepare: boolean;
  /** The first-open offer to enable auto-prepare has been shown. */
  autoPrepareOfferSeen: boolean;
  /** The after-first-reel offer to enable auto-prepare has been shown. */
  reelBuildOfferSeen: boolean;
  /** The connection and model used to propose the starting picks. */
  selectionModel: HighlightsModelLink;
  /** The connection and model used to draft titles and thumbnail lines. */
  titlingModel: HighlightsModelLink;
}

/**
 * What one Highlights control changed. A field left out keeps its saved
 * value: the store merges a highlights patch field by field
 * (`highlightsFromPatch`), so each save carries only its own change. Two saves
 * in flight, whichever lands last, cannot undo each other (#455).
 */
export type HighlightsPatch = Partial<HighlightsSettings>;

export function defaultHighlights(): HighlightsSettings {
  return {
    sourceFolder: "",
    whisperModel: "small",
    autoPrepare: false,
    autoPrepareOfferSeen: false,
    reelBuildOfferSeen: false,
    selectionModel: { connectionId: "", model: "" },
    titlingModel: { connectionId: "", model: "" },
  };
}

export function highlightsFromPatch(current: HighlightsSettings | undefined, patch: unknown): HighlightsSettings {
  const fallback = defaultHighlights();
  const base = current ?? fallback;
  const row = patch && typeof patch === "object" && !Array.isArray(patch) ? (patch as Record<string, unknown>) : {};
  const sourceFolder = typeof row.sourceFolder === "string" ? row.sourceFolder.trim() : base.sourceFolder;
  const whisperModel = row.whisperModel === "base" || row.whisperModel === "small" ? row.whisperModel : base.whisperModel;
  const autoPrepare = typeof row.autoPrepare === "boolean" ? row.autoPrepare : base.autoPrepare === true;
  const autoPrepareOfferSeen = typeof row.autoPrepareOfferSeen === "boolean" ? row.autoPrepareOfferSeen : base.autoPrepareOfferSeen === true;
  const reelBuildOfferSeen = typeof row.reelBuildOfferSeen === "boolean" ? row.reelBuildOfferSeen : base.reelBuildOfferSeen === true;
  const selectionModel = modelLinkFromPatch(row.selectionModel, base.selectionModel ?? fallback.selectionModel);
  const titlingModel = modelLinkFromPatch(row.titlingModel, base.titlingModel ?? fallback.titlingModel);
  return { sourceFolder, whisperModel, autoPrepare, autoPrepareOfferSeen, reelBuildOfferSeen, selectionModel, titlingModel };
}

function modelLinkFromPatch(value: unknown, base: HighlightsModelLink): HighlightsModelLink {
  const row = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const connectionId = typeof row.connectionId === "string" ? row.connectionId.trim() : base.connectionId;
  const model = typeof row.model === "string" ? row.model.trim() : base.model;
  return { connectionId, model };
}

/**
 * The notice shown while OBS is disconnected. The automatic half of
 * Highlights (auto-prepare and session signals) hangs off OBS WebSocket
 * events, so it cannot run; manual analysis of an existing recording still
 * can, and the copy says so only by describing the automatic half.
 * Null when connected or before the connection state has been read.
 */
export function highlightsObsNotice(
  obs: { connected: boolean; hasPassword: boolean } | null | undefined,
): string | null {
  if (!obs || obs.connected) return null;
  const first = "Not connected to OBS, so recordings will not be prepared automatically and no stream signals are being captured.";
  if (!obs.hasPassword) {
    return `${first} Add the OBS WebSocket password under Settings → Accounts & connections → OBS.`;
  }
  return `${first} Check that OBS is running and that the saved settings match it.`;
}

/** The renderer's view of one usable Ask connection. Never carries a key or endpoint. */
export interface HighlightsConnectionSummary {
  id: string;
  /** The provider the connection talks to: the preset's provider, else the host of its base URL, else the chat command. */
  label: string;
  /** The profile's own model, used when the feature's model field is empty. */
  model: string;
  hasKey: boolean;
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

/** How many runs the run index (`highlights-index.json`) keeps. The oldest go first. */
export const HIGHLIGHTS_RUN_INDEX_CAP = 500;
/** The longest failure reason a run index row keeps, in characters. */
export const HIGHLIGHTS_RUN_INDEX_REASON_MAX = 500;

/**
 * One run in the run index (`highlights-index.json`), which sits in the
 * Highlights folder and outlives the run's own folder: after a run is
 * discarded, this row is what still says it happened. A row is written when
 * the run ends, and an ending that follows replaces the row, so a run that
 * was retried keeps one row. `failedStep` and `reason` are present only when
 * the run's report has them.
 */
export interface HighlightsRunIndexRow {
  runId: string;
  /** The recording's file name, without its folder. */
  sourceName: string;
  status: Exclude<RunStatus, "running">;
  /** When the run was created. */
  startedAt: number;
  /** When the run reached the status it is recorded with. */
  finishedAt: number;
  failedStep?: HighlightStepId;
  reason?: string;
}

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
