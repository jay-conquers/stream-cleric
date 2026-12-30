/**
 * Where a run's stream content actually starts (#934).
 *
 * A recording can open on a Starting Soon screen that plays an old highlight
 * from the streamer's pool. That playback is recording, but it is not the
 * stream being analyzed. The pipeline fixes one boundary per run and applies
 * it before any picker sees the material:
 *
 * - `observed` — the live session's start, mapped onto the recording's own
 *   clock. It exists when the app's session signals file says the stream went
 *   live after the recording started.
 * - `configured` — a lead-in the person set in Highlights settings, skipped at
 *   the head of the recording when no observed boundary exists. Zero means no
 *   skip.
 * - `none` — nothing is known, so the run behaves exactly as it did before
 *   this boundary existed.
 *
 * Everything before the boundary is ineligible, not deleted. The transcript
 * artifact stays whole; the pickers receive a clipped view and the validators
 * refuse a span that starts before the boundary.
 */

import type {
  ShortlistCandidate,
  ShortlistInput,
  ShortlistLoudness,
  ShortlistSegment,
  ShortlistSignal,
  ShortlistSilence,
  ShortlistWord,
} from "./highlights-shortlist";

export type ContentStartSource = "observed" | "configured" | "none";

/** The run record's one line about the boundary, and the renderer-safe shape. */
export interface ContentStartRecord {
  source: ContentStartSource;
  /** Seconds from the recording's start. Zero when the source is `none`. */
  startSec: number;
}

export const NO_CONTENT_START: ContentStartRecord = { source: "none", startSec: 0 };

/**
 * The session's start mapped onto the recording. A missing or non-finite
 * value, a session that began before the recording, a start inside the first
 * second (clock noise), or a boundary at/after the recording's end is not an
 * observed boundary.
 */
export function observedContentStart(
  sessionStartedAtMs: number | null | undefined,
  recordingStartedAtMs: number | null | undefined,
  durationSec: number,
): ContentStartRecord | null {
  if (typeof sessionStartedAtMs !== "number" || !Number.isFinite(sessionStartedAtMs)) return null;
  if (typeof recordingStartedAtMs !== "number" || !Number.isFinite(recordingStartedAtMs)) return null;
  const startSec = roundSeconds((sessionStartedAtMs - recordingStartedAtMs) / 1000);
  if (!(startSec > 1)) return null;
  if (durationSec > 0 && startSec >= durationSec) return null;
  return { source: "observed", startSec };
}

/**
 * The boundary a run uses: an observed session start wins; otherwise a
 * positive configured lead-in; otherwise nothing. The configured value is
 * clamped to the recording when its length is known.
 */
export function resolveContentStart(
  observed: ContentStartRecord | null,
  configuredSec: number,
  durationSec: number,
): ContentStartRecord {
  if (observed && observed.source === "observed" && observed.startSec > 0) return observed;
  if (!(configuredSec > 0) || !Number.isFinite(configuredSec)) return NO_CONTENT_START;
  const startSec = durationSec > 0 ? Math.min(roundSeconds(configuredSec), roundSeconds(durationSec)) : roundSeconds(configuredSec);
  if (!(startSec > 0)) return NO_CONTENT_START;
  return { source: "configured", startSec };
}

/** The one-line diagnostic written to the run log, and the run record carries the same fields. */
export function contentStartLine(record: ContentStartRecord): string {
  return `highlights content start: ${record.source} (${record.startSec.toFixed(3)}s)`;
}

/** The boundary a recorded run actually applies, with the recording length clamped in. */
export function contentStartAt(record: ContentStartRecord, durationSec: number): number {
  if (!(record.startSec > 0)) return 0;
  if (!(durationSec > 0)) return record.startSec;
  return Math.min(record.startSec, durationSec);
}

/**
 * A copy of the picker's input that begins at the boundary. Times stay on the
 * recording's clock: nothing shifts, so a span after the boundary keeps the
 * same numbers. The transcript artifact itself is never changed.
 */
export function clipShortlistInputAtContentStart(input: ShortlistInput, startSec: number): ShortlistInput {
  if (!(startSec > 0)) return input;
  return {
    loudness: input.loudness.flatMap((window) => clipLoudness(window, startSec)),
    silence: input.silence.flatMap((span) => clipSilence(span, startSec)),
    scenes: input.scenes.filter((atSec) => atSec >= startSec),
    transcript: input.transcript.flatMap((segment) => clipSegment(segment, startSec)),
    ...(input.signals ? { signals: clipSignals(input.signals, startSec) } : {}),
  };
}

/** The transcript view a model door reads: segments before the boundary are gone, a straddling segment starts at it. */
export function clipTranscriptAtContentStart(
  segments: readonly ShortlistSegment[],
  startSec: number,
): ShortlistSegment[] {
  if (!(startSec > 0)) return [...segments];
  return segments.flatMap((segment) => clipSegment(segment, startSec));
}

/**
 * The final gate on generated candidates: a candidate that begins before the
 * boundary overlaps the ineligible head, so it is excluded whole. A candidate
 * at or after the boundary is untouched.
 */
export function excludeCandidatesBeforeContentStart(
  candidates: readonly ShortlistCandidate[],
  startSec: number,
): ShortlistCandidate[] {
  if (!(startSec > 0)) return [...candidates];
  return candidates.filter((candidate) => candidate.endSec > startSec && candidate.startSec >= startSec - 1e-9);
}

function clipLoudness(window: ShortlistLoudness, startSec: number): ShortlistLoudness[] {
  if (window.end <= startSec) return [];
  if (window.start >= startSec) return [window];
  return [{ ...window, start: startSec }];
}

function clipSilence(span: ShortlistSilence, startSec: number): ShortlistSilence[] {
  if (span.end <= startSec) return [];
  if (span.start >= startSec) return [span];
  return [{ ...span, start: startSec }];
}

function clipSignals(signals: NonNullable<ShortlistInput["signals"]>, startSec: number): NonNullable<ShortlistInput["signals"]> {
  // Bucket indexes are recording-relative, so pre-boundary buckets are zeroed
  // rather than removed: removing them would shift every later count.
  const bucketSec = 5;
  const firstIndex = Math.ceil(startSec / bucketSec);
  return {
    buckets: signals.buckets.map((count, index) => (index < firstIndex ? 0 : count)),
    events: signals.events.filter((event: ShortlistSignal) => event.atSec >= startSec),
  };
}

function clipSegment(segment: ShortlistSegment, startSec: number): ShortlistSegment[] {
  if (segment.end <= startSec) return [];
  if (segment.start >= startSec) return [segment];
  return [{
    ...segment,
    start: startSec,
    words: segment.words.filter((word: ShortlistWord) => word.end > startSec).map((word) => (
      word.start < startSec ? { ...word, start: startSec } : word
    )),
  }];
}

function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}
