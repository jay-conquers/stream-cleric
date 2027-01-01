/**
 * Read-tool names and the redaction rules.
 * Tests can inspect this list without opening a window or a socket.
 */

import { scrubPublicText } from "./event-frame";
import { jsonObject } from "./record";
import { STREAM_EVENT_KINDS } from "./stream-event";
import { parseBlockedWord, BLOCKED_WORDS_MAX, BLOCKED_WORD_MAX } from "./blocked-words";
import type { FilterWord } from "./bot-model";
import type { ShieldModeView } from "./chat-settings";
import type { UserLevel } from "./bot-model";
import type { ConnectionSide, Settings } from "./types";
import type { UpdatePhase } from "./app-update";
import { appearanceFrom } from "./appearance";
import { parseDashboardLayout, type DashboardLayoutSettings } from "./dashboard";
import { defaultFeed, mergeFeed, type FeedToggles } from "./feed-toggles";
import { defaultSendTargets, mergeSendTargets, type SendTargets } from "./send-targets";
import { defaultChatAlert, mergeChatAlert } from "./chat-alert";
import { defaultOptionalCounts, optionalCountsFrom, type OptionalCountSettings } from "./optional-counts";
import { parseSavedSelection, type PlatformSelection } from "./platform/selection";
import { DEFAULT_OVERLAY_PORT } from "./defaults";
import { isLiveValueKey, type LiveValueKey } from "./live-snapshot";
import { ALERT_KINDS, type AlertKind, type AlertPlatforms } from "./alerts";
import { HIGHLIGHT_STEPS, HIGHLIGHTS_AGENT_STEPS, HIGHLIGHTS_AI_PREFERENCES_MAX, HIGHLIGHTS_BRAINS, HIGHLIGHT_STEP_LABELS, HIGHLIGHTS_RUN_INDEX_REASON_MAX, type HighlightStepId, type HighlightsAgentStep, type HighlightsBrain, type RunStatus } from "./highlights";
import { MAX_TITLE_OPTIONS, SELECTION_EXCERPT_MAX, TITLE_LINE_MAX } from "./highlights-proposal";
import { HIGHLIGHTS_TRANSCRIPT_SEGMENT_MAX } from "./highlights-transcript";
import type { ReviewState } from "./highlights-review";
import type { CharacterVoiceStatus } from "./character-voice";
import { normalizeCharacterVoiceId } from "./character-voice";
import { canonicalSourceKey } from "./highlights-source-key";import { DEFAULT_BUILTIN_TTS, DEFAULT_TEMPLATES, TTS_TRIGGERS, type BuiltinTtsSettings, type TtsTemplateKey } from "./tts-builtin";
import { ASK_PROMPT_MAX } from "./ask-ai";
import { clampInt } from "./values";
import { resolveLayout, normalizeOverlayLayout } from "./overlay-layout";
import { MCP_RECENT_CAP, type McpStatus, type McpStatusPlatform } from "./mcp";
import { REDEEM_PROMPT_MAX } from "./redeems";
import type { BotInvokeFilter, BotInvokeOutcomeName } from "./bot-invoke";
import { normalizePlatformTarget, type PlatformTarget } from "./platform/target";
import { parsePollGraphStyle, type PollGraphStyle } from "./poll-graph";
import {
  defaultThumbnailStyleProfile,
  sanitizeThumbnailStyleProfile,
  type BundledThumbnailFontId,
  type ThumbnailFormatStyle,
  type ThumbnailLineStyle,
  type ThumbnailLogoStyle,
  type ThumbnailPanelStyle,
  type ThumbnailTextStyle,
} from "./thumbnail-style";
import {
  POLL_ANNOUNCE_LIMIT,
  POLL_HISTORY_LIMIT,
  POLL_MAX_OPTIONS,
  POLL_OPTION_LIMIT,
  POLL_QUESTION_LIMIT,
} from "./polls";

export const READ_TOOL_NAMES = [
  "status_read",
  "live_values_read",
  "stream_info_read",
  "category_search",
  "events_recent",
  "chat_recent",
  "unban_requests_list",
  "layouts_list",
  "overlay_settings_read",
  "widget_state_read",
  "actions_list",
  "redeems_list",
  "sound_timers_list",
  "event_alerts_read",
  "tts_status",
  "speech_settings_read",
  "character_voices_read",
  "ask_profiles_read",
  "ask_memory_read",
  "bot_state_read",
  "hooks_list",
  "bot_link_read",
  "polls_state",
  "settings_read",
  "connections_read",
  "update_status_read",
  "blocked_terms_read",
  "highlights_runs_read",
  "highlights_run_read",
  "highlights_sources_read",
  "highlights_candidates_read",
  "highlights_transcript_read",
  "highlights_selection_read",
  "highlights_proposal_read",
  "highlights_review_read",
  "highlights_pool_read",
  "highlights_settings_read",
  "thumbnail_style_read",
  "audit_recent",
] as const;

/**
 * The Highlights reads, and the six that name one run. The run reads take a
 * `runId` (`highlights_transcript_read` also takes an optional page); the four
 * that do not take no arguments. Kept here so the server, the tests, and the
 * docs agree on one list.
 */
export const HIGHLIGHTS_READ_TOOL_NAMES = [
  "highlights_runs_read",
  "highlights_run_read",
  "highlights_sources_read",
  "highlights_candidates_read",
  "highlights_transcript_read",
  "highlights_selection_read",
  "highlights_proposal_read",
  "highlights_review_read",
  "highlights_pool_read",
  "highlights_settings_read",
  "thumbnail_style_read",
] as const;

export const HIGHLIGHTS_RUN_READ_TOOL_NAMES = [
  "highlights_run_read",
  "highlights_candidates_read",
  "highlights_transcript_read",
  "highlights_selection_read",
  "highlights_proposal_read",
  "highlights_review_read",
] as const;

export const LOCAL_TOOL_NAMES = [
  "sound_timer_test",
  "tts_skip",
  "tts_pause",
  "tts_resume",
  "alert_skip",
  "alert_clear",
  "highlights_marker",
  "actions_panic",
] as const;

export const LIVE_TOOL_NAMES = [
  "chat_send",
  "chat_pin",
  "chat_unpin",
  "tts_speak",
  "layout_show",
  "redeem_test",
  "redeem_set_enabled",
  "action_trigger",
  "polls_start",
  "polls_end",
  "polls_cancel",
  "polls_rerun",
  "polls_announce",
  "polls_graph_show",
  "actions_set_enabled",
  "hook_test",
  "event_alerts_test",
  "shoutout_clips_test",
  "widget_button",
  "overlay_goal_reset",
  "overlay_timer_set",
  "ask_test",
  "highlights_run_start",
  "highlights_run_cancel",
  "highlights_run_retry",
  "highlights_review_start",
  "highlights_review_render",
  "highlights_thumbnail_generate",
  "highlights_pool_save",
  "highlights_compilation_start",
  "bot_command_invoke",
] as const;

export const GUARDED_TOOL_NAMES = [
  "moderate_delete",
  "moderate_timeout",
  "moderate_ban",
  "moderate_unban",
  "unban_request_resolve",
  "shield_set",
  "stream_update",
  "chat_send_self",
  "redeem_create",
  "redeem_update",
  "redeem_delete",
  "command_delete",
  "timer_delete",
  "actions_delete",
  "hook_delete",
  "sound_timers_delete",
  "layouts_delete",
  "ask_profiles_delete",
  "highlights_run_discard",
  "highlights_pool_remove",
  "speech_settings_set",
  "ask_profiles_save",
  "ask_memory_clear",
  "highlights_selection_save",
  "highlights_preferences_save",
  "highlights_settings_save",
  "highlights_propose_selection",
  "highlights_titles_draft",
  "highlights_review_approve",
  "highlights_review_reject",
  "highlights_thumbnail_choose",
  "highlights_proposal_submit",
  "highlights_proposal_revise",
  "highlights_export",
  "highlights_publish",
  "thumbnail_style_save",
  "event_alerts_save",
  "layouts_scene_map_set",
  "layouts_create",
  "layouts_duplicate",
  "layouts_rename",
  "actions_save",
  "command_save",
  "command_set_enabled",
  "timer_save",
  "timer_set_enabled",
  "sound_timers_save",
  "hook_save",
  "bot_start",
  "bot_stop",
  "bot_restart",
  "volumes_set",
  "polls_graph_style",
  "settings_set",
  "blocked_terms_set",
  "audit_export",
] as const;

export const ASK_TOOL_NAMES = ["ask_pending", "ask_reply"] as const;

export type ReadToolName = (typeof READ_TOOL_NAMES)[number];

/** Longest category search query the planner accepts. Kick's own search path stops at 100 characters. */
export const MCP_CATEGORY_QUERY_MAX = 100;
/** Twitch's own limits: ten tags, each up to 25 letters and numbers. */
export const MCP_STREAM_TAG_MAX = 25;
const MCP_STREAM_TAGS_MAX = 10;
const MCP_CATEGORY_ROWS_MAX = 8;

/**
 * The read tools the audit records: each one shows what people typed. This
 * list is the one place that decides it. The server records a read whose tool
 * is here, and the audit's ring lets an entry for one of these go before any
 * write record. `ask_pending` is an Ask tool rather than a read tool, so the
 * list is not typed as `ReadToolName[]`; the server records it through the
 * same `recordSensitiveRead` seam the read tools use.
 */
export const AUDITED_READ_TOOL_NAMES = ["chat_recent", "events_recent", "ask_memory_read", "unban_requests_list", "ask_pending"] as const;

export type AuditedReadToolName = (typeof AUDITED_READ_TOOL_NAMES)[number];

/**
 * Whether a tool name is one the audit records as a read. An audit entry's
 * tool name is the only thing that marks it as a read, in the live ring and
 * in a stored file alike.
 */
export function isAuditedReadTool(name: string): name is AuditedReadToolName {
  return (AUDITED_READ_TOOL_NAMES as readonly string[]).includes(name);
}

export interface McpResourceSpec {
  name: string;
  uri: string;
  /**
   * The read tool the resource is the same data as. `highlights_pending` is
   * the one resource with no tool of its own: it is the parked-run list the
   * agent polls, and the server reads it straight from the desk.
   */
  tool: ReadToolName | "highlights_pending";
}

export const MCP_RESOURCES: readonly McpResourceSpec[] = [
  { name: "status", uri: "streamcleric://status", tool: "status_read" },
  { name: "live", uri: "streamcleric://live", tool: "live_values_read" },
  { name: "events-recent", uri: "streamcleric://events/recent", tool: "events_recent" },
  { name: "chat-recent", uri: "streamcleric://chat/recent", tool: "chat_recent" },
  { name: "layouts", uri: "streamcleric://layouts", tool: "layouts_list" },
  { name: "actions", uri: "streamcleric://actions", tool: "actions_list" },
  { name: "redeems", uri: "streamcleric://redeems", tool: "redeems_list" },
  { name: "sound-timers", uri: "streamcleric://sound-timers", tool: "sound_timers_list" },
  { name: "event-alerts", uri: "streamcleric://event-alerts", tool: "event_alerts_read" },
  { name: "tts", uri: "streamcleric://tts", tool: "tts_status" },
  { name: "bot", uri: "streamcleric://bot", tool: "bot_state_read" },
  { name: "highlights-pending", uri: "streamcleric://highlights/pending", tool: "highlights_pending" },
];

const READ_DESCRIPTIONS: Record<ReadToolName, string> = {
  status_read: "Logged-in platforms, live flags, whether OBS is connected, and whether the bot is in-process or remote.",
  live_values_read: "The scrubbed live-value map. Absent keys stay absent.",
  stream_info_read: "Per-platform title and category as live_values_read shows them, plus the current Twitch tags. Scrubbed. A value the desk does not know stays null.",
  category_search: "Search Twitch or Kick game categories and return ids and titles only, so a stream_update picks a real game id. An empty result is an empty list.",
  events_recent: "Newest scrubbed stream-event and alert frames, capped at 50.",
  chat_recent: "Newest chat lines the desk shows, capped at 50. Desk-only lines are omitted.",
  unban_requests_list: "Twitch unban requests, oldest first: id, requester, scrubbed request text, and when it was created. No user ids.",
  layouts_list: "Saved overlay layouts, which one is showing, and which OBS scene names map to which layout.",
  overlay_settings_read: "The overlay's own settings: the active layout's id and name, its canvas size, the scene map's defaults and binding count, and how many layouts are saved. No widget settings and nothing about the OBS connection.",
  widget_state_read: "Installed widget packages with their state, and each saved layout's widget instances with the button fields a widget declares. No file path and no web address.",
  actions_list: "Saved action rules: id, name, enabled, event kinds, and step kinds. No URLs, paths, or chat text.",
  redeems_list: "Channel point rewards: id, title, cost, enabled, whether a mapping exists, the prompt, and the cooldown in seconds. No media path.",
  sound_timers_list: "Sound timers: id, name, enabled, interval, and each file as a media id with its name and whether it is on disk. No file path.",
  event_alerts_read: "Saved event alerts: id, kind, enabled, visual and sound as media ids, templates, timing, volume, fade, minimum amount, speech and chat flags, platforms, and gift or raid windows. No file path and no URL.",
  tts_status: "Speech mode, whether it is paused, and the queue length. No audio and no spoken text.",
  speech_settings_read: "The built-in speech settings, field by field: the engine, the voices, the card's look and place, the queues and cooldowns, and the character-voice engine. The saved voice is its installed id. No file path, in any field.",
  character_voices_read: "Whether the character-voice engine is on, which installed voice is selected, and every voice in the folder with its id, name, and status. No model file path.",
  ask_profiles_read: "Ask profiles, field by field: id, name, preset, model, whether a base URL and a webhook URL are set, each character, and the memory settings. No web address value and no key.",
  ask_memory_read: "The stored memory for one Ask profile: how many exchanges it holds and the facts saved for it, scrubbed. The exchange text is not part of this read. Needs the speech grant.",
  bot_state_read: "Command and timer names, enabled flags, and cooldowns. No keys, hooks, or token files.",
  hooks_list: "Saved chat hooks: id, name, enabled, trigger, keywords, reply mode, level, platforms, cooldowns, and whether a secret is set. No address and no secret.",
  bot_link_read: "Whether the bot runs in-process or on a server, whether a server address is set, and whether an admin token is stored. Neither the address nor the token.",
  polls_state: "The current poll, its options and vote counts, the recent polls, and the announce, graph, and graph-style settings. Poll text is scrubbed.",
  settings_read: "The allowlisted app settings, rebuilt field by field: channel and YouTube ids, the overlay port, the chat feed and send targets, the chime, enabled platforms, appearance, update checking, optional counts, and the dashboard layout. The Twitch client id and Kick relay address are set/not set only. The Firebot key, highlights, nav, and window bounds are absent.",
  connections_read: "Each platform's connection state, detail, viewers, and sign-in facts, plus the OBS connection's host, port, connect flag, password set/not set, and live connected state. No token, password, or secret value.",
  update_status_read: "The updater's last recorded state: the running version, the phase and the app's own message, whether an update is available, and its version. It records no check time and this tool never checks.",
  blocked_terms_read: "The shared blocked-word list the Safety page edits: each word with its action and timeout, and which of Bot, Speech, and Ask enforce it.",
  highlights_runs_read: "Every highlights run: id, status, source name, created time, the current step, and, for a run waiting on the user's agent, which steps it waits on and since when. No file path.",
  highlights_run_read: "One highlights run's full view: id, status, source name, created time, current step, heartbeat, the delivery report with every artifact reduced to a file name, and, for a run waiting on the user's agent, which steps it waits on and since when. No file path.",
  highlights_sources_read: "The recordings folder listing and the archived sessions. Each recording carries its id, file name, size, recorded time, whether session signals sit beside it, and its compilation availability. Each session carries its id, start and end, bound VOD title and id when known, every run it belongs to, and its compilation availability. The listing's cannot-read note is included when present. The folder itself and every path stay in the app.",
  highlights_candidates_read: "One run's shortlist: candidate id, start, end, duration, score, signal reasons, seeds, a scrubbed transcript excerpt, whether a cached frame exists, and the candidate's source on a multi-source run. A multi-source run also summarizes each source in a group row — candidate count, duration, pick counts, and degraded state — never per-row pickable ids; the root candidate list is the only list selection picks resolve against. No frame bytes and no path.",
  highlights_transcript_read: "One run's transcript in bounded pages: the recording's length, the page number and page count, whether another page follows, and each page's segments by start, end, and scrubbed text. A multi-stream run also labels each segment with its source's key and display name. The optional `page` argument starts at 1. No file path and no media bytes.",
  highlights_selection_read: "One run's current ordered picks, by start and end with each duration. No path.",
  highlights_proposal_read: "The run's proposal: proposed picks with reasons, drafted titles and thumbnail lines, and the connection label and model recorded with each. A half the user's agent submitted names the agent instead. No endpoint and no key.",
  highlights_review_read: "One run's review view: state, the two title lines, previews and the final reel by file name, the two thumbnail options by option, and, for a run waiting on the user's agent, which steps it waits on and since when. No media bytes and no path.",
  highlights_pool_read: "The compilation pool: saved moments with their source label, range, reason, collection tags, and live availability; each collection; each retained run's label, source names, and availability; and startable sessions. No file path and no media bytes.",
  highlights_settings_read: "The Highlights settings: whether a source folder is set, whether an export folder is set, the whisper model, auto-prepare, the lead-in skip seconds, the AI preferences text, the brain each judgment step uses (none, a model, or the user's agent), and the selection and titling model links as a connection id and model. The two offer-seen flags are not read, and neither folder value ever crosses.",
  thumbnail_style_read: "The saved Reel and VOD thumbnail style profiles, field by field: the font (a bundled font id, or whether a custom font file is set), the text styling, the logo's placement and whether an image is set, and each format's panel, line layout, and logo corner. A profile with no custom font, logo, or panel image reports a set/not-set flag instead of the path. Null means that format keeps the app's legacy recipe. Set file paths in the app.",
  audit_recent: "Recent MCP audit entries, already redacted. Needs the safety grant. Writes are listed, and so is each chat_recent, events_recent, ask_memory_read, unban_requests_list, and ask_pending read, and each Ask question pushed. Reading it is itself recorded. Other reads are not listed.",
};

export function readToolDescription(name: ReadToolName): string {
  return READ_DESCRIPTIONS[name];
}

