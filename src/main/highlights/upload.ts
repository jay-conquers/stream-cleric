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
import { normalizeSourceKey } from "../../shared/highlights-source-key";
import { assertYoutubeTitle } from "../../shared/platform/youtube-broadcast";
import type { YoutubeOwnVideo, YoutubeOwnVideoScan } from "../../shared/platform/youtube-api";
import type {
  YoutubeUploadClient,
  YoutubeUploadIdentityGuard,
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

/**
 * The thumbnail retry backoff (#917). A 400 immediately after an upload is
 * YouTube's processing race; the same image set minutes later succeeds. Three
 * retries after the first attempt give it roughly two and a half minutes.
 */
export const THUMBNAIL_RETRY_DELAYS_MS = [20_000, 45_000, 90_000] as const;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
  /**
   * Every source's game name, for a multi-source run (#753 MS-7). When set it
   * supersedes `gameName`; duplicates are dropped the same way.
   */
  gameNames?: readonly string[];
  /**
   * A multi-source run's per-source groups (#753 MS-7, design §8.2). When more
   * than one source is present the description is grouped under their label
   * lines; a single source (or none) keeps today's flat description exactly.
   */
  sources?: readonly UploadMetadataSource[];
}

/** One source's grouped description input (#753 MS-7). */
export interface UploadMetadataSource {
  /** The source's stable run key, used to match reasons by (key, range). */
  key: string;
  /** The heading line for this source. */
  label: string;
  /** This source's picks, in reel order, on its own timeline. */
  picks: readonly HighlightPick[];
  /** This source's full-VOD link, when one is known. Omitted → no link line. */
  vodUrl?: string;
}

/** YouTube's description cap. */
export const YOUTUBE_DESCRIPTION_MAX = 5000;

/**
 * Assemble the upload metadata.
 *
 * Title fallback order (documented): the review's chosen VOD title when the
 * streamer picked one (#914), else the titling step's first draft, else the
 * review's `reelTitleLine`, else the source name.
 *
 * Description: one line per pick (time range plus the pick's reason from the
 * selection data), then `Full VOD: <url>` when the VOD is known. No line is
 * invented when the VOD is unknown. A multi-source run groups each source's
 * picks under that source's label line and resolves reasons by (source key,
 * range), never by position.
 */
export function buildUploadMetadata(input: UploadMetadataInput): YoutubeUploadMetadata {
  const draft = input.proposal.titling?.titles?.[0]?.trim();
  const title = (input.review.vodTitle.trim() || draft || input.review.reelTitleLine.trim() || input.sourceName).trim() || "Highlights";
  // YouTube rejects a 101-character title with an opaque 400 (#829); refuse it
  // in-app with the real limit named instead of letting the API fail later.
  assertYoutubeTitle(title);

  const sources = input.sources ?? [];
  const single = sources.length === 1 ? sources[0] : undefined;
  const description = sources.length > 1
    ? buildGroupedDescription(sources, input.proposal)
    : buildFlatDescription(single?.picks ?? input.picks, input.proposal, single?.vodUrl ?? input.vodUrl);

  return {
    title,
    description,
    tags: buildTags(title, input.gameNames ?? input.gameName),
    categoryId: YOUTUBE_CATEGORY_GAMING,
  };
}

/**
 * Today's flat description, unchanged for single-source runs. Reasons stay
 * positional. It obeys the SAME `YOUTUBE_DESCRIPTION_MAX` cap as the grouped
 * path (#829): reason text goes first, then whole pick lines, and the VOD link
 * is never dropped. If even the link alone is over the cap, assembly throws
 * rather than hand YouTube metadata it will reject.
 */
