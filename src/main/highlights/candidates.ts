/**
 * Assemble the desk's shortlist: the persisted candidates, each joined with
 * the transcript that overlaps its range and one cached frame at its midpoint.
 *
 * Frames are decoration. A missing recording, an ffmpeg failure, or an
 * unreadable cache file leaves `thumbnail` null and the card renders without
 * an image. Nothing here turns a thumbnail problem into a page error.
 *
 * Multi-source runs (#753 MS-6, design §6.1) additionally group the cards by
 * source, each group carrying its OWN probe duration, signals-only state, and
 * picked subtotal. A vod source's frame comes from its covering downloaded tile
 * at the in-file offset, exactly as the render plans resolve it; an unfetched
 * vod source simply has no image.
 */

import fs from "node:fs";
import path from "node:path";
import {
  transcriptExcerptFor,
  type HighlightsCandidateGroup,
  type HighlightsCandidateView,
  type HighlightsCandidatesView,
} from "../../shared/highlights-candidates";
import type { ShortlistCandidate, ShortlistSegment } from "../../shared/highlights-shortlist";
import { normalizeSourceKey, PRIMARY_SOURCE_KEY, canonicalSourceKey } from "../../shared/highlights-source-key";
import { pickIndexForCandidate, type HighlightPick } from "../../shared/highlights-selection";
import type { JobManifest, RunSource } from "../../shared/highlights";
import type { MediaRunner } from "./media";
import { sourceDisplayName } from "./source";
import { sourceArtifactDir, sourceForKey } from "./source-artifacts";
import { CLIP_MAX_SEC, CLIP_PAD_SEC, readSegmentMap } from "./clips";
import { readSelection } from "./selection";

/** Width of every frame thumbnail. Height follows the recording's aspect ratio. */
export const FRAME_WIDTH = 320;

/** ffmpeg arguments for one midpoint JPEG. `-ss` before `-i` seeks quickly. */
export function frameExtractionArgs(sourcePath: string, midSec: number, outPath: string): string[] {
  return [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    Math.max(0, midSec).toFixed(3),
    "-i",
    sourcePath,
    "-frames:v",
    "1",
    "-vf",
    `scale=${FRAME_WIDTH}:-2`,
    "-q:v",
    "4",
    outPath,
  ];
}

export interface ReadCandidatesOptions {
  runId: string;
  runDir: string;
  sources: RunSource[];
  media: MediaRunner;
  /** The manifest, when the caller has it; supplies the per-source degraded flags. */
  manifest?: JobManifest;
  log?: (message: string) => void;
}

export async function readCandidates(options: ReadCandidatesOptions): Promise<HighlightsCandidatesView> {
  const parsed = parseCandidates(readJson(path.join(options.runDir, "candidates.json")));
  const durationSec = readDurationSec(path.join(options.runDir, "probe.json"));
  const frames = path.join(options.runDir, "frames");
  const multi = options.sources.length > 1;
  // #966: a pool-assembled compilation's selection is final. Its review shows
  // exactly the seeded picks, never the wider origin list copied alongside
  // them. The candidate file stays whole for thumbnail midpoints and
  // per-source consumers; only this view model is narrowed.
  const assembled = options.manifest?.assembledFromPool === true;
  const picks = assembled || multi ? readSelection(options.runDir).picks : [];
  // The seeded set is the visible set, so an unpicked clip can be re-picked.
  // A marker written without the seed list falls back to the live selection.
  const seeds = assembled ? options.manifest?.assembledPicks ?? picks : picks;
  const candidates = assembled ? parsed.filter((candidate) => candidateIsSeed(candidate, seeds)) : parsed;
  const views: HighlightsCandidateView[] = [];
  for (const candidate of candidates) {
    const key = normalizeSourceKey(candidate.sourceKey);
    views.push(await candidateView(options, candidate, key, frames));
  }
  if (!multi) {
    return { runId: options.runId, durationSec, candidates: views };
  }
  const groups: HighlightsCandidateGroup[] = [];
  for (const runSource of options.sources) {
    const key = runSource.key;
    const sourceDir = sourceArtifactDir(options.runDir, options.sources, key);
    const sourceName = sourceDisplayName(runSource.source);
    const sourcePicks = picks.filter((pick) => normalizeSourceKey(pick.sourceKey) === key);
    const sourceSeeds = seeds.filter((pick) => normalizeSourceKey(pick.sourceKey) === key);
    // A group with no seeded pick has nothing to show on an assembled run.
    if (assembled && sourceSeeds.length === 0) continue;
    // A multi-source run persists each source's own list (MS-2). Prefer it so
    // the groups stay truthful even if the merged root is missing or partial.
    const perSourceFile = path.join(sourceDir, "candidates.json");
    const ownAll = fs.existsSync(perSourceFile)
      ? parseCandidates(readJson(perSourceFile)).map((candidate) => {
        const copy = { ...candidate };
        delete copy.sourceKey;
        const canonical = canonicalSourceKey(key);
        if (canonical) copy.sourceKey = canonical;
        return copy;
      })
      : candidates.filter((candidate) => normalizeSourceKey(candidate.sourceKey) === key);
    const own = assembled ? ownAll.filter((candidate) => candidateIsSeed(candidate, seeds)) : ownAll;
    const groupViews: HighlightsCandidateView[] = [];
    for (const candidate of own) {
      groupViews.push(await candidateView(options, candidate, key, frames));
    }
    groups.push({
      key,
      name: sourceName,
      kind: runSource.source.kind,
      durationSec: readDurationSec(path.join(sourceDir, "probe.json")),
      degraded: (options.manifest?.noTranscriptSources ?? []).includes(key),
      candidates: groupViews,
      pickedCount: groupViews.filter((candidate) => pickIndexForCandidate(candidate, sourcePicks) >= 0).length,
      pickedDurationSec: roundSeconds(sourcePicks.reduce((total, pick) => total + Math.max(0, pick.endSec - pick.startSec), 0)),
    });
  }
  return { runId: options.runId, durationSec, candidates: views.length > 0 ? views : groups.flatMap((group) => group.candidates), groups };
}

