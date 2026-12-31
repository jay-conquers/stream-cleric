import type { ChatOverlayFile, ChatOverlayStyle } from "./chat-overlay";
import type { ChatSettingsPatch } from "./chat-settings";
import type { ObsConnectionPublic } from "./obs-connection";
import type { LayoutWidget, OverlayCanvasPatch, OverlayLayoutScreen, SceneBinding, WidgetTransform } from "./overlay-layout";
import type { OverlayKeyedPages } from "./overlay-address";
import type { PackageConfirmView } from "./widget-package";
import type { RegistryUpdate } from "./widget-registry";
import type { RedeemCreateFields, RedeemMapping, RedeemSnapshot, RedeemWriteFields } from "./redeems";
export type { BotSnapshot } from "./bot-snapshot";
import type { BotSnapshot } from "./bot-snapshot";
import type { SharedBlockedWords } from "./blocked-words";
import type { ImportApplyResult, ImportPreview } from "./import-preview";
import type { KickDeskState } from "./kick/desk-state";
import type { RumbleDeskState } from "./rumble/desk-state";
import type { YoutubeDeskState } from "./youtube/desk-state";
import type { TtsPanel } from "./tts";
import type { BuiltinTtsSettings } from "./tts-builtin";
import type { FeedToggles } from "./feed-toggles";
import type { SendTargets } from "./send-targets";
import type { ChatAlertSettings } from "./chat-alert";
import type { EditorRule } from "./actions-form";
import type { AlertOverlayStatus } from "./alert-overlay";
import type { AlertDefinition, AlertsFile } from "./alerts";
import type { DashboardLayoutSettings } from "./dashboard";
import type { DeskNav } from "./desk-tabs";
import type { SoundTimerInput, SoundTimersSnapshot } from "./sound-timers";
import type { ShoutoutClipSettings, ShoutoutClipState } from "./shoutout-play";
import type { Appearance } from "./appearance";
import type { OptionalCountSettings } from "./optional-counts";
import type { OverlayNoticeSettings } from "./overlay-notice";
import type { ThumbnailFormat, ThumbnailStyleProfile } from "./thumbnail-style";
import type { PlatformSelection } from "./platform/selection";
import type { MentionRoster } from "./mentions";
import type { ModerationCommand } from "./moderation";
import type { TwitchPinState } from "./twitch-pins";
import type { StreamEditRequest, StreamEditResult } from "./stream-edit";
import type { UpdateScreen } from "./app-update";
import type { McpAllow, McpAuditView, McpGrants, McpOptOut, McpPublicState } from "./mcp";
import type { AskProfile } from "./ask-ai";
import type { AskImportView, AskScreen } from "./ask-desk";
import type { PollDraft, PollScreen } from "./polls";
import type { HighlightsConnectionSummary, HighlightsExportResult, HighlightsPatch, HighlightsRunView, HighlightsSessionsListing, HighlightsSourceListing, TranscriptionSetupProgressView, TranscriptionSetupResult, TranscriptionSetupState, CompilationStartInput } from "./highlights";
import type { HighlightsCandidatesView } from "./highlights-candidates";
import type { PoolCollection, PoolEntry, PoolMaterial, PoolRunState } from "./highlights-pool";
import type { HighlightPick, HighlightsSelection } from "./highlights-selection";
import type { DraftTitlesOutcome, HighlightsProposal, ProposeSelectionOutcome } from "./highlights-proposal";
import type { HighlightsReviewView, HighlightsPublishResult } from "./highlights-review";
import type { CantripStatus, HostedConvertPreview, HostedPrepareInput, HostedQuoteView } from "./cantrip";
import type { CantripPoolKeepResult } from "./cantrip-pool";
import type {
  AppEvent,
  AppSnapshot,
  AuthState,
  CategoryHit,
  Settings,
  StreamInfo,
  StreamUpdate,
} from "./types";

export interface SettingsPatch {
  twitchClientId?: string;
  twitchChannel?: string;
  youtubeChannelId?: string;
  kickRelayUrl?: string;
  overlayPort?: number;
  alwaysOnTop?: boolean;
  autoImportFirebot?: boolean;
  feed?: FeedToggles;
  sendTargets?: SendTargets;
  chatAlert?: ChatAlertSettings;
  platforms?: PlatformSelection;
  dashboardLayout?: DashboardLayoutSettings;
  highlights?: HighlightsPatch;
  nav?: DeskNav;
  appearance?: Appearance;
  optionalCounts?: OptionalCountSettings;
  overlayNotice?: OverlayNoticeSettings;
  /** The whole Reel thumbnail style profile, or null to clear it. */
  reelThumbnailStyle?: ThumbnailStyleProfile | null;
  /** The whole VOD thumbnail style profile, or null to clear it. */
  vodThumbnailStyle?: ThumbnailStyleProfile | null;
}

