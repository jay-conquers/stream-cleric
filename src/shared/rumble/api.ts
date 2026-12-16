/**
 * Rumble's Live Stream API: the one official API Rumble publishes.
 * The streamer creates a secret keyed URL at rumble.com/account/livestream-api
 * and the app polls it. The payload covers the streamer's own account only:
 * follower/subscriber windows, gifted subs, and the current livestream with
 * its chat and rants (paid messages). There is no send and no moderation —
 * Rumble is a read-only platform in Stream Cleric.
 *
 * The payload also carries the account's stream key. Nothing here reads it:
 * parsing is field-by-field on purpose, and the key must never reach a log,
 * a status line, or another part of the app.
 */

import { asRecord } from "../record";
import { sanitizeEventText } from "../stream-event";

export interface RumbleFollowItem {
  username: string;
  followedOn: string;
  at: number;
}

export interface RumbleSubItem {
  username: string;
  subscribedOn: string;
  at: number;
  amountCents: number;
}

export interface RumbleGiftItem {
  purchasedBy: string;
  totalGifts: number;
  remainingGifts: number;
  videoId: string;
}

export interface RumbleChatItem {
  username: string;
  badges: string[];
  text: string;
  createdOn: string;
  at: number;
}

export interface RumbleRantItem extends RumbleChatItem {
  amountCents: number;
  expiresOn: string;
}

export interface RumbleLivestream {
  id: string;
  title: string;
  createdOn: string;
  isLive: boolean;
  /** Primary category title, e.g. "Gaming". */
  category: string;
  /** Secondary category title, when the stream has one. */
  categorySecondary: string;
  likes: number;
  dislikes: number;
  watchingNow: number | null;
  chat: RumbleChatItem[];
  rants: RumbleRantItem[];
}

export interface RumblePayload {
  userId: string;
  /** Null when the payload omits the total — unknown, not zero. */
  followerTotal: number | null;
  subscriberTotal: number | null;
  giftedSubTotal: number | null;
  follows: RumbleFollowItem[];
  subs: RumbleSubItem[];
  gifts: RumbleGiftItem[];
  /** The account's current (or most recent) livestream. Null when there is none. */
  livestream: RumbleLivestream | null;
}

const NAME_MAX = 80;
const TEXT_MAX = 1_000;

/**
 * Per-collection ceilings, applied at parse time. The API contract is a
 * most-recent-50 window (see poll.ts), so 200 is a generous multiple of
 * anything Rumble legitimately sends; the bound exists so a malformed or
 * hostile payload cannot make one poll parse, dedupe and emit tens of
 * thousands of rows.
 */
const FOLLOW_CEILING = 200;
const SUB_CEILING = 200;
const GIFT_CEILING = 200;
const CHAT_CEILING = 200;
const RANT_CEILING = 200;

function text(value: unknown, max: number): string {
  return sanitizeEventText(value, max).trim();
}

function count(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 1_000_000_000) return 0;
  return number;
}

/** A total the payload actually states, or null when it omits/garbles one — missing is unknown, not zero. */
function totalOrNull(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 1_000_000_000) return null;
  return number;
}

/**
 * An identifier as text. Numeric ids are stringified directly: routing an id
 * through count() would clamp anything above 1e9 to 0 and collapse distinct
 * ids onto one dedupe key.
 */
function idText(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return text(value, 40);
}

function at(value: unknown): number {
  if (typeof value !== "string") return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function rows(value: unknown, limit?: number): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  const bounded = limit === undefined ? value : value.slice(0, limit);
  return bounded.filter((row): row is Record<string, unknown> => Boolean(asRecord(row)));
}

function badges(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((badge) => text(badge, 40)).filter(Boolean).slice(0, 12);
}

function chatItem(row: Record<string, unknown>): RumbleChatItem | null {
  const username = text(row.username, NAME_MAX);
  const createdOn = text(row.created_on, 64);
  const when = at(row.created_on);
  if (!username || !when) return null;
  return { username, badges: badges(row.badges), text: text(row.text, TEXT_MAX), createdOn, at: when };
}

