import { TWITCH_TITLE_MAX } from "../../shared/defaults";
import { chatterPageCursor, parseChatterRows, type ChatterName } from "../../shared/mentions";
import { subscriptionTotal } from "../../shared/optional-counts";
import {
  RESOLUTION_TEXT_MAX,
  sortUnbanRequests,
  helixPageCursor,
  unbanRequestFromRecord,
  type UnbanDecision,
  type UnbanRequest,
} from "../../shared/unban-requests";
import {
  chatSettingsFromRecord,
  chatSettingsPatchBody,
  chatSettingsPatchProblem,
  shieldModeFromRecord,
  type ChatSettingsPatch,
  type ChatSettingsView,
  type ShieldModeView,
} from "../../shared/chat-settings";
import { blockedTermFromRecord, blockedTermProblem, sortBlockedTerms, type BlockedTerm } from "../../shared/blocked-terms";
import {
  PIN_RECONNECT_TEXT,
  readPinDuration,
  pinnedMessageFromRecord,
  type PinnedChatMessage,
} from "../../shared/twitch-pins";
import { redact } from "../../shared/redact";
import {
  redeemCooldownProblem,
  redeemPromptProblem,
  REDEEM_PROMPT_CLEAR_REFUSAL,
} from "../../shared/redeems";
import type { CategoryHit, StreamInfo, StreamUpdate } from "../../shared/types";
import { asRecord } from "../../shared/record";

interface HelixDeps {
  clientId: () => string;
  getToken: () => Promise<string>;
  refresh: () => Promise<void>;
  fetchImpl?: typeof fetch;
}

/**
 * Follower total from Get Channel Followers.
 * Only `total` is kept. Follower rows (`user_id`, login, display name) are dropped.
 * A missing total is not zero.
 */
/**
 * The archived-VOD scan bound (#837): 10 pages of up to 100 archives, the
 * same ceiling shape as the YouTube uploads scan (#826). A channel with more
 * than 1,000 archives keeps today's bounded-read behavior.
 */
export const ARCHIVED_VIDEOS_MAX_PAGES = 10;

export class HelixHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * A pin request Twitch refused, already translated for the desk.
 * `permission` is the 403 reconnect state; it is not a hard failure.
 */
export class HelixPinError extends Error {
  constructor(
    message: string,
    readonly kind: "permission" | "missing" | "rate" | "other",
    readonly status: number,
  ) {
    super(message);
  }
}

export type SubscriberTotalRead = { kind: "ok"; count: number } | { kind: "retry" } | { kind: "absent" };

export function followerTotal(body: unknown): number | null {
  const total = asRecord(body)?.total;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) return null;
  return total;
}

export function buildChannelPatch(update: StreamUpdate): { title: string; game_id: string; tags: string[] } {
  const title = update.title.trim();
  if (!title) throw new Error("Title cannot be empty.");
  if (title.length > TWITCH_TITLE_MAX) {
    throw new Error(`Title must be ${TWITCH_TITLE_MAX} characters or fewer.`);
  }
  if (!/^\d+$/.test(update.gameId)) throw new Error("Pick a category from the search results.");
  if (update.tags.length > 10) throw new Error("Twitch allows up to 10 tags.");
  const tags = update.tags.map((tag) => tag.trim());
  for (const tag of tags) {
    if (!/^[A-Za-z0-9]{1,25}$/.test(tag)) {
      throw new Error(`Tag "${tag}" must be letters and numbers, up to 25 characters, with no spaces.`);
    }
  }
  return { title, game_id: update.gameId, tags };
}

export class Helix {
  constructor(private readonly deps: HelixDeps) {}

