/**
 * The object-backed highlights job store (Phase 4, Wave 4.1).
 *
 * It implements the same seam as the filesystem store (`HighlightsJobStoreSeam`,
 * narrowed to the async read surface) so the hosted worker can persist run
 * manifests under a per-tenant prefix:
 *
 *   <prefix>/jobs/<runId>/job.json
 *   <prefix>/discarded-runs.json
 *
 * IMPORTANT: this store persists manifests and tombstones only. It never moves
 * media bytes. `dirOf(runId)` is local scratch on the worker, where the
 * pipeline's artifacts (probe, transcript, scan, candidates, previews, prep
 * WAV) live while the run executes. Media moves by presigned URLs at the
 * worker layer (Wave 4.2), not through this store; nothing here should be
 * mistaken for a media path.
 *
 * The desktop run index (`highlights-index.json`) is desktop surface. The
 * object store takes no index: the worker composition does not use it.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { HIGHLIGHT_STEPS, type HighlightsRunView, type JobManifest, type JobSource, type RunReport, type RunSource } from "../../shared/highlights";
import {
  HEARTBEAT_STALE_MS,
  closeClipsForSources,
  emptySteps,
  parseManifest,
  sameInFlightState,
  viewFromManifest,
  type AsyncHighlightsJobStoreSeam,
  type HighlightsRunListing,
} from "./job-store";
import type { ObjectStoreClient } from "./object-store";
import { sourceArtifactDir } from "./source-artifacts";

/** Tombstones older than this are dropped on load (hygiene only; ids are UUIDs). */
const TOMBSTONE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** The discarded-run tombstone object, beside the jobs folder. */
const TOMBSTONE_FILE = "discarded-runs.json";
/** The key segment that holds every run's objects. */
const JOBS_SEGMENT = "jobs";

export interface ObjectHighlightsJobStoreOptions {
  /** The object-store seam (in-memory for tests, S3-compatible in production). */
  client: ObjectStoreClient;
  /** The tenant prefix, e.g. `tenants/<tenant-id>`. A trailing slash is ignored. */
  prefix: string;
  /** Local scratch root for a run's artifacts. Media never goes to the object store. */
  scratchRoot: string;
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * The hosted store. `read`/`listRuns` answer promises because both need network
 * I/O; every other method matches the filesystem store's contract.
 */
export class ObjectHighlightsJobStore implements AsyncHighlightsJobStoreSeam {
  private readonly client: ObjectStoreClient;
  private readonly prefix: string;
  private readonly scratchRoot: string;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  /** Discarded run ids → when they were discarded. Loaded lazily, then cached. */
  private tombstones = new Map<string, number>();
  private tombstonesLoaded = false;
  private loadPromise: Promise<void> | null = null;
  /** Tombstone persists are serialized so the last one to run carries every entry. */
  private tombstoneWrite: Promise<void> = Promise.resolve();

  constructor(options: ObjectHighlightsJobStoreOptions) {
    this.client = options.client;
    this.prefix = options.prefix.replace(/\/+$/, "");
    this.scratchRoot = options.scratchRoot;
    this.now = options.now ?? (() => Date.now());
    this.log = options.log ?? (() => undefined);
    // Warm the cache without blocking construction; every I/O path still awaits
    // the load before trusting it.
    void this.ensureTombstones();
  }

  createRun(source: JobSource): Promise<JobManifest> {
    return this.createRunFromSources([source]);
  }

  /**
   * Create a run with an explicit ordered source list, exactly as the
   * filesystem store does (#753 MS-6): keys are `s1`, `s2`, … in order, and an
   * empty list refuses rather than writing a source-less manifest.
   */
  async createRunFromSources(sources: JobSource[]): Promise<JobManifest> {
    if (sources.length === 0) throw new Error("Choose at least one stream to compile.");
    const now = this.now();
    const manifest: JobManifest = {
      version: 3,
      runId: randomUUID(),
      sources: sources.map((source, index) => ({ key: `s${index + 1}`, source })),
      createdAt: now,
      updatedAt: now,
      step: "source",
      steps: emptySteps(),
      heartbeat: now,
    };
    await this.write(manifest);
    return manifest;
  }

