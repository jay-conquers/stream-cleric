/**
 * The hosted highlights orchestrator, stage 1, for file sources (Phase 5,
 * Wave 5.3).
 *
 * A hosted run is an ordinary local run whose stages this orchestrator drives.
 * It creates the run through the same store path the local doors use and then
 * parks it with `hosted.json`; the v3 manifest itself gains no hosted fields.
 *
 *   prepare: create run -> prep every source -> wire manifest -> preflight
 *   confirm: submit (clientReference = runId) -> presigned uploads -> complete
 *            -> poll -> on awaiting_selection, ingest candidates as local
 *            artifacts and advance the manifest's prep steps
 *
 * Only prep's bundle bytes leave the machine. The wire manifest is the only
 * source description in any request body; the full recording never uploads.
 * Network failures never fail the run: polling backs off and carries on.
 */

import fs from "node:fs";
import path from "node:path";
import {
  hostedUploadMinutes,
  type CantripCandidatesEnvelope,
  type CantripCandidatesListing,
  type CantripCancelResult,
  type CantripJobResult,
  type CantripJobView,
  type CantripPick,
  type CantripPreflightQuote,
  type CantripUploadDeclaration,
  type CantripUploadTarget,
  type HostedConvertPreview,
  type HostedCreateInput,
  type HostedPrepareInput,
  type HostedQuoteSource,
  type HostedQuoteView,
  type HostedStage,
} from "../../shared/cantrip";
import type { EnvelopeCandidate, EnvelopeTranscriptSegment } from "../../shared/cantrip";
import type { HighlightStepId, HostedReport, HostedReportSource, JobManifest, RunReport, RunSource, StepRecord } from "../../shared/highlights";
import type { HighlightSignals } from "../../shared/highlights-signals";
import type { HighlightsSelection } from "../../shared/highlights-selection";
import { toWireManifest, type SourceFingerprint, type WireManifest } from "../../shared/highlights-wire";
import { concatList } from "../../shared/highlights-render";
import { canonicalSourceKey, normalizeSourceKey } from "../../shared/highlights-source-key";
import { sourceArtifactDir } from "../highlights/source-artifacts";
import { sourceDisplayName } from "../highlights/source";
import { readSelection } from "../highlights/selection";
import { updateReview } from "../highlights/review";
import { concatReel } from "../highlights/render";
import type { HighlightsJobStore } from "../highlights/job-store";
import type { MediaRunner } from "../highlights/media";
import { CantripApiError, CantripNetworkError } from "./client";
import { prepFileSource, type PrepSourceResult } from "./prep";
import { prepVodSource, type HostedClipDriver } from "./prep-vod";
import {
  isHostedStageTerminal,
  readHostedSidecar,
  writeHostedSidecar,
  type HostedSegmentMapEntry,
  type HostedSidecar,
  type HostedSidecarSource,
} from "./hosted-sidecar";

/** The typed job surface the orchestrator drives. `CantripClient` satisfies it. */
export interface HostedJobClient {
  preflight(manifest: WireManifest): Promise<CantripPreflightQuote>;
  submitJob(input: { quoteId: string; clientReference: string }): Promise<CantripJobView>;
  requestUploads(jobId: string, declarations?: Record<string, CantripUploadDeclaration>): Promise<CantripUploadTarget[]>;
  completeUpload(jobId: string, sourceKey: string): Promise<void>;
  getJob(jobId: string): Promise<CantripJobView>;
  getCandidates(jobId: string): Promise<CantripCandidatesListing>;
  submitPicks(jobId: string, picks: readonly CantripPick[]): Promise<CantripJobView>;
  cancelJob(jobId: string): Promise<CantripCancelResult>;
  getResult(jobId: string): Promise<CantripJobResult>;
  downloadJson<T>(url: string): Promise<T>;
  downloadFile(url: string, filePath: string): Promise<void>;
  uploadFile(url: string, filePath: string, sizeBytes: number): Promise<void>;
}

export interface HostedOrchestratorOptions {
  store: HighlightsJobStore;
  media: MediaRunner;
  client: HostedJobClient;
  /**
   * The service-level create-without-starting path: it builds the same
   * manifest the local doors build, then returns without running a step.
   */
  createRun: (input: HostedCreateInput) => Promise<JobManifest>;
  /** The shipped clip machinery, for a VOD source's tile fetch. */
  clips?: HostedClipDriver;
  /** One archived session's recorded signals, for a VOD source's candidates. */
  sessionSignals?: (sessionId: string) => HighlightSignals | null;
  settings: () => { leadInSkipSec: number };
  /**
   * Hand a converted run to the local runner's existing resume/retry door.
   * The orchestrator never runs local steps itself.
   */
  resumeLocal?: (runId: string) => Promise<JobManifest>;
  /**
   * Source keys the run's review kept. Pool sync (Wave 5.6) supplies this;
   * this wave passes it through empty.
   */
  keptKeys?: ReadonlySet<string>;
  /**
   * Compute the kept source keys from prep fingerprints and the verified pool
   * ledger (Wave 5.6). Takes precedence over the static `keptKeys`.
   */
  keptKeysFor?: (input: {
    sources: readonly RunSource[];
    fingerprints: ReadonlyMap<string, SourceFingerprint>;
  }) => ReadonlySet<string>;
  /** A completed hosted job whose sources came from pool entries. */
  onJobCompleted?: (input: { jobId: string; poolEntries: Record<string, string> }) => void;
  /**
   * Create a hosted run from saved pool moments (Wave 5.6). Returns the run's
   * manifest and the entryRef behind each source key.
   */
  createRunFromPool?: (entryIds: readonly string[]) => Promise<{ manifest: JobManifest; poolEntries: Record<string, string> }>;
  now?: () => number;
  log?: (message: string) => void;
  pollIntervalMs?: number;
  maxPollIntervalMs?: number;
  uploadRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_POLL_MS = 5_000;
const MAX_POLL_MS = 60_000;
const DEFAULT_UPLOAD_RETRIES = 2;

export class HostedRunOrchestrator {
  private readonly store: HighlightsJobStore;
  private readonly media: MediaRunner;
  private readonly client: HostedJobClient;
  private readonly createRun: (input: HostedCreateInput) => Promise<JobManifest>;
  private readonly clips: HostedClipDriver | undefined;
  private readonly sessionSignals: ((sessionId: string) => HighlightSignals | null) | undefined;
  private readonly resumeLocal: ((runId: string) => Promise<JobManifest>) | undefined;
  private readonly keptKeys: ReadonlySet<string>;
  private readonly keptKeysFor: ((input: { sources: readonly RunSource[]; fingerprints: ReadonlyMap<string, SourceFingerprint> }) => ReadonlySet<string>) | undefined;
  private readonly onJobCompleted: ((input: { jobId: string; poolEntries: Record<string, string> }) => void) | undefined;
  private readonly createRunFromPool: ((entryIds: readonly string[]) => Promise<{ manifest: JobManifest; poolEntries: Record<string, string> }>) | undefined;
  private readonly settings: () => { leadInSkipSec: number };
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly pollIntervalMs: number;
  private readonly maxPollIntervalMs: number;
  private readonly uploadRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly controllers = new Map<string, AbortController>();
  private readonly drives = new Map<string, Promise<void>>();
  private readonly ingesting = new Set<string>();