/** Parse one polled response. Null when the body is not the documented shape at all. */
export function parseRumblePayload(body: unknown): RumblePayload | null {
  const root = asRecord(body);
  if (!root) return null;
  const userId = text(root.user_id, NAME_MAX);
  if (!userId) return null;

  const followers = asRecord(root.followers);
  const follows: RumbleFollowItem[] = rows(followers?.recent_followers, FOLLOW_CEILING)
    .map((row) => {
      const username = text(row.username, NAME_MAX);
      const followedOn = text(row.followed_on, 64);
      const when = at(row.followed_on);
      return username && when ? { username, followedOn, at: when } : null;
    })
    .filter((item): item is RumbleFollowItem => item !== null);

  const subscribers = asRecord(root.subscribers);
  const subs: RumbleSubItem[] = rows(subscribers?.recent_subscribers, SUB_CEILING)
    .map((row) => {
      const username = text(row.username, NAME_MAX) || text(row.user, NAME_MAX);
      const subscribedOn = text(row.subscribed_on, 64);
      const when = at(row.subscribed_on);
      return username && when ? { username, subscribedOn, at: when, amountCents: count(row.amount_cents) } : null;
    })
    .filter((item): item is RumbleSubItem => item !== null);

  const gifted = asRecord(root.gifted_subs);
  const gifts: RumbleGiftItem[] = rows(gifted?.recent_gifted_subs, GIFT_CEILING)
    .map((row) => {
      const purchasedBy = text(row.purchased_by, NAME_MAX);
      const totalGifts = count(row.total_gifts);
      if (!purchasedBy || totalGifts < 1) return null;
      return {
        purchasedBy,
        totalGifts,
        remainingGifts: count(row.remaining_gifts),
        videoId: idText(row.video_id),
      };
    })
    .filter((item): item is RumbleGiftItem => item !== null);

  const streamRow = rows(root.livestreams)[0];
  let livestream: RumbleLivestream | null = null;
  if (streamRow) {
    const categories = asRecord(streamRow.categories);
    const primary = asRecord(categories?.primary);
    const secondary = asRecord(categories?.secondary);
    const chat = asRecord(streamRow.chat);
    const watching = typeof streamRow.watching_now === "number" ? streamRow.watching_now : Number(streamRow.watching_now);
    livestream = {
      id: text(streamRow.id, 80),
      title: text(streamRow.title, 200),
      createdOn: text(streamRow.created_on, 64),
      isLive: streamRow.is_live === true,
      category: text(primary?.title, 80),
      categorySecondary: text(secondary?.title, 80),
      likes: count(streamRow.likes),
      dislikes: count(streamRow.dislikes),
      watchingNow: Number.isInteger(watching) && watching >= 0 ? watching : null,
      chat: rows(chat?.recent_messages, CHAT_CEILING)
        .map(chatItem)
        .filter((item): item is RumbleChatItem => item !== null),
      rants: rows(chat?.recent_rants, RANT_CEILING)
        .map((row) => {
          const base = chatItem(row);
          if (!base) return null;
          const amountCents = count(row.amount_cents);
          if (amountCents < 1) return null;
          return { ...base, amountCents, expiresOn: text(row.expires_on, 64) };
        })
        .filter((item): item is RumbleRantItem => item !== null),
    };
  }

  return {
    userId,
    followerTotal: totalOrNull(followers?.num_followers),
    subscriberTotal: totalOrNull(subscribers?.num_subscribers),
    giftedSubTotal: totalOrNull(gifted?.num_gifted_subs),
    follows,
    subs,
    gifts,
    livestream,
  };
}

/** The saved API URL file (`rumble-api.json`). The URL is a secret: it embeds the stream key. */
export interface RumbleApiFile {
  url: string;
}

export function parseRumbleApi(value: unknown): RumbleApiFile {
  const row = asRecord(value);
  return { url: row ? text(row.url, 2_000) : "" };
}

/**
 * Validate a URL the user pasted. Only Rumble's own HTTPS origin is accepted —
 * anything else is a paste mistake, and the app should say so rather than poll
 * a stranger's server with a secret in the query string.
 */
export function rumbleApiUrlError(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return "Paste your Rumble Live Stream API URL first.";
  if (trimmed.length > 2_000) return "That URL is too long to be a Rumble API URL.";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "That does not look like a URL. Copy the full address from rumble.com/account/livestream-api.";
  }
  if (parsed.protocol !== "https:") return "The Rumble API URL starts with https:// — check what was pasted.";
  if (parsed.username || parsed.password) return "That URL has credentials in it. Copy the address from rumble.com/account/livestream-api.";
  if (parsed.port && parsed.port !== "443") return "That URL uses an unusual port. Copy the address from rumble.com/account/livestream-api.";
  if (parsed.hostname !== "rumble.com" && parsed.hostname !== "www.rumble.com") {
    return "That URL is not on rumble.com. Copy the address from rumble.com/account/livestream-api.";
  }
  return null;
}
