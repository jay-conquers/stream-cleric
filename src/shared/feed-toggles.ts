import type { ChatMessage } from "./types";
import type { WordEmote } from "./word-emotes";

/** Every alert the desk can show or hide. Mod log is separate because it never enters chat. */
export const NOTICE_KINDS = [
  "sub",
  "resub",
  "subgift",
  "raid",
  "cheer",
  "follow",
  "watch-streak",
  "mod-anniversary",
  "redemption",
  "superchat",
  "supersticker",
  "membership",
  "gifted-membership",
  "milestone",
  "stream-online",
  "stream-offline",
] as const;

/** Chat lines for these stay off until someone turns them on. Other notices stay on. */
const NOTICE_OFF_BY_DEFAULT = new Set<NoticeKind>(["stream-online", "stream-offline"]);

export type NoticeKind = (typeof NOTICE_KINDS)[number];

export interface EmoteFlags {
  bttv: boolean;
  ffz: boolean;
  seventv: boolean;
}

export interface FeedToggles {
  emotes: EmoteFlags;
  notices: Record<NoticeKind, boolean>;
  /**
   * Private mod log. Off stops recording. It is never sent to chat or an overlay.
   * Settings no longer shows a switch. The Chat button and Bot → Moderation still open the log.
   * An older file can still set this, and a save leaves the key in place.
   */
  modLog: boolean;
}

export const NOTICE_LABELS: { key: NoticeKind; label: string }[] = [
  { key: "sub", label: "Subscriptions" },
  { key: "resub", label: "Resubs" },
  { key: "subgift", label: "Gifted subs" },
  { key: "raid", label: "Raids" },
  { key: "cheer", label: "Cheers" },
  { key: "follow", label: "Follows" },
  { key: "watch-streak", label: "Watch streaks" },
  { key: "mod-anniversary", label: "Mod anniversaries" },
  { key: "redemption", label: "Channel point redeems" },
  { key: "superchat", label: "YouTube Super Chats" },
  { key: "supersticker", label: "YouTube Super Stickers" },
  { key: "membership", label: "YouTube memberships" },
  { key: "gifted-membership", label: "YouTube gifted memberships" },
  { key: "milestone", label: "YouTube milestones" },
  { key: "stream-online", label: "Stream started" },
  { key: "stream-offline", label: "Stream ended" },
];

export function defaultFeed(): FeedToggles {
  const notices = {} as Record<NoticeKind, boolean>;
  for (const kind of NOTICE_KINDS) notices[kind] = !NOTICE_OFF_BY_DEFAULT.has(kind);
  return {
    emotes: { bttv: true, ffz: true, seventv: true },
    notices,
    modLog: true,
  };
}

export function mergeFeed(current: FeedToggles, patch: unknown): FeedToggles {
  const base = current ?? defaultFeed();
  const row = patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
  const emotes = row.emotes && typeof row.emotes === "object" ? (row.emotes as Record<string, unknown>) : {};
  const noticesIn = row.notices && typeof row.notices === "object" ? (row.notices as Record<string, unknown>) : {};
  const notices = {} as Record<NoticeKind, boolean>;
  for (const kind of NOTICE_KINDS) {
    notices[kind] = typeof noticesIn[kind] === "boolean" ? noticesIn[kind] : base.notices[kind];
  }
  return {
    emotes: {
      bttv: typeof emotes.bttv === "boolean" ? emotes.bttv : base.emotes.bttv,
      ffz: typeof emotes.ffz === "boolean" ? emotes.ffz : base.emotes.ffz,
      seventv: typeof emotes.seventv === "boolean" ? emotes.seventv : base.emotes.seventv,
    },
    notices,
    modLog: typeof row.modLog === "boolean" ? row.modLog : base.modLog,
  };
}

export function noticeEnabled(feed: FeedToggles, kind: NoticeKind): boolean {
  return feed.notices[kind] !== false;
}

/** Notices that can arrive both from anonymous IRC and from EventSub. Cheers use a separate key. */
const DUAL_NOTICE = new Set<NoticeKind>(["sub", "resub", "subgift", "raid", "watch-streak", "mod-anniversary"]);

/** Twitch does not share an id between channel.cheer and the IRC bits tag. */
export const CHEER_DEDUPE_MS = 15_000;

export function emoteCount(message: ChatMessage): number {
  return message.segments.reduce((count, segment) => count + (segment.type === "emote" ? 1 : 0), 0);
}

