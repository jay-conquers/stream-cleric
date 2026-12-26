/**
 * The highlights job runner. It advances a run through the pipeline (source →
 * transcribe → scan → shortlist), checkpoints the manifest after every
 * transition and on progress heartbeats, and always lands a delivery report —
 * success, partial, failed, cancelled, or interrupted. Silence is the one
 * outcome that must not happen.
 */

import fs from "node:fs";
import path from "node:path";
import { buildShortlist } from "../../shared/highlights-shortlist";
import type { ShortlistLoudness, ShortlistSegment, ShortlistSilence } from "../../shared/highlights-shortlist";
import { mapSignalsToRecording, parseHighlightSignals, signalsOverlapRecording, type HighlightSignals } from "../../shared/highlights-signals";
import type { HighlightsSettings, JobManifest, JobSource, RunReport } from "../../shared/highlights";
import { concatList, intermediateArgs } from "../../shared/highlights-render";
import { snapPicksForRender, type SnapRange } from "../../shared/highlights-snap";
import { HEARTBEAT_MS, closeClipsForSources, type HighlightsJobStore } from "./job-store";
import type { MediaRunner } from "./media";
import { transcriptionChunkArgs, transcriptionPrepArgs } from "./media";
import { runIndexRow, type FinishedManifest, type HighlightsRunIndex } from "./run-index";
import { concatReel, loudnormTwoPass } from "./render";
import { scanSignals } from "./scan";
import { readSelection } from "./selection";
import { primarySourceOf, sourceNameOf, sourcePathOf, sourceStartMsOf, sourceTitleOf } from "./source";
import {
  CLIPS_CONFIRM_BUDGET_MS,
  CLIPS_DOWNLOAD_WINDOW_MS,
  CLIPS_POLL_INTERVAL_MS,
  clipReadinessRefusal,
  downloadClipUrl,
  durationWithinTolerance,
  formatYmd,
  planPickMedia,
  planTiles,
  readSegmentMap,
  resolveClipEditor,
  writeSegmentMap,
  type ClipsProvider,
  type ClipTile,
  type MediaRange,
  type PickMediaPlan,
  type SegmentMap,
} from "./clips";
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
  store: HighlightsJobStore;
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
}

const DEFAULT_STEP_TIMEOUT_MS = 30 * 60 * 1000;

/** The transcribe step works in chunks of this many seconds of `audio.wav`. */
export const TRANSCRIBE_CHUNK_SEC = 300;

type WorkStep = "source" | "transcribe" | "scan" | "shortlist" | "clips" | "review" | "render";

