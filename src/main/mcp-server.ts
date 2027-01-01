import type { IncomingMessage, ServerResponse } from "node:http";
import { readBodyBuffer } from "./http-body";
import { mediaIdForPath, sourceIdForPath } from "./install-ids";
import { jsonObject } from "../shared/record";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  ASK_TOOL_NAMES,
  HIGHLIGHTS_READ_TOOL_NAMES,
  HIGHLIGHTS_RUN_READ_TOOL_NAMES,
  MCP_RESOURCES,
  READ_TOOL_NAMES,
  isAuditedReadTool,
  redactActions,
  redactAskMemory,
  redactAskProfile,
  redactAskProfiles,
  redactBot,
  redactBotCommand,
  redactBotHook,
  redactBotLink,
  redactBotTimer,
  redactBlockedTerms,
  redactCharacterVoices,
  redactChat,
  redactChatLine,
  redactCategorySearch,
  redactConnections,
  redactEventAlerts,
  redactEvents,
  redactHooks,
  redactHighlightsCandidates,
  redactHighlightsAwaiting,
  redactHighlightsPending,
  redactHighlightsPool,
  redactHighlightsPreferences,
  redactHighlightsSettingsSlice,
  redactHighlightsProposal,
  redactHighlightsReview,
  redactHighlightsRun,
  redactHighlightsRuns,
  redactHighlightsSelection,
  redactHighlightsSettings,
  redactThumbnailStyleProfile,
  redactThumbnailStyles,
  redactHighlightsSources,
  redactHighlightsTranscript,
  highlightsBundleName,
  highlightsExportAudit,
  highlightsPoolAudit,
  highlightsReviewAudit,
  highlightsRunAudit,
  redactLayoutNames,
  redactLayouts,
  redactLiveValues,
  redactOverlaySettings,
  redactRedeems,
  redactPolls,
  redactSceneMap,
  redactSettings,
  redactShield,
  redactSoundTimers,
  redactSpeechSettings,
  redactStatus,
  redactStreamInfo,
  redactTts,
  redactUnbanRequests,
  redactUpdateStatus,
  redactWidgetState,
  readToolDescription,
  findSavedVoice,
  savedVoices,
  settingsSliceValue,
  unknownVoiceMessage,
  type McpAuditAfter,
  type McpAuditBefore,
  type McpAuditBeforeUnavailable,
  type McpActionsEnabled,
  type McpAuditStreamRow,
  type McpAskProfileRow,
  type McpBotCommandRow,
  type McpBotHookRow,
  type McpBotInvokeAudit,
  type McpBotTimerRow,
  type AuditedReadToolName,
  type McpCategoryRow,
  type McpChatLine,
  type McpHighlightsAwaiting,
  type McpHighlightsProposalAudit,
  type McpHighlightsProposalAuthor,
  type McpLayoutNameRow,
  type McpMediaRef,
  type McpRedeemRow,
  type McpUnbanRequestRow,
  type McpWidgetInstanceRow,
  type McpWidgetState,
  type ReadToolName,
} from "../shared/mcp-tools";
import { defaultMcpGrants, defaultMcpOptOut, MCP_BODY_MAX, MCP_INSTRUCTIONS, type McpGrants, type McpOptOut, type McpTokenRecord } from "../shared/mcp";
import type { RedeemCreateFields, RedeemWriteFields } from "../shared/redeems";
import { REDEEM_PROMPT_CLEAR_REFUSAL } from "../shared/redeems";
import { emptyRule, emptyStep, RULE_CAP, slug } from "../shared/actions-form";
import {
  confirmationSkippedForToken,
  confirmSentence,
  MCP_AUDIT_ERROR_MAX,
  MCP_CHAT_SUMMARY,
  MCP_CONFIRM_MS,
  MCP_MEDIA_UNKNOWN,
  namedAssistant,
  planMcpCall,
  planCategorySearch,
  planAskMemoryRead,
  planHighlightsRunArgs,
  planHighlightsTranscriptArgs,
  toolCategory,
  toolClass,
  toolGranted,
  visibleToolNames,
  type McpActionSaveCall,
  type McpActionStep,
  type McpAskPersonaPatch,
  type McpAskProfilesSaveCall,
  type McpAskReplyCall,
  type McpCall,
  type McpCommandSaveCall,
  type McpConfirmDetail,
  type McpEventAlertsSaveCall,
  type McpHookSaveCall,
  type McpThumbnailStyleSaveCall,
  type McpSoundTimerSaveCall,
  type McpTimerSaveCall,
} from "../shared/mcp-policy";
import { redactError } from "../shared/redact";
import { brand } from "../shared/brand";
import { commandName } from "../shared/values";
import { scrubPublicText } from "../shared/event-frame";
import { isBotInvokeResult, type BotInvokeInput, type BotInvokeOutcome, type BotInvokeRefusal, type BotInvokeResult } from "../shared/bot-invoke";
import { ALERT_KIND_LABELS, normalizeAlerts, type AlertDefinition, type AlertsFile } from "../shared/alerts";
import { MAX_SOUND_TIMERS, newSoundTimerId, soundTimerFromInput, type SoundTimerInput } from "../shared/sound-timers";
import { DEFAULT_ALERT_VOLUME } from "../shared/overlay-audio";
import type { PollGraphStyle } from "../shared/poll-graph";
import type { PollDraft } from "../shared/polls";
import { ASK_ANSWER_CHARS_MAX, newAskPersona, newAskProfile } from "../shared/ask-ai";
import type { SceneBinding } from "../shared/overlay-layout";
import type { HighlightPick } from "../shared/highlights-selection";
import type { ShortlistCandidate } from "../shared/highlights-shortlist";
import { HIGHLIGHTS_AGENT_STEPS, highlightsAgentRefusal, type HighlightsAgentStep, type HighlightsBrain } from "../shared/highlights";
import { planStreamEdits, type PlatformStreamDraft, type StreamEditRequest } from "../shared/stream-edit";
import { mergeSendTargets } from "../shared/send-targets";
import { AskBoard } from "./ask-board";
import { localAlertMedia } from "./alert-media";
import { candidateIdFor } from "./highlights/candidate-id";
import { formatYmd } from "./highlights/source";
import { proposalPickCap } from "../shared/highlights-proposal";
import { defaultThumbnailStyleProfile, sanitizeThumbnailStyleProfile, type ThumbnailStyleProfile } from "../shared/thumbnail-style";
import type { Logger } from "./logger";
import { McpAudit, type McpAuditConfirm, type McpAuditDetail, type McpAuditRecord } from "./mcp-audit";
import { AskSessions } from "./mcp-sessions";
import { McpGuardLock, McpRateLimit } from "./mcp-limit";
import { matchingToken, tokenExpired } from "./mcp-store";
import type { OverlayServer } from "./server";

const MCP_PATH = "/mcp";
const MCP_METHODS = ["GET", "POST", "DELETE"] as const;
const requestContext = new AsyncLocalStorage<McpRequestContext>();

export interface McpConfirmPrompt {
  sentence: string;
  signal: AbortSignal;
  /**
   * The confirmer calls this once its dialog is actually on screen. That is
   * when the call's confirm clock starts, so a call that waited behind other
   * dialogs gets its whole window once it is the one being shown. Only a
   * backstop, ten windows long, runs from the call's arrival until then; see
   * waitForConfirm. A confirmer that presents nothing, or that has no screen,
   * leaves it alone.
   */
  presented?: () => void;
}

export type McpConfirmer = (prompt: McpConfirmPrompt) => Promise<"allow" | "deny">;

export interface McpReadDesk {
  status(): unknown | Promise<unknown>;
  liveValues(): unknown | Promise<unknown>;
  /**
   * The stream form's own read: the live-value map plus the current Twitch
   * tags. Absent when the desk cannot offer it; stream_info_read then fails
   * like any other read with no desk method.
   */
  streamInfo?(): unknown;
  /** The same category search the Stream Info page uses. Empty is an empty list, not an error. */
  searchCategories?(query: string, platform: "twitch" | "kick"): unknown;
  events(): unknown | Promise<unknown>;
  chat(): unknown | Promise<unknown>;
  layouts(): unknown | Promise<unknown>;
  actions(): unknown | Promise<unknown>;
  redeems(): unknown | Promise<unknown>;
  soundTimers(): unknown | Promise<unknown>;
  /** Save one timer through the same entry `app:sound-timers-save` reaches. */
  saveSoundTimer?(input: SoundTimerInput): Promise<unknown>;
  /** Delete one timer through the same entry `app:sound-timers-delete` reaches. */
  deleteSoundTimer?(id: string): Promise<unknown>;
  /** The saved event alert definitions, the same screen the Alerts page reads. */
  eventAlerts?(): unknown;
  /** Save the whole alert file through the same entry `app:event-alerts-save` reaches. */
  saveEventAlerts?(file: unknown): Promise<unknown>;
  /** Play one saved definition through the same entry `app:event-alerts-test` reaches. */
  testEventAlert?(draft: unknown): Promise<unknown>;
  /** The alert master volume the overlay mixer shows, 0–1. */
  alertVolume?(): number;
  /** The shoutout clip master volume, 0–1. */
  shoutoutVolume?(): number;
  /** Save the alert master volume through the same entry `app:alert-volume` reaches. */
  saveAlertVolume?(volume: number): Promise<unknown>;
  /** Save the shoutout volume through the same entry `app:shoutout-volume` reaches. */
  saveShoutoutVolume?(volume: number): Promise<unknown>;
  /** Play a test shoutout clip through the same entry `app:shoutout-clips-test` reaches. */
  testShoutoutClip?(login: string): unknown;
  tts(): unknown | Promise<unknown>;
  bot(): unknown | Promise<unknown>;
  /** Where the bot runs, as the runtime's `botLink()` reports it: mode, address set, token set. */
  botLink?(): unknown;
  /** Start the embedded bot through the same stage entry the app's account desk uses, then report the bot state. A bot already running is a no-op. */
  startEmbeddedBot?(): Promise<unknown>;
  /** Stop the embedded bot through the same stage entry the app's account desk uses, then report the bot state. A stopped bot is a no-op. */
  stopEmbeddedBot?(): Promise<unknown>;
  /** The poll screen the Polls page shows: current poll, recent polls, and the saved settings. */
  polls(): unknown;
  audit(): unknown | Promise<unknown>;
  /**
   * The Ask screen the Ask page reads: every profile in full, with its
   * characters and the stored memory counts. Base addresses and webhook
   * addresses are on it; the server merges on this and never passes them on.
   */
  askProfiles?(): unknown;
  /** Save one whole Ask profile through the same entry `app:ask-save` reaches. The row it receives is the full merged profile. */
  saveAskProfile?(profile: unknown): Promise<unknown>;
  /** Delete one Ask profile through the same entry `app:ask-delete` reaches. */
  deleteAskProfile?(id: string): Promise<unknown>;
  /** Clear one profile's stored memory through the same entry `app:ask-memory` reaches. */
  clearAskMemory?(id: string): Promise<unknown>;
  /**
   * Run one profile's answer pipeline in text only through the app's own
   * silent test entry, and answer with the answer text. No speech plan is
   * built and nothing is posted.
   */
  testAskText?(id: string, question: string, personaId?: string): Promise<unknown>;
  /** Save a speech settings patch through the same entry `app:tts-settings` reaches, and answer with the panel. */
  saveSpeechSettings?(patch: unknown): Promise<unknown>;
  /** The saved settings object the Settings page reads. */
  settings?(): unknown;
  /** Save one settings patch through the same entry `app:update-settings` reaches. */
  saveSettings?(patch: unknown): Promise<unknown>;
  /** Turn the startup update check on or off through the updater's own `app:update-auto` entry. */
  setUpdateAutoCheck?(on: boolean): Promise<unknown>;
  /** The Accounts page's connection state, auth state, and the OBS connection view. */
  connections?(): unknown;
  /** The updater's recorded screen. Reading it never starts a check. */
  updateStatus?(): unknown;
  /** The Highlights settings block, the app's own saved value. Only allowlisted fields cross. */
  highlightsSettings?(): unknown;
  /** Every highlights run, as the window's run list reads them. */
  highlightsRuns?(): unknown;
  /** One run's full view, or a clean error when the run is gone. */
  highlightsRun?(runId: string): unknown;
  /** The recordings listing. The folder and each file's path stay in the desk. */
  highlightsSources?(): unknown;
  /** Every archived session, newest first, with bindings resolved (#443 CP-4). */
  highlightsSessions?(): unknown;
  /** The persisted shortlist without frames, for candidate id resolution. */
  highlightsCandidateList?(runId: string): unknown;
  /** One run's shortlist with transcript excerpts and cached frames. */
  highlightsCandidates?(runId: string): Promise<unknown>;
  /** One run's transcript in bounded pages (#938). No path crosses. */
  highlightsTranscript?(runId: string, page: number): unknown;
  /** One run's saved ordered picks. */
  highlightsSelection?(runId: string): unknown;
  /** One run's persisted model proposal. */
  highlightsProposal?(runId: string): unknown;
  /** One run's review view. */
  highlightsReview?(runId: string): unknown;
  /** The connection label and model one Highlights model call will use, when the app can resolve them. */
  highlightsModelTarget?(feature: "selection" | "titling"): unknown;
  /** Each judgment step's brain right now: none, a model, or the user's agent. */
  highlightsBrains?(): unknown;
  /** The steps one run is parked on for the agent (#539), or null when it waits on none. */
  highlightsAwaiting?(runId: string): unknown;
  /** Every run parked for the agent: its id, its source name, and the steps it waits on. No path. */
  highlightsPending?(): unknown;
  /** The compilation pool's read model: entries with live availability, collections, retained runs, startable sessions. */
  highlightsPool?(): unknown;
  /** The compilation availability of every listed recording and archived session (#753 MS-8). Paths stay in the desk. */
  highlightsCompilationAvailability?(): unknown;
  /** Budgeted durations for recording paths, for a compilation's scope summary. */
  highlightsSourceDurations?(paths: string[]): Promise<unknown>;
  /**
   * An agent's submission for a step the run is parked on, through the
   * service's agent door: the same validator and the same landing as a
   * model's reply. `label` is the submitting token's label, the one identity
   * the app can give the agent, and the service stamps it as the author.
   */
  submitHighlightsProposal?(runId: string, step: "selection" | "titling", content: unknown, label: string): Promise<unknown>;
  /** An agent's replacement of work it landed for a step itself, through the same door. */
  reviseHighlightsProposal?(runId: string, step: "selection" | "titling", content: unknown, label: string): Promise<unknown>;
  /** The same entries the window's highlights IPC calls reach. */
  startHighlightRun?(sourcePath: string): Promise<unknown>;
  /** Start a highlights run from an archived session by its id (#443 CP-4). */
  startHighlightSession?(sessionId: string): Promise<unknown>;
  /** Start a multi-stream compilation through MS-6's service door (#753 MS-8). */
  startHighlightCompilation?(input: unknown): Promise<unknown>;
  /** Assemble a compilation from pool entry ids through MS-6's service door. */
  startHighlightCompilationFromPool?(entryIds: string[]): Promise<unknown>;
  cancelHighlightRun?(runId: string): Promise<unknown>;
  retryHighlightRun?(runId: string): Promise<unknown>;
  discardHighlightRun?(runId: string): unknown;
  saveHighlightsSelection?(runId: string, picks: HighlightPick[]): Promise<unknown>;
  proposeHighlightsSelection?(runId: string): Promise<unknown>;
  draftHighlightsTitles?(runId: string): Promise<unknown>;
  startHighlightsReview?(runId: string, lines?: { reelTitleLine?: string; vodTitleLine?: string }): Promise<unknown>;
  approveHighlightsReview?(runId: string): Promise<unknown>;
  rejectHighlightsReview?(runId: string): Promise<unknown>;
  renderHighlightsReview?(runId: string): Promise<unknown>;
  generateHighlightsThumbnails?(runId: string, input: { reelTitleLine: string; vodTitleLine: string }): Promise<unknown>;
  chooseHighlightsThumbnail?(runId: string, option: "option-a" | "option-b"): Promise<unknown>;
  /** Persist the distinct VOD-thumbnail pick (#433), per source on a compilation (#753 MS-8). */
  chooseHighlightsVodThumbnail?(runId: string, option: "option-a" | "option-b", sourceKey?: string): Promise<unknown>;
  /** Save a run's current picks to the compilation pool, tagged with collection ids (#753 MS-8). */
  saveHighlightsPool?(runId: string, collectionIds: string[]): Promise<unknown>;
  /** Remove one pool entry, deleting its copied media (#753 MS-8). */
  removeHighlightPoolEntry?(poolId: string): Promise<unknown>;
  /** Remove one pool collection; its entries keep their media (#753 MS-8). */
  deleteHighlightPoolCollection?(collectionId: string): Promise<unknown>;
  /** Copy one rendered run's bundle into the export folder saved in the app (#451). */
  exportHighlightRun?(runId: string): Promise<unknown>;
  /** Publish a rendered run's reel to YouTube through the user's own connection (#433). */
  publishHighlightRun?(runId: string): Promise<unknown>;
  /** The shared blocked-word list, the same store the Safety page reads. */
  blockedWords?(): unknown;
  /** Replace the shared blocked-word list through the same entry `app:blocked-words-save` reaches. */
  saveBlockedWords?(input: unknown): Promise<unknown>;
  soundTimerTest?(id: string): Promise<unknown>;
  ttsSkip?(): Promise<unknown>;
  ttsPause?(): Promise<unknown>;
  ttsResume?(): Promise<unknown>;
  /**
   * Speak one line through the same inject path the Speech page's test line
   * uses. A name chooses one saved voice or persona; the desk resolves it and
   * answers an unknown name with a clean error before anything is spoken.
   */
  ttsSpeak?(text: string, name?: string): Promise<unknown>;
  alertSkip?(): Promise<unknown>;
  alertClear?(): Promise<unknown>;
  /**
   * A marker in the live highlights signals. Reports whether a recording
   * session was open, and that session's start on the recorder's clock. No
   * session: nothing was written, and the handler answers with a real error.
   */
  highlightsMarker?(): Promise<unknown>;
  chatSend?(text: string, platforms: readonly string[]): Promise<unknown>;
  /** The streamer's own send path. The message posts under the signed-in accounts, not the bot's. */
  chatSendSelf?(text: string, platforms: readonly string[]): Promise<unknown>;
  /** Pin one Twitch message. null duration pins until it is unpinned. */
  chatPin?(messageId: string, durationSeconds: number | null): Promise<unknown>;
  /** Unpin one Twitch message. */
  chatUnpin?(messageId: string): Promise<unknown>;
  /** The pending unban queue the window's own panel shows. */
  unbanRequests?(): unknown;
  /** Approve or deny one pending unban request through `app:resolve-unban-request`. */
  resolveUnbanRequest?(requestId: string, decision: "approved" | "denied", resolutionText?: string): Promise<unknown>;
  layoutShow?(layoutId: string): Promise<unknown>;
  /** Save the whole scene map through the same entry `app:overlay-layout-scenes` reaches. Bindings carry resolved uuids. */
  saveOverlayScenes?(patch: { defaultLayoutId?: string; map?: SceneBinding[] }): Promise<unknown>;
  /** The four layout authoring entries behind the MCP layout tools. Ids only; no layout body crosses. */
  duplicateOverlayLayout?(layoutId: string): Promise<unknown>;
  createOverlayLayout?(sourceLayoutId: string, name: string): Promise<unknown>;
  renameOverlayLayout?(layoutId: string, name: string): Promise<unknown>;
  deleteOverlayLayout?(layoutId: string): Promise<unknown>;
  /** The same entries `app:overlay-widget-button`, `app:overlay-layout-goal-reset`, and `app:overlay-layout-timer` reach. */
  pressOverlayWidgetButton?(widgetId: string, fieldId: string): unknown;
  resetOverlayGoal?(widgetId: string): Promise<unknown>;
  commandOverlayTimer?(widgetId: string, command: "start" | "pause" | "reset"): unknown;
  /** Installed overlay packages, with each package's declared fields. */
  widgetPackages?(): unknown;
  /** The registry check's update rows, or an empty list when the check could not run. */
  widgetRegistryUpdates?(): unknown;
  /** The OBS scene names and uuids the connection already holds. A desk with no OBS read has none. */
  obsScenes?(): unknown;
  redeemTest?(rewardId: string): Promise<unknown>;
  actionTrigger?(ruleId: string): Promise<unknown>;
  moderate?(command: { action: string; messageId: string; seconds?: number }): Promise<unknown>;
  /** The last-known Shield Mode state, the same three fields the app shows. */
  shieldMode?(): unknown;
  /**
   * Turn Shield Mode on or off through the same runtime entry the app's own
   * switch uses, then report the state Twitch left behind.
   */
  shieldSet?(active: boolean): Promise<unknown>;
  streamUpdate?(request: unknown): Promise<unknown>;
  redeemDelete?(rewardId: string): Promise<unknown>;
  /** Whether this Twitch login can change rewards, and whether its read scope is missing. */
  redeemCapability?(): unknown;
  /**
   * Create one channel reward through the same entry `app:redeems-create`
   * reaches, and answer with the new row from the returned snapshot. null when
   * the snapshot did not name it.
   */
  redeemCreate?(title: string, cost: number, extras: RedeemCreateFields): Promise<unknown>;
  /** Change a reward's title, cost, enabled flag, prompt, or cooldown through `app:redeems-update`. */
  redeemUpdate?(rewardId: string, patch: RedeemWriteFields): Promise<unknown>;
  commandDelete?(id: string): Promise<unknown>;
  timerDelete?(id: string): Promise<unknown>;
  /** Save the whole editor-shaped rules array through the desk's own save entry. */
  actionsSave?(rules: unknown): Promise<unknown>;
  /** Turn saved actions on or off through the same entry `app:actions-enabled` reaches. */
  actionsSetEnabled?(enabled: boolean): Promise<unknown>;
  /** Stop actions and turn them off, through the same entry `app:actions-panic` reaches. */
  actionsPanic?(): Promise<unknown>;
  /** Save one bot command through the same entry the Bot page uses. The row it receives is the full merged row. */
  saveCommand?(input: unknown): Promise<unknown>;
  /** Save one bot timer through the same entry the Bot page uses. The row it receives is the full merged row. */
  saveTimer?(input: unknown): Promise<unknown>;
  /** Save one chat hook through the same entry `app:bot-hook` reaches. The row it receives is the full merged hook. */
  saveHook?(input: unknown): Promise<unknown>;
  /** Delete one saved chat hook through the same entry the Bot page uses. */
  deleteHook?(id: string): Promise<unknown>;
  /** Send a test request to one saved chat hook through the same entry the Bot page uses. */
  testHook?(id: string): Promise<unknown>;
  /**
   * Run one bot command through the bot engine, the way the bot runs a chat
   * line (#580), and answer with what became of it. `by` on the input is the
   * calling token's label, set by the server at dispatch; it is never a call
   * argument.
   */
  invokeBotCommand?(input: BotInvokeInput): Promise<unknown>;
  /** Start a poll through the same service entry `app:polls-start` reaches. */
  pollsStart?(draft: PollDraft): Promise<unknown>;
  pollsEnd?(): Promise<unknown>;
  pollsCancel?(): Promise<unknown>;
  pollsRerun?(id: string): Promise<unknown>;
  pollsAnnounce?(on: boolean): Promise<unknown>;
  pollsShowGraph?(on: boolean): Promise<unknown>;
  pollsGraphStyle?(style: PollGraphStyle): Promise<unknown>;
  messageTarget?(messageId: string): Promise<unknown> | string;
  /** Present on a test double. The handler does not call it. layout_show uses layoutShow only. */
  obs?: { request: (method: string, params?: unknown) => Promise<unknown> };
}

