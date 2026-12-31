/**
 * The highlights job runner. It advances a run through the pipeline (source →
 * transcribe → scan → shortlist), checkpoints the manifest after every
 * transition and on progress heartbeats, and always lands a delivery report —
 * success, partial, failed, cancelled, or interrupted. Silence is the one
 * outcome that must not happen.
 */

import fs from "node:fs";
import path from "node:path";
import { buildShortlist, offsetSegment } from "../../shared/highlights-shortlist";
import type { ShortlistLoudness, ShortlistSegment, ShortlistSilence, ShortlistCandidate } from "../../shared/highlights-shortlist";
import {
  clipShortlistInputAtContentStart,
  contentStartAt,
  contentStartLine,
  excludeCandidatesBeforeContentStart,
  type ContentStartRecord,
} from "../../shared/highlights-content-start";
import { mapSignalsToRecording, parseHighlightSignals, signalsOverlapRecording, type HighlightSignals } from "../../shared/highlights-signals";
import { mappedSessionSignals as mappedVodSignals } from "./vod-signals";
import type { HighlightsSettings, JobManifest, JobSource, RunReport, RunSource, StepRecord } from "../../shared/highlights";
import { concatList, intermediateArgs, normalizedIntermediateArgs, type RenderSpec, type RenderSpecSource } from "../../shared/highlights-render";
import { snapPickRange } from "../../shared/highlights-snap";
import { canonicalSourceKey, normalizeSourceKey } from "../../shared/highlights-source-key";
import { HEARTBEAT_MS, closeClipsForSources, type HighlightsJobStoreSeam } from "./job-store";
import type { MediaRunner } from "./media";
import { transcriptionChunkArgs, transcriptionPrepArgs } from "./media";
import { runIndexRow, type FinishedManifest, type HighlightsRunIndex } from "./run-index";
import { concatReel, loudnormTwoPass } from "./render";
import { scanSignals } from "./scan";
import { readSelection } from "./selection";
import { previewNameForPick, type HighlightPick } from "../../shared/highlights-selection";
import { formatYmd, primarySourceOf, sourceDisplayName, sourceNameOf, sourceStartMsOf, sourceTitleOf, sourcesOf } from "./source";
import { contentStartForSource } from "./content-start";
import { sourceArtifactDir, sourceForKey } from "./source-artifacts";
import { pickingDecisionLine, type HighlightsPickingDecision } from "../../shared/highlights-picking";
import {
  CLIPS_CONFIRM_BUDGET_MS,
  CLIPS_CREATE_429_BACKOFF_MS,
  CLIPS_CREATE_429_MAX_RETRIES,
  CLIPS_CREATE_INTERVAL_MS,
  CLIPS_DOWNLOAD_WINDOW_MS,
  CLIPS_POLL_INTERVAL_MS,
  clipMatchesTile,
  clipPublicUrl,
  clipReadinessRefusal,
  downloadClipUrl,
  durationWithinTolerance,
  formatClipClock,
  isClipRateLimitError,
  planPickMedia,
  planTiles,
  readSegmentMap,
  RECONCILE_CLOCK_SLACK_MS,
  resolveClipEditor,
  writeSegmentMap,
  type ClipsProvider,
  type ClipTile,
  type MediaRange,
  type PickMediaPlan,
  type SegmentMap,
  type SegmentRecord,
} from "./clips";
import { DEFAULT_RENDER_SOURCE, ensureRenderSpec } from "./render-spec";
import type { WhisperCode, WhisperHelper, WhisperProgress } from "./whisper-helper";
import type { WhisperModelName } from "../../shared/whisper-release";
import type { ClipDownload, HelixClip } from "../twitch/helix";

/**
 * The presence seam the runner needs. `WhisperRuntime` satisfies it. Job time
 * only asks questions here: the environment and the model are resolved at
 * setup time, so the runner never provisions and never downloads.
 */
export interface WhisperProvisioner {
  isInstalled(): boolean;
  modelPresent(model: WhisperModelName): boolean;
}

export interface HighlightsRunnerDeps {
  store: HighlightsJobStoreSeam;
  media: MediaRunner;
  whisper: WhisperHelper;
  /** Provisions the Python environment before the transcribe step. */
  runtime?: WhisperProvisioner;
  settings: () => HighlightsSettings;
  /** Recording-relative zero for signals. Default derives from the file's birth/mtime. */
  sourceStartMs?: (sourcePath: string) => number;
  /**
   * Read one archived session's signals, for a twitch-vod run's signals-only
   * prep (#443 CP-4). null when the session or its signals file is gone.
   */
  sessionSignals?: (sessionId: string) => HighlightSignals | null;
  now?: () => number;
  schedule?: (ms: number, fn: () => void) => () => void;
  /** Live-hang budget for a single step. A step over this aborts its child and fails. */
  stepTimeoutMs?: number;
  /** The run index (#485). A run that ends here is put in it. */
  index?: HighlightsRunIndex;
  /** App log for stage transitions. No secrets, no transcript text. */
  log?: (message: string) => void;
  /** The clips-provider surface for the twitch-vod clips phase (#443 CP-5). */
  clips?: ClipsProvider;
  /** One GET, for downloading signed clip URLs (https only). Tests inject a fake. */
  fetchImpl?: typeof fetch;
  /** A cancellable pause, used between clip confirm/download polls. Tests inject a fake. */
  delayMs?: (ms: number, signal: AbortSignal) => Promise<void>;
  /**
   * The run's picker decision (#938). The service supplies it from the one
   * shared decision function; the runner logs it and chooses whether the
   * heuristic scan/shortlist steps run. Absent means today's script pipeline.
   */
  pickingDecision?: (manifest: JobManifest) => HighlightsPickingDecision;
}

const DEFAULT_STEP_TIMEOUT_MS = 30 * 60 * 1000;

/** The transcribe step works in chunks of this many seconds of `audio.wav`. */
export const TRANSCRIBE_CHUNK_SEC = 300;

/** The per-source per-tile transcription cache file (#803). */
const CLIP_TILES_TRANSCRIPT_FILE = "clip-tiles-transcript.json";

type WorkStep = "source" | "transcribe" | "scan" | "shortlist" | "clips" | "review" | "render";

/** What a step produced. `detail` lands on the done step record for a step that ends without doing its usual work. */
interface StepOutcome {
  artifact?: string;
  detail?: string;
  /**
   * Per-source artifacts, keyed `"<step>:<sourceKey>"`, merged into the report's
   * artifacts map alongside the single `artifact` (multi-source runs only).
   */
  artifacts?: Record<string, string>;
  /**
   * The run's transcript-degradation state, resolved by the transcribe and
   * clips steps. `noTranscript` is true when every source lacks a transcript;
   * `sources` lists the degraded source keys (empty clears the field).
   */
  transcript?: { noTranscript: boolean; sources: string[] };
}

/**
 * The transcription helper codes that mean transcription is unavailable on
 * this machine, not that the recording is broken. "audio", "unsafe",
 * "internal", and "protocol" stay hard failures: they mean the recording or
 * the helper contract failed, so degrading would hide a real problem. "busy"
 * is not a degradation case either; it is a transient call that can be retried.
 */
const TRANSCRIPTION_UNAVAILABLE_CODES: ReadonlySet<WhisperCode> = new Set(["stalled", "model", "env"]);

/** The done step's detail, and the run log line's sentence, for a signals-only run. */
const SIGNALS_ONLY_DETAIL = "Skipped: transcription unavailable — signals only.";
const SIGNALS_ONLY_SUMMARY = "The run finished without a transcript (transcription was unavailable), so candidates were built from activity signals alone.";

/** The done step's detail for the two heuristic steps LLM-first mode stands down (#938). */
export const LLM_SKIPPED_DETAIL = "Skipped: the model picks from the transcript.";

/** The done step's detail when only some sources degraded: names them, never the whole run. */
function someDegradedDetail(names: string[]): string {
  return `Transcription unavailable for ${names.join(", ")} — signals only for those sources.`;
}

/** Apply a step's transcript-degradation state onto the manifest, clearing fields when the state is empty. */
function applyTranscriptState(manifest: JobManifest, transcript: StepOutcome["transcript"] | undefined): JobManifest {
  if (!transcript) return manifest;
  const next = { ...manifest };
  if (transcript.noTranscript) next.noTranscript = true;
  else delete next.noTranscript;
  if (transcript.sources.length > 0) next.noTranscriptSources = transcript.sources;
  else delete next.noTranscriptSources;
  return next;
}

class StepError extends Error {
  /** The helper failure code this step failed with, when it has one. */
  readonly code?: WhisperCode;

  constructor(message: string, code?: WhisperCode) {
    super(message);
    this.name = "StepError";
    this.code = code;
  }
}

export function signalsPathFor(sourcePath: string): string {
  return `${sourcePath}.signals.json`;
}

export class HighlightsRunner {
  private readonly store: HighlightsJobStoreSeam;
  private readonly media: MediaRunner;
  private readonly whisper: WhisperHelper;
  private readonly runtime: WhisperProvisioner | null;
  private readonly settings: () => HighlightsSettings;
  private readonly sourceStart: (sourcePath: string) => number;
  private readonly sessionSignals: ((sessionId: string) => HighlightSignals | null) | null;
  private readonly now: () => number;
  private readonly schedule: (ms: number, fn: () => void) => () => void;
  private readonly stepTimeoutMs: number;
  private readonly index: HighlightsRunIndex | null;
  private readonly log: (message: string) => void;
  private readonly clips: ClipsProvider | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly delayMs: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly pickingDecision: (manifest: JobManifest) => HighlightsPickingDecision;
  private readonly controllers = new Map<string, AbortController>();
  /**
   * Scheduled post-step sequences per run (#443 CP-5 Major 2 + SB2): the tail
   * sequence for the run, keyed by its step list. A concurrent call with the
   * IDENTICAL sequence joins the tail's promise; a call with a different
   * sequence chains after the tail settles and then runs its own steps, so two
   * sequences for a run never execute concurrently (and no caller's work is
   * silently dropped by joining the wrong sequence).
   */
  private readonly inFlight = new Map<string, { key: string; promise: Promise<JobManifest> }>();

  constructor(deps: HighlightsRunnerDeps) {
    this.store = deps.store;
    this.media = deps.media;
    this.whisper = deps.whisper;
    this.runtime = deps.runtime ?? null;
    this.settings = deps.settings;
    this.sourceStart = deps.sourceStartMs ?? defaultSourceStart;
    this.sessionSignals = deps.sessionSignals ?? null;
    this.now = deps.now ?? (() => Date.now());
    this.schedule = deps.schedule ?? defaultSchedule;
    this.stepTimeoutMs = deps.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
    this.index = deps.index ?? null;
    this.log = deps.log ?? (() => undefined);
    this.clips = deps.clips;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.delayMs = deps.delayMs ?? defaultDelay;
    this.pickingDecision = deps.pickingDecision ?? (() => ({ mode: "script", reason: "no-model-connected" }));
  }

  startRun(sourcePath: string): Promise<JobManifest> {
    const startMs = this.sourceStart(sourcePath);
    return this.startRunFromSource({ kind: "file", path: sourcePath, startMs });
  }

  /** The file source a start door would build for a recording path (the one derivation of its start time). */
  fileSourceFor(sourcePath: string): Extract<JobSource, { kind: "file" }> {
    return { kind: "file", path: sourcePath, startMs: this.sourceStart(sourcePath) };
  }

  /**
   * Create and run a compilation from an ordered source list (#753 MS-6). The
   * first source is the primary; prep is exactly the single-source pipeline,
   * looped per source. `onCreated` runs with the new run id before prep begins,
   * so a caller can record session membership or seed the run's selection.
   */
  startRunFromSources(sources: JobSource[], onCreated?: (runId: string) => Promise<void> | void): Promise<JobManifest> {
    if (sources.length === 0) return Promise.reject(new Error("Choose at least one stream to compile."));
    const controller = new AbortController();
    return this.store.createRunFromSources(sources).then((manifest) => {
      this.controllers.set(manifest.runId, controller);
      this.log(`highlights run started: ${manifest.runId} (${sources.map(sourceNameOf).join(", ")})`);
      const prepared = onCreated ? Promise.resolve(onCreated(manifest.runId)) : Promise.resolve();
      return prepared.then(() => this.execute(manifest, controller.signal)).finally(() => {
        this.controllers.delete(manifest.runId);
      });
    });
  }

  /**
   * Create and run a run from an arbitrary source (a file or a twitch-vod).
   * `onCreated` runs with the new run id before prep begins, so a caller can
   * record the link (e.g. a session row) while the run is still being created.
   */
  startRunFromSource(source: JobSource, onCreated?: (runId: string) => Promise<void> | void): Promise<JobManifest> {
    const controller = new AbortController();
    return this.store.createRun(source).then((manifest) => {
      this.controllers.set(manifest.runId, controller);
      this.log(`highlights run started: ${manifest.runId} (${sourceNameOf(source)})`);
      const prepared = onCreated ? Promise.resolve(onCreated(manifest.runId)) : Promise.resolve();
      return prepared.then(() => this.execute(manifest, controller.signal)).finally(() => {
        this.controllers.delete(manifest.runId);
      });
    });
  }

  /**
   * Start a run and resolve with its id as soon as the manifest is created,
   * while execution continues in the background. The desk uses this so it can
   * select the new run by id the moment it exists, without waiting for the
   * (possibly minutes-long) prep to finish. The run's ending is still recorded
   * in the manifest and read back through the list.
   */
  startRunId(sourcePath: string): Promise<string> {
    const controller = new AbortController();
    const startMs = this.sourceStart(sourcePath);
    return this.store.createRun({ kind: "file", path: sourcePath, startMs }).then((manifest) => {
      this.controllers.set(manifest.runId, controller);
      this.log(`highlights run started: ${manifest.runId} (${path.basename(sourcePath)})`);
      void this.execute(manifest, controller.signal)
        .catch((err: unknown) => this.log(`highlights run failed while running: ${err instanceof Error ? err.message : String(err)}`))
        .finally(() => {
          this.controllers.delete(manifest.runId);
        });
      return manifest.runId;
    });
  }

