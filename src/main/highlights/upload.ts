/**
 * The publish (upload) half of a Highlights run (#433, Batch 1).
 *
 * - `buildUploadMetadata` is the pure, testable metadata assembly: title,
 *   description (with a full-VOD link when known), tags, and category.
 * - `UploadsProvider` is the seam the service calls; the wiring layer builds
 *   it from the YouTube desk (tokens stay inside the desk/provider boundary).
 * - `identifyVod` is the conservative own-channel VOD identification: exactly
 *   one matching upload, or a human reason. Never a guess.
 * - `readUploadSession` / `writeUploadSession` / `clearUploadSession` persist
 *   the resumable session to `<runDir>/upload.json`.
 */

import fs from "node:fs";
import path from "node:path";
import { enqueueDurableWrite } from "../../shared/durable-write";
import type { HighlightPick } from "../../shared/highlights-selection";
import type { HighlightsProposal } from "../../shared/highlights-proposal";
import type { HighlightsReview } from "../../shared/highlights-review";
import type { YoutubeOwnVideo } from "../../shared/platform/youtube-api";
import type {
  YoutubeUploadClient,
  YoutubeUploadMetadata,
  YoutubeUploadProgress,
  YoutubeUploadResult,
  YoutubeUploadSession,
} from "../../shared/platform/youtube-upload";
import { formatClipClock } from "./clips";

export const UPLOAD_SESSION_FILE = "upload.json";
export const UPLOAD_SESSION_VERSION = 1;

/** YouTube's Gaming category id. */
export const YOUTUBE_CATEGORY_GAMING = "20";

/** The image content type by file extension, used by `thumbnails.set`. */
const IMAGE_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};

/** The full-VOD link for a twitch-vod run: the bound Twitch VOD. */
export function twitchVodUrl(vodId: string): string {
  return `https://www.twitch.tv/videos/${vodId}`;
}

/** The full-VOD link for a file run: the identified YouTube VOD's watch URL. */
export function youtubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export interface UploadMetadataInput {
  /** The recording's display name (the title fallback). */
  sourceName: string;
  review: HighlightsReview;
  proposal: HighlightsProposal;
  picks: readonly HighlightPick[];
  /** The known full-VOD URL, when there is one. Omitted → no link line. */
  vodUrl?: string;
  /** The stream/game name, added as a tag when the run carries it. */
  gameName?: string;
}

/**
 * Assemble the upload metadata.
 *
 * Title fallback order (documented): the titling step's first draft when the
 * proposal has one, else the review's `reelTitleLine`, else the source name.
 *
 * Description: one line per pick (time range plus the pick's reason from the
 * selection data), then `Full VOD: <url>` when the VOD is known. No line is
 * invented when the VOD is unknown.
 */
export function buildUploadMetadata(input: UploadMetadataInput): YoutubeUploadMetadata {
  const draft = input.proposal.titling?.titles?.[0]?.trim();
  const title = (draft || input.review.reelTitleLine.trim() || input.sourceName).trim() || "Highlights";

  const reasons = input.proposal.selection?.picks ?? [];
  const lines = input.picks.map((pick, index) => {
    const range = `${formatClipClock(pick.startSec)}–${formatClipClock(pick.endSec)}`;
    const reason = reasons[index]?.reason?.trim();
    return reason ? `${range} — ${reason}` : range;
  });
  if (input.vodUrl) lines.push(`Full VOD: ${input.vodUrl}`);

  return {
    title,
    description: lines.join("\n"),
    tags: buildTags(title, input.gameName),
    categoryId: YOUTUBE_CATEGORY_GAMING,
  };
}

/** Deduped title words plus the stream/game name, within YouTube's tag limits. */
export function buildTags(title: string, gameName?: string): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const word of titleWords(title)) {
    const tag = word.slice(0, 100);
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  const game = (gameName ?? "").trim();
  if (game) {
    const tag = game.slice(0, 100);
    const key = tag.toLowerCase();
    if (!seen.has(key)) tags.push(tag);
  }
  // Total across all tags may not exceed 500 characters.
  const out: string[] = [];
  let total = 0;
  for (const tag of tags) {
    if (total + tag.length > 500) break;
    out.push(tag);
    total += tag.length;
  }
  return out;
}

