/**
 * The highlights service: owns the job store, media runner, whisper helper,
 * and runner, and exposes the IPC-shaped surface. No Electron imports, so a
 * later headless seam can reuse it.
 */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  CompilationStartSource,
  HighlightsAgentStep,
  HighlightsBrain,
  HighlightsConnectionSummary,
  HighlightsExportResult,
  HighlightsModelLink,
  HighlightsRunIndexRow,
  HighlightsRunView,
  HighlightsSessionRow,
  HighlightsSessionsListing,
  HighlightsSettings,
  HighlightsSourceListing,
  JobManifest,
  JobSource,
  RunReport,
  RunSource,
  TranscriptionSetupProgress,
  TranscriptionSetupProgressView,
  TranscriptionSetupResult,
  TranscriptionSetupState,
} from "../../shared/highlights";
import { HIGHLIGHTS_TARGET_DURATION_MAX, highlightsAgentRefusal, highlightsBrainFor } from "../../shared/highlights";
import { awaitingSteps, type HighlightsAwaiting } from "../../shared/highlights-awaiting";
import type { HighlightsCandidatesView } from "../../shared/highlights-candidates";
import { formatClock, transcriptExcerptFor } from "../../shared/highlights-candidates";
import { parsePicks, previewNameForPick, type HighlightsSelection, type HighlightPick } from "../../shared/highlights-selection";
import { canonicalSourceKey, normalizeSourceKey } from "../../shared/highlights-source-key";
import type { PoolAvailability, PoolCantripState, PoolCollection, PoolEntry, PoolEntryState, PoolMaterial, PoolRunState } from "../../shared/highlights-pool";
import type { CantripPoolFingerprint, CantripPoolQuota, PoolShelf } from "../../shared/cantrip-pool";
import { foldTitleLine, transitionReview, vodThumbnailOptionFileName, type HighlightsPublishResult, type HighlightsReview, type HighlightsReviewPick, type HighlightsReviewSourceSummary, type HighlightsReviewView, type VodThumbnailResult, type VodTitleOutcome } from "../../shared/highlights-review";
import { intermediateArgs, concatList, thumbnailOptionMidpoints, thumbnailOptionMidpointsBySource, thumbnailOptionMidpointsQuad } from "../../shared/highlights-render";
import { snapSpanToSentences, type ShortlistCandidate, type ShortlistInput, type ShortlistSegment, type ShortlistWord } from "../../shared/highlights-shortlist";
import {
  clipTranscriptAtContentStart,
  contentStartAt,
  contentStartLine,
  type ContentStartRecord,
} from "../../shared/highlights-content-start";
import { contentStartForSource } from "./content-start";
import { buildActSummaries, buildTimelineView } from "../../shared/highlights-timeline";
import { decideHighlightsPicking, pickingDecisionLine, type HighlightsPickingDecision } from "../../shared/highlights-picking";
import {
  HIGHLIGHTS_TRANSCRIPT_PAGE_SEGMENTS,
  HIGHLIGHTS_TRANSCRIPT_SEGMENT_MAX,
  type HighlightsTranscriptPage,
  type HighlightsTranscriptSegment,
} from "../../shared/highlights-transcript";
import {
  buildActSummaryPrompt,
  buildRefinementPrompt,
  buildSelectionPrompt,
  buildSpanPrompt,
  buildTitlingPrompt,
  completionText,
  HIGHLIGHTS_LLM_TIMEOUT_MS,
  isAgentProposal,
  MAX_PROPOSED_PICKS,
  parseRefinementReply,
  parseSelectionReply,
  parseSpanReply,
  parseTitlingReply,
  proposalPickCap,
  proposalStamp,
  SELECTION_PAD_SEC,
  SPAN_REFINEMENT_MAX,
  validateSelectionPicks,
  validateProposedSpans,
  validateTitlingLines,
  type HighlightsParked,
  type HighlightsProposal,
  type DraftTitlesOutcome,
  type ProposedPick,
  type ProposeSelectionOutcome,
  type ProposeSelectionResult,
  type ProposalAuthor,
  type SelectionPickFault,
  type SelectionPickInput,
  type SelectionPrompt,
  type SelectionPromptSource,
  type SpanFault,
  type TitlingLinesInput,
} from "../../shared/highlights-proposal";
import { fetchChatCompletion } from "../ask-service";
import { parkStep, readAwaiting, unparkRun, unparkStep, unparkStepEverywhere } from "./awaiting";
import { sweepAutoDelete } from "./auto-delete";
import { candidateIdFor } from "./candidate-id";
import { HighlightsJobStore, highlightsRoot, runsRoot, viewFromManifest } from "./job-store";
import { hostedRunIsResumable, readHostedSidecar } from "../cantrip/hosted-sidecar";
import type { HostedClipDriver } from "../cantrip/prep-vod";
import type { HostedConvertPreview, HostedCreateInput } from "../../shared/cantrip";
import { fetchModelList } from "./models";
import { HighlightsRunIndex } from "./run-index";
import { HighlightsRunner, readScan, readSignals } from "./runner";
import { MediaRunner, type MediaFailure } from "./media";
import { readCandidates, resolveVodFrame } from "./candidates";
import { canonicalRecordingPath, formatYmd, primarySourceOf, sourceDisplayName, sourceNameOf, sourcePathOf, sourceStartMsOf, sourceTitleOf } from "./source";
import { sourceArtifactDir, sourceForKey } from "./source-artifacts";
import type { HighlightsConnection, HighlightsConnections } from "./connections";
import { copyRunBundle, findRunBundle, HIGHLIGHTS_EXPORT_REEL, HIGHLIGHTS_EXPORT_THUMBNAILS, HIGHLIGHTS_EXPORT_TITLES } from "./export";
import { readSelection, writeSelection } from "./selection";
import { readProposal as readRunProposal, savePicksWithProposalWithdrawal, writeSelectionProposal, writeTitlingProposal } from "./proposal";
import { buildReviewView, readReview, readRunMedia, updateReview } from "./review";
import {
  buildUploadMetadata,
  clearUploadSession,
  readProbeDurationSec,
  readUploadSessionRecord,
  twitchVodUrl,
  uploadMetadataFingerprint,
  UploadRefusalError,
  writeUploadSession,
  youtubeWatchUrl,
  type UploadedReelMatch,
  type UploadsProvider,
  type VodIdentification,
} from "./upload";
import type { YoutubeUploadIdentityGuard } from "../../shared/platform/youtube-upload";
import { renderThumbnail, concatReel } from "./render";
import { sha256File } from "../cantrip/prep";
import { thumbnailFontPath } from "./thumbnail-font";
import { renderStyledThumbnail, type ThumbnailOverlayRenderer } from "./thumbnail-overlay";
import { sanitizeThumbnailStyleProfile, type ThumbnailFormat, type ThumbnailStyleProfile } from "../../shared/thumbnail-style";
import { listSourceFiles } from "./sources";
import { WhisperHelper } from "./whisper-helper";
import { WhisperRuntime } from "./whisper-runtime";
import { fetchWhisperModel, type WhisperModelFetchRequest, type WhisperModelFetchResult } from "./whisper-fetch";
import { readHfToken, writeHfToken } from "./whisper-keys";
import { matchVod, recheckBound, SessionStore, type SessionRow } from "./sessions";
import { mapSignalsToRecording, SIGNALS_BUCKET_MS, signalsOverlapRecording, type HighlightSignals } from "../../shared/highlights-signals";
import type { ArchivedVideo } from "../twitch/helix";
import { clipPickStates, clipPublicUrl, clipReadinessRefusal, pickOverlapsMuted, planPickMedia, planTiles, readSegmentMap, resolveClipEditor, type ClipTile, type ClipsProvider, type PickMediaPlan, type SegmentMap } from "./clips";
import type { ClipPickState, HighlightsCreatedClip } from "../../shared/highlights-review";
import { HighlightsPoolStore } from "./pool";
import { seedSourceFromPool as seedSourceSegments } from "./assembly";

export type { ClipsProvider } from "./clips";

export interface HighlightsServiceOptions {
  configDir: string;
  settings: () => HighlightsSettings;
  media?: MediaRunner;
  whisper?: WhisperHelper;
  runtime?: WhisperRuntime;
  /** The shared Ask connections. The wiring layer supplies the live resolver. */
  connections?: HighlightsConnections;
  /** One chat-completions POST. Ask's client is the default; tests inject a fake. */
  fetchCompletion?: typeof fetchChatCompletion;
  /** One GET, for a connection's models list (#456). Tests inject a fake. */
  fetchImpl?: typeof fetch;
  /** The setup-time model fetch. The default spawns the helper's `--fetch-model`; tests inject a fake. */
  fetchModel?: (request: WhisperModelFetchRequest) => Promise<WhisperModelFetchResult>;
  /**
   * The Reel thumbnail style profile (#965). Null (or absent) keeps the legacy
   * thumbnail recipe for reels. Tests inject this to prove each path.
   */
  reelThumbnailStyle?: () => ThumbnailStyleProfile | null;
  /**
   * The VOD thumbnail style profile (#965). Null (or absent) keeps the legacy
   * thumbnail recipe for VODs. Independent of the Reel profile.
   */
  vodThumbnailStyle?: () => ThumbnailStyleProfile | null;
  /** The overlay renderer. Default is a hidden Electron window; tests inject a real canvas. */
  thumbnailRenderer?: ThumbnailOverlayRenderer;
  /** The archived-VOD seam for session binding (Part 4). No provider → sessions stay unbound. */
  videos?: VideosProvider;
  /** The clips-provider seam for the twitch-vod clips phase (CP-5). No provider → clips refuse. */
  clips?: ClipsProvider;
  /** The upload provider seam for the publish step (#433). No provider → publish refuses. */
  uploads?: UploadsProvider;
  /**
   * Whether Twitch is connected with the clips scope (#443 CP-6). The picker's
   * sessions read uses it so rows are never presented as startable when a
   * start would refuse. Defaults to "the clips provider exists".
   */
  clipsScope?: () => boolean;
  /**
   * Whether a non-terminal hosted sidecar can be re-attached right now (a
   * linked Cantrip grant). The startup watchdog skips such runs so the hosted
   * orchestrator, not the local reconcile, owns their fate.
   */
  hostedResumable?: () => boolean;
  /**
   * The hosted render door (Wave 5.4). Present only when Cantrip hosting is
   * composed; a hosted run's render goes to the orchestrator, never the local
   * runner. It returns the manifest after picks are submitted and the render
   * drive is armed; the review lands `rendered` when the reel is on disk.
   */
  hostedRender?: (runId: string) => Promise<JobManifest>;
  /** Validate the approved picks against the uploaded maps before approval. */
  hostedValidatePicks?: (runId: string) => void;
  /** Cancel a hosted run on Cantrip, then land the run cancelled. */
  hostedCancel?: (runId: string) => Promise<JobManifest>;
  /** Convert a hosted run to a local one and resume it through the local runner. */
  hostedConvert?: (runId: string) => Promise<JobManifest>;
  /** The convert confirm's data: the current job view's already-debited counts. */
  hostedConvertPreview?: (runId: string) => Promise<HostedConvertPreview>;
  now?: () => number;
  log?: (message: string) => void;
}

/** The archived-VOD surface the service uses to resolve session bindings. */
export interface VideosProvider {
  broadcasterId(): Promise<string | null>;
  getArchivedVideos(userId: string, first: number): Promise<ArchivedVideo[]>;
}

/** A service with no Ask connections refuses both model calls with a plain reason. */
const NO_CONNECTIONS: HighlightsConnections = {
  list: () => [],
  resolve: () => null,
};

/** What an agent's submission is told when the shared selection validator refused a pick. */
const PICK_FAULT_MESSAGE: Record<SelectionPickFault, string> = {
  "unknown-candidate": "One of those picks is not a candidate in this run.",
  "duplicate-candidate": "A candidate can be picked once.",
  range: "One of those picks falls outside the range a proposal may use.",
  length: "One of those picks is not between 10 and 90 seconds long.",
  "too-many-picks": "A proposal keeps at most 10 picks.",
};

/** What an agent's titling submission is told when no title survived the shared validator. */
const NO_TITLE_MESSAGE = "The submission has no usable title. The run is unchanged.";

/** What an agent's span submission is told when the shared span validator refused a span. */
const SPAN_FAULT_MESSAGE: Record<SpanFault, string> = {
  range: "One of those spans falls outside the recording.",
  length: "One of those spans is shorter than the minimum clip length.",
  overlap: "Two of those spans overlap. Keep them distinct.",
  "too-many-picks": "A proposal keeps at most 10 picks.",
};

/** One run the agent's polling lists: which steps wait for it, and the recording's name. Never a path. */
export interface HighlightsPendingRun {
  runId: string;
  /** The recording's file name only. */
  sourceName: string;
  awaiting: HighlightsAwaiting[];
}

/**
 * The Cantrip pool-sync bridge the runtime attaches (Wave 5.6). The highlights
 * service owns the pool and its media; the sync engine owns the server truth.
 * These hooks are the only crossing: shelf/per-entry state into the view model,
 * pool mutations into the debounced sync, and the pre-delete Cantrip removal.
 */
export interface HighlightsPoolSyncBridge {
  /** Run the on-view sync (never throws for a network failure). */
  syncOnView?: () => Promise<void>;
  markMutated?: () => void;
  beforeDelete?: (entryRef: string) => Promise<void>;
  shelfFor?: (entryRef: string, localMediaPresent: boolean) => PoolShelf;
  isKeeping?: (entryRef: string) => boolean;
  keepError?: (entryRef: string) => string | null;
  serverIdFor?: (entryRef: string) => string | null;
  linked?: () => boolean;
  quota?: () => CantripPoolQuota | null;
  pending?: () => boolean;
  notice?: () => string | null;
}

/** The media object an explicit pool keep uploads, with its fingerprint. */
export interface PoolEntryMedia {
  file: string;
  fingerprint: CantripPoolFingerprint;
  sha256: string;
}

export class HighlightsService {
  private readonly store: HighlightsJobStore;
  private readonly runner: HighlightsRunner;
  private readonly index: HighlightsRunIndex;
  private readonly sessions: SessionStore;
  private readonly pool: HighlightsPoolStore;
  private readonly media: MediaRunner;
  private readonly runtime: WhisperRuntime;
  private readonly settings: () => HighlightsSettings;
  private readonly thumbnailRenderer: ThumbnailOverlayRenderer | null;
  private readonly reelThumbnailStyle: () => ThumbnailStyleProfile | null;
  private readonly vodThumbnailStyle: () => ThumbnailStyleProfile | null;
  private readonly connections: HighlightsConnections;
  private readonly fetchCompletion: typeof fetchChatCompletion;
  private readonly fetchImpl: typeof fetch;
  private readonly fetchModel: (request: WhisperModelFetchRequest) => Promise<WhisperModelFetchResult>;
  private readonly videos?: VideosProvider;
  private readonly clips?: ClipsProvider;
  private readonly uploads?: UploadsProvider;
  private readonly clipsScope: () => boolean;
  private readonly hostedResumable: () => boolean;
  private readonly hostedRender: ((runId: string) => Promise<JobManifest>) | undefined;
  private readonly hostedValidatePicks: ((runId: string) => void) | undefined;
  private readonly hostedCancel: ((runId: string) => Promise<JobManifest>) | undefined;
  private readonly hostedConvert: ((runId: string) => Promise<JobManifest>) | undefined;
  private readonly hostedConvertPreview: ((runId: string) => Promise<HostedConvertPreview>) | undefined;
  /** Each connection's model IDs, read once a session (#456). */
  private readonly modelLists = new Map<string, Promise<string[]>>();
  private readonly now: () => number;
  /** The folder of run folders, where every park lives. */
  private readonly runsRootDir: string;
  /** The app's config dir — beside the Ask files — where the HF token file lives. */
  private readonly configDir: string;
  /** The latest setup progress, for the settings row while the invoke is in flight. */
  private setupRun: TranscriptionSetupProgressView = { running: false, message: "" };
  /** Runs with an in-flight publish, so a second `publishRun` refuses instead of double-uploading. */
  private readonly publishing = new Set<string>();
  /** The shared log, for sweep failures and the like. */
  private readonly log: (message: string) => void;
  /** The Cantrip pool-sync bridge, attached by the runtime (Wave 5.6). */
  private poolSyncBridge: HighlightsPoolSyncBridge | null = null;

  constructor(options: HighlightsServiceOptions) {
    // One index for the runner and the job store: a run ends in the runner, or
    // is found interrupted at load by the store, and each puts it here.
    this.index = new HighlightsRunIndex({ dir: highlightsRoot(options.configDir) });
    this.runsRootDir = runsRoot(options.configDir);
    this.configDir = options.configDir;
    this.now = options.now ?? Date.now;
    this.pool = new HighlightsPoolStore({ configDir: options.configDir, now: this.now });
    this.sessions = new SessionStore({ configDir: options.configDir, now: this.now, isPinned: (sessionId) => this.pool.isSessionPinned(sessionId) });
    this.store = new HighlightsJobStore({ root: this.runsRootDir, log: options.log, index: this.index });
    const media = options.media ?? new MediaRunner();
    const whisper = options.whisper ?? new WhisperHelper({ log: options.log });
    const runtime = options.runtime ?? new WhisperRuntime({ log: options.log });
    this.runner = new HighlightsRunner({ store: this.store, media, whisper, runtime, settings: options.settings, index: this.index, log: options.log, sessionSignals: (sessionId) => this.sessions.readSignals(sessionId), clips: options.clips, fetchImpl: options.fetchImpl, pickingDecision: (manifest) => this.pickingDecision(manifest) });
    this.media = media;
    this.runtime = runtime;
    this.settings = options.settings;
    this.reelThumbnailStyle = options.reelThumbnailStyle ?? (() => null);
    this.vodThumbnailStyle = options.vodThumbnailStyle ?? (() => null);
    this.thumbnailRenderer = options.thumbnailRenderer ?? null;
    this.connections = options.connections ?? NO_CONNECTIONS;
    this.fetchCompletion = options.fetchCompletion ?? fetchChatCompletion;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.fetchModel = options.fetchModel ?? fetchWhisperModel;
    this.videos = options.videos;
    this.clips = options.clips;
    this.uploads = options.uploads;
    this.clipsScope = options.clipsScope ?? (() => options.clips !== undefined);
    this.hostedResumable = options.hostedResumable ?? (() => false);
    this.hostedRender = options.hostedRender;
    this.hostedValidatePicks = options.hostedValidatePicks;
    this.hostedCancel = options.hostedCancel;
    this.hostedConvert = options.hostedConvert;
    this.hostedConvertPreview = options.hostedConvertPreview;
    this.log = options.log ?? (() => undefined);
  }

  startRun(sourcePath: string): Promise<HighlightsRunView> {
    return this.runner.startRun(sourcePath).then(viewFromManifest);
  }

  /**
   * Attach the Cantrip pool-sync bridge (Wave 5.6). The runtime calls this once
   * after both services exist; tests may attach a stub.
   */
  setPoolSyncBridge(bridge: HighlightsPoolSyncBridge | null): void {
    this.poolSyncBridge = bridge;
  }

  /** The attached pool-sync bridge, if any. */
  poolSync(): HighlightsPoolSyncBridge | null {
    return this.poolSyncBridge;
  }

  /** Start a run and resolve with its id as soon as it exists (see `runner.startRunId`). */
  startRunId(sourcePath: string): Promise<string> {
    return this.runner.startRunId(sourcePath);
  }

  listRuns(): HighlightsRunView[] {
    const brains = this.brains();
    return this.store.listRuns().runs.map((run) => this.withHosted(this.withAwaiting(run, brains)));
  }

  /**
   * Every run the agent could submit to right now, newest first, for the
   * agent's own polling (the `highlights_pending` resource). Only the id, the
   * recording's name, and the waiting steps leave. Reading it changes nothing.
   * A parked step is waiting only while a submission for it could land
   * (`awaitingFor`), so the agent is never sent to a run that would refuse it.
   */
  pending(): HighlightsPendingRun[] {
    const brains = this.brains();
    const out: HighlightsPendingRun[] = [];
    for (const run of this.store.listRuns().runs) {
      const awaiting = this.awaitingFor(this.store.dirOf(run.runId), brains);
      if (!awaiting) continue;
      out.push({ runId: run.runId, sourceName: run.sourceName, awaiting });
    }
    return out;
  }

  /**
   * The steps the run is waiting on the agent for, right now, or undefined
   * when there are none. A step the park file names counts only while a
   * submission for it could land, which is what `submitProposal` requires:
   * that step's brain is the agent, the review is still `draft`, and, for
   * titling, the run has a pick. A park that fails one of these is not
   * listed; the file is not touched, so it counts again if the review
   * returns to `draft`.
   *
   * The brain condition also covers the two cases a file cannot: a park left
   * behind by a write that failed, or by a settings file changed outside the
   * app's own save. Such a park is neither listed nor submittable while its
   * brain is not the agent; the next save that changes that step's brain
   * clears it (`brainsChanged`).
   */
  awaiting(runId: string): HighlightsAwaiting[] | undefined {
    this.requireRun(runId);
    return this.awaitingFor(this.store.dirOf(runId), this.brains());
  }

  private awaitingFor(runDir: string, brains: Record<HighlightsAgentStep, HighlightsBrain>): HighlightsAwaiting[] | undefined {
    const live = awaitingSteps(readAwaiting(runDir)).filter((row) => brains[row.step] === "agent" && this.submittable(runDir, row.step));
    return live.length > 0 ? live : undefined;
  }

  /**
   * Whether an agent's submission for the step could land in this run right
   * now, beside the brain: the review is still `draft`, and a titling
   * submission has a pick to title. The same two conditions `requireAgentStep`
   * refuses a submission for, read the same way.
   */
  private submittable(runDir: string, step: HighlightsAgentStep): boolean {
    if (readReview(runDir).state !== "draft") return false;
    return step !== "titling" || readSelection(runDir).picks.length > 0;
  }

  private withAwaiting(run: HighlightsRunView, brains: Record<HighlightsAgentStep, HighlightsBrain>): HighlightsRunView {
    const awaiting = this.awaitingFor(this.store.dirOf(run.runId), brains);
    return awaiting ? { ...run, awaitingAgent: awaiting } : run;
  }

  /**
   * Merge the hosted sidecar's block into a run view. Additive only: every
   * existing field is untouched. A run with no sidecar is returned as-is.
   */
  private withHosted(run: HighlightsRunView): HighlightsRunView {
    const sidecar = readHostedSidecar(this.store.dirOf(run.runId));
    if (!sidecar || sidecar.converted === true) return run;
    return {
      ...run,
      hosted: {
        jobId: sidecar.jobId ?? "",
        stage: sidecar.stage,
        detail: sidecar.detail,
      },
    };
  }

  /** Whether a run still belongs to the hosted orchestrator (not converted). */
  private isHostedActive(runId: string): boolean {
    const sidecar = readHostedSidecar(this.store.dirOf(runId));
    return sidecar !== null && sidecar.converted !== true;
  }

  /** The convert confirm data for a hosted run. */
  hostedConvertView(runId: string): Promise<HostedConvertPreview> {
    this.requireRun(runId);
    if (!this.hostedConvertPreview) return Promise.reject(new Error("Cantrip hosting is not available."));
    return this.hostedConvertPreview(runId);
  }

  /** Convert a hosted run to a local one. */
  async convertHostedRun(runId: string): Promise<HighlightsRunView> {
    this.requireRun(runId);
    if (!this.hostedConvert) throw new Error("Cantrip hosting is not available.");
    const manifest = await this.hostedConvert(runId);
    return this.withAwaiting(viewFromManifest(manifest), this.brains());
  }

  /**
   * The local runner's existing resume/retry door, used when a converted
   * hosted run has no local candidates yet. No forked executor.
   */
  resumeLocalRun(runId: string): Promise<JobManifest> {
    return this.runner.retryStep(runId);
  }

  /** The store the hosted orchestrator writes through (same runs, same manifests). */
  hostedStore(): HighlightsJobStore {
    return this.store;
  }

  /** The media runner the hosted prep uses (same ffmpeg/probe seam as the local pipeline). */
  hostedMedia(): MediaRunner {
    return this.media;
  }

  /**
   * Create a hosted run's manifest through the SAME store path the local start
   * doors use, WITHOUT starting the local runner. The hosted orchestrator then
   * preps the sources and drives the job. Files and archived sessions are
   * derived exactly as the local compilation door derives them (Phase 5 W5.5).
   */
  async createHostedRun(input: HostedCreateInput): Promise<JobManifest> {
    const parsed = parseCompilationInput({
      recordings: input.recordings,
      sessions: input.sessions,
      confirmDuplicateVod: input.confirmDuplicateVod,
    });
    const { sources, sessionIds } = await this.resolveCompilationSources(parsed.sources, parsed.confirmDuplicateVod);
    const manifest = await this.store.createRunFromSources(sources);
    for (const sessionId of sessionIds) await this.sessions.updateRunId(sessionId, manifest.runId);
    return manifest;
  }

  /** One archived session's recorded signals, for hosted VOD prep. */
  hostedSessionSignals(sessionId: string): HighlightSignals | null {
    return this.sessions.readSignals(sessionId);
  }