  /**
   * Re-run the failed or interrupted step and continue. A failed step wins, as
   * before; an interrupted run with no failed step resumes at the step named in
   * its report (`failedStep`). Completed steps are skipped either way.
   */
  retryStep(runId: string): Promise<JobManifest> {
    const manifest = this.store.read(runId);
    if (!manifest) return Promise.reject(new Error("That run could not be found."));
    if (!manifest.report) {
      this.log(`highlights retry started: ${runId}`);
      return this.resume(manifest);
    }
    const linear: WorkStep[] = ["source", "transcribe", "scan", "shortlist"];
    const failed = linear.find((step) => manifest.steps[step].status === "failed");
    const interrupted = manifest.report.status === "interrupted" ? interruptedWorkStep(manifest.report.failedStep) : undefined;
    const resumeStep = failed ?? interrupted;
    if (!resumeStep) return Promise.resolve(manifest);
    this.log(`highlights retry started: ${runId}`);
    const controller = new AbortController();
    this.controllers.set(runId, controller);
    const resumed: JobManifest = { ...manifest, report: undefined, step: resumeStep, steps: { ...manifest.steps, [resumeStep]: { status: "pending" } } };
    return this.execute(resumed, controller.signal).finally(() => {
      this.controllers.delete(runId);
    });
  }

  /**
   * The explicit script-picker fallback (#938). Re-open the scan and shortlist
   * steps that LLM-first mode skipped and run them, with the run's
   * `scriptFallback` flag set so the shared decision reports
   * `user-chose-script-after-failure`. Nothing calls this automatically; the
   * page offers it only after a model failure, on the person's deliberate
   * action.
   */
  runScriptPicker(runId: string): Promise<JobManifest> {
    const manifest = this.store.read(runId);
    if (!manifest) return Promise.reject(new Error("That run could not be found."));
    const controller = new AbortController();
    this.controllers.set(runId, controller);
    const reopened: JobManifest = {
      ...manifest,
      report: undefined,
      scriptFallback: true,
      step: "scan",
      steps: { ...manifest.steps, scan: { status: "pending" }, shortlist: { status: "pending" } },
    };
    this.log(`highlights script picker chosen for ${runId}`);
    return this.store.write(reopened)
      .then(() => this.execute(this.store.read(runId) ?? reopened, controller.signal))
      .finally(() => {
        this.controllers.delete(runId);
      });
  }

  cancel(runId: string): Promise<JobManifest> {
    this.controllers.get(runId)?.abort();
    const manifest = this.store.read(runId);
    if (!manifest) return Promise.reject(new Error("That run could not be found."));
    // A run is still live while prep is running (no report) or while a
    // post-report step (the clips phase, review, render) is in flight. Only a
    // run with a report and no running step has already finished.
    const hasRunningStep = Object.values(manifest.steps).some((record) => record.status === "running");
    if (manifest.report && !hasRunningStep) return Promise.resolve(manifest);
    return this.finish(manifest, manifest.report?.artifacts ?? {}, "cancelled", "This run was cancelled.", manifest.step, "Cancelled by the user.");
  }

  /**
   * Run the `review` step: render each pick to a playable preview. The service
   * has already moved the review state to `in-review`; this only advances the
   * step records. For a twitch-vod run the clips phase runs first, as the first
   * long-running phase of the review call, before previews.
   */
  startReview(runId: string): Promise<JobManifest> {
    return this.runPostSequence(runId, (manifest) =>
      sourcesOf(manifest).some((runSource) => runSource.source.kind === "twitch-vod") ? ["clips", "review"] : ["review"],
    );
  }

  /**
   * Run the `render` step: assemble the reel. On success the delivery report
   * gains the reel artifact; the service moves the review state to `rendered`.
   * A failure leaves the step failed and the run's success report untouched, so
   * it can be retried. For a twitch-vod run the clips phase re-ensures before
   * rendering (a pick changed after review still gets its media).
   */
  renderFinal(runId: string): Promise<JobManifest> {
    return this.runPostSequence(runId, (manifest) =>
      sourcesOf(manifest).some((runSource) => runSource.source.kind === "twitch-vod") ? ["clips", "render"] : ["render"],
    );
  }

