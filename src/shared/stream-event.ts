/**
 * Platform-neutral stream events. The desk runner is the only caller.
 * A missing or disabled actions.json still means nothing is posted.
 */

import { cheerBits } from "./feed-toggles";
import { jsonObject } from "./record";
import type { ChatMessage } from "./types";

export const STREAM_EVENT_VERSION = 1 as const;

export const STREAM_EVENT_KINDS = [
  "follow",
  "sub",
  "resub",
  "gift",
  "cheer",
  "raid",
  "redeem",
  "superchat",
  "supersticker",
  "membership",
  "gift-membership",
  "milestone",
  "kicks",
  "rant",
  "stream.online",
  "stream.offline",
  "chat.command",
  "tip",
  "hype-train-begin",
  "hype-train-record",
  "goal-begin",
  "goal-end",
  "charity",
] as const;

export type StreamEventKind = (typeof STREAM_EVENT_KINDS)[number];

export type StreamPlatform = "twitch" | "youtube" | "kick" | "rumble" | "donation";

export type StreamProvider = "" | "kofi" | "fourthwall" | "streamelements" | "streamlabs";

export interface StreamActor {
  id: string;
  login: string;
  displayName: string;
}

export interface StreamAmount {
  minor: number;
  currency: string;
  display: string;
}

export interface StreamEvent {
  v: typeof STREAM_EVENT_VERSION;
  id: string;
  sourceId: string;
  kind: StreamEventKind;
  platform: StreamPlatform;
  provider: StreamProvider;
  channel: string;
  at: number;
  actor: StreamActor;
  amount: StreamAmount | null;
  text: string;
  /** Reward title for a redeem. Empty for every other kind. */
  title: string;
  /** Extra template values such as months, goal type, or a hype-train level. Omitted when empty. */
  fields?: Record<string, string>;
  count: number;
  test: boolean;
  origin: "live" | "shared" | "replay";
}

const NAME_MAX = 40;
const TEXT_MAX = 200;
const DISPLAY_MAX = 40;
const ID_MAX = 180;

/** Drop C0 controls and DEL, then keep the first `max` code points. Non-strings become empty. */
export function sanitizeEventText(value: unknown, max: number): string {
  if (typeof value !== "string" || max < 1) return "";
  const stripped = value.replace(/[\u0000-\u001f\u007f]/g, "");
  return [...stripped].slice(0, max).join("");
}

export function streamEventId(kind: string, platform: string, provider: string, sourceId: string): string {
  return sanitizeEventText(`${kind}:${platform}:${provider}:${sourceId}`, ID_MAX);
}

interface ActorInput {
  id?: unknown;
  login?: unknown;
  displayName?: unknown;
}

interface BaseInput {
  sourceId?: unknown;
  channel?: unknown;
  at?: unknown;
  actor?: ActorInput;
  text?: unknown;
  title?: unknown;
  count?: unknown;
  test?: unknown;
}

function actorFrom(input: ActorInput | undefined, anonymous: boolean): StreamActor {
  if (anonymous) return { id: "", login: "", displayName: "someone" };
  const id = sanitizeEventText(input?.id, 80);
  const login = sanitizeEventText(input?.login, NAME_MAX).toLowerCase();
  const displayName = sanitizeEventText(input?.displayName, NAME_MAX) || login || "someone";
  return { id, login, displayName };
}

function when(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function countFrom(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) return 1;
  return Math.min(value, 10_000);
}

function fieldsFrom(value: Record<string, string> | undefined): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!value) return fields;
  for (const [key, raw] of Object.entries(value)) {
    const name = sanitizeEventText(key, 40);
    if (!/^[a-z0-9_]+$/.test(name)) continue;
    const text = sanitizeEventText(raw, 80);
    if (name && text) fields[name] = text;
  }
  return fields;
}

function build(
  kind: StreamEventKind,
  platform: StreamPlatform,
  input: BaseInput,
  extra: { amount?: StreamAmount | null; anonymous?: boolean; now?: number; fields?: Record<string, string> } = {},
): StreamEvent | null {
  const sourceId = sanitizeEventText(input.sourceId, 120);
  if (!sourceId) return null;
  const now = extra.now ?? Date.now();
  const provider: StreamProvider = "";
  return {
    v: STREAM_EVENT_VERSION,
    id: streamEventId(kind, platform, provider, sourceId),
    sourceId,
    kind,
    platform,
    provider,
    channel: sanitizeEventText(input.channel, NAME_MAX),
    at: when(input.at, now),
    actor: actorFrom(input.actor, extra.anonymous === true),
    amount: extra.amount ?? null,
    text: sanitizeEventText(input.text, TEXT_MAX),
    title: sanitizeEventText(input.title, 80),
    fields: fieldsFrom(extra.fields),
    count: countFrom(input.count),
    test: input.test === true,
    origin: "live",
  };
}

