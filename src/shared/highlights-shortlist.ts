/**
 * Heuristic shortlist builder: the no-LLM candidate list from the Dec 21
 * scoping memo's honesty table. Pure logic — no I/O, no Electron, no network.
 *
 * Inputs are the run's signal data (RMS loudness, silence, scene changes, the
 * transcript) plus optional session signals. All time values are SECONDS,
 * counting from the start of the recording.
 *
 * #903 Part A: the script path also proposes event-length candidates. Activity
 * from the seed sources is clustered first; a cluster with enough substance
 * becomes one event candidate whose bounds expand to complete sentences. The
 * per-seed moment windows are unchanged for everything an event does not cover.
 *
 * #903 cap: a finished event may not run longer than EVENT_MAX_SEC. A longer
 * one splits at its quietest interior sentence boundary, recursively, and every
 * piece becomes its own event candidate (Jay's Dec 28 ruling).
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
  /**
   * The normalized score inputs, for the report and future UI. `shape` and
   * `scene` are always written by this builder (0 when not applicable); they
   * are typed optional only so older persisted candidates and other
   * ShortlistCandidate producers stay assignable.
   */
  reasons: {
    loudness: number;
    chat: number;
    events: number;
    keywords: number;
    shape?: number;
    scene?: number;
  };
  seeds: ("loudness" | "signal")[];
  /** The source the candidate came from. Omitted for the primary source `s1`. */
  sourceKey?: string;
  /**
   * An event candidate's constituent moment ranges inside its bounds, clipped
   * and sorted. Absent for moment candidates (#903 Part A).
   */
  parts?: { startSec: number; endSec: number }[];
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
/**
 * Activity spans separated by at most this quiet gap merge into one cluster
 * (#903 Part A; Jay's Dec 27 ruling). A fixed constant, never a setting.
 */
export const EVENT_GAP_BRIDGE_SEC = 20;
/**
 * A cluster needs at least this many seconds of activity to become an event
 * candidate (#903 Part A; Jay's Dec 27 ruling). A fixed constant, never a
 * setting.
 */
export const EVENT_MIN_SUBSTANCE_SEC = 30;
/**
 * An event candidate may not run longer than this many seconds. A longer
 * finished event splits at its quietest interior point, recursively, until
 * every piece fits; each piece becomes its own event candidate (#903 cap;
 * Jay's Dec 28 ruling). A fixed constant, never a setting.
 */
export const EVENT_MAX_SEC = 300;
/**
 * Loudness activity for event clustering means above this percentile of the
 * run's own 1s RMS dB values (#903 Part A tuning; Jay's Dec 28 ruling —
 * replaces the above-median rule, which bridged sustained loud gameplay into
 * multi-minute events). A fixed constant, never a setting.
 */
export const EVENT_ACTIVITY_PERCENTILE = 0.85;
/**
 * A scene change within this many seconds of a candidate's peak second counts
 * as a peak scene (#903 Part A; Jay's Dec 27 ruling). A fixed constant.
 */
export const SCENE_PEAK_WINDOW_SEC = 2;

/** A small named keyword list whose hits add score inside a candidate. */
export const KEYWORDS = ["clip", "clip it", "highlight", "amazing", "incredible", "huge", "insane", "let's go", "lets go", "pog", "holy"] as const;

const W_LOUDNESS = 0.3;
const W_SHAPE = 0.25;
const W_CHAT = 0.2;
const W_EVENT = 0.15;
const W_SCENE = 0.05;
const W_KEYWORD = 0.05;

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
  /** The seed's position, used to decide whether an event consumed the window. */
  seedAtSec: number;
}

interface ActivitySpan {
  startSec: number;
  endSec: number;
  kind: "loudness" | "signal";
}

interface ActivityCluster {
  startSec: number;
  endSec: number;
  spans: ActivitySpan[];
  /** Union length of the activity spans inside the cluster span. */
  substance: number;
}

interface LoudnessPoint {
  mid: number;
  db: number;
}

interface BuildContext {
  input: ShortlistInput;
  medianDb: number;
  /** The event-clustering activity threshold: the run's EVENT_ACTIVITY_PERCENTILE dB. */
  activityDb: number;
  /** Every dB value, ascending, for percentile queries. */
  loudnessByDb: number[];
  /** Every window's midpoint and dB, ascending by midpoint, for range queries. */
  loudnessByMid: LoudnessPoint[];
  /** Chat-bucket z-scores, computed once per build. */
  bucketZs: (number | null)[];
}

interface ScoreSpan {
  startSec: number;
  endSec: number;
  /** The seed's dB for moments, or the cluster's peak dB for events. */
  db?: number;
  /** The seed's second for moments, or the cluster's peak second for events. */
  peakSec?: number;
}

export function buildShortlist(input: ShortlistInput): ShortlistCandidate[] {
  const context = buildContext(input);
  const seeds = collectSeeds(context);
  if (seeds.length === 0) return [];

  // Build every moment window first: event `parts` are drawn from them, and the
  // per-seed path below stays exactly today's behaviour (#902).
  const momentWindows = seeds
    .map((seed) => seedWindow(seed, input))
    .filter((window): window is SeedWindow => window !== null);

  const clusters = clusterActivity(collectActivitySpans(context));
  const events = clusters
    .filter((cluster) => cluster.substance >= EVENT_MIN_SUBSTANCE_SEC)
    .flatMap((cluster) => buildEventCandidates(cluster, context, momentWindows));

  // A seed that falls inside an event's bounds belongs to the event, never to
  // a second moment candidate (#903 Part A).
  const moments = momentWindows
    .filter((window) => !events.some((event) => window.seedAtSec >= event.startSec && window.seedAtSec <= event.endSec))
    .map((window) => buildMomentCandidate(window, context));

  const merged = mergeOverlapping([...events, ...moments]);
  const gapped = enforceMinGap(merged);
  gapped.sort((a, b) => b.score - a.score || a.startSec - b.startSec);
  return selectSpread(gapped, streamDuration(input));
}

