import { redact } from "../redact";
import type { NormalizedChatMessage } from "./types";
import { normalizeYoutubeLiveChatItem } from "./normalize";
import {
  assertYoutubeTitle,
  buildYoutubeBroadcastTitleUpdate,
  pickEditableBroadcast,
  youtubeResourceId,
  YOUTUBE_TITLE_RELOGIN,
  type YoutubeEditableBroadcast,
} from "./youtube-broadcast";
import { YOUTUBE_QUOTA_COSTS, youtubeQuotaAllowsRead, type YoutubeQuotaMeter } from "./youtube-quota";
import { memberTotal } from "../optional-counts";
import { readChannelSubscriberCount, readLiveStreamingViewers, type LiveStreamingViewers } from "../parsers/youtube";
import { asRecord } from "../record";

const API = "https://www.googleapis.com/youtube/v3";

/** One uploads page (YouTube's list-call maximum, used by `playlistItems` and `videos`). */
export const YOUTUBE_UPLOADS_PAGE_SIZE = 50;
/**
 * The scan bound for VOD identification (#826): 10 pages × 50 = 500 uploads.
 * Recent streams are normally covered by the first page; the bound exists so
 * an unusual upload volume cannot make identification spend unbounded quota.
 * When it is reached with more pages remaining, the reason says older uploads
 * were not checked rather than claiming no upload matches.
 */
export const YOUTUBE_UPLOADS_MAX_PAGES = 10;

/**
 * `myChannel()` found an approved Google identity with no YouTube channel.
 * A Brand Account channel is hidden from the email identity, so the login
 * has to be started again from Google's account chooser.
 */
export const YOUTUBE_NO_CHANNEL_MESSAGE =
  "Google approved an identity that has no YouTube channel. If your channel is a Brand Account, start again and choose the Brand Account (your channel name) in Google's account chooser instead of your email identity.";

export class YoutubeApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    readonly detail = "",
  ) {
    super(publicMessage(status, reason, detail));
  }
}

export interface BroadcastCandidate {
  videoId: string;
  title: string;
  liveChatId: string;
  /** Empty when the payload did not include status.lifeCycleStatus. */
  life: string;
}

/**
 * Choose the broadcast that can take a chat message.
 * Upcoming, ready, testing, and completed rows often still have a liveChatId,
 * and posting to those returns HTTP 400. A live row wins over an earlier stale one.
 * When nothing says it is live, rows with no lifecycle are kept so older payloads still work.
 */
export function pickLiveBroadcast(items: unknown[], preferredVideoId?: string): YoutubeBroadcast | null {
  const rows = items.map(parseBroadcast).filter((row): row is BroadcastCandidate => row !== null);
  const live = rows.filter((row) => row.life === "live");
  const candidates = live.length > 0 ? live : rows.filter((row) => row.life === "");
  const preferred = preferredVideoId?.trim();
  const match = preferred ? candidates.find((row) => row.videoId === preferred) : undefined;
  const picked = match ?? candidates[0];
  if (!picked) return null;
  return { videoId: picked.videoId, title: picked.title, liveChatId: picked.liveChatId };
}

function parseBroadcast(item: unknown): BroadcastCandidate | null {
  const row = asRecord(item);
  const snippet = asRecord(row?.snippet);
  const liveChatId = text(snippet?.liveChatId);
  const videoId = text(row?.id);
  if (!liveChatId || !videoId) return null;
  const life = text(asRecord(row?.status)?.lifeCycleStatus).toLowerCase();
  return { videoId, title: text(snippet?.title), liveChatId, life };
}

export interface YoutubeBroadcast {
  videoId: string;
  title: string;
  liveChatId: string;
}

/** One row from liveBroadcasts.list. Profile and stream keys are not read. */
export interface YoutubeLiveSnapshot {
  id: string;
  title: string;
  channelId: string;
  life: string;
  actualStartTime: string;
  actualEndTime: string;
}

/** liveBroadcasts.list item. A missing id is not a broadcast. */
export function parseYoutubeLiveBroadcast(item: unknown): YoutubeLiveSnapshot | null {
  const row = asRecord(item);
  if (!row || Array.isArray(item)) return null;
  const id = text(row.id);
  if (!id) return null;
  const snippet = asRecord(row.snippet);
  return {
    id,
    title: text(snippet?.title).slice(0, 200),
    channelId: text(snippet?.channelId),
    life: text(asRecord(row.status)?.lifeCycleStatus).toLowerCase(),
    actualStartTime: text(snippet?.actualStartTime),
    actualEndTime: text(snippet?.actualEndTime),
  };
}