interface CandidateFrame {
  thumbnail: HighlightsCandidateView["thumbnail"];
  /** The cached frame's basename inside the run's `frames/` folder (#913 PR 2). */
  frameFile: string | null;
}

const NO_FRAME: CandidateFrame = { thumbnail: null, frameFile: null };

/** One candidate's card, resolving its frame against its own source. */
async function candidateView(
  options: ReadCandidatesOptions,
  candidate: ShortlistCandidate,
  key: string,
  frames: string,
): Promise<HighlightsCandidateView> {
  const source = sourceForKey(options.sources, key);
  const sourceDir = sourceArtifactDir(options.runDir, options.sources, key);
  const segments = parseSegments(readJson(path.join(sourceDir, "transcript.json")));
  let frame: CandidateFrame = NO_FRAME;
  if (source?.source.kind === "file") {
    frame = await frameThumbnail(options, candidate, key, source.source.path, frames);
  } else if (source?.source.kind === "twitch-vod") {
    frame = await vodTileThumbnail(options, candidate, key, sourceDir, frames);
  }
  return {
    ...candidate,
    transcript: transcriptExcerptFor(segments, candidate.startSec, candidate.endSec),
    thumbnail: frame.thumbnail,
    frameFile: frame.frameFile,
  };
}

async function frameThumbnail(
  options: ReadCandidatesOptions,
  candidate: ShortlistCandidate,
  key: string,
  sourcePath: string,
  frames: string,
): Promise<CandidateFrame> {
  const midSec = (candidate.startSec + candidate.endSec) / 2;
  const stem = key === PRIMARY_SOURCE_KEY ? "frame" : `frame-${key}`;
  const file = path.join(frames, `${stem}-${Math.round(midSec * 1000)}.jpg`);
  const cached = readBytes(file);
  if (cached) return { thumbnail: { mime: "image/jpeg", bytes: cached }, frameFile: path.basename(file) };
  try {
    fs.mkdirSync(frames, { recursive: true });
  } catch {
    return NO_FRAME;
  }
  try {
    const result = await options.media.run("ffmpeg", frameExtractionArgs(sourcePath, midSec, file));
    if (!result.ok || result.code !== 0) {
      options.log?.(`could not extract a highlights frame at ${midSec.toFixed(1)}s`);
      return NO_FRAME;
    }
  } catch {
    return NO_FRAME;
  }
  const bytes = readBytes(file);
  return bytes ? { thumbnail: { mime: "image/jpeg", bytes }, frameFile: path.basename(file) } : NO_FRAME;
}

/**
 * Resolve a vod timeline midpoint to a covering ready tile's file and its
 * in-file offset. This is the one tile-frame geometry the candidates view and
 * the per-source thumbnail generator share (#753 MS-6, MS-7): the offset is
 * the midpoint minus the clip's actual start (`vodOffsetSec − duration`). No
 * covering ready tile means no frame.
 */
export function resolveVodFrame(sourceDir: string, midSec: number): { file: string; offsetSec: number; tileId: string } | null {
  const map = readSegmentMap(sourceDir);
  const covering = Object.entries(map.segments)
    .flatMap(([id, record]) => {
      const geometry = segmentGeometry(id);
      return geometry ? [{ id, record, geometry }] : [];
    })
    .filter((item) => item.record.state === "ready" && typeof item.record.localFile === "string" && fs.existsSync(item.record.localFile))
    .filter((item) => midSec >= item.geometry.startSec && midSec <= item.geometry.endSec)
    .sort((a, b) => a.geometry.startSec - b.geometry.startSec)[0];
  if (!covering || !covering.record.localFile) return null;
  const computedDuration = Math.min(CLIP_MAX_SEC, covering.geometry.endSec - covering.geometry.startSec + 2 * CLIP_PAD_SEC);
  const durationSec = covering.record.durationSec ?? computedDuration;
  const clipStart = Math.round(covering.geometry.endSec + CLIP_PAD_SEC) - durationSec;
  const offsetSec = Math.max(0, Math.min(durationSec, midSec - clipStart));
  return { file: covering.record.localFile, offsetSec, tileId: covering.id };
}

