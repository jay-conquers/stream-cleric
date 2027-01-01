/**
 * Which MCP calls exist, which ones a token may see, and which arguments are refused.
 * The dialog, the rate limit, and the audit ring all use this list.
 * Ask tools are listed only while the Ask grant is on. They are never confirmed.
 */

import { scrubPublicText } from "./event-frame";
import { sanitizeEventText } from "./stream-event";
import { jsonObject } from "./record";
import { redact } from "./redact";
import {
  ACTION_WEBHOOK_BODY_MAX,
  ACTION_WEBHOOK_METHODS,
  CHAT_PLATFORMS,
  PLATFORMS as ACTION_PLATFORMS,
  PROVIDERS as ACTION_PROVIDERS,
  STEP_CAP,
  unknownActionPlaceholder,
  type ActionProvider,
  type ActionWebhookMethod,
  type ChatPlatform,
} from "./actions-form";
import type { McpCategoryKey, McpGrants, McpOptOut, McpTokenRecord } from "./mcp";
import type { PlatformTarget, TimerMode, UserLevel } from "./bot-model";
import {
  ASK_TOOL_NAMES,
  GUARDED_TOOL_NAMES,
  HOOK_LEVELS,
  LIVE_TOOL_NAMES,
  LOCAL_TOOL_NAMES,
  MCP_CATEGORY_QUERY_MAX,
  READ_TOOL_NAMES,
  SETTINGS_BUCKETS,
  SETTINGS_FULL_KEYS,
  SETTINGS_PRESENCE_KEYS,
  SETTINGS_SETTABLE_KEYS,
  SPEECH_PATH_FIELDS,
  type SettingsSettableKey,
  type SpeechPathField,
} from "./mcp-tools";
import { TIMEOUT_LIMIT_SECONDS } from "./moderation";
import { readPinDuration } from "./twitch-pins";
import { RESOLUTION_TEXT_MAX, validResolutionText, type UnbanDecision } from "./unban-requests";
import { POLL_GRAPH_LABELS, POLL_GRAPH_STYLES, type PollGraphStyle } from "./poll-graph";
import { foldTitleLine } from "./highlights-review";
import { MAX_PROPOSED_PICKS, MAX_TITLE_OPTIONS, TITLE_LINE_MAX } from "./highlights-proposal";
import { HIGHLIGHTS_AI_PREFERENCES_MAX, HIGHLIGHTS_LEAD_IN_SKIP_MAX } from "./highlights";
import {
  POLL_DURATION_MAX_SEC,
  POLL_DURATION_MIN_SEC,
  POLL_MAX_OPTIONS,
  POLL_MIN_OPTIONS,
  POLL_OPTION_LIMIT,
  POLL_QUESTION_LIMIT,
  type PollDraft,
} from "./polls";
import type { PlatformStreamDraft, StreamEditRequest } from "./stream-edit";
import { STREAM_EVENT_KINDS, type StreamEventKind } from "./stream-event";
import { commandName } from "./values";
import { ALERT_KINDS, ALERT_KIND_LABELS, type AlertKind, type AlertPlatforms } from "./alerts";
import {
  ASK_MEMORY_CHARS,
  ASK_MEMORY_EXCHANGES,
  ASK_MEMORY_FACTS,
  ASK_PROMPT_MAX,
  ASK_QUESTION_CHARS_MAX,
  type AskPreset,
} from "./ask-ai";
import { normalizeCharacterVoiceId } from "./character-voice";
import { LENGTH_SCALE_MAX, LENGTH_SCALE_MIN, DEFAULT_TEMPLATES, TTS_TRIGGERS, type BuiltinTtsSettings } from "./tts-builtin";
import { parseBlockedWord, BLOCKED_WORDS_MAX, BLOCKED_WORD_MAX } from "./blocked-words";
import { overlayPortError } from "./overlay-address";
import { REDEEM_COOLDOWN_MAX, REDEEM_PROMPT_CLEAR_REFUSAL, REDEEM_PROMPT_MAX } from "./redeems";
import { APPEARANCES } from "./appearance";
import { NOTICE_KINDS } from "./feed-toggles";
import { DASHBOARD_PANELS } from "./dashboard";
import { PLATFORM_CATALOG } from "./platform/selection";
import { checkHookUrl, redactHookUrl, webhookUrlProblem } from "./hook-url";
import type { FilterWord } from "./bot-model";

export const MCP_CONFIRM_MS = 60_000;
/** Entries the audit ring keeps. The file loads every entry it has, up to this many. */
export const MCP_AUDIT_CAP = 1000;
/** Longest failure message one audit entry keeps. The list summary stays at 180. */
export const MCP_AUDIT_ERROR_MAX = 2000;
export const MCP_RATE_WINDOW_MS = 60_000;
export const MCP_CHAT_SUMMARY = 80;
/**
 * Longest line tts_speak accepts. The injection path's external client cuts a
 * manual line at 500 characters, and chat_send uses the same cap; the
 * built-in engine still applies its own maxChars setting on top.
 */
export const MCP_SPEECH_TEXT_MAX = 500;
/** Longest saved voice or persona name tts_speak accepts. */
export const MCP_VOICE_NAME_MAX = 80;
/**
 * Longest channel reward title redeem_create and redeem_update accept. It is
 * Twitch's own limit and the Redeems page's create and edit form cap
 * (`maxLength={45}`), one number the planner and the Helix client share.
 */
export const MCP_REDEEM_TITLE_MAX = 45;
/** The Helix client's own cost bound (`buildRewardBody`): a whole number from 1 to 10,000,000. */
export const MCP_REDEEM_COST_MAX = 10_000_000;
/**
 * Longest review title or thumbnail line a highlights live tool accepts. The
 * app's review inputs carry no maxLength; the titling artifact keeps its lines
 * at 120, so the tool uses a line bound two steps above it and the review read
 * shows the saved result.
 */
export const MCP_HIGHLIGHTS_TITLE_LINE_MAX = 200;
/** A candidate id: the same 16 hex characters the media reference uses, derived per run. */
export const MCP_HIGHLIGHTS_CANDIDATE_ID = /^[a-f0-9]{16}$/;
/** A recording's source id: the same 16 hex shape, derived from its path. */
const MCP_HIGHLIGHTS_SOURCE_ID = /^[a-f0-9]{16}$/;
/**
 * The bounds of the proposal artifact itself, which an agent's submission
 * is held to (#539): the most picks one proposal holds, the longest title or
 * thumbnail line it keeps, and the most lines it keeps in each list. They
 * are the engine's own numbers, so the planner and the shared validator
 * cannot drift apart.
 */
export const MCP_HIGHLIGHTS_PROPOSAL_PICKS_MAX = MAX_PROPOSED_PICKS;
export const MCP_HIGHLIGHTS_COLLECTIONS_MAX = 100;
export const MCP_HIGHLIGHTS_PROPOSAL_LINE_MAX = TITLE_LINE_MAX;
export const MCP_HIGHLIGHTS_PROPOSAL_LINES_MAX = MAX_TITLE_OPTIONS;

export const MCP_RATE_LIMITS = {
  read: 60,
  local: 20,
  live: 8,
  guarded: 4,
} as const;

export type McpToolClass = "read" | "local" | "live" | "guarded";
export type McpRateBucket = keyof typeof MCP_RATE_LIMITS;
/** A guarded category: one key of the shared category list in src/shared/mcp.ts. */
export type McpCategory = McpCategoryKey;

export const MCP_REFUSED_TOOL_NAMES = [
  "logout",
  "oauth_start",
  "token_import",
  "import_tokens",
  "google_client_save",
  "read_token_file",
  "write_token_file",
  "read_settings_secrets",
  "SetCurrentProgramScene",
  "obs_set_scene",
  "widget_install",
  "package_install",
  "bot_export",
  "bot_import",
  "streamelements_import",
] as const;

const REFUSED_NAMES = new Set<string>(MCP_REFUSED_TOOL_NAMES.map((name) => name.toLowerCase()));

const GUARDED_CATEGORY: Record<(typeof GUARDED_TOOL_NAMES)[number], McpCategory> = {
  moderate_delete: "moderation",
  moderate_timeout: "moderation",
  moderate_ban: "moderation",
  moderate_unban: "moderation",
  unban_request_resolve: "moderation",
  shield_set: "moderation",
  stream_update: "channel",
  chat_send_self: "channel",
  redeem_create: "channel",
  redeem_update: "channel",
  redeem_delete: "deletes",
  command_delete: "deletes",
  timer_delete: "deletes",
  actions_delete: "deletes",
  actions_save: "botconfig",
  command_save: "botconfig",
  command_set_enabled: "botconfig",
  timer_save: "botconfig",
  timer_set_enabled: "botconfig",
  hook_save: "botconfig",
  sound_timers_save: "botconfig",
  bot_start: "botconfig",
  bot_stop: "botconfig",
  bot_restart: "botconfig",
  sound_timers_delete: "deletes",
  event_alerts_save: "overlays",
  volumes_set: "settings",
  hook_delete: "deletes",
  polls_graph_style: "settings",
  layouts_scene_map_set: "overlays",
  layouts_create: "overlays",
  layouts_duplicate: "overlays",
  layouts_rename: "overlays",
  layouts_delete: "deletes",
  speech_settings_set: "speech",
  ask_profiles_save: "speech",
  ask_profiles_delete: "deletes",
  highlights_run_discard: "deletes",
  highlights_pool_remove: "deletes",
  ask_memory_clear: "speech",
  highlights_selection_save: "highlights",
  highlights_preferences_save: "highlights",
  highlights_settings_save: "highlights",
  highlights_propose_selection: "highlights",
  highlights_titles_draft: "highlights",
  highlights_review_approve: "highlights",
  highlights_review_reject: "highlights",
  highlights_thumbnail_choose: "highlights",
  highlights_proposal_submit: "highlights",
  highlights_proposal_revise: "highlights",
  highlights_export: "highlights",
  highlights_publish: "highlights",
  thumbnail_style_save: "highlights",
  settings_set: "settings",
  blocked_terms_set: "safety",
  audit_export: "safety",
};

/**
 * The reads that need a category grant. A read shows what people typed or
 * wrote, so the moderation queue is not handed to a token with no moderation
 * grant, and one profile's stored Ask memory needs the speech grant. Every
 * other read is available to any token, as the class rule says.
 */
const READ_CATEGORY: Partial<Record<(typeof READ_TOOL_NAMES)[number], McpCategory>> = {
  unban_requests_list: "moderation",
  ask_memory_read: "speech",
  // #618 (Jay's ruling): reading the audit is a safety-category power, the
  // same gate blocked_terms_set already sits behind.
  audit_recent: "safety",
  // #975: a thumbnail style profile is personal design state, so its read
  // travels with the same Highlights grant as its write.
  thumbnail_style_read: "highlights",
};

/**
 * The live tools that need a category grant. One silent Ask test runs the
 * profile's whole answer pipeline, the memory store included, so it sits
 * behind the grant that guards the memory read (Jay's ruling on #626: one gate
 * for the memory store). The tool keeps its live class, bucket, and
 * confirmation; only who may call it changes. Every other live tool is
 * available to any token, as the class rule says.
 */
const LIVE_CATEGORY: Partial<Record<(typeof LIVE_TOOL_NAMES)[number], McpCategory>> = {
  ask_test: "speech",
};

const PLATFORMS = ["twitch", "youtube", "kick"] as const;
type PlatformName = (typeof PLATFORMS)[number];

export type McpActionChatPlatform = ChatPlatform;
export type McpActionPlatform = (typeof ACTION_PLATFORMS)[number];
export type McpActionProvider = ActionProvider;

/**
 * One action step as actions_save accepts it. The planner has already checked
 * every field and assigned the step id; the server turns this into the editor
 * shape the desk's own save entry takes. A feature step never reaches this
 * type: the runner has no closed set of feature names, so this batch refuses
 * it (see the run report).
 */
export type McpActionStep =
  | { id: string; type: "chat"; text: string; platforms: McpActionChatPlatform[] }
  | { id: string; type: "sound"; path: string; volume: number | null }
  | { id: string; type: "alert"; title: string; durationMs: number; path: string; volume: number | null }
  | { id: string; type: "webhook"; url: string; method: ActionWebhookMethod; body: string }
  | { id: string; type: "tts"; text: string };

/**
 * One actions_save call. Only the fields the caller provided are present, so
 * the server can apply exactly those to an existing rule. `id` present means
 * edit; absent means create (the server derives the id from the name).
 */
export interface McpActionSaveCall {
  tool: "actions_save";
  id?: string;
  name?: string;
  kinds?: StreamEventKind[];
  platforms?: McpActionPlatform[];
  providers?: McpActionProvider[];
  command?: string;
  rewardTitle?: string;
  minMinor?: number | null;
  currency?: string;
  cooldownMs?: number;
  userCooldownMs?: number;
  allowTest?: boolean;
  enabled?: boolean;
  steps?: McpActionStep[];
}

/**
 * One scene binding for layouts_scene_map_set: the scene by name and the saved
 * layout it shows. The server resolves the name to the uuid the app already
 * holds, so no uuid is ever part of a call.
 */
export interface McpSceneMapInput {
  sceneName: string;
  layoutId: string;
}

/**
 * One span an agent proposes for a selection (#938), in the same shape a model
 * reply's span has. The agent reads the transcript through
 * `highlights_transcript_read` and submits these. Length is a prompt-level
 * guide only: the planner never refuses a span for being outside 30–90s.
 */
export interface McpSelectionSpan {
  startSec: number;
  endSec: number;
  reason: string;
}

export type McpCall =
  | { tool: "sound_timer_test"; id: string }  | { tool: "tts_skip" }
  | { tool: "tts_pause" }
  | { tool: "tts_resume" }
  | { tool: "alert_skip" }
  | { tool: "alert_clear" }
  | { tool: "highlights_marker" }
  | { tool: "actions_panic" }
  | { tool: "bot_start" }
  | { tool: "bot_stop" }
  | { tool: "bot_restart" }
  | { tool: "audit_export" }
  | { tool: "chat_send"; text: string; platforms: PlatformName[] }
  | { tool: "chat_send_self"; text: string; platforms: PlatformName[] }
  | { tool: "chat_pin"; messageId: string; durationSeconds: number | null }
  | { tool: "chat_unpin"; messageId: string }
  | { tool: "tts_speak"; text: string; name?: string }
  | { tool: "layout_show"; layoutId: string }
  | { tool: "redeem_test"; rewardId: string }
  | { tool: "redeem_set_enabled"; id: string; enabled: boolean }
  | { tool: "action_trigger"; ruleId: string }
  | { tool: "actions_set_enabled"; enabled: boolean }
  | { tool: "moderate_delete"; messageId: string }
  | { tool: "moderate_timeout"; messageId: string; seconds: number }
  | { tool: "moderate_ban"; messageId: string }
  | { tool: "moderate_unban"; messageId: string }
  | { tool: "unban_request_resolve"; requestId: string; decision: UnbanDecision; resolutionText?: string }
  | { tool: "shield_set"; active: boolean }
  | { tool: "stream_update"; request: StreamEditRequest }
  | { tool: "redeem_create"; title: string; cost: number; prompt?: string; cooldownSec?: number }
  | { tool: "redeem_update"; id: string; title?: string; cost?: number; enabled?: boolean; prompt?: string; cooldownSec?: number }
  | { tool: "redeem_delete"; rewardId: string }
  | { tool: "command_delete"; id: string }
  | { tool: "timer_delete"; id: string }
  | { tool: "actions_delete"; id: string }
  | McpActionSaveCall
  | McpCommandSaveCall
  | McpTimerSaveCall
  | McpSoundTimerSaveCall
  | { tool: "sound_timers_delete"; id: string }
  | McpEventAlertsSaveCall
  | { tool: "event_alerts_test"; id: string }
  | McpVolumesSetCall
  | { tool: "shoutout_clips_test"; login: string }
  | { tool: "command_set_enabled"; name: string; enabled: boolean }
  | { tool: "timer_set_enabled"; name: string; enabled: boolean }
  | McpHookSaveCall
  | { tool: "hook_test"; id: string }
  | { tool: "hook_delete"; id: string }
  | { tool: "bot_command_invoke"; platform: PlatformName; command: string; args?: string }
  | { tool: "polls_start"; draft: PollDraft }
  | { tool: "polls_end" }
  | { tool: "polls_cancel" }
  | { tool: "polls_rerun"; id: string }
  | { tool: "polls_announce"; on: boolean }
  | { tool: "polls_graph_show"; on: boolean }
  | { tool: "polls_graph_style"; style: PollGraphStyle }
  | { tool: "layouts_scene_map_set"; map: McpSceneMapInput[]; defaultLayoutId?: string }
  | { tool: "layouts_create"; sourceLayoutId: string; name: string }
  | { tool: "layouts_duplicate"; layoutId: string }
  | { tool: "layouts_rename"; layoutId: string; name: string }
  | { tool: "layouts_delete"; layoutId: string }
  | { tool: "widget_button"; widgetId: string; fieldId: string }
  | { tool: "overlay_goal_reset"; widgetId: string }
  | { tool: "overlay_timer_set"; widgetId: string; command: "start" | "pause" | "reset" }
  | McpSpeechSettingsSetCall
  | McpAskProfilesSaveCall
  | { tool: "ask_profiles_delete"; id: string }
  | { tool: "ask_memory_clear"; id: string }
  | McpSettingsSetCall
  | McpBlockedTermsSetCall
  | McpAskTestCall
  | { tool: "highlights_run_start"; sourceId: string }
  | { tool: "highlights_run_start"; sessionId: string }
  | { tool: "highlights_run_start"; sources: string[]; confirmDuplicateVod?: boolean }
  | { tool: "highlights_run_cancel"; runId: string }
  | { tool: "highlights_run_retry"; runId: string }
  | { tool: "highlights_run_discard"; runId: string }
  | { tool: "highlights_review_start"; runId: string; reelTitleLine?: string; vodTitleLine?: string }
  | { tool: "highlights_review_render"; runId: string }
  | { tool: "highlights_review_approve"; runId: string }
  | { tool: "highlights_review_reject"; runId: string }
  | { tool: "highlights_thumbnail_generate"; runId: string; reelTitleLine: string; vodTitleLine: string }
  | { tool: "highlights_thumbnail_choose"; runId: string; option: "option-a" | "option-b"; target: "reel" }
  | { tool: "highlights_thumbnail_choose"; runId: string; option: "option-a" | "option-b"; target: "vod"; sourceKey?: string }
  | { tool: "highlights_selection_save"; runId: string; candidateIds: string[] }
  | { tool: "highlights_pool_save"; runId: string; collectionIds: string[] }
  | { tool: "highlights_pool_remove"; poolId: string }
  | { tool: "highlights_pool_remove"; collectionId: string }
  | { tool: "highlights_compilation_start"; entryIds: string[] }
  | { tool: "highlights_preferences_save"; aiPreferences: string }
  | McpHighlightsSettingsSaveCall
  | { tool: "highlights_propose_selection"; runId: string }
  | { tool: "highlights_titles_draft"; runId: string }
  | { tool: "highlights_export"; runId: string }
  | { tool: "highlights_publish"; runId: string }
  | McpThumbnailStyleSaveCall
  | { tool: "highlights_proposal_submit"; runId: string; step: "selection"; candidateIds: string[] }
  | { tool: "highlights_proposal_submit"; runId: string; step: "selection"; spans: McpSelectionSpan[] }
  | { tool: "highlights_proposal_submit"; runId: string; step: "titling"; titles: string[]; reelThumbnailLines: string[]; vodThumbnailLines: string[] }
  | { tool: "highlights_proposal_revise"; runId: string; step: "selection"; candidateIds: string[] }
  | { tool: "highlights_proposal_revise"; runId: string; step: "selection"; spans: McpSelectionSpan[] }
  | { tool: "highlights_proposal_revise"; runId: string; step: "titling"; titles: string[]; reelThumbnailLines: string[]; vodThumbnailLines: string[] };

/**
 * One command_save call. Only the fields the caller provided are present, so
 * the server applies exactly those to an existing command. `name` is the key
 * and is always present. The server decides create versus edit from the saved
 * list, because the read surface and the service both key commands by name.
 */
export interface McpCommandSaveCall {
  tool: "command_save";
  name: string;
  response?: string;
  enabled?: boolean;
  cooldownSec?: number;
  userCooldownSec?: number;
  level?: UserLevel;
  aliases?: string[];
  keywords?: string[];
  /** When true this command is a counter, not a text command. An edit that omits it keeps the saved flag. */
  counter?: boolean;
  platforms?: PlatformTarget;
}

/**
 * One saved chat hook to create or edit. The same partial-merge discipline as
 * command_save: an edit starts from the saved row and changes only the fields
 * provided. A create needs a name, a trigger, and an address. The address is
 * the only URL this tool carries; a signing secret is not a field at all, so
 * this surface never writes a presence-only secret.
 */
export interface McpHookSaveCall {
  tool: "hook_save";
  id?: string;
  name?: string;
  trigger?: string;
  url?: string;
  enabled?: boolean;
  keywords?: string[];
  timeoutMs?: number;
  cooldownSec?: number;
  userCooldownSec?: number;
  level?: UserLevel;
  reply?: "none" | "chat";
  allowBroadcaster?: boolean;
  platforms?: PlatformTarget;
}

/**
 * One timer_save call, with the same partial-merge discipline. The chat
 * engine's schedule fields (messageIndex, message, linesSince, lastFiredAt,
 * and the offline counters) are never part of a call: the server starts from
 * the saved row, as the bot's own save entry expects.
 */
export interface McpTimerSaveCall {
  tool: "timer_save";
  name: string;
  messages?: string[];
  enabled?: boolean;
  mode?: TimerMode;
  intervalSec?: number;
  offlineIntervalSec?: number;
  minChatLines?: number;
  offlineMinChatLines?: number;
  platforms?: PlatformTarget;
}

/**
 * One sound timer to create or edit. Only the fields the caller provided are
 * present, so an edit applies exactly those to the saved timer. `fileIds` are
 * media ids the server resolves against the reuse universe before the dialog
 * and again at dispatch; a path never appears in a call.
 */
export interface McpSoundTimerSaveCall {
  tool: "sound_timers_save";
  id?: string;
  name?: string;
  enabled?: boolean;
  fileIds?: string[];
  delayMinutes?: number;
  minMinutes?: number;
  maxMinutes?: number;
}

/**
 * One event alert edit. The id is the alert kind, the fixed per-kind address
 * the app owns; this tool changes an existing definition and never creates or
 * deletes one. Media arrives as `visualId`/`soundId` media ids, or null to
 * clear a saved file.
 */
export interface McpEventAlertsSaveCall {
  tool: "event_alerts_save";
  id: string;
  enabled?: boolean;
  visualId?: string | null;
  soundId?: string | null;
  template?: string;
  durationMs?: number;
  volume?: number;
  fade?: boolean;
  minAmount?: number | null;
  speak?: boolean;
  speakTemplate?: string;
  chat?: boolean;
  chatTemplate?: string;
  platforms?: Partial<AlertPlatforms>;
  giftWindowSec?: number;
  raidDelaySec?: number;
}

/** The two master volumes, as whole percentages. At least one field is required. */
export interface McpVolumesSetCall {
  tool: "volumes_set";
  alertVolume?: number;
  shoutoutVolume?: number;
}

/**
 * One speech settings edit. `settings` holds only the fields the caller
 * provided, each already validated against the app's own bounds and sets; a
 * key here is a `BuiltinTtsSettings` key. The four path fields are never part
 * of it: they are refused by name, not blanked.
 */
export interface McpSpeechSettingsSetCall {
  tool: "speech_settings_set";
  settings: Record<string, unknown>;
}

/** One character patch on an Ask profile. Only the fields provided are applied. */
export interface McpAskPersonaPatch {
  id?: string;
  name?: string;
  prompt?: string;
  aliases?: string[];
  voice?: string;
  characterVoice?: string;
  characterPitch?: number | null;
  characterLengthScale?: number | null;
  model?: string;
  temperature?: number | null;
  answerWords?: number | null;
  varietyCount?: number | null;
  jokeChance?: number;
  jokeHint?: string;
  cranky?: boolean;
  walkbackStyles?: string[];
  variables?: { key: string; weight: number; hint: string }[];
  avoidPhrases?: string[] | null;
  cannedLines?: string[] | null;
  blockedAnswer?: string | null;
}

/** One profile's memory settings, as whole numbers inside the app's own caps. */
export interface McpAskMemorySettings {
  enabled?: boolean;
  exchanges?: number;
  facts?: number;
  chars?: number;
}

/**
 * One Ask profile to create or edit. `id` present means edit and absent means
 * create, the distinction the server validates against the saved profiles
 * before the dialog. There is no key field: a key is never an argument.
 */
export interface McpAskProfilesSaveCall {
  tool: "ask_profiles_save";
  id?: string;
  command?: string;
  preset?: AskPreset;
  model?: string;
  baseUrl?: string;
  webhookUrl?: string;
  memory?: McpAskMemorySettings;
  personas?: McpAskPersonaPatch[];
}

/**
 * A category search as category_search accepts it. It is a read, so it is not
 * part of McpCall (the calls that change state) and is never confirmed.
 */
export interface McpCategorySearchCall {
  tool: "category_search";
  query: string;
  platform: "twitch" | "kick";
}

/**
 * One profile's stored memory, as ask_memory_read takes it. A read, so it is
 * not part of McpCall and is never confirmed.
 */
export interface McpAskMemoryReadCall {
  tool: "ask_memory_read";
  id: string;
}

/**
 * One silent Ask test: the saved profile, one question, and optionally one of
 * its characters. It is a live call, so it is confirmed, and it returns the
 * answer text. Nothing is spoken and nothing is posted. It runs the profile's
 * memory store, so it needs the speech grant (see LIVE_CATEGORY).
 */
export interface McpAskTestCall {
  tool: "ask_test";
  id: string;
  question: string;
  personaId?: string;
}

/**
 * One settings slice write. The planner checks the slice name and the value's
 * shape; the desk then hands the patch to the app's own settings entry, so
 * validation and normalization stay the renderer's own. `updateCheck` rides
 * the updater's `setAutoCheck`, the entry `app:update-auto` reaches.
 */
export interface McpSettingsSetCall {
  tool: "settings_set";
  slice: SettingsSettableKey;
  value: unknown;
}

/**
 * The two non-path Highlights settings `highlights_settings_save` writes: the
 * lead-in skip in whole seconds and the auto-prepare toggle. Folder paths are
 * not fields at all; the source and export folders stay set in the app.
 */
export interface McpHighlightsSettingsSaveCall {
  tool: "highlights_settings_save";
  leadInSkipSec?: number;
  autoPrepare?: boolean;
}

/**
 * One thumbnail style profile to save or clear (#975). The profile is a
 * partial patch: the server merges it over the saved profile and runs the
 * app's own sanitizer. No `path` key is accepted at any depth, so a custom
 * font file, the logo image, and a panel image stay set in the app. A null
 * profile clears that format's profile.
 */
export interface McpThumbnailStyleSaveCall {
  tool: "thumbnail_style_save";
  target: "reel" | "vod";
  profile: Record<string, unknown> | null;
}

/**
 * A whole-list replace of the shared blocked-word list. `words` are already
 * parsed and bounded by the planner; the three switches are optional and an
 * omitted one keeps its saved value, the store's own input contract.
 */
export interface McpBlockedTermsSetCall {
  tool: "blocked_terms_set";
  words: FilterWord[];
  bot?: boolean;
  speech?: boolean;
  ask?: boolean;
}

/**
 * The memory read takes exactly one profile id. A missing or malformed id is a
 * real refusal or a plain "choose a profile", never a read of every profile.
 */
export function planAskMemoryRead(args: unknown): { ok: true; call: McpAskMemoryReadCall } | { ok: false; refused: boolean; message: string } {
  const row = asArgs(args);
  if (row === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!row) return { ok: false, refused: false, message: "Choose an Ask profile first." };
  const extra = Object.keys(row).filter((key) => key !== "id");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const id = safeId(row.id);
  if (id === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!id) return { ok: false, refused: false, message: "Choose an Ask profile first." };
  return { ok: true, call: { tool: "ask_memory_read", id } };
}

/**
 * One silent Ask test. Strict keys: `id`, `question`, and an optional
 * `personaId`. The question is scrubbed and capped at the Ask question bound,
 * the same discipline the Ask surfaces apply to public text; a URL or a path
 * is removed rather than passed to the model. An id or persona id that is not
 * a clean id shape is refused. Whether the profile and persona are saved is
 * the server's check, not the planner's.
 */