export interface YoutubeChatPage {
  messages: NormalizedChatMessage[];
  pollingIntervalMillis: number | null;
  nextPageToken: string;
  offline: boolean;
}

export interface YoutubeChannelIdentity {
  channelId: string;
  title: string;
}

/** One own upload, for VOD identification (#433). */
export interface YoutubeOwnVideo {
  videoId: string;
  publishedAtMs: number;
  durationSec: number;
  /** The upload's snippet title, used to reconcile a resumed publish (#774). */
  title: string;
}

/** One uploads listing: the videos read, and whether the scan reached the end of the channel's uploads. */
export interface YoutubeOwnVideoScan {
  videos: YoutubeOwnVideo[];
  /**
   * True when every page inside the scan bound was read (nothing was skipped).
   * False means older uploads exist beyond the bound and were not checked.
   */
  complete: boolean;
}

/** `channels.list` statistics. `refused` is HTTP 403. `skipped` spent no units. */
export type ChannelSubscriberRead =
  | { status: "ok"; count: number | null }
  | { status: "skipped" }
  | { status: "refused" };

/**
 * `members.list`. `ok` is pageInfo.totalResults only.
 * `refused` is HTTP 403 or memberships not enabled, and the hourly timer does not retry it.
 * `absent` is a body with no totalResults. `retry` keeps the last number.
 * `skipped` spent no units.
 */
export type ChannelMemberRead =
  | { status: "ok"; count: number }
  | { status: "absent" }
  | { status: "retry" }
  | { status: "skipped" }
  | { status: "refused" };

/**
 * One filter for `liveBroadcasts.list`. YouTube rejects a request that sets more than one of
 * `broadcastStatus`, `id`, and `mine`.
 * https://developers.google.com/youtube/v3/live/docs/liveBroadcasts/list
 *
 * An authorized `broadcastStatus` call is already limited to the signed-in channel, so `mine`
 * is not sent with it. `mine` on its own would also return completed broadcasts and can hide
 * the live one behind pagination.
 */
export type YoutubeBroadcastListFilter =
  | { readonly id: string }
  | { readonly broadcastStatus: "active" | "upcoming" | "completed" | "all" };

export function youtubeBroadcastListQuery(filter: YoutubeBroadcastListFilter): Record<string, string> {
  const id = "id" in filter ? filter.id.trim() : "";
  const broadcastStatus = "broadcastStatus" in filter ? filter.broadcastStatus : "";
  if (id && broadcastStatus) throw new Error("liveBroadcasts.list accepts exactly one of broadcastStatus, id, or mine.");
  if (id) return { id };
  if (broadcastStatus) return { broadcastStatus };
  throw new Error("liveBroadcasts.list accepts exactly one of broadcastStatus, id, or mine.");
}

function assertOneBroadcastFilter(query: Record<string, string>): void {
  const chosen = ["broadcastStatus", "id", "mine"].filter((key) => query[key]);
  if (chosen.length !== 1) throw new Error("liveBroadcasts.list accepts exactly one of broadcastStatus, id, or mine.");
}

export class YoutubeDataApi {
  constructor(
    private readonly deps: {
      token: () => Promise<string>;
      fetchImpl?: typeof fetch;
      meter?: YoutubeQuotaMeter;
    },
  ) {}

  /**
   * One list for a known video, then the active list, then upcoming.
   * Called when the streamer saves a title. Nothing polls this.
   * Each list sends exactly one filter.
   */
  async findEditableBroadcast(preferredVideoId?: string): Promise<YoutubeEditableBroadcast | null> {
    const preferred = youtubeResourceId(preferredVideoId);
    if (preferred) {
      const rows = await this.listBroadcastItems("snippet,status,contentDetails", { id: preferred });
      const picked = pickEditableBroadcast(rows, preferred);
      if (picked?.id === preferred) return picked;
    }
    const active = pickEditableBroadcast(await this.listBroadcastItems("snippet,status,contentDetails", { broadcastStatus: "active" }));
    if (active) return active;
    return pickEditableBroadcast(await this.listBroadcastItems("snippet,status,contentDetails", { broadcastStatus: "upcoming" }));
  }