/**
 * Every top-level Settings key sits in exactly one bucket. The record is the
 * type-level floor: adding a key to Settings without naming its bucket here
 * fails typecheck. `redactSettings` reads the full and presence buckets, and
 * the excluded keys never cross at all. Tests enumerate the same record.
 */
export type SettingsBucket = "full" | "presence" | "excluded";

export const SETTINGS_BUCKETS = {
  twitchClientId: "presence",
  twitchChannel: "full",
  youtubeChannelId: "full",
  kickRelayUrl: "presence",
  overlayPort: "full",
  alwaysOnTop: "full",
  autoImportFirebot: "excluded",
  feed: "full",
  sendTargets: "full",
  chatAlert: "full",
  platforms: "full",
  appearance: "full",
  updateCheck: "full",
  optionalCounts: "full",
  dashboardLayout: "full",
  highlights: "excluded",
  overlayNotice: "excluded",
  reelThumbnailStyle: "excluded",
  vodThumbnailStyle: "excluded",
  nav: "excluded",
  windowBounds: "excluded",
} as const satisfies Record<keyof Settings, SettingsBucket>;

export type SettingsBucketKey<B extends SettingsBucket> = {
  [K in keyof Settings]-?: (typeof SETTINGS_BUCKETS)[K] extends B ? K : never;
}[keyof Settings];
export type SettingsFullKey = SettingsBucketKey<"full">;
export type SettingsPresenceKey = SettingsBucketKey<"presence">;
export type SettingsExcludedKey = SettingsBucketKey<"excluded">;

/** The keys `settings_read` returns in full. */
export const SETTINGS_FULL_KEYS = Object.keys(SETTINGS_BUCKETS)
  .filter((key) => SETTINGS_BUCKETS[key as keyof Settings] === "full") as SettingsFullKey[];
/** The keys `settings_read` returns as set/not set only. */
export const SETTINGS_PRESENCE_KEYS = Object.keys(SETTINGS_BUCKETS)
  .filter((key) => SETTINGS_BUCKETS[key as keyof Settings] === "presence") as SettingsPresenceKey[];
/** The keys that never cross this surface. */
export const SETTINGS_EXCLUDED_KEYS = Object.keys(SETTINGS_BUCKETS)
  .filter((key) => SETTINGS_BUCKETS[key as keyof Settings] === "excluded") as SettingsExcludedKey[];

/**
 * The slices `settings_set` accepts. Every one is in the full-read bucket;
 * the presence and excluded keys are refused as writes. `updateCheck` rides
 * the updater's own `setAutoCheck` entry, the one `app:update-auto` reaches.
 */
export const SETTINGS_SETTABLE_KEYS = [
  "twitchChannel",
  "youtubeChannelId",
  "overlayPort",
  "alwaysOnTop",
  "feed",
  "sendTargets",
  "chatAlert",
  "platforms",
  "appearance",
  "updateCheck",
  "optionalCounts",
  "dashboardLayout",
] as const satisfies readonly SettingsFullKey[];

export type SettingsSettableKey = (typeof SETTINGS_SETTABLE_KEYS)[number];

export interface McpChatLine {
  id: string;
  platform: string;
  displayName: string;
  text: string;
  timestamp: number;
}

/** One pending Twitch unban request as unban_requests_list shows it. No user id. */
export interface McpUnbanRequestRow {
  id: string;
  /** The requester's display name, or the login when there is none. */
  user: string;
  /** The request text, scrubbed and capped. */
  text: string;
  createdAt: number;
}

export interface McpLayoutRow {
  id: string;
  name: string;
  showing: boolean;
}

export interface McpSceneRow {
  sceneName: string;
  layoutId: string;
}

/** One saved layout as the layout tools name it: id and name, never a body. */
export interface McpLayoutNameRow {
  id: string;
  name: string;
}

/** The scene map as the scene tool reads and audits it: the bindings and the default layout. */
export interface McpSceneMapView {
  scenes: McpSceneRow[];
  defaultLayoutId: string;
}

/** The overlay's own non-secret settings. No widget settings, no path, and nothing about the OBS connection. */
export interface McpOverlaySettings {
  active: { id: string; name: string } | null;
  canvas: { width: number; height: number } | null;
  scenes: { defaultLayoutId: string; transition: "cut" | "fade"; fadeMs: number; bindings: number } | null;
  layouts: number;
}

/** One installed widget package as widget_state_read shows it. No path, no URL, and no manifest body. */
export interface McpWidgetPackageRow {
  id: string;
  name: string;
  version: string;
  state: "installed" | "update available";
}

/** One button a widget declares: the field id widget_button takes and the label a person sees. */
export interface McpWidgetButtonRow {
  id: string;
  label: string;
}

/** One widget instance on a layout, with the buttons its package declares. */
export interface McpWidgetInstanceRow {
  id: string;
  type: string;
  name: string;
  buttons: McpWidgetButtonRow[];
}

/** One saved layout's widget instances. */
export interface McpWidgetLayoutRow {
  id: string;
  name: string;
  widgets: McpWidgetInstanceRow[];
}

/** The widget registry state: installed packages, and every layout's widget instances. */
export interface McpWidgetState {
  packages: McpWidgetPackageRow[];
  layouts: McpWidgetLayoutRow[];
}

export interface McpLayouts {
  showingId: string | null;
  layouts: McpLayoutRow[];
  scenes: McpSceneRow[];
}

export interface McpActionRow {
  id: string;
  name: string;
  enabled: boolean;
  kinds: string[];
  steps: string[];
}

export interface McpRedeemRow {
  id: string;
  title: string;
  cost: number;
  enabled: boolean;
  mapped: boolean;
  /** The reward's prompt, scrubbed. Empty when it has none. */
  prompt: string;
  /** Twitch's global cooldown for the reward, in seconds. 0 means off. */
  cooldownSec: number;
}

export interface McpSoundTimerRow {
  id: string;
  name: string;
  enabled: boolean;
  intervalMs: number;
  /**
   * Every saved file this timer may play, as a media reference. The id is
   * derived from the stored path; the path itself never crosses into a tool
   * result, a confirm sentence, or an audit row.
   */
  files: McpMediaRef[];
}

/**
 * One media file as a tool sees it. The id is the first 16 hex characters of
 * the SHA-256 of the exact stored path, derived in the desk. The name is the
 * file's basename, scrubbed. The path never crosses.
 */
export interface McpMediaRef {
  id: string;
  name: string;
  exists: boolean;
}

/** One saved event alert, rebuilt field by field. Media is ids and names only. */
export interface McpAlertRow {
  id: string;
  kind: AlertKind;
  enabled: boolean;
  visual: McpMediaRef | null;
  sound: McpMediaRef | null;
  template: string;
  durationMs: number;
  volume: number;
  fade: boolean;
  minAmount: number | null;
  speak: boolean;
  speakTemplate: string;
  chat: boolean;
  chatTemplate: string;
  platforms: AlertPlatforms;
  giftWindowSec: number;
  raidDelaySec: number;
}

export interface McpTtsStatus {
  mode: "builtin" | "external";
  paused: boolean;
  queueLength: number;
}

/** One saved voice or persona a tts_speak name may choose. Only the user's own names. */
export interface McpSavedVoice {
  id: string;
  name: string;
}

/**
 * The saved voice/persona list the speech panel publishes: the character
 * voices in the voices folder, each with the id its speech line uses. Rows the
 * scanner marks missing are left out, the same rows the panel's own Speech
 * dropdown leaves out. A test double may publish the same rows at
 * `voices`/`personas` instead of inside `characters`.
 */
export function savedVoices(input: unknown): McpSavedVoice[] {
  const row = jsonObject(input);
  const characters = jsonObject(row?.characters);
  const rows = arrayOf(characters?.voices).length > 0
    ? arrayOf(characters?.voices)
    : arrayOf(characters?.personas).length > 0
      ? arrayOf(characters?.personas)
      : arrayOf(row?.voices).length > 0
        ? arrayOf(row?.voices)
        : arrayOf(row?.personas);
  const seen = new Set<string>();
  return rows.flatMap((item) => {
    const voice = jsonObject(item);
    if (!voice || voice.status === "missing") return [];
    const id = text(voice.id, 80);
    const name = scrubPublicText(text(voice.label ?? voice.name ?? voice.id, 80), 80) || id;
    if (!id || !name || seen.has(id.toLowerCase())) return [];
    seen.add(id.toLowerCase());
    return [{ id, name }];
  });
}

/** The saved voice whose id or display name matches, ignoring case. null when no saved row does. */
export function findSavedVoice(voices: readonly McpSavedVoice[], name: string): McpSavedVoice | null {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  return voices.find((voice) => voice.id.toLowerCase() === wanted || voice.name.toLowerCase() === wanted) ?? null;
}

/**
 * The clean error for a name the saved list does not have. The valid names are
 * the user's own and may be named; every one is scrubbed and capped, and no
 * folder or path is ever part of the answer.
 */
export function unknownVoiceMessage(name: string, voices: readonly McpSavedVoice[]): string {
  const shown = scrubPublicText(name, 80) || "that name";
  const valid = voices.slice(0, 12).map((voice) => `"${voice.name}"`).join(", ");
  const more = voices.length > 12 ? `, and ${voices.length - 12} more` : "";
  return valid
    ? `There is no saved voice named "${shown}". Saved voices: ${valid}${more}.`
    : `There is no saved voice named "${shown}". No saved voices are set up yet.`;
}

export interface McpBotCommandRow {
  name: string;
  enabled: boolean;
  cooldownSec: number;
  userCooldownSec: number;
}

export interface McpBotTimerRow {
  name: string;
  enabled: boolean;
  intervalSec: number;
}

/**
 * The saved hook row a delete names: enough to recognise it, and never the
 * address or the secret it posts with.
 */
export interface McpBotHookRow {
  id: string;
  name: string;
  trigger: string;
}

/** One saved hook as hooks_list shows it. No address, no secret, and no admin token. */
export interface McpHookRow {
  id: string;
  name: string;
  enabled: boolean;
  trigger: string;
  keywords: string[];
  reply: "none" | "chat";
  level: UserLevel;
  platforms: PlatformTarget;
  cooldownSec: number;
  userCooldownSec: number;
  /** Whether a secret is stored. The secret itself is never part of this row. */
  secretSet: boolean;
}

/** Where the bot runs, as bot_link_read shows it. No server address and no admin token. */
export interface McpBotLink {
  mode: "embedded" | "server";
  serverUrlSet: boolean;
  tokenSet: boolean;
}

export interface McpBotState {
  commands: McpBotCommandRow[];
  timers: McpBotTimerRow[];
}

/** One option in the current poll, as polls_state shows it. */
export interface McpPollOption {
  letter: string;
  text: string;
  votes: number;
  percent: number;
  leading: boolean;
}

/** The current poll, as polls_state shows it. No voter ids, the same shape the Polls page reads. */
export interface McpPollView {
  id: string;
  question: string;
  status: "running" | "ended" | "cancelled";
  startedAt: number;
  endsAt: number;
  endedAt: number | null;
  options: McpPollOption[];
  total: number;
  winnerLetters: string[];
  tie: boolean;
}

/** One poll in the recent list, as polls_state shows it. */
export interface McpPollHistoryRow {
  id: string;
  question: string;
  options: string[];
  durationSec: number;
  startedAt: number;
  endedAt: number;
  status: "ended" | "cancelled";
  counts: number[];
  total: number;
  winnerLetters: string[];
}

/** The whole poll screen polls_state returns: the current poll, recent polls, and the saved settings. */
export interface McpPollsState {
  announce: boolean;
  announceNote: string;
  showGraph: boolean;
  graphStyle: PollGraphStyle;
  active: McpPollView | null;
  history: McpPollHistoryRow[];
}

/** One platform's title and category before a stream_update, as live_values_read shows them. null means the desk did not know it. */
export interface McpAuditStreamRow {
  platform: string;
  title: string | null;
  game: string | null;
}

/** A moderation target before the action: the confirm sentence's author, and the line chat_recent shows for that message. */
export interface McpAuditModerationTarget {
  author: string;
  message: McpChatLine | null;
}

/**
 * What a state-changing call was about to change, read the way the read tool
 * for it shows it: the redeem, bot command, or bot timer row a delete names,
 * one stream row per platform a stream_update touches, a moderation target,
 * the layout that was showing, the scene map, the layout row a layout write
 * names, the speech settings row, or the Ask profile row an Ask write names. A
 * fire-and-forget tool records neither before nor after.
 */
/**
 * The actions switch, as `actions_set_enabled` and `actions_panic` record it:
 * whether saved actions may run. Distinct from a rule's own `enabled` flag
 * (McpActionRow); this is the global stop the runner checks first.
 */
export interface McpActionsEnabled {
  enabled: boolean;
}

/**
 * The `before` snapshot could not be read: the desk's store threw or is
 * unavailable. Distinct from `null`, which means the row did not exist.
 */
export interface McpAuditBeforeUnavailable {
  unavailable: true;
}

export type McpAuditBefore =
  | McpRedeemRow
  | McpBotCommandRow
  | McpBotTimerRow
  | McpBotHookRow
  | McpActionRow
  | McpSoundTimerRow
  | McpAlertRow
  | McpSpeechSettings
  | McpAskProfileRow
  | McpAuditStreamRow[]
  | McpAuditModerationTarget
  | McpUnbanRequestRow
  | McpSceneMapView
  | McpLayoutNameRow
  | ShieldModeView
  | { showingId: string | null }
  | { graphStyle: PollGraphStyle }
  | { alertVolume: number; shoutoutVolume: number }
  | McpSettingsSliceAudit
  | McpBlockedTerms
  | McpHighlightsRunAudit
  | McpHighlightsSelectionAudit
  | McpHighlightsPreferencesAudit
  | McpHighlightsSettingsAudit
  | McpThumbnailStyleProfileView
  | McpHighlightsReviewAudit
  | McpHighlightsExportAudit
  | McpHighlightsProposalAudit
  | McpHighlightsPoolAudit
  | McpActionsEnabled
  | McpAuditBeforeUnavailable;

/**
 * What a state-changing call left behind once it ran: the per-platform results
 * of a stream_update, a timeout's seconds, whether the author is banned, the
 * Shield Mode state Twitch reported after a change, the redeem row a create or
 * edit left behind, the layout now showing, the poll graph style after a style
 * change, the speech settings row after a speech edit, or the Ask profile row
 * an Ask write left behind. A delete leaves nothing behind, so its after is null.
 */
export type McpAuditAfter =
  | { results: { platform: string; ok: boolean; message: string }[] }
  | { seconds: number }
  | { banned: boolean }
  | ShieldModeView
  | McpRedeemRow
  | McpActionsEnabled
  | McpActionRow
  | McpBotCommandRow
  | McpBotTimerRow
  | McpSoundTimerRow
  | McpAlertRow
  | McpSpeechSettings
  | McpAskProfileRow
  | McpSceneMapView
  | McpLayoutNameRow
  | { showingId: string }
  | { graphStyle: PollGraphStyle }
  | { alertVolume: number; shoutoutVolume: number }
  | McpSettingsSliceAudit
  | McpBlockedTerms
  | McpHighlightsRunAudit
  | McpHighlightsSelectionAudit
  | McpHighlightsPreferencesAudit
  | McpHighlightsSettingsAudit
  | McpThumbnailStyleProfileView
  | McpHighlightsReviewAudit
  | McpHighlightsExportAudit
  | McpHighlightsProposalAudit
  | McpHighlightsPoolAudit
  | McpBotInvokeAudit;

/**
 * What a bot command invocation left behind (#580): the engine's own account
 * of what became of the line. The reply text is not here: it is in the tool
 * result and in the bot log, and the kept call already names the command and
 * its argument.
 */
export interface McpBotInvokeAudit {
  outcome: BotInvokeOutcomeName;
  platform: string;
  command: string;
  kind?: "custom" | "built-in";
  remainingSec?: number;
  cooldown?: "global" | "user";
  needs?: UserLevel;
  reason?: "excluded-moderation";
  filter?: BotInvokeFilter;
}

export function redactStatus(input: unknown): McpStatus {
  const row = jsonObject(input);
  const platforms = jsonObject(row?.platforms);
  return {
    platforms: {
      twitch: platformOf(platforms?.twitch),
      youtube: platformOf(platforms?.youtube),
      kick: platformOf(platforms?.kick),
    },
    obs: { connected: jsonObject(row?.obs)?.connected === true },
    bot: { placement: jsonObject(row?.bot)?.placement === "remote" ? "remote" : "in-process" },
  };
}

export function redactLiveValues(input: unknown): Partial<Record<LiveValueKey, string>> {
  const row = jsonObject(input);
  if (!row) return {};
  const out: Partial<Record<LiveValueKey, string>> = {};
  for (const [key, value] of Object.entries(row)) {
    if (!isLiveValueKey(key) || typeof value !== "string") continue;
    out[key] = scrubPublicText(value, 500);
  }
  return out;
}

/** One platform's stream state, as stream_info_read shows it. null means the desk did not know it. */
export interface McpStreamPlatformInfo {
  title: string | null;
  category: string | null;
  /** Twitch only. null means the desk has not read the channel yet, [] means it has and there are none. */
  tags: string[] | null;
}

/** The per-platform map stream_info_read returns. The same platforms status_read and stream_update use. */
export interface McpStreamInfo {
  platforms: {
    twitch: McpStreamPlatformInfo;
    youtube: McpStreamPlatformInfo;
    kick: McpStreamPlatformInfo;
  };
}

/**
 * The tool-shaped read of the stream form's own state. Title and category come
 * from the live-value map, under the same scrub and cap live_values_read uses,
 * so the two reads cannot disagree. Tags come from the same Twitch channel
 * read the Stream Info page already has; other platforms ignore tags. A desk
 * with no channel read yet answers tags: null, not an invented empty list.
 */
export function redactStreamInfo(input: unknown): McpStreamInfo {
  const row = jsonObject(input);
  const values = redactLiveValues(row?.values ?? row);
  const tags = streamTags(row?.tags);
  return {
    platforms: {
      twitch: streamPlatformInfo("twitch", values, tags),
      youtube: streamPlatformInfo("youtube", values, null),
      kick: streamPlatformInfo("kick", values, null),
    },
  };
}

