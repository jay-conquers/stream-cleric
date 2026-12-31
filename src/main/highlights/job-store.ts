/**
 * Run-manifest storage for the highlights pipeline. One directory per run
 * under `<config>/highlights/runs/<runId>/`, with `job.json` written through
 * the durable-write pattern so a crash mid-write never corrupts the manifest.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { enqueueDurableTransform, enqueueDurableWrite, flushDurableWrites } from "../../shared/durable-write";
import { HIGHLIGHT_HEARTBEAT_STALE_MS, HIGHLIGHT_STEPS, type CleanupDeleted, type CleanupEvent, type CleanupSkipped, type HighlightsRunView, type HighlightStepId, type HostedReport, type HostedReportSource, type JobManifest, type JobSource, type RunReport, type RunSource, type StepRecord } from "../../shared/highlights";
import { parsePick, type HighlightPick } from "../../shared/highlights-selection";
import { runIndexRow, type FinishedManifest, type HighlightsRunIndex } from "./run-index";
import { primarySourceOf, runSourceLabel, sourceNamesOf, sourcePathOf } from "./source";
import { sourceArtifactDir } from "./source-artifacts";

/** How often the runner touches the manifest heartbeat during a long step. */
export const HEARTBEAT_MS = 5_000;
/** A heartbeat older than this marks a run as interrupted by the watchdog. */
export const HEARTBEAT_STALE_MS = HIGHLIGHT_HEARTBEAT_STALE_MS;

/** The Highlights folder. The run index lives here, beside the `runs` folder it describes. */
export function highlightsRoot(configDir: string): string {
  return path.join(configDir, "highlights");
}

export function runsRoot(configDir: string): string {
  return path.join(highlightsRoot(configDir), "runs");
}

export function runDir(root: string, runId: string): string {
  return path.join(root, runId);
}

export function manifestPath(root: string, runId: string): string {
  return path.join(runDir(root, runId), "job.json");
}

export function emptySteps(): Record<HighlightStepId, StepRecord> {
  const steps = {} as Record<HighlightStepId, StepRecord>;
  for (const step of HIGHLIGHT_STEPS) steps[step] = { status: "pending" };
  return steps;
}

/** The clips step's record for a file run: closed out during prep, never run. */
export const CLIPS_CLOSED_DETAIL = "Skipped: the source is a recording, not a Twitch VOD.";

/** Close the clips step for a run with no twitch-vod source, leaving a clip-run's step alone. */
export function closeClipsForSources(sources: RunSource[], steps: Record<HighlightStepId, StepRecord>): Record<HighlightStepId, StepRecord> {
  if (sources.some((runSource) => runSource.source.kind === "twitch-vod")) return steps;
  return { ...steps, clips: { status: "done", detail: CLIPS_CLOSED_DETAIL } };
}