function bitsAmount(bits: number): StreamAmount {
  return { minor: bits, currency: "BITS", display: sanitizeEventText(`${bits} bits`, DISPLAY_MAX) };
}

const TWITCH_NOTICE_KIND: Record<string, StreamEventKind> = {
  sub: "sub",
  resub: "resub",
  sub_gift: "gift",
  community_sub_gift: "gift",
  gift_paid_upgrade: "gift",
  prime_paid_upgrade: "sub",
  raid: "raid",
};

/**
 * One Twitch chat-notification notice. Shared-chat types, unraid, charity,
 * badge tiers, and unknown types produce nothing.
 */
export function eventFromTwitchNotice(input: BaseInput & { noticeType?: unknown; viewers?: unknown }, now = Date.now()): StreamEvent | null {
  const noticeType = sanitizeEventText(input.noticeType, 80);
  if (!noticeType || noticeType.startsWith("shared_chat_")) return null;
  const kind = TWITCH_NOTICE_KIND[noticeType];
  if (!kind) return null;
  const viewers = typeof input.viewers === "number" && Number.isInteger(input.viewers) && input.viewers > 0 ? input.viewers : undefined;
  return build(kind, "twitch", { ...input, count: kind === "raid" && viewers ? viewers : input.count }, { now });
}

/** channel.follow. Requires a user id or a login, plus the follow time when Twitch sent one. */
export function eventFromTwitchFollow(
  input: BaseInput & { followedAt?: unknown },
  now = Date.now(),
): StreamEvent | null {
  const userId = sanitizeEventText(input.actor?.id, 80);
  const login = sanitizeEventText(input.actor?.login, NAME_MAX).toLowerCase();
  if (!userId && !login) return null;
  const followedAt = sanitizeEventText(input.followedAt, 40);
  const sourceId = sanitizeEventText(`${userId || login}:${followedAt || when(input.at, now)}`, 120);
  return build("follow", "twitch", { ...input, sourceId }, { now });
}

/** IRC bits tag. Used only while channel.cheer is not subscribed. A missing or zero bits tag is not a cheer. */
export function eventFromIrcCheer(input: BaseInput & { bits?: unknown; anonymous?: unknown }, now = Date.now()): StreamEvent | null {
  const bits = typeof input.bits === "number" ? input.bits : Number(input.bits);
  if (!Number.isInteger(bits) || bits < 1) return null;
  return build("cheer", "twitch", input, {
    now,
    anonymous: input.anonymous === true,
    amount: bitsAmount(bits),
  });
}

const YOUTUBE_KIND: Record<string, StreamEventKind> = {
  superchat: "superchat",
  supersticker: "supersticker",
  membership: "membership",
  "gifted-membership": "gift-membership",
  milestone: "milestone",
};

/** A YouTube page-reader line. Ordinary chat and unknown notice kinds produce nothing. */
export function eventFromYoutubeNotice(
  input: BaseInput & { noticeKind?: unknown },
  now = Date.now(),
): StreamEvent | null {
  const noticeKind = sanitizeEventText(input.noticeKind, 40);
  const kind = YOUTUBE_KIND[noticeKind];
  if (!kind) return null;
  return build(kind, "youtube", input, { now });
}

function usdAmount(cents: unknown): StreamAmount | null {
  const value = typeof cents === "number" ? cents : Number(cents);
  if (!Number.isInteger(value) || value < 1) return null;
  return { minor: value, currency: "USD", display: sanitizeEventText(`$${(value / 100).toFixed(2)}`, DISPLAY_MAX) };
}

/** One new Rumble follower from the Live Stream API's recent-followers window. */
export function eventFromRumbleFollow(input: BaseInput, now = Date.now()): StreamEvent | null {
  const login = sanitizeEventText(input.actor?.login, NAME_MAX).toLowerCase();
  if (!login) return null;
  return build("follow", "rumble", input, { now });
}

/** One new Rumble subscriber. The API reports the subscription price as the amount. */
export function eventFromRumbleSub(input: BaseInput & { amountCents?: unknown }, now = Date.now()): StreamEvent | null {
  const login = sanitizeEventText(input.actor?.login, NAME_MAX).toLowerCase();
  if (!login) return null;
  return build("sub", "rumble", input, { now, amount: usdAmount(input.amountCents) });
}

/** One Rumble gifted-sub purchase. `count` is how many subs were gifted. The API gives these no timestamp. */
export function eventFromRumbleGift(input: BaseInput, now = Date.now()): StreamEvent | null {
  const login = sanitizeEventText(input.actor?.login, NAME_MAX).toLowerCase();
  if (!login) return null;
  return build("gift", "rumble", input, { now });
}