function streamPlatformInfo(
  platform: "twitch" | "youtube" | "kick",
  values: Partial<Record<LiveValueKey, string>>,
  tags: string[] | null,
): McpStreamPlatformInfo {
  return {
    title: values[`${platform}.title`] ?? null,
    category: values[`${platform}.game`] ?? null,
    tags,
  };
}

/** The current tags, scrubbed and capped the way stream_update caps them. null when the desk did not say. */
function streamTags(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null;
  const tags: string[] = [];
  for (const item of input) {
    if (typeof item !== "string") continue;
    const tag = scrubPublicText(text(item, MCP_STREAM_TAG_MAX), MCP_STREAM_TAG_MAX);
    if (tag && !tags.includes(tag)) tags.push(tag);
    if (tags.length === MCP_STREAM_TAGS_MAX) break;
  }
  return tags;
}

/** One category search hit, as category_search shows it: the id stream_update needs and the title to show. */
export interface McpCategoryRow {
  id: string;
  name: string;
}

/**
 * The category search results, ids and titles only. Artwork URLs are dropped,
 * and a title is scrubbed the way every other public text is. A row without a
 * usable id or title is not a category stream_update could pick, so it is left
 * out. An empty or unusable result is the normal empty list.
 */
export function redactCategorySearch(input: unknown): McpCategoryRow[] {
  return arrayOf(input)
    .flatMap((item) => {
      const row = jsonObject(item);
      if (!row) return [];
      const id = categoryId(row.id);
      const name = scrubPublicText(text(row.name, 80), 80);
      if (!id || !name) return [];
      return [{ id, name }];
    })
    .slice(0, MCP_CATEGORY_ROWS_MAX);
}

/** A game/category id both platforms use: a short run of letters, numbers, dash, or underscore. */
function categoryId(input: unknown): string {
  if (typeof input !== "string") return "";
  const id = input.trim();
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id) ? id : "";
}

const STREAM_PLATFORMS: readonly string[] = ["twitch", "youtube", "kick", "rumble", "donation"];
const STREAM_PROVIDERS: readonly string[] = ["", "kofi", "fourthwall", "streamelements", "streamlabs"];
const STREAM_EVENT_FIELDS_MAX = 16;

/**
 * Chronological frames in, newest first, capped. Every frame is rebuilt here,
 * field by field, and is never trusted as pre-scrubbed: the wrapper shape is
 * kept, but no key the frame spec does not name survives, at any level. A
 * frame that is not a usable stream-event or alert wrapper is dropped before
 * the cap is taken, so it does not consume a slot.
 */
export function redactEvents(input: unknown): unknown[] {
  const frames = Array.isArray(input) ? input : [];
  return frames
    .map(redactEventFrame)
    .filter((frame): frame is Record<string, unknown> => frame !== null)
    .slice(-MCP_RECENT_CAP)
    .reverse();
}

/** One frame, rebuilt by its type. null for anything this app could not have produced. */
function redactEventFrame(input: unknown): Record<string, unknown> | null {
  const frame = jsonObject(input);
  if (!frame) return null;
  if (frame.type === "stream-event") {
    const event = redactStreamEventFrame(frame.event);
    return event ? { v: 1, type: "stream-event", event } : null;
  }
  if (frame.type === "alert") {
    const alert = redactAlertEventFrame(frame.alert);
    return alert ? { v: 1, type: "alert", alert } : null;
  }
  return null;
}

/** One stream-event payload. null when its kind or platform is not one this app produces. */
function redactStreamEventFrame(input: unknown): Record<string, unknown> | null {
  const event = jsonObject(input);
  if (!event) return null;
  const kind = typeof event.kind === "string" && (STREAM_EVENT_KINDS as readonly string[]).includes(event.kind) ? event.kind : "";
  if (!kind) return null;
  const platform = typeof event.platform === "string" && STREAM_PLATFORMS.includes(event.platform) ? event.platform : "";
  if (!platform) return null;
  const actor = jsonObject(event.actor);
  const amount = jsonObject(event.amount);
  const minor = amount?.minor;
  const at = event.at;
  const count = event.count;
  const fields = redactEventFields(event.fields);
  return {
    v: 1,
    id: scrubPublicText(text(event.id, 180), 180),
    sourceId: scrubPublicText(text(event.sourceId, 120), 120),
    kind,
    platform,
    provider: typeof event.provider === "string" && STREAM_PROVIDERS.includes(event.provider) ? event.provider : "",
    channel: scrubPublicText(text(event.channel, 40), 40),
    at: typeof at === "number" && Number.isFinite(at) ? at : 0,
    actor: {
      id: scrubPublicText(text(actor?.id, 80), 80),
      login: scrubPublicText(text(actor?.login, 40), 40),
      displayName: scrubPublicText(text(actor?.displayName, 40), 40),
    },
    amount: amount
      ? {
          minor: typeof minor === "number" && Number.isInteger(minor) && minor >= 0 ? minor : 0,
          currency: scrubPublicText(text(amount.currency, 8), 8),
          display: scrubPublicText(text(amount.display, 40), 40),
        }
      : null,
    text: scrubPublicText(text(event.text, 200), 200),
    title: scrubPublicText(text(event.title, 80), 80),
    ...(fields ? { fields } : {}),
    count: typeof count === "number" && Number.isInteger(count) && count > 0 ? Math.min(count, 10_000) : 1,
    test: event.test === true,
    origin: event.origin === "shared" || event.origin === "replay" ? event.origin : "live",
  };
}

/** The extra template values: a bad key or an empty value is skipped, and only the first 16 survive. */
function redactEventFields(input: unknown): Record<string, string> | null {
  const row = jsonObject(input);
  if (!row) return null;
  const fields: Record<string, string> = {};
  let kept = 0;
  for (const [rawKey, rawValue] of Object.entries(row)) {
    const key = scrubPublicText(text(rawKey, 40), 40);
    if (!/^[a-z0-9_]+$/.test(key)) continue;
    const value = scrubPublicText(text(rawValue, 80), 80);
    if (!value) continue;
    fields[key] = value;
    kept += 1;
    if (kept === STREAM_EVENT_FIELDS_MAX) break;
  }
  return kept > 0 ? fields : null;
}

/** One alert payload. Only a non-object alert is unusable; every missing field takes its default. */
function redactAlertEventFrame(input: unknown): Record<string, unknown> | null {
  const alert = jsonObject(input);
  if (!alert) return null;
  const duration = alert.durationMs;
  return {
    v: 1,
    id: scrubPublicText(text(alert.id, 180), 180),
    eventId: scrubPublicText(text(alert.eventId, 180), 180),
    title: scrubPublicText(text(alert.title, 200), 200) || "Alert",
    user: scrubPublicText(text(alert.user, 40), 40),
    amount: scrubPublicText(text(alert.amount, 40), 40),
    text: scrubPublicText(text(alert.text, 200), 200),
    durationMs: typeof duration === "number" && Number.isFinite(duration) ? Math.min(30_000, Math.max(1_000, Math.round(duration))) : 5_000,
  };
}

export function redactChat(input: unknown): McpChatLine[] {
  const rows = Array.isArray(input) ? input : [];
  return rows
    .map(redactChatLine)
    .filter((line): line is McpChatLine => line !== null)
    .slice(-MCP_RECENT_CAP)
    .reverse();
}

/**
 * The pending unban queue, oldest first. Each row is rebuilt field by field:
 * the queue id, the requester, the scrubbed request text, and when it
 * arrived. The user id never crosses, and neither does anything else the
 * queue holds. A row without an id is not one the resolve tool could name, so
 * it is left out.
 */
