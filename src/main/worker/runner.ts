/**
 * The worker's stage-unit runner: one unit at a time, outbound only.
 *
 * Loop: claim → execute → checkpoint. A null claim waits a short poll interval
 * and claims again. While a unit executes, a heartbeat timer fires at ⅓ of the
 * lease window; a `leaseAlive: false` answer (or a checkpoint refusal for lease
 * loss) aborts the work through the same AbortSignal the executors receive,
 * wipes the unit's scratch, records nothing further, and returns to the claim
 * loop. The runner never retries on its own — attempt counting belongs to the
 * service (§3.4).
 *
 * The media runner and whisper helper are the composition root's single shared
 * instances, built against the one asserted toolchain (F6). Nothing here
 * provisions a toolchain per unit, job, or tenant.
 *
 * Protocol proof for this wave: a transcribe unit uploads one JSON envelope
 * (transcript + scan + candidates) with a single PUT to the lease's
 * `resultUploadUrl`; a render unit uploads the reel bytes with a single PUT.
 * Waves 4.3/4.4 can widen the transfer protocol without moving the stage logic.
 *
 * This module imports no Electron and names no hosting provider.
 */

import fs from "node:fs";
import path from "node:path";
import { buildShortlist, offsetSegment, type ShortlistSegment } from "../../shared/highlights-shortlist";
import { concatList, intermediateArgs } from "../../shared/highlights-render";
import { transcriptionChunkArgs, transcriptionPrepArgs, type MediaRunner } from "../highlights/media";
import { concatReel } from "../highlights/render";
import { scanSignals } from "../highlights/scan";
import type { WhisperHelper } from "../highlights/whisper-helper";
import { isLeaseLostError, type UnitMetering, type WorkUnitLease, type WorkerJobService } from "./job-service";
import type { WorkerToolchain } from "./toolchain";

/** Mirrors the desktop runner's transcribe chunk width (design §2.1). */
const TRANSCRIBE_CHUNK_SEC = 300;
const DEFAULT_POLL_INTERVAL_MS = 1_000;

export interface WorkerRunnerDeps {
  jobService: WorkerJobService;
  toolchain: WorkerToolchain;
  /** The composition root's one shared media runner. */
  media: MediaRunner;
  /** The composition root's one shared whisper helper. */
  whisper: WhisperHelper;
  /** Per-unit scratch root; each unit gets `<scratchRoot>/<unitId>/`. */
  scratchRoot: string;
  workerId: string;
  workerClass: string;
  now?: () => number;
  log?: (message: string) => void;
  fetchImpl?: typeof fetch;
  /** Claim polling when the service has nothing. */
  pollIntervalMs?: number;
}

/** A stage failure with a plain message; its name is what a failed checkpoint records. */
class ExecutorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExecutorError";
  }
}

export class WorkerRunner {
  private readonly jobService: WorkerJobService;
  private readonly toolchain: WorkerToolchain;
  private readonly media: MediaRunner;
  private readonly whisper: WhisperHelper;
  private readonly scratchRoot: string;
  private readonly workerId: string;
  private readonly workerClass: string;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;

  constructor(deps: WorkerRunnerDeps) {
    this.jobService = deps.jobService;
    this.toolchain = deps.toolchain;
    this.media = deps.media;
    this.whisper = deps.whisper;
    this.scratchRoot = deps.scratchRoot;
    this.workerId = deps.workerId;
    this.workerClass = deps.workerClass;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? (() => undefined);
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  }

