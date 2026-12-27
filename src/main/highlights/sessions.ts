/**
 * The session archive store and VOD matcher (#443 CP-2). Finished live
 * sessions land here as one signals file plus one index row, and are later
 * bound to an archived Twitch VOD by the service on each listing.
 *
 * The service is the only writer of the index: every read-modify-write of a
 * row happens inside `SessionStore`, which the `HighlightsService` owns.
 */

import fs from "node:fs";
import path from "node:path";
import { parseHighlightSignals, type HighlightSignals } from "../../shared/highlights-signals";
import { readJson, tightenFile, writePrivateJson } from "../../shared/private-file";
import { jsonObject } from "../../shared/record";
import type { ArchivedVideo } from "../twitch/helix";

/** Keep the newest this many sessions, oldest given up first. */
export const SESSION_RETENTION_COUNT = 50;
/** Sessions older than this are pruned (a row with a `runId` is never pruned). */
export const SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** The honest reason a zero-match binding reports. */
export const VOD_MISSING_REASON =
  "No VOD found — it may have expired, still be processing, or VOD storage is off for the channel";

/** One candidate in an ambiguous binding, for a later user pick. */
export interface VodCandidate {
  vodId: string;
  title: string;
  createdAtMs: number;
  durationSec: number;
}

/** The binding a row carries. Only `unbound` and `bound` persist; negatives are recomputed each listing. */
export type SessionBinding =
  | { kind: "unbound" }
  | { kind: "bound"; vodId: string; vodCreatedAtMs: number; vodDurationSec: number; mutedSegments: { offsetSec: number; durationSec: number }[] | null; title?: string }
  | { kind: "vod-missing"; reason: string }
  | { kind: "ambiguous"; candidates: VodCandidate[] };

export interface SessionRow {
  /** The startedAtMs as a string: the session's id and its file name. */
  sessionId: string;
  startedAtMs: number;
  endedAtMs: number;
  recovered?: boolean;
  streamId?: string | null;
  binding: SessionBinding;
  /** The highlights run this session was started into; a row with one is never pruned. */
  runId?: string;
  /**
   * Every highlights run started from this session (#753 MS-6, design §8.3).
   * Additive: `runId` remains the most recent link, so existing consumers are
   * unchanged, and membership is never dropped when a newer run is recorded.
   */
  runIds?: string[];
}

/** The window the matcher reasons about: one archived session. */
export interface SessionWindow {
  startedAtMs: number;
  endedAtMs: number;
  streamId?: string | null;
}

/** The matcher's decision for one session against the archived VOD list. */
export type VodMatch =
  | { kind: "bound"; vodId: string; vodCreatedAtMs: number; vodDurationSec: number; mutedSegments: ArchivedVideo["mutedSegments"]; title?: string }
  | { kind: "vod-missing"; reason: string }
  | { kind: "ambiguous"; candidates: VodCandidate[] };

const MIN_OVERLAP = 0.8;

/**
 * Decide which archived VOD (if any) a session binds to. Pure and exported for
 * fixtures. Many-to-one is allowed: the matcher is per-session and never
 * consumes a VOD.
 *
 * A known `session.streamId` narrows the field two ways (#797): a VOD whose own
 * `streamId` is a different, non-null id can never bind this session (excluded
 * from the interval candidates), and an exact streamId match binds only when
 * the VOD's window at least overlaps the session window — a streamId-equal VOD
 * with zero overlap falls through to the interval path.
 */
export function matchVod(session: SessionWindow, videos: ArchivedVideo[]): VodMatch {
  const candidates = videos.filter((vod) => vod.publishedAt !== null && vod.durationSec !== null);
  if (session.streamId) {
    const exact = candidates.filter((vod) => vod.streamId === session.streamId);
    const overlapping = exact.filter((vod) => overlapsWindow(session, vod));
    if (overlapping.length === 1) return bound(overlapping[0]);
  }
  const interval = candidates
    .filter((vod) => session.streamId === undefined || session.streamId === null || vod.streamId === null || vod.streamId === session.streamId)
    .filter((vod) => intervalMatches(session, vod));
  if (interval.length === 1) return bound(interval[0]);
  if (interval.length > 1) {
    return { kind: "ambiguous", candidates: interval.map(toCandidate) };
  }
  return { kind: "vod-missing", reason: VOD_MISSING_REASON };
}

function bound(vod: ArchivedVideo): Extract<VodMatch, { kind: "bound" }> {
  return {
    kind: "bound",
    vodId: vod.id,
    vodCreatedAtMs: Date.parse(vod.createdAt),
    vodDurationSec: vod.durationSec as number,
    mutedSegments: vod.mutedSegments,
    ...(vod.title ? { title: vod.title } : {}),
  };
}