export function redactUnbanRequests(input: unknown): McpUnbanRequestRow[] {
  return arrayOf(input)
    .flatMap((item) => {
      const row = jsonObject(item);
      if (!row) return [];
      const id = text(row.id, 80);
      if (!id) return [];
      const user = scrubPublicText(text(row.userName, 40), 40) || scrubPublicText(text(row.userLogin, 40), 40);
      return [{
        id,
        user,
        text: scrubPublicText(text(row.text, 500), 500),
        createdAt: numberOf(row.createdAt),
      }];
    })
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

/**
 * One chat line as chat_recent shows it. null for a desk-only or deleted line,
 * or a row that is not an object. The audit reads a moderation target's line
 * through this.
 */
export function redactChatLine(input: unknown): McpChatLine | null {
  const row = jsonObject(input);
  if (!row || row.deskOnly === true || row.deleted === true) return null;
  return {
    id: text(row.id, 180),
    platform: text(row.platform, 20),
    displayName: scrubPublicText(text(row.displayName, 80), 80),
    text: scrubPublicText(text(row.plainText ?? row.text, 500), 500),
    timestamp: numberOf(row.timestamp),
  };
}

export function redactLayouts(input: unknown): McpLayouts {
  const file = layoutFile(input);
  const activeId = text(file?.activeId, 80);
  const layouts = arrayOf(file?.layouts).flatMap((item) => {
    const row = jsonObject(item);
    if (!row) return [];
    const id = text(row.id, 80);
    if (!id) return [];
    return [{ id, name: scrubPublicText(text(row.name, 80), 80), showing: id === activeId }];
  });
  const scenes = sceneRows(input);
  return { showingId: activeId || null, layouts, scenes };
}

/** The saved layout rows the layout tools name and audit. Only an id and a name cross. */
export function redactLayoutNames(input: unknown): McpLayoutNameRow[] {
  const file = layoutFile(input);
  return arrayOf(file?.layouts).flatMap((item) => {
    const row = jsonObject(item);
    const id = text(row?.id, 80);
    if (!id) return [];
    return [{ id, name: scrubPublicText(text(row?.name, 80), 80) }];
  });
}

/** The scene map rows, rebuilt here and never taken as given. No uuid is part of this view. */
function sceneRows(input: unknown): McpSceneRow[] {
  const file = layoutFile(input);
  return arrayOf(jsonObject(file?.scenes)?.map).flatMap((item) => {
    const row = jsonObject(item);
    if (!row) return [];
    const sceneName = scrubPublicText(text(row.sceneName, 80), 80);
    const layoutId = text(row.layoutId, 80);
    if (!sceneName || !layoutId) return [];
    return [{ sceneName, layoutId }];
  });
}

/** The scene map as the scene tool shows and audits it: the binding rows plus the default layout. */
export function redactSceneMap(input: unknown): McpSceneMapView {
  const file = layoutFile(input);
  return {
    scenes: sceneRows(input),
    defaultLayoutId: text(jsonObject(file?.scenes)?.defaultLayoutId, 80),
  };
}

/**
 * The overlay's own settings, built field by field: the active layout's id and
 * name, the canvas size, the scene map's defaults and binding count, and the
 * layout count. Widget bodies, paths, and anything about the OBS connection
 * are not part of this view, so none of them can cross.
 */
export function redactOverlaySettings(input: unknown): McpOverlaySettings {
  const file = layoutFile(input);
  const activeId = text(file?.activeId, 80);
  const rows = arrayOf(file?.layouts).flatMap((item) => {
    const row = jsonObject(item);
    const id = text(row?.id, 80);
    if (!id) return [];
    return [{ id, name: scrubPublicText(text(row?.name, 80), 80), width: row?.width, height: row?.height }];
  });
  const active = rows.find((row) => row.id === activeId) ?? null;
  const canvas = active && typeof active.width === "number" && typeof active.height === "number"
    ? { width: numberOf(active.width), height: numberOf(active.height) }
    : null;
  if (!file) return { active: null, canvas: null, scenes: null, layouts: 0 };
  const scenes = jsonObject(file.scenes);
  const map = redactSceneMap(file);
  return {
    active: active ? { id: active.id, name: active.name } : null,
    canvas,
    scenes: {
      defaultLayoutId: map.defaultLayoutId,
      transition: scenes?.transition === "fade" ? "fade" : "cut",
      fadeMs: numberOf(scenes?.fadeMs),
      bindings: map.scenes.length,
    },
    layouts: rows.length,
  };
}

/** A package id: the same shape the package loader accepts. */
const WIDGET_PACKAGE_ID = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
/** A widget field id, the shape every button press accepts. */
const WIDGET_FIELD_ID = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

/**
 * The widget registry state, rebuilt field by field: installed packages with
 * their id, display name, version, and state, and every layout's widget
 * instances with the buttons their package declares. A package's address,
 * homepage, license text, file list, and settings never cross, and neither
 * does a widget's settings body: only the four row fields and a button's field
 * id and label are read.
 */
export function redactWidgetState(input: unknown): McpWidgetState {
  const row = jsonObject(input);
  const updates = arrayOf(row?.updates).flatMap((item) => {
    const update = jsonObject(item);
    const id = typeof update?.id === "string" ? update.id.trim().toLowerCase() : "";
    return WIDGET_PACKAGE_ID.test(id) ? [id] : [];
  });
  const updated = new Set(updates);
  const packages: McpWidgetPackageRow[] = [];
  // Buttons per package version: the manifest the press path validates against.
  const buttons = new Map<string, McpWidgetButtonRow[]>();
  for (const item of arrayOf(row?.packages)) {
    const pkg = jsonObject(item);
    const id = typeof pkg?.id === "string" ? pkg.id.trim().toLowerCase() : "";
    const version = text(pkg?.version, 20);
    if (!WIDGET_PACKAGE_ID.test(id) || !version) continue;
    packages.push({
      id,
      name: scrubPublicText(text(pkg?.name, 80), 80) || id,
      version,
      state: updated.has(id) ? "update available" : "installed",
    });
    const declared = arrayOf(pkg?.fields).flatMap((entry) => {
      const field = jsonObject(entry);
      if (field?.type !== "button") return [];
      const fieldId = text(field.id, 32);
      if (!WIDGET_FIELD_ID.test(fieldId)) return [];
      return [{ id: fieldId, label: scrubPublicText(text(field.label, 80), 80) || fieldId }];
    });
    buttons.set(`${id}\n${version}`, declared);
  }
  const file = layoutFile(row?.layout);
  const normalized = file ? normalizeOverlayLayout(file) : null;
  const parsed = normalized?.ok ? normalized.file : null;
  const layouts: McpWidgetLayoutRow[] = [];
  for (const layout of parsed?.layouts ?? []) {
    const layoutId = text(layout.id, 80);
    if (!layoutId) continue;
    const resolved = parsed ? resolveLayout(parsed, layoutId) : null;
    const widgets = (resolved?.widgets ?? []).flatMap((widget) => {
      const version = typeof widget.settings.packageVersion === "string" ? widget.settings.packageVersion : "";
      const declared = widget.packageId ? buttons.get(`${widget.packageId}\n${version}`) ?? [] : [];
      return [{
        id: text(widget.id, 80),
        type: text(widget.type, 79),
        name: scrubPublicText(text(widget.name, 80), 80),
        buttons: declared.map((button) => ({ ...button })),
      }];
    });
    layouts.push({ id: layoutId, name: scrubPublicText(text(layout.name, 80), 80), widgets });
  }
  return { packages, layouts };
}

export function redactActions(input: unknown): McpActionRow[] {
  return arrayOf(jsonObject(input)?.rules).flatMap((item) => {
    const row = jsonObject(item);
    if (!row) return [];
    const id = text(row.id, 80);
    if (!id) return [];
    const steps = arrayOf(row.steps).flatMap((step) => {
      const kind = text(jsonObject(step)?.type, 40);
      return kind ? [kind] : [];
    });
    return [{
      id,
      name: scrubPublicText(text(row.name, 80), 80),
      enabled: row.enabled === true,
      kinds: arrayOf(row.kinds).flatMap((kind) => {
        const name = text(kind, 40);
        return name ? [name] : [];
      }),
      steps,
    }];
  });
}

export function redactRedeems(input: unknown): McpRedeemRow[] {
  return arrayOf(input).flatMap((item) => {
    const row = jsonObject(item);
    if (!row) return [];
    const id = text(row.id, 80);
    if (!id) return [];
    const mapping = jsonObject(row.mapping);
    const action = text(mapping?.action, 20);
    return [{
      id,
      title: scrubPublicText(text(row.title, 80), 80),
      cost: numberOf(row.cost),
      enabled: row.enabledOnTwitch === true || row.enabled === true,
      mapped: action !== "" && action !== "none",
      prompt: scrubPublicText(text(row.prompt, REDEEM_PROMPT_MAX), REDEEM_PROMPT_MAX),
      cooldownSec:
        typeof row.cooldownSec === "number" && Number.isFinite(row.cooldownSec) && row.cooldownSec > 0
          ? Math.round(row.cooldownSec)
          : 0,
    }];
  });
}

export function redactSoundTimers(input: unknown): McpSoundTimerRow[] {
  return arrayOf(input).flatMap((item) => {
    const row = jsonObject(item);
    if (!row) return [];
    const id = text(row.id, 80);
    if (!id) return [];
    const interval = numberOf(row.intervalMs ?? row.delayMs);
    return [{
      id,
      name: scrubPublicText(text(row.name, 80), 80),
      enabled: row.enabled === true,
      intervalMs: interval,
      files: mediaRefs(row.files),
    }];
  });
}

/**
 * The saved event alerts, one rebuilt row each. Templates are the user's own
 * text, scrubbed and capped the way the Alerts page caps them. `visual` and
 * `sound` are media references the desk derived from the stored paths; a blank
 * path is null, and no path or URL survives anywhere in the row.
 */
export function redactEventAlerts(input: unknown): McpAlertRow[] {
  return arrayOf(input).flatMap((item) => {
    const row = jsonObject(item);
    if (!row) return [];
    const kind = typeof row.kind === "string" && (ALERT_KINDS as readonly string[]).includes(row.kind)
      ? row.kind as AlertKind
      : null;
    if (!kind) return [];
    const id = text(row.id, 40) || kind;
    const min = row.minAmount;
    return [{
      id,
      kind,
      enabled: row.enabled === true,
      visual: mediaRef(row.visual),
      sound: mediaRef(row.sound),
      template: scrubPublicText(text(row.template, 200), 200),
      durationMs: clampInt(row.durationMs, 1_000, 30_000, 6_000),
      volume: unitNumber(row.volume, 0.7),
      fade: row.fade === true,
      minAmount: typeof min === "number" && Number.isFinite(min) && min > 0 ? Math.round(min) : null,
      speak: row.speak === true,
      speakTemplate: scrubPublicText(text(row.speakTemplate, 400), 400),
      chat: row.chat === true,
      chatTemplate: scrubPublicText(text(row.chatTemplate, 400), 400),
      platforms: {
        twitch: jsonObject(row.platforms)?.twitch === true,
        youtube: jsonObject(row.platforms)?.youtube === true,
        kick: jsonObject(row.platforms)?.kick === true,
        rumble: jsonObject(row.platforms)?.rumble === true,
      },
      giftWindowSec: clampInt(row.giftWindowSec, 1, 60, 4),
      raidDelaySec: clampInt(row.raidDelaySec, 0, 120, 0),
    }];
  });
}

/** One media reference the desk derived, or null for a blank path or a row that is not one. */
function mediaRef(input: unknown): McpMediaRef | null {
  const row = jsonObject(input);
  if (!row) return null;
  const id = text(row.id, 32);
  if (!/^[a-f0-9]{16}$/.test(id)) return null;
  return {
    id,
    name: scrubPublicText(text(row.name, 80), 80) || "file",
    exists: row.exists === true,
  };
}

function mediaRefs(input: unknown): McpMediaRef[] {
  return arrayOf(input).flatMap((item) => {
    const ref = mediaRef(item);
    return ref ? [ref] : [];
  });
}

/** A 0–1 level. A value outside the range is pulled to its nearer end. */
function unitNumber(input: unknown, fallback: number): number {
  const value = typeof input === "number" ? input : Number(input);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

/** The Shield Mode state the app shows, reduced to the three fields it already publishes. null when the desk has no state. */
export function redactShield(input: unknown): ShieldModeView | null {
  const row = jsonObject(input);
  if (!row || typeof row.active !== "boolean") return null;
  const activated = row.lastActivatedAt;
  return {
    active: row.active,
    moderatorName: scrubPublicText(text(row.moderatorName, 80), 80),
    lastActivatedAt: typeof activated === "number" && Number.isFinite(activated) ? activated : null,
  };
}

/**
 * The built-in speech settings as speech_settings_read shows them. The four
 * path fields are absent by type and by construction: nothing here reads a
 * stored path. The selected voice is its installed library id, the same id
 * `speech_settings_set` takes.
 */
export type McpSpeechSettings = Omit<BuiltinTtsSettings, SpeechPathField>;

/**
 * Builtin speech settings fields that are filesystem locations, so they never
 * cross a tool call in either direction: the read leaves them out entirely,
 * and the set tool refuses them by name.
 */
export const SPEECH_PATH_FIELDS = ["piperBin", "modelPath", "cardImagePath", "characterVoicesDir"] as const;

export type SpeechPathField = (typeof SPEECH_PATH_FIELDS)[number];

/** One installed character voice as character_voices_read shows it. No model file path, in any field. */
export interface McpCharacterVoiceRow {
  id: string;
  name: string;
  status: CharacterVoiceStatus;
}

/** The character-voice surface: whether the engine is on, the selected voice, and every installed voice. */
export interface McpCharacterVoices {
  enabled: boolean;
  /** The saved voice's installed id, or "" for the plain voice. Never a path. */
  selected: string;
  voices: McpCharacterVoiceRow[];
}

/** One character on an Ask profile, as ask_profiles_read shows it. Persona text is scrubbed. No voice model path. */
export interface McpAskPersonaRow {
  id: string;
  name: string;
  aliases: string[];
  prompt: string;
  voice: string;
  characterVoice: string;
  characterPitch: number;
  characterLengthScale: number | null;
  model: string;
  temperature: number | null;
  answerWords: number | null;
  varietyCount: number | null;
  jokeChance: number;
  jokeHint: string;
  cranky: boolean;
  walkbackStyles: string[];
  variables: { key: string; weight: number; hint: string }[];
  avoidPhrases: string[] | null;
  cannedLines: string[] | null;
  blockedAnswer: string | null;
}

/** One Ask profile as ask_profiles_read shows it. Both web addresses are set/not set only. */
export interface McpAskProfileRow {
  id: string;
  /** The profile's name: the command viewers type, without the `!`. A profile has no other name. */
  name: string;
  preset: "xai" | "custom";
  model: string;
  /** Whether a base URL is set. The address itself never crosses. */
  baseUrlSet: boolean;
  /** Whether a webhook URL is set. The address itself never crosses. */
  webhookUrlSet: boolean;
  personas: McpAskPersonaRow[];
  memory: { enabled: boolean; exchanges: number; facts: number; chars: number };
}

/** One profile's stored memory as ask_memory_read shows it: the facts, and how many exchanges are held. */
export interface McpAskMemoryRow {
  id: string;
  name: string;
  /** How many stored exchanges this profile's memory holds. Their text is not part of the app's read surface. */
  exchanges: number;
  facts: string[];
}

/** The speech settings row behind a panel read, or the row itself. */
function speechSettingsRow(input: unknown): Record<string, unknown> {
  const row = jsonObject(input);
  return jsonObject(row?.builtin) ?? row ?? {};
}

/**
 * The built-in speech settings, rebuilt field by field. A string is scrubbed
 * the way every public text is, so a stored path, URL, or email can never
 * leave in one; the four path fields are not read at all. A number that is not
 * finite takes the app's own default, and an enum or colour outside the app's
 * set takes its default, so no value here is one the app could not have saved.
 */
export function redactSpeechSettings(input: unknown): McpSpeechSettings {
  const row = speechSettingsRow(input);
  return {
    mode: row.mode === "external" ? "external" : "builtin",
    speakerName: publicText(row.speakerName, 80),
    lengthScale: numberOr(row.lengthScale, DEFAULT_BUILTIN_TTS.lengthScale),
    noiseScale: numberOr(row.noiseScale, DEFAULT_BUILTIN_TTS.noiseScale),
    noiseW: numberOr(row.noiseW, DEFAULT_BUILTIN_TTS.noiseW),
    sentenceSilence: numberOr(row.sentenceSilence, DEFAULT_BUILTIN_TTS.sentenceSilence),
    cardFontId: fontId(row.cardFontId),
    cardSmoothing: row.cardSmoothing !== false,
    cardX: wholeNumberOr(row.cardX, DEFAULT_BUILTIN_TTS.cardX),
    cardY: wholeNumberOr(row.cardY, DEFAULT_BUILTIN_TTS.cardY),
    cardWidth: wholeNumberOr(row.cardWidth, DEFAULT_BUILTIN_TTS.cardWidth),
    cardFontSize: wholeNumberOr(row.cardFontSize, DEFAULT_BUILTIN_TTS.cardFontSize),
    cardColor: hexColor(row.cardColor, DEFAULT_BUILTIN_TTS.cardColor),
    cardAlign: oneOf(row.cardAlign, ["left", "center", "right"], "center"),
    cardTextX: wholeNumberOr(row.cardTextX, DEFAULT_BUILTIN_TTS.cardTextX),
    cardTextY: wholeNumberOr(row.cardTextY, DEFAULT_BUILTIN_TTS.cardTextY),
    cardTextWidth: wholeNumberOr(row.cardTextWidth, DEFAULT_BUILTIN_TTS.cardTextWidth),
    cardShow: row.cardShow !== false,
    cardNameLayout: oneOf(row.cardNameLayout, ["name-above", "name-message", "message"], "name-message"),
    cardNameColor: hexColor(row.cardNameColor, DEFAULT_BUILTIN_TTS.cardNameColor),
    cardNameSize: wholeNumberOr(row.cardNameSize, DEFAULT_BUILTIN_TTS.cardNameSize),
    cardPlate: row.cardPlate !== false,
    cardPlateFill: hexColor(row.cardPlateFill, DEFAULT_BUILTIN_TTS.cardPlateFill),
    cardPlateBorder: hexColor(row.cardPlateBorder, DEFAULT_BUILTIN_TTS.cardPlateBorder),
    cardPlateBorderWidth: wholeNumberOr(row.cardPlateBorderWidth, DEFAULT_BUILTIN_TTS.cardPlateBorderWidth),
    cardPlatePadding: wholeNumberOr(row.cardPlatePadding, DEFAULT_BUILTIN_TTS.cardPlatePadding),
    cardPlateMaxWidth: wholeNumberOr(row.cardPlateMaxWidth, DEFAULT_BUILTIN_TTS.cardPlateMaxWidth),
    cardPlateOpacity: numberOr(row.cardPlateOpacity, DEFAULT_BUILTIN_TTS.cardPlateOpacity),
    cardPlateRadius: wholeNumberOr(row.cardPlateRadius, DEFAULT_BUILTIN_TTS.cardPlateRadius),
    cardWidthMode: oneOf(row.cardWidthMode, ["fixed", "fit"], "fixed"),
    cardOutline: row.cardOutline === true,
    cardOutlineColor: hexColor(row.cardOutlineColor, DEFAULT_BUILTIN_TTS.cardOutlineColor),
    cardOutlineWidth: wholeNumberOr(row.cardOutlineWidth, DEFAULT_BUILTIN_TTS.cardOutlineWidth),
    cardInset: row.cardInset === true,
    cardInsetColor: hexColor(row.cardInsetColor, DEFAULT_BUILTIN_TTS.cardInsetColor),
    cardInsetWidth: wholeNumberOr(row.cardInsetWidth, DEFAULT_BUILTIN_TTS.cardInsetWidth),
    cardShadow: oneOf(row.cardShadow, ["soft", "hard", "none"], "soft"),
    cardShadowColor: hexColor(row.cardShadowColor, DEFAULT_BUILTIN_TTS.cardShadowColor),
    cardShadowOffset: wholeNumberOr(row.cardShadowOffset, DEFAULT_BUILTIN_TTS.cardShadowOffset),
    cardBadge: row.cardBadge !== false,
    cardBadgeTwitch: hexColor(row.cardBadgeTwitch, DEFAULT_BUILTIN_TTS.cardBadgeTwitch),
    cardBadgeYoutube: hexColor(row.cardBadgeYoutube, DEFAULT_BUILTIN_TTS.cardBadgeYoutube),
    cardBadgeKick: hexColor(row.cardBadgeKick, DEFAULT_BUILTIN_TTS.cardBadgeKick),
    cardBadgeTest: hexColor(row.cardBadgeTest, DEFAULT_BUILTIN_TTS.cardBadgeTest),
    cardBadgeSize: wholeNumberOr(row.cardBadgeSize, DEFAULT_BUILTIN_TTS.cardBadgeSize),
    cardBadgeColor: hexColor(row.cardBadgeColor, DEFAULT_BUILTIN_TTS.cardBadgeColor),
    cardProgress: row.cardProgress !== false,
    cardProgressFill: hexColor(row.cardProgressFill, DEFAULT_BUILTIN_TTS.cardProgressFill),
    cardProgressTrack: hexColor(row.cardProgressTrack, DEFAULT_BUILTIN_TTS.cardProgressTrack),
    cardProgressHeight: wholeNumberOr(row.cardProgressHeight, DEFAULT_BUILTIN_TTS.cardProgressHeight),
    cardLineHeight: numberOr(row.cardLineHeight, DEFAULT_BUILTIN_TTS.cardLineHeight),
    cardMotion: row.cardMotion !== false,
    cardMotionStyle: oneOf(row.cardMotionStyle, ["smooth", "stepped"], "smooth"),
    outputDeviceId: publicText(row.outputDeviceId, 200),
    pronunciations: speechPronunciations(row.pronunciations),
    maxChars: wholeNumberOr(row.maxChars, DEFAULT_BUILTIN_TTS.maxChars),
    /** The app's Speech page cannot save these five, so no tool sets them either. They are still stored settings a person can read. */
    alertMaxChars: wholeNumberOr(row.alertMaxChars, DEFAULT_BUILTIN_TTS.alertMaxChars),
    maxQueue: wholeNumberOr(row.maxQueue, DEFAULT_BUILTIN_TTS.maxQueue),
    cooldownMs: wholeNumberOr(row.cooldownMs, DEFAULT_BUILTIN_TTS.cooldownMs),
    userCooldownMs: wholeNumberOr(row.userCooldownMs, DEFAULT_BUILTIN_TTS.userCooldownMs),
    maxAgeSec: wholeNumberOr(row.maxAgeSec, DEFAULT_BUILTIN_TTS.maxAgeSec),
    maxPlaySec: wholeNumberOr(row.maxPlaySec, DEFAULT_BUILTIN_TTS.maxPlaySec),
    broadcasterExempt: row.broadcasterExempt !== false,
    volume: wholeNumberOr(row.volume, DEFAULT_BUILTIN_TTS.volume),
    gainDb: numberOr(row.gainDb, DEFAULT_BUILTIN_TTS.gainDb),
    commandAudience: oneOf(row.commandAudience, ["everyone", "subs", "vips", "mods"], "everyone"),
    bitsMin: wholeNumberOr(row.bitsMin, DEFAULT_BUILTIN_TTS.bitsMin),
    superChatMin: numberOr(row.superChatMin, DEFAULT_BUILTIN_TTS.superChatMin),
    giftWindowSec: wholeNumberOr(row.giftWindowSec, DEFAULT_BUILTIN_TTS.giftWindowSec),
    raidDelaySec: wholeNumberOr(row.raidDelaySec, DEFAULT_BUILTIN_TTS.raidDelaySec),
    alertPerMinute: wholeNumberOr(row.alertPerMinute, DEFAULT_BUILTIN_TTS.alertPerMinute),
    blockedWords: speechWords(row.blockedWords, 40),
    blockedUsers: speechWords(row.blockedUsers, 40),
    eventKinds: speechWords(row.eventKinds, 40),
    events: row.events === true,
    readSubMessage: row.readSubMessage !== false,
    dismissedBuiltinBanner: row.dismissedBuiltinBanner === true,
    engine: oneOf(row.engine, ["piper", "system", "espeak"], "piper"),
    scalesCustom: row.scalesCustom === true,
    templates: speechTemplates(row.templates),
    triggerPlatforms: speechTriggerPlatforms(row.triggerPlatforms),
    characterVoice: speechVoiceId(row.characterVoice),
    characterPitch: wholeNumberOr(row.characterPitch, DEFAULT_BUILTIN_TTS.characterPitch),
    characterLengthScale: row.characterLengthScale == null ? null : numberOr(row.characterLengthScale, DEFAULT_BUILTIN_TTS.lengthScale),
    characterIndexRate: numberOr(row.characterIndexRate, DEFAULT_BUILTIN_TTS.characterIndexRate),
    characterDevice: oneOf(row.characterDevice, ["auto", "cpu", "cuda", "rocm", "mps"], "auto"),
    characterVoiceEngineEnabled: row.characterVoiceEngineEnabled !== false,
    characterVoicePrecision: oneOf(row.characterVoicePrecision, ["fp16", "fp32"], "fp32"),
  };
}

const CHARACTER_VOICE_STATUSES: readonly CharacterVoiceStatus[] = [
  "ready",
  "needs-setup",
  "unsafe",
  "unsupported",
  "index-ignored",
  "missing",
];

/**
 * The character-voice surface, rebuilt field by field: whether the engine is
 * on, the selected voice's installed id, and one row per voice in the folder.
 * A voice's label is the user's own name for it, scrubbed. The folder, the
 * runtime report, and every file path are not read, so none can cross.
 */
export function redactCharacterVoices(input: unknown): McpCharacterVoices {
  const panel = jsonObject(input);
  const characters = jsonObject(panel?.characters);
  const builtin = jsonObject(panel?.builtin);
  const voices = arrayOf(characters?.voices).flatMap((item) => {
    const voice = jsonObject(item);
    const id = speechVoiceId(voice?.id);
    if (!id) return [];
    const status = (CHARACTER_VOICE_STATUSES as readonly string[]).includes(String(voice?.status))
      ? voice?.status as CharacterVoiceStatus
      : "needs-setup";
    return [{ id, name: publicText(voice?.label, 80) || id, status }];
  });
  return {
    enabled: builtin?.characterVoiceEngineEnabled !== false,
    selected: speechVoiceId(builtin?.characterVoice),
    voices,
  };
}

/** The Ask profile rows behind a screen read, or the rows themselves. */
function askProfileRows(input: unknown): Record<string, unknown>[] {
  return arrayOf(jsonObject(input)?.profiles).flatMap((item) => {
    const view = jsonObject(item);
    const profile = jsonObject(view?.profile) ?? view;
    return profile ? [profile] : [];
  });
}

/**
 * The Ask profiles, rebuilt field by field: id, name, preset, model, whether a
 * base URL and a webhook URL are set, each character, and the memory settings.
 * The two web addresses are never read into the row, and no key material
 * exists in a profile to begin with.
 */
export function redactAskProfiles(input: unknown): McpAskProfileRow[] {
  return askProfileRows(input).flatMap((row) => rowOrNull(redactAskProfile(row)));
}

/** One Ask profile row. null when the row has no usable id. */
export function redactAskProfile(input: unknown): McpAskProfileRow | null {
  const row = jsonObject(input);
  const id = typeof row?.id === "string" ? row.id.trim() : "";
  if (!row || !id) return null;
  const personas = arrayOf(row.personas).flatMap((item) => rowOrNull(redactAskPersona(item)));
  return {
    id,
    name: publicText(row.command, 40) || id,
    preset: row.preset === "custom" ? "custom" : "xai",
    model: publicText(row.model, 80),
    baseUrlSet: setText(row.baseUrl),
    webhookUrlSet: setText(row.webhookUrl),
    personas,
    memory: {
      enabled: row.memoryEnabled === true,
      exchanges: wholeNumberOr(row.memoryExchanges, 0),
      facts: wholeNumberOr(row.memoryFacts, 0),
      chars: wholeNumberOr(row.memoryChars, 0),
    },
  };
}

/** One character on an Ask profile. Persona text is scrubbed; the voice model path is not read. */
export function redactAskPersona(input: unknown): McpAskPersonaRow | null {
  const row = jsonObject(input);
  const id = typeof row?.id === "string" ? row.id.trim() : "";
  if (!row || !id) return null;
  return {
    id,
    name: publicText(row.name, 40) || id,
    aliases: speechWords(row.aliases, 40),
    prompt: publicText(row.prompt, ASK_PROMPT_MAX),
    voice: publicText(row.voice, 80),
    characterVoice: speechVoiceId(row.characterVoice),
    characterPitch: wholeNumberOr(row.characterPitch, 0),
    characterLengthScale: row.characterLengthScale == null ? null : numberOr(row.characterLengthScale, 1),
    model: publicText(row.model, 80),
    temperature: row.temperature == null ? null : numberOr(row.temperature, 0),
    answerWords: row.answerWords == null ? null : wholeNumberOr(row.answerWords, 0),
    varietyCount: row.varietyCount == null ? null : wholeNumberOr(row.varietyCount, 0),
    jokeChance: numberOr(row.jokeChance, 0),
    jokeHint: publicText(row.jokeHint, 200),
    cranky: row.cranky === true,
    walkbackStyles: speechWords(row.walkbackStyles, 200),
    variables: arrayOf(row.variables).flatMap((item) => {
      const variable = jsonObject(item);
      const key = publicText(variable?.key, 40);
      if (!key) return [];
      return [{ key, weight: numberOr(variable?.weight, 0), hint: publicText(variable?.hint, 200) }];
    }),
    avoidPhrases: row.avoidPhrases == null ? null : speechWords(row.avoidPhrases, 80),
    cannedLines: row.cannedLines == null ? null : speechWords(row.cannedLines, 200),
    blockedAnswer: row.blockedAnswer == null ? null : publicText(row.blockedAnswer, 200),
  };
}

/**
 * The stored memory for one profile, as the app's own read shows it: the facts
 * saved for it, scrubbed, and how many exchanges it holds. The exchange text
 * is not on the app's read surface, so it cannot cross here either.
 */
export function redactAskMemory(input: unknown, id: string): McpAskMemoryRow | null {
  const view = arrayOf(jsonObject(input)?.profiles)
    .map((item) => jsonObject(item))
    .find((item) => (jsonObject(item?.profile) ?? item)?.id === id);
  const profile = jsonObject(view?.profile) ?? view;
  if (!profile) return null;
  const recall = jsonObject(view?.recall);
  return {
    id,
    name: publicText(profile.command, 40) || id,
    exchanges: wholeNumberOr(recall?.exchanges, 0),
    facts: speechWords(recall?.facts, 200),
  };
}

/** A public text field: control characters out, URLs, emails, and paths out, capped. */
function publicText(input: unknown, max: number): string {
  return scrubPublicText(text(input, max), max);
}

/** Whether a stored value is set. The value itself is never returned. */
function setText(input: unknown): boolean {
  return typeof input === "string" && input.trim() !== "";
}

/** A finite number, or the fallback. */
function numberOr(input: unknown, fallback: number): number {
  const value = typeof input === "number" ? input : Number(input);
  return Number.isFinite(value) ? value : fallback;
}

/** A whole, non-negative number, or the fallback. */
function wholeNumberOr(input: unknown, fallback: number): number {
  const value = numberOr(input, fallback);
  return Math.max(0, Math.round(value));
}

/** One member of a closed set, or the fallback. */
function oneOf<T extends string>(input: unknown, values: readonly T[], fallback: T): T {
  return typeof input === "string" && (values as readonly string[]).includes(input) ? input as T : fallback;
}

/** A six-digit hex colour, lowercase, or the fallback. A three-digit one is expanded the way the app expands it. */
function hexColor(input: unknown, fallback: string): string {
  if (typeof input !== "string") return fallback;
  const value = input.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(value)) return value;
  if (/^#[0-9a-f]{3}$/.test(value)) return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
  return fallback;
}

/** An installed font id (32 lowercase hex characters), or "". A path or a CSS family is neither. */
function fontId(input: unknown): string {
  return typeof input === "string" && /^[a-f0-9]{32}$/.test(input.trim()) ? input.trim() : "";
}

/** An installed character voice id, or "" when the value is not one the app could have saved. */
function speechVoiceId(input: unknown): string {
  if (typeof input !== "string") return "";
  const value = input.trim();
  if (!value || value !== normalizeCharacterVoiceId(value)) return "";
  if (isUrlShape(value) || isPathShape(value)) return "";
  return value;
}

/** An http(s) address at the start of the string. An id the app saved never has one. */
function isUrlShape(value: string): boolean {
  return /^https?:\/\//i.test(value) || value.includes("://");
}

/** A filesystem path at the start of the string, or a backslash anywhere. An id the app saved never has one. */
function isPathShape(value: string): boolean {
  return /^(?:\/|~\/|\.\.\/|[A-Za-z]:[\\/])/.test(value) || value.includes("\\");
}

/** The saved pronunciations: a from and a to, both scrubbed and capped, at most 200 rules. */
function speechPronunciations(input: unknown): { from: string; to: string }[] {
  return arrayOf(input).flatMap((item) => {
    const row = jsonObject(item);
    const from = publicText(row?.from, 40);
    if (!from) return [];
    return [{ from, to: publicText(row?.to, 80) }];
  }).slice(0, 200);
}

/** The saved spoken templates, one per event kind, each scrubbed and capped. Unknown keys are dropped. */
function speechTemplates(input: unknown): BuiltinTtsSettings["templates"] {
  const row = jsonObject(input);
  return Object.fromEntries(
    Object.keys(DEFAULT_TEMPLATES).map((key) => [key, publicText(row?.[key], 240) || DEFAULT_TEMPLATES[key as TtsTemplateKey]]),
  ) as BuiltinTtsSettings["templates"];
}

/** Each trigger's three platform switches, rebuilt from the app's own default for that trigger. */
function speechTriggerPlatforms(input: unknown): BuiltinTtsSettings["triggerPlatforms"] {
  const row = jsonObject(input);
  return Object.fromEntries(TTS_TRIGGERS.map((trigger) => {
    const flags = jsonObject(row?.[trigger]);
    return [trigger, {
      twitch: flags?.twitch !== false,
      youtube: flags?.youtube !== false,
      kick: flags?.kick !== false,
    }];
  })) as BuiltinTtsSettings["triggerPlatforms"];
}

/** A scrubbed string list, capped in length and count, without blanks or repeats. */
function speechWords(input: unknown, max: number): string[] {
  const words: string[] = [];
  for (const item of arrayOf(input)) {
    const word = publicText(item, max);
    if (word && !words.includes(word)) words.push(word);
    if (words.length === 100) break;
  }
  return words;
}

export function redactTts(input: unknown): McpTtsStatus {
  const row = jsonObject(input);
  const state = jsonObject(row?.state);
  const mode = row?.mode === "external" ? "external" : "builtin";
  const paused = row?.paused === true || state?.paused === true;
  let queueLength = numberOf(row?.queueLength);
  if (row?.queueLength === undefined && state) {
    const queue = Array.isArray(state.queue) ? state.queue.length : 0;
    const pending = Array.isArray(state.pending) ? state.pending.length : 0;
    queueLength = queue + pending + (state.current ? 1 : 0);
  }
  return { mode, paused, queueLength };
}

/**
 * The poll screen polls_state shows, with every free-text field scrubbed and
 * capped the way the poll form caps it. Poll text is the user's own, so it is
 * kept; a URL, an email address, a path, or a control character is not.
 */export function redactPolls(input: unknown): McpPollsState {
  const row = jsonObject(input);
  return {
    announce: row?.announce === true,
    announceNote: scrubPublicText(text(row?.announceNote, POLL_ANNOUNCE_LIMIT), POLL_ANNOUNCE_LIMIT),
    showGraph: row?.showGraph === true,
    graphStyle: parsePollGraphStyle(row?.graphStyle),
    active: redactPollView(row?.active),
    history: arrayOf(row?.history)
      .map(redactPollHistoryRow)
      .filter((entry): entry is McpPollHistoryRow => entry !== null)
      .slice(0, POLL_HISTORY_LIMIT),
  };
}

/** The current poll, redacted. null when there is none or the row is unusable. */
function redactPollView(input: unknown): McpPollView | null {
  const row = jsonObject(input);
  if (!row) return null;
  const status = row.status === "running" || row.status === "ended" || row.status === "cancelled" ? row.status : null;
  if (!status) return null;
  const ended = row.endedAt;
  return {
    id: text(row.id, 80),
    question: scrubPublicText(text(row.question, POLL_QUESTION_LIMIT), POLL_QUESTION_LIMIT),
    status,
    startedAt: numberOf(row.startedAt),
    endsAt: numberOf(row.endsAt),
    endedAt: typeof ended === "number" && Number.isFinite(ended) ? ended : null,
    options: arrayOf(row.options).slice(0, POLL_MAX_OPTIONS).map(redactPollOption),
    total: numberOf(row.total),
    winnerLetters: pollWinnerLetters(row.winnerLetters),
    tie: row.tie === true,
  };
}

function redactPollOption(input: unknown): McpPollOption {
  const row = jsonObject(input);
  return {
    letter: text(row?.letter, 1),
    text: scrubPublicText(text(row?.text, POLL_OPTION_LIMIT), POLL_OPTION_LIMIT),
    votes: numberOf(row?.votes),
    percent: numberOf(row?.percent),
    leading: row?.leading === true,
  };
}

/** One recent poll, redacted. null when it has no id or question to show. */
function redactPollHistoryRow(input: unknown): McpPollHistoryRow | null {
  const row = jsonObject(input);
  if (!row) return null;
  const id = text(row.id, 80);
  const question = scrubPublicText(text(row.question, POLL_QUESTION_LIMIT), POLL_QUESTION_LIMIT);
  if (!id || !question) return null;
  return {
    id,
    question,
    options: arrayOf(row.options)
      .slice(0, POLL_MAX_OPTIONS)
      .map((item) => scrubPublicText(text(item, POLL_OPTION_LIMIT), POLL_OPTION_LIMIT)),
    durationSec: numberOf(row.durationSec),
    startedAt: numberOf(row.startedAt),
    endedAt: numberOf(row.endedAt),
    status: row.status === "cancelled" ? "cancelled" : "ended",
    counts: arrayOf(row.counts).slice(0, POLL_MAX_OPTIONS).map(numberOf),
    total: numberOf(row.total),
    winnerLetters: pollWinnerLetters(row.winnerLetters),
  };
}

/** The winner letters the poll screen publishes: one capital A–H each, and nothing else. */
function pollWinnerLetters(input: unknown): string[] {
  return arrayOf(input).flatMap((item) => (typeof item === "string" && /^[A-H]$/.test(item) ? [item] : []));
}

export function redactBot(input: unknown): McpBotState {
  const row = jsonObject(input);
  return {
    commands: arrayOf(row?.commands).flatMap((item) => rowOrNull(redactBotCommand(item))),
    timers: arrayOf(row?.timers).flatMap((item) => rowOrNull(redactBotTimer(item))),
  };
}

/** The row bot_state_read shows for one raw command. null when it has no usable name. */
export function redactBotCommand(input: unknown): McpBotCommandRow | null {
  const command = jsonObject(input);
  if (!command) return null;
  const name = scrubPublicText(text(command.name, 80), 80);
  if (!name) return null;
  return {
    name,
    enabled: command.enabled === true,
    cooldownSec: numberOf(command.cooldownSec),
    userCooldownSec: numberOf(command.userCooldownSec),
  };
}

/** The row bot_state_read shows for one raw timer. null when it has no usable name. */
export function redactBotTimer(input: unknown): McpBotTimerRow | null {
  const timer = jsonObject(input);
  if (!timer) return null;
  const name = scrubPublicText(text(timer.name, 80), 80);
  if (!name) return null;
  return { name, enabled: timer.enabled === true, intervalSec: numberOf(timer.intervalSec) };
}

/** The row a hook delete names: id, name, and the command that fires it. Never its address or secret. */
export function redactBotHook(input: unknown): McpBotHookRow | null {
  const hook = jsonObject(input);
  if (!hook) return null;
  const id = text(hook.id, 80);
  if (!id) return null;
  return {
    id,
    name: scrubPublicText(text(hook.name, 80), 80),
    trigger: scrubPublicText(text(hook.trigger, 40), 40),
  };
}

/** The six levels a saved command or hook may allow. Exported so the hook planner and the redactor share one list. */
export const HOOK_LEVELS: readonly UserLevel[] = ["everyone", "regular", "sub", "vip", "mod", "broadcaster"];
/** The most hooks the bot keeps. Its save entry keeps the first 20. */
const HOOK_ROWS_MAX = 20;
/** The most keyword phrases a hook row echoes. The loader keeps the first 20. */
const HOOK_KEYWORDS_MAX = 20;

/**
 * The saved hooks, as hooks_list shows them: one rebuilt row each, field by
 * field, so the address and the secret never leave the desk. The keywords are
 * the user's own trigger phrases, scrubbed and capped. `secretSet` says only
 * whether a secret is stored, never what it is. A row with no id or name is
 * not a hook the page could show, so it is left out.
 */
export function redactHooks(input: unknown): McpHookRow[] {
  return arrayOf(jsonObject(input)?.hooks)
    .flatMap((item) => {
      const hook = jsonObject(item);
      if (!hook) return [];
      const id = text(hook.id, 80);
      const name = scrubPublicText(text(hook.name, 80), 80);
      if (!id || !name) return [];
      const reply: McpHookRow["reply"] = hook.reply === "chat" ? "chat" : "none";
      return [{
        id,
        name,
        enabled: hook.enabled === true,
        trigger: scrubPublicText(text(hook.trigger, 40), 40),
        keywords: arrayOf(hook.keywords)
          .flatMap((keyword) => {
            const phrase = scrubPublicText(text(keyword, 80), 80);
            return phrase ? [phrase] : [];
          })
          .slice(0, HOOK_KEYWORDS_MAX),
        reply,
        level: HOOK_LEVELS.includes(hook.level as UserLevel) ? hook.level as UserLevel : "everyone",
        platforms: normalizePlatformTarget(hook.platforms),
        cooldownSec: numberOf(hook.cooldownSec),
        userCooldownSec: numberOf(hook.userCooldownSec),
        secretSet: hook.secretSet === true || (typeof hook.secret === "string" && hook.secret.length > 0),
      }];
    })
    .slice(0, HOOK_ROWS_MAX);
}

/**
 * The bot link placement, as bot_link_read shows it: the mode the view
 * reports, whether a server address is configured, and whether an admin token
 * is stored. The address and the token themselves are never read into the
 * result; only the two booleans are.
 */
export function redactBotLink(input: unknown): McpBotLink {
  const row = jsonObject(input);
  const server = row?.serverUrl;
  return {
    mode: row?.mode === "server" ? "server" : "embedded",
    serverUrlSet: typeof server === "string" ? server.trim() !== "" : row?.serverUrlSet === true,
    tokenSet: row?.tokenSet === true,
  };
}

/** The chime view: the local sound file's path is never read, only whether one is saved. */
export interface McpChatAlertView {
  enabled: boolean;
  volume: number;
  cooldownMs: number;
  notices: boolean;
  outputDeviceId: string;
  soundPathSet: boolean;
}

/** The allowlisted settings `settings_read` returns. No client id, relay address, or path value. */
export interface McpSettingsRead {
  twitchChannel: string;
  youtubeChannelId: string;
  overlayPort: number;
  alwaysOnTop: boolean;
  feed: FeedToggles;
  sendTargets: SendTargets;
  chatAlert: McpChatAlertView;
  platforms: PlatformSelection;
  appearance: Settings["appearance"];
  updateCheck: boolean;
  optionalCounts: OptionalCountSettings;
  dashboardLayout: DashboardLayoutSettings;
  /** Whether a Twitch client id is saved. The value never crosses. */
  twitchClientIdSet: boolean;
  /** Whether a Kick relay address is saved. The value never crosses. */
  kickRelayUrlSet: boolean;
}

/**
 * The allowlisted settings, rebuilt field by field. The two secret-shaped
 * fields are present only as booleans; the excluded keys are not read at all.
 * Nested slices go through the app's own normalizers, so a planted extra key
 * cannot survive at any depth. The chime's local sound path is a filesystem
 * location, so it is absent; whether one is saved is `soundPathSet`.
 */
export function redactSettings(input: unknown): McpSettingsRead {
  const row = jsonObject(input) ?? {};
  const alert = mergeChatAlert(defaultChatAlert(), row.chatAlert);
  const port = row.overlayPort;
  return {
    twitchChannel: scrubPublicText(text(row.twitchChannel, 80), 80),
    youtubeChannelId: scrubPublicText(text(row.youtubeChannelId, 80), 80),
    overlayPort: typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_OVERLAY_PORT,
    alwaysOnTop: row.alwaysOnTop === true,
    feed: mergeFeed(defaultFeed(), row.feed),
    sendTargets: mergeSendTargets(defaultSendTargets(), row.sendTargets),
    chatAlert: {
      enabled: alert.enabled,
      volume: alert.volume,
      cooldownMs: alert.cooldownMs,
      notices: alert.notices,
      outputDeviceId: publicText(alert.outputDeviceId, 200),
      soundPathSet: alert.soundPath !== "",
    },
    platforms: parseSavedSelection(row.platforms),
    appearance: appearanceFrom(row.appearance),
    updateCheck: row.updateCheck !== false,
    optionalCounts: optionalCountsFrom(row.optionalCounts, defaultOptionalCounts()),
    dashboardLayout: parseDashboardLayout(row.dashboardLayout),
    twitchClientIdSet: typeof row.twitchClientId === "string" && row.twitchClientId.trim() !== "",
    kickRelayUrlSet: typeof row.kickRelayUrl === "string" && row.kickRelayUrl.trim() !== "",
  };
}

/**
 * The prior or new value of one settings slice, as the audit names it. The
 * value is the same row `settings_read` shows for that slice.
 */
export interface McpSettingsSliceAudit {
  slice: SettingsFullKey;
  value: unknown;
}

/** The full-value slice a settings call or audit names, from the redacted read. */
export function settingsSliceValue(row: McpSettingsRead, slice: SettingsSettableKey): unknown {
  switch (slice) {
    case "twitchChannel": return row.twitchChannel;
    case "youtubeChannelId": return row.youtubeChannelId;
    case "overlayPort": return row.overlayPort;
    case "alwaysOnTop": return row.alwaysOnTop;
    case "feed": return row.feed;
    case "sendTargets": return row.sendTargets;
    case "chatAlert": return row.chatAlert;
    case "platforms": return row.platforms;
    case "appearance": return row.appearance;
    case "updateCheck": return row.updateCheck;
    case "optionalCounts": return row.optionalCounts;
    case "dashboardLayout": return row.dashboardLayout;
  }
}

/** One platform's connection as connections_read shows it: state, detail, and viewers. */
export interface McpPlatformConnection {
  state: ConnectionSide["state"];
  detail: string;
  viewers: number | null;
}

/** The Twitch sign-in facts on top of the connection side. No token, ever. */
export interface McpTwitchConnection extends McpPlatformConnection {
  loggedIn: boolean;
  login: string | null;
  userId: string | null;
  scopes: string[];
  missingScopes: string[];
  clientIdSet: boolean;
}

/** YouTube's connection side plus the send-account facts the status already carries. */
export interface McpYoutubeConnection extends McpPlatformConnection {
  sendAccount: string | null;
  canSend: boolean | null;
  sendGap: "client" | "account" | "permission" | null;
  title: string | null;
}

/** Kick's connection side plus the account name, when signed in. */
export interface McpKickConnection extends McpPlatformConnection {
  account: string | null;
}

/** The OBS connection, with the password as a set/not set flag only. */
export interface McpObsConnection {
  host: string;
  port: number;
  connect: boolean;
  allowRemote: boolean;
  passwordSet: boolean;
  connected: boolean;
}

/** Every connection the Accounts page and the OBS panel show. No token, password, or secret value. */
export interface McpConnectionsRead {
  platforms: {
    twitch: McpTwitchConnection;
    youtube: McpYoutubeConnection;
    kick: McpKickConnection;
    rumble: McpPlatformConnection;
  };
  obs: McpObsConnection | null;
}

const CONNECTION_STATES: readonly ConnectionSide["state"][] = ["idle", "connecting", "connected", "offline", "live", "reconnecting", "error"];
const SEND_GAPS: readonly ("client" | "account" | "permission")[] = ["client", "account", "permission"];

/**
 * The platform connections and the OBS connection, rebuilt field by field from
 * the same status and OBS views the window reads. Only state, detail, viewers,
 * sign-in names and scopes, and OBS host/port/flags cross; tokens, passwords,
 * addresses beyond the OBS host, and scene data do not.
 */
export function redactConnections(input: unknown): McpConnectionsRead {
  const row = jsonObject(input) ?? {};
  const status = jsonObject(row.status) ?? {};
  const auth = jsonObject(row.auth) ?? {};
  return {
    platforms: {
      twitch: {
        ...connectionSide(status.twitch),
        loggedIn: auth.loggedIn === true,
        login: optionalText(auth.login, 40),
        userId: optionalText(auth.userId, 80),
        scopes: stringList(auth.scopes, 80, 50),
        missingScopes: stringList(auth.missingScopes, 80, 50),
        clientIdSet: auth.clientIdSet === true,
      },
      youtube: {
        ...connectionSide(status.youtube),
        sendAccount: optionalText(jsonObject(status.youtube)?.sendAccount, 80),
        canSend: typeof jsonObject(status.youtube)?.canSend === "boolean" ? jsonObject(status.youtube)?.canSend as boolean : null,
        sendGap: SEND_GAPS.includes(jsonObject(status.youtube)?.sendGap as "client") ? jsonObject(status.youtube)?.sendGap as "client" | "account" | "permission" : null,
        title: optionalText(jsonObject(status.youtube)?.title, 120),
      },
      kick: {
        ...connectionSide(status.kick),
        account: optionalText(jsonObject(status.kick)?.account, 80),
      },
      rumble: connectionSide(status.rumble),
    },
    obs: obsConnectionView(row.obs),
  };
}

function connectionSide(input: unknown): McpPlatformConnection {
  const row = jsonObject(input);
  const viewers = row?.viewers;
  return {
    state: CONNECTION_STATES.includes(row?.state as ConnectionSide["state"]) ? row?.state as ConnectionSide["state"] : "idle",
    detail: scrubPublicText(text(row?.detail, 200), 200),
    viewers: typeof viewers === "number" && Number.isFinite(viewers) && viewers >= 0 ? Math.round(viewers) : null,
  };
}

function obsConnectionView(input: unknown): McpObsConnection | null {
  const row = jsonObject(input);
  if (!row) return null;
  const port = row.port;
  return {
    host: text(row.host, 120),
    port: typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 0,
    connect: row.connect === true,
    allowRemote: row.allowRemote === true,
    passwordSet: row.hasPassword === true,
    connected: row.connected === true,
  };
}

/** The updater's last recorded state, in the app's own terms. */
export interface McpUpdateStatus {
  version: string;
  mode: "appimage" | "nsis" | "manual-dmg" | "inactive";
  phase: UpdatePhase;
  updateAvailable: boolean;
  availableVersion: string | null;
  message: string;
  autoCheck: boolean;
  /**
   * The app records no last-check time. The read reports the recorded phase
   * and message rather than inventing a time; this field says so plainly.
   */
  lastCheckedAt: null;
}

const UPDATE_PHASES: readonly UpdatePhase[] = ["idle", "checking", "current", "available", "downloading", "ready", "installing", "error"];
const UPDATE_MODES: readonly McpUpdateStatus["mode"][] = ["appimage", "nsis", "manual-dmg", "inactive"];

/**
 * A pure rebuild of the update screen. It never calls check, download, or
 * restart; the caller only reads the session's recorded view.
 */
export function redactUpdateStatus(input: unknown): McpUpdateStatus {
  const row = jsonObject(input) ?? {};
  const phase = UPDATE_PHASES.includes(row.phase as UpdatePhase) ? row.phase as UpdatePhase : "idle";
  const updateAvailable = phase === "available" || phase === "downloading" || phase === "ready" || phase === "installing";
  return {
    version: text(row.version, 40),
    mode: UPDATE_MODES.includes(row.mode as McpUpdateStatus["mode"]) ? row.mode as McpUpdateStatus["mode"] : "inactive",
    phase,
    updateAvailable,
    availableVersion: updateAvailable ? text(row.remoteVersion, 40) || null : null,
    message: scrubPublicText(text(row.message, 300), 300),
    autoCheck: row.autoCheck === true,
    lastCheckedAt: null,
  };
}

/** One shared blocked word, as the Safety page shows it. */
export interface McpBlockedTermRow {
  word: string;
  action: FilterWord["action"];
  timeoutSec: number;
}

/** The shared blocked-word list and which features enforce it. */
export interface McpBlockedTerms {
  words: McpBlockedTermRow[];
  bot: boolean;
  speech: boolean;
  ask: boolean;
}

/**
 * The shared blocked-word list, rebuilt through the store's own parser and
 * capped at the store's own bounds. These are the user's own rows, visible in
 * Settings; the list is not secret-shaped.
 */
export function redactBlockedTerms(input: unknown): McpBlockedTerms {
  const row = jsonObject(input) ?? {};
  const words: McpBlockedTermRow[] = [];
  const seen = new Set<string>();
  for (const item of arrayOf(row.words)) {
    const parsed = parseBlockedWord(item);
    if (!parsed) continue;
    const word = text(parsed.word, BLOCKED_WORD_MAX);
    if (!word || seen.has(word)) continue;
    seen.add(word);
    words.push({ word, action: parsed.action, timeoutSec: parsed.timeoutSec });
    if (words.length === BLOCKED_WORDS_MAX) break;
  }
  return { words, bot: row.bot === true, speech: row.speech === true, ask: row.ask === true };
}

/* ---- highlights: the run lifecycle, rebuilt from the app's own views ---- */

const HIGHLIGHT_STEP_IDS: readonly HighlightStepId[] = HIGHLIGHT_STEPS;
const RUN_STATUSES: readonly RunStatus[] = ["running", "success", "partial", "failed", "cancelled", "interrupted"];
const REVIEW_STATES: readonly ReviewState[] = ["draft", "in-review", "approved", "rendered", "published"];
const HIGHLIGHTS_CANDIDATE_ID = /^[a-f0-9]{16}$/;
const HIGHLIGHTS_SOURCE_ID = /^[a-f0-9]{16}$/;
const HIGHLIGHTS_PREVIEWS_MAX = 100;
const HIGHLIGHTS_PICKS_MAX = 100;
const HIGHLIGHTS_TITLE_LINE_MAX = 200;

/** The pool's availability vocabulary (#753 MS-3/§4.4), as every read names it. */
const POOL_AVAILABILITIES = ["ready-copied", "ready", "awaiting-media", "re-derivable", "unavailable"] as const;
type PoolAvailabilityName = (typeof POOL_AVAILABILITIES)[number];

function poolAvailabilityOf(value: unknown): PoolAvailabilityName {
  return POOL_AVAILABILITIES.includes(value as PoolAvailabilityName) ? value as PoolAvailabilityName : "unavailable";
}

/** A source key in its canonical form: omitted for the primary source, as every persisted shape keeps it. */
function sourceKeyOf(value: unknown): string | undefined {
  return typeof value === "string" && value ? canonicalSourceKey(value) : undefined;
}

/** One step a run is parked on for the user's agent, and when it started waiting. */
export interface McpHighlightsAwaiting {
  step: HighlightsAgentStep;
  since: number;
}

function awaitingRows(input: unknown): McpHighlightsAwaiting[] | undefined {
  const out: McpHighlightsAwaiting[] = [];
  for (const item of arrayOf(input)) {
    const row = jsonObject(item);
    if (!row || !HIGHLIGHTS_AGENT_STEPS.includes(row.step as HighlightsAgentStep)) continue;
    const step = row.step as HighlightsAgentStep;
    // A step is listed once: by the first row that names it.
    if (out.some((kept) => kept.step === step)) continue;
    out.push({ step, since: wholeNumberOr(row.since, 0) });
  }
  return out.length > 0 ? out : undefined;
}

/** The steps a run is parked on for the agent, rebuilt: only a known step and a whole time cross. undefined when none do. */
export function redactHighlightsAwaiting(input: unknown): McpHighlightsAwaiting[] | undefined {
  return awaitingRows(input);
}

/** One run row, in the run index's own terms: id, status, source name, created time, and step. */
export interface McpHighlightsRunRow {
  runId: string;
  status: RunStatus;
  /** The recording's file name only. */
  sourceName: string;
  createdAt: number;
  step: HighlightStepId;
  stepLabel: string;
  /** How many sources the run has (#753 MS-8). */
  sourceCount?: number;
  /** The current step's latest detail line, scrubbed and capped. */
  stepDetail: string;
  /** The steps parked for the user's agent, when any are (#539). Absent when none are. */
  awaitingAgent?: McpHighlightsAwaiting[];
}

/** The delivery report with every artifact reduced to its file name. */
export interface McpHighlightsRunReport {
  status: RunStatus;
  summary: string;
  artifacts: Record<string, string>;
  finishedAt: number;
  failedStep?: HighlightStepId;
  reason?: string;
  lastHeartbeat?: number;
}

/** One run's full view: the row above plus its heartbeat and report. */
export interface McpHighlightsRunView extends McpHighlightsRunRow {
  heartbeat: number;
  report?: McpHighlightsRunReport;
}

/** One recording the source listing carries. The folder and the path never cross. */
export interface McpHighlightsSourceRow {
  id: string;
  name: string;
  sizeBytes: number;
  recordedAt: number;
  hasSignals: boolean;
  /** §4.4 availability of this recording for a compilation (#753 MS-8). */
  availability: "ready-copied" | "ready" | "awaiting-media" | "re-derivable" | "unavailable";
  /** The reason, when the item is unavailable. */
  reason?: string;
}

/** One archived session the source listing carries (#753 MS-8). The id is the session addressing. */
export interface McpHighlightsSessionRow {
  id: string;
  startedAtMs: number;
  endedAtMs: number;
  /** The bound VOD's title, when it has one. */
  title?: string;
  /** The bound VOD's id, so a duplicate selection is visible. */
  vodId?: string;
  /** Every highlights run started from this session. */
  runIds?: string[];
  /** §4.4 availability of this session for a compilation. */
  availability: "ready-copied" | "ready" | "awaiting-media" | "re-derivable" | "unavailable";
  /** The reason, when the item is unavailable. */
  reason?: string;
}

export interface McpHighlightsSources {
  /** Whether a recordings folder is configured. The value never crosses. */
  folderSet: boolean;
  sources: McpHighlightsSourceRow[];
  /** The archived sessions, with their run memberships and compilation availability. */
  sessions: McpHighlightsSessionRow[];
  /** The listing's own cannot-read note, scrubbed, or null. */
  note: string | null;
}

/** One candidate card without its frame bytes. */
export interface McpHighlightsCandidateRow {
  id: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  score: number;
  reasons: { loudness: number; chat: number; events: number; keywords: number };
  seeds: ("loudness" | "signal")[];
  transcript: string;
  hasFrame: boolean;
  /** The candidate's source, on a multi-source run. Omitted for the primary source. */
  sourceKey?: string;
}

/**
 * One source's summary on a multi-source run (#753 MS-8). Per T7-S1 (#890),
 * a group row carries counts and status only: the pickable ids live in the
 * root `candidates` list, which is the only list pick resolution honors.
 */
export interface McpHighlightsCandidateGroup {
  key: string;
  name: string;
  kind: "file" | "twitch-vod";
  durationSec: number;
  degraded: boolean;
  candidateCount: number;
  pickedCount: number;
  pickedDurationSec: number;
}

export interface McpHighlightsCandidatesView {
  runId: string;
  durationSec: number;
  candidates: McpHighlightsCandidateRow[];
  /** Present only on a multi-source run, grouped in manifest order. */
  groups?: McpHighlightsCandidateGroup[];
}

/** One transcript segment, as the transcript read shows it. */
export interface McpHighlightsTranscriptSegment {
  /** Present on a multi-source run. */
  sourceKey?: string;
  /** Present on a multi-source run: the source's display name, never its path. */
  sourceName?: string;
  startSec: number;
  endSec: number;
  text: string;
}

/** One bounded page of a run's transcript. */
export interface McpHighlightsTranscriptPage {
  runId: string;
  page: number;
  pageCount: number;
  hasMore: boolean;
  durationSec: number;
  segments: McpHighlightsTranscriptSegment[];
}

/** One ordered pick, as the selection read shows it. */
export interface McpHighlightsPickView {
  startSec: number;
  endSec: number;
  durationSec: number;
  /** The pick's source, on a multi-source run. Omitted for the primary source. */
  sourceKey?: string;
}

export interface McpHighlightsSelectionView {
  runId: string;
  updatedAt: number;
  picks: McpHighlightsPickView[];
}

export interface McpHighlightsProposedPick {
  startSec: number;
  endSec: number;
  durationSec: number;
  reason: string;
  /** The pick's source, on a multi-source run. Omitted for the primary source. */
  sourceKey?: string;
}

export interface McpHighlightsSelectionProposal {
  connectionLabel: string;
  model: string;
  createdAt: number;
  picks: McpHighlightsProposedPick[];
  /** True when the user's agent submitted this half; false when a model call proposed it. */
  agent: boolean;
}

export interface McpHighlightsTitlingProposal {
  connectionLabel: string;
  model: string;
  createdAt: number;
  titles: string[];
  reelThumbnailLines: string[];
  vodThumbnailLines: string[];
  /** True when the user's agent submitted this half; false when a model call drafted it. */
  agent: boolean;
}

/** The proposal artifact: who drafted what, with no endpoint and no key. */
export interface McpHighlightsProposalView {
  selection: McpHighlightsSelectionProposal | null;
  titling: McpHighlightsTitlingProposal | null;
}

/** The review screen, with every file as a name and every media byte absent. */
export interface McpHighlightsReviewRead {
  runId: string;
  state: ReviewState;
  reelTitleLine: string;
  /** The VOD's published title (#914), distinct from its thumbnail line. */
  vodTitle: string;
  vodTitleLine: string;
  previews: string[];
  outputs: { reel: string } | null;
  chosenThumbnail: "option-a" | "option-b" | null;
  thumbnails: { "option-a": string | null; "option-b": string | null };
  /** The single-source VOD pick (#433), beside the reel pick. */
  chosenVodThumbnail?: "option-a" | "option-b" | null;
  /** Each source's own VOD pick (#753 MS-7), keyed by source. */
  chosenVodThumbnails?: Record<string, "option-a" | "option-b"> | null;
  /** The per-source VOD option files, by source key (#753 MS-7). File names only. */
  vodThumbnailFiles?: Record<string, { "option-a": string | null; "option-b": string | null }> | null;
  /** The per-source VOD thumbnail outcomes (#753 MS-7), when a publish recorded them. */
  vodThumbnails?: { sourceKey: string; outcome: "set" | "skipped-no-pick" | "skipped-not-identified" | "failed"; note?: string; videoId?: string }[] | null;
  /** The effective soft duration target in minutes (#753 MS-6). Zero = none. */
  targetDurationMinutes?: number | null;
  reviewError: string | null;
  renderError: string | null;
  /** The steps parked for the user's agent, when any are (#539). Absent when none are. A park never changes `state`. */
  awaitingAgent?: McpHighlightsAwaiting[];
}

/** The Highlights settings the read exposes. The source folder value and the offer flags never cross. */
export interface McpHighlightsSettingsRead {
  sourceFolderSet: boolean;
  whisperModel: "small" | "base";
  autoPrepare: boolean;
  /**
   * The stored AI preferences text, passed through in full (defensively
   * capped), and deliberately not redacted like the folder values (#633).
   * These preferences are content the owner's agent maintains, not a path or
   * a secret, so a future reader must not "fix" this back into a redaction.
   * The source folder value and `exportFolder` stay in the app.
   */
  aiPreferences: string;
  selectionModel: { connectionId: string; model: string };
  titlingModel: { connectionId: string; model: string };
  /** How many seconds to skip at the head of a recording (#934). */
  leadInSkipSec: number;
  /** Whether an export folder is saved. The folder value itself stays in the app. */
  exportFolderSet: boolean;
  /** The brain the selection step uses (#539): none, a model, or the user's agent. Present when the desk said. */
  selectionBrain?: HighlightsBrain;
  /** The brain the titling step uses. Present when the desk said. */
  titlingBrain?: HighlightsBrain;
}

/** The two non-path fields `highlights_settings_save` writes, as the audit keeps them. */
export interface McpHighlightsSettingsAudit {
  leadInSkipSec: number;
  autoPrepare: boolean;
}

/** One run the agent's `highlights_pending` resource lists. The recording is a file name; there is no path. */
export interface McpHighlightsPendingRun {
  runId: string;
  sourceName: string;
  /** The steps the run waits on the agent for. A run with none is not listed. */
  awaiting: McpHighlightsAwaiting[];
}

/** One saved moment in the pool, rebuilt field by field so no path can ride along. */
export interface McpHighlightsPoolEntry {
  poolId: string;
  createdAt: number;
  origin: {
    runId: string;
    /** The source's display name at save time. */
    runLabel: string;
    /** `file` or `twitch-vod`: the source kind, never its path or id. */
    kind: "file" | "twitch-vod";
    startSec: number;
    endSec: number;
    durationSec: number;
    /** The proposal's one-line reason, when it had one. */
    reason?: string;
    /** The pick's transcript excerpt, when it had one. */
    transcript?: string;
    /** How many clip ids the moment can be re-fetched from. */
    clipRefCount: number;
  };
  collectionIds: string[];
  availability: "ready-copied" | "ready" | "awaiting-media" | "re-derivable" | "unavailable";
  reason?: string;
  /** Whether the entry carries copied media, without naming a file. */
  hasCopiedMedia: boolean;
  /** How many copied tile parts the entry holds. */
  tileCount: number;
}

/** One named collection in the pool. */
export interface McpHighlightsPoolCollection {
  collectionId: string;
  name: string;
  createdAt: number;
}

/** One retained run in the pool browser read. */
export interface McpHighlightsPoolRun {
  runId: string;
  /** The run-level label: a file name, or the first source's display name. */
  label: string;
  sourceNames: string[];
  createdAt: number;
  hasPoolEntries: boolean;
  availability: "ready-copied" | "ready" | "awaiting-media" | "re-derivable" | "unavailable";
  reason?: string;
}

/** One startable session row. The id is the session addressing. */
export interface McpHighlightsPoolSession {
  sessionId: string;
  startedAtMs: number;
  startable: true;
}

/** The compilation pool read, path-free as a whole. */
export interface McpHighlightsPoolRead {
  entries: McpHighlightsPoolEntry[];
  collections: McpHighlightsPoolCollection[];
  runs: McpHighlightsPoolRun[];
  sessions: McpHighlightsPoolSession[];
}

/** Who authored one step of a proposal, as the audit records it. */
export interface McpHighlightsProposalAuthor {
  /** `agent` when the user's agent submitted the step; `model` when a model call proposed or drafted it. */
  kind: "model" | "agent";
  /** The connection's label for a model, or the submitting token's label for an agent. Scrubbed. */
  connectionLabel: string;
  /** The model's name for a model, or the agent marker for an agent. */
  model: string;
}

/**
 * The audit's proposal row for one step (#539): who authored the step's
 * landed proposal and what it held, before and after a submission or a
 * revision. Exactly one of `pickIds` and `lines` is set, for the step named.
 */
export interface McpHighlightsProposalAudit {
  runId: string;
  step: HighlightsAgentStep;
  /** Null when the step has no landed proposal. */
  author: McpHighlightsProposalAuthor | null;
  /** The selection step's ordered pick ids, null where a saved range names no candidate. Null on a titling row. */
  pickIds: (string | null)[] | null;
  /** The titling step's three line lists, scrubbed and capped as the proposal read shows them. Null on a selection row. */
  lines: { titles: string[]; reelThumbnailLines: string[]; vodThumbnailLines: string[] } | null;
}

/** The audit's run row: the same terms the runs read shows, without a path. */
export interface McpHighlightsRunAudit {
  runId: string;
  status: RunStatus;
  step: HighlightStepId;
}

/** One saved moment in a pool audit snapshot: the identity, range, and tags, never a path. */
export interface McpHighlightsPoolAuditEntry {
  poolId: string;
  runId: string;
  runLabel: string;
  startSec: number;
  endSec: number;
  collectionIds: string[];
}

/**
 * The audit's pool row (#809): the saved moments and named collections before
 * and after a pool write. Paths, copied-media names, transcripts, and
 * availability stay in the desk; the row carries what changed.
 */
export interface McpHighlightsPoolAudit {
  entries: McpHighlightsPoolAuditEntry[];
  collections: McpHighlightsPoolCollection[];
}

/** The audit's selection row: the ordered pick ids, null where a saved range names no candidate. */
export interface McpHighlightsSelectionAudit {
  runId: string;
  pickIds: (string | null)[];
}

/**
 * The audit's AI preferences row (#633): the stored text before and after a
 * write. Unlike the folder values this is content, so the row carries the
 * text, run through the audit's public-text scrubber and the app's own cap.
 */
export interface McpHighlightsPreferencesAudit {
  aiPreferences: string;
}

/** The audit's review row. */
export interface McpHighlightsReviewAudit {
  runId: string;
  state: ReviewState;
  chosenThumbnail: "option-a" | "option-b" | null;
}

/**
 * The audit's export row: the run's review state and the bundle folder's name.
 * The bundle name is a plain directory name, and the destination never crosses,
 * so a path cannot be read out of either the before or the after row.
 */
export interface McpHighlightsExportAudit {
  runId: string;
  state: ReviewState;
  chosenThumbnail: "option-a" | "option-b" | null;
  /** The bundle folder name the export created; null in the before row. */
  bundleName: string | null;
}

/** The last segment of a path, scrubbed. The only part of a path any highlights read may carry. */
function fileName(input: unknown): string {
  if (typeof input !== "string") return "";
  const parts = input.trim().split(/[\\/]+/).filter(Boolean);
  return publicText(parts[parts.length - 1] ?? "", 200);
}

function stepOf(input: unknown): HighlightStepId {
  return HIGHLIGHT_STEP_IDS.includes(input as HighlightStepId) ? input as HighlightStepId : "source";
}

function runStatusOf(input: unknown): RunStatus {
  return RUN_STATUSES.includes(input as RunStatus) ? input as RunStatus : "failed";
}

function reviewStateOf(input: unknown): ReviewState {
  return REVIEW_STATES.includes(input as ReviewState) ? input as ReviewState : "draft";
}

function seconds(input: unknown): number {
  const value = typeof input === "number" ? input : Number(input);
  return Number.isFinite(value) ? Math.max(0, Math.round(value * 1000) / 1000) : 0;
}

function runRow(input: unknown): McpHighlightsRunRow | null {
  const row = jsonObject(input);
  const runId = typeof row?.runId === "string" ? row.runId.trim() : "";
  if (!row || !runId) return null;
  const step = stepOf(row.step);
  const awaiting = awaitingRows(row.awaitingAgent);
  const sourceCount = wholeNumberOr(row.sourceCount, 0);
  return {
    runId,
    status: runStatusOf(row.status),
    sourceName: fileName(row.sourceName),
    createdAt: wholeNumberOr(row.createdAt, 0),
    step,
    stepLabel: HIGHLIGHT_STEP_LABELS[step],
    ...(sourceCount > 0 ? { sourceCount } : {}),
    stepDetail: publicText(row.stepDetail, 500),
    ...(awaiting ? { awaitingAgent: awaiting } : {}),
  };
}

/** One run's full view. null when the row has no id. */
export function redactHighlightsRun(input: unknown): McpHighlightsRunView | null {
  const row = jsonObject(input);
  const base = runRow(row);
  if (!row || !base) return null;
  const report = redactHighlightsReport(row.report);
  return {
    ...base,
    heartbeat: wholeNumberOr(row.heartbeat, 0),
    ...(report ? { report } : {}),
  };
}

function redactHighlightsReport(input: unknown): McpHighlightsRunReport | null {
  const row = jsonObject(input);
  if (!row) return null;
  const artifacts: Record<string, string> = {};
  const raw = jsonObject(row.artifacts);
  if (raw) {
    for (const [key, value] of Object.entries(raw)) {
      if (!HIGHLIGHT_STEP_IDS.includes(key as HighlightStepId)) continue;
      const name = fileName(value);
      if (name) artifacts[key] = name;
    }
  }
  const failedStep = HIGHLIGHT_STEP_IDS.includes(row.failedStep as HighlightStepId) ? row.failedStep as HighlightStepId : undefined;
  const reason = optionalText(row.reason, HIGHLIGHTS_RUN_INDEX_REASON_MAX);
  const lastHeartbeat = typeof row.lastHeartbeat === "number" && Number.isFinite(row.lastHeartbeat) ? row.lastHeartbeat : undefined;
  return {
    status: runStatusOf(row.status),
    summary: publicText(row.summary, HIGHLIGHTS_RUN_INDEX_REASON_MAX),
    artifacts,
    finishedAt: wholeNumberOr(row.finishedAt, 0),
    ...(failedStep ? { failedStep } : {}),
    ...(reason ? { reason } : {}),
    ...(lastHeartbeat !== undefined ? { lastHeartbeat } : {}),
  };
}

/** Every run row. Rows without an id are dropped. */
export function redactHighlightsRuns(input: unknown): McpHighlightsRunRow[] {
  return arrayOf(input).flatMap((item) => rowOrNull(runRow(item)));
}

/** The sources listing: folder presence only, each file and session by id, and the listing's note. */
export function redactHighlightsSources(input: unknown): McpHighlightsSources {
  const row = jsonObject(input) ?? {};
  const sources: McpHighlightsSourceRow[] = [];
  for (const item of arrayOf(row.files)) {
    const file = jsonObject(item);
    const id = typeof file?.id === "string" && HIGHLIGHTS_SOURCE_ID.test(file.id) ? file.id : "";
    const name = fileName(file?.name);
    if (!id || !name) continue;
    const reason = optionalText(file?.reason, 300);
    sources.push({
      id,
      name,
      sizeBytes: wholeNumberOr(file?.sizeBytes, 0),
      recordedAt: wholeNumberOr(file?.modifiedAt, 0),
      hasSignals: file?.hasSignals === true,
      availability: poolAvailabilityOf(file?.availability),
      ...(reason ? { reason } : {}),
    });
  }
  const sessions: McpHighlightsSessionRow[] = [];
  for (const item of arrayOf(row.sessions)) {
    const session = jsonObject(item);
    const id = typeof session?.id === "string" ? session.id.trim() : "";
    if (!id) continue;
    const title = optionalText(session?.title, 200);
    const vodId = optionalText(session?.vodId, 200);
    const runIds = arrayOf(session?.runIds)
      .filter((value): value is string => typeof value === "string" && value.trim() !== "")
      .map((value) => publicText(value, 80))
      .slice(0, HIGHLIGHTS_PICKS_MAX);
    const reason = optionalText(session?.reason, 300);
    sessions.push({
      id,
      startedAtMs: wholeNumberOr(session?.startedAtMs, 0),
      endedAtMs: wholeNumberOr(session?.endedAtMs, 0),
      ...(title ? { title } : {}),
      ...(vodId ? { vodId } : {}),
      ...(runIds.length > 0 ? { runIds } : {}),
      availability: poolAvailabilityOf(session?.availability),
      ...(reason ? { reason } : {}),
    });
  }
  return {
    folderSet: typeof row.folder === "string" && row.folder.trim() !== "",
    sources,
    sessions,
    note: optionalText(row.error, 300),
  };
}

/** One candidate card, rebuilt. null when it has no usable id or range. */
function candidateRow(input: unknown): McpHighlightsCandidateRow | null {
  const candidate = jsonObject(input);
  const id = typeof candidate?.id === "string" && HIGHLIGHTS_CANDIDATE_ID.test(candidate.id) ? candidate.id : "";
  const startSec = seconds(candidate?.startSec);
  const endSec = seconds(candidate?.endSec);
  if (!id || endSec <= startSec) return null;
  const reasons = jsonObject(candidate?.reasons);
  const sourceKey = sourceKeyOf(candidate?.sourceKey);
  return {
    id,
    startSec,
    endSec,
    durationSec: Math.round((endSec - startSec) * 1000) / 1000,
    score: numberOr(candidate?.score, 0),
    reasons: {
      loudness: numberOr(reasons?.loudness, 0),
      chat: numberOr(reasons?.chat, 0),
      events: numberOr(reasons?.events, 0),
      keywords: numberOr(reasons?.keywords, 0),
    },
    seeds: arrayOf(candidate?.seeds).filter((seed): seed is "loudness" | "signal" => seed === "loudness" || seed === "signal"),
    transcript: publicText(candidate?.transcript, SELECTION_EXCERPT_MAX),
    hasFrame: candidate?.thumbnail != null,
    ...(sourceKey ? { sourceKey } : {}),
  };
}

/** One run's shortlist, with frames as a boolean and the transcript at the engine's own excerpt bound. */
export function redactHighlightsCandidates(input: unknown): McpHighlightsCandidatesView {
  const row = jsonObject(input) ?? {};
  const runId = typeof row.runId === "string" ? row.runId.trim() : "";
  const candidates: McpHighlightsCandidateRow[] = arrayOf(row.candidates).flatMap((item) => rowOrNull(candidateRow(item)));
  const groups: McpHighlightsCandidateGroup[] = [];
  for (const item of arrayOf(row.groups)) {
    const group = jsonObject(item);
    const key = typeof group?.key === "string" ? group.key.trim() : "";
    if (!key) continue;
    groups.push({
      key,
      name: fileName(group?.name),
      kind: group?.kind === "twitch-vod" ? "twitch-vod" : "file",
      durationSec: seconds(group?.durationSec),
      degraded: group?.degraded === true,
      candidateCount: arrayOf(group?.candidates).length,
      pickedCount: wholeNumberOr(group?.pickedCount, 0),
      pickedDurationSec: seconds(group?.pickedDurationSec),
    });
  }
  return {
    runId,
    durationSec: seconds(row.durationSec),
    candidates,
    ...(groups.length > 0 ? { groups } : {}),
  };
}

/**
 * One run's transcript page (#938). Each segment is rebuilt: its range, its
 * scrubbed and capped text, and on a multi-stream run its source's key and
 * display name. A segment with no usable range is dropped; nothing else from
 * the desk's row is kept, so no path can ride along.
 */
export function redactHighlightsTranscript(input: unknown): McpHighlightsTranscriptPage {
  const row = jsonObject(input) ?? {};
  const runId = typeof row.runId === "string" ? row.runId.trim() : "";
  const segments: McpHighlightsTranscriptSegment[] = [];
  for (const item of arrayOf(row.segments)) {
    const segment = jsonObject(item);
    const startSec = seconds(segment?.startSec);
    const endSec = seconds(segment?.endSec);
    if (endSec <= startSec) continue;
    const sourceKey = sourceKeyOf(segment?.sourceKey);
    const sourceName = fileName(segment?.sourceName);
    segments.push({
      ...(sourceKey ? { sourceKey } : {}),
      ...(sourceKey && sourceName ? { sourceName } : {}),
      startSec,
      endSec,
      text: publicText(segment?.text, HIGHLIGHTS_TRANSCRIPT_SEGMENT_MAX),
    });
  }
  const page = Math.max(1, wholeNumberOr(row.page, 1));
  const pageCount = Math.max(1, wholeNumberOr(row.pageCount, 1));
  return {
    runId,
    page: Math.min(page, pageCount),
    pageCount,
    hasMore: row.hasMore === true && page < pageCount,
    durationSec: seconds(row.durationSec),
    segments,
  };
}

/** One run's ordered picks. */
export function redactHighlightsSelection(input: unknown): McpHighlightsSelectionView {
  const row = jsonObject(input) ?? {};
  const runId = typeof row.runId === "string" ? row.runId.trim() : "";
  const picks: McpHighlightsPickView[] = [];
  for (const item of arrayOf(row.picks)) {
    const pick = jsonObject(item);
    const startSec = seconds(pick?.startSec);
    const endSec = seconds(pick?.endSec);
    if (endSec <= startSec) continue;
    const sourceKey = sourceKeyOf(pick?.sourceKey);
    picks.push({ startSec, endSec, durationSec: Math.round((endSec - startSec) * 1000) / 1000, ...(sourceKey ? { sourceKey } : {}) });
    if (picks.length === HIGHLIGHTS_PICKS_MAX) break;
  }
  return { runId, updatedAt: wholeNumberOr(row.updatedAt, 0), picks };
}

/** The proposal artifact: both halves, rebuilt, with free text scrubbed and capped at the artifact's own bounds. */
export function redactHighlightsProposal(input: unknown): McpHighlightsProposalView {
  const row = jsonObject(input) ?? {};
  return {
    selection: redactSelectionProposal(row.selection),
    titling: redactTitlingProposal(row.titling),
  };
}

function redactSelectionProposal(input: unknown): McpHighlightsSelectionProposal | null {
  const row = jsonObject(input);
  if (!row) return null;
  const picks: McpHighlightsProposedPick[] = [];
  for (const item of arrayOf(row.picks)) {
    const pick = jsonObject(item);
    const startSec = seconds(pick?.startSec);
    const endSec = seconds(pick?.endSec);
    if (endSec <= startSec) continue;
    const sourceKey = sourceKeyOf(pick?.sourceKey);
    picks.push({
      startSec,
      endSec,
      durationSec: Math.round((endSec - startSec) * 1000) / 1000,
      reason: publicText(pick?.reason, 200),
      ...(sourceKey ? { sourceKey } : {}),
    });
    if (picks.length === HIGHLIGHTS_PICKS_MAX) break;
  }
  return {
    connectionLabel: publicText(row.connectionLabel, 80),
    model: publicText(row.model, 80),
    createdAt: wholeNumberOr(row.createdAt, 0),
    picks,
    agent: row.agent === true,
  };
}

function redactTitlingProposal(input: unknown): McpHighlightsTitlingProposal | null {
  const row = jsonObject(input);
  if (!row) return null;
  return {
    connectionLabel: publicText(row.connectionLabel, 80),
    model: publicText(row.model, 80),
    createdAt: wholeNumberOr(row.createdAt, 0),
    titles: stringList(row.titles, TITLE_LINE_MAX, MAX_TITLE_OPTIONS),
    reelThumbnailLines: stringList(row.reelThumbnailLines, TITLE_LINE_MAX, MAX_TITLE_OPTIONS),
    vodThumbnailLines: stringList(row.vodThumbnailLines, TITLE_LINE_MAX, MAX_TITLE_OPTIONS),
    agent: row.agent === true,
  };
}

/**
 * The agent's parked-run list. Each row is rebuilt: the run id, the
 * recording's file name, and the waiting steps with their times. A row with
 * no id or no waiting step is dropped, and nothing else from the desk's row
 * is kept, so no path can ride along.
 */
export function redactHighlightsPending(input: unknown): McpHighlightsPendingRun[] {
  const out: McpHighlightsPendingRun[] = [];
  for (const item of arrayOf(input)) {
    const row = jsonObject(item);
    const runId = typeof row?.runId === "string" ? row.runId.trim() : "";
    const awaiting = awaitingRows(row?.awaiting);
    const sourceName = fileName(row?.sourceName);
    if (!row || !runId || !awaiting) continue;
    out.push({ runId: publicText(runId, 80), sourceName, awaiting });
  }
  return out;
}

/** The review view: titles scrubbed, previews and outputs by file name, thumbnails by option, and the per-source VOD fields (#753 MS-8). */
export function redactHighlightsReview(input: unknown): McpHighlightsReviewRead {
  const row = jsonObject(input) ?? {};
  const runId = typeof row.runId === "string" ? row.runId.trim() : "";
  const outputs = jsonObject(row.outputs);
  const thumbnails = jsonObject(row.thumbnails);
  const awaiting = awaitingRows(row.awaitingAgent);
  const chosenVodThumbnails = optionsBySource(row.chosenVodThumbnails);
  const vodThumbnailFiles = filesBySource(row.vodThumbnailFiles);
  const vodThumbnails = thumbnailOutcomes(row.vodThumbnails);
  const targetDurationMinutes = typeof row.targetDurationMinutes === "number" && Number.isFinite(row.targetDurationMinutes)
    ? Math.max(0, Math.trunc(row.targetDurationMinutes))
    : null;
  return {
    runId,
    state: reviewStateOf(row.state),
    reelTitleLine: publicText(row.reelTitleLine, HIGHLIGHTS_TITLE_LINE_MAX),
    vodTitle: publicText(row.vodTitle, HIGHLIGHTS_TITLE_LINE_MAX),
    vodTitleLine: publicText(row.vodTitleLine, HIGHLIGHTS_TITLE_LINE_MAX),
    previews: arrayOf(row.previews).flatMap((item) => {
      const name = fileName(item);
      return name ? [name] : [];
    }).slice(0, HIGHLIGHTS_PREVIEWS_MAX),
    outputs: outputs && typeof outputs.reel === "string" ? { reel: fileName(outputs.reel) } : null,
    chosenThumbnail: optionOf(row.chosenThumbnail),
    thumbnails: {
      "option-a": fileName(thumbnails?.["option-a"]) || null,
      "option-b": fileName(thumbnails?.["option-b"]) || null,
    },
    chosenVodThumbnail: optionOf(row.chosenVodThumbnail),
    chosenVodThumbnails,
    vodThumbnailFiles,
    vodThumbnails,
    targetDurationMinutes,
    reviewError: optionalText(row.reviewError, HIGHLIGHTS_RUN_INDEX_REASON_MAX),
    renderError: optionalText(row.renderError, HIGHLIGHTS_RUN_INDEX_REASON_MAX),
    ...(awaiting ? { awaitingAgent: awaiting } : {}),
  };
}

function optionOf(value: unknown): "option-a" | "option-b" | null {
  return value === "option-a" || value === "option-b" ? value : null;
}

/** Each source's VOD pick, rebuilt; null when there are none. */
function optionsBySource(input: unknown): Record<string, "option-a" | "option-b"> | null {
  const row = jsonObject(input);
  if (!row) return null;
  const picks: Record<string, "option-a" | "option-b"> = {};
  for (const [key, value] of Object.entries(row)) {
    const sourceKey = canonicalSourceKey(key);
    const option = optionOf(value);
    if (sourceKey && option) picks[sourceKey] = option;
  }
  return Object.keys(picks).length > 0 ? picks : null;
}

/** Each source's two option file names, rebuilt; null when there are none. */
function filesBySource(input: unknown): Record<string, { "option-a": string | null; "option-b": string | null }> | null {
  const row = jsonObject(input);
  if (!row) return null;
  const files: Record<string, { "option-a": string | null; "option-b": string | null }> = {};
  for (const [key, value] of Object.entries(row)) {
    const sourceKey = canonicalSourceKey(key);
    const options = jsonObject(value);
    if (!sourceKey || !options) continue;
    files[sourceKey] = {
      "option-a": fileName(options["option-a"]) || null,
      "option-b": fileName(options["option-b"]) || null,
    };
  }
  return Object.keys(files).length > 0 ? files : null;
}

/** Each source's VOD thumbnail outcome, rebuilt; null when there are none. */
function thumbnailOutcomes(input: unknown): { sourceKey: string; outcome: "set" | "skipped-no-pick" | "skipped-not-identified" | "failed"; note?: string; videoId?: string }[] | null {
  const out: { sourceKey: string; outcome: "set" | "skipped-no-pick" | "skipped-not-identified" | "failed"; note?: string; videoId?: string }[] = [];
  for (const item of arrayOf(input)) {
    const row = jsonObject(item);
    const sourceKey = typeof row?.sourceKey === "string" ? row.sourceKey.trim() : "";
    const outcome = row?.outcome;
    if (!sourceKey) continue;
    if (outcome !== "set" && outcome !== "skipped-no-pick" && outcome !== "skipped-not-identified" && outcome !== "failed") continue;
    const note = optionalText(row?.note, 300);
    const videoId = optionalText(row?.videoId, 200);
    out.push({ sourceKey, outcome, ...(note ? { note } : {}), ...(videoId ? { videoId } : {}) });
  }
  return out.length > 0 ? out : null;
}

/** The pool read, rebuilt field by field. No path, file name, or media byte can ride along (#753 MS-8). */
export function redactHighlightsPool(input: unknown): McpHighlightsPoolRead {
  const row = jsonObject(input) ?? {};
  const entries: McpHighlightsPoolEntry[] = [];
  for (const item of arrayOf(row.entries)) {
    const state = jsonObject(item);
    const entry = jsonObject(state?.entry);
    const origin = jsonObject(entry?.origin);
    const source = jsonObject(origin?.source);
    const poolId = typeof entry?.poolId === "string" ? publicText(entry.poolId, 80) : "";
    if (!poolId) continue;
    const startSec = seconds(origin?.startSec);
    const endSec = seconds(origin?.endSec);
    if (endSec < startSec) continue;
    const reason = optionalText(origin?.reason, 300);
    const transcript = optionalText(origin?.transcript, SELECTION_EXCERPT_MAX);
    const stateReason = optionalText(state?.reason, 300);
    const collectionIds = arrayOf(entry?.collectionIds)
      .filter((value): value is string => typeof value === "string" && value.trim() !== "")
      .map((value) => publicText(value, 120));
    const tiles = arrayOf(entry?.tiles);
    entries.push({
      poolId,
      createdAt: wholeNumberOr(entry?.createdAt, 0),
      origin: {
        runId: publicText(origin?.runId, 80),        runLabel: fileName(origin?.runLabel),
        kind: source?.kind === "twitch-vod" ? "twitch-vod" : "file",
        startSec,
        endSec,
        durationSec: Math.round(Math.max(0, endSec - startSec) * 1000) / 1000,
        ...(reason ? { reason } : {}),
        ...(transcript ? { transcript } : {}),
        clipRefCount: arrayOf(origin?.clipRefs).length,
      },
      collectionIds,
      availability: poolAvailabilityOf(state?.availability),
      ...(stateReason ? { reason: stateReason } : {}),
      hasCopiedMedia: typeof entry?.mediaFile === "string" || tiles.length > 0,
      tileCount: tiles.length,
    });
  }
  const collections: McpHighlightsPoolCollection[] = [];
  for (const item of arrayOf(row.collections)) {
    const collection = jsonObject(item);
    const collectionId = typeof collection?.collectionId === "string" ? publicText(collection.collectionId, 80) : "";
    const name = optionalText(collection?.name, 120);
    if (!collectionId || !name) continue;
    collections.push({ collectionId, name, createdAt: wholeNumberOr(collection?.createdAt, 0) });
  }
  const runs: McpHighlightsPoolRun[] = [];
  for (const item of arrayOf(row.runs)) {
    const run = jsonObject(item);
    const runId = typeof run?.runId === "string" ? publicText(run.runId, 80) : "";
    if (!runId) continue;
    const sourceNames = arrayOf(run?.sourceNames)
      .map((value) => fileName(value))
      .filter((value) => value !== "");
    const reason = optionalText(run?.reason, 300);
    runs.push({
      runId,
      label: fileName(run?.label),
      sourceNames,
      createdAt: wholeNumberOr(run?.createdAt, 0),
      hasPoolEntries: run?.hasPoolEntries === true,
      availability: poolAvailabilityOf(run?.availability),
      ...(reason ? { reason } : {}),
    });
  }
  const sessions: McpHighlightsPoolSession[] = [];
  for (const item of arrayOf(row.sessions)) {
    const session = jsonObject(item);
    const sessionId = typeof session?.sessionId === "string" ? publicText(session.sessionId, 80) : "";
    if (!sessionId) continue;
    sessions.push({ sessionId, startedAtMs: wholeNumberOr(session?.startedAtMs, 0), startable: true });
  }
  return { entries, collections, runs, sessions };
}

/** One format's thumbnail style, path-free. */
export interface McpThumbnailFormatView {
  panel: {
    enabled: boolean;
    side: ThumbnailPanelStyle["side"];
    fill: { kind: "color"; color: string } | { kind: "image"; imageSet: boolean };
    divider: { enabled: boolean; color: string };
  };
  lines: { title: ThumbnailLineStyle; subtitle: ThumbnailLineStyle };
  logoCorner: ThumbnailFormatStyle["logoCorner"];
}

/**
 * One thumbnail style profile with every file location reduced to a flag.
 * The app's own sanitizer rebuilds the profile first, so a planted extra key
 * cannot survive at any depth.
 */
export interface McpThumbnailStyleProfileView {
  version: number;
  font: { kind: "bundled"; id: BundledThumbnailFontId } | { kind: "file"; fileSet: boolean };
  text: ThumbnailTextStyle;
  logo: {
    pathSet: boolean;
    alwaysShow: boolean;
    corner: ThumbnailLogoStyle["corner"];
    sizePercent: number;
    opacity: number;
    inset: number;
    anchor: ThumbnailLogoStyle["anchor"];
    offsetX: number;
    offsetY: number;
  };
  reel: McpThumbnailFormatView;
  vod: McpThumbnailFormatView;
}

/** Both saved profiles, path-free. Null means that format keeps the legacy recipe. */
export interface McpThumbnailStylesRead {
  reel: McpThumbnailStyleProfileView | null;
  vod: McpThumbnailStyleProfileView | null;
}

/** One profile, rebuilt through the app's sanitizer and with every path as a set/not-set flag. */
export function redactThumbnailStyleProfile(input: unknown): McpThumbnailStyleProfileView | null {
  if (input === null || input === undefined) return null;
  const profile = sanitizeThumbnailStyleProfile(input, defaultThumbnailStyleProfile());
  return {
    version: profile.version,
    font: profile.font.kind === "file" ? { kind: "file", fileSet: true } : { kind: "bundled", id: profile.font.id },
    text: { ...profile.text },
    logo: {
      pathSet: profile.logo.path !== null,
      alwaysShow: profile.logo.alwaysShow,
      corner: profile.logo.corner,
      sizePercent: profile.logo.sizePercent,
      opacity: profile.logo.opacity,
      inset: profile.logo.inset,
      anchor: profile.logo.anchor,
      offsetX: profile.logo.offsetX,
      offsetY: profile.logo.offsetY,
    },
    reel: redactThumbnailFormat(profile.reel),
    vod: redactThumbnailFormat(profile.vod),
  };
}

function redactThumbnailFormat(format: ThumbnailFormatStyle): McpThumbnailFormatView {
  return {
    panel: {
      enabled: format.panel.enabled,
      side: format.panel.side,
      fill: format.panel.fill.kind === "image"
        ? { kind: "image", imageSet: true }
        : { kind: "color", color: format.panel.fill.color },
      divider: { ...format.panel.divider },
    },
    lines: { title: { ...format.lines.title }, subtitle: { ...format.lines.subtitle } },
    logoCorner: format.logoCorner,
  };
}

/** Both saved thumbnail style profiles, rebuilt path-free. */
export function redactThumbnailStyles(input: unknown): McpThumbnailStylesRead {
  const row = jsonObject(input) ?? {};
  return {
    reel: redactThumbnailStyleProfile(row.reelThumbnailStyle),
    vod: redactThumbnailStyleProfile(row.vodThumbnailStyle),
  };
}

/** The Highlights settings, with the folder as a presence flag and the offer flags absent. Each brain crosses only as one of the three values. */
export function redactHighlightsSettings(input: unknown): McpHighlightsSettingsRead {
  const row = jsonObject(input) ?? {};
  const selection = jsonObject(row.selectionModel);
  const titling = jsonObject(row.titlingModel);
  return {
    sourceFolderSet: typeof row.sourceFolder === "string" && row.sourceFolder.trim() !== "",
    whisperModel: row.whisperModel === "base" ? "base" : "small",
    autoPrepare: row.autoPrepare === true,
    // Content, not a path or a secret: passed through in full, capped only as
    // a backstop. See the interface comment before changing this.
    aiPreferences: typeof row.aiPreferences === "string" ? row.aiPreferences.slice(0, HIGHLIGHTS_AI_PREFERENCES_MAX) : "",
    leadInSkipSec: wholeNumberOr(row.leadInSkipSec, 0),
    exportFolderSet: typeof row.exportFolder === "string" && row.exportFolder.trim() !== "",
    selectionModel: {
      connectionId: publicText(selection?.connectionId, 80),
      model: publicText(selection?.model, 80),
    },
    titlingModel: {
      connectionId: publicText(titling?.connectionId, 80),
      model: publicText(titling?.model, 80),
    },
    ...(brainOf(row.selectionBrain) ? { selectionBrain: brainOf(row.selectionBrain) } : {}),
    ...(brainOf(row.titlingBrain) ? { titlingBrain: brainOf(row.titlingBrain) } : {}),
  };
}

/** The audit's AI preferences row: the settings block's text, scrubbed and capped. */
export function redactHighlightsPreferences(input: unknown): McpHighlightsPreferencesAudit {
  const row = jsonObject(input) ?? {};
  return {
    aiPreferences: scrubPublicText(typeof row.aiPreferences === "string" ? row.aiPreferences : "", HIGHLIGHTS_AI_PREFERENCES_MAX),
  };
}

/** The two non-path Highlights fields a save changes, as the audit keeps them. */
export function redactHighlightsSettingsSlice(input: unknown): McpHighlightsSettingsAudit {
  const row = jsonObject(input) ?? {};
  return {
    leadInSkipSec: wholeNumberOr(row.leadInSkipSec, 0),
    autoPrepare: row.autoPrepare === true,
  };
}

/** One of the three brains, or undefined for anything else (including a value the desk did not supply). */
function brainOf(input: unknown): HighlightsBrain | undefined {
  return HIGHLIGHTS_BRAINS.find((brain) => brain === input);
}

/** The audit's run row, or null. */
export function highlightsRunAudit(input: unknown): McpHighlightsRunAudit | null {
  const row = runRow(input);
  return row ? { runId: row.runId, status: row.status, step: row.step } : null;
}

/** The audit's pool row (#809): the saved moments and collections a pool write changed. */
export function highlightsPoolAudit(pool: McpHighlightsPoolRead): McpHighlightsPoolAudit {
  return {
    entries: pool.entries.map((entry) => ({
      poolId: entry.poolId,
      runId: entry.origin.runId,
      runLabel: entry.origin.runLabel,
      startSec: entry.origin.startSec,
      endSec: entry.origin.endSec,
      collectionIds: [...entry.collectionIds],
    })),
    collections: pool.collections.map((collection) => ({ ...collection })),
  };
}

/** The audit's review row, or null. */
export function highlightsReviewAudit(input: unknown): McpHighlightsReviewAudit | null {
  const row = jsonObject(input);
  const runId = typeof row?.runId === "string" ? row.runId.trim() : "";
  if (!row || !runId) return null;
  return {
    runId,
    state: reviewStateOf(row.state),
    chosenThumbnail: row.chosenThumbnail === "option-a" || row.chosenThumbnail === "option-b" ? row.chosenThumbnail : null,
  };
}

/**
 * The plain folder name a bundle result may report, or null. The export
 * engine names a bundle with a lower-case `a-z0-9-` slug directly under the
 * saved destination; anything else (a path, a URL, a dot name, whitespace)
 * is not a bundle name and never crosses the MCP surface.
 */
export function highlightsBundleName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.trim();
  return /^[a-z0-9][a-z0-9-]*$/.test(name) ? name : null;
}

/** The audit's export row, or null. `bundleName` is null in the before row. */
export function highlightsExportAudit(input: unknown, bundleName: unknown): McpHighlightsExportAudit | null {
  const row = jsonObject(input);
  const runId = typeof row?.runId === "string" ? row.runId.trim() : "";
  if (!row || !runId) return null;
  return {
    runId,
    state: reviewStateOf(row.state),
    chosenThumbnail: row.chosenThumbnail === "option-a" || row.chosenThumbnail === "option-b" ? row.chosenThumbnail : null,
    bundleName: highlightsBundleName(bundleName),
  };
}

function optionalText(input: unknown, max: number): string | null {
  if (typeof input !== "string") return null;
  const value = scrubPublicText(text(input, max), max);
  return value ? value : null;
}

function stringList(input: unknown, max: number, cap: number): string[] {
  return arrayOf(input)
    .flatMap((item) => {
      const value = typeof item === "string" ? scrubPublicText(text(item, max), max) : "";
      return value ? [value] : [];
    })
    .slice(0, cap);
}

function platformOf(input: unknown): McpStatusPlatform {
  const row = jsonObject(input);
  const login = row?.login;
  return {
    enabled: row?.enabled === true,
    loggedIn: row?.loggedIn === true,
    login: typeof login === "string" && login ? scrubPublicText(login, 40) : null,
    live: row?.live === true,
  };
}

function layoutFile(input: unknown): Record<string, unknown> | null {
  const row = jsonObject(input);
  if (!row) return null;
  if (row.status === "missing" || row.status === "refused") return null;
  if (row.status === "ready") return jsonObject(row.file);
  return row;
}

function arrayOf(input: unknown): unknown[] {
  return Array.isArray(input) ? input : [];
}

/** One row for a flatMap, or nothing. */
function rowOrNull<T>(row: T | null): T[] {
  return row === null ? [] : [row];
}

function text(input: unknown, max: number): string {
  if (typeof input !== "string") return "";
  return [...input.replace(/[\u0000-\u001f\u007f]/g, "")].slice(0, max).join("");
}

function numberOf(input: unknown): number {
  const value = typeof input === "number" ? input : Number(input);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}