export function parseManifest(text: string): JobManifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const row = parsed as Record<string, unknown>;
  if (row.version !== 1 && row.version !== 2 && row.version !== 3) return null;
  if (typeof row.runId !== "string" || !row.runId) return null;
  // A v3 manifest carries the keyed `sources`. A v2 manifest carried the
  // discriminated `source`; a v1 manifest (what older writers produced)
  // upconverts in memory to a file source. Nothing ever writes v1/v2 again,
  // so the durable save path only ever emits v3.
  let sources: RunSource[];
  if (row.version === 3) {
    const parsedSources = parseSources(row.sources);
    if (!parsedSources) return null;
    sources = parsedSources;
  } else if (row.version === 2) {
    const parsedSource = parseSource(row.source);
    if (!parsedSource) return null;
    sources = [{ key: "s1", source: parsedSource }];
  } else {
    if (typeof row.sourcePath !== "string") return null;
    if (typeof row.sourceStartMs !== "number" || !Number.isFinite(row.sourceStartMs)) return null;
    sources = [{ key: "s1", source: { kind: "file", path: row.sourcePath, startMs: row.sourceStartMs } }];
  }
  if (typeof row.createdAt !== "number" || typeof row.updatedAt !== "number") return null;
  if (typeof row.step !== "string" || !(HIGHLIGHT_STEPS as readonly string[]).includes(row.step)) return null;
  if (typeof row.heartbeat !== "number") return null;
  // A v1/v2 record predates the clips step, so its absence there is a known
  // shape, not corruption. A v3 record must carry every step (#855).
  const steps = parseSteps(row.steps, row.version < 3 ? LEGACY_STEPS_ADDED_LATER : undefined);
  if (!steps) return null;
  let report: RunReport | undefined;
  if (row.report !== undefined) {
    const parsed = parseReport(row.report);
    if (!parsed) return null;
    report = parsed;
  }
  let cleanup: CleanupEvent[] | undefined;
  if (row.cleanup !== undefined) {
    const parsed = parseCleanup(row.cleanup);
    if (!parsed) return null;
    cleanup = parsed;
  }
  let noTranscriptSources: string[] | undefined;
  if (row.noTranscriptSources !== undefined) {
    if (!Array.isArray(row.noTranscriptSources)) return null;
    const keys: string[] = [];
    for (const item of row.noTranscriptSources) {
      if (typeof item !== "string") return null;
      keys.push(item);
    }
    noTranscriptSources = keys;
  }
  let assembledPicks: HighlightPick[] | undefined;
  if (row.assembledPicks !== undefined) {
    if (!Array.isArray(row.assembledPicks)) return null;
    const picks: HighlightPick[] = [];
    for (const item of row.assembledPicks) {
      const pick = parsePick(item);
      if (!pick) return null;
      picks.push(pick);
    }
    assembledPicks = picks;
  }
  const contentStart = parseContentStart(row.contentStart);
  return {
    version: 3,
    runId: row.runId,
    sources,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    step: row.step as HighlightStepId,
    steps,
    heartbeat: row.heartbeat,
    ...(row.noTranscript === true ? { noTranscript: true } : {}),
    ...(noTranscriptSources ? { noTranscriptSources } : {}),
    ...(row.scriptFallback === true ? { scriptFallback: true as const } : {}),
    ...(row.assembledFromPool === true ? { assembledFromPool: true as const } : {}),
    ...(assembledPicks ? { assembledPicks } : {}),
    ...(contentStart ? { contentStart } : {}),
    report,
    ...(cleanup ? { cleanup } : {}),
  };
}

/** The #934 boundary record, or null when absent/malformed (an old manifest is valid without it). */
function parseContentStart(value: unknown): JobManifest["contentStart"] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.source !== "observed" && row.source !== "configured" && row.source !== "none") return null;
  if (typeof row.startSec !== "number" || !Number.isFinite(row.startSec) || row.startSec < 0) return null;
  return { source: row.source, startSec: row.startSec };
}

/**
 * A v3 manifest's keyed sources, with the parser's usual strictness. Every
 * member must be an object with a `key` and a `source` that passes
 * `parseSource`; keys must be exactly `s1`, `s2`, … in order (#856), the
 * invariant every producer writes and every consumer assumes. A bad v3
 * manifest reads as absent/corrupt, never as a half-run.
 */
function parseSources(value: unknown): RunSource[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const sources: RunSource[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    if (row.key !== `s${index + 1}`) return null;
    const source = parseSource(row.source);
    if (!source) return null;
    sources.push({ key: row.key, source });
  }
  return sources;
}