  async getStreamInfo(userId: string): Promise<StreamInfo> {
    const channel = await this.request("GET", `/channels?broadcaster_id=${encodeURIComponent(userId)}`);
    const row = first(channel);
    if (!row) throw new Error("Twitch did not return the channel.");
    const streams = await this.request("GET", `/streams?user_id=${encodeURIComponent(userId)}`);
    const live = first(streams);
    return {
      title: str(row.title),
      gameId: str(row.game_id),
      gameName: str(row.game_name),
      tags: Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === "string") : [],
      language: str(row.broadcaster_language) || "en",
      live: Boolean(live),
      viewerCount: live && typeof live.viewer_count === "number" ? live.viewer_count : null,
      startedAt: live ? str(live.started_at) || null : null,
      streamId: live ? str(live.id) || null : null,
    };
  }

  /**
   * One Get Channel Followers call. `first=1` so the page is a single row,
   * and the return value is only `total`. Default Helix cost is 1. This does not page.
   */
  async getFollowerTotal(broadcasterId: string): Promise<number | null> {
    const id = broadcasterId.trim();
    if (!/^\d+$/.test(id)) return null;
    const json = await this.request("GET", `/channels/followers?broadcaster_id=${encodeURIComponent(id)}&first=1`);
    return followerTotal(json);
  }

  /**
   * One Get Broadcaster Subscriptions call. `first=1`, and `user_id` is omitted so `total` is present.
   * The return value is only `total`. Subscriber rows are dropped. This does not page.
   * 429 and 5xx can be retried later. Any other error leaves the count absent.
   */
  async getSubscriberTotal(broadcasterId: string): Promise<SubscriberTotalRead> {
    const id = broadcasterId.trim();
    if (!/^\d+$/.test(id)) return { kind: "absent" };
    try {
      const json = await this.request("GET", `/subscriptions?broadcaster_id=${encodeURIComponent(id)}&first=1`);
      const count = subscriptionTotal(json);
      if (count === null) return { kind: "absent" };
      return { kind: "ok", count };
    } catch (err) {
      if (err instanceof HelixHttpError && (err.status === 429 || err.status >= 500)) return { kind: "retry" };
      if (err instanceof HelixHttpError) return { kind: "absent" };
      return { kind: "retry" };
    }
  }

  async searchCategories(query: string): Promise<CategoryHit[]> {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];
    const json = await this.request("GET", `/search/categories?query=${encodeURIComponent(trimmed)}&first=8`);
    const rows = Array.isArray(json.data) ? json.data : [];
    return rows.map((row) => {
      const record = asRecord(row);
      const box = str(record?.box_art_url).replace("{width}", "52").replace("{height}", "72");
      return { id: str(record?.id), name: str(record?.name), boxArtUrl: box };
    }).filter((hit) => hit.id && hit.name);
  }

  async updateStream(userId: string, update: StreamUpdate): Promise<void> {
    const body = buildChannelPatch(update);
    await this.request("PATCH", `/channels?broadcaster_id=${encodeURIComponent(userId)}`, body);
  }

  /**
   * Delete one chat message. message_id is a query parameter.
   * Omitting it asks Twitch to clear the whole room, so this refuses an empty id.
   */
  async deleteChatMessage(broadcasterId: string, moderatorId: string, messageId: string): Promise<void> {
    if (!messageId.trim()) throw new Error("Choose a message to delete.");
    const query = new URLSearchParams({
      broadcaster_id: broadcasterId,
      moderator_id: moderatorId,
      message_id: messageId,
    });
    await this.request("DELETE", `/moderation/chat?${query.toString()}`);
  }

  /**
   * Helix Get Pinned Chat Message. Only one mod-pinned message can be current
   * per channel, so the first row is the whole answer. No row means no pin.
   */
  async getPinnedChatMessage(broadcasterId: string, moderatorId: string): Promise<PinnedChatMessage | null> {
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId });
    try {
      const json = await this.request("GET", `/chat/pins?${query.toString()}`);
      return pinnedMessageFromRecord(first(json));
    } catch (err) {
      throw pinError(err);
    }
  }

  /**
   * Helix Pin Chat Message. Omitting duration_seconds pins until the stream
   * ends. Pinning a different message replaces the current pin. A 409 means
   * the same message is already pinned, which is the end state we wanted.
   */
  async pinChatMessage(
    broadcasterId: string,
    moderatorId: string,
    messageId: string,
    durationSecondsInput: number | null = null,
  ): Promise<void> {
    const id = messageId.trim();
    if (!id) throw new Error("Choose a message to pin.");
    const duration = readPinDuration(durationSecondsInput);
    if (!duration.ok) throw new Error(duration.problem);
    const query = new URLSearchParams({
      broadcaster_id: broadcasterId,
      moderator_id: moderatorId,
      message_id: id,
    });
    if (duration.seconds !== null) query.set("duration_seconds", String(duration.seconds));
    try {
      await this.request("PUT", `/chat/pins?${query.toString()}`);
    } catch (err) {
      if (err instanceof HelixHttpError && err.status === 409) return;
      throw pinError(err);
    }
  }

  /** Helix Unpin Chat Message. A 404 means it is already gone, which is fine. */
  async unpinChatMessage(broadcasterId: string, moderatorId: string, messageId: string): Promise<void> {
    const id = messageId.trim();
    if (!id) throw new Error("Choose a pinned message to unpin.");
    const query = new URLSearchParams({
      broadcaster_id: broadcasterId,
      moderator_id: moderatorId,
      message_id: id,
    });
    try {
      await this.request("DELETE", `/chat/pins?${query.toString()}`);
    } catch (err) {
      if (err instanceof HelixHttpError && err.status === 404) return;
      throw pinError(err);
    }
  }

  /** Timeout when durationSeconds is set. Ban when it is null. */
  async banUser(
    broadcasterId: string,
    moderatorId: string,
    userId: string,
    durationSeconds: number | null,
    reason: string,
  ): Promise<void> {
    const data: { user_id: string; duration?: number; reason?: string } = { user_id: userId };
    if (durationSeconds !== null) data.duration = durationSeconds;
    const trimmed = reason.trim();
    if (trimmed) data.reason = trimmed.slice(0, 500);
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId });
    await this.request("POST", `/moderation/bans?${query.toString()}`, { data });
  }

  async unbanUser(broadcasterId: string, moderatorId: string, userId: string): Promise<void> {
    const query = new URLSearchParams({
      broadcaster_id: broadcasterId,
      moderator_id: moderatorId,
      user_id: userId,
    });
    await this.request("DELETE", `/moderation/bans?${query.toString()}`);
  }

  /**
   * Warn Chat User. The reason is required and shown to the viewer, who
   * cannot chat again until they acknowledge it. A new warning replaces
   * one the viewer has not acknowledged yet.
   */
  async warnUser(broadcasterId: string, moderatorId: string, userId: string, reason: string): Promise<void> {
    const text = reason.trim();
    if (!text) throw new Error("Add a reason for the warning.");
    if (text.length > 500) throw new Error("Warning reasons stop at 500 characters.");
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId });
    await this.request("POST", `/moderation/warnings?${query.toString()}`, { data: { user_id: userId, reason: text } });
  }

  /**
   * Helix Get Unban Requests for one status. Pages of 100 until the cursor
   * runs out; a repeated cursor stops the walk so a bad page cannot loop.
   * Reading the queue takes the read or the manage unban-requests scope.
   */
  async listUnbanRequests(broadcasterId: string, moderatorId: string, status = "pending"): Promise<UnbanRequest[]> {
    return (await this.listUnbanRequestsPaged(broadcasterId, moderatorId, status)).items;
  }

  /**
   * The paged walk behind listUnbanRequests, with the truncation signal the
   * array form cannot carry (02-L3): `truncated` is true when the 10-page cap
   * stopped the walk while Twitch still offered another page. Rows are
   * deduped by id across pages, like listChatters — a row shifting across a
   * page boundary appears once.
   */
  async listUnbanRequestsPaged(
    broadcasterId: string,
    moderatorId: string,
    status = "pending",
  ): Promise<{ items: UnbanRequest[]; truncated: boolean }> {
    if (!/^\d+$/.test(broadcasterId) || !/^\d+$/.test(moderatorId)) return { items: [], truncated: false };
    const out: UnbanRequest[] = [];
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let cursor = "";
    let truncated = false;
    for (let page = 0; page < 10; page += 1) {
      const query = new URLSearchParams({
        broadcaster_id: broadcasterId,
        moderator_id: moderatorId,
        status,
        first: "100",
      });
      if (cursor) query.set("after", cursor);
      const json = await this.request("GET", `/moderation/unban_requests?${query.toString()}`);
      const rows = Array.isArray(json.data) ? json.data : [];
      for (const row of rows) {
        const parsed = unbanRequestFromRecord(asRecord(row), Date.now());
        if (!parsed || seen.has(parsed.id)) continue;
        seen.add(parsed.id);
        out.push(parsed);
      }
      const next = helixPageCursor(json);
      if (rows.length === 0 || !next || cursors.has(next)) break;
      if (page === 9) {
        truncated = true;
        break;
      }
      cursors.add(next);
      cursor = next;
    }
    return { items: sortUnbanRequests(out), truncated };
  }

  /**
   * Helix Resolve Unban Requests: a PATCH whose parameters all ride in the
   * query string. Approving unbans the viewer. The resolver's note is
   * optional and capped at 500 characters.
   */
  async resolveUnbanRequest(
    broadcasterId: string,
    moderatorId: string,
    requestId: string,
    decision: UnbanDecision,
    resolutionText?: string,
  ): Promise<void> {
    const note = resolutionText?.trim() ?? "";
    if (note.length > RESOLUTION_TEXT_MAX) throw new Error("Resolution notes stop at 500 characters.");
    const query = new URLSearchParams({
      broadcaster_id: broadcasterId,
      moderator_id: moderatorId,
      unban_request_id: requestId,
      status: decision,
    });
    if (note) query.set("resolution_text", note);
    await this.request("PATCH", `/moderation/unban_requests?${query.toString()}`);
  }

  /**
   * Helix Get Chat Settings. The moderator id rides along so Twitch returns
   * the moderator-only fields (the durations and the chat delay).
   */
  async getChatSettings(broadcasterId: string, moderatorId: string): Promise<ChatSettingsView | null> {
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId });
    const json = await this.request("GET", `/chat/settings?${query.toString()}`);
    return chatSettingsFromRecord(first(json));
  }

  /** Helix Update Chat Settings. Only the patched fields are sent. */
  async updateChatSettings(broadcasterId: string, moderatorId: string, patch: ChatSettingsPatch): Promise<ChatSettingsView | null> {
    const problem = chatSettingsPatchProblem(patch);
    if (problem) throw new Error(problem);
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId });
    const json = await this.request("PATCH", `/chat/settings?${query.toString()}`, chatSettingsPatchBody(patch));
    return chatSettingsFromRecord(first(json));
  }

  /** Helix Get Shield Mode Status: whether it is on, who turned it on last, and when. */
  async getShieldMode(broadcasterId: string, moderatorId: string): Promise<ShieldModeView | null> {
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId });
    const json = await this.request("GET", `/moderation/shield_mode?${query.toString()}`);
    return shieldModeFromRecord(first(json));
  }

  /** Helix Update Shield Mode Status. Returns the status Twitch now reports. */
  async setShieldMode(broadcasterId: string, moderatorId: string, active: boolean): Promise<ShieldModeView | null> {
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId });
    const json = await this.request("PUT", `/moderation/shield_mode?${query.toString()}`, { is_active: active });
    return shieldModeFromRecord(first(json));
  }

  /**
   * Helix Get Blocked Terms: the channel's non-private terms. Pages of 100
   * until the cursor runs out; a repeated cursor stops the walk.
   */
  async listBlockedTerms(broadcasterId: string, moderatorId: string): Promise<BlockedTerm[]> {
    return (await this.listBlockedTermsPaged(broadcasterId, moderatorId)).items;
  }

  /** The paged walk behind listBlockedTerms, with dedupe by id and the 02-L3 truncation signal. */
  async listBlockedTermsPaged(broadcasterId: string, moderatorId: string): Promise<{ items: BlockedTerm[]; truncated: boolean }> {
    if (!/^\d+$/.test(broadcasterId) || !/^\d+$/.test(moderatorId)) return { items: [], truncated: false };
    const out: BlockedTerm[] = [];
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let cursor = "";
    let truncated = false;
    for (let page = 0; page < 10; page += 1) {
      const query = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId, first: "100" });
      if (cursor) query.set("after", cursor);
      const json = await this.request("GET", `/moderation/blocked_terms?${query.toString()}`);
      const rows = Array.isArray(json.data) ? json.data : [];
      for (const row of rows) {
        const parsed = blockedTermFromRecord(asRecord(row), Date.now());
        if (!parsed || seen.has(parsed.id)) continue;
        seen.add(parsed.id);
        out.push(parsed);
      }
      const next = helixPageCursor(json);
      if (rows.length === 0 || !next || cursors.has(next)) break;
      if (page === 9) {
        truncated = true;
        break;
      }
      cursors.add(next);
      cursor = next;
    }
    return { items: sortBlockedTerms(out), truncated };
  }

  /** Helix Add Blocked Term. A term already blocked comes back as-is. */
  async addBlockedTerm(broadcasterId: string, moderatorId: string, text: string): Promise<BlockedTerm | null> {
    const term = text.trim();
    const problem = blockedTermProblem(term);
    if (problem) throw new Error(problem);
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId });
    const json = await this.request("POST", `/moderation/blocked_terms?${query.toString()}`, { text: term });
    return blockedTermFromRecord(first(json), Date.now());
  }

  /** Helix Remove Blocked Term. */
  async removeBlockedTerm(broadcasterId: string, moderatorId: string, termId: string): Promise<void> {
    const query = new URLSearchParams({ broadcaster_id: broadcasterId, moderator_id: moderatorId, id: termId });
    await this.request("DELETE", `/moderation/blocked_terms?${query.toString()}`);
  }

  /**
   * Helix Get Chatters. Pages of up to 1000 until the cursor runs out.
   * A repeated cursor stops the walk so a bad page cannot loop.
   */
  async listChatters(broadcasterId: string, moderatorId: string): Promise<ChatterName[]> {
    if (!/^\d+$/.test(broadcasterId) || !/^\d+$/.test(moderatorId)) return [];
    const out: ChatterName[] = [];
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let cursor = "";
    for (let page = 0; page < 20; page += 1) {
      const query = new URLSearchParams({
        broadcaster_id: broadcasterId,
        moderator_id: moderatorId,
        first: "1000",
      });
      if (cursor) query.set("after", cursor);
      const json = await this.request("GET", `/chat/chatters?${query.toString()}`);
      const rows = parseChatterRows(json.data);
      for (const chatter of rows) {
        const key = (chatter.login || chatter.name).toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(chatter);
      }
      const next = chatterPageCursor(json);
      if (rows.length === 0) break;
      if (!next || cursors.has(next)) break;
      cursors.add(next);
      cursor = next;
    }
    return out;
  }

  async sendChat(broadcasterId: string, senderId: string, message: string): Promise<void> {
    const json = await this.request("POST", "/chat/messages", {
      broadcaster_id: broadcasterId,
      sender_id: senderId,
      message,
    });
    const row = first(json);
    if (row && row.is_sent === false) {
      const reason = asRecord(row.drop_reason);
      throw new Error(str(reason?.message) || "Twitch did not send that message.");
    }
  }

  getGlobalBadges(): Promise<unknown> {
    return this.request("GET", "/chat/badges/global");
  }

  /** Broadcaster emotes: follower, subscriber, and the channel's own prefix set. */
  getChannelEmotes(broadcasterId: string): Promise<unknown> {
    if (!/^\d+$/.test(broadcasterId)) return Promise.resolve({ data: [] });
    return this.request("GET", `/chat/emotes?broadcaster_id=${encodeURIComponent(broadcasterId)}`);
  }

  getChannelBadges(broadcasterId: string): Promise<unknown> {
    if (!/^\d+$/.test(broadcasterId)) return Promise.resolve({ data: [] });
    return this.request("GET", `/chat/badges?broadcaster_id=${encodeURIComponent(broadcasterId)}`);
  }

  async getUserId(login: string): Promise<string> {
    const user = await this.getUser(login);
    if (!user) throw new Error(`Twitch user ${login} was not found.`);
    return user.id;
  }

  /** Empty when Twitch has no such login. A transport failure still throws. */
  async getUser(login: string): Promise<{ id: string; login: string; displayName: string } | null> {
    const name = login.trim().toLowerCase();
    if (!/^[a-z0-9_]{1,25}$/.test(name)) return null;
    const json = await this.request("GET", `/users?login=${encodeURIComponent(name)}`);
    const row = first(json);
    const id = str(row?.id);
    if (!id) return null;
    return { id, login: str(row?.login).toLowerCase() || name, displayName: str(row?.display_name) || str(row?.login) || name };
  }

  /**
   * Helix Get Channel Followers filtered to one user.
   * A 200 with no row means they do not follow. Any HTTP error is unknown,
   * including a missing moderator:read:followers scope.
   */
  async userFollows(broadcasterId: string, userId: string): Promise<"yes" | "no" | "unknown"> {
    if (!/^\d+$/.test(broadcasterId) || !/^\d+$/.test(userId)) return "unknown";
    try {
      const json = await this.request("GET", `/channels/followers?broadcaster_id=${encodeURIComponent(broadcasterId)}&user_id=${encodeURIComponent(userId)}&first=1`);
      return str(first(json)?.followed_at) ? "yes" : "no";
    } catch {
      return "unknown";
    }
  }

  /**
   * Helix Get Clips, most viewed first. `startedAt` limits the window.
   * The rows are a page address and a preview, not a video file.
   */
  listClips(broadcasterId: string, first: number, startedAt?: string): Promise<unknown> {
    if (!/^\d+$/.test(broadcasterId)) return Promise.resolve({ data: [] });
    const query = new URLSearchParams({
      broadcaster_id: broadcasterId,
      first: String(Math.min(100, Math.max(1, Math.round(first)))),
    });
    if (startedAt) query.set("started_at", startedAt);
    return this.request("GET", `/clips?${query.toString()}`);
  }

  /**
   * Helix Get Videos filtered to archived broadcasts, newest first (#837).
   * Follows the pagination cursor up to {@link ARCHIVED_VIDEOS_MAX_PAGES}
   * pages, so the matcher can bind a VOD older than the newest page. A repeated
   * cursor stops the walk, and rows are deduped by id in case the listing shifts
   * between pages. `duration` arrives as a Twitch duration string and is parsed
   * to seconds. A missing `stream_id` and a null `published_at` are preserved as
   * null.
   */
  async getArchivedVideos(userId: string, first: number): Promise<ArchivedVideo[]> {
    if (!/^\d+$/.test(userId)) return [];
    const requested = Number.isFinite(first) ? Math.min(100, Math.max(1, Math.round(first))) : 20;
    const out: ArchivedVideo[] = [];
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < ARCHIVED_VIDEOS_MAX_PAGES; page += 1) {
      const query = new URLSearchParams({
        user_id: userId,
        type: "archive",
        first: String(requested),
      });
      if (cursor) query.set("after", cursor);
      const json = await this.request("GET", `/videos?${query.toString()}`);
      const rows = Array.isArray(json.data) ? json.data : [];
      for (const video of rows.map(parseArchivedVideo).filter((parsed): parsed is ArchivedVideo => parsed !== null)) {
        if (seen.has(video.id)) continue;
        seen.add(video.id);
        out.push(video);
      }
      const next = str(asRecord(json.pagination)?.cursor);
      if (!next || cursors.has(next)) break;
      cursors.add(next);
      cursor = next;
    }
    return out;
  }

  /**
   * Helix Create Clip From VOD. This is `/videos/clips`, not the live `/clips`
   * endpoint. `vod_offset` is the clip's END in whole seconds; `title` is
   * required by Twitch. The response is a 202 with the new clip's id and
   * edit URL.
   */
  async createClipFromVod(
    input: {
      editorId: string;
      broadcasterId: string;
      vodId: string;
      vodOffsetSec: number;
      durationSec: number;
      title: string;
    },
    signal?: AbortSignal,
  ): Promise<{ id: string; editUrl: string }> {
    if (!input.editorId.trim()) throw new Error("Editor ID is required.");
    if (!input.broadcasterId.trim()) throw new Error("Broadcaster ID is required.");
    if (!input.vodId.trim()) throw new Error("VOD ID is required.");
    const title = input.title.trim();
    if (!title) throw new Error("Title cannot be empty.");
    if (!Number.isFinite(input.vodOffsetSec)) throw new Error("VOD offset must be a finite number.");
    if (!Number.isFinite(input.durationSec)) throw new Error("Duration must be a finite number.");
    const duration = Math.round(input.durationSec);
    if (duration < 5) throw new Error("Duration must be at least 5 seconds.");
    const json = await this.request("POST", "/videos/clips", {
      broadcaster_id: input.broadcasterId,
      editor_id: input.editorId,
      vod_id: input.vodId,
      vod_offset: Math.round(input.vodOffsetSec),
      duration,
      title,
    }, false, [], signal);
    const row = first(json);
    const id = str(row?.id);
    if (!id) throw new Error("Twitch did not return the new clip.");
    return { id, editUrl: str(row?.edit_url) };
  }

  /**
   * Helix Get Clips by id. The endpoint accepts at most 100 ids per call, so
   * this chunks internally and merges the rows. Input ids are deduped before
   * chunking. Empty input makes no request. Ids Twitch does not return are
   * absent from the result; match rows by `HelixClip.id`, not by position.
   */
  async getClipsById(ids: string[], signal?: AbortSignal): Promise<HelixClip[]> {
    const list = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    if (list.length === 0) return [];
    const out: HelixClip[] = [];
    for (let index = 0; index < list.length; index += 100) {
      const query = new URLSearchParams();
      for (const id of list.slice(index, index + 100)) query.append("id", id);
      const json = await this.request("GET", `/clips?${query.toString()}`, undefined, false, [], signal);
      const rows = Array.isArray(json.data) ? json.data : [];
      out.push(...rows.map(parseHelixClip).filter((clip): clip is HelixClip => clip !== null));
    }
    return out;
  }

  /**
   * The broadcaster's clips since a start time, for orphan reconciliation
   * (#772). Helix Get Clips supports `broadcaster_id` and `started_at`; the
   * rows are the same `HelixClip` shape `getClipsById` parses.
   */
  async listClipsByBroadcaster(input: { broadcasterId: string; startedAt: string }, signal?: AbortSignal): Promise<HelixClip[]> {
    const broadcasterId = input.broadcasterId.trim();
    if (!/^\d+$/.test(broadcasterId)) return [];
    // The query window has no upper bound and can span days on a delayed retry,
    // so a single `first=100` page can miss the orphan (#772 SB1). Follow the
    // pagination cursor until a page returns none, bounded at 20 pages (2,000
    // rows). The signal reaches every page request.
    const out: HelixClip[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const query = new URLSearchParams({
        broadcaster_id: broadcasterId,
        first: "100",
        started_at: input.startedAt,
      });
      if (cursor) query.set("after", cursor);
      const json = await this.request("GET", `/clips?${query.toString()}`, undefined, false, [], signal);
      const rows = Array.isArray(json.data) ? json.data : [];
      for (const clip of rows.map(parseHelixClip).filter((parsed): parsed is HelixClip => parsed !== null)) {
        // Pages can overlap while the listing shifts (or a cursor repeats), and
        // reconciliation counts matches by row: a duplicated clip would read as
        // two matches and fail the segment as ambiguous. Dedupe by clip id.
        if (seen.has(clip.id)) continue;
        seen.add(clip.id);
        out.push(clip);
      }
      cursor = str(asRecord(json.pagination)?.cursor) || undefined;
      if (!cursor) break;
    }
    return out;
  }

  /**
   * Helix Get Clips Download. At most 10 clip ids per call, chunked and merged
   * internally. Input ids are deduped before chunking. Clips Twitch omits are
   * absent from the result; omission is meaningful, so no row is invented.
   * Empty input makes no request.
   */
  async getClipDownloads(input: {
    editorId: string;
    broadcasterId: string;
    clipIds: string[];
  }, signal?: AbortSignal): Promise<ClipDownload[]> {
    if (!input.editorId.trim()) throw new Error("Editor ID is required.");
    if (!input.broadcasterId.trim()) throw new Error("Broadcaster ID is required.");
    const list = [...new Set(input.clipIds.map((id) => id.trim()).filter(Boolean))];
    if (list.length === 0) return [];
    const out: ClipDownload[] = [];
    for (let index = 0; index < list.length; index += 10) {
      const query = new URLSearchParams({ editor_id: input.editorId, broadcaster_id: input.broadcasterId });
      for (const id of list.slice(index, index + 10)) query.append("clip_id", id);
      const json = await this.request("GET", `/clips/downloads?${query.toString()}`, undefined, false, [], signal);
      const rows = Array.isArray(json.data) ? json.data : [];
      for (const row of rows) {
        const parsed = parseClipDownload(row);
        if (parsed) out.push(parsed);
      }
    }
    return out;
  }

  async listCustomRewards(broadcasterId: string, onlyManageable: boolean): Promise<TwitchReward[]> {
    const flag = onlyManageable ? "&only_manageable_rewards=true" : "";
    const json = await this.request(
      "GET",
      `/channel_points/custom_rewards?broadcaster_id=${encodeURIComponent(broadcasterId)}${flag}`,
    );
    return (json.data ?? []).map(parseReward).filter((reward): reward is TwitchReward => reward !== null);
  }

  async createCustomReward(
    broadcasterId: string,
    title: string,
    cost: number,
    extras: { prompt?: string; cooldownSec?: number } = {},
  ): Promise<TwitchReward> {
    const json = await this.request(
      "POST",
      `/channel_points/custom_rewards?broadcaster_id=${encodeURIComponent(broadcasterId)}`,
      buildRewardBody(title, cost, true, extras),
    );
    const reward = parseReward(first(json));
    if (!reward) throw new Error("Twitch did not return the new reward.");
    return reward;
  }

  async updateCustomReward(broadcasterId: string, rewardId: string, patch: RewardWrite): Promise<void> {
    await this.request(
      "PATCH",
      `/channel_points/custom_rewards?broadcaster_id=${encodeURIComponent(broadcasterId)}&id=${encodeURIComponent(rewardId)}`,
      buildRewardPatch(patch),
    );
  }

  async deleteCustomReward(broadcasterId: string, rewardId: string): Promise<void> {
    await this.request(
      "DELETE",
      `/channel_points/custom_rewards?broadcaster_id=${encodeURIComponent(broadcasterId)}&id=${encodeURIComponent(rewardId)}`,
    );
  }

  async fulfillRedemption(broadcasterId: string, rewardId: string, redemptionId: string): Promise<void> {
    await this.request(
      "PATCH",
      `/channel_points/custom_rewards/redemptions?broadcaster_id=${encodeURIComponent(broadcasterId)}&reward_id=${encodeURIComponent(rewardId)}&id=${encodeURIComponent(redemptionId)}`,
      { status: "FULFILLED" },
    );
  }

  async subscribeRedemptions(broadcasterId: string, sessionId: string): Promise<void> {
    await this.subscribeEvent(
      "channel.channel_points_custom_reward_redemption.add",
      "1",
      { broadcaster_user_id: broadcasterId },
      sessionId,
    );
  }

  /** Helix Get Streams. An empty list means the channel is offline, so the count is null. */
  async getViewerCount(login: string): Promise<number | null> {
    if (!/^[a-z0-9_]{3,25}$/.test(login)) return null;
    const json = await this.request("GET", `/streams?user_login=${encodeURIComponent(login)}`);
    const row = first(json);
    if (!row || typeof row.viewer_count !== "number") return null;
    return row.viewer_count;
  }

  async subscribeEvent(
    type: string,
    version: string,
    condition: Record<string, string>,
    sessionId: string,
  ): Promise<void> {
    await this.request(
      "POST",
      "/eventsub/subscriptions",
      {
        type,
        version,
        condition,
        transport: { method: "websocket", session_id: sessionId },
      },
      false,
      [409],
    );
  }

  private async request(
    method: string,
    pathname: string,
    body?: unknown,
    retried = false,
    tolerate: number[] = [],
    signal?: AbortSignal,
  ): Promise<HelixBody> {
    const token = await this.deps.getToken();
    const response = await this.fetch(method, pathname, token, body, signal);
    if (response.status === 401 && !retried) {
      await this.deps.refresh();
      return this.request(method, pathname, body, true, tolerate, signal);
    }
    const text = await response.text();
    let json: HelixBody = {};
    if (text) {
      try {
        json = JSON.parse(text) as HelixBody;
      } catch {
        json = { message: text.slice(0, 240) };
      }
    }
    if (!response.ok && !tolerate.includes(response.status)) {
      throw new HelixHttpError(redact(str(json.message) || `Twitch returned HTTP ${response.status}.`), response.status);
    }
    return json;
  }

  private fetch(method: string, pathname: string, token: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    const fetchImpl = this.deps.fetchImpl ?? fetch;
    return fetchImpl(`https://api.twitch.tv/helix${pathname}`, {
      method,
      headers: {
        "Client-Id": this.deps.clientId(),
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  }
}

/** One archived VOD from Helix Get Videos, with duration already in seconds. */
export interface ArchivedVideo {
  id: string;
  streamId: string | null;
  title: string;
  createdAt: string;
  publishedAt: string | null;
  /** null when Twitch omits the duration or sends a value that is not h/m/s. */
  durationSec: number | null;
  /** null means Twitch reported none, never coerced to an empty list. */
  mutedSegments: { offsetSec: number; durationSec: number }[] | null;
}

/** The lean fields Get Clips returns that the desk can use. Missing fields stay null. */
export interface HelixClip {
  id: string;
  vodId: string | null;
  /** The clip's offset into its VOD, in seconds. null when Twitch omits it. */
  vodOffsetSec?: number | null;
  durationSec: number | null;
  url: string | null;
  createdAt: string | null;
  /** The clip's title. null when Twitch omits it. */
  title?: string | null;
  viewCount: number | null;
  language: string | null;
  /** Twitch's clip state (`ready`, `pending`, …). null when Twitch omits it. */
  state: string | null;
}

/** One clip's downloadable renditions. A null URL means Twitch offered none. */
export interface ClipDownload {
  clipId: string;
  landscapeUrl: string | null;
  portraitUrl: string | null;
}

/**
 * Parse Twitch's duration string ("1h0m5s", "45s", "5m30s") to whole seconds.
 * Returns null when no h/m/s component matches, so a missing duration never
 * becomes a silent zero.
 */
export function parseTwitchDuration(value: string): number | null {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value.trim());
  if (!match) return null;
  const [, hours, minutes, seconds] = match;
  if (hours === undefined && minutes === undefined && seconds === undefined) return null;
  return Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0);
}

