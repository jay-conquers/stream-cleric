/**
 * The assistant's view of the desk. Reads are taken when a tool runs.
 * Writes call the same desk methods the window uses.
 * A speech skip still refuses while the overlay is starting.
 */

import type { ActionSayPlatform } from "../shared/action-say";
import type { BotInvokeInput } from "../shared/bot-invoke";
import type { ShieldModeView } from "../shared/chat-settings";
import type { ConfigGuard } from "../shared/config-guard";
import type { McpStatus } from "../shared/mcp";
import { isPlatformEnabled } from "../shared/platform/selection";
import { findSavedVoice, savedVoices, unknownVoiceMessage } from "../shared/mcp-tools";
import { jsonObject } from "../shared/record";
import type { RedeemCreateFields, RedeemWriteFields, RewardRow } from "../shared/redeems";
import type { StreamEditRequest } from "../shared/stream-edit";
import type { UnbanDecision, UnbanRequest } from "../shared/unban-requests";
import type { AuthState, ChatMessage, Settings } from "../shared/types";
import type { KickDeskState } from "../shared/kick/desk-state";
import type { SceneBinding } from "../shared/overlay-layout";
import type { ObsSceneInfo } from "../shared/obs-connection";
import type { YoutubeDeskState } from "../shared/youtube/desk-state";
import type { PollGraphStyle } from "../shared/poll-graph";
import type { PollDraft } from "../shared/polls";
import type { SoundTimerInput } from "../shared/sound-timers";
import { readOverlayLayout } from "./overlay-layout";
import type { HighlightsService } from "./highlights/service";
import type { McpReadDesk } from "./mcp-server";
import { agentAuthor } from "../shared/highlights-proposal";

export interface AssistantChat {
  liveValues(): Partial<Record<string, string>>;
  /** The OBS connection view. Scenes arrive as the names and uuids the app already holds; no address and no password. */
  obsConnection(): { connected: boolean; scenes?: readonly ObsSceneInfo[] };
  command(name: string, id?: string): Promise<unknown>;
  /** A marker in the live highlights signals, as the chat stage's recorder sees it. */
  markHighlight(): { recording: boolean; startedAt: number | null };
}

/** The two manage-capability flags the Redeems page reads from its snapshot. */
export interface RedeemCapability {
  canManage: boolean;
  scopeMissing: boolean;
}