function buildFlatDescription(picks: readonly HighlightPick[], proposal: HighlightsProposal, vodUrl?: string): string {
  const reasons = proposal.selection?.picks ?? [];
  const ranges = picks.map((pick) => `${formatClipClock(pick.startSec)}–${formatClipClock(pick.endSec)}`);
  const withReasons = picks.map((_pick, index) => {
    const reason = reasons[index]?.reason?.trim();
    return reason ? `${ranges[index]} — ${reason}` : ranges[index];
  });
  const render = (lines: readonly string[]): string => {
    const out = [...lines];
    if (vodUrl) out.push(`Full VOD: ${vodUrl}`);
    return out.join("\n");
  };
  let text = render(withReasons);
  if (text.length <= YOUTUBE_DESCRIPTION_MAX) return text;
  text = render(ranges);
  if (text.length <= YOUTUBE_DESCRIPTION_MAX) return text;
  const kept = [...ranges];
  while (text.length > YOUTUBE_DESCRIPTION_MAX && kept.length > 0) {
    kept.pop();
    text = render(kept);
  }
  if (text.length > YOUTUBE_DESCRIPTION_MAX) {
    throw new Error("The VOD link alone exceeds YouTube's 5,000-character description limit, so this run cannot be published as-is.");
  }
  return text;
}

interface DescriptionSection {
  label: string;
  picks: { range: string; reason: string }[];
  vodUrl?: string;
}

/**
 * The grouped description (design §8.2): each source's label line, its pick
 * lines, then its full-VOD line. Reasons resolve by (source key, range).
 * Truncation keeps every heading and VOD line: it drops reason text first,
 * then whole pick lines from the longest sections (never the links). If the
 * headings and links alone exceed the cap, assembly throws rather than return
 * metadata YouTube would reject.
 */
function buildGroupedDescription(sources: readonly UploadMetadataSource[], proposal: HighlightsProposal): string {
  const proposed = proposal.selection?.picks ?? [];
  const sections: DescriptionSection[] = sources.map((source) => ({
    label: source.label,
    picks: source.picks.map((pick) => {
      const reason = proposed.find(
        (candidate) => normalizeSourceKey(candidate.sourceKey) === normalizeSourceKey(source.key)
          && candidate.startSec === pick.startSec
          && candidate.endSec === pick.endSec,
      )?.reason?.trim() ?? "";
      return { range: `${formatClipClock(pick.startSec)}–${formatClipClock(pick.endSec)}`, reason };
    }),
    ...(source.vodUrl ? { vodUrl: source.vodUrl } : {}),
  }));

  let text = renderDescriptionSections(sections, true);
  if (text.length <= YOUTUBE_DESCRIPTION_MAX) return text;
  // Reasons go first; every pick keeps its range.
  text = renderDescriptionSections(sections, false);
  if (text.length <= YOUTUBE_DESCRIPTION_MAX) return text;
  // Then whole pick lines, always from the longest section.
  while (text.length > YOUTUBE_DESCRIPTION_MAX) {
    const longest = longestSectionWithPicks(sections);
    if (!longest) break;
    longest.picks.pop();
    text = renderDescriptionSections(sections, false);
  }
  // Headings and VOD link lines are never dropped. If the skeleton alone is
  // over the cap, metadata that YouTube would reject must not ship silently.
  if (text.length > YOUTUBE_DESCRIPTION_MAX) {
    throw new Error("The source list alone exceeds YouTube's 5,000-character description limit, so this run cannot be published as-is.");
  }
  return text;
}

