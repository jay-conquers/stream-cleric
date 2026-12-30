/**
 * The session-signals format the HL2 recorder (#429) will write, and the
 * reader this wave uses to fold signals into the shortlist.
 *
 * The file is versioned JSON. Times are wall-clock milliseconds. The reader
 * maps them onto recording-relative time using the source file's start
 * (`sourceStartMs`), which the job records at creation. An absent or
 * unparseable signals file is the normal case, never an error.
 */

export const SIGNALS_VERSION = 1;
/** Chat-message buckets cover this many milliseconds each. */
export const SIGNALS_BUCKET_MS = 5_000;

export type SignalKind = "follow" | "raid" | "cheer" | "sub" | "host" | "marker";

export interface HighlightSignalEvent {
  /** Wall-clock milliseconds. */
  atMs: number;
  kind: SignalKind;
  magnitude?: number;
}

export interface HighlightSignals {
  version: number;
  /** Session start, wall-clock milliseconds. */
  startedAtMs: number;
  /**
   * When OBS's stream-live edge was first seen in this session (#934),
   * wall-clock milliseconds. Absent on a record-only session. This is the
   * observed content start when the recording began before the stream did.
   */
  streamStartedAtMs?: number;
  /** Chat-message counts in fixed 5s buckets, from `startedAtMs`. */
  buckets: number[];
  events: HighlightSignalEvent[];
}

const KINDS = new Set<SignalKind>(["follow", "raid", "cheer", "sub", "host", "marker"]);

/** Parse a signals file. Null for absent, empty, or malformed input (never throws). */
export function parseHighlightSignals(text: string): HighlightSignals | null {
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const row = parsed as Record<string, unknown>;
  if (row.version !== SIGNALS_VERSION) return null;
  if (typeof row.startedAtMs !== "number" || !Number.isFinite(row.startedAtMs)) return null;
  if (!Array.isArray(row.buckets)) return null;
  const buckets: number[] = [];
  for (const value of row.buckets) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
    buckets.push(value);
  }
  if (!Array.isArray(row.events)) return null;
  const events: HighlightSignalEvent[] = [];
  for (const item of row.events) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const event = item as Record<string, unknown>;
    if (typeof event.atMs !== "number" || !Number.isFinite(event.atMs)) return null;
    if (typeof event.kind !== "string" || !KINDS.has(event.kind as SignalKind)) return null;
    const magnitude = typeof event.magnitude === "number" && Number.isFinite(event.magnitude) ? event.magnitude : undefined;
    events.push({ atMs: event.atMs, kind: event.kind as SignalKind, magnitude });
  }
  const streamStartedAtMs = typeof row.streamStartedAtMs === "number" && Number.isFinite(row.streamStartedAtMs)
    ? row.streamStartedAtMs
    : undefined;
  return {
    version: SIGNALS_VERSION,
    startedAtMs: row.startedAtMs,
    ...(streamStartedAtMs !== undefined ? { streamStartedAtMs } : {}),
    buckets,
    events,
  };
}

/**
 * Signals mapped onto recording-relative seconds. Events with a timestamp
 * before the recording start are kept (their relative time is negative) so
 * the caller can judge overlap; events beyond the recording's duration are
 * simply outside any window.
 */
export interface MappedSignals {
  /** Chat-message counts per 5s bucket, in source-timeline order starting at the source zero. */
  buckets: number[];
  /** Recording-relative seconds for each event. */
  events: { atSec: number; kind: SignalKind; magnitude?: number }[];
}

/**
 * Slice/pad the bucket array so bucket index 0 sits at the source zero, in
 * whole 5s units. A session that opened after the source zero gains leading
 * zero buckets for the gap; a session that opened before the source zero
 * drops the buckets that fell before it. Events are untouched: they keep
 * their exact millisecond timestamps.
 */
export function sliceSignalBuckets(signals: HighlightSignals, sourceStartMs: number): number[] {
  const shift = Math.floor((signals.startedAtMs - sourceStartMs) / SIGNALS_BUCKET_MS);
  if (shift > 0) return [...Array.from({ length: shift }, () => 0), ...signals.buckets];
  if (shift < 0) return signals.buckets.slice(-shift);
  return [...signals.buckets];
}

export function mapSignalsToRecording(signals: HighlightSignals, sourceStartMs: number): MappedSignals {
  return {
    buckets: sliceSignalBuckets(signals, sourceStartMs),
    events: signals.events.map((event) => ({
      atSec: (event.atMs - sourceStartMs) / 1000,
      kind: event.kind,
      magnitude: event.magnitude,
    })),
  };
}

/** True when any event or bucket overlaps the recording's [0, durationSec] window at all. */
export function signalsOverlapRecording(signals: HighlightSignals, sourceStartMs: number, durationSec: number): boolean {
  for (const event of signals.events) {
    const atSec = (event.atMs - sourceStartMs) / 1000;
    if (atSec >= 0 && atSec <= durationSec) return true;
  }
  // Buckets are reasoned about in their sliced (source-timeline) form: index 0
  // is the source zero. The signal-bearing span starts at the session's own
  // start (clamped at the source zero) and runs to the sliced array's end.
  const shift = Math.floor((signals.startedAtMs - sourceStartMs) / SIGNALS_BUCKET_MS);
  const sliced = sliceSignalBuckets(signals, sourceStartMs);
  const signalStartSec = Math.max(0, shift) * (SIGNALS_BUCKET_MS / 1000);
  const signalEndSec = sliced.length * (SIGNALS_BUCKET_MS / 1000);
  return signalEndSec > 0 && signalStartSec <= durationSec;
}