export interface AssistantDeskDeps {
  configDir: () => string;
  files: () => ConfigGuard;
  chat: () => AssistantChat | null;
  events: () => readonly unknown[];
  messages: () => readonly ChatMessage[];
  actions: () => unknown;
  rewards: () => readonly RewardRow[];
  soundTimers: () => readonly unknown[];
  /** The same entry `app:sound-timers-save` reaches. */
  saveSoundTimer: (input: SoundTimerInput) => Promise<unknown>;
  /** The same entry `app:sound-timers-delete` reaches. */
  deleteSoundTimer: (id: string) => Promise<unknown>;
  /** The saved event alert screen the Alerts page reads. */
  eventAlerts: () => unknown;
  /** The same entry `app:event-alerts-save` reaches. */
  saveEventAlerts: (file: unknown) => Promise<unknown>;
  /** The same entry `app:event-alerts-test` reaches. */
  testEventAlert: (draft: unknown) => Promise<unknown>;
  /** The alert master volume the overlay mixer shows, 0–1. */
  alertVolume: () => number;
  /** The shoutout clip master volume, 0–1. */
  shoutoutVolume: () => number;
  /** The same entries `app:alert-volume` and `app:shoutout-volume` reach. */
  saveAlertVolume: (volume: number) => Promise<unknown>;
  saveShoutoutVolume: (volume: number) => Promise<unknown>;
  /** The same entry `app:shoutout-clips-test` reaches. */
  testShoutoutClip: (login: string) => unknown;
  ttsPanel: () => Promise<unknown>;
  /** The same save entry `app:tts-settings` reaches, answering with the panel. */
  saveTtsSettings: (patch: unknown) => Promise<unknown>;
  /** Save one settings patch through the same entry `app:update-settings` reaches. */
  saveSettings: (patch: unknown) => Promise<unknown>;
  /** Turn the startup update check on or off through the updater's own entry. */
  setUpdateAutoCheck: (on: boolean) => Promise<unknown>;
  /** The Accounts page's connection state, the auth state, and the OBS connection view. */
  connectionStatus: () => unknown;
  obsConnection: () => unknown;
  /** The updater's recorded screen. Reading it never starts a check. */
  updateStatus: () => unknown;
  /** The shared highlights service, the same one the window's IPC entries use. Optional so a desk-only test can omit it. */
  highlights?: () => HighlightsService;
  /** The shared blocked-word list and its save entry, the Safety page's own. */
  blockedWords: () => Promise<unknown>;
  saveBlockedWords: (input: unknown) => Promise<unknown>;
  /** The Ask screen the Ask page reads, through the same service entry. */
  askScreen: () => unknown;
  /** The same entry `app:ask-save` reaches. The row it receives is the full merged profile. */
  saveAskProfile: (profile: unknown) => Promise<unknown>;
  /** The same entry `app:ask-delete` reaches. */
  deleteAskProfile: (id: string) => Promise<unknown>;
  /** The same entry `app:ask-memory` reaches with `clear`. */
  clearAskMemory: (id: string) => Promise<unknown>;
  /** The silent test entry: the same answer pipeline, with the answer returned and no speech plan built. */
  testAskText: (id: string, question: string, personaId: string) => Promise<string>;
  botState: () => Promise<unknown>;
  /** The bot link placement the Accounts page reads. The address and token stay in the main process. */
  botLink: () => unknown;
  /**
   * The same stage entries `startEmbeddedBot`/`stopEmbeddedBot` the account
   * desk reaches. Each answers with the bot state afterwards: the live
   * snapshot, or the saved commands and timers when the bot is stopped.
   */
  startEmbeddedBot: () => Promise<unknown>;
  stopEmbeddedBot: () => Promise<unknown>;
  /** The same entry `app:bot-save-command` reaches. */
  saveCommand: (input: unknown) => Promise<unknown>;
  /** The same entry `app:bot-save-timer` reaches. */
  saveTimer: (input: unknown) => Promise<unknown>;
  /** The same entry `app:bot-hook` reaches. */
  saveHook: (input: unknown) => Promise<unknown>;
  /** The same entry `app:bot-delete-hook` reaches. */
  deleteHook: (id: string) => Promise<unknown>;
  /** The same entry `app:bot-test-hook` reaches. */
  testHook: (id: string) => Promise<unknown>;
  /** Run one bot command through the bot engine (#580), embedded or linked. The label on the input is the calling token's, never a call argument. */
  invokeBotCommand: (input: BotInvokeInput) => Promise<unknown>;
  /** The poll screen the Polls page reads, through the same service. */
  polls: () => unknown;
  pollsStart: (draft: PollDraft) => Promise<unknown>;
  pollsEnd: () => Promise<unknown>;
  pollsCancel: () => Promise<unknown>;
  pollsRerun: (id: string) => Promise<unknown>;
  pollsAnnounce: (on: boolean) => Promise<unknown>;
  pollsShowGraph: (on: boolean) => Promise<unknown>;
  pollsGraphStyle: (style: PollGraphStyle) => Promise<unknown>;
  /** The same category search `app:search-categories` reaches. */
  searchCategories: (query: string, platform: "twitch" | "kick") => Promise<unknown>;
  /** The current Twitch channel's tags, or null before the desk has read the channel. */
  streamTags: () => readonly string[] | null;
  soundTimerTest: (id: string) => Promise<void>;
  /** The same inject entry `app:tts-inject` reaches. */
  ttsInject: (payload: unknown) => Promise<unknown>;
  /** The same queue-command entry `app:tts-command` reaches. */
  ttsCommand: (command: string, id?: string) => Promise<unknown>;
  alertSkip: () => unknown;
  alertClear: () => unknown;
  postBotChat: (text: string, platforms: ActionSayPlatform[]) => Promise<unknown>;
  /** The streamer's own send path, the same entry `app:send-chat` reaches. Posts under the signed-in accounts. */
  sendChatAsSelf: (text: string, platforms: readonly string[]) => Promise<unknown>;
  /** The pending Twitch unban queue, the state the window's own panel shows. */
  unbanRequests: () => readonly UnbanRequest[];
  /** The same entry `app:resolve-unban-request` reaches. */
  resolveUnbanRequest: (requestId: string, decision: UnbanDecision, resolutionText?: string) => Promise<unknown>;
  /** The same entry `app:pin-twitch-message` reaches. null pins until unpinned. */
  pinTwitchMessage: (messageId: string, durationSeconds: number | null) => Promise<unknown>;
  /** The same entry `app:unpin-twitch-message` reaches. */
  unpinTwitchMessage: (messageId: string) => Promise<unknown>;
  showOverlayLayout: (layoutId: string) => Promise<unknown>;
  /** The same entry `app:overlay-layout-scenes` reaches. The tool resolves scene names to uuids before it gets here. */
  saveOverlayScenes: (patch: { defaultLayoutId?: string; map?: SceneBinding[] }) => Promise<unknown>;
  /** The four layout authoring entries behind the MCP layout tools. No layout body crosses either way. */
  duplicateOverlayLayout: (layoutId: string) => Promise<unknown>;
  createOverlayLayout: (sourceLayoutId: string, name: string) => Promise<unknown>;
  renameOverlayLayout: (layoutId: string, name: string) => Promise<unknown>;
  deleteOverlayLayout: (layoutId: string) => Promise<unknown>;
  /** The same entries `app:overlay-layout-goal-reset`, `app:overlay-layout-timer`, and `app:overlay-widget-button` reach. */
  resetOverlayGoal: (widgetId: string) => Promise<unknown>;
  commandOverlayTimer: (widgetId: string, command: "start" | "pause" | "reset") => void;
  pressOverlayWidgetButton: (widgetId: string, fieldId: string) => void;
  /** Installed overlay packages, the package library the overlay editor lists: id, name, version, and fields. */
  widgetPackages: () => unknown;
  /** The registry check's update rows. A failed check is answered with an empty list. */
  widgetRegistryUpdates: () => Promise<unknown>;
  /** The OBS scene names and uuids the connection already knows, for the scene map's name resolution. */
  obsScenes: () => readonly ObsSceneInfo[];
  testRedeem: (rewardId: string) => Promise<void>;
  triggerAction: (ruleId: string) => Promise<unknown>;
  moderate: (command: unknown) => Promise<void>;
  shieldMode: () => ShieldModeView | null;
  setShieldMode: (active: boolean) => Promise<void>;
  updateStreams: (request: StreamEditRequest) => Promise<unknown>;
  deleteReward: (rewardId: string, title: string) => Promise<unknown>;
  /** The same entries `app:redeems-create` and `app:redeems-update` reach. */
  createReward: (title: string, cost: number, extras: RedeemCreateFields) => Promise<unknown>;
  updateReward: (rewardId: string, patch: RedeemWriteFields) => Promise<unknown>;
  /** Whether this Twitch login can change rewards, and whether its read scope is missing. */
  redeemCapability: () => RedeemCapability | null;
  deleteCommand: (id: string) => Promise<unknown>;
  deleteTimer: (id: string) => Promise<unknown>;
  /** The same entries `app:actions-save`, `app:actions-enabled`, and `app:actions-panic` reach. */
  actionsSave: (rules: unknown) => Promise<unknown>;
  actionsSetEnabled: (enabled: boolean) => Promise<unknown>;
  actionsPanic: () => Promise<unknown>;
  messageTarget: (messageId: string) => string;
  settings: () => Settings;
  auth: () => AuthState;
  youtubeDesk: () => YoutubeDeskState;
  kickDesk: () => KickDeskState;
  kickLive: () => boolean;
  streamLive: () => boolean;
  youtubeState: () => string;
  botRemote: () => boolean;
}

