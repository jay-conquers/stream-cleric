import { asRecord, nonEmptyString } from "./record";
import { MODERATE_MANAGE_SCOPES } from "./scopes";

/**
 * Twitch chat settings and Shield Mode, as the Bot panel's Moderation pane
 * shows them. The values here are always a read-back from Twitch — the app
 * never treats its own last write as the truth.
 */
export interface ChatSettingsView {
  slowMode: boolean;
  /** Seconds between messages while slow mode is on. Null while it is off. */
  slowModeWaitSeconds: number | null;
  followerMode: boolean;
  /** Minutes a viewer must have followed before chatting. Null while follower-only is off. */
  followerModeDurationMinutes: number | null;
  subscriberMode: boolean;
  emoteMode: boolean;
  uniqueChatMode: boolean;
  nonModeratorChatDelay: boolean;
  /** Seconds a non-moderator's message is delayed. Null while the delay is off. */
  nonModeratorChatDelaySeconds: number | null;
}

/** The fields a settings save may change. Absent fields stay as they are. */
export interface ChatSettingsPatch {
  slowMode?: boolean;
  slowModeWaitSeconds?: number;
  followerMode?: boolean;
  followerModeDurationMinutes?: number;
  subscriberMode?: boolean;
  emoteMode?: boolean;
  uniqueChatMode?: boolean;
}

export interface ShieldModeView {
  active: boolean;
  /** Display name of the moderator who last turned Shield Mode on. Empty when it was never on. */
  moderatorName: string;
  /** When Shield Mode was last turned on, epoch milliseconds. Null when it was never on. */
  lastActivatedAt: number | null;
}

export const CHAT_SETTINGS_MANAGE_SCOPE = MODERATE_MANAGE_SCOPES[4];
export const SHIELD_MODE_MANAGE_SCOPE = MODERATE_MANAGE_SCOPES[5];
/** Reading Shield Mode status takes this scope or the manage scope. */
export const SHIELD_MODE_READ_SCOPE = "moderator:read:shield_mode";

/** Twitch's ranges for the two durations the pane edits. */
export const SLOW_WAIT_MIN_SECONDS = 3;
export const SLOW_WAIT_MAX_SECONDS = 120;
export const FOLLOWER_DURATION_MIN_MINUTES = 0;
export const FOLLOWER_DURATION_MAX_MINUTES = 129_600;

export function canManageChatSettings(scopes: readonly string[] | undefined): boolean {
  return (scopes ?? []).includes(CHAT_SETTINGS_MANAGE_SCOPE);
}

export function canManageShieldMode(scopes: readonly string[] | undefined): boolean {
  return (scopes ?? []).includes(SHIELD_MODE_MANAGE_SCOPE);
}