function titleWords(title: string): string[] {
  return title.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0);
}

/** The conservative own-channel VOD identification result. */
export type VodIdentification =
  | { kind: "identified"; videoId: string }
  | { kind: "not-identified"; reason: string };

/** The window before the stream start an upload's publish time may fall in. */
export const VOD_WINDOW_BEFORE_MS = 15 * 60_000;
/** The window after the stream end an upload's publish time may fall in. */
export const VOD_WINDOW_AFTER_MS = 6 * 60 * 60_000;
/** How far an upload's duration may be from the run's, in seconds. */
export const VOD_DURATION_TOLERANCE_SEC = 300;

/**
 * Match the run to exactly one of the channel's own uploads, or refuse with a
 * reason. An upload is a candidate when its publish time falls inside the
 * window `[start − 15 min, end + 6 h]` and its duration is within a few
 * minutes of the run's. Exactly one candidate is identified; zero or more
 * than one is never a guess.
 */
export function identifyVod(input: {
  videos: readonly YoutubeOwnVideo[];
  startMs: number;
  durationSec: number;
}): VodIdentification {
  const windowStart = input.startMs - VOD_WINDOW_BEFORE_MS;
  const windowEnd = input.startMs + input.durationSec * 1000 + VOD_WINDOW_AFTER_MS;
  const candidates = input.videos.filter((video) => {
    if (video.publishedAtMs < windowStart || video.publishedAtMs > windowEnd) return false;
    return Math.abs(video.durationSec - input.durationSec) <= VOD_DURATION_TOLERANCE_SEC;
  });
  if (candidates.length === 1) return { kind: "identified", videoId: candidates[0].videoId };
  if (candidates.length === 0) {
    return { kind: "not-identified", reason: "No upload matches this stream's time and length, so the VOD was left alone." };
  }
  return { kind: "not-identified", reason: "Several uploads match this stream, so the VOD was not chosen for you." };
}

/** The upload provider seam the service calls. Semantics fixed; shape wired by the runtime. */
export interface UploadsProvider {
  /** Whether a sender is connected. */
  connected(): boolean;
  /** Whether a connected sender's scopes can upload. */
  canUpload(): boolean;
  /** Resumable upload of a file, resuming from `session` when present. */
  uploadFile(input: {
    filePath: string;
    metadata: YoutubeUploadMetadata;
    session?: YoutubeUploadSession | null;
    onProgress?: (progress: YoutubeUploadProgress) => void;
  }): Promise<YoutubeUploadResult>;
  /** `thumbnails.set` on a video with a local image file. */
  setThumbnail(input: { videoId: string; imagePath: string }): Promise<void>;
  /** Own-channel VOD identification: exactly one video id, or a human reason. */
  identifyVod(input: { startMs: number; durationSec: number }): Promise<VodIdentification>;
}

/** The desk/client pieces the runtime hands in; this factory adds the file I/O and the log. */
export interface UploadsProviderDeps {
  connected: () => boolean;
  canUpload: () => boolean;
  client: () => YoutubeUploadClient;
  listVideos: () => Promise<YoutubeOwnVideo[]>;
  log?: (message: string) => void;
}

/** Build the upload provider from the desk's seams, adding file I/O and logging. */
export function uploadsProvider(deps: UploadsProviderDeps): UploadsProvider {
  return {
    connected: () => deps.connected(),
    canUpload: () => deps.canUpload(),
    uploadFile: async ({ filePath, metadata, session, onProgress }) => {
      deps.log?.("youtube upload started");
      const stat = await fs.promises.stat(filePath);
      const contentType = IMAGE_MIME[path.extname(filePath).toLowerCase()] ?? "video/mp4";
      const handle = await fs.promises.open(filePath, "r");
      try {
        const result = await deps.client().uploadVideo({
          metadata,
          session: session ?? undefined,
          onProgress,
          source: {
            totalBytes: stat.size,
            contentType,
            readChunk: async (start, length) => {
              const buffer = Buffer.alloc(length);
              const { bytesRead } = await handle.read(buffer, 0, length, start);
              return new Uint8Array(buffer.subarray(0, bytesRead));
            },
          },
        });
        deps.log?.(result.ok ? "youtube upload succeeded" : `youtube upload ${result.kind}: ${result.message}`);
        return result;
      } finally {
        await handle.close();
      }
    },
    setThumbnail: async ({ videoId, imagePath }) => {
      const bytes = new Uint8Array(await fs.promises.readFile(imagePath));
      const contentType = IMAGE_MIME[path.extname(imagePath).toLowerCase()] ?? "image/jpeg";
      await deps.client().setThumbnail({ videoId, bytes, contentType });
    },
    identifyVod: async ({ startMs, durationSec }) => {
      const videos = await deps.listVideos();
      return identifyVod({ videos, startMs, durationSec });
    },
  };
}