  /**
   * Run a post-step sequence under one controller, serializing concurrent
   * sequences for the same run (#443 CP-5 Major 2 + SB2). A call whose step
   * sequence is identical to the scheduled tail joins it (the same promise,
   * so a segment is still created exactly once); a call with a different
   * sequence chains after the tail settles — success, failure, or abort —
   * and then runs its own steps under a fresh controller and manifest. The
   * bookkeeping entry is removed on every settle path, but only when it is
   * still the tail, so a chained sequence is never deleted early and no
   * entry leaks once the last sequence settles.
   */
  private runPostSequence(runId: string, stepsFor: (manifest: JobManifest) => Array<"clips" | "review" | "render">): Promise<JobManifest> {
    const manifest = this.store.read(runId);
    if (!manifest) return Promise.reject(new Error("That run could not be found."));
    const steps = stepsFor(manifest);
    const key = steps.join(",");
    const existing = this.inFlight.get(runId);
    if (existing && existing.key === key) return existing.promise;
    const runOwn = async (): Promise<JobManifest> => {
      const current = this.store.read(runId);
      if (!current) throw new Error("That run could not be found.");
      const controller = new AbortController();
      this.controllers.set(runId, controller);
      try {
        return await this.runPostSteps(runId, current, steps, controller.signal);
      } finally {
        if (this.controllers.get(runId) === controller) this.controllers.delete(runId);
      }
    };
    const promise = existing ? existing.promise.then(runOwn, runOwn) : runOwn();
    const entry = { key, promise };
    this.inFlight.set(runId, entry);
    const cleanup = (): void => {
      if (this.inFlight.get(runId) === entry) this.inFlight.delete(runId);
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  /** Run a sequence of post-report steps under one controller. */
  private async runPostSteps(runId: string, manifest: JobManifest, steps: Array<"clips" | "review" | "render">, runSignal: AbortSignal): Promise<JobManifest> {
    let current = manifest;
    for (const step of steps) {
      const next = await this.executePostStep(current, step, runSignal);
      current = this.store.read(runId) ?? next;
      // A discard during the previous step stops the rest of the sequence: a
      // discarded run must never be written back into existence (#785).
      if (this.store.isTombstoned(runId)) break;
    }
    return current;
  }

  private async executePostStep(manifest: JobManifest, step: "clips" | "review" | "render", runSignal: AbortSignal): Promise<JobManifest> {
    const started = this.now();
    const runId = manifest.runId;
    // Same per-step controller as `runStep`: the timeout and a step failure
    // abort the step's real child work, and the run-level cancel is forwarded.
    const stepController = new AbortController();
    const forwardRunAbort = () => stepController.abort();
    if (runSignal.aborted) stepController.abort();
    else runSignal.addEventListener("abort", forwardRunAbort, { once: true });

    let current: JobManifest = {
      ...manifest,
      step,
      heartbeat: started,
      steps: { ...manifest.steps, [step]: { status: "running", startedAt: started } },
    };
    await this.store.write(current);
    this.log(`highlights step started: ${step}`);

    let stopHeartbeat: (() => Promise<void>) | null = null;
    try {
      stopHeartbeat = this.armHeartbeat(runId);
      // The clips step re-arms its timeout per source (mirroring the prep
      // loop), so it is not wrapped in the step-level timeout; review and
      // render keep the single step-level budget.
      const outcome = step === "clips"
        ? await this.performStep(step, runId, stepController.signal)
        : await this.withTimeout(
          step,
          () => this.performStep(step, runId, stepController.signal),
          stepController,
          // #839: a render timeout names the source(s) whose media it was
          // working on, so a multi-source failure is attributable without logs.
          step === "render" ? this.runSourcesLabel(manifest) : undefined,
        );
      // Quiesce the heartbeat before the terminal write: a tick that read the
      // still-running manifest must not queue behind this write and undo it.
      await stopHeartbeat();
      const now = this.now();
      const base: JobManifest = {
        ...current,
        step,
        heartbeat: now,
        steps: { ...current.steps, [step]: { status: "done", startedAt: started, endedAt: now, ...(outcome.detail ? { detail: outcome.detail } : {}) } },
      };
      const done = applyTranscriptState(base, outcome.transcript);
      if (step === "render" && outcome.artifact) done.report = this.renderReport(current, outcome.artifact);
      await this.store.write(done);
      this.log(`highlights step done: ${step}${outcome.detail ? `: ${outcome.detail}` : ""}`);
      return done;
    } catch (err) {
      await stopHeartbeat?.();
      if (runSignal.aborted) {
        // The run-level cancel is forwarded: land the same terminal `cancelled`
        // record the `cancel` method writes, so the two paths are idempotent.
        return this.finish(current, current.report?.artifacts ?? {}, "cancelled", "This run was cancelled.", step, "Cancelled by the user.");
      }
      const reason = err instanceof Error ? err.message : "The step failed.";
      this.log(`highlights step failed: ${step}: ${reason}`);
      const failed: JobManifest = {
        ...current,
        heartbeat: this.now(),
        steps: { ...current.steps, [step]: { status: "failed" as const, startedAt: started, endedAt: this.now(), detail: reason } },
      };
      await this.store.write(failed);
      return failed;
    } finally {
      stepController.abort();
      runSignal.removeEventListener("abort", forwardRunAbort);
      await stopHeartbeat?.();
    }
  }

  /** The display label for a run's sources, used by the render timeout (#839). */
  private runSourcesLabel(manifest: JobManifest): string {
    const names = sourcesOf(manifest).map((runSource) => sourceDisplayName(runSource.source));
    return names.length === 0 ? "this run" : names.join(", ");
  }

  /** The render step's success report: the reel artifact. */
  private renderReport(manifest: JobManifest, reelPath: string): RunReport {
    const artifacts: Record<string, string> = manifest.report?.artifacts ? { ...manifest.report.artifacts } : {};
    artifacts.reel = reelPath;
    return {
      status: "success",
      summary: "The run finished and rendered its reel.",
      artifacts,
      finishedAt: this.now(),
    };
  }

  private resume(manifest: JobManifest): Promise<JobManifest> {
    const controller = new AbortController();
    this.controllers.set(manifest.runId, controller);
    return this.execute(manifest, controller.signal).finally(() => {
      this.controllers.delete(manifest.runId);
    });
  }

  private async execute(manifest: JobManifest, signal: AbortSignal): Promise<JobManifest> {
    // The creation callback may have written to the run before prep begins
    // (a pool-assembled compilation's marker and seeded selection, #966), so
    // start from the stored manifest when it is readable.
    const stored = this.store.read(manifest.runId);
    let current: JobManifest = stored ? { ...stored } : { ...manifest };
    const artifacts: Record<string, string> = current.report?.artifacts ? { ...current.report.artifacts } : {};
    // #934: one content-start boundary per run, recorded before any picker
    // sees the material. A retry keeps the recorded boundary so picks cannot
    // move under a setting changed after the run began.
    current = await this.recordContentStart(current);
    // #938: the run's picker is decided once, here, and logged with its
    // reason. LLM-first runs never touch the heuristic picker: source and
    // transcribe still run (the transcript is how the model reads the
    // stream), while scan and shortlist stand down. A user's recorded script
    // fallback always wins.
    const decision = this.pickingDecision(current);
    this.log(pickingDecisionLine(decision));
    const work: WorkStep[] = decision.mode === "llm"
      ? ["source", "transcribe"]
      : ["source", "transcribe", "scan", "shortlist"];
    for (const step of work) {
      if (signal.aborted) return this.finish(current, artifacts, "cancelled", "This run was cancelled.", step, "Cancelled by the user.");
      if (current.steps[step].status === "done") continue;
      const result = await this.runStep(current, step, signal);
      if (result.artifact) artifacts[step] = result.artifact;
      if (result.artifacts) Object.assign(artifacts, result.artifacts);
      current = result.manifest;
      if (current.report) {
        // Carry the artifacts of steps that finished before this one failed.
        const report = { ...current.report, artifacts: { ...current.report.artifacts, ...artifacts } };
        current = { ...current, report };
        await this.store.write(current);
        return current;
      }
    }
    if (decision.mode === "llm") {
      current = await this.closeHeuristicSteps(current);
    }
    const quiet = readCandidates(path.join(this.store.dirOf(current.runId), "candidates.json")) === 0;
    // #966: an assembled compilation's selection is already final. Its summary
    // says what was built; it never invites a model to pick from the transcript.
    const assembledCount = current.assembledFromPool === true
      ? current.assembledPicks?.length ?? readSelection(this.store.dirOf(current.runId)).picks.length
      : 0;
    const summary = current.assembledFromPool === true
      ? `The compilation was assembled from ${assembledCount} selected saved moment${assembledCount === 1 ? "" : "s"}. It's ready to review and render.`
      : decision.mode === "llm"
        ? "The run finished and is ready for the model to pick its clips from the transcript."
        : quiet
          ? "The run finished. The stream was quiet, so there are no candidates."
          : current.noTranscript
            ? SIGNALS_ONLY_SUMMARY
            : "The run finished and produced its shortlist.";
    return this.finish(current, artifacts, "success", summary, undefined, "");
  }

  /**
   * Resolve and record this run's #934 content-start boundary. The observed
   * session start (when the recording began before the stream went live) wins;
   * otherwise the saved lead-in skip applies; otherwise none. The value is
   * written on the manifest and logged with its source and value. A manifest
   * that already carries one keeps it unchanged.
   */
  private async recordContentStart(manifest: JobManifest): Promise<JobManifest> {
    if (manifest.contentStart) {
      this.log(contentStartLine(manifest.contentStart));
      return manifest;
    }
    const primary = primarySourceOf(manifest);
    const primarySource = manifest.sources[0];
    const sourceDir = sourceArtifactDir(this.store.dirOf(manifest.runId), manifest.sources, primarySource?.key ?? "s1");
    const durationSec = primary.kind === "twitch-vod"
      ? primary.vodDurationSec
      : readDuration(path.join(sourceDir, "probe.json"));
    const record = contentStartForSource(primary, durationSec, this.settings().leadInSkipSec ?? 0);
    this.log(contentStartLine(record));
    const next: JobManifest = { ...manifest, contentStart: record };
    await this.store.write(next);
    return next;
  }

  /**
   * Record the two heuristic steps LLM-first mode skipped as done with an
   * honest detail (#938). They stay retryable through the explicit script
   * fallback, which resets them to pending.
   */
  private async closeHeuristicSteps(manifest: JobManifest): Promise<JobManifest> {
    const now = this.now();
    const done = (): StepRecord => ({
      status: "done",
      startedAt: now,
      endedAt: now,
      detail: LLM_SKIPPED_DETAIL,
    });
    const next: JobManifest = {
      ...manifest,
      step: "shortlist",
      heartbeat: now,
      steps: {
        ...manifest.steps,
        scan: manifest.steps.scan.status === "done" ? manifest.steps.scan : done(),
        shortlist: manifest.steps.shortlist.status === "done" ? manifest.steps.shortlist : done(),
      },
    };
    await this.store.write(next);
    return next;
  }

  private async runStep(manifest: JobManifest, step: WorkStep, runSignal: AbortSignal): Promise<{ manifest: JobManifest; artifact?: string; artifacts?: Record<string, string> }> {
    const started = this.now();
    const runId = manifest.runId;
    // Per-step controller: a step failure aborts this so the step's child work
    // (ffmpeg, the whisper helper) actually stops, rather than only rejecting
    // the runner's promise. The run-level cancel signal is forwarded onto it
    // too. Each source's work runs under its OWN child controller (linked to
    // this one), so the timeout budget re-arms per source.
    const stepController = new AbortController();
    const forwardRunAbort = () => stepController.abort();
    if (runSignal.aborted) stepController.abort();
    else runSignal.addEventListener("abort", forwardRunAbort, { once: true });

    let current: JobManifest = {
      ...manifest,
      step,
      heartbeat: started,
      steps: { ...manifest.steps, [step]: { status: "running", startedAt: started } },
    };
    await this.store.write(current);
    this.log(`highlights step started: ${step}`);

    let stopHeartbeat: (() => Promise<void>) | null = null;
    try {
      stopHeartbeat = this.armHeartbeat(runId);
      const outcome = await this.performPrepStep(step, runId, stepController.signal);
      // Quiesce the heartbeat before the terminal write so a late tick cannot
      // overwrite the finished step record.
      await stopHeartbeat();
      const now = this.now();
      const base: JobManifest = {
        ...current,
        step,
        heartbeat: now,
        steps: { ...current.steps, [step]: { status: "done", startedAt: started, endedAt: now, ...(outcome.detail ? { detail: outcome.detail } : {}) } },
      };
      const done = applyTranscriptState(base, outcome.transcript);
      await this.store.write(done);
      this.log(`highlights step done: ${step}${outcome.detail ? `: ${outcome.detail}` : ""}`);
      return { manifest: done, artifact: outcome.artifact, artifacts: outcome.artifacts };
    } catch (err) {
      await stopHeartbeat?.();
      if (runSignal.aborted) {
        const finished = await this.finish(current, manifest.report?.artifacts ?? {}, "cancelled", "This run was cancelled.", step, "Cancelled by the user.");
        return { manifest: finished };
      }
      const reason = err instanceof Error ? err.message : "The step failed.";
      this.log(`highlights step failed: ${step}: ${reason}`);
      const finished = await this.finish(current, manifest.report?.artifacts ?? {}, "failed", `The run failed at the ${step} step.`, step, reason);
      return { manifest: finished };
    } finally {
      // Stop any lingering child work whether the step succeeded, failed, or
      // timed out; the controller is per-step and never reused.
      stepController.abort();
      runSignal.removeEventListener("abort", forwardRunAbort);
      await stopHeartbeat?.();
    }
  }

  /**
   * The prep pipeline (source → transcribe → scan → shortlist), each step run
   * per source. A source that fails (hard error or its own timeout) is recorded
   * and the loop continues; after every source is attempted, the first failure
   * is thrown so the step record and run report read as today. An abort is
   * never recorded as a per-source failure — it stops the loop and lets the
   * cancel path run.
   */
  private async performPrepStep(step: WorkStep, runId: string, signal: AbortSignal): Promise<StepOutcome> {
    const manifest = this.store.read(runId);
    if (!manifest) throw new StepError("That run could not be found.");
    const dir = this.store.dirOf(runId);
    if (step === "source") return this.performSourceStep(manifest, dir, signal);
    if (step === "transcribe") return this.performTranscribeStep(manifest, dir, runId, signal);
    if (step === "scan") return this.performScanStep(manifest, dir, signal);
    return this.performShortlistStep(manifest, dir, signal);
  }

  /**
   * Run one source's work, in manifest order, each under its own timeout. A
   * source whose artifact already exists and parses (`isDone`) is skipped.
   * Returns the completed sources' values in order; throws the first source
   * failure after every source has been attempted (or the cancel error
   * immediately on abort).
   */
  private async forEachSource<T>(
    manifest: JobManifest,
    step: WorkStep,
    stepSignal: AbortSignal,
    isDone: (runSource: RunSource, sourceDir: string) => boolean,
    work: (runSource: RunSource, sourceDir: string, signal: AbortSignal) => Promise<T>,
  ): Promise<Array<{ runSource: RunSource; value: T }>> {
    const dir = this.store.dirOf(manifest.runId);
    const results: Array<{ runSource: RunSource; value: T }> = [];
    let firstFailure: Error | undefined;
    for (const runSource of sourcesOf(manifest)) {
      if (stepSignal.aborted) break;
      const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
      if (isDone(runSource, sourceDir)) continue;
      const child = new AbortController();
      const forwardAbort = () => child.abort();
      if (stepSignal.aborted) child.abort();
      else stepSignal.addEventListener("abort", forwardAbort, { once: true });
      try {
        const value = await this.withTimeout(step, () => work(runSource, sourceDir, child.signal), child, sourceDisplayName(runSource.source));
        results.push({ runSource, value });
      } catch (err) {
        if (stepSignal.aborted) throw err;
        if (!firstFailure) firstFailure = err instanceof Error ? err : new StepError(String(err));
      } finally {
        stepSignal.removeEventListener("abort", forwardAbort);
      }
    }
    if (stepSignal.aborted) throw new StepError("Cancelled by the user.");
    if (firstFailure) throw firstFailure;
    return results;
  }

  private async performSourceStep(manifest: JobManifest, dir: string, signal: AbortSignal): Promise<StepOutcome> {
    await this.forEachSource(manifest, "source", signal,
      (_runSource, sourceDir) => readDuration(path.join(sourceDir, "probe.json")) > 0,
      (runSource, sourceDir, childSignal) => this.performSourceWork(runSource, sourceDir, childSignal),
    );
    return { artifact: path.join(sourceArtifactDir(dir, manifest.sources, manifest.sources[0].key), "probe.json"), artifacts: this.perSourceArtifacts(manifest, dir, "source", "probe.json") };
  }

  /** The per-source artifact paths for a prep step, keyed `"<step>:<sourceKey>"` (multi-source only). */
  private perSourceArtifacts(manifest: JobManifest, dir: string, step: string, file: string): Record<string, string> | undefined {
    if (manifest.sources.length <= 1) return undefined;
    const artifacts: Record<string, string> = {};
    for (const runSource of manifest.sources) {
      artifacts[`${step}:${runSource.key}`] = path.join(sourceArtifactDir(dir, manifest.sources, runSource.key), file);
    }
    return artifacts;
  }

  private async performSourceWork(runSource: RunSource, sourceDir: string, signal: AbortSignal): Promise<void> {
    const source = runSource.source;
    try {
      if (source.kind === "twitch-vod") {
        // A clip run has no local recording: duration is the VOD's, and there is
        // nothing to ffprobe. The probe artifact still carries the duration the
        // downstream steps read.
        writeArtifact(path.join(sourceDir, "probe.json"), {
          durationMs: source.vodDurationSec * 1000,
          width: null,
          height: null,
          fps: null,
          hasAudio: false,
          hasVideo: true,
        });
        return;
      }
      // The per-source signal reaches the probe too (#838): a timeout/cancel
      // kills a wedged ffprobe instead of letting it outlive the source.
      const probe = await this.media.probe(source.path, { signal });
      if (!probe.ok) throw new StepError(probe.message);
      if (probe.info.durationMs <= 0) throw new StepError("The recording has no duration.");
      if (!probe.info.hasAudio) throw new StepError("The recording has no audio track.");
      writeArtifact(path.join(sourceDir, "probe.json"), probe.info);
    } catch (err) {
      throw this.namedSourceFailure(runSource, err);
    }
  }

  private async performTranscribeStep(manifest: JobManifest, dir: string, runId: string, signal: AbortSignal): Promise<StepOutcome> {
    await this.forEachSource(manifest, "transcribe", signal,
      (_runSource, sourceDir) => transcriptExists(path.join(sourceDir, "transcript.json")),
      (runSource, sourceDir, childSignal) => this.performTranscribeWork(runSource, sourceDir, runId, childSignal),
    );
    // Degradation state is derived from every source's transcript on disk, so a
    // source skipped by resume counts the same as one just transcribed. The
    // honest-empty shape (`noTranscript: true`) is the marker of "no transcript",
    // not an empty `segments` list (a successful transcription can be empty).
    const degradedSources: RunSource[] = [];
    let allNoTranscript = true;
    for (const runSource of sourcesOf(manifest)) {
      const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
      const transcript = readTranscriptFile(path.join(sourceDir, "transcript.json"));
      const hasTranscript = transcript !== null && transcript.noTranscript !== true;
      if (runSource.source.kind === "file" && !hasTranscript) degradedSources.push(runSource);
      if (runSource.source.kind !== "twitch-vod" && hasTranscript) allNoTranscript = false;
    }
    const detail = degradedSources.length > 0
      ? (allNoTranscript ? SIGNALS_ONLY_DETAIL : someDegradedDetail(degradedSources.map((rs) => sourceDisplayName(rs.source))))
      : (allNoTranscript ? SIGNALS_ONLY_DETAIL : undefined);
    return {
      artifact: path.join(sourceArtifactDir(dir, manifest.sources, manifest.sources[0].key), "transcript.json"),
      artifacts: this.perSourceArtifacts(manifest, dir, "transcribe", "transcript.json"),
      ...(detail ? { detail } : {}),
      transcript: { noTranscript: allNoTranscript, sources: degradedSources.map((rs) => rs.key) },
    };
  }

  private async performTranscribeWork(runSource: RunSource, sourceDir: string, runId: string, signal: AbortSignal): Promise<void> {
    const source = runSource.source;
    if (source.kind === "twitch-vod") {
      // There is no media to transcribe for a clip run. This is the NORMAL
      // prep outcome (design §6.1): the same signals-only shape a file run
      // degrades to when transcription is unavailable.
      writeArtifact(path.join(sourceDir, "transcript.json"), { segments: [], noTranscript: true });
      return;
    }
    try {
      await this.transcribeStep(source.path, runId, sourceDir, signal);
    } catch (err) {
      if (err instanceof StepError && err.code && TRANSCRIPTION_UNAVAILABLE_CODES.has(err.code)) {
        const durationMs = readDuration(path.join(sourceDir, "probe.json"));
        const usableSignals = readSignals(source.path, sourceStartMsOf(source), durationMs) !== undefined;
        if (usableSignals) {
          // Transcription cannot run on this machine, but the run's own
          // activity signals can still seed an honest shortlist.
          writeArtifact(path.join(sourceDir, "transcript.json"), { segments: [], noTranscript: true });
          return;
        }
      }
      throw this.namedSourceFailure(runSource, err);
    }
  }

  private async performScanStep(manifest: JobManifest, dir: string, signal: AbortSignal): Promise<StepOutcome> {
    await this.forEachSource(manifest, "scan", signal,
      (_runSource, sourceDir) => readScan(path.join(sourceDir, "scan.json")) !== null,
      (runSource, sourceDir, childSignal) => this.performScanWork(runSource, sourceDir, childSignal),
    );
    return { artifact: path.join(sourceArtifactDir(dir, manifest.sources, manifest.sources[0].key), "scan.json"), artifacts: this.perSourceArtifacts(manifest, dir, "scan", "scan.json") };
  }

  private async performScanWork(runSource: RunSource, sourceDir: string, signal: AbortSignal): Promise<void> {
    const source = runSource.source;
    if (source.kind === "twitch-vod") {
      // No decoded WAV and no ffmpeg: a clip run's candidates come from the
      // archived session's signals alone.
      writeArtifact(path.join(sourceDir, "scan.json"), { peaks: [], silence: [], scenes: [] });
      return;
    }
    const wav = path.join(sourceDir, "audio.wav");
    try {
      const scanned = await scanSignals(this.media, source.path, wav, signal);
      if (!scanned.ok) throw new StepError(scanned.message);
      writeArtifact(path.join(sourceDir, "scan.json"), scanned.result);
    } catch (err) {
      throw this.namedSourceFailure(runSource, err);
    }
    // The source's WAV is reclaimed as soon as its scan completes (design §4.4);
    // a later retry re-derives it through `scanSignals`' own ensure path.
    fs.rmSync(wav, { force: true });
  }

  /**
   * Attach the source's display name to a per-source prep failure (#839). The
   * name is the one the rest of the UI uses; a message that already names it is
   * left alone so an inner path's own label is never doubled.
   */
  private namedSourceFailure(runSource: RunSource, err: unknown): Error {
    const message = err instanceof Error ? err.message : String(err);
    const name = sourceDisplayName(runSource.source);
    if (message.startsWith(`${name}:`)) return err instanceof Error ? err : new StepError(message);
    return new StepError(`${name}: ${message}`, err instanceof StepError ? err.code : undefined);
  }

  private async performShortlistStep(manifest: JobManifest, dir: string, signal: AbortSignal): Promise<StepOutcome> {
    const multi = manifest.sources.length > 1;
    const results = await this.forEachSource(manifest, "shortlist", signal,
      // #843: a per-source candidates.json counts as done only when it parses
      // and has the candidate array, like the sibling steps' artifacts. A
      // truncated file is re-derived from the source's intact inputs on resume.
      (_runSource, sourceDir) => multi && candidateFileIsValid(path.join(sourceDir, "candidates.json")),
      (runSource, sourceDir) => Promise.resolve(this.buildSourceCandidates(runSource, sourceDir, manifest)).catch((err: unknown) => {
        throw this.namedSourceFailure(runSource, err);
      }),
    );
    const computed = new Map(results.map((result) => [result.runSource.key, result.value]));
    const candidates: ShortlistCandidate[] = [];
    // A duplicate-VOD compilation (#753 MS-6, design §8.3): two sources may bind
    // the same VOD. Their candidate lists describe the same moments, so the
    // merged shortlist proposes each (vodId, range) once. Deliberate user picks
    // are untouched — this only shapes what the shortlist offers.
    const seenByVod = new Map<string, Set<string>>();
    for (const runSource of manifest.sources) {
      const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
      const raw = computed.get(runSource.key) ?? (multi ? readCandidateFile(path.join(sourceDir, "candidates.json")) : []);
      const key = canonicalSourceKey(runSource.key);
      const tagged = multi
        ? raw.map((candidate) => {
          const copy = { ...candidate };
          delete copy.sourceKey;
          if (key) copy.sourceKey = key;
          return copy;
        })
        : raw;
      // Multi-source runs also persist each source's own tagged candidate list
      // (design §5), which MS-6's assembly reuses; single-source keeps the
      // root-only shape.
      if (multi) {
        // #843: a crash mid-write must never leave a truncated list that the
        // next resume mistakes for a completed (empty) shortlist.
        writeArtifactAtomic(path.join(sourceDir, "candidates.json"), {
          candidates: tagged,
          quiet: tagged.length === 0,
        });
      }
      if (runSource.source.kind === "twitch-vod") {
        let seen = seenByVod.get(runSource.source.vodId);
        if (!seen) {
          seen = new Set<string>();
          seenByVod.set(runSource.source.vodId, seen);
        }
        for (const candidate of tagged) {
          const range = `${candidate.startSec}-${candidate.endSec}`;
          if (seen.has(range)) continue;
          seen.add(range);
          candidates.push(candidate);
        }
      } else {
        candidates.push(...tagged);
      }
    }
    writeArtifactAtomic(path.join(dir, "candidates.json"), {
      candidates,
      quiet: candidates.length === 0,
      ...(manifest.noTranscript ? { noTranscript: true } : {}),
    });
    return { artifact: path.join(dir, "candidates.json") };
  }

  private buildSourceCandidates(runSource: RunSource, sourceDir: string, manifest: JobManifest): ShortlistCandidate[] {
    const source = runSource.source;
    const transcript = readSegments(path.join(sourceDir, "transcript.json"));
    const scan = readScan(path.join(sourceDir, "scan.json"));
    const durationMs = readDuration(path.join(sourceDir, "probe.json"));
    const signals = source.kind === "twitch-vod"
      ? this.mappedSessionSignals(source, durationMs / 1000)
      : readSignals(source.path, sourceStartMsOf(source), durationMs);
    const durationSec = durationMs / 1000;
    const record = this.contentStartForRunSource(manifest, runSource, durationSec);
    const contentStartSec = contentStartAt(record, durationSec);
    const input = clipShortlistInputAtContentStart({
      loudness: scan?.peaks ?? [],
      silence: scan?.silence ?? [],
      scenes: scan?.scenes ?? [],
      transcript,
      ...(signals ? { signals } : {}),
    }, contentStartSec);
    const candidates = excludeCandidatesBeforeContentStart(buildShortlist(input), contentStartSec);
    const key = canonicalSourceKey(runSource.key);
    return key ? candidates.map((candidate) => ({ ...candidate, sourceKey: key })) : candidates;
  }

  /**
   * The boundary a source's candidates must respect. The primary source keeps
   * the run's recorded boundary; another source in a compilation resolves its
   * own from its signals and the saved lead-in, so each recording's head is
   * handled on its own clock.
   */
  private contentStartForRunSource(manifest: JobManifest, runSource: RunSource, durationSec: number): ContentStartRecord {
    if (runSource.key === manifest.sources[0]?.key && manifest.contentStart) return manifest.contentStart;
    return contentStartForSource(runSource.source, durationSec, this.settings().leadInSkipSec ?? 0);
  }

  private async performStep(step: WorkStep, runId: string, signal: AbortSignal): Promise<StepOutcome> {
    const manifest = this.store.read(runId);
    const dir = this.store.dirOf(runId);
    if (step === "clips") {
      return this.performClipsStep(runId, dir, signal);
    }
    if (!manifest) throw new StepError(`The ${step} step could not be found.`);
    if (step === "review") {
      return { artifact: await this.renderPreviewsForRun(manifest, dir, signal) };
    }
    if (step === "render") {
      return { artifact: await this.renderFinalForRun(manifest, dir, signal) };
    }
    throw new StepError(`The ${step} step is not a post-prep step.`);
  }

  /** The `review` step's dispatcher: single-source keeps today's paths; every multi-source run is normalized. */
  private async renderPreviewsForRun(manifest: JobManifest, dir: string, signal: AbortSignal): Promise<string> {
    const sources = manifest.sources;
    this.assertKnownPickSources(dir, sources);
    if (sources.length === 1) {
      if (sources[0].source.kind === "twitch-vod") return this.renderClipPreviews(sources[0].source, dir, signal);
      return this.renderPreviews(dir, sources, signal);
    }
    return this.renderPreviewsCombined(manifest, dir, signal, await ensureRenderSpec(manifest, dir, (file) => this.probeSpec(file)));
  }

  /** The `render` step's dispatcher: single-source keeps today's paths; every multi-source run is normalized. */
  private async renderFinalForRun(manifest: JobManifest, dir: string, signal: AbortSignal): Promise<string> {
    const sources = manifest.sources;
    this.assertKnownPickSources(dir, sources);
    if (sources.length === 1) {
      if (sources[0].source.kind === "twitch-vod") return this.renderClipFinal(sources[0].source, dir, signal);
      return this.renderFinalStep(dir, sources, signal);
    }
    return this.renderFinalCombined(manifest, dir, signal, await ensureRenderSpec(manifest, dir, (file) => this.probeSpec(file)));
  }

  /**
   * A twitch-vod run's signals, mapped onto the VOD timeline with the VOD's
   * `vodCreatedAtMs` as the source zero (#771). Candidates, tiles, muted
   * segments, and tile transcripts are all expressed in VOD seconds (zero =
   * `vodCreatedAtMs`), so a session that started before the VOD
   * (record-before-live) or after it (mid-stream restart) still yields picks at
   * the true VOD offset. The session id is the session's `startedAtMs` as a
   * string.
   *
   * Signals outside `[0, durationSec]` are dropped here so a seed cannot produce
   * a candidate outside the VOD window: `buildShortlist` snaps a stray
   * negative or over-duration event to a clamped 10-second window at the edge,
   * and a chat bucket beyond the VOD's length seeds beyond its end.
   */
  private mappedSessionSignals(source: Extract<JobSource, { kind: "twitch-vod" }>, durationSec: number): { buckets: number[]; events: { atSec: number; kind: string; magnitude?: number }[] } | undefined {
    return mappedVodSignals(source, durationSec, this.sessionSignals);
  }

  private async transcribeStep(sourcePath: string, runId: string, dir: string, signal: AbortSignal): Promise<string> {
    const wav = path.join(dir, "audio.wav");
    // Job time is offline (#655): the environment and the model were resolved
    // at setup, so this step only asserts they are there. It never installs
    // and never downloads; a missing piece is a plain sentence pointing at
    // the setup row, not a stalled fetch mistaken for a hung helper. The
    // failure carries "env" or "model" so the degrade branch can tell setup
    // gaps from a broken recording.
    if (this.runtime) {
      if (!this.runtime.isInstalled()) {
        throw new StepError("The transcription environment is not installed. Open the Highlights settings and run transcription setup.", "env");
      }
      if (!this.runtime.modelPresent(this.settings().whisperModel)) {
        throw new StepError("The transcription model is not downloaded. Open the Highlights settings and run transcription setup.", "model");
      }
    }
    const prep = await this.media.run("ffmpeg", transcriptionPrepArgs(sourcePath, wav), { signal });
    if (!prep.ok) throw new StepError(prep.message);
    if (prep.code !== 0) throw new StepError("The recording could not be transcribed.");
    // Transcribe in chunks of TRANSCRIBE_CHUNK_SEC so a long recording's
    // helper progress is visible, and so a failed chunk resumes instead of
    // restarting the whole recording from zero.
    const durationMs = readDuration(path.join(dir, "probe.json"));
    const chunkCount = Math.max(1, Math.ceil(durationMs / (TRANSCRIBE_CHUNK_SEC * 1000)));
    const chunks: ShortlistSegment[][] = [];
    for (let index = 0; index < chunkCount; index += 1) {
      const startSec = index * TRANSCRIBE_CHUNK_SEC;
      const chunkFile = path.join(dir, `transcript-chunk-${index}.json`);
      const chunkWav = path.join(dir, `chunk-${index}.wav`);
      // A chunk file that already exists and parses is reused, never
      // re-transcribed — this is what lets a retry resume at the missing
      // chunk instead of restarting.
      const existing = readChunk(chunkFile);
      if (existing) {
        chunks.push(existing.segments);
        // The chunk WAV is reclaimed once its transcript chunk exists (design
        // §5); a cached chunk's WAV is already gone, so this is a defensive no-op.
        fs.rmSync(chunkWav, { force: true });
        continue;
      }
      const cut = await this.media.run("ffmpeg", transcriptionChunkArgs(wav, startSec, TRANSCRIBE_CHUNK_SEC, chunkWav), { signal });
      if (!cut.ok) throw new StepError(cut.message);
      if (cut.code !== 0) throw new StepError("The recording could not be transcribed.");
      const onProgress = (progress: WhisperProgress) => {
        const position = progress.doneSec == null ? "" : ` (${Math.floor(progress.doneSec)}s)`;
        void this.noteProgress(runId, "transcribe", `Transcribing chunk ${index + 1} of ${chunkCount}${position}`);
      };
      const transcribed = await this.whisper.transcribe({ audio: chunkWav, model: this.settings().whisperModel }, onProgress, signal);
      if (!transcribed.ok) throw new StepError(transcribed.detail ? `${transcribed.message} ${transcribed.detail}` : transcribed.message, transcribed.code);
      const offsetSegments = transcribed.segments.map((segment) => offsetSegment(segment, startSec));
      writeArtifact(chunkFile, { startSec, segments: offsetSegments });
      // The chunk WAV is reclaimed once its transcript chunk exists (design §5).
      fs.rmSync(chunkWav, { force: true });
      chunks.push(offsetSegments);
    }
    const artifact = path.join(dir, "transcript.json");
    writeArtifact(artifact, { segments: chunks.flat() });
    return artifact;
  }

  /**
   * The single place picks become render inputs. Each pick snaps to sentence
   * boundaries on ITS OWN source's transcript, silence, and duration (via the
   * resolver and the pick's normalized source key), preserving pick order.
   */
  /** Refuse a corrupted selection that names a source outside the run (#840). */
  private assertKnownPickSources(dir: string, sources: readonly RunSource[]): void {
    const known = new Set(sources.map((runSource) => runSource.key));
    for (const pick of readSelection(dir).picks) {
      const key = normalizeSourceKey(pick.sourceKey);
      if (!known.has(key)) throw new StepError(`The pick names a source that is not part of this run: ${key}.`);
    }
  }

  private renderRanges(dir: string, sources: RunSource[]): Array<{ sourcePath: string; startSec: number; endSec: number; hasAudio: boolean }> {
    const picks = readSelection(dir).picks;
    return picks.map((pick) => {
      const key = normalizeSourceKey(pick.sourceKey);
      const runSource = sourceForKey(sources, key);
      // #840: an unknown source key is a corrupted selection, never a range to
      // skip. Refuse loudly, naming the key, so a reel is never silently short
      // one pick (the save doors' validation is unchanged; this is the render
      // and preview floor).
      if (!runSource) {
        throw new StepError(`The pick names a source that is not part of this run: ${key}.`);
      }
      const sourcePath = runSource.source.kind === "file" ? runSource.source.path : "";
      const sourceDir = sourceArtifactDir(dir, sources, key);
      const transcript = readSegments(path.join(sourceDir, "transcript.json"));
      const scan = readScan(path.join(sourceDir, "scan.json"));
      const probe = readProbe(path.join(sourceDir, "probe.json"));
      const durationSec = probe.durationMs / 1000;
      const snap = snapPickRange(pick, transcript, scan?.silence ?? [], durationSec);
      return { sourcePath, startSec: snap.startSec, endSec: snap.endSec, hasAudio: probe.hasAudio };
    });
  }

  /** The `review` step: render each pick to a playable preview. */
  private async renderPreviews(dir: string, sources: RunSource[], signal: AbortSignal): Promise<string> {
    const picks = this.renderRanges(dir, sources);
    const previewsDir = path.join(dir, "previews");
    fs.mkdirSync(previewsDir, { recursive: true });
    for (let index = 0; index < picks.length; index += 1) {
      const pick = picks[index];
      if (!pick) continue;
      const out = path.join(previewsDir, `preview-${index}.mp4`);
      const result = await this.media.run("ffmpeg", intermediateArgs(pick.sourcePath, pick.startSec, pick.endSec, out), { signal });
      if (!result.ok) throw new StepError(result.message);
      if (result.code !== 0) throw new StepError("A preview could not be rendered.");
    }
    return previewsDir;
  }

  /** The `render` step: reel (concat + two-pass loudnorm). */
  private async renderFinalStep(dir: string, sources: RunSource[], signal: AbortSignal): Promise<string> {
    const picks = this.renderRanges(dir, sources);
    const reelDir = path.join(dir, "reel");
    fs.mkdirSync(reelDir, { recursive: true });
    const intermediates: string[] = [];
    for (let index = 0; index < picks.length; index += 1) {
      const pick = picks[index];
      if (!pick) continue;
      const out = path.join(reelDir, `intermediate-${index}.mp4`);
      const result = await this.media.run("ffmpeg", intermediateArgs(pick.sourcePath, pick.startSec, pick.endSec, out), { signal });
      if (!result.ok) throw new StepError(result.message);
      if (result.code !== 0) throw new StepError("A clip could not be cut for the reel.");
      intermediates.push(out);
    }
    const listPath = path.join(reelDir, "concat.txt");
    fs.writeFileSync(listPath, concatList(intermediates));
    const concatOut = path.join(reelDir, "concat.mp4");
    const assembled = await concatReel(this.media, listPath, concatOut, signal);
    if (!assembled.ok) throw new StepError(assembled.message);
    const reelPath = path.join(dir, "reel.mp4");
    const loud = await loudnormTwoPass(this.media, concatOut, reelPath, signal);
    if (!loud.ok) throw new StepError(loud.message);
    return reelPath;
  }

  /** A twitch-vod run's media plans: each pick cut from its downloaded tile files (#443 CP-6). */
  private clipPlans(source: Extract<JobSource, { kind: "twitch-vod" }>, dir: string): PickMediaPlan[] {
    return planPickMedia(readSelection(dir).picks, source.vodDurationSec, readSegmentMap(dir));
  }

  /** Every vod source's picks' media plans, with their GLOBAL selection index and source key (multi-source §3). */
  private clipPlansForRun(dir: string, sources: RunSource[]): PickMediaPlan[] {
    const picks = readSelection(dir).picks;
    const out: PickMediaPlan[] = [];
    for (const runSource of sources) {
      if (runSource.source.kind !== "twitch-vod") continue;
      const source = runSource.source;
      const sourceDir = sourceArtifactDir(dir, sources, runSource.key);
      const map = readSegmentMap(sourceDir);
      const indices: number[] = [];
      const sourcePicks: HighlightPick[] = [];
      for (let i = 0; i < picks.length; i += 1) {
        const pick = picks[i];
        if (pick && normalizeSourceKey(pick.sourceKey) === runSource.key) {
          indices.push(i);
          sourcePicks.push(pick);
        }
      }
      const plans = planPickMedia(sourcePicks, source.vodDurationSec, map);
      for (let j = 0; j < plans.length; j += 1) {
        const plan = plans[j];
        out.push({ ...plan, index: indices[j], sourceKey: canonicalSourceKey(runSource.key) });
      }
    }
    out.sort((a, b) => a.index - b.index);
    return out;
  }

  /**
   * The `review` step for a multi-source run: render every pick in selection
   * order, vod picks cut from their source's tiles and file picks from their
   * own recording, into the one previews dir. Every intermediate is normalized
   * to the run's render spec and written atomically, so a failed cut leaves the
   * previous preview in place.
   */
  private async renderPreviewsCombined(manifest: JobManifest, dir: string, signal: AbortSignal, spec: RenderSpec): Promise<string> {
    const picks = readSelection(dir).picks;
    const plans = this.clipPlansForRun(dir, manifest.sources);
    const ranges = this.renderRanges(dir, manifest.sources);
    const planByIndex = new Map(plans.map((plan) => [plan.index, plan]));
    const previewsDir = path.join(dir, "previews");
    fs.mkdirSync(previewsDir, { recursive: true });
    // Previews are named by pick identity, not position (#753 MS-6, design
    // §6.2), so reordering the reel never mislabels one. A preview left from
    // an earlier pick set would not belong to this cut.
    const names = picks.map((pick) => previewNameForPick(pick.sourceKey, pick.startSec, pick.endSec));
    const current = new Set(names);
    for (const name of fs.readdirSync(previewsDir)) {
      if (/^preview-.*\.mp4$/.test(name) && !current.has(name)) {
        await fs.promises.rm(path.join(previewsDir, name), { force: true }).catch(() => undefined);
      }
    }
    for (let index = 0; index < picks.length; index += 1) {
      const name = names[index];
      if (!name) continue;
      const out = path.join(previewsDir, name);
      const plan = planByIndex.get(index);
      if (plan) {
        if (!plan.ready) {
          await fs.promises.rm(out, { force: true }).catch(() => undefined);
          continue;
        }
        await this.cutClipRanges(plan.ranges, out, path.join(previewsDir, "parts"), `preview-${plan.sourceKey ?? "s1"}-${index}`, signal, "A preview could not be rendered.", {
          spec,
          label: this.pickLabel(manifest.sources, plan.sourceKey, picks[index]),
        });
        continue;
      }
      const range = ranges[index];
      if (!range || range.sourcePath === "") continue;
      await this.cutFileRange(range, picks[index], manifest.sources, out, signal, "A preview could not be rendered.", spec);
    }
    return previewsDir;
  }

  /**
   * The `render` step for a multi-source run: cut each pick (vod from its
   * source's tiles, file from its own recording) in selection order through the
   * normalized recipe, then assemble the reel through concat + loudnorm. The
   * reel is renamed into place only after both steps succeed, so a failed or
   * interrupted render leaves the previous reel (or no reel) untouched.
   */
  private async renderFinalCombined(manifest: JobManifest, dir: string, signal: AbortSignal, spec: RenderSpec): Promise<string> {
    const picks = readSelection(dir).picks;
    const plans = this.clipPlansForRun(dir, manifest.sources);
    const notReady = plans.filter((plan) => !plan.ready);
    if (notReady.length > 0) throw new StepError(clipReadinessRefusal(notReady, (key) => this.clipSourceName(manifest.sources, key)));
    const ranges = this.renderRanges(dir, manifest.sources);
    const planByIndex = new Map(plans.map((plan) => [plan.index, plan]));
    const reelDir = path.join(dir, "reel");
    fs.mkdirSync(reelDir, { recursive: true });
    const partsDir = path.join(reelDir, "parts");
    const intermediates: string[] = [];
    for (let index = 0; index < picks.length; index += 1) {
      const out = path.join(reelDir, `intermediate-${index}.mp4`);
      const plan = planByIndex.get(index);
      if (plan) {
        await this.cutClipRanges(plan.ranges, out, partsDir, `pick-${index}`, signal, "A clip could not be cut for the reel.", {
          spec,
          label: this.pickLabel(manifest.sources, plan.sourceKey, picks[index]),
        });
      } else {
        const range = ranges[index];
        if (!range || range.sourcePath === "") continue;
        await this.cutFileRange(range, picks[index], manifest.sources, out, signal, "A clip could not be cut for the reel.", spec);
      }
      intermediates.push(out);
    }
    const listPath = path.join(reelDir, "concat.txt");
    fs.writeFileSync(listPath, concatList(intermediates));
    const concatOut = atomicTempPath(path.join(reelDir, "concat.mp4"));
    try {
      const assembled = await concatReel(this.media, listPath, concatOut, signal);
      if (!assembled.ok) throw new StepError(assembled.message);
      const reelPath = path.join(dir, "reel.mp4");
      const reelTemp = atomicTempPath(reelPath);
      try {
        const loud = await loudnormTwoPass(this.media, concatOut, reelTemp, signal);
        if (!loud.ok) throw new StepError(loud.message);
        // Concat AND loudnorm succeeded: only now does the artifact name change.
        commitTemp(reelTemp, reelPath);
      } finally {
        removeQuietly(reelTemp);
      }
      return reelPath;
    } finally {
      removeQuietly(concatOut);
    }
  }

  /** The display name of a pick's source, for a readiness refusal (#839). */
  private clipSourceName(sources: readonly RunSource[], sourceKey: string | undefined): string | undefined {
    const runSource = sourceForKey(sources, normalizeSourceKey(sourceKey));
    return runSource ? sourceDisplayName(runSource.source) : undefined;
  }

  /** A pick's display label for a multi-source cut failure: source name + range. */
  private pickLabel(sources: readonly RunSource[], sourceKey: string | undefined, pick: HighlightPick | undefined): string {
    const key = normalizeSourceKey(sourceKey);
    const runSource = sourceForKey(sources, key);
    const name = runSource ? sourceDisplayName(runSource.source) : "Unknown source";
    return pick ? `${name} · ${formatClipClock(pick.startSec)}–${formatClipClock(pick.endSec)}` : name;
  }

  /** Cut one file pick through the normalized recipe, atomically onto `out`. */
  private async cutFileRange(
    range: { sourcePath: string; startSec: number; endSec: number; hasAudio: boolean },
    pick: HighlightPick | undefined,
    sources: readonly RunSource[],
    out: string,
    signal: AbortSignal,
    failure: string,
    spec: RenderSpec,
  ): Promise<void> {
    const label = this.pickLabel(sources, normalizeSourceKey(pick?.sourceKey), pick);
    const temp = atomicTempPath(out);
    try {
      const result = await this.media.run("ffmpeg", normalizedIntermediateArgs(range.sourcePath, range.startSec, range.endSec, temp, spec, { hasAudio: range.hasAudio }), { signal });
      if (!result.ok) throw new StepError(`${label}: ${result.message}`);
      if (result.code !== 0) throw new StepError(`${label}: ${failure}`);
      commitTemp(temp, out);
    } finally {
      removeQuietly(temp);
    }
  }

  /**
   * The `review` step for a twitch-vod run: render each ready pick's preview
   * from its media plan. A pick whose plan is not fully ready is skipped (the
   * review screen shows its reason instead of a broken preview), and any
   * preview left from an earlier pick set is removed so it cannot be mistaken
   * for this cut.
   */
  private async renderClipPreviews(source: Extract<JobSource, { kind: "twitch-vod" }>, dir: string, signal: AbortSignal): Promise<string> {
    const plans = this.clipPlans(source, dir);
    const previewsDir = path.join(dir, "previews");
    const partsDir = path.join(previewsDir, "parts");
    fs.mkdirSync(previewsDir, { recursive: true });
    // A preview left from an earlier, larger pick set would not belong to this
    // cut. Remove any that the current plans do not name.
    const current = new Set(plans.map((plan) => `preview-${plan.index}.mp4`));
    for (const name of fs.readdirSync(previewsDir)) {
      if (/^preview-\d+\.mp4$/.test(name) && !current.has(name)) {
        await fs.promises.rm(path.join(previewsDir, name), { force: true }).catch(() => undefined);
      }
    }
    for (const plan of plans) {
      const out = path.join(previewsDir, `preview-${plan.index}.mp4`);
      if (!plan.ready) {
        await fs.promises.rm(out, { force: true }).catch(() => undefined);
        continue;
      }
      await this.cutClipRanges(plan.ranges, out, partsDir, `preview-${plan.index}`, signal, "A preview could not be rendered.");
    }
    return previewsDir;
  }

  /**
   * The `render` step for a twitch-vod run: cut each pick's ranges from its
   * tile files, concatenate the picks in selection order through the existing
   * reel pipeline (uniform intermediates, copy concat, two-pass loudnorm). A
   * pick whose plan is not fully ready refuses with the same readiness
   * sentence the approve gate uses.
   */
  private async renderClipFinal(source: Extract<JobSource, { kind: "twitch-vod" }>, dir: string, signal: AbortSignal): Promise<string> {
    const plans = this.clipPlans(source, dir);
    const notReady = plans.filter((plan) => !plan.ready);
    if (notReady.length > 0) throw new StepError(clipReadinessRefusal(notReady, () => sourceDisplayName(source)));
    const reelDir = path.join(dir, "reel");
    fs.mkdirSync(reelDir, { recursive: true });
    const partsDir = path.join(reelDir, "parts");
    const intermediates: string[] = [];
    for (const plan of plans) {
      const out = path.join(reelDir, `intermediate-${plan.index}.mp4`);
      await this.cutClipRanges(plan.ranges, out, partsDir, `pick-${plan.index}`, signal, "A clip could not be cut for the reel.");
      intermediates.push(out);
    }
    const listPath = path.join(reelDir, "concat.txt");
    fs.writeFileSync(listPath, concatList(intermediates));
    const concatOut = path.join(reelDir, "concat.mp4");
    const assembled = await concatReel(this.media, listPath, concatOut, signal);
    if (!assembled.ok) throw new StepError(assembled.message);
    const reelPath = path.join(dir, "reel.mp4");
    const loud = await loudnormTwoPass(this.media, concatOut, reelPath, signal);
    if (!loud.ok) throw new StepError(loud.message);
    return reelPath;
  }

  /**
   * Cut one pick's media ranges into `out`. A single range cuts straight to the
   * target; a pick spanning tiles cuts each unique slice and concatenates them
   * in VOD order, so the pick's frames land once and in order.
   *
   * Without a spec this is today's single-source recipe (`intermediateArgs`).
   * With a spec (the multi-source path) every slice uses
   * `normalizedIntermediateArgs`, and the target is written at a temporary path
   * and renamed on success, so a failed cut leaves the previous artifact.
   */
  private async cutClipRanges(
    ranges: readonly MediaRange[],
    out: string,
    partsDir: string,
    prefix: string,
    signal: AbortSignal,
    failure: string,
    normalized?: { spec: RenderSpec; label: string },
  ): Promise<void> {
    const fail = (message: string): StepError => new StepError(normalized ? `${normalized.label}: ${message}` : message);
    if (ranges.length === 0) throw fail(failure);
    const tempOut = normalized ? atomicTempPath(out) : out;
    try {
      if (ranges.length === 1) {
        const range = ranges[0];
        if (!range?.file) throw fail(failure);
        const args = normalized
          ? normalizedIntermediateArgs(range.file, range.inSec, range.outSec, tempOut, normalized.spec, { hasAudio: range.hasAudio !== false })
          : intermediateArgs(range.file, range.inSec, range.outSec, tempOut);
        const result = await this.media.run("ffmpeg", args, { signal });
        if (!result.ok) throw fail(result.message);
        if (result.code !== 0) throw fail(failure);
        if (normalized) commitTemp(tempOut, out);
        return;
      }
      const parts: string[] = [];
      fs.mkdirSync(partsDir, { recursive: true });
      for (let index = 0; index < ranges.length; index += 1) {
        const range = ranges[index];
        if (!range?.file) throw fail(failure);
        const part = path.join(partsDir, `${prefix}-part-${index}.mp4`);
        const tempPart = normalized ? atomicTempPath(part) : part;
        try {
          const args = normalized
            ? normalizedIntermediateArgs(range.file, range.inSec, range.outSec, tempPart, normalized.spec, { hasAudio: range.hasAudio !== false })
            : intermediateArgs(range.file, range.inSec, range.outSec, tempPart);
          const result = await this.media.run("ffmpeg", args, { signal });
          if (!result.ok) throw fail(result.message);
          if (result.code !== 0) throw fail(failure);
          if (normalized) commitTemp(tempPart, part);
        } finally {
          removeQuietly(tempPart);
        }
        parts.push(part);
      }
      const listPath = path.join(partsDir, `${prefix}-concat.txt`);
      fs.writeFileSync(listPath, concatList(parts));
      const assembled = await concatReel(this.media, listPath, tempOut, signal);
      if (!assembled.ok) throw fail(assembled.message);
      if (normalized) commitTemp(tempOut, out);
      // The slices and the list were scratch for this cut; remove them so the
      // previews folder holds only playable previews.
      for (const part of parts) await fs.promises.rm(part, { force: true }).catch(() => undefined);
      await fs.promises.rm(listPath, { force: true }).catch(() => undefined);
      try {
        fs.rmdirSync(partsDir);
      } catch {
        // A concurrent cut still using the folder leaves it in place.
      }
    } finally {
      if (normalized) removeQuietly(tempOut);
    }
  }

  /**
   * The clips phase (#443 CP-5), per source (#753 MS-2 §3): create → confirm →
   * download → transcribe each twitch-vod source's picks. Partial failure is a
   * state, not an exception: failed segments leave their picks not-ready and
   * the step still ends `done`. Only a refusal (no provider / not signed in /
   * wrong channel) throws, which the service's startReview precondition has
   * already caught by the time this runs; here it is the re-ensure guard.
   *
   * Each source's transcribed segments land in its own `clip-transcript.json`
   * (a single-source run's merged write is the root `transcript.json`, no extra
   * file), and the merged root `transcript.json` is the per-source segments
   * sorted by start. A source's clip-transcription failure degrades that source
   * only (its key joins `noTranscriptSources`) and never fails the step.
   */
  private async performClipsStep(runId: string, dir: string, signal: AbortSignal): Promise<StepOutcome> {
    const manifest = this.store.read(runId);
    if (!manifest) throw new StepError("The clips step only runs for a Twitch VOD source.");
    const vodSources = sourcesOf(manifest).filter((runSource) => runSource.source.kind === "twitch-vod");
    if (vodSources.length === 0) throw new StepError("The clips step only runs for a Twitch VOD source.");

    const picks = readSelection(dir).picks;
    const allSegments: ShortlistSegment[] = [];
    const degraded = new Set<string>(manifest.noTranscriptSources ?? []);
    const detailParts: string[] = [];

    for (const runSource of vodSources) {
      const source = runSource.source as Extract<JobSource, { kind: "twitch-vod" }>;
      const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
      const sourcePicks = picks.filter((pick) => normalizeSourceKey(pick.sourceKey) === runSource.key);
      // The source's persisted transcript (the root `transcript.json` for a
      // single-source run, the source's `clip-transcript.json` otherwise) and
      // its prior segments, read once up front so the timeout branch below and
      // the transcription-failure branch both keep it (#803).
      const isSingle = manifest.sources.length <= 1;
      const transcriptFile = isSingle
        ? path.join(dir, "transcript.json")
        : path.join(sourceDir, "clip-transcript.json");
      const prior = readTranscriptFile(transcriptFile)?.segments ?? [];

      // Each source's clips work runs under its OWN timeout (a child controller
      // linked to the step signal), mirroring the prep loop. A source that
      // times out has its work aborted, its segments stay not-ready, and the
      // step continues with the next source and still ends `done`. An abort of
      // the step signal (cancel) stops everything and follows the cancel path;
      // only a refusal (no provider / not signed in / wrong channel) throws.
      const child = new AbortController();
      const forwardAbort = () => child.abort();
      if (signal.aborted) child.abort();
      else signal.addEventListener("abort", forwardAbort, { once: true });

      let result: { segments: ShortlistSegment[]; detail?: string; transcriptionFailed: boolean };
      try {
        result = await this.withTimeout("clips", () => this.clipsForSource(source, sourceDir, sourcePicks, runId, child.signal), child, sourceDisplayName(source));
      } catch (err) {
        if (signal.aborted) throw err;
        if (child.signal.aborted) {
          // A per-source timeout: record a detail naming the source and the
          // timeout, leave its segments not-ready, and continue. Keep the
          // prior transcript the same way the transcription-failure branch
          // does, so a previously transcribed source's segments do not vanish
          // from the merged root transcript (#803).
          detailParts.push(`Clip fetching timed out for ${sourceDisplayName(source)}.`);
          if (prior.length > 0) {
            if (!isSingle) allSegments.push(...prior);
            degraded.delete(runSource.key);
          }
          continue;
        }
        throw err;
      } finally {
        signal.removeEventListener("abort", forwardAbort);
      }

      if (result.transcriptionFailed && prior.length > 0) {
        // No clobber (#803): a failed re-ensure must not replace a non-empty
        // persisted transcript with an empty one, and must not newly degrade a
        // source that has a good transcript on disk. Keep the prior segments.
        if (!isSingle) allSegments.push(...prior);
        degraded.delete(runSource.key);
      } else {
        writeArtifact(transcriptFile, { segments: result.segments });
        if (!isSingle) allSegments.push(...result.segments);
        if (result.transcriptionFailed) degraded.add(runSource.key);
        else degraded.delete(runSource.key);
      }
      if (result.detail) detailParts.push(result.detail);
    }

    if (manifest.sources.length > 1) {
      allSegments.sort((a, b) => a.start - b.start);
      writeArtifact(path.join(dir, "transcript.json"), { segments: allSegments });
      // The clips phase has now persisted the vod sources' ready media, so the
      // run-level render spec can be resolved before the first preview is cut.
      // A source still missing media falls back; a defaulted source is
      // recomputed later once its real spec resolves.
      await ensureRenderSpec(manifest, dir, (file) => this.probeSpec(file));
    }

    const degradedKeys = sourcesOf(manifest).filter((runSource) => degraded.has(runSource.key)).map((runSource) => runSource.key);
    const noTranscript = sourcesOf(manifest).every((runSource) => degraded.has(runSource.key));
    const detail = detailParts.length > 0 ? detailParts.join(" ") : undefined;
    return {
      ...(detail ? { detail } : {}),
      transcript: { noTranscript, sources: degradedKeys },
    };
  }

  /** Write the segment map through the clips lane, no-oping when the run was discarded (#785). */
  private writeMap(dir: string, map: SegmentMap, runId: string): Promise<void> {
    return writeSegmentMap(dir, map, () => this.store.isTombstoned(runId));
  }

  /**
   * Fetch (create → confirm → download) one hosted VOD source's tiles through
   * the exact local clip machinery (Phase 5 Wave 5.5). The hosted prep owns
   * `planTiles` and the bundle geometry; this method owns only the Twitch
   * plumbing and the durable segment map. A re-prep or a later local run reuses
   * every held clip because the map is read here and `ensureClips` never
   * re-creates a segment that already has a clip id.
   */
  async pullClipTiles(input: {
    source: Extract<JobSource, { kind: "twitch-vod" }>;
    tiles: ClipTile[];
    sourceDir: string;
    runId: string;
    signal?: AbortSignal;
  }): Promise<SegmentMap> {
    const provider = this.clips;
    const editorId = await resolveClipEditor(provider, input.source.broadcasterId);
    // `resolveClipEditor` guarantees `provider` is present (it throws otherwise).
    const clips = provider as ClipsProvider;
    const signal = input.signal ?? new AbortController().signal;
    const { map, resetFailedTiles, changed } = this.initializeClipMap(input.sourceDir, input.tiles);
    if (changed) await this.writeMap(input.sourceDir, map, input.runId);
    await this.ensureClips(clips, editorId, input.source, input.tiles, map, input.sourceDir, input.runId, signal, resetFailedTiles);
    return map;
  }

  /**
   * Seed the segment map for the current tiles and reset untrustworthy `ready`
   * records. Shared by the local clips phase and hosted VOD prep so both read
   * the durable map the same way.
   */
  private initializeClipMap(
    sourceDir: string,
    tiles: readonly ClipTile[],
  ): { map: SegmentMap; resetFailedTiles: Set<string>; changed: boolean } {
    const map = readSegmentMap(sourceDir);
    // Tiles whose persisted `ready` record was demoted to `failed` below: the
    // create phase must not silently resurrect one in the same ensure.
    const resetFailedTiles = new Set<string>();
    let changed = false;
    for (const tile of tiles) {
      const existing = map.segments[tile.id];
      if (!existing) {
        map.segments[tile.id] = { state: "pending" };
        continue;
      }
      // A persisted `ready` is only trusted whole: with a clip id, a local
      // file, and the file still on disk. A ready record missing its local
      // file (or whose file is gone) resets to `confirmed` when it has a clip
      // id, so it re-downloads — never re-creates. A ready record with no
      // clip id cannot be trusted at all: it resets to `failed` with a named
      // reason and is left failed for this ensure (a later ensure retries it
      // from scratch, like any other no-id failure).
      if (existing.state === "ready") {
        if (!existing.clipId) {
          existing.state = "failed";
          existing.reason = "The clip record is missing its clip reference or downloaded file.";
          delete existing.localFile;
          delete existing.durationSec;
          resetFailedTiles.add(tile.id);
          changed = true;
        } else if (existing.localFile === undefined || !fs.existsSync(existing.localFile)) {
          existing.state = "confirmed";
          delete existing.localFile;
          delete existing.durationSec;
          delete existing.reason;
          changed = true;
        }
      }
    }
    return { map, resetFailedTiles, changed };
  }

  /** Run create → confirm → download → transcribe for ONE twitch-vod source's picks. */
  private async clipsForSource(
    source: Extract<JobSource, { kind: "twitch-vod" }>,
    sourceDir: string,
    sourcePicks: HighlightPick[],
    runId: string,
    signal: AbortSignal,
  ): Promise<{ segments: ShortlistSegment[]; detail?: string; transcriptionFailed: boolean }> {
    const provider = this.clips;
    const editorId = await resolveClipEditor(provider, source.broadcasterId);
    // `resolveClipEditor` guarantees `provider` is present (it throws otherwise).
    const clips = provider as ClipsProvider;

    const name = sourceTitleOf(source);
    const dateYmd = formatYmd(source.vodCreatedAtMs);
    const tiles = planTiles(sourcePicks, source.vodDurationSec, name, dateYmd);

    const { map, resetFailedTiles, changed } = this.initializeClipMap(sourceDir, tiles);
    // Persist the resets now: a reset-to-`failed` segment may produce no
    // downstream write in this ensure, and an unpersisted reset would leave
    // the corrupt `ready` record on disk.
    if (changed) await this.writeMap(sourceDir, map, runId);

    await this.ensureClips(clips, editorId, source, tiles, map, sourceDir, runId, signal, resetFailedTiles);

    // A discard while the create/confirm/download ran stops the phase here: the
    // transcription below would otherwise write clip artifacts back into a run
    // directory the discard already removed (#785). Throwing (rather than
    // returning a result) also skips the caller's transcript write.
    if (this.store.isTombstoned(runId)) {
      throw new StepError("The run was discarded while its clips were being prepared.");
    }

    let detail: string | undefined;
    let segments: ShortlistSegment[] = [];
    let transcriptionFailed = false;
    try {
      segments = await this.transcribeClips(tiles, map, sourceDir, signal);
    } catch (err) {
      // A transcription failure for clip media degrades: the source keeps its
      // no-transcript state and the reason is in the step detail. It never
      // fails the clips step's ready media.
      detail = err instanceof Error ? err.message : "Transcription failed.";
      transcriptionFailed = true;
    }

    // The detail counts cover only the current picks' segments, not stale
    // segments left over from an earlier pick set.
    const ready = tiles.filter((tile) => map.segments[tile.id]?.state === "ready").length;
    const failed = tiles.filter((tile) => map.segments[tile.id]?.state === "failed").length;
    if (failed > 0) detail = `${ready} clip(s) ready; ${failed} clip(s) could not be fetched${detail ? `. ${detail}` : ""}.`;
    return { segments, ...(detail ? { detail } : {}), transcriptionFailed };
  }

  /** Run the create → confirm → download state machine over the current tiles. */
  private async ensureClips(
    provider: ClipsProvider,
    editorId: string,
    source: Extract<JobSource, { kind: "twitch-vod" }>,
    tiles: ClipTile[],
    map: SegmentMap,
    dir: string,
    runId: string,
    signal: AbortSignal,
    resetFailedTiles: ReadonlySet<string>,
  ): Promise<void> {
    // Create: every segment without a clip id. A segment with an id is never
    // re-created. A segment reset to `failed` from an untrusted persisted
    // `ready` (see performClipsStep) is skipped this ensure: its failure is the
    // outcome, not a silent re-create.
    //
    // Durable intent (#772): a create is never attempted before the attempt
    // marker is persisted. A crash or write failure in the window after Twitch
    // creates a clip but before its id is written leaves the marker with no id;
    // the next ensure reconciles against the broadcaster's clips and adopts
    // the orphan instead of creating a duplicate.
    let index = 0;
    // The start of the previous create attempt in this ensure, for the pacing
    // rule (#443 GAP 1). Cleared each ensure: a later ensure creates only
    // segments that still have no clip id, and pacing never applies across a
    // resume.
    const createClock: { lastStartedAtMs?: number } = {};
    for (const tile of tiles) {
      if (signal.aborted) return;
      const record = map.segments[tile.id];
      if (record.clipId || resetFailedTiles.has(tile.id)) continue;
      index += 1;
      await this.noteProgress(runId, "clips", `Creating clip ${index}…`);

      // Reconciliation: a marker with no clip id means the clip may exist.
      if (record.createAttemptedAtMs !== undefined) {
        const resolved = await this.reconcileClip(provider, source, tile, record, map, dir, runId, signal);
        if (signal.aborted) return;
        if (this.store.isTombstoned(runId)) return;
        if (resolved) continue; // adopted, or failed on ambiguity — never create here.
        // Zero matches: the create never landed. Clear the marker and create fresh.
        delete record.createAttemptedAtMs;
      }

      // Persist the intent marker BEFORE asking Twitch, so a create is never
      // un-recorded. If the write fails, do not create: fail the segment honestly.
      record.createAttemptedAtMs = this.now();
      try {
        await this.writeMap(dir, map, runId);
      } catch {
        if (signal.aborted) return;
        record.state = "failed";
        record.reason = "The clip could not be created — the attempt could not be recorded.";
        continue;
      }
      if (signal.aborted) return;

      try {
        const created = await this.createClipWithRetry(provider, {
          broadcasterId: source.broadcasterId,
          editorId,
          vodId: source.vodId,
          vodOffsetSec: tile.vodOffsetSec,
          durationSec: tile.durationSec,
          title: tile.title,
        }, signal, createClock);
        // The clip exists on Twitch; recheck the step before recording it. An
        // aborted create's outcome is unknown and is left for reconciliation.
        if (signal.aborted) return;
        if (this.store.isTombstoned(runId)) return;
        record.clipId = created.id;
        // The public page URL is persisted with the id (#443 GAP 2). The row
        // URL from confirm replaces this canonical page when Twitch supplies it.
        record.url = clipPublicUrl(created.id);
        record.state = "created";
        delete record.reason;
        delete record.createAttemptedAtMs;
      } catch (err) {
        if (signal.aborted) return;
        if (this.store.isTombstoned(runId)) return;
        record.state = "failed";
        // A rate-limit exhaustion is plain and actionable (#443 GAP 1); every
        // other provider error keeps its own message.
        record.reason = isClipRateLimitError(err)
          ? "Twitch is rate limiting clip creation. Try again in a few minutes."
          : err instanceof Error ? err.message : "The clip could not be created.";
        // Keep the marker: the clip may still exist (a 202 with no parseable id
        // throws after the clip exists); reconciliation adopts it next ensure.
      }
      await this.writeMap(dir, map, runId);
    }

    await this.confirmClips(provider, tiles, map, dir, runId, signal);
    await this.downloadClips(provider, editorId, source, tiles, map, dir, runId, signal);
  }

  /**
   * One create call with the #443 GAP 1 pacing and 429 rule.
   *
   * Pacing is time-based like the #835 poll pacing: measured from the previous
   * create attempt's start, so no two create calls in one ensure are closer
   * than {@link CLIPS_CREATE_INTERVAL_MS}. A 429 is safe to retry because Twitch
   * rejected the create; the durable attempt marker stays set across the whole
   * sequence, so an ambiguous outcome (any other error, or an abort) is still
   * left to reconciliation exactly as before. After the bounded retries the
   * last error is thrown and the caller records the plain rate-limit reason.
   */
  private async createClipWithRetry(
    provider: ClipsProvider,
    input: Parameters<ClipsProvider["createClipFromVod"]>[0],
    signal: AbortSignal,
    clock: { lastStartedAtMs?: number },
  ): Promise<{ id: string; editUrl: string }> {
    let retries = 0;
    for (;;) {
      if (signal.aborted) throw new Error("The clip creation was cancelled.");
      if (clock.lastStartedAtMs !== undefined) {
        const elapsed = this.now() - clock.lastStartedAtMs;
        if (elapsed < CLIPS_CREATE_INTERVAL_MS) await this.delayMs(CLIPS_CREATE_INTERVAL_MS - elapsed, signal);
        if (signal.aborted) throw new Error("The clip creation was cancelled.");
      }
      clock.lastStartedAtMs = this.now();
      try {
        return await provider.createClipFromVod(input, signal);
      } catch (err) {
        if (signal.aborted || !isClipRateLimitError(err) || retries >= CLIPS_CREATE_429_MAX_RETRIES) throw err;
        await this.delayMs(CLIPS_CREATE_429_BACKOFF_MS * 2 ** retries, signal);
        retries += 1;
      }
    }
  }

  /**
   * Reconcile a segment that carries an attempt marker but no clip id against
   * the broadcaster's clips (#772). Returns true when the segment was resolved
   * (an orphan was adopted, or the segment was failed on ambiguity) and the
   * caller must NOT create; false when no clip matched (the create never
   * landed) and the caller may create fresh. Never guesses and never creates on
   * top of an unknown state.
   */
  private async reconcileClip(
    provider: ClipsProvider,
    source: Extract<JobSource, { kind: "twitch-vod" }>,
    tile: ClipTile,
    record: SegmentRecord,
    map: SegmentMap,
    dir: string,
    runId: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const attemptedAtMs = record.createAttemptedAtMs as number;
    let clips: HelixClip[];
    try {
      clips = await provider.listClipsByBroadcaster({
        broadcasterId: source.broadcasterId,
        startedAt: new Date(attemptedAtMs - RECONCILE_CLOCK_SLACK_MS).toISOString(),
      }, signal);
    } catch {
      if (signal.aborted) return false;
      // Cannot reconcile; fail honestly rather than guess. The marker stays so a
      // later ensure can try again.
      record.state = "failed";
      record.reason = "The clip could not be matched to an existing clip — Twitch returned an error.";
      await this.writeMap(dir, map, runId);
      return true;
    }
    // Recheck the step after the listing resolves: an abort that raced the
    // provider's response must not mutate or write on the adopt/ambiguity paths
    // (#773). The marker on disk already carries the unknown state.
    if (signal.aborted) return false;
    if (this.store.isTombstoned(runId)) return false;
    const matches = clips.filter((clip) => clipMatchesTile(clip, source.vodId, tile, attemptedAtMs));
    if (matches.length === 1) {
      const adopted = matches[0] as HelixClip;
      record.clipId = adopted.id;
      // The adopted orphan is already public; keep its page URL (#443 GAP 2).
      record.url = clipPublicUrl(adopted.id, adopted.url);
      record.state = "created";
      delete record.reason;
      delete record.createAttemptedAtMs;
      await this.writeMap(dir, map, runId);
      return true;
    }
    if (matches.length > 1) {
      record.state = "failed";
      record.reason = "Several clips match this moment and could not be told apart; none was used.";
      await this.writeMap(dir, map, runId);
      return true;
    }
    return false;
  }

  /** Poll `getClipsById` (batched) until each clip leaves processing or the budget expires. */
  private async confirmClips(
    provider: ClipsProvider,
    tiles: ClipTile[],
    map: SegmentMap,
    dir: string,
    runId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const needing = tiles
      .filter((tile) => {
        const record = map.segments[tile.id];
        return record.clipId !== undefined && record.localFile === undefined && record.state !== "confirmed";
      })
      .map((tile) => ({ tile, record: map.segments[tile.id] }));
    if (needing.length === 0) return;

    const deadline = this.now() + CLIPS_CONFIRM_BUDGET_MS;
    let remaining = needing;
    while (remaining.length > 0 && this.now() < deadline && !signal.aborted && !this.store.isTombstoned(runId)) {
      await this.noteProgress(runId, "clips", `Confirming ${remaining.length} clip(s)…`);
      // Pacing is time-based (#835): every poll is separated by at least
      // CLIPS_POLL_INTERVAL_MS measured from this poll's start, even when the
      // poll saw progress. Progress-based pacing let a busy listing trigger a
      // burst of requests and a 429.
      const pollStartedAt = this.now();
      // Each poll is bounded in flight by the remaining confirm budget (#800):
      // a hung `getClipsById` is cut at the deadline, not left to the 30-minute
      // step timeout. A poll cut by the budget timer is budget expiry, never a
      // Twitch error and never a step abort.
      const poll = this.pollSignal(signal, deadline);
      let clips: HelixClip[] = [];
      // Segments whose individual retry after a batch error failed. Only these
      // are stamped failed by this iteration; segments the poll did not reach
      // stay in `next` and keep waiting within their budget (#835).
      const failedThisPoll = new Set<(typeof remaining)[number]>();
      try {
        clips = await provider.getClipsById(remaining.map((entry) => entry.record.clipId as string), poll.signal);
      } catch {
        // Recheck per iteration: an abort during the poll must not mutate.
        if (signal.aborted) return;
        if (poll.signal.aborted) break; // budget expiry → the still-processing stamp below.
        // One transient batch error must not fail every outstanding segment.
        // Retry each segment alone inside the confirm budget: a segment that
        // succeeds is processed normally, and only the segment(s) whose own
        // retry errors are stamped failed. A retry cut by the budget leaves its
        // segment waiting for the still-processing stamp below.
        for (const entry of remaining) {
          if (signal.aborted || this.store.isTombstoned(runId)) return;
          const one = this.pollSignal(signal, deadline);
          try {
            clips.push(...await provider.getClipsById([entry.record.clipId as string], one.signal));
          } catch {
            if (signal.aborted) return;
            if (one.signal.aborted) continue; // budget expiry: leave it waiting
            entry.record.state = "failed";
            entry.record.reason = "The clip could not be confirmed — Twitch returned an error.";
            await this.writeMap(dir, map, runId);
            failedThisPoll.add(entry);
          } finally {
            one.cleanup();
          }
        }
      } finally {
        poll.cleanup();
      }
      // Recheck the step before mutating or writing: an abort during the poll
      // leaves the segments at their prior state.
      if (signal.aborted) return;
      if (this.store.isTombstoned(runId)) return;
      const byId = new Map(clips.map((clip) => [clip.id, clip]));
      const next: typeof remaining = [];
      for (const entry of remaining) {
        if (signal.aborted || this.store.isTombstoned(runId)) break;
        if (failedThisPoll.has(entry)) continue;
        const clip = byId.get(entry.record.clipId as string);
        if (clip && clip.state === "ready") {
          entry.record.state = "confirmed";
          // The row's public page URL wins once Twitch returns the clip (#443
          // GAP 2); a missing row URL falls back to the canonical page.
          entry.record.url = clipPublicUrl(entry.record.clipId as string, clip.url);
          await this.writeMap(dir, map, runId);
        } else {
          next.push(entry);
        }
      }
      if (signal.aborted) return;
      // Wait the balance of the fixed interval, whether or not this poll made
      // progress. A poll that itself took longer than the interval needs none.
      if (next.length > 0) {
        const elapsed = this.now() - pollStartedAt;
        if (elapsed < CLIPS_POLL_INTERVAL_MS) await this.delayMs(CLIPS_POLL_INTERVAL_MS - elapsed, signal);
      }
      remaining = next;
    }
    // Only a budget expiry stamps the still-processing reason. An aborted loop
    // leaves segments the loop never resolved at their prior state.
    if (!signal.aborted && !this.store.isTombstoned(runId)) {
      for (const entry of remaining) {
        // Recheck per iteration: an abort during the stamp must stop the loop.
        if (signal.aborted) break;
        entry.record.state = "failed";
        entry.record.reason = "The clip is still processing.";
        await this.writeMap(dir, map, runId);
      }
    }
  }

  /**
   * A per-call abort signal for a provider poll (#800): the step signal combined
   * with a deadline, so a hung poll is cut in flight at the deadline instead of
   * hanging until the 30-minute step timeout. Returns the combined signal and a
   * cleanup that removes the listener and cancels the deadline timer.
   */
  private pollSignal(signal: AbortSignal, deadlineMs: number): { signal: AbortSignal; cleanup: () => void } {
    const controller = new AbortController();
    const forward = (): void => controller.abort();
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", forward, { once: true });
    const remainingMs = deadlineMs - this.now();
    let timer: () => void = () => undefined;
    if (remainingMs <= 0) {
      controller.abort();
    } else {
      timer = this.schedule(remainingMs, () => controller.abort());
    }
    return {
      signal: controller.signal,
      cleanup: () => {
        signal.removeEventListener("abort", forward);
        timer();
      },
    };
  }

  /** Poll `getClipDownloads` (batched) and download each confirmed clip within its window. */
  private async downloadClips(
    provider: ClipsProvider,
    editorId: string,
    source: Extract<JobSource, { kind: "twitch-vod" }>,
    tiles: ClipTile[],
    map: SegmentMap,
    dir: string,
    runId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const downloading = tiles
      .filter((tile) => {
        const record = map.segments[tile.id];
        return record.clipId !== undefined && record.state === "confirmed" && record.localFile === undefined;
      })
      .map((tile) => ({ tile, record: map.segments[tile.id] }));
    if (downloading.length === 0) return;

    const windowStart = new Map<string, number>();
    let remaining = downloading;
    while (remaining.length > 0 && !signal.aborted && !this.store.isTombstoned(runId)) {
      const nowMs = this.now();
      await this.noteProgress(runId, "clips", `Downloading ${remaining.length} clip(s)…`);
      // Bound the URL poll in flight by the earliest remaining window deadline
      // (#800): a hung `getClipDownloads` is cut when the first tile's window
      // expires, not left to the 30-minute step timeout. A cut is not an error
      // and not an abort — the per-entry window check below fails the expired
      // tiles.
      let earliestDeadlineMs = Number.POSITIVE_INFINITY;
      for (const entry of remaining) {
        const startMs = windowStart.get(entry.tile.id) ?? nowMs;
        earliestDeadlineMs = Math.min(earliestDeadlineMs, startMs + CLIPS_DOWNLOAD_WINDOW_MS);
      }
      const poll = this.pollSignal(signal, earliestDeadlineMs);
      let rows: ClipDownload[];
      try {
        rows = await provider.getClipDownloads({
          editorId,
          broadcasterId: source.broadcasterId,
          clipIds: remaining.map((entry) => entry.record.clipId as string),
        }, poll.signal);
      } catch {
        poll.cleanup();
        if (signal.aborted) return;
        if (poll.signal.aborted) {
          // Cut by the window deadline: report no URLs this pass.
          rows = [];
        } else {
          // A genuine poll error marks the affected segments failed and the
          // step completes with the partial state recorded.
          for (const entry of remaining) {
            if (signal.aborted || this.store.isTombstoned(runId)) break;
            entry.record.state = "failed";
            entry.record.reason = "The clip could not be downloaded — Twitch returned an error.";
            await this.writeMap(dir, map, runId);
          }
          return;
        }
      }
      poll.cleanup();
      if (this.store.isTombstoned(runId)) return;
      // Refresh the clock after the poll returns or is cut (#800): the
      // per-entry window-expiry check below must see the time that elapsed
      // during a hung poll, not the loop-top timestamp, or a budget-cut poll
      // leaves expired entries alive for one wasted extra cycle. The window's
      // first-seen anchor (`windowStart`) still uses the loop-top `nowMs`, so
      // the window length itself is unchanged.
      const nowAfterPoll = this.now();
      const byId = new Map(rows.map((row) => [row.clipId, row]));
      const next: typeof remaining = [];
      for (const entry of remaining) {
        if (signal.aborted || this.store.isTombstoned(runId)) break;
        if (!windowStart.has(entry.tile.id)) windowStart.set(entry.tile.id, nowMs);
        const startMs = windowStart.get(entry.tile.id) as number;
        const deadlineMs = startMs + CLIPS_DOWNLOAD_WINDOW_MS;
        if (nowAfterPoll - startMs >= CLIPS_DOWNLOAD_WINDOW_MS) {
          entry.record.state = "failed";
          entry.record.reason = "The clip download did not finish in time.";
          await this.writeMap(dir, map, runId);
          continue;
        }
        // A null or absent URL means not-ready, never an error.
        const url = byId.get(entry.record.clipId as string)?.landscapeUrl ?? null;
        if (!url) {
          next.push(entry);
          continue;
        }
        const destFile = path.join(dir, "clips", `${entry.tile.id}.mp4`);
        const downloaded = await downloadClipUrl(this.fetchImpl, url, destFile, { signal, deadlineMs, now: this.now, isTombstoned: () => this.store.isTombstoned(runId) });
        if (!downloaded.ok) {
          if (downloaded.permanent) {
            // A permanent refusal (non-https URL, redirect validation failure,
            // window expiry) fails the segment immediately with its real reason,
            // never retried for the full window.
            entry.record.state = "failed";
            entry.record.reason = downloaded.reason;
            await this.writeMap(dir, map, runId);
          } else if (!signal.aborted && !this.store.isTombstoned(runId)) {
            next.push(entry);
          }
          continue;
        }
        // Transfer-window enforcement extends past the transfer itself: an
        // abort or window expiry is rechecked before probing and again after
        // the probe await, so neither can be stamped `ready` afterwards. An
        // abort leaves the segment untouched (still `confirmed`, resumable);
        // an expiry fails it with the window reason.
        if (signal.aborted) break;
        if (this.store.isTombstoned(runId)) break;
        if (this.now() >= deadlineMs) {
          entry.record.state = "failed";
          entry.record.reason = "The clip download did not finish in time.";
          await this.writeMap(dir, map, runId);
          continue;
        }
        const probe = await this.media.probe(destFile, { signal });
        if (signal.aborted) break;
        if (this.store.isTombstoned(runId)) break;
        if (this.now() >= deadlineMs) {
          entry.record.state = "failed";
          entry.record.reason = "The clip download did not finish in time.";
          await this.writeMap(dir, map, runId);
          continue;
        }
        if (!probe.ok) {
          entry.record.state = "failed";
          entry.record.reason = probe.message;
          await this.writeMap(dir, map, runId);
          continue;
        }
        const actualSec = probe.info.durationMs / 1000;
        if (probe.info.width !== null && probe.info.height !== null && probe.info.height > probe.info.width) {
          entry.record.state = "failed";
          entry.record.reason = "Portrait clips are not supported yet.";
          await this.writeMap(dir, map, runId);
          continue;
        }
        if (!durationWithinTolerance(actualSec, entry.tile.durationSec)) {
          entry.record.state = "failed";
          entry.record.reason = "The clip's length did not match the requested range.";
          await this.writeMap(dir, map, runId);
          continue;
        }
        entry.record.state = "ready";
        entry.record.localFile = destFile;
        entry.record.durationSec = actualSec;
        entry.record.width = probe.info.width;
        entry.record.height = probe.info.height;
        entry.record.fps = probe.info.fps;
        // #844: a VOD tile may carry no audio stream. Record what the probe
        // measured so normalization can synthesize silence for it, exactly as
        // a file pick's own probe flag does.
        entry.record.hasAudio = probe.info.hasAudio;
        await this.writeMap(dir, map, runId);
      }
      if (next.length > 0 && next.length === remaining.length) await this.delayMs(CLIPS_POLL_INTERVAL_MS, signal);
      remaining = next;
    }
  }

  /** Transcribe every unique ready tile once and map the segments onto the VOD timeline. */
  private async transcribeClips(
    tiles: ClipTile[],
    map: SegmentMap,
    dir: string,
    signal: AbortSignal,
  ): Promise<ShortlistSegment[]> {
    // Per-tile transcription cache (#803): a tile whose media is unchanged (same
    // clipId) and whose transcription already succeeded is reused, never re-run
    // through ffmpeg/whisper on a later ensure.
    const cacheFile = path.join(dir, CLIP_TILES_TRANSCRIPT_FILE);
    const cache = readTileTranscriptCache(dir);
    const segmentsByTile = new Map<string, ShortlistSegment[]>();
    let cacheDirty = false;
    for (const tile of tiles) {
      const record = map.segments[tile.id];
      if (record.state !== "ready" || record.localFile === undefined) continue;
      const cached = cache.get(tile.id);
      if (cached && cached.clipId === record.clipId) {
        segmentsByTile.set(tile.id, cached.segments);
        continue;
      }
      const wav = path.join(dir, "clips", `${tile.id}.wav`);
      const prep = await this.media.run("ffmpeg", transcriptionPrepArgs(record.localFile, wav), { signal });
      if (!prep.ok || prep.code !== 0) throw new StepError("A clip could not be prepared for transcription.");
      const transcribed = await this.whisper.transcribe({ audio: wav, model: this.settings().whisperModel }, undefined, signal);
      if (!transcribed.ok) {
        throw new StepError(transcribed.detail ? `${transcribed.message} ${transcribed.detail}` : transcribed.message, transcribed.code);
      }
      const clipStart = record.durationSec !== undefined ? tile.vodOffsetSec - record.durationSec : tile.vodOffsetSec - tile.durationSec;
      const segments = transcribed.segments.map((segment) => offsetSegment(segment, clipStart));
      segmentsByTile.set(tile.id, segments);
      if (record.clipId) {
        cache.set(tile.id, { clipId: record.clipId, segments });
        cacheDirty = true;
      }
    }
    // The cache only records a fully successful pass; a throw above leaves the
    // prior cache (and any prior transcript) untouched.
    if (cacheDirty) writeTileTranscriptCache(cacheFile, cache);
    const all: ShortlistSegment[] = [];
    for (const tile of tiles) {
      const segments = segmentsByTile.get(tile.id);
      if (segments) all.push(...segments);
    }
    all.sort((a, b) => a.start - b.start);
    return all;
  }

  /** Probe a ready tile's real dimensions for the render spec (#802). Null when unprobeable. */
  private async probeSpec(file: string): Promise<RenderSpecSource | null> {
    const result = await this.media.probe(file);
    if (!result.ok || result.info.width === null || result.info.height === null) return null;
    return { width: result.info.width, height: result.info.height, fps: result.info.fps ?? DEFAULT_RENDER_SOURCE.fps };
  }

  private withTimeout<T>(step: WorkStep, work: () => Promise<T>, controller: AbortController, label?: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (controller.signal.aborted) {
        reject(new StepError("Cancelled by the user."));
        return;
      }
      const onAbort = () => reject(new StepError("Cancelled by the user."));
      controller.signal.addEventListener("abort", onAbort, { once: true });
      const timer = this.schedule(this.stepTimeoutMs, () => {
        // Reject first so the timeout reason wins, then abort the step's
        // controller so its child work (ffmpeg, whisper) is actually stopped.
        reject(new StepError(label ? `The ${step} step timed out for ${label}.` : `The ${step} step timed out.`));
        controller.abort();
      });
      void work().then(
        (value) => {
          controller.signal.removeEventListener("abort", onAbort);
          timer();
          resolve(value);
        },
        (err: unknown) => {
          controller.signal.removeEventListener("abort", onAbort);
          timer();
          reject(err);
        },
      );
    });
  }