function parseArchivedVideo(value: unknown): ArchivedVideo | null {
  const row = asRecord(value);
  const id = str(row?.id);
  if (!id) return null;
  const muted = parseMutedSegments(row?.muted_segments);
  if (!muted.ok) return null;
  return {
    id,
    streamId: str(row?.stream_id) || null,
    title: str(row?.title),
    createdAt: str(row?.created_at),
    publishedAt: str(row?.published_at) || null,
    durationSec: parseTwitchDuration(str(row?.duration)),
    mutedSegments: muted.segments,
  };
}

function parseMutedSegments(
  value: unknown,
): { ok: true; segments: ArchivedVideo["mutedSegments"] } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, segments: null };
  if (!Array.isArray(value)) return { ok: false };
  const out: { offsetSec: number; durationSec: number }[] = [];
  for (const item of value) {
    const segment = asRecord(item);
    const offset = segment?.offset;
    const duration = segment?.duration;
    if (
      typeof offset !== "number" ||
      !Number.isFinite(offset) ||
      typeof duration !== "number" ||
      !Number.isFinite(duration)
    ) {
      return { ok: false };
    }
    out.push({ offsetSec: offset, durationSec: duration });
  }
  return { ok: true, segments: out };
}

function parseHelixClip(value: unknown): HelixClip | null {
  const row = asRecord(value);
  const id = str(row?.id);
  if (!id) return null;
  const duration = row?.duration;
  const viewCount = row?.view_count;
  const vodOffset = row?.vod_offset;
  return {
    id,
    vodId: str(row?.video_id) || null,
    vodOffsetSec: typeof vodOffset === "number" && Number.isFinite(vodOffset) ? vodOffset : null,
    durationSec: typeof duration === "number" && Number.isFinite(duration) ? duration : null,
    url: str(row?.url) || null,
    createdAt: str(row?.created_at) || null,
    title: str(row?.title) || null,
    viewCount: typeof viewCount === "number" && Number.isFinite(viewCount) ? viewCount : null,
    language: str(row?.language) || null,
    state: str(row?.state) || null,
  };
}