  async write(manifest: JobManifest): Promise<void> {
    await this.ensureTombstones();
    // A discarded run never writes again: the tombstone is the guard, and it
    // lands in memory before the manifest object is deleted.
    if (this.tombstones.has(manifest.runId)) return;
    const next = { ...manifest, updatedAt: this.now() };
    // The same serialization the filesystem store writes.
    await this.client.putObject(this.manifestKey(next.runId), Buffer.from(JSON.stringify(next)));
    // A terminal run keeps its transcript and shortlist, never the decoded prep
    // WAV. The scan step re-derives it from the source if retried.
    if (next.report) this.reclaimPrepWav(next.runId, next.sources);
  }

  /** Whether this run id has been discarded. Reflected synchronously from the lazy cache. */
  isTombstoned(runId: string): boolean {
    return this.tombstones.has(runId);
  }

  /**
   * Record a run as discarded. Memory updates synchronously; the object write
   * is queued and fire-and-forget, with a failure logged (the filesystem store
   * is equally honest about a tombstone file it could not write). The in-memory
   * entry still guards write/read until the process ends.
   */
  tombstone(runId: string): void {
    this.tombstones.set(runId, this.now());
    this.tombstoneWrite = this.tombstoneWrite
      .then(() => this.persistTombstones())
      .catch((error: unknown) => {
        this.log(`could not save discarded highlights runs: ${messageOf(error)}`);
      });
  }

  /**
   * Remove a run's manifest object and every other object under its prefix,
   * then its local scratch directory. The tombstone lands first, so a late
   * write no-ops and the run never reads again. A delete failure surfaces to
   * the caller; the tombstone stands either way. Best-effort deletion of the
   * run's other objects is logged, not thrown.
   */
  async discardRun(runId: string): Promise<void> {
    this.tombstone(runId);
    try {
      await this.tombstoneWrite;
    } catch (error) {
      this.log(`could not save the discarded highlights run ${runId}: ${messageOf(error)}`);
    }
    let firstError: unknown;
    try {
      await this.client.deleteObject(this.manifestKey(runId));
    } catch (error) {
      firstError = error;
    }
    try {
      const keys = await this.client.listObjects(this.runPrefix(runId));
      for (const key of keys) {
        try {
          await this.client.deleteObject(key);
        } catch (error) {
          this.log(`could not remove an object for the discarded highlights run ${runId}: ${messageOf(error)}`);
        }
      }
    } catch (error) {
      this.log(`could not list the objects of the discarded highlights run ${runId}: ${messageOf(error)}`);
    }
    try {
      fs.rmSync(this.dirOf(runId), { recursive: true, force: true });
    } catch (error) {
      if (!firstError) firstError = error;
      else this.log(`could not remove the discarded highlights run ${runId}: ${messageOf(error)}`);
    }
    if (firstError) throw firstError instanceof Error ? firstError : new Error("Could not remove the discarded highlights run.");
  }

  /** A tombstoned run reads null; a missing or corrupt manifest also reads null, never throws. */
  async read(runId: string): Promise<JobManifest | null> {
    await this.ensureTombstones();
    if (this.tombstones.has(runId)) return null;
    try {
      const body = await this.client.getObject(this.manifestKey(runId));
      if (!body) return null;
      return parseManifest(body.toString("utf8"));
    } catch (error) {
      this.log(`could not read highlights run ${runId}: ${messageOf(error)}`);
      return null;
    }
  }

  /** The local scratch directory where a run's artifacts land. Never an object-store key. */
  dirOf(runId: string): string {
    return path.join(this.scratchRoot, runId);
  }