  /**
   * Fetch the broadcast, then PUT liveBroadcasts with the same snippet and a new title.
   * The list is 1 unit. The update is 50. Description is not changed.
   */
  async updateLiveTitle(title: string, preferredVideoId?: string): Promise<void> {
    assertYoutubeTitle(title);
    const broadcast = await this.findEditableBroadcast(preferredVideoId);
    if (!broadcast) throw new Error("No active or upcoming YouTube live stream to update.");
    const update = buildYoutubeBroadcastTitleUpdate(broadcast, title);
    try {
      await this.request("PUT", "/liveBroadcasts", YOUTUBE_QUOTA_COSTS.liveBroadcastsUpdate, { part: update.part }, update.body);
    } catch (err) {
      if (err instanceof YoutubeApiError && err.reason === "insufficientPermissions") throw new Error(YOUTUBE_TITLE_RELOGIN);
      throw err;
    }
  }

  /**
   * Broadcasts the signed-in channel has in progress. One list call, 1 quota unit.
   * An empty list means nothing is live. That is not an error.
   * Callers decide which lifeCycleStatus counts as on air.
   */
  async listOwnLiveBroadcasts(): Promise<YoutubeLiveSnapshot[]> {
    const rows: YoutubeLiveSnapshot[] = [];
    for (const item of await this.listBroadcastItems("snippet,status", { broadcastStatus: "active" })) {
      const parsed = parseYoutubeLiveBroadcast(item);
      if (parsed) rows.push(parsed);
    }
    return rows;
  }

  async listActiveBroadcast(preferredVideoId?: string): Promise<YoutubeBroadcast | null> {
    const items = await this.listBroadcastItems("snippet,status", { broadcastStatus: "active" });
    return pickLiveBroadcast(items, preferredVideoId);
  }

  /**
   * Concurrent viewers for a live video. One `videos.list` call (1 quota unit),
   * and `actualStartTime` from that same item.
   * Skipped, with no request, when the quota meter is low, backing off, or used up.
   * `ended` is set when the broadcast has `actualEndTime`. A missing count is not zero.
   */
  async concurrentViewers(videoId: string): Promise<LiveStreamingViewers> {
    const id = videoId.trim();
    if (!id) return { count: null, ended: true, startedAt: null };
    if (this.deps.meter && !youtubeQuotaAllowsRead(this.deps.meter.snapshot())) {
      return { count: null, ended: false, startedAt: null, skipped: true };
    }
    const json = await this.request("GET", "/videos", YOUTUBE_QUOTA_COSTS.videosList, {
      part: "liveStreamingDetails",
      id,
    });
    const row = arrayOf(json.items)[0];
    if (!row) return { count: null, ended: false, startedAt: null };
    return readLiveStreamingViewers(row);
  }

  /**
   * Subscriber count for the signed-in channel. One `channels.list` of `statistics` (1 unit).
   * A 403 is a refusal: the caller leaves the count absent and does not retry on the timer.
   * No new scope is requested. The channel id in the body is not returned.
   */
  async channelSubscriberCount(): Promise<ChannelSubscriberRead> {
    if (this.deps.meter && !youtubeQuotaAllowsRead(this.deps.meter.snapshot())) return { status: "skipped" };
    try {
      const json = await this.request("GET", "/channels", YOUTUBE_QUOTA_COSTS.channelsList, {
        part: "statistics",
        mine: "true",
        maxResults: "1",
      });
      return { status: "ok", count: readChannelSubscriberCount(json) };
    } catch (err) {
      if (err instanceof YoutubeApiError && err.status === 403) return { status: "refused" };
      throw err;
    }
  }

  /**
   * Member count for the signed-in channel. One `members.list` page (1 unit).
   * Only `pageInfo.totalResults` is kept. Member rows are not returned.
   * A 403 is a refusal: the caller does not arm another hourly read.
   */
  async channelMemberCount(): Promise<ChannelMemberRead> {
    if (this.deps.meter && !youtubeQuotaAllowsRead(this.deps.meter.snapshot())) return { status: "skipped" };
    try {
      const json = await this.request("GET", "/members", YOUTUBE_QUOTA_COSTS.membersList, {
        part: "snippet",
        maxResults: "1",
      });
      const count = memberTotal(json);
      if (count === null) return { status: "absent" };
      return { status: "ok", count };
    } catch (err) {
      if (!(err instanceof YoutubeApiError)) return { status: "retry" };
      if (err.status === 429 || err.status >= 500 || isQuotaError(err)) return { status: "retry" };
      if (err.status === 403 || /membership/i.test(`${err.reason} ${err.detail}`)) return { status: "refused" };
      return { status: "retry" };
    }
  }

