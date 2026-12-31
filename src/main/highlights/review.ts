/**
 * `review.json` storage. The file is the review/approval state's durable home
 * beside a run's other artifacts, written with the durable-write pattern. A
 * bad file reads as a fresh draft rather than breaking the run page.
 */

import fs from "node:fs";
import path from "node:path";
import { enqueueDurableTransform } from "../../shared/durable-write";
import {
  defaultReview,
  HIGHLIGHTS_REVIEW_FILE,
  parseReview,
  type HighlightsReview,
  type HighlightsReviewView,
} from "../../shared/highlights-review";

export function reviewPath(runDir: string): string {
  return path.join(runDir, HIGHLIGHTS_REVIEW_FILE);
}

export function readReview(runDir: string): HighlightsReview {
  try {
    const parsed = parseReview(JSON.parse(fs.readFileSync(reviewPath(runDir), "utf8")));
    return parsed ?? defaultReview();
  } catch {
    return defaultReview();
  }
}

/**
 * Serialized read-modify-write of `review.json` (#775). The mutator runs inside
 * the durable-write lane's transform job, so it sees the file's lane-current
 * state — never a snapshot a caller read earlier. Every caller's field changes
 * are applied to the latest persisted review, the `updatedAt` stamp is applied,
 * and the bytes land atomically before the returned promise resolves.
 */
export async function updateReview(
  runDir: string,
  mutator: (review: HighlightsReview) => HighlightsReview,
  now = Date.now(),
): Promise<HighlightsReview> {
  let next: HighlightsReview = defaultReview();
  await enqueueDurableTransform(reviewPath(runDir), (current) => {
    next = { ...mutator(parseCurrentReview(current)), updatedAt: now };
    return Buffer.from(JSON.stringify(next));
  });
  return next;
}

/** The lane-current review bytes parsed as a review, falling back to a fresh draft. */
function parseCurrentReview(current: Buffer | null): HighlightsReview {
  if (!current) return defaultReview();
  try {
    return parseReview(JSON.parse(current.toString("utf8"))) ?? defaultReview();
  } catch {
    return defaultReview();
  }
}

const MEDIA_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

function listMp4(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith(".mp4")).sort();
  } catch {
    return [];
  }
}

/**
 * Assemble the review screen's view from the run directory. Preview names come
 * straight off disk; a missing file or folder is an empty list, so the page
 * never breaks on a half-written render.
 */
export function buildReviewView(runId: string, runDir: string, review: HighlightsReview): HighlightsReviewView {
  const reel = path.join(runDir, "reel.mp4");
  const previews = listMp4(path.join(runDir, "previews"));
  const optionA = fs.existsSync(path.join(runDir, "thumbnails", "option-a.jpg")) ? path.join(runDir, "thumbnails", "option-a.jpg") : null;
  const optionB = fs.existsSync(path.join(runDir, "thumbnails", "option-b.jpg")) ? path.join(runDir, "thumbnails", "option-b.jpg") : null;
  // The single-source VOD pair (#912). Pre-change runs have neither file and
  // no note, so the field stays absent and a caller keeps its legacy fallback.
  const vodOptionA = path.join(runDir, "thumbnails", "vod-option-a.jpg");
  const vodOptionB = path.join(runDir, "thumbnails", "vod-option-b.jpg");
  const hasVodOptions = fs.existsSync(vodOptionA) || fs.existsSync(vodOptionB) || review.thumbnailOptionsNote !== undefined;
  const vodThumbnailFiles = listVodThumbnailFiles(path.join(runDir, "thumbnails"));
  return {
    runId,
    state: review.state,
    reelTitleLine: review.reelTitleLine,
    vodTitle: review.vodTitle,
    vodTitleLine: review.vodTitleLine,
    previews,
    outputs: fs.existsSync(reel) ? { reel } : null,
    chosenThumbnail: review.chosenThumbnail ?? null,
    thumbnails: { "option-a": optionA, "option-b": optionB },
    chosenVodThumbnail: review.chosenVodThumbnail ?? null,
    chosenVodThumbnails: review.chosenVodThumbnails ?? null,
    ...(Object.keys(vodThumbnailFiles).length > 0 ? { vodThumbnailFiles } : {}),
    ...(hasVodOptions ? {
      vodThumbnailOptions: {
        "option-a": fs.existsSync(vodOptionA) ? vodOptionA : null,
        "option-b": fs.existsSync(vodOptionB) ? vodOptionB : null,
      },
    } : {}),
    thumbnailOptionsNote: review.thumbnailOptionsNote ?? null,
    publishedAt: review.publishedAt ?? null,
    publishedVideoId: review.publishedVideoId ?? null,
    vodThumbnail: review.vodThumbnail ?? null,
    vodThumbnailNote: review.vodThumbnailNote ?? null,
    vodTitleOutcome: review.vodTitleOutcome ?? null,
    vodTitleNote: review.vodTitleNote ?? null,
    vodThumbnails: review.vodThumbnails ?? null,
    reelThumbnail: review.reelThumbnail ?? null,
    reelThumbnailNote: review.reelThumbnailNote ?? null,
  };
}

/** Per-source VOD option files beside the shared reel options (#753 MS-7). */
function listVodThumbnailFiles(dir: string): Record<string, { "option-a": string | null; "option-b": string | null }> {
  const files: Record<string, { "option-a": string | null; "option-b": string | null }> = {};
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return files;
  }
  for (const name of names) {
    const match = /^vod-(.+)-(option-a|option-b)\.jpg$/.exec(name);
    if (!match) continue;
    const key = match[1];
    const option = match[2] as "option-a" | "option-b";
    const row = files[key] ?? { "option-a": null, "option-b": null };
    row[option] = name;
    files[key] = row;
  }
  return files;
}

/**
 * Read one run artifact's bytes for playback. Only files inside `previews/` or
 * `thumbnails/`, or `reel.mp4` at the run root, are served; the basename must
 * be a plain filename, so a traversal never escapes the run.
 */
export function readRunMedia(runDir: string, fileName: string): { mime: string; bytes: Uint8Array } | null {
  const base = path.basename(fileName);
  if (base !== fileName || !base) return null;
  const ext = path.extname(base).toLowerCase();
  const mime = MEDIA_MIME[ext];
  if (!mime) return null;
  const allowed: string[] = [path.join(runDir, "reel.mp4")];
  for (const sub of ["previews", "thumbnails"]) allowed.push(path.join(runDir, sub, base));
  const target = allowed.find((candidate) => path.basename(candidate) === base && fs.existsSync(candidate));
  if (!target) return null;
  try {
    return { mime, bytes: new Uint8Array(fs.readFileSync(target)) };
  } catch {
    return null;
  }
}