  /**
   * Create a hosted run from saved pool moments (Wave 5.6), without starting
   * the local runner. The sources, their order, and their picks follow the
   * assembly door; the returned map names the entryRef behind each run source
   * key so a completed job's artifacts can be adopted back.
   */
  async createHostedRunFromPool(poolEntryIds: readonly string[]): Promise<{ manifest: JobManifest; poolEntries: Record<string, string> }> {
    const ids = [...new Set(poolEntryIds.filter((id) => typeof id === "string" && id !== ""))];
    if (ids.length === 0) throw new Error("Choose at least one saved moment to process on Cantrip.");
    const { entries, collections } = this.pool.list();
    const byId = new Map(entries.map((entry, index) => [entry.poolId, { entry, index }]));
    const selected: { entry: PoolEntry; index: number }[] = [];
    for (const id of ids) {
      const found = byId.get(id);
      if (!found) throw new Error("One of those saved moments could not be found.");
      const state = this.entryState(found.entry);
      if (state.availability === "unavailable") {
        throw new Error(state.reason ? `That saved moment cannot be used: ${state.reason}` : "That saved moment is unavailable.");
      }
      selected.push(found);
    }
    const collectionOrder = new Map(collections.map((collection, index) => [collection.collectionId, index]));
    selected.sort((a, b) => firstCollectionOrder(a.entry, collectionOrder) - firstCollectionOrder(b.entry, collectionOrder) || a.index - b.index);
    const sourceOf = (entry: PoolEntry): { source: JobSource; identity: string; rebased: boolean } => {
      const copied = this.selfContainedCopyPath(entry);
      if (copied) {
        const source = { ...entry.origin.source, path: copied };
        return { source, identity: sourceIdentityKey(source), rebased: true };
      }
      return { source: entry.origin.source, identity: sourceIdentityKey(entry.origin.source), rebased: false };
    };
    const distinct: { source: JobSource; identity: string }[] = [];
    for (const { entry } of selected) {
      const { source, identity } = sourceOf(entry);
      if (distinct.some((item) => item.identity === identity)) continue;
      distinct.push({ source, identity });
    }
    const keyByIdentity = new Map(distinct.map((item, index) => [item.identity, `s${index + 1}`]));
    const manifest = await this.store.createRunFromSources(distinct.map((item) => item.source));
    const dir = this.store.dirOf(manifest.runId);
    const picks: HighlightPick[] = selected.map(({ entry }) => {
      const { identity, rebased } = sourceOf(entry);
      const key = keyByIdentity.get(identity);
      const canonical = canonicalSourceKey(key);
      return {
        startSec: rebased ? 0 : entry.origin.startSec,
        endSec: rebased ? entry.origin.endSec - entry.origin.startSec : entry.origin.endSec,
        ...(canonical ? { sourceKey: canonical } : {}),
      };
    });
    await writeSelection(dir, picks, this.now());
    for (const { entry } of selected) {
      if (entry.origin.source.kind === "twitch-vod") await this.seedSourceFromPool(manifest.runId, entry);
    }
    for (const item of distinct) {
      if (item.source.kind === "twitch-vod") await this.sessions.updateRunId(String(item.source.sessionStartedAtMs), manifest.runId);
    }
    const poolEntries: Record<string, string> = {};
    for (const item of distinct) {
      const chosen = selected.find((candidate) => sourceOf(candidate.entry).identity === item.identity);
      const key = keyByIdentity.get(item.identity);
      if (chosen && key) poolEntries[key] = chosen.entry.poolId;
    }
    return { manifest, poolEntries };
  }

  /** The shipped clip machinery as a prep seam; the local runner owns the Twitch calls. */
  hostedClipDriver(): HostedClipDriver {
    return { pullClipTiles: (input) => this.runner.pullClipTiles(input) };
  }

  /** The brain each judgment step uses right now. */
  brains(): Record<HighlightsAgentStep, HighlightsBrain> {
    const settings = this.settings();
    return {
      selection: highlightsBrainFor(settings, "selection", this.linkResolves(settings.selectionModel)),
      titling: highlightsBrainFor(settings, "titling", this.linkResolves(settings.titlingModel)),
    };
  }

  /**
   * The run's picker decision, made in the one shared function (#938). The
   * runner calls it to choose which prep steps run; the selection step calls
   * it again so its door matches, and the renderer calls the same function to
   * choose its surface. A user's deliberate script fallback is recorded on the
   * run and always wins.
   */
  pickingDecision(manifest: Pick<JobManifest, "sources" | "scriptFallback">): HighlightsPickingDecision {
    return decideHighlightsPicking({
      selectionBrain: this.brains().selection,
      sourceCount: manifest.sources.length,
      scriptFallback: manifest.scriptFallback === true,
    });
  }

  /**
   * Called after every settings save the app itself makes. When a step's
   * saved brain changes, into the agent or out of it, every park for that
   * step, in every run, is cleared: leaving the agent, so the step can be run
   * with its new brain and is not still listed as waiting for the old one;
   * and entering it, so the agent's new turn starts with no stale wait.
   *
   * This covers the app's own saves and nothing else. A settings file changed
   * by hand, outside the app, never reaches this method, so a park such an
   * edit strands is not cleared by it. While the step's brain is not the
   * agent, that park is neither listed nor submittable (`awaitingFor`,
   * `submitProposal`), and the next save that changes the step's brain
   * clears it.
   */
  async brainsChanged(previous: HighlightsSettings | undefined, next: HighlightsSettings): Promise<void> {
    for (const step of ["selection", "titling"] as const) {
      const before = previous ? savedBrain(previous, step) : undefined;
      if ((before === "agent") !== (savedBrain(next, step) === "agent")) await unparkStepEverywhere(this.runsRootDir, step);
    }
  }

  /** Whether a step's saved link names an Ask connection: an explicit id, or the shared default an empty id follows. The same rule a model call uses. */
  private linkResolves(link: HighlightsModelLink | undefined): boolean {
    return this.connections.resolve(link?.connectionId ?? "") !== null;
  }

  /** Every run the index knows about, oldest first, for the diagnostics export (#489). */
  runIndex(): HighlightsRunIndexRow[] {
    return this.index.rows();
  }

  /**
   * A run's full report when its folder and manifest are still on disk, and
   * null when the folder is gone or unreadable. The run index is what
   * remembers a discarded run; its report is deliberately absent (#489).
   */
  runReport(runId: string): RunReport | null {
    try {
      return this.store.read(runId)?.report ?? null;
    } catch {
      return null;
    }
  }

  getRun(runId: string): HighlightsRunView {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    return this.withHosted(this.withAwaiting(viewFromManifest(manifest), this.brains()));
  }

  /** Cancel a running run. A park dies with the run it was waiting in, whether or not the run was still going. */
  cancelRun(runId: string): Promise<HighlightsRunView> {
    if (this.isHostedActive(runId) && this.hostedCancel) {
      return this.hostedCancel(runId).then(async (manifest) => {
        await unparkRun(this.store.dirOf(runId));
        return this.withAwaiting(viewFromManifest(manifest), this.brains());
      });
    }
    return this.runner.cancel(runId).then(async (manifest) => {
      await unparkRun(this.store.dirOf(runId));
      return this.withAwaiting(viewFromManifest(manifest), this.brains());
    });
  }

  /**
   * Remove a terminal run's directory and manifest. A running run must be
   * cancelled first, so an in-flight runner never writes into a deleted dir.
   * A run with a report but a post-report step still running is cancelled (the
   * in-flight step quiesces) before the discard.
   */
  async discardRun(runId: string): Promise<void> {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    if (!manifest.report) throw new Error("Cancel this run before discarding it.");
    const hasRunningStep = Object.values(manifest.steps).some((record) => record.status === "running");
    if (hasRunningStep) {
      await this.runner.cancel(runId);
    }
    await this.store.discardRun(runId);
    // #836(c): a discarded run releases every session link it holds, the same
    // way the other run-end paths do. Otherwise the row's runId pins the
    // session (and its signals file) forever.
    await this.sessions.releaseRun(runId);
  }

  /**
   * Save the run's CURRENT selection as pool entries, replacing any existing
   * entries with `origin.runId === runId` (a re-save is a replace, never a
   * duplicate pile). This is the operation the renderer checkbox calls (MS-6);
   * the confirmed collection ids arrive as a parameter.
   */
  async saveRunToPool(runId: string, collections: string[] | string = []): Promise<{ saved: number }> {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const collectionIds = typeof collections === "string" ? (collections ? [collections] : []) : collections;
    const dir = this.store.dirOf(runId);
    const selection = readSelection(dir);
    const proposal = readRunProposal(dir);
    const now = this.now();
    const vodMedia = this.vodMediaByKey(runId, manifest);

    // §5.1: a saved moment must never vanish silently at a save boundary. An
    // unknown source key is a refused save with a named reason, not a silent
    // drop — so validate every pick before copying or replacing anything.
    const knownKeys = new Set(manifest.sources.map((runSource) => runSource.key));
    const unknownPick = selection.picks.find((pick) => !knownKeys.has(normalizeSourceKey(pick.sourceKey)));
    if (unknownPick) {
      throw new Error("One of the picks names a source that is not part of this run, so nothing was saved.");
    }

    const entries: PoolEntry[] = [];
    const copyJobs: { poolId: string; files: { from: string; to: string }[] }[] = [];
    for (const pick of selection.picks) {
      const key = normalizeSourceKey(pick.sourceKey);
      const runSource = sourceForKey(manifest.sources, key)!;
      const source = runSource.source;
      // A reference-style file entry points at the origin recording, so saving
      // one that is already gone would land a born-dead entry (#822). Refuse the
      // whole save the way the unknown-pick case does: nothing is copied or
      // replaced, and the reason says nothing was saved.
      if (source.kind === "file" && !fs.existsSync(source.path)) {
        throw new Error("The recording for one of the picks is not there any more, so nothing was saved.");
      }
      const sourceDir = sourceArtifactDir(dir, manifest.sources, key);

      const origin: PoolEntry["origin"] = {
        runId,
        runLabel: sourceDisplayName(source),
        source,
        startSec: pick.startSec,
        endSec: pick.endSec,
      };
      const reason = this.pickReason(proposal, pick);
      if (reason !== undefined) origin.reason = reason;
      // A vod source's real clip transcript lives in `clip-transcript.json`
      // (MS-2's per-source clips layout); `transcript.json` is the prep step's
      // honest-empty transcript for a multi-source run. File sources keep
      // reading `transcript.json`.
      const transcriptFile = source.kind === "twitch-vod" && fs.existsSync(path.join(sourceDir, "clip-transcript.json"))
        ? path.join(sourceDir, "clip-transcript.json")
        : path.join(sourceDir, "transcript.json");
      const excerpt = transcriptExcerptFor(readTranscriptSegments(transcriptFile), pick.startSec, pick.endSec);
      if (excerpt) origin.transcript = excerpt;

      const entry: PoolEntry = {
        poolId: randomUUID(),
        createdAt: now,
        origin,
        collectionIds: [...collectionIds],
      };

      if (source.kind === "twitch-vod") {
        const media = vodMedia.get(key);
        const pickIndex = media?.picks.findIndex((p) => p.startSec === pick.startSec && p.endSec === pick.endSec && normalizeSourceKey(p.sourceKey) === key);
        if (media && pickIndex !== undefined && pickIndex >= 0) {
          const plan = media.plans[pickIndex];
          if (plan && plan.ready) {
            const built = this.buildVodTiles(media, plan);
            entry.tiles = built.tiles;
            copyJobs.push({ poolId: entry.poolId, files: built.files });
          } else {
            const coveringTiles = media.tiles.filter((tile) => tile.picks.includes(pickIndex));
            const clipRefs = this.buildClipRefs(media, coveringTiles);
            if (clipRefs.length > 0) entry.origin.clipRefs = clipRefs;
          }
        }
      }

      entries.push(entry);
    }

    // A pending compilation may reference this run's current copied media, and
    // the replace below deletes that media. Refuse the whole save before
    // copying or replacing anything if a compilation is still using a saved
    // moment (#787).
    for (const old of this.pool.entriesForRun(runId)) {
      const reason = this.pendingCompilationBlockReason(old.poolId);
      if (reason) throw new Error(reason);
    }

    // Copy the ready media first (into fresh pool ids), then replace the old
    // entries in one atomic swap (#788): a failed copy leaves the old entries
    // intact rather than losing them, and the replaced entries' media is
    // deleted only after the new index has landed. Re-save is a replace, never
    // a duplicate pile.
    for (const job of copyJobs) {
      await this.pool.copyTileFiles(job.poolId, job.files);
    }
    // Discard wins (T4-S3): the copy phase is the window in which a discard can
    // land. If the run was discarded while copying, this save must not add
    // entries for a deleted run — remove exactly the copies it just made and
    // report nothing saved. Entries saved before the discard stay untouched.
    if (this.store.isTombstoned(runId)) {
      this.pool.discardCopiedMedia(copyJobs.map((job) => job.poolId));
      return { saved: 0 };
    }
    await this.pool.replaceEntriesForRun(runId, entries);
    // A discard can also land between the check above and the index write; the
    // entries that just landed are this save's own fresh poolIds, so remove
    // exactly those (and their media) and report nothing saved.
    if (this.store.isTombstoned(runId)) {
      await this.pool.removeEntriesByIds(entries.map((entry) => entry.poolId));
      return { saved: 0 };
    }
    this.poolSyncBridge?.markMutated?.();
    return { saved: entries.length };
  }

  /** The derived checkbox state (§4.2): the flag IS "this run has live pool entries". */
  poolStateForRun(runId: string): PoolRunState {
    const manifest = this.store.read(runId);
    const entries = this.pool.entriesForRun(runId);
    const entryCount = entries.length;
    const saved = entryCount > 0;
    const hasCopiedMedia = entries.some((entry) => entry.tiles !== undefined && entry.tiles.length > 0);
    let picksChanged = false;
    if (manifest) {
      const current = readSelection(this.store.dirOf(runId)).picks.map((pick) => ({
        key: normalizeSourceKey(pick.sourceKey),
        startSec: pick.startSec,
        endSec: pick.endSec,
      }));
      const savedPicks = entries.map((entry) => ({
        key: this.sourceKeyForEntry(manifest, entry.origin.source),
        startSec: entry.origin.startSec,
        endSec: entry.origin.endSec,
      }));
      picksChanged = current.length !== savedPicks.length
        || current.some((pick, index) => {
          const savedPick = savedPicks[index];
          return !savedPick || pick.key !== savedPick.key || pick.startSec !== savedPick.startSec || pick.endSec !== savedPick.endSec;
        });
    }
    return { saved, entryCount, picksChanged, hasCopiedMedia };
  }

  /** Remove every pool entry saved from a run (copied media deleted, pins decremented). */
  async removeRunFromPool(runId: string): Promise<void> {
    const entries = this.pool.entriesForRun(runId);
    for (const entry of entries) {
      const reason = this.pendingCompilationBlockReason(entry.poolId);
      if (reason) throw new Error(reason);
    }
    for (const entry of entries) {
      await this.poolSyncBridge?.beforeDelete?.(entry.poolId);
    }
    await this.pool.removeEntriesForRun(runId);
    this.poolSyncBridge?.markMutated?.();
  }

  /** Remove one pool entry (copied media deleted, pin decremented). */
  async removePoolEntry(poolId: string): Promise<void> {
    const reason = this.pendingCompilationBlockReason(poolId);
    if (reason) throw new Error(reason);
    await this.poolSyncBridge?.beforeDelete?.(poolId);
    await this.pool.removeEntry(poolId);
    this.poolSyncBridge?.markMutated?.();
  }

  /** The brief's Door A name for removing one pool entry. */
  async deletePoolEntry(poolId: string): Promise<void> {
    await this.removePoolEntry(poolId);
  }

  /** Create a named collection (a multi-membership tag, per the Q2 ruling). */
  async createPoolCollection(name: unknown): Promise<PoolCollection> {
    const collection = await this.pool.createCollection(collectionName(name));
    this.poolSyncBridge?.markMutated?.();
    return collection;
  }

  /** Rename a collection. A missing id is a no-op, as in the store. */
  async renamePoolCollection(collectionId: string, name: unknown): Promise<void> {
    await this.pool.renameCollection(collectionId, collectionName(name));
    this.poolSyncBridge?.markMutated?.();
  }

  /** Delete a collection; its entries keep their media and become Unsorted. */
  async deletePoolCollection(collectionId: string): Promise<void> {
    await this.pool.deleteCollection(collectionId);
    this.poolSyncBridge?.markMutated?.();
  }

  /** Replace one entry's collection tags. */
  async setPoolEntryCollections(poolId: string, collectionIds: unknown): Promise<void> {
    const ids = Array.isArray(collectionIds) ? collectionIds.filter((id): id is string => typeof id === "string" && id !== "") : [];
    await this.pool.setEntryCollections(poolId, [...new Set(ids)]);
    this.poolSyncBridge?.markMutated?.();
  }

  /** The store's own collection names, exposed on the service for older callers. */
  createCollection(name: unknown): Promise<PoolCollection> {
    return this.createPoolCollection(name);
  }

  renameCollection(collectionId: string, name: unknown): Promise<void> {
    return this.renamePoolCollection(collectionId, name);
  }

  deleteCollection(collectionId: string): Promise<void> {
    return this.deletePoolCollection(collectionId);
  }

  setEntryCollections(poolId: string, collectionIds: unknown): Promise<void> {
    return this.setPoolEntryCollections(poolId, collectionIds);
  }