/** What a step produced. `detail` lands on the done step record for a step that ends without doing its usual work. */
interface StepOutcome {
  artifact?: string;
  detail?: string;
  /** The run's transcript is the honest empty shape: transcription was skipped, not silently absent. */
  noTranscript?: boolean;
  /** The clips step transcribed its media, so a prep's `noTranscript` flag should be cleared. */
  clearNoTranscript?: boolean;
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
  private readonly store: HighlightsJobStore;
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
  }

  startRun(sourcePath: string): Promise<JobManifest> {
    const startMs = this.sourceStart(sourcePath);
    return this.startRunFromSource({ kind: "file", path: sourcePath, startMs });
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
      primarySourceOf(manifest).kind === "twitch-vod" ? ["clips", "review"] : ["review"],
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
      primarySourceOf(manifest).kind === "twitch-vod" ? ["clips", "render"] : ["render"],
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
      const outcome = await this.withTimeout(step, () => this.performStep(step, runId, stepController.signal), stepController);
      // Quiesce the heartbeat before the terminal write: a tick that read the
      // still-running manifest must not queue behind this write and undo it.
      await stopHeartbeat();
      const now = this.now();
      const done: JobManifest = {
        ...current,
        step,
        heartbeat: now,
        steps: { ...current.steps, [step]: { status: "done", startedAt: started, endedAt: now, ...(outcome.detail ? { detail: outcome.detail } : {}) } },
        ...(outcome.noTranscript ? { noTranscript: true } : {}),
      };
      if (outcome.clearNoTranscript) delete done.noTranscript;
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
    let current: JobManifest = { ...manifest };
    const artifacts: Record<string, string> = manifest.report?.artifacts ? { ...manifest.report.artifacts } : {};
    const work: WorkStep[] = ["source", "transcribe", "scan", "shortlist"];
    for (const step of work) {
      if (signal.aborted) return this.finish(current, artifacts, "cancelled", "This run was cancelled.", step, "Cancelled by the user.");
      if (current.steps[step].status === "done") continue;
      const result = await this.runStep(current, step, signal);
      if (result.artifact) artifacts[step] = result.artifact;
      current = result.manifest;
      if (current.report) {
        // Carry the artifacts of steps that finished before this one failed.
        const report = { ...current.report, artifacts: { ...current.report.artifacts, ...artifacts } };
        current = { ...current, report };
        await this.store.write(current);
        return current;
      }
    }
    const quiet = readCandidates(path.join(this.store.dirOf(current.runId), "candidates.json")) === 0;
    const summary = quiet
      ? "The run finished. The stream was quiet, so there are no candidates."
      : current.noTranscript
        ? SIGNALS_ONLY_SUMMARY
        : "The run finished and produced its shortlist.";
    return this.finish(current, artifacts, "success", summary, undefined, "");
  }

  private async runStep(manifest: JobManifest, step: WorkStep, runSignal: AbortSignal): Promise<{ manifest: JobManifest; artifact?: string }> {
    const started = this.now();
    const runId = manifest.runId;
    // Per-step controller: the step's timeout (and a step failure) abort this
    // so the step's child work (ffmpeg, the whisper helper) actually stops,
    // rather than only rejecting the runner's promise. The run-level cancel
    // signal is forwarded onto it too.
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
      const outcome = await this.withTimeout(step, () => this.performStep(step, runId, stepController.signal), stepController);
      // Quiesce the heartbeat before the terminal write so a late tick cannot
      // overwrite the finished step record.
      await stopHeartbeat();
      const now = this.now();
      const done: JobManifest = {
        ...current,
        step,
        heartbeat: now,
        steps: { ...current.steps, [step]: { status: "done", startedAt: started, endedAt: now, ...(outcome.detail ? { detail: outcome.detail } : {}) } },
        ...(outcome.noTranscript ? { noTranscript: true } : {}),
      };
      await this.store.write(done);
      this.log(`highlights step done: ${step}${outcome.detail ? `: ${outcome.detail}` : ""}`);
      return { manifest: done, artifact: outcome.artifact };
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

  private async performStep(step: WorkStep, runId: string, signal: AbortSignal): Promise<StepOutcome> {
    const manifest = this.store.read(runId);
    const primary = manifest ? primarySourceOf(manifest) : null;
    const sourcePath = primary ? sourcePathOf(primary) : "";
    const dir = this.store.dirOf(runId);
    if (step === "clips") {
      return this.performClipsStep(runId, dir, signal);
    }
    if (step === "review") {
      if (primary?.kind === "twitch-vod") {
        return { artifact: await this.renderClipPreviews(primary, dir, signal) };
      }
      return { artifact: await this.renderPreviews(sourcePath, dir, signal) };
    }
    if (step === "render") {
      if (primary?.kind === "twitch-vod") {
        return { artifact: await this.renderClipFinal(primary, dir, signal) };
      }
      return { artifact: await this.renderFinalStep(sourcePath, dir, signal) };
    }
    if (step === "source") {
      if (primary?.kind === "twitch-vod") {
        // A clip run has no local recording: duration is the VOD's, and there
        // is nothing to ffprobe. The probe artifact still carries the duration
        // the downstream steps read.
        const artifact = path.join(dir, "probe.json");
        writeArtifact(artifact, {
          durationMs: primary.vodDurationSec * 1000,
          width: null,
          height: null,
          fps: null,
          hasAudio: false,
          hasVideo: true,
        });
        return { artifact };
      }
      const probe = await this.media.probe(sourcePath);
      if (!probe.ok) throw new StepError(probe.message);
      if (probe.info.durationMs <= 0) throw new StepError("The recording has no duration.");
      if (!probe.info.hasAudio) throw new StepError("The recording has no audio track.");
      const artifact = path.join(dir, "probe.json");
      writeArtifact(artifact, probe.info);
      return { artifact };
    }
    if (step === "transcribe") {
      if (primary?.kind === "twitch-vod") {
        // There is no media to transcribe for a clip run. This is the NORMAL
        // prep outcome (design §6.1): the same signals-only shape a file run
        // degrades to when transcription is unavailable.
        const artifact = path.join(dir, "transcript.json");
        writeArtifact(artifact, { segments: [], noTranscript: true });
        return { artifact, detail: SIGNALS_ONLY_DETAIL, noTranscript: true };
      }
      try {
        return { artifact: await this.transcribeStep(sourcePath, runId, dir, signal) };
      } catch (err) {
        if (err instanceof StepError && err.code && TRANSCRIPTION_UNAVAILABLE_CODES.has(err.code)) {
          const durationMs = readDuration(path.join(dir, "probe.json"));
          const usableSignals = readSignals(sourcePath, primary ? sourceStartMsOf(primary) : 0, durationMs) !== undefined;
          if (usableSignals) {
            // Transcription cannot run on this machine, but the run's own
            // activity signals can still seed an honest shortlist. The step
            // ends done, so retryStep will not re-attempt transcription for
            // this run; a user who fixes setup starts a fresh run.
            const artifact = path.join(dir, "transcript.json");
            writeArtifact(artifact, { segments: [], noTranscript: true });
            return { artifact, detail: SIGNALS_ONLY_DETAIL, noTranscript: true };
          }
        }
        throw err;
      }
    }
    if (step === "scan") {
      if (primary?.kind === "twitch-vod") {
        // No decoded WAV and no ffmpeg: a clip run's candidates come from the
        // archived session's signals alone.
        const artifact = path.join(dir, "scan.json");
        writeArtifact(artifact, { peaks: [], silence: [], scenes: [] });
        return { artifact };
      }
      const wav = path.join(dir, "audio.wav");
      const scanned = await scanSignals(this.media, sourcePath, wav, signal);
      if (!scanned.ok) throw new StepError(scanned.message);
      const artifact = path.join(dir, "scan.json");
      writeArtifact(artifact, scanned.result);
      return { artifact };
    }
    const transcript = readSegments(path.join(dir, "transcript.json"));
    const scan = readScan(path.join(dir, "scan.json"));
    const durationMs = readDuration(path.join(dir, "probe.json"));
    const signals = primary?.kind === "twitch-vod"
      ? this.mappedSessionSignals(primary, durationMs / 1000)
      : readSignals(sourcePath, primary ? sourceStartMsOf(primary) : 0, durationMs);
    const candidates = buildShortlist({
      loudness: scan?.peaks ?? [],
      silence: scan?.silence ?? [],
      scenes: scan?.scenes ?? [],
      transcript,
      signals,
    });
    const artifact = path.join(dir, "candidates.json");
    writeArtifact(artifact, {
      candidates,
      quiet: candidates.length === 0,
      ...(manifest?.noTranscript ? { noTranscript: true } : {}),
    });
    return { artifact };
  }

  /**
   * A twitch-vod run's signals, mapped onto the VOD timeline with the session
   * start as the source zero — the CP-2 mapper, exactly as a file run maps its
   * sidecar. The session id is the session's `startedAtMs` as a string.
   */
  private mappedSessionSignals(source: Extract<JobSource, { kind: "twitch-vod" }>, durationSec: number): { buckets: number[]; events: { atSec: number; kind: string; magnitude?: number }[] } | undefined {
    const signals = this.sessionSignals?.(String(source.sessionStartedAtMs));
    if (!signals) return undefined;
    const sourceStartMs = sourceStartMsOf(source);
    if (!signalsOverlapRecording(signals, sourceStartMs, durationSec)) return undefined;
    return mapSignalsToRecording(signals, sourceStartMs);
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
      // A chunk file that already exists and parses is reused, never
      // re-transcribed — this is what lets a retry resume at the missing
      // chunk instead of restarting.
      const existing = readChunk(chunkFile);
      if (existing) {
        chunks.push(existing.segments);
        continue;
      }
      const chunkWav = path.join(dir, `chunk-${index}.wav`);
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
      chunks.push(offsetSegments);
    }
    const artifact = path.join(dir, "transcript.json");
    writeArtifact(artifact, { segments: chunks.flat() });
    return artifact;
  }

  /**
   * The single place picks become render inputs. Snap to sentence boundaries
   * here so the previews and the final reel always consume the same ranges.
   */
  private renderRanges(dir: string): SnapRange[] {
    const picks = readSelection(dir).picks;
    const transcript = readSegments(path.join(dir, "transcript.json"));
    const scan = readScan(path.join(dir, "scan.json"));
    const durationSec = readDuration(path.join(dir, "probe.json")) / 1000;
    return snapPicksForRender(picks, transcript, scan?.silence ?? [], durationSec);
  }

  /** The `review` step: render each pick to a playable preview. */
  private async renderPreviews(sourcePath: string, dir: string, signal: AbortSignal): Promise<string> {
    const picks = this.renderRanges(dir);
    const previewsDir = path.join(dir, "previews");
    fs.mkdirSync(previewsDir, { recursive: true });
    for (let index = 0; index < picks.length; index += 1) {
      const pick = picks[index];
      if (!pick) continue;
      const out = path.join(previewsDir, `preview-${index}.mp4`);
      const result = await this.media.run("ffmpeg", intermediateArgs(sourcePath, pick.startSec, pick.endSec, out), { signal });
      if (!result.ok) throw new StepError(result.message);
      if (result.code !== 0) throw new StepError("A preview could not be rendered.");
    }
    return previewsDir;
  }

  /** The `render` step: reel (concat + two-pass loudnorm). */
  private async renderFinalStep(sourcePath: string, dir: string, signal: AbortSignal): Promise<string> {
    const picks = this.renderRanges(dir);
    const reelDir = path.join(dir, "reel");
    fs.mkdirSync(reelDir, { recursive: true });
    const intermediates: string[] = [];
    for (let index = 0; index < picks.length; index += 1) {
      const pick = picks[index];
      if (!pick) continue;
      const out = path.join(reelDir, `intermediate-${index}.mp4`);
      const result = await this.media.run("ffmpeg", intermediateArgs(sourcePath, pick.startSec, pick.endSec, out), { signal });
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
    if (notReady.length > 0) throw new StepError(clipReadinessRefusal(notReady));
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
   * in VOD order, so the pick's frames land once and in order. The same
   * `intermediateArgs` recipe the file path uses keeps the encoding identical.
   */
  private async cutClipRanges(
    ranges: readonly MediaRange[],
    out: string,
    partsDir: string,
    prefix: string,
    signal: AbortSignal,
    failure: string,
  ): Promise<void> {
    if (ranges.length === 0) throw new StepError(failure);
    if (ranges.length === 1) {
      const range = ranges[0];
      if (!range?.file) throw new StepError(failure);
      const result = await this.media.run("ffmpeg", intermediateArgs(range.file, range.inSec, range.outSec, out), { signal });
      if (!result.ok) throw new StepError(result.message);
      if (result.code !== 0) throw new StepError(failure);
      return;
    }
    const parts: string[] = [];
    fs.mkdirSync(partsDir, { recursive: true });
    for (let index = 0; index < ranges.length; index += 1) {
      const range = ranges[index];
      if (!range?.file) throw new StepError(failure);
      const part = path.join(partsDir, `${prefix}-part-${index}.mp4`);
      const result = await this.media.run("ffmpeg", intermediateArgs(range.file, range.inSec, range.outSec, part), { signal });
      if (!result.ok) throw new StepError(result.message);
      if (result.code !== 0) throw new StepError(failure);
      parts.push(part);
    }
    const listPath = path.join(partsDir, `${prefix}-concat.txt`);
    fs.writeFileSync(listPath, concatList(parts));
    const assembled = await concatReel(this.media, listPath, out, signal);
    if (!assembled.ok) throw new StepError(assembled.message);
    // The slices and the list were scratch for this cut; remove them so the
    // previews folder holds only playable previews.
    for (const part of parts) await fs.promises.rm(part, { force: true }).catch(() => undefined);
    await fs.promises.rm(listPath, { force: true }).catch(() => undefined);
    try {
      fs.rmdirSync(partsDir);
    } catch {
      // A concurrent cut still using the folder leaves it in place.
    }
  }

  /**
   * The clips phase (#443 CP-5): create → confirm → download → transcribe the
   * run's picks' clips. Partial failure is a state, not an exception: failed
   * segments leave their picks not-ready and the step still ends `done`. Only
   * a refusal (no provider / not signed in / wrong channel) throws, which the
   * service's startReview precondition has already caught by the time this
   * runs; here it is the re-ensure guard.
   */
  private async performClipsStep(runId: string, dir: string, signal: AbortSignal): Promise<StepOutcome> {
    const manifest = this.store.read(runId);
    if (!manifest) throw new StepError("The clips step only runs for a Twitch VOD source.");
    const source = primarySourceOf(manifest);
    if (source.kind !== "twitch-vod") throw new StepError("The clips step only runs for a Twitch VOD source.");
    const provider = this.clips;
    const editorId = await resolveClipEditor(provider, source.broadcasterId);
    // `resolveClipEditor` guarantees `provider` is present (it throws otherwise).
    const clips = provider as ClipsProvider;

    const picks = readSelection(dir).picks;
    const name = sourceTitleOf(source);
    const dateYmd = formatYmd(source.vodCreatedAtMs);
    const tiles = planTiles(picks, source.vodDurationSec, name, dateYmd);

    const map = readSegmentMap(dir);
    // Tiles whose persisted `ready` record was demoted to `failed` below: the
    // create phase must not silently resurrect one in the same ensure.
    const resetFailedTiles = new Set<string>();
    let resetAny = false;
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
          resetAny = true;
        } else if (existing.localFile === undefined || !fs.existsSync(existing.localFile)) {
          existing.state = "confirmed";
          delete existing.localFile;
          delete existing.durationSec;
          delete existing.reason;
          resetAny = true;
        }
      }
    }
    // Persist the resets now: a reset-to-`failed` segment may produce no
    // downstream write in this ensure, and an unpersisted reset would leave
    // the corrupt `ready` record on disk.
    if (resetAny) await writeSegmentMap(dir, map);

    await this.ensureClips(clips, editorId, source, tiles, map, dir, runId, signal, resetFailedTiles);

    let detail: string | undefined;
    let clearedNoTranscript = false;
    try {
      const segments = await this.transcribeClips(tiles, map, dir, signal);
      writeArtifact(path.join(dir, "transcript.json"), { segments });
      clearedNoTranscript = true;
    } catch (err) {
      // A transcription failure for clip media degrades: the run keeps
      // `noTranscript: true` and the reason is in the step detail. It never
      // fails the clips step's ready media.
      detail = err instanceof Error ? err.message : "Transcription failed.";
    }

    // The detail counts cover only the current picks' segments, not stale
    // segments left over from an earlier pick set.
    const ready = tiles.filter((tile) => map.segments[tile.id]?.state === "ready").length;
    const failed = tiles.filter((tile) => map.segments[tile.id]?.state === "failed").length;
    if (failed > 0) detail = `${ready} clip(s) ready; ${failed} clip(s) could not be fetched${detail ? `. ${detail}` : ""}.`;
    return { ...(detail ? { detail } : {}), ...(clearedNoTranscript ? { clearNoTranscript: true } : {}) };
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
    // Create: every segment without a clip id. A create that fails before an
    // id exists is a `failed` segment with no id and is retried on a later
    // ensure; a segment with an id is never re-created. A segment reset to
    // `failed` from an untrusted persisted `ready` (see performClipsStep) is
    // skipped this ensure: its failure is the outcome, not a silent re-create.
    let index = 0;
    for (const tile of tiles) {
      if (signal.aborted) return;
      const record = map.segments[tile.id];
      if (record.clipId || resetFailedTiles.has(tile.id)) continue;
      index += 1;
      await this.noteProgress(runId, "clips", `Creating clip ${index}…`);
      try {
        const created = await provider.createClipFromVod({
          broadcasterId: source.broadcasterId,
          editorId,
          vodId: source.vodId,
          vodOffsetSec: tile.vodOffsetSec,
          durationSec: tile.durationSec,
          title: tile.title,
        });
        record.clipId = created.id;
        record.state = "created";
        delete record.reason;
      } catch (err) {
        record.state = "failed";
        record.reason = err instanceof Error ? err.message : "The clip could not be created.";
      }
      await writeSegmentMap(dir, map);
    }

    await this.confirmClips(provider, tiles, map, dir, runId, signal);
    await this.downloadClips(provider, editorId, source, tiles, map, dir, runId, signal);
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
    while (remaining.length > 0 && this.now() < deadline && !signal.aborted) {
      await this.noteProgress(runId, "clips", `Confirming ${remaining.length} clip(s)…`);
      let clips: HelixClip[];
      try {
        clips = await provider.getClipsById(remaining.map((entry) => entry.record.clipId as string));
      } catch {
        // A poll error marks the affected segments failed and the step completes
        // with the partial state recorded — never a whole-step failure. On an
        // aborted step the segments stay untouched, like the loop-exit stamp.
        if (!signal.aborted) {
          for (const entry of remaining) {
            entry.record.state = "failed";
            entry.record.reason = "The clip could not be confirmed — Twitch returned an error.";
            await writeSegmentMap(dir, map);
          }
        }
        return;
      }
      const byId = new Map(clips.map((clip) => [clip.id, clip]));
      const next: typeof remaining = [];
      for (const entry of remaining) {
        const clip = byId.get(entry.record.clipId as string);
        if (clip && clip.state === "ready") {
          entry.record.state = "confirmed";
          await writeSegmentMap(dir, map);
        } else {
          next.push(entry);
        }
      }
      if (next.length === remaining.length) await this.delayMs(CLIPS_POLL_INTERVAL_MS, signal);
      remaining = next;
    }
    // Only a budget expiry stamps the still-processing reason. An aborted loop
    // leaves segments the loop never resolved at their prior state.
    if (!signal.aborted) {
      for (const entry of remaining) {
        entry.record.state = "failed";
        entry.record.reason = "The clip is still processing.";
        await writeSegmentMap(dir, map);
      }
    }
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
    while (remaining.length > 0 && !signal.aborted) {
      const nowMs = this.now();
      await this.noteProgress(runId, "clips", `Downloading ${remaining.length} clip(s)…`);
      let rows: ClipDownload[];
      try {
        rows = await provider.getClipDownloads({
          editorId,
          broadcasterId: source.broadcasterId,
          clipIds: remaining.map((entry) => entry.record.clipId as string),
        });
      } catch {
        // A poll error marks the affected segments failed and the step completes
        // with the partial state recorded — never a whole-step failure. On an
        // aborted step the segments stay untouched, like the loop-exit stamp.
        if (!signal.aborted) {
          for (const entry of remaining) {
            entry.record.state = "failed";
            entry.record.reason = "The clip could not be downloaded — Twitch returned an error.";
            await writeSegmentMap(dir, map);
          }
        }
        return;
      }
      const byId = new Map(rows.map((row) => [row.clipId, row]));
      const next: typeof remaining = [];
      for (const entry of remaining) {
        if (signal.aborted) break;
        if (!windowStart.has(entry.tile.id)) windowStart.set(entry.tile.id, nowMs);
        const startMs = windowStart.get(entry.tile.id) as number;
        const deadlineMs = startMs + CLIPS_DOWNLOAD_WINDOW_MS;
        if (nowMs - startMs >= CLIPS_DOWNLOAD_WINDOW_MS) {
          entry.record.state = "failed";
          entry.record.reason = "The clip download did not finish in time.";
          await writeSegmentMap(dir, map);
          continue;
        }
        // A null or absent URL means not-ready, never an error.
        const url = byId.get(entry.record.clipId as string)?.landscapeUrl ?? null;
        if (!url) {
          next.push(entry);
          continue;
        }
        const destFile = path.join(dir, "clips", `${entry.tile.id}.mp4`);
        const downloaded = await downloadClipUrl(this.fetchImpl, url, destFile, { signal, deadlineMs, now: this.now });
        if (!downloaded.ok) {
          if (downloaded.permanent) {
            // A permanent refusal (non-https URL, redirect validation failure,
            // window expiry) fails the segment immediately with its real reason,
            // never retried for the full window.
            entry.record.state = "failed";
            entry.record.reason = downloaded.reason;
            await writeSegmentMap(dir, map);
          } else if (!signal.aborted) {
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
        if (this.now() >= deadlineMs) {
          entry.record.state = "failed";
          entry.record.reason = "The clip download did not finish in time.";
          await writeSegmentMap(dir, map);
          continue;
        }
        const probe = await this.media.probe(destFile);
        if (signal.aborted) break;
        if (this.now() >= deadlineMs) {
          entry.record.state = "failed";
          entry.record.reason = "The clip download did not finish in time.";
          await writeSegmentMap(dir, map);
          continue;
        }
        if (!probe.ok) {
          entry.record.state = "failed";
          entry.record.reason = probe.message;
          await writeSegmentMap(dir, map);
          continue;
        }
        const actualSec = probe.info.durationMs / 1000;
        if (probe.info.width !== null && probe.info.height !== null && probe.info.height > probe.info.width) {
          entry.record.state = "failed";
          entry.record.reason = "Portrait clips are not supported yet.";
          await writeSegmentMap(dir, map);
          continue;
        }
        if (!durationWithinTolerance(actualSec, entry.tile.durationSec)) {
          entry.record.state = "failed";
          entry.record.reason = "The clip's length did not match the requested range.";
          await writeSegmentMap(dir, map);
          continue;
        }
        entry.record.state = "ready";
        entry.record.localFile = destFile;
        entry.record.durationSec = actualSec;
        await writeSegmentMap(dir, map);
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
    const segmentsByTile = new Map<string, ShortlistSegment[]>();
    for (const tile of tiles) {
      const record = map.segments[tile.id];
      if (record.state !== "ready" || record.localFile === undefined) continue;
      const wav = path.join(dir, "clips", `${tile.id}.wav`);
      const prep = await this.media.run("ffmpeg", transcriptionPrepArgs(record.localFile, wav), { signal });
      if (!prep.ok || prep.code !== 0) throw new StepError("A clip could not be prepared for transcription.");
      const transcribed = await this.whisper.transcribe({ audio: wav, model: this.settings().whisperModel }, undefined, signal);
      if (!transcribed.ok) {
        throw new StepError(transcribed.detail ? `${transcribed.message} ${transcribed.detail}` : transcribed.message, transcribed.code);
      }
      const clipStart = record.durationSec !== undefined ? tile.vodOffsetSec - record.durationSec : tile.vodOffsetSec - tile.durationSec;
      segmentsByTile.set(tile.id, transcribed.segments.map((segment) => offsetSegment(segment, clipStart)));
    }
    const all: ShortlistSegment[] = [];
    for (const tile of tiles) {
      const segments = segmentsByTile.get(tile.id);
      if (segments) all.push(...segments);
    }
    all.sort((a, b) => a.start - b.start);
    return all;
  }

  private withTimeout(step: WorkStep, work: () => Promise<StepOutcome>, controller: AbortController): Promise<StepOutcome> {
    return new Promise<StepOutcome>((resolve, reject) => {
      if (controller.signal.aborted) {
        reject(new StepError("Cancelled by the user."));
        return;
      }
      const onAbort = () => reject(new StepError("Cancelled by the user."));
      controller.signal.addEventListener("abort", onAbort, { once: true });
      const timer = this.schedule(this.stepTimeoutMs, () => {
        // Reject first so the timeout reason wins, then abort the step's
        // controller so its child work (ffmpeg, whisper) is actually stopped.
        reject(new StepError(`The ${step} step timed out.`));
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

function readSegments(file: string): ShortlistSegment[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { segments?: ShortlistSegment[] };
    return parsed.segments ?? [];
  } catch {
    return [];
  }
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

/** Shift a chunk's segments and words to absolute recording time. */
function offsetSegment(segment: ShortlistSegment, offset: number): ShortlistSegment {
  return {
    start: segment.start + offset,
    end: segment.end + offset,
    text: segment.text,
    words: segment.words.map((word) => ({ start: word.start + offset, end: word.end + offset, word: word.word })),
  };
}

function readScan(file: string): { peaks: ShortlistLoudness[]; silence: ShortlistSilence[]; scenes: number[]; durationMs?: number } | null {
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

function readSignals(sourcePath: string, sourceStartMs: number, durationMs: number): { buckets: number[]; events: { atSec: number; kind: string; magnitude?: number }[] } | undefined {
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
