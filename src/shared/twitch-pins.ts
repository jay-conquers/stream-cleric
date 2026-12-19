import { asRecord } from "./record";

/** A user token with either of these can read the channel's current pin. */
export const PIN_READ_SCOPES = ["moderator:manage:chat_messages", "moderator:read:chat_messages"] as const;

/** Pinning, updating, and unpinning need this one. */
export const PIN_MANAGE_SCOPE = "moderator:manage:chat_messages";

export const PIN_DURATION_MIN_SECONDS = 30;
export const PIN_DURATION_MAX_SECONDS = 1800;

/** Twitch pins by default until the stream ends. These stay inside its 30 s–1800 s window. */
export const PIN_DURATION_PRESETS = [
  { id: "1m", label: "1 min", seconds: 60 },
  { id: "5m", label: "5 min", seconds: 300 },
  { id: "10m", label: "10 min", seconds: 600 },
  { id: "30m", label: "30 min", seconds: 1800 },
] as const;

export const PIN_RECONNECT_TEXT = "Reconnect Twitch to enable pinning.";
export const PIN_LOGIN_TEXT = "Log in with Twitch to pin messages.";

/** The pinned message as Get Pinned Chat Message returns it, narrowed to what the banner shows. */
export interface PinnedChatMessage {
  messageId: string;
  text: string;
  authorId: string;
  authorLogin: string;
  authorName: string;
  pinnedById: string;
  pinnedByLogin: string;
  pinnedByName: string;
  startsAt: string;
  /** Null means pinned until the stream ends. */
  endsAt: string | null;
  updatedAt: string;
}

/**
 * What the Twitch chat view needs to draw the banner and decide on pin actions.
 * `reconnect` is the sentence to show when this login cannot pin; it is empty
 * when the login is fine. A missing read scope hides the banner quietly.
 */
export interface TwitchPinState {
  pin: PinnedChatMessage | null;
  canRead: boolean;
  canManage: boolean;
  reconnect: string;
}

export function emptyTwitchPinState(): TwitchPinState {
  return { pin: null, canRead: false, canManage: false, reconnect: "" };
}

export function canReadTwitchPins(scopes: readonly string[]): boolean {
  return PIN_READ_SCOPES.some((scope) => scopes.includes(scope));
}

export function canManageTwitchPins(scopes: readonly string[]): boolean {
  return scopes.includes(PIN_MANAGE_SCOPE);
}

/** An IRC message id is the UUID Twitch's pin endpoints expect. */
export function pinnableTwitchMessageId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

export type PinDurationRead = { ok: true; seconds: number | null } | { ok: false; problem: string };

/** Null (or an omitted value) is Twitch's "until the stream ends". */
export function readPinDuration(value: unknown): PinDurationRead {
  if (value === undefined || value === null) return { ok: true, seconds: null };
  if (typeof value !== "number" || !Number.isInteger(value) || value < PIN_DURATION_MIN_SECONDS || value > PIN_DURATION_MAX_SECONDS) {
    return { ok: false, problem: `Pin durations run from ${PIN_DURATION_MIN_SECONDS} seconds to ${PIN_DURATION_MAX_SECONDS / 60} minutes.` };
  }
  return { ok: true, seconds: value };
}

export function pinnedMessageFromRecord(value: unknown): PinnedChatMessage | null {
  const row = asRecord(value);
  const messageId = str(row?.message_id);
  if (!messageId) return null;
  const message = asRecord(row?.message);
  return {
    messageId,
    text: str(message?.text),
    authorId: str(row?.sender_user_id),
    authorLogin: str(row?.sender_user_login),
    authorName: str(row?.sender_user_name) || str(row?.sender_user_login),
    pinnedById: str(row?.pinned_by_user_id),
    pinnedByLogin: str(row?.pinned_by_user_login),
    pinnedByName: str(row?.pinned_by_user_name) || str(row?.pinned_by_user_login),
    startsAt: str(row?.starts_at),
    endsAt: str(row?.ends_at) || null,
    updatedAt: str(row?.updated_at),
  };
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