function buildContext(input: ShortlistInput): BuildContext {
  const loudnessByDb = input.loudness.map((window) => window.db).sort((a, b) => a - b);
  const loudnessByMid = input.loudness
    .map((window) => ({ mid: (window.start + window.end) / 2, db: window.db }))
    .sort((a, b) => a.mid - b.mid);
  return {
    input,
    medianDb: medianDb(input.loudness),
    activityDb: percentile(loudnessByDb, EVENT_ACTIVITY_PERCENTILE) ?? -Infinity,
    loudnessByDb,
    loudnessByMid,
    bucketZs: input.signals ? bucketZScores(input.signals.buckets) : [],
  };
}

function collectSeeds(context: BuildContext): Seed[] {
  const seeds: Seed[] = [];
  const loud = context.input.loudness
    .filter((window) => window.db > context.medianDb)
    .sort((a, b) => b.db - a.db);
  for (const window of loud) {
    seeds.push({ atSec: (window.start + window.end) / 2, kind: "loudness", db: window.db });
  }

  if (context.input.signals) {
    const { events } = context.input.signals;
    const zs = context.bucketZs;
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
  return medianOfSorted(values);
}

function medianOfSorted(values: number[]): number {
  if (values.length === 0) return 0;
  const mid = Math.floor(values.length / 2);
  if (values.length % 2 === 1) return values[mid] ?? 0;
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
  const seeds: ShortlistCandidate["seeds"] = [seed.kind];
  const base = { seeds, db: seed.db, seedAtSec: seed.atSec };
  if (end - start >= MIN_CLIP_SEC) {
    if (end - start > MAX_CLIP_SEC) {
      // Keep the start and trim the tail to the clamp.
      return { ...base, startSec: start, endSec: start + MAX_CLIP_SEC };
    }
    return { ...base, startSec: start, endSec: end };
  }

  // Too short: grow to neighbouring transcript segments before padding, so a
  // run of real speech yields windows of natural length instead of every
  // candidate being padded to exactly MIN_CLIP_SEC (#902).
  const expanded = expandToSegmentBoundaries(start, end, input.transcript);
  const length = expanded.endSec - expanded.startSec;
  if (length >= MIN_CLIP_SEC) {
    return { ...base, startSec: expanded.startSec, endSec: expanded.endSec };
  }
  // No transcript neighbour could carry the window to the floor (no
  // transcript, or an isolated segment): pad symmetrically as before.
  const pad = (MIN_CLIP_SEC - length) / 2;
  const clampedStart = Math.max(0, expanded.startSec - pad);
  return { ...base, startSec: clampedStart, endSec: clampedStart + MIN_CLIP_SEC };
}

/**
 * Grow a too-short window outward to neighbouring transcript segment
 * boundaries. Each step extends toward the reachable neighbour (gap at most
 * SNAP_RADIUS_SEC) with the smaller gap, preferring the end on a tie, until
 * the window reaches MIN_CLIP_SEC, runs out of neighbours, or an extension
 * would exceed MAX_CLIP_SEC. Expanded edges land on segment boundaries; the
 * cap path then trims the tail exactly as before.
 */
function expandToSegmentBoundaries(startSec: number, endSec: number, segments: ShortlistSegment[]): { startSec: number; endSec: number } {
  let start = startSec;
  let end = endSec;
  for (let step = 0; step <= segments.length; step += 1) {
    if (end - start >= MIN_CLIP_SEC) break;
    const previous = previousSegmentBefore(start, segments);
    const next = nextSegmentAfter(end, segments);
    const startGap = previous === null ? Number.POSITIVE_INFINITY : start - previous.end;
    const endGap = next === null ? Number.POSITIVE_INFINITY : next.start - end;
    const canExtendStart = startGap <= SNAP_RADIUS_SEC;
    const canExtendEnd = endGap <= SNAP_RADIUS_SEC;
    if (!canExtendStart && !canExtendEnd) break;
    const extendEnd = canExtendEnd && (!canExtendStart || endGap <= startGap);
    let newStart = start;
    let newEnd = end;
    if (extendEnd && next !== null) {
      newEnd = next.end;
    } else if (previous !== null) {
      newStart = previous.start;
    }
    if (newStart === start && newEnd === end) break;
    if (newEnd - newStart > MAX_CLIP_SEC) {
      // Same cap path as above: keep the start and trim the tail. The start
      // stays put so the seed the window came from is never trimmed away.
      return { startSec: start, endSec: start + MAX_CLIP_SEC };
    }
    start = newStart;
    end = newEnd;
  }
  return { startSec: start, endSec: end };
}

/** The latest transcript segment that ends at or before `startSec`. */
function previousSegmentBefore(startSec: number, segments: ShortlistSegment[]): ShortlistSegment | null {
  let best: ShortlistSegment | null = null;
  for (const segment of segments) {
    if (segment.end > startSec) continue;
    if (best === null || segment.end > best.end || (segment.end === best.end && segment.start < best.start)) {
      best = segment;
    }
  }
  return best;
}

/** The earliest transcript segment that starts at or after `endSec`. */
function nextSegmentAfter(endSec: number, segments: ShortlistSegment[]): ShortlistSegment | null {
  let best: ShortlistSegment | null = null;
  for (const segment of segments) {
    if (segment.start < endSec) continue;
    if (best === null || segment.start < best.start || (segment.start === best.start && segment.end > best.end)) {
      best = segment;
    }
  }
  return best;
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

/* ------------------------------------------------------------------ */
/* Event clustering (#903 Part A)                                      */
/* ------------------------------------------------------------------ */

/**
 * The seed sources as time spans: contiguous runs of loudness seconds above the
 * run's EVENT_ACTIVITY_PERCENTILE dB, one 5s span per chat-spike bucket, and one
 * 1s span per seed event. The percentile is deliberately stricter than the
 * median the seed path uses, so sustained loud gameplay does not turn into one
 * long event (#903 Part A, Jay's Dec 28 ruling).
 */
function collectActivitySpans(context: BuildContext): ActivitySpan[] {
  const spans: ActivitySpan[] = [];
  const loud = context.input.loudness
    .filter((window) => window.db > context.activityDb)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  let current: ActivitySpan | null = null;
  for (const window of loud) {
    const start = Math.max(0, window.start);
    const end = Math.max(start, window.end);
    if (current && start <= current.endSec + 1e-9) {
      current.endSec = Math.max(current.endSec, end);
    } else {
      current = { startSec: start, endSec: end, kind: "loudness" };
      spans.push(current);
    }
  }

  if (context.input.signals) {
    const { events } = context.input.signals;
    for (let index = 0; index < context.bucketZs.length; index += 1) {
      const z = context.bucketZs[index];
      if (z !== null && z !== undefined && z >= CHAT_SPIKE_Z) {
        spans.push({ startSec: index * SIGNAL_BUCKET_SEC, endSec: index * SIGNAL_BUCKET_SEC + SIGNAL_BUCKET_SEC, kind: "signal" });
      }
    }
    for (const event of events) {
      if (!SEED_EVENT_KINDS.has(event.kind)) continue;
      const start = Math.max(0, event.atSec);
      const end = Math.max(start, event.atSec + 1);
      spans.push({ startSec: start, endSec: end, kind: "signal" });
    }
  }
  return spans;
}

function clusterActivity(spans: ActivitySpan[]): ActivityCluster[] {
  const sorted = spans
    .filter((span) => span.endSec > span.startSec)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const clusters: ActivityCluster[] = [];
  let current: ActivityCluster | null = null;
  for (const span of sorted) {
    if (current && span.startSec - current.endSec <= EVENT_GAP_BRIDGE_SEC) {
      current.spans.push(span);
      current.endSec = Math.max(current.endSec, span.endSec);
    } else {
      current = { startSec: span.startSec, endSec: span.endSec, spans: [span], substance: 0 };
      clusters.push(current);
    }
  }
  return clusters.map((cluster) => ({ ...cluster, substance: unionLength(cluster.spans) }));
}

/** Total activity time in a set of spans, counting overlap once. */
function unionLength(spans: readonly { startSec: number; endSec: number }[]): number {
  const ranges = mergeRanges(spans.map((span) => ({ startSec: span.startSec, endSec: span.endSec })));
  return ranges.reduce((total, range) => total + (range.endSec - range.startSec), 0);
}

/**
 * Snap an event's cluster outward to complete sentences. Start is the start of
 * the transcript segment containing (or nearest before, within SNAP_RADIUS) the
 * cluster start; end is the end of the segment containing (or nearest after,
 * within SNAP_RADIUS) the cluster end. Each side then keeps extending one
 * segment at a time while the next gap is within SNAP_RADIUS. With no
 * transcript, silence edges stand in, then the raw cluster span.
 *
 * Event bounds are deliberately not clamped to MAX_CLIP_SEC (#903 Part A).
 */
function eventBounds(cluster: ActivityCluster, input: ShortlistInput): { startSec: number; endSec: number } {
  let start = cluster.startSec;
  let end = cluster.endSec;
  if (input.transcript.length > 0) {
    const startSegment = segmentContaining(cluster.startSec, input.transcript, "start") ?? nearestSegmentBefore(cluster.startSec, input.transcript);
    if (startSegment) start = startSegment.start;
    const endSegment = segmentContaining(cluster.endSec, input.transcript, "end") ?? nearestSegmentAfter(cluster.endSec, input.transcript);
    if (endSegment) end = endSegment.end;
    start = extendStart(start, input.transcript);
    end = extendEnd(end, input.transcript);
  } else {
    const startEdge = nearestSilenceEdgeBefore(cluster.startSec, input.silence);
    if (startEdge !== null) start = startEdge;
    const endEdge = nearestSilenceEdgeAfter(cluster.endSec, input.silence);
    if (endEdge !== null) end = endEdge;
  }
  // Snapping is outward by construction; these guards keep a malformed input
  // from producing an inverted or negative range.
  start = Math.max(0, Math.min(start, cluster.startSec));
  end = Math.max(end, cluster.endSec);
  if (end <= start) end = start + MIN_CLIP_SEC;
  return { startSec: start, endSec: end };
}

/**
 * Mechanically snap one arbitrary span outward to complete transcript
 * sentences (#903B). The start moves to the start of the segment containing or
 * nearest before it (within `SNAP_RADIUS_SEC`), and the end to the end of the
 * segment containing or nearest after it. Both sides then keep extending one
 * segment at a time while the gap stays within `SNAP_RADIUS_SEC`. With no
 * transcript the span is only clamped. The result is clamped to the recording,
 * rounded to milliseconds, and never shorter than `MIN_CLIP_SEC`.
 *
 * This reuses the shortlist's own boundary helpers rather than duplicating
 * them: event candidates and the model door's fallback snap the same way.
 */
export function snapSpanToSentences(
  startSec: number,
  endSec: number,
  segments: readonly ShortlistSegment[],
  durationSec: number,
): { startSec: number; endSec: number } {
  let start = Number.isFinite(startSec) ? startSec : 0;
  let end = Number.isFinite(endSec) ? endSec : start + MIN_CLIP_SEC;
  if (end < start) [start, end] = [end, start];
  const transcript = segments as ShortlistSegment[];
  if (transcript.length > 0) {
    const startSegment = segmentContaining(start, transcript, "start") ?? nearestSegmentBefore(start, transcript);
    if (startSegment) start = startSegment.start;
    const endSegment = segmentContaining(end, transcript, "end") ?? nearestSegmentAfter(end, transcript);
    if (endSegment) end = endSegment.end;
    start = extendStart(start, transcript);
    end = extendEnd(end, transcript);
  }
  const limit = durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY;
  start = Math.max(0, Math.min(start, limit));
  end = Math.min(Math.max(end, start), limit);
  if (end - start < MIN_CLIP_SEC) {
    end = Math.min(start + MIN_CLIP_SEC, limit);
    if (end - start < MIN_CLIP_SEC) start = Math.max(0, end - MIN_CLIP_SEC);
  }
  return { startSec: round(start), endSec: round(end) };
}

function segmentContaining(atSec: number, segments: ShortlistSegment[], edge: "start" | "end"): ShortlistSegment | null {
  let best: ShortlistSegment | null = null;
  for (const segment of segments) {
    if (segment.start > atSec + 1e-9 || segment.end < atSec - 1e-9) continue;
    if (best === null || (edge === "start" ? segment.start < best.start : segment.end > best.end)) best = segment;
  }
  return best;
}

function nearestSegmentBefore(atSec: number, segments: ShortlistSegment[]): ShortlistSegment | null {
  let best: ShortlistSegment | null = null;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const segment of segments) {
    if (segment.end > atSec + 1e-9) continue;
    const gap = atSec - segment.end;
    if (gap > SNAP_RADIUS_SEC + 1e-9) continue;
    if (gap < bestGap || (gap === bestGap && best !== null && segment.start < best.start)) {
      best = segment;
      bestGap = gap;
    }
  }
  return best;
}

function nearestSegmentAfter(atSec: number, segments: ShortlistSegment[]): ShortlistSegment | null {
  let best: ShortlistSegment | null = null;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const segment of segments) {
    if (segment.start < atSec - 1e-9) continue;
    const gap = segment.start - atSec;
    if (gap > SNAP_RADIUS_SEC + 1e-9) continue;
    if (gap < bestGap || (gap === bestGap && best !== null && segment.end > best.end)) {
      best = segment;
      bestGap = gap;
    }
  }
  return best;
}

