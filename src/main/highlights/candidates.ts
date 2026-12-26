/**
 * Assemble the desk's shortlist: the persisted candidates, each joined with
 * the transcript that overlaps its range and one cached frame at its midpoint.
 *
 * Frames are decoration. A missing recording, an ffmpeg failure, or an
 * unreadable cache file leaves `thumbnail` null and the card renders without
 * an image. Nothing here turns a thumbnail problem into a page error.
 */

import fs from "node:fs";
import path from "node:path";
import { transcriptExcerptFor, type HighlightsCandidateView, type HighlightsCandidatesView } from "../../shared/highlights-candidates";
import type { ShortlistCandidate, ShortlistSegment } from "../../shared/highlights-shortlist";
import { normalizeSourceKey, PRIMARY_SOURCE_KEY, canonicalSourceKey } from "../../shared/highlights-source-key";
import type { RunSource } from "../../shared/highlights";
import type { MediaRunner } from "./media";
import { sourceArtifactDir, sourceForKey } from "./source-artifacts";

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
  log?: (message: string) => void;
}

export async function readCandidates(options: ReadCandidatesOptions): Promise<HighlightsCandidatesView> {
  const candidates = parseCandidates(readJson(path.join(options.runDir, "candidates.json")));
  const durationSec = readDurationSec(path.join(options.runDir, "probe.json"));
  const frames = path.join(options.runDir, "frames");
  const views: HighlightsCandidateView[] = [];
  for (const candidate of candidates) {
    const key = normalizeSourceKey(candidate.sourceKey);
    const source = sourceForKey(options.sources, key);
    const sourceDir = sourceArtifactDir(options.runDir, options.sources, key);
    const segments = parseSegments(readJson(path.join(sourceDir, "transcript.json")));
    const sourcePath = source?.source.kind === "file" ? source.source.path : "";
    views.push({
      ...candidate,
      transcript: transcriptExcerptFor(segments, candidate.startSec, candidate.endSec),
      thumbnail: sourcePath ? await frameThumbnail(options, candidate, key, sourcePath, frames) : null,
    });
  }
  return { runId: options.runId, durationSec, candidates: views };
}

async function frameThumbnail(
  options: ReadCandidatesOptions,
  candidate: ShortlistCandidate,
  key: string,
  sourcePath: string,
  frames: string,
): Promise<HighlightsCandidateView["thumbnail"]> {
  const midSec = (candidate.startSec + candidate.endSec) / 2;
  const stem = key === PRIMARY_SOURCE_KEY ? "frame" : `frame-${key}`;
  const file = path.join(frames, `${stem}-${Math.round(midSec * 1000)}.jpg`);
  const cached = readBytes(file);
  if (cached) return { mime: "image/jpeg", bytes: cached };
  try {
    fs.mkdirSync(frames, { recursive: true });
  } catch {
    return null;
  }
  try {
    const result = await options.media.run("ffmpeg", frameExtractionArgs(sourcePath, midSec, file));
    if (!result.ok || result.code !== 0) {
      options.log?.(`could not extract a highlights frame at ${midSec.toFixed(1)}s`);
      return null;
    }
  } catch {
    return null;
  }
  const bytes = readBytes(file);
  return bytes ? { mime: "image/jpeg", bytes } : null;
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