export function planAskTest(args: unknown): { ok: true; call: McpAskTestCall } | { ok: false; refused: boolean; message: string } {
  const row = asArgs(args);
  if (row === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!row) return { ok: false, refused: false, message: "That call is incomplete." };
  const extra = Object.keys(row).filter((key) => key !== "id" && key !== "question" && key !== "personaId");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const id = safeId(row.id);
  if (id === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!id) return { ok: false, refused: false, message: "Choose an Ask profile first." };
  if (typeof row.question !== "string") return { ok: false, refused: false, message: "Type a question first." };
  const question = scrubPublicText(row.question, ASK_QUESTION_CHARS_MAX);
  if (!question) return { ok: false, refused: false, message: "Type a question first." };
  let personaId: string | undefined;
  if (row.personaId !== undefined) {
    if (typeof row.personaId !== "string") return { ok: false, refused: false, message: "Choose an Ask character first." };
    if (row.personaId.trim()) {
      const persona = safeId(row.personaId);
      if (persona === "refused") return { ok: false, refused: true, message: "That call is refused." };
      if (!persona) return { ok: false, refused: false, message: "Choose an Ask character first." };
      personaId = persona;
    }
  }
  return { ok: true, call: { tool: "ask_test", id, question, ...(personaId === undefined ? {} : { personaId }) } };
}

/**
 * One settings slice write. Strict keys `slice` and `value`. A slice not in
 * the settable list refuses: the two credential/connection fields with a
 * plain "set it on the Settings page" sentence, the excluded keys as not part
 * of this surface, and an unknown name as a refused call. The value's shape
 * is checked here; the named slice's semantics stay the app's own.
 */
function planSettingsSet(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "slice" && key !== "value");
  if (extra.length > 0) return refusedAction();
  if (typeof row.slice !== "string" || !row.slice.trim()) return incompleteAction("Choose a setting to change.");
  if (!Object.prototype.hasOwnProperty.call(row, "value")) return incompleteAction("Choose the new value.");
  const slice = row.slice.trim();
  const refusal = settingsWriteRefusal(slice);
  if (refusal) return refusal;
  const value = settingsSliceInput(slice as SettingsSettableKey, row.value);
  if (!value.ok) return value;
  return { ok: true, call: { tool: "settings_set", slice: slice as SettingsSettableKey, value: value.value } };
}

/** Why a slice cannot be written, or null when it is settable. */
function settingsWriteRefusal(slice: string): ActionPlan | null {
  if ((SETTINGS_SETTABLE_KEYS as readonly string[]).includes(slice)) return null;
  if ((SETTINGS_PRESENCE_KEYS as readonly string[]).includes(slice)) {
    return incompleteAction("The Twitch client ID and the Kick relay address are set on the Settings page, not by this tool.");
  }
  if (slice === "highlights") {
    return incompleteAction("Highlight settings are changed with the highlight tools, not this one.");
  }
  if ((SETTINGS_FULL_KEYS as readonly string[]).includes(slice) || (SETTINGS_BUCKETS as Record<string, string>)[slice] === "excluded") {
    return incompleteAction("That setting is not part of this tool's settings surface.");
  }
  return refusedAction();
}

/** One slice's new value, shape-checked. Unknown nested keys refuse. */
function settingsSliceInput(
  slice: SettingsSettableKey,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; refused: boolean; message: string } {
  switch (slice) {
    case "twitchChannel":
    case "youtubeChannelId": {
      if (typeof value !== "string" || value.length > 200) return incompleteAction("Enter the new value as text.");
      return { ok: true, value };
    }
    case "overlayPort": {
      if (typeof value !== "number" || !Number.isInteger(value)) return incompleteAction(overlayPortError(Number.NaN) ?? "Enter the overlay port as a whole number.");
      const problem = overlayPortError(value);
      return problem ? incompleteAction(problem) : { ok: true, value };
    }
    case "alwaysOnTop":
    case "updateCheck":
      return typeof value === "boolean" ? { ok: true, value } : refusedAction();
    case "appearance":
      return typeof value === "string" && (APPEARANCES as readonly string[]).includes(value)
        ? { ok: true, value }
        : incompleteAction("Choose the appearance: dark, light, or system.");
    case "feed":
      return settingsFeedInput(value);
    case "sendTargets":
      return settingsSendTargetsInput(value);
    case "chatAlert":
      return settingsChatAlertInput(value);
    case "platforms":
      return settingsPlatformsInput(value);
    case "optionalCounts":
      return settingsOptionalCountsInput(value);
    case "dashboardLayout":
      return settingsDashboardLayoutInput(value);
  }
}

/** The feed's own keys. An unknown key refuses instead of being dropped. */
function settingsFeedInput(value: unknown): { ok: true; value: unknown } | { ok: false; refused: boolean; message: string } {
  const row = jsonObject(value);
  if (!row) return refusedAction();
  const extra = Object.keys(row).filter((key) => key !== "emotes" && key !== "notices" && key !== "modLog");
  if (extra.length > 0) return refusedAction();
  const out: Record<string, unknown> = {};
  if (row.emotes !== undefined) {
    const emotes = jsonObject(row.emotes);
    if (!emotes) return refusedAction();
    const emoteExtra = Object.keys(emotes).filter((key) => key !== "bttv" && key !== "ffz" && key !== "seventv");
    if (emoteExtra.length > 0) return refusedAction();
    if (Object.values(emotes).some((item) => typeof item !== "boolean")) return refusedAction();
    out.emotes = { ...emotes };
  }
  if (row.notices !== undefined) {
    const notices = jsonObject(row.notices);
    if (!notices) return refusedAction();
    const noticeExtra = Object.keys(notices).filter((key) => !(NOTICE_KINDS as readonly string[]).includes(key));
    if (noticeExtra.length > 0) return refusedAction();
    if (Object.values(notices).some((item) => typeof item !== "boolean")) return refusedAction();
    out.notices = { ...notices };
  }
  if (row.modLog !== undefined) {
    if (typeof row.modLog !== "boolean") return refusedAction();
    out.modLog = row.modLog;
  }
  return Object.keys(out).length > 0 ? { ok: true, value: out } : incompleteAction("Choose at least one feed setting to change.");
}

function settingsSendTargetsInput(value: unknown): { ok: true; value: unknown } | { ok: false; refused: boolean; message: string } {
  const row = jsonObject(value);
  if (!row) return refusedAction();
  const extra = Object.keys(row).filter((key) => key !== "twitch" && key !== "youtube" && key !== "kick");
  if (extra.length > 0 || Object.values(row).some((item) => typeof item !== "boolean")) return refusedAction();
  return Object.keys(row).length > 0 ? { ok: true, value: { ...row } } : incompleteAction("Choose at least one send target to change.");
}

function settingsChatAlertInput(value: unknown): { ok: true; value: unknown } | { ok: false; refused: boolean; message: string } {
  const row = jsonObject(value);
  if (!row) return refusedAction();
  const allowed = ["enabled", "volume", "cooldownMs", "notices", "outputDeviceId"];
  const extra = Object.keys(row).filter((key) => !allowed.includes(key));
  if (extra.length > 0) {
    if (extra.includes("soundPath")) return incompleteAction("The chime file is a local path, and this assistant never sets one. Choose it on the Settings page.");
    return refusedAction();
  }
  if (Object.keys(row).length === 0) return incompleteAction("Choose at least one chime setting to change.");
  for (const key of ["enabled", "notices"] as const) {
    if (row[key] !== undefined && typeof row[key] !== "boolean") return refusedAction();
  }
  if (row.volume !== undefined) {
    if (typeof row.volume !== "number" || !Number.isFinite(row.volume) || row.volume < 0 || row.volume > 1) {
      return incompleteAction("Enter the chime volume from 0 to 1.");
    }
  }
  if (row.cooldownMs !== undefined) {
    if (typeof row.cooldownMs !== "number" || !Number.isFinite(row.cooldownMs) || row.cooldownMs < 0 || row.cooldownMs > 60_000) {
      return incompleteAction("Enter the chime cooldown from 0 to 60000 milliseconds.");
    }
  }
  if (row.outputDeviceId !== undefined && typeof row.outputDeviceId !== "string") return refusedAction();
  return { ok: true, value: { ...row } };
}

function settingsPlatformsInput(value: unknown): { ok: true; value: unknown } | { ok: false; refused: boolean; message: string } {
  const row = jsonObject(value);
  if (!row) return refusedAction();
  const extra = Object.keys(row).filter((key) => key !== "confirmed" && key !== "enabled" && key !== "kickAcknowledged");
  if (extra.length > 0) return refusedAction();
  if (row.confirmed !== undefined && typeof row.confirmed !== "boolean") return refusedAction();
  if (row.kickAcknowledged !== undefined && typeof row.kickAcknowledged !== "boolean") return refusedAction();
  // The app's own patch reads a platforms object without `enabled` as the
  // default list, which would silently turn platforms off. This slice always
  // names the enabled list, so a partial object cannot reset it by accident.
  if (!Array.isArray(row.enabled)) return incompleteAction("Choose the enabled platforms.");
  const known = new Set(PLATFORM_CATALOG.map((entry) => entry.id));
  const enabled: string[] = [];
  for (const id of row.enabled) {
    if (typeof id !== "string" || !known.has(id)) return refusedAction();
    if (!enabled.includes(id)) enabled.push(id);
  }
  if (enabled.length === 0) return incompleteAction("Choose at least one platform.");
  // Kick needs the relay acknowledgement in the same value, or the app's own
  // parser drops it and the saved list would differ from the confirmed one.
  if (enabled.includes("kick") && row.kickAcknowledged !== true) {
    return incompleteAction("Confirm that Kick needs a relay before turning it on.");
  }
  const out: Record<string, unknown> = { enabled };
  if (row.confirmed !== undefined) out.confirmed = row.confirmed;
  if (row.kickAcknowledged !== undefined) out.kickAcknowledged = row.kickAcknowledged;
  return { ok: true, value: out };
}

function settingsOptionalCountsInput(value: unknown): { ok: true; value: unknown } | { ok: false; refused: boolean; message: string } {
  const row = jsonObject(value);
  if (!row) return refusedAction();
  const extra = Object.keys(row).filter((key) => key !== "twitchSubs" && key !== "youtubeMembers");
  if (extra.length > 0 || Object.values(row).some((item) => typeof item !== "boolean")) return refusedAction();
  return Object.keys(row).length > 0 ? { ok: true, value: { ...row } } : incompleteAction("Choose at least one count to change.");
}

function settingsDashboardLayoutInput(value: unknown): { ok: true; value: unknown } | { ok: false; refused: boolean; message: string } {
  const row = jsonObject(value);
  if (!row) return refusedAction();
  const extra = Object.keys(row).filter((key) => key !== "order" && key !== "hidden");
  if (extra.length > 0) return refusedAction();
  // The app's normalizer replaces the whole layout when a patch is provided:
  // a missing `order` falls back to the registry order and a missing `hidden`
  // hides nothing. Ask for both so the saved layout is the one confirmed.
  if (!Array.isArray(row.order) || !Array.isArray(row.hidden)) {
    return incompleteAction("Give the panel order and the hidden panels.");
  }
  const out: Record<string, unknown> = {};
  const panelIds = new Set<string>(DASHBOARD_PANELS.map((panel) => panel.id));
  for (const key of ["order", "hidden"] as const) {
    const ids: string[] = [];
    for (const id of row[key] as unknown[]) {
      if (typeof id !== "string" || !panelIds.has(id)) return incompleteAction("That dashboard panel is not available.");
      if (!ids.includes(id)) ids.push(id);
    }
    out[key] = ids;
  }
  return { ok: true, value: out };
}

/**
 * A whole-list replace of the shared blocked words. Each row is parsed by the
 * store's own parser and capped at its own bounds; the three switches are
 * optional booleans. An unknown key refuses.
 */
function planBlockedTermsSet(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "words" && key !== "bot" && key !== "speech" && key !== "ask");
  if (extra.length > 0) return refusedAction();
  if (!Array.isArray(row.words)) return incompleteAction("Give the blocked words as a list.");
  for (const key of ["bot", "speech", "ask"] as const) {
    if (row[key] !== undefined && typeof row[key] !== "boolean") return refusedAction();
  }
  const words: FilterWord[] = [];
  for (const item of row.words) {
    let input: unknown;
    if (typeof item === "string") {
      input = sanitizeEventText(item, BLOCKED_WORD_MAX);
    } else {
      const wordRow = jsonObject(item);
      if (!wordRow) return refusedAction();
      const extra = Object.keys(wordRow).filter((key) => key !== "word" && key !== "action" && key !== "timeoutSec");
      if (extra.length > 0 || typeof wordRow.word !== "string") return refusedAction();
      input = { ...wordRow, word: sanitizeEventText(wordRow.word, BLOCKED_WORD_MAX) };
    }
    const parsed = parseBlockedWord(input);
    if (!parsed) return incompleteAction("Each blocked word needs at least 2 characters.");
    if (words.some((word) => word.word === parsed.word)) continue;
    words.push(parsed);
    if (words.length === BLOCKED_WORDS_MAX) break;
  }
  const call: McpBlockedTermsSetCall = { tool: "blocked_terms_set", words };
  if (row.bot !== undefined) call.bot = row.bot as boolean;
  if (row.speech !== undefined) call.speech = row.speech as boolean;
  if (row.ask !== undefined) call.ask = row.ask as boolean;
  return { ok: true, call };
}

/**
 * An Ask reply as ask_reply validated it: the question answered and the text
 * that answers it. A reply is not planned here and is never confirmed; the
 * audit keeps it the way it keeps a write's call.
 */
export interface McpAskReplyCall {
  tool: "ask_reply";
  questionId: string;
  text: string;
}

/**
 * One Ask question pushed to the connected sessions, as the audit records the
 * push (#617). It is not a tool call, so it is never planned or confirmed; the
 * audit keeps the question id and the (already scrubbed) question the way it
 * keeps a reply's text.
 */
export interface McpAskPushCall {
  tool: "ask_question";
  questionId: string;
  question: string;
}

export function toolClass(name: string): McpToolClass | "ask" | "refused" | null {
  if (REFUSED_NAMES.has(name.toLowerCase()) || name === "SetCurrentProgramScene") return "refused";
  if ((READ_TOOL_NAMES as readonly string[]).includes(name)) return "read";
  if ((LOCAL_TOOL_NAMES as readonly string[]).includes(name)) return "local";
  if ((LIVE_TOOL_NAMES as readonly string[]).includes(name)) return "live";
  if ((GUARDED_TOOL_NAMES as readonly string[]).includes(name)) return "guarded";
  if ((ASK_TOOL_NAMES as readonly string[]).includes(name)) return "ask";
  return null;
}

export function toolCategory(name: string): McpCategory | null {
  if ((READ_TOOL_NAMES as readonly string[]).includes(name)) {
    return READ_CATEGORY[name as (typeof READ_TOOL_NAMES)[number]] ?? null;
  }
  if ((LIVE_TOOL_NAMES as readonly string[]).includes(name)) {
    return LIVE_CATEGORY[name as (typeof LIVE_TOOL_NAMES)[number]] ?? null;
  }
  if ((GUARDED_TOOL_NAMES as readonly string[]).includes(name)) {
    return GUARDED_CATEGORY[name as (typeof GUARDED_TOOL_NAMES)[number]];
  }
  return null;
}

export function toolGranted(grants: McpGrants, name: string): boolean {
  if (toolClass(name) === "ask") return grants.ask === true;
  const category = toolCategory(name);
  if (!category) return toolClass(name) === "read" || toolClass(name) === "local" || toolClass(name) === "live";
  return categoryGranted(grants, category);
}

/**
 * Whether a tool in one guarded category may run under these grants. The
 * grant is read through the category, so every category in the shared list
 * is handled the same way.
 */
export function categoryGranted(grants: McpGrants, category: McpCategory): boolean {
  return grants[category] === true;
}

/** The reads and live tools any token may call, the guarded tools whose category is on, and Ask tools when that grant is on. */
export function visibleToolNames(grants: McpGrants): string[] {
  return [
    ...READ_TOOL_NAMES.filter((name) => toolGranted(grants, name)),
    ...LOCAL_TOOL_NAMES,
    ...LIVE_TOOL_NAMES.filter((name) => toolGranted(grants, name)),
    ...GUARDED_TOOL_NAMES.filter((name) => categoryGranted(grants, GUARDED_CATEGORY[name])),
    ...(grants.ask === true ? ASK_TOOL_NAMES : []),
  ];
}

/**
 * Whether a guarded tool in one category skips its confirmation. Act without
 * asking covers every category, and a category's own opt-out covers that one.
 * The opt-out is read through the category, so every category in the shared
 * list is handled the same way.
 */
export function categorySkipped(optOut: McpOptOut, category: McpCategory): boolean {
  return optOut.actWithoutAsking === true || optOut[category] === true;
}

/** Live confirms unless Act without asking is on. A category opt-out covers only that category. */
export function confirmationSkipped(optOut: McpOptOut, name: string): boolean {
  const kind = toolClass(name);
  if (kind === "live") return optOut.actWithoutAsking === true;
  if (kind !== "guarded") return false;
  const category = toolCategory(name);
  return category !== null && categorySkipped(optOut, category);
}

/**
 * Pinning and unpinning are reversible and low-stakes, so those two live tools
 * never open a dialog. They keep the live class and the live bucket.
 */
export function confirmationAlwaysSkipped(name: string): boolean {
  return name === "chat_pin" || name === "chat_unpin";
}

/**
 * Whether this authenticated token skips the call's confirmation. The
 * opt-outs work as they always have, the pin tools never ask, and a token's
 * own "post in chat as you" allowance skips exactly the chat_send_self
 * confirmation. That tool keeps its guarded class and bucket, and the audit
 * row still records the call. The allowance is read from the token record,
 * never from call arguments.
 */
export function confirmationSkippedForToken(token: Pick<McpTokenRecord, "optOut" | "allowChatAsSelf">, name: string): boolean {
  if (confirmationSkipped(token.optOut, name)) return true;
  if (confirmationAlwaysSkipped(name)) return true;
  return name === "chat_send_self" && token.allowChatAsSelf === true;
}

export function rateBucket(name: string): McpRateBucket | null {
  const kind = toolClass(name);
  if (kind === "read" || kind === "local" || kind === "live" || kind === "guarded") return kind;
  return null;
}

export function planMcpCall(name: string, args: unknown): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  if (toolClass(name) === "refused") return { ok: false, refused: true, message: "That call is refused." };
  const row = asArgs(args);
  if (row === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!row) return { ok: false, refused: false, message: "That call is incomplete." };
  if (name === "action_trigger" && jsonHasUrl(args)) return { ok: false, refused: true, message: "That call is refused." };
  // actions_save legitimately nests step urls and paths and takes a `steps`
  // array, so it plans before the flat refused-key screen. Its own planner is
  // strict at every level.
  if (name === "actions_save") return planActionsSave(row);
  // The bot's saves carry reply text and timer lines. They refuse a URL or a
  // path inside that text, which the flat screen only checks at the top level.
  if (name === "command_save") return planCommandSave(row);
  if (name === "hook_save") return planHookSave(row);
  if (name === "timer_save") return planTimerSave(row);
  if (name === "sound_timers_save") return planSoundTimerSave(row);
  if (name === "event_alerts_save") return planEventAlertsSave(row);
  if (name === "volumes_set") return planVolumesSet(row);
  if (name === "shoutout_clips_test") return planShoutoutClipsTest(row);
  // A speech edit and an Ask profile edit both carry free text and, for a
  // profile, the two web addresses the reuse gate judges. Each has its own
  // strict planner, so it plans before the flat refused-key screen.
  if (name === "speech_settings_set") return planSpeechSettingsSet(row);
  if (name === "ask_profiles_save") return planAskProfilesSave(row);
  if (name === "ask_test") return planAskTest(row);
  // A settings slice carries nested objects and a blocked list carries the
  // user's own words; each has its own strict planner.
  if (name === "settings_set") return planSettingsSet(row);
  if (name === "blocked_terms_set") return planBlockedTermsSet(row);
  // The two highlights calls that carry free text scrub it rather than let
  // the flat screen refuse a line that merely starts with a slash.
  if (name === "highlights_review_start") return planHighlightsReviewStart(row);
  if (name === "highlights_thumbnail_generate") return planHighlightsThumbnailGenerate(row);
  // An agent's titling submission carries free text too, so it plans here,
  // before the flat screen, for the same reason as the two calls above.
  if (name === "highlights_proposal_submit" || name === "highlights_proposal_revise") return planHighlightsProposal(name, row);
  // The preferences document is free text the owner maintains, so its own
  // planner runs before the flat URL/path screen.
  if (name === "highlights_preferences_save") return planHighlightsPreferencesSave(row);
  if (hasRefusedKey(row, name)) return { ok: false, refused: true, message: "That call is refused." };
  return planKnown(name, row);
}

/**
 * A category search: one query and, at most, the platform the UI offers. The
 * query is scrubbed and capped before the desk sees it, and a missing, empty,
 * or non-string query is refused rather than sent as a blank search. The
 * platform defaults to twitch, the service's own default; anything else is
 * refused. An extra key is refused, so a caller cannot smuggle a second
 * argument shape past the search.
 */
export function planCategorySearch(args: unknown): { ok: true; call: McpCategorySearchCall } | { ok: false; refused: boolean; message: string } {
  const row = asArgs(args);
  if (row === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!row) return { ok: false, refused: false, message: "Enter a category to search for." };
  const extra = Object.keys(row).filter((key) => key !== "query" && key !== "platform");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.query !== "string") return { ok: false, refused: false, message: "Enter a category to search for." };
  const query = scrubPublicText(row.query.trim(), MCP_CATEGORY_QUERY_MAX);
  if (!query) return { ok: false, refused: false, message: "Enter a category to search for." };
  let platform: "twitch" | "kick" = "twitch";
  if (row.platform !== undefined) {
    if (row.platform !== "twitch" && row.platform !== "kick") {
      return { ok: false, refused: false, message: "Name a platform: twitch or kick." };
    }
    platform = row.platform;
  }
  return { ok: true, call: { tool: "category_search", query, platform } };
}

/**
 * The one argument a run-scoped highlights read takes. No other key is
 * accepted, and an id that looks like a path or a URL refuses rather than
 * reaching the desk. The desk answers an unknown id with its own sentence.
 */
export function planHighlightsRunArgs(args: unknown): { ok: true; runId: string } | { ok: false; message: string } {
  const row = asArgs(args);
  if (!row || row === "refused") return { ok: false, message: "That run could not be found." };
  if (Object.keys(row).some((key) => key !== "runId")) return { ok: false, message: "That call is refused." };
  const runId = safeId(row.runId);
  if (runId === "refused") return { ok: false, message: "That call is refused." };
  if (!runId) return { ok: false, message: "That run could not be found." };
  return { ok: true, runId };
}

/**
 * A transcript read (#938): the run id and an optional one-based page. No
 * other key is accepted. A page that is not a whole number of at least 1 is
 * refused rather than guessed; the desk clamps a page past the run's own
 * count. The id rules are the run reads' own.
 */
export function planHighlightsTranscriptArgs(args: unknown): { ok: true; runId: string; page: number } | { ok: false; message: string } {
  const row = asArgs(args);
  if (!row || row === "refused") return { ok: false, message: "That run could not be found." };
  if (Object.keys(row).some((key) => key !== "runId" && key !== "page")) return { ok: false, message: "That call is refused." };
  const runId = safeId(row.runId);
  if (runId === "refused") return { ok: false, message: "That call is refused." };
  if (!runId) return { ok: false, message: "That run could not be found." };
  let page = 1;
  if (row.page !== undefined) {
    if (typeof row.page !== "number" || !Number.isInteger(row.page) || row.page < 1) {
      return { ok: false, message: "The transcript page must be a whole number from 1." };
    }
    page = row.page;
  }
  return { ok: true, runId, page };
}

/**
 * Display values resolved on the desk side for one call, from the same redacted
 * reads the read tools show. `name` is the rule name, redeem title, command or
 * timer name, or sound timer name for the tool being confirmed. `steps` is an
 * action rule's step kinds (its event kinds when it has no steps). `snippet`
 * is a moderation target message's text. A failed read resolves to no detail.
 */
export interface McpConfirmDetail {
  name?: string;
  steps?: readonly string[];
  snippet?: string;
  /**
   * For a bot save: true when the server's own read found no saved row with
   * that key and the call would create one, false when it would change the
   * saved row. Undefined when the desk could not say; the sentence then reads
   * as a create.
   */
  created?: boolean;
  /** For a widget button press: the button's own label, scrubbed. */
  label?: string;
  /** For an Ask test: the character the call names, scrubbed. */
  personaName?: string;
  /** For a highlights model call: the connection label and model the run will use, when the app can resolve them. */
  modelTarget?: { connectionLabel: string; model: string };
  /** For a compilation start (#753 MS-8): the source count and total duration, so the scope is visible. */
  compilation?: { sourceCount: number; durationSec: number };
  /**
   * For a compilation start (#810): the display names of the VODs that appear
   * more than once among the chosen sessions. The sentence discloses them so
   * the person's approval can carry the duplicate confirmation.
   */
  duplicateVodSources?: string[];
  /** For a VOD thumbnail choose (#811): the chosen source's display name. */
  sourceName?: string;
  /**
   * For a highlights step the assistant is about to run or submit for: the
   * brain that step uses right now (none, model, or the user's agent). The
   * sentence for a model call is only used while the brain is `model`.
   */
  brain?: "none" | "model" | "agent";
  /** For a layout delete: how many scene bindings point at that layout. */
  bindings?: number;
  /** For a layout delete: whether that layout is also the default for unmatched scenes. */
  defaultLayout?: boolean;
  /**
   * For a bot command invocation (#580): the account the bot is set to post
   * as on that platform, and whether that is the channel's own account. The
   * sentence names it. Left out when the desk could not say.
   */
  postingAccount?: { login: string; channel: boolean };
  /**
   * For a sendTargets settings write (#613): the send targets after the
   * partial merge the save performs, so the sentence names the merged
   * destinations, never only the platforms this call turned on.
   */
  sendTargets?: { twitch: boolean; youtube: boolean; kick?: boolean };
  /**
   * For a blocked_terms_set write (#613): the three switches as saved before
   * this call, so every clause describes the post-save state (an omitted
   * switch keeps its saved value).
   */
  blockedTerms?: { bot: boolean; speech: boolean; ask: boolean };
  /**
   * For a stream_update write (#613): the human category name for each edit's
   * game id, keyed by `platform:gameId`. The sentence names the category the
   * way the app does; an id the desk could not resolve is shown as the id.
   */
  streamCategories?: Record<string, string>;
  /**
   * For a layouts_scene_map_set write (#614): each scene binding with the
   * layout name it points at, so the sentence names the bindings themselves.
   */
  sceneMap?: { sceneName: string; layoutName: string }[];
  /**
   * For a highlights selection write (#614): the human label of each picked
   * moment, in order, resolved from the candidate id. Left out when the desk
   * could not resolve a pick.
   */
  pickLabels?: string[];
  /**
   * For a pool save (#779): true when the run already has saved entries, so
   * the save replaces them and deletes their copied media. The sentence then
   * discloses the deletion.
   */
  replacingPoolEntries?: boolean;
}

/**
 * The assistant a confirm sentence names: the token's label, scrubbed, or a
 * plain stand-in when the label scrubs to nothing.
 */
export function namedAssistant(label: string): string {
  return scrubPublicText(label, 80) || "This assistant";
}

/**
 * A payload value in a confirm sentence: the value verbatim when it fits, or
 * a marked digest — the opening excerpt plus the total length — when it does
 * not. A long value is never silently truncated, and the whole sentence stays
 * short enough for a confirmation dialog.
 */