/** The persisted resumable session, from `<runDir>/upload.json`. */
export interface UploadSessionRecord {
  version: 1;
  sessionUri: string;
  totalBytes: number;
  updatedAt: number;
  /** The uploaded video id, set the moment the upload completes (M1). */
  videoId?: string;
  /** The server-confirmed byte count, updated as chunks confirm (m3). */
  confirmedBytes?: number;
}

/** The fields the service persists as a session progresses. */
export interface UploadSessionWrite {
  sessionUri: string;
  totalBytes: number;
  confirmedBytes?: number;
  videoId?: string;
}

/** Read a persisted upload session record, or null when the file is missing or broken. */
export function readUploadSessionRecord(runDir: string): UploadSessionRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(runDir, UPLOAD_SESSION_FILE), "utf8")) as Record<string, unknown>;
    if (!parsed || parsed.version !== UPLOAD_SESSION_VERSION) return null;
    if (typeof parsed.sessionUri !== "string" || !parsed.sessionUri) return null;
    if (typeof parsed.totalBytes !== "number" || !Number.isFinite(parsed.totalBytes)) return null;
    const record: UploadSessionRecord = {
      version: UPLOAD_SESSION_VERSION,
      sessionUri: parsed.sessionUri,
      totalBytes: parsed.totalBytes,
      updatedAt: typeof parsed.updatedAt === "number" && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
    };
    if (typeof parsed.videoId === "string" && parsed.videoId) record.videoId = parsed.videoId;
    if (typeof parsed.confirmedBytes === "number" && Number.isFinite(parsed.confirmedBytes)) record.confirmedBytes = parsed.confirmedBytes;
    return record;
  } catch {
    return null;
  }
}

/** Read a persisted upload session, or null when the file is missing or broken. */
export function readUploadSession(runDir: string): YoutubeUploadSession | null {
  const record = readUploadSessionRecord(runDir);
  return record ? { sessionUri: record.sessionUri, totalBytes: record.totalBytes } : null;
}

/** Persist a resumable session as chunks confirm. */
export function writeUploadSession(runDir: string, session: UploadSessionWrite, now = Date.now()): Promise<void> {
  const record: UploadSessionRecord = {
    version: UPLOAD_SESSION_VERSION,
    sessionUri: session.sessionUri,
    totalBytes: session.totalBytes,
    updatedAt: now,
    ...(session.videoId ? { videoId: session.videoId } : {}),
    ...(session.confirmedBytes !== undefined ? { confirmedBytes: session.confirmedBytes } : {}),
  };
  return enqueueDurableWrite(path.join(runDir, UPLOAD_SESSION_FILE), Buffer.from(JSON.stringify(record)));
}

/** Delete the persisted session (on success, or when it expired). */
export async function clearUploadSession(runDir: string): Promise<void> {
  await fs.promises.rm(path.join(runDir, UPLOAD_SESSION_FILE), { force: true });
}

/** The kinds of upload refusal the renderer can act on (#433). */
export type UploadRefusalKind = "not-connected" | "needs-allow";

/** A typed refusal: not connected, or connected without the upload scope. */
export class UploadRefusalError extends Error {
  constructor(readonly kind: UploadRefusalKind, message: string) {
    super(message);
    this.name = "UploadRefusalError";
  }
}

/** The recording's duration in seconds from `<runDir>/probe.json`, or 0 when unknown. */
export function readProbeDurationSec(runDir: string): number {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(runDir, "probe.json"), "utf8")) as { durationMs?: unknown };
    const ms = typeof parsed.durationMs === "number" ? parsed.durationMs : 0;
    return ms > 0 ? ms / 1000 : 0;
  } catch {
    return 0;
  }
}
