/**
 * Map an archived session's recorded signals onto a Twitch VOD's timeline
 * (#443 CP-4; reused by hosted VOD prep, Phase 5 Wave 5.5).
 *
 * Candidates, tiles, muted segments, and tile transcripts are all expressed
 * in VOD seconds (zero = `vodCreatedAtMs`), so a session that started before
 * the VOD (record-before-live) or after it (mid-stream restart) still yields
 * picks at the true VOD offset. The session id is the session's
 * `startedAtMs` as a string.
 *
 * Signals outside `[0, durationSec]` are dropped here so a seed cannot produce
 * a candidate outside the VOD window: `buildShortlist` snaps a stray negative
 * or over-duration event to a clamped 10-second window at the edge, and a chat
 * bucket beyond the VOD's length seeds beyond its end.
 */

import type { JobSource } from "../../shared/highlights";
import {
  mapSignalsToRecording,
  SIGNALS_BUCKET_MS,
  signalsOverlapRecording,
  type HighlightSignals,
} from "../../shared/highlights-signals";

export interface MappedSessionSignals {
  buckets: number[];
  events: { atSec: number; kind: string; magnitude?: number }[];
}

/**
 * The session's signals in VOD time, or undefined when the session has no
 * signals or nothing overlaps the VOD. `read` is the session-signals seam the
 * runner already carries; a missing reader is the ordinary no-signals case.
 */
export function mappedSessionSignals(
  source: Extract<JobSource, { kind: "twitch-vod" }>,
  durationSec: number,
  read: ((sessionId: string) => HighlightSignals | null) | null | undefined,
): MappedSessionSignals | undefined {
  const signals = read?.(String(source.sessionStartedAtMs));
  if (!signals) return undefined;
  const vodStartMs = source.vodCreatedAtMs;
  if (!signalsOverlapRecording(signals, vodStartMs, durationSec)) return undefined;
  const mapped = mapSignalsToRecording(signals, vodStartMs);
  const events = mapped.events.filter((event) => event.atSec >= 0 && event.atSec <= durationSec);
  const bucketCount = Math.ceil(durationSec / (SIGNALS_BUCKET_MS / 1000));
  return { buckets: mapped.buckets.slice(0, bucketCount), events };
}