interface McpRequestContext {
  token: McpTokenRecord;
  confirm: McpConfirmer;
  audit: McpAudit | null;
  guard: McpGuardLock;
  confirmMs: number;
  /** The audit session id every record made for this request carries. */
  session: string;
  /** Re-resolves this request's token from the live store by token id. Null once the token is revoked, and null once it has expired since the request arrived. */
  refreshToken: () => McpTokenRecord | null;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

type DeskReadToolName = Exclude<ReadToolName, "audit_recent" | "category_search" | "ask_memory_read" | (typeof HIGHLIGHTS_READ_TOOL_NAMES)[number]>;

const READERS: Record<DeskReadToolName, (desk: McpReadDesk) => Promise<unknown>> = {
  status_read: async (desk) => redactStatus(await desk.status()),
  live_values_read: async (desk) => redactLiveValues(await desk.liveValues()),
  stream_info_read: async (desk) => redactStreamInfo(await streamInfoRead(desk)),
  events_recent: async (desk) => redactEvents(await desk.events()),
  chat_recent: async (desk) => redactChat(await desk.chat()),
  unban_requests_list: async (desk) => redactUnbanRequests(await must(desk.unbanRequests, "The unban queue is not available.")()),
  layouts_list: async (desk) => redactLayouts(await desk.layouts()),
  overlay_settings_read: async (desk) => redactOverlaySettings(await desk.layouts()),
  widget_state_read: async (desk) => widgetStateView(desk),
  actions_list: async (desk) => redactActions(await desk.actions()),
  redeems_list: async (desk) => redactRedeems(await desk.redeems()),
  sound_timers_list: async (desk) => redactSoundTimers(soundTimerRows(await desk.soundTimers())),
  event_alerts_read: async (desk) => redactEventAlerts(await eventAlertsReadRows(desk)),
  tts_status: async (desk) => redactTts(await desk.tts()),
  bot_state_read: async (desk) => redactBot(await desk.bot()),
  hooks_list: async (desk) => redactHooks(await desk.bot()),
  bot_link_read: async (desk) => redactBotLink(await botLinkRead(desk)),
  polls_state: async (desk) => redactPolls(await desk.polls()),
  speech_settings_read: async (desk) => redactSpeechSettings(await desk.tts()),
  character_voices_read: async (desk) => redactCharacterVoices(await desk.tts()),
  ask_profiles_read: async (desk) => redactAskProfiles(await askProfilesRead(desk)),
  settings_read: async (desk) => redactSettings(await must(desk.settings, "The saved settings are not available.")()),
  connections_read: async (desk) => redactConnections(await must(desk.connections, "The connections are not available.")()),
  update_status_read: async (desk) => redactUpdateStatus(await must(desk.updateStatus, "The update status is not available.")()),
  blocked_terms_read: async (desk) => redactBlockedTerms(await must(desk.blockedWords, "The blocked word list is not available.")()),
};

const WRITE_DESCRIPTIONS: Record<McpCall["tool"], string> = {
  sound_timer_test: "Play a saved sound timer in the app. The overlay does not hear it.",
  tts_skip: "Skip the speech line that is playing.",
  tts_pause: "Pause the speech queue. A line already playing finishes; the next one waits.",
  tts_resume: "Resume the speech queue after a pause.",
  alert_skip: "Skip the alert the overlay is playing.",
  alert_clear: "Clear the overlay alert queue.",
  highlights_marker: "Mark this moment in the live session's highlights signals. Marks need a live session (streaming or recording).",
  chat_send: "Post a line through the bot on the named platforms. Confirmed in the app unless this token opts out.",
  chat_send_self: "Post a line in chat as the streamer, under the person's own name, not the bot's. Confirmed in the app unless the person has turned off this confirmation for the token in Settings.",
  chat_pin: "Pin one Twitch chat message, optionally for a number of seconds, or until it is unpinned. Pinning is reversible, so it needs no confirmation.",
  chat_unpin: "Unpin a Twitch chat message. Pinning is reversible, so it needs no confirmation.",
  tts_speak: "Speak a line aloud through the speech queue, in the default voice or one saved voice or persona. Confirmed in the app unless this token opts out.",
  layout_show: "Show a saved overlay layout. This does not change the OBS program scene.",
  redeem_test: "Run the redeem Test path, which can play on the overlay.",
  redeem_set_enabled: "Turn a channel point reward on or off. Confirmed in the app unless this token opts out.",
  action_trigger: "Run one saved action rule now. A webhook, chat, or alert step runs when that rule has it.",
  moderate_delete: "Delete one chat message the desk already has.",
  moderate_timeout: "Time out the author of one chat message.",
  moderate_ban: "Ban the author of one chat message.",
  moderate_unban: "Unban the author of one chat message. YouTube only lifts a ban this session created.",
  unban_request_resolve: "Approve or deny one pending Twitch unban request, with an optional note to the requester.",
  shield_set: "Turn Twitch Shield Mode on or off. Turning it on switches chat to your stricter Shield rules right away; turning it off returns chat to your usual rules.",
  stream_update: "Update the stream title, Twitch category, or Twitch tags.",
  redeem_create: "Create a channel point reward with a title and a cost, and optionally a prompt and a cooldown in seconds. It has no image until you add one in the app, and its alert starts as none.",
  redeem_update: "Change a channel point reward's title, cost, enabled flag, prompt, or cooldown in seconds. Only fields provided change, and only rewards Stream Cleric created can be changed. An empty prompt cannot clear one: Twitch keeps the saved prompt.",
  redeem_delete: "Delete a channel redeem.",
  command_delete: "Delete a saved bot command.",
  timer_delete: "Delete a saved bot timer.",
  actions_save: "Create or edit a saved action rule. A webhook address or media file can only reuse one already saved; this cannot introduce new web addresses or files.",
  actions_set_enabled: "Turn saved actions on or off. Confirmed in the app unless this token opts out.",
  actions_panic: "Stop saved actions and turn them off. It only stops things, so it needs no confirmation.",
  bot_start: "Start the embedded bot. A bot that is already running is left as it is, and the result reports the bot state afterwards.",
  bot_stop: "Stop the embedded bot. Chat, commands, timers, and hooks stop until it is started again. A bot that is already stopped is left as it is, and the result reports the bot state afterwards.",
  bot_restart: "Restart the embedded bot: stop it, then start it again. The result reports the bot state afterwards.",
  actions_delete: "Delete a saved action rule. This cannot be undone.",
  command_save: "Create or edit a saved bot command. Only the fields provided change on an edit. The reply cannot contain a web address or a file path.",
  command_set_enabled: "Turn a saved bot command on or off. Confirmed in the app unless this token opts out.",
  timer_save: "Create or edit a saved bot timer. Only the fields provided change on an edit. Its lines cannot contain a web address or a file path.",
  timer_set_enabled: "Turn a saved bot timer on or off. Confirmed in the app unless this token opts out.",
  sound_timers_save: "Create or edit a sound timer. Only the fields provided change on an edit. Files are chosen by media id from ones already saved in a timer or alert; no path is accepted.",
  sound_timers_delete: "Delete a saved sound timer. This cannot be undone.",
  event_alerts_save: "Change one saved event alert. Only the fields provided change. Its visual and sound are chosen by media id from files already saved in a timer or alert; no path is accepted.",
  event_alerts_test: "Test-play one saved event alert on the overlay. Viewers can see and hear it.",
  volumes_set: "Set the alert volume, the shoutout volume, or both, as whole percentages.",
  shoutout_clips_test: "Play a test shoutout clip for one Twitch channel on the overlay. Viewers can see and hear it.",
  bot_command_invoke: "Run one saved bot command or built-in bot command on one platform through the bot engine, with a viewer's permissions: nothing runs that needs mod, vip, subscriber, or streamer rights, and moderation commands never run. Cooldowns apply. If the command runs, its reply posts as the account the bot is set to post as on that platform, which can be the channel's own account. Confirmed in the app unless this token opts out.",
  hook_save: "Create or edit a saved chat hook. Only the fields provided change on an edit. Its address can only reuse one already saved in a saved rule or hook; turn on new webhook addresses for this token in Settings to allow a new one. The address goes through the bot's own URL check and is never returned, and a signing secret is neither accepted nor returned. Confirmed in the app unless this token opts out.",
  hook_test: "Send a test request to one saved chat hook. The reply is redacted, and no address or secret is returned.",
  hook_delete: "Delete a saved chat hook. This cannot be undone.",
  polls_start: "Start a chat poll with a question, two to eight options, and a duration. Viewers vote with !a, !b, and so on.",
  polls_end: "End the running poll, close voting, and show the winner.",
  polls_cancel: "Cancel the running poll without announcing a winner.",
  polls_rerun: "Run a poll from the recent list again with the same question, options, and duration.",
  polls_announce: "Turn the poll start and end announcements in chat on or off.",
  polls_graph_show: "Show or hide the live poll graph on the overlay.",
  polls_graph_style: "Set the poll graph style: horizontal bars, vertical bars, or a pie chart.",
  layouts_scene_map_set: "Replace the saved scene map, so the named OBS scenes show the named saved layouts. The whole map is replaced; an empty list clears every binding. Scene names only: this writes the app's own map and never talks to OBS.",
  layouts_create: "Create a saved overlay layout from an existing one and give it a name. The new layout is not made active.",
  layouts_duplicate: "Copy a saved overlay layout under a new name. The copy is not made active.",
  layouts_rename: "Rename a saved overlay layout. The layout that is showing may be renamed.",
  layouts_delete: "Delete a saved overlay layout. Its scene bindings and its default go with it, the layout that is showing cannot be deleted, and this cannot be undone.",
  widget_button: "Press one button a widget declares. The widget must be on a layout and the field must be one of its buttons.",
  overlay_goal_reset: "Reset a goal widget's progress to zero.",
  overlay_timer_set: "Set a timer widget's state: start, pause, or reset to zero. It does not set a duration.",
  speech_settings_set: "Change the built-in speech settings. Only the fields provided change. The saved voice is chosen by its installed id; a file path is never accepted.",
  ask_profiles_save: "Create or edit one Ask profile: its command, preset, model, characters, memory settings, and its two outbound web addresses. A web address can only reuse one already saved on a profile in the same field: a base URL for the base URL, a webhook URL for the webhook URL. There is no key field.",
  ask_profiles_delete: "Delete an Ask profile. Its saved key and webhook secret go with it. This cannot be undone.",
  ask_memory_clear: "Clear one Ask profile's stored memory. The questions and facts it remembers are erased.",
  ask_test: "Run one Ask profile's answer pipeline in text only and return the answer. Nothing is spoken and nothing is posted. Confirmed in the app unless this token opts out. Needs the speech grant, because it uses the profile's stored memory.",
  highlights_run_start: "Start a highlights run on one recording from the recordings folder, by its source id, or on one archived session, by its session id. Exactly one of sourceId or sessionId is accepted; no file path is accepted. Give an ordered sources list of source ids and session ids instead to start a multi-stream compilation through the same door; a duplicate VOD refuses unless confirmDuplicateVod is true. Confirmed in the app unless this token opts out.",
  highlights_run_cancel: "Cancel a running highlights run. A run that already ended refuses. Confirmed in the app unless this token opts out.",
  highlights_run_retry: "Retry the step a failed or interrupted highlights run stopped on. Any other status refuses. Confirmed in the app unless this token opts out.",
  highlights_run_discard: "Remove a finished highlights run and its folder. A running run must be cancelled first, and this cannot be undone.",
  highlights_review_start: "Move a highlights run from draft to in-review and render its previews, with optional reel and VOD title lines. Confirmed in the app unless this token opts out.",
  highlights_review_render: "Run the final render of a highlights run from approved. Any other review state refuses, so the approval is never bypassed. Confirmed in the app unless this token opts out.",
  highlights_review_approve: "Approve a cut in review and run the final render. The confirm sentence names the run and says the final render will run. Confirmed in the app unless this token opts out.",
  highlights_review_reject: "Reject a cut in review or approved and return the run to draft. Confirmed in the app unless this token opts out.",
  highlights_thumbnail_generate: "Generate the two thumbnail options from the two title lines while the review is a draft or in review. Once the review is approved, the thumbnails are frozen; rejecting it back to draft allows generation again. No logo path is accepted; the app renders without a logo when none was chosen. Confirmed in the app unless this token opts out.",
  highlights_thumbnail_choose: "Persist one of the two generated thumbnail options. The target is the reel or a VOD; a VOD target names the stream by its source key on a compilation. Confirmed in the app unless this token opts out.",
  highlights_selection_save: "Replace a highlights run's ordered picks by candidate id. Unknown ids refuse before the dialog and at dispatch. On a multi-stream run each pick keeps the source its candidate belongs to. Confirmed in the app unless this token opts out.",
  highlights_preferences_save: "Replace the Highlights AI preferences: the free-text style guide the moment-picking and titling prompts follow. The whole text is replaced each call; an empty text clears it. Longer than 10,000 characters refuses rather than truncating. Confirmed in the app unless this token opts out.",
  highlights_settings_save: "Change the Highlights settings that are not folder paths: the lead-in skip seconds and the auto-prepare toggle. Folder paths are never accepted. Set the source and export folders in the app. Confirmed in the app unless this token opts out.",
  highlights_propose_selection: "Run the selection step of a highlights run. With a model as that step's brain, the model pulls clips straight from the run's transcript and this spends the person's model money. With the person's agent as the brain, the run parks and waits for the agent to read the transcript and submit through highlights_proposal_submit instead; no model is called. With none, the call refuses.",
  highlights_titles_draft: "Run the titling step of a highlights run. With a model as that step's brain, the model drafts titles and thumbnail lines from the current picks and this spends the person's model money. With the person's agent as the brain, the run parks and waits for the agent to submit instead; with none, the call refuses.",
  highlights_proposal_submit: "Submit picks or titles for a highlights run as the person's agent, for a step the run is parked waiting on. Read the full transcript with highlights_transcript_read and submit spans by start, end, and reason; on a run with a shortlist you may instead pick moments by candidate id in play order. Give titles and thumbnail lines as text, which is scrubbed and cut to the lengths the reel keeps. The same validation as a model draft applies: 30–90 seconds is a guide, never a rejection. The proposal records the agent as its author, and the person still reviews and approves it in the app. Confirmed in the app unless this token opts out.",
  highlights_proposal_revise: "Replace the picks or titles submitted for a highlights run by the person's agent, while the review is still a draft and that step is still set to the agent. The same validation applies. It refuses over a model's draft or a reassigned step. Confirmed in the app unless this token opts out.",
  highlights_export: "Copy a rendered highlights run's bundle — its reel, the thumbnails that exist, and a title-options file — into the export folder saved in the app. The folder is never an argument and is not reported back. Confirmed in the app unless this token opts out.",
  highlights_publish: "Publish a highlights run: upload its rendered reel to YouTube through your own connected account and apply the VOD title and thumbnails you chose. Only a rendered run can be published, and the video posts publicly. Confirmed in the app unless this token opts out.",
  thumbnail_style_save: "Save or clear one thumbnail style profile, Reel or VOD. The profile is validated by the app's own thumbnail-style normalizer. A custom font file, the logo image, and a panel image are file paths: this tool never accepts or reports them, so set them in the app. Confirmed in the app unless this token opts out.",
  highlights_pool_save: "Save a highlights run's current picks to the compilation pool, tagged with the collection ids given. Re-saving a run that already has saved moments replaces them and deletes their copied media, which needs the deletes permission. Confirmed in the app unless this token opts out.",
  highlights_pool_remove: "Remove one saved moment or one named collection from the compilation pool. Removing a moment deletes its copied media; removing a collection keeps the moments and makes them unsorted. This cannot be undone.",
  highlights_compilation_start: "Assemble a compilation from saved moments in the pool, by their entry ids. A moment whose media is unavailable refuses the whole assembly. Confirmed in the app unless this token opts out.",
  settings_set: "Change one allowlisted app setting. The value goes through the app's own settings save, so its validation and normalization are the app's. A file path is never accepted.",
  blocked_terms_set: "Replace the shared blocked-word list. Each word goes through the store's own parser and the list is capped at its bounds; Bot, Speech, and Ask project from the one list.",
  audit_export: "Export the full MCP audit log: the file name and the complete text the app's own export button would save. The call returns the text; it does not save or write a file, and it never clears the log. Needs the safety grant. Confirmed in the app unless this token opts out.",
};

const noArgs = fromJsonSchema<Record<string, never>>({ type: "object", properties: {} });
const anyArgs = fromJsonSchema<Record<string, unknown>>({ type: "object", additionalProperties: true });
// ask_reply registers with anyArgs, not a field schema: a schema refusal
// would happen inside the SDK, before the handler, and leave no audit
// record. With anyArgs every malformed reply reaches the handler, which
// answers it the same way and records the refusal (recordIncompleteReply).
/** What an ask_reply with no question id or no text is answered, and what its record says. */
const INCOMPLETE_REPLY = "That call is incomplete.";
/** What a highlights_marker call is answered when no live session is open. Nothing was written. */
const NOT_RECORDING = "No live session is open (not streaming or recording), so there is nothing to mark.";
/**
 * The note a redeem_create result carries. The app's create entry takes a
 * title, a cost, and optionally a prompt and a cooldown; the new reward has no
 * image and no alert behaviour until the person sets those on the Redeems page.
 */
const REDEEM_CREATED_NOTE = "A new redeem has no image until you add one in the app, and its alert starts as none.";

/**
 * Loopback handler. It does not call listen.
 * A missing token, a wrong token, and an expired one answer 401 with the same
 * empty JSON body.
 * Tokens without the Ask grant stay stateless. A token with the Ask grant can
 * open a session; its GET is the question stream. Tool calls with no session id
 * still run. Live and guarded calls wait on the confirmer, for as long as that
 * call's dialog has been on screen. The default confirmer denies.
 * A session follows its token's stored state: once the token is revoked, has
 * expired, the switch is off, or the Ask grant is gone, the session is dropped,
 * its stream is closed, and no question is pushed to it.
 */
export function createMcpRouteHandler(options: {
  desk: McpReadDesk;
  tokens: () => readonly { digest: string; id?: string; label?: string; grants?: McpGrants; optOut?: McpOptOut; expiresAt?: number; allowChatAsSelf?: boolean; allowNewWebhooks?: boolean }[];
  log: Logger;
  version: string;
  confirm?: McpConfirmer;
  audit?: McpAudit | null;
  confirmMs?: number;
  now?: () => number;
  board?: AskBoard;
  /**
   * Whether this desk's MCP switch is on. The route is registered only while
   * it is, and a held Ask session does not outlive it: the stream opened before
   * is closed and no question is pushed to it. Left out, the switch counts as
   * on, which is right for a handler whose route is never taken off.
   */
  enabled?: () => boolean;
  /**
   * Told that a presented secret matched a record, with that record's id and
   * the handler's clock. It runs once per authenticated request and never for
   * a missing, wrong, revoked, or expired secret. A matched row without an id
   * is not reported: it has no record to mark.
   */
  markUsed?: (id: string, now: number) => void;
  /**
   * The rate limiter the handler uses. The caller may share it with another
   * door (the chat-recent HTTP route) so the same lines cannot be read at
   * double the intended rate (#617).
   */
  limit?: McpRateLimit;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const confirm = options.confirm ?? (async () => "deny" as const);
  const audit = options.audit ?? null;
  const confirmMs = options.confirmMs ?? MCP_CONFIRM_MS;
  const limit = options.limit ?? new McpRateLimit(options.now);
  const guard = new McpGuardLock();
  const board = options.board ?? new AskBoard();
  const sessions = new AskSessions({
    now: options.now,
    board,
    audit,
    openServer: (token) => buildServer(options.desk, options.version, board, token.grants),
    // A session is asked about its token on every push and prune, and the
    // answer comes from the store as it is now, not as it was when the session
    // opened. The lookup is the one refreshToken makes, by token id, so a row
    // with no id is found by its digest the same way.
    tokenLive: (tokenId) => {
      if (options.enabled?.() === false) return false;
      const fresh = tokenRecord(options.tokens().find((row) => (row.id || row.digest) === tokenId) ?? null);
      return fresh !== null && !tokenExpired(fresh, (options.now ?? Date.now)()) && fresh.grants.ask === true;
    },
  });
  const sessionOf = sessionIds(sessions);
  const handler = createMcpHandler(
    () => buildServer(options.desk, options.version, board),
    {
      legacy: "stateless",
      maxRequestBodySize: MCP_BODY_MAX,
      onerror: (error) => options.log.error("mcp request failed", { message: error.message }),
    },
  );
  const node = toNodeHandler(handler, {
    maxRequestBodySize: MCP_BODY_MAX,
    onerror: (error) => options.log.error("mcp request failed", { message: error.message }),
  });
  let refused = 0;
  let batched = 0;
  let oversized = 0;
  return async (req, res) => {
    if (req.url) req.url = stripTokenQuery(req.url);
    const presented = bearer(headerString(req.headers.authorization));
    delete req.headers.authorization;
    const now = (options.now ?? Date.now)();
    const matched = matchingToken(presented, options.tokens());
    const token = tokenRecord(matched);
    // An expired token goes the way of one that is missing, wrong, or revoked:
    // the same answer, the same log line, no audit record, and no use to mark.
    if (!token || tokenExpired(token, now)) {
      refused += 1;
      options.log.warn("mcp auth refused", { refused });
      void audit?.counted("auth_refused", "", `${refused} requests refused without a valid token.`);
      sendJson(res, 401, {});
      return;
    }
    // Authenticated, so the token was used. A list of bare digests has no record to mark.
    if (matched?.id) options.markUsed?.(matched.id, now);
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "DELETE" && !(token.grants.ask && headerString(req.headers["mcp-session-id"]))) {
      sendJson(res, 200, {});
      return;
    }
    const session = sessionOf(token, headerString(req.headers["mcp-session-id"]));
    let parsed: unknown;
    if (method !== "GET" && method !== "HEAD") {
      const body = await readBodyBuffer(req, MCP_BODY_MAX);
      if (body === null) {
        oversized += 1;
        void audit?.counted("oversize_refused", "", `${oversized} oversized requests refused.`);
        sendJson(res, 413, {});
        return;
      }
      if (body.length > 0) {
        try {
          parsed = JSON.parse(body.toString("utf8")) as unknown;
        } catch {
          parsed = undefined;
        }
      }
    }
    if (Array.isArray(parsed)) {
      // A batch gets no screening and no rate bucket, yet the SDK would run
      // every entry. No legitimate client sends batches, so refuse them all
      // before any call is planned. Counted as a summary, not one row each.
      batched += 1;
      void audit?.counted("batch_refused", "", `${batched} batched requests refused.`);
      sendJson(res, 400, {});
      return;
    }
    const call = rpcCall(parsed);
    if (call && call.method === "tools/call" && toolClass(call.name) === "ask" && token.grants.ask !== true) {
      sendToolError(res, call.id, "");
      return;
    }
    const screenedCall = call && call.method === "tools/call" && screened(token, call.name) ? call : null;
    const planned = screenedCall ? planMcpCall(screenedCall.name, screenedCall.args) : null;
    // The bucket is taken before anything is recorded or run, and a refused
    // call spends its tool's bucket too: a flood of refusals is throttled at
    // that rate like any other call, instead of writing a record per call.
    const bucket = call ? countedBucket(token, call.method, call.name) : null;
    if (bucket) {
      const slot = limit.take(token.id, bucket);
      if (!slot.ok) {
        // No call was planned, so there are no arguments to keep.
        await audit?.record({
          label: token.label,
          tool: call?.name || "read",
          summary: "rate limit",
          result: "error",
          confirm: "none",
          session,
        });
        sendJson(res, 429, {}, { "Retry-After": String(slot.retryAfter) });
        return;
      }
    }
    if (planned && !planned.ok && call) {
      // Validation refused these arguments, so the record keeps none of them.
      await audit?.record({
        label: token.label,
        tool: call.name,
        summary: planned.message,
        result: "error",
        confirm: "none",
        session,
      });
      sendToolError(res, call.id, planned.message);
      return;
    }
    // An ungranted guarded or unknown tool call: the SDK answers "Tool not
    // found", but the attempt is still throttled and recorded (#619). Reads
    // and uncounted RPC methods keep their existing handling.
    if (call && call.method === "tools/call" && planned === null) {
      const kind = toolClass(call.name);
      if (kind === "guarded" || kind === null) {
        await audit?.record({
          label: token.label,
          tool: call.name,
          summary: "That tool is not available.",
          result: "error",
          confirm: "none",
          session,
        });
      }
    }
    // Re-resolves this request's token from the live store by token id. Null once
    // the token is revoked, and null once it has expired since this request arrived.
    const refreshToken = (): McpTokenRecord | null => {
      const fresh = tokenRecord(options.tokens().find((row) => (row.id || row.digest) === token.id) ?? null);
      return fresh && !tokenExpired(fresh, (options.now ?? Date.now)()) ? fresh : null;
    };
    const context: McpRequestContext = { token, confirm, audit, guard, confirmMs, session, refreshToken };
    await requestContext.run(context, async () => {
      if (token.grants.ask && sessions.wants(req, parsed)) {
        await sessions.handle(req, res, parsed, token);
        return;
      }
      await node(req, res, parsed);
    });
  };
}

/**
 * Audit session ids for one route handler.
 *
 * The transport is stateless: a request carries nothing that ties it to the
 * request before it, so "one token, one app run" is the finest honest boundary
 * this server can draw. A token is handed one id the first time it calls
 * during this handler's life, every later call in that life reuses it, and
 * each token is handed its own, so a run reads as one story per token and
 * two tokens never share an id. When a token with the Ask grant works inside
 * a real MCP session, that session's id replaces the run id for the calls
 * inside it, because there the transport does give a finer boundary.
 */
function sessionIds(ask: Pick<AskSessions, "live">): (token: McpTokenRecord, mcpSession: string) => string {
  const byToken = new Map<string, string>();
  return (token, mcpSession) => {
    if (mcpSession && ask.live(mcpSession, token.id)) return mcpSession;
    let id = byToken.get(token.id);
    if (!id) {
      id = randomUUID();
      byToken.set(token.id, id);
    }
    return id;
  };
}

/** Register /mcp while the switch is on. While it is off the path is the usual 404. */
export function syncMcpRoute(
  server: OverlayServer,
  enabled: boolean,
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
): void {
  for (const method of MCP_METHODS) server.dropRoute(method, MCP_PATH);
  if (!enabled) return;
  for (const method of MCP_METHODS) {
    server.registerRoute(method, MCP_PATH, (req, res) => handler(req, res));
  }
}

function buildServer(desk: McpReadDesk, version: string, board: AskBoard, grants = requestContext.getStore()?.token.grants ?? defaultMcpGrants()): McpServer {
  const server = new McpServer(
    { name: "stream-cleric", version },
    { instructions: MCP_INSTRUCTIONS },
  );
  for (const name of visibleToolNames(grants)) {
    if ((ASK_TOOL_NAMES as readonly string[]).includes(name)) {
      registerAskTool(server, board, name);
      continue;
    }
    if (name === "category_search") {
      server.registerTool(
        name,
        { description: readToolDescription(name), inputSchema: anyArgs },
        async (args) => {
          const planned = planCategorySearch(args ?? {});
          if (!planned.ok) return fail(planned.message);
          return toolResult(readCategorySearch(desk, planned.call));
        },
      );
      continue;
    }
    if (name === "ask_memory_read") {
      server.registerTool(
        name,
        { description: readToolDescription(name), inputSchema: anyArgs },
        async (args) => {
          // The speech grant gates this read, and it is re-checked here because
          // a session server keeps the tools it opened with: a downgrade stops
          // the next read exactly as it stops the next write.
          const ctx = requestContext.getStore();
          const fresh = ctx?.refreshToken() ?? null;
          if (!fresh || !toolGranted(fresh.grants, name)) return fail(`Tool ${name} not found`);
          const planned = planAskMemoryRead(args ?? {});
          if (!planned.ok) return fail(planned.message);
          return toolResult(readAskMemory(desk, planned.call.id));
        },
      );
      continue;
    }
    if ((HIGHLIGHTS_READ_TOOL_NAMES as readonly string[]).includes(name)) {
      // #975: a Highlights read may now sit behind the Highlights grant too
      // (thumbnail_style_read). Re-check it on every call the way the plain
      // read branch does, because a session server keeps the tools it opened
      // with.
      const categoryRead = toolCategory(name) !== null;
      server.registerTool(
        name,
        { description: readToolDescription(name as ReadToolName), inputSchema: anyArgs },
        async (args) => {
          if (categoryRead) {
            const fresh = requestContext.getStore()?.refreshToken() ?? null;
            if (!fresh || !toolGranted(fresh.grants, name)) return fail(`Tool ${name} not found`);
          }
          return toolResult(readHighlightsTool(desk, name as ReadToolName, args ?? {}));
        },
      );
      continue;
    }
    if ((READ_TOOL_NAMES as readonly string[]).includes(name)) {
      // A read that needs a grant category is re-checked on every call, the
      // way ask_memory_read is and the way a write is at dispatch: a session
      // server keeps the tools it opened with, so a category taken off the
      // token since must stop the next read. The category is read through the
      // classification the tool list is built from, so a read that starts to
      // need a category is re-checked here without a case of its own. A read
      // any token may call is served as it always was.
      const categoryRead = toolCategory(name) !== null;
      server.registerTool(
        name,
        { description: readToolDescription(name as ReadToolName), inputSchema: noArgs },
        async () => {
          if (categoryRead) {
            const fresh = requestContext.getStore()?.refreshToken() ?? null;
            if (!fresh || !toolGranted(fresh.grants, name)) return fail(`Tool ${name} not found`);
          }
          return toolResult(readTool(desk, name as ReadToolName));
        },
      );
      continue;
    }
    server.registerTool(
      name,
      { description: WRITE_DESCRIPTIONS[name as McpCall["tool"]], inputSchema: anyArgs },
      async (args) => {
        const planned = planMcpCall(name, args ?? {});
        if (!planned.ok) return fail(planned.message);
        const ctx = requestContext.getStore();
        if (!ctx) return fail("That call failed.");
        return runWrite(desk, ctx, planned.call);
      },
    );
  }
  for (const resource of MCP_RESOURCES) {
    server.registerResource(
      resource.name,
      resource.uri,
      { mimeType: "application/json" },
      async (uri) => {
        // `highlights_pending` has no tool behind it: it is the parked-run
        // list the agent polls, read straight from the desk. Reading it
        // changes nothing, the way every other resource read does.
        const value = resource.tool === "highlights_pending"
          ? redactHighlightsPending(await must(desk.highlightsPending, "Highlights is still starting.")())
          : await readTool(desk, resource.tool);
        return {
          contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(value) }],
        };
      },
    );
  }
  return server;
}

function registerAskTool(server: McpServer, board: AskBoard, name: string): void {
  if (name === "ask_pending") {
    server.registerTool(
      name,
      {
        description: "Questions offered to this token that are still unanswered. Each row has a question id, display name, platform, the question, and the persona name. There is no user id.",
        inputSchema: noArgs,
      },
      async () => {
        const value = { questions: board.pending() };
        await recordSensitiveRead("ask_pending", value);
        return ok(value);
      },
    );
    return;
  }
  server.registerTool(
    name,
    {
      description: "Answer one offered question. The text is the answer and nothing else. The first reply for that id wins.",
      inputSchema: anyArgs,
    },
    async (args) => {
      const questionId = typeof args?.questionId === "string" ? args.questionId.trim() : "";
      const text = typeof args?.text === "string" ? args.text.trim() : "";
      if (!questionId || !text) {
        await recordIncompleteReply(requestContext.getStore());
        return fail(INCOMPLETE_REPLY);
      }
      const reply: McpAskReplyCall = { tool: "ask_reply", questionId, text };
      const result = board.reply(questionId, text);
      await recordReply(requestContext.getStore(), reply, result);
      if (!result.ok) return fail(result.message);
      return ok({ questionId });
    },
  );
}

/**
 * An ask_reply record, made where the reply lands. A reply is not confirmed,
 * so the record has no dialog outcome, and it keeps the reply the way a write
 * keeps its accepted call. A reply the board took is an answer about to be
 * spoken or posted: the summary shows the start of it, scrubbed. A reply
 * that found no waiter is an error, and the board's own message is its
 * summary. ask_pending is a read and is never recorded.
 */
async function recordReply(
  ctx: McpRequestContext | undefined,
  reply: McpAskReplyCall,
  result: { ok: true } | { ok: false; message: string },
): Promise<void> {
  if (!ctx?.audit) return;
  if (!result.ok) {
    await ctx.audit.record({ label: ctx.token.label, tool: reply.tool, summary: result.message, result: "error", confirm: "none", session: ctx.session, args: reply });
    return;
  }
  const answer = scrubPublicText(reply.text, MCP_CHAT_SUMMARY);
  const shown = answer ? `: "${answer}"` : "";
  await ctx.audit.record({
    label: ctx.token.label,
    tool: reply.tool,
    summary: `${namedAssistant(ctx.token.label)} answered an Ask question${shown}.`,
    result: "ok",
    confirm: "none",
    session: ctx.session,
    args: reply,
  });
}

/**
 * An ask_reply with no question id or no text in it. It never reaches the
 * board, and it is recorded the way a plan refusal is: it was the one
 * ask_reply outcome that left no record. Validation refused the arguments,
 * so, as for any refused call, the record keeps none of them. Its shape, an
 * error with no dialog and no call, is what the audit's ring reads as a call
 * that came to nothing.
 */
async function recordIncompleteReply(ctx: McpRequestContext | undefined): Promise<void> {
  if (!ctx?.audit) return;
  await ctx.audit.record({ label: ctx.token.label, tool: "ask_reply", summary: INCOMPLETE_REPLY, result: "error", confirm: "none", session: ctx.session });
}

async function readTool(desk: McpReadDesk, name: ReadToolName): Promise<unknown> {
  if (name === "audit_recent") {
    const value = requestContext.getStore()?.audit?.recent() ?? [];
    await recordAuditRecentRead(value.length);
    return value;
  }
  if (name === "category_search") throw new Error("That tool takes arguments.");
  if (name === "ask_memory_read") throw new Error("That tool takes arguments.");
  if ((HIGHLIGHTS_READ_TOOL_NAMES as readonly string[]).includes(name)) throw new Error("That tool takes arguments.");
  try {
    const value = await READERS[name as DeskReadToolName](desk);
    await recordSensitiveRead(name, value);
    return value;
  } catch (err) {
    // A throwing desk read is still an attempted read of what people typed:
    // record the failed attempt with its error (#619).
    await recordFailedSensitiveRead(name, err);
    throw err;
  }
}

/** An audit_recent read record. Reading the audit is itself auditable, and this record is not an audited read, so it does not wash itself (#618). */
async function recordAuditRecentRead(count: number): Promise<void> {
  const ctx = requestContext.getStore();
  if (!ctx?.audit) return;
  await ctx.audit.record({ label: ctx.token.label, tool: "audit_recent", summary: `Read recent audit (${count} entries).`, result: "ok", confirm: "none", session: ctx.session });
}

/** A sensitive read whose desk method threw, recorded the way a failed write is: the error, no args, no before or after (#619). */
async function recordFailedSensitiveRead(name: string, err: unknown): Promise<void> {
  if (!isAuditedReadTool(name)) return;
  const ctx = requestContext.getStore();
  if (!ctx?.audit) return;
  const message = redactError(err) || "That read failed.";
  await ctx.audit.record({ label: ctx.token.label, tool: name, summary: message, result: "error", confirm: "none", session: ctx.session, error: message });
}

// The path derivations live in install-ids, under the per-install secret. They
// are re-exported here for the callers that already imported them from this module.
export { mediaIdForPath } from "./install-ids";

// The candidate derivation lives beside the Highlights engine, which resolves agent submissions to candidates with it. It is re-exported here for the callers that already imported it from this module.
export { candidateIdFor } from "./highlights/candidate-id";

/**
 * The source listing with each path replaced by its id, before the shared
 * redactor rebuilds it (#753 MS-8). Files and sessions both carry the
 * compilation availability the service computed; a path stays here.
 */
function sourceRowsFor(listing: unknown, sessions: unknown, availability: unknown): unknown {
  const row = jsonObject(listing) ?? {};
  const available = jsonObject(availability) ?? {};
  const fileAvailability = new Map<string, Record<string, unknown>>();
  for (const item of Array.isArray(available.files) ? available.files : []) {
    const entry = jsonObject(item);
    const sourcePath = typeof entry?.path === "string" ? entry.path : "";
    if (entry && sourcePath) fileAvailability.set(sourcePath, entry);
  }
  const files = Array.isArray(row.files)
    ? row.files.flatMap((item) => {
      const file = jsonObject(item);
      const sourcePath = typeof file?.path === "string" ? file.path : "";
      if (!file || !sourcePath) return [];
      const state = fileAvailability.get(sourcePath);
      return [{
        id: sourceIdForPath(sourcePath),
        name: file.name,
        sizeBytes: file.sizeBytes,
        modifiedAt: file.modifiedAt,
        hasSignals: file.hasSignals,
        // A listed recording exists; without a separate availability read it is ready.
        availability: state?.availability ?? "ready",
        ...(typeof state?.reason === "string" ? { reason: state.reason } : {}),
      }];
    })
    : [];
  const sessionAvailability = new Map<string, Record<string, unknown>>();
  for (const item of Array.isArray(available.sessions) ? available.sessions : []) {
    const entry = jsonObject(item);
    const sessionId = typeof entry?.sessionId === "string" ? entry.sessionId : "";
    if (entry && sessionId) sessionAvailability.set(sessionId, entry);
  }
  const sessionRows = Array.isArray(sessions)
    ? sessions.flatMap((item) => {
      const session = jsonObject(item);
      const sessionId = typeof session?.sessionId === "string" ? session.sessionId : "";
      if (!session || !sessionId) return [];
      const binding = jsonObject(session.binding);
      const state = sessionAvailability.get(sessionId);
      const runIds = Array.isArray(session.runIds)
        ? session.runIds
        : typeof session.runId === "string" && session.runId
          ? [session.runId]
          : [];
      return [{
        id: sessionId,
        startedAtMs: session.startedAtMs,
        endedAtMs: session.endedAtMs,
        ...(binding?.kind === "bound" && typeof binding.title === "string" ? { title: binding.title } : {}),
        ...(binding?.kind === "bound" && typeof binding.vodId === "string" ? { vodId: binding.vodId } : {}),
        runIds,
        // A bound session can always make clips again; an unbound one cannot start.
        availability: state?.availability ?? (binding?.kind === "bound" ? "re-derivable" : "unavailable"),
        ...(typeof state?.reason === "string" ? { reason: state.reason } : {}),
      }];
    })
    : [];
  return { folder: row.folder, error: row.error, files, sessions: sessionRows };
}

/** The candidates with an id and the frame reduced to a boolean, before the shared redactor rebuilds them. */
function candidateRowsFor(runId: string, input: unknown): unknown {
  const row = jsonObject(input) ?? {};
  const candidates = Array.isArray(row.candidates)
    ? row.candidates.flatMap((item) => candidateRowFor(runId, item, undefined))
    : [];
  const groups = Array.isArray(row.groups)
    ? row.groups.flatMap((item) => {
      const group = jsonObject(item);
      const key = typeof group?.key === "string" ? group.key : "";
      if (!group || !key) return [];
      return [{
        key,
        name: group.name,
        kind: group.kind,
        durationSec: group.durationSec,
        degraded: group.degraded,
        pickedCount: group.pickedCount,
        pickedDurationSec: group.pickedDurationSec,
        candidates: Array.isArray(group.candidates)
          ? group.candidates.flatMap((candidate) => candidateRowFor(runId, candidate, key))
          : [],
      }];
    })
    : [];
  return { runId, durationSec: row.durationSec, candidates, ...(groups.length > 0 ? { groups } : {}) };
}

/** One candidate row with the id derived from its run and (on a compilation) its source. */
function candidateRowFor(runId: string, input: unknown, groupKey: string | undefined): unknown[] {
  const candidate = jsonObject(input);
  if (!candidate) return [];
  const startSec = typeof candidate.startSec === "number" ? candidate.startSec : 0;
  const endSec = typeof candidate.endSec === "number" ? candidate.endSec : 0;
  const ownKey = typeof candidate.sourceKey === "string" && candidate.sourceKey ? candidate.sourceKey : undefined;
  const sourceKey = ownKey ?? groupKey;
  const canonical = sourceKey && sourceKey !== "s1" ? sourceKey : undefined;
  return [{
    id: candidateIdFor(runId, { startSec, endSec, sourceKey: canonical }),
    startSec,
    endSec,
    score: candidate.score,
    reasons: candidate.reasons,
    seeds: candidate.seeds,
    transcript: candidate.transcript,
    thumbnail: candidate.thumbnail,
    ...(canonical ? { sourceKey: canonical } : {}),
  }];
}

/**
 * The highlights reads. A run-scoped read takes only `runId`; the four that do
 * not take no argument at all. Every result goes through the shared redactors,
 * so no file path, frame byte, key, or folder value can leave.
 */