function toCandidate(vod: ArchivedVideo): VodCandidate {
  return {
    vodId: vod.id,
    title: vod.title,
    createdAtMs: Date.parse(vod.createdAt),
    durationSec: vod.durationSec as number,
  };
}

/**
 * Whether a binding to `vodId` was made as an exact streamId match: the session
 * carried a streamId and the listed VOD's own streamId equals it.
 */
export function isExactStreamIdMatch(window: SessionWindow, videos: ArchivedVideo[], vodId: string): boolean {
  if (!window.streamId) return false;
  return videos.some((vod) => vod.id === vodId && vod.streamId === window.streamId);
}

/** Whether the listed VOD `vodId` still interval-matches the session window (≥80% overlap). */
export function vodStillIntervalMatches(window: SessionWindow, videos: ArchivedVideo[], vodId: string): boolean {
  const vod = videos.find((candidate) => candidate.id === vodId);
  return vod !== undefined && intervalMatches(window, vod);
}

/** The re-resolution decision for a bound row against a fresh match (#796). */
export type RebindDecision =
  | { action: "rebind"; binding: Extract<VodMatch, { kind: "bound" }> }
  | { action: "clear"; surface: Extract<VodMatch, { kind: "ambiguous" }> }
  | { action: "keep"; binding: Extract<SessionBinding, { kind: "bound" }> };

/**
 * Re-check a bound row against a fresh `matchVod` result (#796). A binding made
 * early, against an incomplete VOD list, is no longer final:
 *
 * 1. Fresh `bound` to a different vodId that is an exact streamId match → rebind.
 * 2. Fresh `bound` to a different vodId and the stored vodId no longer
 *    interval-matches any listed VOD → rebind.
 * 3. Fresh `ambiguous` and the stored binding was not an exact streamId binding
 *    → clear (persist unbound) and surface the ambiguous result.
 * 4. Anything else → keep the stored binding untouched.
 */
export function recheckBound(row: SessionRow, fresh: VodMatch, videos: ArchivedVideo[]): RebindDecision {
  const stored = row.binding;
  if (stored.kind !== "bound") throw new Error("recheckBound requires a bound row");
  const window: SessionWindow = { startedAtMs: row.startedAtMs, endedAtMs: row.endedAtMs, streamId: row.streamId };
  if (fresh.kind === "bound" && fresh.vodId !== stored.vodId) {
    if (isExactStreamIdMatch(window, videos, fresh.vodId)) return { action: "rebind", binding: fresh };
    if (!vodStillIntervalMatches(window, videos, stored.vodId)) return { action: "rebind", binding: fresh };
    return { action: "keep", binding: stored };
  }
  if (fresh.kind === "ambiguous" && !isExactStreamIdMatch(window, videos, stored.vodId)) {
    return { action: "clear", surface: fresh };
  }
  return { action: "keep", binding: stored };
}

/**
 * Whether the session window fits the VOD. The ≥80% overlap test is the sole
 * governing rule (#798): a session is a match when at least 80% of its length
 * is contained in the VOD window. The former 2-minute-before and 5-minute-after
 * edge gates were removed — they rejected a session before the overlap test
 * could pass it, so a record-before-live session (several minutes of leading
 * footage, then ≥80% contained) and its record-after-vod mirror both read
 * vod-missing despite being almost fully inside the VOD.
 */
function intervalMatches(session: SessionWindow, vod: ArchivedVideo): boolean {
  const vodStart = Date.parse(vod.createdAt);
  const vodEnd = vodStart + (vod.durationSec as number) * 1000;
  const sessionStart = session.startedAtMs;
  const sessionEnd = session.endedAtMs;
  const overlap = Math.min(sessionEnd, vodEnd) - Math.max(sessionStart, vodStart);
  const sessionLength = sessionEnd - sessionStart;
  if (sessionLength <= 0) return false;
  return overlap >= MIN_OVERLAP * sessionLength;
}

/** Whether the session window and the VOD window share any moment at all (#797(c)). */
function overlapsWindow(session: SessionWindow, vod: ArchivedVideo): boolean {
  const vodStart = Date.parse(vod.createdAt);
  const vodEnd = vodStart + (vod.durationSec as number) * 1000;
  return session.endedAtMs > vodStart && session.startedAtMs < vodEnd;
}

const INDEX_VERSION = 1;

export interface SessionStoreOptions {
  configDir: string;
  now?: () => number;
  /**
   * An optional predicate marking a session as pinned (e.g. by a live pool
   * entry). A pinned session is pruned exactly like a `runId` row: kept, and
   * its signals file NOT deleted (§8.3).
   */
  isPinned?: (sessionId: string) => boolean;
}