  /**
   * Touch the manifest heartbeat on an interval so a live run never looks stale.
   * The returned stop function cancels future ticks and waits for any write
   * already in flight, so a heartbeat cannot queue a stale manifest behind the
   * step's terminal write and clobber it.
   */
  private armHeartbeat(runId: string): () => Promise<void> {
    let cancelled = false;
    const inFlight = new Set<Promise<void>>();
    const tick = () => {
      if (cancelled) return;
      const manifest = this.store.read(runId);
      if (manifest && this.isHeartbeatLive(manifest)) {
        const write = this.store.write({ ...manifest, heartbeat: this.now() }).catch(() => undefined);
        inFlight.add(write);
        void write.finally(() => inFlight.delete(write));
      }
      if (!cancelled) this.schedule(HEARTBEAT_MS, tick);
    };
    this.schedule(HEARTBEAT_MS, tick);
    return async () => {
      cancelled = true;
      while (inFlight.size > 0) await Promise.all([...inFlight]);
    };
  }

  /**
   * A run is "live" for heartbeat purposes while prep is running (no report
   * yet) or while a post-report step (the clips phase, review, render) is in
   * flight. The clips phase is long-running, so its heartbeat must keep
   * refreshing or the watchdog would mark it stale mid-download.
   */
  private isHeartbeatLive(manifest: JobManifest): boolean {
    if (!manifest.report) return true;
    return Object.values(manifest.steps).some((record) => record.status === "running");
  }

