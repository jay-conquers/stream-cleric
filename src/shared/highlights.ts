/**
 * Highlights (automatic-highlights wave 1) shared surface.
 *
 * Settings are deliberately minimal: a source folder and the whisper model.
 * The run manifest and step list are also here so the persisted format is
 * single-sourced between the job store (main) and the future desk UI (#430).
 */

import type { HighlightsAwaiting } from "./highlights-awaiting";
import type { ContentStartRecord } from "./highlights-content-start";
import type { HostedRunBlock } from "./cantrip";
import type { HighlightPick } from "./highlights-selection";
import type { WhisperModelName } from "./whisper-release";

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

/**
 * The three brains that can do a judgment step (#539). `none` leaves the
 * judgment to the heuristics and the person (the shortlist, ranked, picked
 * by hand), `model` calls the saved connection, and `agent` parks the run
 * for the user's own agent over MCP. Selection and Titling choose
 * independently.
 */
export type HighlightsBrain = "none" | "model" | "agent";
export const HIGHLIGHTS_BRAINS = ["none", "model", "agent"] as const;

/** The words the settings page shows for each brain. */
export const HIGHLIGHTS_BRAIN_LABELS: Record<HighlightsBrain, string> = {
  none: "None",
  model: "Model",
  agent: "Your agent",
};

/**
 * The two judgment steps a brain chooses for: which moments play in what
 * order (`selection`), and what they are called (`titling`). These are not
 * pipeline steps (`HighlightStepId`); the app runs every pipeline step
 * itself whatever the brains are.
 */
export type HighlightsAgentStep = "selection" | "titling";
export const HIGHLIGHTS_AGENT_STEPS = ["selection", "titling"] as const;
export const HIGHLIGHTS_AGENT_STEP_LABELS: Record<HighlightsAgentStep, string> = {
  selection: "Selection",
  titling: "Titling",
};

/**
 * The sentences the app answers when an agent's work for a step cannot be
 * taken, or when a step set to none is asked to run. The service, which is
 * the gate no caller can skip, and the MCP server, which checks before its
 * dialog and again at dispatch, both use these, so a refusal says the same
 * thing wherever the agent meets it.
 */
export type HighlightsAgentRefusal =
  /** The review has left `draft`. */
  | "review-started"
  /** The step's brain is not the agent (it was reassigned, or was never the agent). */
  | "not-agent-brain"
  /** The run is not parked waiting on the agent for that step. */
  | "not-waiting"
  /** The step's landed proposal was not authored by an agent. */
  | "not-agent-authored"
  /** The step's brain is none. */
  | "none-brain";

export function highlightsAgentRefusal(kind: HighlightsAgentRefusal, step: HighlightsAgentStep, verb: "submit to" | "revise" = "submit to"): string {
  const label = HIGHLIGHTS_AGENT_STEP_LABELS[step].toLowerCase();
  switch (kind) {
    case "review-started":
      return step === "selection"
        ? "The picks can only be changed before the review starts."
        : "The picks and titles can only be changed before the review starts.";
    case "not-agent-brain":
      return `The ${label} step is not set to your agent, so the agent cannot ${verb} it.`;
    case "not-waiting":
      return `This run is not waiting for the agent's ${label}. Run that step with the agent as its brain first.`;
    case "not-agent-authored":
      return `The ${label} proposal was not authored by an agent, so the agent cannot replace it.`;
    case "none-brain":
      return step === "selection"
        ? "Selection is set to none, so no model or agent proposes picks. Pick the moments by hand, or change the brain for this step in the Highlights settings."
        : "Titling is set to none, so no model or agent drafts titles. Write the titles by hand, or change the brain for this step in the Highlights settings.";
  }
}

/**
 * The transcription setup row's live state (#655). It never carries the HF
 * token: `hasToken` is all the window learns about it.
 */
export interface TranscriptionSetupState {
  /** The pinned Python environment and wheels are installed. */
  envInstalled: boolean;
  /** The model the settings page has selected. */
  model: WhisperModelName;
  /** That model's weights are already on this computer. */
  modelPresent: boolean;
  /** An optional Hugging Face token is saved. The value itself never leaves main. */
  hasToken: boolean;
}