/**
 * The sessions folder and index under `<configDir>/highlights/sessions/`.
 * Rows are kept newest-first in memory and on disk. The index and each
 * signals file are written through the durable-write pattern, so a crash
 * mid-write never corrupts them.
 */
export class SessionStore {
  readonly dir: string;
  private readonly indexFile: string;
  private readonly clock: () => number;
  private readonly isPinned: (sessionId: string) => boolean;
  private rows: SessionRow[] = [];

  constructor(options: SessionStoreOptions) {
    this.dir = path.join(options.configDir, "highlights", "sessions");
    this.indexFile = path.join(this.dir, "index.json");
    this.clock = options.now ?? Date.now;
    this.isPinned = options.isPinned ?? (() => false);
    this.rows = readIndex(this.indexFile);
    tightenFile(this.indexFile);
  }

  /** Every row, newest first, each a copy. */
  list(): SessionRow[] {
    return this.rows.map((row) => ({ ...row, binding: { ...row.binding } }));
  }

  /** Write a finished session: its signals file, then its index row, then prune. */
  async writeSession(signals: HighlightSignals, endedAtMs: number, opts: { recovered?: boolean; streamId?: string | null } = {}): Promise<SessionRow> {
    const sessionId = String(signals.startedAtMs);
    const existing = this.rows.find((row) => row.sessionId === sessionId);
    // Re-archiving the same session (#799) must not drop what an earlier write
    // earned: the bound binding, the run link(s), the streamId (unless this
    // write supplies one), and the recovered flag all carry over. The new
    // write's startedAtMs/endedAtMs and signals file win.
    const row: SessionRow = {
      sessionId,
      startedAtMs: signals.startedAtMs,
      endedAtMs,
      binding: existing && existing.binding.kind === "bound" ? { ...existing.binding } : { kind: "unbound" },
    };
    if (opts.recovered === true || existing?.recovered === true) row.recovered = true;
    // A null/undefined incoming streamId never overwrites a stored one (#799):
    // preservation is the rule, and there is no legitimate "clear the stream
    // id" write. An incoming non-null id still replaces the stored value.
    if (opts.streamId !== undefined && opts.streamId !== null) {
      row.streamId = opts.streamId;
    } else if (existing?.streamId !== undefined) {
      row.streamId = existing.streamId;
    }
    if (existing?.runId) row.runId = existing.runId;
    if (existing?.runIds && existing.runIds.length > 0) row.runIds = [...existing.runIds];

    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    await writePrivateJson(this.signalsFile(sessionId), signals);
    this.rows = [row, ...this.rows.filter((existingRow) => existingRow.sessionId !== sessionId)];
    const removed = this.prune();
    // #836(b): the index save lands first. Only a successful save lets the
    // pruned rows' signals files go; a failed save leaves them in place, so
    // the on-disk index never points at a deleted signal.
    const saved = await this.save();
    if (saved) for (const sessionId of removed) this.removeSignalsFile(sessionId);
    return { ...row, binding: { ...row.binding } };
  }

  /**
   * Release every session link to a finished run (#836c). A discarded run's
   * rows become prunable under the normal count/window rules, exactly as if
   * the run had never been recorded.
   */
  async releaseRun(runId: string): Promise<void> {
    let changed = false;
    this.rows = this.rows.map((row) => {
      if (row.runId !== runId && !(row.runIds ?? []).includes(runId)) return row;
      changed = true;
      const next: SessionRow = { ...row };
      if (next.runId === runId) delete next.runId;
      if (next.runIds) {
        const runIds = next.runIds.filter((id) => id !== runId);
        if (runIds.length > 0) next.runIds = runIds;
        else delete next.runIds;
      }
      return next;
    });
    if (changed) await this.save();
  }

  /** Replace a row's binding (the only negative-free field the service persists). */
  async updateBinding(sessionId: string, binding: SessionBinding): Promise<void> {
    const index = this.rows.findIndex((row) => row.sessionId === sessionId);
    if (index < 0) return;
    this.rows[index] = { ...this.rows[index], binding: { ...binding } };
    await this.save();
  }

  /** Record the highlights run a session was started into (#443 CP-4). A row with a `runId` is never pruned. */
  async updateRunId(sessionId: string, runId: string): Promise<void> {
    const index = this.rows.findIndex((row) => row.sessionId === sessionId);
    if (index < 0) return;
    const row = this.rows[index];
    const runIds = row?.runIds ? [...row.runIds] : [];
    if (!runIds.includes(runId)) runIds.push(runId);
    this.rows[index] = { ...row, runId, runIds };
    await this.save();
  }