  constructor(options: HostedOrchestratorOptions) {
    this.store = options.store;
    this.media = options.media;
    this.client = options.client;
    this.createRun = options.createRun;
    this.clips = options.clips;
    this.sessionSignals = options.sessionSignals;
    this.resumeLocal = options.resumeLocal;
    this.keptKeys = options.keptKeys ?? new Set();
    this.keptKeysFor = options.keptKeysFor;
    this.onJobCompleted = options.onJobCompleted;
    this.createRunFromPool = options.createRunFromPool;
    this.settings = options.settings;
    this.now = options.now ?? (() => Date.now());
    this.log = options.log ?? (() => undefined);
    this.pollIntervalMs = Math.max(1, options.pollIntervalMs ?? DEFAULT_POLL_MS);
    this.maxPollIntervalMs = Math.max(this.pollIntervalMs, options.maxPollIntervalMs ?? MAX_POLL_MS);
    this.uploadRetries = Math.max(0, options.uploadRetries ?? DEFAULT_UPLOAD_RETRIES);
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Abort every in-flight poll/upload for a shutdown. */
  stop(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
  }

  /**
   * Create the run without starting the local runner, prep every source, ask
   * Cantrip for a quote, and park the run for confirmation. A source with no
   * candidate moments is reported quiet; if every source is quiet the run is
   * refused by name and discarded.
   */
  async prepareHostedRun(input: HostedPrepareInput): Promise<HostedQuoteView> {
    const createInput = normalizeHostedInput(input);
    let poolEntries: Record<string, string> = {};
    let manifest: JobManifest;
    if (createInput.poolEntryIds && createInput.poolEntryIds.length > 0) {
      if (!this.createRunFromPool) throw new Error("Starting a hosted run from saved moments is not available in this version.");
      const created = await this.createRunFromPool(createInput.poolEntryIds);
      manifest = created.manifest;
      poolEntries = { ...created.poolEntries };
    } else {
      manifest = await this.createRun(createInput);
    }
    const dir = this.store.dirOf(manifest.runId);
    let sidecar: HostedSidecar = {
      version: 1,
      jobId: null,
      clientReference: manifest.runId,
      stage: "preparing",
      quote: null,
      sources: {},
      detail: "Preparing segments",
      ...(Object.keys(poolEntries).length > 0 ? { poolEntries } : {}),
    };
    await writeHostedSidecar(dir, sidecar);
    try {
      const prepared = await this.prepareSources(manifest, sidecar);
      sidecar = prepared.sidecar;
      if (prepared.active.length === 0) {
        sidecar.stage = "failed";
        sidecar.detail = "No candidate moments found";
        await writeHostedSidecar(dir, sidecar);
        await this.store.discardRun(manifest.runId);
        const names = manifest.sources.map((runSource) => sourceDisplayName(runSource.source)).join(", ");
        const reasons = manifest.sources.flatMap((runSource) => {
          const source = sidecar.sources[runSource.key];
          return source?.excludedReason ? [source.excludedReason] : [];
        });
        throw new Error(`No candidate moments found in ${names}.${reasons.length > 0 ? ` ${reasons.join(" ")}` : ""}`);
      }
      return await this.quotePreparedRun(manifest, sidecar, prepared.active);
    } catch (err) {
      // A refusal or a prep failure leaves the prepared run discardable, never
      // submitted. The run is terminal so the existing discard path accepts it.
      await this.failPreparedRun(manifest, err).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Submit the job (if it has not been submitted yet), arm the background
   * drive, and resolve as soon as the job exists. The drive — uploads, poll,
   * and candidates ingest — is owned by this service, so the quote panel does
   * not wait through upload and transcription; the run card's hosted block is
   * the progress surface. A repeat call resumes the same job;
   * `clientReference = runId` makes a lost submit safe to replay.
   */
  async confirmHostedRun(runId: string): Promise<JobManifest> {
    const dir = this.store.dirOf(runId);
    const sidecar = readHostedSidecar(dir);
    if (!sidecar) throw new Error("This run is not a hosted run.");
    if (sidecar.stage === "awaiting-selection" || isHostedStageTerminal(sidecar.stage)) {
      return this.requireManifest(runId);
    }
    let submitted: CantripJobView | null = null;
    if (!sidecar.jobId) {
      if (!sidecar.quote) throw new Error("This hosted run has no quote to submit.");
      submitted = await this.client.submitJob({ quoteId: sidecar.quote.quoteId, clientReference: sidecar.clientReference });
      sidecar.jobId = submitted.id;
      await writeHostedSidecar(dir, sidecar);
      this.log(`hosted: submitted job ${submitted.id} for run ${runId}`);
    }
    void this.startDrive(runId, sidecar, submitted ?? undefined);
    return this.requireManifest(runId);
  }

  /** The in-flight drive for a run, or undefined when none is running. */
  hostedDrive(runId: string): Promise<void> | undefined {
    return this.drives.get(runId);
  }

  /** Resolve when the run's current drive has finished, if one is running. */
  async awaitHostedRun(runId: string): Promise<void> {
    await this.drives.get(runId);
  }

  /**
   * Validate the approved selection against the sidecar's uploaded segment
   * maps without any server call. The review's approve door calls this first,
   * so an uncovered pick refuses while the review is still `in-review`.
   */
  validateSelectionPicks(runId: string): void {
    const dir = this.store.dirOf(runId);
    const sidecar = readHostedSidecar(dir);
    if (!sidecar || sidecar.converted === true) throw new Error("This run is not a hosted run.");
    if (!sidecar.jobId) throw new Error("This hosted run has not been submitted yet.");
    this.translateSelection(runId, this.requireManifest(runId), sidecar);
  }

  /**
   * The render door for a hosted run (Wave 5.4). Read the approved selection,
   * translate every pick from source time to media-object time through the
   * sidecar's segment map, refuse an uncovered pick by name BEFORE any server
   * call, submit the picks once, then arm the render drive.
   *
   * A recovery that finds the job already rendering or completed never
   * re-submits: the server's status is the proof the picks landed. The 409
   * `already_approved` answer is treated the same way.
   */
  async submitPicksAndDrive(runId: string): Promise<JobManifest> {
    const dir = this.store.dirOf(runId);
    const sidecar = readHostedSidecar(dir);
    if (!sidecar || sidecar.converted === true) throw new Error("This run is not a hosted run.");
    if (isHostedStageTerminal(sidecar.stage)) return this.requireManifest(runId);
    if (!sidecar.jobId) throw new Error("This hosted run has not been submitted yet.");
    const manifest = this.requireManifest(runId);

    // Translation and coverage happen first. A refusal here never reaches the
    // control plane, so nothing is submitted and nothing is charged.
    const picks = this.translateSelection(runId, manifest, sidecar);

    const job = await this.client.getJob(sidecar.jobId);
    if (job.status === "awaiting_selection" && sidecar.picksSubmitted !== true) {
      try {
        await this.client.submitPicks(sidecar.jobId, picks);
      } catch (err) {
        // Identical re-send is success; different picks after approval is the
        // server telling us they already landed. Neither is a run error.
        if (!(err instanceof CantripApiError && err.code === "already_approved")) throw err;
        this.log(`hosted: picks for ${sidecar.jobId} were already approved`);
      }
    }
    // A recovery never re-submits. If the flag is already set, the server's
    // status is the proof the picks landed; the drive just waits for rendering.

    const prepared: HostedSidecar = {
      ...sidecar,
      picksSubmitted: true,
      stage: "rendering",
      detail: "Rendering on Cantrip",
    };
    await writeHostedSidecar(dir, prepared);
    await this.markClipsDone(manifest);
    // Do not hand the pre-pick job (awaiting_selection) to the drive: the drive
    // would rightly ingest candidates and stop. Let it re-read the job, which
    // now reports rendering, and continue the render leg.
    void this.startDrive(runId, prepared);
    return this.requireManifest(runId);
  }

  /**
   * The convert-to-local confirm's data: the current job view's already-debited
   * counts. Those stay debited when the job is cancelled; the undebited
   * reservation releases. Nothing is cancelled here.
   */
  async convertPreview(runId: string): Promise<HostedConvertPreview> {
    const dir = this.store.dirOf(runId);
    const sidecar = readHostedSidecar(dir);
    if (!sidecar) throw new Error("This run is not a hosted run.");
    if (!sidecar.jobId) {
      return { runId, jobId: "", debitedCounts: 0, chargedSources: [], unsubmitted: true };
    }
    const job = await this.client.getJob(sidecar.jobId);
    const chargedSources = job.sources.flatMap((source) => source.chargedCounts
      ? [{ sourceKey: source.key, counts: source.chargedCounts }]
      : []);
    const debited = chargedSources.reduce((total, source) => total + sumCounts(source.counts), 0);
    return {
      runId,
      jobId: sidecar.jobId,
      debitedCounts: job.countsCharged > 0 ? job.countsCharged : debited,
      chargedSources,
      unsubmitted: false,
    };
  }

  /**
   * Convert a hosted run back to a local one. Cancel the server job (when it
   * was submitted), mark the sidecar converted so the hosted block leaves the
   * run view, then hand the run to the local runner's own resume/retry door.
   * Candidates already ingested leave the run ready at the local review hand-
   * off; otherwise the local pipeline resumes from the first missing step.
   */
  async convertHostedToLocal(runId: string): Promise<JobManifest> {
    const dir = this.store.dirOf(runId);
    let sidecar = readHostedSidecar(dir);
    if (!sidecar) throw new Error("This run is not a hosted run.");
    if (sidecar.converted === true) return this.requireManifest(runId);
    const manifest = this.requireManifest(runId);
    const ingested = await localArtifactsPresent(dir, manifest, sidecar);

    // Stop the drive first and let it quiesce, so a download cannot land after
    // the sidecar is converted.
    this.controllers.get(runId)?.abort();
    this.controllers.delete(runId);
    await this.drives.get(runId)?.catch(() => undefined);

    if (sidecar.jobId) {
      const job = await this.client.getJob(sidecar.jobId);
      if (!isTerminalStatus(job.status)) {
        await this.client.cancelJob(sidecar.jobId);
      }
    }

    sidecar = { ...sidecar, converted: true, detail: "Converted to a local run" };
    await writeHostedSidecar(dir, sidecar);

    if (ingested) {
      // The run already has the local artifacts the shortlist step writes, so
      // it is at the local review hand-off. The existing retry door is a no-op
      // for a finished prep, which is exactly what "already at the hand-off"
      // means; a run that is mid-flight still resumes through the same door.
      return this.resumeLocal ? this.resumeLocal(runId) : this.requireManifest(runId);
    }

    // No local candidates: start the local pipeline from its first incomplete
    // work step through the runner's existing resume door. Never a fork.
    const current = this.requireManifest(runId);
    const firstMissing = (["source", "transcribe", "scan", "shortlist"] as const)
      .find((step) => current.steps[step].status !== "done") ?? "source";
    await this.store.write({ ...current, report: undefined, step: firstMissing, heartbeat: this.now() });
    if (!this.resumeLocal) return this.requireManifest(runId);
    return this.resumeLocal(runId);
  }

  /**
   * Cancel a hosted run. A submitted job is cancelled on Cantrip and lands a
   * cancelled report carrying the server's charged/released counts. A purely
   * local prepared-but-unsubmitted run takes 5.3's abandon path exactly.
   */
  async cancelHostedRun(runId: string): Promise<JobManifest> {
    const dir = this.store.dirOf(runId);
    const sidecar = readHostedSidecar(dir);
    const manifest = this.store.read(runId);
    if (!sidecar || !manifest) throw new Error("That run could not be found.");
    if (!sidecar.jobId) {
      // Exactly 5.3's abandon path: land a cancelled report, then discard.
      const cancelled: JobManifest = {
        ...manifest,
        heartbeat: this.now(),
        report: manifest.report ?? {
          status: "cancelled",
          summary: "This hosted run was abandoned before it was submitted.",
          artifacts: {},
          finishedAt: this.now(),
          failedStep: manifest.step,
          reason: "Abandoned before it was submitted.",
        },
      };
      await writeHostedSidecar(dir, { ...sidecar, stage: "cancelled", detail: "Abandoned before it was submitted" });
      if (!manifest.report) await this.store.write(cancelled);
      await this.store.discardRun(runId);
      return cancelled;
    }
    this.controllers.get(runId)?.abort();
    this.controllers.delete(runId);
    await this.drives.get(runId)?.catch(() => undefined);
    let result: CantripCancelResult;
    try {
      result = await this.client.cancelJob(sidecar.jobId);
    } catch (err) {
      // A job the server already finished needs no cancel; its own record is
      // the truth and the run is not made worse by leaving it as it stands.
      if (err instanceof CantripApiError && (err.status === 409 || err.code === "already_terminal")) {
        return this.requireManifest(runId);
      }
      throw err;
    }
    const job = result.job;
    const released = result.releasedCounts;
    const hosted = hostedReportFromJob(sidecar.jobId, job, released, manifest);
    const refunded = job.sources.filter((source) => source.state === "refunded");
    const refundLine = refunded.length > 0
      ? ` Cantrip refunded ${refunded.map((source) => displayNameFor(manifest, source.key)).join(", ")}.`
      : "";
    const summary = `${released > 0
      ? `The hosted run was cancelled on Cantrip. Cantrip released ${released} count${released === 1 ? "" : "s"}.`
      : "The hosted run was cancelled on Cantrip."}${refundLine}`;
    const report: RunReport = {
      status: "cancelled",
      summary,
      artifacts: manifest.report?.artifacts ? { ...manifest.report.artifacts } : {},
      finishedAt: this.now(),
      failedStep: manifest.step,
      reason: job.reportLines.length > 0 ? job.reportLines.join(" ") : "Cancelled on Cantrip.",
      hosted,
    };
    const current = this.requireManifest(runId);
    await this.store.write({ ...current, heartbeat: this.now(), report });
    await writeHostedSidecar(dir, {
      ...sidecar,
      stage: "cancelled",
      detail: released > 0 ? `Cancelled; ${released} count${released === 1 ? "" : "s"} released` : "Cancelled on Cantrip",
    });
    return this.requireManifest(runId);
  }


  /**
   * Abandon a prepared hosted run: stop any poll, land a cancelled report, and
   * remove the run through the store's existing discard path.
   */
  async abandonHostedRun(runId: string): Promise<void> {
    this.controllers.get(runId)?.abort();
    this.controllers.delete(runId);
    const manifest = this.store.read(runId);
    if (!manifest) return;
    const dir = this.store.dirOf(runId);
    const sidecar = readHostedSidecar(dir);
    if (sidecar) {
      await writeHostedSidecar(dir, { ...sidecar, stage: "cancelled", detail: "Abandoned before it was submitted" });
    }
    if (!manifest.report) {
      await this.store.write({
        ...manifest,
        heartbeat: this.now(),
        report: {
          status: "cancelled",
          summary: "This hosted run was abandoned before it was submitted.",
          artifacts: {},
          finishedAt: this.now(),
          failedStep: manifest.step,
          reason: "Abandoned before it was submitted.",
        },
      });
    }
    await this.store.discardRun(runId);
  }

  /** Re-attach every non-terminal hosted run. Fire-and-forget at app start. */
  async reattachHostedRuns(): Promise<number> {
    let count = 0;
    for (const run of this.store.listRuns().runs) {
      const dir = this.store.dirOf(run.runId);
      const sidecar = readHostedSidecar(dir);
      if (!sidecar || sidecar.converted === true) continue;
      if (isHostedStageTerminal(sidecar.stage) && !this.returnPending(run.runId, dir, sidecar)) continue;
      count += 1;
      void this.resumeHostedRun(run.runId).catch((err: unknown) => {
        this.log(`hosted: could not re-attach run ${run.runId}: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
    return count;
  }

  /** Re-attach one run and resolve when it has caught up. Used by tests and diagnostics. */
  async resumeHostedRun(runId: string): Promise<void> {
    if (this.ingesting.has(runId) || this.controllers.has(runId)) return;
    const dir = this.store.dirOf(runId);
    let sidecar = readHostedSidecar(dir);
    if (!sidecar || sidecar.converted === true) return;
    if (isHostedStageTerminal(sidecar.stage) && !this.returnPending(runId, dir, sidecar)) return;
    const manifest = this.store.read(runId);
    if (!manifest) return;

    if (sidecar.stage === "awaiting-confirmation" && !sidecar.jobId) return;
    if (!sidecar.jobId) {
      // A crash during prep or before the quote landed: prep is idempotent, so
      // re-run it and ask for the quote again.
      try {
        const prepared = await this.prepareSources(manifest, sidecar);
        sidecar = prepared.sidecar;
        if (prepared.active.length === 0) {
          await this.failPreparedRun(manifest, new Error("No candidate moments found."));
          return;
        }
        await this.quotePreparedRun(manifest, sidecar, prepared.active);
      } catch (err) {
        await this.failPreparedRun(manifest, err).catch(() => undefined);
      }
      return;
    }

    let job: CantripJobView;
    try {
      job = await this.client.getJob(sidecar.jobId);
    } catch (err) {
      // The server is the source of truth; without it, leave the run parked so
      // the next start can try again. Network failures never fail the run.
      this.log(`hosted: re-attach deferred for ${runId}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const picksExist = selectionHasPicks(dir);
    const renderLeg = sidecar.picksSubmitted === true || job.status === "rendering" || job.status === "downloading" || job.status === "returning" || job.status === "awaiting_ledger";
    if (job.status === "completed" && (renderLeg || picksExist)) {
      // Post-selection recovery: download + assemble (or reassemble from what
      // is on disk). Never re-submit picks; the job view is the truth.
      await this.startDrive(runId, sidecar, job);
      return;
    }
    if (isTerminalStatus(job.status)) {
      await this.finishHostedRun(runId, sidecar, job);
      return;
    }
    if (job.status === "awaiting_selection" && !renderLeg && await localArtifactsPresent(dir, manifest, sidecar)) {
      await writeHostedSidecar(dir, { ...sidecar, stage: "awaiting-selection", detail: sidecar.detail || "Candidates are ready to review." });
      return;
    }
    // Re-attach through the same drive the confirm path arms, so uploads,
    // polling, and ingest have exactly one implementation.
    await this.startDrive(runId, sidecar, job);
  }

  /**
   * Arm the run's background drive. One drive per run: a repeat call joins the
   * running one instead of uploading or polling twice.
   */
  private startDrive(runId: string, sidecar: HostedSidecar, initialJob?: CantripJobView): Promise<void> {
    const existing = this.drives.get(runId);
    if (existing) return existing;
    const controller = new AbortController();
    this.controllers.set(runId, controller);
    const drive = this.driveHostedRun(runId, sidecar, controller.signal, initialJob)
      .catch((err: unknown) => {
        this.log(`hosted: run ${runId} drive stopped: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        if (this.controllers.get(runId) === controller) this.controllers.delete(runId);
        if (this.drives.get(runId) === drive) this.drives.delete(runId);
      });
    this.drives.set(runId, drive);
    return drive;
  }

  /** The one drive sequence: uploads (with retries), poll, then ingest. */
  private async driveHostedRun(
    runId: string,
    sidecar: HostedSidecar,
    signal: AbortSignal,
    initialJob?: CantripJobView,
  ): Promise<void> {
    let job: CantripJobView | null = initialJob ?? null;
    if (!job && sidecar.jobId) {
      try {
        job = await this.client.getJob(sidecar.jobId);
      } catch (err) {
        if (!this.isNetworkFailure(err)) throw err;
        this.log(`hosted: could not read job ${sidecar.jobId} yet; resuming uploads`);
      }
    }
    const renderLeg = sidecar.picksSubmitted === true
      || job?.status === "rendering"
      || job?.status === "downloading"
      || job?.status === "returning"
      || job?.status === "awaiting_ledger";
    if (job && job.status === "awaiting_selection" && !renderLeg) {
      await this.ingestCandidates(runId, sidecar, signal);
      return;
    }
    if (job && renderLeg && !isTerminalStatus(job.status)) {
      // Picks already landed; resume the poll/render leg without touching
      // uploads and without re-submitting picks.
      await this.pollHostedRun(runId, sidecar, sidecar.jobId ?? job.id, signal);
      return;
    }
    if (job && isTerminalStatus(job.status)) {
      await this.finishHostedRun(runId, sidecar, job);
      return;
    }
    if (!sidecar.jobId) throw new Error("Cantrip did not return a job id.");
    await this.uploadAll(runId, sidecar, sidecar.jobId, signal);
    await this.pollHostedRun(runId, sidecar, sidecar.jobId, signal);
  }

  private async prepareSources(
    manifest: JobManifest,
    starting: HostedSidecar,
  ): Promise<{ sidecar: HostedSidecar; active: PrepSourceResult[] }> {
    const dir = this.store.dirOf(manifest.runId);
    const sidecar: HostedSidecar = { ...starting, stage: "preparing", sources: { ...starting.sources } };
    const prepared: PrepSourceResult[] = [];
    for (let index = 0; index < manifest.sources.length; index += 1) {
      const runSource = manifest.sources[index]!;
      sidecar.detail = `Preparing source ${index + 1} of ${manifest.sources.length}`;
      await writeHostedSidecar(dir, sidecar);
      let result: PrepSourceResult;
      if (runSource.source.kind === "twitch-vod") {
        // The clip fetch is local by custody ruling; the card says so plainly
        // while the user's own PC does the work.
        sidecar.stage = "fetching-clips";
        sidecar.detail = "Fetching clips from Twitch";
        await writeHostedSidecar(dir, sidecar);
        result = await prepVodSource({
          runDir: dir,
          sources: manifest.sources,
          runSource,
          runId: manifest.runId,
          media: this.media,
          clips: this.clips,
          leadInSkipSec: this.settings().leadInSkipSec ?? 0,
          ...(index === 0 && manifest.contentStart ? { contentStart: manifest.contentStart } : {}),
          ...(this.sessionSignals ? { sessionSignals: this.sessionSignals } : {}),
          log: this.log,
        });
      } else {
        sidecar.stage = "preparing";
        result = await prepFileSource({
          runDir: dir,
          sources: manifest.sources,
          runSource,
          media: this.media,
          leadInSkipSec: this.settings().leadInSkipSec ?? 0,
          ...(index === 0 && manifest.contentStart ? { contentStart: manifest.contentStart } : {}),
          log: this.log,
        });
      }
      prepared.push(result);
      sidecar.sources[runSource.key] = toSidecarSource(result);
      if (index === 0 && !manifest.contentStart && result.contentStart) {
        manifest.contentStart = result.contentStart;
        await this.store.write({ ...manifest, heartbeat: this.now() });
      }
    }
    await this.markPrepared(manifest);
    return { sidecar, active: prepared.filter((result) => !result.quiet) };
  }

  private async quotePreparedRun(
    manifest: JobManifest,
    sidecar: HostedSidecar,
    active: readonly PrepSourceResult[],
  ): Promise<HostedQuoteView> {
    const dir = this.store.dirOf(manifest.runId);
    const activeKeys = new Set(active.map((result) => result.key));
    const activeSources = manifest.sources.filter((runSource) => activeKeys.has(runSource.key));
    const fingerprints = new Map<string, SourceFingerprint>();
    for (const result of active) {
      if (result.fingerprint) fingerprints.set(result.key, result.fingerprint);
    }
    const wire = toWireManifest(
      { ...manifest, sources: activeSources },
      {
        fingerprints,
        keptKeys: this.keptKeysFor
          ? this.keptKeysFor({ sources: activeSources, fingerprints })
          : this.keptKeys,
      },
    );
    sidecar.detail = "Asking Cantrip for a quote";
    await writeHostedSidecar(dir, sidecar);
    const quote = await this.client.preflight(wire);
    sidecar.quote = quote;
    sidecar.stage = "awaiting-confirmation";
    const totalUploadBytes = active.reduce((total, result) => total + result.bytes, 0);
    sidecar.detail = `Quote ready: ${quote.countsNeeded} count${quote.countsNeeded === 1 ? "" : "s"} needed`;
    await writeHostedSidecar(dir, sidecar);

    const quoteByKey = new Map(quote.sources.map((source) => [source.key, source]));
    const sources: HostedQuoteSource[] = manifest.sources.map((runSource) => {
      const result = sidecar.sources[runSource.key];
      const quoted = quoteByKey.get(runSource.key);
      if (result?.quiet || !quoted) {
        return {
          key: runSource.key,
          freshOrKept: "quiet",
          mediaSeconds: 0,
          quiet: true,
          ...(result?.excludedReason ? { excludedReason: result.excludedReason } : {}),
        };
      }
      return {
        key: quoted.key,
        freshOrKept: quoted.freshOrKept,
        mediaSeconds: quoted.mediaSeconds,
        ...(quoted.keptClaimRejected ? { keptClaimRejected: true } : {}),
      };
    });
    return {
      runId: manifest.runId,
      quoteId: quote.quoteId,
      countsNeeded: quote.countsNeeded,
      sources,
      quietSources: manifest.sources.filter((runSource) => sidecar.sources[runSource.key]?.quiet).map((runSource) => runSource.key),
      totalUploadBytes,
      roughUploadMinutes: hostedUploadMinutes(totalUploadBytes),
      expiresAt: quote.expiresAt,
    };
  }

  private async uploadAll(runId: string, sidecar: HostedSidecar, jobId: string, signal: AbortSignal): Promise<void> {
    const dir = this.store.dirOf(runId);
    const manifest = this.requireManifest(runId);
    // Only VOD sources declare: the server binds their presigned PUT to the
    // bundle's sha256 + size. File sources declare nothing and are untouched.
    const declarations: Record<string, CantripUploadDeclaration> = {};
    for (const runSource of manifest.sources) {
      if (runSource.source.kind !== "twitch-vod") continue;
      const source = sidecar.sources[runSource.key];
      if (!source || source.quiet || !source.fingerprint) continue;
      declarations[runSource.key] = {
        sizeBytes: source.fingerprint.sizeBytes,
        sha256: source.fingerprint.probeHash,
      };
    }
    const targets = await this.client.requestUploads(jobId, declarations);
    const byKey = new Map(targets.map((target) => [target.key, target]));
    const pending = manifest.sources.filter((runSource) => {
      const source = sidecar.sources[runSource.key];
      return Boolean(source && !source.quiet && !source.uploaded);
    });
    const activeSources = manifest.sources.filter((runSource) => {
      const source = sidecar.sources[runSource.key];
      return Boolean(source && !source.quiet);
    });
    let uploadedCount = activeSources.filter((runSource) => sidecar.sources[runSource.key]?.uploaded).length;
    let remainingBytes = pending.reduce((total, runSource) => total + (sidecar.sources[runSource.key]?.fingerprint?.sizeBytes ?? 0), 0);
    for (const runSource of pending) {
      if (signal.aborted) throw new Error("The hosted run was stopped.");
      const source = sidecar.sources[runSource.key];
      if (!source?.bundleFile || !source.fingerprint) continue;
      const target = byKey.get(runSource.key);
      if (!target) throw new Error(`Cantrip did not return an upload URL for ${sourceDisplayName(runSource.source)}.`);
      sidecar.stage = "uploading";
      sidecar.detail = `Uploading ${uploadedCount} of ${activeSources.length} sources · ${formatMegabytes(remainingBytes)} left`;
      await writeHostedSidecar(dir, sidecar);
      await this.uploadWithRetry(target, source.bundleFile, source.fingerprint.sizeBytes);
      await this.client.completeUpload(jobId, target.key);
      source.uploaded = true;
      uploadedCount += 1;
      remainingBytes = Math.max(0, remainingBytes - source.fingerprint.sizeBytes);
      sidecar.detail = `Uploaded ${uploadedCount} of ${activeSources.length} sources${remainingBytes > 0 ? ` · ${formatMegabytes(remainingBytes)} left` : ""}`;
      await writeHostedSidecar(dir, sidecar);
    }
    sidecar.stage = "transcribing";
    sidecar.detail = "Cantrip is transcribing";
    await writeHostedSidecar(dir, sidecar);
  }

  private async uploadWithRetry(target: CantripUploadTarget, file: string, sizeBytes: number): Promise<void> {
    let last: unknown;
    for (let attempt = 0; attempt <= this.uploadRetries; attempt += 1) {
      try {
        await this.client.uploadFile(target.uploadUrl, file, sizeBytes);
        return;
      } catch (err) {
        last = err;
        if (!this.isNetworkFailure(err) || attempt === this.uploadRetries) throw err;
        this.log(`hosted: upload for ${target.key} failed; retrying (${attempt + 1} of ${this.uploadRetries})`);
        await this.sleep(250 * (attempt + 1));
      }
    }
    throw last instanceof Error ? last : new Error("The segment bundle could not be uploaded.");
  }

  private async pollHostedRun(runId: string, sidecar: HostedSidecar, jobId: string, signal: AbortSignal): Promise<JobManifest> {
    const dir = this.store.dirOf(runId);
    let delay = this.pollIntervalMs;
    for (;;) {
      if (signal.aborted) throw new Error("The hosted run was stopped.");
      let job: CantripJobView;
      try {
        job = await this.client.getJob(jobId);
        delay = this.pollIntervalMs;
      } catch (err) {
        if (!this.isNetworkFailure(err)) throw err;
        this.log(`hosted: polling ${jobId} failed; retrying in ${Math.round(delay / 1000)}s`);
        await this.sleep(delay);
        delay = Math.min(this.maxPollIntervalMs, delay * 2);
        continue;
      }
      await this.applyJobStage(dir, sidecar, job);
      if (isTerminalStatus(job.status)) {
        await this.finishHostedRun(runId, sidecar, job);
        return this.requireManifest(runId);
      }
      if (job.status === "awaiting_selection") {
        if (sidecar.picksSubmitted === true) {
          // A recovery must not re-submit. Wait for the server to move on.
          this.log(`hosted: job ${jobId} still reports awaiting_selection after picks landed; waiting`);
          await this.sleep(this.pollIntervalMs);
          continue;
        }
        try {
          await this.ingestCandidates(runId, sidecar, signal);
          return this.requireManifest(runId);
        } catch (err) {
          if (err instanceof CantripApiError && err.code === "candidates_not_ready") {
            this.log("hosted: candidates are not ready yet; still polling");
            await this.sleep(this.pollIntervalMs);
            continue;
          }
          throw err;
        }
      }
      await this.sleep(this.pollIntervalMs);
    }
  }

  private async applyJobStage(dir: string, sidecar: HostedSidecar, job: CantripJobView): Promise<void> {
    sidecar.jobId = job.id;
    if (sidecar.picksSubmitted === true && job.status === "awaiting_selection") {
      sidecar.stage = "rendering";
      sidecar.detail = "Cantrip is accepting the picks";
    } else {
      sidecar.stage = stageForJobStatus(job.status);
      sidecar.detail = detailForJob(job);
    }
    await writeHostedSidecar(dir, sidecar);
  }

  /**
   * Download each source's envelope, translate its candidates and transcript
   * from object time to source time, and write the exact local artifact shapes.
   * Then advance the manifest's prep steps and land the success report the
   * local prep path writes, so review, brains, and selection open unmodified.
   */
  private async ingestCandidates(runId: string, sidecar: HostedSidecar, signal: AbortSignal): Promise<void> {
    if (this.ingesting.has(runId)) return;
    this.ingesting.add(runId);
    try {
      if (signal.aborted) throw new Error("The hosted run was stopped.");
      if (!sidecar.jobId) throw new Error("The hosted job has no id to read candidates from.");
      const dir = this.store.dirOf(runId);
      const manifest = this.requireManifest(runId);
      const listing = await this.client.getCandidates(sidecar.jobId);
      const byKey = new Map(listing.sources.map((source) => [source.key, source]));
      const perSource: { runSource: RunSource; candidates: EnvelopeCandidate[] }[] = [];

      for (const runSource of manifest.sources) {
        const source = sidecar.sources[runSource.key];
        const sourceDir = sourceArtifactDir(dir, manifest.sources, runSource.key);
        fs.mkdirSync(sourceDir, { recursive: true });
        if (!source || source.quiet) {
          writeJson(path.join(sourceDir, "transcript.json"), { segments: [] });
          if (!fs.existsSync(path.join(sourceDir, "scan.json"))) writeJson(path.join(sourceDir, "scan.json"), { peaks: [], silence: [], scenes: [] });
          writeJson(path.join(sourceDir, "candidates.json"), { candidates: [], quiet: true });
          perSource.push({ runSource, candidates: [] });
          continue;
        }
        const target = byKey.get(runSource.key);
        if (!target) throw new Error(`Cantrip did not return candidates for ${sourceDisplayName(runSource.source)}.`);
        if (signal.aborted) throw new Error("The hosted run was stopped.");
        const envelope = await this.client.downloadJson<CantripCandidatesEnvelope>(target.downloadUrl);
        if (envelope.protocol !== 1 || !envelope.candidates || !envelope.transcript) {
          throw new Error(`Cantrip sent candidates this app could not read for ${sourceDisplayName(runSource.source)}.`);
        }
        const segments = translateTranscriptSegments(envelope.transcript.segments, source.segmentMap);
        const candidates = translateCandidates(envelope.candidates.candidates, source.segmentMap);
        const scan = translateScan(envelope.scan, source.segmentMap);
        writeJson(path.join(sourceDir, "transcript.json"), { segments });
        writeJson(path.join(sourceDir, "scan.json"), scan);
        writeJson(path.join(sourceDir, "candidates.json"), { candidates, quiet: candidates.length === 0 });
        perSource.push({ runSource, candidates });
      }

      if (manifest.sources.length > 1) {
        const merged: EnvelopeCandidate[] = [];
        for (const { runSource, candidates } of perSource) {
          const key = canonicalSourceKey(runSource.key);
          for (const candidate of candidates) {
            const copy: EnvelopeCandidate = { ...candidate };
            delete copy.sourceKey;
            if (key) copy.sourceKey = key;
            merged.push(copy);
          }
        }
        writeJson(path.join(dir, "candidates.json"), { candidates: merged, quiet: merged.length === 0 });
      }

      await this.markIngested(manifest, perSource.reduce((total, row) => total + row.candidates.length, 0));
      sidecar.stage = "awaiting-selection";
      sidecar.detail = "Candidates are ready to review.";
      await writeHostedSidecar(dir, sidecar);
      this.log(`hosted: candidates ingested for run ${runId}`);
    } finally {
      this.ingesting.delete(runId);
    }
  }

  private async finishHostedRun(runId: string, sidecar: HostedSidecar, job: CantripJobView): Promise<void> {
    const dir = this.store.dirOf(runId);
    const manifest = this.requireManifest(runId);
    const stage: HostedStage = job.status === "completed"
      ? "completed"
      : job.status === "cancelled"
        ? "cancelled"
        : job.status === "expired"
          ? "expired"
          : "failed";
    if (stage === "completed") {
      // The job completed; if it was seeded from saved pool moments, hand its
      // artifacts to the pool-sync adoption now (Wave 5.6). An unverified
      // adoption leaves the entry local without an error.
      this.notifyPoolAdoption(sidecar, job.id);
      // A server-completed job is only a local success once the reel is on
      // disk. Wave 5.4 downloads and assembles here; a job with no local picks
      // or no submitted render leg keeps 5.3's parked completed stage.
      if (sidecar.picksSubmitted === true || selectionHasPicks(dir)) {
        await this.completeHostedRender(runId, sidecar, job);
        return;
      }
      await writeHostedSidecar(dir, {
        ...sidecar,
        stage: "completed",
        detail: "Finished on Cantrip — the reel download is the next step.",
      });
      return;
    }
    const reason = job.reportLines.length > 0
      ? job.reportLines.join(" ")
      : stage === "cancelled"
        ? "Cantrip reported the job was cancelled."
        : stage === "expired"
          ? "The hosted job expired before its results were returned."
          : "Cantrip reported the job failed.";
    if (!manifest.report || manifest.report.status === "success") {
      const status: RunReport["status"] = stage === "cancelled" ? "cancelled" : "failed";
      const released = job.releasedCounts;
      const refunded = job.sources.filter((source) => source.state === "refunded");
      const refundLine = refunded.length > 0
        ? ` Cantrip refunded ${refunded.map((source) => displayNameFor(manifest, source.key)).join(", ")}.`
        : "";
      const summary = `${stage === "cancelled" ? "The hosted job was cancelled on Cantrip." : "The hosted job did not finish on Cantrip."}${released > 0 ? ` Cantrip released ${released} count${released === 1 ? "" : "s"}.` : ""}${refundLine}`;
      await this.store.write({
        ...manifest,
        heartbeat: this.now(),
        report: {
          status,
          summary,
          artifacts: manifest.report?.artifacts ? { ...manifest.report.artifacts } : {},
          finishedAt: this.now(),
          failedStep: manifest.step,
          reason,
          hosted: hostedReportFromJob(job.id, job, released, manifest),
        },
      });
    }
    await writeHostedSidecar(dir, { ...sidecar, stage, detail: reason });
  }

  /**
   * Hand a completed job's pool adoption to the sync engine, once. The sidecar
   * carries the entryRef behind each source key; the engine pushes
   * `{ shelf: "cantrip", jobId }` and adopts only what the server verifies.
   */
  private notifyPoolAdoption(sidecar: HostedSidecar, jobId: string): void {
    if (sidecar.poolAdopted || !sidecar.poolEntries || !this.onJobCompleted) return;
    sidecar.poolAdopted = true;
    this.onJobCompleted({ jobId, poolEntries: { ...sidecar.poolEntries } });
  }

  /**
   * After a job is completed, read its result record, download every rendered
   * source's segment, concatenate them in the approved selection's first-pick
   * order, and leave `<runDir>/reel.mp4` exactly where a local render does.
   *
   * A source the server put in `gaps` is never in the reel; the report names it
   * with the server's own outcome. If every source is a gap the render fails
   * honestly and no reel is written.
   */
  private async completeHostedRender(runId: string, sidecar: HostedSidecar, job: CantripJobView): Promise<void> {
    const dir = this.store.dirOf(runId);
    const manifest = this.requireManifest(runId);
    let result: CantripJobResult;
    try {
      result = sidecar.result ?? await this.client.getResult(job.id);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "Cantrip did not return the job result.";
      await this.failHostedRender(runId, sidecar, job, null, reason);
      return;
    }
    const gapKeys = new Set(result.gaps.map((key) => normalizeSourceKey(key)));
    const renderedLines = result.sources.filter((line) => Boolean(line.downloadUrl) && !gapKeys.has(normalizeSourceKey(line.sourceKey)));
    if (renderedLines.length === 0) {
      const reason = result.sources.length > 0
        ? result.sources.map((line) => `${line.sourceKey}: ${line.outcome || "left out"}`).join("; ")
        : "Cantrip returned no rendered segments for this job.";
      await this.failHostedRender(runId, sidecar, job, result, reason);
      return;
    }

    const selection = readSelection(dir);
    const order = assemblyOrder(selection, renderedLines);
    const groupedBySource = selectionGroupsSources(selection, new Set(renderedLines.map((line) => normalizeSourceKey(line.sourceKey))));
    const reelPath = path.join(dir, "reel.mp4");
    const reelDir = path.join(dir, "reel");
    const segmentFiles: Record<string, string> = { ...sidecar.segmentFiles };
    let working: HostedSidecar = { ...sidecar, result };

    if (!fs.existsSync(reelPath)) {
      fs.mkdirSync(reelDir, { recursive: true });
      const concatFiles: string[] = [];
      for (const key of order) {
        const lines = renderedLines.filter((line) => normalizeSourceKey(line.sourceKey) === key);
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index]!;
          if (!line.downloadUrl) continue;
          const cacheKey = `${key}:${index}`;
          const cached = segmentFiles[cacheKey];
          if (cached && fs.existsSync(cached)) {
            concatFiles.push(cached);
            continue;
          }
          const target = path.join(reelDir, `hosted-${safeFilePart(key)}-${index}.mp4`);
          working = { ...working, stage: "downloading", detail: `Downloading your reel · ${concatFiles.length + 1} of ${renderedLines.length}` };
          await writeHostedSidecar(dir, working);
          await this.client.downloadFile(line.downloadUrl, target);
          segmentFiles[cacheKey] = target;
          concatFiles.push(target);
          working = { ...working, segmentFiles };
          await writeHostedSidecar(dir, working);
        }
      }
      const listPath = path.join(reelDir, "hosted-concat.txt");
      fs.writeFileSync(listPath, concatList(concatFiles));
      const assembled = await concatReel(this.media, listPath, reelPath);
      if (!assembled.ok) {
        await this.failHostedRender(runId, working, job, result, assembled.message);
        return;
      }
    }

    const now = this.now();
    const inReel = new Set(order);
    const hosted = hostedReportFromResult(job.id, result, job, manifest, inReel, groupedBySource);
    const summaryParts = ["The hosted run finished and rendered its reel."];
    if (groupedBySource) {
      summaryParts.push("Cantrip renders each recording's picks together, so this reel groups picks by recording.");
    }
    for (const gap of hosted.gaps) {
      summaryParts.push(`Cantrip left ${gap.name} out of the reel (${gap.reason}).`);
    }
    if (result.releasedCounts > 0) {
      summaryParts.push(`Cantrip released ${result.releasedCounts} count${result.releasedCounts === 1 ? "" : "s"}.`);
    }
    if (job.materialExpiresAt) {
      summaryParts.push(`Cantrip keeps the working files until ${formatDay(job.materialExpiresAt)}.`);
    }
    const current = this.requireManifest(runId);
    const done: StepRecord = { status: "done", startedAt: current.steps.render.startedAt ?? now, endedAt: now };
    await this.store.write({
      ...current,
      step: "render" satisfies HighlightStepId,
      heartbeat: now,
      steps: { ...current.steps, render: done },
      report: {
        status: "success",
        summary: summaryParts.join(" "),
        artifacts: { ...current.report?.artifacts, reel: reelPath },
        finishedAt: now,
        hosted,
      },
    });
    await writeHostedSidecar(dir, { ...working, result, segmentFiles, stage: "completed", detail: "Your reel is ready." });
    await updateReview(dir, (review) => (review.state === "published" ? review : { ...review, state: "rendered" }));
    this.log(`hosted: reel assembled for run ${runId}`);
  }

  /** Land an honest failed render: no reel, the render step failed, review un-rendered. */
  private async failHostedRender(
    runId: string,
    sidecar: HostedSidecar,
    job: CantripJobView,
    result: CantripJobResult | null,
    reason: string,
  ): Promise<void> {
    const dir = this.store.dirOf(runId);
    const manifest = this.requireManifest(runId);
    const now = this.now();
    const hosted = result
      ? hostedReportFromResult(job.id, result, job, manifest, new Set(), false)
      : hostedReportFromJob(job.id, job, job.releasedCounts, manifest);
    const gaps = hosted.gaps.length > 0
      ? ` Cantrip left every recording out: ${hosted.gaps.map((gap) => `${gap.name} (${gap.reason})`).join("; ")}.`
      : "";
    await this.store.write({
      ...manifest,
      heartbeat: now,
      steps: { ...manifest.steps, render: { status: "failed", startedAt: manifest.steps.render.startedAt ?? now, endedAt: now, detail: reason } },
      report: {
        status: "failed",
        summary: `Cantrip could not render this reel.${gaps}`.trim(),
        artifacts: manifest.report?.artifacts ? { ...manifest.report.artifacts } : {},
        finishedAt: now,
        failedStep: "render",
        reason,
        hosted,
      },
    });
    await writeHostedSidecar(dir, { ...sidecar, result, stage: "failed", detail: reason });
    this.log(`hosted: render failed for run ${runId}: ${reason}`);
  }

  /** Mark the manifest's clips step done, the way the local review flow does. */
  private async markClipsDone(manifest: JobManifest): Promise<void> {
    const current = this.store.read(manifest.runId);
    if (!current) return;
    const now = this.now();
    await this.store.write({
      ...current,
      heartbeat: now,
      steps: {
        ...current.steps,
        clips: current.steps.clips.status === "done"
          ? current.steps.clips
          : { status: "done", startedAt: current.steps.clips.startedAt ?? now, endedAt: now, detail: "Picks sent to Cantrip" },
      },
    });
  }

  /**
   * Translate the approved selection from source time to media-object time and
   * refuse any pick the uploaded bundle does not fully cover, naming the source
   * and the pick's range. No server call happens before this returns.
   */
  private translateSelection(runId: string, manifest: JobManifest, sidecar: HostedSidecar): CantripPick[] {
    const dir = this.store.dirOf(runId);
    const picks = readSelection(dir).picks;
    if (picks.length === 0) throw new Error("Pick the moments to cut before reviewing.");
    const translated: CantripPick[] = [];
    for (const pick of picks) {
      const key = normalizeSourceKey(pick.sourceKey);
      const runSource = manifest.sources.find((source) => source.key === key);
      if (!runSource) throw new Error(`The pick names a source that is not part of this run: ${key}.`);
      const name = sourceDisplayName(runSource.source);
      const source = sidecar.sources[key];
      if (!source || source.quiet || source.segmentMap.length === 0) {
        throw new Error(`The pick from ${formatSec(pick.startSec)} to ${formatSec(pick.endSec)} in ${name} has no uploaded material on Cantrip, so nothing was submitted.`);
      }
      const mapped = translatePickToObject(pick, source.segmentMap);
      if (!mapped) {
        throw new Error(`The pick from ${formatSec(pick.startSec)} to ${formatSec(pick.endSec)} in ${name} is not fully inside the material uploaded to Cantrip, so nothing was submitted.`);
      }
      translated.push({ sourceKey: key, startSec: mapped.startSec, endSec: mapped.endSec });
    }
    return translated;
  }

  /** Land a prepared-but-unsubmitted run as cancelled, leaving it discardable. */
  private async failPreparedRun(manifest: JobManifest, err: unknown): Promise<void> {
    const dir = this.store.dirOf(manifest.runId);
    const sidecar = readHostedSidecar(dir);
    if (sidecar) {
      await writeHostedSidecar(dir, { ...sidecar, stage: "cancelled", detail: "Not submitted" });
    }
    const current = this.store.read(manifest.runId);
    if (current && !current.report) {
      await this.store.write({
        ...current,
        heartbeat: this.now(),
        report: {
          status: "cancelled",
          summary: "This hosted run was not submitted.",
          artifacts: {},
          finishedAt: this.now(),
          failedStep: current.step,
          reason: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }

  /** Mark source and scan done after prep (the local pipeline's probe and scan artifacts exist). */
  private async markPrepared(manifest: JobManifest): Promise<void> {
    const current = this.store.read(manifest.runId);
    if (!current) return;
    const now = this.now();
    const done = (record: StepRecord | undefined): StepRecord => record?.status === "done"
      ? record
      : { status: "done", startedAt: record?.startedAt ?? now, endedAt: now };
    await this.store.write({
      ...current,
      heartbeat: now,
      steps: {
        ...current.steps,
        source: done(current.steps.source),
        scan: done(current.steps.scan),
      },
    });
  }

  /** Mark transcribe, scan, and shortlist done and land the local prep success report. */
  private async markIngested(manifest: JobManifest, candidateCount: number): Promise<void> {
    const current = this.store.read(manifest.runId);
    if (!current) return;
    const now = this.now();
    const dir = this.store.dirOf(current.runId);
    const done = (record: StepRecord | undefined): StepRecord => record?.status === "done"
      ? record
      : { status: "done", startedAt: record?.startedAt ?? now, endedAt: now };
    const artifacts: Record<string, string> = {};
    const firstKey = current.sources[0]?.key;
    if (firstKey) {
      const firstDir = sourceArtifactDir(dir, current.sources, firstKey);
      artifacts.source = path.join(firstDir, "probe.json");
      artifacts.transcribe = path.join(firstDir, "transcript.json");
      artifacts.scan = path.join(firstDir, "scan.json");
      artifacts.shortlist = path.join(dir, "candidates.json");
    }
    if (current.sources.length > 1) {
      for (const runSource of current.sources) {
        const sourceDir = sourceArtifactDir(dir, current.sources, runSource.key);
        artifacts[`source:${runSource.key}`] = path.join(sourceDir, "probe.json");
        artifacts[`transcribe:${runSource.key}`] = path.join(sourceDir, "transcript.json");
        artifacts[`scan:${runSource.key}`] = path.join(sourceDir, "scan.json");
      }
    }
    const report: RunReport = {
      status: "success",
      summary: candidateCount === 0
        ? "The hosted run finished. The stream was quiet, so there are no candidates."
        : `The hosted run finished and produced its shortlist of ${candidateCount} candidate${candidateCount === 1 ? "" : "s"}.`,
      artifacts,
      finishedAt: now,
    };
    await this.store.write({
      ...current,
      step: "shortlist" satisfies HighlightStepId,
      heartbeat: now,
      steps: {
        ...current.steps,
        source: done(current.steps.source),
        transcribe: done(current.steps.transcribe),
        scan: done(current.steps.scan),
        shortlist: done(current.steps.shortlist),
      },
      report,
    });
  }

  private requireManifest(runId: string): JobManifest {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    return manifest;
  }

  /**
   * A completed hosted job still owes the local return when its reel is not on
   * disk, or when the reel is on disk but the manifest's render step never
   * persisted. A finished run is not re-attached.
   */
  private returnPending(runId: string, dir: string, sidecar: HostedSidecar): boolean {
    if (sidecar.stage !== "completed" || sidecar.picksSubmitted !== true) return false;
    if (!fs.existsSync(path.join(dir, "reel.mp4"))) return true;
    return this.store.read(runId)?.steps.render.status !== "done";
  }

  private isNetworkFailure(err: unknown): boolean {
    return err instanceof CantripNetworkError;
  }
}

function normalizeHostedInput(input: HostedPrepareInput): HostedCreateInput {
  const recordings = dedupeInput(input.recordings);
  const sessions = dedupeInput(input.sessions ?? []);
  const poolEntryIds = dedupeInput(input.poolEntryIds ?? []);
  if (recordings.length === 0 && sessions.length === 0 && poolEntryIds.length === 0) {
    throw new Error("Choose at least one stream to process on Cantrip.");
  }
  return {
    recordings,
    sessions,
    ...(poolEntryIds.length > 0 ? { poolEntryIds } : {}),
    confirmDuplicateVod: input.confirmDuplicateVod === true,
  };
}

function dedupeInput(values: readonly string[] | undefined): string[] {
  const clean: string[] = [];
  for (const value of values ?? []) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (!trimmed) continue;
    if (!clean.includes(trimmed)) clean.push(trimmed);
  }
  return clean;
}

function toSidecarSource(result: PrepSourceResult): HostedSidecarSource {
  return {
    segmentMap: result.segmentMap,
    fingerprint: result.fingerprint,
    bundleFile: result.bundleFile,
    uploaded: false,
    quiet: result.quiet,
    ...(result.excludedReason ? { excludedReason: result.excludedReason } : {}),
  };
}

function isTerminalStatus(status: string): boolean {
  return status === "failed" || status === "cancelled" || status === "expired" || status === "completed";
}

function stageForJobStatus(status: string): HostedStage {
  switch (status) {
    case "awaiting_media":
      return "uploading";
    case "transcribing":
      return "transcribing";
    case "rendering":
      return "rendering";
    case "downloading":
      return "downloading";
    case "awaiting_selection":
      return "awaiting-selection";
    case "awaiting_ledger":
      return "awaiting-ledger";
    case "returning":
      return "returning";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "expired":
      return "expired";
    default:
      return "transcribing";
  }
}

function detailForJob(job: CantripJobView): string {
  switch (stageForJobStatus(job.status)) {
    case "uploading":
      return "Cantrip is waiting for the segments";
    case "transcribing":
      return "Cantrip is transcribing";
    case "awaiting-selection":
      return "Candidates are ready to review";
    case "rendering":
      return "Rendering on Cantrip";
    case "downloading":
      return "Downloading your reel";
    case "awaiting-ledger":
      return "Cantrip is waiting on the ledger";
    case "returning":
      return "Cantrip is returning results";
    case "completed":
      return "Cantrip finished the job";
    case "cancelled":
      return "Cantrip reported the job was cancelled";
    case "expired":
      return "The hosted job expired";
    case "failed":
      return job.reportLines[0] ?? "Cantrip reported the job failed";
    default:
      return "Cantrip is working";
  }
}

function formatMegabytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
}

function writeJson(file: string, value: unknown): void {
  fs.writeFileSync(file, JSON.stringify(value));
}

/**
 * Map one object-time range into source time. A range that overlaps several
 * tiles (crosses a seam) maps to the UNION of its mapped source ranges: every
 * piece of source the range covers, even the gap the seam introduced.
 */
export function translateRange(
  range: { startSec: number; endSec: number },
  segmentMap: readonly HostedSegmentMapEntry[],
): { startSec: number; endSec: number } | null {
  if (range.endSec <= range.startSec) return null;
  let start: number | null = null;
  let end: number | null = null;
  for (const entry of segmentMap) {
    const startAt = Math.max(range.startSec, entry.objectStartSec);
    const endAt = Math.min(range.endSec, entry.objectEndSec);
    if (endAt <= startAt) continue;
    const mappedStart = clamp(entry.sourceStartSec + (startAt - entry.objectStartSec), entry.sourceStartSec, entry.sourceEndSec);
    const mappedEnd = clamp(entry.sourceStartSec + (endAt - entry.objectStartSec), entry.sourceStartSec, entry.sourceEndSec);
    start = start === null ? mappedStart : Math.min(start, mappedStart);
    end = end === null ? mappedEnd : Math.max(end, mappedEnd);
  }
  return start === null || end === null || end <= start ? null : { startSec: start, endSec: end };
}

/** Map every candidate's range and parts; ranges wholly outside the bundle drop. */
export function translateCandidates(
  candidates: readonly EnvelopeCandidate[],
  segmentMap: readonly HostedSegmentMapEntry[],
): EnvelopeCandidate[] {
  const mapped: EnvelopeCandidate[] = [];
  for (const candidate of candidates) {
    const range = translateRange(candidate, segmentMap);
    if (!range) continue;
    const copy: EnvelopeCandidate = { ...candidate, startSec: range.startSec, endSec: range.endSec };
    if (candidate.parts) {
      copy.parts = candidate.parts.flatMap((part) => {
        const mappedPart = translateRange(part, segmentMap);
        return mappedPart ? [mappedPart] : [];
      });
    }
    mapped.push(copy);
  }
  mapped.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  return mapped;
}

/**
 * Map transcript segments into source time. A segment crossing a tile seam is
 * clamped to the seam: it stays one segment inside the tile it started in, so
 * the local transcript never claims audio the bundle does not carry there.
 */
export function translateTranscriptSegments(
  segments: readonly EnvelopeTranscriptSegment[],
  segmentMap: readonly HostedSegmentMapEntry[],
): EnvelopeTranscriptSegment[] {
  if (segmentMap.length === 0) return [];
  const mapped: EnvelopeTranscriptSegment[] = [];
  for (const segment of segments) {
    const entry = entryForTime(segment.start, segmentMap);
    if (!entry) continue;
    const start = clamp(entry.sourceStartSec + (Math.max(segment.start, entry.objectStartSec) - entry.objectStartSec), entry.sourceStartSec, entry.sourceEndSec);
    const end = clamp(entry.sourceStartSec + (Math.min(segment.end, entry.objectEndSec) - entry.objectStartSec), entry.sourceStartSec, entry.sourceEndSec);
    if (end <= start) continue;
    const words = segment.words.flatMap((word) => {
      if (word.end <= entry.objectStartSec || word.start >= entry.objectEndSec) return [];
      const wordStart = clamp(entry.sourceStartSec + (Math.max(word.start, entry.objectStartSec) - entry.objectStartSec), entry.sourceStartSec, entry.sourceEndSec);
      const wordEnd = clamp(entry.sourceStartSec + (Math.min(word.end, entry.objectEndSec) - entry.objectStartSec), entry.sourceStartSec, entry.sourceEndSec);
      return wordEnd > wordStart ? [{ start: wordStart, end: wordEnd, word: word.word }] : [];
    });
    mapped.push({ start, end, text: segment.text, words });
  }
  return mapped;
}

/**
 * The worker's scan is in object time too. Map peaks and silence through the
 * segment map, and scene points to their source second, so the local
 * `scan.json` shape is honest on the source timeline.
 */
export function translateScan(
  scan: CantripCandidatesEnvelope["scan"] | undefined,
  segmentMap: readonly HostedSegmentMapEntry[],
): { peaks: { start: number; end: number; db: number }[]; silence: { start: number; end: number }[]; scenes: number[] } {
  const peaks: { start: number; end: number; db: number }[] = [];
  const silence: { start: number; end: number }[] = [];
  const scenes: number[] = [];
  for (const value of scan?.peaks ?? []) {
    const row = asNumberRow(value);
    if (!row || typeof row.db !== "number") continue;
    const range = translateRange({ startSec: row.start, endSec: row.end }, segmentMap);
    if (range) peaks.push({ start: range.startSec, end: range.endSec, db: row.db });
  }
  for (const value of scan?.silence ?? []) {
    const row = asNumberRow(value);
    if (!row) continue;
    const range = translateRange({ startSec: row.start, endSec: row.end }, segmentMap);
    if (range) silence.push({ start: range.startSec, end: range.endSec });
  }
  for (const value of scan?.scenes ?? []) {
    if (typeof value !== "number") continue;
    const entry = entryForTime(value, segmentMap);
    if (entry) scenes.push(clamp(entry.sourceStartSec + (value - entry.objectStartSec), entry.sourceStartSec, entry.sourceEndSec));
  }
  return { peaks, silence, scenes };
}

function entryForTime(time: number, segmentMap: readonly HostedSegmentMapEntry[]): HostedSegmentMapEntry | undefined {
  return segmentMap.find((entry) => time >= entry.objectStartSec && time < entry.objectEndSec)
    ?? segmentMap.find((entry) => time < entry.objectStartSec)
    ?? segmentMap[segmentMap.length - 1];
}

function asNumberRow(value: unknown): { start: number; end: number; db?: number } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.start !== "number" || typeof row.end !== "number") return null;
  return { start: row.start, end: row.end, ...(typeof row.db === "number" ? { db: row.db } : {}) };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

async function localArtifactsPresent(runDir: string, manifest: JobManifest, sidecar: HostedSidecar): Promise<boolean> {
  for (const runSource of manifest.sources) {
    const source = sidecar.sources[runSource.key];
    if (!source || source.quiet) continue;
    const dir = sourceArtifactDir(runDir, manifest.sources, runSource.key);
    for (const name of ["transcript.json", "scan.json", "candidates.json"]) {
      if (!fs.existsSync(path.join(dir, name))) return false;
    }
  }
  return true;
}

function selectionHasPicks(runDir: string): boolean {
  return readSelection(runDir).picks.length > 0;
}

/**
 * Map one source-time range into media-object time. A pick is covered only
 * when the uploaded segment map's source ranges cover it end to end with no
 * gap. A range crossing seams returns the union of its mapped object range,
 * which is exactly the contiguous bytes the bundle holds for that pick.
 */
export function translatePickToObject(
  range: { startSec: number; endSec: number },
  segmentMap: readonly HostedSegmentMapEntry[],
): { startSec: number; endSec: number } | null {
  if (range.endSec <= range.startSec) return null;
  const epsilon = 0.01;
  const entries = segmentMap
    .filter((entry) => entry.sourceEndSec > range.startSec + epsilon && entry.sourceStartSec < range.endSec - epsilon)
    .sort((a, b) => a.sourceStartSec - b.sourceStartSec);
  if (entries.length === 0) return null;
  const first = entries[0]!;
  const last = entries[entries.length - 1]!;
  if (first.sourceStartSec > range.startSec + epsilon) return null;
  if (last.sourceEndSec < range.endSec - epsilon) return null;
  for (let index = 1; index < entries.length; index += 1) {
    if (entries[index]!.sourceStartSec > entries[index - 1]!.sourceEndSec + epsilon) return null;
  }
  const start = clamp(first.objectStartSec + (range.startSec - first.sourceStartSec), first.objectStartSec, first.objectEndSec);
  const end = clamp(last.objectStartSec + (range.endSec - last.sourceStartSec), last.objectStartSec, last.objectEndSec);
  if (end <= start) return null;
  return { startSec: round(start), endSec: round(end) };
}

/** Source keys in first-pick order, then any rendered source the selection did not name. */
function assemblyOrder(
  selection: HighlightsSelection,
  renderedLines: readonly CantripJobResult["sources"][number][],
): string[] {
  const available = new Set(renderedLines.map((line) => normalizeSourceKey(line.sourceKey)));
  const order: string[] = [];
  for (const pick of selection.picks) {
    const key = normalizeSourceKey(pick.sourceKey);
    if (available.has(key) && !order.includes(key)) order.push(key);
  }
  for (const line of renderedLines) {
    const key = normalizeSourceKey(line.sourceKey);
    if (!order.includes(key)) order.push(key);
  }
  return order;
}

/**
 * True when the approved selection visits a recording, leaves it, and comes
 * back. Grouping picks by recording then changes the audible order, so the
 * report must say so rather than let the order change silently.
 */
function selectionGroupsSources(selection: HighlightsSelection, renderedKeys: ReadonlySet<string>): boolean {
  const seen = new Set<string>();
  let last = "";
  for (const pick of selection.picks) {
    const key = normalizeSourceKey(pick.sourceKey);
    if (!renderedKeys.has(key) || key === last) continue;
    if (seen.has(key)) return true;
    seen.add(key);
    last = key;
  }
  return false;
}

/** The hosted result record, mapped to the run report's additive shape. */
function hostedReportFromResult(
  jobId: string,
  result: CantripJobResult,
  job: CantripJobView,
  manifest: JobManifest,
  inReel: ReadonlySet<string>,
  groupedBySource: boolean,
): HostedReport {
  const names = new Map(manifest.sources.map((runSource) => [runSource.key, sourceDisplayName(runSource.source)]));
  const nameFor = (key: string): string => names.get(normalizeSourceKey(key)) ?? key;
  const sources: HostedReportSource[] = result.sources.map((line) => ({
    sourceKey: line.sourceKey,
    name: nameFor(line.sourceKey),
    outcome: line.outcome,
    countsCharged: line.counts,
    inReel: inReel.has(normalizeSourceKey(line.sourceKey)) && Boolean(line.downloadUrl),
  }));
  const gaps = result.gaps.map((key) => {
    const line = result.sources.find((candidate) => normalizeSourceKey(candidate.sourceKey) === normalizeSourceKey(key));
    return {
      sourceKey: key,
      name: nameFor(key),
      reason: line && line.outcome ? line.outcome : "Cantrip returned no rendered segment",
    };
  });
  return {
    jobId,
    sources,
    gaps,
    releasedCounts: result.releasedCounts,
    countsCharged: job.countsCharged,
    materialExpiresAt: job.materialExpiresAt,
    groupedBySource,
  };
}

/** The job view's own per-source state, mapped for a terminal failure/cancel report. */
function hostedReportFromJob(jobId: string, job: CantripJobView, releasedCounts: number, manifest?: JobManifest): HostedReport {
  return {
    jobId,
    sources: job.sources.map((source) => ({
      sourceKey: source.key,
      name: manifest ? displayNameFor(manifest, source.key) : source.key,
      outcome: source.state,
      countsCharged: source.chargedCounts ?? source.counts,
      inReel: false,
    })),
    gaps: [],
    releasedCounts,
    countsCharged: job.countsCharged,
    materialExpiresAt: job.materialExpiresAt,
    groupedBySource: false,
  };
}

function displayNameFor(manifest: JobManifest, key: string): string {
  const runSource = manifest.sources.find((source) => source.key === normalizeSourceKey(key));
  return runSource ? sourceDisplayName(runSource.source) : key;
}

function sumCounts(counts: Record<string, number> | null): number {
  if (!counts) return 0;
  return Object.values(counts).reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);
}

function formatSec(seconds: number): string {
  const rounded = Math.round(seconds * 10) / 10;
  return `${rounded} s`;
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toISOString().slice(0, 10);
}

function safeFilePart(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