/** The phases setup reports while it runs. */
export type TranscriptionSetupProgressPhase = "env" | "model" | "done";

export interface TranscriptionSetupProgress {
  phase: TranscriptionSetupProgressPhase;
  /** The sentence the settings row shows while setup runs. Never a path or a token. */
  message: string;
}

/** What the settings row reads while setup is in flight (the invoke cannot stream). */
export interface TranscriptionSetupProgressView {
  running: boolean;
  message: string;
}

export type TranscriptionSetupFailureCode = "unsupported" | "offline" | "checksum" | "install" | "model";

/**
 * Setup either finished with everything present or failed with a plain sentence.
 * `alreadySetUp` says whether the environment and the selected model were both
 * present before the run, so the row can show a settled confirmation that
 * differs from the "Ready" it showed before the click.
 */
export type TranscriptionSetupResult =
  | { ok: true; alreadySetUp: boolean }
  | { ok: false; code: TranscriptionSetupFailureCode; message: string };

/** Settings block. Additive: absent keys fill in from the defaults. */
export interface HighlightsSettings {
  /** Folder the HL2 recorder (#429) writes recordings into. Empty = not configured. */
  sourceFolder: string;
  /**
   * Folder a rendered run's export bundle is copied into (#451). Empty = not
   * configured, so export is unavailable. Set in the app only; it is a local
   * filesystem path and never crosses MCP.
   */
  exportFolder: string;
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
  /**
   * The brain that chooses the starting picks. Absent on a file written
   * before agent mode, which then follows the default in `highlightsBrainFor`;
   * the page shows that default as the selected value.
   */
  selectionBrain?: HighlightsBrain;
  /** The brain that drafts titles and thumbnail lines. Absent means the same as `selectionBrain`. */
  titlingBrain?: HighlightsBrain;
  /**
   * The channel's own style conventions for the AI steps (#633): title
   * formats, thumbnail-text habits, series rules. Empty means none. It is
   * content the prompts follow, never a security control, and is stored
   * verbatim apart from the length cap.
   */
  aiPreferences: string;
  /**
   * Delete a run's `previews/` folder automatically once the run has been
   * exported (#444). Independent of `autoDeleteSource`: turning this on never
   * turns the source deletion on.
   */
  autoDeleteIntermediates: boolean;
  /**
   * Delete a run's source recording automatically, `autoDeleteSourceRetentionDays`
   * after it was exported (#444). Independent of `autoDeleteIntermediates`.
   */
  autoDeleteSource: boolean;
  /**
   * How many days the source recording is kept after export before
   * `autoDeleteSource` removes it. Clamped to a whole number 0..365 on every
   * write path; 0 deletes immediately on export.
   */
  autoDeleteSourceRetentionDays: number;
  /**
   * The soft target length for a compilation's picks, in minutes (#753 MS-6,
   * design §6.3). Absent or zero means no target is set. It is guidance for
   * the review header only: nothing ever refuses a pick for length.
   */
  targetDurationMinutes: number;
  /**
   * How many seconds to skip at the head of a recording when the app has no
   * observed stream-start boundary (#934). Zero — the default — changes
   * nothing. A positive value makes everything before it ineligible for the
   * script shortlist and the model/agent proposal doors.
   */
  leadInSkipSec: number;
}

/** The longest AI preferences document the app stores. The merge enforces it on every write path. */
export const HIGHLIGHTS_AI_PREFERENCES_MAX = 10_000;

/** The longest a source recording can be kept after export, in days (#444). */
export const HIGHLIGHTS_AUTO_DELETE_RETENTION_MAX = 365;

/** The largest soft target duration the app stores, in minutes (#753 MS-6). */
export const HIGHLIGHTS_TARGET_DURATION_MAX = 24 * 60;

/** The largest lead-in skip the app stores, in seconds (#934). */
export const HIGHLIGHTS_LEAD_IN_SKIP_MAX = 60 * 60;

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
    exportFolder: "",
    whisperModel: "small",
    autoPrepare: false,
    autoPrepareOfferSeen: false,
    reelBuildOfferSeen: false,
    selectionModel: { connectionId: "", model: "" },
    titlingModel: { connectionId: "", model: "" },
    aiPreferences: "",
    autoDeleteIntermediates: false,
    autoDeleteSource: false,
    autoDeleteSourceRetentionDays: 7,
    targetDurationMinutes: 0,
    leadInSkipSec: 0,
  };
}

