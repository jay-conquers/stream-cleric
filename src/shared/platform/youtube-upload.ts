/**
 * The resumable upload and thumbnail client for Highlights publishing (#433).
 *
 * Google's official resumable-upload protocol:
 * https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
 *
 * - Initiate with a metadata POST and read the session URI from `Location`.
 * - Send the file in 8 MiB chunks (a multiple of the 256 KiB requirement).
 * - On a failed or interrupted chunk, query the session with a
 *   `Content-Range: bytes *&#47;<total>` query and resume from the `Range` the server
 *   reports. Confirmed-byte progress and the session URI are reported through
 *   `onProgress` so the caller can persist a resumable session.
 * - A 404 or 410 from the session URI is a distinct `session-expired` outcome,
 *   never a generic error.
 *
 * The constructor mirrors `YoutubeDataApi` (`{ token, fetchImpl, meter }`) and
 * all HTTP goes through the injected fetch. Raw tokens never leave the desk.
 */

import { YOUTUBE_QUOTA_COSTS, type YoutubeQuotaMeter } from "./youtube-quota";
import { youtubeErrorDetail } from "./youtube-api";
import { redact } from "../redact";

/** The resumable-upload endpoint. */
const UPLOAD_ENDPOINT = "https://www.googleapis.com/upload/youtube/v3/videos";

/** Chunk size: 8 MiB, which is 32 × 256 KiB — a multiple of YouTube's 256 KiB requirement. */
export const YOUTUBE_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;

/** A chunk source: the file's size and a reader for a byte range. */
export interface YoutubeUploadSource {
  totalBytes: number;
  contentType: string;
  /** Read `length` bytes starting at `start` (a byte offset into the file). */
  readChunk(start: number, length: number): Promise<Uint8Array>;
}

/** The metadata carried in the initiate POST (`part=snippet,status`). */
export interface YoutubeUploadMetadata {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
}

/** A persisted resumable session, from `<runDir>/upload.json`. */
export interface YoutubeUploadSession {
  sessionUri: string;
  totalBytes: number;
}

/**
 * The identity and scope grant a publish gate checked (#866). The upload
 * client refuses a token whose resolved channel or upload scope no longer
 * matches this snapshot, so a publish can never finish under a different
 * grant than the one it checked.
 */
export interface YoutubeUploadIdentityGuard {
  /** The channel id the gate saw for the desk (channel account) slot. */
  channelId: string;
  /** Whether that identity had the upload scope when the gate checked. */
  canUpload: boolean;
}

/**
 * How many consecutive no-progress resumes an upload attempt allows before it
 * gives up (#830). A chunk failure falls back to the status query; a session
 * the server never confirms past the same byte aborts within this budget.
 */
export const YOUTUBE_UPLOAD_MAX_STALLS = 3;

/** Confirmed-byte progress, reported after each chunk the server acknowledges. */
export interface YoutubeUploadProgress {
  confirmedBytes: number;
  totalBytes: number;
  sessionUri: string;
  /**
   * The uploaded video id, present only on the completion report (the final
   * chunk's 200/201 or a status query that finds the session already done).
   * Persisting it in the same progress write as the confirmed bytes shrinks
   * the window where the upload has completed at Google but the id is not yet
   * recorded, so a crash in that window can still reconcile (#774).
   */
  videoId?: string;
}

export type YoutubeUploadResult =
  | { ok: true; videoId: string }
  | { ok: false; kind: "session-expired"; message: string }
  | { ok: false; kind: "error"; message: string };

export class YoutubeUploadClient {
  constructor(
    private readonly deps: {
      token: () => Promise<string>;
      fetchImpl?: typeof fetch;
      meter?: YoutubeQuotaMeter;
    },
  ) {}

