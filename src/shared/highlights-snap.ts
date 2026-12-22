/**
 * Sentence-boundary snapping for highlight clips (#442). One pure function
 * turns a proposed in/out range into the range the render actually cuts:
 *
 *   - the IN point moves back to the start of the sentence containing it;
 *   - the OUT point moves to the end of the sentence in progress at it;
 *   - a sentence boundary farther than `SENTENCE_SNAP_LIMIT_SEC` falls back to
 *     the nearest silence-span edge inside the limit, then to the proposal;
 *   - both ends get `SENTENCE_SNAP_PAD_SEC` of pad, clamped to the recording;
 *   - the shortlist's 10–90 s clip bounds are re-applied afterwards.
 *
 * Sentence boundaries come from whisper: segment edges first, then word
 * timestamps plus terminal punctuation for a segment that spans more than one
 * sentence. No I/O and no Electron, so previews, the reel, and tests share it.
 */

import type { HighlightPick } from "./highlights-selection";
import { MAX_CLIP_SEC, MIN_CLIP_SEC, type ShortlistSegment, type ShortlistSilence } from "./highlights-shortlist";

/** How far a snap may move a point before it falls back to silence. */
export const SENTENCE_SNAP_LIMIT_SEC = 4;
/** Pad added to both ends after snapping so first/last phonemes survive. */
export const SENTENCE_SNAP_PAD_SEC = 0.25;

const EPS = 0.001;

export interface SentenceSpan {
  start: number;
  end: number;
}

export interface SnapRange {
  startSec: number;
  endSec: number;
}

/** Split the transcript into sentence spans, preferring whisper segment edges. */
export function sentenceSpans(transcript: readonly ShortlistSegment[]): SentenceSpan[] {
  const spans: SentenceSpan[] = [];
  for (const segment of transcript) {
    const segStart = Number.isFinite(segment.start) ? Math.max(0, segment.start) : 0;
    const segEnd = Number.isFinite(segment.end) ? Math.max(segStart, segment.end) : segStart;
    const words = (Array.isArray(segment.words) ? segment.words : [])
      .filter((word) => Number.isFinite(word.start) && Number.isFinite(word.end) && word.end >= word.start)
      .slice()
      .sort((a, b) => a.start - b.start);
    if (words.length === 0) {
      spans.push({ start: segStart, end: segEnd });
      continue;
    }
    let sentenceStart = segStart;
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index]!;
      if (!terminalPunctuation(word.word)) continue;
      const sentenceEnd = clamp(word.end, sentenceStart, segEnd);
      spans.push({ start: sentenceStart, end: sentenceEnd });
      if (index === words.length - 1) {
        sentenceStart = segEnd;
      } else {
        const next = words[index + 1]!;
        sentenceStart = clamp(Math.max(sentenceEnd, next.start), sentenceEnd, segEnd);
      }
    }
    if (sentenceStart < segEnd - EPS) spans.push({ start: sentenceStart, end: segEnd });
  }
  return spans;
}