export function highlightsFromPatch(current: HighlightsSettings | undefined, patch: unknown): HighlightsSettings {
  const fallback = defaultHighlights();
  const base = current ?? fallback;
  const row = patch && typeof patch === "object" && !Array.isArray(patch) ? (patch as Record<string, unknown>) : {};
  const sourceFolder = typeof row.sourceFolder === "string" ? row.sourceFolder.trim() : base.sourceFolder;
  const exportFolder = typeof row.exportFolder === "string" ? row.exportFolder.trim() : base.exportFolder ?? fallback.exportFolder;
  const whisperModel = row.whisperModel === "base" || row.whisperModel === "small" ? row.whisperModel : base.whisperModel;
  const autoPrepare = typeof row.autoPrepare === "boolean" ? row.autoPrepare : base.autoPrepare === true;
  const autoPrepareOfferSeen = typeof row.autoPrepareOfferSeen === "boolean" ? row.autoPrepareOfferSeen : base.autoPrepareOfferSeen === true;
  const reelBuildOfferSeen = typeof row.reelBuildOfferSeen === "boolean" ? row.reelBuildOfferSeen : base.reelBuildOfferSeen === true;
  const selectionModel = modelLinkFromPatch(row.selectionModel, base.selectionModel ?? fallback.selectionModel);
  const titlingModel = modelLinkFromPatch(row.titlingModel, base.titlingModel ?? fallback.titlingModel);
  // AI preferences are document text, not a path: stored verbatim apart from
  // the cap. The cap lives here because this merge is every write path's one
  // enforcement point (UI save, MCP write, and file load alike).
  const savedPreferences = typeof base.aiPreferences === "string" ? base.aiPreferences : fallback.aiPreferences;
  const aiPreferences = typeof row.aiPreferences === "string" ? row.aiPreferences.slice(0, HIGHLIGHTS_AI_PREFERENCES_MAX) : savedPreferences;
  // The two auto-delete toggles are fully independent: a patch that turns one
  // on never implies the other. Like `autoPrepare`, a non-boolean falls back to
  // the saved value.
  const autoDeleteIntermediates = typeof row.autoDeleteIntermediates === "boolean" ? row.autoDeleteIntermediates : base.autoDeleteIntermediates === true;
  const autoDeleteSource = typeof row.autoDeleteSource === "boolean" ? row.autoDeleteSource : base.autoDeleteSource === true;
  const autoDeleteSourceRetentionDays = retentionDaysFromPatch(row.autoDeleteSourceRetentionDays, base.autoDeleteSourceRetentionDays, fallback.autoDeleteSourceRetentionDays);
  // The soft duration target (#753 MS-6): a whole minute count, clamped. A
  // malformed value keeps the saved number; zero means no target.
  const targetDurationMinutes = targetMinutesFromPatch(row.targetDurationMinutes, base.targetDurationMinutes, fallback.targetDurationMinutes);
  // The #934 lead-in skip: whole seconds, clamped, default zero. A malformed
  // value keeps the saved number.
  const leadInSkipSec = leadInSkipFromPatch(row.leadInSkipSec, base.leadInSkipSec, fallback.leadInSkipSec);
  // A brain is kept only when the patch or the saved value names one of the
  // three. Absence is kept too: it is how a file from before agent mode
  // says "the default", and only `highlightsBrainFor` can settle that.
  const selectionBrain = brainFromPatch(row.selectionBrain, base.selectionBrain);
  const titlingBrain = brainFromPatch(row.titlingBrain, base.titlingBrain);
  return {
    sourceFolder,
    exportFolder,
    whisperModel,
    autoPrepare,
    autoPrepareOfferSeen,
    reelBuildOfferSeen,
    selectionModel,
    titlingModel,
    aiPreferences,
    autoDeleteIntermediates,
    autoDeleteSource,
    autoDeleteSourceRetentionDays,
    targetDurationMinutes,
    leadInSkipSec,
    ...(selectionBrain ? { selectionBrain } : {}),
    ...(titlingBrain ? { titlingBrain } : {}),
  };
}

