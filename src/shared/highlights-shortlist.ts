/**
 * Heuristic shortlist builder: the no-LLM candidate list from the Dec 21
 * scoping memo's honesty table. Pure logic — no I/O, no Electron, no network.
 *
 * Inputs are the run's signal data (RMS loudness, silence, scene changes, the
 * transcript) plus optional session signals. All time values are SECONDS,
 * counting from the start of the recording.
 */

export interface ShortlistWord {
  start: number;
  end: number;
  word: string;
}

export interface ShortlistSegment {
  start: number;
  end: number;
  text: string;
  words: ShortlistWord[];
}

/** One 1-second RMS window. */
export interface ShortlistLoudness {
  start: number;
  end: number;
  db: number;
}

export interface ShortlistSilence {
  start: number;
  end: number;
}

export interface ShortlistSignal {
  atSec: number;
  kind: string;
  magnitude?: number;
}

export interface ShortlistInput {
  loudness: ShortlistLoudness[];
  silence: ShortlistSilence[];
  /** Scene-change timestamps, seconds. */
  scenes: number[];
  transcript: ShortlistSegment[];
  signals?: {
    buckets: number[];
    events: ShortlistSignal[];
  };
}

export interface ShortlistCandidate {
  startSec: number;
  endSec: number;
  score: number;
  /** The normalized score inputs, for the report and future UI. */
  reasons: { loudness: number; chat: number; events: number; keywords: number };
  seeds: ("loudness" | "signal")[];
  /** The source the candidate came from. Omitted for the primary source `s1`. */
  sourceKey?: string;
}

export const MIN_CLIP_SEC = 10;
export const MAX_CLIP_SEC = 90;
export const MAX_CANDIDATES = 24;
/** Minimum gap between two kept candidates. */
export const MIN_GAP_SEC = 5;
/** How far a seed may reach to find a transcript or silence boundary. */
export const SNAP_RADIUS_SEC = 6;
/** Chat-velocity z-score at or above this counts as a spike. */
export const CHAT_SPIKE_Z = 2;
/** Event kinds whose presence seeds a candidate window. */
export const SEED_EVENT_KINDS = new Set(["follow", "raid", "cheer", "sub", "host"]);

/** A small named keyword list whose hits add score inside a candidate. */
export const KEYWORDS = ["clip", "clip it", "highlight", "amazing", "incredible", "huge", "insane", "let's go", "lets go", "pog", "holy"] as const;

const W_LOUDNESS = 0.45;
const W_CHAT = 0.25;
const W_EVENT = 0.2;
const W_KEYWORD = 0.1;

interface Seed {
  atSec: number;
  kind: "loudness" | "signal";
  db?: number;
}

interface SeedWindow {
  startSec: number;
  endSec: number;
  seeds: ShortlistCandidate["seeds"];
  db?: number;
}

export function buildShortlist(input: ShortlistInput): ShortlistCandidate[] {
  const seeds = collectSeeds(input);
  if (seeds.length === 0) return [];

  const windows = seeds.map((seed) => seedWindow(seed, input)).filter((window): window is SeedWindow => window !== null);

  const scored = windows.map((window) => {
    const reasons = scoreWindow(window, input, window.db);
    return {
      startSec: window.startSec,
      endSec: window.endSec,
      score: W_LOUDNESS * reasons.loudness + W_CHAT * reasons.chat + W_EVENT * reasons.events + W_KEYWORD * reasons.keywords,
      reasons,
      seeds: window.seeds,
    };
  });

  const merged = mergeOverlapping(scored);
  const gapped = enforceMinGap(merged);
  gapped.sort((a, b) => b.score - a.score);
  return gapped.slice(0, MAX_CANDIDATES);
}

function collectSeeds(input: ShortlistInput): Seed[] {
  const seeds: Seed[] = [];
  const median = medianDb(input.loudness);
  const loud = input.loudness
    .filter((window) => window.db > median)
    .sort((a, b) => b.db - a.db);
  for (const window of loud) {
    seeds.push({ atSec: (window.start + window.end) / 2, kind: "loudness", db: window.db });
  }

  if (input.signals) {
    const { buckets, events } = input.signals;
    const zs = bucketZScores(buckets);
    for (let index = 0; index < zs.length; index += 1) {
      if (zs[index] !== null && zs[index]! >= CHAT_SPIKE_Z) {
        seeds.push({ atSec: index * (SIGNAL_BUCKET_SEC) + SIGNAL_BUCKET_SEC / 2, kind: "signal" });
      }
    }
    for (const event of events) {
      if (SEED_EVENT_KINDS.has(event.kind)) {
        seeds.push({ atSec: event.atSec, kind: "signal" });
      }
    }
  }
  return seeds;
}

/** Chat buckets are 5s wide. */
const SIGNAL_BUCKET_SEC = 5;

function medianDb(loudness: ShortlistLoudness[]): number {
  if (loudness.length === 0) return -Infinity;
  const values = loudness.map((window) => window.db).sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  if (values.length % 2 === 1) return values[mid] ?? -Infinity;
  return ((values[mid - 1] ?? 0) + (values[mid] ?? 0)) / 2;
}

function bucketZScores(buckets: number[]): (number | null)[] {
  const count = buckets.length;
  if (count === 0) return [];
  const mean = buckets.reduce((sum, value) => sum + value, 0) / count;
  const variance = buckets.reduce((sum, value) => sum + (value - mean) ** 2, 0) / count;
  const sd = Math.sqrt(variance);
  if (sd === 0) return buckets.map(() => 0);
  return buckets.map((value) => (value - mean) / sd);
}