function terminalPunctuation(word: string): boolean {
  return /[.!?]["')\]]*$/.test(word.trim());
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** The start of the sentence containing `time`; the later start wins at a shared edge. */
function sentenceStartAt(time: number, spans: readonly SentenceSpan[]): number | null {
  let best: SentenceSpan | null = null;
  for (const span of spans) {
    if (time + EPS < span.start || time > span.end + EPS) continue;
    if (!best || span.start > best.start) best = span;
  }
  return best ? best.start : null;
}

/** The end of the sentence containing `time`; the earlier end wins at a shared edge. */
function sentenceEndAt(time: number, spans: readonly SentenceSpan[]): number | null {
  let best: SentenceSpan | null = null;
  for (const span of spans) {
    if (time < span.start - EPS || time > span.end + EPS) continue;
    if (!best || span.end < best.end) best = span;
  }
  return best ? best.end : null;
}

/**
 * The nearest silence edge within the bound on the side the snap is moving.
 * IN looks backward; OUT looks forward. Silence is the natural-pause fallback
 * when a sentence runs past the bound.
 */
function nearestSilenceEdge(time: number, silence: readonly ShortlistSilence[], direction: "back" | "forward"): number | null {
  let best: number | null = null;
  let bestGap = SENTENCE_SNAP_LIMIT_SEC + EPS;
  for (const span of silence) {
    for (const edge of [span.start, span.end]) {
      if (!Number.isFinite(edge)) continue;
      if (direction === "back" ? edge > time + EPS : edge < time - EPS) continue;
      const gap = Math.abs(edge - time);
      if (gap <= bestGap) {
        if (gap < bestGap - EPS || best === null) {
          bestGap = gap;
          best = edge;
        }
      }
    }
  }
  return best;
}

function boundedSnap(proposed: number, boundary: number | null, silence: readonly ShortlistSilence[], direction: "back" | "forward"): number {
  if (boundary === null) return proposed;
  if (Math.abs(boundary - proposed) <= SENTENCE_SNAP_LIMIT_SEC + EPS) return boundary;
  return nearestSilenceEdge(proposed, silence, direction) ?? proposed;
}

/** The latest sentence end inside the max-clip limit, or null when none is usable. */
function latestSentenceEndInside(spans: readonly SentenceSpan[], start: number, limit: number): number | null {
  let best: number | null = null;
  for (const span of spans) {
    if (span.end < start + MIN_CLIP_SEC - EPS || span.end > limit + EPS) continue;
    if (best === null || span.end > best) best = span.end;
  }
  return best;
}

/** The earliest sentence end at or after `target`, for extending a too-short clip. */
function nextSentenceEndAtLeast(spans: readonly SentenceSpan[], target: number): number | null {
  let best: number | null = null;
  for (const span of spans) {
    if (span.end < target - EPS) continue;
    if (best === null || span.end < best) best = span.end;
  }
  return best;
}

/** The latest sentence start at or before `target`, for extending a too-short clip backward. */
function previousSentenceStartAtMost(spans: readonly SentenceSpan[], target: number): number | null {
  let best: number | null = null;
  for (const span of spans) {
    if (span.start > target + EPS) continue;
    if (best === null || span.start > best) best = span.start;
  }
  return best;
}

function applyClipBounds(range: SnapRange, spans: readonly SentenceSpan[], durationSec: number): SnapRange {
  let start = range.startSec;
  let end = range.endSec;
  const ceiling = durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY;

  if (end - start > MAX_CLIP_SEC + EPS) {
    const limit = start + MAX_CLIP_SEC;
    end = latestSentenceEndInside(spans, start, limit) ?? Math.min(ceiling, limit);
  }
  if (end - start < MIN_CLIP_SEC - EPS) {
    const target = start + MIN_CLIP_SEC;
    const forward = nextSentenceEndAtLeast(spans, target);
    if (forward !== null && forward <= ceiling + EPS) {
      end = forward;
    } else {
      const back = previousSentenceStartAtMost(spans, end - MIN_CLIP_SEC);
      if (back !== null) start = Math.max(0, back);
      else end = Math.min(ceiling, Math.max(end, start + MIN_CLIP_SEC));
    }
  }

  start = Math.min(start, ceiling);
  end = Math.min(end, ceiling);
  if (end < start) end = start;
  return { startSec: round(start), endSec: round(end) };
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Snap one proposed range to sentence boundaries, pad it, then re-apply the clip bounds. */
export function snapPickRange(
  proposed: SnapRange,
  transcript: readonly ShortlistSegment[],
  silence: readonly ShortlistSilence[],
  durationSec: number,
): SnapRange {
  const spans = sentenceSpans(transcript);
  const start = boundedSnap(proposed.startSec, sentenceStartAt(proposed.startSec, spans), silence, "back");
  const end = boundedSnap(proposed.endSec, sentenceEndAt(proposed.endSec, spans), silence, "forward");
  const ceiling = durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY;
  const padded: SnapRange = {
    startSec: Math.max(0, start - SENTENCE_SNAP_PAD_SEC),
    endSec: Math.min(ceiling, end + SENTENCE_SNAP_PAD_SEC),
  };
  return applyClipBounds(padded, spans, durationSec);
}

/**
 * The one render-input mapping. Preview cuts and the final reel both consume
 * these ranges, whatever proposed the original timestamps.
 */
export function snapPicksForRender(
  picks: readonly HighlightPick[],
  transcript: readonly ShortlistSegment[],
  silence: readonly ShortlistSilence[],
  durationSec: number,
): SnapRange[] {
  return picks.map((pick) => snapPickRange(pick, transcript, silence, durationSec));
}