  /**
   * Record a progress line on the running step's detail so a long transcribe
   * never looks hung. The store write refreshes the heartbeat at the same
   * time. Mirrors the shape HF-1 removed for install progress.
   */
  private async noteProgress(runId: string, step: WorkStep, message: string): Promise<void> {
    const manifest = this.store.read(runId);
    if (!manifest) return;
    const record = manifest.steps[step];
    if (record.status !== "running") return;
    await this.store.write({
      ...manifest,
      heartbeat: this.now(),
      steps: { ...manifest.steps, [step]: { ...record, detail: message } },
    });
  }

  private finish(manifest: JobManifest, artifacts: Record<string, string>, status: RunReport["status"], summary: string, failedStep: JobManifest["step"] | undefined, reason: string): Promise<JobManifest> {
    const now = this.now();
    const report: RunReport = {
      status,
      summary,
      artifacts,
      finishedAt: now,
    };
    if (failedStep) {
      report.failedStep = failedStep;
      report.reason = reason;
    }
    const done: FinishedManifest = {
      ...manifest,
      heartbeat: now,
      report,
      steps: closeClipsForSources(manifest.sources, {
        ...manifest.steps,
        ...(failedStep ? { [failedStep]: { ...manifest.steps[failedStep], status: "failed" as const, endedAt: now, detail: reason } } : {}),
      }),
    };
    this.log(`highlights run finished: ${status} — ${summary}`);
    // The index row goes out before the manifest write is awaited, as the job
    // store sends it for an interrupted run (#485). The two are written
    // together and neither holds the other up, so the run's promise resolves
    // when both are on disk.
    const row = this.index ? this.index.record(runIndexRow(done)) : Promise.resolve();
    return Promise.all([row, this.store.write(done)]).then(() => this.store.read(done.runId) ?? done);
  }
}

