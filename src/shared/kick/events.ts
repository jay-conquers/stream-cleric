import { colorForName } from "../emote-url";
import type { ChatRole, NormalizedBadge, NormalizedChatMessage } from "../platform/types";
import { asRecord, scalarText } from "../record";

/** Kick counts a timeout in minutes, from 1 minute through 7 days. */
export const KICK_TIMEOUT_MAX_MINUTES = 10_080;
export const KICK_CHAT_MAX = 500;

const KICK_EMOTE = /\[emote:(\d+):([^\]]+)\]/g;

export interface KickEmotePiece {
  name: string;
  url: string;
}

export interface KickChatLine {
  messageId: string;
  channelId: string;
  channelSlug: string;
  text: string;
  publishedAt: number;
  color: string;
  emotes: KickEmotePiece[];
  user: {
    id: string;
    login: string;
    displayName: string;
    roles: ChatRole[];
    badges: NormalizedBadge[];
  };
}

export interface KickModerationLine {
  action: "ban" | "timeout";
  actor: string;
  target: string;
  targetId: string;
  broadcasterId: string;
  channelSlug: string;
  reason: string;
  durationSeconds: number | null;
  timestamp: number;
}

export interface KickLiveLine {
  live: boolean;
  title: string;
  broadcasterId: string;
  channelSlug: string;
}

export interface KickNoticeLine {
  id: string;
  noticeKind: "follow" | "sub" | "resub" | "subgift";
  channelSlug: string;
  channelId: string;
  userId: string;
  login: string;
  displayName: string;
  anonymous: boolean;
  amount: string;
  count: number;
  at: number;
}

/** Shorter than a minute rounds up. Longer than 7 days is rejected. */
export function kickTimeoutMinutes(seconds: number): number {
  if (!Number.isInteger(seconds) || seconds < 1) throw new Error("Enter a timeout from 1 second to 14 days.");
  const minutes = Math.ceil(seconds / 60);
  if (minutes > KICK_TIMEOUT_MAX_MINUTES) throw new Error("Kick timeouts stop at 7 days.");
  return minutes;
}

export function kickEmoteUrl(id: string): string {
  return `https://files.kick.com/emotes/${id}/fullsize`;
}

/**
 * `chat.message.sent` becomes the shared chat line.
 * Emote tokens become the emote name, which is what a command should see.
 */
export function mapKickChatEvent(body: unknown, now = Date.now()): KickChatLine | null {
  const row = asRecord(body);
  if (!row || Array.isArray(body)) return null;
  const messageId = scalarText(row.message_id);
  const content = typeof row.content === "string" ? row.content : "";
  if (!messageId || !content.trim()) return null;
  const broadcaster = asRecord(row.broadcaster);
  const sender = asRecord(row.sender);
  const identity = asRecord(sender?.identity);
  const userId = sender?.is_anonymous === true ? "" : scalarText(sender?.user_id);
  const username = sender?.is_anonymous === true ? "anonymous" : scalarText(sender?.username) || "kick";
  const broadcasterId = scalarText(broadcaster?.user_id);
  const roles = rolesFor(identity, userId, broadcasterId);
  const badges = badgesFor(identity, roles);
  const pieces = splitKickContent(content);
  const published = Date.parse(scalarText(row.created_at));
  return {
    messageId,
    channelId: broadcasterId,
    channelSlug: scalarText(broadcaster?.channel_slug),
    text: pieces.plain,
    publishedAt: Number.isFinite(published) ? published : now,
    color: colorForName(username, scalarText(identity?.username_color)),
    emotes: pieces.emotes,
    user: {
      id: userId,
      login: username.toLowerCase(),
      displayName: username,
      roles,
      badges,
    },
  };
}

export function kickLineToNormalized(line: KickChatLine): NormalizedChatMessage {
  return {
    platform: "kick",
    messageId: line.messageId,
    channelId: line.channelId,
    text: line.text,
    publishedAt: line.publishedAt,
    user: {
      id: line.user.id,
      login: line.user.login,
      displayName: line.user.displayName,
      roles: line.user.roles,
      badges: line.user.badges,
    },
  };
}