/** A v2 manifest's discriminated source, with the parser's usual strictness. */
function parseSource(value: unknown): JobSource | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.kind === "file") {
    if (typeof row.path !== "string") return null;
    if (typeof row.startMs !== "number" || !Number.isFinite(row.startMs)) return null;
    return { kind: "file", path: row.path, startMs: row.startMs };
  }
  if (row.kind === "twitch-vod") {
    if (typeof row.vodId !== "string" || !row.vodId) return null;
    if (typeof row.broadcasterId !== "string" || !row.broadcasterId) return null;
    if (typeof row.sessionStartedAtMs !== "number" || !Number.isFinite(row.sessionStartedAtMs)) return null;
    if (typeof row.vodCreatedAtMs !== "number" || !Number.isFinite(row.vodCreatedAtMs)) return null;
    if (typeof row.vodDurationSec !== "number" || !Number.isFinite(row.vodDurationSec)) return null;
    let mutedSegments: { offsetSec: number; durationSec: number }[] | null = null;
    if (row.mutedSegments !== undefined && row.mutedSegments !== null) {
      if (!Array.isArray(row.mutedSegments)) return null;
      const segments: { offsetSec: number; durationSec: number }[] = [];
      for (const segment of row.mutedSegments) {
        if (!segment || typeof segment !== "object" || Array.isArray(segment)) return null;
        const seg = segment as Record<string, unknown>;
        if (typeof seg.offsetSec !== "number" || !Number.isFinite(seg.offsetSec)) return null;
        if (typeof seg.durationSec !== "number" || !Number.isFinite(seg.durationSec)) return null;
        segments.push({ offsetSec: seg.offsetSec, durationSec: seg.durationSec });
      }
      mutedSegments = segments;
    }
    return {
      kind: "twitch-vod",
      vodId: row.vodId,
      broadcasterId: row.broadcasterId,
      sessionStartedAtMs: row.sessionStartedAtMs,
      vodCreatedAtMs: row.vodCreatedAtMs,
      vodDurationSec: row.vodDurationSec,
      mutedSegments,
      ...(typeof row.title === "string" && row.title ? { title: row.title } : {}),
    };
  }
  return null;
}

function parseCleanup(value: unknown): CleanupEvent[] | null {
  if (!Array.isArray(value)) return null;
  const events: CleanupEvent[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    if (typeof row.at !== "number" || !Number.isFinite(row.at)) return null;
    if (!Array.isArray(row.deleted) || !Array.isArray(row.skipped)) return null;
    const deleted: CleanupDeleted[] = [];
    for (const d of row.deleted) {
      if (!d || typeof d !== "object" || Array.isArray(d)) return null;
      const dr = d as Record<string, unknown>;
      if (typeof dr.path !== "string") return null;
      if (typeof dr.sizeBytes !== "number" || !Number.isFinite(dr.sizeBytes)) return null;
      if (dr.rule !== "intermediates" && dr.rule !== "source") return null;
      deleted.push({ path: dr.path, sizeBytes: dr.sizeBytes, rule: dr.rule });
    }
    const skipped: CleanupSkipped[] = [];
    for (const s of row.skipped) {
      if (!s || typeof s !== "object" || Array.isArray(s)) return null;
      const sr = s as Record<string, unknown>;
      if (typeof sr.path !== "string") return null;
      if (typeof sr.reason !== "string") return null;
      skipped.push({ path: sr.path, reason: sr.reason });
    }
    events.push({ at: row.at, deleted, skipped });
  }
  return events;
}

/** Steps a v1/v2 writer predates; an absent record for these is a known legacy shape (#855). */
const LEGACY_STEPS_ADDED_LATER = new Set<HighlightStepId>(["clips"]);

/**
 * Parse the persisted step records. Every step in `HIGHLIGHT_STEPS` must be
 * present in a current record: an absent step is a truncated manifest, so the
 * whole record is malformed (#855) rather than presenting the run as freshly
 * started. `allowMissing` names the steps a legacy writer predates.
 */
function parseSteps(value: unknown, allowMissing?: ReadonlySet<HighlightStepId>): Record<HighlightStepId, StepRecord> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const steps = {} as Record<HighlightStepId, StepRecord>;
  for (const step of HIGHLIGHT_STEPS) {
    const record = row[step];
    if (record === undefined) {
      if (!allowMissing?.has(step)) return null;
      steps[step] = { status: "pending" };
      continue;
    }
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    const r = record as Record<string, unknown>;
    const status = r.status;
    if (status !== "pending" && status !== "running" && status !== "done" && status !== "failed") return null;
    const stepRecord: StepRecord = { status };
    if (typeof r.startedAt === "number") stepRecord.startedAt = r.startedAt;
    if (typeof r.endedAt === "number") stepRecord.endedAt = r.endedAt;
    if (typeof r.detail === "string") stepRecord.detail = r.detail;
    steps[step] = stepRecord;
  }
  return steps;
}