/** Expand a seed to a candidate window by snapping to sentence/silence boundaries. */
function seedWindow(seed: Seed, input: ShortlistInput): SeedWindow | null {
  const start = snapStart(seed.atSec, input);
  const end = snapEnd(seed.atSec, input);
  const raw = end - start;
  const seeds: ShortlistCandidate["seeds"] = [seed.kind];
  if (raw < MIN_CLIP_SEC) {
    const pad = (MIN_CLIP_SEC - raw) / 2;
    const clampedStart = Math.max(0, start - pad);
    return { startSec: clampedStart, endSec: clampedStart + MIN_CLIP_SEC, seeds, db: seed.db };
  }
  if (raw > MAX_CLIP_SEC) {
    // Keep the start and trim the tail to the clamp.
    return { startSec: start, endSec: start + MAX_CLIP_SEC, seeds, db: seed.db };
  }
  return { startSec: start, endSec: end, seeds, db: seed.db };
}

function snapStart(atSec: number, input: ShortlistInput): number {
  const boundary = nearestTranscriptStart(atSec, input.transcript);
  if (boundary !== null) return boundary;
  const silence = nearestSilenceEdge(atSec, input.silence);
  if (silence !== null) return silence;
  return Math.max(0, atSec);
}

function snapEnd(atSec: number, input: ShortlistInput): number {
  const boundary = nearestTranscriptEnd(atSec, input.transcript);
  if (boundary !== null) return boundary;
  const silence = nearestSilenceEdge(atSec, input.silence);
  if (silence !== null) return silence;
  return atSec;
}

function nearestTranscriptStart(atSec: number, segments: ShortlistSegment[]): number | null {
  let best: number | null = null;
  for (const segment of segments) {
    if (segment.start > atSec) continue;
    const gap = atSec - segment.start;
    if (gap > SNAP_RADIUS_SEC) continue;
    if (best === null || segment.start > best) best = segment.start;
  }
  return best;
}

function nearestTranscriptEnd(atSec: number, segments: ShortlistSegment[]): number | null {
  let best: number | null = null;
  for (const segment of segments) {
    if (segment.end < atSec) continue;
    const gap = segment.end - atSec;
    if (gap > SNAP_RADIUS_SEC) continue;
    if (best === null || segment.end < best) best = segment.end;
  }
  return best;
}

function nearestSilenceEdge(atSec: number, silence: ShortlistSilence[]): number | null {
  let best: number | null = null;
  let bestGap = SNAP_RADIUS_SEC;
  for (const span of silence) {
    for (const edge of [span.start, span.end]) {
      const gap = Math.abs(edge - atSec);
      if (gap <= bestGap) {
        bestGap = gap;
        best = edge;
      }
    }
  }
  return best;
}

function scoreWindow(window: { startSec: number; endSec: number }, input: ShortlistInput, seedDb: number | undefined): ShortlistCandidate["reasons"] {
  const loudness = loudnessPercentile(input.loudness, seedDb);
  const chat = chatSpikeAt(window, input.signals);
  const events = eventCountAt(window, input.signals);
  const keywords = keywordHitsAt(window, input.transcript);
  return { loudness, chat, events: Math.min(1, events / 3), keywords: Math.min(1, keywords / 3) };
}

function loudnessPercentile(loudness: ShortlistLoudness[], seedDb: number | undefined): number {
  if (loudness.length === 0 || seedDb === undefined) return 0;
  const below = loudness.filter((window) => window.db <= seedDb).length;
  return below / loudness.length;
}

function chatSpikeAt(window: { startSec: number; endSec: number }, signals: ShortlistInput["signals"]): number {
  if (!signals || signals.buckets.length === 0) return 0;
  const zs = bucketZScores(signals.buckets);
  const startIndex = Math.max(0, Math.floor(window.startSec / SIGNAL_BUCKET_SEC));
  const endIndex = Math.min(zs.length - 1, Math.floor(window.endSec / SIGNAL_BUCKET_SEC));
  let best = 0;
  for (let index = startIndex; index <= endIndex; index += 1) {
    const z = zs[index];
    if (z !== null && z > best) best = z;
  }
  return Math.min(1, best / CHAT_SPIKE_Z);
}

function eventCountAt(window: { startSec: number; endSec: number }, signals: ShortlistInput["signals"]): number {
  if (!signals) return 0;
  return signals.events.filter((event) => event.atSec >= window.startSec && event.atSec <= window.endSec).length;
}

function keywordHitsAt(window: { startSec: number; endSec: number }, transcript: ShortlistSegment[]): number {
  let hits = 0;
  for (const segment of transcript) {
    if (segment.end < window.startSec || segment.start > window.endSec) continue;
    const text = segment.text.toLowerCase();
    for (const keyword of KEYWORDS) {
      if (text.includes(keyword)) hits += 1;
    }
  }
  return hits;
}

/** Merge overlapping candidates, keeping the higher score. */
function mergeOverlapping(candidates: ShortlistCandidate[]): ShortlistCandidate[] {
  const sorted = [...candidates].sort((a, b) => a.startSec - b.startSec || b.score - a.score);
  const merged: ShortlistCandidate[] = [];
  for (const candidate of sorted) {
    const last = merged[merged.length - 1];
    if (last && candidate.startSec < last.endSec) {
      if (candidate.score > last.score) merged[merged.length - 1] = candidate;
      continue;
    }
    merged.push(candidate);
  }
  return merged;
}

/** Drop the lower-score of any pair closer than MIN_GAP_SEC. */
function enforceMinGap(candidates: ShortlistCandidate[]): ShortlistCandidate[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const kept: ShortlistCandidate[] = [];
  for (const candidate of sorted) {
    const tooClose = kept.some((other) => Math.abs(candidate.startSec - other.startSec) < MIN_GAP_SEC);
    if (!tooClose) kept.push(candidate);
  }
  return kept;
}