  /** Claim and execute units until the signal aborts. One unit at a time. */
  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let lease: WorkUnitLease | null;
      try {
        lease = await this.jobService.claim(this.workerId, this.workerClass);
      } catch (err) {
        if (signal.aborted) break;
        this.log(`worker claim failed: ${messageOf(err)}`);
        await this.pause(signal);
        continue;
      }
      if (signal.aborted) break;
      if (!lease) {
        await this.pause(signal);
        continue;
      }
      await this.executeUnit(lease, signal);
    }
  }

  private async executeUnit(lease: WorkUnitLease, runSignal: AbortSignal): Promise<void> {
    const unitDir = path.join(this.scratchRoot, scratchName(lease.unitId));
    fs.rmSync(unitDir, { recursive: true, force: true });
    fs.mkdirSync(unitDir, { recursive: true });

    const controller = new AbortController();
    const forwardRunAbort = (): void => controller.abort();
    if (runSignal.aborted) controller.abort();
    else runSignal.addEventListener("abort", forwardRunAbort, { once: true });

    let leaseLost = false;
    let completedCheckpointTried = false;
    const startedAt = this.now();
    const metering = this.baseMetering(lease);
    const stopHeartbeat = this.armHeartbeat(lease, () => {
      leaseLost = true;
      controller.abort();
    });

    try {
      if (lease.whisperModel && lease.whisperModel !== this.toolchain.whisperModel) {
        throw new ExecutorError(`The unit asks for the '${lease.whisperModel}' model, but this node's pinned toolchain serves '${this.toolchain.whisperModel}'.`);
      }
      if (lease.stage === "transcribe") {
        await this.executeTranscribe(lease, unitDir, controller.signal, metering);
      } else if (lease.stage === "render") {
        await this.executeRender(lease, unitDir, controller.signal, metering);
      } else {
        throw new ExecutorError(`Unknown work unit stage: ${String(lease.stage)}`);
      }
      stopHeartbeat();
      if (leaseLost || runSignal.aborted) return;
      metering.wallSeconds = secondsBetween(startedAt, this.now());
      metering.outcome = "completed";
      completedCheckpointTried = true;
      await this.jobService.checkpoint(lease.unitId, { status: "completed", metering });
      this.log(`worker unit ${lease.unitId} completed (${lease.stage}, attempt ${lease.attempt})`);
    } catch (err) {
      stopHeartbeat();
      if (leaseLost || runSignal.aborted || isLeaseLostError(err)) {
        this.log(`worker unit ${lease.unitId} stopped: the lease was lost`);
        return;
      }
      // A completed checkpoint that failed for a non-lease reason is a service
      // problem, not a unit failure. Recording a `failed` checkpoint on top of
      // it would contradict the work that already succeeded.
      if (completedCheckpointTried) {
        this.log(`worker unit ${lease.unitId} completion checkpoint failed: ${messageOf(err)}`);
        return;
      }
      metering.wallSeconds = secondsBetween(startedAt, this.now());
      metering.outcome = "failed";
      const errorName = err instanceof Error ? err.name : "Error";
      this.log(`worker unit ${lease.unitId} failed: ${errorName}: ${messageOf(err)}`);
      try {
        await this.jobService.checkpoint(lease.unitId, { status: "failed", errorName, metering });
      } catch (checkpointErr) {
        this.log(`worker unit ${lease.unitId} failure checkpoint refused: ${messageOf(checkpointErr)}`);
      }
    } finally {
      stopHeartbeat();
      runSignal.removeEventListener("abort", forwardRunAbort);
      fs.rmSync(unitDir, { recursive: true, force: true });
    }
  }

  /**
   * Download → prep audio with the shared ffmpeg → transcribe chunks with the
   * shared helper → scan and shortlist (scan rides inside this unit, design
   * §2.1) → write the artifacts into scratch → upload the envelope.
   */
  private async executeTranscribe(lease: WorkUnitLease, unitDir: string, signal: AbortSignal, metering: UnitMetering): Promise<void> {
    const source = path.join(unitDir, "source");
    metering.bytesStaged = await this.download(lease.mediaDownloadUrl, source, signal);

    let durationMs = lease.mediaSeconds != null ? Math.round(lease.mediaSeconds * 1000) : 0;
    if (durationMs <= 0) {
      const probe = await this.media.probe(source, { signal });
      if (!probe.ok) throw new ExecutorError(probe.message);
      durationMs = probe.info.durationMs;
    }
    metering.mediaSeconds = durationMs / 1000;

    const wav = path.join(unitDir, "audio.wav");
    const prep = await this.media.run("ffmpeg", transcriptionPrepArgs(source, wav), { signal });
    if (!prep.ok) throw new ExecutorError(prep.message);
    if (prep.code !== 0) throw new ExecutorError("The recording could not be prepared for transcription.");

    const chunkCount = Math.max(1, Math.ceil(durationMs / (TRANSCRIBE_CHUNK_SEC * 1000)));
    const segments: ShortlistSegment[] = [];
    for (let index = 0; index < chunkCount; index += 1) {
      if (signal.aborted) throw new ExecutorError("The unit was aborted.");
      const startSec = index * TRANSCRIBE_CHUNK_SEC;
      const chunkWav = path.join(unitDir, `chunk-${index}.wav`);
      const cut = await this.media.run("ffmpeg", transcriptionChunkArgs(wav, startSec, TRANSCRIBE_CHUNK_SEC, chunkWav), { signal });
      if (!cut.ok) throw new ExecutorError(cut.message);
      if (cut.code !== 0) throw new ExecutorError("The recording could not be transcribed.");
      const transcribed = await this.measureGpu(metering, () => this.whisper.transcribe({ audio: chunkWav, model: this.toolchain.whisperModel }, undefined, signal));
      if (!transcribed.ok) {
        throw new ExecutorError(transcribed.detail ? `${transcribed.message} ${transcribed.detail}` : transcribed.message);
      }
      segments.push(...transcribed.segments.map((segment) => offsetSegment(segment, startSec)));
      fs.rmSync(chunkWav, { force: true });
    }

    const scanned = await scanSignals(this.media, source, wav, signal);
    if (!scanned.ok) throw new ExecutorError(scanned.message);
    const candidates = buildShortlist({
      loudness: scanned.result.peaks,
      silence: scanned.result.silence,
      scenes: scanned.result.scenes,
      transcript: segments,
    });

    writeJson(path.join(unitDir, "transcript.json"), { segments });
    writeJson(path.join(unitDir, "scan.json"), scanned.result);
    writeJson(path.join(unitDir, "candidates.json"), { candidates, quiet: candidates.length === 0 });

    const envelope = {
      protocol: 1,
      unitId: lease.unitId,
      jobId: lease.jobId,
      sourceKey: lease.sourceKey,
      stage: "transcribe",
      transcript: { segments },
      scan: scanned.result,
      candidates: { candidates, quiet: candidates.length === 0 },
    };
    metering.bytesReturned = await this.upload(lease.resultUploadUrl, Buffer.from(JSON.stringify(envelope)), "application/json");
  }

  /** Download → cut each approved pick with the shared ffmpeg → concat → upload the reel. */
  private async executeRender(lease: WorkUnitLease, unitDir: string, signal: AbortSignal, metering: UnitMetering): Promise<void> {
    const source = path.join(unitDir, "source");
    metering.bytesStaged = await this.download(lease.mediaDownloadUrl, source, signal);
    metering.mediaSeconds = lease.mediaSeconds ?? 0;

    const picks = lease.picks ?? [];
    if (picks.length === 0) throw new ExecutorError("The render unit has no approved picks.");
    const reelDir = path.join(unitDir, "reel");
    fs.mkdirSync(reelDir, { recursive: true });
    const intermediates: string[] = [];
    for (let index = 0; index < picks.length; index += 1) {
      if (signal.aborted) throw new ExecutorError("The unit was aborted.");
      const pick = picks[index]!;
      const out = path.join(reelDir, `intermediate-${index}.mp4`);
      const result = await this.measureGpu(metering, () => this.media.run("ffmpeg", intermediateArgs(source, pick.startSec, pick.endSec, out), { signal }));
      if (!result.ok) throw new ExecutorError(result.message);
      if (result.code !== 0) throw new ExecutorError("A clip could not be cut for the reel.");
      intermediates.push(out);
    }
    const listPath = path.join(reelDir, "concat.txt");
    fs.writeFileSync(listPath, concatList(intermediates));
    const concatOut = path.join(reelDir, "concat.mp4");
    const assembled = await this.measureGpu(metering, () => concatReel(this.media, listPath, concatOut, signal));
    if (!assembled.ok) throw new ExecutorError(assembled.message);
    metering.bytesReturned = await this.upload(lease.resultUploadUrl, fs.readFileSync(concatOut), "video/mp4");
  }

  private baseMetering(lease: WorkUnitLease): UnitMetering {
    return {
      jobId: lease.jobId,
      accountId: lease.accountId,
      tenantId: lease.tenantId,
      sourceKey: lease.sourceKey,
      freshOrKept: lease.freshOrKept,
      stage: lease.stage,
      attempt: lease.attempt,
      workerId: this.workerId,
      workerClass: this.workerClass,
      wallSeconds: 0,
      gpuSeconds: 0,
      mediaSeconds: lease.mediaSeconds ?? 0,
      whisperModel: this.toolchain.whisperModel,
      toolchainHash: this.toolchain.toolchainHash,
      bytesStaged: 0,
      bytesReturned: 0,
      outcome: "completed",
    };
  }

  /** Time one accelerator call through the injected clock and add it to `gpuSeconds`. */
  private async measureGpu<T>(metering: UnitMetering, work: () => Promise<T>): Promise<T> {
    const startedAt = this.now();
    try {
      return await work();
    } finally {
      metering.gpuSeconds += secondsBetween(startedAt, this.now());
    }
  }

  private async download(url: string, dest: string, signal: AbortSignal): Promise<number> {
    const response = await this.fetchImpl(url, { signal });
    if (!response.ok) throw new ExecutorError(`The media download failed (status ${response.status}).`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
    return bytes.byteLength;
  }

  private async upload(url: string, bytes: Uint8Array, contentType: string): Promise<number> {
    const response = await this.fetchImpl(url, {
      method: "PUT",
      headers: { "content-type": contentType },
      body: bytes as unknown as BodyInit,
    });
    if (!response.ok) throw new ExecutorError(`The result upload failed (status ${response.status}).`);
    return bytes.byteLength;
  }

  /**
   * Heartbeat at ⅓ of the lease window. A dead answer (or a lease-lost refusal)
   * calls `onLost`; a transient transport error is logged and the unit keeps
   * going until the lease's real expiry shows up.
   */
  private armHeartbeat(lease: WorkUnitLease, onLost: () => void): () => void {
    const remaining = Math.max(1, lease.leaseExpiresAt - this.now());
    const intervalMs = Math.max(1, Math.floor(remaining / 3));
    let stopped = false;
    let inFlight = false;
    const timer = setInterval(() => {
      if (stopped || inFlight) return;
      inFlight = true;
      void this.jobService.heartbeat(lease.unitId)
        .then((answer) => {
          if (!answer.leaseAlive && !stopped) {
            stopped = true;
            clearInterval(timer);
            onLost();
          }
        })
        .catch((err: unknown) => {
          if (stopped) return;
          if (isLeaseLostError(err)) {
            stopped = true;
            clearInterval(timer);
            onLost();
            return;
          }
          this.log(`worker heartbeat failed for ${lease.unitId}: ${messageOf(err)}`);
        })
        .finally(() => {
          inFlight = false;
        });
    }, intervalMs);
    timer.unref?.();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  private pause(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      timer = setTimeout(finish, Math.max(1, this.pollIntervalMs));
      timer.unref?.();
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}

function secondsBetween(startedAt: number, endedAt: number): number {
  return Math.max(0, (endedAt - startedAt) / 1000);
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A filesystem-safe per-unit scratch directory name. */
function scratchName(unitId: string): string {
  const safe = unitId.replace(/[^A-Za-z0-9._-]/g, "_");
  return safe || "unit";
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}