export function faithfulDigest(value: string, max = 80): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}… (${value.length} chars)`;
}

/** One actions_save step in the confirm sentence, with its durable payload named. */
function actionStepPhrase(step: McpActionStep): string {
  switch (step.type) {
    case "chat":
      return `chat "${faithfulDigest(step.text)}"`;
    case "tts":
      return `read aloud "${faithfulDigest(step.text)}"`;
    case "webhook": {
      const body = step.body ? ` with body "${faithfulDigest(step.body)}"` : "";
      return `webhook ${step.method} ${step.url}${body}`;
    }
    case "sound":
      return "sound";
    case "alert":
      return step.title ? `alert "${faithfulDigest(step.title)}"` : "alert";
  }
}

/** Every field one event_alerts_save call changes, named for the confirm sentence. */
function eventAlertChanges(call: McpEventAlertsSaveCall): string[] {
  const changes: string[] = [];
  if (call.enabled !== undefined) changes.push(call.enabled ? "turn it on" : "turn it off");
  if (call.template !== undefined) changes.push(`template "${faithfulDigest(call.template, 60)}"`);
  if (call.speakTemplate !== undefined) changes.push(`spoken line "${faithfulDigest(call.speakTemplate, 60)}"`);
  if (call.chatTemplate !== undefined) changes.push(`chat line "${faithfulDigest(call.chatTemplate, 60)}"`);
  if (call.visualId !== undefined) changes.push(call.visualId === null ? "clear the visual" : "change the visual");
  if (call.soundId !== undefined) changes.push(call.soundId === null ? "clear the sound" : "change the sound");
  if (call.durationMs !== undefined) changes.push(`duration ${call.durationMs} ms`);
  if (call.volume !== undefined) changes.push(`volume ${call.volume}`);
  if (call.fade !== undefined) changes.push(call.fade ? "fade on" : "fade off");
  if (call.minAmount !== undefined) changes.push(call.minAmount === null ? "no minimum amount" : `minimum ${call.minAmount}`);
  if (call.speak !== undefined) changes.push(call.speak ? "speak it aloud" : "do not speak it");
  if (call.chat !== undefined) changes.push(call.chat ? "post it in chat" : "do not post it");
  if (call.platforms !== undefined) changes.push("the platforms");
  if (call.giftWindowSec !== undefined) changes.push(`gift window ${call.giftWindowSec} s`);
  if (call.raidDelaySec !== undefined) changes.push(`raid delay ${call.raidDelaySec} s`);
  return changes;
}

export function confirmSentence(label: string, call: McpCall, target = "", detail?: McpConfirmDetail): string {
  const who = namedAssistant(label);
  const messageId = "messageId" in call ? call.messageId : "";
  const person = target.startsWith("@") ? target : target ? target : `the author of message ${messageId}`;
  const snippet = scrubPublicText(detail?.snippet ?? "", MCP_CHAT_SUMMARY);
  const forSnippet = snippet ? ` for: "${snippet}"` : "";
  switch (call.tool) {
    case "sound_timer_test":
      return `${who} wants to test sound timer "${displayOrId(detail?.name, call.id)}".`;
    case "tts_skip":
      return `${who} wants to skip the current speech line.`;
    case "alert_skip":
      return `${who} wants to skip the alert that is playing.`;
    case "alert_clear":
      return `${who} wants to clear the alert queue.`;
    case "highlights_marker":
      return `${who} wants to mark a highlight in the live session.`;
    case "chat_send":
      // Verbatim on purpose: the planner refuses embedded URLs, the dialog
      // renders a React text node, and the confirmer must approve exactly
      // the text that will post. The label above stays scrubbed.
      return `${who} wants to post in chat: ${call.text}`;
    case "chat_send_self":
      // Verbatim for the same reason as chat_send. The sentence makes the
      // identity unmistakable: the message posts as the streamer, not the bot.
      return `${who} wants to send "${call.text}" to ${platformNames(call.platforms)} as you — it appears in chat under your own name, not the bot's.`;
    case "chat_pin": {
      const until = call.durationSeconds === null ? "until you unpin it" : `for ${timeoutPhrase(call.durationSeconds)}`;
      return `${who} wants to pin chat message ${scrubPublicText(call.messageId, 80)} ${until}.`;
    }
    case "chat_unpin":
      return `${who} wants to unpin chat message ${scrubPublicText(call.messageId, 80)}.`;
    case "tts_speak": {
      // The planner already scrubbed the line, so the quote is exactly what
      // the speech path receives. The name is the saved voice the call chose,
      // or the user's default voice when it named none.
      const spoken = scrubPublicText(call.text, MCP_SPEECH_TEXT_MAX);
      if (!call.name) return `${who} wants to speak aloud in your default voice: "${spoken}"`;
      return `${who} wants to speak aloud in the saved voice "${displayOrId(detail?.name, call.name)}": "${spoken}"`;
    }
    case "layout_show":
      return `${who} wants to show overlay layout ${scrubPublicText(call.layoutId, 80)}.`;
    case "redeem_test":
      return `${who} wants to test channel redeem "${displayOrId(detail?.name, call.rewardId)}".`;
    case "redeem_create": {
      const extras: string[] = [];
      if (call.prompt) extras.push(`prompt "${scrubPublicText(call.prompt, REDEEM_PROMPT_MAX)}"`);
      if (call.cooldownSec !== undefined && call.cooldownSec > 0) {
        extras.push(`a ${call.cooldownSec}-second cooldown`);
      }
      const withExtras = extras.length > 0 ? ` with ${extras.join(" and ")}` : "";
      return `${who} wants to create channel redeem "${scrubPublicText(call.title, MCP_REDEEM_TITLE_MAX)}" for ${call.cost} points${withExtras}.`;
    }
    case "redeem_update": {
      const changes: string[] = [];
      if (call.title !== undefined) changes.push(`title to "${scrubPublicText(call.title, MCP_REDEEM_TITLE_MAX)}"`);
      if (call.cost !== undefined) changes.push(`cost to ${call.cost}`);
      if (call.enabled !== undefined) changes.push(call.enabled ? "enabled on" : "enabled off");
      if (call.prompt !== undefined) changes.push(`prompt to "${scrubPublicText(call.prompt, REDEEM_PROMPT_MAX)}"`);
      if (call.cooldownSec !== undefined) {
        changes.push(call.cooldownSec > 0 ? `cooldown to ${call.cooldownSec} seconds` : "cooldown off");
      }
      return `${who} wants to update channel redeem "${displayOrId(detail?.name, call.id)}": ${changes.join(", ")}.`;
    }
    case "redeem_set_enabled":
      return call.enabled
        ? `${who} wants to turn channel redeem "${displayOrId(detail?.name, call.id)}" on.`
        : `${who} wants to turn channel redeem "${displayOrId(detail?.name, call.id)}" off.`;
    case "action_trigger": {
      const name = scrubPublicText(detail?.name ?? "", 80);
      if (!name) return `${who} wants to run saved action ${scrubPublicText(call.ruleId, 80)}.`;
      const steps = (detail?.steps ?? []).map((step) => scrubPublicText(step, 40)).filter(Boolean);
      return `${who} wants to run saved action "${name}"${steps.length > 0 ? ` (steps: ${steps.join(", ")})` : ""}.`;
    }
    case "actions_save": {
      const name = scrubPublicText(detail?.name ?? call.name ?? "", 80) || scrubPublicText(call.id ?? "", 80) || "an action";
      // The payload is named step by step, the way chat_send names its text:
      // a webhook's address, method, and body and a chat or tts step's text are
      // the durable effect, so the confirmer approves what will actually run.
      const steps = call.steps
        ? call.steps.map(actionStepPhrase).filter(Boolean)
        : (detail?.steps ?? []).map((step) => scrubPublicText(step, 40)).filter(Boolean);
      const withSteps = steps.length > 0 ? ` with steps: ${steps.join(", ")}.` : ".";
      return call.id === undefined
        ? `${who} wants to create action "${name}"${withSteps}`
        : `${who} wants to save changes to action "${name}"${withSteps}`;
    }
    case "actions_delete":
      return `${who} wants to delete action "${displayOrId(detail?.name, call.id)}". This cannot be undone.`;
    case "actions_set_enabled":
      return call.enabled
        ? `${who} wants to turn actions on.`
        : `${who} wants to turn actions off.`;
    case "command_save": {
      const name = scrubPublicText(detail?.name ?? call.name, 80) || "a command";
      const reply = call.response !== undefined ? ` that replies "${faithfulDigest(call.response)}"` : "";
      return detail?.created === false
        ? `${who} wants to save changes to bot command "${name}"${reply}.`
        : `${who} wants to create bot command "${name}"${reply}.`;
    }
    case "command_set_enabled":
      return call.enabled
        ? `${who} wants to turn the command "${displayOrId(detail?.name, call.name)}" on.`
        : `${who} wants to turn the command "${displayOrId(detail?.name, call.name)}" off.`;
    case "timer_save": {
      const name = scrubPublicText(detail?.name ?? call.name, 80) || "a timer";
      return detail?.created === false
        ? `${who} wants to save changes to bot timer "${name}".`
        : `${who} wants to create bot timer "${name}".`;
    }
    case "timer_set_enabled":
      return call.enabled
        ? `${who} wants to turn the timer "${displayOrId(detail?.name, call.name)}" on.`
        : `${who} wants to turn the timer "${displayOrId(detail?.name, call.name)}" off.`;
    case "sound_timers_save": {
      const name = scrubPublicText(detail?.name ?? call.name ?? "", 80) || "a sound timer";
      return detail?.created === false
        ? `${who} wants to save changes to sound timer "${name}".`
        : `${who} wants to create sound timer "${name}".`;
    }
    case "sound_timers_delete":
      return `${who} wants to delete sound timer "${displayOrId(detail?.name, call.id)}".`;
    case "event_alerts_save": {
      const changes = eventAlertChanges(call);
      const summary = changes.length > 0 ? `: ${changes.join(", ")}` : "";
      return `${who} wants to change the overlay alert for ${alertLabel(call.id)}${summary}.`;
    }
    case "event_alerts_test":
      return `${who} wants to test the overlay alert for ${alertLabel(call.id)}.`;
    case "volumes_set": {
      const alert = call.alertVolume;
      const shoutout = call.shoutoutVolume;
      if (alert !== undefined && shoutout !== undefined) {
        return `${who} wants to set the alert volume to ${alert}% and the shoutout volume to ${shoutout}%.`;
      }
      if (alert !== undefined) return `${who} wants to set the alert volume to ${alert}%.`;
      return `${who} wants to set the shoutout volume to ${shoutout}%.`;
    }
    case "shoutout_clips_test":
      return `${who} wants to play a test shoutout clip for ${scrubPublicText(call.login, 25)}.`;
    case "hook_save": {
      const name = scrubPublicText(detail?.name ?? call.name ?? "", 80) || "a hook";
      const trigger = call.trigger ? ` for the command "!${scrubPublicText(call.trigger, 40)}"` : "";
      // The address host and path are shown so the person approving sees where
      // chat will be sent. A query string is stripped by redactHookUrl, and the
      // audit's summary scrub removes the address from the stored record.
      const address = call.url ? ` The hook sends chat to ${redactHookUrl(call.url)}.` : "";
      return detail?.created === false
        ? `${who} wants to save changes to hook "${name}"${trigger}.${address}`
        : `${who} wants to create hook "${name}"${trigger}.${address}`;
    }
    case "hook_test":
      return `${who} wants to test the hook "${displayOrId(detail?.name, call.id)}".`;
    case "bot_command_invoke": {
      // The command and the argument are shown verbatim, for the reason
      // chat_send shows its text: the planner has refused what is not allowed,
      // and the person approves exactly what will be handed to the engine.
      // The sentence does not promise a reply: a built-in, a refusal, or a
      // shoutout that also asks Twitch for its own shoutout each ends
      // differently. It names the account the reply would post as, which on
      // some platforms is the channel's own.
      const argument = call.args === undefined ? "with no argument" : `with the argument "${call.args}"`;
      const account = detail?.postingAccount;
      const identity = account
        ? account.channel
          ? `The bot is set to post as your channel account "${account.login}", so the reply would appear under your own name, not a separate bot's.`
          : `The bot would post the reply as the bot account "${account.login}".`
        : `The bot would post the reply as the account it is set to post as on ${platformNames([call.platform])}.`;
      return `${who} wants to run the bot command "!${call.command}" on ${platformNames([call.platform])} ${argument}. ${identity} If the command runs, the bot will post its reply.`;
    }
    case "hook_delete":
      return `${who} wants to delete the hook "${displayOrId(detail?.name, call.id)}". This cannot be undone.`;
    case "actions_panic":
      return `${who} wants to stop all actions and turn them off.`;
    case "bot_start":
      return `${who} wants to start the embedded bot.`;
    case "bot_stop":
      return `${who} wants to stop the embedded bot. Chat, commands, timers, and hooks stop until it is started again.`;
    case "bot_restart":
      return `${who} wants to restart the embedded bot, stopping it and starting it again.`;
    case "audit_export":
      return `${who} wants to export the full audit log. This returns the log's complete text; it does not clear or write a file.`;
    case "moderate_delete":
      return target
        ? `${who} wants to delete a message from ${person}${forSnippet}.`
        : `${who} wants to delete message ${call.messageId}${forSnippet}.`;
    case "moderate_timeout":
      return `${who} wants to time out ${person} for ${timeoutPhrase(call.seconds)}${forSnippet}.`;
    case "moderate_ban":
      return `${who} wants to ban ${person}${forSnippet}.`;
    case "moderate_unban":
      return `${who} wants to unban ${person}${forSnippet}.`;
    case "unban_request_resolve": {
      const name = scrubPublicText(detail?.name ?? "", 80);
      const subject = name ? `${name}'s unban request` : "this unban request";
      const note = call.resolutionText !== undefined
        ? ` The requester sees: "${faithfulDigest(call.resolutionText, 80)}".`
        : "";
      return call.decision === "approved"
        ? `${who} wants to approve ${subject}. They will be able to chat again.${note}`
        : `${who} wants to deny ${subject}. They stay banned.${note}`;
    }
    case "shield_set":
      return call.active
        ? `${who} wants to turn Shield Mode on, so chat switches to your stricter Shield rules right away.`
        : `${who} wants to turn Shield Mode off, so chat goes back to your usual rules.`;
    case "stream_update":
      return `${who} wants to ${streamUpdatePhrase(call.request, detail?.streamCategories)}.`;
    case "redeem_delete":
      return `${who} wants to delete channel redeem "${displayOrId(detail?.name, call.rewardId)}".`;
    case "command_delete":
      return `${who} wants to delete bot command "${displayOrId(detail?.name, call.id)}".`;
    case "timer_delete":
      return `${who} wants to delete bot timer "${displayOrId(detail?.name, call.id)}".`;
    case "polls_start":
      return `${who} wants to start a poll: "${scrubPublicText(call.draft.question, POLL_QUESTION_LIMIT)}".`;
    case "polls_end":
      return `${who} wants to end ${pollPhrase(detail?.name)}.`;
    case "polls_cancel":
      return `${who} wants to cancel ${pollPhrase(detail?.name)}.`;
    case "polls_rerun":
      return `${who} wants to run the poll "${displayOrId(detail?.name, call.id)}" again.`;
    case "polls_announce":
      return call.on
        ? `${who} wants to turn poll announcements on in chat${forPoll(detail?.name)}.`
        : `${who} wants to turn poll announcements off in chat${forPoll(detail?.name)}.`;
    case "polls_graph_show":
      return call.on
        ? `${who} wants to show the live poll graph on the overlay${forPoll(detail?.name)}.`
        : `${who} wants to hide the live poll graph${forPoll(detail?.name)}.`;
    case "polls_graph_style":
      return `${who} wants to change the poll graph style to ${pollStylePhrase(call.style)}.`;
    case "layouts_scene_map_set": {
      const bindings = (detail?.sceneMap ?? []).map(
        (row) => `"${scrubPublicText(row.sceneName, 80)}" to "${scrubPublicText(row.layoutName, 80)}"`,
      );
      const named = bindings.length > 0 ? `: ${bindings.join(", ")}` : "";
      const fallback = call.defaultLayoutId === undefined
        ? ""
        : `, and set "${displayOrId(detail?.name, call.defaultLayoutId)}" as the default layout for unmatched scenes`;
      return `${who} wants to replace the overlay scene map${named}${fallback}.`;
    }
    case "layouts_create":
      return `${who} wants to create the overlay layout "${scrubPublicText(call.name, 80)}" from the layout "${displayOrId(detail?.name, call.sourceLayoutId)}".`;
    case "layouts_duplicate":
      return `${who} wants to duplicate the overlay layout "${displayOrId(detail?.name, call.layoutId)}". The copy is not made active.`;
    case "layouts_rename":
      return `${who} wants to rename the overlay layout "${displayOrId(detail?.name, call.layoutId)}" to "${scrubPublicText(call.name, 80)}".`;
    case "layouts_delete": {
      const bindings = detail?.bindings ?? 0;
      const removed = bindings === 1 ? " 1 scene binding will be removed with it." : bindings > 1 ? ` ${bindings} scene bindings will be removed with it.` : "";
      const fallback = detail?.defaultLayout === true ? " It is also the default layout for unmatched scenes." : "";
      return `${who} wants to delete the overlay layout "${displayOrId(detail?.name, call.layoutId)}". This cannot be undone.${removed}${fallback}`;
    }
    case "widget_button":
      return `${who} wants to press the "${scrubPublicText(detail?.label ?? "", 80) || "button"}" button on the overlay widget "${displayOrId(detail?.name, call.widgetId)}".`;
    case "overlay_goal_reset":
      return `${who} wants to reset the goal "${displayOrId(detail?.name, call.widgetId)}", so its progress starts again from zero.`;
    case "overlay_timer_set": {
      const name = `"${displayOrId(detail?.name, call.widgetId)}"`;
      return call.command === "reset"
        ? `${who} wants to reset the timer ${name} to zero.`
        : `${who} wants to ${call.command} the timer ${name}.`;
    }
    case "speech_settings_set": {
      // Every field the call changes is named. None hide behind "and N more":
      // what hides would depend on the agent's key order, and the person
      // approving must see every field that is about to change.
      const labels = Object.keys(call.settings).map(speechFieldLabel);
      return `${who} wants to change the speech settings: ${labels.join(", ")}.`;
    }
    case "ask_profiles_save": {
      const name = displayOrId(detail?.name, call.id ?? call.command ?? "");
      const phrase = askProfileChangePhrase(call);
      return detail?.created === false
        ? `${who} wants to save changes to Ask profile "${name}": ${phrase}.`
        : `${who} wants to create Ask profile "${name}": ${phrase}.`;
    }
    case "ask_profiles_delete":
      return `${who} wants to delete Ask profile "${displayOrId(detail?.name, call.id)}". This cannot be undone.`;
    case "ask_memory_clear":
      return `${who} wants to clear the stored memory for Ask profile "${displayOrId(detail?.name, call.id)}". The stored memory is erased.`;
    case "ask_test": {
      const persona = call.personaId
        ? ` as "${displayOrId(detail?.personaName, call.personaId)}"`
        : "";
      // The person approving must see the question the profile will be asked
      // (#626). The planner already scrubbed and capped it, so the quote is
      // exactly what the Ask pipeline receives; a long one is a marked digest.
      const question = `"${faithfulDigest(call.question)}"`;
      return `${who} wants to test Ask profile "${displayOrId(detail?.name, call.id)}"${persona} with one question: ${question}. The answer comes back as text only: nothing is spoken and nothing is posted.`;
    }
    case "settings_set":
      return settingsConfirmSentence(who, call, detail);
    case "blocked_terms_set": {
      const count = call.words.length;
      const noun = count === 1 ? "1 blocked word" : `${count} blocked words`;
      // Each clause describes the post-save state of its switch; an omitted
      // switch keeps its saved value, never a guessed one.
      const saved = detail?.blockedTerms ?? { bot: true, speech: true, ask: true };
      const botOn = call.bot === undefined ? saved.bot : call.bot;
      const speechOn = call.speech === undefined ? saved.speech : call.speech;
      const askOn = call.ask === undefined ? saved.ask : call.ask;
      const bot = botOn ? "The bot filter stays on, so chat containing them can be deleted, timed out, or banned." : "The bot filter stays off.";
      const speech = speechOn ? "Speech skips them." : "Speech reads them.";
      const ask = askOn ? "Ask refuses questions containing them." : "Ask answers questions containing them.";
      return `${who} wants to replace the shared blocked word list with ${noun}. ${bot} ${speech} ${ask}`;
    }
    case "highlights_run_start":
      if ("sources" in call) {
        const scope = call.sources.length === 1 ? "1 stream" : `${call.sources.length} streams`;
        const length = detail?.compilation ? `, about ${durationPhrase(detail.compilation.durationSec)} long` : "";
        const duplicate = detail?.duplicateVodSources && detail.duplicateVodSources.length > 0
          ? ` The VOD ${detail.duplicateVodSources.map((name) => `"${scrubPublicText(name, 200)}"`).join(", ")} appears more than once; approving includes both copies.`
          : "";
        return `${who} wants to start a compilation from ${scope}${length}.${duplicate}`;
      }
      return "sessionId" in call
        ? `${who} wants to start a highlights run on the session "${highlightRunPhrase(detail?.name, call.sessionId)}".`
        : `${who} wants to start a highlights run on "${highlightRunPhrase(detail?.name, call.sourceId)}".`;
    case "highlights_run_cancel":
      return `${who} wants to cancel the highlights run "${highlightRunPhrase(detail?.name, call.runId)}".`;
    case "highlights_run_retry":
      return `${who} wants to retry the step the highlights run "${highlightRunPhrase(detail?.name, call.runId)}" stopped on.`;
    case "highlights_run_discard":
      return `${who} wants to discard the highlights run "${highlightRunPhrase(detail?.name, call.runId)}". This cannot be undone.`;
    case "highlights_review_start": {
      const run = highlightRunPhrase(detail?.name, call.runId);
      const lines: string[] = [];
      if (call.reelTitleLine !== undefined) lines.push(`reel "${faithfulDigest(call.reelTitleLine, 60)}"`);
      if (call.vodTitleLine !== undefined) lines.push(`VOD "${faithfulDigest(call.vodTitleLine, 60)}"`);
      const named = lines.length > 0 ? ` with the title ${lines.join(" and ")}` : "";
      return `${who} wants to start the review of the highlights run "${run}"${named} and render its previews.`;
    }
    case "highlights_review_render":
      return `${who} wants to run the final render of the highlights run "${highlightRunPhrase(detail?.name, call.runId)}".`;
    case "highlights_review_approve":
      return `${who} wants to approve the cut of the highlights run "${highlightRunPhrase(detail?.name, call.runId)}" and start the final render.`;
    case "highlights_review_reject":
      return `${who} wants to reject the cut of the highlights run "${highlightRunPhrase(detail?.name, call.runId)}", returning it to draft.`;
    case "highlights_selection_save": {
      const run = highlightRunPhrase(detail?.name, call.runId);
      const labels = detail?.pickLabels ?? call.candidateIds;
      const named = labels.length > 0 ? `: ${labels.map((label) => `"${scrubPublicText(label, 40)}"`).join(", ")}` : "";
      return `${who} wants to replace the picks for the highlights run "${run}"${named}.`;
    }
    case "highlights_preferences_save":
      return call.aiPreferences === ""
        ? `${who} wants to clear the Highlights AI preferences.`
        : `${who} wants to set the Highlights AI preferences to "${faithfulDigest(call.aiPreferences, 300)}" (guidance for picking and titling).`;
    case "highlights_settings_save": {
      const changes: string[] = [];
      if (call.leadInSkipSec !== undefined) changes.push(`set the lead-in skip to ${call.leadInSkipSec} seconds`);
      if (call.autoPrepare !== undefined) changes.push(call.autoPrepare ? "turn auto-prepare on" : "turn auto-prepare off");
      return `${who} wants to ${changes.join(" and ")}.`;
    }
    case "thumbnail_style_save": {
      const which = call.target === "reel" ? "Reel" : "VOD";
      return call.profile === null
        ? `${who} wants to clear the ${which} thumbnail style profile.`
        : `${who} wants to save the ${which} thumbnail style profile.`;
    }
    case "highlights_propose_selection":
      // With the agent as the step's brain the call parks the run and calls no
      // model, so the sentence must not speak of a model or of spending.
      if (detail?.brain === "agent") {
        return `${who} wants to hand the picks of the highlights run "${highlightRunPhrase(detail?.name, call.runId)}" to your agent. The run waits for the agent to submit them; no model is called and nothing is spent.`;
      }
      return `${who} wants to ask the Highlights selection model${modelPhrase(detail?.modelTarget)} to draft the starting picks from the shortlist. This spends your model money.`;
    case "highlights_titles_draft":
      if (detail?.brain === "agent") {
        return `${who} wants to hand the titles of the highlights run "${highlightRunPhrase(detail?.name, call.runId)}" to your agent. The run waits for the agent to submit them; no model is called and nothing is spent.`;
      }
      return `${who} wants to ask the Highlights titling model${modelPhrase(detail?.modelTarget)} to draft titles and thumbnail lines from the current picks. This spends your model money.`;
    case "highlights_proposal_submit": {
      const run = highlightRunPhrase(detail?.name, call.runId);
      if (call.step === "selection") {
        const labels = detail?.pickLabels ?? selectionProposalLabels(call);
        const named = labels.length > 0 ? ` ${labels.map((label) => `"${scrubPublicText(label, 40)}"`).join(", ")}` : "";
        return `${who} wants to submit the picks${named} for the highlights run "${run}" as your agent. You review them in the app, as with any picks.`;
      }
      const titles = call.titles.map((title) => `"${faithfulDigest(scrubPublicText(title, 80), 60)}"`).join(", ");
      return `${who} wants to submit titles ${titles} and thumbnail lines for the highlights run "${run}" as your agent. You review them in the app, as with any draft.`;
    }
    case "highlights_proposal_revise": {
      const run = highlightRunPhrase(detail?.name, call.runId);
      // The work was submitted by the user's agent, which is the authorship the
      // gate checks. It is not said to be this caller's own: a park and an
      // agent's landed work belong to the agent as such, not to one token, so
      // the token asking now may be a different one from the token that submitted.
      if (call.step === "selection") {
        const labels = detail?.pickLabels ?? selectionProposalLabels(call);
        const named = labels.length > 0 ? ` ${labels.map((label) => `"${scrubPublicText(label, 40)}"`).join(", ")}` : "";
        return `${who} wants to replace the picks${named} that your agent submitted for the highlights run "${run}" as your agent.`;
      }
      const titles = call.titles.map((title) => `"${faithfulDigest(scrubPublicText(title, 80), 60)}"`).join(", ");
      return `${who} wants to replace the titles ${titles} and thumbnail lines that your agent submitted for the highlights run "${run}" as your agent.`;
    }
    case "highlights_thumbnail_generate":
      return `${who} wants to generate the two thumbnail options for the highlights run "${highlightRunPhrase(detail?.name, call.runId)}" from the title lines "${faithfulDigest(scrubPublicText(call.reelTitleLine, 80), 60)}" and "${faithfulDigest(scrubPublicText(call.vodTitleLine, 80), 60)}".`;
    case "highlights_thumbnail_choose": {
      const run = highlightRunPhrase(detail?.name, call.runId);
      const option = call.option === "option-a" ? "option A" : "option B";
      if (call.target === "vod") {
        // On a compilation the sentence names the source's display name when
        // the desk resolved it (#811); the raw key stays the fallback.
        const stream = detail?.sourceName
          ? ` for the stream "${scrubPublicText(detail.sourceName, 200)}"`
          : call.sourceKey
            ? ` for stream ${scrubPublicText(call.sourceKey, 20).replace(/^s/, "")}`
            : "";
        return `${who} wants to choose VOD thumbnail ${option}${stream} for the highlights run "${run}".`;
      }
      return `${who} wants to choose thumbnail ${option} for the highlights run "${run}".`;
    }
    case "highlights_pool_save": {
      const run = highlightRunPhrase(detail?.name, call.runId);
      const tags = call.collectionIds.length === 0
        ? ""
        : ` and tag them with ${call.collectionIds.length === 1 ? "1 collection" : `${call.collectionIds.length} collections`}`;
      // #779: a replacing save deletes the run's previously saved entries and
      // their copied media, so the sentence discloses it. A first save stays as
      // it was.
      const replacing = detail?.replacingPoolEntries
        ? ", replacing the run's previously saved moments and deleting their copied media"
        : "";
      return `${who} wants to save the current picks of the highlights run "${run}" to the compilation pool${tags}${replacing}.`;
    }
    case "highlights_pool_remove":
      return "poolId" in call
        ? `${who} wants to remove the saved moment "${scrubPublicText(detail?.name ?? call.poolId, 120)}" from the compilation pool. Its copied media is deleted. This cannot be undone.`
        : `${who} wants to remove the collection "${scrubPublicText(detail?.name ?? call.collectionId, 120)}" from the compilation pool. The saved moments in it keep their media and become unsorted.`;
    case "highlights_compilation_start": {
      const count = call.entryIds.length;
      const scope = count === 1 ? "1 saved moment" : `${count} saved moments`;
      // The confirm detail is already computed (#852): name the source count
      // and total duration the same way highlights_run_start does.
      const sources = detail?.compilation
        ? ` covering ${detail.compilation.sourceCount === 1 ? "1 source stream" : `${detail.compilation.sourceCount} source streams`}, about ${durationPhrase(detail.compilation.durationSec)} long`
        : "";
      return `${who} wants to assemble a compilation from ${scope} in the pool${sources}.`;
    }
    case "highlights_export":
      // Names the run and the fact of export only: the destination is a saved
      // setting this surface never reads back, and nothing is published.
      return `${who} wants to export the bundle for the highlights run "${highlightRunPhrase(detail?.name, call.runId)}".`;
    case "highlights_publish":
      // Names the run and says plainly where it lands and that it is public.
      // The service decides whether this run may publish at all.
      return `${who} wants to publish the highlights run "${highlightRunPhrase(detail?.name, call.runId)}" to YouTube. The video posts publicly on your channel.`;
    default:
      return `${who} wants to run a tool.`;
  }
}