/** `moderation.banned`. A missing expiry is a ban. An expiry is a timeout. */
export function mapKickModerationEvent(body: unknown, now = Date.now()): KickModerationLine | null {
  const row = asRecord(body);
  if (!row || Array.isArray(body)) return null;
  const metadata = asRecord(row.metadata);
  const banned = asRecord(row.banned_user);
  const moderator = asRecord(row.moderator);
  const broadcaster = asRecord(row.broadcaster);
  const target = scalarText(banned?.username);
  const targetId = scalarText(banned?.user_id);
  if (!target && !targetId) return null;
  const expires = scalarText(metadata?.expires_at);
  const created = Date.parse(scalarText(metadata?.created_at));
  const expiry = expires ? Date.parse(expires) : Number.NaN;
  const timeout = Boolean(expires) && Number.isFinite(expiry);
  const durationSeconds = timeout ? Math.max(1, Math.round((expiry - (Number.isFinite(created) ? created : now)) / 1000)) : null;
  return {
    action: timeout ? "timeout" : "ban",
    actor: scalarText(moderator?.username),
    target: target || targetId,
    targetId,
    broadcasterId: scalarText(broadcaster?.user_id),
    channelSlug: scalarText(broadcaster?.channel_slug),
    reason: scalarText(metadata?.reason).slice(0, 200),
    durationSeconds,
    timestamp: Number.isFinite(created) ? created : now,
  };
}

/**
 * channel.followed version 1. The relay message id is the source id.
 * The payload has no follow time. Profile pictures are not copied.
 */
export function mapKickFollowEvent(body: unknown, sourceId: string, now = Date.now()): KickNoticeLine | null {
  const id = sourceId.trim();
  const row = asRecord(body);
  if (!id || !row || Array.isArray(body)) return null;
  const person = personFrom(asRecord(row.follower));
  if (!person) return null;
  const broadcaster = asRecord(row.broadcaster);
  return noticeLine({
    id,
    noticeKind: "follow",
    broadcaster,
    person,
    amount: "",
    count: 1,
    at: timeFrom(row.created_at, now),
  });
}

/** channel.subscription.new is a sub. channel.subscription.renewal is a resub. */
export function mapKickSubscriptionEvent(
  body: unknown,
  sourceId: string,
  kind: "sub" | "resub",
  now = Date.now(),
): KickNoticeLine | null {
  const id = sourceId.trim();
  const row = asRecord(body);
  if (!id || !row || Array.isArray(body)) return null;
  const person = personFrom(asRecord(row.subscriber));
  if (!person) return null;
  const duration = positiveInt(row.duration);
  return noticeLine({
    id,
    noticeKind: kind,
    broadcaster: asRecord(row.broadcaster),
    person,
    amount: duration ? `${duration} mo` : "",
    count: 1,
    at: timeFrom(row.created_at, now),
  });
}

/**
 * channel.subscription.gifts version 1. One webhook is one gift event.
 * The count is the giftee list, or 1 when Kick names a gifter and no giftees.
 */
export function mapKickGiftEvent(body: unknown, sourceId: string, now = Date.now()): KickNoticeLine | null {
  const id = sourceId.trim();
  const row = asRecord(body);
  if (!id || !row || Array.isArray(body)) return null;
  const person = personFrom(asRecord(row.gifter));
  if (!person) return null;
  const giftees = Array.isArray(row.giftees) ? row.giftees.length : 0;
  const count = Math.min(10_000, Math.max(giftees, 1));
  return noticeLine({
    id,
    noticeKind: "subgift",
    broadcaster: asRecord(row.broadcaster),
    person,
    amount: String(count),
    count,
    at: timeFrom(row.created_at, now),
  });
}