  /**
   * "Make self-contained" for a FILE pool entry (#753 MS-6, design §4.2): cut
   * the entry's range out of its recording into the pool media dir with the
   * plain intermediate recipe and record the copied file on the entry. The
   * entry then reads `ready-copied` and survives the recording's deletion. A
   * vod entry refuses — its media copy rule is the tiles manifest, already
   * handled by `saveRunToPool`.
   */
  async makePoolEntrySelfContained(poolId: string): Promise<PoolEntry> {
    const { entries } = this.pool.list();
    const entry = entries.find((item) => item.poolId === poolId);
    if (!entry) throw new Error("That saved moment could not be found.");
    const source = entry.origin.source;
    if (source.kind !== "file") {
      throw new Error("A saved Twitch clip is already kept with its copied media, so there is nothing to copy.");
    }
    if (!fs.existsSync(source.path)) throw new Error("The recording is missing, so the moment cannot be copied.");
    const mediaDir = path.join(this.pool.mediaRoot, poolId);
    fs.mkdirSync(mediaDir, { recursive: true });
    const mediaFile = "self-contained.mp4";
    const out = path.join(mediaDir, mediaFile);
    let result;
    try {
      result = await this.media.run("ffmpeg", intermediateArgs(source.path, entry.origin.startSec, entry.origin.endSec, out));
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : "The moment could not be copied.");
    }
    if (!result.ok || result.code !== 0) {
      throw new Error("The moment could not be copied from its recording.");
    }
    await this.pool.setEntryMediaFile(poolId, mediaFile);
    const updated = this.pool.list().entries.find((item) => item.poolId === poolId);
    if (!updated) throw new Error("That saved moment could not be found.");
    this.poolSyncBridge?.markMutated?.();
    return updated;
  }

  /** The brief's shorter name for the same Door A action. */
  makeSelfContained(poolId: string): Promise<PoolEntry> {
    return this.makePoolEntrySelfContained(poolId);
  }

  /**
   * Build the media object an explicit Cantrip keep uploads (Wave 5.6): the
   * [startSec, endSec] cut of a file recording, or a VOD entry's copied tiles
   * stitched in coverage order. The fingerprint is the size, the hex sha256 of
   * the built bytes, and the media duration. The local path is returned only to
   * the uploader and never enters a sync payload.
   */
  async buildPoolEntryMedia(poolId: string): Promise<PoolEntryMedia> {
    const { entries } = this.pool.list();
    const entry = entries.find((item) => item.poolId === poolId);
    if (!entry) throw new Error("That saved moment could not be found.");
    const mediaDir = path.join(this.pool.mediaRoot, poolId);
    let file: string;
    if (entry.origin.source.kind === "file") {
      const copied = entry.mediaFile ? path.join(mediaDir, entry.mediaFile) : "";
      if (copied && fs.existsSync(copied)) {
        file = copied;
      } else if (fs.existsSync(entry.origin.source.path)) {
        // Cut the pick out of the recording for the upload. This is a keep
        // temp, not the entry's "make self-contained" copy: it does not set
        // `mediaFile`, so the entry's reference-style protection is unchanged.
        fs.mkdirSync(mediaDir, { recursive: true });
        const out = path.join(mediaDir, "cantrip-keep.mp4");
        const cut = await this.media.run("ffmpeg", intermediateArgs(entry.origin.source.path, entry.origin.startSec, entry.origin.endSec, out));
        if (!cut.ok || cut.code !== 0) throw new Error("The moment could not be cut from its recording for the keep.");
        file = out;
      } else {
        throw new Error("The recording is missing, so the moment cannot be kept.");
      }
    } else {
      if (!entry.tiles || entry.tiles.length === 0) {
        // The pool's own completion path may still land the tiles from a run.
        await this.completePoolMedia(entry.origin.runId);
        const refreshed = this.pool.list().entries.find((item) => item.poolId === poolId);
        if (!refreshed?.tiles || refreshed.tiles.length === 0) {
          throw new Error("The clip media for this moment is not on this PC yet, so it cannot be kept.");
        }
        return this.buildPoolEntryMedia(poolId);
      }
      const files: string[] = [];
      for (const tile of entry.tiles) {
        const tileFile = path.join(mediaDir, tile.poolFile);
        if (!fs.existsSync(tileFile)) {
          throw new Error("Some of the clip media for this moment is missing, so it cannot be kept.");
        }
        files.push(tileFile);
      }
      const out = path.join(mediaDir, "cantrip-keep.mp4");
      const listPath = path.join(mediaDir, "cantrip-keep.txt");
      fs.writeFileSync(listPath, concatList(files));
      try {
        const joined = await concatReel(this.media, listPath, out);
        if (!joined.ok) throw new Error(joined.message);
      } finally {
        fs.rmSync(listPath, { force: true });
      }
      file = out;
    }
    const sizeBytes = fs.statSync(file).size;
    const sha256 = await sha256File(file);
    const probe = await this.media.probe(file);
    const durationSec = probe.ok && probe.info.durationMs > 0
      ? probe.info.durationMs / 1000
      : Math.max(0, entry.origin.endSec - entry.origin.startSec);
    return { file, fingerprint: { sizeBytes, probeHash: sha256, durationSec }, sha256 };
  }

  /**
   * "Order by stream date" (#753 MS-6, design §6.2): stably reorder the
   * selection by each pick's source start (its stream date), preserving
   * within-source order by range, and save it like any selection change.
   */
  async orderSelectionByStreamDate(runId: string): Promise<HighlightsSelection> {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const picks = readSelection(this.store.dirOf(runId)).picks;
    const startByKey = new Map(manifest.sources.map((runSource) => [runSource.key, sourceStartMsOf(runSource.source)]));
    const firstIndexByKey = new Map<string, number>();
    picks.forEach((pick, index) => {
      const key = normalizeSourceKey(pick.sourceKey);
      if (!firstIndexByKey.has(key)) firstIndexByKey.set(key, index);
    });
    const ordered = picks
      .map((pick, index) => ({ pick, index, key: normalizeSourceKey(pick.sourceKey) }))
      .sort((a, b) => {
        const dateA = startByKey.get(a.key) ?? Number.POSITIVE_INFINITY;
        const dateB = startByKey.get(b.key) ?? Number.POSITIVE_INFINITY;
        if (dateA !== dateB) return dateA - dateB;
        if (a.key !== b.key) return (firstIndexByKey.get(a.key) ?? 0) - (firstIndexByKey.get(b.key) ?? 0);
        if (a.pick.startSec !== b.pick.startSec) return a.pick.startSec - b.pick.startSec;
        return a.index - b.index;
      })
      .map((item) => item.pick);
    return this.saveSelection(runId, ordered);
  }

  /** The brief's shorter name for ordering the reel by stream date. */
  orderByStreamDate(runId: string): Promise<HighlightsSelection> {
    return this.orderSelectionByStreamDate(runId);
  }

  /**
   * Save this run's soft target override (#753 MS-6, design §6.3) through the
   * review's own write path. Zero clears the override, so the run follows the
   * user's Highlights setting again.
   */
  async saveReviewTargetDuration(runId: string, minutes: unknown): Promise<HighlightsReviewView> {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const dir = this.store.dirOf(runId);
    const value = targetMinutes(minutes);
    await updateReview(dir, (current) => {
      const next = { ...current };
      if (value === null) delete next.targetDurationMinutes;
      else next.targetDurationMinutes = value;
      return next;
    }, this.now());
    return this.reviewView(runId, dir, manifest.steps.review.detail, manifest.steps.render.detail);
  }

  /** The brief's shorter name for saving the run's target override. */
  saveTargetDuration(runId: string, minutes: unknown): Promise<HighlightsReviewView> {
    return this.saveReviewTargetDuration(runId, minutes);
  }

  /** The effective soft target in minutes: the run's override, else the user's setting. Zero = none. */
  private effectiveTargetMinutes(review: HighlightsReview): number {
    return review.targetDurationMinutes ?? this.settings().targetDurationMinutes ?? 0;
  }


  /**
   * Seed a vod source's segment map from a pool entry's provenance (design
   * §6.4). MS-6's assembly calls this before its clips step, so a clip that
   * already exists is re-downloaded or read from copied pool media — never
   * re-created.
   */
  async seedSourceFromPool(runId: string, entry: PoolEntry): Promise<void> {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const dir = this.store.dirOf(runId);
    // Refuse a provenance/target identity mismatch: if no manifest source is
    // the entry's origin source, seeding would write records for the wrong VOD.
    const runSource = manifest.sources.find((candidate) => sameSourceIdentity(candidate.source, entry.origin.source));
    if (!runSource) {
      throw new Error("That saved moment belongs to a different source, so it was not added.");
    }
    const sourceKey = runSource.key;
    // Plan over the TARGET source's current picks so a tile the origin run
    // merged with a neighbouring pick reproduces exactly; with no selection yet,
    // fall back to the entry's own range as a one-pick list.
    const sourcePicks = readSelection(dir).picks
      .filter((pick) => normalizeSourceKey(pick.sourceKey) === sourceKey)
      .map((pick) => ({ startSec: pick.startSec, endSec: pick.endSec }));
    const picks = sourcePicks.length > 0 ? sourcePicks : [{ startSec: entry.origin.startSec, endSec: entry.origin.endSec }];
    await seedSourceSegments({
      runDir: dir,
      manifest,
      sourceKey,
      pick: { startSec: entry.origin.startSec, endSec: entry.origin.endSec },
      picks,
      entry,
      poolMediaDir: path.join(this.pool.mediaRoot, entry.poolId),
    });
  }

  /**
   * Assemble a new compilation from selected pool entries (#753 MS-6, design
   * §6.4). The entries are ordered by their first collection's position in the
   * collection list (Unsorted last), then by pool insertion order; the new
   * run's sources are the entries' distinct origin sources in that order, and
   * its selection is pre-filled from the entries. Any entry whose live state is
   * `unavailable` refuses the whole assembly with a named reason.
   *
   * For each source whose origin run still exists, the origin's per-source
   * artifacts are copied into the new run's layout, keys remapped and the
   * candidate list merged, so prep's completeness predicates skip what already
   * exists. After the selection is final, each vod source's segment map is
   * seeded from its entry, so the clips phase never creates a clip for a range
   * that already has one.
   */
  async assembleFromPool(entryIds: unknown): Promise<HighlightsRunView> {
    const rawIds = Array.isArray(entryIds)
      ? entryIds
      : entryIds && typeof entryIds === "object" && !Array.isArray(entryIds)
        ? (entryIds as { entryIds?: unknown }).entryIds
        : undefined;
    const ids = Array.isArray(rawIds) ? rawIds.filter((id): id is string => typeof id === "string" && id !== "") : [];
    if (ids.length === 0) throw new Error("Choose at least one saved moment to compile.");
    const { entries, collections } = this.pool.list();
    const byId = new Map(entries.map((entry, index) => [entry.poolId, { entry, index }]));
    const selected: { entry: PoolEntry; index: number }[] = [];
    for (const id of new Set(ids)) {
      const found = byId.get(id);
      if (!found) throw new Error("One of those saved moments could not be found.");
      const state = this.entryState(found.entry);
      if (state.availability === "unavailable") {
        throw new Error(state.reason ? `That saved moment cannot be used: ${state.reason}` : "That saved moment is unavailable.");
      }
      selected.push(found);
    }
    const collectionOrder = new Map(collections.map((collection, index) => [collection.collectionId, index]));
    selected.sort((a, b) => {
      const groupA = firstCollectionOrder(a.entry, collectionOrder);
      const groupB = firstCollectionOrder(b.entry, collectionOrder);
      return groupA - groupB || a.index - b.index;
    });

    // The new run's sources are the entries' distinct origin sources, in the
    // order the entries put them (identity per §8.1). A self-contained file
    // entry contributes its OWN distinct source — the pool copy — under an
    // identity unique to that entry (its copy path), not the origin-source
    // identity. Two self-contained entries from one recording therefore produce
    // two sources, one per copy, and each pick is rebased to that copy's
    // timeline (0..length). A plain entry contributes its origin source under
    // the origin identity exactly as before (#780).
    const sourceOf = (entry: PoolEntry): { source: JobSource; identity: string; rebased: boolean } => {
      const copied = this.selfContainedCopyPath(entry);
      if (copied) {
        const source = { ...entry.origin.source, path: copied };
        return { source, identity: sourceIdentityKey(source), rebased: true };
      }
      return { source: entry.origin.source, identity: sourceIdentityKey(entry.origin.source), rebased: false };
    };
    const distinct: { source: JobSource; identity: string }[] = [];
    for (const { entry } of selected) {
      const { source, identity } = sourceOf(entry);
      if (distinct.some((item) => item.identity === identity)) continue;
      distinct.push({ source, identity });
    }
    const keyByIdentity = new Map(distinct.map((item, index) => [item.identity, `s${index + 1}`]));
    const manifest = await this.runner.startRunFromSources(distinct.map((item) => item.source), async (runId) => {
      const created = this.store.read(runId);
      if (!created) throw new Error("That run could not be found.");
      // #966: this durable marker is what tells the review and the finish
      // summary that the selection is already final. It is written before prep
      // begins, so both readers see it on the first pass.
      const runManifest: JobManifest = { ...created, assembledFromPool: true };
      await this.store.write(runManifest);
      const dir = this.store.dirOf(runId);
      // Copy an existing origin's artifacts first, so the prep steps that run
      // next see complete work and skip it. A self-contained entry's source is
      // the pool copy under its own identity, so no origin source matches it in
      // the lookup below and it is skipped on purpose: the copy preps fresh on
      // its own timeline (its pick starts at 0, so origin-timeline artifacts
      // would be inconsistent with it).
      for (const item of distinct) {
        const entry = selected.find((candidate) => (
          sourceIdentityKey(candidate.entry.origin.source) === item.identity
          && this.store.read(candidate.entry.origin.runId) !== null
        ))?.entry;
        const key = keyByIdentity.get(item.identity);
        if (entry && key) await this.copyOriginArtifacts(runManifest, dir, key, entry);
      }
      if (runManifest.sources.length > 1) await this.mergeReusedCandidates(runManifest, dir);
      // The selection is final before seeding: MS-4's seed plans over the saved
      // picks, so a tile merged in the origin run reproduces under the same id.
      const picks: HighlightPick[] = selected.map(({ entry }) => {
        const { identity, rebased } = sourceOf(entry);
        const key = keyByIdentity.get(identity);
        const canonical = canonicalSourceKey(key);
        return {
          startSec: rebased ? 0 : entry.origin.startSec,
          endSec: rebased ? entry.origin.endSec - entry.origin.startSec : entry.origin.endSec,
          ...(canonical ? { sourceKey: canonical } : {}),
        };
      });
      // Keep the seeded set separately from the live selection: the review's
      // visible clips stay fixed when the person unpicks one to re-pick later.
      await this.store.write({ ...runManifest, assembledPicks: picks });
      await writeSelection(dir, picks, this.now());
      for (const { entry } of selected) {
        if (entry.origin.source.kind !== "twitch-vod") continue;
        await this.seedSourceFromPool(runId, entry);
      }
      // A vod source's session is a membership of this run too (§8.3).
      for (const item of distinct) {
        if (item.source.kind === "twitch-vod") {
          await this.sessions.updateRunId(String(item.source.sessionStartedAtMs), runId);
        }
      }
    });
    return this.withAwaiting(viewFromManifest(manifest), this.brains());
  }

  /**
   * Copy one origin source's reusable artifacts into a target source's dir,
   * remapping the candidate list's source key to the target key. A missing
   * origin run or artifact is simply skipped — the new source then runs the
   * step normally. Media paths are not copied: a vod source's clips are seeded
   * from the pool's provenance, not from the origin run's local files.
   */
  private async copyOriginArtifacts(manifest: JobManifest, runDir: string, targetKey: string, entry: PoolEntry): Promise<void> {
    const origin = this.store.read(entry.origin.runId);
    if (!origin) return;
    const originKey = this.sourceKeyForEntry(origin, entry.origin.source);
    if (!sourceForKey(origin.sources, originKey)) return;
    const originDir = sourceArtifactDir(this.store.dirOf(origin.runId), origin.sources, originKey);
    const targetDir = sourceArtifactDir(runDir, manifest.sources, targetKey);
    fs.mkdirSync(targetDir, { recursive: true });
    for (const file of ["probe.json", "transcript.json", "scan.json", "clip-transcript.json"]) {
      await copyIfPresent(path.join(originDir, file), path.join(targetDir, file));
    }
    const candidates = readCandidateFile(path.join(originDir, "candidates.json"));
    if (candidates.length > 0 || fs.existsSync(path.join(originDir, "candidates.json"))) {
      const canonical = canonicalSourceKey(targetKey);
      const remapped = candidates.map((candidate) => {
        const copy = { ...candidate };
        delete copy.sourceKey;
        if (canonical) copy.sourceKey = canonical;
        return copy;
      });
      writeArtifact(path.join(targetDir, "candidates.json"), { candidates: remapped, quiet: remapped.length === 0 });
    }
  }

  /** Merge every target source's reused candidate list into the run's root `candidates.json` (multi-source only). */
  private async mergeReusedCandidates(manifest: JobManifest, runDir: string): Promise<void> {
    const merged: ShortlistCandidate[] = [];
    for (const runSource of manifest.sources) {
      const sourceDir = sourceArtifactDir(runDir, manifest.sources, runSource.key);
      merged.push(...readCandidateFile(path.join(sourceDir, "candidates.json")));
    }
    writeArtifact(path.join(runDir, "candidates.json"), {
      candidates: merged,
      quiet: merged.length === 0,
      ...(manifest.noTranscript ? { noTranscript: true } : {}),
    });
  }

  /** The live pool entries, for the sync engine's ledger and metadata. */
  poolSyncEntries(): PoolEntry[] {
    return this.pool.list().entries;
  }

  /** Whether one entry's media is present locally right now, for the shelf view. */
  poolEntryMediaPresent(poolId: string): boolean {
    const entry = this.pool.list().entries.find((item) => item.poolId === poolId);
    if (!entry) return false;
    const state = this.entryState(entry);
    return state.availability === "ready" || state.availability === "ready-copied";
  }

  async listPoolMaterial(): Promise<PoolMaterial> {
    // The on-view trigger: a sync starts when the browser loads, so the shelf
    // is as fresh as the network allows. A failure leaves the model's pending
    // flag set; the view says so rather than showing a stale shelf silently.
    await this.poolSyncBridge?.syncOnView?.();
    const { entries, collections } = this.pool.list();
    const entryStates = entries.map((entry) => this.withCantripState(this.entryState(entry)));

    const runs: PoolMaterial["runs"] = [];
    for (const view of this.store.listRuns().runs) {
      const manifest = this.store.read(view.runId);
      if (!manifest) continue;
      const hasPoolEntries = entries.some((entry) => entry.origin.runId === view.runId);
      const availability = this.runAvailability(manifest);
      runs.push({
        runId: view.runId,
        label: view.sourceName,
        sourceNames: view.sourceNames,
        createdAt: view.createdAt,
        hasPoolEntries,
        availability: availability.availability,
        ...(availability.reason ? { reason: availability.reason } : {}),
      });
    }

    const listedRunIds = new Set(runs.map((run) => run.runId));
    const sessions: PoolMaterial["sessions"] = [];
    for (const row of this.sessions.list()) {
      if (row.runId && listedRunIds.has(row.runId)) continue;
      sessions.push({ sessionId: row.sessionId, startedAtMs: row.startedAtMs, startable: true });
    }

    const cantrip = this.poolCantripState();
    return { entries: entryStates, collections, runs, sessions, ...(cantrip ? { cantrip } : {}) };
  }

  /** Add the ledger's shelf state to one live entry, when the bridge is attached. */
  private withCantripState(state: { entry: PoolEntry; availability: PoolAvailability; reason?: string }): PoolEntryState {
    const bridge = this.poolSyncBridge;
    if (!bridge?.shelfFor) return state;
    const local = state.availability === "ready-copied" || state.availability === "ready";
    const error = bridge.keepError?.(state.entry.poolId) ?? null;
    return {
      ...state,
      cantrip: {
        shelf: bridge.shelfFor(state.entry.poolId, local),
        keeping: bridge.isKeeping?.(state.entry.poolId) ?? false,
        ...(error ? { error } : {}),
        serverId: bridge.serverIdFor?.(state.entry.poolId) ?? null,
      },
    };
  }

  /** The pool view's Cantrip sync state, or undefined when no sync is attached. */
  private poolCantripState(): PoolCantripState | undefined {
    const bridge = this.poolSyncBridge;
    if (!bridge) return undefined;
    return {
      linked: bridge.linked?.() ?? false,
      quota: bridge.quota?.() ?? null,
      pending: bridge.pending?.() ?? false,
      notice: bridge.notice?.() ?? null,
    };
  }

  /** Step-level retry for a failed or interrupted run. Completed steps are skipped. */
  retryStep(runId: string): Promise<HighlightsRunView> {
    return this.runner.retryStep(runId).then(viewFromManifest);
  }

  /**
   * The explicit script-picker fallback (#938). Offered only at the point where
   * a model-connected run's call failed; it is never taken automatically. The
   * run records `scriptFallback`, and the runner re-opens and runs the scan
   * and shortlist steps that LLM-first mode skipped. The picks themselves are
   * still the user's to choose (or the model's, from the shortlist).
   */
  async runScriptPicker(runId: string): Promise<HighlightsRunView> {
    this.requireRun(runId);
    const dir = this.store.dirOf(runId);
    const state = readReview(dir).state;
    if (state !== "draft") throw new Error("The picks can only be changed before the review starts.");
    this.log(`highlights picking mode: script (user-chose-script-after-failure) for ${runId}`);
    const manifest = await this.runner.runScriptPicker(runId);
    return this.withAwaiting(viewFromManifest(manifest), this.brains());
  }

  /**
   * The transcription setup row's live state (#655). Local reads only: the
   * installed marker, the selected model's cache layout, and whether a token is
   * saved. The token itself never leaves main.
   */
  transcriptionSetupState(): TranscriptionSetupState {
    const model = this.settings().whisperModel;
    return {
      envInstalled: this.runtime.isInstalled(),
      model,
      modelPresent: this.runtime.modelPresent(model),
      hasToken: readHfToken(this.configDir) !== "",
    };
  }

  /** The latest setup line, for the row's "Setting up…" text while the invoke is in flight. */
  transcriptionSetupProgress(): TranscriptionSetupProgressView {
    return { ...this.setupRun };
  }

  /** Save the optional Hugging Face token. An empty value clears it. Returns the state, never the token. */
  async setHfToken(token: string): Promise<TranscriptionSetupState> {
    if (typeof token !== "string") throw new Error("That token is not valid.");
    await writeHfToken(this.configDir, token);
    return this.transcriptionSetupState();
  }

  /**
   * Resolve everything a job needs, now, so job time never touches the network:
   * install the pinned environment, then fetch the selected model when it is
   * not already on this computer. Idempotent — with both present it does no
   * network work. Failures are the runtime's or the fetch's plain sentences.
   */
  async setupTranscription(onProgress?: (progress: TranscriptionSetupProgress) => void): Promise<TranscriptionSetupResult> {
    if (this.setupRun.running) return { ok: false, code: "install", message: "Transcription setup is already running." };
    // Read the pre-run state before any work: it is what lets the row tell a
    // real setup apart from a click that found everything already present.
    const alreadySetUp = this.runtime.isInstalled() && this.runtime.modelPresent(this.settings().whisperModel);
    this.setupRun = { running: true, message: "Checking the transcription environment…" };
    const report = (progress: TranscriptionSetupProgress) => {
      this.setupRun = { running: true, message: progress.message };
      onProgress?.(progress);
    };
    try {
      const installed = await this.runtime.ensureInstalled((progress) => report({ phase: "env", message: progress.message }));
      if (!installed.ok) return { ok: false, code: installed.code, message: installed.message };
      const model = this.settings().whisperModel;
      // The only network path in the feature, and only when the weights are
      // genuinely absent. The job path never reaches it.
      if (!this.runtime.modelPresent(model)) {
        report({ phase: "model", message: `Downloading the ${model} transcription model…` });
        const fetched = await this.fetchModel({
          python: installed.python,
          model,
          downloadRoot: this.runtime.rootDir(),
          token: readHfToken(this.configDir),
          onProgress: (message) => report({ phase: "model", message }),
        });
        if (!fetched.ok) return { ok: false, code: "model", message: fetched.message };
        if (!this.runtime.modelPresent(model)) {
          return {
            ok: false,
            code: "model",
            message: "The transcription model did not finish downloading. Check the connection and free space, then try again.",
          };
        }
      }
      report({ phase: "done", message: "Transcription is ready." });
      return { ok: true, alreadySetUp };
    } finally {
      this.setupRun = { running: false, message: "" };
    }
  }

  /** The video files in the remembered source folder, newest first. */
  listSources(): HighlightsSourceListing {
    return listSourceFiles(this.settings().sourceFolder);
  }

  /**
   * The compilation availability of every source the MCP `highlights_sources_read`
   * lists (#753 MS-8, design §4.4): a file by whether its recording is on disk,
   * a session by the same media vocabulary a pool entry uses. An agent can
   * plan from these facts instead of discovering a missing source at assembly.
   * Paths stay here; the MCP surface maps them back to source ids.
   */
  compilationAvailability(): {
    files: { path: string; availability: PoolAvailability; reason?: string }[];
    sessions: { sessionId: string; availability: PoolAvailability; reason?: string }[];
  } {
    const files = this.listSources().files.map((file) => (
      fs.existsSync(file.path)
        ? { path: file.path, availability: "ready" as const }
        : { path: file.path, availability: "unavailable" as const, reason: "The recording is missing." }
    ));
    const sessions = this.sessions.list().map((row) => {
      const binding = row.binding;
      if (binding.kind !== "bound") {
        const reason = binding.kind === "vod-missing"
          ? binding.reason
          : binding.kind === "ambiguous"
            ? "Several VODs match this session."
            : "This session has no VOD binding yet.";
        return { sessionId: row.sessionId, availability: "unavailable" as const, reason };
      }
      if (row.runId) {
        const manifest = this.store.read(row.runId);
        const runSource = manifest?.sources.find((item) => item.source.kind === "twitch-vod" && item.source.vodId === binding.vodId);
        if (manifest && runSource) {
          const sourceDir = sourceArtifactDir(this.store.dirOf(row.runId), manifest.sources, runSource.key);
          const map = readSegmentMap(sourceDir);
          const fetched = Object.values(map.segments).some((record) => (
            record.state === "ready" && typeof record.localFile === "string" && fs.existsSync(record.localFile)
          ));
          return fetched
            ? { sessionId: row.sessionId, availability: "ready" as const }
            : { sessionId: row.sessionId, availability: "awaiting-media" as const };
        }
      }
      return { sessionId: row.sessionId, availability: "re-derivable" as const };
    });
    return { files, sessions };
  }

  /**
   * Probe the lengths of selected recordings for the picker footer's footage
   * estimate (#753 MS-6). A missing or unreadable file is 0 seconds, and each
   * probe is budgeted so a hung file never stalls the picker.
   */
  async sourceDurations(paths: unknown): Promise<Record<string, number>> {
    const list = Array.isArray(paths) ? paths.filter((value): value is string => typeof value === "string" && value !== "") : [];
    const durations: Record<string, number> = {};
    await Promise.all(list.map(async (sourcePath) => {
      durations[sourcePath] = await this.probeDurationBudgeted(sourcePath);
    }));
    return durations;
  }

  /** One budgeted probe, 8 seconds, resolving 0 on any failure or timeout. */
  private async probeDurationBudgeted(sourcePath: string): Promise<number> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const probe = this.media.probe(sourcePath).then((result) => (result.ok && result.info.durationMs > 0 ? result.info.durationMs / 1000 : 0)).catch(() => 0);
      const timeout = new Promise<number>((resolve) => {
        timer = setTimeout(() => resolve(0), 8_000);
      });
      return await Promise.race([probe, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** A finished run's candidates, with transcript excerpts and cached midpoint frames. */
  candidates(runId: string): Promise<HighlightsCandidatesView> {
    const manifest = this.store.read(runId);
    if (!manifest) return Promise.reject(new Error("That run could not be found."));
    return readCandidates({
      runId,
      runDir: this.store.dirOf(runId),
      sources: manifest.sources,
      manifest,
      media: this.media,
    });
  }

  /** Read the picks the desk saved for this run. A missing or broken file is an empty selection. */
  readSelection(runId: string): HighlightsSelection {
    this.requireRun(runId);
    return readSelection(this.store.dirOf(runId));
  }

  /**
   * Save the ordered picks by hand. This is the app's manual-edit door: the
   * window's own pick edits and the `highlights_selection_save` tool both land
   * here, and nothing else does. The edit is the person's own (an assistant
   * makes it only as the call the person confirmed), so it is not a proposal,
   * it is gated by neither brain nor park, and it is not judged by the
   * proposal validators: a person may pick any range that can be cut. The one
   * count rule it shares with the proposal doors is the pick cap (#807).
   *
   * What it owes the artifact is honesty about authorship (#539). A landed
   * selection proposal records the picks its author proposed, and the page,
   * the proposal read, and the audit all name that author. So when the saved
   * picks are not the proposal's picks, the selection half is withdrawn in
   * the same save: the model or the agent is no longer named as the author of
   * picks they did not choose, and the agent can no longer revise them. A
   * save that keeps the proposal's picks, in their order, leaves the
   * proposal untouched. The titling half is not the picks' author and is kept.
   */
  saveSelection(runId: string, picks: unknown): Promise<HighlightsSelection> {
    this.requireRun(runId);
    const dir = this.store.dirOf(runId);
    // Post-approval gate (#443 CP-4): once the cut is approved (or rendered,
    // or published), the picks are frozen — a change after approval would
    // invalidate the approval the render was built from. The same gate serves
    // both source kinds, and both transports route through it (the desk's
    // manual-edit door and the MCP selection tool).
    const state = readReview(dir).state;
    if (state === "approved" || state === "rendered" || state === "published") {
      throw new Error(`This cut is ${state}, so the picks can no longer be changed.`);
    }
    const next = parsePicks(picks);
    const manifest = this.store.read(runId);
    // The same pick cap the proposal doors apply (#807): a compilation with a
    // soft target may hold its whole candidate list, every other run keeps the
    // single-reel cap. This is the floor both the manual save and the MCP
    // direct-save door stand on.
    const cap = proposalPickCap(
      manifest?.sources.length ?? 1,
      this.effectiveTargetMinutes(readReview(dir)),
      readCandidateList(dir).length,
    );
    if (next.length > cap) throw new Error(`A proposal keeps at most ${cap} picks.`);
    // Boundary validation (§5.1): a pick whose normalized source key is not one
    // of the run's source keys is a refused save, with a named reason, before
    // anything is written.
    if (manifest) {
      const knownKeys = new Set(manifest.sources.map((runSource) => runSource.key));
      if (next.some((pick) => !knownKeys.has(normalizeSourceKey(pick.sourceKey)))) {
        throw new Error("One of the picks names a source that is not part of this run, so the selection was not saved.");
      }
    }
    const save = (): Promise<HighlightsSelection> => writeSelection(dir, next);
    // The author's claim is withdrawn before the new picks land, so a stop
    // between the two writes leaves a run with no claimed author, never one
    // that still stamps the old author on picks they did not choose. The
    // read, the decision, and the withdrawal are one turn in the proposal's
    // lane, so a proposal revision that lands after the read is not cleared
    // by this save.
    return savePicksWithProposalWithdrawal(dir, next, save);
  }

  /** The usable Ask connections. Summaries only: no key, no endpoint. */
  listConnections(): HighlightsConnectionSummary[] {
    return this.connections.list();
  }

  /**
   * The model IDs a connection's provider offers, for the Model field's
   * suggestions (#456). The connection is resolved the way every model call
   * resolves it, so an empty id follows the shared default. No connection, no
   * saved key, or a provider that does not answer is an empty list, never an
   * error. A connection's list is read once a session; an empty one is not
   * kept, so the next ask tries the provider again. The key and the endpoint
   * stay here: the caller gets model ID strings.
   */
  listModels(connectionId: string): Promise<string[]> {
    const connection = this.connections.resolve(connectionId);
    if (!connection || !connection.apiKey.trim()) return Promise.resolve([]);
    let list = this.modelLists.get(connection.id);
    if (!list) {
      list = fetchModelList({
        chatCompletionsUrl: connection.endpoint,
        apiKey: connection.apiKey,
        fetchImpl: this.fetchImpl,
      }).then((ids) => {
        if (ids.length === 0) this.modelLists.delete(connection.id);
        return ids;
      });
      this.modelLists.set(connection.id, list);
    }
    return list;
  }

  /**
   * The connection label and model one feature's model call would use. null
   * when no connection resolves. The key and endpoint stay here; the caller
   * gets only the two names a confirm sentence may show.
   */
  describeModel(feature: "selection" | "titling"): { connectionLabel: string; model: string } | null {
    const link = feature === "selection" ? this.settings().selectionModel : this.settings().titlingModel;
    const connection = this.connections.resolve(link.connectionId);
    if (!connection) return null;
    return { connectionLabel: connection.label, model: this.modelName(link, connection) };
  }

  /** The persisted shortlist without frames or transcript, for id resolution. */
  candidateList(runId: string): ShortlistCandidate[] {
    this.requireRun(runId);
    return readCandidateList(this.store.dirOf(runId));
  }

  /**
   * The run's transcript in bounded pages (#938), for an external agent that
   * picks clips straight from it. The segments are the run's own transcript
   * (a VOD's clip transcript where one exists), in source order for a
   * compilation, each carrying its source's key and display name on a
   * multi-stream run. A page is clamped to the run's own page count; a run
   * with no transcript answers one empty page. No path crosses.
   */
  transcriptPage(runId: string, page = 1): HighlightsTranscriptPage {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const dir = this.store.dirOf(runId);
    const multi = manifest.sources.length > 1;
    const segments: HighlightsTranscriptSegment[] = [];
    for (const runSource of manifest.sources) {
      const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
      const clipTranscript = path.join(sourceDir, "clip-transcript.json");
      const transcript = runSource.source.kind === "twitch-vod" && fs.existsSync(clipTranscript)
        ? readTranscriptSegments(clipTranscript)
        : readTranscriptSegments(path.join(sourceDir, "transcript.json"));
      for (const segment of transcript) {
        segments.push({
          ...(multi ? { sourceKey: runSource.key, sourceName: sourceDisplayName(runSource.source) } : {}),
          startSec: segment.start,
          endSec: segment.end,
          text: segment.text.slice(0, HIGHLIGHTS_TRANSCRIPT_SEGMENT_MAX),
        });
      }
    }
    const pageCount = Math.max(1, Math.ceil(segments.length / HIGHLIGHTS_TRANSCRIPT_PAGE_SEGMENTS));
    const bounded = Math.min(Math.max(1, Math.trunc(Number.isFinite(page) ? page : 1)), pageCount);
    const start = (bounded - 1) * HIGHLIGHTS_TRANSCRIPT_PAGE_SEGMENTS;
    return {
      runId,
      page: bounded,
      pageCount,
      hasMore: bounded < pageCount,
      durationSec: this.spanDurationSec(dir, manifest),
      segments: segments.slice(start, start + HIGHLIGHTS_TRANSCRIPT_PAGE_SEGMENTS),
    };
  }

  /** The persisted model drafts for this run. A missing or broken file is an empty proposal. */
  readProposal(runId: string): HighlightsProposal {
    this.requireRun(runId);
    return readRunProposal(this.store.dirOf(runId));
  }

  /**
   * Run the selection step, with whatever brain the step is set to.
   *
   * #938: which picker runs is decided in one place, `pickingDecision`. With a
   * model connected (and no deliberate script fallback) the run is LLM-first:
   * the model reads the transcript itself and proposes spans. The heuristic
   * shortlist is not consulted, and a failure is surfaced loudly — never
   * quietly replaced by the script picker. The user may choose the script
   * picker afterwards through `runScriptPicker`.
   *
   * Script mode is today's door, unchanged: the model chooses from the run's
   * shortlist. A provider error, a timeout, an unreadable reply, or zero valid
   * picks leaves both selection.json and proposal.json exactly as they were.
   *
   * Agent (#539): call nothing and land nothing. The run parks for the agent,
   * which finds it in `highlights_pending` and submits its picks through
   * `submitProposal`, the other front door to the same validator and the same
   * landing.
   *
   * None: refuse with a plain reason. No model or agent is consulted, so the
   * ranked shortlist stays the whole of the step's judgment.
   */
  async proposeSelection(runId: string): Promise<ProposeSelectionOutcome> {
    this.requireRun(runId);
    const dir = this.store.dirOf(runId);
    // Post-approval gate (#793): once the cut is approved (or rendered, or
    // published), the selection is frozen. The model door must refuse at the
    // same states `saveSelection` refuses, before any brain branch or model
    // call, so a published run never spends a model call or overwrites its
    // picks. The MCP door is preflight-gated; this is the floor every door
    // stands on.
    const state = readReview(dir).state;
    if (state === "approved" || state === "rendered" || state === "published") {
      throw new Error(`This cut is ${state}, so the picks can no longer be changed.`);
    }
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const brain = this.brains().selection;
    if (brain === "agent") return this.park(runId, "selection");
    if (brain === "none") throw new Error(highlightsAgentRefusal("none-brain", "selection"));
    const decision = this.pickingDecision(manifest);
    this.log(pickingDecisionLine(decision));
    const target = this.modelTarget(this.settings().selectionModel, "Selection");
    if (decision.mode === "llm") {
      // No shortlist exists in this mode, by design. The model reads the
      // transcript and pulls spans straight out of it. Any failure propagates:
      // there is no candidate-door fallback here.
      const contentStart = this.contentStartForManifest(manifest);
      const picks = await this.transcriptProposal(runId, dir, manifest, target, contentStart);
      return this.landSelection(dir, { kind: "model", connectionLabel: target.connection.label, model: target.model }, picks);
    }
    const candidates = readCandidateList(dir);
    const sources = manifest.sources.length > 1 ? this.selectionPromptSources(manifest, dir) : [];
    const flat = sources.length > 0 ? sources.flatMap((source) => source.candidates) : candidates;
    if (flat.length === 0) throw new Error("This run has no shortlist to choose from.");
    // On a compilation the pick count follows the soft target, not the
    // single-reel cap (#753 MS-8, Q9). With no target the old cap stays.
    const targetMinutes = sources.length > 0 ? this.effectiveTargetMinutes(readReview(dir)) : 0;
    const maxPicks = sources.length > 0 && targetMinutes > 0 ? flat.length : MAX_PROPOSED_PICKS;
    const prompt = buildSelectionPrompt({
      candidates: flat,
      transcript: readTranscript(dir),
      sourceName: sourceNameOf(primarySourceOf(manifest)),
      aiPreferences: this.settings().aiPreferences,
      ...(sources.length > 0 ? { sources, targetMinutes } : {}),
    });
    const reply = await this.callModel(target.connection, target.model, prompt);
    const picks = sources.length > 0
      ? parseSelectionReply(reply, flat, SELECTION_PAD_SEC, { sources, maxPicks })
      : parseSelectionReply(reply, flat);
    if (picks.length === 0) {
      throw new Error("The model did not return a usable pick. The shortlist is unchanged.");
    }
    return this.landSelection(dir, { kind: "model", connectionLabel: target.connection.label, model: target.model }, picks);
  }

  /**
   * The LLM-first selection door (#938). A single-source run reads its whole
   * transcript as a timeline and asks the model for spans pulled straight from
   * it. Over the soft token budget, each half-hour act is summarised first.
   * Each of the first `SPAN_REFINEMENT_MAX` accepted spans is refined against
   * the word-level transcript, and a refused or failed refinement keeps the
   * span mechanically snapped to sentence boundaries.
   *
   * Every failure — no transcript, no recording length, a provider error, an
   * unreadable reply, zero usable spans — throws. This door never falls back to
   * the shortlist or the candidate prompt; the caller surfaces the failure and
   * the user may choose the script picker itself.
   */
  private async transcriptProposal(
    runId: string,
    dir: string,
    manifest: JobManifest,
    target: { connection: HighlightsConnection; model: string },
    contentStart: ContentStartRecord,
  ): Promise<ProposedPick[]> {
    const source = primarySourceOf(manifest);
    const clipTranscript = path.join(dir, "clip-transcript.json");
    const fullTranscript = source.kind === "twitch-vod" && fs.existsSync(clipTranscript)
      ? readTranscript(dir, "clip-transcript.json")
      : readTranscript(dir);
    if (fullTranscript.length === 0) {
      throw new Error("This run has no transcript for the model to read, so there are no picks yet.");
    }
    const durationSec = this.spanDurationSec(dir, manifest);
    if (!(durationSec > 0)) {
      throw new Error("This run has no recording length, so the model cannot place picks.");
    }
    const contentStartSec = contentStartAt(contentStart, durationSec);
    // #934: the model reads from content-start onward. The transcript artifact
    // stays whole; this is only the view handed to the model.
    const transcript = clipTranscriptAtContentStart(fullTranscript, contentStartSec);
    const input = this.timelineInput(dir, manifest, transcript, durationSec);
    const view = buildTimelineView(input, durationSec, contentStartSec);
    this.log(`transcript door: attempting spans for ${runId}, timeline ${view.estTokens} estimated tokens (${view.overBudget ? "over" : "under"} budget), content starts at ${contentStart.source} ${contentStartSec.toFixed(3)}s`);
    const sourceName = sourceNameOf(source);
    const aiPreferences = this.settings().aiPreferences;
    const tasteExamples = this.tasteExamples(runId, manifest);
    let prompt: SelectionPrompt;
    if (view.overBudget) {
      const acts = buildActSummaries(input, durationSec, contentStartSec);
      const summaries = [];
      for (const act of acts) {
        const summary = await this.callModel(target.connection, target.model, buildActSummaryPrompt({
          actText: act.text,
          actIndex: act.index,
          actCount: act.count,
          aiPreferences,
        }));
        summaries.push({
          index: act.index,
          count: act.count,
          startSec: act.startSec,
          endSec: act.endSec,
          summary,
          statsLine: act.statsLine,
        });
      }
      this.log(`transcript door: summarised ${acts.length} act(s) for ${runId}`);
      prompt = buildSpanPrompt({ sourceName, aiPreferences, tasteExamples, actSummaries: summaries });
    } else {
      prompt = buildSpanPrompt({ timelineText: view.text, sourceName, aiPreferences, tasteExamples });
    }
    const reply = await this.callModel(target.connection, target.model, prompt);
    const checked = parseSpanReply(reply, durationSec, MAX_PROPOSED_PICKS, contentStartSec);
    const proposed = checked.picks.length + checked.issues.length;
    this.log(`transcript door: ${proposed} span(s) proposed, ${checked.picks.length} accepted, ${checked.issues.length} refused for ${runId}`);
    if (checked.picks.length === 0) {
      throw new Error("The model did not return a usable pick. The run is unchanged.");
    }

    const words = transcript.flatMap((segment) => segment.words ?? []);
    const frameTimes = spanFrameTimes(dir);
    const selected: ProposedPick[] = [];
    let refinedCount = 0;
    for (let index = 0; index < checked.picks.length; index += 1) {
      const pick = checked.picks[index];
      if (!pick) continue;
      const original = { startSec: pick.startSec, endSec: pick.endSec };
      let range = original;
      if (index < SPAN_REFINEMENT_MAX && words.length > 0) {
        try {
          const refinementReply = await this.callModel(target.connection, target.model, buildRefinementPrompt({
            span: original,
            words,
            frameTimes,
            aiPreferences,
          }));
          const refined = parseRefinementReply(refinementReply, original, durationSec, contentStartSec);
          if (refined) {
            range = refined;
            refinedCount += 1;
          } else {
            range = snapSpanToSentences(original.startSec, original.endSec, transcript, durationSec);
            this.log("transcript door: a refinement was refused; keeping the span snapped to sentences");
          }
        } catch (err) {
          range = snapSpanToSentences(original.startSec, original.endSec, transcript, durationSec);
          this.log(`transcript door: a refinement failed (${err instanceof Error ? err.message : String(err)}); keeping the span snapped to sentences`);
        }
      } else {
        range = snapSpanToSentences(original.startSec, original.endSec, transcript, durationSec);
      }
      selected.push({ ...pick, startSec: range.startSec, endSec: range.endSec });
    }
    this.log(`transcript door: refined ${refinedCount} of ${selected.length} span(s) for ${runId}`);
    return selected;
  }

  /** The run's #934 boundary: the recorded one, or a fresh resolution for an older run. */
  private contentStartForManifest(manifest: JobManifest): ContentStartRecord {
    const record = manifest.contentStart
      ?? contentStartForSource(primarySourceOf(manifest), this.spanDurationSec(this.store.dirOf(manifest.runId), manifest), this.settings().leadInSkipSec ?? 0);
    this.log(contentStartLine(record));
    return record;
  }

  /** The LLM selection door's recording length: the probe or the manifest, then the shortlist's furthest end. */
  private spanDurationSec(dir: string, manifest: JobManifest): number {
    const source = primarySourceOf(manifest);
    const probed = source.kind === "twitch-vod" ? source.vodDurationSec : readProbeDurationSec(dir);
    if (probed > 0) return probed;
    let end = 0;
    for (const candidate of readCandidateList(dir)) {
      if (candidate.endSec > end) end = candidate.endSec;
    }
    return end;
  }

  /** The signal and transcript input `buildTimelineView` reads. A missing scan or signals file is empty, never an error. */
  private timelineInput(dir: string, manifest: JobManifest, transcript: readonly ShortlistSegment[], durationSec: number): ShortlistInput {
    const source = primarySourceOf(manifest);
    const sourceDir = sourceArtifactDir(dir, manifest.sources, manifest.sources[0]?.key ?? "s1");
    const scan = readScan(path.join(sourceDir, "scan.json"));
    let signals: ShortlistInput["signals"];
    if (source.kind === "twitch-vod") {
      const raw = this.sessions.readSignals(String(source.sessionStartedAtMs));
      if (raw && signalsOverlapRecording(raw, source.vodCreatedAtMs, durationSec)) {
        const mapped = mapSignalsToRecording(raw, source.vodCreatedAtMs);
        const bucketCount = Math.ceil(durationSec / (SIGNALS_BUCKET_MS / 1000));
        signals = {
          buckets: mapped.buckets.slice(0, bucketCount),
          events: mapped.events.filter((event) => event.atSec >= 0 && event.atSec <= durationSec),
        };
      }
    } else {
      signals = readSignals(source.path, sourceStartMsOf(source), durationSec * 1000);
    }
    return {
      loudness: scan?.peaks ?? [],
      silence: scan?.silence ?? [],
      scenes: scan?.scenes ?? [],
      transcript: [...transcript],
      ...(signals ? { signals } : {}),
    };
  }

  /**
   * Labelled examples from earlier runs of the same recording (#903B): the
   * candidates that overlap a kept pick, and the candidates never selected.
   * Newest runs first, at most three of each. Read-only; any failure yields no
   * examples. Passed only to the span prompt, never to the legacy prompt.
   */
  private tasteExamples(runId: string, manifest: JobManifest): string[] {
    try {
      const currentKey = tasteSourceKey(primarySourceOf(manifest));
      const kept: string[] = [];
      const cut: string[] = [];
      for (const run of this.store.listRuns().runs) {
        if (run.runId === runId || run.sourceCount !== 1) continue;
        const prior = this.store.read(run.runId);
        if (!prior || prior.sources.length !== 1) continue;
        if (tasteSourceKey(primarySourceOf(prior)) !== currentKey) continue;
        const priorDir = this.store.dirOf(run.runId);
        const candidates = readCandidateList(priorDir);
        if (candidates.length === 0) continue;
        const picks = readSelection(priorDir).picks;
        const clipTranscript = path.join(priorDir, "clip-transcript.json");
        const segments = prior.sources[0]?.source.kind === "twitch-vod" && fs.existsSync(clipTranscript)
          ? readTranscript(priorDir, "clip-transcript.json")
          : readTranscript(priorDir);
        for (const candidate of candidates) {
          if (kept.length >= 3) break;
          if (picks.some((pick) => rangesShareMoreThanHalf(pick.startSec, pick.endSec, candidate.startSec, candidate.endSec))) {
            kept.push(formatTasteExample("Kept", candidate, segments));
          }
        }
        for (const candidate of candidates) {
          if (cut.length >= 3) break;
          if (!picks.some((pick) => rangesShareMoreThanHalf(pick.startSec, pick.endSec, candidate.startSec, candidate.endSec))) {
            cut.push(formatTasteExample("Cut", candidate, segments));
          }
        }
        if (kept.length >= 3 && cut.length >= 3) break;
      }
      return [...kept, ...cut];
    } catch {
      return [];
    }
  }

  /**
   * A compilation's per-source prompt slices (#753 MS-8, Q9): the source's
   * label, its own persisted candidate list, and its own transcript. A
   * missing per-source list falls back to the merged root filtered by the
   * source's key, so a hand-built run still gets grouped candidates.
   */
  private selectionPromptSources(manifest: JobManifest, dir: string): SelectionPromptSource[] {
    const root = readCandidateList(dir);
    const sources: SelectionPromptSource[] = [];
    for (const runSource of manifest.sources) {
      const key = runSource.key;
      const canonical = canonicalSourceKey(key);
      const sourceDir = sourceArtifactDir(dir, manifest.sources, key);
      const perSourceFile = path.join(sourceDir, "candidates.json");
      const own = fs.existsSync(perSourceFile)
        ? readCandidateFile(perSourceFile)
        : root.filter((candidate) => normalizeSourceKey(candidate.sourceKey) === key);
      const candidates = own.map((candidate) => {
        const copy = { ...candidate };
        delete copy.sourceKey;
        if (canonical) copy.sourceKey = canonical;
        return copy;
      });
      if (candidates.length === 0) continue;
      const clipTranscript = path.join(sourceDir, "clip-transcript.json");
      const transcriptFile = runSource.source.kind === "twitch-vod" && fs.existsSync(clipTranscript)
        ? clipTranscript
        : path.join(sourceDir, "transcript.json");
      sources.push({
        key,
        label: sourceDisplayName(runSource.source),
        candidates,
        transcript: readTranscriptSegments(transcriptFile),
      });
    }
    return sources;
  }

  /** The most picks a proposal may land: a compilation with a target uses its whole candidate list. */
  private proposalPickCap(manifest: JobManifest | null, dir: string, candidateCount: number): number {
    return proposalPickCap(manifest?.sources.length ?? 1, this.effectiveTargetMinutes(readReview(dir)), candidateCount);
  }

  /**
   * Run the titling step, with whatever brain the step is set to. The three
   * brains behave as in `proposeSelection`: the model's draft is written to
   * proposal.json only after it validates, the agent's parks the run, and
   * none refuses.
   */
  async draftTitles(runId: string): Promise<DraftTitlesOutcome> {
    this.requireRun(runId);
    const dir = this.store.dirOf(runId);
    // Post-approval gate (#793): titles can no longer be drafted once the run
    // is approved, rendered, or published. Refused before any brain branch or
    // model call, so a frozen run spends nothing.
    const state = readReview(dir).state;
    if (state === "approved" || state === "rendered" || state === "published") {
      throw new Error(`Titles can no longer be drafted for a ${state} run.`);
    }
    const picks = readSelection(dir).picks;
    if (picks.length === 0) throw new Error("Pick the moments to cut before drafting titles.");
    const brain = this.brains().titling;
    if (brain === "agent") return this.park(runId, "titling");
    if (brain === "none") throw new Error(highlightsAgentRefusal("none-brain", "titling"));
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const target = this.modelTarget(this.settings().titlingModel, "Titling");
    const prompt = buildTitlingPrompt({
      sourceName: sourceNameOf(primarySourceOf(manifest)),
      picks,
      transcript: readTranscript(dir),
      aiPreferences: this.settings().aiPreferences,
    });
    const reply = await this.callModel(target.connection, target.model, prompt);
    const draft = parseTitlingReply(reply);
    if (!draft) throw new Error("The model did not return usable titles. The run is unchanged.");
    return this.landTitling(dir, { kind: "model", connectionLabel: target.connection.label, model: target.model }, draft);
  }

  /**
   * The agent front door (#539): submit the agent's work for a step the run
   * is parked waiting on. The content goes through the same validator and the
   * same landing as a model's reply, stamped with the agent as author, and
   * the park for that step clears.
   *
   * It refuses, before anything is written, when the run does not exist, the
   * review has left `draft`, the step's brain is not the agent, the run is
   * not parked for that step, or the shared validator refuses any part of
   * the content. The MCP server checks the same state before its dialog and
   * again at dispatch; this is the app's own gate, which no caller can skip.
   */
  async submitProposal(runId: string, step: HighlightsAgentStep, content: unknown, author: ProposalAuthor): Promise<ProposeSelectionResult | HighlightsProposal> {
    const dir = this.requireAgentStep(runId, step, "submit to");
    if (readAwaiting(dir).steps[step] === undefined) throw new Error(highlightsAgentRefusal("not-waiting", step));
    return this.landAgentStep(runId, dir, step, content, author);
  }

  /**
   * The agent front door, for work it has already landed: replace the
   * agent-authored content for a step. It refuses when the review has left
   * `draft`, the step's brain is no longer the agent (the step was
   * reassigned), or the step's landed proposal was not authored by an agent,
   * so the agent can never overwrite a model's work or a reassigned step.
   *
   * A revision needs no park, but it clears the step's park when there is
   * one, exactly as a submission does. The step can be run again after the
   * first submission landed, which parks the run a second time, and revised
   * content landing is the agent's answer to that wait: left parked, the run
   * would go on telling the agent it is waiting for work that has arrived.
   */
  async reviseProposal(runId: string, step: HighlightsAgentStep, content: unknown, author: ProposalAuthor): Promise<ProposeSelectionResult | HighlightsProposal> {
    const dir = this.requireAgentStep(runId, step, "revise");
    const landed = readRunProposal(dir);
    if (!isAgentProposal(step === "selection" ? landed.selection : landed.titling)) throw new Error(highlightsAgentRefusal("not-agent-authored", step));
    return this.landAgentStep(runId, dir, step, content, author);
  }

  /** What both agent entries require of the run and the step before any content is read. Answers the run's folder. */
  private requireAgentStep(runId: string, step: HighlightsAgentStep, verb: "submit to" | "revise"): string {
    this.requireRun(runId);
    const dir = this.store.dirOf(runId);
    if (readReview(dir).state !== "draft") throw new Error(highlightsAgentRefusal("review-started", step));
    if (this.brains()[step] !== "agent") throw new Error(highlightsAgentRefusal("not-agent-brain", step, verb));
    if (step === "titling" && readSelection(dir).picks.length === 0) throw new Error("Pick the moments to cut before drafting titles.");
    return dir;
  }

  /**
   * Shape the agent's content for the shared validator, run the validator,
   * and land what it accepted with the agent as author. A submission and a
   * revision both end here, and both then clear the step's park.
   */
  private async landAgentStep(
    runId: string,
    dir: string,
    step: HighlightsAgentStep,
    content: unknown,
    author: ProposalAuthor,
  ): Promise<ProposeSelectionResult | HighlightsProposal> {
    if (author.kind !== "agent") throw new Error("That proposal was not submitted by an agent.");
    const row = content && typeof content === "object" && !Array.isArray(content) ? (content as Record<string, unknown>) : {};
    let landed: ProposeSelectionResult | HighlightsProposal;
    if (step === "selection") {
      if (Array.isArray(row.spans)) {
        // #938: the LLM-first agent door. The agent read the transcript and
        // proposed spans. They go through the same span validator and the same
        // sentence snapping as an in-app model's reply; length outside 30–90s
        // is not a refusal and never forces a refinement.
        const manifest = this.store.read(runId);
        if (!manifest) throw new Error("That run could not be found.");
        if (manifest.sources.length > 1) {
          throw new Error("Spans are accepted for a single-stream run. Pick candidate ids for a compilation.");
        }
        const durationSec = this.spanDurationSec(dir, manifest);
        const contentStart = this.contentStartForManifest(manifest);
        const contentStartSec = contentStartAt(contentStart, durationSec);
        const checked = validateProposedSpans(agentSpanInputs(row.spans), durationSec, MAX_PROPOSED_PICKS, contentStartSec);
        const fault = checked.issues[0];
        if (fault) throw new Error(SPAN_FAULT_MESSAGE[fault.fault]);
        if (checked.picks.length === 0) throw new Error("Name the moments to pick, in order.");
        const source = primarySourceOf(manifest);
        const clipTranscript = path.join(dir, "clip-transcript.json");
        const transcript = clipTranscriptAtContentStart(source.kind === "twitch-vod" && fs.existsSync(clipTranscript)
          ? readTranscript(dir, "clip-transcript.json")
          : readTranscript(dir), contentStartSec);
        const snapped = checked.picks.map((pick) => ({
          ...pick,
          ...snapSpanToSentences(pick.startSec, pick.endSec, transcript, durationSec),
        }));
        landed = await this.landSelection(dir, author, snapped);
      } else {
        const ids = Array.isArray(row.candidateIds) ? row.candidateIds : [];
        const candidates = readCandidateList(dir);
        const maxPicks = this.proposalPickCap(this.store.read(runId), dir, candidates.length);
        const checked = validateSelectionPicks(this.agentPickInputs(runId, dir, ids), candidates, SELECTION_PAD_SEC, maxPicks);
        const issue = checked.issues[0];
        if (issue) throw new Error(PICK_FAULT_MESSAGE[issue.fault]);
        if (checked.picks.length === 0) throw new Error("Name the moments to pick, in order.");
        landed = await this.landSelection(dir, author, checked.picks);
      }
    } else {
      const draft = validateTitlingLines({
        titles: stringItems(row.titles),
        reelThumbnailLines: stringItems(row.reelThumbnailLines),
        vodThumbnailLines: stringItems(row.vodThumbnailLines),
      });
      if (!draft) throw new Error(NO_TITLE_MESSAGE);
      landed = await this.landTitling(dir, author, draft);
    }
    // The content lands first and the park clears second. A stop between the
    // two leaves a submission the person can review and an agent that can
    // simply be told the run still waits; the other order could lose a park
    // with nothing landed in its place. A step that was not parked is left
    // alone: nothing is written.
    await unparkStep(dir, step);
    return landed;
  }

  /**
   * The agent door's whole part in selection validation: each submitted
   * candidate id becomes one pick input at its candidate's own range, or an
   * input that names no candidate when the id resolves to none. It judges
   * nothing: `validateSelectionPicks`, the same function the model door
   * calls, decides what lands.
   */
  private agentPickInputs(runId: string, dir: string, ids: readonly unknown[]): SelectionPickInput[] {
    const candidates = readCandidateList(dir);
    return ids.map((id) => {
      const at = candidates.findIndex((candidate) => candidateIdFor(runId, candidate) === id);
      const candidate = at >= 0 ? candidates[at] : undefined;
      return { candidateIndex: at, startSec: candidate?.startSec ?? NaN, endSec: candidate?.endSec ?? NaN, reason: "" };
    });
  }

  /** Park one step of one run for the agent. Nothing is called and nothing lands. */
  private async park(runId: string, step: HighlightsAgentStep): Promise<HighlightsParked> {
    return { parked: await parkStep(this.store.dirOf(runId), step, this.now()) };
  }

  /**
   * The one landing for a selection proposal, for the model door and the
   * agent door alike: the picks become selection.json and the proposal's
   * selection half records them with their author.
   */
  private async landSelection(dir: string, author: ProposalAuthor, picks: readonly ProposedPick[]): Promise<ProposeSelectionResult> {
    const now = this.now();
    const selection = await writeSelection(dir, picks.map((pick) => ({ startSec: pick.startSec, endSec: pick.endSec, ...(pick.sourceKey ? { sourceKey: pick.sourceKey } : {}) })), now);
    const proposal = await writeSelectionProposal(
      dir,
      { ...proposalStamp(author), picks: picks.map((pick) => ({ ...pick })) },
      now,
    );
    return { selection, proposal };
  }

  /** The one landing for a titling draft, for either door: the proposal's titling half records the lines with their author. */
  private async landTitling(dir: string, author: ProposalAuthor, draft: TitlingLinesInput): Promise<HighlightsProposal> {
    return writeTitlingProposal(
      dir,
      { ...proposalStamp(author), titles: [...draft.titles], reelThumbnailLines: [...draft.reelThumbnailLines], vodThumbnailLines: [...draft.vodThumbnailLines] },
      this.now(),
    );
  }

  /** Resolve one feature's connection and model, or refuse with a plain reason before any network call. */
  private modelTarget(link: HighlightsModelLink, feature: string): { connection: HighlightsConnection; model: string } {
    const connection = this.connections.resolve(link.connectionId);
    if (!connection) {
      throw new Error("No model connection is set up yet. Add one under Voice → Ask, or keep using the shortlist without a model.");
    }
    if (!connection.apiKey.trim()) {
      throw new Error(`The Ask connection "${connection.label}" has no saved key. Add one under Voice → Ask.`);
    }
    const model = this.modelName(link, connection);
    if (!model) throw new Error(`Set a model name for ${feature} in the Highlights settings.`);
    return { connection, model };
  }

  /** The feature's own model, else the connection's own. Empty when neither names one. */
  private modelName(link: HighlightsModelLink, connection: HighlightsConnection): string {
    return link.model.trim() || connection.model.trim();
  }

  /** One POST through Ask's client. The reply text, or a plain reason. No key or endpoint in the message. */
  private async callModel(connection: HighlightsConnection, model: string, prompt: { system: string; user: string }): Promise<string> {
    const result = await this.fetchCompletion({
      url: connection.endpoint,
      apiKey: connection.apiKey,
      body: {
        model,
        messages: [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
        temperature: 0.4,
      },
      timeoutMs: HIGHLIGHTS_LLM_TIMEOUT_MS,
    });
    if (result.timedOut) throw new Error("The model did not answer in time. The run is waiting and nothing was changed.");
    if (result.status === null || result.status === 0) {
      throw new Error("The model could not be reached. Check the connection under Voice → Ask.");
    }
    if (result.status < 200 || result.status >= 300) {
      if (result.status === 401) throw new Error("The connection refused the saved key. Update it under Voice → Ask.");
      throw new Error(`The model connection returned an error (HTTP ${result.status}).`);
    }
    const text = completionText(result.json).trim();
    if (!text) throw new Error("The model returned an empty reply. The run is unchanged.");
    return text;
  }

  private requireRun(runId: string): void {
    if (!this.store.read(runId)) throw new Error("That run could not be found.");
  }

  private requirePicks(runId: string): void {
    this.requireRun(runId);
    if (readSelection(this.store.dirOf(runId)).picks.length === 0) throw new Error("Pick the moments to cut before reviewing.");
  }

  /**
   * Refuse to approve a twitch-vod run while any selected pick lacks ready
   * clip media, naming the picks. File runs are unaffected.
   */
  private assertClipsReady(runId: string): void {
    // A hosted run's media readiness is the server's uploaded state, not local
    // clip tiles. This gate is a twitch-vod gate; a hosted file run has neither.
    if (this.isHostedActive(runId)) return;
    const manifest = this.store.read(runId);
    if (!manifest || !manifest.sources.some((runSource) => runSource.source.kind === "twitch-vod")) return;
    const states = this.clipMediaState(manifest);
    const notReady = states.filter((pick) => !pick.ready);
    if (notReady.length === 0) return;
    throw new Error(clipReadinessRefusal(notReady, (key) => {
      const runSource = sourceForKey(manifest.sources, normalizeSourceKey(key));
      return runSource ? sourceDisplayName(runSource.source) : undefined;
    }));
  }

  /** Compute the per-pick clip-media state (readiness + muted) across every vod source. */
  private clipMediaState(manifest: JobManifest): ClipPickState[] {
    const dir = this.store.dirOf(manifest.runId);
    const selection = readSelection(dir);
    const states: ClipPickState[] = [];
    for (const runSource of manifest.sources) {
      if (runSource.source.kind !== "twitch-vod") continue;
      const source = runSource.source;
      const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
      const sourcePicks = selection.picks.filter((pick) => normalizeSourceKey(pick.sourceKey) === runSource.key);
      states.push(...clipPickStates(sourcePicks, source.vodDurationSec, source.mutedSegments, readSegmentMap(sourceDir)));
    }
    return states;
  }

  /** Persist the per-pick clip-media state into `review.json` for any run with a vod source. */
  private async persistClipMedia(runId: string): Promise<void> {
    const manifest = this.store.read(runId);
    if (!manifest || !manifest.sources.some((runSource) => runSource.source.kind === "twitch-vod")) return;
    const dir = this.store.dirOf(runId);
    await updateReview(dir, (current) => ({ ...current, clips: { picks: this.clipMediaState(manifest) } }));
    // The clips phase is the completion point for awaiting pool entries: once
    // the run's clip media is persisted, retry the tile copy for its entries.
    await this.completePoolMedia(runId);
  }

  /**
   * Retry the tile copy for a run's awaiting pool entries, once its clips phase
   * has completed. Each entry with `origin.runId === runId` and no `tiles` is
   * re-derived from the source's current segment map; on success it gains its
   * `tiles` in one index write for the batch. Failures stay awaiting and are
   * logged, never thrown into the review flow. Public so the completion hook
   * (`persistClipMedia`) and the tests reach it directly.
   */
  async completePoolMedia(runId: string): Promise<void> {
    const manifest = this.store.read(runId);
    if (!manifest) return;
    const awaiting = this.pool.entriesForRun(runId).filter((entry) => entry.tiles === undefined || entry.tiles.length === 0);
    if (awaiting.length === 0) return;
    const vodMedia = this.vodMediaByKey(runId, manifest);
    const completed: { poolId: string; tiles: NonNullable<PoolEntry["tiles"]> }[] = [];
    for (const entry of awaiting) {
      if (entry.origin.source.kind !== "twitch-vod") continue;
      const key = this.sourceKeyForEntry(manifest, entry.origin.source);
      const media = vodMedia.get(key);
      if (!media) continue;
      const pickIndex = media.picks.findIndex((p) => p.startSec === entry.origin.startSec && p.endSec === entry.origin.endSec);
      if (pickIndex < 0) continue;
      const plan = media.plans[pickIndex];
      if (!plan || !plan.ready) continue;
      const built = this.buildVodTiles(media, plan);
      try {
        await this.pool.copyTileFiles(entry.poolId, built.files);
        completed.push({ poolId: entry.poolId, tiles: built.tiles });
      } catch (err) {
        this.log(`could not complete pool entry media for ${entry.poolId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (completed.length > 0) {
      // The completion hook is a fire-and-forget internal path: a failed
      // pool-index write leaves the newly copied tiles as harmless orphans and
      // the entries still awaiting (their media will retry next time), so
      // swallowing the error here — with a log — is safe and must never fail
      // the review flow (#790).
      try {
        await this.pool.updateEntryTiles(completed);
      } catch (err) {
        this.log(`could not record completed pool media: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** The per-source clip-media geometry for a run's current selection, keyed by source key. */
  private vodMediaByKey(runId: string, manifest: JobManifest): Map<string, { tiles: ClipTile[]; plans: PickMediaPlan[]; map: SegmentMap; picks: HighlightPick[] }> {
    const dir = this.store.dirOf(runId);
    const selection = readSelection(dir);
    const result = new Map<string, { tiles: ClipTile[]; plans: PickMediaPlan[]; map: SegmentMap; picks: HighlightPick[] }>();
    for (const runSource of manifest.sources) {
      if (runSource.source.kind !== "twitch-vod") continue;
      const source = runSource.source;
      const sourcePicks = selection.picks.filter((pick) => normalizeSourceKey(pick.sourceKey) === runSource.key);
      const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
      const map = readSegmentMap(sourceDir);
      result.set(runSource.key, {
        tiles: planTiles(sourcePicks, source.vodDurationSec, "", ""),
        plans: planPickMedia(sourcePicks, source.vodDurationSec, map),
        map,
        picks: sourcePicks,
      });
    }
    return result;
  }

  /** Build one ready pick's tiles manifest and the (source → pool) copy list. */
  private buildVodTiles(media: { tiles: ClipTile[]; map: SegmentMap }, plan: PickMediaPlan): { tiles: NonNullable<PoolEntry["tiles"]>; files: { from: string; to: string }[] } {
    const tiles: NonNullable<PoolEntry["tiles"]> = [];
    const files: { from: string; to: string }[] = [];
    for (const range of plan.ranges) {
      if (!range.file) continue;
      const tile = media.tiles.find((item) => item.id === range.segmentId);
      const record = media.map.segments[range.segmentId];
      const poolFile = path.basename(range.file);
      const durationSec = record?.durationSec ?? tile?.durationSec ?? 0;
      tiles.push({
        poolFile,
        clipId: record?.clipId ?? "",
        coverageStartSec: tile?.startSec ?? 0,
        coverageEndSec: tile?.endSec ?? 0,
        clipStartSec: (tile?.vodOffsetSec ?? 0) - durationSec,
        durationSec,
      });
      files.push({ from: range.file, to: poolFile });
    }
    return { tiles, files };
  }

  /** The clip ids an unready pick can still re-fetch from, from its covering tiles. */
  private buildClipRefs(media: { map: SegmentMap }, coveringTiles: ClipTile[]): { clipId: string; vodOffsetSec: number; durationSec: number }[] {
    const refs: { clipId: string; vodOffsetSec: number; durationSec: number }[] = [];
    for (const tile of coveringTiles) {
      const record = media.map.segments[tile.id];
      if (!record?.clipId) continue;
      refs.push({ clipId: record.clipId, vodOffsetSec: tile.vodOffsetSec, durationSec: record.durationSec ?? tile.durationSec });
    }
    return refs;
  }

  /** The proposal's one-line reason for a pick, when the (source key, range) matches. */
  private pickReason(proposal: HighlightsProposal, pick: HighlightPick): string | undefined {
    const key = normalizeSourceKey(pick.sourceKey);
    return proposal.selection?.picks.find((p) => normalizeSourceKey(p.sourceKey) === key && p.startSec === pick.startSec && p.endSec === pick.endSec)?.reason;
  }

  /** The manifest source key whose descriptor matches an entry's snapshot source. */
  private sourceKeyForEntry(manifest: JobManifest, source: JobSource): string {
    for (const runSource of manifest.sources) {
      if (sameSourceIdentity(runSource.source, source)) return runSource.key;
    }
    return "s1";
  }

  /**
   * Whether a pending compilation — an existing run that has not finished
   * rendering — references this entry's copied media, which removing the entry
   * would break (#787). Cheap and read-only: it reads each run's manifest and
   * segment map without mutating anything. A run whose review state is
   * `rendered` or `published` no longer blocks (its reel exists). A run
   * directory that cannot be read does not block either: it cannot be
   * rendered, so it has no live reference to act on — `listRuns` skips
   * unreadable manifests, and those are simply not visited here.
   */
  private pendingCompilationBlockReason(poolId: string): string | null {
    const mediaDir = path.join(this.pool.mediaRoot, poolId);
    for (const view of this.store.listRuns().runs) {
      const manifest = this.store.read(view.runId);
      if (!manifest) continue;
      const review = readReview(this.store.dirOf(view.runId));
      if (review.state === "rendered" || review.state === "published") continue;
      const dir = this.store.dirOf(view.runId);
      for (const runSource of manifest.sources) {
        // An assembled run's file source may point at this entry's copied
        // file (`pool/media/<poolId>/self-contained.mp4`).
        if (runSource.source.kind === "file" && isPathWithin(runSource.source.path, mediaDir)) {
          return "A compilation is still using this saved moment, so it cannot be removed. Finish or discard that compilation first.";
        }
        // An assembled run's seeded segment records may name this entry's
        // copied tiles as their `localFile`.
        const map = readSegmentMap(sourceArtifactDir(dir, manifest.sources, runSource.key));
        for (const record of Object.values(map.segments)) {
          if (record.localFile && isPathWithin(record.localFile, mediaDir)) {
            return "A compilation is still using this saved moment, so it cannot be removed. Finish or discard that compilation first.";
          }
        }
      }
    }
    return null;
  }

  /** The pool copy path for a self-contained file entry, or null when it has none (or it is missing). */
  private selfContainedCopyPath(entry: PoolEntry): string | null {
    if (entry.origin.source.kind !== "file" || !entry.mediaFile) return null;
    const copied = path.join(this.pool.mediaRoot, entry.poolId, entry.mediaFile);
    return fs.existsSync(copied) ? copied : null;
  }

  /** One entry's live availability, computed at read time (design §4.4). */
  private entryState(entry: PoolEntry): { entry: PoolEntry; availability: PoolAvailability; reason?: string } {
    const source = entry.origin.source;
    if (source.kind === "file") {
      // A self-contained entry carries its own copied media; its availability
      // outlives the recording (#753 MS-6, design §4.2).
      if (entry.mediaFile) {
        const copied = path.join(this.pool.mediaRoot, entry.poolId, entry.mediaFile);
        if (fs.existsSync(copied)) return { entry, availability: "ready-copied" };
        if (fs.existsSync(source.path)) return { entry, availability: "ready" };
        return { entry, availability: "unavailable", reason: "The copied moment and the recording are both missing." };
      }
      if (fs.existsSync(source.path)) return { entry, availability: "ready" };
      return { entry, availability: "unavailable", reason: "The recording is missing." };
    }
    if (entry.tiles !== undefined && entry.tiles.length > 0) {
      const mediaDir = path.join(this.pool.mediaRoot, entry.poolId);
      const missing = entry.tiles.some((tile) => !fs.existsSync(path.join(mediaDir, tile.poolFile)));
      if (!missing) return { entry, availability: "ready-copied" };
      const canReFetch = entry.tiles.some((tile) => tile.clipId) || (entry.origin.clipRefs ?? []).some((ref) => ref.clipId);
      if (canReFetch) return { entry, availability: "re-derivable" };
      return { entry, availability: "unavailable", reason: "The copied clip media is missing and cannot be re-fetched." };
    }
    // No tiles: a vod entry whose media has not been copied yet.
    const runExists = this.store.read(entry.origin.runId) !== null;
    if (runExists) {
      if (this.vodEntryMediaReady(entry)) return { entry, availability: "ready" };
      return { entry, availability: "awaiting-media" };
    }
    const canReFetch = (entry.origin.clipRefs ?? []).some((ref) => ref.clipId)
      || this.sessions.readSignals(String(source.sessionStartedAtMs)) !== null;
    if (canReFetch) return { entry, availability: "re-derivable" };
    return { entry, availability: "unavailable", reason: "The clip media can no longer be re-fetched." };
  }

  /** Whether a vod entry's pick has fully-ready media in its origin run's current segment map. */
  private vodEntryMediaReady(entry: PoolEntry): boolean {
    const manifest = this.store.read(entry.origin.runId);
    if (!manifest) return false;
    const key = this.sourceKeyForEntry(manifest, entry.origin.source);
    const runSource = sourceForKey(manifest.sources, key);
    if (!runSource || runSource.source.kind !== "twitch-vod") return false;
    const dir = this.store.dirOf(manifest.runId);
    const sourceDir = sourceArtifactDir(dir, manifest.sources, key);
    const map = readSegmentMap(sourceDir);
    const sourcePicks = readSelection(dir).picks.filter((pick) => normalizeSourceKey(pick.sourceKey) === key);
    const plans = planPickMedia(sourcePicks, runSource.source.vodDurationSec, map);
    const index = sourcePicks.findIndex((pick) => pick.startSec === entry.origin.startSec && pick.endSec === entry.origin.endSec);
    return index >= 0 && plans[index]?.ready === true;
  }

  /** A run's own media availability, in the same vocabulary as a pool entry. */
  private runAvailability(manifest: JobManifest): { availability: PoolAvailability; reason?: string } {
    let hasReDerivable = false;
    for (const runSource of manifest.sources) {
      const source = runSource.source;
      if (source.kind === "file") {
        if (!fs.existsSync(source.path)) return { availability: "unavailable", reason: "The recording is missing." };
        continue;
      }
      const sourceDir = sourceArtifactDir(this.store.dirOf(manifest.runId), manifest.sources, runSource.key);
      const map = readSegmentMap(sourceDir);
      const fetched = Object.values(map.segments).some((record) => record.state === "ready" && record.clipId && record.localFile && fs.existsSync(record.localFile));
      if (!fetched) hasReDerivable = true;
    }
    return hasReDerivable ? { availability: "re-derivable" } : { availability: "ready" };
  }

  /** The review screen's view: state, previews, outputs, and thumbnail options. */
  getReview(runId: string): HighlightsReviewView {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const dir = this.store.dirOf(runId);
    return this.reviewView(runId, dir, manifest.steps.review.detail, manifest.steps.render.detail);
  }

  /**
   * Move `draft → in-review` and render each pick to a playable preview. The
   * transition is guarded in one place; a run already in review, approved, or
   * rendered refuses. For a twitch-vod run the clips phase runs first, before
   * previews; a token-user refusal happens before any clip is created.
   */
  async startReview(runId: string, lines?: { reelTitleLine?: unknown; vodTitle?: unknown; vodTitleLine?: unknown }): Promise<HighlightsReviewView> {
    this.requirePicks(runId);
    const dir = this.store.dirOf(runId);
    const manifest0 = this.store.read(runId);
    if (manifest0) {
      // Precondition, before any clip is created: the signed-in account must be
      // this channel for every vod source. A refusal here leaves the run in
      // `draft`.
      for (const runSource of manifest0.sources) {
        if (runSource.source.kind === "twitch-vod") {
          await resolveClipEditor(this.clips, runSource.source.broadcasterId);
        }
      }
    }
    const review = readReview(dir);
    const state = transitionReview(review.state, "start");
    const reelTitleLine = typeof lines?.reelTitleLine === "string" ? lines.reelTitleLine : review.reelTitleLine;
    const vodTitle = typeof lines?.vodTitle === "string" ? lines.vodTitle : review.vodTitle;
    const vodTitleLine = typeof lines?.vodTitleLine === "string" ? lines.vodTitleLine : review.vodTitleLine;
    await updateReview(dir, (current) => ({ ...current, state, reelTitleLine, vodTitle, vodTitleLine }));
    const manifest = await this.runner.startReview(runId);
    await this.persistClipMedia(runId);
    return this.reviewView(runId, dir, manifest.steps.review.detail, manifest.steps.render.detail);
  }

  /**
   * Approve the cut (`in-review → approved`) and run the final render. The
   * render only proceeds from `approved`, so a second approve or a double
   * click refuses rather than rendering twice. For a twitch-vod run the approve
   * refuses while any selected pick lacks ready clip media.
   */
  async approve(runId: string): Promise<HighlightsReviewView> {
    this.requirePicks(runId);
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    this.assertClipsReady(runId);
    // A hosted run's picks must be fully inside the uploaded material before
    // the review leaves `in-review`, so a refusal never strands an approved run.
    if (this.isHostedActive(runId) && this.hostedValidatePicks) this.hostedValidatePicks(runId);
    const approved = transitionReview(review.state, "approve");
    await updateReview(dir, (current) => ({ ...current, state: approved }));
    return this.renderFinal(runId);
  }

  /**
   * Run the final render (`approved → rendered`). The transition to `rendered`
   * happens only on success; a failed render leaves the run in `approved` so
   * it can be retried. A twitch-vod run re-ensures its clips before rendering.
   */
  async renderFinal(runId: string): Promise<HighlightsReviewView> {
    this.requirePicks(runId);
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    const next = transitionReview(review.state, "render");
    // Hosted runs replace the local runner with the orchestrator's render door.
    // The review stays `approved` here; the drive lands `rendered` only after
    // the reel is assembled on disk locally.
    if (this.isHostedActive(runId) && this.hostedRender) {
      const hostedManifest = await this.hostedRender(runId);
      return this.reviewView(runId, dir, hostedManifest.steps.review.detail, hostedManifest.steps.render.detail);
    }
    const manifest = await this.runner.renderFinal(runId);
    if (manifest.steps.render.status === "done") {
      await updateReview(dir, (current) => ({ ...current, state: next }));
    }
    return this.reviewView(runId, dir, manifest.steps.review.detail, manifest.steps.render.detail);
  }

  /** Reject the cut, returning the run to `draft` so picking can start over. */
  async reject(runId: string): Promise<HighlightsReviewView> {
    this.requireRun(runId);
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    const state = transitionReview(review.state, "reject");
    await updateReview(dir, (current) => ({ ...current, state }));
    return this.reviewView(runId, dir);
  }

  /**
   * Copy a rendered run's bundle into the saved export folder (#451). The
   * bundle holds the reel, the thumbnail options that exist, and the title
   * options as plain text, all under one run-derived basename. Export is
   * available only once the review state is `rendered` (the state the app
   * calls finished, after the final reel has landed) or `published`; a
   * publish-first run still exports, which starts its #444 retention clock.
   * `approved` has no reel yet. An unset destination or a missing folder
   * refuses with a plain reason instead of doing nothing.
   *
   * Every artifact is copied, never moved: the run folder is only read. A
   * failed copy removes its staging folder, so no half bundle lands and no
   * existing bundle is overwritten.
   */
  async exportRun(runId: string): Promise<HighlightsExportResult> {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    if (review.state !== "rendered" && review.state !== "published") throw new Error("Render the reel before exporting it.");
    if (!fs.existsSync(path.join(dir, HIGHLIGHTS_EXPORT_REEL))) {
      throw new Error("The rendered reel is missing from this run, so there is nothing to export.");
    }
    const destination = this.settings().exportFolder.trim();
    if (!destination) throw new Error("Choose an export folder in the Highlights settings before exporting.");
    let stat: fs.Stats;
    try {
      stat = fs.statSync(destination);
    } catch {
      throw new Error("The export folder is not there any more. Choose it again in the Highlights settings.");
    }
    if (!stat.isDirectory()) throw new Error("That export path is not a folder. Choose it again in the Highlights settings.");
    let result: HighlightsExportResult;
    try {
      // A retry after a post-copy failure completes the bundle the earlier
      // attempt copied but could not record on the run (#858), instead of
      // minting a suffixed duplicate beside it. A recorded export is never
      // reused: a deliberate re-export still takes the next suffix.
      const unrecorded = review.exportBundle === undefined && review.exportedAt === undefined
        ? findRunBundle(destination, manifest.runId)
        : null;
      result = unrecorded
        ? { bundleName: unrecorded, folder: path.join(destination, unrecorded) }
        : await copyRunBundle({ runDir: dir, destination, manifest, review, proposal: readRunProposal(dir) });
    } catch (error) {
      if (error instanceof Error && error.message.includes("already taken")) throw error;
      throw new Error("The export could not be written to that folder. Nothing in the run was changed.");
    }
    try {
      // The export record is the durable "this run was exported" stamp the
      // auto-delete sweep keys off. It lands only after the bundle landed, so
      // a failed export writes nothing — and it lands through the serialized
      // read-modify-write lane (#775), so a publish that landed during the copy
      // is never overwritten by the stale snapshot read at the top.
      await updateReview(dir, (current) => ({
        ...current,
        exportedAt: this.now(),
        firstExportedAt: current.firstExportedAt ?? current.exportedAt ?? this.now(),
        exportBundle: result.bundleName,
      }));
      // Retention 0 and the intermediates toggle both fire immediately.
      await this.sweepCleanup();
    } catch {
      // The bundle is already in the export folder, so the message must not
      // claim the run is untouched (#858).
      throw new Error(`The export bundle "${result.bundleName}" was copied to the export folder, but this run could not be marked exported. Export again to finish recording it.`);
    }
    return result;
  }

  /**
   * Publish the rendered reel to YouTube through the user's own connection
   * (#433, Batch 1). Mirrors `exportRun`: a service action, not a runner step.
   *
   * The publish transition is guarded FIRST, before any network work, so a run
   * that is not `rendered` refuses. The upload is resumable: a persisted
   * session in `<runDir>/upload.json` is resumed, and a session-expired outcome
   * clears it and starts one fresh session. The reel thumbnail and the distinct
   * VOD thumbnail (Jay's amendment) are set from their own picks; a thumbnail
   * failure after the video is uploaded does not roll back the publish.
   */
  async publishRun(runId: string): Promise<HighlightsPublishResult> {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const dir = this.store.dirOf(runId);

    // 0. In-flight guard: a second publish for the same run refuses immediately,
    // so two overlapping calls can never both upload the video.
    if (this.publishing.has(runId)) throw new Error("That run is already publishing.");
    this.publishing.add(runId);

    // One publish attempt reuses one uploads listing across every source (#826).
    this.uploads?.beginPublish?.();
    try {
      return await this.publish(runId, dir, manifest);
    } finally {
      this.uploads?.endPublish?.();
      this.publishing.delete(runId);
    }
  }

  /** The guarded body of `publishRun`, under the in-flight claim. */
  private async publish(runId: string, dir: string, manifest: JobManifest): Promise<HighlightsPublishResult> {
    const review = readReview(dir);
    // 1. The guarded transition first — anything but `rendered` refuses.
    const state = transitionReview(review.state, "publish");
    const reelPath = path.join(dir, HIGHLIGHTS_EXPORT_REEL);
    if (!fs.existsSync(reelPath)) {
      throw new Error("The rendered reel is missing from this run, so there is nothing to publish.");
    }
    // 2. Provider refusals. The service never starts a login itself.
    const provider = this.uploads;
    if (!provider) throw new Error("YouTube upload is not available in this build.");
    if (!provider.connected()) throw new UploadRefusalError("not-connected", "Connect your YouTube account before publishing.");
    if (!provider.canUpload()) throw new UploadRefusalError("needs-allow", "Allow YouTube uploads on your account before publishing.");
    // Bind the attempt to the identity and upload grant this gate just checked
    // (#866): every later token fetch refuses if either changed under us.
    const guard = provider.publishGuard?.() ?? undefined;

    // A multi-source run keeps the singular behavior wholly separate: grouped
    // metadata, per-source identification, and per-source thumbnail outcomes
    // (#753 MS-7). A single-source run takes exactly the HL6 path below.
    if (manifest.sources.length > 1) return this.publishMulti(runId, dir, manifest, review, state, provider, reelPath, guard);

    // 3. Read the upload session record FIRST (#791): a persisted record that
    // already carries a video id means an earlier publish finished the upload.
    // Its reel id is excluded from VOD identification below, so the run's own
    // just-uploaded reel can never be mistaken for the VOD it was cut from.
    const record = readUploadSessionRecord(dir);
    // Whether the record already carried a video id at publish start. When it
    // did not, the upload step below (a fresh upload, or the #774 adoption of
    // a reconciled reel) produces an id the pre-upload identification never
    // excluded, so the thumbnail identification must be recomputed after (#791).
    const recordHadVideoId = record?.videoId !== undefined;

    // Identify the VOD (for the description link and the VOD thumbnail). A
    // failure here must not abort the publish: it is treated as not-identified.
    const identified = await this.identifyVodSafe(provider, dir, manifest, record?.videoId);

    // A persisted record that already carries a video id means an earlier
    // publish finished the upload: resume at thumbnails instead of uploading
    // (and publishing) a second copy.
    const reelSize = fs.statSync(reelPath).size;
    let uploaded: { videoId: string; metadataNote?: string };
    if (record?.videoId) {
      // The upload finished in an earlier attempt; rebuild the metadata now
      // that identification could have succeeded and patch the video if it
      // differs from what the session was created with (#827).
      const metadata = this.singleUploadMetadata(dir, manifest, review, identified);
      uploaded = {
        videoId: record.videoId,
        ...(await this.applyResumedMetadata(provider, metadata, record.videoId, record.metadataFingerprint !== uploadMetadataFingerprint(metadata), guard)),
      };
    } else {
      uploaded = await this.uploadReel(provider, dir, manifest, review, identified, reelPath, reelSize, record, guard);
    }
    const videoId = uploaded.videoId;
    const metadataNote = uploaded.metadataNote;

    // 4. Thumbnails: the run's own picks, or an honest skip/failure. When the
    // video id did not come from the record, the identification used for
    // thumbnails is recomputed with that id excluded, so the run's own reel can
    // never be "identified" as the VOD (M1 #791). The metadata above keeps the
    // pre-upload identification, which was computed before the reel existed and
    // is already clean.
    // A pre-upload identification that named a DIFFERENT video is provably not
    // the reel (had the reel been a matching candidate, the result would have
    // been ambiguous, not identified), so it is reused as-is; only an
    // identification that named the uploaded id itself, or none, is recomputed
    // with the id excluded (re-audit n1: a plain first publish then never
    // depends on a second listing for its VOD thumbnail).
    const thumbnailIdentified = recordHadVideoId || (identified.kind === "identified" && identified.videoId !== videoId)
      ? identified
      : await this.identifyVodSafe(provider, dir, manifest, videoId);
    const { reelThumbnail, reelThumbnailNote, vodThumbnail, vodThumbnailNote, thumbnailError } = await this.publishThumbnails(provider, dir, review, videoId, thumbnailIdentified, guard);
    // #914 follow-up: the chosen VOD title is published to the source VOD
    // itself. This is the single-source path only; a compilation leaves every
    // source's title alone (no per-source titling scheme is invented). A
    // failure is recorded, never allowed to abort the publish.
    const vodTitleOutcome = await this.applyVodTitle(provider, review, thumbnailIdentified, guard);

    // 5. Persist the publish through the serialized read-modify-write lane
    // (#775), so a concurrent `exportedAt` stamp or pick change that landed
    // mid-upload is never overwritten by a stale snapshot.
    await updateReview(dir, (current) => ({
      ...current,
      state,
      publishedAt: this.now(),
      publishedVideoId: videoId,
      reelThumbnail,
      ...(reelThumbnailNote ? { reelThumbnailNote } : {}),
      vodThumbnail,
      ...(vodThumbnailNote ? { vodThumbnailNote } : {}),
      vodTitleOutcome: vodTitleOutcome.outcome,
      ...(vodTitleOutcome.note ? { vodTitleNote: vodTitleOutcome.note } : {}),
    }));
    // The publish transform has now landed, and the session's video id has been
    // folded into review.json, so a later publish reads `published` and refuses
    // rather than resuming. clearUploadSession runs only after that write has
    // landed, so the video id is never dropped before it is backed up.
    await clearUploadSession(dir);
    return {
      review: this.reviewView(runId, dir),
      ...(thumbnailError ? { thumbnailError } : {}),
      ...(metadataNote ? { metadataNote } : {}),
      vodTitle: vodTitleOutcome.outcome,
      ...(vodTitleOutcome.note ? { vodTitleNote: vodTitleOutcome.note } : {}),
    };
  }

  /**
   * The multi-source publish (#753 MS-7, design §8.2). The singular guard,
   * in-flight claim, and videoId-before-thumbnails rule are unchanged; only
   * the metadata and the thumbnail targets generalize. Per-source outcomes
   * persist after each target, so a crash mid-publish keeps what was set.
   */
  private async publishMulti(
    runId: string,
    dir: string,
    manifest: JobManifest,
    review: HighlightsReview,
    state: ReturnType<typeof transitionReview>,
    provider: UploadsProvider,
    reelPath: string,
    guard?: YoutubeUploadIdentityGuard,
  ): Promise<HighlightsPublishResult> {
    // Read the upload session record FIRST (#791): its reel id is excluded
    // from every source's VOD identification, so the run's own reel can never
    // be mistaken for one of the VODs it was cut from.
    const record = readUploadSessionRecord(dir);
    const recordHadVideoId = record?.videoId !== undefined;
    const sources = await this.identifySources(provider, dir, manifest, record?.videoId);
    const reelSize = fs.statSync(reelPath).size;
    let uploaded: { videoId: string; metadataNote?: string };
    if (record?.videoId) {
      // As the singular path: patch rebuilt metadata onto a video an earlier
      // attempt already uploaded (#827).
      const metadata = this.multiUploadMetadata(dir, manifest, review, sources);
      uploaded = {
        videoId: record.videoId,
        ...(await this.applyResumedMetadata(provider, metadata, record.videoId, record.metadataFingerprint !== uploadMetadataFingerprint(metadata), guard)),
      };
    } else {
      uploaded = await this.uploadReelMulti(provider, dir, manifest, review, sources, reelPath, reelSize, record, guard);
    }
    const videoId = uploaded.videoId;
    const metadataNote = uploaded.metadataNote;
    // The thumbnail identification is recomputed when the id did not come from
    // the record, excluding the fresh/adopted id (M1 #791). Metadata keeps the
    // pre-upload `sources`, which were computed before the reel existed.
    // Per source, the singular path's rule: a pre-upload identification that
    // named a different video is provably not the reel and is reused; one that
    // named the uploaded id, or none, is recomputed with the id excluded.
    const thumbnailSources = recordHadVideoId ? sources : await Promise.all(sources.map(async (sourceState) => {
      if (sourceState.identification.kind === "identified" && sourceState.identification.videoId !== videoId) return sourceState;
      const identification = await this.identifyVodForSource(provider, dir, manifest, sourceState.key, sourceState.source, videoId);
      const vodUrl = sourceState.source.kind === "twitch-vod"
        ? twitchVodUrl(sourceState.source.vodId)
        : identification.kind === "identified"
          ? youtubeWatchUrl(identification.videoId)
          : undefined;
      return {
        key: sourceState.key,
        index: sourceState.index,
        source: sourceState.source,
        displayName: sourceState.displayName,
        identification,
        ...(vodUrl ? { vodUrl } : {}),
      };
    }));
    const { reelThumbnail, reelThumbnailNote, outcomes, thumbnailError } = await this.publishThumbnailsMulti(provider, dir, review, videoId, thumbnailSources, guard);

    // The publish record lands through the serialized read-modify-write lane
    // (#775), as HL6 does; the per-source rows were already persisted
    // incrementally above.
    await updateReview(dir, (current) => ({
      ...current,
      state,
      publishedAt: this.now(),
      publishedVideoId: videoId,
      reelThumbnail,
      ...(reelThumbnailNote ? { reelThumbnailNote } : {}),
      vodThumbnails: outcomes,
    }));
    await clearUploadSession(dir);
    return {
      review: this.reviewView(runId, dir),
      ...(thumbnailError ? { thumbnailError } : {}),
      ...(metadataNote ? { metadataNote } : {}),
    };
  }

  /** Every source's identification, label, and full-VOD link, in manifest order. */
  private async identifySources(provider: UploadsProvider, dir: string, manifest: JobManifest, excludeVideoId?: string): Promise<SourceVodState[]> {
    const states: SourceVodState[] = [];
    for (let index = 0; index < manifest.sources.length; index += 1) {
      const runSource = manifest.sources[index];
      if (!runSource) continue;
      const identification = await this.identifyVodForSource(provider, dir, manifest, runSource.key, runSource.source, excludeVideoId);
      const vodUrl = runSource.source.kind === "twitch-vod"
        ? twitchVodUrl(runSource.source.vodId)
        : identification.kind === "identified"
          ? youtubeWatchUrl(identification.videoId)
          : undefined;
      states.push({
        key: runSource.key,
        index,
        source: runSource.source,
        displayName: sourceDisplayName(runSource.source),
        identification,
        ...(vodUrl ? { vodUrl } : {}),
      });
    }
    return states;
  }

  /** Identify one source's VOD from ITS OWN start and length; never a guess, never fatal. */
  private async identifyVodForSource(provider: UploadsProvider, dir: string, manifest: JobManifest, key: string, source: JobSource, excludeVideoId?: string): Promise<VodIdentification> {
    const startMs = sourceStartMsOf(source);
    const durationSec = source.kind === "twitch-vod"
      ? source.vodDurationSec
      : readProbeDurationSec(sourceArtifactDir(dir, manifest.sources, key));
    if (durationSec <= 0) {
      return { kind: "not-identified", reason: "The recording length is unknown, so the VOD was not chosen." };
    }
    try {
      return await provider.identifyVod({ startMs, durationSec, ...(excludeVideoId ? { excludeVideoId } : {}) });
    } catch (err) {
      return { kind: "not-identified", reason: err instanceof Error ? err.message : "The VOD could not be identified." };
    }
  }

  /** Upload the reel, resuming a persisted session, and return the video id. */
  private async uploadReel(
    provider: UploadsProvider,
    dir: string,
    manifest: JobManifest,
    review: HighlightsReview,
    identified: VodIdentification,
    reelPath: string,
    reelSize: number,
    record: ReturnType<typeof readUploadSessionRecord>,
    guard?: YoutubeUploadIdentityGuard,
  ): Promise<{ videoId: string; metadataNote?: string }> {
    const metadata = this.singleUploadMetadata(dir, manifest, review, identified);
    return this.uploadReelWithMetadata(provider, dir, metadata, reelPath, reelSize, record, guard);
  }

  /** The singular path's upload metadata, shared by the upload and resume-patch paths. */
  private singleUploadMetadata(dir: string, manifest: JobManifest, review: HighlightsReview, identified: VodIdentification): ReturnType<typeof buildUploadMetadata> {
    const source = primarySourceOf(manifest);
    const vodUrl =
      source.kind === "twitch-vod"
        ? twitchVodUrl(source.vodId)
        : identified.kind === "identified"
          ? youtubeWatchUrl(identified.videoId)
          : undefined;
    return buildUploadMetadata({
      sourceName: sourceNameOf(source),
      review,
      proposal: readRunProposal(dir),
      picks: readSelection(dir).picks,
      vodUrl,
      gameName: source.kind === "twitch-vod" ? source.title : undefined,
    });
  }

  /** Build the grouped multi-source metadata and upload the reel. */
  private async uploadReelMulti(
    provider: UploadsProvider,
    dir: string,
    manifest: JobManifest,
    review: HighlightsReview,
    sources: readonly SourceVodState[],
    reelPath: string,
    reelSize: number,
    record: ReturnType<typeof readUploadSessionRecord>,
    guard?: YoutubeUploadIdentityGuard,
  ): Promise<{ videoId: string; metadataNote?: string }> {
    const metadata = this.multiUploadMetadata(dir, manifest, review, sources);
    return this.uploadReelWithMetadata(provider, dir, metadata, reelPath, reelSize, record, guard);
  }

  /** The grouped multi-source upload metadata, shared by the upload and resume-patch paths. */
  private multiUploadMetadata(dir: string, manifest: JobManifest, review: HighlightsReview, sources: readonly SourceVodState[]): ReturnType<typeof buildUploadMetadata> {
    const picks = readSelection(dir).picks;
    const proposal = readRunProposal(dir);
    return buildUploadMetadata({
      sourceName: sourceNameOf(primarySourceOf(manifest)),
      review,
      proposal,
      picks,
      sources: sources.map((state) => ({
        key: state.key,
        label: `Stream ${state.index + 1}: ${state.displayName}`,
        picks: picks.filter((pick) => normalizeSourceKey(pick.sourceKey) === state.key),
        ...(state.vodUrl ? { vodUrl: state.vodUrl } : {}),
      })),
      gameNames: sources.flatMap((state) => (state.source.kind === "twitch-vod" && state.source.title ? [state.source.title] : [])),
    });
  }

  /** The resumable upload itself, shared by the singular and multi-source paths. */
  private async uploadReelWithMetadata(
    provider: UploadsProvider,
    dir: string,
    metadata: ReturnType<typeof buildUploadMetadata>,
    reelPath: string,
    reelSize: number,
    record: ReturnType<typeof readUploadSessionRecord>,
    guard?: YoutubeUploadIdentityGuard,
  ): Promise<{ videoId: string; metadataNote?: string }> {
    // A persisted session only resumes when its total bytes still match the
    // actual reel file; a mismatch means the session belongs to a different
    // file, so it is cleared and the upload starts fresh.
    const session = record && record.totalBytes === reelSize ? { sessionUri: record.sessionUri, totalBytes: record.totalBytes } : null;
    if (record && !session) await clearUploadSession(dir);
    // A resumed session cannot change the metadata its initiate request
    // carried. Compare what this attempt rebuilt against what the session was
    // created with; a difference is patched on the resulting video (#827),
    // never silently dropped. A legacy record with no fingerprint is treated
    // as different so an upgrade never loses the rebuilt details either.
    const metadataFingerprint = uploadMetadataFingerprint(metadata);
    const metadataChanged = record !== null && record.metadataFingerprint !== metadataFingerprint;
    // A fresh initiate carries the current metadata; only a resumed or adopted
    // video (created with the old details) needs the patch.
    let metadataNeedsPatch = session !== null && metadataChanged;

    // The reconciliation anchor (#774, SB1 F2): the session's initiation time,
    // captured ONCE before the first uploadFile call. It is the record's
    // `createdAtMs` when present, else its last-progress `updatedAt`, else now
    // (a brand-new session's initiation is this moment). Anchoring on initiation
    // is correct under both possible YouTube `publishedAt` semantics — completion
    // is always ≥ initiation — whereas `updatedAt` is overwritten on every chunk
    // persist and so only tracks the LAST progress, not the start.
    const createdAtMs = Number.isFinite(record?.createdAtMs) ? record?.createdAtMs : undefined;
    const updatedAtMs = record && Number.isFinite(record.updatedAt) && record.updatedAt > 0 ? record.updatedAt : undefined;
    const initiatedAtMs = createdAtMs ?? updatedAtMs ?? this.now();
    // A record with neither a finite `createdAtMs` nor a finite `updatedAt`
    // (corrupt/legacy) has no usable anchor: reconciliation must refuse rather
    // than anchor at 0 (or at "now"), and must never start a fresh upload.
    const hasUsableAnchor = createdAtMs !== undefined || updatedAtMs !== undefined;
    // The reel's duration fallback: the sum of the picked ranges the reel was
    // assembled from (readSelection). Within the VOD duration tolerance for a
    // default reel, but a large compilation's per-pick snapping can inflate the
    // pick-sum past the tolerance — the session-expired branch probes the
    // rendered file's true duration instead (SB1 F1).
    const reelDurationSec = readSelection(dir).picks.reduce((total, pick) => total + Math.max(0, pick.endSec - pick.startSec), 0);

    let lastSessionUri = session?.sessionUri ?? "";
    let sessionWrite: Promise<void> = Promise.resolve();
    const persist = (progress: { sessionUri: string; totalBytes: number; confirmedBytes: number; videoId?: string }): void => {
      lastSessionUri = progress.sessionUri;
      sessionWrite = writeUploadSession(
        dir,
        {
          sessionUri: progress.sessionUri,
          totalBytes: progress.totalBytes,
          confirmedBytes: progress.confirmedBytes,
          createdAtMs: initiatedAtMs,
          title: metadata.title,
          metadataFingerprint,
          ...(progress.videoId ? { videoId: progress.videoId } : {}),
        },
        this.now(),
      );
    };
    let upload = await provider.uploadFile({
      filePath: reelPath,
      metadata,
      session,
      onProgress: persist,
      ...(guard ? { guard } : {}),
    });
    if (!upload.ok && upload.kind === "session-expired") {
      if (session) {
        // Reconcile before any fresh restart: the resumed upload may have
        // actually completed at Google before its video id was persisted (#774).
        if (!hasUsableAnchor) {
          throw new Error("A previous upload of this reel may already have completed. Check YouTube Studio before publishing again.");
        }
        // Probe the rendered reel's true duration so a large compilation whose
        // pick-sum is far off the rendered length still reconciles (SB1 F1).
        // 0 on failure/timeout falls back to the pick-sum below.
        const probedDurationSec = await this.probeDurationBudgeted(reelPath);
        const durationSec = probedDurationSec > 0 ? probedDurationSec : reelDurationSec;
        const found = await this.reconcileExpiredUpload(provider, record?.title ?? metadata.title, durationSec, initiatedAtMs);
        if (found.kind === "found") {
          // Adopt the found video: persist the id as the success path does and
          // let publish continue at thumbnails. No fresh upload.
          await sessionWrite.catch(() => undefined);
          await writeUploadSession(
            dir,
            { sessionUri: lastSessionUri, totalBytes: reelSize, confirmedBytes: reelSize, videoId: found.videoId, createdAtMs: initiatedAtMs, title: metadata.title, metadataFingerprint },
            this.now(),
          );
          return { videoId: found.videoId, ...(await this.applyResumedMetadata(provider, metadata, found.videoId, metadataChanged, guard)) };
        }
        if (found.kind === "ambiguous") {
          throw new Error("A previous upload of this reel may already have completed. Check YouTube Studio before publishing again.");
        }
        // Zero matches: the earlier upload truly never completed — fall through
        // to the fresh restart below.
      }
      await clearUploadSession(dir);
      // A fresh initiate is created with the current metadata: no patch needed.
      metadataNeedsPatch = false;
      upload = await provider.uploadFile({ filePath: reelPath, metadata, session: null, onProgress: persist, ...(guard ? { guard } : {}) });
    }
    if (!upload.ok) throw new Error(upload.message);
    const videoId = upload.videoId;
    if (!videoId) throw new Error("The upload finished but no video id could be read.");
    // Persist the video id durably BEFORE thumbnails and before the session is
    // cleared, so a crash after the video is public resumes instead of
    // uploading a duplicate.
    await sessionWrite.catch(() => undefined);
    await writeUploadSession(
      dir,
      { sessionUri: lastSessionUri, totalBytes: reelSize, confirmedBytes: reelSize, videoId, createdAtMs: initiatedAtMs, title: metadata.title, metadataFingerprint },
      this.now(),
    );
    return { videoId, ...(await this.applyResumedMetadata(provider, metadata, videoId, metadataNeedsPatch, guard)) };
  }

  /**
   * Apply the review's chosen VOD title to the identified source VOD (#914
   * follow-up). A `videos.update` replaces the whole snippet, so the VOD's
   * current description, tags, and category are read back and carried through
   * verbatim; only the title changes. Nothing is written when the title is
   * empty or already correct, and a failure is recorded on its own outcome —
   * it never aborts the publish.
   */
  private async applyVodTitle(
    provider: UploadsProvider,
    review: HighlightsReview,
    identified: VodIdentification,
    guard?: YoutubeUploadIdentityGuard,
  ): Promise<{ outcome: VodTitleOutcome; note?: string }> {
    const desired = review.vodTitle.trim();
    if (!desired) return { outcome: "skipped-no-title" };
    if (identified.kind !== "identified") return { outcome: "skipped-not-identified", note: identified.reason };
    if (!provider.getVideoMetadata || !provider.updateVideoMetadata) {
      return { outcome: "failed", note: "This build cannot update the VOD's title." };
    }
    let current;
    try {
      current = await provider.getVideoMetadata({ videoId: identified.videoId, ...(guard ? { guard } : {}) });
    } catch (err) {
      const reason = err instanceof Error ? err.message : "the read failed";
      return { outcome: "failed", note: `The VOD's title could not be updated (${reason}).` };
    }
    if (current.title.trim() === desired) return { outcome: "skipped-unchanged" };
    try {
      await provider.updateVideoMetadata({
        videoId: identified.videoId,
        metadata: { ...current, title: desired },
        ...(guard ? { guard } : {}),
      });
      return { outcome: "set" };
    } catch (err) {
      const reason = err instanceof Error ? err.message : "the update failed";
      return { outcome: "failed", note: `The VOD's title could not be updated (${reason}).` };
    }
  }

  /**
   * Apply rebuilt metadata to a video a resumed session created before the
   * rebuilt details existed (#827). Returns a surfaced note when the update
   * could not be applied, so the caller never silently keeps stale details.
   */
  private async applyResumedMetadata(
    provider: UploadsProvider,
    metadata: ReturnType<typeof buildUploadMetadata>,
    videoId: string,
    changed: boolean,
    guard?: YoutubeUploadIdentityGuard,
  ): Promise<{ metadataNote?: string }> {
    if (!changed) return {};
    if (!provider.updateVideoMetadata) {
      return { metadataNote: "This upload resumed with the video details it was created with; the newer title or description was not applied." };
    }
    try {
      await provider.updateVideoMetadata({ videoId, metadata, ...(guard ? { guard } : {}) });
      return {};
    } catch (err) {
      const reason = err instanceof Error ? err.message : "the update failed";
      return { metadataNote: `The video was uploaded, but its newer details could not be applied (${reason}). It keeps the details it was created with.` };
    }
  }

  /**
   * Reconcile a session-expired resume against the channel's own uploads (#774).
   * A failed lookup is ambiguous: never start a fresh upload when we cannot
   * rule out that the earlier upload already completed.
   */
  private async reconcileExpiredUpload(
    provider: UploadsProvider,
    title: string,
    durationSec: number,
    notBeforeMs: number,
  ): Promise<UploadedReelMatch> {
    try {
      return await provider.findUploadedReel({ title, durationSec, notBeforeMs });
    } catch {
      return { kind: "ambiguous" };
    }
  }

  /** Identify the VOD for a publish, or refuse with a reason when the lookup throws. Never aborts the publish. */
  private async identifyVodSafe(provider: UploadsProvider, dir: string, manifest: JobManifest, excludeVideoId?: string): Promise<VodIdentification> {
    const source = primarySourceOf(manifest);
    const startMs = sourceStartMsOf(source);
    const durationSec = source.kind === "twitch-vod" ? source.vodDurationSec : readProbeDurationSec(dir);
    if (durationSec <= 0) {
      return { kind: "not-identified", reason: "The recording length is unknown, so the VOD was not chosen." };
    }
    try {
      return await provider.identifyVod({ startMs, durationSec, ...(excludeVideoId ? { excludeVideoId } : {}) });
    } catch (err) {
      return { kind: "not-identified", reason: err instanceof Error ? err.message : "The VOD could not be identified." };
    }
  }

  /** Set the reel and VOD thumbnails from their own picks, recording failures on their own fields. */
  private async publishThumbnails(
    provider: UploadsProvider,
    dir: string,
    review: HighlightsReview,
    videoId: string,
    identified: VodIdentification,
    guard?: YoutubeUploadIdentityGuard,
  ): Promise<{ reelThumbnail: "set" | "skipped-no-pick" | "failed"; reelThumbnailNote?: string; vodThumbnail: "set" | "skipped-no-pick" | "skipped-not-identified" | "failed"; vodThumbnailNote?: string; thumbnailError?: string }> {
    const errors: string[] = [];
    let reelThumbnail: "set" | "skipped-no-pick" | "failed" = "skipped-no-pick";
    let reelThumbnailNote: string | undefined;
    if (review.chosenThumbnail) {
      const imagePath = path.join(dir, "thumbnails", `${review.chosenThumbnail}.jpg`);
      if (fs.existsSync(imagePath)) {
        try {
          await provider.setThumbnail({ videoId, imagePath, ...(guard ? { guard } : {}) });
          reelThumbnail = "set";
        } catch (err) {
          reelThumbnail = "failed";
          reelThumbnailNote = err instanceof Error ? err.message : "The reel thumbnail could not be set.";
          errors.push(reelThumbnailNote);
        }
      } else {
        reelThumbnail = "failed";
        reelThumbnailNote = "The reel thumbnail file was missing.";
        errors.push(reelThumbnailNote);
      }
    }

    let vodThumbnail: "set" | "skipped-no-pick" | "skipped-not-identified" | "failed";
    let vodThumbnailNote: string | undefined;
    if (!review.chosenVodThumbnail) {
      vodThumbnail = "skipped-no-pick";
    } else if (identified.kind !== "identified") {
      vodThumbnail = "skipped-not-identified";
      vodThumbnailNote = identified.reason;
    } else {
      // The VOD's own pair (#912); a pre-change run has no vod file, so the
      // shared option with the chosen suffix remains the honest fallback.
      const vodPath = path.join(dir, "thumbnails", `vod-${review.chosenVodThumbnail}.jpg`);
      const imagePath = fs.existsSync(vodPath) ? vodPath : path.join(dir, "thumbnails", `${review.chosenVodThumbnail}.jpg`);
      if (fs.existsSync(imagePath)) {
        try {
          await provider.setThumbnail({ videoId: identified.videoId, imagePath, ...(guard ? { guard } : {}) });
          vodThumbnail = "set";
        } catch (err) {
          vodThumbnail = "failed";
          vodThumbnailNote = err instanceof Error ? err.message : "The VOD thumbnail could not be set.";
          errors.push(vodThumbnailNote);
        }
      } else {
        vodThumbnail = "failed";
        vodThumbnailNote = "The VOD thumbnail file was missing.";
        errors.push(vodThumbnailNote);
      }
    }

    return {
      reelThumbnail,
      ...(reelThumbnailNote ? { reelThumbnailNote } : {}),
      vodThumbnail,
      ...(vodThumbnailNote ? { vodThumbnailNote } : {}),
      ...(errors.length > 0 ? { thumbnailError: errors.join(" ") } : {}),
    };
  }

  /**
   * Set each identified source's VOD thumbnail from that source's own pick
   * (#753 MS-7). Outcomes are recorded per source and persisted after every
   * target, before the next one starts. Every source makes its OWN
   * `thumbnails.set` with its own pick's file: a `set` never transfers between
   * sources, so two sources that happen to identify the same YouTube video
   * each send their own pick (last writer wins on YouTube, and every recorded
   * `set` is then true). A source with no pick is skipped and surfaced, never
   * given the reel's image. No-pick is checked before not-identified.
   */
  private async publishThumbnailsMulti(
    provider: UploadsProvider,
    dir: string,
    review: HighlightsReview,
    videoId: string,
    sources: readonly SourceVodState[],
    guard?: YoutubeUploadIdentityGuard,
  ): Promise<{ reelThumbnail: "set" | "skipped-no-pick" | "failed"; reelThumbnailNote?: string; outcomes: VodThumbnailResult[]; thumbnailError?: string }> {
    const errors: string[] = [];
    let reelThumbnail: "set" | "skipped-no-pick" | "failed" = "skipped-no-pick";
    let reelThumbnailNote: string | undefined;
    if (review.chosenThumbnail) {
      const imagePath = path.join(dir, "thumbnails", `${review.chosenThumbnail}.jpg`);
      if (fs.existsSync(imagePath)) {
        try {
          await provider.setThumbnail({ videoId, imagePath, ...(guard ? { guard } : {}) });
          reelThumbnail = "set";
        } catch (err) {
          reelThumbnail = "failed";
          reelThumbnailNote = err instanceof Error ? err.message : "The reel thumbnail could not be set.";
          errors.push(reelThumbnailNote);
        }
      } else {
        reelThumbnail = "failed";
        reelThumbnailNote = "The reel thumbnail file was missing.";
        errors.push(reelThumbnailNote);
      }
    }

    // Preserve outcomes already persisted by an earlier attempt. A source that
    // was already set is not set again on resume.
    const seeded = new Map((review.vodThumbnails ?? []).map((row) => [row.sourceKey, row] as const));
    const outcomes: VodThumbnailResult[] = [...(review.vodThumbnails ?? [])];
    const record = (row: VodThumbnailResult): void => {
      const at = outcomes.findIndex((item) => item.sourceKey === row.sourceKey);
      if (at >= 0) outcomes[at] = row;
      else outcomes.push(row);
    };
    // A provider FAILURE is shared across sources that identify the same video
    // (#795): a recorded failure claims nothing false, and re-trying every
    // source's set against a provider that is down only spends quota. A
    // successful `set` is NEVER shared — every source's `set` is its own call
    // with its own pick's file.
    const sharedFailures = new Map<string, string>();

    for (const state of sources) {
      const stream = `Stream ${state.index + 1}'s VOD`;
      const chosen = review.chosenVodThumbnails?.[state.key];
      const prior = seeded.get(state.key);
      const identifiedId = state.identification.kind === "identified" ? state.identification.videoId : undefined;
      let outcome: VodThumbnailResult;
      if (!chosen) {
        // Precedence #1: no pick is surfaced per source before identification.
        outcome = { sourceKey: state.key, outcome: "skipped-no-pick", note: `${stream}: no thumbnail pick — left as-is` };
      } else if (prior && prior.outcome === "set" && identifiedId !== undefined && prior.videoId === identifiedId && prior.pick === chosen) {
        // The prior set sent exactly this source's current pick to exactly its
        // current video: honor it, no second call.
        outcome = prior;
      } else if (state.identification.kind !== "identified") {
        outcome = { sourceKey: state.key, outcome: "skipped-not-identified", note: `${stream}: ${state.identification.reason}` };
      } else {
        const target = state.identification.videoId;
        const sharedFailure = sharedFailures.get(target);
        const imagePath = path.join(dir, "thumbnails", vodThumbnailOptionFileName(state.key, chosen));
        if (!fs.existsSync(imagePath)) {
          // No set was attempted, so this failure stays with THIS source. A
          // shared provider failure never masks a source's own missing file:
          // the missing file is this source's real reason (#795). A later
          // source on the same video tries its own file instead of inheriting
          // a `failed` it never caused.
          const message = "The VOD thumbnail file was missing.";
          errors.push(message);
          outcome = { sourceKey: state.key, outcome: "failed", note: `${stream}: ${message}` };
        } else if (sharedFailure !== undefined) {
          outcome = { sourceKey: state.key, outcome: "failed", note: `${stream}: ${sharedFailure}` };
        } else {
          try {
            await provider.setThumbnail({ videoId: target, imagePath, ...(guard ? { guard } : {}) });
            outcome = { sourceKey: state.key, outcome: "set", videoId: target, pick: chosen };
          } catch (err) {
            const message = err instanceof Error ? err.message : "The VOD thumbnail could not be set.";
            errors.push(message);
            outcome = { sourceKey: state.key, outcome: "failed", note: `${stream}: ${message}` };
            sharedFailures.set(target, message);
          }
        }
      }
      record(outcome);
      // Incremental durability: this target's outcome is on disk before the
      // next source's work begins, so a crash never loses it.
      await updateReview(dir, (current) => ({ ...current, vodThumbnails: [...outcomes] }));
    }

    // Only the current manifest's sources belong in the final record.
    const order = new Map(sources.map((state, index) => [state.key, index] as const));
    const final = outcomes
      .filter((row) => order.has(row.sourceKey))
      .sort((a, b) => (order.get(a.sourceKey) ?? 0) - (order.get(b.sourceKey) ?? 0));
    return {
      reelThumbnail,
      ...(reelThumbnailNote ? { reelThumbnailNote } : {}),
      outcomes: final,
      ...(errors.length > 0 ? { thumbnailError: errors.join(" ") } : {}),
    };
  }

  /**
   * The file a reveal should show: the reel inside a bundle this run exported,
   * falling back to the bundle's title file or a thumbnail. The name must be a
   * plain folder name directly under the saved export destination, so a
   * caller can never point the OS at an arbitrary location. A bundle that is
   * gone refuses with a plain reason.
   */
  exportRevealTarget(runId: string, bundleName: unknown): string {
    this.requireRun(runId);
    const destination = this.settings().exportFolder.trim();
    if (!destination) throw new Error("Choose an export folder in the Highlights settings first.");
    if (
      typeof bundleName !== "string"
      || !bundleName
      || bundleName === "."
      || bundleName === ".."
      || bundleName.startsWith(".")
      || path.basename(bundleName) !== bundleName
    ) {
      throw new Error("That export could not be found. Export it again.");
    }
    const folder = path.join(destination, bundleName);
    try {
      if (!fs.statSync(folder).isDirectory()) throw new Error();
    } catch {
      throw new Error("That export could not be found. Export it again.");
    }
    for (const name of [HIGHLIGHTS_EXPORT_REEL, HIGHLIGHTS_EXPORT_TITLES, ...HIGHLIGHTS_EXPORT_THUMBNAILS]) {
      const target = path.join(folder, name);
      if (fs.existsSync(target)) return target;
    }
    throw new Error("That export could not be found. Export it again.");
  }

  /** Read a preview or reel file's bytes for playback. */
  readMedia(runId: string, fileName: unknown): { mime: string; bytes: Uint8Array } | null {
    this.requireRun(runId);
    if (typeof fileName !== "string") return null;
    return readRunMedia(this.store.dirOf(runId), fileName);
  }

  /**
   * Render the designer's live preview (#913 PR 2): one of the user's own run
   * frames under the draft profile's draw ops. The draft crosses IPC
   * unsanitized, so it is rebuilt through PR 1's sanitizer before rendering.
   * The frame is a cached candidate-frame basename inside this run's
   * `frames/` folder only; a path from the window is never trusted. Returns
   * PNG bytes.
   */
  async previewThumbnail(runId: string, input: unknown): Promise<{ mime: string; bytes: Uint8Array }> {
    this.requireRun(runId);
    const renderer = this.thumbnailRenderer;
    if (!renderer?.renderPreview) throw new Error("The thumbnail renderer is not available.");
    const row = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
    const format: ThumbnailFormat | null = row.format === "reel" || row.format === "vod" ? row.format : null;
    if (!format) throw new Error("Choose a thumbnail format to preview.");
    const lineRow = row.lines && typeof row.lines === "object" && !Array.isArray(row.lines) ? (row.lines as Record<string, unknown>) : {};
    const title = typeof lineRow.title === "string" ? lineRow.title.slice(0, 200) : "";
    const subtitle = typeof lineRow.subtitle === "string" ? lineRow.subtitle.slice(0, 200) : "";
    const profile = sanitizeThumbnailStyleProfile(row.profile);
    const frameFile = typeof row.frameFile === "string" ? row.frameFile : "";
    const framePath = this.previewFramePath(this.store.dirOf(runId), frameFile);
    const bytes = await renderer.renderPreview(profile, format, title, subtitle, framePath);
    return { mime: "image/png", bytes };
  }

  /** A basename inside `<run>/frames/`, or a refusal. Never a path from the window. */
  private previewFramePath(dir: string, frameFile: string): string {
    const base = path.basename(frameFile);
    if (!base || base !== frameFile) throw new Error("That preview frame could not be found.");
    const frames = path.resolve(dir, "frames");
    const target = path.resolve(frames, base);
    if (path.dirname(target) !== frames) throw new Error("That preview frame could not be found.");
    const ext = path.extname(target).toLowerCase();
    if (ext !== ".jpg" && ext !== ".jpeg" && ext !== ".png") throw new Error("That preview frame could not be found.");
    if (!fs.existsSync(target)) throw new Error("That preview frame could not be found.");
    return target;
  }

  /**
   * Generate the two thumbnail options from the title lines and an optional
   * logo. Generation only runs while the review can still change (`draft` or
   * `in-review`); once the cut is approved or rendered, the approved
   * thumbnails are frozen. Equal lines (after trim/case folding) refuse; the
   * chosen option and lines persist in `review.json`.
   */
  async generateThumbnails(runId: string, input: unknown): Promise<HighlightsReviewView> {
    this.requirePicks(runId);
    const dir = this.store.dirOf(runId);
    const current = readReview(dir);
    if (current.state !== "draft" && current.state !== "in-review") {
      throw new Error("The thumbnails can only be generated before the review is approved.");
    }
    const row = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
    const reelTitleLine = typeof row.reelTitleLine === "string" ? row.reelTitleLine.trim() : "";
    const vodTitleLine = typeof row.vodTitleLine === "string" ? row.vodTitleLine.trim() : "";
    // #914: the VOD's published title is its own field; it never reaches the
    // thumbnail recipe. An older caller that omits it keeps the saved title.
    const vodTitle = typeof row.vodTitle === "string" ? row.vodTitle.trim() : current.vodTitle;
    if (foldTitleLine(reelTitleLine) === foldTitleLine(vodTitleLine)) {
      throw new Error("The reel and VOD titles must be different.");
    }
    const logoPath = typeof row.logoPath === "string" ? row.logoPath.trim() : "";

    const manifest = this.store.read(runId);
    const picks = readSelection(dir).picks;
    // #965: Reel and VOD each have their own saved profile. A null profile for
    // a type keeps `thumbnailArgs` and the bundled Noto Sans path exactly; the
    // other type can still be styled. A styled type with no renderer fails
    // loudly, and an unstyled type still renders.
    const reelStyle = this.reelThumbnailStyle();
    const vodStyle = this.vodThumbnailStyle();
    const renderer = this.thumbnailRenderer;
    let legacyFontPath: string | null = null;
    const legacyRecipe = (line1: string, line2: string) => ({
      line1,
      line2,
      fontPath: legacyFontPath ?? (legacyFontPath = thumbnailFontPath()),
      logoPath: logoPath || null,
    });
    const renderOne = async (
      sourcePath: string,
      midSec: number,
      outPath: string,
      line1: string,
      line2: string,
      format: ThumbnailFormat,
    ): Promise<{ ok: true } | MediaFailure> => {
      const style = format === "reel" ? reelStyle : vodStyle;
      if (!style) return renderThumbnail(this.media, sourcePath, midSec, outPath, legacyRecipe(line1, line2));
      if (!renderer) throw new Error("The thumbnail renderer is not available.");
      return renderStyledThumbnail(this.media, sourcePath, midSec, outPath, renderer, style, format, line1, line2);
    };
    const thumbnailsDir = path.join(dir, "thumbnails");
    fs.mkdirSync(thumbnailsDir, { recursive: true });
    let thumbnailOptionsNote: string | undefined;

    if (manifest && manifest.sources.length > 1) {
      // Multi-source (#753 MS-7): the shared reel pair keeps today's names;
      // each source gets its own pair from its own stream's frames.
      await this.generateMultiSourceThumbnails(manifest, dir, picks, renderOne, reelTitleLine, vodTitleLine);
    } else {
      const sourcePath = manifest ? sourcePathOf(primarySourceOf(manifest)) : "";
      const candidates = readCandidateList(dir);
      // The reel keeps its exact pair; c/d are the next distinct frames, and
      // the VOD gets its OWN pair from them (#912). Never a reel duplicate.
      const { a, b, c, d } = thumbnailOptionMidpointsQuad(picks, candidates);
      const optionAPath = path.join(thumbnailsDir, "option-a.jpg");
      const optionBPath = path.join(thumbnailsDir, "option-b.jpg");
      const optionA = await renderOne(sourcePath, a, optionAPath, reelTitleLine, vodTitleLine, "reel");
      if (!optionA.ok) throw new Error(optionA.message);
      const optionB = await renderOne(sourcePath, b, optionBPath, vodTitleLine, reelTitleLine, "reel");
      if (!optionB.ok) throw new Error(optionB.message);
      // Within the VOD pair, option-a leads with the VOD line, mirroring the
      // reel pair. Only the options that resolved are rendered; a stale file
      // from an earlier generation is removed so the set never overstates.
      const vodOptions: { midpoint: number | null; name: string; lines: [string, string] }[] = [
        { midpoint: c, name: "vod-option-a.jpg", lines: [vodTitleLine, reelTitleLine] },
        { midpoint: d, name: "vod-option-b.jpg", lines: [reelTitleLine, vodTitleLine] },
      ];
      for (const option of vodOptions) {
        const outPath = path.join(thumbnailsDir, option.name);
        if (option.midpoint === null) {
          fs.rmSync(outPath, { force: true });
          continue;
        }
        const rendered = await renderOne(sourcePath, option.midpoint, outPath, option.lines[0], option.lines[1], "vod");
        if (!rendered.ok) throw new Error(rendered.message);
      }
      const generated = vodOptions.filter((option) => option.midpoint !== null).length;
      thumbnailOptionsNote = generated < 2
        ? "This run did not have enough distinct frames for the VOD thumbnail to have two options of its own."
        : undefined;
    }

    await updateReview(dir, (current) => ({ ...current, reelTitleLine, vodTitle, vodTitleLine, thumbnailOptionsNote }));
    return this.reviewView(runId, dir, manifest?.steps.review.detail, manifest?.steps.render.detail);
  }

  /** Generate the shared reel pair and one source-qualified pair per source (#753 MS-7). */
  private async generateMultiSourceThumbnails(
    manifest: JobManifest,
    dir: string,
    picks: readonly HighlightPick[],
    renderOne: (
      sourcePath: string,
      midSec: number,
      outPath: string,
      line1: string,
      line2: string,
      format: ThumbnailFormat,
    ) => Promise<{ ok: true } | MediaFailure>,
    reelTitleLine: string,
    vodTitleLine: string,
  ): Promise<void> {
    const thumbnailsDir = path.join(dir, "thumbnails");
    // Render the whole generation into a staging folder and swap it in only
    // after every file exists (#831). A mid-loop failure leaves the previous
    // complete set untouched, so publish can never accept a mixed generation.
    const staging = await fs.promises.mkdtemp(path.join(thumbnailsDir, ".thumb-generation-"));
    const staged: { from: string; to: string }[] = [];
    const stage = (name: string): string => {
      const from = path.join(staging, name);
      staged.push({ from, to: path.join(thumbnailsDir, name) });
      return from;
    };
    try {
      // The reel's two shared outputs are today's pair. Each midpoint carries
      // the source of the pick that produced it, so the frame resolves against
      // THAT pick's own media — never the first pick across all sources that
      // happens to cover the same number (#753 MS-7 fix round).
      const { a, b } = thumbnailOptionMidpointsBySource(picks, readCandidateList(dir));
      const frameA = a ? this.thumbnailFrameForKey(manifest, dir, a.sourceKey, a.midSec) : null;
      if (!frameA) throw new Error("The frames for the reel thumbnail could not be found in this run.");
      const optionA = await renderOne(frameA.source, frameA.offsetSec, stage("option-a.jpg"), reelTitleLine, vodTitleLine, "reel");
      if (!optionA.ok) throw new Error(optionA.message);
      const frameB = b ? this.thumbnailFrameForKey(manifest, dir, b.sourceKey, b.midSec) : null;
      if (!frameB) throw new Error("The frames for the reel thumbnail could not be found in this run.");
      const optionB = await renderOne(frameB.source, frameB.offsetSec, stage("option-b.jpg"), vodTitleLine, reelTitleLine, "reel");
      if (!optionB.ok) throw new Error(optionB.message);

      for (const runSource of manifest.sources) {
        const sourcePicks = picks.filter((pick) => normalizeSourceKey(pick.sourceKey) === runSource.key);
        const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
        const sourceCandidates = readCandidateList(sourceDir);
        // A source with no picks still gets a pair when its own stream offers a
        // frame (a file source's candidates give a midpoint). A vod source with
        // no picks and no fetched media has no frame to offer and is skipped.
        const midpointPicks = sourcePicks.length > 0
          ? sourcePicks
          : sourceCandidates.map((candidate) => ({ startSec: candidate.startSec, endSec: candidate.endSec }));
        if (midpointPicks.length === 0) continue;
        const { a: sourceA, b: sourceB } = thumbnailOptionMidpoints(midpointPicks, sourceCandidates);
        const frameSA = this.thumbnailFrameForSource(manifest, dir, runSource, sourceA);
        const frameSB = this.thumbnailFrameForSource(manifest, dir, runSource, sourceB);
        if (!frameSA || !frameSB) {
          if (sourcePicks.length === 0) continue;
          throw new Error(`The frames for Stream ${manifest.sources.indexOf(runSource) + 1}'s thumbnail could not be found.`);
        }
        const fileA = stage(vodThumbnailOptionFileName(runSource.key, "option-a"));
        const fileB = stage(vodThumbnailOptionFileName(runSource.key, "option-b"));
        const renderedA = await renderOne(frameSA.source, frameSA.offsetSec, fileA, reelTitleLine, vodTitleLine, "vod");
        if (!renderedA.ok) throw new Error(renderedA.message);
        const renderedB = await renderOne(frameSB.source, frameSB.offsetSec, fileB, vodTitleLine, reelTitleLine, "vod");
        if (!renderedB.ok) throw new Error(renderedB.message);
      }
      // Every file for this generation exists in staging; swap the set in.
      for (const item of staged) await fs.promises.rename(item.from, item.to);
    } catch (err) {
      await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
    await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }

  /** Resolve a midpoint against the media of the source key that produced it. */
  private thumbnailFrameForKey(manifest: JobManifest, dir: string, sourceKey: string, midSec: number): SourceFrame | null {
    const runSource = sourceForKey(manifest.sources, sourceKey);
    if (!runSource) return null;
    return this.thumbnailFrameForSource(manifest, dir, runSource, midSec);
  }

  /** One source's media and in-file offset for a timeline midpoint (MS-6's tile geometry for vod). */
  private thumbnailFrameForSource(manifest: JobManifest, dir: string, runSource: RunSource, midSec: number): SourceFrame | null {
    if (runSource.source.kind === "file") return { source: runSource.source.path, offsetSec: midSec };
    const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
    const frame = resolveVodFrame(sourceDir, midSec);
    return frame ? { source: frame.file, offsetSec: frame.offsetSec } : null;
  }

  /** Persist the chosen thumbnail option. */
  async chooseThumbnail(runId: string, option: unknown): Promise<HighlightsReviewView> {
    this.requireRun(runId);
    if (option !== "option-a" && option !== "option-b") throw new Error("Choose one of the thumbnail options.");
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    if (review.state === "published") throw new Error("This run is already published, so its thumbnails can no longer be changed.");
    await updateReview(dir, (current) => ({ ...current, chosenThumbnail: option }));
    return this.reviewView(runId, dir);
  }

  /** Persist the distinct VOD-thumbnail pick (Jay's amendment, #433), per source for a compilation (#753 MS-7). */
  async chooseVodThumbnail(runId: string, option: unknown, sourceKey?: unknown): Promise<HighlightsReviewView> {
    this.requireRun(runId);
    if (option !== "option-a" && option !== "option-b") throw new Error("Choose one of the thumbnail options.");
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    if (review.state === "published") throw new Error("This run is already published, so its thumbnails can no longer be changed.");
    const manifest = this.store.read(runId);
    if (manifest && manifest.sources.length > 1) {
      const key = typeof sourceKey === "string" && sourceKey ? normalizeSourceKey(sourceKey) : "";
      if (!key || !manifest.sources.some((runSource) => runSource.key === key)) {
        throw new Error("Choose which stream's VOD this thumbnail is for.");
      }
      // The pick must name an option in THAT source's own generated pair. A
      // missing file means the pair was never generated (or is gone); refuse
      // before the pick is recorded rather than publish an image from nowhere.
      const imagePath = path.join(dir, "thumbnails", vodThumbnailOptionFileName(key, option));
      if (!fs.existsSync(imagePath)) {
        const index = manifest.sources.findIndex((runSource) => runSource.key === key);
        throw new Error(`Stream ${index + 1}'s thumbnail options have not been generated, so its VOD pick cannot be saved.`);
      }
      await updateReview(dir, (current) => ({ ...current, chosenVodThumbnails: { ...current.chosenVodThumbnails, [key]: option } }));
    } else {
      // The pick must name an option in the VOD's own generated pair (#912).
      // A missing file means the pair was never generated (or is gone); refuse
      // before the pick is recorded rather than publish an image from nowhere.
      // Runs generated BEFORE this change have no vod pair and no note: their
      // VOD options exist only as the legacy shared pair, so accept that same
      // fallback publish uses instead of refusing a pick that is real.
      const imagePath = path.join(dir, "thumbnails", `vod-${option}.jpg`);
      const legacyImagePath = path.join(dir, "thumbnails", `${option}.jpg`);
      const vodPairExpected =
        review.thumbnailOptionsNote !== undefined ||
        fs.existsSync(path.join(dir, "thumbnails", "vod-option-a.jpg")) ||
        fs.existsSync(path.join(dir, "thumbnails", "vod-option-b.jpg"));
      const hasImage = fs.existsSync(imagePath) || (!vodPairExpected && fs.existsSync(legacyImagePath));
      if (!hasImage) {
        throw new Error("The VOD thumbnail options have not been generated, so the VOD pick cannot be saved.");
      }
      await updateReview(dir, (current) => ({ ...current, chosenVodThumbnail: option }));
    }
    return this.reviewView(runId, dir);
  }

  private reviewView(runId: string, dir: string, reviewError?: string, renderError?: string): HighlightsReviewView {
    const review = readReview(dir);
    const view = buildReviewView(runId, dir, review);
    if (reviewError) view.reviewError = reviewError;
    if (renderError) view.renderError = renderError;
    const manifest = this.store.read(runId);
    if (manifest) {
      const multi = manifest.sources.length > 1;
      const picks = readSelection(dir).picks;
      if (multi || manifest.sources.some((runSource) => runSource.source.kind === "twitch-vod")) {
        view.picks = this.reviewPicks(manifest, dir, view.previews);
      }
      // The created clips are a deliverable of the clips phase (#443 GAP 2):
      // derive them from each VOD source's durable segment map, so reopening a
      // completed run still shows them. Public page URLs only.
      const createdClips: HighlightsCreatedClip[] = [];
      for (const runSource of manifest.sources) {
        if (runSource.source.kind !== "twitch-vod") continue;
        const source = runSource.source;
        const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
        const sourcePicks = picks.filter((pick) => normalizeSourceKey(pick.sourceKey) === runSource.key);
        if (sourcePicks.length === 0) continue;
        const tiles = planTiles(sourcePicks, source.vodDurationSec, sourceTitleOf(source), formatYmd(source.vodCreatedAtMs));
        const map = readSegmentMap(sourceDir);
        for (const tile of tiles) {
          const record = map.segments[tile.id];
          if (!record?.clipId) continue;
          createdClips.push({
            url: clipPublicUrl(record.clipId, record.url),
            title: tile.title,
            startSec: tile.startSec,
            endSec: tile.endSec,
            ...(multi ? { sourceKey: runSource.key } : {}),
          });
        }
      }
      if (createdClips.length > 0) view.createdClips = createdClips;
      view.pickedDurationSec = roundSeconds(picks.reduce((total, pick) => total + Math.max(0, pick.endSec - pick.startSec), 0));
      view.sourceSummaries = manifest.sources.map((runSource): HighlightsReviewSourceSummary => {
        const sourcePicks = picks.filter((pick) => normalizeSourceKey(pick.sourceKey) === runSource.key);
        return {
          key: runSource.key,
          name: sourceDisplayName(runSource.source),
          kind: runSource.source.kind,
          pickedCount: sourcePicks.length,
          pickedDurationSec: roundSeconds(sourcePicks.reduce((total, pick) => total + Math.max(0, pick.endSec - pick.startSec), 0)),
        };
      });
      view.targetDurationMinutes = this.effectiveTargetMinutes(review);
      if (multi && (view.pickedDurationSec ?? 0) > 0) {
        const largest = Math.max(...view.sourceSummaries.map((summary) => summary.pickedDurationSec));
        view.oneStreamDominant = largest > (view.pickedDurationSec ?? 0) * 0.8;
      }
    }
    const awaiting = this.awaitingFor(dir, this.brains());
    if (awaiting) view.awaitingAgent = awaiting;
    return view;
  }

  /**
   * The review's per-pick rows. On a single-source vod run these are the clip
   * rows #443 CP-6 built (file runs keep a flat preview list). On a
   * multi-source run EVERY pick gets a row — vod picks from their own source's
   * segment map, file picks from their own recording — and every row carries
   * its source key for grouping. Preview filenames are identity-named on the
   * multi-source path, matching the runner's combined render.
   *
   * Each source's picks are planned TOGETHER, so a merged tile that covers two
   * close picks reproduces the same tile id the clips step wrote; planning a
   * pick in isolation would look up a tile id that is not in the segment map
   * and report a false not-ready.
   */
  private reviewPicks(manifest: JobManifest, dir: string, previews: readonly string[]): HighlightsReviewPick[] {
    const picks = readSelection(dir).picks;
    const previewSet = new Set(previews);
    const multi = manifest.sources.length > 1;
    const out: HighlightsReviewPick[] = [];
    for (const runSource of manifest.sources) {
      const key = runSource.key;
      const sourceDir = sourceArtifactDir(dir, manifest.sources, key);
      const indices: number[] = [];
      const sourcePicks: HighlightPick[] = [];
      for (let i = 0; i < picks.length; i += 1) {
        const pick = picks[i];
        if (pick && normalizeSourceKey(pick.sourceKey) === key) {
          indices.push(i);
          sourcePicks.push(pick);
        }
      }
      if (runSource.source.kind === "twitch-vod") {
        const source = runSource.source;
        const plans = planPickMedia(sourcePicks, source.vodDurationSec, readSegmentMap(sourceDir));
        const clipTranscript = path.join(sourceDir, "clip-transcript.json");
        const transcriptFile = fs.existsSync(clipTranscript) ? clipTranscript : path.join(sourceDir, "transcript.json");
        for (let j = 0; j < plans.length; j += 1) {
          const plan = plans[j];
          const index = indices[j];
          if (plan === undefined || index === undefined) continue;
          const name = multi ? previewNameForPick(key, plan.startSec, plan.endSec) : `preview-${index}.mp4`;
          const row: HighlightsReviewPick = {
            index,
            startSec: plan.startSec,
            endSec: plan.endSec,
            ready: plan.ready,
            muted: pickOverlapsMuted(plan, source.mutedSegments),
            preview: previewSet.has(name) ? name : null,
            transcript: transcriptSnippet(readTranscriptSegments(transcriptFile), plan.startSec, plan.endSec),
            ...(multi ? { sourceKey: key } : {}),
          };
          if (plan.reason) row.reason = plan.reason;
          out.push(row);
        }
        continue;
      }
      if (!multi) continue;
      // A file pick's row on the multi-source path: ready when its recording is
      // present and its range fits, transcript from its own source, never muted.
      const source = runSource.source;
      const durationSec = readProbeDurationSec(sourceDir);
      const transcriptFile = path.join(sourceDir, "transcript.json");
      for (let j = 0; j < sourcePicks.length; j += 1) {
        const pick = sourcePicks[j];
        const index = indices[j];
        if (!pick || index === undefined) continue;
        const missing = !fs.existsSync(source.path);
        const outside = durationSec > 0 && (pick.startSec < 0 || pick.endSec > durationSec + 0.5);
        const name = previewNameForPick(key, pick.startSec, pick.endSec);
        const row: HighlightsReviewPick = {
          index,
          startSec: pick.startSec,
          endSec: pick.endSec,
          ready: !missing && !outside,
          muted: false,
          preview: previewSet.has(name) ? name : null,
          transcript: transcriptSnippet(readTranscriptSegments(transcriptFile), pick.startSec, pick.endSec),
          sourceKey: key,
        };
        if (missing) row.reason = "The recording is missing.";
        else if (outside) row.reason = "The pick falls outside the recording.";
        out.push(row);
      }
    }
    return out;
  }

  /** Watchdog: mark any non-terminal run as interrupted at app start (forced). */
  reconcileInterruptedRuns(): Promise<number> {
    return this.store.reconcileInterruptedRuns({ force: true });
  }

  /**
   * The app-start entry (#444): mark any interrupted run, then run the
   * auto-delete sweep once, so a run exported in a previous session is cleaned
   * even if no export happened this session. The quit-drain path keeps calling
   * `reconcileInterruptedRuns` alone, so a close never triggers a sweep.
   */
  async reconcileAtStartup(): Promise<number> {
    const reconciled = await this.store.reconcileInterruptedRuns({
      force: true,
      // A parked hosted run is owned by the orchestrator when a grant is loaded:
      // it re-attaches and reads the job from the server instead of being
      // marked interrupted. Without a grant the run cannot resume, so it takes
      // the ordinary interrupted path.
      skip: (runId) => this.hostedResumable() && hostedRunIsResumable(this.store.dirOf(runId)),
    });
    await this.sweepCleanup();
    return reconciled;
  }

  /** Run the auto-delete sweep with this service's own pieces. */
  private sweepCleanup(): Promise<void> {
    return sweepAutoDelete({
      runsRoot: this.runsRootDir,
      store: this.store,
      settings: this.settings(),
      now: this.now,
      log: this.log,
      poolIndexPath: this.pool.indexPath,
    });
  }

  /**
   * Archive a finished live session (#443 CP-2). Writes its signals file,
   * appends an `unbound` index row, and prunes. Returns the row so the caller
   * can see the id it landed under.
   */
  archiveSession(signals: HighlightSignals, endedAtMs: number, opts?: { recovered?: boolean; streamId?: string | null }): Promise<SessionRow> {
    return this.sessions.writeSession(signals, endedAtMs, opts);
  }

  /**
   * Every archived session, newest first, with bindings resolved. `bound` rows
   * are final; anything else is (re)resolved against one batched archived-VOD
   * fetch. A negative result is returned but never cached, and a missing
   * provider or broadcaster id leaves rows on their last binding state. Never
   * throws because Twitch is unreachable.
   */
  async listSessions(): Promise<SessionRow[]> {
    return (await this.resolveSessions()).rows;
  }

  /**
   * The "Past streams" picker's read (#443 CP-6). On top of `listSessions()`,
   * it projects each row to the picker's view and reports whether clipping is
   * actually possible right now: the clips scope is present AND a VOD list
   * could be resolved. When it could not, the picker shows the reconnect state
   * rather than rows whose starts would refuse. A `runId` is carried only when
   * that run still exists, so the row can open it instead of starting again.
   */
  async listSessionViews(): Promise<HighlightsSessionsListing> {
    const { rows, providerOk } = await this.resolveSessions();
    const sessions = rows.map((row): HighlightsSessionRow => {
      const binding = row.binding;
      const view: HighlightsSessionRow = {
        sessionId: row.sessionId,
        startedAtMs: row.startedAtMs,
        endedAtMs: row.endedAtMs,
        state: binding.kind,
      };
      if (binding.kind === "bound") {
        if (binding.title) view.title = binding.title;
        view.vodCreatedAtMs = binding.vodCreatedAtMs;
        view.vodId = binding.vodId;
        view.durationSec = binding.vodDurationSec;
      } else if (binding.kind === "vod-missing") {
        view.reason = binding.reason;
      } else if (binding.kind === "ambiguous") {
        view.candidateCount = binding.candidates.length;
      }
      if (row.runId && this.store.read(row.runId)) view.runId = row.runId;
      if (row.runIds && row.runIds.length > 0) view.runIds = [...row.runIds];
      return view;
    });
    return { clipsReady: this.clipsScope() && providerOk, sessions };
  }

  /** The one binding-resolution pass both session reads use. */
  private async resolveSessions(): Promise<{ rows: SessionRow[]; providerOk: boolean }> {
    const rows = this.sessions.list();
    if (rows.length === 0) return { rows, providerOk: this.clipsScope() };
    const videos = await this.fetchArchivedVideos();
    if (videos === null) return { rows, providerOk: false };
    for (const row of rows) {
      const fresh = matchVod({ startedAtMs: row.startedAtMs, endedAtMs: row.endedAtMs, streamId: row.streamId }, videos);
      if (row.binding.kind === "bound") {
        // A binding persisted early is no longer final (#796): re-check it
        // against the fresh VOD list under the rebind rules, so a session bound
        // to an incomplete list's sole (wrong) VOD can re-resolve once the real
        // VOD is published or finalized. Rebinding affects future starts only.
        const decision = recheckBound(row, fresh, videos);
        if (decision.action === "rebind") {
          row.binding = decision.binding;
          await this.sessions.updateBinding(row.sessionId, decision.binding);
        } else if (decision.action === "clear") {
          row.binding = decision.surface;
          await this.sessions.updateBinding(row.sessionId, { kind: "unbound" });
        }
        // `keep`: leave the stored binding and do not rewrite the index.
      } else {
        row.binding = fresh;
        if (fresh.kind === "bound") await this.sessions.updateBinding(row.sessionId, fresh);
      }
    }
    return { rows, providerOk: true };
  }

  /** Read one archived session's signals file, or null when it is gone. */
  readSessionSignals(sessionId: string): Promise<HighlightSignals | null> {
    return Promise.resolve(this.sessions.readSignals(sessionId));
  }

  /**
   * The compilation start door (#753 MS-6, design §6.1): one service-level
   * start for the desk, MCP (MS-8), and an agent. Inputs are any mix of
   * recording paths and archived session ids, in the order the person chose
   * them. File sources are built from the recordings; session sources go
   * through the SAME `SessionStore` + `matchVod` binding path `startClipSession`
   * uses, carrying the bound snapshot and muted segments. An unbindable or
   * ambiguous session refuses with its existing reason.
   *
   * Every selected session records this run in its membership list (§8.3), and
   * every vod source is checked for a duplicate `vodId`: two sessions may bind
   * the same VOD only when the caller explicitly confirms it, because that is
   * the case that makes the shortlist merge dedupe moments.
   */
  async startCompilation(input: unknown): Promise<HighlightsRunView> {
    const parsed = parseCompilationInput(input);
    const { sources, sessionIds } = await this.resolveCompilationSources(parsed.sources, parsed.confirmDuplicateVod);
    const manifest = await this.runner.startRunFromSources(sources, async (runId) => {
      for (const sessionId of sessionIds) await this.sessions.updateRunId(sessionId, runId);
    });
    return this.withAwaiting(viewFromManifest(manifest), this.brains());
  }

  /**
   * The one derivation the local compilation and hosted create doors share:
   * file sources from recordings, session sources through the SAME
   * `SessionStore` + `matchVod` binding path, the duplicate-VOD refusal, and the
   * session ids whose membership the caller records.
   */
  private async resolveCompilationSources(
    items: readonly CompilationStartSource[],
    confirmDuplicateVod: boolean,
  ): Promise<{ sources: JobSource[]; sessionIds: string[] }> {
    if (items.length === 0) throw new Error("Choose at least one stream to compile.");
    const sessionIds = items.filter((item): item is Extract<CompilationStartSource, { kind: "session" }> => item.kind === "session").map((item) => item.sessionId);
    const sessionRows = new Map<string, SessionRow>();
    if (sessionIds.length > 0) {
      for (const row of await this.listSessions()) sessionRows.set(row.sessionId, row);
    }
    const broadcasterId = sessionIds.length > 0 ? await this.broadcasterId() : null;
    if (sessionIds.length > 0 && !broadcasterId) {
      throw new Error("The Twitch connection is not available, so these past streams cannot start a compilation.");
    }
    const sources: JobSource[] = [];
    const selectedSessions: string[] = [];
    const vodCounts = new Map<string, number>();
    for (const item of items) {
      if (item.kind === "file") {
        sources.push(this.runner.fileSourceFor(item.path));
        continue;
      }
      const row = sessionRows.get(item.sessionId);
      if (!row) throw new Error("That session could not be found.");
      const source = this.vodSourceFromSessionRow(row, broadcasterId);
      sources.push(source);
      selectedSessions.push(item.sessionId);
      vodCounts.set(source.vodId, (vodCounts.get(source.vodId) ?? 0) + 1);
    }
    const duplicateVod = [...vodCounts.values()].some((count) => count > 1);
    if (duplicateVod && !confirmDuplicateVod) {
      throw new Error("This stream appears twice. Confirm that you want both copies in the compilation, or deselect one.");
    }
    return { sources, sessionIds: selectedSessions };
  }

  /** The vod source a bound session row becomes, with the existing refusals. */
  private vodSourceFromSessionRow(row: SessionRow, broadcasterId: string | null): Extract<JobSource, { kind: "twitch-vod" }> {
    const binding = row.binding;
    if (binding.kind === "unbound") {
      throw new Error("This session has no VOD binding yet, so it cannot start a highlights run.");
    }
    if (binding.kind === "vod-missing") {
      throw new Error(binding.reason);
    }
    if (binding.kind === "ambiguous") {
      throw new Error("Several VODs match this session. Choose the right one before starting a highlights run.");
    }
    if (!broadcasterId) {
      throw new Error("The Twitch connection is not available, so this session cannot start a highlights run.");
    }
    return {
      kind: "twitch-vod",
      vodId: binding.vodId,
      broadcasterId,
      sessionStartedAtMs: row.startedAtMs,
      vodCreatedAtMs: binding.vodCreatedAtMs,
      vodDurationSec: binding.vodDurationSec,
      mutedSegments: binding.mutedSegments,
      ...(binding.title ? { title: binding.title } : {}),
    };
  }

  /**
   * Start a highlights run from an archived session (#443 CP-4), the
   * single-run door. It keeps its return-the-existing-run behavior: a session
   * already pointing at a live run is opened, never duplicated.
   */
  async startClipSession(sessionId: string): Promise<HighlightsRunView> {
    const rows = await this.listSessions();
    const row = rows.find((candidate) => candidate.sessionId === sessionId);
    if (!row) throw new Error("That session could not be found.");
    const binding = row.binding;
    if (binding.kind === "unbound") {
      throw new Error("This session has no VOD binding yet, so it cannot start a highlights run.");
    }
    if (binding.kind === "vod-missing") {
      throw new Error(binding.reason);
    }
    if (binding.kind === "ambiguous") {
      throw new Error("Several VODs match this session. Choose the right one before starting a highlights run.");
    }
    // Idempotent start: a session already pointing at a live run returns it.
    if (row.runId) {
      const existing = this.store.read(row.runId);
      if (existing) return this.withAwaiting(viewFromManifest(existing), this.brains());
    }
    const broadcasterId = await this.broadcasterId();
    if (!broadcasterId) {
      throw new Error("The Twitch connection is not available, so this session cannot start a highlights run.");
    }
    const source: JobSource = {
      kind: "twitch-vod",
      vodId: binding.vodId,
      broadcasterId,
      sessionStartedAtMs: row.startedAtMs,
      vodCreatedAtMs: binding.vodCreatedAtMs,
      vodDurationSec: binding.vodDurationSec,
      mutedSegments: binding.mutedSegments,
      ...(binding.title ? { title: binding.title } : {}),
    };
    const manifest = await this.runner.startRunFromSource(source, (runId) => this.sessions.updateRunId(sessionId, runId));
    return this.withAwaiting(viewFromManifest(manifest), this.brains());
  }

  /** The channel's own Twitch broadcaster id, or null when it cannot be read. Never throws. */
  private async broadcasterId(): Promise<string | null> {
    const provider = this.videos;
    if (!provider) return null;
    try {
      return await provider.broadcasterId();
    } catch {
      return null;
    }
  }

  /** One batched archived-VOD read, or null when it cannot be made. Never throws. */
  private async fetchArchivedVideos(): Promise<ArchivedVideo[] | null> {
    const provider = this.videos;
    if (!provider) return null;
    try {
      const broadcasterId = await provider.broadcasterId();
      if (!broadcasterId) return null;
      return await provider.getArchivedVideos(broadcasterId, 100);
    } catch {
      return null;
    }
  }
}

/** One source's publish-time VOD state (#753 MS-7). */
interface SourceVodState {
  key: string;
  /** Zero-based manifest position, for the human "Stream N" label. */
  index: number;
  source: JobSource;
  displayName: string;
  identification: VodIdentification;
  vodUrl?: string;
}

/** A frame's media source and in-file offset. */
interface SourceFrame {
  source: string;
  offsetSec: number;
}

function readCandidateList(dir: string): ShortlistCandidate[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, "candidates.json"), "utf8")) as { candidates?: ShortlistCandidate[] };
    return Array.isArray(parsed.candidates) ? parsed.candidates : [];
  } catch {
    return [];
  }
}

/** The identity two runs must share to supply taste examples (#903B). */
function tasteSourceKey(source: JobSource): string {
  return source.kind === "file" ? `file:${canonicalRecordingPath(source.path)}` : `vod:${source.vodId}`;
}

/** True when two ranges share more than half of the shorter range. The same rule the span validator uses. */
function rangesShareMoreThanHalf(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  const shared = Math.min(aEnd, bEnd) - Math.max(aStart, bStart);
  if (shared <= 0) return false;
  return shared > Math.min(aEnd - aStart, bEnd - bStart) / 2;
}

/** One labelled taste example, in the prompt's one-line shape. */
function formatTasteExample(label: "Kept" | "Cut", candidate: ShortlistCandidate, segments: readonly ShortlistSegment[]): string {
  const excerpt = transcriptExcerptFor(segments, candidate.startSec, candidate.endSec).replace(/\s+/g, " ").trim();
  const text = excerpt.length > 120 ? `${excerpt.slice(0, 120).trim()}…` : excerpt;
  return `${label}: ${formatClock(candidate.startSec)}–${formatClock(candidate.endSec)} — ${text || "(no transcript)"}`;
}

/** Extracted frame timestamps under `<runDir>/frames`, for the refinement prompt's text evidence. */
function spanFrameTimes(dir: string): number[] {
  try {
    const times: number[] = [];
    for (const name of fs.readdirSync(path.join(dir, "frames"))) {
      const match = /(\d+)\.jpg$/.exec(name);
      if (!match) continue;
      const ms = Number(match[1]);
      if (Number.isFinite(ms)) times.push(ms / 1000);
    }
    return times.sort((a, b) => a - b);
  } catch {
    return [];
  }
}

/** A run's transcript segments on its own timeline. A missing file is no transcript, never a crash. */
function readTranscriptSegments(file: string): ShortlistSegment[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { segments?: ShortlistSegment[] };
    return Array.isArray(parsed.segments) ? parsed.segments : [];
  } catch {
    return [];
  }
}

/** Source identity (§8.1): two file sources are the same when their paths are equal; two twitch-vod sources when their vodIds are equal. */
function sameSourceIdentity(a: JobSource, b: JobSource): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "file") return a.path === (b as Extract<JobSource, { kind: "file" }>).path;
  return a.vodId === (b as Extract<JobSource, { kind: "twitch-vod" }>).vodId;
}