/** The plain terms one settings change is confirmed in, worst case included. */
function settingsConfirmSentence(who: string, call: McpSettingsSetCall, detail?: McpConfirmDetail): string {
  const value = call.value;
  const row = jsonObject(value);
  switch (call.slice) {
    case "twitchChannel":
      return `${who} wants to change the Twitch channel to "${scrubPublicText(String(value ?? ""), 80)}".`;
    case "youtubeChannelId":
      return `${who} wants to change the YouTube channel id to "${scrubPublicText(String(value ?? ""), 80)}".`;
    case "overlayPort":
      return `${who} wants to change the overlay port to ${String(value)}. The overlay server restarts on the new port, so every overlay page and the OBS browser source must use it.`;
    case "alwaysOnTop":
      return `${who} wants to turn always on top ${value === true ? "on" : "off"}.`;
    case "feed": {
      const keys = row ? Object.keys(row) : [];
      return `${who} wants to change the chat feed settings${keys.length > 0 ? `: ${keys.join(", ")}` : ""}.`;
    }
    case "sendTargets": {
      // The save is a partial merge, so the sentence lists the destinations of
      // the merged state — not only the platforms this call turned on, which
      // would claim a message goes nowhere while it still goes to a saved one.
      const merged = detail?.sendTargets ?? (row
        ? (["twitch", "youtube", "kick"] as const).reduce<Record<string, boolean>>((out, key) => {
          out[key] = row[key] === true;
          return out;
        }, {})
        : {});
      const on = (["twitch", "youtube", "kick"] as const).filter((key) => merged[key] === true);
      return `${who} wants to change which chat platforms typed messages go to${on.length > 0 ? `: ${platformNames(on)}` : ": none"}.`;
    }
    case "chatAlert": {
      if (row?.enabled === false) return `${who} wants to turn the new-message chime off.`;
      if (row?.enabled === true) return `${who} wants to turn the new-message chime on.`;
      return `${who} wants to change the new-message chime settings.`;
    }
    case "platforms": {
      const enabled = Array.isArray(row?.enabled) ? row.enabled.filter((id): id is string => typeof id === "string") : [];
      const names = platformNames(enabled.filter((id): id is PlatformName => id === "twitch" || id === "youtube" || id === "kick"));
      return `${who} wants to set the enabled platforms to ${names || "the chosen list"}. Turning a platform off disconnects its chat and overlays.`;
    }
    case "appearance":
      return `${who} wants to change the app appearance to ${String(value)}.`;
    case "updateCheck":
      return `${who} wants to turn checking for updates when the app opens ${value === true ? "on" : "off"}.`;
    case "optionalCounts":
      return `${who} wants to change the optional subscriber and member counts.`;
    case "dashboardLayout":
      return `${who} wants to change the dashboard panel order or which panels are hidden.`;
  }
}

/** The poll a confirm sentence names, or the current poll when the desk did not resolve one. */
function pollPhrase(name: string | undefined): string {
  const shown = scrubPublicText(name ?? "", POLL_QUESTION_LIMIT);
  return shown ? `the poll "${shown}"` : "the current poll";
}

/** A clause naming the current poll, for a setting that applies to it. Empty when the desk did not resolve one. */
function forPoll(name: string | undefined): string {
  const shown = scrubPublicText(name ?? "", POLL_QUESTION_LIMIT);
  return shown ? ` for the poll "${shown}"` : "";
}

/** The graph style in plain words: horizontal bars, vertical bars, or a pie chart. */
function pollStylePhrase(style: PollGraphStyle): string {
  if (style === "pie") return "a pie chart";
  const label = POLL_GRAPH_LABELS[style] ?? style;
  return `${label.charAt(0).toLowerCase()}${label.slice(1)}`;
}

/** The resolved display name, scrubbed, or the id it could not be resolved from. */
/** The run a confirm sentence names: its source file name when the desk resolved one, else the id. */
function highlightRunPhrase(name: string | undefined, id: string): string {
  return scrubPublicText(name ?? "", 200) || scrubPublicText(id, 80);
}

/** The model a highlights model call will use, when the app can resolve the connection. Empty when it cannot. */
function modelPhrase(target: { connectionLabel: string; model: string } | undefined): string {
  if (!target) return "";
  const label = scrubPublicText(target.connectionLabel, 80);
  const model = scrubPublicText(target.model, 80);
  if (!label && !model) return "";
  if (!label) return ` (${model})`;
  if (!model) return ` "${label}"`;
  return ` "${label}" (${model})`;
}

function displayOrId(name: string | undefined, id: string): string {
  return scrubPublicText(name ?? "", 80) || scrubPublicText(id, 80);
}

/** The plain label for one saved alert kind. */
function alertLabel(id: string): string {
  return (ALERT_KIND_LABELS as Record<string, string>)[id] ?? "that event";
}

/** The platform list in the platform labels the app shows. */
function platformNames(platforms: readonly PlatformName[]): string {
  const labels = platforms.map((platform) => platform === "twitch" ? "Twitch" : platform === "youtube" ? "YouTube" : "Kick");
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** What a stream_update changes, composed from the call itself. Free-text values are scrubbed. */
function streamUpdatePhrase(request: StreamEditRequest, categories?: Record<string, string>): string {
  if (request.applyAll) {
    const extra = request.edits.flatMap((edit) => streamEditExtras(edit, true, categories));
    const base = `update the stream title to "${scrubPublicText(request.title, 140)}" on all platforms`;
    return extra.length > 0 ? `${base}; ${extra.join("; ")}` : base;
  }
  if (request.edits.length === 0) return "update the stream title";
  const clauses = request.edits.map((edit) => {
    const base = `${edit.platform} title to "${scrubPublicText(edit.title, 140)}"`;
    const extras = streamEditExtras(edit, false, categories);
    return extras.length > 0 ? `${base} with ${extras.join(" and ")}` : base;
  });
  return `update ${clauses.join("; ")}`;
}

/** The category and tags one edit changes, when it changes them. Edit titles are named by the caller. */
function streamEditExtras(edit: PlatformStreamDraft, withPlatform = false, categories?: Record<string, string>): string[] {
  const extras: string[] = [];
  const prefix = withPlatform ? `${edit.platform} ` : "";
  if (edit.gameId) {
    // The category is named the way the app names it — by name where the desk
    // could resolve the id, the id itself where it could not.
    const name = categories?.[`${edit.platform}:${edit.gameId}`];
    extras.push(`${prefix}category "${scrubPublicText(name ?? edit.gameId, 64)}"`);
  }
  if (edit.tags && edit.tags.length > 0) {
    extras.push(`${prefix}tags ${edit.tags.map((tag) => `"${scrubPublicText(tag, 25)}"`).join(", ")}`);
  }
  return extras;
}

export function timeoutPhrase(seconds: number): string {
  if (seconds % 86_400 === 0) return count(seconds / 86_400, "day");
  if (seconds % 3_600 === 0) return count(seconds / 3_600, "hour");
  if (seconds % 60 === 0) return count(seconds / 60, "minute");
  return count(seconds, "second");
}

function count(value: number, unit: string): string {
  return value === 1 ? `1 ${unit}` : `${value} ${unit}s`;
}

/** A total duration in plain words: "2 hours 5 minutes", "7 minutes", "under a minute". */
function durationPhrase(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return "under a minute";
  const minutes = Math.round(whole / 60);
  if (minutes < 60) return count(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? count(hours, "hour") : `${count(hours, "hour")} ${count(rest, "minute")}`;
}

/**
 * One highlights action that names a run by id. The id is shape-checked here;
 * the server resolves it against the saved runs before the dialog and again at
 * dispatch. A call with any other key is refused.
 */
function planHighlightsRunTool(tool: "highlights_run_cancel" | "highlights_run_retry" | "highlights_run_discard" | "highlights_review_render" | "highlights_review_approve" | "highlights_review_reject" | "highlights_propose_selection" | "highlights_titles_draft" | "highlights_export" | "highlights_publish", row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "runId");
  if (extra.length > 0) return refusedAction();
  const runId = safeId(row.runId);
  if (runId === "refused") return refusedAction();
  if (!runId) return incompleteAction("That run could not be found.");
  return { ok: true, call: { tool, runId } };
}

/**
 * Start a run on one source from the recordings listing, or on one archived
 * session. Exactly one of `sourceId` or `sessionId` is accepted; both or
 * neither refuse. The compilation form takes an ordered `sources` list of
 * source ids and session ids instead (#753 MS-8), with an optional explicit
 * duplicate-VOD confirmation. The ids are shape-checked here and resolved
 * server-side against the listing / the sessions at both checkpoints, so no
 * filesystem path is ever an argument.
 */
function planHighlightsRunStart(row: Record<string, unknown>): ActionPlan {
  if (row.sources !== undefined) {
    const extra = Object.keys(row).filter((key) => key !== "sources" && key !== "confirmDuplicateVod");
    if (extra.length > 0) return refusedAction();
    if (row.sourceId !== undefined || row.sessionId !== undefined) {
      return incompleteAction("Name either one source or an ordered list of sources, not both.");
    }
    if (!Array.isArray(row.sources)) return incompleteAction("Name the streams to compile, in order.");
    const sources: string[] = [];
    for (const item of row.sources) {
      if (typeof item !== "string") return incompleteAction("Name each stream by its source id or session id.");
      const ref = item.trim();
      if (!ref) return incompleteAction("Name each stream by its source id or session id.");
      if (!/^\d+$/.test(ref) && !MCP_HIGHLIGHTS_SOURCE_ID.test(ref)) {
        return incompleteAction("Name each stream by its source id or session id.");
      }
      if (!sources.includes(ref)) sources.push(ref);
    }
    if (sources.length === 0) return incompleteAction("Choose at least one stream to compile.");
    if (row.confirmDuplicateVod !== undefined && typeof row.confirmDuplicateVod !== "boolean") {
      return incompleteAction("confirmDuplicateVod must be true or false.");
    }
    return {
      ok: true,
      call: { tool: "highlights_run_start", sources, ...(row.confirmDuplicateVod === true ? { confirmDuplicateVod: true } : {}) },
    };
  }
  const extra = Object.keys(row).filter((key) => key !== "sourceId" && key !== "sessionId");
  if (extra.length > 0) return refusedAction();
  const hasSourceId = row.sourceId !== undefined;
  const hasSessionId = row.sessionId !== undefined;
  if (hasSourceId === hasSessionId) {
    return incompleteAction("Name exactly one of a source id or a session id to start a highlights run.");
  }
  if (hasSourceId) {
    const sourceId = safeId(row.sourceId);
    if (sourceId === "refused") return refusedAction();
    if (!sourceId) return incompleteAction("That recording is not in the recordings folder.");
    return { ok: true, call: { tool: "highlights_run_start", sourceId } };
  }
  const sessionId = safeId(row.sessionId);
  if (sessionId === "refused") return refusedAction();
  if (!sessionId) return incompleteAction("That session could not be found.");
  return { ok: true, call: { tool: "highlights_run_start", sessionId } };
}

/** Start the review, with the optional title lines the review screen edits. */
function planHighlightsReviewStart(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "runId" && key !== "reelTitleLine" && key !== "vodTitleLine");
  if (extra.length > 0) return refusedAction();
  const runId = safeId(row.runId);
  if (runId === "refused") return refusedAction();
  if (!runId) return incompleteAction("That run could not be found.");
  const call: McpCall = { tool: "highlights_review_start", runId };
  if (row.reelTitleLine !== undefined) {
    if (typeof row.reelTitleLine !== "string") return incompleteAction("The reel title line must be text.");
    call.reelTitleLine = scrubPublicText(row.reelTitleLine, MCP_HIGHLIGHTS_TITLE_LINE_MAX);
  }
  if (row.vodTitleLine !== undefined) {
    if (typeof row.vodTitleLine !== "string") return incompleteAction("The VOD title line must be text.");
    call.vodTitleLine = scrubPublicText(row.vodTitleLine, MCP_HIGHLIGHTS_TITLE_LINE_MAX);
  }
  return { ok: true, call };
}

/**
 * Generate the two thumbnail options from the two title lines. No path
 * argument exists: the app renders without a logo when none was chosen, so a
 * tool call cannot name one. Equal lines are refused here, the app's own rule.
 */
function planHighlightsThumbnailGenerate(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "runId" && key !== "reelTitleLine" && key !== "vodTitleLine");
  if (extra.length > 0) return refusedAction();
  const runId = safeId(row.runId);
  if (runId === "refused") return refusedAction();
  if (!runId) return incompleteAction("That run could not be found.");
  if (typeof row.reelTitleLine !== "string" || typeof row.vodTitleLine !== "string") {
    return incompleteAction("The reel and VOD title lines are required.");
  }
  const reelTitleLine = scrubPublicText(row.reelTitleLine, MCP_HIGHLIGHTS_TITLE_LINE_MAX);
  const vodTitleLine = scrubPublicText(row.vodTitleLine, MCP_HIGHLIGHTS_TITLE_LINE_MAX);
  if (!reelTitleLine || !vodTitleLine) return incompleteAction("The reel and VOD title lines are required.");
  if (foldTitleLine(reelTitleLine) === foldTitleLine(vodTitleLine)) return incompleteAction("The reel and VOD titles must be different.");
  return { ok: true, call: { tool: "highlights_thumbnail_generate", runId, reelTitleLine, vodTitleLine } };
}

/** Persist one of the two generated thumbnail options, for the reel or for one source's VOD (#753 MS-8). */
function planHighlightsThumbnailChoose(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "runId" && key !== "option" && key !== "target" && key !== "sourceKey");
  if (extra.length > 0) return refusedAction();
  const runId = safeId(row.runId);
  if (runId === "refused") return refusedAction();
  if (!runId) return incompleteAction("That run could not be found.");
  if (row.option !== "option-a" && row.option !== "option-b") return incompleteAction("Choose option-a or option-b.");
  const target = row.target === undefined ? "reel" : row.target;
  if (target !== "reel" && target !== "vod") return incompleteAction("Choose the reel thumbnail or a stream's VOD thumbnail.");
  if (target === "reel") {
    if (row.sourceKey !== undefined) return incompleteAction("A source key only applies to a VOD thumbnail.");
    return { ok: true, call: { tool: "highlights_thumbnail_choose", runId, option: row.option, target: "reel" } };
  }
  if (row.sourceKey === undefined) {
    return { ok: true, call: { tool: "highlights_thumbnail_choose", runId, option: row.option, target: "vod" } };
  }
  const sourceKey = safeId(row.sourceKey);
  if (sourceKey === "refused") return refusedAction();
  if (!sourceKey) return incompleteAction("Name the stream the VOD thumbnail is for.");
  return { ok: true, call: { tool: "highlights_thumbnail_choose", runId, option: row.option, target: "vod", sourceKey } };
}

/**
 * Replace a run's ordered picks, named by candidate ids. The ids are
 * shape-checked here and resolved server-side against that run's shortlist at
 * both checkpoints. An empty list clears the picks, the app's own save
 * semantics. A repeated candidate is refused: a reel is an ordered set, and a
 * duplicate would render the same range twice.
 */
function planHighlightsSelectionSave(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "runId" && key !== "candidateIds");
  if (extra.length > 0) return refusedAction();
  const runId = safeId(row.runId);
  if (runId === "refused") return refusedAction();
  if (!runId) return incompleteAction("That run could not be found.");
  if (!Array.isArray(row.candidateIds)) return incompleteAction("Name the candidates to pick, in order.");
  const candidateIds: string[] = [];
  for (const item of row.candidateIds) {
    if (typeof item !== "string" || !MCP_HIGHLIGHTS_CANDIDATE_ID.test(item)) {
      return incompleteAction("Name the candidates to pick by their ids, in order.");
    }
    if (candidateIds.includes(item)) return incompleteAction("A candidate can be picked once.");
    candidateIds.push(item);
  }
  return { ok: true, call: { tool: "highlights_selection_save", runId, candidateIds } };
}

/**
 * Save a run's current picks to the compilation pool (#753 MS-8). The run id
 * is shape-checked; its pick list is the run's own saved selection, never an
 * argument. Collection ids tag the new entries and are shape-checked here;
 * whether they exist is the app's own question, and the service tags with
 * whatever it is given.
 */
function planHighlightsPoolSave(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "runId" && key !== "collectionIds");
  if (extra.length > 0) return refusedAction();
  const runId = safeId(row.runId);
  if (runId === "refused") return refusedAction();
  if (!runId) return incompleteAction("That run could not be found.");
  if (row.collectionIds !== undefined && !Array.isArray(row.collectionIds)) {
    return incompleteAction("Name the collections as a list of ids.");
  }
  const collectionIds: string[] = [];
  for (const item of Array.isArray(row.collectionIds) ? row.collectionIds : []) {
    const id = safeId(item);
    if (id === "refused") return refusedAction();
    if (!id) return incompleteAction("Name each collection by its id.");
    if (!collectionIds.includes(id)) collectionIds.push(id);
    if (collectionIds.length > MCP_HIGHLIGHTS_COLLECTIONS_MAX) {
      return incompleteAction(`A pool save tags at most ${MCP_HIGHLIGHTS_COLLECTIONS_MAX} collections.`);
    }
  }
  return { ok: true, call: { tool: "highlights_pool_save", runId, collectionIds } };
}

/** Remove one pool entry or one collection (#753 MS-8). Exactly one id is accepted. */
function planHighlightsPoolRemove(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "poolId" && key !== "collectionId");
  if (extra.length > 0) return refusedAction();
  const hasPool = row.poolId !== undefined;
  const hasCollection = row.collectionId !== undefined;
  if (hasPool === hasCollection) return incompleteAction("Name exactly one saved moment or collection to remove.");
  if (hasPool) {
    const poolId = safeId(row.poolId);
    if (poolId === "refused") return refusedAction();
    if (!poolId) return incompleteAction("That saved moment could not be found.");
    return { ok: true, call: { tool: "highlights_pool_remove", poolId } };
  }
  const collectionId = safeId(row.collectionId);
  if (collectionId === "refused") return refusedAction();
  if (!collectionId) return incompleteAction("That collection could not be found.");
  return { ok: true, call: { tool: "highlights_pool_remove", collectionId } };
}

/** Assemble a compilation from pool entry ids (#753 MS-8). The ids are shape-checked; the app resolves them. */
function planHighlightsCompilationStart(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "entryIds");
  if (extra.length > 0) return refusedAction();
  if (!Array.isArray(row.entryIds)) return incompleteAction("Choose at least one saved moment to compile.");
  const entryIds: string[] = [];
  for (const item of row.entryIds) {
    const id = safeId(item);
    if (id === "refused") return refusedAction();
    if (!id) return incompleteAction("Name each saved moment by its id.");
    if (!entryIds.includes(id)) entryIds.push(id);
  }
  if (entryIds.length === 0) return incompleteAction("Choose at least one saved moment to compile.");
  if (entryIds.length > 500) return incompleteAction("That is too many saved moments for one compilation.");
  return { ok: true, call: { tool: "highlights_compilation_start", entryIds } };
}

/**
 * Replace the channel's AI preferences (#633). The whole document is replaced
 * each call; an empty string clears it. The value is content, stored verbatim,
 * so it is deliberately not scrubbed or trimmed here. A write past the app's
 * 10,000-character cap is refused with a sentence that names the limit rather
 * than silently truncated: the normalizer cap is the backstop for every other
 * write path, and the agent is told the truth about its own call.
 */
function planHighlightsPreferencesSave(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "aiPreferences");
  if (extra.length > 0) return refusedAction();
  if (typeof row.aiPreferences !== "string") return incompleteAction("The AI preferences must be text.");
  if (row.aiPreferences.length > HIGHLIGHTS_AI_PREFERENCES_MAX) {
    return incompleteAction(`The AI preferences are limited to ${HIGHLIGHTS_AI_PREFERENCES_MAX.toLocaleString("en-US")} characters.`);
  }
  return { ok: true, call: { tool: "highlights_preferences_save", aiPreferences: row.aiPreferences } };
}

/**
 * The two non-path Highlights settings a save accepts. At least one field is
 * required. The lead-in skip is a finite number of seconds, zero or more, and
 * no more than the app's own stored maximum; the app truncates a fraction to
 * whole seconds, and this layer does the same so the sentence names what will
 * be stored. The auto-prepare toggle is a boolean. Folder fields are not
 * accepted at all.
 */
function planHighlightsSettingsSave(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "leadInSkipSec" && key !== "autoPrepare");
  if (extra.length > 0) return refusedAction();
  const fields: Partial<McpHighlightsSettingsSaveCall> = {};
  if (row.leadInSkipSec !== undefined) {
    if (typeof row.leadInSkipSec !== "number" || !Number.isFinite(row.leadInSkipSec) || row.leadInSkipSec < 0) {
      return incompleteAction("Enter the lead-in skip as a number of seconds, zero or more.");
    }
    if (row.leadInSkipSec > HIGHLIGHTS_LEAD_IN_SKIP_MAX) {
      return incompleteAction(`The lead-in skip is limited to ${HIGHLIGHTS_LEAD_IN_SKIP_MAX.toLocaleString("en-US")} seconds.`);
    }
    fields.leadInSkipSec = Math.trunc(row.leadInSkipSec);
  }
  if (row.autoPrepare !== undefined) {
    if (typeof row.autoPrepare !== "boolean") return refusedAction();
    fields.autoPrepare = row.autoPrepare;
  }
  if (Object.keys(fields).length === 0) return incompleteAction("Choose a Highlight setting to change.");
  return { ok: true, call: { tool: "highlights_settings_save", ...fields } };
}

/**
 * One thumbnail style profile save or clear. The target picks the Reel or VOD
 * profile, and the whole profile is a patch the server merges over the saved
 * one before the app's sanitizer runs. A null profile clears that format's
 * profile. File paths are not accepted at any depth: a custom font file, the
 * logo image, and a panel image are set in the app, and the read reports only
 * whether one is set.
 */
function planThumbnailStyleSave(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "target" && key !== "profile");
  if (extra.length > 0) return refusedAction();
  if (row.target !== "reel" && row.target !== "vod") {
    return incompleteAction("Choose the Reel or VOD thumbnail style profile.");
  }
  if (!Object.prototype.hasOwnProperty.call(row, "profile")) {
    return incompleteAction("Give the profile to save, or null to clear it.");
  }
  if (row.profile === null) {
    return { ok: true, call: { tool: "thumbnail_style_save", target: row.target, profile: null } };
  }
  const profile = jsonObject(row.profile);
  if (!profile) return refusedAction();
  const pathProblem = thumbnailStylePathProblem(profile);
  if (pathProblem) return incompleteAction(pathProblem);
  return { ok: true, call: { tool: "thumbnail_style_save", target: row.target, profile } };
}

/** The sentence a path-bearing thumbnail profile is refused with, or null when it carries none. */
function thumbnailStylePathProblem(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const problem = thumbnailStylePathProblem(item);
      if (problem) return problem;
    }
    return null;
  }
  const row = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(row, "path")) return THUMBNAIL_PATH_REFUSAL;
  // A file font and an image panel fill are path-bearing modes even when the
  // caller left the path itself out.
  if (row.kind === "file" || row.kind === "image") return THUMBNAIL_PATH_REFUSAL;
  for (const item of Object.values(row)) {
    const problem = thumbnailStylePathProblem(item);
    if (problem) return problem;
  }
  return null;
}

const THUMBNAIL_PATH_REFUSAL = "A thumbnail profile's file paths are set in the app; this tool does not accept or report them.";

/**
 * An agent's work for one judgment step (#539): `highlights_proposal_submit`
 * lands it for a step the run is parked on, and `highlights_proposal_revise`
 * replaces the agent's own landed work. Both take the same content, so one
 * planner shapes both: the ordered candidate ids for selection, and the
 * title and thumbnail lines for titling.
 *
 * The planner shapes and bounds; it judges nothing about the content. Every
 * line is scrubbed and cut to the artifact's own line bound (the engine
 * caps a line, it never refuses one), and whether the content is any good is
 * left to the shared validator the service runs on the shaped content,
 * exactly as it runs on a model's reply. A repeated candidate and more lines
 * than the artifact keeps in a list are refused here, with a sentence,
 * because no validator verdict could tell the agent what to change more
 * plainly. The pick-count limit is not judged here: a compilation with a
 * soft duration target may hold more picks than a single reel's cap (#753
 * MS-8, Q9), and the run's own preflight applies the limit its sources and
 * target define. The count is what keeps a call's accepted content, which the
 * audit record keeps, to the size the artifact itself holds.
 */
function planHighlightsProposal(
  tool: "highlights_proposal_submit" | "highlights_proposal_revise",
  row: Record<string, unknown>,
): ActionPlan {
  const step = row.step === "selection" || row.step === "titling" ? row.step : null;
  const allowed = step === "selection"
    ? ["runId", "step", "candidateIds", "spans"]
    : step === "titling"
      ? ["runId", "step", "titles", "reelThumbnailLines", "vodThumbnailLines"]
      : ["runId", "step"];
  if (Object.keys(row).some((key) => !allowed.includes(key))) return refusedAction();
  const runId = safeId(row.runId);
  if (runId === "refused") return refusedAction();
  if (!runId) return incompleteAction("That run could not be found.");
  if (!step) return incompleteAction("Name the step: selection or titling.");
  if (step === "selection") {
    const hasIds = row.candidateIds !== undefined;
    const hasSpans = row.spans !== undefined;
    if (hasIds === hasSpans) return incompleteAction("Name either candidate ids or spans, not both.");
    if (hasSpans) {
      // #938: an LLM-first agent's spans. They are shaped here and judged by
      // the same shared span validator the service runs on a model's reply. No
      // length rule lives here: 30–90s is a prompt-level guide.
      if (!Array.isArray(row.spans)) return incompleteAction("Give the spans as a list.");
      const spans: McpSelectionSpan[] = [];
      for (const item of row.spans) {
        const span = jsonObject(item);
        if (!span) return incompleteAction("Give each span a start, an end, and a reason.");
        const startSec = span.startSec;
        const endSec = span.endSec;
        if (typeof startSec !== "number" || !Number.isFinite(startSec)
          || typeof endSec !== "number" || !Number.isFinite(endSec) || endSec <= startSec) {
          return incompleteAction("Give each span a start and end in seconds, with the end after the start.");
        }
        if (typeof span.reason !== "string") return incompleteAction("Give each span a one-line reason.");
        spans.push({ startSec, endSec, reason: scrubPublicText(span.reason, 200) });
        if (spans.length > MCP_HIGHLIGHTS_PROPOSAL_PICKS_MAX) {
          return incompleteAction(`A proposal keeps at most ${MCP_HIGHLIGHTS_PROPOSAL_PICKS_MAX} picks.`);
        }
      }
      if (spans.length === 0) return incompleteAction("Name the moments to pick, in order.");
      const call: McpCall = tool === "highlights_proposal_submit"
        ? { tool: "highlights_proposal_submit", runId, step: "selection", spans }
        : { tool: "highlights_proposal_revise", runId, step: "selection", spans };
      return { ok: true, call };
    }
    if (!Array.isArray(row.candidateIds)) return incompleteAction("Name the moments to pick, in order.");
    const candidateIds: string[] = [];
    for (const item of row.candidateIds) {
      if (typeof item !== "string" || !MCP_HIGHLIGHTS_CANDIDATE_ID.test(item)) {
        return incompleteAction("Name the moments to pick by their candidate ids, in order.");
      }
      if (candidateIds.includes(item)) return incompleteAction("A candidate can be picked once.");
      candidateIds.push(item);
    }
    if (candidateIds.length === 0) return incompleteAction("Name the moments to pick, in order.");
    const call: McpCall = tool === "highlights_proposal_submit"
      ? { tool: "highlights_proposal_submit", runId, step: "selection", candidateIds }
      : { tool: "highlights_proposal_revise", runId, step: "selection", candidateIds };
    return { ok: true, call };
  }
  // Each list is capped by the lines that survive scrubbing, which are the lines the call carries on.
  const tooMany = (list: string): ActionPlan => incompleteAction(`A proposal keeps at most ${MCP_HIGHLIGHTS_PROPOSAL_LINES_MAX} ${list}.`);
  const titles = scrubbedLines(row.titles);
  if (!titles) return incompleteAction("The titles must be a list of text.");
  if (titles.length === 0) return incompleteAction("Name at least one title.");
  if (titles.length > MCP_HIGHLIGHTS_PROPOSAL_LINES_MAX) return tooMany("titles");
  const reelThumbnailLines = scrubbedLines(row.reelThumbnailLines === undefined ? [] : row.reelThumbnailLines);
  const vodThumbnailLines = scrubbedLines(row.vodThumbnailLines === undefined ? [] : row.vodThumbnailLines);
  if (!reelThumbnailLines || !vodThumbnailLines) return incompleteAction("The thumbnail lines must be a list of text.");
  if (reelThumbnailLines.length > MCP_HIGHLIGHTS_PROPOSAL_LINES_MAX) return tooMany("reel thumbnail lines");
  if (vodThumbnailLines.length > MCP_HIGHLIGHTS_PROPOSAL_LINES_MAX) return tooMany("VOD thumbnail lines");
  return { ok: true, call: { tool, runId, step: "titling", titles, reelThumbnailLines, vodThumbnailLines } };
}

/**
 * The labels a confirmation sentence shows for an agent's selection proposal
 * (#938). Candidate ids keep their ids; a span names its range, so the sentence
 * stays honest when there is no candidate list at all.
 */
function selectionProposalLabels(call: Extract<McpCall, { tool: "highlights_proposal_submit" | "highlights_proposal_revise" }>): string[] {
  if (call.step !== "selection") return [];
  if ("candidateIds" in call) return call.candidateIds;
  return call.spans.map((span) => `${Math.round(span.startSec)}s–${Math.round(span.endSec)}s`);
}

/**
 * One submitted list of lines: every entry must be text, which is scrubbed
 * and cut to the artifact's line bound. A line that scrubs to nothing is
 * dropped rather than kept as an empty title. null when the value is not a
 * list of text.
 */