async function readHighlightsTool(desk: McpReadDesk, name: ReadToolName, args: unknown): Promise<unknown> {
  // The transcript read takes an optional page as well as the run id (#938).
  if (name === "highlights_transcript_read") {
    const planned = planHighlightsTranscriptArgs(args);
    if (!planned.ok) throw new Error(planned.message);
    const page = await must(desk.highlightsTranscript, "Highlights is still starting.")(planned.runId, planned.page);
    return redactHighlightsTranscript(page);
  }
  let runId = "";
  if ((HIGHLIGHTS_RUN_READ_TOOL_NAMES as readonly string[]).includes(name)) {
    const planned = planHighlightsRunArgs(args);
    if (!planned.ok) throw new Error(planned.message);
    runId = planned.runId;
  } else {
    const row = jsonObject(args);
    if (!row) throw new Error("That call is incomplete.");
    if (Object.keys(row).length > 0) throw new Error("That call is refused.");
  }
  switch (name) {
    case "highlights_runs_read":
      return redactHighlightsRuns(await must(desk.highlightsRuns, "Highlights is still starting.")());
    case "highlights_run_read": {
      const view = redactHighlightsRun(await must(desk.highlightsRun, "Highlights is still starting.")(runId));
      if (!view) throw new Error("That run could not be found.");
      return view;
    }
    case "highlights_sources_read": {
      const listing = await must(desk.highlightsSources, "Highlights is still starting.")();
      const sessions = desk.highlightsSessions ? await must(desk.highlightsSessions, "Highlights is still starting.")() : [];
      const availability = desk.highlightsCompilationAvailability
        ? await must(desk.highlightsCompilationAvailability, "Highlights is still starting.")()
        : null;
      return redactHighlightsSources(sourceRowsFor(listing, sessions, availability));
    }
    case "highlights_candidates_read":
      return redactHighlightsCandidates(candidateRowsFor(runId, await must(desk.highlightsCandidates, "Highlights is still starting.")(runId)));
    case "highlights_selection_read": {
      const selection = jsonObject(await must(desk.highlightsSelection, "Highlights is still starting.")(runId)) ?? {};
      return redactHighlightsSelection({ ...selection, runId });
    }
    case "highlights_proposal_read":
      return redactHighlightsProposal(await must(desk.highlightsProposal, "Highlights is still starting.")(runId));
    case "highlights_review_read":
      return redactHighlightsReview(await must(desk.highlightsReview, "Highlights is still starting.")(runId));
    case "highlights_pool_read":
      return redactHighlightsPool(await must(desk.highlightsPool, "Highlights is still starting.")());
    case "highlights_settings_read": {
      // The saved block carries the model links; each step's brain comes from
      // the desk, which settles the default for a step never set. The
      // redactor rebuilds the whole view from the two.
      const saved = jsonObject(await must(desk.highlightsSettings, "Highlights is still starting.")()) ?? {};
      const brains = await readHighlightBrains(desk);
      return redactHighlightsSettings({ ...saved, selectionBrain: brains.selection, titlingBrain: brains.titling });
    }
    case "thumbnail_style_read":
      return redactThumbnailStyles(await must(desk.settings, "The saved settings are not available.")());
    default:
      throw new Error("That tool takes arguments.");
  }
}

/** The stream form's read, or a clean failure when this desk does not offer it. */
async function streamInfoRead(desk: McpReadDesk): Promise<unknown> {
  if (!desk.streamInfo) throw new Error("Stream info is not available.");
  return desk.streamInfo();
}

/** The Ask screen, or a clean failure when the desk cannot offer it. */
function askProfilesRead(desk: McpReadDesk): Promise<unknown> {
  return Promise.resolve(must(desk.askProfiles, "Ask is still starting.")());
}

/** The bot link, or a clean failure when this desk does not offer it. */
async function botLinkRead(desk: McpReadDesk): Promise<unknown> {
  if (!desk.botLink) throw new Error("The bot link is not available.");
  return desk.botLink();
}

/** The category search, through the same desk entry the Stream Info page uses. An empty result is [] here, never an error. */
async function readCategorySearch(desk: McpReadDesk, call: { query: string; platform: "twitch" | "kick" }): Promise<McpCategoryRow[]> {
  if (!desk.searchCategories) throw new Error("Category search is not available.");
  return redactCategorySearch(await desk.searchCategories(call.query, call.platform));
}

/**
 * One profile's stored memory. An unknown profile is a real error, not an empty
 * answer, and the read is recorded like the other sensitive reads.
 */
async function readAskMemory(desk: McpReadDesk, id: string): Promise<unknown> {
  const screen = await must(desk.askProfiles, "Ask is still starting.")();
  const value = redactAskMemory(screen, id);
  if (!value) throw new Error(MCP_ASK_PROFILE_MISSING);
  await recordSensitiveRead("ask_memory_read", value);
  return value;
}

/* ---- overlay: the scene map, the layout tools, and the widget tools ---- */

/** A scene uuid, the shape the layout normalizer stores and OBS reports. It never leaves this file. */
const SCENE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The saved layout file behind a layouts() read, or null when it is missing or refused. Desk-internal. */
function layoutFileOf(input: unknown): Record<string, unknown> | null {
  const row = jsonObject(input);
  if (!row) return null;
  if (row.status === "missing" || row.status === "refused") return null;
  if (row.status === "ready") return jsonObject(row.file);
  return row;
}

/** The scene bindings the file holds, with their uuids. Nothing from this row is put in a call, a result, or an audit row. */
function sceneBindingsOf(file: Record<string, unknown>): { sceneUuid: string; sceneName: string; layoutId: string }[] {
  const rows = jsonObject(file.scenes)?.map;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((item) => {
    const row = jsonObject(item);
    const sceneUuid = typeof row?.sceneUuid === "string" ? row.sceneUuid.trim().toLowerCase() : "";
    const sceneName = typeof row?.sceneName === "string" ? row.sceneName.trim() : "";
    const layoutId = typeof row?.layoutId === "string" ? row.layoutId.trim() : "";
    if (!SCENE_UUID.test(sceneUuid) || !layoutId) return [];
    return [{ sceneUuid, sceneName, layoutId }];
  });
}

/** The OBS scene list the connection already holds. A desk with no OBS read, or a row that is not one, contributes nothing. */
async function obsSceneRows(desk: McpReadDesk): Promise<{ sceneUuid: string; sceneName: string }[]> {
  if (!desk.obsScenes) return [];
  let value: unknown;
  try {
    value = await desk.obsScenes();
  } catch {
    return [];
  }
  const rows = Array.isArray(value) ? value : [];
  return rows.flatMap((item) => {
    const row = jsonObject(item);
    const sceneUuid = typeof row?.sceneUuid === "string" ? row.sceneUuid.trim().toLowerCase() : "";
    const sceneName = typeof row?.sceneName === "string" ? row.sceneName.trim() : "";
    return SCENE_UUID.test(sceneUuid) && sceneName ? [{ sceneUuid, sceneName }] : [];
  });
}

/** The three reads widget_state_read is built from. A desk with no package or registry seam answers an empty list. */
async function widgetStateView(desk: McpReadDesk): Promise<McpWidgetState> {
  const layout = await desk.layouts();
  const packages = desk.widgetPackages ? await desk.widgetPackages() : [];
  const updates = desk.widgetRegistryUpdates ? await desk.widgetRegistryUpdates() : [];
  return redactWidgetState({ layout, packages, updates });
}

/** One widget instance across every saved layout, or null when no layout has it. */
function findWidget(state: McpWidgetState, widgetId: string): McpWidgetInstanceRow | null {
  for (const layout of state.layouts) {
    const found = layout.widgets.find((widget) => widget.id === widgetId);
    if (found) return found;
  }
  return null;
}

/** One widget's saved settings, read from the layout file for the server's own checks. Nothing from it crosses. */
function widgetSettingsOf(load: unknown, widgetId: string): Record<string, unknown> | null {
  const file = layoutFileOf(load);
  if (!file) return null;
  const shared = Array.isArray(file.sharedWidgets) ? file.sharedWidgets : [];
  const local = Array.isArray(file.layouts)
    ? file.layouts.flatMap((layout) => {
        const row = jsonObject(layout);
        return Array.isArray(row?.widgets) ? row.widgets : [];
      })
    : [];
  for (const item of [...shared, ...local]) {
    const row = jsonObject(item);
    if (row?.id !== widgetId) continue;
    return jsonObject(row.settings) ?? {};
  }
  return null;
}

/** The plan for one scene map call: every name resolved to the uuid the app already holds, and every layout checked. */
type ScenePrepared = { ok: true; map: SceneBinding[] } | { ok: false; message: string };

/**
 * Resolve the scene map's names to the uuids the app already holds, before the
 * dialog and again at dispatch. The stored map's own rows are asked first,
 * then the OBS connection's scene list. A name found in neither is refused by
 * name: this tool writes the app's mapping file and cannot invent a uuid, and
 * it never asks OBS for anything. Every layout id must be a saved layout.
 */
async function prepareSceneMap(desk: McpReadDesk, call: McpCall): Promise<ScenePrepared | null> {
  if (call.tool !== "layouts_scene_map_set") return null;
  let load: unknown;
  try {
    load = await desk.layouts();
  } catch {
    return { ok: false, message: "The saved layouts could not be read." };
  }
  const file = layoutFileOf(load);
  if (!file) return { ok: false, message: "The layout editor is off." };
  const known = new Set(redactLayoutNames(load).map((row) => row.id));
  if (call.defaultLayoutId !== undefined && !known.has(call.defaultLayoutId)) {
    return { ok: false, message: "That default layout is not saved." };
  }
  const byName = new Map<string, string>();
  for (const row of sceneBindingsOf(file)) {
    if (row.sceneName && !byName.has(row.sceneName)) byName.set(row.sceneName, row.sceneUuid);
  }
  for (const row of await obsSceneRows(desk)) {
    if (!byName.has(row.sceneName)) byName.set(row.sceneName, row.sceneUuid);
  }
  const map: SceneBinding[] = [];
  for (const row of call.map) {
    if (!known.has(row.layoutId)) {
      return { ok: false, message: `The layout for the scene "${row.sceneName}" is not saved.` };
    }
    const sceneUuid = byName.get(row.sceneName);
    if (!sceneUuid) return { ok: false, message: `There is no OBS scene named "${row.sceneName}".` };
    map.push({ sceneUuid, sceneName: row.sceneName, layoutId: row.layoutId });
  }
  return { ok: true, map };
}

/** The layout row one layout call names, or the clean refusal. */
type LayoutPrepared = { ok: true; row: McpLayoutNameRow } | { ok: false; message: string };

/**
 * The layout a create, duplicate, rename, or delete would touch, checked
 * against the saved file before the dialog and again at dispatch. A delete
 * also refuses the layout that is showing and the last remaining layout, with
 * the service's own sentences, so a doomed call never opens a dialog.
 */
async function prepareLayoutCall(desk: McpReadDesk, call: McpCall): Promise<LayoutPrepared | null> {
  if (call.tool !== "layouts_create" && call.tool !== "layouts_duplicate" && call.tool !== "layouts_rename" && call.tool !== "layouts_delete") {
    return null;
  }
  let load: unknown;
  try {
    load = await desk.layouts();
  } catch {
    return { ok: false, message: "The saved layouts could not be read." };
  }
  const rows = redactLayoutNames(load);
  const id = call.tool === "layouts_create" ? call.sourceLayoutId : call.layoutId;
  const row = rows.find((item) => item.id === id);
  if (!row) return { ok: false, message: "That layout is not saved." };
  if (call.tool !== "layouts_delete") return { ok: true, row };
  if (rows.length <= 1) return { ok: false, message: "The last layout cannot be deleted." };
  if (redactLayouts(load).showingId === id) return { ok: false, message: "That layout is showing. Show a different layout first." };
  return { ok: true, row };
}

/** The widget one live overlay call names, checked against its declarations. */
type WidgetPrepared = { ok: true; name: string; label?: string } | { ok: false; message: string };

/**
 * The state-dependent check for the three live overlay tools, before the
 * dialog and again at dispatch: the widget is on a layout, a goal reset names
 * a goal, a timer command names a timer that has something to do, and a button
 * is one the widget declares. The desk's own sentences are used where it has
 * one.
 */
async function prepareWidgetCall(desk: McpReadDesk, call: McpCall): Promise<WidgetPrepared | null> {
  if (call.tool !== "widget_button" && call.tool !== "overlay_goal_reset" && call.tool !== "overlay_timer_set") return null;
  let state: McpWidgetState;
  try {
    state = await widgetStateView(desk);
  } catch {
    return { ok: false, message: "The overlay widgets could not be read." };
  }
  const widget = findWidget(state, call.widgetId);
  if (!widget) return { ok: false, message: "That widget is not on a layout." };
  if (call.tool === "overlay_goal_reset") {
    return widget.type === "builtin.goal" ? { ok: true, name: widget.name } : { ok: false, message: "That widget is not a goal." };
  }
  if (call.tool === "overlay_timer_set") {
    if (widget.type !== "builtin.timer") return { ok: false, message: "That timer is not on this layout." };
    // An uptime timer reads the session clock: the engine ignores every
    // command, so a call that said it started or reset it would be a lie.
    const settings = widgetSettingsOf(await desk.layouts(), call.widgetId);
    if (settings?.mode === "uptime") return { ok: false, message: "That timer counts uptime, so there is nothing to start, pause, or reset." };
    return { ok: true, name: widget.name };
  }
  const button = widget.buttons.find((item) => item.id === call.fieldId);
  if (!button) return { ok: false, message: "That button is not on this widget." };
  return { ok: true, name: widget.name, label: button.label };
}

/** The basename of a saved path, scrubbed, as a tool may show it. Never the path. */
function mediaNameForPath(filePath: string): string {
  const base = filePath.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return scrubPublicText(base, 80) || "file";
}

/** One saved file as a media reference. The path itself is not part of it. */
function mediaRefForPath(filePath: string, exists?: boolean): McpMediaRef | null {
  if (!filePath) return null;
  let present = exists;
  if (present === undefined) {
    const stat = localAlertMedia().stat(filePath);
    present = Boolean(stat?.isFile && stat.size > 0);
  }
  return { id: mediaIdForPath(filePath), name: mediaNameForPath(filePath), exists: present };
}

/** The timer views the desk already carries, with each file's path replaced by its media reference. */
function soundTimerRows(input: unknown): Record<string, unknown>[] {
  const rows = Array.isArray(input) ? input : [];
  return rows.flatMap((item) => {
    const row = jsonObject(item);
    if (!row) return [];
    const files = Array.isArray(row.files)
      ? row.files.flatMap((file) => {
          const saved = jsonObject(file);
          const filePath = typeof saved?.path === "string" ? saved.path : "";
          const ref = mediaRefForPath(filePath, saved?.exists === true);
          // The path stays on this internal row so the reuse universe can read
          // it; the shared redactor rebuilds each file from id, name, and exists.
          return ref ? [{ path: filePath, ...ref }] : [];
        })
      : [];
    return [{ ...row, files }];
  });
}

/** Every saved path on one timer view, in play order. */
function soundTimerFilePaths(row: Record<string, unknown>): string[] {
  const files = Array.isArray(row.files) ? row.files : [];
  return files.flatMap((item) => {
    const saved = jsonObject(item);
    return typeof saved?.path === "string" && saved.path ? [saved.path] : [];
  });
}

/** The saved alert screen for a read: an empty list before the alerts page is ready. */
async function eventAlertsReadRows(desk: McpReadDesk): Promise<Record<string, unknown>[]> {
  if (!desk.eventAlerts) throw new Error("Alerts are not ready yet.");
  const value = await desk.eventAlerts();
  if (value === null || value === undefined) return [];
  return alertRows(value);
}

/** The saved alert rows the Alerts page carries, with each path replaced by its media reference. */
function alertRows(input: unknown): Record<string, unknown>[] {
  return normalizeAlerts(input).alerts.map((alert) => ({
    ...alert,
    visual: mediaRefForPath(alert.visualPath),
    sound: mediaRefForPath(alert.soundPath),
  }));
}

/** The saved alert file, or the clean refusal the alarm tools answer. */
async function readAlertScreen(desk: McpReadDesk): Promise<{ ok: true; file: AlertsFile } | { ok: false; message: string }> {
  if (!desk.eventAlerts) return { ok: false, message: "Alerts are not ready yet." };
  let value: unknown;
  try {
    value = await desk.eventAlerts();
  } catch {
    return { ok: false, message: "The saved alerts could not be read." };
  }
  if (value === null || value === undefined) return { ok: false, message: "Alerts are not ready yet." };
  return { ok: true, file: normalizeAlerts(value) };
}

/** The saved timer views, or the clean refusal the timer tools answer. */
async function readSoundTimerRows(desk: McpReadDesk): Promise<{ ok: true; rows: Record<string, unknown>[] } | { ok: false; message: string }> {
  try {
    return { ok: true, rows: soundTimerRows(await desk.soundTimers()) };
  } catch {
    return { ok: false, message: "The sound timers could not be read." };
  }
}

/**
 * The reuse universe: every file path a saved sound timer or event alert
 * names. A failed read leaves the set narrower, never wider. The caller may
 * hand in the rows it already read so the check is against one consistent
 * view.
 */
async function savedMediaPaths(
  desk: McpReadDesk,
  timerRows?: readonly Record<string, unknown>[],
  alertFile?: AlertsFile,
): Promise<Set<string>> {
  const paths = new Set<string>();
  let rows = timerRows;
  if (!rows) {
    try {
      rows = soundTimerRows(await desk.soundTimers());
    } catch {
      rows = [];
    }
  }
  for (const row of rows) for (const filePath of soundTimerFilePaths(row)) paths.add(filePath);
  let file = alertFile;
  if (!file) {
    try {
      const read = await readAlertScreen(desk);
      if (read.ok) file = read.file;
    } catch {
      // A failed read leaves the universe narrower.
    }
  }
  if (file) {
    for (const alert of file.alerts) {
      if (alert.visualPath) paths.add(alert.visualPath);
      if (alert.soundPath) paths.add(alert.soundPath);
    }
  }
  return paths;
}

/** Resolve media ids to the exact saved paths. An id that is not in the universe refuses without naming a path. */
function resolveMediaIds(
  ids: readonly string[],
  paths: ReadonlySet<string>,
): { ok: true; paths: string[] } | { ok: false; message: string } {
  const byId = new Map<string, string>();
  for (const filePath of paths) byId.set(mediaIdForPath(filePath), filePath);
  const resolved: string[] = [];
  for (const id of ids) {
    const filePath = byId.get(id);
    if (filePath === undefined) return { ok: false, message: MCP_MEDIA_UNKNOWN };
    if (!resolved.includes(filePath)) resolved.push(filePath);
  }
  return { ok: true, paths: resolved };
}

/** One saved wait in minutes, the unit SoundTimerInput takes. */
function minutesOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value / 60_000 : 0;
}

/** A 0–1 level as the whole percent the app's volume editors show. */
function percentOf(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 100);
}

/** The two master volumes as percents, or null when the desk cannot say. A failed read never fails a call. */
async function volumePercents(desk: McpReadDesk): Promise<{ alertVolume: number; shoutoutVolume: number } | null> {
  try {
    const alert = desk.alertVolume ? desk.alertVolume() : DEFAULT_ALERT_VOLUME;
    const shoutout = desk.shoutoutVolume ? desk.shoutoutVolume() : DEFAULT_ALERT_VOLUME;
    return { alertVolume: percentOf(alert), shoutoutVolume: percentOf(shoutout) };
  } catch {
    return null;
  }
}

/**
 * Reads that show what people typed, so the log can rebuild what the
 * assistant saw before it acted: chat lines, and the event frames that carry
 * a viewer's message. Every other read stays unaudited. audit_recent is never
 * recorded here: reading the audit would otherwise add a row to the audit.
 * The keys are exactly AUDITED_READ_TOOL_NAMES, the shared list the audit's
 * ring also goes by when it decides which entry goes first.
 */
/* ---- speech settings and Ask profiles ---- */

/** One speech settings edit, ready for the desk: the exact patch the app's save entry takes. */
type SpeechPrepared = { ok: true; patch: Record<string, unknown> } | { ok: false; message: string };

/**
 * The desk-side plan for one speech_settings_set call. The planner already
 * checked every value's shape and bounds; this adds the one fact that lives in
 * the desk: which voice ids are installed. A voice id that is not resolves to
 * the same clean answer tts_speak gives, and nothing is saved. Runs before the
 * dialog and again at dispatch.
 */
async function prepareSpeechSettings(desk: McpReadDesk, call: McpCall): Promise<SpeechPrepared | null> {
  if (call.tool !== "speech_settings_set") return null;
  const voice = typeof call.settings.characterVoice === "string" ? call.settings.characterVoice : "";
  if (voice) {
    const voices = savedVoices(await desk.tts());
    if (!findSavedVoice(voices, voice)) return { ok: false, message: unknownVoiceMessage(voice, voices) };
  }
  return { ok: true, patch: { ...call.settings } };
}

/** The state-dependent refusal for a speech or Ask call, before its dialog and again at dispatch. */
async function speechPreflight(desk: McpReadDesk, call: McpCall): Promise<string | null> {
  const prepared = await prepareSpeechSettings(desk, call);
  return prepared && !prepared.ok ? prepared.message : null;
}

/** The saved Ask profiles, in full, as the Ask screen carries them. A failed read is a clean refusal, never a throw. */
async function readAskProfileRows(desk: McpReadDesk): Promise<{ ok: true; rows: Record<string, unknown>[] } | { ok: false; message: string }> {
  let screen: unknown;
  try {
    screen = await must(desk.askProfiles, "Ask is still starting.")();
  } catch {
    return { ok: false, message: "The saved Ask profiles could not be read." };
  }
  return { ok: true, rows: rawAskProfiles(screen) };
}

/** The profile rows behind an Ask screen read, unwrapped from the page's own view rows. */
function rawAskProfiles(input: unknown): Record<string, unknown>[] {
  return arrayOfLocal(jsonObject(input)?.profiles).flatMap((item) => {
    const view = jsonObject(item);
    const profile = jsonObject(view?.profile) ?? view;
    return profile ? [profile] : [];
  });
}

/** What an id that names no saved Ask profile is answered. It never echoes the id. */
export const MCP_ASK_PROFILE_MISSING = "That Ask profile is not saved.";

/** What a persona id that names no saved character on a saved profile is answered. It never echoes the id. */
export const MCP_ASK_PERSONA_MISSING = "That Ask character is not saved.";

/**
 * What a web address that is not already saved in the same field of a saved
 * profile is answered. It names the Settings remedy and never names a saved
 * value or the refused one.
 */
export const MCP_ASK_NEW_URL =
  "An Ask profile can only reuse a web address that is already saved on a profile in the same field: a base URL for the base URL, or a webhook URL for the webhook URL. Add it on the Ask page in Settings first, or leave the field empty to turn it off. This assistant cannot introduce a new web address.";

/** The two outbound address fields of an Ask profile, each with its own reuse universe. */
type AskProfileUrls = Record<"baseUrl" | "webhookUrl", Set<string>>;

/**
 * The D3 reuse universe for ask_profiles_save, kept per field (#612): the
 * base URLs saved profiles carry are what a base URL may reuse, and the
 * webhook URLs they carry are what a webhook URL may reuse. A profile's own
 * current value is in its field's set, so an edit that leaves it alone
 * passes. The two sets never join: a webhook URL saved on one profile is not
 * a base URL another profile's stored key may be sent to.
 */
function savedProfileUrls(rows: readonly Record<string, unknown>[]): AskProfileUrls {
  const urls: AskProfileUrls = { baseUrl: new Set<string>(), webhookUrl: new Set<string>() };
  for (const row of rows) {
    for (const key of ["baseUrl", "webhookUrl"] as const) {
      const value = typeof row[key] === "string" ? row[key].trim() : "";
      if (value) urls[key].add(value);
    }
  }
  return urls;
}

type AskProfilePrepared =
  | { ok: true; profile: Record<string, unknown>; created: boolean; name: string }
  | { ok: false; message: string };

/**
 * The desk-side plan for one ask_profiles_save call, or null when the call is
 * another tool. Only the fields the call provided are applied to the saved row,
 * so everything else survives, and a web address is only accepted when a saved
 * profile already carries it in the same field. Runs before the dialog and
 * again at dispatch, against the state the dialog left behind.
 */
async function prepareAskProfileSave(desk: McpReadDesk, call: McpCall): Promise<AskProfilePrepared | null> {
  if (call.tool !== "ask_profiles_save") return null;
  const read = await readAskProfileRows(desk);
  if (!read.ok) return { ok: false, message: read.message };
  const rows = read.rows;
  const urls = savedProfileUrls(rows);
  const current = call.id === undefined ? undefined : rows.find((row) => row.id === call.id);
  if (call.id !== undefined && !current) return { ok: false, message: MCP_ASK_PROFILE_MISSING };
  let merged: Record<string, unknown>;
  let created = false;
  if (current) {
    merged = { ...current };
  } else {
    const id = commandName(call.command ?? "");
    if (!id) return { ok: false, message: "Every Ask profile needs a command." };
    if (rows.some((row) => row.id === id)) {
      return { ok: false, message: "An Ask profile already uses that command. Pass its id to edit that profile instead." };
    }
    merged = { ...newAskProfile(id) };
    created = true;
  }
  const preset = call.preset ?? (merged.preset === "custom" ? "custom" : "xai");
  if (call.command !== undefined) merged.command = call.command;
  if (call.preset !== undefined) merged.preset = call.preset;
  if (call.model !== undefined) merged.model = call.model;
  if (call.baseUrl !== undefined) {
    if (call.baseUrl && preset !== "custom") {
      return { ok: false, message: "The xAI preset uses the app's own address. Choose the custom preset to set a base URL." };
    }
    if (call.baseUrl && !urls.baseUrl.has(call.baseUrl)) return { ok: false, message: MCP_ASK_NEW_URL };
    merged.baseUrl = call.baseUrl;
  }
  if (call.webhookUrl !== undefined) {
    if (call.webhookUrl && !urls.webhookUrl.has(call.webhookUrl)) return { ok: false, message: MCP_ASK_NEW_URL };
    merged.webhookUrl = call.webhookUrl;
  }
  if (call.memory) {
    if (call.memory.enabled !== undefined) merged.memoryEnabled = call.memory.enabled;
    if (call.memory.exchanges !== undefined) merged.memoryExchanges = call.memory.exchanges;
    if (call.memory.facts !== undefined) merged.memoryFacts = call.memory.facts;
    if (call.memory.chars !== undefined) merged.memoryChars = call.memory.chars;
  }
  if (call.personas) {
    // A create replaces the seeded character with the ones the call names; an
    // edit patches the saved ones in place, so an unprovided field survives.
    const base = current ? rawAskPersonas(current.personas) : [];
    const personas = mergeAskPersonas(base, call.personas);
    if (typeof personas === "string") return { ok: false, message: personas };
    merged.personas = personas.length > 0 ? personas : [newAskPersona("Jeeves")];
  }
  return { ok: true, profile: merged, created, name: typeof merged.command === "string" ? merged.command : String(call.id ?? "") };
}

/** The saved character rows a profile carries, as editable objects. */
function rawAskPersonas(input: unknown): Record<string, unknown>[] {
  return arrayOfLocal(input).flatMap((item) => {
    const row = jsonObject(item);
    return row ? [{ ...row }] : [];
  });
}

/**
 * Apply one call's character patches to the saved rows: a patch with an id
 * edits that character (it must exist), and a patch without one adds a new
 * character. A string answer is the refusal.
 */
function mergeAskPersonas(rows: Record<string, unknown>[], patches: readonly McpAskPersonaPatch[]): Record<string, unknown>[] | string {
  const next = rows.map((row) => ({ ...row }));
  for (const patch of patches) {
    if (patch.id === undefined) {
      const persona = newAskPersona(patch.name ?? "Jeeves", patch.prompt ?? "");
      next.push(applyAskPersona({ ...persona } as unknown as Record<string, unknown>, patch));
      continue;
    }
    const index = next.findIndex((row) => row.id === patch.id);
    if (index < 0) return "That character is not saved on this profile.";
    next[index] = applyAskPersona(next[index] ?? {}, patch);
  }
  return next;
}

/** Write only the fields the patch provided onto one saved character row. */
function applyAskPersona(current: Record<string, unknown>, patch: McpAskPersonaPatch): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current };
  const fields: (keyof McpAskPersonaPatch)[] = [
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
  ];
  for (const key of fields) {
    if (patch[key] !== undefined) next[key] = patch[key];
  }
  return next;
}

/** The state-dependent refusal for an Ask test, delete, or memory clear, before its dialog and again at dispatch. */
async function askCallPreflight(desk: McpReadDesk, call: McpCall): Promise<string | null> {
  if (call.tool === "ask_test") {
    const exists = await askProfileExists(desk, call.id);
    if (!exists.ok) return exists.message;
    if (!exists.exists) return MCP_ASK_PROFILE_MISSING;
    if (call.personaId === undefined) return null;
    const row = await askProfileRow(desk, call.id);
    if (!row) return MCP_ASK_PROFILE_MISSING;
    return row.personas.some((persona) => persona.id === call.personaId) ? null : MCP_ASK_PERSONA_MISSING;
  }
  if (call.tool !== "ask_profiles_delete" && call.tool !== "ask_memory_clear") return null;
  const exists = await askProfileExists(desk, call.id);
  if (!exists.ok) return exists.message;
  return exists.exists ? null : MCP_ASK_PROFILE_MISSING;
}

/** Whether one Ask profile is saved. A failed read is its own answer, never "missing". */
async function askProfileExists(desk: McpReadDesk, id: string): Promise<{ ok: true; exists: boolean } | { ok: false; message: string }> {
  const read = await readAskProfileRows(desk);
  if (!read.ok) return read;
  return { ok: true, exists: read.rows.some((row) => row.id === id) };
}

/** The saved Ask profile row the read shows, for a before or after field. */
async function askProfileRow(desk: McpReadDesk, id: string): Promise<McpAskProfileRow | null> {
  const rows = rawAskProfiles(await must(desk.askProfiles, "Ask is still starting.")());
  return redactAskProfile(rows.find((row) => row.id === id) ?? null);
}

/** A small array helper for the desk-shaped reads above. */
function arrayOfLocal(input: unknown): unknown[] {
  return Array.isArray(input) ? input : [];
}

const SENSITIVE_READS: Record<AuditedReadToolName, (value: unknown) => string> = {
  chat_recent: (value) => `Read recent chat (${rowsIn(value)} lines).`,
  events_recent: (value) => `Read recent events (${rowsIn(value)} frames).`,
  unban_requests_list: (value) => `Read pending unban requests (${rowsIn(value)}).`,
  ask_pending: (value) => `Read pending Ask questions (${rowsIn(jsonObject(value)?.questions)}).`,
  ask_memory_read: (value) => {
    const row = jsonObject(value);
    const facts = typeof row?.facts === "object" && Array.isArray(row.facts) ? row.facts.length : 0;
    const exchanges = typeof row?.exchanges === "number" ? Math.max(0, Math.round(row.exchanges)) : 0;
    const who = typeof row?.name === "string" && row.name ? ` for Ask profile "${scrubPublicText(row.name, 40)}"` : "";
    return `Read the stored Ask memory${who} (${exchanges} exchanges, ${facts} facts).`;
  },
};

/** A read record after a successful read: label, tool, the one-line summary, and the session id. No args, no before, no after. */
async function recordSensitiveRead(name: string, value: unknown): Promise<void> {
  if (!isAuditedReadTool(name)) return;
  const ctx = requestContext.getStore();
  if (!ctx?.audit) return;
  await ctx.audit.record({ label: ctx.token.label, tool: name, summary: SENSITIVE_READS[name](value), result: "ok", confirm: "none", session: ctx.session });
}