  /** List every run, newest first. A corrupt manifest object is skipped and named. */
  async listRuns(): Promise<HighlightsRunListing> {
    await this.ensureTombstones();
    let keys: string[];
    try {
      keys = await this.client.listObjects(this.jobsPrefix());
    } catch (error) {
      this.log(`could not list highlights runs: ${messageOf(error)}`);
      return { runs: [], skipped: [] };
    }
    const runs: HighlightsRunView[] = [];
    const skipped: string[] = [];
    for (const runId of this.runIdsFromKeys(keys)) {
      // A discarded run's manifest is normally deleted; a leftover is not a
      // corrupt run, so it is ignored rather than reported as skipped.
      if (this.tombstones.has(runId)) continue;
      const manifest = await this.read(runId);
      if (!manifest) {
        // A discard that landed while this listing was reading is not a
        // corrupt run, so it is ignored rather than reported as skipped.
        if (this.tombstones.has(runId)) continue;
        skipped.push(runId);
        this.log(`skipped an unreadable highlights run manifest (${runId})`);
        continue;
      }
      runs.push(viewFromManifest(manifest));
    }
    runs.sort((a, b) => b.createdAt - a.createdAt);
    return { runs, skipped };
  }

  /**
   * Mark non-terminal manifests as `interrupted`, by the same rules as the
   * filesystem store: stale heartbeat unless `force`, identical report shapes,
   * running-step settlement for a reported run, and a write-if-unchanged
   * predicate re-checked against a fresh read inside the write path.
   *
   * The object store offers no conditional put, so the predicate is a
   * read-then-put: a completion that lands between that read and the put is
   * still safe because this only runs at app start / worker boot, when no run
   * of this process can be live. The predicate still stops the ordinary race
   * (a completion that lands before the fresh read).
   */
  async reconcileInterruptedRuns(options: { force?: boolean } = {}): Promise<number> {
    await this.ensureTombstones();
    let keys: string[];
    try {
      keys = await this.client.listObjects(this.jobsPrefix());
    } catch (error) {
      this.log(`could not list highlights runs to reconcile: ${messageOf(error)}`);
      return 0;
    }
    const now = this.now();
    let reconciled = 0;
    for (const runId of this.runIdsFromKeys(keys)) {
      if (this.tombstones.has(runId)) continue;
      const manifest = await this.read(runId);
      if (!manifest) continue;
      if (!options.force && now - manifest.heartbeat <= HEARTBEAT_STALE_MS) continue;
      if (manifest.report) {
        // An `interrupted` report is one this method just wrote, and it keeps
        // the in-flight step `running` so a retry can recognise it. Only a run
        // that ended on its own can hold a post-analysis step.
        if (manifest.report.status === "interrupted") continue;
        // Review and render run after the report exists, so a crash mid-step
        // leaves their record `running` under a finished run. Settle each one
        // the way the runner records a failure; the report is untouched.
        const running = HIGHLIGHT_STEPS.filter((step) => manifest.steps[step].status === "running");
        if (running.length === 0) continue;
        const steps = { ...manifest.steps };
        for (const step of running) {
          steps[step] = {
            ...steps[step],
            status: "failed",
            endedAt: now,
            detail: "The app stopped while this step was running.",
          };
        }
        if (await this.writeIfUnchanged(manifest, { ...manifest, steps })) reconciled += 1;
        continue;
      }
      const report: RunReport = {
        status: "interrupted",
        summary: "This run was interrupted before it finished.",
        artifacts: {},
        finishedAt: now,
        failedStep: manifest.step,
        reason: `The app stopped while the ${manifest.step} step was running.`,
        lastHeartbeat: manifest.heartbeat,
      };
      const finished: JobManifest = { ...manifest, report, steps: closeClipsForSources(manifest.sources, manifest.steps) };
      if (await this.writeIfUnchanged(manifest, finished)) reconciled += 1;
    }
    return reconciled;
  }