function extendStart(startSec: number, segments: ShortlistSegment[]): number {
  let current = startSec;
  for (let step = 0; step <= segments.length; step += 1) {
    let previous: ShortlistSegment | null = null;
    for (const segment of segments) {
      if (segment.end > current + 1e-9) continue;
      if (previous === null || segment.end > previous.end || (segment.end === previous.end && segment.start < previous.start)) {
        previous = segment;
      }
    }
    if (previous === null) break;
    if (current - previous.end > SNAP_RADIUS_SEC + 1e-9) break;
    if (previous.start >= current - 1e-9) break;
    current = previous.start;
  }
  return current;
}

function extendEnd(endSec: number, segments: ShortlistSegment[]): number {
  let current = endSec;
  for (let step = 0; step <= segments.length; step += 1) {
    let next: ShortlistSegment | null = null;
    for (const segment of segments) {
      if (segment.start < current - 1e-9) continue;
      if (next === null || segment.start < next.start || (segment.start === next.start && segment.end > next.end)) {
        next = segment;
      }
    }
    if (next === null) break;
    if (next.start - current > SNAP_RADIUS_SEC + 1e-9) break;
    if (next.end <= current + 1e-9) break;
    current = next.end;
  }
  return current;
}

function nearestSilenceEdgeBefore(atSec: number, silence: ShortlistSilence[]): number | null {
  let best: number | null = null;
  let bestGap = SNAP_RADIUS_SEC;
  for (const span of silence) {
    for (const edge of [span.start, span.end]) {
      if (edge > atSec + 1e-9) continue;
      const gap = atSec - edge;
      if (gap <= bestGap) {
        bestGap = gap;
        best = edge;
      }
    }
  }
  return best;
}