function scrubbedLines(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const line = scrubPublicText(item, MCP_HIGHLIGHTS_PROPOSAL_LINE_MAX);
    if (line) out.push(line);
  }
  return out;
}

function planKnown(name: string, row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  if (name === "sound_timer_test") return idCall("sound_timer_test", row, "id", "That sound timer is not saved.");
  if (
    name === "tts_skip" ||
    name === "tts_pause" ||
    name === "tts_resume" ||
    name === "alert_skip" ||
    name === "alert_clear" ||
    name === "highlights_marker" ||
    name === "actions_panic" ||
    name === "bot_start" ||
    name === "bot_stop" ||
    name === "bot_restart" ||
    name === "audit_export" ||
    name === "polls_end" ||
    name === "polls_cancel"
  ) {
    if (Object.keys(row).length > 0) return { ok: false, refused: true, message: "That call is refused." };
    return { ok: true, call: { tool: name } };
  }
  if (name === "chat_send") return planChat(row);
  if (name === "chat_send_self") return planChatSelf(row);
  if (name === "chat_pin") return planChatPin(row);
  if (name === "chat_unpin") return planChatUnpin(row);
  if (name === "tts_speak") return planSpeak(row);
  if (name === "layout_show") return idCall("layout_show", row, "layoutId", "That layout is not saved.");
  if (name === "redeem_test") return idCall("redeem_test", row, "rewardId", "That redeem is not in the app.");
  if (name === "redeem_create") return planRedeemCreate(row);
  if (name === "redeem_update") return planRedeemUpdate(row);
  if (name === "redeem_set_enabled") return planRedeemSetEnabled(row);
  if (name === "action_trigger") return idCall("action_trigger", row, "ruleId", "That action is not saved.");
  if (name === "actions_set_enabled") return planActionToggle(row);
  if (name === "command_set_enabled") return planBotToggle("command_set_enabled", row, actionCommand);
  if (name === "timer_set_enabled") return planBotToggle("timer_set_enabled", row, botTimerName);
  if (name === "moderate_delete" || name === "moderate_ban" || name === "moderate_unban") return planModerate(name, row);
  if (name === "moderate_timeout") return planTimeout(row);
  if (name === "unban_request_resolve") return planUnbanResolve(row);
  if (name === "shield_set") return planShield(row);
  if (name === "stream_update") return planStream(row);
  if (name === "redeem_delete") return idCall("redeem_delete", row, "rewardId", "That redeem is not in the app.");
  if (name === "command_delete") return idCall("command_delete", row, "id", "That command is not saved.");
  if (name === "timer_delete") return idCall("timer_delete", row, "id", "That timer is not saved.");
  if (name === "sound_timers_delete") return idCall("sound_timers_delete", row, "id", "That sound timer is not saved.");
  if (name === "event_alerts_test") return idCall("event_alerts_test", row, "id", "That alert is not saved.");
  if (name === "actions_delete") return idCall("actions_delete", row, "id", "That action is not saved.");
  if (name === "hook_test") return idCall("hook_test", row, "id", "That hook is not saved.");
  if (name === "hook_delete") return idCall("hook_delete", row, "id", "That hook is not saved.");
  if (name === "bot_command_invoke") return planCommandInvoke(row);
  if (name === "polls_start") return planPollStart(row);
  if (name === "polls_rerun") return idCall("polls_rerun", row, "id", "That poll is not in the recent list.");
  if (name === "polls_announce" || name === "polls_graph_show") return planPollToggle(name, row);
  if (name === "polls_graph_style") return planPollGraphStyle(row);
  if (name === "layouts_scene_map_set") return planSceneMapSet(row);
  if (name === "layouts_create") return planLayoutCreate(row);
  if (name === "layouts_duplicate") return planLayoutIdTool("layouts_duplicate", row);
  if (name === "layouts_rename") return planLayoutRename(row);
  if (name === "layouts_delete") return planLayoutIdTool("layouts_delete", row);
  if (name === "widget_button") return planWidgetButton(row);
  if (name === "overlay_goal_reset") return planGoalReset(row);
  if (name === "overlay_timer_set") return planOverlayTimerSet(row);
  if (name === "ask_profiles_delete") return idCall("ask_profiles_delete", row, "id", "That Ask profile is not saved.");
  if (name === "ask_memory_clear") return idCall("ask_memory_clear", row, "id", "That Ask profile is not saved.");
  if (name === "highlights_run_start") return planHighlightsRunStart(row);
  if (name === "highlights_run_cancel" || name === "highlights_run_retry" || name === "highlights_run_discard" || name === "highlights_review_render" || name === "highlights_review_approve" || name === "highlights_review_reject" || name === "highlights_propose_selection" || name === "highlights_titles_draft" || name === "highlights_export" || name === "highlights_publish") {
    return planHighlightsRunTool(name, row);
  }
  if (name === "highlights_settings_save") return planHighlightsSettingsSave(row);
  if (name === "thumbnail_style_save") return planThumbnailStyleSave(row);
  if (name === "highlights_thumbnail_choose") return planHighlightsThumbnailChoose(row);
  if (name === "highlights_selection_save") return planHighlightsSelectionSave(row);
  if (name === "highlights_pool_save") return planHighlightsPoolSave(row);
  if (name === "highlights_pool_remove") return planHighlightsPoolRemove(row);
  if (name === "highlights_compilation_start") return planHighlightsCompilationStart(row);
  return { ok: false, refused: false, message: "That tool is not available." };
}

function idCall(
  tool: "sound_timer_test" | "sound_timers_delete" | "event_alerts_test" | "layout_show" | "redeem_test" | "action_trigger" | "redeem_delete" | "command_delete" | "timer_delete" | "actions_delete" | "hook_test" | "hook_delete" | "polls_rerun" | "ask_profiles_delete" | "ask_memory_clear",
  row: Record<string, unknown>,
  key: string,
  missing: string,
): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((item) => item !== key);
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const id = safeId(row[key]);
  if (id === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!id) return { ok: false, refused: false, message: missing };
  if (tool === "sound_timer_test" || tool === "sound_timers_delete" || tool === "event_alerts_test") return { ok: true, call: { tool, id } };
  if (tool === "layout_show") return { ok: true, call: { tool, layoutId: id } };
  if (tool === "redeem_test" || tool === "redeem_delete") return { ok: true, call: { tool, rewardId: id } };
  if (tool === "action_trigger") return { ok: true, call: { tool, ruleId: id } };
  if (tool === "actions_delete") return { ok: true, call: { tool, id } };
  return { ok: true, call: { tool, id } };
}

function planChat(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  return planChatLike("chat_send", row);
}

/**
 * A line posted AS THE STREAMER. It takes exactly what chat_send takes and
 * gets the same validation, because it is the same message and the same
 * platform set. The identity is the tool's, not an argument: the caller
 * cannot ask for the bot instead.
 */
function planChatSelf(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  return planChatLike("chat_send_self", row);
}

function planChatLike(
  tool: "chat_send" | "chat_send_self",
  row: Record<string, unknown>,
): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "text" && key !== "platforms");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.text !== "string") return { ok: false, refused: false, message: "Chat text is required." };
  const text = row.text.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!text || text.length > 500) return { ok: false, refused: false, message: "Chat text is required." };
  if (isUrl(text) || isPath(text) || containsUrl(text)) return { ok: false, refused: true, message: "That call is refused." };
  if (!Array.isArray(row.platforms) || row.platforms.length < 1 || row.platforms.length > 3) {
    return { ok: false, refused: false, message: "Name a platform: twitch, youtube, or kick." };
  }
  const platforms: PlatformName[] = [];
  for (const item of row.platforms) {
    if (item !== "twitch" && item !== "youtube" && item !== "kick") {
      return { ok: false, refused: false, message: "Name a platform: twitch, youtube, or kick." };
    }
    if (!platforms.includes(item)) platforms.push(item);
  }
  return { ok: true, call: { tool, text, platforms } };
}

/** The most of an argument one command invocation takes: the same line cap chat text has. */
export const MCP_BOT_INVOKE_ARGS_MAX = 500;

/**
 * A character that breaks a line or steers a terminal has no place in a
 * command or its argument: the C0 and C1 control characters, DEL, and the
 * Unicode line and paragraph separators.
 */
function hasControlCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

/**
 * One bot command invocation (#580). Exactly three keys: a platform, a
 * command name or alias, and an optional argument string.
 *
 * The argument is agent-written text that can become part of what the bot
 * says, so it is held to what a saved reply is held to, and to more. A web
 * address or a file path anywhere in it is refused, including a path inside
 * a sentence. A control character, a newline included, is refused rather
 * than stripped. And it may not start with `!`, `/`, or `.`, so agent text
 * is never the first thing on the line the bot posts. After these screens
 * the string is changed no further: the engine receives it as it is here.
 *
 * The command name follows the loader's own rules, with two differences from
 * a saved-command edit. An empty name is an incomplete call here, not a
 * request to clear a binding. And a name the loader would fold into another
 * one (`time-out`) is refused at this layer: the caller sends the name as the
 * engine will read it. The bot checks the same thing again for a caller that
 * reaches it directly.
 */
function planCommandInvoke(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "platform" && key !== "command" && key !== "args");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (row.platform !== "twitch" && row.platform !== "youtube" && row.platform !== "kick") {
    return { ok: false, refused: false, message: "Name a platform: twitch, youtube, or kick." };
  }
  if (typeof row.command !== "string") return { ok: false, refused: false, message: "Name a bot command to run." };
  if (hasControlCharacter(row.command)) return { ok: false, refused: true, message: "That call is refused." };
  const raw = row.command.trim();
  if (!raw) return { ok: false, refused: false, message: "Name a bot command to run." };
  if (/\s/.test(raw) || isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return { ok: false, refused: true, message: "That call is refused." };
  const wanted = raw.replace(/^!+/, "").toLowerCase();
  const name = commandName(raw);
  if (!name || name !== wanted) return { ok: false, refused: true, message: "That call is refused." };
  let args: string | undefined;
  if (row.args !== undefined) {
    if (typeof row.args !== "string") return { ok: false, refused: true, message: "That call is refused." };
    if (hasControlCharacter(row.args)) return { ok: false, refused: true, message: "That call is refused." };
    const text = row.args.trim();
    if (!isTextSafe(text)) return { ok: false, refused: true, message: "That call is refused." };
    if (text.length > MCP_BOT_INVOKE_ARGS_MAX) return { ok: false, refused: false, message: `Keep the argument to ${MCP_BOT_INVOKE_ARGS_MAX} characters.` };
    if (text) args = text;
  }
  const call: McpCall = args === undefined
    ? { tool: "bot_command_invoke", platform: row.platform, command: name }
    : { tool: "bot_command_invoke", platform: row.platform, command: name, args };
  return { ok: true, call };
}

/** The full address and path screen a saved reply is held to, plus the leading characters agent text may not start a line with. */
function isTextSafe(text: string): boolean {
  if (!text) return true;
  if (isUrl(text) || isPath(text) || containsUrl(text) || containsPath(text)) return false;
  const first = text.charAt(0);
  return first !== "!" && first !== "/" && first !== ".";
}

/**
 * Pin one Twitch message. The duration is absent (pin until unpinned, the
 * app's null) or a whole number of seconds inside the Helix pin path's own
 * 30 s–1800 s window. A message id is shape-checked here; the runtime's pin
 * entry still refuses one that is not a Twitch message id.
 */
function planChatPin(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "messageId" && key !== "durationSeconds");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const messageId = messageIdOf(row.messageId);
  if (messageId === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!messageId) return { ok: false, refused: false, message: "Choose a chat message first." };
  const duration = readPinDuration(row.durationSeconds);
  if (!duration.ok) return { ok: false, refused: false, message: duration.problem };
  return { ok: true, call: { tool: "chat_pin", messageId, durationSeconds: duration.seconds } };
}

/** Unpin one Twitch message by its id. No duration: it takes the pin down. */
function planChatUnpin(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "messageId");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const messageId = messageIdOf(row.messageId);
  if (messageId === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!messageId) return { ok: false, refused: false, message: "Choose a chat message first." };
  return { ok: true, call: { tool: "chat_unpin", messageId } };
}

/**
 * A spoken line: text (required) and an optional saved voice or persona name.
 * The text gets chat_send's discipline. It is scrubbed before it is accepted,
 * so the accepted call, the confirm sentence, and the inject seam all carry
 * the same line and nothing reaches the speech path unscrubbed. The name is
 * only shape-checked here; whether it names a saved voice is the desk's read.
 */
function planSpeak(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "text" && key !== "name");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.text !== "string") return { ok: false, refused: false, message: "Speech text is required." };
  const raw = row.text.trim();
  if (!raw || raw.length > MCP_SPEECH_TEXT_MAX) return { ok: false, refused: false, message: "Speech text is required." };
  if (isUrl(raw) || isPath(raw) || containsPath(raw) || containsUrl(raw) || redact(raw) !== raw) {
    return { ok: false, refused: true, message: "That call is refused." };
  }
  const spoken = scrubPublicText(raw, MCP_SPEECH_TEXT_MAX);
  if (!spoken) return { ok: false, refused: false, message: "Speech text is required." };
  if (row.name === undefined) return { ok: true, call: { tool: "tts_speak", text: spoken } };
  const name = voiceName(row.name);
  if (name === null) return { ok: false, refused: true, message: "That call is refused." };
  return { ok: true, call: { tool: "tts_speak", text: spoken, name } };
}

/** A saved voice or persona name, or null for a shape the speech path must never receive. */
function voiceName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MCP_VOICE_NAME_MAX) return null;
  if (isUrl(trimmed) || isPath(trimmed) || containsUrl(trimmed) || redact(trimmed) !== trimmed) return null;
  // A name a public scrub would rewrite (control characters, an email, a path)
  // is not a name the saved list can hold.
  const name = scrubPublicText(trimmed, MCP_VOICE_NAME_MAX);
  return name === trimmed ? name : null;
}

function planModerate(
  tool: "moderate_delete" | "moderate_ban" | "moderate_unban",
  row: Record<string, unknown>,
): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "messageId");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const messageId = messageIdOf(row.messageId);
  if (messageId === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!messageId) return { ok: false, refused: false, message: "Choose a chat message first." };
  return { ok: true, call: { tool, messageId } };
}

function planTimeout(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "messageId" && key !== "seconds");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const messageId = messageIdOf(row.messageId);
  if (messageId === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!messageId) return { ok: false, refused: false, message: "Choose a chat message first." };
  const seconds = typeof row.seconds === "number" ? row.seconds : Number.NaN;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > TIMEOUT_LIMIT_SECONDS) {
    return { ok: false, refused: false, message: "Enter a timeout from 1 second to 14 days." };
  }
  return { ok: true, call: { tool: "moderate_timeout", messageId, seconds } };
}

/**
 * Approve or deny one pending unban request. The decision is exactly the
 * app's own two words. An optional resolution note is what Twitch shows the
 * requester with the decision, so it gets the app's 500-character cap. A
 * missing request id is incomplete; a malformed one is refused.
 */
function planUnbanResolve(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "requestId" && key !== "decision" && key !== "resolutionText");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const requestId = safeId(row.requestId);
  if (requestId === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!requestId) return { ok: false, refused: false, message: "Choose an unban request first." };
  if (row.decision !== "approved" && row.decision !== "denied") {
    return { ok: false, refused: false, message: "Choose approve or deny." };
  }
  let resolutionText: string | undefined;
  if (row.resolutionText !== undefined) {
    if (typeof row.resolutionText !== "string") return { ok: false, refused: true, message: "That call is refused." };
    const note = row.resolutionText.trim();
    if (!validResolutionText(note)) {
      return { ok: false, refused: false, message: `Resolution notes stop at ${RESOLUTION_TEXT_MAX} characters.` };
    }
    resolutionText = note || undefined;
  }
  return { ok: true, call: { tool: "unban_request_resolve", requestId, decision: row.decision, ...(resolutionText === undefined ? {} : { resolutionText }) } };
}

/**
 * Shield Mode takes exactly one boolean. A missing key, a non-boolean, or any
 * extra key is refused rather than read as "off": the call is a state change,
 * so its shape is never guessed.
 */
function planShield(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "active");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.active !== "boolean") return { ok: false, refused: true, message: "That call is refused." };
  return { ok: true, call: { tool: "shield_set", active: row.active } };
}

/** One redeem title: the scrubbed text, or why it cannot be used. */
type RedeemTitle = { ok: true; title: string } | { ok: false; reason: "refused" | "too-long" | "empty" };

/**
 * One channel reward title, scrubbed and capped the way the Redeems page's
 * create and edit forms cap it; Twitch's own limit is the same 45 characters.
 * "refused" is a URL or a path shape, "too-long" is past the cap, and "empty"
 * is text that scrubs to nothing.
 */
function redeemTitle(value: unknown): RedeemTitle {
  if (typeof value !== "string") return { ok: false, reason: "refused" };
  const raw = stripControl(value).trim();
  if (!raw) return { ok: false, reason: "empty" };
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return { ok: false, reason: "refused" };
  if (Array.from(raw).length > MCP_REDEEM_TITLE_MAX) return { ok: false, reason: "too-long" };
  const title = scrubPublicText(raw, MCP_REDEEM_TITLE_MAX);
  return title ? { ok: true, title } : { ok: false, reason: "empty" };
}

/** One reward title's planner answer, so the create and update branches read the same way. */
function plannedRedeemTitle(value: unknown): { ok: true; title: string } | { ok: false; refused: boolean; message: string } {
  const parsed = redeemTitle(value);
  if (parsed.ok) return parsed;
  if (parsed.reason === "refused") return refusedAction();
  if (parsed.reason === "too-long") return incompleteAction(`Keep the reward title to ${MCP_REDEEM_TITLE_MAX} characters.`);
  return incompleteAction("Enter a reward title.");
}

/** A channel reward cost: a whole number between 1 and the Helix client's own bound. */
function redeemCost(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MCP_REDEEM_COST_MAX) return null;
  return value;
}

/** What a cost outside the bound is answered, the way the Helix client words its own refusal. */
const REDEEM_COST_MESSAGE = `Enter a cost from 1 to ${MCP_REDEEM_COST_MAX.toLocaleString("en-US")}.`;

/**
 * A channel reward prompt: scrubbed text, or why it cannot be used. Empty is
 * returned as an empty prompt, because a new reward may have none; an update
 * treats empty as the platform's clear refusal instead.
 */
function redeemPrompt(value: unknown): { ok: true; prompt: string } | { ok: false; refused: boolean; message: string } {
  if (typeof value !== "string") return refusedAction();
  const raw = stripControl(value).trim();
  if (!raw) return { ok: true, prompt: "" };
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
  if (Array.from(raw).length > REDEEM_PROMPT_MAX) {
    return incompleteAction(`Keep the prompt to ${REDEEM_PROMPT_MAX} characters.`);
  }
  const prompt = scrubPublicText(raw, REDEEM_PROMPT_MAX);
  return { ok: true, prompt };
}

/** A channel reward cooldown in whole seconds: 0 turns it off. */
function redeemCooldown(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > REDEEM_COOLDOWN_MAX) return null;
  return value;
}

/** What a cooldown outside the bound is answered, the way the editor words it. */
const REDEEM_COOLDOWN_MESSAGE = `Cooldown is a whole number of seconds from 0 to ${REDEEM_COOLDOWN_MAX}. 0 turns it off.`;

/**
 * One new channel reward. The app's create entry takes a title and a cost,
 * and optionally a prompt and a cooldown; nothing else. An empty prompt means
 * the new reward starts with none. No image is offered: the app has no upload
 * path for one (see the run report).
 */
function planRedeemCreate(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "title" && key !== "cost" && key !== "prompt" && key !== "cooldownSec");
  if (extra.length > 0) return refusedAction();
  const title = plannedRedeemTitle(row.title);
  if (!title.ok) return title;
  const cost = redeemCost(row.cost);
  if (cost === null) return incompleteAction(REDEEM_COST_MESSAGE);
  const call: { tool: "redeem_create"; title: string; cost: number; prompt?: string; cooldownSec?: number } = {
    tool: "redeem_create",
    title: title.title,
    cost,
  };
  if (row.prompt !== undefined) {
    const prompt = redeemPrompt(row.prompt);
    if (!prompt.ok) return prompt;
    if (prompt.prompt) call.prompt = prompt.prompt;
  }
  if (row.cooldownSec !== undefined) {
    const cooldownSec = redeemCooldown(row.cooldownSec);
    if (cooldownSec === null) return incompleteAction(REDEEM_COOLDOWN_MESSAGE);
    if (cooldownSec > 0) call.cooldownSec = cooldownSec;
  }
  return { ok: true, call };
}

/**
 * One redeem edit. Only the fields the caller provided are present, so the
 * server hands the desk exactly those and every other saved value survives. A
 * call with none of the patch fields is incomplete, never a no-op. An empty
 * prompt is refused: Twitch's update ignores it rather than clearing the
 * saved prompt, and this surface never reports a change that did not happen.
 */
function planRedeemUpdate(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter(
    (key) => key !== "id" && key !== "title" && key !== "cost" && key !== "enabled" && key !== "prompt" && key !== "cooldownSec",
  );
  if (extra.length > 0) return refusedAction();
  const id = safeId(row.id);
  if (id === "refused") return refusedAction();
  if (!id) return incompleteAction("That redeem is not in the app.");
  const fields: Partial<{ title: string; cost: number; enabled: boolean; prompt: string; cooldownSec: number }> = {};
  if (row.title !== undefined) {
    const title = plannedRedeemTitle(row.title);
    if (!title.ok) return title;
    fields.title = title.title;
  }
  if (row.cost !== undefined) {
    const cost = redeemCost(row.cost);
    if (cost === null) return incompleteAction(REDEEM_COST_MESSAGE);
    fields.cost = cost;
  }
  if (row.enabled !== undefined) {
    if (typeof row.enabled !== "boolean") return refusedAction();
    fields.enabled = row.enabled;
  }
  if (row.prompt !== undefined) {
    const prompt = redeemPrompt(row.prompt);
    if (!prompt.ok) return prompt;
    if (!prompt.prompt) return incompleteAction(REDEEM_PROMPT_CLEAR_REFUSAL);
    fields.prompt = prompt.prompt;
  }
  if (row.cooldownSec !== undefined) {
    const cooldownSec = redeemCooldown(row.cooldownSec);
    if (cooldownSec === null) return incompleteAction(REDEEM_COOLDOWN_MESSAGE);
    fields.cooldownSec = cooldownSec;
  }
  if (Object.keys(fields).length === 0) return incompleteAction("Choose a title, a cost, enabled, a prompt, or a cooldown.");
  return { ok: true, call: { tool: "redeem_update", id, ...fields } };
}

/** A redeem's on/off switch: exactly the id and one boolean, never a guessed state. */
function planRedeemSetEnabled(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "id" && key !== "enabled");
  if (extra.length > 0) return refusedAction();
  const id = safeId(row.id);
  if (id === "refused") return refusedAction();
  if (!id) return incompleteAction("That redeem is not in the app.");
  if (typeof row.enabled !== "boolean") return refusedAction();
  return { ok: true, call: { tool: "redeem_set_enabled", id, enabled: row.enabled } };
}

/**
 * The rule-level keys actions_save accepts. Anything else is refused, the
 * same strictness the other guarded tools apply.
 */
const ACTION_RULE_KEYS = [
  "id",
  "name",
  "kinds",
  "platforms",
  "providers",
  "command",
  "rewardTitle",
  "minMinor",
  "currency",
  "cooldownMs",
  "userCooldownMs",
  "allowTest",
  "enabled",
  "steps",
] as const;

/** One pair of cooldown bounds: 0 to 24 hours, the loader's own clamp. */
const ACTION_COOLDOWN_MAX = 86_400_000;
const ACTION_NAME_MAX = 80;
const ACTION_TEXT_MAX = 450;
const ACTION_PATH_MAX = 500;
const ACTION_URL_MAX = 300;

const ACTION_STEP_TYPES = ["chat", "sound", "alert", "webhook", "tts"] as const;
type ActionStepType = (typeof ACTION_STEP_TYPES)[number];

const ACTION_STEP_KEYS: Record<ActionStepType, readonly string[]> = {
  chat: ["id", "type", "text", "platforms"],
  sound: ["id", "type", "path", "volume"],
  alert: ["id", "type", "title", "durationMs", "path", "volume"],
  webhook: ["id", "type", "url", "method", "body"],
  tts: ["id", "type", "text"],
};

/** A planner outcome for the new actions tools, so each branch reads the same way. */
type ActionPlan =
  | { ok: true; call: McpCall }
  | { ok: false; refused: boolean; message: string };

function refusedAction(): { ok: false; refused: true; message: string } {
  return { ok: false, refused: true, message: "That call is refused." };
}

function incompleteAction(message: string): { ok: false; refused: false; message: string } {
  return { ok: false, refused: false, message };
}

/** The actions on/off switch takes exactly one boolean, never a guessed state. */
function planActionToggle(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "enabled");
  if (extra.length > 0) return refusedAction();
  if (typeof row.enabled !== "boolean") return refusedAction();
  return { ok: true, call: { tool: "actions_set_enabled", enabled: row.enabled } };
}

/**
 * One action rule to create or edit. Shape only: the planner never reads the
 * saved rules. `id` present means edit and absent means create, which is the
 * same distinction the server validates against the desk state before it
 * shows the dialog.
 */
function planActionsSave(row: Record<string, unknown>): ActionPlan {
  for (const key of Object.keys(row)) {
    if (!(ACTION_RULE_KEYS as readonly string[]).includes(key)) return refusedAction();
  }
  let id: string | undefined;
  if (row.id !== undefined) {
    const parsed = safeId(row.id);
    if (parsed === "refused" || !parsed) return refusedAction();
    id = parsed;
  }
  let name: string | undefined;
  if (row.name !== undefined) {
    const parsed = actionRuleName(row.name);
    if (parsed === "refused") return refusedAction();
    if (!parsed) return incompleteAction("Every action needs a name.");
    name = parsed;
  } else if (id === undefined) {
    return incompleteAction("Every action needs a name.");
  }

  const fields: Partial<McpActionSaveCall> = {};
  if (row.kinds !== undefined) {
    const parsed = actionMembers<StreamEventKind>(row.kinds, STREAM_EVENT_KINDS);
    if (!parsed.ok) return parsed;
    fields.kinds = parsed.values;
  }
  if (row.platforms !== undefined) {
    const parsed = actionMembers<McpActionPlatform>(row.platforms, ACTION_PLATFORMS);
    if (!parsed.ok) return parsed;
    fields.platforms = parsed.values;
  }
  if (row.providers !== undefined) {
    const parsed = actionMembers<McpActionProvider>(row.providers, ACTION_PROVIDERS);
    if (!parsed.ok) return parsed;
    fields.providers = parsed.values;
  }
  if (row.command !== undefined) {
    const parsed = actionCommand(row.command);
    if (parsed === "refused") return refusedAction();
    fields.command = parsed;
  }
  if (row.rewardTitle !== undefined) {
    const parsed = actionRewardTitle(row.rewardTitle);
    if (parsed === "refused") return refusedAction();
    fields.rewardTitle = parsed;
  }

  // minMinor and currency are one pair, the way the loader couples them.
  if (row.minMinor !== undefined) {
    if (row.minMinor === null) {
      if (row.currency !== undefined) return incompleteAction("Currency is only used with a minimum amount.");
      fields.minMinor = null;
    } else {
      if (typeof row.minMinor !== "number" || !Number.isInteger(row.minMinor) || row.minMinor < 0) {
        return incompleteAction("Minimum amount must be a whole number.");
      }
      const currency = actionCurrency(row.currency);
      if (currency === "missing") return incompleteAction("A minimum amount needs a currency, such as USD or BITS.");
      if (currency === "refused") return incompleteAction("Enter a currency code of 3 to 8 letters.");
      fields.minMinor = row.minMinor;
      fields.currency = currency;
    }
  } else if (row.currency !== undefined) {
    return incompleteAction("Currency is only used with a minimum amount.");
  }

  for (const key of ["cooldownMs", "userCooldownMs"] as const) {
    if (row[key] === undefined) continue;
    const value = row[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > ACTION_COOLDOWN_MAX) {
      return incompleteAction("Enter a cooldown from 0 to 24 hours.");
    }
    fields[key] = value;
  }
  for (const key of ["allowTest", "enabled"] as const) {
    if (row[key] === undefined) continue;
    if (typeof row[key] !== "boolean") return refusedAction();
    fields[key] = row[key];
  }

  if (row.steps !== undefined) {
    const parsed = planActionSteps(row.steps);
    if (!parsed.ok) return parsed;
    fields.steps = parsed.steps;
  } else if (id === undefined) {
    return incompleteAction("An action needs at least one step.");
  }

  const call: McpActionSaveCall = { tool: "actions_save", ...fields };
  if (id !== undefined) call.id = id;
  if (name !== undefined) call.name = name;
  return { ok: true, call };
}

/** A rule name: scrubbed to the loader's cap, and never URL- or path-shaped. */
function actionRuleName(value: unknown): string {
  if (typeof value !== "string") return "refused";
  const raw = stripControl(value).trim();
  if (!raw) return "";
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return "refused";
  return scrubPublicText(raw, ACTION_NAME_MAX);
}