export function mapKickLiveEvent(body: unknown): KickLiveLine | null {
  const row = asRecord(body);
  if (!row || Array.isArray(body) || typeof row.is_live !== "boolean") return null;
  const broadcaster = asRecord(row.broadcaster);
  return {
    live: row.is_live,
    title: scalarText(row.title).slice(0, 200),
    broadcasterId: scalarText(broadcaster?.user_id),
    channelSlug: scalarText(broadcaster?.channel_slug),
  };
}

function noticeLine(input: {
  id: string;
  noticeKind: KickNoticeLine["noticeKind"];
  broadcaster: Record<string, unknown> | null;
  person: { userId: string; login: string; displayName: string; anonymous: boolean };
  amount: string;
  count: number;
  at: number;
}): KickNoticeLine {
  return {
    id: input.id.slice(0, 120),
    noticeKind: input.noticeKind,
    channelSlug: scalarText(input.broadcaster?.channel_slug).slice(0, 40),
    channelId: scalarText(input.broadcaster?.user_id).slice(0, 40),
    userId: input.person.userId.slice(0, 40),
    login: input.person.login.slice(0, 40),
    displayName: input.person.displayName.slice(0, 40),
    anonymous: input.person.anonymous,
    amount: input.amount.slice(0, 40),
    count: input.count,
    at: input.at,
  };
}

function personFrom(row: Record<string, unknown> | null): { userId: string; login: string; displayName: string; anonymous: boolean } | null {
  if (!row) return null;
  const anonymous = row.is_anonymous === true;
  const userId = anonymous ? "" : scalarText(row.user_id);
  const username = anonymous ? "" : scalarText(row.username);
  if (!anonymous && !userId && !username) return null;
  return {
    userId,
    login: anonymous ? "" : username.toLowerCase(),
    displayName: username || "someone",
    anonymous: anonymous || !username,
  };
}

function timeFrom(value: unknown, now: number): number {
  const parsed = Date.parse(scalarText(value));
  return Number.isFinite(parsed) ? parsed : now;
}

function positiveInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0 && value < 10_000) return value;
  return null;
}

function splitKickContent(content: string): { plain: string; emotes: KickEmotePiece[] } {
  const emotes: KickEmotePiece[] = [];
  const plain = content
    .replace(KICK_EMOTE, (_full, id: string, name: string) => {
      const label = name.trim() || id;
      emotes.push({ name: label, url: kickEmoteUrl(id) });
      return label;
    })
    .replace(/\s+/g, " ")
    .trim();
  return { plain, emotes };
}

function rolesFor(identity: Record<string, unknown> | null, userId: string, broadcasterId: string): ChatRole[] {
  const roles: ChatRole[] = ["everyone"];
  const badges = Array.isArray(identity?.badges) ? identity.badges : [];
  for (const item of badges) {
    const badge = asRecord(item);
    const type = scalarText(badge?.type).toLowerCase();
    if ((type === "moderator" || type === "mod") && !roles.includes("mod")) roles.push("mod");
    if ((type === "subscriber" || type === "sub" || type === "founder") && !roles.includes("sub")) roles.push("sub");
    if (type === "vip" && !roles.includes("vip")) roles.push("vip");
    if ((type === "broadcaster" || type === "owner") && !roles.includes("broadcaster")) roles.push("broadcaster");
  }
  if (userId && broadcasterId && userId === broadcasterId && !roles.includes("broadcaster")) roles.push("broadcaster");
  return roles;
}

function badgesFor(identity: Record<string, unknown> | null, roles: readonly ChatRole[]): NormalizedBadge[] {
  const badges: NormalizedBadge[] = [];
  const raw = Array.isArray(identity?.badges) ? identity.badges : [];
  for (const item of raw) {
    const badge = asRecord(item);
    const label = scalarText(badge?.text) || scalarText(badge?.type);
    if (!label) continue;
    badges.push({ id: scalarText(badge?.type).toLowerCase() || label.toLowerCase(), label });
  }
  if (roles.includes("broadcaster") && !badges.some((badge) => badge.id === "broadcaster" || badge.id === "owner")) {
    badges.push({ id: "broadcaster", label: "Broadcaster" });
  }
  return badges;
}