/** The identity string §8.1 uses for assembly's distinct-source rule. */
function sourceIdentityKey(source: JobSource): string {
  return source.kind === "file" ? `file:${source.path}` : `vod:${source.vodId}`;
}

/** Whether `child` is strictly inside `dir` (a descendant, not the directory itself). */
function isPathWithin(child: string, dir: string): boolean {
  const rel = path.relative(dir, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** An entry's first collection position in the collection list, or Infinity for Unsorted. */
function firstCollectionOrder(entry: PoolEntry, order: ReadonlyMap<string, number>): number {
  let best = Number.POSITIVE_INFINITY;
  for (const collectionId of entry.collectionIds) {
    const position = order.get(collectionId);
    if (position !== undefined && position < best) best = position;
  }
  return best;
}

/** Copy one artifact when the origin still has it; a missing file simply leaves the target to re-derive it. */
async function copyIfPresent(from: string, to: string): Promise<void> {
  try {
    if (!fs.existsSync(from)) return;
    await fs.promises.copyFile(from, to);
  } catch {
    // A vanished origin artifact is skipped, never an assembly failure.
  }
}

/** Write one small JSON artifact, creating its directory. */
function writeArtifact(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

/** A persisted candidate list, or an empty list when absent or malformed. */
function readCandidateFile(file: string): ShortlistCandidate[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { candidates?: ShortlistCandidate[] };
    return Array.isArray(parsed.candidates) ? parsed.candidates : [];
  } catch {
    return [];
  }
}

/** The longest a collection name may be. */
const COLLECTION_NAME_MAX = 120;

/** Validate a collection name: non-empty after trimming, capped. */
function collectionName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new Error("Give the collection a name.");
  return name.slice(0, COLLECTION_NAME_MAX);
}

/** A saved target override: null clears it; a finite number is whole minutes, clamped; malformed clears too. */
function targetMinutes(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(numeric)) return null;
  return Math.min(HIGHLIGHTS_TARGET_DURATION_MAX, Math.max(0, Math.trunc(numeric)));
}

