import type { SettingsPatch } from "../shared/api";
import { defaultChatAlert, mergeChatAlert, type ChatAlertSettings } from "../shared/chat-alert";
import { defaultFeed, mergeFeed, type FeedToggles } from "../shared/feed-toggles";
import { normalizeRelayUrl } from "../shared/kick/protocol";
import { OVERLAY_PORT_ERROR } from "../shared/overlay-address";
import { BITS_READ_SCOPE, CHATTER_SCOPE, CLIPS_SCOPE, MODERATE_MANAGE_SCOPES, MODERATE_READ_SCOPES } from "../shared/scopes";
import type { Settings } from "../shared/types";

/** Shown on the Twitch card. A normal login does not need this list open. */
export const TWITCH_SCOPE_REASONS = [
  ["chat:read", "Read chat while logged in"],
  ["chat:edit", "Send chat if the normal path fails"],
  ["user:write:chat", "Send chat from this app"],
  ["user:read:chat", "Show subs, raids, watch streaks, and mod anniversaries"],
  ["channel:manage:broadcast", "Change title, category, and tags"],
  ["channel:read:redemptions", "Hear channel point redeems and import the reward list"],
  ["channel:manage:redemptions", "Create rewards this app owns"],
  ["moderator:read:followers", "Show new follows"],
  [BITS_READ_SCOPE, "Show cheers. Power-ups are not shown."],
  [CLIPS_SCOPE, "Create clips from your VODs for Highlights"],
  [MODERATE_MANAGE_SCOPES[0], "Delete a chat message"],
  [MODERATE_MANAGE_SCOPES[1], "Timeout, ban, and unban"],
  [MODERATE_MANAGE_SCOPES[2], "Warn a viewer"],
  [MODERATE_MANAGE_SCOPES[3], "Decide unban requests"],
  [MODERATE_MANAGE_SCOPES[4], "Change chat settings (slow mode, follower-only, and more)"],
  [MODERATE_MANAGE_SCOPES[5], "Turn shield mode on and off"],
  [MODERATE_MANAGE_SCOPES[6], "Block words and phrases in chat"],
  [CHATTER_SCOPE, "Suggest Twitch chatters when you type @"],
  ...MODERATE_READ_SCOPES.map((scope) => [scope, "Mod log"] as const),
] as const;

/** Left-nav sections. Older ids such as tabs, alerts, and advanced are not sections. */
export const SETTINGS_SECTION_LABELS = {
  platforms: "Accounts & connections",
  chat: "Chat",
  highlights: "Highlights",
  hosting: "Stream Cleric hosting",
  app: "App",
  integrations: "Integrations",
  support: "Support / Donations",
} as const;

/** Left-nav order on the Settings screen. */
export const SETTINGS_SECTIONS = [
  { id: "platforms", label: SETTINGS_SECTION_LABELS.platforms },
  { id: "chat", label: SETTINGS_SECTION_LABELS.chat },
  { id: "highlights", label: SETTINGS_SECTION_LABELS.highlights },
  { id: "hosting", label: SETTINGS_SECTION_LABELS.hosting },
  { id: "app", label: SETTINGS_SECTION_LABELS.app },
  { id: "integrations", label: SETTINGS_SECTION_LABELS.integrations },
  { id: "support", label: SETTINGS_SECTION_LABELS.support },
] as const;

export type SettingsSectionId = keyof typeof SETTINGS_SECTION_LABELS;

/** A click that should open Settings on one field. `token` changes on every click. */
export interface SettingsFocus {
  section: SettingsSectionId;
  elementId: string;
  token: number;
}

export function settingsSectionLabel(id: string): string {
  if (id in SETTINGS_SECTION_LABELS) return SETTINGS_SECTION_LABELS[id as SettingsSectionId];
  return id;
}

/** Fields the Settings save button writes. Other controls save on their own. */
export interface SettingsFormDraft {
  twitchClientId: string;
  twitchChannel: string;
  youtubeChannelId: string;
  kickRelayUrl: string;
  overlayPort: string;
  feed: FeedToggles;
  chatAlert: ChatAlertSettings;
}