function parseClipDownload(value: unknown): ClipDownload | null {
  const row = asRecord(value);
  const clipId = str(row?.clip_id);
  if (!clipId) return null;
  return {
    clipId,
    landscapeUrl: str(row?.landscape_download_url) || null,
    portraitUrl: str(row?.portrait_download_url) || null,
  };
}

export interface TwitchReward {
  id: string;
  title: string;
  cost: number;
  enabled: boolean;
  prompt: string;
  /** Twitch's global cooldown for this reward, in seconds. 0 means off. */
  cooldownSec: number;
}

/** The fields one reward create or update can carry. */
export interface RewardWrite {
  title?: string;
  cost?: number;
  enabled?: boolean;
  prompt?: string;
  cooldownSec?: number;
}

export function buildRewardBody(
  title: string,
  cost: number,
  enabled: boolean,
  extras: { prompt?: string; cooldownSec?: number } = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    title: rewardTitle(title),
    cost: rewardCost(cost),
    is_enabled: enabled,
  };
  if (extras.prompt !== undefined) {
    const prompt = extras.prompt.trim();
    if (prompt) {
      const problem = redeemPromptProblem(prompt);
      if (problem) throw new Error(problem);
      body.prompt = prompt;
    }
  }
  if (extras.cooldownSec !== undefined) applyRewardCooldown(body, extras.cooldownSec);
  return body;
}