  /**
   * Upload a file resumably. When `session` is present the upload resumes
   * from that session URI; otherwise a fresh session is initiated. A
   * session-expired result tells the caller to drop the persisted session and
   * start over.
   */
  async uploadVideo(input: {
    metadata: YoutubeUploadMetadata;
    source: YoutubeUploadSource;
    session?: YoutubeUploadSession;
    onProgress?: (progress: YoutubeUploadProgress) => void;
  }): Promise<YoutubeUploadResult> {
    const { metadata, source, onProgress } = input;
    let sessionUri = input.session?.sessionUri ?? "";
    let confirmedBytes = 0;

    if (!sessionUri) {
      const initiated = await this.initiate(metadata, source);
      if (!initiated.ok) return initiated;
      sessionUri = initiated.sessionUri;
      confirmedBytes = 0;
      onProgress?.({ confirmedBytes, totalBytes: source.totalBytes, sessionUri });
    } else {
      // A persisted session resumes from what the server already holds, never
      // from byte 0 blind. The status query also surfaces completion (200/201)
      // and expiry (404/410).
      const status = await this.queryStatus(sessionUri, source.totalBytes);
      if (status.kind === "completed") {
        onProgress?.({ confirmedBytes: source.totalBytes, totalBytes: source.totalBytes, sessionUri, videoId: status.videoId });
        return { ok: true, videoId: status.videoId };
      }
      if (status.kind === "session-expired") {
        return { ok: false, kind: "session-expired", message: status.message };
      }
      if (status.kind === "error") {
        return { ok: false, kind: "error", message: status.message };
      }
      confirmedBytes = status.confirmedBytes;
      onProgress?.({ confirmedBytes, totalBytes: source.totalBytes, sessionUri });
    }

    // Consecutive resumes that did not move the server-confirmed byte cursor
    // (#830). A chunk timeout/network throw now falls back to the status query
    // like a 308 does; a session the server never confirms past the same byte
    // aborts inside this budget instead of looping.
    let stalls = 0;
    while (confirmedBytes < source.totalBytes) {
      const chunkLength = Math.min(YOUTUBE_UPLOAD_CHUNK_BYTES, source.totalBytes - confirmedBytes);
      const chunk = await source.readChunk(confirmedBytes, chunkLength);
      const end = confirmedBytes + chunk.length - 1;
      const result = await this.putChunk(sessionUri, chunk, confirmedBytes, end, source.totalBytes);
      if (result.status === "complete") {
        onProgress?.({ confirmedBytes: source.totalBytes, totalBytes: source.totalBytes, sessionUri, videoId: result.videoId });
        return { ok: true, videoId: result.videoId };
      }
      if (result.status === "session-expired") {
        return { ok: false, kind: "session-expired", message: result.message };
      }
      // Both a 308 and a thrown/failed chunk send go through the status query
      // (#830): resume from what the server actually holds, never from byte 0
      // and never by aborting the attempt on the first transport failure.
      const resumed = await this.queryStatus(sessionUri, source.totalBytes);
      if (resumed.kind === "session-expired") {
        return { ok: false, kind: "session-expired", message: resumed.message };
      }
      if (resumed.kind === "error") {
        return { ok: false, kind: "error", message: resumed.message };
      }
      if (resumed.kind === "completed") {
        onProgress?.({ confirmedBytes: source.totalBytes, totalBytes: source.totalBytes, sessionUri, videoId: resumed.videoId });
        return { ok: true, videoId: resumed.videoId };
      }
      const next = resumed.confirmedBytes;
      if (next <= confirmedBytes) {
        stalls += 1;
        if (stalls >= YOUTUBE_UPLOAD_MAX_STALLS) {
          return { ok: false, kind: "error", message: "The upload made no progress. It may need to start over." };
        }
        continue;
      }
      stalls = 0;
      confirmedBytes = next;
      onProgress?.({ confirmedBytes, totalBytes: source.totalBytes, sessionUri });
      continue;
    }

    // The source reported a total but produced fewer bytes than expected.
    return { ok: false, kind: "error", message: "The upload source ended before the file was complete." };
  }