/**
 * A vod candidate's frame from its covering downloaded tile. The in-file
 * offset is the midpoint minus the clip's actual start (`vodOffsetSec −
 * duration`), the same geometry `planPickMedia` uses to cut the pick. No
 * covering ready tile means no image, exactly as an unfetched clip run's cards
 * read today.
 */
async function vodTileThumbnail(
  options: ReadCandidatesOptions,
  candidate: ShortlistCandidate,
  key: string,
  sourceDir: string,
  frames: string,
): Promise<CandidateFrame> {
  const midSec = (candidate.startSec + candidate.endSec) / 2;
  const frame = resolveVodFrame(sourceDir, midSec);
  if (!frame) return NO_FRAME;
  const file = path.join(frames, `frame-${key}-tile-${frame.tileId}-${Math.round(midSec * 1000)}.jpg`);
  const cached = readBytes(file);
  if (cached) return { thumbnail: { mime: "image/jpeg", bytes: cached }, frameFile: path.basename(file) };
  try {
    fs.mkdirSync(frames, { recursive: true });
  } catch {
    return NO_FRAME;
  }
  try {
    const result = await options.media.run("ffmpeg", frameExtractionArgs(frame.file, frame.offsetSec, file));
    if (!result.ok || result.code !== 0) {
      options.log?.(`could not extract a tile frame at ${midSec.toFixed(1)}s`);
      return NO_FRAME;
    }
  } catch {
    return NO_FRAME;
  }
  const bytes = readBytes(file);
  return bytes ? { thumbnail: { mime: "image/jpeg", bytes }, frameFile: path.basename(file) } : NO_FRAME;
}

/** A tile id (`t<startMs>-<endMs>`) back to its coverage geometry; null for any other shape. */
function segmentGeometry(id: string): { startSec: number; endSec: number } | null {
  const match = /^t(\d+)-(\d+)$/.exec(id);
  if (!match) return null;
  const startSec = Number(match[1]) / 1000;
  const endSec = Number(match[2]) / 1000;
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) return null;
  return { startSec, endSec };
}

function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function readBytes(file: string): Uint8Array | null {
  try {
    return new Uint8Array(fs.readFileSync(file));
  } catch {
    return null;
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Whether a candidate is one of the picks a compilation was assembled from
 * (#966), matched by source key and the exact start/end seconds the seeded
 * selection saved.
 */
function candidateIsSeed(candidate: ShortlistCandidate, picks: readonly HighlightPick[]): boolean {
  const key = normalizeSourceKey(candidate.sourceKey);
  const startMs = Math.round(candidate.startSec * 1000);
  const endMs = Math.round(candidate.endSec * 1000);
  return picks.some((pick) => (
    normalizeSourceKey(pick.sourceKey) === key
    && Math.round(pick.startSec * 1000) === startMs
    && Math.round(pick.endSec * 1000) === endMs
  ));
}

function parseCandidates(value: unknown): ShortlistCandidate[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.candidates)) return [];
  const candidates: ShortlistCandidate[] = [];
  for (const item of row.candidates) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const candidate = item as Record<string, unknown>;
    const startSec = num(candidate.startSec);
    const endSec = num(candidate.endSec);
    if (startSec === null || endSec === null || endSec <= startSec) continue;
    const reasons = parseReasons(candidate.reasons);
    const seeds = Array.isArray(candidate.seeds)
      ? candidate.seeds.filter((seed): seed is "loudness" | "signal" => seed === "loudness" || seed === "signal")
      : [];
    const sourceKey = canonicalSourceKey(typeof candidate.sourceKey === "string" && candidate.sourceKey ? candidate.sourceKey : undefined);
    candidates.push({
      startSec,
      endSec,
      score: num(candidate.score) ?? 0,
      reasons,
      seeds,
      ...(sourceKey ? { sourceKey } : {}),
    });
  }
  return candidates;
}

function parseReasons(value: unknown): ShortlistCandidate["reasons"] {
  const row = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    loudness: num(row.loudness) ?? 0,
    chat: num(row.chat) ?? 0,
    events: num(row.events) ?? 0,
    keywords: num(row.keywords) ?? 0,
  };
}

function parseSegments(value: unknown): ShortlistSegment[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.segments)) return [];
  const segments: ShortlistSegment[] = [];
  for (const item of row.segments) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const segment = item as Record<string, unknown>;
    const start = num(segment.start);
    const end = num(segment.end);
    if (start === null || end === null || typeof segment.text !== "string") continue;
    segments.push({ start, end, text: segment.text, words: [] });
  }
  return segments;
}

function readDurationSec(file: string): number {
  const value = readJson(file);
  if (!value || typeof value !== "object" || Array.isArray(value)) return 0;
  const durationMs = num((value as Record<string, unknown>).durationMs);
  return durationMs !== null && durationMs > 0 ? durationMs / 1000 : 0;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