function nearestSilenceEdgeAfter(atSec: number, silence: ShortlistSilence[]): number | null {
  let best: number | null = null;
  let bestGap = SNAP_RADIUS_SEC;
  for (const span of silence) {
    for (const edge of [span.start, span.end]) {
      if (edge < atSec - 1e-9) continue;
      const gap = edge - atSec;
      if (gap <= bestGap) {
        bestGap = gap;
        best = edge;
      }
    }
  }
  return best;
}

/**
 * An event's candidates: the finished bounds whole when they fit the cap,
 * otherwise one candidate per split piece (#903 cap). Splitting happens after
 * `eventBounds`, so the cap applies to the finished event regardless of which
 * signals bridged it.
 */
function buildEventCandidates(
  cluster: ActivityCluster,
  context: BuildContext,
  momentWindows: SeedWindow[],
): ShortlistCandidate[] {
  const bounds = eventBounds(cluster, context.input);
  if (bounds.endSec - bounds.startSec <= EVENT_MAX_SEC) {
    // Today's single-candidate path, with the peak taken over the cluster as
    // before: an event at or under the cap is unchanged by #903 cap.
    return [buildEventCandidate(cluster, bounds, cluster, context, momentWindows)];
  }
  return splitEventPieces(cluster, bounds, context).map((piece) => buildEventCandidate(cluster, piece, piece, context, momentWindows));
}