function renderDescriptionSections(sections: readonly DescriptionSection[], withReasons: boolean): string {
  return sections
    .map((section) => {
      const lines = [section.label];
      for (const pick of section.picks) lines.push(withReasons && pick.reason ? `${pick.range} — ${pick.reason}` : pick.range);
      if (section.vodUrl) lines.push(`Full VOD: ${section.vodUrl}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

function longestSectionWithPicks(sections: readonly DescriptionSection[]): DescriptionSection | null {
  let longest: DescriptionSection | null = null;
  let longestLength = -1;
  for (const section of sections) {
    if (section.picks.length === 0) continue;
    const length = renderDescriptionSections([section], false).length;
    if (length > longestLength) {
      longest = section;
      longestLength = length;
    }
  }
  return longest;
}

/** Deduped title words plus every stream/game name, within YouTube's tag limits. */
export function buildTags(title: string, gameName?: string | readonly string[]): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const word of titleWords(title)) {
    const tag = word.slice(0, 100);
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  const games = typeof gameName === "string" ? [gameName] : gameName ?? [];
  for (const game of games) {
    const name = game.trim();
    if (!name) continue;
    const tag = name.slice(0, 100);
    const key = tag.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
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
 *
 * `excludeVideoId` removes one video id from candidacy outright. A resumed
 * publish passes the run's own uploaded reel id here, so the just-uploaded
 * reel can never be mistaken for the VOD it was cut from.
 */
export function identifyVod(input: {
  videos: readonly YoutubeOwnVideo[];
  startMs: number;
  durationSec: number;
  /** A video id that can never be a candidate (the run's own reel, #791). */
  excludeVideoId?: string;
  /**
   * Whether the listing scanned every upload inside the scan bound (#826).
   * When false, a zero-candidate result says older uploads were not checked,
   * instead of claiming no upload matches.
   */
  scanComplete?: boolean;
}): VodIdentification {
  const windowStart = input.startMs - VOD_WINDOW_BEFORE_MS;
  const windowEnd = input.startMs + input.durationSec * 1000 + VOD_WINDOW_AFTER_MS;
  const candidates = input.videos.filter((video) => {
    if (input.excludeVideoId && video.videoId === input.excludeVideoId) return false;
    if (video.publishedAtMs < windowStart || video.publishedAtMs > windowEnd) return false;
    return Math.abs(video.durationSec - input.durationSec) <= VOD_DURATION_TOLERANCE_SEC;
  });
  if (candidates.length === 1) return { kind: "identified", videoId: candidates[0].videoId };
  if (candidates.length === 0) {
    if (input.scanComplete === false) {
      return {
        kind: "not-identified",
        reason: "No upload in the uploads scanned matches this stream; older uploads beyond the scan limit were not checked, so the VOD was left alone.",
      };
    }
    return { kind: "not-identified", reason: "No upload matches this stream's time and length, so the VOD was left alone." };
  }
  return { kind: "not-identified", reason: "Several uploads match this stream, so the VOD was not chosen for you." };
}

/**
 * How far before the anchor an upload's publish time may fall and still count
 * as the reel we already published (#774). The anchor is the persisted session
 * record's pre-call `updatedAt`; a little slack absorbs clock skew between the
 * app's clock and YouTube's.
 */
export const UPLOAD_RECONCILIATION_CLOCK_SLACK_MS = 5 * 60_000;

/** The result of reconciling a session-expired resume against the channel's own uploads. */
export type UploadedReelMatch =
  | { kind: "found"; videoId: string }
  | { kind: "none" }
  | { kind: "ambiguous" };

/**
 * Reconcile a session-expired upload resume by finding the reel among the
 * channel's own uploads (#774). A video matches when its title equals the
 * upload metadata's title exactly, its duration is within the existing VOD
 * duration tolerance of the reel's, and it was published at or after the anchor
 * (minus a little clock slack). Exactly one match is adopted; zero means the
 * earlier upload truly never completed; more than one is never a guess.
 */
export function findUploadedReel(input: {
  videos: readonly YoutubeOwnVideo[];
  title: string;
  durationSec: number;
  notBeforeMs: number;
}): UploadedReelMatch {
  const matches = input.videos.filter((video) => {
    if (video.title !== input.title) return false;
    if (Math.abs(video.durationSec - input.durationSec) > VOD_DURATION_TOLERANCE_SEC) return false;
    if (video.publishedAtMs < input.notBeforeMs - UPLOAD_RECONCILIATION_CLOCK_SLACK_MS) return false;
    return true;
  });
  if (matches.length === 1) return { kind: "found", videoId: matches[0].videoId };
  if (matches.length === 0) return { kind: "none" };
  return { kind: "ambiguous" };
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
    /** The identity/scopes the publish gate checked (#866). */
    guard?: YoutubeUploadIdentityGuard;
  }): Promise<YoutubeUploadResult>;
  /** `thumbnails.set` on a video with a local image file. */
  setThumbnail(input: { videoId: string; imagePath: string; guard?: YoutubeUploadIdentityGuard }): Promise<void>;
  /** Own-channel VOD identification: exactly one video id, or a human reason. */
  identifyVod(input: { startMs: number; durationSec: number; excludeVideoId?: string }): Promise<VodIdentification>;
  /** Reconcile a session-expired resume against the channel's own uploads (#774). */
  findUploadedReel(input: { title: string; durationSec: number; notBeforeMs: number }): Promise<UploadedReelMatch>;
  /** Apply rebuilt metadata to a video created by an earlier attempt (#827). */
  updateVideoMetadata?(input: { videoId: string; metadata: YoutubeUploadMetadata; guard?: YoutubeUploadIdentityGuard }): Promise<void>;
  /**
   * Read a video's current snippet so a title-only update can preserve its
   * description, tags, and category (#914 follow-up).
   */
  getVideoMetadata?(input: { videoId: string; guard?: YoutubeUploadIdentityGuard }): Promise<YoutubeUploadMetadata>;
  /** Begin a publish attempt so the uploads listing is fetched once and reused (#826). */
  beginPublish?(): void;
  /** End a publish attempt; the reused listing is released. */
  endPublish?(): void;
  /** Snapshot the identity/scopes the gate checked (#866). */
  publishGuard?(): YoutubeUploadIdentityGuard | null;
}

/** The desk/client pieces the runtime hands in; this factory adds the file I/O and the log. */
export interface UploadsProviderDeps {
  connected: () => boolean;
  canUpload: () => boolean;
  client: (guard?: YoutubeUploadIdentityGuard) => YoutubeUploadClient;
  listVideos: () => Promise<YoutubeOwnVideoScan>;
  publishGuard?: () => YoutubeUploadIdentityGuard | null;
  log?: (message: string) => void;
  /** Delays between thumbnail attempts (#917). Defaults to the real backoff. */
  thumbnailRetryDelaysMs?: readonly number[];
  /** Injectable sleep so tests run instantly (#917). */
  sleep?: (ms: number) => Promise<void>;
}

/** Build the upload provider from the desk's seams, adding file I/O and logging. */
export function uploadsProvider(deps: UploadsProviderDeps): UploadsProvider {
  // A publish attempt reuses ONE uploads listing across every source (#826).
  // Outside a publish attempt each lookup fetches fresh, as before.
  let inPublish = false;
  let publishListing: Promise<YoutubeOwnVideoScan> | null = null;
  const listing = (): Promise<YoutubeOwnVideoScan> => {
    if (!inPublish) return deps.listVideos();
    publishListing ??= deps.listVideos();
    return publishListing;
  };
  const provider: UploadsProvider = {
    connected: () => deps.connected(),
    canUpload: () => deps.canUpload(),
    uploadFile: async ({ filePath, metadata, session, onProgress, guard }) => {
      deps.log?.("youtube upload started");
      const stat = await fs.promises.stat(filePath);
      const contentType = IMAGE_MIME[path.extname(filePath).toLowerCase()] ?? "video/mp4";
      const handle = await fs.promises.open(filePath, "r");
      try {
        const result = await deps.client(guard).uploadVideo({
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
    setThumbnail: async ({ videoId, imagePath, guard }) => {
      // Read once, before any attempt: a missing or unreadable file fails
      // immediately and never spends a retry or a quota unit.
      const bytes = new Uint8Array(await fs.promises.readFile(imagePath));
      const contentType = IMAGE_MIME[path.extname(imagePath).toLowerCase()] ?? "image/jpeg";
      const delays = deps.thumbnailRetryDelaysMs ?? THUMBNAIL_RETRY_DELAYS_MS;
      const sleep = deps.sleep ?? defaultSleep;
      const attempts = delays.length + 1;
      let lastReason = "The thumbnail could not be set.";
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
          await deps.client(guard).setThumbnail({ videoId, bytes, contentType });
          deps.log?.(`thumbnail set for ${videoId} succeeded after ${attempt} attempt${attempt === 1 ? "" : "s"}`);
          return;
        } catch (err) {
          lastReason = err instanceof Error ? err.message : "The thumbnail could not be set.";
          deps.log?.(`thumbnail set attempt ${attempt} for ${videoId} failed: ${lastReason}`);
          if (attempt < attempts) await sleep(delays[attempt - 1] ?? 0);
        }
      }
      deps.log?.(`thumbnail set for ${videoId} failed after ${attempts} attempts: ${lastReason}`);
      throw new Error(lastReason);
    },
    identifyVod: async ({ startMs, durationSec, excludeVideoId }) => {
      try {
        const scan = await listing();
        return identifyVod({ videos: scan.videos, startMs, durationSec, excludeVideoId, scanComplete: scan.complete });
      } catch (err) {
        deps.log?.(`vod identification failed: ${err instanceof Error ? err.message : "unknown error"}`);
        throw err;
      }
    },
    findUploadedReel: async ({ title, durationSec, notBeforeMs }) => {
      const scan = await listing();
      return findUploadedReel({ videos: scan.videos, title, durationSec, notBeforeMs });
    },
    beginPublish: () => {
      inPublish = true;
      publishListing = null;
    },
    endPublish: () => {
      inPublish = false;
      publishListing = null;
    },
  };
  if (deps.publishGuard) provider.publishGuard = () => deps.publishGuard!();
  provider.updateVideoMetadata = async ({ videoId, metadata, guard }) => {
    await deps.client(guard).updateVideoMetadata({ videoId, metadata });
  };
  provider.getVideoMetadata = async ({ videoId, guard }) => deps.client(guard).getVideoMetadata({ videoId });
  return provider;
}

/**
 * A stable fingerprint of the metadata a resumable session was created with
 * (#827). A later attempt whose rebuilt metadata differs compares against this
 * to know it must patch the resulting video rather than silently keep the
 * original details.
 */
export function uploadMetadataFingerprint(metadata: YoutubeUploadMetadata): string {
  const text = JSON.stringify([metadata.title, metadata.description, metadata.tags, metadata.categoryId]);
  let hash = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** The persisted resumable session, from `<runDir>/upload.json`. */
export interface UploadSessionRecord {
  version: 1;
  sessionUri: string;
  totalBytes: number;
  updatedAt: number;
  /** The metadata fingerprint the session was created with (#827). */
  metadataFingerprint?: string;
  /**
   * The session's initiation time, captured once before the first upload and
   * preserved through every write (SB1 F2). Reconciliation anchors on this, not
   * the last-progress `updatedAt`.
   */
  createdAtMs?: number;
  /** The upload metadata's title, persisted from the first write onward (SB1 Q2). */
  title?: string;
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
  /** Preserved initiation time, carried through every write (SB1 F2). */
  createdAtMs?: number;
  /** The upload metadata's title, carried through every write (SB1 Q2). */
  title?: string;
  /** The metadata fingerprint the session was created with (#827). */
  metadataFingerprint?: string;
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
    if (typeof parsed.createdAtMs === "number" && Number.isFinite(parsed.createdAtMs)) record.createdAtMs = parsed.createdAtMs;
    if (typeof parsed.title === "string" && parsed.title) record.title = parsed.title;
    if (typeof parsed.metadataFingerprint === "string" && parsed.metadataFingerprint) record.metadataFingerprint = parsed.metadataFingerprint;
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
    ...(session.createdAtMs !== undefined ? { createdAtMs: session.createdAtMs } : {}),
    ...(session.title !== undefined ? { title: session.title } : {}),
    ...(session.metadataFingerprint !== undefined ? { metadataFingerprint: session.metadataFingerprint } : {}),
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