  /** Set a video's thumbnail. The image content type is decided by its file extension. */
  async setThumbnail(input: { videoId: string; bytes: Uint8Array; contentType: string }): Promise<void> {
    this.deps.meter?.add(YOUTUBE_QUOTA_COSTS.thumbnailsSet);
    const token = await this.deps.token();
    // thumbnails.set carries raw image bytes, so it goes to the media-upload
    // host (`/upload/...`); the plain data host only serves JSON requests (#936).
    const url = new URL("https://www.googleapis.com/upload/youtube/v3/thumbnails/set");
    url.searchParams.set("videoId", input.videoId);
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": input.contentType,
        },
        body: input.bytes as unknown as BodyInit,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new Error(`The thumbnail could not be uploaded: ${redact(err instanceof Error ? err.message : "network")}`);
    }
    if (!response.ok) {
      const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const parsed = youtubeErrorDetail(json);
      const detail = redact(parsed.message || parsed.reason).trim();
      throw new Error(detail
        ? `YouTube refused the thumbnail (HTTP ${response.status}): ${detail}`
        : `YouTube refused the thumbnail (HTTP ${response.status}).`);
    }
  }

  /** Initiate a resumable session; the session URI is the `Location` header. */
  private async initiate(
    metadata: YoutubeUploadMetadata,
    source: YoutubeUploadSource,
  ): Promise<{ ok: true; sessionUri: string } | { ok: false; kind: "error"; message: string }> {
    this.deps.meter?.add(YOUTUBE_QUOTA_COSTS.videosInsert);
    const token = await this.deps.token();
    const url = new URL(UPLOAD_ENDPOINT);
    url.searchParams.set("uploadType", "resumable");
    url.searchParams.set("part", "snippet,status");
    const body = {
      snippet: {
        title: metadata.title,
        description: metadata.description,
        tags: metadata.tags,
        categoryId: metadata.categoryId,
      },
      status: { privacyStatus: "public" },
    };
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-Upload-Content-Type": source.contentType,
          "X-Upload-Content-Length": String(source.totalBytes),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      return { ok: false, kind: "error", message: `The upload could not be started: ${redact(err instanceof Error ? err.message : "network")}` };
    }
    if (!response.ok) {
      return { ok: false, kind: "error", message: `YouTube refused to start the upload (HTTP ${response.status}).` };
    }
    const location = response.headers.get("location");
    if (!location) {
      return { ok: false, kind: "error", message: "YouTube did not return an upload session." };
    }
    return { ok: true, sessionUri: location };
  }

  /** PUT one chunk. 200/201 completes the upload; 308 means the server wants more. */
  private async putChunk(
    sessionUri: string,
    chunk: Uint8Array,
    start: number,
    end: number,
    total: number,
  ): Promise<
    | { status: "complete"; videoId: string }
    | { status: "interrupted" }
    | { status: "session-expired"; message: string }
    | { status: "error"; message: string }
  > {
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(sessionUri, {
        method: "PUT",
        headers: {
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Content-Length": String(chunk.length),
        },
        body: chunk as unknown as BodyInit,
        signal: AbortSignal.timeout(300_000),
      });
    } catch (err) {
      return { status: "error", message: `The upload chunk failed: ${redact(err instanceof Error ? err.message : "network")}` };
    }
    if (response.status === 200 || response.status === 201) {
      const videoId = await this.readVideoId(response);
      if (!videoId) return { status: "error", message: "The upload finished but no video id could be read." };
      return { status: "complete", videoId };
    }
    if (response.status === 308) {
      return { status: "interrupted" };
    }
    if (response.status === 404 || response.status === 410) {
      return { status: "session-expired", message: "The upload session expired. It will be restarted." };
    }
    return { status: "error", message: `YouTube refused the upload chunk (HTTP ${response.status}).` };
  }

  /**
   * Query how many bytes the server already holds, or detect a completed or
   * dead session. A network/fetch failure is a generic error (the persisted
   * session survives for the next retry), never `session-expired`; only a 404
   * or 410 means expired. A 200/201 means the upload already completed.
   */
  private async queryStatus(
    sessionUri: string,
    total: number,
  ): Promise<
    | { kind: "completed"; videoId: string }
    | { kind: "confirmed"; confirmedBytes: number }
    | { kind: "session-expired"; message: string }
    | { kind: "error"; message: string }
  > {
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(sessionUri, {
        method: "PUT",
        headers: {
          "Content-Range": `bytes */${total}`,
          "Content-Length": "0",
        },
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      return { kind: "error", message: `The upload session could not be resumed: ${redact(err instanceof Error ? err.message : "network")}` };
    }
    if (response.status === 404 || response.status === 410) {
      return { kind: "session-expired", message: "The upload session expired. It will be restarted." };
    }
    if (response.status === 200 || response.status === 201) {
      const videoId = await this.readVideoId(response);
      if (!videoId) return { kind: "error", message: "The upload finished but no video id could be read." };
      return { kind: "completed", videoId };
    }
    // Only the protocol's own resume-incomplete response may move the cursor
    // (#828). A 403/5xx from the status query is an attempt failure, never
    // "0 bytes confirmed": treating it as zero would resend from byte 0 and
    // can trip the no-progress abort on a healthy session.
    if (response.status !== 308) {
      return { kind: "error", message: `The upload session could not be resumed (HTTP ${response.status}).` };
    }
    const range = response.headers.get("range");
    return { kind: "confirmed", confirmedBytes: parseRangeEnd(range) };
  }

  /**
   * Read an existing video's snippet (#914 follow-up). A `videos.update`
   * replaces the whole snippet, so applying a title to the source VOD must
   * first read its current description, tags, and category and carry them
   * through unchanged. Uses the same token getter, including the publish
   * identity guard (#866).
   */
  async getVideoMetadata(input: { videoId: string }): Promise<YoutubeUploadMetadata> {
    this.deps.meter?.add(YOUTUBE_QUOTA_COSTS.videosList);
    const token = await this.deps.token();
    const url = new URL("https://www.googleapis.com/youtube/v3/videos");
    url.searchParams.set("part", "snippet");
    url.searchParams.set("id", input.videoId);
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new Error(`The VOD's current details could not be read: ${redact(err instanceof Error ? err.message : "network")}`);
    }
    if (!response.ok) {
      throw new Error(`YouTube refused the VOD's current details (HTTP ${response.status}).`);
    }
    const json = (await response.json().catch(() => ({}))) as {
      items?: Array<{ snippet?: Record<string, unknown> }>;
    };
    const snippet = json.items?.[0]?.snippet;
    if (!snippet) throw new Error("YouTube did not return the VOD's current details.");
    return {
      title: typeof snippet.title === "string" ? snippet.title : "",
      description: typeof snippet.description === "string" ? snippet.description : "",
      tags: Array.isArray(snippet.tags) ? snippet.tags.filter((tag): tag is string => typeof tag === "string") : [],
      categoryId: typeof snippet.categoryId === "string" ? snippet.categoryId : "",
    };
  }

  /**
   * Apply rebuilt metadata to an already-created video (#827). A resumed
   * resumable session cannot change the metadata its initiate request carried,
   * so after the upload completes (or is adopted) the caller patches the
   * snippet with `videos.update`. Uses the same token getter, including the
   * publish identity guard (#866).
   */
  async updateVideoMetadata(input: { videoId: string; metadata: YoutubeUploadMetadata }): Promise<void> {
    this.deps.meter?.add(YOUTUBE_QUOTA_COSTS.videosUpdate);
    const token = await this.deps.token();
    const url = new URL("https://www.googleapis.com/youtube/v3/videos");
    url.searchParams.set("part", "snippet");
    const body = {
      id: input.videoId,
      snippet: {
        title: input.metadata.title,
        description: input.metadata.description,
        tags: input.metadata.tags,
        categoryId: input.metadata.categoryId,
      },
    };
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new Error(`The updated video details could not be sent: ${redact(err instanceof Error ? err.message : "network")}`);
    }
    if (!response.ok) {
      throw new Error(`YouTube refused the updated video details (HTTP ${response.status}).`);
    }
  }

  private async readVideoId(response: Response): Promise<string> {
    try {
      const json = (await response.json()) as { id?: string };
      return typeof json.id === "string" && json.id ? json.id : "";
    } catch {
      return "";
    }
  }
}

/** `bytes=0-8388607` → 8388608 (the next byte to send). Unknown → 0. */
export function parseRangeEnd(range: string | null): number {
  if (!range) return 0;
  const match = /bytes(?:=|\s)\d+-(\d+)/i.exec(range);
  if (!match) return 0;
  const end = Number(match[1]);
  return Number.isFinite(end) && end >= 0 ? end + 1 : 0;
}