function buildEventCandidate(
  cluster: ActivityCluster,
  bounds: { startSec: number; endSec: number },
  peakRange: { startSec: number; endSec: number },
  context: BuildContext,
  momentWindows: SeedWindow[],
): ShortlistCandidate {
  const peak = loudnessPeakInRange(context, peakRange.startSec, peakRange.endSec);
  const reasons = scoreWindow({
    startSec: bounds.startSec,
    endSec: bounds.endSec,
    db: peak?.db,
    peakSec: peak?.mid ?? (peakRange.startSec + peakRange.endSec) / 2,
  }, context);
  // Only the cluster's spans that actually reach this candidate: identical to
  // today's event for an unsplit event (the bounds contain the whole cluster),
  // and the piece's own signals for a split one.
  const spans = cluster.spans.filter((span) => span.endSec > bounds.startSec && span.startSec < bounds.endSec);
  const seeds: ShortlistCandidate["seeds"] = [];
  if (spans.some((span) => span.kind === "loudness")) seeds.push("loudness");
  if (spans.some((span) => span.kind === "signal")) seeds.push("signal");
  return {
    startSec: bounds.startSec,
    endSec: bounds.endSec,
    score: weightedScore(reasons),
    reasons,
    seeds,
    parts: eventParts(cluster, bounds, momentWindows),
  };
}

/* ------------------------------------------------------------------ */
/* Event length cap (#903 cap)                                         */
/* ------------------------------------------------------------------ */

/** Split finished event bounds into candidates no longer than EVENT_MAX_SEC. */
function splitEventPieces(
  cluster: ActivityCluster,
  bounds: { startSec: number; endSec: number },
  context: BuildContext,
): { startSec: number; endSec: number }[] {
  const pieces = splitRangeAtQuietestSecond({ startSec: bounds.startSec, endSec: bounds.endSec }, context);
  return mergeLowSubstancePieces(pieces, cluster, bounds, context);
}

/**
 * Recursively cut a range longer than the cap at its quietest feasible second
 * (snapped to a sentence boundary). Each cut is clamped so both pieces keep at
 * least EVENT_MIN_SUBSTANCE_SEC of span; a length over twice the cap is cut in
 * the middle third first, so neither piece is left enormous.
 */
function splitRangeAtQuietestSecond(
  range: { startSec: number; endSec: number },
  context: BuildContext,
): { startSec: number; endSec: number }[] {
  if (range.endSec - range.startSec <= EVENT_MAX_SEC) return [range];
  const split = chooseSplitSecond(range, context);
  return [
    ...splitRangeAtQuietestSecond({ startSec: range.startSec, endSec: split }, context),
    ...splitRangeAtQuietestSecond({ startSec: split, endSec: range.endSec }, context),
  ];
}

/**
 * The second to cut a longer-than-cap range at:
 *
 * - A range of at most twice the cap cuts anywhere in
 *   [end − max, start + max] and both pieces still fit.
 * - A longer range cuts in the middle third, so recursion halves the work.
 * - Either window is clamped to [start + min substance, end − min substance]
 *   so a cut never leaves a sliver.
 * - Inside that window: the quietest 1s loudness second, else the window's
 *   midpoint; then the end of the transcript segment containing or most closely
 *   preceding it, with the nearest in-window segment boundary and finally the
 *   raw second as fallbacks.
 */
function chooseSplitSecond(range: { startSec: number; endSec: number }, context: BuildContext): number {
  const length = range.endSec - range.startSec;
  let from = length > 2 * EVENT_MAX_SEC ? range.startSec + length / 3 : range.endSec - EVENT_MAX_SEC;
  let to = length > 2 * EVENT_MAX_SEC ? range.endSec - length / 3 : range.startSec + EVENT_MAX_SEC;
  from = Math.max(from, range.startSec + EVENT_MIN_SUBSTANCE_SEC);
  to = Math.min(to, range.endSec - EVENT_MIN_SUBSTANCE_SEC);
  // Defensive only: a length over the cap always leaves from < to above.
  if (!(to > from)) return (range.startSec + range.endSec) / 2;
  const second = quietestSecondInRange(context, from, to);
  return snapSplitToSentence(second, from, to, context.input.transcript);
}

/**
 * The midpoint of the quietest 1s loudness window whose midpoint falls in the
 * window; the window's midpoint when no loudness data falls there. Ties keep
 * the earliest second, so the choice is deterministic.
 */
function quietestSecondInRange(context: BuildContext, fromSec: number, toSec: number): number {
  let best: LoudnessPoint | null = null;
  for (const point of windowsInRange(context, fromSec, toSec)) {
    if (best === null || point.db < best.db) best = point;
  }
  return best?.mid ?? (fromSec + toSec) / 2;
}

/**
 * Move a split second to a sentence boundary: the end of the transcript segment
 * containing it or most closely preceding it. If that boundary is outside the
 * feasible window, the nearest segment boundary inside the window stands in;
 * with no such boundary (or no transcript) the raw second is used.
 */
function snapSplitToSentence(atSec: number, fromSec: number, toSec: number, segments: ShortlistSegment[]): number {
  if (segments.length === 0) return atSec;
  const preceding = segmentContaining(atSec, segments, "end") ?? previousSegmentBefore(atSec, segments);
  if (preceding !== null && preceding.end >= fromSec && preceding.end <= toSec) return preceding.end;
  let best: number | null = null;
  for (const segment of segments) {
    for (const boundary of [segment.start, segment.end]) {
      if (boundary < fromSec || boundary > toSec) continue;
      if (best === null || Math.abs(boundary - atSec) < Math.abs(best - atSec)) best = boundary;
    }
  }
  return best ?? atSec;
}