/**
 * One update's body. Only the fields provided are sent. An empty prompt is
 * refused: Twitch's Update Custom Reward ignores it instead of clearing the
 * saved prompt, so sending nothing would look like a change that never happened.
 */
export function buildRewardPatch(patch: RewardWrite): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (patch.title !== undefined) body.title = rewardTitle(patch.title);
  if (patch.cost !== undefined) body.cost = rewardCost(patch.cost);
  if (patch.enabled !== undefined) body.is_enabled = patch.enabled;
  if (patch.prompt !== undefined) {
    const prompt = patch.prompt.trim();
    if (!prompt) throw new Error(REDEEM_PROMPT_CLEAR_REFUSAL);
    const problem = redeemPromptProblem(prompt);
    if (problem) throw new Error(problem);
    body.prompt = prompt;
  }
  if (patch.cooldownSec !== undefined) applyRewardCooldown(body, patch.cooldownSec);
  return body;
}

function rewardTitle(title: string): string {
  const name = title.trim();
  if (!name || name.length > 45) throw new Error("Reward titles must be 1 to 45 characters.");
  return name;
}

function rewardCost(cost: number): number {
  if (!Number.isInteger(cost) || cost < 1 || cost > 10_000_000) {
    throw new Error("Cost must be a whole number from 1 to 10000000.");
  }
  return cost;
}