/** A reward title: up to the loader's cap, and never URL- or path-shaped. May be empty. */
function actionRewardTitle(value: unknown): string {
  if (typeof value !== "string") return "refused";
  const raw = stripControl(value).trim();
  if (!raw) return "";
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return "refused";
  if (Array.from(raw).length > ACTION_NAME_MAX) return "refused";
  return scrubPublicText(raw, ACTION_NAME_MAX);
}

/**
 * A single command name under the loader's own rules: no leading !, lower
 * case, letters, digits, and underscores. Whitespace, a URL, a path, or any
 * character the loader would silently drop is refused instead. Empty is a
 * real value: it clears a command binding on edit.
 */
function actionCommand(value: unknown): string {
  if (typeof value !== "string") return "refused";
  const raw = stripControl(value).trim();
  if (!raw) return "";
  if (/\s/.test(raw) || isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return "refused";
  const wanted = raw.replace(/^!+/, "").toLowerCase();
  const name = commandName(raw);
  if (!name || name !== wanted) return "refused";
  return name;
}

/** A three-to-eight-letter currency, upper-cased. Missing and refused are told apart. */
function actionCurrency(value: unknown): string {
  if (value === undefined) return "missing";
  if (typeof value !== "string") return "refused";
  const currency = value.trim().toUpperCase();
  return /^[A-Z]{3,8}$/.test(currency) ? currency : "refused";
}

/** A deduped list whose every member is one of `allowed`. Order is kept. */
function actionMembers<T extends string>(
  value: unknown,
  allowed: readonly T[],
): { ok: true; values: T[] } | { ok: false; refused: boolean; message: string } {
  if (!Array.isArray(value)) return refusedAction();
  const values: T[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !(allowed as readonly string[]).includes(item)) {
      return incompleteAction(`Choose one of: ${allowed.join(", ")}.`);
    }
    if (!values.includes(item as T)) values.push(item as T);
  }
  return { ok: true, values };
}

/** One free-text step field: non-empty, inside the cap, no URL or path anywhere. */
function actionStepText(value: unknown, missing: string): { ok: true; text: string } | { ok: false; refused: boolean; message: string } {
  if (typeof value !== "string") return refusedAction();
  const raw = stripControl(value).trim();
  if (!raw) return incompleteAction(missing);
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
  if (Array.from(raw).length > ACTION_TEXT_MAX) return incompleteAction(`Keep the text to ${ACTION_TEXT_MAX} characters.`);
  const text = scrubPublicText(raw, ACTION_TEXT_MAX);
  return text ? { ok: true, text } : incompleteAction(missing);
}

/** A media path: non-empty, inside the cap, control characters dropped. The server checks reuse. */
function actionMediaPath(value: unknown, missing: string): { ok: true; path: string } | { ok: false; refused: boolean; message: string } {
  if (typeof value !== "string") return refusedAction();
  const path = stripControl(value).trim();
  if (!path) return incompleteAction(missing);
  if (Array.from(path).length > ACTION_PATH_MAX) return incompleteAction(`Keep the file path to ${ACTION_PATH_MAX} characters.`);
  return { ok: true, path };
}

/** A step volume: absent and null both mean the app's saved default. */
function actionVolume(value: unknown): { ok: true; value: number | null } | { ok: false; refused: boolean; message: string } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    return incompleteAction("Volume must be between 0 and 1.");
  }
  return { ok: true, value };
}

/**
 * One to five steps, every key strict per type. The step id is optional: when
 * absent it is `<type>-<position>` (1-based), deduped. A provided id is
 * validated like any other id, and two steps may not share one.
 */
function planActionSteps(value: unknown): { ok: true; steps: McpActionStep[] } | { ok: false; refused: boolean; message: string } {
  if (!Array.isArray(value)) return refusedAction();
  if (value.length === 0) return incompleteAction("An action needs at least one step.");
  if (value.length > STEP_CAP) return incompleteAction(`An action can have up to ${STEP_CAP} steps.`);
  const used = new Set<string>();
  const steps: McpActionStep[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const parsed = planActionStep(value[index], index + 1, used);
    if (!parsed.ok) return parsed;
    steps.push(parsed.step);
  }
  return { ok: true, steps };
}

function planActionStep(
  value: unknown,
  position: number,
  used: Set<string>,
): { ok: true; step: McpActionStep } | { ok: false; refused: boolean; message: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return refusedAction();
  const row = value as Record<string, unknown>;
  // The runner never dispatches a feature step, and there is no closed set of
  // feature names to allowlist, so this batch refuses the kind plainly.
  if (row.type === "feature") return incompleteAction("Feature steps cannot be created through this tool yet.");
  if (typeof row.type !== "string" || !(ACTION_STEP_TYPES as readonly string[]).includes(row.type)) return refusedAction();
  const type = row.type as ActionStepType;
  for (const key of Object.keys(row)) {
    if (!ACTION_STEP_KEYS[type].includes(key)) return refusedAction();
  }

  let id: string | undefined;
  if (row.id !== undefined) {
    const parsed = safeId(row.id);
    if (parsed === "refused" || !parsed) return refusedAction();
    id = parsed;
  }
  let stepId = id ?? `${type}-${position}`;
  if (id !== undefined && used.has(id)) return incompleteAction("Two steps cannot share the same id.");
  if (id === undefined) {
    let suffix = 2;
    while (used.has(stepId)) {
      stepId = `${type}-${position}-${suffix}`;
      suffix += 1;
    }
  }
  used.add(stepId);

  if (type === "chat") {
    const text = actionStepText(row.text, "A chat step needs text.");
    if (!text.ok) return text;
    if (/^[!./]/.test(text.text)) return incompleteAction("Chat text cannot start with !, /, or .");
    const placeholder = unknownActionPlaceholder(text.text);
    if (placeholder) return incompleteAction(placeholder);
    let platforms: McpActionChatPlatform[] = [...CHAT_PLATFORMS];
    if (row.platforms !== undefined) {
      const parsed = actionMembers<McpActionChatPlatform>(row.platforms, CHAT_PLATFORMS);
      if (!parsed.ok) return parsed;
      if (parsed.values.length === 0) return incompleteAction("Choose at least one chat platform.");
      platforms = parsed.values;
    }
    return { ok: true, step: { id: stepId, type, text: text.text, platforms } };
  }
  if (type === "sound") {
    const path = actionMediaPath(row.path, "A sound step needs a file.");
    if (!path.ok) return path;
    const volume = actionVolume(row.volume);
    if (!volume.ok) return volume;
    return { ok: true, step: { id: stepId, type, path: path.path, volume: volume.value } };
  }
  if (type === "alert") {
    let title = "";
    if (row.title !== undefined) {
      if (typeof row.title !== "string") return refusedAction();
      title = stripControl(row.title).trim();
      if (isUrl(title) || isPath(title) || containsUrl(title) || containsPath(title)) return refusedAction();
      if (Array.from(title).length > ACTION_TEXT_MAX) return incompleteAction(`Keep the alert title to ${ACTION_TEXT_MAX} characters.`);
    }
    let path = "";
    if (row.path !== undefined) {
      if (typeof row.path !== "string") return refusedAction();
      const trimmed = stripControl(row.path).trim();
      if (trimmed) {
        const parsed = actionMediaPath(trimmed, "");
        if (!parsed.ok) return parsed;
        path = parsed.path;
      }
    }
    const durationMs = row.durationMs === undefined ? 5_000 : row.durationMs;
    if (typeof durationMs !== "number" || !Number.isInteger(durationMs) || durationMs < 1_000 || durationMs > 30_000) {
      return incompleteAction("Enter a duration from 1 to 30 seconds.");
    }
    const volume = actionVolume(row.volume);
    if (!volume.ok) return volume;
    return { ok: true, step: { id: stepId, type, title, durationMs, path, volume: volume.value } };
  }
  if (type === "webhook") {
    if (typeof row.url !== "string") return refusedAction();
    const url = stripControl(row.url).trim();
    if (!url) return incompleteAction("A webhook step needs a web address.");
    if (Array.from(url).length > ACTION_URL_MAX) return incompleteAction(`Keep the web address to ${ACTION_URL_MAX} characters.`);
    let method: ActionWebhookMethod = "POST";
    if (row.method !== undefined) {
      if (typeof row.method !== "string" || !(ACTION_WEBHOOK_METHODS as readonly string[]).includes(row.method)) {
        return incompleteAction("Choose GET, POST, PUT, or PATCH.");
      }
      method = row.method as ActionWebhookMethod;
    }
    let body = "";
    if (row.body !== undefined) {
      if (typeof row.body !== "string") return refusedAction();
      if (Array.from(row.body).length > ACTION_WEBHOOK_BODY_MAX) return incompleteAction(`Keep the webhook body to ${ACTION_WEBHOOK_BODY_MAX} characters.`);
      const placeholder = unknownActionPlaceholder(row.body);
      if (placeholder) return incompleteAction(placeholder);
      body = row.body;
    }
    return { ok: true, step: { id: stepId, type, url, method, body } };
  }
  // tts
  const text = actionStepText(row.text, "A Read with TTS step needs text.");
  if (!text.ok) return text;
  const placeholder = unknownActionPlaceholder(text.text);
  if (placeholder) return incompleteAction(placeholder);
  return { ok: true, step: { id: stepId, type: "tts", text: text.text } };
}

/**
 * The bot's own bounds, read from the normalizers this layer mirrors
 * (packages/bot/src/config.ts). The normalizer is the authority; a number
 * here that disagrees with it is a bug.
 */
/** normalizeCommand keeps 450 characters of a reply. */
const BOT_RESPONSE_MAX = 450;
/** normalizeCommand clamps both cooldowns to 0–86,400 seconds; the defaults are 5 and 15. */
const BOT_COOLDOWN_MAX = 86_400;
/**
 * normalizeKeywords keeps at most 20 phrases of up to 80 characters. A
 * phrase is lower-cased, its runs of whitespace become one space, it needs at
 * least two characters including a letter or a number, and it may only use
 * letters, numbers, spaces, apostrophes, hyphens, and underscores.
 */
const BOT_KEYWORDS_MAX = 20;
const BOT_KEYWORD_MAX = 80;
/** normalizeTimer trims a name and keeps 40 characters. Spaces are allowed; case is kept. */
const BOT_TIMER_NAME_MAX = 40;
/** timerMessagesFrom keeps at most 30 lines of up to 450 characters each. */
const BOT_TIMER_MESSAGES_MAX = 30;
const BOT_TIMER_LINE_MAX = 450;
/** normalizeTimer clamps an interval to 15–86,400 seconds (default 600) and chat lines to 0–500 (default 5). */
const BOT_TIMER_INTERVAL_MIN = 15;
const BOT_TIMER_INTERVAL_MAX = 86_400;
const BOT_TIMER_LINES_MAX = 500;

const BOT_LEVELS: readonly UserLevel[] = ["everyone", "regular", "sub", "vip", "mod", "broadcaster"];
const BOT_TIMER_MODES: readonly TimerMode[] = ["live", "offline", "both"];
/** The platform targets the bot's normalizePlatformTarget accepts. */
const BOT_PLATFORMS: readonly PlatformTarget[] = ["twitch", "youtube", "kick", "all", "twitch+youtube", "twitch+kick", "youtube+kick"];

/** The keys command_save accepts. Anything else is refused, the way the other guarded planners are strict. */
const COMMAND_SAVE_KEYS = [
  "name",
  "response",
  "enabled",
  "cooldownSec",
  "userCooldownSec",
  "level",
  "aliases",
  "keywords",
  "counter",
  "platforms",
] as const;

/** The keys timer_save accepts. The runtime schedule fields are deliberately absent, so a caller cannot send them. */
const TIMER_SAVE_KEYS = [
  "name",
  "messages",
  "enabled",
  "mode",
  "intervalSec",
  "offlineIntervalSec",
  "minChatLines",
  "offlineMinChatLines",
  "platforms",
] as const;

/**
 * One bot command to create or edit. Shape only: the planner never reads the
 * saved commands, and the server decides create versus edit by the name.
 * `response` is required to create and optional to edit, so the planner leaves
 * its absence for the server to judge.
 */
function planCommandSave(row: Record<string, unknown>): ActionPlan {
  for (const key of Object.keys(row)) {
    if (!(COMMAND_SAVE_KEYS as readonly string[]).includes(key)) return refusedAction();
  }
  const name = actionCommand(row.name);
  if (name === "refused") return refusedAction();
  if (!name) return incompleteAction("Every command needs a name.");
  const fields: Partial<McpCommandSaveCall> = {};
  if (row.response !== undefined) {
    const parsed = botReplyText(row.response);
    if (!parsed.ok) return parsed;
    fields.response = parsed.text;
  }
  if (row.enabled !== undefined) {
    if (typeof row.enabled !== "boolean") return refusedAction();
    fields.enabled = row.enabled;
  }
  if (row.counter !== undefined) {
    if (typeof row.counter !== "boolean") return refusedAction();
    fields.counter = row.counter;
  }
  for (const key of ["cooldownSec", "userCooldownSec"] as const) {
    if (row[key] === undefined) continue;
    const parsed = botWholeNumber(row[key], 0, BOT_COOLDOWN_MAX, "Enter a cooldown from 0 to 86,400 seconds.");
    if (!parsed.ok) return parsed;
    fields[key] = parsed.value;
  }
  if (row.level !== undefined) {
    if (typeof row.level !== "string" || !(BOT_LEVELS as readonly string[]).includes(row.level)) {
      return incompleteAction("Choose a level: everyone, regular, sub, vip, mod, or broadcaster.");
    }
    fields.level = row.level as UserLevel;
  }
  if (row.aliases !== undefined) {
    const parsed = botAliases(row.aliases);
    if (!parsed.ok) return parsed;
    // The loader drops an alias that repeats the command name.
    fields.aliases = parsed.values.filter((alias) => alias !== name);
  }
  if (row.keywords !== undefined) {
    const parsed = botKeywords(row.keywords);
    if (!parsed.ok) return parsed;
    fields.keywords = parsed.values;
  }
  if (row.platforms !== undefined) {
    const parsed = botPlatform(row.platforms);
    if (!parsed.ok) return parsed;
    fields.platforms = parsed.value;
  }
  return { ok: true, call: { tool: "command_save", name, ...fields } };
}

/** The keys hook_save accepts. `secret` is deliberately absent: this surface never writes a presence-only secret. */
const HOOK_SAVE_KEYS = [
  "id",
  "name",
  "trigger",
  "url",
  "enabled",
  "keywords",
  "timeoutMs",
  "cooldownSec",
  "userCooldownSec",
  "level",
  "reply",
  "allowBroadcaster",
  "platforms",
] as const;

/**
 * One saved chat hook to create or edit. Shape only: the server decides create
 * versus edit from the saved hooks by id or name, exactly as the bot's own save
 * entry does. The address is checked by the same shared URL rule the bot's
 * normalizer calls, so the planner cannot accept what the save would refuse.
 * The level uses the shared HOOK_LEVELS list, and no second hook validator is
 * written here. A create's required name, trigger, and address are left for
 * the server to judge against the saved list.
 */
function planHookSave(row: Record<string, unknown>): ActionPlan {
  for (const key of Object.keys(row)) {
    if (!(HOOK_SAVE_KEYS as readonly string[]).includes(key)) return refusedAction();
  }
  const fields: Partial<McpHookSaveCall> = {};
  if (row.id !== undefined) {
    const id = safeId(row.id);
    if (id === "refused") return refusedAction();
    if (id) fields.id = id;
  }
  if (row.name !== undefined) {
    const name = hookName(row.name);
    if (name === "refused") return refusedAction();
    if (!name) return incompleteAction("Every hook needs a name.");
    fields.name = name;
  }
  if (row.trigger !== undefined) {
    const trigger = actionCommand(row.trigger);
    if (trigger === "refused") return refusedAction();
    if (!trigger) return incompleteAction("Every hook needs a command such as !ask.");
    fields.trigger = trigger;
  }
  if (row.url !== undefined) {
    if (typeof row.url !== "string") return refusedAction();
    const problem = webhookUrlProblem(row.url);
    if (problem) return incompleteAction(problem);
    fields.url = checkHookUrl(row.url);
  }
  if (row.enabled !== undefined) {
    if (typeof row.enabled !== "boolean") return refusedAction();
    fields.enabled = row.enabled;
  }
  if (row.allowBroadcaster !== undefined) {
    if (typeof row.allowBroadcaster !== "boolean") return refusedAction();
    fields.allowBroadcaster = row.allowBroadcaster;
  }
  if (row.reply !== undefined) {
    if (row.reply !== "none" && row.reply !== "chat") return incompleteAction("Choose whether the hook replies in chat or not.");
    fields.reply = row.reply;
  }
  if (row.keywords !== undefined) {
    const parsed = botKeywords(row.keywords);
    if (!parsed.ok) return parsed;
    fields.keywords = parsed.values;
  }
  const timeout = row.timeoutMs;
  if (timeout !== undefined) {
    const parsed = botWholeNumber(timeout, 500, 15_000, "Enter a timeout from 500 to 15,000 milliseconds.");
    if (!parsed.ok) return parsed;
    fields.timeoutMs = parsed.value;
  }
  for (const key of ["cooldownSec", "userCooldownSec"] as const) {
    if (row[key] === undefined) continue;
    const parsed = botWholeNumber(row[key], 0, BOT_COOLDOWN_MAX, "Enter a cooldown from 0 to 86,400 seconds.");
    if (!parsed.ok) return parsed;
    fields[key] = parsed.value;
  }
  if (row.level !== undefined) {
    if (typeof row.level !== "string" || !(HOOK_LEVELS as readonly string[]).includes(row.level)) {
      return incompleteAction("Choose a level: everyone, regular, sub, vip, mod, or broadcaster.");
    }
    fields.level = row.level as UserLevel;
  }
  if (row.platforms !== undefined) {
    const parsed = botPlatform(row.platforms);
    if (!parsed.ok) return parsed;
    fields.platforms = parsed.value;
  }
  return { ok: true, call: { tool: "hook_save", ...fields } };
}

/**
 * A hook's display name under the bot's own `cleanName` rule: trimmed, one
 * space between words, 40 characters. A URL or path shape is refused because
 * the name reaches the confirm sentence and the audit.
 */
function hookName(value: unknown): string {
  if (typeof value !== "string") return "refused";
  const raw = stripControl(value).trim().replace(/\s+/g, " ");
  if (!raw) return "";
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return "refused";
  if (Array.from(raw).length > 40) return "refused";
  return scrubPublicText(raw, 40);
}

/**
 * One bot timer to create or edit, with the same partial-merge discipline.
 * The schedule fields are not accepted keys at all, and the server starts an
 * edit from the saved row so they survive.
 */
function planTimerSave(row: Record<string, unknown>): ActionPlan {
  for (const key of Object.keys(row)) {
    if (!(TIMER_SAVE_KEYS as readonly string[]).includes(key)) return refusedAction();
  }
  const name = botTimerName(row.name);
  if (name === "refused") return refusedAction();
  if (!name) return incompleteAction("Every timer needs a name.");
  const fields: Partial<McpTimerSaveCall> = {};
  if (row.messages !== undefined) {
    const parsed = botTimerMessages(row.messages);
    if (!parsed.ok) return parsed;
    fields.messages = parsed.values;
  }
  if (row.enabled !== undefined) {
    if (typeof row.enabled !== "boolean") return refusedAction();
    fields.enabled = row.enabled;
  }
  if (row.mode !== undefined) {
    if (typeof row.mode !== "string" || !(BOT_TIMER_MODES as readonly string[]).includes(row.mode)) {
      return incompleteAction("Choose a timer mode: live, offline, or both.");
    }
    fields.mode = row.mode as TimerMode;
  }
  for (const key of ["intervalSec", "offlineIntervalSec"] as const) {
    if (row[key] === undefined) continue;
    const parsed = botWholeNumber(row[key], BOT_TIMER_INTERVAL_MIN, BOT_TIMER_INTERVAL_MAX, "Enter an interval from 15 to 86,400 seconds.");
    if (!parsed.ok) return parsed;
    fields[key] = parsed.value;
  }
  for (const key of ["minChatLines", "offlineMinChatLines"] as const) {
    if (row[key] === undefined) continue;
    const parsed = botWholeNumber(row[key], 0, BOT_TIMER_LINES_MAX, "Enter a chat-line count from 0 to 500.");
    if (!parsed.ok) return parsed;
    fields[key] = parsed.value;
  }
  if (row.platforms !== undefined) {
    const parsed = botPlatform(row.platforms);
    if (!parsed.ok) return parsed;
    fields.platforms = parsed.value;
  }
  return { ok: true, call: { tool: "timer_save", name, ...fields } };
}

/** A command or timer on/off switch: exactly the key and one boolean, never a guessed state. */
function planBotToggle(
  tool: "command_set_enabled" | "timer_set_enabled",
  row: Record<string, unknown>,
  parseName: (value: unknown) => string,
): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "name" && key !== "enabled");
  if (extra.length > 0) return refusedAction();
  const name = parseName(row.name);
  if (name === "refused") return refusedAction();
  if (!name) return incompleteAction(tool === "command_set_enabled" ? "Every command needs a name." : "Every timer needs a name.");
  if (typeof row.enabled !== "boolean") return refusedAction();
  if (tool === "command_set_enabled") {
    return { ok: true, call: { tool: "command_set_enabled", name, enabled: row.enabled } };
  }
  return { ok: true, call: { tool: "timer_set_enabled", name, enabled: row.enabled } };
}

/** What an id that names no saved file is answered. It never echoes the id or a path. */
export const MCP_MEDIA_UNKNOWN = "That file is not one of the files already saved in a timer or alert.";

/** A media id: the first 16 hex characters of the SHA-256 of a saved path. */
const MEDIA_ID = /^[a-f0-9]{16}$/;

/** The keys sound_timers_save accepts. */
const SOUND_TIMER_SAVE_KEYS = [
  "id",
  "name",
  "enabled",
  "fileIds",
  "delayMinutes",
  "minMinutes",
  "maxMinutes",
] as const;

/**
 * One sound timer to create or edit. Shape only: the planner never reads the
 * saved timers. `id` present means edit and absent means create, the same
 * distinction the server validates against the desk before the dialog.
 * `fileIds` are shape-checked here and resolved against the saved media
 * universe on the server, both before the dialog and at dispatch.
 */
function planSoundTimerSave(row: Record<string, unknown>): ActionPlan {
  for (const key of Object.keys(row)) {
    if (!(SOUND_TIMER_SAVE_KEYS as readonly string[]).includes(key)) return refusedAction();
  }
  let id: string | undefined;
  if (row.id !== undefined) {
    const parsed = safeId(row.id);
    if (parsed === "refused" || !parsed) return refusedAction();
    id = parsed;
  }
  let name: string | undefined;
  if (row.name !== undefined) {
    if (typeof row.name !== "string") return refusedAction();
    const raw = stripControl(row.name).trim();
    if (!raw) return incompleteAction("Every sound timer needs a name.");
    if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
    name = scrubPublicText(raw, 80);
    if (!name) return incompleteAction("Every sound timer needs a name.");
  } else if (id === undefined) {
    return incompleteAction("Every sound timer needs a name.");
  }
  const fields: Partial<McpSoundTimerSaveCall> = {};
  if (row.enabled !== undefined) {
    if (typeof row.enabled !== "boolean") return refusedAction();
    fields.enabled = row.enabled;
  }
  if (row.fileIds !== undefined) {
    if (!Array.isArray(row.fileIds)) return refusedAction();
    const ids: string[] = [];
    for (const item of row.fileIds) {
      if (typeof item !== "string") return refusedAction();
      const mediaId = item.trim();
      if (!MEDIA_ID.test(mediaId)) return incompleteAction(MCP_MEDIA_UNKNOWN);
      if (!ids.includes(mediaId)) ids.push(mediaId);
    }
    fields.fileIds = ids;
  }
  for (const key of ["delayMinutes", "minMinutes", "maxMinutes"] as const) {
    if (row[key] === undefined) {
      if (id === undefined) return incompleteAction("A new sound timer needs a delay and a minimum and maximum wait.");
      continue;
    }
    const value = row[key];
    if (typeof value !== "number" || !Number.isFinite(value)) return incompleteAction("Enter the waits in minutes.");
    fields[key] = value;
  }
  if (id !== undefined && Object.keys(fields).length === 0 && name === undefined) return incompleteAction("Choose something to change.");
  const call: McpSoundTimerSaveCall = { tool: "sound_timers_save", ...fields };
  if (id !== undefined) call.id = id;
  if (name !== undefined) call.name = name;
  return { ok: true, call };
}

/** The keys event_alerts_save accepts. `kind` is not editable: the id is the kind. */
const EVENT_ALERT_SAVE_KEYS = [
  "id",
  "enabled",
  "visualId",
  "soundId",
  "template",
  "durationMs",
  "volume",
  "fade",
  "minAmount",
  "speak",
  "speakTemplate",
  "chat",
  "chatTemplate",
  "platforms",
  "giftWindowSec",
  "raidDelaySec",
] as const;

const ALERT_PLATFORM_KEYS = ["twitch", "youtube", "kick", "rumble"] as const;

/**
 * One event alert edit. The definitions are the fixed per-kind set the app
 * owns, so the id must be a saved kind and the tool never creates or deletes
 * one. Only the fields provided are merged; media is a media id, null to
 * clear, or absent to keep.
 */
function planEventAlertsSave(row: Record<string, unknown>): ActionPlan {
  for (const key of Object.keys(row)) {
    if (!(EVENT_ALERT_SAVE_KEYS as readonly string[]).includes(key)) return refusedAction();
  }
  if (typeof row.id !== "string" || !(ALERT_KINDS as readonly string[]).includes(row.id)) {
    return incompleteAction("That alert is not saved.");
  }
  const id = row.id as AlertKind;
  const fields: Partial<McpEventAlertsSaveCall> = {};
  for (const key of ["enabled", "fade", "speak", "chat"] as const) {
    if (row[key] === undefined) continue;
    if (typeof row[key] !== "boolean") return refusedAction();
    fields[key] = row[key];
  }
  for (const [key, max, label] of [
    ["template", 200, "template"],
    ["speakTemplate", 400, "spoken line"],
    ["chatTemplate", 400, "chat line"],
  ] as const) {
    if (row[key] === undefined) continue;
    const parsed = eventAlertText(row[key], max, label);
    if (!parsed.ok) return parsed;
    fields[key] = parsed.text;
  }
  if (row.durationMs !== undefined) {
    const value = row.durationMs;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1_000 || value > 30_000) {
      return incompleteAction("Enter a duration from 1 to 30 seconds.");
    }
    fields.durationMs = value;
  }
  if (row.volume !== undefined) {
    const value = row.volume;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      return incompleteAction("Volume must be between 0 and 1.");
    }
    fields.volume = value;
  }
  if (row.minAmount !== undefined) {
    if (row.minAmount === null) fields.minAmount = null;
    else if (typeof row.minAmount === "number" && Number.isFinite(row.minAmount)) fields.minAmount = row.minAmount;
    else return refusedAction();
  }
  if (row.platforms !== undefined) {
    if (!row.platforms || typeof row.platforms !== "object" || Array.isArray(row.platforms)) return refusedAction();
    const platforms = row.platforms as Record<string, unknown>;
    const keys = Object.keys(platforms);
    if (keys.length === 0) return incompleteAction("Choose at least one platform.");
    const parsed: Partial<AlertPlatforms> = {};
    for (const key of keys) {
      if (!(ALERT_PLATFORM_KEYS as readonly string[]).includes(key) || typeof platforms[key] !== "boolean") {
        return refusedAction();
      }
      parsed[key as keyof AlertPlatforms] = platforms[key] as boolean;
    }
    fields.platforms = parsed;
  }
  for (const [key, min, max, message] of [
    ["giftWindowSec", 1, 60, "Enter a gift window from 1 to 60 seconds."],
    ["raidDelaySec", 0, 120, "Enter a raid delay from 0 to 120 seconds."],
  ] as const) {
    if (row[key] === undefined) continue;
    const value = row[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      return incompleteAction(message);
    }
    fields[key] = value;
  }
  for (const key of ["visualId", "soundId"] as const) {
    if (row[key] === undefined) continue;
    if (row[key] === null) {
      fields[key] = null;
      continue;
    }
    const value = typeof row[key] === "string" ? (row[key] as string).trim() : "";
    if (!MEDIA_ID.test(value)) return incompleteAction(MCP_MEDIA_UNKNOWN);
    fields[key] = value;
  }
  if (Object.keys(fields).length === 0) return incompleteAction("Choose something to change.");
  return { ok: true, call: { tool: "event_alerts_save", id, ...fields } };
}

/** One alert text field, scrubbed and capped. A URL or a path is refused outright. */
function eventAlertText(
  value: unknown,
  max: number,
  label: string,
): { ok: true; text: string } | { ok: false; refused: boolean; message: string } {
  if (typeof value !== "string") return refusedAction();
  const raw = stripControl(value).trim();
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
  if (Array.from(raw).length > max) return incompleteAction(`Keep the ${label} to ${max} characters.`);
  return { ok: true, text: scrubPublicText(raw, max) };
}

