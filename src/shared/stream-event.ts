/**
 * Platform-neutral stream events. The desk runner is the only caller.
 * A missing or disabled actions.json still means nothing is posted.
 */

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
  "stream.online",
  "stream.offline",
  "chat.command",
  "tip",
] as const;

export type StreamEventKind = (typeof STREAM_EVENT_KINDS)[number];

export type StreamPlatform = "twitch" | "youtube" | "kick" | "donation";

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

function build(
  kind: StreamEventKind,
  platform: StreamPlatform,
  input: BaseInput,
  extra: { amount?: StreamAmount | null; anonymous?: boolean; now?: number } = {},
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
export function eventFromDeskLine(input: BaseInput & { noticeKind?: unknown; platform?: unknown }): StreamEvent | null {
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
