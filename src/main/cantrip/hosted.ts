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
  type CantripJobView,
  type CantripPreflightQuote,
  type CantripUploadTarget,
  type HostedPrepareInput,
  type HostedQuoteSource,
  type HostedQuoteView,
  type HostedStage,
} from "../../shared/cantrip";
import type { EnvelopeCandidate, EnvelopeTranscriptSegment } from "../../shared/cantrip";
import type { HighlightStepId, JobManifest, RunReport, RunSource, StepRecord } from "../../shared/highlights";
import { toWireManifest, type SourceFingerprint, type WireManifest } from "../../shared/highlights-wire";
import { canonicalSourceKey } from "../../shared/highlights-source-key";
import { sourceArtifactDir } from "../highlights/source-artifacts";
import { sourceDisplayName } from "../highlights/source";
import type { HighlightsJobStore } from "../highlights/job-store";
import type { MediaRunner } from "../highlights/media";
import { CantripApiError, CantripNetworkError } from "./client";
import { prepFileSource, type PrepFileSourceResult } from "./prep";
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
  requestUploads(jobId: string): Promise<CantripUploadTarget[]>;
  completeUpload(jobId: string, sourceKey: string): Promise<void>;
  getJob(jobId: string): Promise<CantripJobView>;
  getCandidates(jobId: string): Promise<CantripCandidatesListing>;
  downloadJson<T>(url: string): Promise<T>;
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
  createRun: (sourcePaths: string[]) => Promise<JobManifest>;
  settings: () => { leadInSkipSec: number };
  /**
   * Source keys the run's review kept. Pool sync (Wave 5.6) supplies this;
   * this wave passes it through empty.
   */
  keptKeys?: ReadonlySet<string>;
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
  private readonly createRun: (sourcePaths: string[]) => Promise<JobManifest>;
  private readonly keptKeys: ReadonlySet<string>;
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
    this.keptKeys = options.keptKeys ?? new Set();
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
    const paths = normalizeRecordings(input);
    const manifest = await this.createRun(paths);
    const dir = this.store.dirOf(manifest.runId);
    let sidecar: HostedSidecar = {
      version: 1,
      jobId: null,
      clientReference: manifest.runId,
      stage: "preparing",
      quote: null,
      sources: {},
      detail: "Preparing segments",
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
        throw new Error(`No candidate moments found in ${manifest.sources.map((runSource) => sourceDisplayName(runSource.source)).join(", ")}.`);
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
      if (!sidecar || isHostedStageTerminal(sidecar.stage)) continue;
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
    if (!sidecar || isHostedStageTerminal(sidecar.stage)) return;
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
    if (isTerminalStatus(job.status)) {
      await this.finishHostedRun(runId, sidecar, job);
      return;
    }
    if (job.status === "awaiting_selection" && await localArtifactsPresent(dir, manifest, sidecar)) {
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
    if (job && job.status === "awaiting_selection") {
      await this.ingestCandidates(runId, sidecar, signal);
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
  ): Promise<{ sidecar: HostedSidecar; active: PrepFileSourceResult[] }> {
    const dir = this.store.dirOf(manifest.runId);
    const sidecar: HostedSidecar = { ...starting, stage: "preparing", sources: { ...starting.sources } };
    const prepared: PrepFileSourceResult[] = [];
    for (let index = 0; index < manifest.sources.length; index += 1) {
      const runSource = manifest.sources[index]!;
      sidecar.detail = `Preparing source ${index + 1} of ${manifest.sources.length}`;
      await writeHostedSidecar(dir, sidecar);
      const result = await prepFileSource({
        runDir: dir,
        sources: manifest.sources,
        runSource,
        media: this.media,
        leadInSkipSec: this.settings().leadInSkipSec ?? 0,
        ...(index === 0 && manifest.contentStart ? { contentStart: manifest.contentStart } : {}),
        log: this.log,
      });
      prepared.push(result);
      sidecar.sources[runSource.key] = toSidecarSource(result);
      if (index === 0 && !manifest.contentStart) {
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
    active: readonly PrepFileSourceResult[],
  ): Promise<HostedQuoteView> {
    const dir = this.store.dirOf(manifest.runId);
    const activeKeys = new Set(active.map((result) => result.key));
    const activeSources = manifest.sources.filter((runSource) => activeKeys.has(runSource.key));
    const fingerprints = new Map<string, SourceFingerprint>();
    for (const result of active) {
      if (result.fingerprint) fingerprints.set(result.key, result.fingerprint);
    }
    const wire = toWireManifest({ ...manifest, sources: activeSources }, { fingerprints, keptKeys: this.keptKeys });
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
        return { key: runSource.key, freshOrKept: "quiet", mediaSeconds: 0, quiet: true };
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
    const targets = await this.client.requestUploads(jobId);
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
    sidecar.stage = stageForJobStatus(job.status);
    sidecar.detail = detailForJob(job);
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
      // Wave 5.4 owns result download. A server-completed job is not a local
      // success: leave the manifest where it is (not past the shortlist step)
      // and land only the hosted stage, so the run never presents as a
      // finished local render.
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
    if (!manifest.report) {
      const status: RunReport["status"] = stage === "cancelled" ? "cancelled" : "failed";
      await this.store.write({
        ...manifest,
        heartbeat: this.now(),
        report: {
          status,
          summary: stage === "cancelled"
            ? "The hosted job was cancelled on Cantrip."
            : "The hosted job did not finish on Cantrip.",
          artifacts: {},
          finishedAt: this.now(),
          failedStep: manifest.step,
          reason,
        },
      });
    }
    await writeHostedSidecar(dir, { ...sidecar, stage, detail: reason });
  }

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

  private isNetworkFailure(err: unknown): boolean {
    return err instanceof CantripNetworkError;
  }
}

function normalizeRecordings(input: HostedPrepareInput): string[] {
  const paths: string[] = [];
  for (const value of input.recordings) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (!trimmed) continue;
    if (!paths.includes(trimmed)) paths.push(trimmed);
  }
  if (paths.length === 0) throw new Error("Choose at least one recording to process on Cantrip.");
  return paths;
}

function toSidecarSource(result: PrepFileSourceResult): HostedSidecarSource {
  return {
    segmentMap: result.segmentMap,
    fingerprint: result.fingerprint,
    bundleFile: result.bundleFile,
    uploaded: false,
    quiet: result.quiet,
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
    case "rendering":
      return "transcribing";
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
