/**
 * The picks a streamer makes on a finished highlights run. The render wave
 * (#431) consumes exactly `<runDir>/selection.json`, so the file shape and the
 * pure pick/nudge/reorder rules live here, shared by the desk and the tests.
 */

import { MAX_CLIP_SEC, MIN_CLIP_SEC, type ShortlistCandidate } from "./highlights-shortlist";
import { canonicalSourceKey, normalizeSourceKey } from "./highlights-source-key";

export const HIGHLIGHTS_SELECTION_VERSION = 1;
export const HIGHLIGHTS_SELECTION_FILE = "selection.json";

/** One ordered pick. The renderer cuts exactly this range. */
export interface HighlightPick {
  startSec: number;
  endSec: number;
  /** The source the pick names. Omitted for the primary source `s1`. */
  sourceKey?: string;
}

/** The persisted `selection.json`. */
export interface HighlightsSelection {
  version: 1;
  picks: HighlightPick[];
  updatedAt: number;
}

export interface HighlightsSelectionInput {
  picks: HighlightPick[];
}

export function emptySelection(updatedAt = 0): HighlightsSelection {
  return { version: HIGHLIGHTS_SELECTION_VERSION, picks: [], updatedAt };
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Parse a persisted or submitted selection. A malformed file reads as nothing, never as a crash. */
export function parseSelection(value: unknown): HighlightsSelection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.version !== HIGHLIGHTS_SELECTION_VERSION) return null;
  if (!finite(row.updatedAt)) return null;
  if (!Array.isArray(row.picks)) return null;
  const picks: HighlightPick[] = [];
  for (const item of row.picks) {
    const pick = parsePick(item);
    if (!pick) return null;
    picks.push(pick);
  }
  return { version: 1, picks, updatedAt: row.updatedAt };
}

export function parsePick(value: unknown): HighlightPick | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!finite(row.startSec) || !finite(row.endSec)) return null;
  if (row.endSec <= row.startSec) return null;
  const sourceKey = canonicalSourceKey(typeof row.sourceKey === "string" && row.sourceKey ? row.sourceKey : undefined);
  return { startSec: round(row.startSec), endSec: round(row.endSec), ...(sourceKey ? { sourceKey } : {}) };
}

/** Validate the picks an IPC caller wants to save. Throws on a range that cannot be cut. */
export function parsePicks(value: unknown): HighlightPick[] {
  if (!Array.isArray(value)) throw new Error("The picks could not be saved.");
  return value.map((item, index) => {
    const pick = parsePick(item);
    if (!pick) throw new Error(`Pick ${index + 1} does not have a valid start and end.`);
    return pick;
  });
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function maxEnd(durationSec: number): number {
  return Number.isFinite(durationSec) && durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/**
 * Put a range inside the recording and the shortlist's 10–90 s clip bounds.
 * A recording shorter than the minimum keeps its own length; that is the only
 * range the file can honestly offer.
 */
export function clampPick(startSec: number, endSec: number, durationSec: number, sourceKey?: string): HighlightPick {
  const ceiling = maxEnd(durationSec);
  let start = clamp(startSec, 0, ceiling);
  let end = clamp(endSec, start, ceiling);
  if (end - start > MAX_CLIP_SEC) end = start + MAX_CLIP_SEC;
  if (end - start < MIN_CLIP_SEC) {
    const short = start + MIN_CLIP_SEC;
    if (short <= ceiling) end = short;
    else {
      start = Math.max(0, ceiling - MIN_CLIP_SEC);
      end = ceiling;
    }
  }
  return { startSec: round(start), endSec: round(end), ...(sourceKey ? { sourceKey } : {}) };
}

/**
 * The index of the pick that covers a candidate, or -1 when it is not picked.
 *
 * A pick's own range moves when it is nudged, so the match is by overlap, not
 * by the original range. It has to be a substantial overlap (half the shorter
 * range): a pick that grew a few seconds into a neighbouring candidate must
 * not make that neighbour look picked.
 */
export function pickIndexForCandidate(candidate: ShortlistCandidate, picks: readonly HighlightPick[]): number {
  const candidateSpan = candidate.endSec - candidate.startSec;
  const candidateKey = normalizeSourceKey(candidate.sourceKey);
  let best = -1;
  let bestOverlap = 0;
  for (let index = 0; index < picks.length; index += 1) {
    const pick = picks[index];
    if (!pick) continue;
    if (normalizeSourceKey(pick.sourceKey) !== candidateKey) continue;
    const overlap = Math.min(candidate.endSec, pick.endSec) - Math.max(candidate.startSec, pick.startSec);
    if (overlap <= 0) continue;
    const needed = Math.min(candidateSpan, pick.endSec - pick.startSec) * 0.5;
    if (overlap >= needed && overlap > bestOverlap) {
      best = index;
      bestOverlap = overlap;
    }
  }
  return best;
}

/** Pick a candidate, or unpick it when it is already picked. Picks stay ordered. */
export function toggleCandidate(candidate: ShortlistCandidate, picks: readonly HighlightPick[], durationSec: number): HighlightPick[] {
  const index = pickIndexForCandidate(candidate, picks);
  if (index >= 0) return picks.filter((_, at) => at !== index);
  return [...picks, clampPick(candidate.startSec, candidate.endSec, durationSec, canonicalSourceKey(candidate.sourceKey))];
}

/** Move one pick up or down in render order. */
export function reorderPick(picks: readonly HighlightPick[], index: number, direction: -1 | 1): HighlightPick[] {
  const target = index + direction;
  if (index < 0 || index >= picks.length || target < 0 || target >= picks.length) return [...picks];
  const next = [...picks];
  const [pick] = next.splice(index, 1);
  if (pick) next.splice(target, 0, pick);
  return next;
}

/**
 * The preview file a multi-source pick owns (#753 MS-6, design §6.2). Named by
 * the pick's identity — its normalized source key and its range — rather than
 * its position, so reordering the reel never mislabels a preview. Single-source
 * runs keep the index-based `preview-<index>.mp4` names.
 */
export function previewNameForPick(sourceKey: string | undefined, startSec: number, endSec: number): string {
  const key = normalizeSourceKey(sourceKey);
  return `preview-${key}-${Math.round(startSec * 1000)}-${Math.round(endSec * 1000)}.mp4`;
}

export type PickEdge = "start" | "end";

/**
 * Nudge one edge of a pick. The other edge stays put; the moved edge is
 * clamped to the recording and to the shortlist's clip bounds, so an in/out
 * nudge can never make a pick shorter than 10 s or longer than 90 s.
 */
export function nudgePick(pick: HighlightPick, edge: PickEdge, deltaSec: number, durationSec: number): HighlightPick {
  const ceiling = maxEnd(durationSec);
  if (edge === "start") {
    const low = Math.max(0, pick.endSec - MAX_CLIP_SEC);
    const high = Math.max(low, pick.endSec - MIN_CLIP_SEC);
    return { startSec: round(clamp(pick.startSec + deltaSec, low, high)), endSec: round(pick.endSec), ...(pick.sourceKey ? { sourceKey: pick.sourceKey } : {}) };
  }
  const low = Math.min(ceiling, pick.startSec + MIN_CLIP_SEC);
  const high = Math.min(ceiling, pick.startSec + MAX_CLIP_SEC);
  return { startSec: round(pick.startSec), endSec: round(clamp(pick.endSec + deltaSec, low, high)), ...(pick.sourceKey ? { sourceKey: pick.sourceKey } : {}) };
}