/**
 * Parse the compilation start door's input into an ordered source list.
 * Accepts the typed object, a plain array of paths/ids, or an array of typed
 * source items. A bare numeric string is an archived session id (session ids
 * are their started-at milliseconds); any other string is a recording path.
 * Exact duplicates are dropped, preserving the first occurrence.
 */
function parseCompilationInput(input: unknown): { sources: CompilationStartSource[]; confirmDuplicateVod: boolean } {
  const items: unknown[] = [];
  let confirmDuplicateVod = false;
  if (Array.isArray(input)) {
    items.push(...input);
  } else if (input && typeof input === "object") {
    const row = input as Record<string, unknown>;
    if (Array.isArray(row.sources)) items.push(...row.sources);
    if (Array.isArray(row.recordings)) items.push(...row.recordings);
    if (Array.isArray(row.sessions)) items.push(...row.sessions.map((sessionId) => ({ kind: "session", sessionId })));
    confirmDuplicateVod = row.confirmDuplicateVod === true;
  }
  const sources: CompilationStartSource[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const parsed = parseCompilationSource(item);
    if (!parsed) continue;
    const identity = parsed.kind === "file" ? `file:${parsed.path}` : `session:${parsed.sessionId}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    sources.push(parsed);
  }
  return { sources, confirmDuplicateVod };
}

function parseCompilationSource(item: unknown): CompilationStartSource | null {
  if (typeof item === "string") {
    const value = item.trim();
    if (!value) return null;
    return /^\d+$/.test(value) ? { kind: "session", sessionId: value } : { kind: "file", path: value };
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const row = item as Record<string, unknown>;
  if (row.kind === "file" && typeof row.path === "string" && row.path.trim()) {
    return { kind: "file", path: row.path.trim() };
  }
  if (row.kind === "session" && typeof row.sessionId === "string" && row.sessionId.trim()) {
    return { kind: "session", sessionId: row.sessionId.trim() };
  }
  if (typeof row.path === "string" && row.path.trim()) return { kind: "file", path: row.path.trim() };
  if (typeof row.sessionId === "string" && row.sessionId.trim()) return { kind: "session", sessionId: row.sessionId.trim() };
  return null;
}

/** The transcript text overlapping one pick, joined as the review's snippet. */
function transcriptSnippet(segments: readonly ShortlistSegment[], startSec: number, endSec: number): string {
  return segments
    .filter((segment) => segment.end > startSec && segment.start < endSec)
    .map((segment) => segment.text.trim())
    .filter((text) => text !== "")
    .join(" ");
}

/** Round a duration to millisecond precision for a view. */
function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** The brain a settings block saved for a step, with no default settled. Undefined when it saved none. */
function savedBrain(settings: HighlightsSettings, step: HighlightsAgentStep): HighlightsBrain | undefined {
  return step === "selection" ? settings.selectionBrain : settings.titlingBrain;
}

/** The strings in a submitted list. Anything else in it is left out, as the shared validator would leave it out anyway. */
function stringItems(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * One agent span row in the shape the shared span validator reads. The agent
 * door shapes; `validateProposedSpans` judges. A row that is not an object is
 * shaped as an unusable range, so the agent gets a named fault rather than a
 * silent drop.
 */
function agentSpanInputs(value: readonly unknown[]): { startSec: number; endSec: number; reason: string }[] {
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { startSec: NaN, endSec: NaN, reason: "" };
    const row = item as Record<string, unknown>;
    return {
      startSec: typeof row.startSec === "number" && Number.isFinite(row.startSec) ? row.startSec : NaN,
      endSec: typeof row.endSec === "number" && Number.isFinite(row.endSec) ? row.endSec : NaN,
      reason: typeof row.reason === "string" ? row.reason : "",
    };
  });
}

function readTranscript(dir: string, file = "transcript.json"): ShortlistSegment[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as { segments?: unknown };
    if (!Array.isArray(parsed.segments)) return [];
    const segments: ShortlistSegment[] = [];
    for (const item of parsed.segments) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      if (typeof row.start !== "number" || !Number.isFinite(row.start)) continue;
      if (typeof row.end !== "number" || !Number.isFinite(row.end)) continue;
      if (typeof row.text !== "string") continue;
      segments.push({ start: row.start, end: row.end, text: row.text, words: readWords(row.words) });
    }
    return segments;
  } catch {
    return [];
  }
}

/** A segment's word-level timings. A malformed or absent list is empty, never a lost segment. */
function readWords(value: unknown): ShortlistWord[] {
  if (!Array.isArray(value)) return [];
  const words: ShortlistWord[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.start !== "number" || !Number.isFinite(row.start)) continue;
    if (typeof row.end !== "number" || !Number.isFinite(row.end)) continue;
    if (typeof row.word !== "string") continue;
    words.push({ start: row.start, end: row.end, word: row.word });
  }
  return words;
}