/**
 * Enforce the substance rule on split pieces: a piece with less than
 * EVENT_MIN_SUBSTANCE_SEC of the cluster's activity merges into its adjacent
 * piece with the greater substance (an end piece has one neighbour; a tie goes
 * to the earlier neighbour). Two explicit exceptions when the merge would
 * recreate a piece over EVENT_MAX_SEC:
 *
 * - the low-substance piece carries the finished event's loudness peak, so it
 *   stays its own candidate (the neighbour keeps its side of the cut and
 *   remains within the cap), or
 * - it does not, so the merge happens anyway and the overage is accepted —
 *   Jay's ruling is that a piece is never silently dropped.
 */
function mergeLowSubstancePieces(
  pieces: { startSec: number; endSec: number }[],
  cluster: ActivityCluster,
  bounds: { startSec: number; endSec: number },
  context: BuildContext,
): { startSec: number; endSec: number }[] {
  const peak = loudnessPeakInRange(context, bounds.startSec, bounds.endSec);
  const states = pieces.map((piece) => ({ startSec: piece.startSec, endSec: piece.endSec, keep: false }));
  for (let guard = 0; guard <= pieces.length * 2; guard += 1) {
    let lowIndex = -1;
    for (let index = 0; index < states.length; index += 1) {
      if (states[index]!.keep) continue;
      if (pieceSubstance(states[index]!, cluster) < EVENT_MIN_SUBSTANCE_SEC) {
        lowIndex = index;
        break;
      }
    }
    if (lowIndex < 0) break;
    // A lone piece has nowhere to merge; it is the whole event, so keep it.
    if (states.length === 1) {
      states[0]!.keep = true;
      continue;
    }
    const low = states[lowIndex]!;
    const left = lowIndex > 0 ? states[lowIndex - 1]! : null;
    const right = lowIndex < states.length - 1 ? states[lowIndex + 1]! : null;
    let neighbourIndex: number;
    if (left === null) neighbourIndex = lowIndex + 1;
    else if (right === null) neighbourIndex = lowIndex - 1;
    else neighbourIndex = pieceSubstance(left, cluster) >= pieceSubstance(right, cluster) ? lowIndex - 1 : lowIndex + 1;
    const neighbour = states[neighbourIndex]!;
    const mergedLength = Math.max(low.endSec, neighbour.endSec) - Math.min(low.startSec, neighbour.startSec);
    if (mergedLength > EVENT_MAX_SEC) {
      if (carriesPeak(low, peak)) {
        // Branch 1: keep the low-substance piece because it holds the peak.
        low.keep = true;
        continue;
      }
      // Branch 2: merge anyway and accept the overage (never drop a piece).
    }
    const startSec = Math.min(low.startSec, neighbour.startSec);
    const endSec = Math.max(low.endSec, neighbour.endSec);
    neighbour.startSec = startSec;
    neighbour.endSec = endSec;
    states.splice(lowIndex, 1);
  }
  return states.map((state) => ({ startSec: state.startSec, endSec: state.endSec }));
}

/** The cluster's activity time inside a piece, overlap counted once. */
function pieceSubstance(piece: { startSec: number; endSec: number }, cluster: ActivityCluster): number {
  return unionLength(cluster.spans
    .filter((span) => span.endSec > piece.startSec && span.startSec < piece.endSec)
    .map((span) => clipRange(span, piece)));
}

/** Whether the finished event's peak second falls inside this piece. */
function carriesPeak(piece: { startSec: number; endSec: number }, peak: LoudnessPoint | null): boolean {
  if (peak === null) return false;
  // Inclusive on both ends: a peak exactly on a shared split point belongs to
  // the earlier piece, which the caller visits first.
  return peak.mid >= piece.startSec && peak.mid <= piece.endSec;
}

/**
 * The event's constituent moment ranges: the moment windows whose centres fall
 * inside the bounds, clipped and unioned. With none (a pure loudness cluster and
 * no transcript), the cluster's own activity sub-spans separated by gaps > 5s
 * stand in.
 */
function eventParts(
  cluster: ActivityCluster,
  bounds: { startSec: number; endSec: number },
  momentWindows: SeedWindow[],
): { startSec: number; endSec: number }[] {
  const inside = momentWindows
    .filter((window) => {
      const centre = (window.startSec + window.endSec) / 2;
      return centre >= bounds.startSec && centre <= bounds.endSec;
    })
    .map((window) => clipRange(window, bounds));
  const momentParts = mergeRanges(inside);
  if (momentParts.length > 0) return momentParts;

  const activity = mergeRanges(cluster.spans.map((span) => clipRange(span, bounds)));
  const groups: { startSec: number; endSec: number }[] = [];
  let current: { startSec: number; endSec: number } | null = null;
  for (const range of activity) {
    if (current && range.startSec - current.endSec <= 5) {
      current.endSec = Math.max(current.endSec, range.endSec);
    } else {
      if (current) groups.push(current);
      current = { startSec: range.startSec, endSec: range.endSec };
    }
  }
  if (current) groups.push(current);
  return groups;
}

function clipRange(range: { startSec: number; endSec: number }, bounds: { startSec: number; endSec: number }): { startSec: number; endSec: number } {
  return {
    startSec: Math.max(bounds.startSec, range.startSec),
    endSec: Math.min(bounds.endSec, range.endSec),
  };
}

/** Merge overlapping or touching ranges. */
function mergeRanges(ranges: { startSec: number; endSec: number }[]): { startSec: number; endSec: number }[] {
  const sorted = ranges
    .filter((range) => range.endSec > range.startSec)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const merged: { startSec: number; endSec: number }[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.startSec <= last.endSec + 1e-9) {
      last.endSec = Math.max(last.endSec, range.endSec);
    } else {
      merged.push({ startSec: range.startSec, endSec: range.endSec });
    }
  }
  return merged;
}

/* ------------------------------------------------------------------ */
/* Scoring                                                             */
/* ------------------------------------------------------------------ */