function parseReport(value: unknown): RunReport | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const status = row.status;
  if (status !== "success" && status !== "partial" && status !== "failed" && status !== "cancelled" && status !== "interrupted") return null;
  if (typeof row.summary !== "string") return null;
  if (typeof row.finishedAt !== "number") return null;
  const report: RunReport = {
    status,
    summary: row.summary,
    artifacts: row.artifacts && typeof row.artifacts === "object" ? (row.artifacts as Record<string, string>) : {},
    finishedAt: row.finishedAt,
  };
  if (typeof row.failedStep === "string") report.failedStep = row.failedStep as HighlightStepId;
  if (typeof row.reason === "string") report.reason = row.reason;
  if (typeof row.lastHeartbeat === "number") report.lastHeartbeat = row.lastHeartbeat;
  const hosted = hostedReportFrom(row.hosted);
  if (hosted) report.hosted = hosted;
  return report;
}

/** Parse the additive hosted report; a malformed block is omitted, never fatal. */
function hostedReportFrom(value: unknown): HostedReport | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.jobId !== "string" || !Array.isArray(row.sources)) return null;
  const sources: HostedReportSource[] = row.sources.flatMap((source) => {
    if (!source || typeof source !== "object" || Array.isArray(source)) return [];
    const item = source as Record<string, unknown>;
    if (typeof item.sourceKey !== "string" || typeof item.name !== "string" || typeof item.outcome !== "string") return [];
    return [{
      sourceKey: item.sourceKey,
      name: item.name,
      outcome: item.outcome,
      countsCharged: numberRecord(item.countsCharged),
      inReel: item.inReel === true,
    }];
  });
  const gaps = Array.isArray(row.gaps)
    ? row.gaps.flatMap((gap) => {
        if (!gap || typeof gap !== "object" || Array.isArray(gap)) return [];
        const item = gap as Record<string, unknown>;
        if (typeof item.sourceKey !== "string" || typeof item.name !== "string" || typeof item.reason !== "string") return [];
        return [{ sourceKey: item.sourceKey, name: item.name, reason: item.reason }];
      })
    : [];
  return {
    jobId: row.jobId,
    sources,
    gaps,
    releasedCounts: typeof row.releasedCounts === "number" ? row.releasedCounts : 0,
    countsCharged: typeof row.countsCharged === "number" ? row.countsCharged : 0,
    materialExpiresAt: typeof row.materialExpiresAt === "string" ? row.materialExpiresAt : null,
    groupedBySource: row.groupedBySource === true,
  };
}

function numberRecord(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const counts: Record<string, number> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "number" && Number.isFinite(item)) counts[key] = item;
  }
  return Object.keys(counts).length > 0 ? counts : null;
}

export function viewFromManifest(manifest: JobManifest): HighlightsRunView {
  const detail = manifest.steps[manifest.step]?.detail;
  const primary = primarySourceOf(manifest);
  return {
    runId: manifest.runId,
    sourcePath: sourcePathOf(primary),
    sourceName: runSourceLabel(manifest),
    sourceNames: sourceNamesOf(manifest),
    sourceCount: manifest.sources.length,
    sourceKind: primary.kind,
    createdAt: manifest.createdAt,
    step: manifest.step,
    status: manifest.report?.status ?? "running",
    heartbeat: manifest.heartbeat,
    ...(detail ? { stepDetail: detail } : {}),
    ...(manifest.noTranscript ? { noTranscript: true } : {}),
    ...(manifest.scriptFallback === true ? { scriptFallback: true } : {}),
    report: manifest.report,
    ...(manifest.cleanup ? { cleanup: manifest.cleanup } : {}),
  };
}