  /** Read a session's signals file, or null when absent or unreadable. */
  readSignals(sessionId: string): HighlightSignals | null {
    try {
      const text = fs.readFileSync(this.signalsFile(sessionId), "utf8");
      return parseHighlightSignals(text);
    } catch {
      return null;
    }
  }

  private signalsFile(sessionId: string): string {
    return path.join(this.dir, `${sessionId}.signals.json`);
  }

  /**
   * Drop the oldest sessions past the count, and anything older than the
   * window. A runId or pinned row never goes. Returns the removed session ids
   * so their signals files are deleted only after the index save lands
   * (#836b).
   */
  private prune(): string[] {
    const now = this.clock();
    const pinned = this.rows.filter((row) => row.runId !== undefined || this.isPinned(row.sessionId));
    const rest = this.rows
      .filter((row) => row.runId === undefined && !this.isPinned(row.sessionId))
      .filter((row) => row.startedAtMs >= now - SESSION_RETENTION_MS)
      .sort((a, b) => b.startedAtMs - a.startedAtMs)
      .slice(0, SESSION_RETENTION_COUNT);
    const kept = new Set([...pinned, ...rest].map((row) => row.sessionId));
    const removed = this.rows.filter((row) => !kept.has(row.sessionId)).map((row) => row.sessionId);
    this.rows = [...pinned, ...rest].sort((a, b) => b.startedAtMs - a.startedAtMs);
    return removed;
  }

  private removeSignalsFile(sessionId: string): void {
    try {
      fs.rmSync(this.signalsFile(sessionId), { force: true });
    } catch {
      // Pruning is best-effort; a failed delete leaves an orphan file, never a crash.
    }
  }

  /** Persist the index; true only when the write actually landed (#836b). */
  private async save(): Promise<boolean> {
    try {
      await writePrivateJson(this.indexFile, { version: INDEX_VERSION, rows: this.rows });
      return true;
    } catch {
      return false;
    }
  }
}

function readIndex(file: string): SessionRow[] {
  const row = jsonObject(readJson(file));
  if (!row || row.version !== INDEX_VERSION || !Array.isArray(row.rows)) return [];
  const rows: SessionRow[] = [];
  for (const item of row.rows) {
    const parsed = storedRow(item);
    if (parsed) rows.push(parsed);
  }
  return rows.sort((a, b) => b.startedAtMs - a.startedAtMs);
}

/** The row the file keeps: every field in shape, a binding only when it is unbound or bound. */
function storedRow(input: unknown): SessionRow | null {
  const row = jsonObject(input);
  if (!row) return null;
  if (typeof row.sessionId !== "string" || !row.sessionId) return null;
  const startedAtMs = finiteTime(row.startedAtMs);
  const endedAtMs = finiteTime(row.endedAtMs);
  if (startedAtMs === null || endedAtMs === null) return null;
  const out: SessionRow = { sessionId: row.sessionId, startedAtMs, endedAtMs, binding: storedBinding(row.binding) };
  if (row.recovered === true) out.recovered = true;
  if (typeof row.streamId === "string") out.streamId = row.streamId;
  else if (row.streamId === null) out.streamId = null;
  if (typeof row.runId === "string" && row.runId) out.runId = row.runId;
  const runIds = stringList(row.runIds);
  if (runIds && runIds.length > 0) out.runIds = runIds;
  return out;
}

/** Only unbound and bound bindings persist; a negative result is never cached. */
function storedBinding(value: unknown): SessionBinding {
  const binding = jsonObject(value);
  if (!binding || binding.kind !== "bound") return { kind: "unbound" };
  const vodId = typeof binding.vodId === "string" ? binding.vodId : "";
  const vodCreatedAtMs = finiteTime(binding.vodCreatedAtMs);
  const vodDurationSec = finiteNumber(binding.vodDurationSec);
  if (!vodId || vodCreatedAtMs === null || vodDurationSec === null) return { kind: "unbound" };
  const mutedSegments = mutedSegmentsFrom(binding.mutedSegments);
  return { kind: "bound", vodId, vodCreatedAtMs, vodDurationSec, mutedSegments, ...(typeof binding.title === "string" && binding.title ? { title: binding.title } : {}) };
}

function mutedSegmentsFrom(value: unknown): { offsetSec: number; durationSec: number }[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return null;
  const out: { offsetSec: number; durationSec: number }[] = [];
  for (const item of value) {
    const segment = jsonObject(item);
    const offsetSec = finiteNumber(segment?.offsetSec);
    const durationSec = finiteNumber(segment?.durationSec);
    if (offsetSec === null || durationSec === null) return null;
    out.push({ offsetSec, durationSec });
  }
  return out;
}

function finiteTime(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.some((item) => typeof item !== "string" || item === "")) return null;
  return value as string[];
}