export function settingsFormFromSettings(settings: Settings): SettingsFormDraft {
  return {
    twitchClientId: settings.twitchClientId,
    twitchChannel: settings.twitchChannel,
    youtubeChannelId: settings.youtubeChannelId,
    kickRelayUrl: settings.kickRelayUrl,
    overlayPort: String(settings.overlayPort),
    feed: settings.feed,
    chatAlert: settings.chatAlert ?? defaultChatAlert(),
  };
}

/**
 * True when Save would write something different.
 * A change that stores the same value, such as channel letter case, stays clean.
 */
export function settingsFormDirty(saved: Settings, draft: SettingsFormDraft): boolean {
  return canonicalSettingsForm(settingsFormFromSettings(saved)) !== canonicalSettingsForm(draft);
}

function canonicalSettingsForm(input: SettingsFormDraft): string {
  let relay = input.kickRelayUrl.trim();
  try {
    relay = normalizeRelayUrl(input.kickRelayUrl);
  } catch {
    relay = input.kickRelayUrl.trim();
  }
  const port = Number(input.overlayPort);
  return JSON.stringify({
    twitchClientId: input.twitchClientId.trim(),
    twitchChannel: input.twitchChannel.trim().replace(/^#/, "").toLowerCase(),
    youtubeChannelId: youtubeChannelIdFromInput(input.youtubeChannelId),
    kickRelayUrl: relay,
    overlayPort: Number.isFinite(port) ? port : input.overlayPort.trim(),
    feed: mergeFeed(defaultFeed(), input.feed),
    chatAlert: mergeChatAlert(defaultChatAlert(), input.chatAlert),
  });
}

/** A Studio or channel URL stores the UC id. Anything else is kept as typed. */
export function youtubeChannelIdFromInput(value: string): string {
  const text = value.trim();
  const match = text.match(/\/channel\/(UC[0-9A-Za-z_-]+)/i);
  return match?.[1] ?? text;
}

/** Validation sentences from the settings file, and the field they belong next to. */
const SETTINGS_FIELD_BY_ERROR: Record<string, string> = {
  "That client ID does not look like a Twitch client ID.": "twitchClientId",
  "Twitch channel should be the login name, like examplechannel.": "twitchChannel",
  "YouTube channel ID should look like UCxxxxxxxxxxxxxxxxxxxxxx.": "youtubeChannelId",
  [OVERLAY_PORT_ERROR]: "overlayPort",
  "Relay address should be a ws:// or wss:// URL.": "kickRelayUrl",
  "Put the relay secret in its own field. The address cannot carry a secret or a query string.": "kickRelayUrl",
  "A relay on another machine needs wss://.": "kickRelayUrl",
  "Relay address should start with ws:// or wss://.": "kickRelayUrl",
};

/** The settings.json key for a validation sentence, or null when the message is not about one field. */
export function settingsErrorField(message: string | null | undefined): string | null {
  if (!message) return null;
  return SETTINGS_FIELD_BY_ERROR[message] ?? null;
}

/**
 * Payload for the Settings form's Save button.
 * Keys match settings.json. Trimming matches the form that shipped before 0.14.0.
 * Platforms, the Kick secret, the Kick app, and the bot link save on their own.
 * autoImportFirebot stays in settings.json. This form does not write it.
 * The overlay port editor is on Overlay, next to the browser-source URL.
 * This patch still sends the saved port so a settings save does not clear it.
 */
export function settingsFormPatch(input: SettingsFormDraft): SettingsPatch {
  return {
    twitchClientId: input.twitchClientId.trim(),
    twitchChannel: input.twitchChannel.trim(),
    youtubeChannelId: youtubeChannelIdFromInput(input.youtubeChannelId),
    kickRelayUrl: input.kickRelayUrl.trim(),
    overlayPort: Number(input.overlayPort),
    feed: input.feed,
    chatAlert: input.chatAlert,
  };
}