export interface HighlightsJobStoreOptions {
  root: string;
  now?: () => number;
  log?: (message: string) => void;
  /** The run index (#485). A run this store marks `interrupted` is put in it. */
  index?: HighlightsRunIndex;
}

/** The shape `listRuns()` answers with: the readable runs and the ids it had to skip. */
export interface HighlightsRunListing {
  runs: HighlightsRunView[];
  skipped: string[];
}

/**
 * The job-store seam the desktop runner, service, and auto-delete sweep hold.
 * The filesystem store implements it with the defaults; the object-backed store
 * (Wave 4.1) answers `read`/`listRuns` with promises because both need network
 * I/O, so it implements the same seam with the two result slots widened. The
 * runner, service, and sweep keep the synchronous defaults, which is exactly
 * the filesystem behavior they already had.
 */
export interface HighlightsJobStoreSeam<
  ReadResult = JobManifest | null,
  ListResult = HighlightsRunListing,
> {
  createRun(source: JobSource): Promise<JobManifest>;
  createRunFromSources(sources: JobSource[]): Promise<JobManifest>;
  write(manifest: JobManifest): Promise<void>;
  read(runId: string): ReadResult;
  listRuns(): ListResult;
  discardRun(runId: string): Promise<void>;
  reconcileInterruptedRuns(options?: { force?: boolean; skip?: (runId: string) => boolean }): Promise<number>;
  dirOf(runId: string): string;
  isTombstoned(runId: string): boolean;
  tombstone(runId: string): void;
}

/** The object-backed store's version of the seam: network reads answer with promises. */
export type AsyncHighlightsJobStoreSeam = HighlightsJobStoreSeam<Promise<JobManifest | null>, Promise<HighlightsRunListing>>;

/** Tombstones older than this are dropped on load (hygiene only; ids are UUIDs). */
const TOMBSTONE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** The discarded-run tombstone file, beside the runs folder. */
const TOMBSTONE_FILE = "discarded-runs.json";

export class HighlightsJobStore implements HighlightsJobStoreSeam {
  private readonly root: string;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly index: HighlightsRunIndex | null;
  /** Discarded run ids → when they were discarded, so a late write or read no-ops. */
  private readonly tombstones = new Map<string, number>();
  private readonly tombstoneFile: string;

  constructor(options: HighlightsJobStoreOptions) {
    this.root = options.root;
    this.now = options.now ?? (() => Date.now());
    this.log = options.log ?? (() => undefined);
    this.index = options.index ?? null;
    this.tombstoneFile = path.join(path.dirname(this.root), TOMBSTONE_FILE);
    for (const [runId, at] of readTombstones(this.tombstoneFile)) {
      if (this.now() - at <= TOMBSTONE_MAX_AGE_MS) this.tombstones.set(runId, at);
    }
  }

  createRun(source: JobSource): Promise<JobManifest> {
    return this.createRunFromSources([source]);
  }

  /**
   * Create a run with an explicit ordered source list (#753 MS-6). Keys are
   * `s1`, `s2`, … in the order given; the first source is the primary. An empty
   * list refuses rather than writing a source-less manifest.
   */
  createRunFromSources(sources: JobSource[]): Promise<JobManifest> {
    if (sources.length === 0) return Promise.reject(new Error("Choose at least one stream to compile."));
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
    return this.write(manifest).then(() => manifest);
  }

  write(manifest: JobManifest): Promise<void> {
    // A discarded run never writes again: the tombstone lands before the
    // directory is removed, so a late in-flight step's write is a no-op.
    if (this.tombstones.has(manifest.runId)) return Promise.resolve();
    const next = { ...manifest, updatedAt: this.now() };
    // A discard can remove this run's directory between the write's rename and
    // its final chmod. A vanished run directory means the owner deleted the
    // run, so that ENOENT is benign; an ENOENT with the directory still present
    // is a real failure and still rejects.
    return enqueueDurableWrite(manifestPath(this.root, next.runId), Buffer.from(JSON.stringify(next)), { missingDirectoryIsBenign: true }).then(() => {
      // A terminal run keeps its transcript and shortlist, never the decoded
      // prep WAV. The scan step re-derives it from the source if retried.
      if (next.report) this.reclaimPrepWav(next.runId, next.sources);
    });
  }