function brainFromPatch(value: unknown, saved: HighlightsBrain | undefined): HighlightsBrain | undefined {
  const named = HIGHLIGHTS_BRAINS.find((brain) => brain === value);
  return named ?? saved;
}

/** The retained-day count, clamped to a whole 0..365. A non-number keeps the saved value. */
function retentionDaysFromPatch(value: unknown, saved: number, fallback: number): number {
  const base = typeof saved === "number" && Number.isFinite(saved) ? saved : fallback;
  const chosen = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : base;
  return Math.min(HIGHLIGHTS_AUTO_DELETE_RETENTION_MAX, Math.max(0, chosen));
}

/** The soft target in whole minutes, clamped to 0..1440. A non-number keeps the saved value. */
function targetMinutesFromPatch(value: unknown, saved: number, fallback: number): number {
  const base = typeof saved === "number" && Number.isFinite(saved) ? saved : fallback;
  const chosen = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : base;
  return Math.min(HIGHLIGHTS_TARGET_DURATION_MAX, Math.max(0, chosen));
}

/** The lead-in skip in whole seconds, clamped to 0..3600. A non-number keeps the saved value. */
function leadInSkipFromPatch(value: unknown, saved: number, fallback: number): number {
  const base = typeof saved === "number" && Number.isFinite(saved) ? saved : fallback;
  const chosen = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : base;
  return Math.min(HIGHLIGHTS_LEAD_IN_SKIP_MAX, Math.max(0, chosen));
}

/**
 * The brain a judgment step uses. A saved value is used as it stands. A file
 * written before agent mode has none, and its default is the behavior that
 * file already had, so no install changes on upgrade:
 *
 * - `model` when the step's saved link names an Ask connection. An empty
 *   connection id is a real choice in the app (it follows the shared default
 *   connection), so a link is "saved" when the app can resolve it, exactly
 *   as a model call would.
 * - `none` when it names none, which is when the ranked shortlist was all
 *   the step had.
 *
 * `linkResolves` is that one fact, which only the caller can know (the
 * service and the page each resolve links against the live connections).
 */