  async liveChatForVideo(videoId: string): Promise<YoutubeBroadcast | null> {
    const id = videoId.trim();
    if (!id) return null;
    const json = await this.request("GET", "/videos", YOUTUBE_QUOTA_COSTS.videosList, {
      part: "snippet,liveStreamingDetails",
      id,
    });
    const row = asRecord(arrayOf(json.items)[0]);
    const details = asRecord(row?.liveStreamingDetails);
    const liveChatId = text(details?.activeLiveChatId);
    if (!liveChatId) return null;
    const snippet = asRecord(row?.snippet);
    return { videoId: id, title: text(snippet?.title), liveChatId };
  }

  async listMessages(liveChatId: string, pageToken: string): Promise<YoutubeChatPage> {
    const query: Record<string, string> = {
      part: "snippet,authorDetails",
      liveChatId,
      maxResults: "500",
    };
    if (pageToken) query.pageToken = pageToken;
    const json = await this.request("GET", "/liveChat/messages", YOUTUBE_QUOTA_COSTS.liveChatMessagesList, query);
    const messages: NormalizedChatMessage[] = [];
    for (const item of arrayOf(json.items)) {
      const normalized = normalizeYoutubeLiveChatItem(item, liveChatId);
      if (normalized) messages.push(normalized);
    }
    const offline = text(json.offlineAt).length > 0;
    return {
      messages,
      pollingIntervalMillis: numberOrNull(json.pollingIntervalMillis),
      nextPageToken: text(json.nextPageToken),
      offline,
    };
  }