export interface ActionsScreen {
  enabled: boolean;
  refused: boolean;
  message: string;
  paused: boolean;
  rules: EditorRule[];
  log: { at: number; ruleId: string; kind: string; step: string; result: string }[];
  /** True when the existing private-http hook switch is on. */
  allowPrivateHttp?: boolean;
}

export interface StreamClericApi {
  getSnapshot(): Promise<AppSnapshot>;
  onEvent(listener: (event: AppEvent) => void): () => void;
  sendChat(text: string, destinations?: { twitch?: boolean; youtube?: boolean; kick?: boolean }): Promise<void>;
  moderate(command: ModerationCommand): Promise<void>;
  /** Pin one Twitch chat message; null duration pins until the stream ends. */
  pinTwitchMessage(messageId: string, durationSeconds: number | null): Promise<TwitchPinState>;
  /** Unpin the current Twitch pin. Omit the id to unpin whatever is current. */
  unpinTwitchMessage(messageId?: string): Promise<TwitchPinState>;
  /** Re-read the channel's current Twitch pin from Helix. */
  refreshTwitchPin(): Promise<TwitchPinState>;
  /** Reload the pending Twitch unban request queue from Helix. */
  refreshUnbanRequests(): Promise<void>;
  /** Approve or deny one pending Twitch unban request, with an optional note to the requester. */
  resolveUnbanRequest(requestId: string, decision: "approved" | "denied", resolutionText?: string): Promise<void>;
  /** Re-read the Twitch chat settings and Shield Mode status from Helix. */
  refreshChatSettings(): Promise<void>;
  /** Save Twitch chat settings; the app reads them back before showing them. */
  updateChatSettings(patch: ChatSettingsPatch): Promise<void>;
  /** Turn Twitch Shield Mode on or off; the app reads the status back. */
  setShieldMode(active: boolean): Promise<void>;
  /** Re-read the channel's Twitch blocked terms from Helix. */
  refreshBlockedTerms(): Promise<void>;
  /** Block a word or phrase on Twitch; the list is re-read afterwards. */
  addBlockedTerm(text: string): Promise<void>;
  /** Remove one blocked term from Twitch; the list is re-read afterwards. */
  removeBlockedTerm(termId: string): Promise<void>;
  mentions(query: string): Promise<MentionRoster>;
  searchCategories(query: string, platform?: "twitch" | "kick"): Promise<CategoryHit[]>;
  updateStream(update: StreamUpdate): Promise<StreamInfo>;
  updateStreams(request: StreamEditRequest): Promise<StreamEditResult>;
  kickStream(): Promise<{ title: string; categoryId: string; categoryName: string; live: boolean } | null>;
  updateSettings(patch: SettingsPatch): Promise<Settings>;
  /**
   * Queue a settings write before the window closes.
   * The call returns once the write is queued. Quit waits for that write to finish.
   */
  flushSettings(patch: SettingsPatch): void;
  /**
   * The main process asks this before it lets the window close.
   * Answer once, after the open page has saved, discarded, or cancelled.
   */
  onConfirmClose(listener: () => void): () => void;
  answerClose(decision: "close" | "stay"): void;
  updateScreen(): Promise<UpdateScreen>;
  updateCheck(): Promise<UpdateScreen>;
  updateDownload(): Promise<UpdateScreen>;
  updateRestart(): Promise<UpdateScreen>;
  setUpdateCheck(on: boolean): Promise<UpdateScreen>;
  startLogin(): Promise<AuthState>;
  /**
   * Starts the extra-scope login. Only the Allow button calls this.
   * A YouTube consent URL is returned for the caller to open. Twitch opens its own browser.
   */
  allowOptionalCount(which: "twitch" | "youtube"): Promise<string | null>;
  cancelLogin(): Promise<void>;
  logout(): Promise<AuthState>;
  openExternal(url: string): Promise<void>;
  /** Open an http or https chat link in the system browser. */
  openChatLink(url: string): Promise<void>;
  setAlwaysOnTop(value: boolean): Promise<void>;
  refreshRedeems(): Promise<RedeemSnapshot>;
  saveRedeem(mapping: RedeemMapping): Promise<RedeemSnapshot>;
  createReward(title: string, cost: number, extras?: RedeemCreateFields): Promise<RedeemSnapshot>;
  updateReward(rewardId: string, patch: RedeemWriteFields): Promise<RedeemSnapshot>;
  deleteReward(rewardId: string, title: string): Promise<RedeemSnapshot>;
  restoreHiddenReward(rewardId: string): Promise<RedeemSnapshot>;
  importTwitchPreview(): Promise<ImportPreview>;
  importAccount(secret: string): Promise<ImportPreview>;
  /** Read a pasted export in the desk. Nothing is saved. */
  importPreview(payload: unknown): Promise<ImportPreview>;
  importApply(payload: unknown): Promise<ImportApplyResult>;
  testRedeem(rewardId: string, mapping?: RedeemMapping): Promise<void>;
  soundTimersState(): Promise<SoundTimersSnapshot>;
  saveSoundTimer(input: SoundTimerInput): Promise<SoundTimersSnapshot>;
  deleteSoundTimer(id: string): Promise<SoundTimersSnapshot>;
  saveSoundTimerAudio(patch: { volume?: number }): Promise<SoundTimersSnapshot>;
  saveAlertVolume(volume: number): Promise<RedeemSnapshot>;
  shoutoutClipState(): Promise<ShoutoutClipState>;
  saveShoutoutClips(patch: Partial<ShoutoutClipSettings>): Promise<ShoutoutClipState>;
  testShoutoutClip(login: string): Promise<{ ok: boolean; message: string }>;
  saveShoutoutVolume(volume: number): Promise<number>;
  readTtsCardImage(): Promise<{ mime: string; bytes: Uint8Array } | null>;
  testSoundTimer(id: string): Promise<void>;
  skipAlert(): Promise<RedeemSnapshot>;
  clearAlerts(): Promise<RedeemSnapshot>;
  pickMediaFile(kind: "video" | "sound" | "image" | "clip" | "piper" | "voice" | "font"): Promise<string | null>;
  actionsState(): Promise<ActionsScreen>;
  eventAlerts(): Promise<AlertsFile | null>;
  alertOverlayStatus(): Promise<AlertOverlayStatus>;
  saveEventAlerts(file: AlertsFile): Promise<AlertsFile>;
  testEventAlert(draft: AlertDefinition): Promise<void>;
  actionsSetEnabled(enabled: boolean): Promise<ActionsScreen>;
  actionsSave(rules: EditorRule[]): Promise<ActionsScreen>;
  actionsPanic(): Promise<ActionsScreen>;
  actionsTest(rule: EditorRule): Promise<string>;
  actionsSkip(): Promise<void>;
  actionsClear(): Promise<void>;
  pickChatSound(): Promise<string | null>;
  readChatSound(filePath: string): Promise<Uint8Array>;
  saveChatPreset(preset: ChatOverlayStyle): Promise<ChatOverlayFile>;
  createChatPreset(name: string, basedOnId: string): Promise<ChatOverlayFile>;
  deleteChatPreset(id: string): Promise<ChatOverlayFile>;
  overlayLayoutState(): Promise<{ active: boolean }>;
  adoptOverlayLayout(presetId: string): Promise<{ active: boolean }>;
  overlayLayoutScreen(): Promise<OverlayLayoutScreen>;
  commitOverlayWidget(widgetId: string, transform: WidgetTransform): Promise<OverlayLayoutScreen>;
  previewOverlayWidget(widgetId: string, transform: WidgetTransform, live: boolean): Promise<void>;
  settleOverlayDrag(): Promise<void>;
  patchOverlayWidget(widgetId: string, patch: { locked?: boolean; hidden?: boolean }): Promise<OverlayLayoutScreen>;
  saveOverlayStack(order: { id: string; z: number }[]): Promise<OverlayLayoutScreen>;
  setOverlayCanvas(patch: OverlayCanvasPatch): Promise<OverlayLayoutScreen>;
  duplicateOverlayWidget(widgetId: string): Promise<OverlayLayoutScreen>;
  addOverlayWidget(type: string): Promise<OverlayLayoutScreen>;
  removeOverlayWidget(widgetId: string): Promise<OverlayLayoutScreen>;
  restoreOverlayWidget(widget: LayoutWidget): Promise<OverlayLayoutScreen>;
  saveOverlayWidgetSettings(widgetId: string, settings: Record<string, unknown>): Promise<OverlayLayoutScreen>;
  resetOverlayGoal(widgetId: string): Promise<OverlayLayoutScreen>;
  commandOverlayTimer(widgetId: string, command: "start" | "pause" | "reset"): Promise<void>;
  previewOverlayTest(kind: string, onStream: boolean): Promise<void>;
  previewOverlayAudio(on: boolean): Promise<void>;
  pressOverlayWidgetButton(widgetId: string, fieldId: string): Promise<void>;
  overlayWidgetLogs(): Promise<{ id: string; level: "info" | "warn" | "error"; message: string }[]>;
  pickOverlayMedia(kind: "image" | "video" | "sound"): Promise<{ mediaId: string } | null>;
  listFonts(): Promise<{ id: string; family: string; format: "ttf" | "otf" | "woff" | "woff2" }[]>;
  installFont(): Promise<{ id: string; family: string; format: "ttf" | "otf" | "woff" | "woff2" } | null>;
  inspectOverlayPackageFile(): Promise<PackageConfirmView | null>;
  inspectOverlayPackageFolder(): Promise<PackageConfirmView | null>;
  inspectOverlayPackageUrl(url: string, sha256: string): Promise<PackageConfirmView>;
  checkOverlayRegistries(): Promise<{ updates: RegistryUpdate[]; notice: string }>;
  reviewOverlayRegistryPackage(packageId: string): Promise<PackageConfirmView>;
  acceptOverlayPackage(token: string, acknowledged: boolean): Promise<OverlayLayoutScreen>;
  cancelOverlayPackage(token: string): Promise<void>;
  addOverlayPackage(packageId: string, version: string): Promise<OverlayLayoutScreen>;
  exportOverlayWidgetPackage(widgetId: string): Promise<{ saved: boolean } | null>;
  layoutExportFonts(): Promise<{ id: string; family: string }[]>;
  exportOverlayLayoutPackage(includeFonts?: boolean): Promise<{ saved: boolean } | null>;
  showOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen>;
  copyOverlayLayout(): Promise<OverlayLayoutScreen>;
  overlayKeyedUrls(): Promise<OverlayKeyedPages>;
  rotateOverlayAuth(): Promise<void>;
  saveOverlayScenes(patch: { defaultLayoutId?: string; transition?: "cut" | "fade"; fadeMs?: number; map?: SceneBinding[] }): Promise<OverlayLayoutScreen>;
  setOverlayPrimary(layoutId: string, platform: "twitch" | "youtube" | "kick" | "rumble"): Promise<OverlayLayoutScreen>;
  useOverlayPositionEverywhere(widgetId: string): Promise<OverlayLayoutScreen>;
  obsConnection(): Promise<ObsConnectionPublic>;
  saveObsConnection(patch: { host?: string; port?: number; password?: string; connect?: boolean; allowRemote?: boolean }): Promise<ObsConnectionPublic>;
  ttsState(): Promise<TtsPanel>;
  ttsCommand(command: string, id?: string): Promise<TtsPanel>;
  ttsInject(payload: { platform?: string; user?: string; text?: string }): Promise<TtsPanel>;
  ttsLibrary(op: string, id?: string): Promise<TtsPanel>;
  characterVoice(op: "list" | "rescan" | "open-folder" | "import" | "install" | "repair" | "cancel-install" | "remove-runtime" | "use-base-models" | "preview", payload?: { voiceId?: string; pitch?: number; lengthScale?: number | null; text?: string; voice?: string; profileVoice?: string; modelPath?: string }): Promise<TtsPanel>;
  saveTtsSettings(patch: {
    baseUrl?: string;
    shortcuts?: boolean;
    mode?: "builtin" | "external";
    piperBin?: string;
    modelPath?: string;
    speakerName?: string;
    lengthScale?: number;
    noiseScale?: number;
    noiseW?: number;
    sentenceSilence?: number;
    cardFontId?: string;
    cardSmoothing?: boolean;
    cardImagePath?: string;
    cardX?: number;
    cardY?: number;
    cardWidth?: number;
    cardFontSize?: number;
    cardColor?: string;
    cardAlign?: "left" | "center" | "right";
    cardTextX?: number;
    cardTextY?: number;
    cardTextWidth?: number;
    cardShow?: boolean;
    cardNameLayout?: BuiltinTtsSettings["cardNameLayout"];
    cardNameColor?: string;
    cardNameSize?: number;
    cardPlate?: boolean;
    cardPlateFill?: string;
    cardPlateBorder?: string;
    cardPlateBorderWidth?: number;
    cardPlatePadding?: number;
    cardPlateMaxWidth?: number;
    cardPlateOpacity?: number;
    cardPlateRadius?: number;
    cardWidthMode?: BuiltinTtsSettings["cardWidthMode"];
    cardOutline?: boolean;
    cardOutlineColor?: string;
    cardOutlineWidth?: number;
    cardInset?: boolean;
    cardInsetColor?: string;
    cardInsetWidth?: number;
    cardShadow?: BuiltinTtsSettings["cardShadow"];
    cardShadowColor?: string;
    cardShadowOffset?: number;
    cardBadge?: boolean;
    cardBadgeTwitch?: string;
    cardBadgeYoutube?: string;
    cardBadgeKick?: string;
    cardBadgeTest?: string;
    cardBadgeSize?: number;
    cardBadgeColor?: string;
    cardProgress?: boolean;
    cardProgressFill?: string;
    cardProgressTrack?: string;
    cardProgressHeight?: number;
    cardLineHeight?: number;
    cardMotion?: boolean;
    cardMotionStyle?: BuiltinTtsSettings["cardMotionStyle"];
    outputDeviceId?: string;
    pronunciations?: { from: string; to: string }[];
    maxChars?: number;
    maxQueue?: number;
    cooldownMs?: number;
    blockedWords?: string[];
    events?: boolean;
    eventKinds?: string[];
    readSubMessage?: boolean;
    dismissedBuiltinBanner?: boolean;
    bitsMin?: number;
    superChatMin?: number;
    giftWindowSec?: number;
    raidDelaySec?: number;
    volume?: number;
    gainDb?: number;
    userCooldownMs?: number;
    commandAudience?: "everyone" | "subs" | "vips" | "mods";
    engine?: "piper" | "system" | "espeak";
    blockedUsers?: string[];
    scalesCustom?: boolean;
    templates?: BuiltinTtsSettings["templates"];
    triggerPlatforms?: BuiltinTtsSettings["triggerPlatforms"];
    characterVoice?: string;
    characterPitch?: number;
    characterLengthScale?: number | null;
    characterIndexRate?: number;
    characterDevice?: BuiltinTtsSettings["characterDevice"];
    characterVoicesDir?: string;
    characterVoiceEngineEnabled?: boolean;
    characterVoicePrecision?: BuiltinTtsSettings["characterVoicePrecision"];
  }): Promise<TtsPanel>;
  botState(): Promise<BotSnapshot>;
  botLogin(): Promise<BotSnapshot>;
  botLogout(): Promise<BotSnapshot>;
  botSaveCommand(command: unknown): Promise<BotSnapshot>;
  botDeleteCommand(id: string): Promise<BotSnapshot>;
  botSaveTimer(timer: unknown): Promise<BotSnapshot>;
  botDeleteTimer(id: string): Promise<BotSnapshot>;
  botSaveFilters(filters: unknown): Promise<BotSnapshot>;
  botSaveRegulars(logins: unknown): Promise<BotSnapshot>;
  /** The shared blocked-word list. Loading folds in any older Bot, Speech, and Ask lists. */
  blockedWords(): Promise<SharedBlockedWords>;
  saveBlockedWords(shared: SharedBlockedWords): Promise<SharedBlockedWords>;
  botSaveExtras(patch: unknown): Promise<BotSnapshot>;
  botSaveHook(hook: unknown): Promise<BotSnapshot>;
  botDeleteHook(id: string): Promise<BotSnapshot>;
  botTestHook(id: string): Promise<{ ok: boolean; status: number; ms: number; detail: string }>;
  botLink(): Promise<{ mode: "embedded" | "server"; serverUrl: string; tokenSet: boolean }>;
  saveBotLink(patch: { mode: "embedded" | "server"; serverUrl: string; adminToken?: string }): Promise<{ mode: "embedded" | "server"; serverUrl: string; tokenSet: boolean }>;
  botExport(): Promise<unknown>;
  /** The canonical export (#713): serialized JSON and a Markdown summary, ready to download. */
  botExportCanonical(): Promise<{ json: string; summary: string }>;
  botYoutubeLogin(): Promise<BotSnapshot>;
  botYoutubeLogout(): Promise<BotSnapshot>;
  botYoutubeCancel(): Promise<BotSnapshot>;
  botSaveAccounts(patch: { twitch?: "channel" | "bot"; youtube?: "channel" | "bot"; youtubeApiPoll?: boolean }): Promise<BotSnapshot>;
  botSaveGoogleClient(patch: { clientId?: string; clientSecret?: string }): Promise<BotSnapshot>;
  youtubeDeskState(): Promise<YoutubeDeskState>;
  youtubeConnect(): Promise<YoutubeDeskState>;
  youtubeCancel(): Promise<YoutubeDeskState>;
  youtubeLogout(): Promise<YoutubeDeskState>;
  /** The explicit allow-uploads connect (#433). Only this requests the upload scope. */
  youtubeAllowUploads(): Promise<YoutubeDeskState>;
  kickDeskState(): Promise<KickDeskState>;
  kickConnect(): Promise<KickDeskState>;
  kickCancel(): Promise<void>;
  kickLogout(): Promise<KickDeskState>;
  kickSaveClient(patch: { clientId?: string; clientSecret?: string }): Promise<KickDeskState>;
  kickSaveRelay(patch: { secret?: string }): Promise<KickDeskState>;
  rumbleDeskState(): Promise<RumbleDeskState>;
  rumbleSaveApi(patch: { url?: string }): Promise<RumbleDeskState>;
  rumbleClearApi(): Promise<RumbleDeskState>;
  mcpState(): Promise<McpPublicState>;
  /** The non-secret values the client-config copy needs: the bound port and the bundled shim's path. */
  mcpClientInfo(): Promise<{ port: number; shimPath: string }>;
  mcpSetEnabled(enabled: boolean): Promise<McpPublicState>;
  /** The secret is in this result only. It is not written to disk and is not returned again. */
  mcpGenerate(label: string): Promise<{ secret: string; state: McpPublicState }>;
  mcpRevoke(id: string): Promise<McpPublicState>;
  mcpSetGrants(id: string, patch: Partial<McpGrants>): Promise<McpPublicState>;
  mcpSetOptOut(id: string, patch: Partial<McpOptOut>): Promise<McpPublicState>;
  /** When this token stops working, in ms since the epoch. null takes the expiry off. */
  mcpSetExpiry(id: string, expiresAt: number | null): Promise<McpPublicState>;
  /** The two per-token allowances. Only Settings writes them; no tool can read or change them. */
  mcpSetAllow(id: string, patch: Partial<McpAllow>): Promise<McpPublicState>;
  mcpAudit(): Promise<McpAuditView[]>;
  mcpAuditClear(): Promise<McpAuditView[]>;
  /** null when the save dialog was cancelled. The entries never leave the main process to be saved. */
  mcpAuditExport(): Promise<{ saved: boolean } | null>;
  /** One support bundle of every audit surface. Assembled and saved in main; null when cancelled. */
  diagnosticsExport(): Promise<{ saved: boolean } | null>;
  /** The sentence in the confirmation window. Empty when this page is not that window. */
  mcpConfirmRead(): Promise<string>;
  mcpConfirmAnswer(answer: "allow" | "deny"): Promise<void>;
  askScreen(): Promise<AskScreen>;
  askCreate(): Promise<AskScreen>;
  askSave(profile: AskProfile): Promise<AskScreen>;
  askDelete(id: string): Promise<AskScreen>;
  /** Empty key clears the saved key. The key is not returned. */
  askSetKey(id: string, key: string): Promise<AskScreen>;
  /** Empty secret clears the saved webhook secret. The secret is not returned. */
  askSetHook(id: string, secret: string): Promise<AskScreen>;
  askTest(id: string, question: string, personaId?: string): Promise<AskScreen>;
  /** `clear` wipes the rolling log and the saved facts. `facts` replaces the saved facts. */
  askMemory(id: string, action: "clear" | "facts", facts?: string[]): Promise<AskScreen>;
  /** The preview has no secret. The desk keeps that value until Accept or Discard. */
  askImportPreview(config: string, persona: string): Promise<AskImportView>;
  askImportAccept(): Promise<AskScreen>;
  askImportDiscard(): Promise<AskScreen>;
  /** File text, or null when the dialog is cancelled. The caller drops the text after preview. */
  askPick(): Promise<string | null>;
  pollsState(): Promise<PollScreen>;
  pollsStart(draft: PollDraft): Promise<PollScreen>;
  pollsEnd(): Promise<PollScreen>;
  pollsCancel(): Promise<PollScreen>;
  pollsAnnounce(on: boolean): Promise<PollScreen>;
  pollsShowGraph(on: boolean): Promise<PollScreen>;
  pollsGraphStyle(style: string): Promise<PollScreen>;
  pollsRerun(id: string): Promise<PollScreen>;
  /** Start a highlights run on a recording. Resolves with the run's id once the run is created; the run keeps going and its state is read back through the list. */
  highlightsStartRun(sourcePath: string): Promise<string>;
  /** Start a highlights run from an archived session (#443 CP-4). Resolves with the run's id; the session must already be bound to a VOD. */
  highlightsStartSession(sessionId: string): Promise<string>;
  /**
   * Start a compilation from any mix of recordings and archived sessions (#753 MS-6).
   * Resolves with the new run's id. A duplicate VOD refuses unless
   * `confirmDuplicateVod` is true.
   */
  highlightsStartCompilation(input: CompilationStartInput): Promise<string>;
  /** Assemble a new compilation from selected pool entries (Doors A/B, #753 MS-6). Resolves with the new run's id. */
  highlightsAssemble(input: { entryIds: string[] }): Promise<string>;
  /** The compilation pool's read model: entries with availability, collections, runs, and sessions. */
  highlightsPoolMaterial(): Promise<PoolMaterial>;
  /** The Door A checkbox state for one run, derived from its live pool entries. */
  highlightsPoolState(runId: string): Promise<PoolRunState>;
  /** Save the run's current picks into the pool, tagged with the confirmed collection ids. */
  highlightsPoolSave(runId: string, collectionIds?: string[]): Promise<{ saved: number }>;
  /** Remove every pool entry saved from a run. */
  highlightsPoolRemoveRun(runId: string): Promise<void>;
  /** Remove one pool entry. */
  highlightsPoolDeleteEntry(poolId: string): Promise<void>;
  /** Create a named pool collection. */
  highlightsPoolCreateCollection(name: string): Promise<PoolCollection>;
  /** Rename a pool collection. */
  highlightsPoolRenameCollection(collectionId: string, name: string): Promise<void>;
  /** Delete a pool collection; its entries become Unsorted. */
  highlightsPoolDeleteCollection(collectionId: string): Promise<void>;
  /** Replace one pool entry's collection tags. */
  highlightsPoolSetEntryCollections(poolId: string, collectionIds: string[]): Promise<void>;
  /** Cut a file pool entry's range into the pool media dir so it survives its recording. */
  highlightsPoolMakeSelfContained(poolId: string): Promise<PoolEntry>;
  /** Stably reorder a run's picks by each pick's source stream date, and save it. */
  highlightsOrderByStreamDate(runId: string): Promise<HighlightsSelection>;
  /** Save (or clear) a run's soft target duration override, in minutes. */
  highlightsReviewTarget(runId: string, minutes: number | null): Promise<HighlightsReviewView>;
  /** The transcription setup row's live state. `hasToken` only; the token never comes back. */
  highlightsTranscriptionState(): Promise<TranscriptionSetupState>;
  /** The latest setup progress line while `highlightsTranscriptionSetup` is in flight. */
  highlightsTranscriptionProgress(): Promise<TranscriptionSetupProgressView>;
  /** Install the pinned environment and fetch the selected model, now. Idempotent. */
  highlightsTranscriptionSetup(): Promise<TranscriptionSetupResult>;
  /** Save the optional Hugging Face token. Empty clears it. The value is never returned. */
  highlightsTranscriptionToken(token: string): Promise<TranscriptionSetupState>;
  highlightsListRuns(): Promise<HighlightsRunView[]>;
  highlightsGetRun(runId: string): Promise<HighlightsRunView>;
  highlightsCancelRun(runId: string): Promise<HighlightsRunView>;
  /** Re-run the step a failed or interrupted run stopped on, then continue. */
  highlightsRetryRun(runId: string): Promise<HighlightsRunView>;
  /**
   * The explicit script-picker fallback (#938): re-open and run the scan and
   * shortlist steps an LLM-first run skipped. Offered only after a model
   * failure; never taken automatically.
   */
  highlightsRunScriptPicker(runId: string): Promise<HighlightsRunView>;
  /** Remove a terminal run's directory and manifest. Cancel a running run first. */
  highlightsDiscardRun(runId: string): Promise<void>;
  /** Video files in the remembered recordings folder, plus a note when it cannot be read. */
  highlightsSources(): Promise<HighlightsSourceListing>;
  /** Probe selected recordings' lengths, in seconds, for the picker footer (#753 MS-6). */
  highlightsSourceDurations(paths: string[]): Promise<Record<string, number>>;
  /** The "Past streams" group (#443 CP-6): archived sessions with resolved bindings, and whether clips can be made right now. */
  highlightsSessions(): Promise<HighlightsSessionsListing>;
  /** Native folder dialog. The chosen path is not saved here; the caller saves it. */
  highlightsPickFolder(purpose?: "source" | "export"): Promise<string | null>;
  /** A finished run's shortlist, with transcript excerpts and cached frames. */
  highlightsCandidates(runId: string): Promise<HighlightsCandidatesView>;
  /** The picks saved on disk. An empty selection when the run has none yet. */
  highlightsSelection(runId: string): Promise<HighlightsSelection>;
  /** Replace the ordered picks. The main process stamps `updatedAt`. */
  highlightsSaveSelection(runId: string, input: { picks: HighlightPick[] }): Promise<HighlightsSelection>;
  /** Usable Ask connections, as summaries. No key or endpoint ever reaches the window. */
  highlightsConnections(): Promise<HighlightsConnectionSummary[]>;
  /**
   * The model IDs a connection's provider offers, for the Model field's
   * suggestions. Empty while the provider has not answered and when it did
   * not; never an error. No key or endpoint ever reaches the window.
   */
  highlightsModels(connectionId: string): Promise<string[]>;
  /** The model drafts saved on the run. A missing file is an empty proposal. */
  highlightsProposal(runId: string): Promise<HighlightsProposal>;
  /**
   * Run the selection step with the brain it is set to. A model proposes the
   * starting picks from the run's shortlist; the person's agent parks the run
   * and the result says so; none refuses.
   */
  highlightsProposeSelection(runId: string): Promise<ProposeSelectionOutcome>;
  /** Run the titling step with the brain it is set to: a model drafts titles and thumbnail lines from the current picks, the person's agent parks the run, and none refuses. */
  highlightsDraftTitles(runId: string): Promise<DraftTitlesOutcome>;
  /** The review screen's view: state, previews, outputs, and thumbnails. */
  highlightsReview(runId: string): Promise<HighlightsReviewView>;
  /** Move the run to `in-review` and render its previews. */
  highlightsReviewStart(runId: string, lines?: { reelTitleLine?: string; vodTitle?: string; vodTitleLine?: string }): Promise<HighlightsReviewView>;
  /** Approve the cut and run the final render. */
  highlightsReviewApprove(runId: string): Promise<HighlightsReviewView>;
  /** Reject the cut, returning the run to `draft`. */
  highlightsReviewReject(runId: string): Promise<HighlightsReviewView>;
  /** Re-run the final render from `approved` (a retry after a failed render). */
  highlightsReviewRender(runId: string): Promise<HighlightsReviewView>;
  /** Read a preview or reel file's bytes for playback. */
  highlightsMediaRead(runId: string, fileName: string): Promise<{ mime: string; bytes: Uint8Array } | null>;
  /** Generate the two thumbnail options from the title lines and an optional logo. */
  highlightsThumbnailGenerate(runId: string, input: { reelTitleLine: string; vodTitleLine: string; vodTitle?: string; logoPath?: string }): Promise<HighlightsReviewView>;
  /**
   * Render the designer's live preview (#913 PR 2): the draft profile's ops
   * over one of the run's own cached frames. `frameFile` is a basename in the
   * run's `frames/` folder; main refuses anything else.
   */
  highlightsThumbnailPreview(runId: string, input: { profile: ThumbnailStyleProfile; format: ThumbnailFormat; lines: { title: string; subtitle: string }; frameFile: string }): Promise<{ mime: string; bytes: Uint8Array }>;
  /** Persist the chosen thumbnail option. */
  highlightsThumbnailChoose(runId: string, option: "option-a" | "option-b"): Promise<HighlightsReviewView>;
  /** Persist the distinct VOD-thumbnail pick (#433), per source for a compilation (#753 MS-7). */
  highlightsThumbnailChooseVod(runId: string, option: "option-a" | "option-b", sourceKey?: string): Promise<HighlightsReviewView>;
  /** Copy a rendered run's bundle into the saved export folder. The run directory is only read. */
  highlightsExport(runId: string): Promise<HighlightsExportResult>;
  /** Publish a rendered run's reel to YouTube through the user's own connection (#433). */
  highlightsPublish(runId: string): Promise<HighlightsPublishResult>;
  /** Show one exported bundle (by its folder name) in the OS file manager. */
  highlightsReveal(runId: string, bundleName: string): Promise<void>;
  /** Cantrip hosting connect state, and the plan when linked. */
  cantripStatus(): Promise<CantripStatus>;
  /** Start the device grant. The optional label is for tests and development. */
  cantripBeginConnect(installLabel?: string): Promise<CantripStatus>;
  /** Stop waiting for approval. Nothing is saved. */
  cantripCancelConnect(): Promise<CantripStatus>;
  /** Remove the local Cantrip grant. No server call. */
  cantripDisconnect(): Promise<CantripStatus>;
  /** Clear the one-shot notice. */
  cantripDismissNotice(): Promise<CantripStatus>;
  /** Prepare a hosted file-source run: create the parked run, prep, and quote. */
  cantripPrepareHosted(input: HostedPrepareInput): Promise<HostedQuoteView>;
  /** Confirm the quote: submit, upload the bundles, poll, and ingest candidates. */
  cantripConfirmHosted(runId: string): Promise<HighlightsRunView>;
  /** Abandon a prepared hosted run and discard it. */
  cantripAbandonHosted(runId: string): Promise<void>;
  /** The convert confirm's data: already-debited counts on the current job view. */
  cantripConvertPreview(runId: string): Promise<HostedConvertPreview>;
  /** Convert a hosted run to a local one and resume it through the local runner. */
  cantripConvertHosted(runId: string): Promise<HighlightsRunView>;
  /** Wave 5.6: keep a saved pool moment on the Cantrip shelf, idempotently. */
  cantripPoolKeep(entryRef: string): Promise<CantripPoolKeepResult>;
  /** Wave 5.6: run a pool metadata sync now. */
  cantripPoolSync(): Promise<void>;
}