function buildMomentCandidate(window: SeedWindow, context: BuildContext): ShortlistCandidate {
  const peak = window.db ?? loudnessPeakInRange(context, window.startSec, window.endSec)?.db;
  const reasons = scoreWindow({
    startSec: window.startSec,
    endSec: window.endSec,
    db: peak,
    peakSec: window.seedAtSec,
  }, context);
  return {
    startSec: window.startSec,
    endSec: window.endSec,
    score: weightedScore(reasons),
    reasons,
    seeds: window.seeds,
  };
}

function weightedScore(reasons: ShortlistCandidate["reasons"]): number {
  return W_LOUDNESS * reasons.loudness
    + W_SHAPE * (reasons.shape ?? 0)
    + W_CHAT * reasons.chat
    + W_EVENT * reasons.events
    + W_SCENE * (reasons.scene ?? 0)
    + W_KEYWORD * reasons.keywords;
}

function scoreWindow(span: ScoreSpan, context: BuildContext): ShortlistCandidate["reasons"] {
  const loudness = loudnessPercentile(context.loudnessByDb, span.db);
  const shape = shapeScore(span, context);
  const chat = chatSpikeAt(span, context);
  const events = eventCountAt(span, context.input.signals);
  const scene = sceneScore(span, context.input.scenes);
  const keywords = keywordHitsAt(span, context.input.transcript);
  return {
    loudness,
    shape,
    chat,
    events: Math.min(1, events / 3),
    scene,
    keywords: Math.min(1, keywords / 3),
  };
}

function loudnessPercentile(sorted: number[], seedDb: number | undefined): number {
  if (sorted.length === 0 || seedDb === undefined) return 0;
  return upperBound(sorted, seedDb) / sorted.length;
}