/** One Rumble rant: a paid chat message. The amount is required — a rant without one is not a rant. */
export function eventFromRumbleRant(input: BaseInput & { amountCents?: unknown }, now = Date.now()): StreamEvent | null {
  const login = sanitizeEventText(input.actor?.login, NAME_MAX).toLowerCase();
  const amount = usdAmount(input.amountCents);
  if (!login || !amount) return null;
  return build("rant", "rumble", input, { now, amount });
}

/** One channel-point redemption. `title` is the reward title. `text` is the viewer's input. */
export function eventFromRedeem(input: BaseInput, now = Date.now()): StreamEvent | null {
  return build("redeem", "twitch", input, { now });
}

const DESK_KIND: Record<string, StreamEventKind> = {
  follow: "follow",
  sub: "sub",
  resub: "resub",
  subgift: "gift",
  cheer: "cheer",
  raid: "raid",
  superchat: "superchat",
  supersticker: "supersticker",
  membership: "membership",
  "gifted-membership": "gift-membership",
  milestone: "milestone",
  "stream-online": "stream.online",
  "stream-offline": "stream.offline",
};

/** A chat-column line. Redeems are omitted here; the redeem socket fills those. */
export function eventFromDeskLine(input: BaseInput & { noticeKind?: unknown; platform?: unknown; noticeType?: unknown }): StreamEvent | null {
  const noticeType = sanitizeEventText(input.noticeType, 80);
  if (noticeType === "unraid" || noticeType.startsWith("shared_chat_")) return null;
  const platform = input.platform === "youtube" || input.platform === "kick" || input.platform === "twitch" ? input.platform : null;
  if (!platform) return null;
  const noticeKind = sanitizeEventText(input.noticeKind, 40);
  if (noticeKind === "redemption") return null;
  const mapped = DESK_KIND[noticeKind];
  if (mapped) return build(mapped, platform, input);
  const command = commandToken(sanitizeEventText(input.text, TEXT_MAX));
  if (!command) return null;
  return build("chat.command", platform, input);
}

function commandToken(text: string): string {
  const token = text.trim().split(/\s+/)[0] ?? "";
  if (!token.startsWith("!")) return "";
  return token.slice(1).replace(/[^A-Za-z0-9_].*$/, "");
}

const GOAL_TYPE_LABEL: Record<string, string> = {
  follow: "followers",
  subscription: "subscriptions",
  subscription_count: "subscribers",
  new_subscription: "new subscriptions",
  new_subscription_count: "new subscribers",
  new_bit: "bits",
  new_cheerer: "cheers",
};

function goalTypeLabel(value: unknown): string {
  const raw = sanitizeEventText(value, 40);
  return GOAL_TYPE_LABEL[raw] || raw.replaceAll("_", " ");
}

function moneyAmount(amount: unknown): StreamAmount | null {
  const row = amount && typeof amount === "object" ? (amount as Record<string, unknown>) : null;
  if (!row) return null;
  const value = typeof row.value === "number" ? row.value : Number(row.value);
  const places = typeof row.decimal_places === "number" ? row.decimal_places : Number(row.decimal_places);
  const currency = sanitizeEventText(row.currency, 8).toUpperCase();
  if (!Number.isInteger(value) || value < 1 || !Number.isInteger(places) || places < 0 || places > 4 || !/^[A-Z]{3}$/.test(currency)) return null;
  const scale = 10 ** places;
  const major = value / scale;
  const display = sanitizeEventText(`${major.toFixed(places)} ${currency}`, DISPLAY_MAX);
  return { minor: value, currency, display };
}

function eventBody(body: unknown): Record<string, unknown> | null {
  const root = jsonObject(body);
  return jsonObject(jsonObject(root?.payload)?.event) ?? jsonObject(root?.event) ?? jsonObject(root);
}

/** channel.hype_train.begin version 2. `all_time_high_level` is the previous record. */
export function eventFromHypeBegin(body: unknown, now = Date.now()): StreamEvent | null {
  const event = eventBody(body);
  if (!event) return null;
  const id = sanitizeEventText(event.id, 80);
  const level = positive(event.level);
  if (!id || level == null || level < 1) return null;
  const high = positive(event.all_time_high_level) ?? 1;
  return build("hype-train-begin", "twitch", {
    sourceId: id,
    channel: event.broadcaster_user_login,
    at: now,
    actor: { displayName: "Hype Train", login: "hype-train" },
    count: level,
  }, {
    now,
    fields: { level: String(level), all_time_high_level: String(high) },
  });
}

/** Facts from channel.hype_train.progress version 2. A record alert is decided by the caller. */
export function hypeProgress(body: unknown): { id: string; level: number; allTimeHighLevel?: number } | null {
  const event = eventBody(body);
  if (!event) return null;
  const id = sanitizeEventText(event.id, 80);
  const level = positive(event.level);
  if (!id || level == null || level < 1) return null;
  const high = positive(event.all_time_high_level);
  return high == null ? { id, level } : { id, level, allTimeHighLevel: high };
}