  async insertMessage(liveChatId: string, message: string): Promise<void> {
    const messageText = message.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!messageText) return;
    await this.request(
      "POST",
      "/liveChat/messages",
      YOUTUBE_QUOTA_COSTS.liveChatMessagesInsert,
      { part: "snippet" },
      {
        snippet: {
          liveChatId,
          type: "textMessageEvent",
          textMessageDetails: { messageText },
        },
      },
    );
  }

  async deleteMessage(messageId: string): Promise<void> {
    if (!messageId) return;
    await this.request("DELETE", "/liveChat/messages", YOUTUBE_QUOTA_COSTS.liveChatMessagesDelete, { id: messageId });
  }

  /** Temporary ban when seconds is set. Permanent ban when it is null. Returns the ban id. */
  async banUser(liveChatId: string, channelId: string, seconds: number | null): Promise<string> {
    const snippet: Record<string, unknown> = {
      liveChatId,
      type: seconds === null ? "permanent" : "temporary",
      bannedUserDetails: { channelId },
    };
    if (seconds !== null) snippet.banDurationSeconds = Math.min(1_209_600, Math.max(1, Math.round(seconds)));
    const json = await this.request("POST", "/liveChat/bans", YOUTUBE_QUOTA_COSTS.liveChatBansInsert, { part: "snippet" }, { snippet });
    return text(json.id);
  }

  async unban(banId: string): Promise<void> {
    if (!banId) throw new YoutubeApiError(400, "banNotTracked");
    await this.request("DELETE", "/liveChat/bans", YOUTUBE_QUOTA_COSTS.liveChatBansDelete, { id: banId });
  }

  async myChannel(): Promise<YoutubeChannelIdentity> {
    const json = await this.request("GET", "/channels", YOUTUBE_QUOTA_COSTS.channelsList, {
      part: "snippet",
      mine: "true",
      maxResults: "1",
    });
    const row = asRecord(arrayOf(json.items)[0]);
    const channelId = text(row?.id);
    const title = text(asRecord(row?.snippet)?.title);
    if (!channelId) throw new YoutubeApiError(404, "channelNotFound");
    return { channelId, title: title || channelId };
  }

  /**
   * The signed-in channel's own uploads, newest first (#433, #826, #916).
   * `videos.list` has no `mine` filter, so the channel's uploads playlist is
   * read instead: `channels.list` resolves the playlist, `playlistItems.list`
   * pages it in playlist order, and `videos.list` with an explicit `id` filter
   * supplies the authoritative publish times, durations, and titles. Follows
   * `nextPageToken` up to a bounded number of listing pages so a VOD older
   * than the newest 50 uploads is still found. Rows without a usable publish
   * time or duration are dropped; the caller does the window matching.
   * `complete` is false only when uploads exist beyond the scan bound and
   * were not read.
   */
  async listMyVideos(options: { maxResults?: number; maxPages?: number } = {}): Promise<YoutubeOwnVideoScan> {
    const maxResults = Math.min(YOUTUBE_UPLOADS_PAGE_SIZE, Math.max(1, Math.trunc(options.maxResults ?? YOUTUBE_UPLOADS_PAGE_SIZE)));
    const maxPages = Math.max(0, Math.trunc(options.maxPages ?? YOUTUBE_UPLOADS_MAX_PAGES));

    // Step 1: the channel's uploads playlist. `channels.list` supports `mine`
    // (unlike `videos.list`); its contentDetails carry the related playlist id.
    const channel = await this.request("GET", "/channels", YOUTUBE_QUOTA_COSTS.channelsList, {
      part: "contentDetails",
      mine: "true",
      maxResults: "1",
    });
    const channelRow = asRecord(arrayOf(channel.items)[0]);
    const uploadsPlaylistId = text(asRecord(asRecord(channelRow?.contentDetails)?.relatedPlaylists)?.uploads);
    if (!uploadsPlaylistId) {
      throw new YoutubeApiError(404, "channelUploadsNotFound", "This channel's uploads playlist could not be found.");
    }

    // Step 2: page the uploads playlist. Each item's publish time prefers the
    // video's own publish time, falling back to when it entered the playlist.
    interface PlaylistEntry {
      videoId: string;
      publishedAtMs: number;
      title: string;
      /** Opportunistic; playlistItems normally carries no duration. */
      durationSec: number | null;
    }
    const entries: PlaylistEntry[] = [];
    let pageToken = "";
    let complete = true;
    for (let page = 0; page < maxPages; page += 1) {
      const query: Record<string, string> = {
        part: "snippet,contentDetails",
        playlistId: uploadsPlaylistId,
        maxResults: String(maxResults),
      };
      if (pageToken) query.pageToken = pageToken;
      const json = await this.request("GET", "/playlistItems", YOUTUBE_QUOTA_COSTS.playlistItemsList, query);
      for (const item of arrayOf(json.items)) {
        const row = asRecord(item);
        const snippet = asRecord(row?.snippet);
        const content = asRecord(row?.contentDetails);
        const videoId = text(content?.videoId) || text(asRecord(snippet?.resourceId)?.videoId);
        if (!videoId) continue;
        const publishedRaw = text(content?.videoPublishedAt) || text(snippet?.publishedAt);
        entries.push({
          videoId,
          publishedAtMs: Date.parse(publishedRaw),
          title: text(snippet?.title),
          durationSec: parseIsoDuration(text(content?.duration)),
        });
      }
      const nextPageToken = text(json.nextPageToken);
      if (!nextPageToken) {
        complete = true;
        break;
      }
      if (page + 1 >= maxPages) {
        complete = false;
        break;
      }
      pageToken = nextPageToken;
    }

    // Step 3: authoritative durations (and publish times/titles) with `id`,
    // the one videos.list filter that selects the channel's own uploads.
    interface VideoRow { publishedAtMs: number; durationSec: number; title: string }
    const byId = new Map<string, VideoRow>();
    for (let start = 0; start < entries.length; start += YOUTUBE_UPLOADS_PAGE_SIZE) {
      const ids = entries.slice(start, start + YOUTUBE_UPLOADS_PAGE_SIZE).map((entry) => entry.videoId);
      const json = await this.request("GET", "/videos", YOUTUBE_QUOTA_COSTS.videosList, {
        part: "snippet,contentDetails",
        id: ids.join(","),
      });
      for (const item of arrayOf(json.items)) {
        const row = asRecord(item);
        const videoId = text(row?.id);
        if (!videoId) continue;
        const snippet = asRecord(row?.snippet);
        const publishedAtMs = Date.parse(text(snippet?.publishedAt));
        const durationSec = parseIsoDuration(text(asRecord(row?.contentDetails)?.duration));
        if (!Number.isFinite(publishedAtMs) || durationSec === null) continue;
        byId.set(videoId, { publishedAtMs, durationSec, title: text(snippet?.title) });
      }
    }

    const videos: YoutubeOwnVideo[] = [];
    for (const entry of entries) {
      const row = byId.get(entry.videoId);
      if (row) {
        videos.push({ videoId: entry.videoId, publishedAtMs: row.publishedAtMs, durationSec: row.durationSec, title: row.title });
      } else if (entry.durationSec !== null && Number.isFinite(entry.publishedAtMs)) {
        // A row the videos call did not return can still stand on a duration
        // the listing happened to carry; without one it is dropped.
        videos.push({ videoId: entry.videoId, publishedAtMs: entry.publishedAtMs, durationSec: entry.durationSec, title: entry.title });
      }
    }
    return { videos, complete };
  }

  private async listBroadcastItems(part: string, filter: YoutubeBroadcastListFilter): Promise<unknown[]> {
    const query: Record<string, string> = {
      part,
      maxResults: "10",
      ...youtubeBroadcastListQuery(filter),
    };
    assertOneBroadcastFilter(query);
    const json = await this.request("GET", "/liveBroadcasts", YOUTUBE_QUOTA_COSTS.liveBroadcastsList, query);
    return arrayOf(json.items);
  }

  private async request(
    method: string,
    path: string,
    units: number,
    query: Record<string, string>,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    this.deps.meter?.add(units);
    const token = await this.deps.token();
    const url = new URL(`${API}${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new YoutubeApiError(0, redact(err instanceof Error ? err.message : "network"));
    }
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const parsed = youtubeErrorDetail(json);
      const reason = parsed.reason || `http${response.status}`;
      throw new YoutubeApiError(response.status, reason, parsed.message);
    }
    return json;
  }
}

/**
 * Error-shaped "nothing is on air" from `liveBroadcasts.list`. An empty `items` list is the usual
 * not-live result and does not come through here. These are not a failed login.
 */
export function isYoutubeNotLive(err: unknown): boolean {
  if (!(err instanceof YoutubeApiError)) return false;
  if (err.reason === "liveStreamingNotEnabled" || err.reason === "liveBroadcastNotFound") return true;
  if (err.status === 404) return true;
  return /not enabled for live streaming|live broadcast not found/i.test(`${err.reason} ${err.detail}`);
}

/** The token was accepted and the call needs a scope this login does not have. */
export function isYoutubeScopeError(err: unknown): boolean {
  if (!(err instanceof YoutubeApiError) || isYoutubeNotLive(err)) return false;
  return err.reason === "insufficientPermissions" || err.reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT";
}

export function isQuotaError(err: unknown): boolean {
  if (!(err instanceof YoutubeApiError)) return false;
  return err.reason === "quotaExceeded" || err.status === 429;
}

export function isChatClosedError(err: unknown): boolean {
  if (!(err instanceof YoutubeApiError)) return false;
  return (
    err.reason === "liveChatEnded" ||
    err.reason === "liveChatNotFound" ||
    err.reason === "liveChatDisabled" ||
    (err.status === 400 && err.reason !== "banNotTracked")
  );
}

function publicMessage(status: number, reason: string, detail: string): string {
  const safe = safeYoutubeDetail(detail);
  if (reason === "channelNotFound") return YOUTUBE_NO_CHANNEL_MESSAGE;
  if (reason === "quotaExceeded" || status === 429) return "YouTube quota is used up for today.";
  if (reason === "liveChatEnded" || reason === "liveChatDisabled" || reason === "liveChatNotFound" || /live chat is not active/i.test(safe)) {
    return safe || "That YouTube live chat is not active. It may be an upcoming or finished broadcast.";
  }
  if (reason === "forbidden" || status === 403) {
    return safe ? `YouTube refused that action. ${safe}` : "YouTube refused that action. The account needs to own the chat or be a moderator.";
  }
  if (reason === "banNotTracked") return "YouTube can only lift a ban this bot created in this session.";
  if (status === 0) return "YouTube chat could not be reached.";
  if (safe) return `YouTube refused the message: ${safe}`;
  return `YouTube returned HTTP ${status}.`;
}

/** YouTube's error.message, with tokens stripped. Safe to show in the chat box. */
export function youtubeErrorDetail(json: unknown): { reason: string; message: string } {
  const error = asRecord(asRecord(json)?.error);
  const errors = arrayOf(error?.errors);
  const first = asRecord(errors[0]);
  const reason = text(first?.reason) || text(error?.status);
  const message = text(first?.message) || text(error?.message);
  return { reason, message: safeYoutubeDetail(message) };
}

function safeYoutubeDetail(value: string): string {
  const cleaned = redact(value).replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  if (/ya29\.|access_token|refresh_token|authorization|bearer /i.test(cleaned)) return redact(cleaned).slice(0, 300);
  return cleaned.slice(0, 300);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function arrayOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** ISO 8601 duration (`PT1H2M3S`) → whole seconds, or null when it cannot be parsed. */
function parseIsoDuration(value: string): number | null {
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(value.trim());
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = match[2] ? Number(match[2]) : 0;
  const seconds = match[3] ? Number(match[3]) : 0;
  if (hours === 0 && minutes === 0 && seconds === 0) return 0;
  return hours * 3600 + minutes * 60 + seconds;
}