function rowsIn(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

type HighlightSourceTable = {
  ok: true;
  folderSet: boolean;
  files: { id: string; name: string; path: string }[];
} | { ok: false; message: string };

/** The recordings listing with each path kept only in the main process, for id resolution and start. */
async function readHighlightSources(desk: McpReadDesk): Promise<HighlightSourceTable> {
  try {
    const raw = await must(desk.highlightsSources, "Highlights is still starting.")();
    const row = jsonObject(raw) ?? {};
    const files: { id: string; name: string; path: string }[] = [];
    for (const item of Array.isArray(row.files) ? row.files : []) {
      const file = jsonObject(item);
      const sourcePath = typeof file?.path === "string" ? file.path : "";
      const name = typeof file?.name === "string" ? file.name : "";
      if (!file || !sourcePath || !name) continue;
      files.push({ id: sourceIdForPath(sourcePath), name, path: sourcePath });
    }
    return { ok: true, folderSet: typeof row.folder === "string" && row.folder.trim() !== "", files };
  } catch (err) {
    return { ok: false, message: redactError(err) || "The recordings folder could not be read." };
  }
}

/** One archived session row as the desk's resolved list holds it, or null when it is not there. */
async function readHighlightSession(desk: McpReadDesk, sessionId: string): Promise<Record<string, unknown> | null> {
  try {
    const rows = await must(desk.highlightsSessions, "Highlights is still starting.")();
    const list = Array.isArray(rows) ? rows : [];
    const raw = list.find((item) => jsonObject(item)?.sessionId === sessionId);
    return raw ? (jsonObject(raw) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The human label for one session's bound VOD, exactly as `sourceDisplayName` derives it: title, else the VOD date. */
function vodDisplayName(binding: Record<string, unknown>): string {
  const title = typeof binding.title === "string" ? binding.title.trim() : "";
  if (title) return title;
  const created = typeof binding.vodCreatedAtMs === "number" && Number.isFinite(binding.vodCreatedAtMs)
    ? binding.vodCreatedAtMs
    : NaN;
  return Number.isFinite(created) ? formatYmd(created) : "";
}

/**
 * The display names of the VODs that appear more than once among a
 * compilation's chosen sessions (#810), so the confirm sentence can disclose
 * the duplicate by the name the desk uses. Empty when there is none.
 */
async function duplicateVodSourceNames(desk: McpReadDesk, refs: readonly string[]): Promise<string[]> {
  const table = await readHighlightSources(desk);
  const counts = new Map<string, { count: number; name: string }>();
  for (const ref of refs) {
    if (!isSessionReference(ref, table)) continue;
    const session = await readHighlightSession(desk, ref);
    if (!session) continue;
    const binding = jsonObject(session.binding);
    if (!binding || binding.kind !== "bound" || typeof binding.vodId !== "string" || !binding.vodId) continue;
    const seen = counts.get(binding.vodId) ?? { count: 0, name: vodDisplayName(binding) };
    seen.count += 1;
    counts.set(binding.vodId, seen);
  }
  return [...counts.values()].filter((entry) => entry.count > 1).map((entry) => entry.name).filter((name) => name !== "");
}

/** One multi-source run's source keys and display names, as the candidates read's group rows show them. */
async function readHighlightSourceNames(desk: McpReadDesk, runId: string): Promise<{ key: string; name: string }[]> {
  if (!desk.highlightsCandidates) return [];
  try {
    const view = redactHighlightsCandidates(await must(desk.highlightsCandidates, "Highlights is still starting.")(runId));
    return (view.groups ?? []).map((group) => ({ key: group.key, name: group.name }));
  } catch {
    return [];
  }
}

/** The refusal a session start names, or null when the session is bound and can start. Mirrors the service's own refusals. */
async function sessionStartRefusal(desk: McpReadDesk, sessionId: string): Promise<string | null> {
  try {
    const session = await readHighlightSession(desk, sessionId);
    if (!session) return "That session could not be found.";
    const binding = jsonObject(session.binding);
    if (!binding) return "This session has no VOD binding yet, so it cannot start a highlights run.";
    if (binding.kind === "unbound") return "This session has no VOD binding yet, so it cannot start a highlights run.";
    if (binding.kind === "vod-missing") {
      return typeof binding.reason === "string" && binding.reason ? binding.reason : "No VOD found for this session.";
    }
    if (binding.kind === "ambiguous") return "Several VODs match this session. Choose the right one before starting a highlights run.";
    return null;
  } catch (err) {
    return redactError(err) || "The sessions could not be read.";
  }
}

/**
 * Whether one compilation reference names an archived session. A source id is
 * matched against the listing first, so a recording whose id happens to be all
 * decimal digits is never mistaken for a session id.
 */
function isSessionReference(ref: string, table: HighlightSourceTable): boolean {
  if (table.ok && table.files.some((file) => file.id === ref)) return false;
  return /^\d+$/.test(ref);
}

/**
 * The refusal a compilation start names, or null when every reference
 * resolves (#753 MS-8). A source id must still be in the recordings folder and
 * a session id must still bind a usable VOD. A duplicate VOD is deliberately
 * not refused here: the app's own start door surfaces that refusal through the
 * confirm flow, and an explicit `confirmDuplicateVod` may accept it.
 */
async function compilationStartRefusal(desk: McpReadDesk, refs: readonly string[]): Promise<string | null> {
  if (refs.length === 0) return "Choose at least one stream to compile.";
  const table = await readHighlightSources(desk);
  for (const ref of refs) {
    if (isSessionReference(ref, table)) {
      const refusal = await sessionStartRefusal(desk, ref);
      if (refusal) return refusal;
      continue;
    }
    if (!table.ok) return table.message;
    if (!table.files.some((file) => file.id === ref)) return "One of those recordings is not in the recordings folder.";
  }
  return null;
}

/** The human label for one session row: its start time, else its id. */
function sessionLabel(session: Record<string, unknown>): string {
  const startedAtMs = session.startedAtMs;
  if (typeof startedAtMs !== "number" || !Number.isFinite(startedAtMs)) return "";
  const date = new Date(startedAtMs);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : "";
}

/**
 * A compilation's preflight scope (#753 MS-8): the number of streams and their
 * total duration. A recording's duration comes from the desk's budgeted probe;
 * a session's from its bound VOD. A missing duration is zero, never a refusal:
 * the scope is information for the confirm sentence.
 */
async function compilationScope(desk: McpReadDesk, refs: readonly string[]): Promise<{ sourceCount: number; durationSec: number }> {
  const table = await readHighlightSources(desk);
  const paths: string[] = [];
  let sourceCount = 0;
  let durationSec = 0;
  for (const ref of refs) {
    if (isSessionReference(ref, table)) {
      const session = await readHighlightSession(desk, ref);
      if (!session) continue;
      sourceCount += 1;
      const binding = jsonObject(session.binding);
      if (binding?.kind === "bound" && typeof binding.vodDurationSec === "number" && Number.isFinite(binding.vodDurationSec)) {
        durationSec += binding.vodDurationSec;
      }
      continue;
    }
    const file = table.ok ? table.files.find((item) => item.id === ref) : undefined;
    if (!file) continue;
    sourceCount += 1;
    paths.push(file.path);
  }
  if (paths.length > 0 && desk.highlightsSourceDurations) {
    try {
      const durations = jsonObject(await desk.highlightsSourceDurations(paths));
      for (const sourcePath of paths) {
        const value = durations?.[sourcePath];
        if (typeof value === "number" && Number.isFinite(value)) durationSec += value;
      }
    } catch {
      // A duration the desk could not measure stays zero in the summary.
    }
  }
  return { sourceCount, durationSec };
}

type HighlightCandidateTable = {
  ok: true;
  rows: { id: string; candidate: ShortlistCandidate }[];
} | { ok: false; message: string };

/** One run's persisted shortlist with the derived id for each candidate. */
async function readHighlightCandidates(desk: McpReadDesk, runId: string): Promise<HighlightCandidateTable> {
  try {
    const raw = await must(desk.highlightsCandidateList, "Highlights is still starting.")(runId);
    const rows: { id: string; candidate: ShortlistCandidate }[] = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      const row = jsonObject(item);
      if (!row) continue;
      const startSec = typeof row.startSec === "number" ? row.startSec : NaN;
      const endSec = typeof row.endSec === "number" ? row.endSec : NaN;
      if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) continue;
      const candidate: ShortlistCandidate = {
        startSec,
        endSec,
        score: typeof row.score === "number" ? row.score : 0,
        reasons: {
          loudness: 0,
          chat: 0,
          events: 0,
          keywords: 0,
        },
        seeds: [],
        ...(typeof row.sourceKey === "string" && row.sourceKey ? { sourceKey: row.sourceKey } : {}),
      };
      rows.push({ id: candidateIdFor(runId, candidate), candidate });
    }
    return { ok: true, rows };
  } catch (err) {
    return { ok: false, message: redactError(err) || "That run's shortlist could not be read." };
  }
}

type HighlightRunPrepared = { ok: true; run: NonNullable<ReturnType<typeof redactHighlightsRun>> } | { ok: false; message: string };

/** One run's view, redacted. An unknown id is a clean failure. */
async function readHighlightRun(desk: McpReadDesk, runId: string): Promise<HighlightRunPrepared> {
  try {
    const view = redactHighlightsRun(await must(desk.highlightsRun, "Highlights is still starting.")(runId));
    if (!view) return { ok: false, message: "That run could not be found." };
    return { ok: true, run: view };
  } catch (err) {
    return { ok: false, message: redactError(err) || "That run could not be found." };
  }
}

type HighlightReviewPrepared = { ok: true; review: ReturnType<typeof redactHighlightsReview> } | { ok: false; message: string };

/** One run's review view, redacted. An unknown id is a clean failure. */
async function readHighlightReview(desk: McpReadDesk, runId: string): Promise<HighlightReviewPrepared> {
  try {
    const view = redactHighlightsReview(await must(desk.highlightsReview, "Highlights is still starting.")(runId));
    if (!view.runId) return { ok: false, message: "That run could not be found." };
    return { ok: true, review: view };
  } catch (err) {
    return { ok: false, message: redactError(err) || "That run could not be found." };
  }
}

type HighlightPoolPrepared = { ok: true; pool: ReturnType<typeof redactHighlightsPool> } | { ok: false; message: string };

/** The compilation pool, redacted path-free. A desk with no pool read is a clean failure. */
async function readHighlightsPool(desk: McpReadDesk): Promise<HighlightPoolPrepared> {
  try {
    return { ok: true, pool: redactHighlightsPool(await must(desk.highlightsPool, "Highlights is still starting.")()) };
  } catch (err) {
    return { ok: false, message: redactError(err) || "The compilation pool could not be read." };
  }
}

/** Whether a run already has pool entries, so a pool save replaces and deletes them (#779). */
async function runHasPoolEntries(desk: McpReadDesk, runId: string): Promise<boolean> {
  const prepared = await readHighlightsPool(desk);
  return prepared.ok && prepared.pool.entries.some((entry) => entry.origin.runId === runId);
}

/**
 * The #779 refusal for a pool save that would replace a run's existing entries:
 * that replace deletes the prior entries and their copied media, which needs the
 * `deletes` grant. null when the call is a first save or the token holds the
 * grant. The check runs before the dialog and again at execute time, because
 * entries can appear between the two.
 */
async function poolSaveDeletesRefusal(desk: McpReadDesk, call: McpCall, grants: McpGrants): Promise<string | null> {
  if (call.tool !== "highlights_pool_save" || grants.deletes) return null;
  return (await runHasPoolEntries(desk, call.runId))
    ? "That run already has saved moments in the compilation pool. Saving again replaces them and deletes their copied media, which needs the deletes permission."
    : null;
}

/** The saved picks, in the shape the desk's own save entry takes. */
async function readHighlightPicks(desk: McpReadDesk, runId: string): Promise<HighlightPick[]> {
  const raw = jsonObject(await must(desk.highlightsSelection, "Highlights is still starting.")(runId));
  const picks: HighlightPick[] = [];
  for (const item of Array.isArray(raw?.picks) ? raw.picks : []) {
    const pick = jsonObject(item);
    const startSec = typeof pick?.startSec === "number" ? pick.startSec : NaN;
    const endSec = typeof pick?.endSec === "number" ? pick.endSec : NaN;
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) continue;
    const sourceKey = typeof pick?.sourceKey === "string" && pick.sourceKey ? pick.sourceKey : undefined;
    picks.push({ startSec, endSec, ...(sourceKey ? { sourceKey } : {}) });
  }
  return picks;
}

/** The candidate id each saved pick names, by an exact range or the substantial overlap the desk uses, within the pick's own source. null when none. */
function pickIdsFor(picks: readonly HighlightPick[], rows: readonly { id: string; candidate: ShortlistCandidate }[]): (string | null)[] {
  return picks.map((pick) => {
    const pickKey = pick.sourceKey ?? "s1";
    let best: string | null = null;
    let bestOverlap = 0;
    for (const { id, candidate } of rows) {
      if ((candidate.sourceKey ?? "s1") !== pickKey) continue;
      const overlap = Math.min(candidate.endSec, pick.endSec) - Math.max(candidate.startSec, pick.startSec);
      if (overlap <= 0) continue;
      const exact = candidate.startSec === pick.startSec && candidate.endSec === pick.endSec;
      const needed = Math.min(candidate.endSec - candidate.startSec, pick.endSec - pick.startSec) * 0.5;
      if ((exact || overlap >= needed) && (exact || overlap > bestOverlap)) {
        best = id;
        bestOverlap = overlap;
      }
    }
    return best;
  });
}

/** The connection label and model a highlights model call will use, when the desk can resolve them. */
function modelTargetOf(input: unknown): { connectionLabel: string; model: string } | undefined {
  const row = jsonObject(input);
  if (!row) return undefined;
  const connectionLabel = scrubPublicText(typeof row.connectionLabel === "string" ? row.connectionLabel : "", 80);
  const model = scrubPublicText(typeof row.model === "string" ? row.model : "", 80);
  return connectionLabel || model ? { connectionLabel, model } : undefined;
}

/**
 * The human label of each picked moment for a highlights selection call, in
 * order: a `m:ss–m:ss` range resolved from the candidate id. undefined when
 * the desk's shortlist could not resolve them; the sentence then falls back to
 * the raw ids.
 */
async function resolvePickLabels(desk: McpReadDesk, runId: string, candidateIds: string[]): Promise<string[] | undefined> {
  const table = await readHighlightCandidates(desk, runId);
  if (!table.ok) return undefined;
  return candidateIds.map((id) => {
    const row = table.rows.find((item) => item.id === id);
    return row ? timeRangeLabel(row.candidate.startSec, row.candidate.endSec) : id;
  });
}

/** A `m:ss–m:ss` label for one moment, matching the review screen's own ranges. */
function timeRangeLabel(startSec: number, endSec: number): string {
  return `${mmss(startSec)}–${mmss(endSec)}`;
}

function mmss(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** The current poll's id, or null when there is none or the desk could not say. */
async function currentPollId(desk: McpReadDesk): Promise<string | null> {
  try {
    const state = redactPolls(await desk.polls());
    return state.active?.id ? state.active.id : null;
  } catch {
    return null;
  }
}

/**
 * The refusal for a poll end/cancel whose dialog was approved for one poll but
 * whose dispatch would act on another: the poll's identity is bound at arrival
 * and re-checked at dispatch, the Highlights dispatch re-check precedent (#615).
 * null when the current poll is still the one the dialog named.
 */
async function pollChangedRefusal(desk: McpReadDesk, boundId: string | null): Promise<string | null> {
  const now = await currentPollId(desk);
  if (now === boundId) return null;
  return "The poll changed while the confirmation dialog was open, so nothing was ended or cancelled.";
}

type HighlightBrains = Record<HighlightsAgentStep, HighlightsBrain>;

/**
 * Each judgment step's brain, as the desk reports it. A value that is not one
 * of the three reads as a model, the only brain a step had before agent mode,
 * so a desk that cannot say never makes a call look safer than it is: the
 * service decides for real when the call lands.
 */
async function readHighlightBrains(desk: McpReadDesk): Promise<HighlightBrains> {
  const row = jsonObject(await must(desk.highlightsBrains, "Highlights is still starting.")()) ?? {};
  return { selection: brainOf(row.selection), titling: brainOf(row.titling) };
}

function brainOf(value: unknown): HighlightsBrain {
  return value === "none" || value === "agent" ? value : "model";
}

/** The steps one run is parked on for the agent, rebuilt. Empty when it waits on none. */
async function readHighlightAwaiting(desk: McpReadDesk, runId: string): Promise<McpHighlightsAwaiting[]> {
  return redactHighlightsAwaiting(await must(desk.highlightsAwaiting, "Highlights is still starting.")(runId)) ?? [];
}

/** Whether the step's half of the run's landed proposal was written by an agent submission. */
async function landedByAgent(desk: McpReadDesk, runId: string, step: HighlightsAgentStep): Promise<boolean> {
  const proposal = jsonObject(await must(desk.highlightsProposal, "Highlights is still starting.")(runId));
  return jsonObject(proposal?.[step])?.agent === true;
}

/**
 * The agent door's state checks, for a submission or a revision. Each refuses
 * before the dialog and again at dispatch, reading the state fresh both times:
 *   the run exists and its review is still `draft`
 *   the step's brain is the agent (a reassigned step refuses)
 *   a submission: the run is parked waiting on the agent for that step
 *   a revision: the step's landed proposal is the agent's own
 *   selection: every candidate id is in the run
 *   titling: the run has at least one pick
 * The service runs the same checks when the call lands; these keep a call
 * that cannot land from ever showing a dialog.
 */
async function highlightsAgentPreflight(desk: McpReadDesk, call: AgentProposalCall): Promise<string | null> {
  const step = call.step;
  const verb = call.tool === "highlights_proposal_revise" ? "revise" : "submit to";
  const prepared = await readHighlightReview(desk, call.runId);
  if (!prepared.ok) return prepared.message;
  if (prepared.review.state !== "draft") return highlightsAgentRefusal("review-started", step);
  const brains = await readHighlightBrains(desk);
  if (brains[step] !== "agent") return highlightsAgentRefusal("not-agent-brain", step, verb);
  if (call.tool === "highlights_proposal_submit") {
    const waiting = await readHighlightAwaiting(desk, call.runId);
    if (!waiting.some((row) => row.step === step)) return highlightsAgentRefusal("not-waiting", step);
  } else if (!(await landedByAgent(desk, call.runId, step))) {
    return highlightsAgentRefusal("not-agent-authored", step);
  }
  if (step === "selection") {
    // #938: an LLM-first agent submits spans, not candidate ids. The
    // preflight checks the count; the service runs the shared span validator
    // at dispatch, where the run's recording length is known.
    if ("spans" in call) {
      const run = await readHighlightRun(desk, call.runId);
      if (run.ok && (run.run.sourceCount ?? 1) > 1) {
        return "Spans are accepted for a single-stream run. Pick candidate ids for a compilation.";
      }
      const maxPicks = proposalPickCap(
        run.ok ? (run.run.sourceCount ?? 1) : 1,
        prepared.review.targetDurationMinutes ?? 0,
        0,
      );
      if (call.spans.length > maxPicks) return `A proposal keeps at most ${maxPicks} picks.`;
      return null;
    }
    const table = await readHighlightCandidates(desk, call.runId);
    if (!table.ok) return table.message;
    if (!call.candidateIds.every((id) => table.rows.some((row) => row.id === id))) {
      return "One of those picks is not a candidate in this run.";
    }
    // The single-reel cap does not carry to a compilation with a soft target
    // (#753 MS-8, Q9): there the run's whole candidate list is the limit. With
    // no target, the old cap stays. The same computation serves every door (#807).
    const run = await readHighlightRun(desk, call.runId);
    const maxPicks = proposalPickCap(
      run.ok ? (run.run.sourceCount ?? 1) : 1,
      prepared.review.targetDurationMinutes ?? 0,
      table.rows.length,
    );
    if (call.candidateIds.length > maxPicks) return `A proposal keeps at most ${maxPicks} picks.`;
    return null;
  }
  return (await readHighlightPicks(desk, call.runId)).length > 0 ? null : "Pick the moments to cut before drafting titles.";
}

/**
 * The audit's proposal row for one step (#539): who authored the step's
 * landed proposal and what it held, read through the same redaction as the
 * proposal read. Used before and after a submission or a revision, and for
 * the titling half a model's titles draft replaces. null when the desk no
 * longer has the run.
 */
async function highlightsProposalAudit(desk: McpReadDesk, runId: string, step: HighlightsAgentStep): Promise<McpHighlightsProposalAudit | null> {
  try {
    const raw = jsonObject(await must(desk.highlightsProposal, "Highlights is still starting.")(runId));
    const view = redactHighlightsProposal(raw);
    const authorOf = (half: { agent: boolean; connectionLabel: string; model: string } | null): McpHighlightsProposalAuthor | null =>
      half ? { kind: half.agent ? "agent" : "model", connectionLabel: half.connectionLabel, model: half.model } : null;
    if (step === "titling") {
      const titling = view.titling;
      return {
        runId,
        step,
        author: authorOf(titling),
        pickIds: null,
        lines: titling ? { titles: titling.titles, reelThumbnailLines: titling.reelThumbnailLines, vodThumbnailLines: titling.vodThumbnailLines } : null,
      };
    }
    const picks: HighlightPick[] = [];
    for (const item of arrayOfLocal(jsonObject(jsonObject(raw?.selection))?.picks)) {
      const pick = jsonObject(item);
      const startSec = typeof pick?.startSec === "number" ? pick.startSec : NaN;
      const endSec = typeof pick?.endSec === "number" ? pick.endSec : NaN;
      const sourceKey = typeof pick?.sourceKey === "string" && pick.sourceKey ? pick.sourceKey : undefined;
      if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec) {
        picks.push({ startSec, endSec, ...(sourceKey ? { sourceKey } : {}) });
      }
    }
    const table = await readHighlightCandidates(desk, runId);
    return { runId, step, author: authorOf(view.selection), pickIds: table.ok ? pickIdsFor(picks, table.rows) : null, lines: null };
  } catch {
    return null;
  }
}

/**
 * The highlights state machine, checked before the dialog and again at
 * dispatch. Each action names what it accepts:
 *   start           a source id in the current listing
 *   cancel          status running
 *   retry           status failed or interrupted
 *   discard         a terminal run with a report (cancel first)
 *   review_start    review draft, with at least one pick
 *   review_approve  review in-review
 *   review_reject   review in-review or approved
 *   review_render   review approved (the D4 gate)
 *   selection_save  review draft, every candidate id in the run
 *   propose/titles  review draft, with a shortlist / at least one pick; a
 *                   step set to none refuses, and one set to the agent parks
 *   submit/revise   review draft, the step's brain still the agent, and the
 *                   run parked for that step (submit) or the step's landed
 *                   proposal the agent's own (revise); see highlightsAgentPreflight
 *   thumbnail_generate  review draft or in-review, with picks
 *   thumbnail_choose    any review state, with the named option present
 *   export          review rendered and an export folder saved
 */
async function highlightsPreflight(desk: McpReadDesk, call: McpCall): Promise<string | null> {
  switch (call.tool) {
    case "highlights_run_start": {
      if ("sources" in call) return compilationStartRefusal(desk, call.sources);
      if ("sessionId" in call) {
        return sessionStartRefusal(desk, call.sessionId);
      }
      const table = await readHighlightSources(desk);
      if (!table.ok) return table.message;
      return table.files.some((file) => file.id === call.sourceId) ? null : "That recording is not in the recordings folder.";
    }
    case "highlights_run_cancel": {
      const prepared = await readHighlightRun(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      return prepared.run.status === "running" ? null : "This run is not running.";
    }
    case "highlights_run_retry": {
      const prepared = await readHighlightRun(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      return prepared.run.status === "failed" || prepared.run.status === "interrupted" ? null : "This run is not stopped on a step that can be retried.";
    }
    case "highlights_run_discard": {
      const prepared = await readHighlightRun(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      if (prepared.run.status === "running" || !prepared.run.report) return "Cancel this run before discarding it.";
      return null;
    }
    case "highlights_review_start": {
      const prepared = await readHighlightReview(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      if (prepared.review.state !== "draft") return "This review has already started.";
      return (await readHighlightPicks(desk, call.runId)).length > 0 ? null : "Pick the moments to cut before reviewing.";
    }
    case "highlights_review_approve": {
      const prepared = await readHighlightReview(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      return prepared.review.state === "in-review" ? null : "Review it first, then approve.";
    }
    case "highlights_review_reject": {
      const prepared = await readHighlightReview(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      return prepared.review.state === "in-review" || prepared.review.state === "approved" ? null : "This review cannot be rejected.";
    }
    case "highlights_review_render": {
      const prepared = await readHighlightReview(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      return prepared.review.state === "approved" ? null : "Approve the cut before rendering.";
    }
    case "highlights_selection_save": {
      const prepared = await readHighlightReview(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      if (prepared.review.state !== "draft") return "The picks can only be changed before the review starts.";
      const table = await readHighlightCandidates(desk, call.runId);
      if (!table.ok) return table.message;
      if (!call.candidateIds.every((id) => table.rows.some((row) => row.id === id))) {
        return "One of those picks is not a candidate in this run.";
      }
      // #807: the direct save applies the proposal doors' pick cap, computed
      // from the run's own source count and duration target.
      const run = await readHighlightRun(desk, call.runId);
      const cap = proposalPickCap(
        run.ok ? (run.run.sourceCount ?? 1) : 1,
        prepared.review.targetDurationMinutes ?? 0,
        table.rows.length,
      );
      return call.candidateIds.length > cap ? `A proposal keeps at most ${cap} picks.` : null;
    }
    case "highlights_propose_selection": {
      const prepared = await readHighlightReview(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      if (prepared.review.state !== "draft") return "The picks can only be changed before the review starts.";
      const table = await readHighlightCandidates(desk, call.runId);
      if (!table.ok) return table.message;
      if (table.rows.length === 0) return "This run has no shortlist to choose from.";
      return (await readHighlightBrains(desk)).selection === "none" ? highlightsAgentRefusal("none-brain", "selection") : null;
    }
    case "highlights_titles_draft": {
      const prepared = await readHighlightReview(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      if (prepared.review.state !== "draft") return "The picks and titles can only be changed before the review starts.";
      if ((await readHighlightPicks(desk, call.runId)).length === 0) return "Pick the moments to cut before drafting titles.";
      return (await readHighlightBrains(desk)).titling === "none" ? highlightsAgentRefusal("none-brain", "titling") : null;
    }
    case "highlights_proposal_submit":
    case "highlights_proposal_revise":
      return highlightsAgentPreflight(desk, call);
    case "highlights_thumbnail_generate": {
      const prepared = await readHighlightReview(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      if (prepared.review.state !== "draft" && prepared.review.state !== "in-review") {
        return "The thumbnails can only be generated before the review is approved.";
      }
      return (await readHighlightPicks(desk, call.runId)).length > 0 ? null : "Pick the moments to cut before generating thumbnails.";
    }
    case "highlights_thumbnail_choose": {
      const prepared = await readHighlightReview(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      if (call.target === "vod") {
        if (call.sourceKey) {
          const files = prepared.review.vodThumbnailFiles;
          if (files && !files[call.sourceKey]?.[call.option]) {
            return "That stream's thumbnail options have not been generated, so its VOD pick cannot be saved.";
          }
          return null;
        }
        // #811: on a compilation the source must be named before the dialog,
        // not refused only after the person approves an ambiguous sentence.
        const run = await readHighlightRun(desk, call.runId);
        if (run.ok && (run.run.sourceCount ?? 1) > 1) {
          const groups = await readHighlightSourceNames(desk, call.runId);
          const named = groups.length > 0
            ? groups.map((group) => `"${scrubPublicText(group.name, 200)}"`).join(", ")
            : "the run's streams";
          return `This run has more than one stream, so choose target=vod with a sourceKey to pick one stream's VOD thumbnail. The streams are ${named}.`;
        }
        return prepared.review.thumbnails[call.option] ? null : "Generate the thumbnails first.";
      }
      return prepared.review.thumbnails[call.option] ? null : "Generate the thumbnails first.";
    }
    case "highlights_pool_save": {
      const prepared = await readHighlightRun(desk, call.runId);
      return prepared.ok ? null : prepared.message;
    }
    case "highlights_pool_remove": {
      const prepared = await readHighlightsPool(desk);
      if (!prepared.ok) return prepared.message;
      if ("poolId" in call) {
        return prepared.pool.entries.some((entry) => entry.poolId === call.poolId) ? null : "That saved moment could not be found.";
      }
      return prepared.pool.collections.some((collection) => collection.collectionId === call.collectionId) ? null : "That collection could not be found.";
    }
    case "highlights_compilation_start": {
      const prepared = await readHighlightsPool(desk);
      if (!prepared.ok) return prepared.message;
      for (const id of call.entryIds) {
        const entry = prepared.pool.entries.find((item) => item.poolId === id);
        if (!entry) return "One of those saved moments could not be found.";
        if (entry.availability === "unavailable") {
          return entry.reason ? `That saved moment cannot be used: ${entry.reason}` : "That saved moment is unavailable.";
        }
      }
      return null;
    }
    case "highlights_export": {
      // The app's export action is a rendered-or-published-state action:
      // `approved` has no reel yet. The service makes the same check again at
      // dispatch, so this only keeps a known-ineligible call from reaching the
      // dialog.
      const prepared = await readHighlightReview(desk, call.runId);
      if (!prepared.ok) return prepared.message;
      if (prepared.review.state !== "rendered" && prepared.review.state !== "published") return "Render the reel before exporting it.";
      // The destination is a setting, never an argument. Its value stays in the
      // desk; this check only refuses an export that has nowhere to land.
      const saved = jsonObject(await must(desk.highlightsSettings, "Highlights is still starting.")());
      const destination = typeof saved?.exportFolder === "string" ? saved.exportFolder.trim() : "";
      if (!destination) return "Choose an export folder in the Highlights settings before exporting.";
      return null;
    }
    default:
      return null;
  }
}

async function runWrite(desk: McpReadDesk, ctx: McpRequestContext, call: McpCall): Promise<ToolResult> {
  try {
    return await runWriteInner(desk, ctx, call);
  } catch (err) {
    // A desk failure before the dialog — a preflight read or the sentence's
    // own reads throwing — is still an attempt. Record it as an error row
    // rather than letting it vanish (#619).
    const message = redactError(err) || "That call failed.";
    await ctx.audit?.record(writeRecord(ctx, call, message, { result: "error", confirm: "none" }, { error: message }));
    return fail(message);
  }
}

async function runWriteInner(desk: McpReadDesk, ctx: McpRequestContext, call: McpCall): Promise<ToolResult> {
  // A session server is built once from the token's grants at open time, so
  // dispatch re-checks the live token: a downgrade or revocation since then
  // must stop this write even though the tool is still registered.
  const refusedAtEntry = await grantRefusal(ctx, call, "none");
  if (refusedAtEntry) return refusedAtEntry;
  // The embedded lifecycle controls do not apply while the bot link points at
  // a server. Checked before the dialog and again at dispatch.
  const botLifecycle = await botLifecycleRefusal(desk, call);
  if (botLifecycle) {
    await ctx.audit?.record(writeRecord(ctx, call, botLifecycle, { result: "error", confirm: "none" }));
    return fail(botLifecycle);
  }
  // A named voice must exist before the dialog is shown: the confirmer is
  // approving exactly the voice and line that will run, never a call that is
  // already known to name nothing.
  const unknownVoice = await voiceRefusal(desk, call);
  if (unknownVoice) {
    await ctx.audit?.record(writeRecord(ctx, call, unknownVoice, { result: "error", confirm: "none" }));
    return fail(unknownVoice);
  }
  // An actions call is checked against the saved state before the dialog is
  // shown: the rule exists, the id would not collide, the cap has room, and
  // the D3 reuse gate passes. The same check runs again at dispatch. A token
  // allowed new webhook addresses is the gate's one input; files stay
  // reuse-only either way.
  const allowNewWebhooks = (): boolean => ctx.refreshToken()?.allowNewWebhooks === true;
  const actionRefusal = await actionPreflight(desk, call, allowNewWebhooks());
  if (actionRefusal) {
    await ctx.audit?.record(writeRecord(ctx, call, actionRefusal, { result: "error", confirm: "none" }));
    return fail(actionRefusal);
  }
  // A redeem create or edit is checked against the snapshot before the dialog:
  // this login must be able to manage rewards, and an edit's reward must exist
  // and be one the app created. The same check runs again at dispatch.
  const redeemRefusal = await redeemPreflight(desk, call);
  if (redeemRefusal) {
    await ctx.audit?.record(writeRecord(ctx, call, redeemRefusal, { result: "error", confirm: "none" }));
    return fail(redeemRefusal);
  }
  // A bot config call is checked the same way: the command, timer, or hook
  // exists when it must, a create has room and a reply, and the create-versus-
  // edit choice is made from the saved rows. A hook's address passes the same
  // D3 reuse gate an action step's goes through. The same check runs again at
  // dispatch, against the state the dialog left behind.
  const botPrepared = await prepareBotCall(desk, call, allowNewWebhooks());
  if (botPrepared && !botPrepared.ok) {
    await ctx.audit?.record(writeRecord(ctx, call, botPrepared.message, { result: "error", confirm: "none" }));
    return fail(botPrepared.message);
  }
  // A sound timer or event alert call is checked against the saved state the
  // same way: the row exists when it must, a create has room, and every media
  // id resolves against a file a saved timer or alert already names. The same
  // check runs again at dispatch.
  const soundAlertPrepared = await soundAlertPreflight(desk, call);
  if (soundAlertPrepared && !soundAlertPrepared.ok) {
    await ctx.audit?.record(writeRecord(ctx, call, soundAlertPrepared.message, { result: "error", confirm: "none" }));
    return fail(soundAlertPrepared.message);
  }
  // A decision is checked against the live queue before the dialog: the
  // request must still be pending. The same check runs again at dispatch.
  const unbanRefusal = await unbanPreflight(desk, call);
  if (unbanRefusal) {
    await ctx.audit?.record(writeRecord(ctx, call, unbanRefusal, { result: "error", confirm: "none" }));
    return fail(unbanRefusal);
  }
  // An overlay call is checked against the saved file the same way: every
  // scene name resolves to a uuid the app already holds, every layout it names
  // exists, and a widget call names a widget that declares that button or is
  // that kind. The same checks run again at dispatch.
  const scenePrepared = await prepareSceneMap(desk, call);
  if (scenePrepared && !scenePrepared.ok) {
    await ctx.audit?.record(writeRecord(ctx, call, scenePrepared.message, { result: "error", confirm: "none" }));
    return fail(scenePrepared.message);
  }
  const layoutPrepared = await prepareLayoutCall(desk, call);
  if (layoutPrepared && !layoutPrepared.ok) {
    await ctx.audit?.record(writeRecord(ctx, call, layoutPrepared.message, { result: "error", confirm: "none" }));
    return fail(layoutPrepared.message);
  }
  const widgetPrepared = await prepareWidgetCall(desk, call);
  if (widgetPrepared && !widgetPrepared.ok) {
    await ctx.audit?.record(writeRecord(ctx, call, widgetPrepared.message, { result: "error", confirm: "none" }));
    return fail(widgetPrepared.message);
  }
  // A speech edit is checked against the installed voices: a character voice id
  // that is not installed refuses before the dialog. The same check runs again
  // at dispatch.
  const speechRefusal = await speechPreflight(desk, call);
  if (speechRefusal) {
    await ctx.audit?.record(writeRecord(ctx, call, speechRefusal, { result: "error", confirm: "none" }));
    return fail(speechRefusal);
  }
  // An Ask call is checked against the saved profiles: the profile exists when
  // it must, a create's id is free, and a web address the call would save must
  // already be on a saved profile, in the same field. The same check runs
  // again at dispatch.
  const askPrepared = await prepareAskProfileSave(desk, call);
  if (askPrepared && !askPrepared.ok) {
    await ctx.audit?.record(writeRecord(ctx, call, askPrepared.message, { result: "error", confirm: "none" }));
    return fail(askPrepared.message);
  }
  const askRefusal = await askCallPreflight(desk, call);
  if (askRefusal) {
    await ctx.audit?.record(writeRecord(ctx, call, askRefusal, { result: "error", confirm: "none" }));
    return fail(askRefusal);
  }
  // A highlights action is checked against the run's own state and the saved
  // listing before the dialog: the run exists, its status or review state
  // accepts this action, and every source or candidate id resolves. The same
  // check runs again at dispatch, after any wait on the desk.
  const highlightsRefusal = await highlightsPreflight(desk, call);
  if (highlightsRefusal) {
    await ctx.audit?.record(writeRecord(ctx, call, highlightsRefusal, { result: "error", confirm: "none" }));
    return fail(highlightsRefusal);
  }
  // #779: a pool save over a run that already has entries is a replace that
  // deletes them, so it needs the deletes grant. Checked here (before the
  // dialog) and again at execute time.
  const poolSaveRefusal = await poolSaveDeletesRefusal(desk, call, (ctx.refreshToken() ?? ctx.token).grants);
  if (poolSaveRefusal) {
    await ctx.audit?.record(writeRecord(ctx, call, poolSaveRefusal, { result: "error", confirm: "none" }));
    return fail(poolSaveRefusal);
  }
  const kind = toolClass(call.tool);
  let held = false;
  if (kind === "guarded") {
    if (!ctx.guard.tryEnter(ctx.token.id)) {
      const message = call.tool.startsWith("moderate_")
        ? "another moderation call is in progress."
        : "another guarded call is in progress.";
      await ctx.audit?.record(writeRecord(ctx, call, message, { result: "error", confirm: "none" }));
      return fail(message);
    }
    held = true;
  }
  try {
    const target = await messageTarget(desk, call);
    const detail = await confirmDetail(desk, call, allowNewWebhooks());
    const sentence = confirmSentence(ctx.token.label, call, target, detail);
    // Bind the poll's identity at arrival so dispatch can refuse to act on a
    // different poll (#615).
    const boundPollId = call.tool === "polls_end" || call.tool === "polls_cancel" ? await currentPollId(desk) : null;
    let confirmField: McpAuditConfirm = "none";
    // #810: an approval of a sentence that named the duplicate VOD is the
    // informed confirmation the service requires. A skipped dialog discloses
    // nothing and must still refuse.
    let duplicateVodDisclosed = false;
    if (kind === "live" || kind === "guarded") {
      // The skip decision reads the live token, not the arrival snapshot: an
      // act-without-asking opt-out or the chat_send_self allowance that was
      // withdrawn while this call waited must still put the dialog up (#609).
      const liveToken = ctx.refreshToken() ?? ctx.token;
      if (confirmationSkippedForToken(liveToken, call.tool)) {
        confirmField = "skipped";
      } else {
        const answer = await waitForConfirm(ctx.confirm, sentence, ctx.confirmMs);
        if (answer !== "allow") {
          const result = answer === "timeout" ? "timed out" : "denied";
          await ctx.audit?.record(writeRecord(ctx, call, sentence, { result, confirm: result }));
          return fail(result);
        }
        confirmField = "allowed";
        duplicateVodDisclosed = (detail?.duplicateVodSources?.length ?? 0) > 0;
      }
    }
    // Read what the call is about to change right before it runs, after any wait on the desk.
    const before = await priorState(desk, call);
    // Re-check immediately before dispatch: a token revoked while its confirm
    // dialog was open must not dispatch on Allow.
    const refusedAtDispatch = await grantRefusal(ctx, call, confirmField);
    if (refusedAtDispatch) return refusedAtDispatch;
    // #779: re-check the deletes grant at execute time — entries may have
    // appeared (or the grant been withdrawn) while the dialog was open.
    const poolSaveDispatchRefusal = await poolSaveDeletesRefusal(desk, call, (ctx.refreshToken() ?? ctx.token).grants);
    if (poolSaveDispatchRefusal) {
      await ctx.audit?.record(writeRecord(ctx, call, poolSaveDispatchRefusal, { result: "error", confirm: confirmField }));
      return fail(poolSaveDispatchRefusal);
    }
    try {
      const value = await dispatch(
        desk,
        call,
        botPrepared ?? undefined,
        allowNewWebhooks(),
        soundAlertPrepared ?? undefined,
        askPrepared ?? undefined,
        boundPollId,
        duplicateVodDisclosed,
        () => ctx.audit?.exportJson() ?? null,
      );
      await ctx.audit?.record(writeRecord(ctx, call, sentence, { result: "ok", confirm: confirmField }, stateFields(before, await resultingState(desk, call, value))));
      return ok(publicResult(call, value));
    } catch (err) {
      const message = redactError(err) || "That call failed.";
      // The client keeps getting redactError's line. The audit keeps that same line whole, scrubbed, in `error`.
      await ctx.audit?.record(writeRecord(ctx, call, sentence, { result: "error", confirm: confirmField }, { ...stateFields(before, undefined), error: message }));
      return fail(message);
    }
  } finally {
    if (held) ctx.guard.leave(ctx.token.id);
  }
}

/**
 * The refusal for a write whose token is gone or no longer granted this tool,
 * or null when the live token may still run it. The client text matches what
 * a stateless call for an ungranted tool gets, so a downgraded session reads
 * exactly like the tool was never there.
 */
async function grantRefusal(ctx: McpRequestContext, call: McpCall, confirm: McpAuditConfirm): Promise<ToolResult | null> {
  const fresh = ctx.refreshToken();
  if (fresh && toolGranted(fresh.grants, call.tool)) return null;
  await ctx.audit?.record(
    writeRecord(ctx, call, "The token or its grant was withdrawn before the call ran.", { result: "error", confirm }),
  );
  return fail(`Tool ${call.tool} not found`);
}

/**
 * A write record. The accepted call is always kept, with the session id, and
 * the detail fields are added only when this record has them. An actions_save
 * call keeps its steps' kinds and ids but not the web address or media file
 * they name: the audit never carries a URL or a path for this tool.
 */
function writeRecord(
  ctx: McpRequestContext,
  call: McpCall,
  summary: string,
  outcome: { result: McpAuditRecord["result"]; confirm: McpAuditConfirm },
  detail: McpAuditDetail = {},
): McpAuditRecord {
  return { label: ctx.token.label, tool: call.tool, summary, result: outcome.result, confirm: outcome.confirm, session: ctx.session, args: auditCall(call), ...detail };
}

/** The call as the audit keeps it: a bot save's reply text or timer lines are blanked, an actions_save step's URL or path is blanked, an Ask profile's web addresses are blanked, and nothing else changes. */
function auditCall(call: McpCall): McpCall {
  // A bot config record has never carried a body, so the reply and the timer
  // lines are blank in the kept call even though the planner accepted them.
  if (call.tool === "command_save" && call.response !== undefined) return { ...call, response: "" };
  if (call.tool === "timer_save" && call.messages !== undefined) return { ...call, messages: [] };
  // A hook's address is the one URL this tool carries and the audit never
  // keeps it: the hook row before and after already names the hook without it.
  if (call.tool === "hook_save" && call.url !== undefined) return { ...call, url: "" };
  // An Ask profile's two web addresses are blank in the kept call for the same
  // reason a step's address is: the value is the caller's, and the record's
  // before and after rows already say set or not set without it.
  if (call.tool === "ask_profiles_save") {
    const kept: McpAskProfilesSaveCall = { ...call };
    if (call.baseUrl !== undefined) kept.baseUrl = "";
    if (call.webhookUrl !== undefined) kept.webhookUrl = "";
    return kept;
  }
  if (call.tool !== "actions_save" || !call.steps) return call;
  return {
    ...call,
    steps: call.steps.map((step) => {
      if (step.type === "webhook") return { ...step, url: "" };
      if (step.type === "sound" || step.type === "alert") return { ...step, path: "" };
      return step;
    }),
  };
}

/** `before` and `after` for a call that changes state. A fire-and-forget tool records neither field. */
function stateFields(before: McpAuditBefore | null | undefined, after: McpAuditAfter | null | undefined): McpAuditDetail {
  if (before === undefined) return {};
  return after === undefined ? { before } : { before, after };
}

/**
 * The clean refusal for a tts_speak name that is not in the saved voice list,
 * or null when the name resolves or the call names none. A failed read of the
 * list returns null: a failed read must never fail the call, and the desk
 * resolves the name again when it speaks.
 */
async function voiceRefusal(desk: McpReadDesk, call: McpCall): Promise<string | null> {
  if (call.tool !== "tts_speak" || !call.name) return null;
  try {
    const voices = savedVoices(await desk.tts());
    return findSavedVoice(voices, call.name) ? null : unknownVoiceMessage(call.name, voices);
  } catch {
    return null;
  }
}

/**
 * The display values the confirm sentence names, resolved through the same
 * redacted reads priorState uses: a rule's name and step kinds, a redeem's
 * title, a command or timer or sound timer's name, a saved voice's label, or a
 * moderation target message's text. An empty detail when the desk no longer
 * has the row, or when the read failed: a failed read must never fail the call.
 */
async function confirmDetail(desk: McpReadDesk, call: McpCall, allowNewWebhooks = false): Promise<McpConfirmDetail> {
  try {
    switch (call.tool) {
      case "action_trigger": {
        const row = redactActions(await desk.actions()).find((item) => item.id === call.ruleId);
        return row ? { name: row.name, steps: row.steps.length > 0 ? row.steps : row.kinds } : {};
      }
      case "actions_save": {
        const prepared = await prepareActionSave(desk, call, allowNewWebhooks);
        if (!prepared.ok) return { name: call.name, steps: call.steps?.map((step) => step.type) };
        const name = typeof prepared.rule.name === "string" ? prepared.rule.name : call.name;
        return { name, steps: actionStepKinds(prepared.rule) };
      }
      case "actions_delete": {
        const read = await readActionRules(desk);
        if (!read.ok) return {};
        const row = redactActions({ rules: read.rules }).find((item) => item.id === call.id);
        return row ? { name: row.name } : {};
      }
      case "redeem_test":
      case "redeem_delete": {
        const row = redactRedeems(await desk.redeems()).find((item) => item.id === call.rewardId);
        return row ? { name: row.title } : {};
      }
      case "redeem_update":
      case "redeem_set_enabled": {
        const row = redactRedeems(await desk.redeems()).find((item) => item.id === call.id);
        return row ? { name: row.title } : {};
      }
      case "command_delete": {
        const row = botRow(await desk.bot(), "commands", call.id, redactBotCommand);
        return row ? { name: row.name } : {};
      }
      case "timer_delete": {
        const row = botRow(await desk.bot(), "timers", call.id, redactBotTimer);
        return row ? { name: row.name } : {};
      }
      case "command_save": {
        const prepared = await prepareCommandSave(desk, call);
        if (!prepared.ok) return { name: call.name };
        return { name: String(prepared.row.name ?? call.name), created: prepared.created };
      }
      case "command_set_enabled": {
        const prepared = await prepareCommandToggle(desk, call);
        return prepared.ok ? { name: String(prepared.row.name ?? call.name) } : {};
      }
      case "timer_save": {
        const prepared = await prepareTimerSave(desk, call);
        if (!prepared.ok) return { name: call.name };
        return { name: String(prepared.row.name ?? call.name), created: prepared.created };
      }
      case "timer_set_enabled": {
        const prepared = await prepareTimerToggle(desk, call);
        return prepared.ok ? { name: String(prepared.row.name ?? call.name) } : {};
      }
      case "bot_command_invoke": {
        // The sentence names the account the reply would post as. That is read
        // from the bot snapshot the desk already has: a failed read leaves it
        // out, and the sentence then says the bot posts as its own account.
        const account = postingAccount(await desk.bot(), call.platform);
        return account ? { postingAccount: account } : {};
      }
      case "hook_save": {
        const prepared = await prepareHookSave(desk, call, allowNewWebhooks);
        if (!prepared.ok) return { name: call.name ?? "" };
        return { name: String(prepared.row.name ?? call.name ?? ""), created: prepared.created };
      }
      case "hook_test":
      case "hook_delete": {
        const prepared = await prepareHook(desk, call.id);
        return prepared.ok ? { name: String(prepared.row.name ?? call.id) } : {};
      }
      case "sound_timer_test": {
        const row = redactSoundTimers(soundTimerRows(await desk.soundTimers())).find((item) => item.id === call.id);
        return row ? { name: row.name } : {};
      }
      case "sound_timers_save": {
        const prepared = await prepareSoundTimerSave(desk, call);
        return prepared.ok ? { name: prepared.name, created: prepared.created } : { name: call.name };
      }
      case "sound_timers_delete": {
        const read = await readSoundTimerRows(desk);
        if (!read.ok) return {};
        const row = redactSoundTimers(read.rows).find((item) => item.id === call.id);
        return row ? { name: row.name } : {};
      }
      case "event_alerts_save": {
        const prepared = await prepareEventAlertsSave(desk, call);
        return prepared.ok ? { name: prepared.name } : {};
      }
      case "event_alerts_test": {
        const read = await readAlertScreen(desk);
        const alert = read.ok ? read.file.alerts.find((item) => item.id === call.id) : undefined;
        return alert ? { name: ALERT_KIND_LABELS[alert.kind] ?? "that event" } : {};
      }
      case "tts_speak": {
        if (!call.name) return {};
        const voice = findSavedVoice(savedVoices(await desk.tts()), call.name);
        return voice ? { name: voice.name } : {};
      }
      case "moderate_delete":
      case "moderate_timeout":
      case "moderate_ban":
      case "moderate_unban": {
        const line = await chatLine(desk, call.messageId);
        return line ? { snippet: line.text } : {};
      }
      case "unban_request_resolve": {
        const row = redactUnbanRequests(await must(desk.unbanRequests, "The unban queue is not available.")()).find((item) => item.id === call.requestId);
        return row ? { name: row.user } : {};
      }
      case "polls_end":
      case "polls_cancel":
      case "polls_announce":
      case "polls_graph_show": {
        const state = redactPolls(await desk.polls());
        return state.active ? { name: state.active.question } : {};
      }
      case "polls_rerun": {
        const state = redactPolls(await desk.polls());
        const row = state.history.find((item) => item.id === call.id);
        return row ? { name: row.question } : {};
      }
      case "layouts_scene_map_set": {
        const rows = redactLayoutNames(await desk.layouts());
        const sceneMap = call.map.map((binding) => ({
          sceneName: binding.sceneName,
          layoutName: rows.find((row) => row.id === binding.layoutId)?.name ?? binding.layoutId,
        }));
        const detail: McpConfirmDetail = { sceneMap };
        if (call.defaultLayoutId !== undefined) {
          const row = rows.find((item) => item.id === call.defaultLayoutId);
          if (row) detail.name = row.name;
        }
        return detail;
      }
      case "layouts_create": {
        const row = redactLayoutNames(await desk.layouts()).find((item) => item.id === call.sourceLayoutId);
        return row ? { name: row.name } : {};
      }
      case "layouts_duplicate":
      case "layouts_rename": {
        const row = redactLayoutNames(await desk.layouts()).find((item) => item.id === call.layoutId);
        return row ? { name: row.name } : {};
      }
      case "layouts_delete": {
        const load = await desk.layouts();
        const row = redactLayoutNames(load).find((item) => item.id === call.layoutId);
        const map = redactSceneMap(load);
        return {
          ...(row ? { name: row.name } : {}),
          bindings: map.scenes.filter((scene) => scene.layoutId === call.layoutId).length,
          defaultLayout: map.defaultLayoutId === call.layoutId,
        };
      }
      case "widget_button":
      case "overlay_goal_reset":
      case "overlay_timer_set": {
        const prepared = await prepareWidgetCall(desk, call);
        if (!prepared || !prepared.ok) return {};
        return prepared.label === undefined ? { name: prepared.name } : { name: prepared.name, label: prepared.label };
      }
      case "settings_set": {
        if (call.slice !== "sendTargets") return {};
        // The sentence names the merged destinations, so the detail carries the
        // post-merge state (the save is a partial merge, #613).
        const saved = redactSettings(await must(desk.settings, "The saved settings are not available.")()).sendTargets;
        return { sendTargets: mergeSendTargets(saved, call.value) };
      }
      case "blocked_terms_set": {
        const saved = redactBlockedTerms(await must(desk.blockedWords, "The blocked word list is not available.")());
        return { blockedTerms: { bot: saved.bot, speech: saved.speech, ask: saved.ask } };
      }
      case "stream_update": {
        if (!desk.searchCategories) return {};
        const categories: Record<string, string> = {};
        for (const edit of call.request.edits) {
          if (!edit.gameId || edit.platform === "youtube") continue;
          const platform = edit.platform === "kick" ? "kick" : "twitch";
          const hit = redactCategorySearch(await desk.searchCategories(edit.gameId, platform)).find((row) => row.id === edit.gameId);
          if (hit) categories[`${edit.platform}:${edit.gameId}`] = hit.name;
        }
        return { streamCategories: categories };
      }
      case "ask_profiles_save": {
        const prepared = await prepareAskProfileSave(desk, call);
        if (!prepared || !prepared.ok) return { name: call.command ?? call.id ?? "" };
        return { name: prepared.name, created: prepared.created };
      }
      case "ask_profiles_delete":
      case "ask_memory_clear": {
        const row = await askProfileRow(desk, call.id);
        return row ? { name: row.name } : {};
      }
      case "ask_test": {
        const row = await askProfileRow(desk, call.id);
        if (!row) return {};
        const persona = call.personaId ? row.personas.find((item) => item.id === call.personaId) : undefined;
        return { name: row.name, ...(persona ? { personaName: persona.name } : {}) };
      }
      case "highlights_run_start": {
        if ("sources" in call) {
          const duplicates = await duplicateVodSourceNames(desk, call.sources);
          return {
            compilation: await compilationScope(desk, call.sources),
            ...(duplicates.length > 0 ? { duplicateVodSources: duplicates } : {}),
          };
        }
        if ("sessionId" in call) {
          const session = await readHighlightSession(desk, call.sessionId);
          return session ? { name: sessionLabel(session) } : {};
        }
        const table = await readHighlightSources(desk);
        const source = table.ok ? table.files.find((file) => file.id === call.sourceId) : undefined;
        return source ? { name: source.name } : {};
      }
      case "highlights_pool_save": {
        const prepared = await readHighlightRun(desk, call.runId);
        const replacing = await runHasPoolEntries(desk, call.runId);
        return prepared.ok ? { name: prepared.run.sourceName, ...(replacing ? { replacingPoolEntries: true } : {}) } : {};
      }
      case "highlights_pool_remove": {
        const prepared = await readHighlightsPool(desk);
        if (!prepared.ok) return {};
        if ("poolId" in call) {
          const entry = prepared.pool.entries.find((item) => item.poolId === call.poolId);
          return entry ? { name: entry.origin.runLabel || entry.poolId } : { name: call.poolId };
        }
        const collection = prepared.pool.collections.find((item) => item.collectionId === call.collectionId);
        return collection ? { name: collection.name } : { name: call.collectionId };
      }
      case "highlights_compilation_start": {
        const prepared = await readHighlightsPool(desk);
        if (!prepared.ok) return {};
        const entries = prepared.pool.entries.filter((entry) => call.entryIds.includes(entry.poolId));
        const durationSec = entries.reduce((total, entry) => total + Math.max(0, entry.origin.endSec - entry.origin.startSec), 0);
        return { compilation: { sourceCount: entries.length, durationSec } };
      }
      case "highlights_thumbnail_choose": {
        const run = await readHighlightRun(desk, call.runId);
        const detail: McpConfirmDetail = run.ok ? { name: run.run.sourceName } : {};
        // #811: a VOD target on a multi-source run names the chosen source.
        if (call.target === "vod" && call.sourceKey) {
          const groups = await readHighlightSourceNames(desk, call.runId);
          const group = groups.find((item) => item.key === call.sourceKey);
          if (group) detail.sourceName = group.name;
        }
        return detail;
      }
      case "highlights_run_cancel":
      case "highlights_run_retry":
      case "highlights_run_discard":
      case "highlights_review_start":
      case "highlights_review_render":
      case "highlights_review_approve":
      case "highlights_review_reject":
      case "highlights_thumbnail_generate":
      case "highlights_export":
      case "highlights_publish": {
        const prepared = await readHighlightRun(desk, call.runId);
        return prepared.ok ? { name: prepared.run.sourceName } : {};
      }
      case "highlights_selection_save": {
        const prepared = await readHighlightRun(desk, call.runId);
        const labels = await resolvePickLabels(desk, call.runId, call.candidateIds);
        return {
          ...(prepared.ok ? { name: prepared.run.sourceName } : {}),
          ...(labels ? { pickLabels: labels } : {}),
        };
      }
      case "highlights_propose_selection":
      case "highlights_titles_draft": {
        const step = call.tool === "highlights_propose_selection" ? "selection" : "titling";
        const target = modelTargetOf(await must(desk.highlightsModelTarget, "Highlights is still starting.")(step));
        const prepared = await readHighlightRun(desk, call.runId);
        // The step's brain decides which sentence is true: a model call spends
        // money, a park for the agent spends nothing.
        const brain = (await readHighlightBrains(desk))[step];
        return { ...(prepared.ok ? { name: prepared.run.sourceName } : {}), ...(target ? { modelTarget: target } : {}), brain };
      }
      case "highlights_proposal_submit":
      case "highlights_proposal_revise": {
        const prepared = await readHighlightRun(desk, call.runId);
        const labels = call.step === "selection"
          ? ("candidateIds" in call
            ? await resolvePickLabels(desk, call.runId, call.candidateIds)
            : call.spans.map((span) => timeRangeLabel(span.startSec, span.endSec)))
          : undefined;
        return {
          ...(prepared.ok ? { name: prepared.run.sourceName } : {}),
          ...(labels ? { pickLabels: labels } : {}),
        };
      }
      default:
        return {};
    }
  } catch {
    return {};
  }
}

/**
 * What a state-changing call was about to change, read through the same
 * redaction as the read tool that shows it: the row a delete names, the
 * stream info a stream_update touches, a moderation target, or the layout
 * that was showing. null when the desk no longer has it, or when the read
 * failed: a failed read must never fail the call. undefined for a
 * fire-and-forget tool, which has no state to show.
 */
/** The `before` marker for a snapshot the desk could not read: distinct from null (the row did not exist). */
const BEFORE_UNAVAILABLE: McpAuditBeforeUnavailable = { unavailable: true };

/** The actions switch as the desk reports it, for the before and after of a toggle or a panic. */
function actionsEnabledState(value: unknown): McpActionsEnabled {
  return { enabled: jsonObject(value)?.enabled === true };
}

async function priorState(desk: McpReadDesk, call: McpCall): Promise<McpAuditBefore | null | undefined> {
  try {
    switch (call.tool) {
      case "bot_command_invoke":
        // Nothing is read first: the call changes nothing the desk can show
        // before it. The row still carries the outcome afterwards, so the
        // before is the explicit null, as a create's is.
        return null;
      case "redeem_create":
        return null;
      case "actions_set_enabled":
      case "actions_panic":
        return actionsEnabledState(await desk.actions());
      case "redeem_update":
      case "redeem_set_enabled": {
        const row = redactRedeems(await desk.redeems()).find((item) => item.id === call.id);
        return row ?? null;
      }
      case "redeem_delete":
        return redactRedeems(await desk.redeems()).find((row) => row.id === call.rewardId) ?? null;
      case "command_delete":
        return botRow(await desk.bot(), "commands", call.id, redactBotCommand);
      case "timer_delete":
        return botRow(await desk.bot(), "timers", call.id, redactBotTimer);
      case "stream_update":
        return await streamBefore(desk, call.request);
      case "moderate_delete":
      case "moderate_timeout":
      case "moderate_ban":
      case "moderate_unban":
        return { author: await messageTarget(desk, call), message: await chatLine(desk, call.messageId) };
      case "unban_request_resolve": {
        const row = redactUnbanRequests(await must(desk.unbanRequests, "The unban queue is not available.")())
          .find((item) => item.id === call.requestId);
        return row ?? null;
      }
      case "shield_set":
        return redactShield(desk.shieldMode ? await desk.shieldMode() : null);
      case "layout_show":
        return { showingId: redactLayouts(await desk.layouts()).showingId };
      case "polls_graph_style":
        return { graphStyle: redactPolls(await desk.polls()).graphStyle };
      case "actions_save":
      case "actions_delete": {
        const row = redactActions(await desk.actions()).find((item) => item.id === call.id);
        return row ?? null;
      }
      case "command_save":
      case "command_set_enabled": {
        const read = await readBotSnapshot(desk);
        if (!read.ok) return BEFORE_UNAVAILABLE;
        const row = savedCommand(botSnapshotRows(read.state, "commands"), call.name);
        return row ? redactBotCommand(row) : null;
      }
      case "timer_save":
      case "timer_set_enabled": {
        const read = await readBotSnapshot(desk);
        if (!read.ok) return BEFORE_UNAVAILABLE;
        const row = savedTimer(botSnapshotRows(read.state, "timers"), call.name);
        return row ? redactBotTimer(row) : null;
      }
      case "hook_save": {
        const read = await readBotSnapshot(desk);
        if (!read.ok) return BEFORE_UNAVAILABLE;
        const row = savedHook(botSnapshotRows(read.state, "hooks"), call);
        return row ? redactBotHook(row) : null;
      }
      case "hook_delete": {
        const read = await readBotSnapshot(desk);
        if (!read.ok) return BEFORE_UNAVAILABLE;
        const row = botSnapshotRows(read.state, "hooks").find((item) => item.id === call.id);
        return row ? redactBotHook(row) : null;
      }
      case "sound_timers_save":
      case "sound_timers_delete": {
        const read = await readSoundTimerRows(desk);
        if (!read.ok) return BEFORE_UNAVAILABLE;
        return redactSoundTimers(read.rows).find((row) => row.id === call.id) ?? null;
      }
      case "event_alerts_save": {
        const read = await readAlertScreen(desk);
        if (!read.ok) return BEFORE_UNAVAILABLE;
        return redactEventAlerts(alertRows(read.file)).find((row) => row.id === call.id) ?? null;
      }
      case "volumes_set":
        return volumePercents(desk);
      case "layouts_scene_map_set":
        return redactSceneMap(await desk.layouts());
      case "layouts_create":
      case "layouts_duplicate":
        return null;
      case "layouts_rename":
      case "layouts_delete": {
        const row = redactLayoutNames(await desk.layouts()).find((item) => item.id === call.layoutId);
        return row ?? null;
      }
      case "speech_settings_set":
        return redactSpeechSettings(await desk.tts());
      case "ask_profiles_save": {
        if (call.id === undefined) return null;
        return await askProfileRow(desk, call.id);
      }
      case "ask_profiles_delete":
        return await askProfileRow(desk, call.id);
      case "settings_set": {
        const row = redactSettings(await must(desk.settings, "The saved settings are not available.")());
        return { slice: call.slice, value: settingsSliceValue(row, call.slice) };
      }
      case "blocked_terms_set":
        return redactBlockedTerms(await must(desk.blockedWords, "The blocked word list is not available.")());
      case "highlights_preferences_save": {
        const saved = jsonObject(await must(desk.highlightsSettings, "Highlights is still starting.")()) ?? {};
        return redactHighlightsPreferences(saved);
      }
      case "highlights_settings_save": {
        const saved = jsonObject(await must(desk.highlightsSettings, "Highlights is still starting.")()) ?? {};
        return redactHighlightsSettingsSlice(saved);
      }
      case "thumbnail_style_save": {
        const settings = jsonObject(await must(desk.settings, "The saved settings are not available.")()) ?? {};
        const key = call.target === "reel" ? "reelThumbnailStyle" : "vodThumbnailStyle";
        return redactThumbnailStyleProfile(settings[key]);
      }
      case "highlights_run_start":
        return null;
      case "highlights_pool_save":
      case "highlights_pool_remove": {
        const prepared = await readHighlightsPool(desk);
        return prepared.ok ? highlightsPoolAudit(prepared.pool) : BEFORE_UNAVAILABLE;
      }
      case "highlights_compilation_start":
        // Nothing the pool holds changes; the after row is the started run.
        return null;
      case "highlights_run_cancel":
      case "highlights_run_retry":
      case "highlights_run_discard": {
        const prepared = await readHighlightRun(desk, call.runId);
        return prepared.ok ? highlightsRunAudit(prepared.run) : BEFORE_UNAVAILABLE;
      }
      case "highlights_review_start":
      case "highlights_review_render":
      case "highlights_review_approve":
      case "highlights_review_reject":
      case "highlights_thumbnail_generate":
      case "highlights_thumbnail_choose":
      case "highlights_publish": {
        const prepared = await readHighlightReview(desk, call.runId);
        return prepared.ok ? highlightsReviewAudit(prepared.review) : BEFORE_UNAVAILABLE;
      }
      case "highlights_export": {
        const prepared = await readHighlightReview(desk, call.runId);
        return prepared.ok ? highlightsExportAudit(prepared.review, null) : BEFORE_UNAVAILABLE;
      }
      case "highlights_selection_save":
      case "highlights_propose_selection": {
        const picks = await readHighlightPicks(desk, call.runId);
        const table = await readHighlightCandidates(desk, call.runId);
        return table.ok ? { runId: call.runId, pickIds: pickIdsFor(picks, table.rows) } : BEFORE_UNAVAILABLE;
      }
      case "highlights_titles_draft":
        // A titling draft leaves the selection and the review untouched, but
        // it does change the proposal's titling half. Record that half, as the
        // proposal read shows it, so the audit names what the draft replaced.
        return await highlightsProposalAudit(desk, call.runId, "titling");
      case "highlights_proposal_submit":
      case "highlights_proposal_revise":
        return await highlightsProposalAudit(desk, call.runId, call.step);
      default:
        return undefined;
    }
  } catch {
    return BEFORE_UNAVAILABLE;
  }
}

/** The bot_state_read row for the raw command or timer with this id, or null when the desk has no such row. */
function botRow(
  state: unknown,
  key: "commands" | "timers",
  id: string,
  show: (row: unknown) => McpBotCommandRow | McpBotTimerRow | null,
): McpBotCommandRow | McpBotTimerRow | null {
  const rows = jsonObject(state)?.[key];
  const raw = Array.isArray(rows) ? rows.find((item) => jsonObject(item)?.id === id) : undefined;
  return raw === undefined ? null : show(raw);
}

/** Title and category per platform the request touches, as live_values_read shows them. */
async function streamBefore(desk: McpReadDesk, request: StreamEditRequest): Promise<McpAuditStreamRow[]> {
  const status = redactStatus(await desk.status());
  const enabled = (["twitch", "youtube", "kick"] as const).filter((platform) => status.platforms[platform].enabled);
  const values = redactLiveValues(await desk.liveValues());
  return planStreamEdits({ enabled, request }).map((draft: PlatformStreamDraft) => ({
    platform: draft.platform,
    title: values[`${draft.platform}.title`] ?? null,
    game: values[`${draft.platform}.game`] ?? null,
  }));
}

/** The chat_recent line for one message id, under that reader's scrub. null when the desk no longer shows it. */
async function chatLine(desk: McpReadDesk, messageId: string): Promise<McpChatLine | null> {
  const rows = await desk.chat();
  if (!Array.isArray(rows)) return null;
  const raw = rows.find((item) => jsonObject(item)?.id === messageId);
  return raw === undefined ? null : redactChatLine(raw);
}

/**
 * The saved rules the desk screen carries, as editor-shaped records. The desk
 * refuses a newer or blocked file with `refused`; that refusal is passed on
 * rather than written over.
 */
async function readActionRules(desk: McpReadDesk): Promise<{ ok: true; rules: Record<string, unknown>[] } | { ok: false; message: string }> {
  let state: unknown;
  try {
    state = await desk.actions();
  } catch {
    return { ok: false, message: "The saved actions could not be read." };
  }
  const row = jsonObject(state);
  if (!row) return { ok: false, message: "The saved actions could not be read." };
  if (row.refused === true || row.status === "refused") {
    return { ok: false, message: typeof row.message === "string" && row.message ? row.message : "The saved actions cannot be changed." };
  }
  const config = jsonObject(row.config);
  const list = Array.isArray(row.rules) ? row.rules : Array.isArray(config?.rules) ? config.rules : [];
  return {
    ok: true,
    rules: list.flatMap((item) => {
      const rule = jsonObject(item);
      return rule ? [rule] : [];
    }),
  };
}

function actionStepsOf(rule: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(rule.steps)
    ? rule.steps.flatMap((item) => {
        const step = jsonObject(item);
        return step ? [step] : [];
      })
    : [];
}

/** The step kinds a confirm sentence names, in saved order. */
function actionStepKinds(rule: Record<string, unknown>): string[] {
  return actionStepsOf(rule).map((step) => (typeof step.type === "string" ? step.type : "")).filter(Boolean);
}

/**
 * The D3 sets, computed from the saved state before this call's rules are
 * written: every webhook address in a saved rule plus every saved bot hook,
 * and every media file a saved sound or alert step names.
 */
async function savedWebhookUrls(desk: McpReadDesk, rules: readonly Record<string, unknown>[]): Promise<Set<string>> {
  const urls = new Set<string>();
  for (const rule of rules) {
    for (const step of actionStepsOf(rule)) {
      if (step.type === "webhook" && typeof step.url === "string" && step.url.trim()) urls.add(step.url.trim());
    }
  }
  try {
    const bot = jsonObject(await desk.bot());
    const hooks = Array.isArray(bot?.hooks) ? bot.hooks : [];
    for (const item of hooks) {
      const hook = jsonObject(item);
      const url = typeof hook?.url === "string" ? hook.url.trim() : "";
      if (url) urls.add(url);
    }
  } catch {
    // A bot read that fails leaves the set narrower, never wider.
  }
  return urls;
}

function savedActionMediaPaths(rules: readonly Record<string, unknown>[]): Set<string> {
  const paths = new Set<string>();
  for (const rule of rules) {
    for (const step of actionStepsOf(rule)) {
      if (step.type !== "sound" && step.type !== "alert") continue;
      const path = typeof step.path === "string" ? step.path.trim() : "";
      if (path) paths.add(path);
    }
  }
  return paths;
}

/**
 * The server-side plan for one actions_save call: create versus edit, the rule
 * it would save, and the whole rules array the desk's save entry takes. It is
 * pure against the state it reads, and runs both before the dialog and again
 * at dispatch.
 */
async function prepareActionSave(
  desk: McpReadDesk,
  call: McpActionSaveCall,
  allowNewWebhooks = false,
): Promise<{ ok: true; rules: Record<string, unknown>[]; rule: Record<string, unknown>; created: boolean } | { ok: false; message: string }> {
  const read = await readActionRules(desk);
  if (!read.ok) return read;
  const rules = read.rules;
  const urls = await savedWebhookUrls(desk, rules);
  const paths = savedActionMediaPaths(rules);
  if (call.id !== undefined) {
    const index = rules.findIndex((rule) => rule.id === call.id);
    if (index < 0) return { ok: false, message: "That action is not saved." };
    const merged = mergeActionRule(rules[index] ?? {}, call);
    const problem = actionRuleProblem(merged) ?? actionReuseProblem(merged, urls, paths, allowNewWebhooks);
    if (problem) return { ok: false, message: problem };
    const next = rules.slice();
    next[index] = merged;
    return { ok: true, rules: next, rule: merged, created: false };
  }
  if (rules.length >= RULE_CAP) return { ok: false, message: `You can keep up to ${RULE_CAP} actions. Delete one before adding another.` };
  const id = slug(call.name ?? "");
  if (!id) return { ok: false, message: "Every action needs a name." };
  if (rules.some((rule) => rule.id === id)) {
    return { ok: false, message: "A saved action already uses that name. Pass its id to edit that action instead." };
  }
  const created = createActionRule(id, call);
  const problem = actionRuleProblem(created) ?? actionReuseProblem(created, urls, paths, allowNewWebhooks);
  if (problem) return { ok: false, message: problem };
  return { ok: true, rules: [...rules, created], rule: created, created: true };
}

/** Apply only the fields the call provided to an existing editor-shaped rule. */
function mergeActionRule(current: Record<string, unknown>, call: McpActionSaveCall): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...current };
  if (call.name !== undefined) merged.name = call.name;
  if (call.kinds !== undefined) merged.kinds = [...call.kinds];
  if (call.platforms !== undefined) merged.platforms = [...call.platforms];
  if (call.providers !== undefined) merged.providers = [...call.providers];
  if (call.command !== undefined) merged.command = call.command;
  if (call.rewardTitle !== undefined) merged.rewardTitle = call.rewardTitle;
  if (call.allowTest !== undefined) merged.allowTest = call.allowTest;
  if (call.enabled !== undefined) merged.enabled = call.enabled;
  if (call.cooldownMs !== undefined) merged.cooldownSeconds = String(call.cooldownMs / 1000);
  if (call.userCooldownMs !== undefined) merged.userCooldownSeconds = String(call.userCooldownMs / 1000);
  if (call.minMinor !== undefined) {
    merged.minAmount = call.minMinor === null ? "" : String(call.minMinor);
    merged.currency = call.minMinor === null ? "" : call.currency ?? "";
  }
  if (call.steps !== undefined) merged.steps = editorStepsFromCall(call.steps);
  return merged;
}

/** A brand-new editor-shaped rule with the defaults the loader applies, except enabled defaults on. */
function createActionRule(id: string, call: McpActionSaveCall): Record<string, unknown> {
  return {
    ...emptyRule(),
    id,
    name: call.name ?? id,
    enabled: call.enabled ?? true,
    kinds: call.kinds ? [...call.kinds] : [],
    platforms: call.platforms ? [...call.platforms] : [],
    providers: call.providers ? [...call.providers] : [],
    command: call.command ?? "",
    rewardTitle: call.rewardTitle ?? "",
    minAmount: call.minMinor !== undefined && call.minMinor !== null ? String(call.minMinor) : "",
    currency: call.minMinor !== undefined && call.minMinor !== null ? call.currency ?? "" : "",
    cooldownSeconds: String((call.cooldownMs ?? 0) / 1000),
    userCooldownSeconds: String((call.userCooldownMs ?? 0) / 1000),
    allowTest: call.allowTest ?? false,
    steps: editorStepsFromCall(call.steps ?? []),
  };
}

/** The desk's editor step shape, built from the planner's lean step. */
function editorStepsFromCall(steps: readonly McpActionStep[]): Record<string, unknown>[] {
  return steps.map((step) => {
    const base = emptyStep(step.type);
    base.id = step.id;
    if (step.type === "chat") {
      base.text = step.text;
      base.platforms = [...step.platforms];
    } else if (step.type === "sound") {
      base.path = step.path;
      base.volume = volumePercent(step.volume);
    } else if (step.type === "alert") {
      // The app's editor requires a title; an empty one is the plain "Alert"
      // the overlay itself falls back to.
      base.title = step.title.trim() || "Alert";
      base.seconds = String(Math.min(30, Math.max(1, Math.round(step.durationMs / 1000))));
      base.path = step.path;
      base.volume = volumePercent(step.volume);
    } else if (step.type === "webhook") {
      base.url = step.url;
      base.method = step.method;
      base.body = step.body;
    } else {
      base.text = step.text;
    }
    return base as unknown as Record<string, unknown>;
  });
}

/** The editor's 0–100 volume. A null volume means the app's default, which the editor shows as 70. */
function volumePercent(volume: number | null): number {
  if (volume === null) return 70;
  return Math.min(100, Math.max(0, Math.round(volume * 100)));
}

/** The shape the desk's own save entry requires: a name, at least one event, and at least one step. */
function actionRuleProblem(rule: Record<string, unknown>): string | null {
  if (!Array.isArray(rule.kinds) || rule.kinds.length === 0) return "Choose at least one event that runs this action.";
  if (!Array.isArray(rule.steps) || rule.steps.length === 0) return "An action needs at least one step.";
  return null;
}

/**
 * The D3 reuse gate. Without the token's new-webhook allowance, every webhook
 * step must name a web address already in the pre-save set. With it on, a
 * webhook step may name a new address. Every non-empty sound or alert path
 * must always name a file already there: the allowance covers webhook
 * addresses only. The messages never echo the refused value.
 */
function actionReuseProblem(
  rule: Record<string, unknown>,
  urls: ReadonlySet<string>,
  paths: ReadonlySet<string>,
  allowNewWebhooks: boolean,
): string | null {
  for (const step of actionStepsOf(rule)) {
    const type = typeof step.type === "string" ? step.type : "";
    if (type === "webhook") {
      const url = typeof step.url === "string" ? step.url.trim() : "";
      if (!url || urls.has(url) || allowNewWebhooks) continue;
      return "A webhook step can only reuse a web address that is already saved. Add that address to a saved rule or hook, or turn on new webhook addresses for this token in Settings. This assistant cannot introduce new web addresses or files.";
    }
    if (type === "sound" || type === "alert") {
      const path = typeof step.path === "string" ? step.path.trim() : "";
      if (!path || paths.has(path)) continue;
      const kind = type === "sound" ? "A sound step" : "An alert step";
      return `${kind} can only reuse a file that is already saved. This assistant cannot introduce new web addresses or files.`;
    }
  }
  return null;
}

/** The state-dependent refusal for an actions call, before its dialog and again at dispatch. */
async function actionPreflight(desk: McpReadDesk, call: McpCall, allowNewWebhooks = false): Promise<string | null> {
  if (call.tool === "actions_save") {
    const prepared = await prepareActionSave(desk, call, allowNewWebhooks);
    return prepared.ok ? null : prepared.message;
  }
  if (call.tool === "actions_delete") {
    const read = await readActionRules(desk);
    if (!read.ok) return read.message;
    return read.rules.some((rule) => rule.id === call.id) ? null : "That action is not saved.";
  }
  return null;
}

/**
 * The state-dependent check for an unban decision: the request must still be
 * in the queue. A vanished request refuses cleanly. null for other tools.
 */
async function unbanPreflight(desk: McpReadDesk, call: McpCall): Promise<string | null> {
  if (call.tool !== "unban_request_resolve") return null;
  let rows: McpUnbanRequestRow[];
  try {
    rows = redactUnbanRequests(await must(desk.unbanRequests, "The unban queue is not available.")());
  } catch {
    return "The unban queue could not be read.";
  }
  return rows.some((row) => row.id === call.requestId) ? null : "That unban request is no longer pending.";
}

/**
 * The redeem state a create or edit needs, read before the dialog and again at
 * dispatch: whether this login can manage rewards at all, whether the read
 * scope is missing, and for an edit that the reward exists and is one the app
 * created. The planner never reads this: it is state, so it lives here.
 */
async function redeemPreflight(desk: McpReadDesk, call: McpCall): Promise<string | null> {
  if (call.tool !== "redeem_create" && call.tool !== "redeem_update" && call.tool !== "redeem_set_enabled") return null;
  const capability = await redeemCapabilityRefusal(desk);
  if (capability) return capability;
  // A create has no saved row to check. The engine's own entry still refuses a
  // login without the manage scope at dispatch.
  if (call.tool === "redeem_create") return null;
  const rows = await readRedeemRows(desk);
  if (!rows.ok) return rows.message;
  const row = rows.rows.find((item) => item.id === call.id);
  if (!row) return "That redeem is not in the app.";
  if (row.manageable !== true) return "Another app created that redeem, so it can only be played, not changed.";
  return null;
}

/**
 * The redeem snapshot's two capability flags, as the Redeems page reads them.
 * A failed read is not a refusal: the desk's own entry re-checks at dispatch,
 * and a failed read must never fail the call. Only a snapshot that says the
 * work cannot be done refuses.
 */
async function redeemCapabilityRefusal(desk: McpReadDesk): Promise<string | null> {
  if (!desk.redeemCapability) return null;
  let value: unknown;
  try {
    value = await desk.redeemCapability();
  } catch {
    return null;
  }
  const row = jsonObject(value);
  if (!row) return null;
  if (row.scopeMissing === true) return "Reconnect Twitch to read channel point rewards first.";
  if (row.canManage === false) return `Log in again to let ${brand.displayName} create and edit its own rewards.`;
  return null;
}

/** The raw redeem rows the desk shows. A failed read is a plain refusal, never a guessed state. */
async function readRedeemRows(desk: McpReadDesk): Promise<{ ok: true; rows: Record<string, unknown>[] } | { ok: false; message: string }> {
  let value: unknown;
  try {
    value = await desk.redeems();
  } catch {
    return { ok: false, message: "The redeem list could not be read." };
  }
  if (!Array.isArray(value)) return { ok: false, message: "The redeem list could not be read." };
  return {
    ok: true,
    rows: value.flatMap((item) => {
      const row = jsonObject(item);
      return row ? [row] : [];
    }),
  };
}

/** The redacted row a create or edit left behind, found in the snapshot the desk returned. */
function redeemRowIn(value: unknown, id: string): McpRedeemRow | null {
  const rows = jsonObject(value)?.rewards;
  if (!Array.isArray(rows)) return null;
  const raw = rows.find((item) => jsonObject(item)?.id === id);
  return raw === undefined ? null : redactRedeems([raw])[0] ?? null;
}

/**
 * The most commands the bot keeps. This mirrors COMMAND_CAP in
 * packages/bot/src/config.ts: the loader trims the saved list to it, and the
 * bot's save entry records no add past it. A test pins the two together, so a
 * drift on either side fails the suite. The desk may import the bot only
 * through its public entry (tests/architecture.test.ts), which is why this is
 * a copy and not an import.
 */
export const MCP_BOT_COMMAND_CAP = 400;

/** One bot config row the call would save, or the plain refusal. `created` says which sentence was approved. */
type BotPrepared =
  | { ok: true; row: Record<string, unknown>; created: boolean }
  | { ok: false; message: string };

/** The raw bot snapshot the desk already fetches. A failed read is a plain refusal, never a partial merge. */
async function readBotSnapshot(desk: McpReadDesk): Promise<{ ok: true; state: Record<string, unknown> } | { ok: false; message: string }> {
  try {
    const state = jsonObject(await desk.bot());
    return state ? { ok: true, state } : { ok: false, message: "The bot's saved settings could not be read." };
  } catch {
    return { ok: false, message: "The bot's saved settings could not be read." };
  }
}

/** The object rows under one bot snapshot key. A row that is not an object is not a row. */
function botSnapshotRows(state: Record<string, unknown>, key: "commands" | "timers" | "hooks"): Record<string, unknown>[] {
  const rows = state[key];
  return Array.isArray(rows)
    ? rows.flatMap((item) => {
        const row = jsonObject(item);
        return row ? [row] : [];
      })
    : [];
}

/** A saved command by the name the read surface keys it by. The loader lower-cases names. */
function savedCommand(commands: readonly Record<string, unknown>[], name: string): Record<string, unknown> | undefined {
  return commands.find((row) => row.name === name);
}

/** A saved timer by name, ignoring case: the bot's own save entry matches timers the same way. */
function savedTimer(timers: readonly Record<string, unknown>[], name: string): Record<string, unknown> | undefined {
  const wanted = name.toLowerCase();
  return timers.find((row) => typeof row.name === "string" && row.name.trim().toLowerCase() === wanted);
}

/** The id the bot's normalizer derives from a timer label (`slugId`/`slugToken`): lower case, `[a-z0-9_-]`, 40 characters. */
function timerIdFor(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40);
}

/**
 * The server-side plan for one command_save call: create or edit, and the full
 * row the bot's save entry receives. An edit starts from the saved row and
 * changes only the fields the call provided, so the id, count, and anything
 * unprovided survive. A create builds the row the normalizer would with its
 * own defaults. Past COMMAND_CAP a create is refused plainly, because the bot
 * records no add there.
 */
async function prepareCommandSave(desk: McpReadDesk, call: McpCommandSaveCall): Promise<BotPrepared> {
  const read = await readBotSnapshot(desk);
  if (!read.ok) return read;
  const commands = botSnapshotRows(read.state, "commands");
  const existing = savedCommand(commands, call.name);
  if (existing) {
    const row: Record<string, unknown> = { ...existing };
    if (call.response !== undefined) row.response = call.response;
    if (call.enabled !== undefined) row.enabled = call.enabled;
    if (call.cooldownSec !== undefined) row.cooldownSec = call.cooldownSec;
    if (call.userCooldownSec !== undefined) row.userCooldownSec = call.userCooldownSec;
    if (call.level !== undefined) row.level = call.level;
    if (call.aliases !== undefined) row.aliases = [...call.aliases];
    if (call.keywords !== undefined) row.keywords = [...call.keywords];
    if (call.counter !== undefined) row.counter = call.counter;
    if (call.platforms !== undefined) row.platforms = call.platforms;
    return { ok: true, row, created: false };
  }
  if (call.response === undefined) return { ok: false, message: "A new command needs a reply." };
  if (commands.length >= MCP_BOT_COMMAND_CAP) {
    return { ok: false, message: `You can keep up to ${MCP_BOT_COMMAND_CAP} commands. Delete one before adding another.` };
  }
  // The bot matches a command by id or name, so an id already in use would
  // silently edit that other row. Refuse it as the name collision it is.
  if (commands.some((row) => row.id === call.name)) return { ok: false, message: "A saved command already uses that name." };
  return {
    ok: true,
    created: true,
    row: {
      id: call.name,
      name: call.name,
      response: call.response,
      enabled: call.enabled ?? true,
      cooldownSec: call.cooldownSec ?? 5,
      userCooldownSec: call.userCooldownSec ?? 15,
      level: call.level ?? "everyone",
      aliases: call.aliases ? [...call.aliases] : [],
      keywords: call.keywords ? [...call.keywords] : [],
      count: 0,
      // `counter` is written only when it is on, the same shape the bot's
      // normalizer keeps: a text command omits it, so a fresh command stays a
      // text command unless the call said otherwise.
      ...(call.counter === true ? { counter: true } : {}),
      platforms: call.platforms ?? "twitch",
    },
  };
}

/** The command row a toggle would save: the saved row with only `enabled` replaced. */
async function prepareCommandToggle(desk: McpReadDesk, call: { name: string; enabled: boolean }): Promise<BotPrepared> {
  const read = await readBotSnapshot(desk);
  if (!read.ok) return read;
  const existing = savedCommand(botSnapshotRows(read.state, "commands"), call.name);
  if (!existing) return { ok: false, message: "That command is not saved." };
  return { ok: true, created: false, row: { ...existing, enabled: call.enabled } };
}

/**
 * The server-side plan for one timer_save call. An edit starts from the saved
 * row and changes only the provided fields, so the chat engine's schedule
 * (messageIndex, message, linesSince, lastFiredAt, and the offline counters)
 * survives the save. A create builds the normalizer's defaults. The bot has no
 * timer cap, so there is none to refuse against (see the run report).
 */
async function prepareTimerSave(desk: McpReadDesk, call: McpTimerSaveCall): Promise<BotPrepared> {
  const read = await readBotSnapshot(desk);
  if (!read.ok) return read;
  const timers = botSnapshotRows(read.state, "timers");
  const existing = savedTimer(timers, call.name);
  if (existing) {
    const row: Record<string, unknown> = { ...existing };
    if (call.messages !== undefined) row.messages = [...call.messages];
    if (call.enabled !== undefined) row.enabled = call.enabled;
    if (call.mode !== undefined) row.mode = call.mode;
    if (call.intervalSec !== undefined) row.intervalSec = call.intervalSec;
    if (call.offlineIntervalSec !== undefined) row.offlineIntervalSec = call.offlineIntervalSec;
    if (call.minChatLines !== undefined) row.minChatLines = call.minChatLines;
    if (call.offlineMinChatLines !== undefined) row.offlineMinChatLines = call.offlineMinChatLines;
    if (call.platforms !== undefined) row.platforms = call.platforms;
    return { ok: true, row, created: false };
  }
  if (call.messages === undefined) return { ok: false, message: "A new timer needs at least one message." };
  // The bot derives the id from the name. Two labels can slug to one id
  // ("Back Soon" and "BackSoon"), and a delete works by id, so a second row
  // with that id would make one delete remove both. Refuse it as a collision.
  const derivedId = timerIdFor(call.name);
  if (derivedId && timers.some((row) => row.id === derivedId)) {
    return { ok: false, message: "A saved timer already uses that name." };
  }
  const intervalSec = call.intervalSec ?? 600;
  const minChatLines = call.minChatLines ?? 5;
  return {
    ok: true,
    created: true,
    // The id is left to the bot's normalizer, which derives it from the name.
    row: {
      name: call.name,
      enabled: call.enabled ?? true,
      messages: [...call.messages],
      messageIndex: 0,
      message: call.messages[0] ?? "",
      mode: call.mode ?? "both",
      intervalSec,
      minChatLines,
      linesSince: 0,
      lastFiredAt: 0,
      offlineIntervalSec: call.offlineIntervalSec ?? intervalSec,
      offlineMinChatLines: call.offlineMinChatLines ?? minChatLines,
      offlineLinesSince: 0,
      offlineLastFiredAt: 0,
      platforms: call.platforms ?? "twitch",
    },
  };
}

/** The timer row a toggle would save: the saved row with only `enabled` replaced. */
async function prepareTimerToggle(desk: McpReadDesk, call: { name: string; enabled: boolean }): Promise<BotPrepared> {
  const read = await readBotSnapshot(desk);
  if (!read.ok) return read;
  const existing = savedTimer(botSnapshotRows(read.state, "timers"), call.name);
  if (!existing) return { ok: false, message: "That timer is not saved." };
  return { ok: true, created: false, row: { ...existing, enabled: call.enabled } };
}

/** The server-side plan for one sound_timers_save call: create or edit, and the full input the desk's save entry takes. */
type SoundTimerPrepared =
  | { ok: true; input: SoundTimerInput; created: boolean; name: string }
  | { ok: false; message: string };

/**
 * The server-side plan for one sound timer save. An edit starts from the saved
 * view and changes only the fields the call provided, so the waits and files
 * the call left out survive. A create needs all three waits; the desk's own
 * `soundTimerFromInput` and `timerIssue` sentences are the authority, so this
 * function builds the input and passes their refusal on unchanged. Media ids
 * are resolved against the reuse universe here and again at dispatch.
 */
async function prepareSoundTimerSave(desk: McpReadDesk, call: McpSoundTimerSaveCall): Promise<SoundTimerPrepared> {
  const read = await readSoundTimerRows(desk);
  if (!read.ok) return read;
  const rows = read.rows;
  const universe = await savedMediaPaths(desk, rows);
  if (call.id !== undefined) {
    const saved = rows.find((row) => row.id === call.id);
    if (!saved) return { ok: false, message: "That sound timer is not saved." };
    let filePaths: string[] = soundTimerFilePaths(saved);
    if (call.fileIds !== undefined) {
      const resolved = resolveMediaIds(call.fileIds, universe);
      if (!resolved.ok) return resolved;
      filePaths = resolved.paths;
    }
    const input: SoundTimerInput = {
      id: call.id,
      name: call.name ?? (typeof saved.name === "string" ? saved.name : undefined),
      enabled: call.enabled ?? saved.enabled === true,
      delayMinutes: call.delayMinutes ?? minutesOf(saved.delayMs),
      minMinutes: call.minMinutes ?? minutesOf(saved.minMs),
      maxMinutes: call.maxMinutes ?? minutesOf(saved.maxMs),
      filePaths,
    };
    const parsed = soundTimerFromInput(input, call.id);
    if (!parsed.ok) return parsed;
    return { ok: true, input, created: false, name: parsed.timer.name };
  }
  if (rows.length >= MAX_SOUND_TIMERS) {
    return { ok: false, message: `You can keep up to ${MAX_SOUND_TIMERS} sound timers. Delete one before adding another.` };
  }
  if (call.name === undefined || call.delayMinutes === undefined || call.minMinutes === undefined || call.maxMinutes === undefined) {
    return { ok: false, message: "A new sound timer needs a name and all three waits." };
  }
  let filePaths: string[] = [];
  if (call.fileIds !== undefined) {
    const resolved = resolveMediaIds(call.fileIds, universe);
    if (!resolved.ok) return resolved;
    filePaths = resolved.paths;
  }
  const id = newSoundTimerId();
  if (rows.some((row) => row.id === id)) return { ok: false, message: "A new sound timer could not be given a free id. Try again." };
  const input: SoundTimerInput = {
    id,
    name: call.name,
    enabled: call.enabled === true,
    filePaths,
    delayMinutes: call.delayMinutes,
    minMinutes: call.minMinutes,
    maxMinutes: call.maxMinutes,
  };
  const parsed = soundTimerFromInput(input, id);
  if (!parsed.ok) return parsed;
  return { ok: true, input, created: true, name: parsed.timer.name };
}

/** The server-side plan for one event_alerts_save call: the merged definition and the whole file the desk saves. */
type AlertPrepared =
  | { ok: true; file: AlertsFile; alert: AlertDefinition; name: string; created: false }
  | { ok: false; message: string };

/**
 * Merge one event alert definition over the saved file, resolve its media ids
 * against the reuse universe, and run the whole file through `normalizeAlerts`,
 * the same validation the app's save path applies. The tool edits an existing
 * fixed per-kind definition; it never creates or deletes one. The same plan
 * runs before the dialog and again at dispatch.
 */
async function prepareEventAlertsSave(desk: McpReadDesk, call: McpEventAlertsSaveCall): Promise<AlertPrepared> {
  const read = await readAlertScreen(desk);
  if (!read.ok) return read;
  const file = read.file;
  const index = file.alerts.findIndex((alert) => alert.id === call.id);
  if (index < 0) return { ok: false, message: "That alert is not saved." };
  const saved = file.alerts[index] as AlertDefinition;
  const universe = await savedMediaPaths(desk, undefined, file);
  const merged: AlertDefinition = { ...saved };
  if (call.enabled !== undefined) merged.enabled = call.enabled;
  if (call.template !== undefined) merged.template = call.template;
  if (call.durationMs !== undefined) merged.durationMs = call.durationMs;
  if (call.volume !== undefined) merged.volume = call.volume;
  if (call.fade !== undefined) merged.fade = call.fade;
  if (call.minAmount !== undefined) merged.minAmount = call.minAmount;
  if (call.speak !== undefined) merged.speak = call.speak;
  if (call.speakTemplate !== undefined) merged.speakTemplate = call.speakTemplate;
  if (call.chat !== undefined) merged.chat = call.chat;
  if (call.chatTemplate !== undefined) merged.chatTemplate = call.chatTemplate;
  if (call.platforms !== undefined) merged.platforms = { ...saved.platforms, ...call.platforms };
  if (call.giftWindowSec !== undefined) merged.giftWindowSec = call.giftWindowSec;
  if (call.raidDelaySec !== undefined) merged.raidDelaySec = call.raidDelaySec;
  if (call.visualId !== undefined) {
    if (call.visualId === null) {
      merged.visualPath = "";
    } else {
      const resolved = resolveMediaIds([call.visualId], universe);
      if (!resolved.ok) return resolved;
      merged.visualPath = resolved.paths[0] ?? "";
    }
  }
  if (call.soundId !== undefined) {
    if (call.soundId === null) {
      merged.soundPath = "";
    } else {
      const resolved = resolveMediaIds([call.soundId], universe);
      if (!resolved.ok) return resolved;
      merged.soundPath = resolved.paths[0] ?? "";
    }
  }
  const alerts = file.alerts.slice();
  alerts[index] = merged;
  const next = normalizeAlerts({ ...file, alerts });
  const alert = next.alerts.find((item) => item.id === call.id) ?? merged;
  return { ok: true, file: next, alert, name: ALERT_KIND_LABELS[alert.kind] ?? "that event", created: false };
}

/**
 * The state-dependent check for the sound and alert tools before the dialog:
 * the timer or alert exists when it must, a create has room, and every media
 * id resolves against the saved files. The same checks run again at dispatch.
 */
async function soundAlertPreflight(desk: McpReadDesk, call: McpCall): Promise<SoundTimerPrepared | AlertPrepared | null> {
  switch (call.tool) {
    case "sound_timers_save":
      return prepareSoundTimerSave(desk, call);
    case "sound_timers_delete": {
      const read = await readSoundTimerRows(desk);
      if (!read.ok) return read;
      return read.rows.some((row) => row.id === call.id) ? null : { ok: false, message: "That sound timer is not saved." };
    }
    case "event_alerts_save":
      return prepareEventAlertsSave(desk, call);
    case "event_alerts_test": {
      const read = await readAlertScreen(desk);
      if (!read.ok) return read;
      return read.file.alerts.some((alert) => alert.id === call.id) ? null : { ok: false, message: "That alert is not saved." };
    }
    default:
      return null;
  }
}


async function prepareHook(desk: McpReadDesk, id: string): Promise<BotPrepared> {
  const read = await readBotSnapshot(desk);
  if (!read.ok) return read;
  const existing = botSnapshotRows(read.state, "hooks").find((row) => row.id === id);
  if (!existing) return { ok: false, message: "That hook is not saved." };
  return { ok: true, created: false, row: existing };
}

/** The saved hook a hook_save call names by id or by the name the bot matches, or undefined for a create. */
function savedHook(hooks: readonly Record<string, unknown>[], call: McpHookSaveCall): Record<string, unknown> | undefined {
  const wanted = (call.name ?? "").trim().toLowerCase();
  return hooks.find((row) => {
    if (call.id !== undefined && row.id === call.id) return true;
    return wanted !== "" && typeof row.name === "string" && row.name.trim().toLowerCase() === wanted;
  });
}

/**
 * The server-side plan for one hook_save call: create or edit, and the full row
 * the bot's save entry receives. An edit starts from the saved hook and changes
 * only the fields the call provided, so its secret, keywords, and every other
 * unprovided field survive. A create builds the app's own defaults; the bot's
 * normalizer re-checks the name, command, and address, and it alone owns the
 * final validation (there is no second hook validator here).
 */
async function prepareHookSave(desk: McpReadDesk, call: McpHookSaveCall, allowNewWebhooks = false): Promise<BotPrepared> {
  const read = await readBotSnapshot(desk);
  if (!read.ok) return read;
  const hooks = botSnapshotRows(read.state, "hooks");
  const existing = savedHook(hooks, call);
  let prepared: BotPrepared;
  if (existing) {
    const row: Record<string, unknown> = { ...existing };
    if (call.name !== undefined) row.name = call.name;
    if (call.trigger !== undefined) row.trigger = call.trigger;
    if (call.url !== undefined) row.url = call.url;
    if (call.enabled !== undefined) row.enabled = call.enabled;
    if (call.keywords !== undefined) row.keywords = [...call.keywords];
    if (call.timeoutMs !== undefined) row.timeoutMs = call.timeoutMs;
    if (call.cooldownSec !== undefined) row.cooldownSec = call.cooldownSec;
    if (call.userCooldownSec !== undefined) row.userCooldownSec = call.userCooldownSec;
    if (call.level !== undefined) row.level = call.level;
    if (call.reply !== undefined) row.reply = call.reply;
    if (call.allowBroadcaster !== undefined) row.allowBroadcaster = call.allowBroadcaster;
    if (call.platforms !== undefined) row.platforms = call.platforms;
    prepared = { ok: true, row, created: false };
  } else {
    if (!call.name) return { ok: false, message: "A new hook needs a name." };
    if (!call.url) return { ok: false, message: "A new hook needs an address." };
    const trigger = call.trigger ?? commandName(call.name);
    if (!trigger) return { ok: false, message: "A new hook needs a command such as !ask." };
    prepared = {
      ok: true,
      created: true,
      row: {
        ...(call.id === undefined ? {} : { id: call.id }),
        name: call.name,
        trigger,
        url: call.url,
        enabled: call.enabled ?? false,
        keywords: call.keywords ? [...call.keywords] : [],
        timeoutMs: call.timeoutMs ?? 5000,
        cooldownSec: call.cooldownSec ?? 5,
        userCooldownSec: call.userCooldownSec ?? 15,
        level: call.level ?? "everyone",
        reply: call.reply ?? "none",
        allowBroadcaster: call.allowBroadcaster ?? false,
        platforms: call.platforms ?? "all",
      },
    };
  }
  // D3: the address is judged against the addresses already in use, exactly as
  // an actions_save webhook step is. Checked before the dialog and again at
  // dispatch, so a saved address that vanished while the dialog was open is
  // still refused.
  const reuse = await hookReuseProblem(desk, hooks, prepared.row, allowNewWebhooks);
  return reuse ? { ok: false, message: reuse } : prepared;
}

/**
 * The D3 reuse gate for one hook_save. The address is fine when it is already
 * in use: named by a saved rule's webhook step or by a saved hook, the same
 * `savedWebhookUrls` set the actions gate reads, plus the hook rows this call
 * started from. An edit that keeps the hook's own address, or names none,
 * passes. Without the token's new-webhook allowance a genuinely new address
 * refuses, with the same Settings remedy the actions gate names. The message
 * never echoes the refused address.
 */
async function hookReuseProblem(
  desk: McpReadDesk,
  hooks: readonly Record<string, unknown>[],
  row: Record<string, unknown>,
  allowNewWebhooks: boolean,
): Promise<string | null> {
  if (allowNewWebhooks) return null;
  const url = typeof row.url === "string" ? row.url.trim() : "";
  if (!url) return null;
  // A failed actions read leaves the set narrower, never wider: the same
  // direction savedWebhookUrls takes for a failed bot read.
  const actions = await readActionRules(desk);
  const urls = await savedWebhookUrls(desk, actions.ok ? actions.rules : []);
  for (const hook of hooks) {
    const saved = typeof hook.url === "string" ? hook.url.trim() : "";
    if (saved) urls.add(saved);
  }
  if (urls.has(url)) return null;
  return "A hook can only reuse a web address that is already saved. Add that address to a saved rule or hook, or turn on new webhook addresses for this token in Settings. This assistant cannot introduce new web addresses.";
}

/** One thumbnail style save: the settings key it writes and the validated profile (null clears it). */
type ThumbnailStylePrepared =
  | { ok: true; key: "reelThumbnailStyle" | "vodThumbnailStyle"; profile: ThumbnailStyleProfile | null }
  | { ok: false; message: string };

/**
 * Merge one thumbnail style patch over the saved profile and run the app's own
 * sanitizer, the same one every settings write path uses. The planner already
 * refused every path-bearing field, so a saved path can only survive from the
 * base profile, never arrive from the caller's patch.
 */
async function prepareThumbnailStyleSave(desk: McpReadDesk, call: McpThumbnailStyleSaveCall): Promise<ThumbnailStylePrepared> {
  const settings = jsonObject(await must(desk.settings, "The saved settings are not available.")()) ?? {};
  const key = call.target === "reel" ? "reelThumbnailStyle" : "vodThumbnailStyle";
  if (call.profile === null) return { ok: true, key, profile: null };
  const current = jsonObject(settings[key]) as ThumbnailStyleProfile | null;
  const profile = sanitizeThumbnailStyleProfile(call.profile, current ?? defaultThumbnailStyleProfile());
  return { ok: true, key, profile };
}

/**
 * The embedded lifecycle tools do not apply to a server-connected bot: those
 * three calls would start or stop a local bot the person is not using, while
 * the linked server keeps running. A failed link read leaves the call to the
 * desk's own entry, which is never made when the mode is known to be server.
 */
async function botLifecycleRefusal(desk: McpReadDesk, call: McpCall): Promise<string | null> {
  if (call.tool !== "bot_start" && call.tool !== "bot_stop" && call.tool !== "bot_restart") return null;
  try {
    const link = await desk.botLink?.();
    return jsonObject(link)?.mode === "server"
      ? "The embedded bot controls do not apply to a server-connected bot. Switch the bot link to embedded in the app first."
      : null;
  } catch {
    return null;
  }
}

/** The state-dependent check for one bot config call, or null for a tool this batch does not touch. */
async function prepareBotCall(desk: McpReadDesk, call: McpCall, allowNewWebhooks = false): Promise<BotPrepared | null> {
  switch (call.tool) {
    case "command_save":
      return prepareCommandSave(desk, call);
    case "command_set_enabled":
      return prepareCommandToggle(desk, call);
    case "timer_save":
      return prepareTimerSave(desk, call);
    case "timer_set_enabled":
      return prepareTimerToggle(desk, call);
    case "hook_save":
      return prepareHookSave(desk, call, allowNewWebhooks);
    case "hook_test":
    case "hook_delete":
      return prepareHook(desk, call.id);
    default:
      return null;
  }
}

/**
 * What the call left behind once it ran. undefined when the call threw
 * (the desk did not say what happened) or for a fire-and-forget tool.
 */
async function resultingState(desk: McpReadDesk, call: McpCall, value: unknown): Promise<McpAuditAfter | null | undefined> {
  switch (call.tool) {
    case "bot_command_invoke":
      return botInvokeAudit(value);
    case "redeem_create":
      // The create seam answers with the row the snapshot added, not the snapshot.
      return redactRedeems([value])[0] ?? null;
    case "redeem_update":
    case "redeem_set_enabled":
      return redeemRowIn(value, call.id);
    case "redeem_delete":
    case "command_delete":
    case "timer_delete":
    case "moderate_delete":
      return null;
    case "unban_request_resolve":
      return null;
    case "moderate_timeout":
      return { seconds: call.seconds };
    case "moderate_ban":
      return { banned: true };
    case "moderate_unban":
      return { banned: false };
    case "shield_set":
      return redactShield(value);
    case "stream_update":
      return { results: streamResults(value) };
    case "layout_show":
      return { showingId: showingLayoutId(value) || call.layoutId };
    case "polls_graph_style":
      return { graphStyle: redactPolls(value).graphStyle };
    case "actions_save": {
      const id = call.id ?? slug(call.name ?? "");
      return redactActions(value).find((row) => row.id === id) ?? null;
    }
    case "actions_delete":
      return null;
    case "actions_set_enabled":
      return { enabled: call.enabled };
    case "actions_panic":
      return { enabled: false };
    case "command_save":
    case "command_set_enabled":
      return botSavedRow(value, "commands", call.name, redactBotCommand);
    case "timer_save":
    case "timer_set_enabled":
      return botSavedRow(value, "timers", call.name, redactBotTimer);
    case "hook_save":
      return botSavedHook(value, call);
    case "hook_delete":
      return null;
    case "sound_timers_save": {
      const saved = jsonObject(value);
      const snapshot = jsonObject(saved?.snapshot ?? value);
      const id = typeof saved?.id === "string" ? saved.id : call.id;
      const rows = Array.isArray(snapshot?.timers) ? soundTimerRows(snapshot.timers) : [];
      return id ? redactSoundTimers(rows).find((row) => row.id === id) ?? null : null;
    }
    case "sound_timers_delete":
      return null;
    case "event_alerts_save":
      return redactEventAlerts(alertRows(value)).find((row) => row.id === call.id) ?? null;
    case "volumes_set": {
      const row = jsonObject(value);
      const alert = row?.alertVolume;
      const shoutout = row?.shoutoutVolume;
      return typeof alert === "number" && typeof shoutout === "number" ? { alertVolume: alert, shoutoutVolume: shoutout } : null;
    }
    case "layouts_scene_map_set":
      return redactSceneMap(value);
    case "layouts_create":
    case "layouts_duplicate":
    case "layouts_rename": {
      const row = jsonObject(value);
      const id = typeof row?.id === "string" ? row.id : "";
      const name = typeof row?.name === "string" ? row.name : "";
      return id && name ? { id, name } : null;
    }
    case "layouts_delete":
      return null;
    case "speech_settings_set":
      // The desk answers with the panel, so the audit's after row is the same
      // one speech_settings_read shows.
      return redactSpeechSettings(value);
    case "ask_profiles_save": {
      const id = call.id ?? commandName(call.command ?? "");
      return redactAskProfiles(value).find((row) => row.id === id) ?? null;
    }
    case "ask_profiles_delete":
      return null;
    case "ask_memory_clear":
      // The memory's content is never an audit value, so the call records no
      // before and no after: only that it ran, and for which profile.
      return undefined;
    case "settings_set": {
      const row = redactSettings(value);
      return { slice: call.slice, value: settingsSliceValue(row, call.slice) };
    }
    case "blocked_terms_set":
      return redactBlockedTerms(value);
    case "highlights_preferences_save": {
      // The app's settings save answers with the saved Settings row; fall back
      // to the desk's own read if a desk returns a narrower shape.
      const saved = jsonObject(jsonObject(value)?.highlights) ?? jsonObject(await must(desk.highlightsSettings, "Highlights is still starting.")()) ?? {};
      return redactHighlightsPreferences(saved);
    }
    case "highlights_settings_save": {
      const saved = jsonObject(jsonObject(value)?.highlights) ?? jsonObject(await must(desk.highlightsSettings, "Highlights is still starting.")()) ?? {};
      return redactHighlightsSettingsSlice(saved);
    }
    case "thumbnail_style_save": {
      const key = call.target === "reel" ? "reelThumbnailStyle" : "vodThumbnailStyle";
      const row = jsonObject(value);
      return redactThumbnailStyleProfile(row && Object.prototype.hasOwnProperty.call(row, key) ? row[key] : call.profile);
    }
    case "highlights_run_start":
    case "highlights_run_cancel":
    case "highlights_run_retry":
    case "highlights_compilation_start":
      return highlightsRunAudit(redactHighlightsRun(value));
    case "highlights_run_discard":
      return null;
    case "highlights_pool_save":
    case "highlights_pool_remove": {
      const prepared = await readHighlightsPool(desk);
      return prepared.ok ? highlightsPoolAudit(prepared.pool) : null;
    }
    case "highlights_review_start":
    case "highlights_review_render":
    case "highlights_review_approve":
    case "highlights_review_reject":
    case "highlights_thumbnail_generate":
    case "highlights_thumbnail_choose":
      return highlightsReviewAudit(redactHighlightsReview(value));
    case "highlights_export": {
      // The export leaves the review state alone; the after row adds the
      // bundle's plain folder name, and nothing else from the service result
      // (the full destination path stays in the desk).
      const prepared = await readHighlightReview(desk, call.runId);
      return prepared.ok ? highlightsExportAudit(prepared.review, jsonObject(value)?.bundleName) : null;
    }
    case "highlights_publish": {
      // The publish moves the review to `published`. The service answers with
      // the review view it wrote, so the after row is that view and the before
      // row above is the state it left.
      return highlightsReviewAudit(jsonObject(value)?.review);
    }
    case "highlights_selection_save":
      return { runId: call.runId, pickIds: call.candidateIds };
    case "highlights_propose_selection": {
      // The model call wrote a new selection; the audit names the candidate ids
      // the saved order now holds, resolved against the same shortlist.
      const selection = jsonObject(jsonObject(value)?.selection) ?? {};
      const picks: HighlightPick[] = [];
      for (const item of Array.isArray(selection.picks) ? selection.picks : []) {
        const pick = jsonObject(item);
        const startSec = typeof pick?.startSec === "number" ? pick.startSec : NaN;
        const endSec = typeof pick?.endSec === "number" ? pick.endSec : NaN;
        const sourceKey = typeof pick?.sourceKey === "string" && pick.sourceKey ? pick.sourceKey : undefined;
        if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec) {
          picks.push({ startSec, endSec, ...(sourceKey ? { sourceKey } : {}) });
        }
      }
      const table = await readHighlightCandidates(desk, call.runId);
      return table.ok ? { runId: call.runId, pickIds: pickIdsFor(picks, table.rows) } : undefined;
    }
    case "highlights_titles_draft":
      // The titling half the draft landed, read through the proposal read's
      // own redaction. With the agent as the step's brain the call parks and
      // writes nothing, so the after row is the half that was already there.
      return await highlightsProposalAudit(desk, call.runId, "titling");
    case "highlights_proposal_submit":
    case "highlights_proposal_revise":
      return await highlightsProposalAudit(desk, call.runId, call.step);
    default:
      return undefined;
  }
}

/** The layout a create or duplicate added, found by comparing the screen's rows with the rows read before the call. */
function addedLayout(value: unknown, before: ReadonlySet<string>): { ok: true; id?: string; name?: string } {
  const row = redactLayoutNames(value).find((item) => !before.has(item.id));
  return row ? { ok: true, id: row.id, name: row.name } : { ok: true };
}

/**
 * The row a bot save left behind, found by name the way the read surface keys
 * it, or null when the snapshot the desk returned does not carry it.
 */
function botSavedRow(
  value: unknown,
  key: "commands" | "timers",
  name: string,
  show: (row: unknown) => McpBotCommandRow | McpBotTimerRow | null,
): McpBotCommandRow | McpBotTimerRow | null {
  const rows = jsonObject(value)?.[key];
  if (!Array.isArray(rows)) return null;
  const wanted = name.toLowerCase();
  const raw = rows.find((item) => {
    const row = jsonObject(item);
    return typeof row?.name === "string" && row.name.toLowerCase() === wanted;
  });
  return raw === undefined ? null : show(raw);
}

/** The saved hook a hook_save left behind, found by id or by the name the bot matches, or null when the snapshot does not carry it. */
function botSavedHook(value: unknown, call: McpHookSaveCall): McpBotHookRow | null {
  const rows = jsonObject(value)?.hooks;
  if (!Array.isArray(rows)) return null;
  const wanted = (call.name ?? "").trim().toLowerCase();
  const raw = rows.find((item) => {
    const row = jsonObject(item);
    if (!row) return false;
    if (call.id !== undefined && row.id === call.id) return true;
    return wanted !== "" && typeof row.name === "string" && row.name.trim().toLowerCase() === wanted;
  });
  return raw === undefined ? null : redactBotHook(raw);
}

/**
 * The account the bot posts as on one platform, read from the bot snapshot
 * the desk already fetches. A platform's own card says which account is
 * posting and whether that is the channel's account; Kick has only the
 * channel's. null when the desk could not say.
 */
function postingAccount(snapshot: unknown, platform: string): { login: string; channel: boolean } | null {
  const sections = jsonObject(snapshot)?.platforms;
  if (!Array.isArray(sections)) return null;
  const section = sections.map(jsonObject).find((row) => row?.id === platform);
  if (!section) return null;
  const login = typeof section.account === "string" ? scrubPublicText(section.account, 80) : "";
  if (!login) return null;
  return { login, channel: platform === "kick" || section.accountMode === "channel" };
}

/**
 * The bot's answer, checked before it is read. A desk that answers with
 * something else is reported as a bot that did not say, never as an outcome.
 */
function botInvokeAnswer(value: unknown): BotInvokeResult {
  if (!isBotInvokeResult(value)) throw new Error("The bot did not say what became of the command.");
  return value;
}

/** The plain sentence for a bot that could not take the line at all. No command was tried, so there is no outcome. */
function botInvokeRefusalMessage(reason: BotInvokeRefusal): string {
  switch (reason) {
    case "bot-stopped":
      return "The bot is stopped.";
    case "platform-off":
      return "That platform is turned off.";
    case "no-account":
      return "The bot has no account to post as on that platform.";
    default:
      return "The bot cannot post in chat on that platform right now.";
  }
}

/** The outcome as the audit keeps it: the engine's classification and its details. The reply text stays out of the audit. */
function botInvokeAudit(value: unknown): McpBotInvokeAudit | null {
  const result = botInvokeAnswer(value);
  if (!result.ok) return null;
  const outcome = result.outcome;
  const row: McpBotInvokeAudit = { outcome: outcome.outcome, platform: scrubPublicText(outcome.platform, 40), command: scrubPublicText(outcome.command, 80) };
  if (outcome.kind) row.kind = outcome.kind;
  if (outcome.remainingSec !== undefined) row.remainingSec = Math.max(0, Math.floor(outcome.remainingSec));
  if (outcome.cooldown) row.cooldown = outcome.cooldown;
  if (outcome.needs) row.needs = outcome.needs;
  if (outcome.reason) row.reason = outcome.reason;
  if (outcome.filter) row.filter = outcome.filter;
  return row;
}

/** The outcome as the caller sees it. Each line the bot posted is scrubbed and capped like any other public text. */
function botInvokePublic(outcome: BotInvokeOutcome): Record<string, unknown> {
  const row: Record<string, unknown> = { outcome: outcome.outcome, platform: scrubPublicText(outcome.platform, 40), command: scrubPublicText(outcome.command, 80) };
  if (outcome.kind) row.kind = outcome.kind;
  if (outcome.sent) row.sent = outcome.sent.map((line) => scrubPublicText(line, 450)).slice(0, 20);
  if (outcome.remainingSec !== undefined) row.remainingSec = Math.max(0, Math.floor(outcome.remainingSec));
  if (outcome.cooldown) row.cooldown = outcome.cooldown;
  if (outcome.needs) row.needs = outcome.needs;
  if (outcome.reason) row.reason = outcome.reason;
  if (outcome.filter) row.filter = outcome.filter;
  return row;
}

async function dispatch(
  desk: McpReadDesk,
  call: McpCall,
  prepared?: BotPrepared,
  allowNewWebhooks = false,
  statePrepared?: SoundTimerPrepared | AlertPrepared,
  askPrepared?: AskProfilePrepared | null,
  boundPollId: string | null = null,
  duplicateVodDisclosed = false,
  auditExport?: () => { name: string; text: string } | null,
): Promise<unknown> {
  // The highlights state machine, checked again immediately before dispatch:
  // a run may have changed state while the dialog was open, and the final
  // render must still find the review approved.
  const highlightsRefusal = await highlightsPreflight(desk, call);
  if (highlightsRefusal) throw new Error(highlightsRefusal);
  const botLifecycle = await botLifecycleRefusal(desk, call);
  if (botLifecycle) throw new Error(botLifecycle);
  switch (call.tool) {
    case "sound_timer_test":
      return must(desk.soundTimerTest, "Sound timers are still starting.")(call.id);
    case "tts_skip":
      return must(desk.ttsSkip, "Speech is still starting.")();
    case "tts_pause":
      return must(desk.ttsPause, "Speech is still starting.")();
    case "tts_resume":
      return must(desk.ttsResume, "Speech is still starting.")();
    case "tts_speak":
      return must(desk.ttsSpeak, "Speech is still starting.")(call.text, call.name);
    case "alert_skip":
      return must(desk.alertSkip, "Alerts are still starting.")();
    case "alert_clear":
      return must(desk.alertClear, "Alerts are still starting.")();
    case "highlights_marker": {
      const value = await must(desk.highlightsMarker, NOT_RECORDING)();
      // The desk reports the state instead of throwing, so the not-recording
      // outcome reaches the handler's ordinary failure path: an error result
      // and an error audit record, exactly like a failed local call.
      if (jsonObject(value)?.recording !== true) throw new Error(NOT_RECORDING);
      return value;
    }
    case "chat_send":
      return must(desk.chatSend, "The bot is not running.")(call.text, call.platforms);
    case "chat_send_self":
      return must(desk.chatSendSelf, "Chat is still starting.")(call.text, call.platforms);
    case "chat_pin":
      return must(desk.chatPin, "Twitch pinning is not available.")(call.messageId, call.durationSeconds);
    case "chat_unpin":
      return must(desk.chatUnpin, "Twitch pinning is not available.")(call.messageId);
    case "layout_show":
      return must(desk.layoutShow, "That layout is not saved.")(call.layoutId);
    case "redeem_test":
      return must(desk.redeemTest, "Channel points are still starting.")(call.rewardId);
    case "action_trigger":
      return must(desk.actionTrigger, "That action is not saved.")(call.ruleId);
    case "moderate_delete":
      return must(desk.moderate, "That message is no longer in the chat.")({ action: "delete", messageId: call.messageId });
    case "moderate_ban":
      return must(desk.moderate, "That message is no longer in the chat.")({ action: "ban", messageId: call.messageId });
    case "moderate_unban":
      return must(desk.moderate, "That message is no longer in the chat.")({ action: "unban", messageId: call.messageId });
    case "moderate_timeout":
      return must(desk.moderate, "That message is no longer in the chat.")({ action: "timeout", messageId: call.messageId, seconds: call.seconds });
    case "unban_request_resolve": {
      // Re-check the queue at dispatch: the decision may have landed from the
      // window, or the request may have been withdrawn, while the dialog was open.
      const refusal = await unbanPreflight(desk, call);
      if (refusal) throw new Error(refusal);
      return must(desk.resolveUnbanRequest, "The unban queue is not available.")(call.requestId, call.decision, call.resolutionText);
    }
    case "shield_set":
      return must(desk.shieldSet, "Shield Mode is not available.")(call.active);
    case "stream_update":
      return must(desk.streamUpdate, "Could not update the stream.")(call.request);
    case "redeem_delete":
      return must(desk.redeemDelete, "That redeem is not in the app.")(call.rewardId);
    case "redeem_create": {
      // Re-check the snapshot at dispatch: the login may have lost its manage
      // scope while the dialog was open.
      const refusal = await redeemPreflight(desk, call);
      if (refusal) throw new Error(refusal);
      const extras: RedeemCreateFields = {};
      if (call.prompt !== undefined) extras.prompt = call.prompt;
      if (call.cooldownSec !== undefined) extras.cooldownSec = call.cooldownSec;
      return must(desk.redeemCreate, "Channel points are still starting.")(call.title, call.cost, extras);
    }
    case "redeem_update": {
      const refusal = await redeemPreflight(desk, call);
      if (refusal) throw new Error(refusal);
      // Twitch ignores an empty prompt on update. Refuse it at the last
      // checkpoint too, so a saved-prompt race can never turn into a no-op
      // reported as a successful clear.
      if (call.prompt !== undefined && !call.prompt.trim()) throw new Error(REDEEM_PROMPT_CLEAR_REFUSAL);
      const patch: RedeemWriteFields = {};
      if (call.title !== undefined) patch.title = call.title;
      if (call.cost !== undefined) patch.cost = call.cost;
      if (call.enabled !== undefined) patch.enabled = call.enabled;
      if (call.prompt !== undefined) patch.prompt = call.prompt;
      if (call.cooldownSec !== undefined) patch.cooldownSec = call.cooldownSec;
      return must(desk.redeemUpdate, "Channel points are still starting.")(call.id, patch);
    }
    case "redeem_set_enabled": {
      const refusal = await redeemPreflight(desk, call);
      if (refusal) throw new Error(refusal);
      return must(desk.redeemUpdate, "Channel points are still starting.")(call.id, { enabled: call.enabled });
    }
    case "command_delete":
      return must(desk.commandDelete, "That command is not saved.")(call.id);
    case "timer_delete":
      return must(desk.timerDelete, "That timer is not saved.")(call.id);
    case "actions_save": {
      // Re-read the saved state at dispatch: the sets the reuse gate checks
      // against may have changed while the dialog was open, and the token's
      // new-webhook allowance may have been turned off.
      const prepared = await prepareActionSave(desk, call, allowNewWebhooks);
      if (!prepared.ok) throw new Error(prepared.message);
      return must(desk.actionsSave, "The saved actions cannot be changed.")(prepared.rules);
    }
    case "actions_delete": {
      const read = await readActionRules(desk);
      if (!read.ok) throw new Error(read.message);
      if (!read.rules.some((rule) => rule.id === call.id)) throw new Error("That action is not saved.");
      return must(desk.actionsSave, "The saved actions cannot be changed.")(read.rules.filter((rule) => rule.id !== call.id));
    }
    case "actions_set_enabled":
      return must(desk.actionsSetEnabled, "Actions are still starting.")(call.enabled);
    case "actions_panic":
      return must(desk.actionsPanic, "Actions are still starting.")();
    case "bot_start":
      return must(desk.startEmbeddedBot, "The embedded bot is not available.")();
    case "bot_stop":
      return must(desk.stopEmbeddedBot, "The embedded bot is not available.")();
    case "bot_restart":
      // Stop then start, in that order, through the same runtime entries the
      // account desk uses. The start returns the state after both calls.
      await must(desk.stopEmbeddedBot, "The embedded bot is not available.")();
      return must(desk.startEmbeddedBot, "The embedded bot is not available.")();
    case "audit_export": {
      // The same store audit_recent reads, through the request's own audit
      // object. No desk method is involved, and nothing is written: the
      // service already returns the exact name and text its export button uses.
      const exported = auditExport?.();
      if (!exported) throw new Error("The audit log is not available.");
      return exported;
    }
    case "command_save": {
      const fresh = await prepareCommandSave(desk, call);
      if (!fresh.ok) throw new Error(fresh.message);
      // A call approved as an edit must not turn into a create, or the other
      // way, because the saved list changed while the dialog was open.
      if (prepared && prepared.ok && prepared.created !== fresh.created) {
        throw new Error(fresh.created ? "That command is not saved." : "That command is already saved.");
      }
      return must(desk.saveCommand, "The bot is not running.")(fresh.row);
    }
    case "command_set_enabled": {
      const fresh = await prepareCommandToggle(desk, call);
      if (!fresh.ok) throw new Error(fresh.message);
      return must(desk.saveCommand, "The bot is not running.")(fresh.row);
    }
    case "timer_save": {
      const fresh = await prepareTimerSave(desk, call);
      if (!fresh.ok) throw new Error(fresh.message);
      if (prepared && prepared.ok && prepared.created !== fresh.created) {
        throw new Error(fresh.created ? "That timer is not saved." : "That timer is already saved.");
      }
      return must(desk.saveTimer, "The bot is not running.")(fresh.row);
    }
    case "timer_set_enabled": {
      const fresh = await prepareTimerToggle(desk, call);
      if (!fresh.ok) throw new Error(fresh.message);
      return must(desk.saveTimer, "The bot is not running.")(fresh.row);
    }
    case "hook_save": {
      // Re-read the saved state at dispatch: the addresses the D3 reuse gate
      // checks against may have changed while the dialog was open, and the
      // token's new-webhook allowance may have been turned off.
      const fresh = await prepareHookSave(desk, call, allowNewWebhooks);
      if (!fresh.ok) throw new Error(fresh.message);
      // A call approved as an edit must not become a create, or the other way,
      // because the saved hook list changed while the dialog was open.
      if (prepared && prepared.ok && prepared.created !== fresh.created) {
        throw new Error(fresh.created ? "That hook is not saved." : "That hook is already saved.");
      }
      return must(desk.saveHook, "The bot is not running.")(fresh.row);
    }
    case "hook_test": {
      const fresh = await prepareHook(desk, call.id);
      if (!fresh.ok) throw new Error(fresh.message);
      return must(desk.testHook, "The bot is not running.")(call.id);
    }
    case "hook_delete": {
      const fresh = await prepareHook(desk, call.id);
      if (!fresh.ok) throw new Error(fresh.message);
      return must(desk.deleteHook, "The bot is not running.")(call.id);
    }
    case "bot_command_invoke": {
      // The tag the bot logs this attempt under is the authenticated token's
      // own label, read here at dispatch. No call argument can supply it.
      const answer = await must(desk.invokeBotCommand, "The bot is not running.")({
        platform: call.platform,
        command: call.command,
        args: call.args ?? "",
        by: scrubPublicText(requestContext.getStore()?.token.label ?? "", 80),
      });
      const result = botInvokeAnswer(answer);
      if (!result.ok) throw new Error(botInvokeRefusalMessage(result.reason));
      // An engine error is the one outcome reported as an error. Its audit
      // record is the ordinary failure: the error text, and no after.
      if (result.outcome.outcome === "engine-error") {
        throw new Error(`engine-error: ${result.outcome.detail || "The bot could not run the command."}`);
      }
      return result;
    }
    case "sound_timers_save": {
      // Re-read the saved state and the media universe at dispatch: a file may
      // have left a timer or alert while the dialog was open, and a create must
      // not run past the cap the preflight saw.
      const fresh = await prepareSoundTimerSave(desk, call);
      if (!fresh.ok) throw new Error(fresh.message);
      if (statePrepared?.ok && statePrepared.created !== fresh.created) {
        throw new Error(fresh.created ? "That sound timer is not saved." : "That sound timer is already saved.");
      }
      const snapshot = await must(desk.saveSoundTimer, "Sound timers are still starting.")(fresh.input);
      return { snapshot, id: fresh.input.id ?? call.id ?? "" };
    }
    case "sound_timers_delete": {
      const read = await readSoundTimerRows(desk);
      if (!read.ok) throw new Error(read.message);
      if (!read.rows.some((row) => row.id === call.id)) throw new Error("That sound timer is not saved.");
      return must(desk.deleteSoundTimer, "Sound timers are still starting.")(call.id);
    }
    case "event_alerts_save": {
      const fresh = await prepareEventAlertsSave(desk, call);
      if (!fresh.ok) throw new Error(fresh.message);
      return must(desk.saveEventAlerts, "Alerts are not ready yet.")(fresh.file);
    }
    case "event_alerts_test": {
      const read = await readAlertScreen(desk);
      if (!read.ok) throw new Error(read.message);
      const alert = read.file.alerts.find((item) => item.id === call.id);
      if (!alert) throw new Error("That alert is not saved.");
      return must(desk.testEventAlert, "Alerts are not ready yet.")(alert);
    }
    case "volumes_set": {
      const before = (await volumePercents(desk)) ?? { alertVolume: percentOf(DEFAULT_ALERT_VOLUME), shoutoutVolume: percentOf(DEFAULT_ALERT_VOLUME) };
      let alertVolume = before.alertVolume;
      let shoutoutVolume = before.shoutoutVolume;
      if (call.alertVolume !== undefined) {
        const saved = await must(desk.saveAlertVolume, "The alert volume could not be saved.")(call.alertVolume / 100);
        const value = jsonObject(saved)?.alertVolume;
        alertVolume = typeof value === "number" ? percentOf(value) : call.alertVolume;
      }
      if (call.shoutoutVolume !== undefined) {
        const saved = await must(desk.saveShoutoutVolume, "The shoutout volume could not be saved.")(call.shoutoutVolume / 100);
        shoutoutVolume = typeof saved === "number" ? percentOf(saved) : call.shoutoutVolume;
      }
      const after = await volumePercents(desk);
      return {
        alertVolume: after?.alertVolume ?? alertVolume,
        shoutoutVolume: after?.shoutoutVolume ?? shoutoutVolume,
      };
    }
    case "shoutout_clips_test": {
      const result = await must(desk.testShoutoutClip, "Shoutouts are not ready yet.")(call.login);
      const row = jsonObject(result);
      const message = scrubPublicText(typeof row?.message === "string" ? row.message : "", 160);
      if (row?.ok !== true) throw new Error(message || "That clip could not be played.");
      return { ok: true, message };
    }
    case "polls_start":
      return must(desk.pollsStart, "The poll could not start.")(call.draft);
    case "polls_end": {
      const refusal = await pollChangedRefusal(desk, boundPollId);
      if (refusal) throw new Error(refusal);
      return must(desk.pollsEnd, "No poll is running.")();
    }
    case "polls_cancel": {
      const refusal = await pollChangedRefusal(desk, boundPollId);
      if (refusal) throw new Error(refusal);
      return must(desk.pollsCancel, "No poll is running.")();
    }
    case "polls_rerun":
      return must(desk.pollsRerun, "That poll is not in the recent list.")(call.id);
    case "polls_announce":
      return must(desk.pollsAnnounce, "Polls are still starting.")(call.on);
    case "polls_graph_show":
      return must(desk.pollsShowGraph, "Polls are still starting.")(call.on);
    case "polls_graph_style":
      return must(desk.pollsGraphStyle, "Polls are still starting.")(call.style);
    case "layouts_scene_map_set": {
      // Re-resolve at dispatch: a layout may have been deleted, or a scene may
      // have left OBS, while the dialog was open.
      const fresh = await prepareSceneMap(desk, call);
      if (!fresh || !fresh.ok) throw new Error(fresh ? fresh.message : "The saved layouts could not be read.");
      return must(desk.saveOverlayScenes, "The scene map could not be saved.")({
        map: fresh.map,
        ...(call.defaultLayoutId === undefined ? {} : { defaultLayoutId: call.defaultLayoutId }),
      });
    }
    case "layouts_create": {
      const fresh = await prepareLayoutCall(desk, call);
      if (!fresh || !fresh.ok) throw new Error(fresh ? fresh.message : "That layout is not saved.");
      const before = new Set(redactLayoutNames(await desk.layouts()).map((row) => row.id));
      const screen = await must(desk.createOverlayLayout, "The saved layouts cannot be changed.")(call.sourceLayoutId, call.name);
      return addedLayout(screen, before);
    }
    case "layouts_duplicate": {
      const fresh = await prepareLayoutCall(desk, call);
      if (!fresh || !fresh.ok) throw new Error(fresh ? fresh.message : "That layout is not saved.");
      const before = new Set(redactLayoutNames(await desk.layouts()).map((row) => row.id));
      const screen = await must(desk.duplicateOverlayLayout, "The saved layouts cannot be changed.")(call.layoutId);
      return addedLayout(screen, before);
    }
    case "layouts_rename": {
      const fresh = await prepareLayoutCall(desk, call);
      if (!fresh || !fresh.ok) throw new Error(fresh ? fresh.message : "That layout is not saved.");
      const screen = await must(desk.renameOverlayLayout, "The saved layouts cannot be changed.")(call.layoutId, call.name);
      const row = redactLayoutNames(screen).find((item) => item.id === call.layoutId);
      return row ? { ok: true, id: row.id, name: row.name } : { ok: true, id: call.layoutId, name: call.name };
    }
    case "layouts_delete": {
      const fresh = await prepareLayoutCall(desk, call);
      if (!fresh || !fresh.ok) throw new Error(fresh ? fresh.message : "That layout is not saved.");
      await must(desk.deleteOverlayLayout, "The saved layouts cannot be changed.")(call.layoutId);
      return { ok: true, id: call.layoutId };
    }
    case "widget_button": {
      const fresh = await prepareWidgetCall(desk, call);
      if (!fresh || !fresh.ok) throw new Error(fresh ? fresh.message : "That widget is not on a layout.");
      must(desk.pressOverlayWidgetButton, "That widget is not on a layout.")(call.widgetId, call.fieldId);
      return { ok: true, id: call.widgetId };
    }
    case "overlay_goal_reset": {
      const fresh = await prepareWidgetCall(desk, call);
      if (!fresh || !fresh.ok) throw new Error(fresh ? fresh.message : "That widget is not on a layout.");
      return must(desk.resetOverlayGoal, "That widget is not on a layout.")(call.widgetId);
    }
    case "overlay_timer_set": {
      const fresh = await prepareWidgetCall(desk, call);
      if (!fresh || !fresh.ok) throw new Error(fresh ? fresh.message : "That widget is not on a layout.");
      must(desk.commandOverlayTimer, "That timer is not on this layout.")(call.widgetId, call.command);
      return { ok: true, id: call.widgetId, command: call.command };
    }
    case "speech_settings_set": {
      // Re-resolve the voice at dispatch: a voice may have left the folder
      // while the dialog was open.
      const fresh = await prepareSpeechSettings(desk, call);
      if (!fresh || !fresh.ok) throw new Error(fresh ? fresh.message : "The speech settings are not available.");
      return must(desk.saveSpeechSettings, "The speech settings are not available.")(fresh.patch);
    }
    case "ask_profiles_save": {
      // Re-read the saved state at dispatch: a profile may have been saved,
      // deleted, or given a web address while the dialog was open, and a call
      // approved as an edit must not turn into a create or the other way.
      const fresh = await prepareAskProfileSave(desk, call);
      if (!fresh || !fresh.ok) throw new Error(fresh ? fresh.message : MCP_ASK_PROFILE_MISSING);
      if (askPrepared?.ok === true && askPrepared.created !== fresh.created) {
        throw new Error(fresh.created ? MCP_ASK_PROFILE_MISSING : "That Ask profile is already saved.");
      }
      return must(desk.saveAskProfile, "Ask is still starting.")(fresh.profile);
    }
    case "ask_profiles_delete": {
      const exists = await askProfileExists(desk, call.id);
      if (!exists.ok) throw new Error(exists.message);
      if (!exists.exists) throw new Error(MCP_ASK_PROFILE_MISSING);
      return must(desk.deleteAskProfile, "Ask is still starting.")(call.id);
    }
    case "ask_memory_clear": {
      const exists = await askProfileExists(desk, call.id);
      if (!exists.ok) throw new Error(exists.message);
      if (!exists.exists) throw new Error(MCP_ASK_PROFILE_MISSING);
      return must(desk.clearAskMemory, "Ask is still starting.")(call.id);
    }
    case "settings_set": {
      if (call.slice === "updateCheck") {
        await must(desk.setUpdateAutoCheck, "The update check setting is not available.")(call.value === true);
      } else {
        // The app's own settings entry applies the patch and its validation.
        await must(desk.saveSettings, "The settings cannot be changed.")({ [call.slice]: call.value });
      }
      return must(desk.settings, "The saved settings are not available.")();
    }
    case "blocked_terms_set": {
      const input: Record<string, unknown> = { words: call.words };
      if (call.bot !== undefined) input.bot = call.bot;
      if (call.speech !== undefined) input.speech = call.speech;
      if (call.ask !== undefined) input.ask = call.ask;
      return must(desk.saveBlockedWords, "The blocked words cannot be changed.")(input);
    }
    case "highlights_settings_save": {
      // The app's own settings save, the same path the UI's highlights patch
      // lands in. Only the two non-path fields are built into the patch.
      const highlights: Record<string, unknown> = {};
      if (call.leadInSkipSec !== undefined) highlights.leadInSkipSec = call.leadInSkipSec;
      if (call.autoPrepare !== undefined) highlights.autoPrepare = call.autoPrepare;
      return must(desk.saveSettings, "The settings cannot be changed.")({ highlights });
    }
    case "highlights_preferences_save":
      // The app's own settings save, the same path the UI's highlights patch
      // lands in. The store's merge caps and stores the text verbatim.
      return must(desk.saveSettings, "The settings cannot be changed.")({ highlights: { aiPreferences: call.aiPreferences } });
    case "ask_test": {
      // Re-check at dispatch: the profile or the named character may have been
      // deleted while the dialog was open.
      const refusal = await askCallPreflight(desk, call);
      if (refusal) throw new Error(refusal);
      return must(desk.testAskText, "Ask is still starting.")(call.id, call.question, call.personaId);
    }
    case "highlights_run_start": {
      if ("sources" in call) {
        const table = await readHighlightSources(desk);
        const list: ({ kind: "file"; path: string } | { kind: "session"; sessionId: string })[] = [];
        for (const ref of call.sources) {
          if (isSessionReference(ref, table)) {
            list.push({ kind: "session", sessionId: ref });
            continue;
          }
          if (!table.ok) throw new Error(table.message);
          const file = table.files.find((item) => item.id === ref);
          if (!file) throw new Error("One of those recordings is not in the recordings folder.");
          list.push({ kind: "file", path: file.path });
        }
        return must(desk.startHighlightCompilation, "Highlights is still starting.")({
          sources: list,
          ...(call.confirmDuplicateVod === true || duplicateVodDisclosed ? { confirmDuplicateVod: true } : {}),
        });
      }
      if ("sessionId" in call) {
        // The session is re-resolved at dispatch the same way it was before
        // the dialog: the binding or the VOD list may have changed while it
        // was open. `startClipSession` re-applies every refusal.
        const refusal = await sessionStartRefusal(desk, call.sessionId);
        if (refusal) throw new Error(refusal);
        return must(desk.startHighlightSession, "Highlights is still starting.")(call.sessionId);
      }
      // Resolve the source id against the listing again: the file may have been
      // removed, or the folder changed, while the dialog was open.
      const table = await readHighlightSources(desk);
      if (!table.ok) throw new Error(table.message);
      const source = table.files.find((file) => file.id === call.sourceId);
      if (!source) throw new Error("That recording is not in the recordings folder.");
      return must(desk.startHighlightRun, "Highlights is still starting.")(source.path);
    }
    case "highlights_compilation_start":
      return must(desk.startHighlightCompilationFromPool, "Highlights is still starting.")(call.entryIds);
    case "highlights_pool_save":
      return must(desk.saveHighlightsPool, "Highlights is still starting.")(call.runId, call.collectionIds);
    case "highlights_pool_remove":
      if ("poolId" in call) {
        await must(desk.removeHighlightPoolEntry, "Highlights is still starting.")(call.poolId);
      } else {
        await must(desk.deleteHighlightPoolCollection, "Highlights is still starting.")(call.collectionId);
      }
      return { ok: true };
    case "highlights_run_cancel":
      return must(desk.cancelHighlightRun, "Highlights is still starting.")(call.runId);
    case "highlights_run_retry":
      return must(desk.retryHighlightRun, "Highlights is still starting.")(call.runId);
    case "highlights_run_discard":
      await must(desk.discardHighlightRun, "Highlights is still starting.")(call.runId);
      return { ok: true, runId: call.runId };
    case "highlights_review_start": {
      const lines: { reelTitleLine?: string; vodTitleLine?: string } = {};
      if (call.reelTitleLine !== undefined) lines.reelTitleLine = call.reelTitleLine;
      if (call.vodTitleLine !== undefined) lines.vodTitleLine = call.vodTitleLine;
      return must(desk.startHighlightsReview, "Highlights is still starting.")(call.runId, lines);
    }
    case "highlights_review_render":
      return must(desk.renderHighlightsReview, "Highlights is still starting.")(call.runId);
    case "highlights_review_approve":
      return must(desk.approveHighlightsReview, "Highlights is still starting.")(call.runId);
    case "highlights_review_reject":
      return must(desk.rejectHighlightsReview, "Highlights is still starting.")(call.runId);
    case "highlights_thumbnail_generate":
      return must(desk.generateHighlightsThumbnails, "Highlights is still starting.")(call.runId, {
        reelTitleLine: call.reelTitleLine,
        vodTitleLine: call.vodTitleLine,
      });
    case "highlights_thumbnail_choose":
      if (call.target === "vod") {
        return must(desk.chooseHighlightsVodThumbnail, "Highlights is still starting.")(call.runId, call.option, call.sourceKey);
      }
      return must(desk.chooseHighlightsThumbnail, "Highlights is still starting.")(call.runId, call.option);
    case "highlights_export":
      return must(desk.exportHighlightRun, "Highlights is still starting.")(call.runId);
    case "highlights_publish":
      // No state check here on purpose: `publishRun` owns every precondition
      // (rendered state, in-flight claim, reel file, connected provider) and
      // its refusals surface as they are.
      return must(desk.publishHighlightRun, "Highlights is still starting.")(call.runId);
    case "thumbnail_style_save": {
      const fresh = await prepareThumbnailStyleSave(desk, call);
      if (!fresh.ok) throw new Error(fresh.message);
      return must(desk.saveSettings, "The settings cannot be changed.")({ [fresh.key]: fresh.profile });
    }
    case "highlights_selection_save": {
      // Resolve the ids again: the shortlist cannot change after it is written,
      // but the check is the same one the preflight ran.
      const table = await readHighlightCandidates(desk, call.runId);
      if (!table.ok) throw new Error(table.message);
      const picks: HighlightPick[] = [];
      for (const id of call.candidateIds) {
        const row = table.rows.find((item) => item.id === id);
        if (!row) throw new Error("One of those picks is not a candidate in this run.");
        // The source key is what makes a compilation pick valid at the desk's
        // save boundary (#753 MS-8). It comes from the candidate, never from
        // the caller, so an id can only resolve inside its own source group.
        const sourceKey = row.candidate.sourceKey;
        picks.push({ startSec: row.candidate.startSec, endSec: row.candidate.endSec, ...(sourceKey ? { sourceKey } : {}) });
      }
      return must(desk.saveHighlightsSelection, "Highlights is still starting.")(call.runId, picks);
    }
    case "highlights_propose_selection":
      return must(desk.proposeHighlightsSelection, "Highlights is still starting.")(call.runId);
    case "highlights_titles_draft":
      return must(desk.draftHighlightsTitles, "Highlights is still starting.")(call.runId);
    case "highlights_proposal_submit":
    case "highlights_proposal_revise": {
      // The author is whoever is calling. The token's label is the one identity
      // the app can honestly give the agent, and the service stamps it on the
      // proposal; nothing the agent sent says who authored the work. The content
      // is the planned call's own, already shaped and bounded by the planner.
      const entry = call.tool === "highlights_proposal_submit" ? desk.submitHighlightsProposal : desk.reviseHighlightsProposal;
      const label = namedAssistant(requestContext.getStore()?.token.label ?? "");
      return must(entry, "Highlights is still starting.")(call.runId, call.step, agentProposalContent(call), label);
    }
    default:
      throw new Error("That tool is not available.");
  }
}

function publicResult(call: McpCall, value: unknown): unknown {
  if (call.tool === "bot_command_invoke") {
    const result = botInvokeAnswer(value);
    return botInvokePublic(result.ok ? result.outcome : { outcome: "engine-error", platform: call.platform, command: call.command });
  }
  if (call.tool === "chat_send") {
    const results = Array.isArray(jsonObject(value)?.results) ? jsonObject(value)?.results as unknown[] : [];
    return {
      results: results.map((item) => {
        const row = jsonObject(item);
        return {
          platform: typeof row?.platform === "string" ? row.platform : "",
          posted: row?.posted === true,
          reason: typeof row?.reason === "string" ? row.reason : "",
        };
      }),
    };
  }
  if (call.tool === "layout_show") return { showingId: showingLayoutId(value) };
  if (call.tool === "chat_send_self") return { ok: true, platforms: call.platforms };
  if (call.tool === "chat_pin") return { ok: true, messageId: call.messageId, durationSeconds: call.durationSeconds };
  if (call.tool === "chat_unpin") return { ok: true, messageId: call.messageId };
  if (call.tool === "unban_request_resolve") return { ok: true, id: call.requestId, decision: call.decision };
  if (call.tool === "stream_update") return { results: streamResults(value) };
  if (call.tool === "highlights_marker") {
    const startedAt = jsonObject(value)?.startedAt;
    return {
      ok: true,
      marked: true,
      sessionStartedAt: typeof startedAt === "number" && Number.isFinite(startedAt) ? new Date(startedAt).toISOString() : null,
    };
  }
  if (call.tool === "action_trigger") {
    return { note: scrubPublicText(typeof value === "string" ? value : "", 160) };
  }
  if (call.tool === "shield_set") {
    const shield = redactShield(value);
    return shield ? { ok: true, ...shield } : { ok: true };
  }
  if (call.tool === "polls_graph_style") {
    return { ok: true, graphStyle: redactPolls(value).graphStyle };
  }
  if (call.tool === "actions_save") {
    return { ok: true, id: call.id ?? slug(call.name ?? ""), created: call.id === undefined };
  }
  if (call.tool === "actions_set_enabled") return { ok: true, enabled: call.enabled };
  if (call.tool === "actions_panic") return { ok: true, enabled: false };
  if (call.tool === "bot_start" || call.tool === "bot_stop" || call.tool === "bot_restart") {
    return { ok: true, bot: redactBot(value) };
  }
  if (call.tool === "audit_export") {
    // Full fidelity on purpose: the export is the app's own stored log, and
    // the tool's whole job is to hand that exact text to the caller.
    const row = jsonObject(value) ?? {};
    return { ok: true, name: typeof row.name === "string" ? row.name : "", text: typeof row.text === "string" ? row.text : "" };
  }
  if (call.tool === "redeem_create") {
    const row = redactRedeems([value])[0];
    return row
      ? {
          ok: true,
          id: row.id,
          title: row.title,
          cost: row.cost,
          prompt: row.prompt,
          cooldownSec: row.cooldownSec,
          note: REDEEM_CREATED_NOTE,
        }
      : { ok: true, note: REDEEM_CREATED_NOTE };
  }
  if (call.tool === "redeem_update") {
    const row = redeemRowIn(value, call.id);
    return row
      ? {
          ok: true,
          id: row.id,
          title: row.title,
          cost: row.cost,
          enabled: row.enabled,
          prompt: row.prompt,
          cooldownSec: row.cooldownSec,
        }
      : { ok: true, id: call.id };
  }
  if (call.tool === "redeem_set_enabled") return { ok: true, id: call.id, enabled: call.enabled };
  if (call.tool === "command_save" || call.tool === "timer_save") return { ok: true, name: call.name };
  if (call.tool === "command_set_enabled" || call.tool === "timer_set_enabled") {
    return { ok: true, name: call.name, enabled: call.enabled };
  }
  if (call.tool === "sound_timers_save") {
    const saved = jsonObject(value);
    const id = typeof saved?.id === "string" ? saved.id : call.id ?? "";
    const snapshot = jsonObject(saved?.snapshot);
    const rows = Array.isArray(snapshot?.timers) ? redactSoundTimers(soundTimerRows(snapshot.timers)) : [];
    const row = rows.find((item) => item.id === id);
    return { ok: true, id, name: row?.name ?? call.name ?? "", created: call.id === undefined };
  }
  if (call.tool === "sound_timers_delete") return { ok: true, id: call.id };
  if (call.tool === "event_alerts_save") return { ok: true, id: call.id, kind: call.id };
  if (call.tool === "event_alerts_test") return { ok: true, id: call.id };
  if (call.tool === "volumes_set") {
    const row = jsonObject(value);
    return { ok: true, alertVolume: wholeNumber(row?.alertVolume), shoutoutVolume: wholeNumber(row?.shoutoutVolume) };
  }
  if (call.tool === "shoutout_clips_test") {
    const row = jsonObject(value);
    return { ok: true, message: scrubPublicText(typeof row?.message === "string" ? row.message : "", 160) };
  }
  if (call.tool === "hook_save") {
    const hook = botSavedHook(value, call);
    return hook ? { ok: true, hook } : { ok: true };
  }
  if (call.tool === "hook_test") {
    const row = jsonObject(value);
    return {
      ok: row?.ok === true,
      status: wholeNumber(row?.status),
      ms: wholeNumber(row?.ms),
      // The reply comes from an outside service, so it gets the same output
      // scrub as every other public text: URLs and paths removed, then capped.
      detail: scrubPublicText(typeof row?.detail === "string" ? row.detail : "", 120),
    };
  }
  if (call.tool === "layouts_scene_map_set") {
    const map = redactSceneMap(value);
    return { ok: true, bindings: map.scenes.length, defaultLayoutId: map.defaultLayoutId };
  }
  if (call.tool === "layouts_create" || call.tool === "layouts_duplicate" || call.tool === "layouts_rename") {
    const row = jsonObject(value);
    return {
      ok: true,
      id: typeof row?.id === "string" ? row.id : "",
      name: typeof row?.name === "string" ? row.name : "",
    };
  }
  if (call.tool === "layouts_delete") return { ok: true, id: call.layoutId };
  if (call.tool === "widget_button") return { ok: true, id: call.widgetId };
  if (call.tool === "overlay_goal_reset") return { ok: true, id: call.widgetId };
  if (call.tool === "overlay_timer_set") return { ok: true, id: call.widgetId, command: call.command };
  if (call.tool === "speech_settings_set") return { ok: true, settings: redactSpeechSettings(value) };
  if (call.tool === "ask_profiles_save") {
    const id = call.id ?? commandName(call.command ?? "");
    const row = redactAskProfiles(value).find((item) => item.id === id);
    return row
      ? { ok: true, id: row.id, created: call.id === undefined, profile: row }
      : { ok: true, id, created: call.id === undefined };
  }
  if (call.tool === "ask_profiles_delete") return { ok: true, id: call.id };
  if (call.tool === "ask_memory_clear") return { ok: true, id: call.id };
  if (call.tool === "ask_test") {
    return {
      ok: true,
      id: call.id,
      text: scrubPublicText(typeof value === "string" ? value : "", ASK_ANSWER_CHARS_MAX),
    };
  }
  if (call.tool === "settings_set") {
    const row = redactSettings(value);
    return {
      ok: true,
      setting: call.slice,
      value: settingsSliceValue(row, call.slice),
      ...(call.slice === "overlayPort"
        ? { note: "The overlay server restarted on the new port. Point the OBS browser source and every overlay page at it before going live." }
        : {}),
    };
  }
  if (call.tool === "blocked_terms_set") {
    const view = redactBlockedTerms(value);
    return {
      ok: true,
      count: view.words.length,
      words: view.words,
      bot: view.bot,
      speech: view.speech,
      ask: view.ask,
    };
  }
  if (call.tool === "highlights_preferences_save") {
    // Content the owner's agent maintains: the saved text crosses back in
    // full, with its length, never redacted like a folder value.
    return { ok: true, aiPreferences: call.aiPreferences, characters: call.aiPreferences.length };
  }
  if (call.tool === "highlights_settings_save") {
    const saved = jsonObject(jsonObject(value)?.highlights);
    const slice = redactHighlightsSettingsSlice(saved);
    return {
      ok: true,
      leadInSkipSec: saved === null ? call.leadInSkipSec ?? 0 : slice.leadInSkipSec,
      autoPrepare: saved === null ? call.autoPrepare ?? false : slice.autoPrepare,
    };
  }
  if (call.tool === "thumbnail_style_save") {
    const key = call.target === "reel" ? "reelThumbnailStyle" : "vodThumbnailStyle";
    const row = jsonObject(value);
    const saved = row && Object.prototype.hasOwnProperty.call(row, key) ? row[key] : call.profile;
    return { ok: true, target: call.target, profile: redactThumbnailStyleProfile(saved) };
  }
  if (call.tool === "highlights_run_start" || call.tool === "highlights_run_cancel" || call.tool === "highlights_run_retry" || call.tool === "highlights_compilation_start") {
    const view = redactHighlightsRun(value);
    return view ? { ok: true, run: view } : { ok: true };
  }
  if (call.tool === "highlights_pool_save") {
    const saved = wholeNumber(jsonObject(value)?.saved);
    return { ok: true, saved };
  }
  if (call.tool === "highlights_pool_remove") return { ok: true };
  if (call.tool === "highlights_run_discard") return { ok: true, runId: call.runId };
  if (
    call.tool === "highlights_review_start" ||
    call.tool === "highlights_review_render" ||
    call.tool === "highlights_review_approve" ||
    call.tool === "highlights_review_reject" ||
    call.tool === "highlights_thumbnail_generate" ||
    call.tool === "highlights_thumbnail_choose"
  ) {
    return { ok: true, review: redactHighlightsReview(value) };
  }
  if (call.tool === "highlights_selection_save") {
    return { ok: true, selection: redactHighlightsSelection({ ...jsonObject(value), runId: call.runId }) };
  }
  if (call.tool === "highlights_propose_selection" || call.tool === "highlights_titles_draft") {
    // With the agent as the step's brain the call parked the run and nothing
    // landed, so the result says that and carries no selection or proposal.
    const parked = parkedOf(value);
    if (parked) return { ok: true, parked };
    if (call.tool === "highlights_titles_draft") {
      return { ok: true, proposal: redactHighlightsProposal(value) };
    }
    const row = jsonObject(value) ?? {};
    return {
      ok: true,
      selection: redactHighlightsSelection({ ...jsonObject(row.selection), runId: call.runId }),
      proposal: redactHighlightsProposal(row.proposal),
    };
  }
  if (call.tool === "highlights_proposal_submit" || call.tool === "highlights_proposal_revise") {
    // A selection lands in both files, like the model's proposal; titles land in the proposal alone, like the model's draft.
    if (call.step === "titling") return { ok: true, proposal: redactHighlightsProposal(value) };
    const row = jsonObject(value) ?? {};
    return {
      ok: true,
      selection: redactHighlightsSelection({ ...jsonObject(row.selection), runId: call.runId }),
      proposal: redactHighlightsProposal(row.proposal),
    };
  }
  if (call.tool === "highlights_export") {
    // The service answers with the bundle name and its full folder path. Only
    // the plain folder name crosses; the destination never does.
    const bundleName = highlightsBundleName(jsonObject(value)?.bundleName);
    return bundleName ? { ok: true, bundleName } : { ok: true };
  }
  if (call.tool === "highlights_publish") {
    // The service answers with the review it published, plus any note about a
    // part of the publish it could not finish: a thumbnail that did not set, a
    // VOD title it skipped, or metadata it kept from an earlier attempt. The
    // review crosses redacted and each note scrubbed, so a partial failure the
    // app would show is never a silent success here.
    const row = jsonObject(value) ?? {};
    const review = jsonObject(row.review) ? redactHighlightsReview(row.review) : undefined;
    const note = (input: unknown): string | undefined => scrubPublicText(typeof input === "string" ? input : "", 300) || undefined;
    const thumbnailError = note(row.thumbnailError);
    const metadataNote = note(row.metadataNote);
    const vodTitleNote = note(row.vodTitleNote);
    return {
      ok: true,
      ...(review ? { review } : {}),
      ...(thumbnailError ? { thumbnailError } : {}),
      ...(metadataNote ? { metadataNote } : {}),
      ...(vodTitleNote ? { vodTitleNote } : {}),
    };
  }
  return { ok: true };
}

/** One agent call, as the two proposal tools planned it. */
type AgentProposalCall = Extract<McpCall, { tool: "highlights_proposal_submit" | "highlights_proposal_revise" }>;

/** The park a step's run returned, in the shape a read shows a park in, or undefined when the call landed a proposal instead. */
function parkedOf(value: unknown): McpHighlightsAwaiting | undefined {
  const row = jsonObject(jsonObject(value)?.parked);
  if (!row || !HIGHLIGHTS_AGENT_STEPS.includes(row.step as HighlightsAgentStep)) return undefined;
  return { step: row.step as HighlightsAgentStep, since: wholeNumber(row.since) };
}

/** The agent's content in the shape the service's agent door reads for that step. */
function agentProposalContent(call: AgentProposalCall): Record<string, unknown> {
  if (call.step === "selection") {
    return "candidateIds" in call ? { candidateIds: call.candidateIds } : { spans: call.spans };
  }
  return { titles: call.titles, reelThumbnailLines: call.reelThumbnailLines, vodThumbnailLines: call.vodThumbnailLines };
}

/** A whole, non-negative number from a desk result. Anything else reads as 0. */
function wholeNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

/** The layout a layout_show result says is showing. "" when the desk did not say. */
function showingLayoutId(value: unknown): string {
  const row = jsonObject(value);
  return typeof row?.showingId === "string" ? row.showingId : typeof row?.activeId === "string" ? row.activeId : "";
}

/** Per-platform outcome rows of a stream_update, with the message scrubbed. */
function streamResults(value: unknown): { platform: string; ok: boolean; message: string }[] {
  const results = Array.isArray(jsonObject(value)?.results) ? jsonObject(value)?.results as unknown[] : [];
  return results.map((item) => {
    const row = jsonObject(item);
    return {
      platform: typeof row?.platform === "string" ? row.platform : "",
      ok: row?.ok === true,
      message: scrubPublicText(typeof row?.message === "string" ? row.message : "", 160),
    };
  });
}

async function messageTarget(desk: McpReadDesk, call: McpCall): Promise<string> {
  if (!("messageId" in call) || !desk.messageTarget) return "";
  const found = await desk.messageTarget(call.messageId);
  const raw = typeof found === "string" ? found.trim() : "";
  if (!raw || raw.length > 80 || raw.includes("://")) return "";
  // Scrubbed and stripped of Unicode format characters (bidi controls,
  // zero-width marks) so the name a confirm sentence shows cannot spoof
  // what the confirmer reads. The desk-side target path strips Cf too.
  const name = scrubPublicText(raw, 80).replace(/\p{Cf}/gu, "");
  const bare = name.replace(/^@+/, "");
  if (!bare) return "";
  return `@${bare}`;
}

/**
 * How many confirm windows a call waits for a presentation before it is given
 * up. This is the backstop in waitForConfirm, and nothing else uses it.
 */
const CONFIRM_BACKSTOP_WINDOWS = 10;

/**
 * Ask the confirmer about one sentence, for `ms` of the dialog being on
 * screen.
 *
 * The confirm clock starts when the confirmer reports the presentation, so a
 * call that waited behind other dialogs gets its whole window once it is the
 * one being shown, however many dialogs were ahead of it and however long
 * they took.
 *
 * From the call's arrival until then, only a backstop runs, at
 * CONFIRM_BACKSTOP_WINDOWS windows. It exists for one pathological double: a
 * confirmer that never reports a presentation and never answers. Nothing
 * else would ever end that wait, and a guarded call holds its lock while it
 * waits. The desk's confirmer is not that: it answers, or it presents and
 * then answers, so for it the backstop never comes into play, and a
 * confirmer that answers is not affected by either clock.
 */
async function waitForConfirm(confirm: McpConfirmer, sentence: string, ms: number): Promise<"allow" | "deny" | "timeout"> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const prompt: McpConfirmPrompt = { sentence, signal: controller.signal };
  const timeout = new Promise<"timeout">((resolve) => {
    const arm = (window: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => resolve("timeout"), window);
    };
    arm(ms * CONFIRM_BACKSTOP_WINDOWS);
    let shown = false;
    prompt.presented = () => {
      // The wait is over, so a presentation reported late would only arm a clock nobody is waiting on.
      if (shown || controller.signal.aborted) return;
      shown = true;
      // The dialog is on screen. The backstop gives way to the confirm clock, which starts now.
      arm(ms);
    };
  });
  try {
    return await Promise.race([
      confirm(prompt).catch(() => "deny" as const),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}

function screened(token: McpTokenRecord, name: string): boolean {
  const kind = toolClass(name);
  if (kind === "refused") return true;
  if (kind === "local") return true;
  // A live tool that needs a category (ask_test under speech, #626) is planned
  // only for a token that holds it, the way a guarded tool is. A token without
  // the grant is answered as if the tool were not there, before any of its
  // argument checks run.
  if (kind === "live") return toolGranted(token.grants, name);
  return kind === "guarded" && toolGranted(token.grants, name);
}

function countedBucket(_token: McpTokenRecord, method: string, name: string): "read" | "local" | "live" | "guarded" | null {
  if (method === "resources/read") return "read";
  if (method !== "tools/call") return null;
  const kind = toolClass(name);
  // An ungranted guarded call still spends the guarded bucket: it is an
  // attempt, and a flood of them must throttle (#619).
  if (kind === "guarded") return "guarded";
  if (kind === "read" || kind === "local" || kind === "live") return kind;
  // An unknown tool name is an attempt too; bound it at the guarded rate.
  if (kind === null) return "guarded";
  return null;
}

function rpcCall(body: unknown): { id: number | string | null; method: string; name: string; args: unknown } | null {
  const row = jsonObject(body);
  if (!row || typeof row.method !== "string") return null;
  const id = typeof row.id === "string" || typeof row.id === "number" ? row.id : null;
  if (row.method === "resources/read") return { id, method: row.method, name: "read", args: {} };
  if (row.method !== "tools/call") return null;
  const params = jsonObject(row.params);
  const name = typeof params?.name === "string" ? params.name : "";
  return { id, method: row.method, name, args: params?.arguments ?? {} };
}

function tokenRecord(token: { digest: string; id?: string; label?: string; grants?: McpGrants; optOut?: McpOptOut; expiresAt?: number; allowChatAsSelf?: boolean; allowNewWebhooks?: boolean } | null): McpTokenRecord | null {
  if (!token) return null;
  return {
    id: token.id || token.digest,
    label: token.label || "Assistant",
    digest: token.digest,
    createdAt: 0,
    grants: token.grants ?? defaultMcpGrants(),
    optOut: token.optOut ?? defaultMcpOptOut(),
    ...(token.expiresAt === undefined ? {} : { expiresAt: token.expiresAt }),
    ...(token.allowChatAsSelf === true ? { allowChatAsSelf: true } : {}),
    ...(token.allowNewWebhooks === true ? { allowNewWebhooks: true } : {}),
  };
}

function must<T>(fn: T | undefined, message: string): T {
  if (fn === undefined) throw new Error(message);
  return fn;
}

async function toolResult(pending: Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await pending);
  } catch (err) {
    return fail(redactError(err) || "That read failed.");
  }
}

function ok(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

/**
 * One client-facing error line. The audit has always scrubbed the message it
 * stores; the client gets the same treatment here, at the one exit every tool
 * error passes through, so a URL or path in a desk failure never reaches the
 * agent. A message that scrubs to nothing still says the call failed.
 */
function errorText(message: string): string {
  if (!message) return "";
  return scrubPublicText(redactError(message), MCP_AUDIT_ERROR_MAX) || "That call failed.";
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: errorText(message) }], isError: true };
}

export function bearer(header: string): string {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? "";
}

function headerString(value: string | string[] | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0] ?? "";
  return "";
}

function stripTokenQuery(url: string): string {
  const query = url.indexOf("?");
  if (query < 0) return url;
  const params = new URLSearchParams(url.slice(query + 1));
  for (const key of ["token", "access_token", "secret", "authorization"]) params.delete(key);
  const rest = params.toString();
  return rest ? `${url.slice(0, query)}?${rest}` : url.slice(0, query);
}

function sendToolError(res: ServerResponse, id: number | string | null, message: string): void {
  sendJson(res, 200, {
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: errorText(message) }], isError: true },
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    // The bot's API sends these on every response; the desk's APIs match it.
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    ...extra,
  });
  res.end(payload);
}