  /** Whether this run id has been discarded (tombstoned). The clips path consults this to stop writing a discarded run back into existence. */
  isTombstoned(runId: string): boolean {
    return this.tombstones.has(runId);
  }

  /** Record a run as discarded. The write lands synchronously, before the directory delete. */
  tombstone(runId: string): void {
    this.tombstones.set(runId, this.now());
    const entries = [...this.tombstones.entries()].map(([id, at]) => ({ runId: id, at }));
    try {
      fs.mkdirSync(path.dirname(this.tombstoneFile), { recursive: true });
      fs.writeFileSync(this.tombstoneFile, JSON.stringify({ entries }));
    } catch {
      // The in-memory tombstone still guards the write/read path even if the
      // file could not be written; a later discard rewrites the file.
    }
  }

  /**
   * Remove a run's directory, manifest, and every artifact it holds. The
   * tombstone lands first so a late write for the id no-ops, then the durable
   * lane is flushed so no write is mid-rename when the directory is removed.
   *
   * A failed flush must not strand the tombstoned directory (#823): the removal
   * is attempted anyway, and a flush failure is surfaced to the caller rather
   * than swallowed. The directory is already tombstoned, so even a removal that
   * also fails can never let a late write resurrect the run.
   */
  async discardRun(runId: string): Promise<void> {
    this.tombstone(runId);
    let flushError: unknown;
    try {
      await flushDurableWrites();
    } catch (error) {
      flushError = error;
      this.log(`could not finish saving before removing highlights run ${runId}`);
    }
    try {
      fs.rmSync(runDir(this.root, runId), { recursive: true, force: true });
    } catch (error) {
      if (!flushError) throw error;
      this.log(`could not remove the discarded highlights run ${runId}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (flushError) throw flushError instanceof Error ? flushError : new Error("Could not finish saving before the run was removed.");
  }

  /**
   * Write `finished` to a run's manifest ONLY when the current on-disk manifest
   * still matches the `snapshot`'s in-flight state (#789). The predicate runs
   * inside the durable transform, re-reading the lane-current manifest, so a
   * run that completed between the snapshot and the write-back is never
   * clobbered back to interrupted/failed. Returns true when the write landed.
   */
  private writeIfUnchanged(snapshot: JobManifest, finished: JobManifest): Promise<boolean> {
    const runId = snapshot.runId;
    let landed = false;
    return enqueueDurableTransform(
      manifestPath(this.root, runId),
      (current) => {
        const currentManifest = current ? parseManifest(current.toString("utf8")) : null;
        // A gone manifest means the run was removed; nothing to mark.
        if (!currentManifest || !sameInFlightState(currentManifest, snapshot)) return null;
        landed = true;
        return Buffer.from(JSON.stringify({ ...finished, updatedAt: this.now() }));
      },
      { missingDirectoryIsBenign: true },
    ).then(() => {
      if (landed && finished.report) this.reclaimPrepWav(runId, finished.sources);
      return landed;
    });
  }

  private reclaimPrepWav(runId: string, sources: RunSource[]): void {
    const dir = runDir(this.root, runId);
    for (const runSource of sources) {
      try {
        fs.rmSync(path.join(sourceArtifactDir(dir, sources, runSource.key), "audio.wav"), { force: true });
      } catch {
        this.log(`could not reclaim the prep audio for highlights run ${runId}`);
      }
    }
  }

  read(runId: string): JobManifest | null {
    if (this.tombstones.has(runId)) return null;
    try {
      const text = fs.readFileSync(manifestPath(this.root, runId), "utf8");
      return parseManifest(text);
    } catch {
      return null;
    }
  }

  /** The run's own directory, where artifacts land. */
  dirOf(runId: string): string {
    return runDir(this.root, runId);
  }

  /** List every run. A corrupted manifest is skipped and recorded, never thrown. */
  listRuns(): HighlightsRunListing {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.root);
    } catch {
      return { runs: [], skipped: [] };
    }
    const runs: HighlightsRunView[] = [];
    const skipped: string[] = [];
    for (const name of names) {
      const manifest = this.read(name);
      if (!manifest) {
        skipped.push(name);
        this.log(`skipped an unreadable highlights run manifest (${name})`);
        continue;
      }
      runs.push(viewFromManifest(manifest));
    }
    runs.sort((a, b) => b.createdAt - a.createdAt);
    return { runs, skipped };
  }

  /**
   * Mark non-terminal manifests as `interrupted`. By default only a manifest
   * whose heartbeat is older than `HEARTBEAT_STALE_MS` is reconciled, which is
   * the staleness check a live-process watchdog needs. The app-start path
   * passes `force: true`: at registration no run can be live (the process is
   * fresh), so every non-terminal manifest is interrupted regardless of how
   * recent its heartbeat was.
   */
  async reconcileInterruptedRuns(options: { force?: boolean; skip?: (runId: string) => boolean } = {}): Promise<number> {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.root);
    } catch {
      return 0;
    }
    const now = this.now();
    let reconciled = 0;
    for (const name of names) {
      const manifest = this.read(name);
      if (!manifest) continue;
      if (options.skip?.(name)) continue;
      if (!options.force && now - manifest.heartbeat <= HEARTBEAT_STALE_MS) continue;
      if (manifest.report) {
        // An `interrupted` report is one this method just wrote, and it keeps
        // the in-flight step `running` on purpose so a retry can recognise it.
        // Only a run that ended on its own can hold a post-analysis step.
        if (manifest.report.status === "interrupted") continue;
        // Review and render run after the report exists, so a crash mid-step
        // leaves their record `running` under a finished run. Settle each one
        // the way the runner records a failure. The report is untouched: the
        // run ended when it ended, and review.json is authoritative for the
        // retry. Only a step still marked `running` needs repair, and only the
        // manifest changes (the index row carries no step state).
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
      const finished: FinishedManifest = { ...manifest, report, steps: closeClipsForSources(manifest.sources, manifest.steps) };
      // The marking re-verifies at write time (#789): only a manifest still in
      // the snapshot's in-flight state is written, so a run that completed while
      // the runner was still going is never clobbered. The index row goes out
      // only when the marking actually landed, so a completed run keeps its own
      // row and never gains a stale "interrupted" one.
      if (await this.writeIfUnchanged(manifest, finished)) {
        if (this.index) await this.index.record(runIndexRow(finished));
        reconciled += 1;
      }
    }
    return reconciled;
  }
}

/**
 * Whether the current manifest is still the in-flight state a reconcile
 * snapshot saw (#789): the same heartbeat and the same report status. A run
 * that completed between the snapshot and the write-back has a newer heartbeat
 * or a report where the snapshot had none, so the predicate fails and the
 * marking no-ops instead of clobbering the completion.
 */
export function sameInFlightState(current: JobManifest, snapshot: JobManifest): boolean {
  if (current.heartbeat !== snapshot.heartbeat) return false;
  if ((current.report?.status ?? null) !== (snapshot.report?.status ?? null)) return false;
  return true;
}

/** Read the discarded-run tombstones: `{ runId, at }` entries, absent/corrupt reads empty. */
function readTombstones(file: string): Array<[string, number]> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { entries?: unknown };
    if (!Array.isArray(parsed.entries)) return [];
    const out: Array<[string, number]> = [];
    for (const item of parsed.entries) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      if (typeof row.runId !== "string" || !row.runId) continue;
      if (typeof row.at !== "number" || !Number.isFinite(row.at)) continue;
      out.push([row.runId, row.at]);
    }
    return out;
  } catch {
    return [];
  }
}