export function canReadShieldMode(scopes: readonly string[] | undefined): boolean {
  const granted = scopes ?? [];
  return granted.includes(SHIELD_MODE_READ_SCOPE) || granted.includes(SHIELD_MODE_MANAGE_SCOPE);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** One row of Helix Get Chat Settings (also the Update response shape). */
export function chatSettingsFromRecord(record: Record<string, unknown> | null): ChatSettingsView | null {
  if (!record) return null;
  return {
    slowMode: record.slow_mode === true,
    slowModeWaitSeconds: numberOrNull(record.slow_mode_wait_time),
    followerMode: record.follower_mode === true,
    followerModeDurationMinutes: numberOrNull(record.follower_mode_duration),
    subscriberMode: record.subscriber_mode === true,
    emoteMode: record.emote_mode === true,
    uniqueChatMode: record.unique_chat_mode === true,
    nonModeratorChatDelay: record.non_moderator_chat_delay === true,
    nonModeratorChatDelaySeconds: numberOrNull(record.non_moderator_chat_delay_duration),
  };
}

/** One row of Helix Get Shield Mode Status. Empty strings mean "never on". */
export function shieldModeFromRecord(record: Record<string, unknown> | null): ShieldModeView | null {
  if (!record) return null;
  const activated = typeof record.last_activated_at === "string" ? Date.parse(record.last_activated_at) : Number.NaN;
  return {
    active: record.is_active === true,
    moderatorName: nonEmptyString(record.moderator_name) ?? nonEmptyString(record.moderator_login) ?? "",
    lastActivatedAt: Number.isFinite(activated) ? activated : null,
  };
}

/**
 * Validate a settings patch the way Twitch will: durations only land with
 * their mode switched on in the same save, and inside Twitch's ranges.
 * Returns a plain-language problem, or null when the patch is sendable.
 */
export function chatSettingsPatchProblem(patch: ChatSettingsPatch): string | null {
  if (patch.slowModeWaitSeconds !== undefined) {
    if (patch.slowMode !== true) return "Turn slow mode on in the same save to set its wait.";
    if (!Number.isInteger(patch.slowModeWaitSeconds) || patch.slowModeWaitSeconds < SLOW_WAIT_MIN_SECONDS || patch.slowModeWaitSeconds > SLOW_WAIT_MAX_SECONDS) {
      return `Slow mode waits run from ${SLOW_WAIT_MIN_SECONDS} to ${SLOW_WAIT_MAX_SECONDS} seconds.`;
    }
  }
  if (patch.followerModeDurationMinutes !== undefined) {
    if (patch.followerMode !== true) return "Turn follower-only on in the same save to set its follow time.";
    if (
      !Number.isInteger(patch.followerModeDurationMinutes) ||
      patch.followerModeDurationMinutes < FOLLOWER_DURATION_MIN_MINUTES ||
      patch.followerModeDurationMinutes > FOLLOWER_DURATION_MAX_MINUTES
    ) {
      return `Follow time runs from ${FOLLOWER_DURATION_MIN_MINUTES} to ${FOLLOWER_DURATION_MAX_MINUTES} minutes (90 days).`;
    }
  }
  return null;
}

/** Pick the known fields out of an untrusted patch from the window. */
export function readChatSettingsPatch(input: unknown): ChatSettingsPatch {
  const record = asRecord(input);
  if (!record) return {};
  const patch: ChatSettingsPatch = {};
  if (typeof record.slowMode === "boolean") patch.slowMode = record.slowMode;
  if (typeof record.slowModeWaitSeconds === "number") patch.slowModeWaitSeconds = record.slowModeWaitSeconds;
  if (typeof record.followerMode === "boolean") patch.followerMode = record.followerMode;
  if (typeof record.followerModeDurationMinutes === "number") patch.followerModeDurationMinutes = record.followerModeDurationMinutes;
  if (typeof record.subscriberMode === "boolean") patch.subscriberMode = record.subscriberMode;
  if (typeof record.emoteMode === "boolean") patch.emoteMode = record.emoteMode;
  if (typeof record.uniqueChatMode === "boolean") patch.uniqueChatMode = record.uniqueChatMode;
  return patch;
}

/** The PATCH body for Update Chat Settings: only the fields being changed. */
export function chatSettingsPatchBody(patch: ChatSettingsPatch): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (patch.slowMode !== undefined) body.slow_mode = patch.slowMode;
  if (patch.slowModeWaitSeconds !== undefined) body.slow_mode_wait_time = patch.slowModeWaitSeconds;
  if (patch.followerMode !== undefined) body.follower_mode = patch.followerMode;
  if (patch.followerModeDurationMinutes !== undefined) body.follower_mode_duration = patch.followerModeDurationMinutes;
  if (patch.subscriberMode !== undefined) body.subscriber_mode = patch.subscriberMode;
  if (patch.emoteMode !== undefined) body.emote_mode = patch.emoteMode;
  if (patch.uniqueChatMode !== undefined) body.unique_chat_mode = patch.uniqueChatMode;
  return body;
}