/** One new all-time-high level. `all_time_high_level` is the level that set the record. */
export function eventFromHypeRecord(id: string, level: number, now = Date.now()): StreamEvent | null {
  return build("hype-train-record", "twitch", {
    sourceId: `${id}:${level}`,
    at: now,
    actor: { displayName: "Hype Train", login: "hype-train" },
    count: level,
  }, {
    now,
    fields: { level: String(level), all_time_high_level: String(level) },
  });
}

/** channel.goal.begin version 1. */
export function eventFromGoalBegin(body: unknown, now = Date.now()): StreamEvent | null {
  const event = eventBody(body);
  if (!event) return null;
  const id = sanitizeEventText(event.id, 80);
  const goalType = goalTypeLabel(event.type);
  const target = positive(event.target_amount);
  if (!id || !goalType || target == null || target < 1) return null;
  return build("goal-begin", "twitch", {
    sourceId: id,
    channel: event.broadcaster_user_login,
    at: now,
    actor: { displayName: "Goal", login: "goal" },
    text: event.description,
    count: target,
  }, {
    now,
    fields: { goal_type: goalType, target_amount: String(target) },
  });
}

/** channel.goal.end version 1. A goal that ended short produces nothing. */
export function eventFromGoalEnd(body: unknown, now = Date.now()): StreamEvent | null {
  const event = eventBody(body);
  if (!event || event.is_achieved !== true) return null;
  const id = sanitizeEventText(event.id, 80);
  const goalType = goalTypeLabel(event.type);
  const target = positive(event.target_amount);
  if (!id || !goalType || target == null || target < 1) return null;
  return build("goal-end", "twitch", {
    sourceId: `${id}:achieved`,
    channel: event.broadcaster_user_login,
    at: now,
    actor: { displayName: "Goal", login: "goal" },
    text: event.description,
    count: target,
  }, {
    now,
    fields: { goal_type: goalType, target_amount: String(target) },
  });
}

/** channel.charity_campaign.donate version 1. The amount is major units in `display`. */
export function eventFromCharity(body: unknown, now = Date.now()): StreamEvent | null {
  const event = eventBody(body);
  if (!event) return null;
  const id = sanitizeEventText(event.id, 120);
  const amount = moneyAmount(event.amount);
  const charity = sanitizeEventText(event.charity_name, 80);
  if (!id || !amount || !charity) return null;
  const name = sanitizeEventText(event.user_name, NAME_MAX) || sanitizeEventText(event.user_login, NAME_MAX) || "someone";
  return build("charity", "twitch", {
    sourceId: id,
    channel: event.broadcaster_user_login,
    at: now,
    actor: { id: event.user_id, login: event.user_login, displayName: name },
    text: "",
  }, {
    now,
    amount,
    fields: { charity_name: charity, username: name },
  });
}

function positive(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 1_000_000_000) return null;
  return number;
}

/** One chat-column line, with raid and shared-chat guards applied. */
export function eventFromChatMessage(message: ChatMessage): StreamEvent | null {
  const noticeType = message.noticeId ?? "";
  if (noticeType === "unraid" || noticeType.startsWith("shared_chat_")) return null;
  if (message.noticeKind === "redemption") {
    return eventFromRedeem({
      sourceId: message.id,
      channel: message.channel,
      title: message.notice ?? "",
      text: message.amount || message.plainText,
      at: message.timestamp,
      actor: { id: message.authorId, login: message.username, displayName: message.displayName },
    });
  }
  const base = {
    sourceId: message.id,
    channel: message.channel,
    text: message.plainText,
    at: message.timestamp,
    actor: { id: message.authorId, login: message.username, displayName: message.displayName },
    noticeKind: message.noticeKind,
    noticeType,
    platform: message.platform,
  };
  if (message.noticeKind === "cheer" && message.platform === "twitch") {
    const bits = cheerBits(message);
    if (bits) return eventFromIrcCheer({ ...base, bits, anonymous: !message.authorId });
  }
  let count: number | undefined;
  if (message.noticeKind === "raid") {
    const viewers = /^(\d+) viewers$/.exec(message.amount ?? "");
    if (viewers) count = Number(viewers[1]);
  }
  if (message.noticeKind === "subgift") {
    const gifts = /^(\d+)/.exec(message.amount ?? "") ?? /gifted\s+(\d+)/i.exec(message.plainText);
    if (gifts?.[1]) count = Number(gifts[1]);
  }
  const event = eventFromDeskLine({ ...base, count });
  if (!event || event.kind !== "resub") return event;
  const months = /(\d+)\s+months?/i.exec(message.plainText);
  if (!months?.[1]) return event;
  return { ...event, fields: { ...event.fields, months: months[1] } };
}