/** Index of the first value strictly greater than `value`. */
function upperBound(sorted: number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((sorted[mid] ?? Number.POSITIVE_INFINITY) <= value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Index of the first value at or after `value`. */
function lowerBound(points: LoudnessPoint[], value: number): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((points[mid]?.mid ?? Number.POSITIVE_INFINITY) < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Index of the first midpoint strictly greater than `value`. */
function upperBoundPoint(points: LoudnessPoint[], value: number): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((points[mid]?.mid ?? Number.POSITIVE_INFINITY) <= value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Windows whose midpoint lies in `[startSec, endSec]`. */
function windowsInRange(context: BuildContext, startSec: number, endSec: number): LoudnessPoint[] {
  if (endSec < startSec) return [];
  const from = lowerBound(context.loudnessByMid, startSec);
  const to = upperBoundPoint(context.loudnessByMid, endSec);
  return context.loudnessByMid.slice(from, to);
}

function loudnessPeakInRange(context: BuildContext, startSec: number, endSec: number): LoudnessPoint | null {
  let best: LoudnessPoint | null = null;
  for (const point of windowsInRange(context, startSec, endSec)) {
    if (best === null || point.db > best.db) best = point;
  }
  return best;
}

/**
 * Shape reward: contrast against the preceding quiet baseline, plus an arc that
 * rewards a peak rising out of and falling back to quieter material. A
 * uniformly loud span scores low on arc (#903 Part A).
 */
function shapeScore(span: ScoreSpan, context: BuildContext): number {
  if (context.loudnessByMid.length === 0) return 0;
  const peakDb = span.db ?? loudnessPeakInRange(context, span.startSec, span.endSec)?.db;
  if (peakDb === undefined) return 0;
  const length = span.endSec - span.startSec;
  if (length <= 0) return 0;

  const baselineDb = contrastBaseline(span, peakDb, context);
  const contrast = clamp01((peakDb - baselineDb) / 24);

  const firstMean = meanDbInRange(context, span.startSec, span.startSec + length / 3, peakDb);
  const lastMean = meanDbInRange(context, span.endSec - length / 3, span.endSec, peakDb);
  const arc = 0.5 * clamp01((peakDb - firstMean) / 18) + 0.5 * clamp01((peakDb - lastMean) / 18);

  return 0.6 * contrast + 0.4 * arc;
}

/**
 * The median dB of the 60s before the span. When less than 10s precedes the
 * span (or the baseline is empty), the span's own 25th-percentile dB stands in.
 */
function contrastBaseline(span: ScoreSpan, peakDb: number, context: BuildContext): number {
  const ownQuartile = (): number => {
    const values = windowsInRange(context, span.startSec, span.endSec).map((point) => point.db).sort((a, b) => a - b);
    return percentile(values, 0.25) ?? peakDb;
  };
  if (span.startSec < 10) return ownQuartile();
  const before = windowsInRange(context, span.startSec - 60, span.startSec - 1e-9).map((point) => point.db).sort((a, b) => a - b);
  if (before.length === 0) return ownQuartile();
  return medianOfSorted(before);
}

function meanDbInRange(context: BuildContext, startSec: number, endSec: number, fallback: number): number {
  const values = windowsInRange(context, startSec, endSec).map((point) => point.db);
  if (values.length === 0) return fallback;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function percentile(sorted: number[], fraction: number): number | null {
  if (sorted.length === 0) return null;
  const index = (sorted.length - 1) * fraction;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  const lowValue = sorted[low] ?? sorted[0] ?? 0;
  const highValue = sorted[high] ?? lowValue;
  return lowValue + (highValue - lowValue) * (index - low);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function sceneScore(span: ScoreSpan, scenes: number[]): number {
  const peakSec = span.peakSec;
  if (peakSec !== undefined && scenes.some((scene) => Math.abs(scene - peakSec) <= SCENE_PEAK_WINDOW_SEC)) return 1;
  if (scenes.some((scene) => scene >= span.startSec && scene <= span.endSec)) return 0.5;
  return 0;
}

function chatSpikeAt(window: { startSec: number; endSec: number }, context: BuildContext): number {
  const zs = context.bucketZs;
  if (zs.length === 0) return 0;
  const startIndex = Math.max(0, Math.floor(window.startSec / SIGNAL_BUCKET_SEC));
  const endIndex = Math.min(zs.length - 1, Math.floor(window.endSec / SIGNAL_BUCKET_SEC));
  let best = 0;
  for (let index = startIndex; index <= endIndex; index += 1) {
    const z = zs[index];
    if (z !== null && z !== undefined && z > best) best = z;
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

/* ------------------------------------------------------------------ */
/* Merge, gap, and spread selection                                    */
/* ------------------------------------------------------------------ */

/** Milliseconds-precision rounding, the precision the selection file keeps. */
function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function isEvent(candidate: ShortlistCandidate): boolean {
  return candidate.parts !== undefined;
}

/** Merge overlapping candidates. An event wins over a moment; moments keep the higher score. */
function mergeOverlapping(candidates: ShortlistCandidate[]): ShortlistCandidate[] {
  const sorted = [...candidates].sort((a, b) => a.startSec - b.startSec || b.score - a.score);
  const merged: ShortlistCandidate[] = [];
  for (const candidate of sorted) {
    const last = merged[merged.length - 1];
    if (last && candidate.startSec < last.endSec) {
      if (isEvent(candidate) && !isEvent(last)) {
        merged[merged.length - 1] = candidate;
      } else if (isEvent(candidate) === isEvent(last) && candidate.score > last.score) {
        merged[merged.length - 1] = candidate;
      }
      continue;
    }
    merged.push(candidate);
  }
  return merged;
}

/** Drop the lower-score of any pair closer than MIN_GAP_SEC. Events take precedence. */
function enforceMinGap(candidates: ShortlistCandidate[]): ShortlistCandidate[] {
  const sorted = [...candidates].sort((a, b) => {
    const aEvent = isEvent(a) ? 1 : 0;
    const bEvent = isEvent(b) ? 1 : 0;
    if (aEvent !== bEvent) return bEvent - aEvent;
    return b.score - a.score || a.startSec - b.startSec;
  });
  const kept: ShortlistCandidate[] = [];
  for (const candidate of sorted) {
    const tooClose = kept.some((other) => Math.abs(candidate.startSec - other.startSec) < MIN_GAP_SEC);
    if (!tooClose) kept.push(candidate);
  }
  return kept;
}

/** The end of the last loudness window, else the last transcript segment end. */
function streamDuration(input: ShortlistInput): number {
  let duration = 0;
  for (const window of input.loudness) {
    if (window.end > duration) duration = window.end;
  }
  if (duration > 0) return duration;
  for (const segment of input.transcript) {
    if (segment.end > duration) duration = segment.end;
  }
  return duration;
}

const SPREAD_SLICES = 6;

/**
 * Distribute the kept candidates across the stream's duration (#903 Part A).
 * Selection starts in score order; then, while an empty sixth has an unkept
 * candidate and another sixth holds two or more, the most-represented sixth's
 * lowest-scored kept candidate is swapped for the empty sixth's best unkept
 * one. Deterministic tie-breaks by startSec. At or under the cap this is a
 * no-op.
 */
function selectSpread(sorted: ShortlistCandidate[], duration: number): ShortlistCandidate[] {
  if (sorted.length <= MAX_CANDIDATES) return sorted.slice(0, MAX_CANDIDATES);
  const kept = sorted.slice(0, MAX_CANDIDATES);
  const unkept = sorted.slice(MAX_CANDIDATES);
  if (!(duration > 0)) return kept.sort((a, b) => b.score - a.score || a.startSec - b.startSec);

  const sliceWidth = duration / SPREAD_SLICES;
  const sliceOf = (candidate: ShortlistCandidate): number => {
    const index = Math.floor(candidate.startSec / sliceWidth);
    return Math.max(0, Math.min(SPREAD_SLICES - 1, index));
  };

  for (let guard = 0; guard <= SPREAD_SLICES; guard += 1) {
    const keptBySlice: ShortlistCandidate[][] = Array.from({ length: SPREAD_SLICES }, () => []);
    for (const candidate of kept) keptBySlice[sliceOf(candidate)]!.push(candidate);
    const unkeptBySlice: ShortlistCandidate[][] = Array.from({ length: SPREAD_SLICES }, () => []);
    for (const candidate of unkept) unkeptBySlice[sliceOf(candidate)]!.push(candidate);

    const emptySlices: number[] = [];
    for (let index = 0; index < SPREAD_SLICES; index += 1) {
      if (keptBySlice[index]!.length === 0 && unkeptBySlice[index]!.length > 0) emptySlices.push(index);
    }
    if (emptySlices.length === 0) break;

    let sourceSlice = -1;
    let sourceCount = 1;
    for (let index = 0; index < SPREAD_SLICES; index += 1) {
      const count = keptBySlice[index]!.length;
      if (count > sourceCount) {
        sourceCount = count;
        sourceSlice = index;
      }
    }
    if (sourceSlice < 0) break;

    const targetSlice = emptySlices[0]!;
    const victim = [...keptBySlice[sourceSlice]!].sort((a, b) => a.score - b.score || a.startSec - b.startSec)[0];
    const replacement = [...unkeptBySlice[targetSlice]!].sort((a, b) => b.score - a.score || a.startSec - b.startSec)[0];
    if (!victim || !replacement) break;

    const victimIndex = kept.indexOf(victim);
    const replacementIndex = unkept.indexOf(replacement);
    if (victimIndex < 0 || replacementIndex < 0) break;
    kept[victimIndex] = replacement;
    unkept[replacementIndex] = victim;
  }

  return kept.sort((a, b) => b.score - a.score || a.startSec - b.startSec);
}