  /**
   * Write `finished` only when the manifest read back now is still the
   * snapshot's in-flight state (the same heartbeat and report status). A run
   * that completed before that fresh read is never clobbered back to
   * interrupted.
   */
  private async writeIfUnchanged(snapshot: JobManifest, finished: JobManifest): Promise<boolean> {
    const current = await this.read(snapshot.runId);
    if (!current || !sameInFlightState(current, snapshot)) return false;
    await this.client.putObject(this.manifestKey(snapshot.runId), Buffer.from(JSON.stringify({ ...finished, updatedAt: this.now() })));
    if (finished.report) this.reclaimPrepWav(snapshot.runId, finished.sources);
    return true;
  }

  private reclaimPrepWav(runId: string, sources: RunSource[]): void {
    const dir = this.dirOf(runId);
    for (const runSource of sources) {
      try {
        fs.rmSync(path.join(sourceArtifactDir(dir, sources, runSource.key), "audio.wav"), { force: true });
      } catch {
        this.log(`could not reclaim the prep audio for highlights run ${runId}`);
      }
    }
  }

  private jobsPrefix(): string {
    return `${this.prefix}/${JOBS_SEGMENT}/`;
  }

  private runPrefix(runId: string): string {
    return `${this.jobsPrefix()}${runId}/`;
  }

  private manifestKey(runId: string): string {
    return `${this.runPrefix(runId)}job.json`;
  }

  private tombstoneKey(): string {
    return `${this.prefix}/${TOMBSTONE_FILE}`;
  }

  /** The run ids whose manifest object sits directly under the jobs prefix. */
  private runIdsFromKeys(keys: string[]): string[] {
    const prefix = this.jobsPrefix();
    const ids = new Set<string>();
    for (const key of keys) {
      if (!key.startsWith(prefix)) continue;
      const match = /^([^/]+)\/job\.json$/.exec(key.slice(prefix.length));
      if (match) ids.add(match[1]);
    }
    return [...ids];
  }

  private ensureTombstones(): Promise<void> {
    if (this.tombstonesLoaded) return Promise.resolve();
    if (!this.loadPromise) {
      this.loadPromise = this.loadTombstones().finally(() => {
        this.loadPromise = null;
      });
    }
    return this.loadPromise;
  }

  private async loadTombstones(): Promise<void> {
    let entries: Array<[string, number]>;
    try {
      const body = await this.client.getObject(this.tombstoneKey());
      entries = body ? parseTombstones(body.toString("utf8")) : [];
    } catch (error) {
      // Leave the cache unloaded so the next I/O retries; local tombstones set
      // before the load still guard this process.
      this.log(`could not read discarded highlights runs: ${messageOf(error)}`);
      return;
    }
    const now = this.now();
    const merged = new Map(this.tombstones);
    for (const [runId, at] of entries) {
      if (now - at <= TOMBSTONE_MAX_AGE_MS) merged.set(runId, at);
    }
    for (const [runId, at] of merged) {
      if (now - at > TOMBSTONE_MAX_AGE_MS) merged.delete(runId);
    }
    this.tombstones = merged;
    this.tombstonesLoaded = true;
  }

  private persistTombstones(): Promise<void> {
    const entries = [...this.tombstones.entries()].map(([runId, at]) => ({ runId, at }));
    return this.client.putObject(this.tombstoneKey(), Buffer.from(JSON.stringify({ entries })));
  }
}

/** Read `{ entries: [{ runId, at }] }`, absent/corrupt reads empty. */
function parseTombstones(text: string): Array<[string, number]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const entries = (parsed as Record<string, unknown>).entries;
  if (!Array.isArray(entries)) return [];
  const out: Array<[string, number]> = [];
  for (const item of entries) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.runId !== "string" || !row.runId) continue;
    if (typeof row.at !== "number" || !Number.isFinite(row.at)) continue;
    out.push([row.runId, row.at]);
  }
  return out;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