/**
 * The two master volumes, as whole percentages. At least one is required. The
 * stored shape is 0–1; the server converts at the desk seam.
 */
function planVolumesSet(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "alertVolume" && key !== "shoutoutVolume");
  if (extra.length > 0) return refusedAction();
  const fields: Partial<McpVolumesSetCall> = {};
  for (const key of ["alertVolume", "shoutoutVolume"] as const) {
    if (row[key] === undefined) continue;
    const value = row[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100) {
      return incompleteAction("Enter a whole-number volume from 0 to 100.");
    }
    fields[key] = value;
  }
  if (Object.keys(fields).length === 0) return incompleteAction("Set the alert volume or the shoutout volume.");
  return { ok: true, call: { tool: "volumes_set", ...fields } };
}

/** A Twitch channel login: one to 25 letters, numbers, or underscores. */
const SHOUTOUT_LOGIN = /^[A-Za-z0-9_]{1,25}$/;/** One shoutout clip test. The login is shape-checked; the desk's own answer is what runs. */
function planShoutoutClipsTest(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "login");
  if (extra.length > 0) return refusedAction();
  if (typeof row.login !== "string") return incompleteAction("Enter a Twitch channel name.");
  const login = row.login.trim().replace(/^@+/, "");
  if (!SHOUTOUT_LOGIN.test(login)) return incompleteAction("Enter a Twitch channel name.");
  return { ok: true, call: { tool: "shoutout_clips_test", login: login.toLowerCase() } };
}

/* ---- speech settings ---- */

/**
 * One settable speech field's rule. `label` is the plain words the confirm
 * sentence uses, and the noun the range message names, so a refusal reads like
 * the Speech page and not like a settings key.
 */
type SpeechFieldRule =
  | { kind: "boolean"; label: string }
  | { kind: "number"; min: number; max: number; whole: boolean; label: string }
  | { kind: "nullableNumber"; min: number; max: number; label: string }
  | { kind: "text"; max: number; label: string }
  | { kind: "color"; label: string }
  | { kind: "font"; label: string }
  | { kind: "voice"; label: string }
  | { kind: "enum"; values: readonly string[]; label: string }
  | { kind: "words"; max: number; cap: number; label: string }
  | { kind: "templates"; label: string }
  | { kind: "triggers"; label: string }
  | { kind: "pronunciations"; label: string };

/**
 * The speech keys the app's own Speech page cannot save: `app:tts-settings`
 * drops them, so a value sent for one never lands (the #455/#462 lesson). A
 * tool that offered them would be lying about what it did, so they are
 * named as not settable rather than wired.
 */
export const SPEECH_UNSAVED_FIELDS = ["alertMaxChars", "maxAgeSec", "maxPlaySec", "broadcasterExempt", "alertPerMinute"] as const;

type SpeechUnsavedField = (typeof SPEECH_UNSAVED_FIELDS)[number];

/** Every speech setting this tool can change: every stored field but the path fields and the five the page cannot save. */
export type SpeechSettableField = Exclude<keyof BuiltinTtsSettings, SpeechPathField | SpeechUnsavedField>;

/**
 * The settable speech fields, one rule each. Every number's bound mirrors
 * `normalizeBuiltinTts`, which is the authority; a bound here that disagrees
 * with it is a bug. The four path fields are absent on purpose, and so are the
 * five the page cannot save.
 */
export const SPEECH_SETTABLE_FIELDS: Record<SpeechSettableField, SpeechFieldRule> = {
  mode: { kind: "enum", values: ["builtin", "external"], label: "the speech mode" },
  speakerName: { kind: "text", max: 80, label: "the speaker name" },
  lengthScale: { kind: "number", min: LENGTH_SCALE_MIN, max: LENGTH_SCALE_MAX, whole: false, label: "the voice pace" },
  noiseScale: { kind: "number", min: 0, max: 1, whole: false, label: "the voice noise" },
  noiseW: { kind: "number", min: 0, max: 1, whole: false, label: "the voice noise width" },
  sentenceSilence: { kind: "number", min: 0, max: 2, whole: false, label: "the pause between sentences" },
  cardFontId: { kind: "font", label: "the card font" },
  cardSmoothing: { kind: "boolean", label: "card smoothing" },
  cardX: { kind: "number", min: 0, max: 100, whole: true, label: "the card's left position" },
  cardY: { kind: "number", min: 0, max: 90, whole: true, label: "the card's top position" },
  cardWidth: { kind: "number", min: 10, max: 100, whole: true, label: "the card width" },
  cardFontSize: { kind: "number", min: 12, max: 160, whole: true, label: "the card text size" },
  cardColor: { kind: "color", label: "the card text color" },
  cardAlign: { kind: "enum", values: ["left", "center", "right"], label: "the card text alignment" },
  cardTextX: { kind: "number", min: 0, max: 100, whole: true, label: "the text's left position" },
  cardTextY: { kind: "number", min: 0, max: 100, whole: true, label: "the text's top position" },
  cardTextWidth: { kind: "number", min: 10, max: 100, whole: true, label: "the text width" },
  cardShow: { kind: "boolean", label: "drawing the card" },
  cardNameLayout: { kind: "enum", values: ["name-above", "name-message", "message"], label: "the name layout" },
  cardNameColor: { kind: "color", label: "the name color" },
  cardNameSize: { kind: "number", min: 12, max: 160, whole: true, label: "the name size" },
  cardPlate: { kind: "boolean", label: "the plate behind the words" },
  cardPlateFill: { kind: "color", label: "the plate fill" },
  cardPlateBorder: { kind: "color", label: "the plate border" },
  cardPlateBorderWidth: { kind: "number", min: 0, max: 24, whole: true, label: "the plate border width" },
  cardPlatePadding: { kind: "number", min: 0, max: 80, whole: true, label: "the plate padding" },
  cardPlateMaxWidth: { kind: "number", min: 160, max: 1600, whole: true, label: "the plate's widest size" },
  cardPlateOpacity: { kind: "number", min: 0, max: 1, whole: false, label: "the plate opacity" },
  cardPlateRadius: { kind: "number", min: 0, max: 64, whole: true, label: "the plate corner radius" },
  cardWidthMode: { kind: "enum", values: ["fixed", "fit"], label: "the card width mode" },
  cardOutline: { kind: "boolean", label: "the outline" },
  cardOutlineColor: { kind: "color", label: "the outline color" },
  cardOutlineWidth: { kind: "number", min: 0, max: 24, whole: true, label: "the outline width" },
  cardInset: { kind: "boolean", label: "the inner line" },
  cardInsetColor: { kind: "color", label: "the inner line color" },
  cardInsetWidth: { kind: "number", min: 0, max: 24, whole: true, label: "the inner line width" },
  cardShadow: { kind: "enum", values: ["soft", "hard", "none"], label: "the text shadow" },
  cardShadowColor: { kind: "color", label: "the shadow color" },
  cardShadowOffset: { kind: "number", min: 0, max: 48, whole: true, label: "the shadow offset" },
  cardBadge: { kind: "boolean", label: "the badge" },
  cardBadgeTwitch: { kind: "color", label: "the Twitch badge color" },
  cardBadgeYoutube: { kind: "color", label: "the YouTube badge color" },
  cardBadgeKick: { kind: "color", label: "the Kick badge color" },
  cardBadgeTest: { kind: "color", label: "the test badge color" },
  cardBadgeSize: { kind: "number", min: 10, max: 28, whole: true, label: "the badge size" },
  cardBadgeColor: { kind: "color", label: "the badge text color" },
  cardProgress: { kind: "boolean", label: "the progress bar" },
  cardProgressFill: { kind: "color", label: "the progress fill" },
  cardProgressTrack: { kind: "color", label: "the progress track" },
  cardProgressHeight: { kind: "number", min: 2, max: 24, whole: true, label: "the progress bar height" },
  cardLineHeight: { kind: "number", min: 1, max: 2, whole: false, label: "the line height" },
  cardMotion: { kind: "boolean", label: "the card motion" },
  cardMotionStyle: { kind: "enum", values: ["smooth", "stepped"], label: "the motion style" },
  outputDeviceId: { kind: "text", max: 200, label: "the playback device" },
  pronunciations: { kind: "pronunciations", label: "the pronunciations" },
  maxChars: { kind: "number", min: 20, max: 1000, whole: true, label: "the longest chat line" },
  maxQueue: { kind: "number", min: 1, max: 100, whole: true, label: "the queue length" },
  cooldownMs: { kind: "number", min: 0, max: 120_000, whole: true, label: "the chat cooldown" },
  userCooldownMs: { kind: "number", min: 0, max: 120_000, whole: true, label: "each person's cooldown" },
  volume: { kind: "number", min: 0, max: 100, whole: true, label: "the volume" },
  gainDb: { kind: "number", min: -20, max: 20, whole: false, label: "the volume boost" },
  commandAudience: { kind: "enum", values: ["everyone", "subs", "vips", "mods"], label: "who may use the speech command" },
  bitsMin: { kind: "number", min: 0, max: 100_000, whole: true, label: "the bits minimum" },
  superChatMin: { kind: "number", min: 0, max: 1000, whole: false, label: "the Super Chat minimum" },
  giftWindowSec: { kind: "number", min: 1, max: 60, whole: true, label: "the gift window" },
  raidDelaySec: { kind: "number", min: 0, max: 120, whole: true, label: "the raid delay" },
  blockedWords: { kind: "words", max: 40, cap: 100, label: "the blocked words" },
  blockedUsers: { kind: "words", max: 40, cap: 100, label: "the blocked users" },
  eventKinds: { kind: "words", max: 40, cap: 100, label: "the thank-you lines" },
  events: { kind: "boolean", label: "reading events aloud" },
  readSubMessage: { kind: "boolean", label: "reading the subscriber's own message" },
  dismissedBuiltinBanner: { kind: "boolean", label: "the speech setup note" },
  engine: { kind: "enum", values: ["piper", "system", "espeak"], label: "the voice engine" },
  scalesCustom: { kind: "boolean", label: "the saved voice scales" },
  templates: { kind: "templates", label: "the spoken templates" },
  triggerPlatforms: { kind: "triggers", label: "which platforms read aloud" },
  characterVoice: { kind: "voice", label: "the character voice" },
  characterPitch: { kind: "number", min: -12, max: 12, whole: true, label: "the character pitch" },
  characterLengthScale: { kind: "nullableNumber", min: LENGTH_SCALE_MIN, max: LENGTH_SCALE_MAX, label: "the character pace" },
  characterIndexRate: { kind: "number", min: 0, max: 1, whole: false, label: "the character index rate" },
  characterDevice: { kind: "enum", values: ["auto", "cpu", "cuda", "rocm", "mps"], label: "the character voice device" },
  characterVoiceEngineEnabled: { kind: "boolean", label: "the character-voice engine" },
  characterVoicePrecision: { kind: "enum", values: ["fp16", "fp32"], label: "the character precision" },
};

/** The plain words a speech field is called in copy. An unknown key answers as itself. */
export function speechFieldLabel(key: string): string {
  return speechRule(key)?.label ?? key;
}

/** One field's rule, or undefined. Only an own key counts: a prototype name is not a setting. */
function speechRule(key: string): SpeechFieldRule | undefined {
  return Object.hasOwn(SPEECH_SETTABLE_FIELDS, key) ? (SPEECH_SETTABLE_FIELDS as Record<string, SpeechFieldRule>)[key] : undefined;
}

/**
 * Why one speech key cannot be set, or null when it can. The path fields are a
 * real refusal: this assistant never carries a file path. The five the page
 * cannot save are a plain "cannot change it", because they are not a security
 * boundary, only a surface that does not exist.
 */
export function speechFieldExcluded(key: string): { refused: boolean; message: string } | null {
  if ((SPEECH_PATH_FIELDS as readonly string[]).includes(key)) {
    return {
      refused: true,
      message: `${key} is a file path, and this assistant never sets one. Set it on the Speech page.`,
    };
  }
  if ((SPEECH_UNSAVED_FIELDS as readonly string[]).includes(key)) {
    return { refused: false, message: `${key} is not a setting the Speech page can save, so this tool cannot change it.` };
  }
  // The speech store's save deliberately skips blockedWords — the shared
  // blocked-word store is the only writer — so this tool must refuse it rather
  // than accept a value that never lands (#625).
  if (key === "blockedWords") {
    return { refused: false, message: "Blocked words are one shared list. Change them with blocked_terms_set, not this tool." };
  }
  return null;
}

/**
 * One speech settings edit. Only the fields provided are applied, and every one
 * is checked here against the app's own bounds, sets, and shapes. The path
 * fields are refused by name, and so are the five the page cannot save. An
 * unknown key is refused rather than dropped.
 */
function planSpeechSettingsSet(row: Record<string, unknown>): ActionPlan {
  const keys = Object.keys(row);
  if (keys.length === 0) return incompleteAction("Choose at least one speech setting to change.");
  const settings: Record<string, unknown> = {};
  for (const key of keys) {
    const excluded = speechFieldExcluded(key);
    if (excluded) return { ok: false, refused: excluded.refused, message: excluded.message };
    const rule = speechRule(key);
    if (!rule) return refusedAction();
    const parsed = speechFieldValue(rule, row[key]);
    if (!parsed.ok) return parsed;
    settings[key] = parsed.value;
  }
  return { ok: true, call: { tool: "speech_settings_set", settings } };
}

/** One speech field's validated value, by its rule. */
function speechFieldValue(
  rule: SpeechFieldRule,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; refused: boolean; message: string } {
  switch (rule.kind) {
    case "boolean":
      return typeof value === "boolean" ? { ok: true, value } : refusedAction();
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return refusedAction();
      if (rule.whole && !Number.isInteger(value)) {
        return incompleteAction(`Enter ${rule.label} as a whole number from ${rule.min} to ${rule.max}.`);
      }
      if (value < rule.min || value > rule.max) {
        return incompleteAction(`Enter ${rule.label} from ${rule.min} to ${rule.max}.`);
      }
      return { ok: true, value };
    }
    case "nullableNumber": {
      if (value === null) return { ok: true, value: null };
      if (typeof value !== "number" || !Number.isFinite(value) || value < rule.min || value > rule.max) {
        return incompleteAction(`Enter ${rule.label} from ${rule.min} to ${rule.max}, or null to follow the voice.`);
      }
      return { ok: true, value };
    }
    case "text": {
      if (typeof value !== "string") return refusedAction();
      const raw = stripControl(value).trim();
      if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
      if (Array.from(raw).length > rule.max) return incompleteAction(`Keep ${rule.label} to ${rule.max} characters.`);
      return { ok: true, value: scrubPublicText(raw, rule.max) };
    }
    case "color": {
      if (typeof value !== "string") return refusedAction();
      const color = value.trim().toLowerCase();
      if (/^#[0-9a-f]{6}$/.test(color)) return { ok: true, value: color };
      if (/^#[0-9a-f]{3}$/.test(color)) {
        return { ok: true, value: `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}` };
      }
      return incompleteAction(`Enter ${rule.label} as a colour like #ffffff.`);
    }
    case "font": {
      if (value === "") return { ok: true, value: "" };
      if (typeof value !== "string") return refusedAction();
      const id = value.trim();
      if (!/^[a-f0-9]{32}$/.test(id)) return incompleteAction("That font is not installed. Choose a font from the Speech page.");
      return { ok: true, value: id };
    }
    case "voice": {
      const id = plannedVoiceId(value);
      if (id === "refused") return refusedAction();
      return { ok: true, value: id };
    }
    case "enum": {
      if (typeof value !== "string" || !(rule.values as readonly string[]).includes(value)) {
        return incompleteAction(`Choose one of: ${rule.values.join(", ")}.`);
      }
      return { ok: true, value };
    }
    case "words": {
      if (!Array.isArray(value)) return refusedAction();
      if (value.length > rule.cap) return incompleteAction(`Keep ${rule.label} to ${rule.cap} entries.`);
      const words: string[] = [];
      for (const item of value) {
        if (typeof item !== "string") return refusedAction();
        const raw = stripControl(item).trim();
        if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
        if (Array.from(raw).length > rule.max) return incompleteAction(`Keep each entry in ${rule.label} to ${rule.max} characters.`);
        const word = scrubPublicText(raw, rule.max);
        if (word && !words.includes(word)) words.push(word);
      }
      return { ok: true, value: words };
    }
    case "templates": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return refusedAction();
      const entries = Object.entries(value as Record<string, unknown>);
      if (entries.length === 0) return incompleteAction("Choose at least one spoken template to change.");
      const templates: Record<string, string> = {};
      for (const [key, item] of entries) {
        if (!Object.hasOwn(DEFAULT_TEMPLATES, key)) return refusedAction();
        if (typeof item !== "string") return refusedAction();
        const raw = stripControl(item).trim();
        if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
        if (Array.from(raw).length > 240) return incompleteAction("Keep each spoken template to 240 characters.");
        templates[key] = scrubPublicText(raw, 240);
      }
      return { ok: true, value: templates };
    }
    case "triggers": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return refusedAction();
      const entries = Object.entries(value as Record<string, unknown>);
      if (entries.length === 0) return incompleteAction("Choose at least one event to change.");
      const triggers: Record<string, Record<string, boolean>> = {};
      for (const [key, item] of entries) {
        if (!(TTS_TRIGGERS as readonly string[]).includes(key)) return refusedAction();
        const flags = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : null;
        if (!flags) return refusedAction();
        const keys = Object.keys(flags);
        if (keys.length === 0) return incompleteAction("Choose at least one platform for that event.");
        const row: Record<string, boolean> = {};
        for (const platform of ["twitch", "youtube", "kick"]) {
          if (flags[platform] === undefined) continue;
          if (typeof flags[platform] !== "boolean") return refusedAction();
          row[platform] = flags[platform];
        }
        if (Object.keys(row).length !== keys.length) return refusedAction();
        triggers[key] = row;
      }
      return { ok: true, value: triggers };
    }
    case "pronunciations": {
      if (!Array.isArray(value)) return refusedAction();
      if (value.length > 200) return incompleteAction("Keep the pronunciation list to 200 rules.");
      const rules: { from: string; to: string }[] = [];
      for (const item of value) {
        const row = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : null;
        if (!row) return refusedAction();
        for (const key of Object.keys(row)) if (key !== "from" && key !== "to") return refusedAction();
        if (typeof row.from !== "string" || typeof row.to !== "string") return refusedAction();
        const from = stripControl(row.from).trim();
        const to = stripControl(row.to).trim();
        if (!from) return incompleteAction("Every pronunciation rule needs the word to replace.");
        if (Array.from(from).length > 40 || Array.from(to).length > 80) {
          return incompleteAction("Keep a pronunciation's word to 40 characters and its replacement to 80.");
        }
        rules.push({ from: scrubPublicText(from, 40), to: scrubPublicText(to, 80) });
      }
      return { ok: true, value: rules };
    }
  }
}

/**
 * A character voice id, "" for the plain voice, or "refused". The value must
 * already be the shape the app stores; a path or a URL that normalization would
 * quietly rewrite is refused instead. Whether the id names an installed voice
 * is the desk's read, checked on the server both before the dialog and at
 * dispatch.
 */
function plannedVoiceId(value: unknown): string {
  if (typeof value !== "string") return "refused";
  const raw = stripControl(value).trim();
  if (!raw) return "";
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return "refused";
  const id = normalizeCharacterVoiceId(raw);
  if (!id || id !== raw) return "refused";
  return id;
}

/* ---- Ask profiles ---- */

/** The keys ask_profiles_save accepts. Anything else is refused. */
const ASK_PROFILE_SAVE_KEYS = ["id", "command", "preset", "model", "baseUrl", "webhookUrl", "memory", "personas"] as const;

/** The keys one character patch accepts. `voiceModel` is a path, so it is not one of them. */
const ASK_PERSONA_KEYS = [
  "id",
  "name",
  "prompt",
  "aliases",
  "voice",
  "characterVoice",
  "characterPitch",
  "characterLengthScale",
  "model",
  "temperature",
  "answerWords",
  "varietyCount",
  "jokeChance",
  "jokeHint",
  "cranky",
  "walkbackStyles",
  "variables",
  "avoidPhrases",
  "cannedLines",
  "blockedAnswer",
] as const;

/** The most characters one profile or persona name may hold. */
const ASK_NAME_MAX = 40;
/** The app's own text cap for a name-like Ask field. */
const ASK_TEXT_MAX = 80;
/** The app's cap for a web address on a profile. */
const ASK_URL_MAX = 300;
/** The most characters one persona may hold. `personasOf` keeps twelve. */
const ASK_PERSONAS_MAX = 12;

/**
 * One Ask profile to create or edit. Shape only: the planner never reads the
 * saved profiles, so it cannot judge a web address's reuse. `id` present means
 * edit and absent means create, which the server validates against the saved
 * profiles before the dialog. There is no key field, ever.
 */
function planAskProfilesSave(row: Record<string, unknown>): ActionPlan {
  for (const key of Object.keys(row)) {
    if (!(ASK_PROFILE_SAVE_KEYS as readonly string[]).includes(key)) return refusedAction();
  }
  let id: string | undefined;
  if (row.id !== undefined) {
    const parsed = safeId(row.id);
    if (parsed === "refused" || !parsed) return refusedAction();
    id = parsed;
  }
  const fields: Partial<McpAskProfilesSaveCall> = {};
  if (row.command !== undefined) {
    const command = plannedAskCommand(row.command);
    if (command === "refused") return refusedAction();
    if (!command) return incompleteAction("Every Ask profile needs a command.");
    fields.command = command;
  } else if (id === undefined) {
    return incompleteAction("Every Ask profile needs a command.");
  }
  if (row.preset !== undefined) {
    if (row.preset !== "xai" && row.preset !== "custom") return incompleteAction("Choose the xAI preset or a custom one.");
    fields.preset = row.preset;
  }
  if (row.model !== undefined) {
    const model = plannedAskText(row.model, ASK_TEXT_MAX, "the model");
    if (!model.ok) return model;
    fields.model = model.text;
  }
  for (const key of ["baseUrl", "webhookUrl"] as const) {
    if (row[key] === undefined) continue;
    const url = plannedAskUrl(row[key], key);
    if (!url.ok) return url;
    fields[key] = url.value;
  }
  if (row.memory !== undefined) {
    const memory = plannedAskMemory(row.memory);
    if (!memory.ok) return memory;
    fields.memory = memory.memory;
  }
  if (row.personas !== undefined) {
    const personas = plannedAskPersonas(row.personas);
    if (!personas.ok) return personas;
    fields.personas = personas.personas;
  }
  if (id !== undefined && Object.keys(fields).length === 0) return incompleteAction("Choose something to change.");
  const call: McpAskProfilesSaveCall = { tool: "ask_profiles_save", ...fields };
  if (id !== undefined) call.id = id;
  return { ok: true, call };
}

/**
 * A command viewers type: a leading `!` is dropped, and the rest must already
 * be the lower-case letters, numbers, and underscores the app keeps, so a value
 * the loader would rewrite is refused instead.
 */
function plannedAskCommand(value: unknown): string {
  if (typeof value !== "string") return "refused";
  const raw = stripControl(value).trim();
  if (!raw) return "";
  if (/\s/.test(raw) || isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return "refused";
  const wanted = raw.replace(/^!+/, "").toLowerCase();
  const name = commandName(raw);
  if (!name || name !== wanted) return "refused";
  return name;
}

/** One scrubbed Ask text field: no URL or path, and inside the app's own cap. */
function plannedAskText(
  value: unknown,
  max: number,
  label: string,
): { ok: true; text: string } | { ok: false; refused: boolean; message: string } {
  if (typeof value !== "string") return refusedAction();
  const raw = stripControl(value).trim();
  if (isUrl(raw) || isPath(raw)) return refusedAction();
  if (Array.from(raw).length > max) return incompleteAction(`Keep ${label} to ${max} characters.`);
  return { ok: true, text: scrubPublicText(raw, max) };
}

/**
 * One outbound web address. Empty is a real value: it turns that address off,
 * which is a removal and not an introduction. A non-empty value must be a full
 * http(s) address; whether it is already saved is the server's reuse gate,
 * checked before the dialog and again at dispatch. The value itself never
 * appears in a refusal.
 */
function plannedAskUrl(value: unknown, key: "baseUrl" | "webhookUrl"): { ok: true; value: string } | { ok: false; refused: boolean; message: string } {
  if (typeof value !== "string") return refusedAction();
  const raw = stripControl(value).trim();
  if (!raw) return { ok: true, value: "" };
  if (Array.from(raw).length > ASK_URL_MAX) return incompleteAction(`Keep the web address to ${ASK_URL_MAX} characters.`);
  if (!/^https?:\/\/\S+$/i.test(raw)) {
    return incompleteAction(`Enter ${key === "baseUrl" ? "the base address" : "the webhook address"} as a full web address starting with http:// or https://, or leave it empty to turn it off.`);
  }
  return { ok: true, value: raw };
}

/** The memory settings: whole numbers inside the app's own caps. */
function plannedAskMemory(value: unknown): { ok: true; memory: McpAskMemorySettings } | { ok: false; refused: boolean; message: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return refusedAction();
  const row = value as Record<string, unknown>;
  for (const key of Object.keys(row)) {
    if (key !== "enabled" && key !== "exchanges" && key !== "facts" && key !== "chars") return refusedAction();
  }
  const memory: McpAskMemorySettings = {};
  if (row.enabled !== undefined) {
    if (typeof row.enabled !== "boolean") return refusedAction();
    memory.enabled = row.enabled;
  }
  for (const [key, max, label] of [
    ["exchanges", ASK_MEMORY_EXCHANGES, "the recent questions remembered"],
    ["facts", ASK_MEMORY_FACTS, "the remembered facts"],
    ["chars", ASK_MEMORY_CHARS, "the memory size"],
  ] as const) {
    if (row[key] === undefined) continue;
    const number = row[key];
    if (typeof number !== "number" || !Number.isInteger(number) || number < 0 || number > max) {
      return incompleteAction(`Enter ${label} from 0 to ${max}.`);
    }
    memory[key] = number;
  }
  if (Object.keys(memory).length === 0) return incompleteAction("Choose a memory setting to change.");
  return { ok: true, memory };
}

/** The character patches: a new character needs a name, and an edit needs the id it patches. */
function plannedAskPersonas(value: unknown): { ok: true; personas: McpAskPersonaPatch[] } | { ok: false; refused: boolean; message: string } {
  if (!Array.isArray(value)) return refusedAction();
  if (value.length === 0) return incompleteAction("Name at least one character, or leave the characters as they are.");
  if (value.length > ASK_PERSONAS_MAX) return incompleteAction(`An Ask profile can hold up to ${ASK_PERSONAS_MAX} characters.`);
  const personas: McpAskPersonaPatch[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const parsed = plannedAskPersona(item);
    if (!parsed.ok) return parsed;
    const key = parsed.persona.id ?? `new:${parsed.persona.name ?? ""}`;
    if (seen.has(key)) return incompleteAction("Two character patches name the same character.");
    seen.add(key);
    personas.push(parsed.persona);
  }
  return { ok: true, personas };
}

/** One character patch. */
function plannedAskPersona(value: unknown): { ok: true; persona: McpAskPersonaPatch } | { ok: false; refused: boolean; message: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return refusedAction();
  const row = value as Record<string, unknown>;
  for (const key of Object.keys(row)) {
    if (!(ASK_PERSONA_KEYS as readonly string[]).includes(key)) return refusedAction();
  }
  const patch: McpAskPersonaPatch = {};
  if (row.id !== undefined) {
    const id = safeId(row.id);
    if (id === "refused" || !id) return refusedAction();
    patch.id = id;
  }
  if (row.name !== undefined) {
    const name = plannedAskText(row.name, ASK_NAME_MAX, "the character name");
    if (!name.ok) return name;
    if (!name.text) return incompleteAction("Every character needs a name.");
    patch.name = name.text;
  } else if (patch.id === undefined) {
    return incompleteAction("Every character needs a name.");
  }
  if (row.prompt !== undefined) {
    if (typeof row.prompt !== "string") return refusedAction();
    const raw = stripControl(row.prompt);
    if (Array.from(raw).length > ASK_PROMPT_MAX) {
      return incompleteAction(`Keep the character's instructions to ${ASK_PROMPT_MAX} characters.`);
    }
    patch.prompt = scrubPublicText(raw, ASK_PROMPT_MAX);
  }
  if (row.aliases !== undefined) {
    const aliases = plannedAskWords(row.aliases, ASK_NAME_MAX, 8, "the other names");
    if (!aliases.ok) return aliases;
    patch.aliases = aliases.words;
  }
  if (row.voice !== undefined) {
    const voice = plannedAskText(row.voice, ASK_TEXT_MAX, "the voice");
    if (!voice.ok) return voice;
    if (voice.text.includes("/") || voice.text.includes("\\")) return refusedAction();
    patch.voice = voice.text;
  }
  if (row.characterVoice !== undefined) {
    const voice = plannedVoiceId(row.characterVoice);
    if (voice === "refused") return refusedAction();
    patch.characterVoice = voice;
  }
  if (row.characterPitch !== undefined) {
    const pitch = plannedWhole(row.characterPitch, -12, 12, "the character pitch", true);
    if (!pitch.ok) return pitch;
    patch.characterPitch = pitch.value;
  }
  if (row.characterLengthScale !== undefined) {
    const scale = plannedWhole(row.characterLengthScale, LENGTH_SCALE_MIN, LENGTH_SCALE_MAX, "the character pace", false);
    if (!scale.ok) return scale;
    patch.characterLengthScale = scale.value;
  }
  if (row.model !== undefined) {
    const model = plannedAskText(row.model, ASK_TEXT_MAX, "the character's model");
    if (!model.ok) return model;
    patch.model = model.text;
  }
  if (row.temperature !== undefined) {
    const temperature = plannedWhole(row.temperature, 0, 2, "the temperature", false);
    if (!temperature.ok) return temperature;
    patch.temperature = temperature.value;
  }
  if (row.answerWords !== undefined) {
    const words = plannedWhole(row.answerWords, 1, 400, "the short-answer length", true);
    if (!words.ok) return words;
    patch.answerWords = words.value;
  }
  if (row.varietyCount !== undefined) {
    const variety = plannedWhole(row.varietyCount, 0, 20, "the variety", true);
    if (!variety.ok) return variety;
    patch.varietyCount = variety.value;
  }
  if (row.jokeChance !== undefined) {
    const chance = plannedWhole(row.jokeChance, 0, 1, "the joke chance", false);
    if (!chance.ok) return chance;
    patch.jokeChance = chance.value ?? 0;
  }
  if (row.jokeHint !== undefined) {
    const hint = plannedAskText(row.jokeHint, 200, "the joke hint");
    if (!hint.ok) return hint;
    patch.jokeHint = hint.text;
  }
  if (row.cranky !== undefined) {
    if (typeof row.cranky !== "boolean") return refusedAction();
    patch.cranky = row.cranky;
  }
  if (row.walkbackStyles !== undefined) {
    const styles = plannedAskWords(row.walkbackStyles, 200, 8, "the walk-back lines");
    if (!styles.ok) return styles;
    patch.walkbackStyles = styles.words;
  }
  if (row.variables !== undefined) {
    const variables = plannedAskVariables(row.variables);
    if (!variables.ok) return variables;
    patch.variables = variables.variables;
  }
  for (const key of ["avoidPhrases", "cannedLines"] as const) {
    if (row[key] === undefined) continue;
    if (row[key] === null) {
      patch[key] = null;
      continue;
    }
    const max = key === "avoidPhrases" ? 80 : 200;
    const lines = plannedAskWords(row[key], max, 20, key === "avoidPhrases" ? "the phrases to avoid" : "the canned lines");
    if (!lines.ok) return lines;
    patch[key] = lines.words;
  }
  if (row.blockedAnswer !== undefined) {
    if (row.blockedAnswer === null) {
      patch.blockedAnswer = null;
    } else {
      const answer = plannedAskText(row.blockedAnswer, 200, "the blocked answer");
      if (!answer.ok) return answer;
      patch.blockedAnswer = answer.text;
    }
  }
  if (Object.keys(patch).length === 0) return incompleteAction("Choose something to change on that character.");
  if (patch.id === undefined && patch.name === undefined) return incompleteAction("Every character needs a name.");
  return { ok: true, persona: patch };
}

/** A scrubbed string list inside a cap and a count. */
function plannedAskWords(
  value: unknown,
  max: number,
  cap: number,
  label: string,
): { ok: true; words: string[] } | { ok: false; refused: boolean; message: string } {
  if (!Array.isArray(value)) return refusedAction();
  if (value.length > cap) return incompleteAction(`Keep ${label} to ${cap} entries.`);
  const words: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return refusedAction();
    const raw = stripControl(item).trim();
    if (isUrl(raw) || isPath(raw)) return refusedAction();
    if (Array.from(raw).length > max) return incompleteAction(`Keep each entry in ${label} to ${max} characters.`);
    const word = scrubPublicText(raw, max);
    if (word && !words.includes(word)) words.push(word);
  }
  return { ok: true, words };
}