/**
 * IRC and EventSub can describe the same notice. Keep the copy that actually
 * has emote images when the other one arrived as plain text.
 */
export function placeNotice(
  messages: readonly ChatMessage[],
  incoming: ChatMessage,
): { action: "add"; message: ChatMessage } | { action: "drop" } | { action: "replace"; id: string; message: ChatMessage } {
  if (incoming.noticeKind === "cheer") {
    const cheer = placeCheer(messages, incoming);
    if (cheer) return cheer;
  }
  const key = noticeDedupeKey(incoming);
  const existing = messages.find((item) => item.id === incoming.id || (key !== null && noticeDedupeKey(item) === key));
  if (!existing) return { action: "add", message: incoming };
  if (emoteCount(incoming) > emoteCount(existing)) {
    return { action: "replace", id: existing.id, message: { ...existing, segments: incoming.segments } };
  }
  return { action: "drop" };
}

/** Bits from a cheer amount such as "100 bits". Other notices do not use this. */
export function cheerBits(message: ChatMessage): number | null {
  const match = /^(\d+) bits$/.exec(message.amount ?? "");
  if (!match) return null;
  const bits = Number(match[1]);
  return Number.isInteger(bits) && bits > 0 ? bits : null;
}

/**
 * Named cheers match on user id and bit count.
 * Anonymous cheers match on bit count and message text. Twitch publishes no shared id.
 */
export function cheerDedupeKey(message: ChatMessage): string | null {
  if (message.noticeKind !== "cheer") return null;
  const bits = cheerBits(message);
  if (!bits) return null;
  if (!message.authorId) {
    const text = (message.plainText || "").toLowerCase().replace(/\s+/g, " ").trim();
    return `anon|${bits}|${text}`;
  }
  return `${message.authorId}|${bits}`;
}

function placeCheer(
  messages: readonly ChatMessage[],
  incoming: ChatMessage,
): { action: "add"; message: ChatMessage } | { action: "drop" } | { action: "replace"; id: string; message: ChatMessage } | null {
  const key = cheerDedupeKey(incoming);
  if (!key) return null;
  const existing = messages.find((item) => {
    if (cheerDedupeKey(item) !== key) return false;
    const gap = Math.abs(incoming.timestamp - item.timestamp);
    return gap <= CHEER_DEDUPE_MS;
  });
  if (!existing) return { action: "add", message: incoming };
  const eventsub = incoming.cheerVia === "eventsub" && existing.cheerVia !== "eventsub";
  if (eventsub) {
    const segments = emoteCount(existing) > emoteCount(incoming) ? existing.segments : incoming.segments;
    return { action: "replace", id: existing.id, message: { ...incoming, id: existing.id, segments, cheerVia: "eventsub" } };
  }
  if (emoteCount(incoming) > emoteCount(existing)) {
    return { action: "replace", id: existing.id, message: { ...existing, segments: incoming.segments } };
  }
  return { action: "drop" };
}

/** One thank-you per cheer. EventSub is the source once that subscription is up. */
export function shouldThankNotice(input: {
  noticeKind?: string;
  cheerVia?: "irc" | "eventsub";
  cheerEvents: boolean;
  alreadyThanked: boolean;
}): boolean {
  if (!input.noticeKind) return false;
  if (input.noticeKind !== "cheer") return true;
  if (input.cheerEvents && input.cheerVia !== "eventsub") return false;
  return !input.alreadyThanked;
}

export function noticeDedupeKey(message: ChatMessage): string | null {
  if (!message.noticeKind || !DUAL_NOTICE.has(message.noticeKind)) return null;
  const who = (message.authorId || message.username || "").toLowerCase();
  const text = (message.notice || message.plainText || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!who && !text) return null;
  return `${message.noticeKind}|${who}|${text}`;
}

export function filterWordEmotes(
  emotes: ReadonlyMap<string, WordEmote>,
  flags: EmoteFlags,
): ReadonlyMap<string, WordEmote> {
  if (flags.bttv && flags.ffz && flags.seventv) return emotes;
  const next = new Map<string, WordEmote>();
  for (const [name, emote] of emotes) {
    if (emote.source === "bttv" && !flags.bttv) continue;
    if (emote.source === "ffz" && !flags.ffz) continue;
    if (emote.source === "7tv" && !flags.seventv) continue;
    next.set(name, emote);
  }
  return next;
}