export function highlightsBrainFor(
  settings: HighlightsSettings | undefined,
  step: HighlightsAgentStep,
  linkResolves: boolean,
): HighlightsBrain {
  const saved = settings ? (step === "selection" ? settings.selectionBrain : settings.titlingBrain) : undefined;
  return saved ?? (linkResolves ? "model" : "none");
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
export const HIGHLIGHT_STEPS = ["source", "transcribe", "scan", "shortlist", "clips", "render", "review", "upload"] as const;

export type HighlightStepId = (typeof HIGHLIGHT_STEPS)[number];

/** The step names the desk shows. Render, review, and upload are named for the waves that add them. */
export const HIGHLIGHT_STEP_LABELS: Record<HighlightStepId, string> = {
  source: "Reading the recording",
  transcribe: "Transcribing",
  scan: "Scanning the audio",
  shortlist: "Building the shortlist",
  clips: "Fetching clips from Twitch",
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

/** One archived past stream's picker state (#443 CP-6). */
export type HighlightsSessionState = "bound" | "vod-missing" | "ambiguous" | "unbound";

/** The picker's view of one archived session. */
export interface HighlightsSessionRow {
  /** The startedAtMs as a string: the session's id. */
  sessionId: string;
  startedAtMs: number;
  endedAtMs: number;
  state: HighlightsSessionState;
  /** The bound VOD's title, when it carries one. */
  title?: string;
  /** The bound VOD's start time, used for the row's date line. */
  vodCreatedAtMs?: number;
  /** The bound VOD's id, so the desk can spot a duplicate selection (#753 MS-6). */
  vodId?: string;
  /** The bound VOD's length in seconds, for the picker footer's footage estimate. */
  durationSec?: number;
  /** The honest reason a `vod-missing` row reports. */
  reason?: string;
  /** How many VODs matched an `ambiguous` row. */
  candidateCount?: number;
  /** The run already started from this session, when that run still exists. */
  runId?: string;
  /**
   * Every run started from this session (#753 MS-6, design §8.3). Additive:
   * `runId` stays the most recent link. Omitted when the session has no runs.
   */
  runIds?: string[];
}

/**
 * The "Past streams" group's desk read. `clipsReady` is false when Twitch is
 * not connected with the clips scope (or no channel could be resolved), so
 * the picker shows the reconnect state instead of rows whose starts would
 * refuse.
 */
export interface HighlightsSessionsListing {
  clipsReady: boolean;
  sessions: HighlightsSessionRow[];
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
  /** Which source kind the run analyzed, persisted so an old row still reads. */
  sourceKind: "file" | "twitch-vod" | "multi";
  /** How many sources a multi-source run had. Absent for a single-source run. */
  sourceCount?: number;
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
  /**
   * The hosted job's own record, mapped for the report (Wave 5.4). Absent on a
   * local run. Additive only: the local fields keep their meaning.
   */
  hosted?: HostedReport;
}

/** One source's line in a hosted run's report, from the server's result record. */
export interface HostedReportSource {
  sourceKey: string;
  /** The source's display name, so the report never asks a reader to decode a key. */
  name: string;
  /** The server's outcome word for the source, verbatim. */
  outcome: string;
  /** Counts charged for this source, from the result line. */
  countsCharged: Record<string, number> | null;
  /** True when the source's segment is in the reel. */
  inReel: boolean;
}

/** The hosted job's report record (Wave 5.4). */
export interface HostedReport {
  jobId: string;
  sources: HostedReportSource[];
  /** Sources the server left out of the reel, named with the server's own reason. */
  gaps: { sourceKey: string; name: string; reason: string }[];
  /** Counts the server released back at the end of the job. */
  releasedCounts: number;
  /** Counts the server charged (the job view's total). */
  countsCharged: number;
  /** When Cantrip removes the working files, as the server states it. */
  materialExpiresAt: string | null;
  /** True when grouping picks by recording changed the approved order. */
  groupedBySource: boolean;
}

/**
 * A file the auto-delete sweep removed (#444). `rule` names which setting the
 * removal came from, so a later sweep can tell a run was already cleaned for
 * that rule.
 */
export interface CleanupDeleted {
  path: string;
  sizeBytes: number;
  rule: "intermediates" | "source";
}

/** A file the sweep could not remove, with the reason in plain words. */
export interface CleanupSkipped {
  path: string;
  reason: string;
}

/** One auto-delete sweep's record, appended to the run manifest (#444). */
export interface CleanupEvent {
  /** When the sweep ran. */
  at: number;
  deleted: CleanupDeleted[];
  skipped: CleanupSkipped[];
}

/**
 * Where a highlights run's media comes from. A file run analyzes a local
 * recording; a twitch-vod run (arriving in CP-5) pulls clips from Twitch.
 */
export type JobSource =
  | { kind: "file"; path: string; startMs: number }
  | {
      kind: "twitch-vod";
      vodId: string;
      broadcasterId: string;
      sessionStartedAtMs: number;
      vodCreatedAtMs: number;
      vodDurationSec: number;
      mutedSegments: { offsetSec: number; durationSec: number }[] | null;
      /** The VOD's title, when the binding carried one (CP-5). Absent means unknown. */
      title?: string;
    };

/** One source of a run, keyed for artifact paths, picks, and candidate ids. */
export interface RunSource {
  /** Stable within the run: "s1", "s2", … in the order the user chose them. Never reused or renumbered. */
  key: string;
  source: JobSource; // the existing file | twitch-vod union, unchanged
}

/**
 * One item the compilation start door accepts (#753 MS-6, design §6.1): a
 * recording path (Door C's files) or an archived session id (Door C's past
 * streams). The service resolves a session through the same binding path
 * `startClipSession` uses.
 */
export type CompilationStartSource =
  | { kind: "file"; path: string }
  | { kind: "session"; sessionId: string };

/**
 * The compilation start door's input. A caller may pass an ordered
 * `sources` list, or separate recording paths and session ids (recordings
 * first, then sessions). `confirmDuplicateVod` is the desk's explicit
 * confirmation when two selected sessions bind the same VOD (design §8.3);
 * without it a duplicate refuses.
 */
export interface CompilationStartInput {
  recordings?: string[];
  sessions?: string[];
  sources?: CompilationStartSource[];
  confirmDuplicateVod?: boolean;
}

/** The `job.json` manifest written with the durable-write pattern. */
export interface JobManifest {
  version: 3;
  runId: string;
  sources: RunSource[];
  createdAt: number;
  updatedAt: number;
  /** The step the runner is currently on. */
  step: HighlightStepId;
  steps: Record<HighlightStepId, StepRecord>;
  /** Written on progress heartbeats during long steps. */
  heartbeat: number;
  /**
   * True when transcription was unavailable and the run degraded to activity
   * signals alone (#655 HF-4). The transcript is the honest empty shape and
   * candidates came from signals, so no stage may present it as transcribed.
   */
  noTranscript?: boolean;
  /** Source keys whose transcription degraded (the per-source behavior is a later batch). */
  noTranscriptSources?: string[];
  /**
   * The user deliberately chose the script picker after a model failure (#938).
   * Absent means the run follows the selection brain's own picker. Set only by
   * the explicit fallback action; the run never falls back on its own.
   */
  scriptFallback?: true;
  /**
   * Where stream content starts for this run (#934). Written once, before
   * prep, and kept on retry so the picks never move under a changed setting.
   */
  contentStart?: ContentStartRecord;
  /**
   * True when the run was assembled from saved pool moments (#966). The
   * selection is already final, so the review shows only those seeded picks
   * and the finish summary announces the assembly rather than a pending model
   * pick. Runs created any other way never carry it.
   */
  assembledFromPool?: true;
  /**
   * The picks the assembly seeded (#966), kept apart from the live selection
   * so unpicking a shown clip never removes its card from the review. The
   * person can unpick and re-pick exactly the clips the compilation was built
   * from. Absent on every other run.
   */
  assembledPicks?: HighlightPick[];
  report?: RunReport;
  /** Auto-delete records, one per sweep that acted on this run (#444). */
  cleanup?: CleanupEvent[];
}

/** The light summary the list endpoint returns (and the report the desk reads). */
export interface HighlightsRunView {
  runId: string;
  /** The source's file path for a file run; empty for a clip run. */
  sourcePath: string;
  /** The source's display name, derived once from the manifest. */
  sourceName: string;
  /** Every source's display name, in order. */
  sourceNames: string[];
  /** How many sources the run has. */
  sourceCount: number;
  /** Which source kind the run analyzes. */
  sourceKind: "file" | "twitch-vod";
  createdAt: number;
  step: HighlightStepId;
  status: RunStatus;
  /** Last progress heartbeat. A running run older than the staleness window reads as stalled. */
  heartbeat: number;
  /** The current step's latest detail line, when it has one. */
  stepDetail?: string;
  /** The run degraded to activity signals because transcription was unavailable. */
  noTranscript?: boolean;
  /** The user deliberately chose the script picker after a model failure (#938). */
  scriptFallback?: true;
  report?: RunReport;
  /** The auto-delete records, so the page can show what the sweep did (#444). */
  cleanup?: CleanupEvent[];
  /**
   * The steps parked for the user's agent, each with when the run started
   * waiting (#539). Absent when no step is waiting. The run's own `step` and
   * `status` are unaffected by a park.
   */
  awaitingAgent?: HighlightsAwaiting[];
  /**
   * The hosted job's live stage, sourced from the run's `hosted.json` sidecar
   * (Wave 5.3). Absent for an ordinary local run. Additive only.
   */
  hosted?: HostedRunBlock;
}

/**
 * One export bundle (#451): a folder directly inside the saved export
 * destination, named for the run, holding the reel, the thumbnails that
 * exist, and the title-options file. The destination itself is never sent to
 * MCP; this result is the window's own view of where the copy landed.
 */
export interface HighlightsExportResult {
  /** The bundle folder's name: a plain directory name directly under the export folder. */
  bundleName: string;
  /** The bundle folder's full path. */
  folder: string;
}