export class AssistantDesk {
  constructor(private readonly deps: AssistantDeskDeps) {}

  desk(): McpReadDesk {
    return {
      status: () => this.status(),
      liveValues: () => this.deps.chat()?.liveValues() ?? {},
      streamInfo: () => ({ values: this.deps.chat()?.liveValues() ?? {}, tags: this.deps.streamTags() }),
      searchCategories: (query, platform) => this.deps.searchCategories(query, platform),
      events: () => this.deps.events(),
      chat: () => this.deps.messages(),
      layouts: () => readOverlayLayout(this.deps.configDir(), this.deps.files()),
      actions: () => this.deps.actions(),
      redeems: () => this.deps.rewards(),
      soundTimers: () => this.deps.soundTimers(),
      saveSoundTimer: (input) => this.deps.saveSoundTimer(input),
      deleteSoundTimer: (id) => this.deps.deleteSoundTimer(id),
      eventAlerts: () => this.deps.eventAlerts(),
      saveEventAlerts: (file) => this.deps.saveEventAlerts(file),
      testEventAlert: (draft) => this.deps.testEventAlert(draft),
      alertVolume: () => this.deps.alertVolume(),
      shoutoutVolume: () => this.deps.shoutoutVolume(),
      saveAlertVolume: (volume) => this.deps.saveAlertVolume(volume),
      saveShoutoutVolume: (volume) => this.deps.saveShoutoutVolume(volume),
      testShoutoutClip: (login) => this.deps.testShoutoutClip(login),
      tts: () => this.deps.chat() ? this.deps.ttsPanel() : { mode: "builtin", paused: false, queueLength: 0 },
      saveSpeechSettings: (patch) => this.deps.saveTtsSettings(patch),
      settings: () => this.deps.settings(),
      saveSettings: (patch) => this.deps.saveSettings(patch),
      setUpdateAutoCheck: (on) => this.deps.setUpdateAutoCheck(on),
      connections: () => ({
        status: this.deps.connectionStatus(),
        auth: this.deps.auth(),
        obs: this.deps.obsConnection(),
      }),
      updateStatus: () => this.deps.updateStatus(),
      highlightsSettings: () => this.deps.settings().highlights,
      highlightsRuns: () => this.highlightsService().listRuns(),
      highlightsRun: (runId) => this.highlightsService().getRun(runId),
      highlightsSources: () => this.highlightsService().listSources(),
      highlightsSessions: () => this.highlightsService().listSessions(),
      highlightsPool: () => this.highlightsService().listPoolMaterial(),
      highlightsCompilationAvailability: () => this.highlightsService().compilationAvailability(),
      highlightsSourceDurations: (paths) => this.highlightsService().sourceDurations(paths),
      highlightsCandidateList: (runId) => this.highlightsService().candidateList(runId),
      highlightsCandidates: (runId) => this.highlightsService().candidates(runId),
      highlightsTranscript: (runId, page) => this.highlightsService().transcriptPage(runId, page),
      highlightsSelection: (runId) => this.highlightsService().readSelection(runId),
      highlightsProposal: (runId) => this.highlightsService().readProposal(runId),
      highlightsReview: (runId) => this.highlightsService().getReview(runId),
      highlightsModelTarget: (feature) => this.highlightsService().describeModel(feature),
      highlightsBrains: () => this.highlightsService().brains(),
      highlightsAwaiting: (runId) => this.highlightsService().awaiting(runId) ?? null,
      highlightsPending: () => this.highlightsService().pending(),
      submitHighlightsProposal: (runId, step, content, label) => this.highlightsService().submitProposal(runId, step, content, agentAuthor(label)),
      reviseHighlightsProposal: (runId, step, content, label) => this.highlightsService().reviseProposal(runId, step, content, agentAuthor(label)),
      startHighlightRun: (sourcePath) => this.highlightsService().startRun(sourcePath),
      startHighlightSession: (sessionId) => this.highlightsService().startClipSession(sessionId),
      startHighlightCompilation: (input) => this.highlightsService().startCompilation(input),
      startHighlightCompilationFromPool: (entryIds) => this.highlightsService().assembleFromPool(entryIds),
      cancelHighlightRun: (runId) => this.highlightsService().cancelRun(runId),
      retryHighlightRun: (runId) => this.highlightsService().retryStep(runId),
      discardHighlightRun: (runId) => this.highlightsService().discardRun(runId),
      saveHighlightsSelection: (runId, picks) => this.highlightsService().saveSelection(runId, picks),
      proposeHighlightsSelection: (runId) => this.highlightsService().proposeSelection(runId),
      draftHighlightsTitles: (runId) => this.highlightsService().draftTitles(runId),
      startHighlightsReview: (runId, lines) => this.highlightsService().startReview(runId, lines),
      approveHighlightsReview: (runId) => this.highlightsService().approve(runId),
      rejectHighlightsReview: (runId) => this.highlightsService().reject(runId),
      renderHighlightsReview: (runId) => this.highlightsService().renderFinal(runId),
      generateHighlightsThumbnails: (runId, input) => this.highlightsService().generateThumbnails(runId, input),
      chooseHighlightsThumbnail: (runId, option) => this.highlightsService().chooseThumbnail(runId, option),
      chooseHighlightsVodThumbnail: (runId: string, option: "option-a" | "option-b", sourceKey?: string) => this.highlightsService().chooseVodThumbnail(runId, option, sourceKey),
      saveHighlightsPool: (runId, collectionIds) => this.highlightsService().saveRunToPool(runId, collectionIds),
      removeHighlightPoolEntry: (poolId) => this.highlightsService().removePoolEntry(poolId),
      deleteHighlightPoolCollection: (collectionId) => this.highlightsService().deletePoolCollection(collectionId),
      exportHighlightRun: (runId) => this.highlightsService().exportRun(runId),
      publishHighlightRun: (runId) => this.highlightsService().publishRun(runId),
      blockedWords: () => this.deps.blockedWords(),
      saveBlockedWords: (input) => this.deps.saveBlockedWords(input),
      askProfiles: () => this.deps.askScreen(),
      saveAskProfile: (profile) => this.deps.saveAskProfile(profile),
      deleteAskProfile: (id) => this.deps.deleteAskProfile(id),
      clearAskMemory: (id) => this.deps.clearAskMemory(id),
      testAskText: (id, question, personaId) => this.deps.testAskText(id, question, personaId ?? ""),
      bot: () => this.deps.botState(),
      botLink: () => this.deps.botLink(),
      startEmbeddedBot: () => this.deps.startEmbeddedBot(),
      stopEmbeddedBot: () => this.deps.stopEmbeddedBot(),
      polls: () => this.deps.polls(),
      audit: () => [],
      soundTimerTest: (id) => this.deps.soundTimerTest(id),
      ttsSkip: async () => {
        const chat = this.deps.chat();
        if (!chat) throw new Error("Speech is still starting.");
        await chat.command("skip");
      },
      ttsPause: async () => {
        if (!this.deps.chat()) throw new Error("Speech is still starting.");
        await this.deps.ttsCommand("pause");
      },
      ttsResume: async () => {
        if (!this.deps.chat()) throw new Error("Speech is still starting.");
        await this.deps.ttsCommand("resume");
      },
      ttsSpeak: async (text, name) => {
        if (!this.deps.chat()) throw new Error("Speech is still starting.");
        const voices = name ? savedVoices(await this.deps.ttsPanel()) : [];
        const chosen = name ? findSavedVoice(voices, name) : null;
        if (name && !chosen) throw new Error(unknownVoiceMessage(name, voices));
        // Mirror the Speech page's manual test line. The saved voice rides the
        // same payload; the resolved id is what the speech path selects.
        const payload = { platform: "twitch", user: chosen?.name ?? "", text, ...(chosen ? { voice: chosen.id } : {}) };
        const panel = await this.deps.ttsInject(payload);
        const error = jsonObject(panel)?.error;
        if (typeof error === "string" && error) throw new Error(error);
      },
      alertSkip: async () => this.deps.alertSkip(),
      alertClear: async () => this.deps.alertClear(),
      highlightsMarker: async () => {
        const chat = this.deps.chat();
        return chat ? chat.markHighlight() : { recording: false, startedAt: null };
      },
      chatSend: (text, platforms) => this.deps.postBotChat(text, platforms.filter((id): id is ActionSayPlatform => id === "twitch" || id === "youtube" || id === "kick")),
      chatSendSelf: (text, platforms) => this.deps.sendChatAsSelf(text, platforms),
      chatPin: (messageId, durationSeconds) => this.deps.pinTwitchMessage(messageId, durationSeconds),
      chatUnpin: (messageId) => this.deps.unpinTwitchMessage(messageId),
      unbanRequests: () => this.deps.unbanRequests(),
      resolveUnbanRequest: (requestId, decision, resolutionText) => this.deps.resolveUnbanRequest(requestId, decision, resolutionText),
      layoutShow: (layoutId) => this.deps.showOverlayLayout(layoutId),
      saveOverlayScenes: (patch) => this.deps.saveOverlayScenes(patch),
      duplicateOverlayLayout: (layoutId) => this.deps.duplicateOverlayLayout(layoutId),
      createOverlayLayout: (sourceLayoutId, name) => this.deps.createOverlayLayout(sourceLayoutId, name),
      renameOverlayLayout: (layoutId, name) => this.deps.renameOverlayLayout(layoutId, name),
      deleteOverlayLayout: (layoutId) => this.deps.deleteOverlayLayout(layoutId),
      resetOverlayGoal: (widgetId) => this.deps.resetOverlayGoal(widgetId),
      commandOverlayTimer: async (widgetId, command) => this.deps.commandOverlayTimer(widgetId, command),
      pressOverlayWidgetButton: async (widgetId, fieldId) => this.deps.pressOverlayWidgetButton(widgetId, fieldId),
      widgetPackages: () => this.deps.widgetPackages(),
      widgetRegistryUpdates: async () => {
        // A registry check is a network read; a failed one leaves the update
        // state unknown rather than failing the whole read.
        try {
          return await this.deps.widgetRegistryUpdates();
        } catch {
          return [];
        }
      },
      obsScenes: () => this.deps.obsScenes(),
      redeemTest: (rewardId) => this.deps.testRedeem(rewardId),
      actionTrigger: (ruleId) => this.deps.triggerAction(ruleId),
      moderate: (command) => this.deps.moderate(command),
      shieldMode: () => this.deps.shieldMode(),
      shieldSet: async (active) => {
        await this.deps.setShieldMode(active);
        return this.deps.shieldMode();
      },
      streamUpdate: (request) => this.deps.updateStreams(request as StreamEditRequest),
      redeemCapability: () => this.deps.redeemCapability(),
      redeemCreate: async (title, cost, extras) => {
        // The create entry returns the whole snapshot and names no new row. Read
        // the ids first, then hand back the one row the snapshot added, so the
        // result and the audit name the reward Twitch actually created.
        const known = new Set(this.deps.rewards().map((item) => item.id));
        const rows = jsonObject(await this.deps.createReward(title, cost, extras))?.rewards;
        if (!Array.isArray(rows)) return null;
        return rows.find((item) => {
          const row = jsonObject(item);
          return typeof row?.id === "string" && row.id !== "" && !known.has(row.id);
        }) ?? null;
      },
      redeemUpdate: (rewardId, patch) => this.deps.updateReward(rewardId, patch),
      redeemDelete: async (rewardId) => {
        const reward = this.deps.rewards().find((item) => item.id === rewardId);
        await this.deps.deleteReward(rewardId, reward?.title ?? "");
      },
      commandDelete: (id) => this.deps.deleteCommand(id),
      timerDelete: (id) => this.deps.deleteTimer(id),
      saveCommand: (input) => this.deps.saveCommand(input),
      saveTimer: (input) => this.deps.saveTimer(input),
      saveHook: (input) => this.deps.saveHook(input),
      deleteHook: (id) => this.deps.deleteHook(id),
      testHook: (id) => this.deps.testHook(id),
      invokeBotCommand: (input) => this.deps.invokeBotCommand(input),
      actionsSave: (rules) => this.deps.actionsSave(rules),
      actionsSetEnabled: (enabled) => this.deps.actionsSetEnabled(enabled),
      actionsPanic: () => this.deps.actionsPanic(),
      pollsStart: (draft) => this.deps.pollsStart(draft),
      pollsEnd: () => this.deps.pollsEnd(),
      pollsCancel: () => this.deps.pollsCancel(),
      pollsRerun: (id) => this.deps.pollsRerun(id),
      pollsAnnounce: (on) => this.deps.pollsAnnounce(on),
      pollsShowGraph: (on) => this.deps.pollsShowGraph(on),
      pollsGraphStyle: (style) => this.deps.pollsGraphStyle(style),
      messageTarget: (messageId) => this.deps.messageTarget(messageId),
    };
  }

  /** The shared service, or a clean failure for a desk that has no highlights wiring. */
  private highlightsService(): HighlightsService {
    const service = this.deps.highlights?.();
    if (!service) throw new Error("Highlights is still starting.");
    return service;
  }

  status(): McpStatus {
    const settings = this.deps.settings();
    const auth = this.deps.auth();
    const youtube = this.deps.youtubeDesk();
    const kickDesk = this.deps.kickDesk();
    return {
      platforms: {
        twitch: {
          enabled: isPlatformEnabled(settings.platforms, "twitch"),
          loggedIn: auth.loggedIn,
          login: auth.login,
          live: this.deps.streamLive(),
        },
        youtube: {
          enabled: isPlatformEnabled(settings.platforms, "youtube"),
          loggedIn: youtube.connected,
          login: youtube.account,
          live: this.deps.youtubeState() === "live",
        },
        kick: {
          enabled: isPlatformEnabled(settings.platforms, "kick"),
          loggedIn: kickDesk.loggedIn,
          login: kickDesk.account,
          live: this.deps.kickLive(),
        },
      },
      obs: { connected: this.deps.chat()?.obsConnection().connected === true },
      bot: { placement: this.deps.botRemote() ? "remote" : "in-process" },
    };
  }
}