/** The interrupted resume point, when the report's step is one the prep pipeline runs. */
function interruptedWorkStep(step: JobManifest["step"] | undefined): WorkStep | undefined {
  if (step === "source" || step === "transcribe" || step === "scan" || step === "shortlist") return step;
  return undefined;
}

function defaultSourceStart(sourcePath: string): number {
  try {
    const stat = fs.statSync(sourcePath);
    return Math.round(stat.birthtimeMs || stat.mtimeMs);
  } catch {
    return Date.now();
  }
}

function defaultSchedule(ms: number, fn: () => void): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

function defaultDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function writeArtifact(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

/** Write an artifact through a temp file and rename, so a crash leaves the prior file intact (#843). */
function writeArtifactAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${tempSequence++}`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value));
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Whether a per-source candidate artifact exists, parses, and carries its candidate array (#843). */
function candidateFileIsValid(file: string): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { candidates?: unknown };
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray(parsed.candidates);
  } catch {
    return false;
  }
}

/** Read the per-tile transcription cache (#803); absent or malformed reads empty. */
function readTileTranscriptCache(sourceDir: string): Map<string, { clipId: string; segments: ShortlistSegment[] }> {
  const out = new Map<string, { clipId: string; segments: ShortlistSegment[] }>();
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(sourceDir, CLIP_TILES_TRANSCRIPT_FILE), "utf8")) as Record<string, unknown>;
    for (const [id, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const row = value as Record<string, unknown>;
      if (typeof row.clipId !== "string" || !Array.isArray(row.segments)) continue;
      out.set(id, { clipId: row.clipId, segments: row.segments as ShortlistSegment[] });
    }
  } catch {
    // Absent or malformed cache reads as empty, never a crash.
  }
  return out;
}

/** Persist the per-tile transcription cache (#803). */
function writeTileTranscriptCache(cacheFile: string, cache: Map<string, { clipId: string; segments: ShortlistSegment[] }>): void {
  const obj: Record<string, { clipId: string; segments: ShortlistSegment[] }> = {};
  for (const [id, entry] of cache) obj[id] = entry;
  writeArtifact(cacheFile, obj);
}

let tempSequence = 0;

/**
 * A temporary path in the artifact's own directory. The suffix ends in `.mp4`
 * so media fakes and real ffmpeg both treat it as a media file; the artifact is
 * renamed onto its final name only after the whole recipe succeeds.
 */
function atomicTempPath(finalPath: string): string {
  tempSequence += 1;
  const dir = path.dirname(finalPath);
  const base = path.basename(finalPath);
  return path.join(dir, `.${base}.tmp-${process.pid}-${tempSequence}.mp4`);
}

function removeQuietly(file: string): void {
  fs.rmSync(file, { force: true });
}

/** Rename a completed temp onto its artifact path; a fake that wrote nothing is a no-op. */
function commitTemp(temp: string, finalPath: string): void {
  if (fs.existsSync(temp)) fs.renameSync(temp, finalPath);
}

/** The probe fields the render path reads; a missing/partial probe is duration 0 with audio. */
function readProbe(file: string): { durationMs: number; hasAudio: boolean } {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { durationMs?: unknown; hasAudio?: unknown };
    return {
      durationMs: typeof parsed.durationMs === "number" ? parsed.durationMs : 0,
      hasAudio: parsed.hasAudio !== false,
    };
  } catch {
    return { durationMs: 0, hasAudio: true };
  }
}

function readSegments(file: string): ShortlistSegment[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { segments?: ShortlistSegment[] };
    return parsed.segments ?? [];
  } catch {
    return [];
  }
}

/** A persisted transcript's segments plus its `noTranscript` flag, or null when absent or malformed. */
function readTranscriptFile(file: string): { segments: ShortlistSegment[]; noTranscript?: boolean } | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { segments?: unknown; noTranscript?: unknown };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.segments)) return null;
    const segments = parsed.segments as ShortlistSegment[];
    return { segments, ...(parsed.noTranscript === true ? { noTranscript: true } : {}) };
  } catch {
    return null;
  }
}

/** Whether a transcript artifact exists and parses (even the honest-empty shape). */
function transcriptExists(file: string): boolean {
  return readTranscriptFile(file) !== null;
}

/** A persisted chunk, or null when the file is absent or does not parse. */
function readChunk(file: string): { startSec: number; segments: ShortlistSegment[] } | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { startSec?: number; segments?: ShortlistSegment[] };
    if (typeof parsed.startSec !== "number" || !Array.isArray(parsed.segments)) return null;
    return { startSec: parsed.startSec, segments: parsed.segments };
  } catch {
    return null;
  }
}

/** Read the persisted scan artifact (loudness, silence, scenes). */
export function readScan(file: string): { peaks: ShortlistLoudness[]; silence: ShortlistSilence[]; scenes: number[]; durationMs?: number } | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as never;
  } catch {
    return null;
  }
}

function readCandidates(file: string): number {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { candidates?: unknown[] };
    return Array.isArray(parsed.candidates) ? parsed.candidates.length : 0;
  } catch {
    return 0;
  }
}

/** A persisted per-source candidate list, or an empty list when absent or malformed. */
function readCandidateFile(file: string): ShortlistCandidate[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { candidates?: ShortlistCandidate[] };
    return Array.isArray(parsed.candidates) ? parsed.candidates : [];
  } catch {
    return [];
  }
}

export function readSignals(sourcePath: string, sourceStartMs: number, durationMs: number): { buckets: number[]; events: { atSec: number; kind: string; magnitude?: number }[] } | undefined {
  try {
    const text = fs.readFileSync(signalsPathFor(sourcePath), "utf8");
    const signals = parseHighlightSignals(text);
    if (!signals) return undefined;
    if (!signalsOverlapRecording(signals, sourceStartMs, durationMs / 1000)) return undefined;
    return mapSignalsToRecording(signals, sourceStartMs);
  } catch {
    return undefined;
  }
}

function readDuration(file: string): number {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { durationMs?: number };
    return typeof parsed.durationMs === "number" ? parsed.durationMs : 0;
  } catch {
    return 0;
  }
}