/** One character's variables: a key, a weight from 0 to 1, and a hint. */
function plannedAskVariables(value: unknown): { ok: true; variables: { key: string; weight: number; hint: string }[] } | { ok: false; refused: boolean; message: string } {
  if (!Array.isArray(value)) return refusedAction();
  if (value.length > 20) return incompleteAction("Keep the character's variables to 20.");
  const variables: { key: string; weight: number; hint: string }[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return refusedAction();
    const row = item as Record<string, unknown>;
    for (const key of Object.keys(row)) {
      if (key !== "key" && key !== "weight" && key !== "hint") return refusedAction();
    }
    if (typeof row.key !== "string") return refusedAction();
    const key = commandName(row.key);
    if (!key || key !== row.key.trim()) return incompleteAction("Every variable needs a key of letters, numbers, and underscores.");
    if (seen.has(key)) return incompleteAction("Two variables cannot share the same key.");
    seen.add(key);
    const weight = plannedWhole(row.weight === undefined ? 0 : row.weight, 0, 1, "the variable weight", false);
    if (!weight.ok) return weight;
    const hint = plannedAskText(row.hint === undefined ? "" : row.hint, 200, "the variable hint");
    if (!hint.ok) return hint;
    variables.push({ key, weight: weight.value ?? 0, hint: hint.text });
  }
  return { ok: true, variables };
}

/** One optional number: null passes through, and anything else must sit inside its bounds. */
function plannedWhole(
  value: unknown,
  min: number,
  max: number,
  label: string,
  whole: boolean,
): { ok: true; value: number | null } | { ok: false; refused: boolean; message: string } {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isFinite(value)) return refusedAction();
  if (whole && !Number.isInteger(value)) return incompleteAction(`Enter ${label} as a whole number from ${min} to ${max}.`);
  if (value < min || value > max) return incompleteAction(`Enter ${label} from ${min} to ${max}.`);
  return { ok: true, value };
}

/** The plain list of what one ask_profiles_save call changes, for the confirm sentence. Values are named, never label-only. */
export function askProfileChangePhrase(call: McpAskProfilesSaveCall): string {
  const parts: string[] = [];
  if (call.command !== undefined) parts.push(`the command "${call.command}"`);
  if (call.preset !== undefined) parts.push(`the preset "${call.preset}"`);
  if (call.model !== undefined) parts.push(`the model "${faithfulDigest(call.model, 60)}"`);
  if (call.baseUrl !== undefined) parts.push(call.baseUrl ? `the base URL ${call.baseUrl}` : "the base URL (turned off)");
  if (call.webhookUrl !== undefined) parts.push(call.webhookUrl ? `the webhook URL ${call.webhookUrl}` : "the webhook URL (turned off)");
  if (call.memory !== undefined) parts.push("the memory settings");
  if (call.personas !== undefined) {
    for (const persona of call.personas) parts.push(...askPersonaPhrases(persona));
  }
  return parts.join(", ");
}

/** What one character patch changes, with the prompt and lines named or digested, never label-only. */
function askPersonaPhrases(persona: McpAskPersonaPatch): string[] {
  const who = persona.name ?? persona.id ?? "a character";
  const parts: string[] = [];
  if (persona.prompt !== undefined) parts.push(`${who}'s prompt "${faithfulDigest(persona.prompt, 60)}"`);
  if (persona.cannedLines !== undefined) {
    parts.push(persona.cannedLines === null
      ? `${who}'s canned lines cleared`
      : `${who}'s canned lines "${faithfulDigest(persona.cannedLines.join(" | "), 60)}"`);
  }
  if (persona.blockedAnswer !== undefined) {
    parts.push(persona.blockedAnswer === null
      ? `${who}'s blocked answer cleared`
      : `${who}'s blocked answer "${faithfulDigest(persona.blockedAnswer, 60)}"`);
  }
  // Any other change on the character is still named, just without a payload.
  const other = Object.keys(persona).filter((key) => key !== "id" && key !== "prompt" && key !== "cannedLines" && key !== "blockedAnswer");
  if (parts.length === 0 && other.length > 0) parts.push(`the character "${who}"`);
  else if (other.length > 0) parts.push(`${who}'s other settings`);
  return parts;
}

/**
 * A timer name under the rule normalizeTimer itself applies: trimmed, one to
 * 40 characters, spaces and any other printable characters allowed, case
 * kept. It additionally refuses a URL or a path shape, because a name reaches
 * the confirm sentence and the audit summary.
 */
function botTimerName(value: unknown): string {
  if (typeof value !== "string") return "refused";
  const raw = stripControl(value).trim();
  if (!raw) return "";
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return "refused";
  if (Array.from(raw).length > BOT_TIMER_NAME_MAX) return "refused";
  return raw;
}

/** A command reply: one non-empty line inside the normalizer's cap, with no URL or path anywhere in it. */
function botReplyText(value: unknown): { ok: true; text: string } | { ok: false; refused: boolean; message: string } {
  if (typeof value !== "string") return refusedAction();
  const raw = stripControl(value).trim();
  if (!raw) return incompleteAction("A command needs a reply.");
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
  if (Array.from(raw).length > BOT_RESPONSE_MAX) return incompleteAction(`Keep the reply to ${BOT_RESPONSE_MAX} characters.`);
  const text = scrubPublicText(raw, BOT_RESPONSE_MAX);
  return text ? { ok: true, text } : incompleteAction("A command needs a reply.");
}

/** The timer lines: one to 30 non-empty lines inside the normalizer's caps, with no URL or path in any of them. */
function botTimerMessages(value: unknown): { ok: true; values: string[] } | { ok: false; refused: boolean; message: string } {
  if (!Array.isArray(value)) return refusedAction();
  if (value.length === 0) return incompleteAction("A timer needs at least one message.");
  if (value.length > BOT_TIMER_MESSAGES_MAX) return incompleteAction(`A timer can have up to ${BOT_TIMER_MESSAGES_MAX} lines.`);
  const lines: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return refusedAction();
    const raw = stripControl(item).trim();
    if (!raw) return incompleteAction("Fill in every timer line.");
    if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
    if (Array.from(raw).length > BOT_TIMER_LINE_MAX) return incompleteAction(`Keep each timer line to ${BOT_TIMER_LINE_MAX} characters.`);
    const line = scrubPublicText(raw, BOT_TIMER_LINE_MAX);
    if (!line) return incompleteAction("Fill in every timer line.");
    lines.push(line);
  }
  return { ok: true, values: lines };
}

/**
 * Aliases, each under the command-name rule and deduped. The loader has no
 * alias-count cap, and this layer adds none. An alias that repeats the command
 * name is dropped, which is what the loader does too.
 */
function botAliases(value: unknown): { ok: true; values: string[] } | { ok: false; refused: boolean; message: string } {
  if (!Array.isArray(value)) return refusedAction();
  const names: string[] = [];
  for (const item of value) {
    const name = actionCommand(item);
    if (name === "refused") return refusedAction();
    if (!name) return incompleteAction("An alias needs a name.");
    if (!names.includes(name)) names.push(name);
  }
  return { ok: true, values: names };
}

/**
 * Keywords, checked by the loader's own rule instead of letting it silently
 * drop an unusable phrase: lower case, one space between words, two to 80
 * characters including a letter or a number, and only letters, numbers,
 * spaces, apostrophes, hyphens, and underscores. Deduped, at most 20.
 */
function botKeywords(value: unknown): { ok: true; values: string[] } | { ok: false; refused: boolean; message: string } {
  if (!Array.isArray(value)) return refusedAction();
  const phrases: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return refusedAction();
    const raw = stripControl(item).trim();
    if (!raw) return incompleteAction("A keyword needs at least two letters or numbers.");
    if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
    const phrase = raw.toLowerCase().replace(/\s+/g, " ");
    if (Array.from(phrase).length > BOT_KEYWORD_MAX) return incompleteAction(`Keep each keyword to ${BOT_KEYWORD_MAX} characters.`);
    if (phrase.length < 2 || !/[\p{L}\p{N}]/u.test(phrase)) {
      return incompleteAction("A keyword needs at least two letters or numbers.");
    }
    if (/[^\p{L}\p{N}\s'_-]/u.test(phrase)) {
      return incompleteAction("A keyword can use letters, numbers, spaces, apostrophes, hyphens, and underscores.");
    }
    if (!phrases.includes(phrase)) phrases.push(phrase);
  }
  if (phrases.length > BOT_KEYWORDS_MAX) return incompleteAction(`Keep up to ${BOT_KEYWORDS_MAX} keywords.`);
  return { ok: true, values: phrases };
}

/** One platform target the bot's own normalizer accepts. Anything else is a real refusal, not a silent fallback to Twitch. */
function botPlatform(value: unknown): { ok: true; value: PlatformTarget } | { ok: false; refused: boolean; message: string } {
  if (typeof value !== "string" || !(BOT_PLATFORMS as readonly string[]).includes(value)) {
    return incompleteAction(`Choose a platform target: ${BOT_PLATFORMS.join(", ")}.`);
  }
  return { ok: true, value: value as PlatformTarget };
}

/** A whole number inside the normalizer's bounds. A numeric string is not accepted: the planner is stricter than the loader. */
function botWholeNumber(
  value: unknown,
  min: number,
  max: number,
  message: string,
): { ok: true; value: number } | { ok: false; refused: boolean; message: string } {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) return incompleteAction(message);
  return { ok: true, value };
}

/**
 * The poll creation draft the Polls page sends: a question, two to eight
 * options, and a duration in seconds. The bounds are the polls service's own
 * (`readDraft`), checked here so nothing outside them reaches it. Free text
 * gets chat_send's URL and path refusal and is scrubbed before it is accepted,
 * so the confirm sentence, the audit, and the service all carry the same text.
 */
function planPollStart(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "question" && key !== "options" && key !== "durationSec");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.question !== "string") return { ok: false, refused: false, message: "Enter a question." };
  const question = pollText(row.question, POLL_QUESTION_LIMIT);
  if (!question.ok && question.reason === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!question.ok && question.reason === "too-long") return { ok: false, refused: false, message: `A poll question can be up to ${POLL_QUESTION_LIMIT} characters.` };
  if (!question.ok) return { ok: false, refused: false, message: "Enter a question." };
  if (!Array.isArray(row.options)) return { ok: false, refused: false, message: "Add at least two options." };
  if (row.options.length > POLL_MAX_OPTIONS) return { ok: false, refused: false, message: `A poll can have up to ${POLL_MAX_OPTIONS} options.` };
  if (row.options.length < POLL_MIN_OPTIONS) return { ok: false, refused: false, message: "Add at least two options." };
  const options: string[] = [];
  for (const item of row.options) {
    if (typeof item !== "string") return { ok: false, refused: false, message: "Fill in every option." };
    const option = pollText(item, POLL_OPTION_LIMIT);
    if (!option.ok && option.reason === "refused") return { ok: false, refused: true, message: "That call is refused." };
    if (!option.ok && option.reason === "too-long") return { ok: false, refused: false, message: `A poll option can be up to ${POLL_OPTION_LIMIT} characters.` };
    if (!option.ok) return { ok: false, refused: false, message: "Fill in every option." };
    options.push(option.text);
  }
  const duration = typeof row.durationSec === "number" && Number.isFinite(row.durationSec) ? row.durationSec : null;
  if (duration === null || duration < POLL_DURATION_MIN_SEC || duration > POLL_DURATION_MAX_SEC) {
    return { ok: false, refused: false, message: "Choose a time from 5 seconds to 60 minutes." };
  }
  return { ok: true, call: { tool: "polls_start", draft: { question: question.text, options, durationSec: Math.round(duration) } } };
}

/** One poll text field: the scrubbed text, or why it cannot be used. */
type PollText = { ok: true; text: string } | { ok: false; reason: "refused" | "too-long" | "empty" };

/**
 * One free-text poll field, scrubbed and capped the way the poll form caps it.
 * "refused" is a URL or path, "too-long" is past the field's own limit, and
 * "empty" is text that scrubs to nothing.
 */
function pollText(value: string, max: number): PollText {
  const raw = stripControl(value).trim();
  if (!raw) return { ok: false, reason: "empty" };
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return { ok: false, reason: "refused" };
  if (raw.length > max) return { ok: false, reason: "too-long" };
  const text = scrubPublicText(raw, max);
  return text ? { ok: true, text } : { ok: false, reason: "empty" };
}

/** The text without control characters, the way the poll service's own cleanText strips them. */
function stripControl(value: string): string {
  let text = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) continue;
    text += char;
  }
  return text;
}

/** The announce and graph switches take exactly one boolean, never a guessed state. */
function planPollToggle(
  tool: "polls_announce" | "polls_graph_show",
  row: Record<string, unknown>,
): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "on");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  if (typeof row.on !== "boolean") return { ok: false, refused: true, message: "That call is refused." };
  return { ok: true, call: { tool, on: row.on } };
}

/**
 * The graph style takes one of the three styles the Poll widget offers. The
 * style path the renderer uses normalizes anything else to horizontal bars;
 * the planner refuses it instead, so a saved style is always one it named.
 */
function planPollGraphStyle(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "style");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const style = row.style;
  if (typeof style !== "string" || !(POLL_GRAPH_STYLES as readonly string[]).includes(style)) {
    return { ok: false, refused: true, message: "That call is refused." };
  }
  return { ok: true, call: { tool: "polls_graph_style", style: style as PollGraphStyle } };
}

/** The most scene bindings one call may replace the map with. An OBS scene list is far smaller. */
const SCENE_MAP_MAX = 200;
/** A scene name's cap. It is a name the person can read, not a body. */
const SCENE_NAME_MAX = 80;
/** A layout name's cap, the same 80 characters the layout normalizer keeps. */
const LAYOUT_NAME_MAX = 80;
/** A widget button field id, the shape the engine's own press entry accepts. */
const WIDGET_FIELD_ID = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

/**
 * Replace the whole scene map: every row names a scene and the saved layout it
 * shows. The map may be empty, which clears every binding. Names are names:
 * trimmed, non-empty, capped, and never a URL or a path shape. Two rows may not
 * name the same scene. The uuids the file stores are resolved on the server,
 * so they are never part of a call.
 */
function planSceneMapSet(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "map" && key !== "defaultLayoutId");
  if (extra.length > 0) return refusedAction();
  if (!Array.isArray(row.map)) return incompleteAction("List the scenes to bind, or an empty list to clear the map.");
  if (row.map.length > SCENE_MAP_MAX) return incompleteAction(`A scene map holds up to ${SCENE_MAP_MAX} scenes.`);
  const map: McpSceneMapInput[] = [];
  const seen = new Set<string>();
  for (const item of row.map) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return refusedAction();
    const entry = item as Record<string, unknown>;
    for (const key of Object.keys(entry)) {
      if (key !== "sceneName" && key !== "layoutId") return refusedAction();
    }
    if (typeof entry.sceneName !== "string") return incompleteAction("Every scene needs a name.");
    const sceneName = sceneNameText(entry.sceneName);
    if (sceneName === "refused") return refusedAction();
    if (!sceneName) return incompleteAction("Every scene needs a name.");
    if (seen.has(sceneName)) return incompleteAction(`The scene "${sceneName}" is listed twice.`);
    seen.add(sceneName);
    const layoutId = safeId(entry.layoutId);
    if (layoutId === "refused") return refusedAction();
    if (!layoutId) return incompleteAction("Every scene needs a saved layout.");
    map.push({ sceneName, layoutId });
  }
  if (row.defaultLayoutId === undefined) return { ok: true, call: { tool: "layouts_scene_map_set", map } };
  const defaultLayoutId = safeId(row.defaultLayoutId);
  if (defaultLayoutId === "refused") return refusedAction();
  if (!defaultLayoutId) return incompleteAction("That layout is not saved.");
  return { ok: true, call: { tool: "layouts_scene_map_set", map, defaultLayoutId } };
}

/** One scene name: trimmed, control characters dropped, capped, and never URL- or path-shaped. */
function sceneNameText(value: string): string {
  const raw = stripControl(value).trim();
  if (!raw) return "";
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return "refused";
  return scrubPublicText(raw, SCENE_NAME_MAX);
}

/** A layout the tool names by id: exactly one plain id, never a layout body. */
function planLayoutIdTool(tool: "layouts_duplicate" | "layouts_delete", row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "layoutId");
  if (extra.length > 0) return refusedAction();
  const layoutId = safeId(row.layoutId);
  if (layoutId === "refused") return refusedAction();
  if (!layoutId) return incompleteAction("That layout is not saved.");
  return { ok: true, call: { tool, layoutId } };
}

/** Create a layout from a saved source under a new name. The source is an id, never a layout body. */
function planLayoutCreate(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "sourceLayoutId" && key !== "name");
  if (extra.length > 0) return refusedAction();
  const sourceLayoutId = safeId(row.sourceLayoutId);
  if (sourceLayoutId === "refused") return refusedAction();
  if (!sourceLayoutId) return incompleteAction("That layout is not saved.");
  const name = plannedLayoutName(row.name);
  if (!name.ok) return name;
  return { ok: true, call: { tool: "layouts_create", sourceLayoutId, name: name.name } };
}

/** Rename a saved layout. Renaming the layout that is showing is allowed. */
function planLayoutRename(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "layoutId" && key !== "name");
  if (extra.length > 0) return refusedAction();
  const layoutId = safeId(row.layoutId);
  if (layoutId === "refused") return refusedAction();
  if (!layoutId) return incompleteAction("That layout is not saved.");
  const name = plannedLayoutName(row.name);
  if (!name.ok) return name;
  return { ok: true, call: { tool: "layouts_rename", layoutId, name: name.name } };
}

/** One layout name, scrubbed and capped the way the normalizer caps it; a URL or a path is refused. */
function plannedLayoutName(value: unknown): { ok: true; name: string } | { ok: false; refused: boolean; message: string } {
  if (typeof value !== "string") return refusedAction();
  const raw = stripControl(value).trim();
  if (!raw) return incompleteAction("Every layout needs a name.");
  if (isUrl(raw) || isPath(raw) || containsUrl(raw) || containsPath(raw)) return refusedAction();
  if (Array.from(raw).length > LAYOUT_NAME_MAX) return incompleteAction(`Keep the layout name to ${LAYOUT_NAME_MAX} characters.`);
  const name = scrubPublicText(raw, LAYOUT_NAME_MAX);
  return name ? { ok: true, name } : incompleteAction("Every layout needs a name.");
}

/** Press one button a widget declares. The field id's shape is checked here; the declaration is the desk's read. */
function planWidgetButton(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "widgetId" && key !== "fieldId");
  if (extra.length > 0) return refusedAction();
  const widgetId = safeId(row.widgetId);
  if (widgetId === "refused") return refusedAction();
  if (!widgetId) return incompleteAction("That widget is not on a layout.");
  if (typeof row.fieldId !== "string") return refusedAction();
  const fieldId = row.fieldId.trim();
  if (!WIDGET_FIELD_ID.test(fieldId)) return refusedAction();
  return { ok: true, call: { tool: "widget_button", widgetId, fieldId } };
}

/** Reset one goal widget's progress. The widget id is the whole call. */
function planGoalReset(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "widgetId");
  if (extra.length > 0) return refusedAction();
  const widgetId = safeId(row.widgetId);
  if (widgetId === "refused") return refusedAction();
  if (!widgetId) return incompleteAction("That widget is not on a layout.");
  return { ok: true, call: { tool: "overlay_goal_reset", widgetId } };
}

/** Start, pause, or reset one timer widget. The command is exactly the three words the IPC entry takes. */
function planOverlayTimerSet(row: Record<string, unknown>): ActionPlan {
  const extra = Object.keys(row).filter((key) => key !== "widgetId" && key !== "command");
  if (extra.length > 0) return refusedAction();
  const widgetId = safeId(row.widgetId);
  if (widgetId === "refused") return refusedAction();
  if (!widgetId) return incompleteAction("That widget is not on a layout.");
  if (row.command !== "start" && row.command !== "pause" && row.command !== "reset") {
    return incompleteAction("Choose start, pause, or reset.");
  }
  return { ok: true, call: { tool: "overlay_timer_set", widgetId, command: row.command } };
}

function planStream(row: Record<string, unknown>): { ok: true; call: McpCall } | { ok: false; refused: boolean; message: string } {
  const extra = Object.keys(row).filter((key) => key !== "applyAll" && key !== "title" && key !== "edits");
  if (extra.length > 0) return { ok: false, refused: true, message: "That call is refused." };
  const applyAll = row.applyAll === true;
  const title = typeof row.title === "string" ? cleanLine(row.title, 140) : "";
  if (title === "refused") return { ok: false, refused: true, message: "That call is refused." };
  if (!Array.isArray(row.edits)) return { ok: false, refused: false, message: "That stream update is incomplete." };
  if (row.edits.length > 3) return { ok: false, refused: false, message: "That stream update is incomplete." };
  const edits: PlatformStreamDraft[] = [];
  for (const item of row.edits) {
    const edit = asArgs(item);
    if (edit === "refused" || !edit) return { ok: false, refused: edit === "refused", message: edit === "refused" ? "That call is refused." : "That stream update is incomplete." };
    const draft = streamDraft(edit);
    if (draft === "refused") return { ok: false, refused: true, message: "That call is refused." };
    if (!draft) return { ok: false, refused: false, message: "That stream update is incomplete." };
    edits.push(draft);
  }
  if (applyAll && !title) return { ok: false, refused: false, message: "A title is required." };
  return { ok: true, call: { tool: "stream_update", request: { applyAll, title, edits } } };
}

function streamDraft(row: Record<string, unknown>): PlatformStreamDraft | "refused" | null {
  const extra = Object.keys(row).filter((key) => key !== "platform" && key !== "title" && key !== "gameId" && key !== "tags");
  if (extra.length > 0) return "refused";
  const platform = row.platform;
  if (platform !== "twitch" && platform !== "youtube" && platform !== "kick") return null;
  const title = typeof row.title === "string" ? cleanLine(row.title, 140) : "";
  if (title === "refused") return "refused";
  if (!title) return null;
  const draft: PlatformStreamDraft = { platform, title };
  if (row.gameId !== undefined) {
    const gameId = typeof row.gameId === "string" ? row.gameId.trim() : "";
    if (!gameId || gameId.length > 64 || isUrl(gameId) || isPath(gameId) || containsUrl(gameId)) return gameId ? "refused" : null;
    draft.gameId = gameId;
  }
  if (row.tags !== undefined) {
    if (!Array.isArray(row.tags) || row.tags.length > 10) return "refused";
    const tags: string[] = [];
    for (const tag of row.tags) {
      if (typeof tag !== "string") return "refused";
      const cleaned = cleanLine(tag, 25);
      if (cleaned === "refused" || !cleaned) return cleaned === "refused" ? "refused" : null;
      tags.push(cleaned);
    }
    draft.tags = tags;
  }
  return draft;
}

function asArgs(args: unknown): Record<string, unknown> | "refused" | null {
  if (args === undefined || args === null) return {};
  if (typeof args === "string") return jsonHasUrl(args) || isPath(args) ? "refused" : null;
  if (typeof args !== "object" || Array.isArray(args)) return "refused";
  return args as Record<string, unknown>;
}

const REFUSED_KEYS = new Set(["steps", "rule", "url", "path", "file", "filePath", "secret", "token", "authorization"]);

function hasRefusedKey(row: Record<string, unknown>, name: string): boolean {
  for (const [key, value] of Object.entries(row)) {
    if (REFUSED_KEYS.has(key)) return true;
    if (typeof value === "string" && name !== "chat_send" && (isUrl(value) || isPath(value))) return true;
    if (typeof value === "string" && name === "chat_send" && key !== "text" && (isUrl(value) || isPath(value))) return true;
  }
  return false;
}

function safeId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (!id) return null;
  if (isUrl(id) || isPath(id) || id.includes("://")) return "refused";
  if (id.length > 80 || /[\s/\\]/.test(id) || id.includes("..")) return "refused";
  return id;
}

function messageIdOf(value: unknown): string | "refused" | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (!id) return null;
  if (isUrl(id) || isPath(id) || id.includes("://") || /[\s/\\]/.test(id)) return "refused";
  if (id.length > 200) return null;
  return id;
}

function cleanLine(value: string, max: number): string | "refused" {
  const text = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!text) return "";
  if (isUrl(text) || isPath(text) || containsUrl(text)) return "refused";
  return [...text].slice(0, max).join("");
}

function jsonHasUrl(value: unknown): boolean {
  return /https?:\/\//i.test(JSON.stringify(value) ?? "");
}

/** An http(s) URL anywhere in the string, not only at its start. Applied to the string itself. */
function containsUrl(value: string): boolean {
  return /https?:\/\//i.test(value);
}

/**
 * A filesystem path anywhere in the string, not only at its start. A spoken
 * line refuses these outright rather than scrubbing a path out of the middle
 * of a sentence and speaking the remainder.
 */
function containsPath(value: string): boolean {
  return /(?:^|\s)(?:\/(?=[\w.@+-])|~\/|\.\.\/|[A-Za-z]:[\\/])/.test(value);
}

function isUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

function isPath(value: string): boolean {
  const text = value.trim();
  return /^(?:\/|~\/|\.\.\/|[A-Za-z]:[\\/])/.test(text) || text.includes("\\");
}