/**
 * Twitch updates a cooldown as a pair: sending one field without the other
 * clears the one that was omitted. Send both so a set stays set and an off
 * really turns it off.
 */
function applyRewardCooldown(body: Record<string, unknown>, seconds: number): void {
  const problem = redeemCooldownProblem(seconds);
  if (problem) throw new Error(problem);
  body.is_global_cooldown_enabled = seconds > 0;
  body.global_cooldown_seconds = seconds;
}

/** Turn the pin endpoints' status codes into the sentences the desk shows. */
function pinError(err: unknown): HelixPinError {
  if (err instanceof HelixPinError) return err;
  if (err instanceof HelixHttpError) {
    if (err.status === 403) return new HelixPinError(PIN_RECONNECT_TEXT, "permission", err.status);
    if (err.status === 404) return new HelixPinError("That message is no longer in the chat.", "missing", err.status);
    if (err.status === 429) return new HelixPinError("Twitch is rate limiting pin changes. Try again in a moment.", "rate", err.status);
    return new HelixPinError(err.message, "other", err.status);
  }
  return new HelixPinError(err instanceof Error ? err.message : "Twitch could not change the pinned message. Try again.", "other", 0);
}

function parseReward(value: unknown): TwitchReward | null {
  const row = asRecord(value);
  const id = str(row?.id);
  const title = str(row?.title);
  if (!id || !title) return null;
  const cooldown = asRecord(row?.global_cooldown_setting);
  const seconds = cooldown?.global_cooldown_seconds;
  return {
    id,
    title,
    cost: typeof row?.cost === "number" ? row.cost : 0,
    enabled: row?.is_enabled !== false,
    prompt: str(row?.prompt),
    cooldownSec:
      cooldown?.is_enabled === true && typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
        ? Math.round(seconds)
        : 0,
  };
}

interface HelixBody {
  data?: unknown[];
  message?: string;
  [key: string]: unknown;
}

function first(body: HelixBody): Record<string, unknown> | null {
  const row = body.data?.[0];
  return asRecord(row);
}


function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
