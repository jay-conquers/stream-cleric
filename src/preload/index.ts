import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { brand } from "../shared/brand";
import type { StreamClericApi } from "../shared/api";
import { plainIpcError } from "../shared/ipc-error";
import type { AppEvent } from "../shared/types";

/** Every desk call goes through here so a settings or login failure shows its sentence, not Electron's wrapper. */
function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args).then(
    (value) => value as T,
    (err: unknown) => Promise.reject(new Error(plainIpcError(err, "That did not work."))),
  );
}

/** Paint before the page script so a saved light theme does not flash the navy desk. */
function paintSavedTheme(): void {
  try {
    const theme = ipcRenderer.sendSync("app:resolved-theme");
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  } catch {
    // The desk applies the saved appearance once settings load.
  }
}

paintSavedTheme();

ipcRenderer.on("app:theme", (_event, theme: unknown) => {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
});

/** Pages subscribe once they can ask about a dirty draft. Before that, closing is allowed. */
const closeListeners = new Set<() => void>();
ipcRenderer.on("app:confirm-close", () => {
  if (closeListeners.size === 0) {
    ipcRenderer.send("app:close-answer", "close");
    return;
  }
  try {
    for (const listener of closeListeners) listener();
  } catch {
    ipcRenderer.send("app:close-answer", "close");
  }
});

const api: StreamClericApi = {
  getSnapshot: () => invoke("app:snapshot"),
  onEvent: (listener) => {
    const wrapped = (_event: IpcRendererEvent, payload: AppEvent) => listener(payload);
    ipcRenderer.on("app:event", wrapped);
    return () => ipcRenderer.removeListener("app:event", wrapped);
  },
  sendChat: (text, destinations) => invoke("app:send-chat", text, destinations),
  moderate: (command) => invoke("app:moderate", command),
  pinTwitchMessage: (messageId, durationSeconds) => invoke("app:pin-twitch-message", messageId, durationSeconds),
  unpinTwitchMessage: (messageId) => invoke("app:unpin-twitch-message", messageId),
  refreshTwitchPin: () => invoke("app:refresh-twitch-pin"),
  refreshUnbanRequests: () => invoke("app:refresh-unban-requests"),
  resolveUnbanRequest: (requestId, decision, resolutionText) => invoke("app:resolve-unban-request", requestId, decision, resolutionText),
  refreshChatSettings: () => invoke("app:refresh-chat-settings"),
  updateChatSettings: (patch) => invoke("app:update-chat-settings", patch),
  setShieldMode: (active) => invoke("app:set-shield-mode", active),
  refreshBlockedTerms: () => invoke("app:refresh-blocked-terms"),
  addBlockedTerm: (text) => invoke("app:add-blocked-term", text),
  removeBlockedTerm: (termId) => invoke("app:remove-blocked-term", termId),
  mentions: (query) => invoke("app:mentions", query),
  searchCategories: (query, platform) => invoke("app:search-categories", query, platform),
  updateStream: (update) => invoke("app:update-stream", update),
  updateStreams: (request) => invoke("app:update-streams", request),
  kickStream: () => invoke("app:kick-stream"),
  updateSettings: (patch) => invoke("app:update-settings", patch),
  flushSettings: (patch) => {
    try {
      ipcRenderer.sendSync("app:flush-settings", patch);
    } catch (err) {
      throw new Error(plainIpcError(err, "Could not save settings."));
    }
  },
  onConfirmClose: (listener) => {
    closeListeners.add(listener);
    return () => closeListeners.delete(listener);
  },
  answerClose: (decision) => {
    ipcRenderer.send("app:close-answer", decision);
  },
  updateScreen: () => invoke("app:update-screen"),
  updateCheck: () => invoke("app:update-check"),
  updateDownload: () => invoke("app:update-download"),
  updateRestart: () => invoke("app:update-restart"),
  setUpdateCheck: (on) => invoke("app:update-auto", on),
  startLogin: () => invoke("app:login"),
  allowOptionalCount: (which) => invoke("app:allow-optional-count", which),
  cancelLogin: () => invoke("app:cancel-login"),
  logout: () => invoke("app:logout"),
  openExternal: (url) => invoke("app:open-external", url),
  openChatLink: (url) => invoke("app:open-chat-link", url),
  setAlwaysOnTop: (value) => invoke("app:always-on-top", value),
  refreshRedeems: () => invoke("app:redeems-refresh"),
  saveRedeem: (mapping) => invoke("app:redeems-save", mapping),
  createReward: (title, cost, extras) => invoke("app:redeems-create", title, cost, extras),
  updateReward: (rewardId, patch) => invoke("app:redeems-update", rewardId, patch),
  deleteReward: (rewardId, title) => invoke("app:redeems-delete", rewardId, title),
  restoreHiddenReward: (rewardId) => invoke("app:redeems-restore", rewardId),
  importTwitchPreview: () => invoke("app:import-twitch"),
  importAccount: (secret) => invoke("app:import-account", secret),
  importPreview: (payload) => invoke("app:import-preview", payload),
  importApply: (payload) => invoke("app:import-apply", payload),
  testRedeem: (rewardId, mapping) => invoke("app:redeems-test", rewardId, mapping),
  soundTimersState: () => invoke("app:sound-timers-state"),
  saveSoundTimer: (input) => invoke("app:sound-timers-save", input),
  deleteSoundTimer: (id) => invoke("app:sound-timers-delete", id),
  saveSoundTimerAudio: (patch) => invoke("app:sound-timers-audio", patch),
  saveAlertVolume: (volume) => invoke("app:alert-volume", volume),
  shoutoutClipState: () => invoke("app:shoutout-clips"),
  saveShoutoutClips: (patch) => invoke("app:shoutout-clips-save", patch),
  testShoutoutClip: (login) => invoke("app:shoutout-clips-test", login),
  saveShoutoutVolume: (volume) => invoke("app:shoutout-volume", volume),
  readTtsCardImage: () => invoke("app:tts-card-image"),
  testSoundTimer: (id) => invoke("app:sound-timers-test", id),
  skipAlert: () => invoke("app:redeems-skip"),
  clearAlerts: () => invoke("app:redeems-clear"),
  pickMediaFile: (kind) => invoke("app:pick-media", kind),
  actionsState: () => invoke("app:actions-state"),
  eventAlerts: () => invoke("app:event-alerts"),
  alertOverlayStatus: () => invoke("app:alert-overlay"),
  saveEventAlerts: (file) => invoke("app:event-alerts-save", file),
  testEventAlert: (draft) => invoke("app:event-alerts-test", draft),
  actionsSetEnabled: (enabled) => invoke("app:actions-enabled", enabled),
  actionsSave: (rules) => invoke("app:actions-save", rules),
  actionsPanic: () => invoke("app:actions-panic"),
  actionsTest: (rule) => invoke("app:actions-test", rule),
  actionsSkip: () => invoke("app:actions-skip"),
  actionsClear: () => invoke("app:actions-clear"),
  pickChatSound: () => invoke("app:chat-sound-pick"),
  readChatSound: (filePath) => invoke("app:chat-sound-read", filePath),
  saveChatPreset: (preset) => invoke("app:chat-overlay-save", preset),
  createChatPreset: (name, basedOnId) => invoke("app:chat-overlay-create", name, basedOnId),
  deleteChatPreset: (id) => invoke("app:chat-overlay-delete", id),
  overlayLayoutState: () => invoke("app:overlay-layout-state"),
  adoptOverlayLayout: (presetId) => invoke("app:overlay-layout-adopt", presetId),
  overlayLayoutScreen: () => invoke("app:overlay-layout-screen"),
  commitOverlayWidget: (widgetId, transform) => invoke("app:overlay-layout-commit", widgetId, transform),
  previewOverlayWidget: (widgetId, transform, live) => invoke("app:overlay-layout-preview", widgetId, transform, live),
  settleOverlayDrag: () => invoke("app:overlay-layout-settle"),
  patchOverlayWidget: (widgetId, patch) => invoke("app:overlay-layout-presence", widgetId, patch),
  saveOverlayStack: (order) => invoke("app:overlay-layout-stack", order),
  setOverlayCanvas: (patch) => invoke("app:overlay-layout-canvas", patch),
  duplicateOverlayWidget: (widgetId) => invoke("app:overlay-layout-duplicate", widgetId),
  addOverlayWidget: (type) => invoke("app:overlay-layout-add", type),
  removeOverlayWidget: (widgetId) => invoke("app:overlay-layout-remove", widgetId),
  restoreOverlayWidget: (widget) => invoke("app:overlay-layout-restore", widget),
  saveOverlayWidgetSettings: (widgetId, settings) => invoke("app:overlay-layout-settings", widgetId, settings),
  resetOverlayGoal: (widgetId) => invoke("app:overlay-layout-goal-reset", widgetId),
  commandOverlayTimer: (widgetId, command) => invoke("app:overlay-layout-timer", widgetId, command),
  previewOverlayTest: (kind, onStream) => invoke("app:overlay-layout-preview-test", kind, onStream),
  previewOverlayAudio: (on) => invoke("app:overlay-preview-audio", on),
  pressOverlayWidgetButton: (widgetId, fieldId) => invoke("app:overlay-widget-button", widgetId, fieldId),
  overlayWidgetLogs: () => invoke("app:overlay-widget-logs"),
  pickOverlayMedia: (kind) => invoke("app:overlay-layout-media", kind),
  listFonts: () => invoke("app:fonts"),
  installFont: () => invoke("app:font-install"),
  inspectOverlayPackageFile: () => invoke("app:overlay-package-file"),
  inspectOverlayPackageFolder: () => invoke("app:overlay-package-folder"),
  inspectOverlayPackageUrl: (url, sha256) => invoke("app:overlay-package-url", url, sha256),
  checkOverlayRegistries: () => invoke("app:overlay-registry-check"),
  reviewOverlayRegistryPackage: (packageId) => invoke("app:overlay-registry-review", packageId),
  acceptOverlayPackage: (token, acknowledged) => invoke("app:overlay-package-accept", token, acknowledged),
  cancelOverlayPackage: (token) => invoke("app:overlay-package-cancel", token),
  addOverlayPackage: (packageId, version) => invoke("app:overlay-package-add", packageId, version),
  exportOverlayWidgetPackage: (widgetId) => invoke("app:overlay-package-export-widget", widgetId),
  layoutExportFonts: () => invoke("app:overlay-package-export-fonts"),
  exportOverlayLayoutPackage: (includeFonts) => invoke("app:overlay-package-export-layout", includeFonts === true),
  showOverlayLayout: (layoutId) => invoke("app:overlay-layout-show", layoutId),
  copyOverlayLayout: () => invoke("app:overlay-layout-copy"),
  overlayKeyedUrls: () => invoke("app:overlay-keyed-urls"),
  rotateOverlayAuth: () => invoke("app:overlay-auth-rotate"),
  saveOverlayScenes: (patch) => invoke("app:overlay-layout-scenes", patch),
  setOverlayPrimary: (layoutId, platform) => invoke("app:overlay-layout-primary", layoutId, platform),
  useOverlayPositionEverywhere: (widgetId) => invoke("app:overlay-layout-everywhere", widgetId),
  obsConnection: () => invoke("app:obs-connection"),
  saveObsConnection: (patch) => invoke("app:obs-connection-save", patch),
  ttsState: () => invoke("app:tts-state"),
  ttsCommand: (command, id) => invoke("app:tts-command", command, id),
  ttsInject: (payload) => invoke("app:tts-inject", payload),
  ttsLibrary: (op, id) => invoke("app:tts-library", op, id),
  saveTtsSettings: (patch) => invoke("app:tts-settings", patch),
  characterVoice: (op, payload) => invoke("app:character-voice", op, payload),
  botState: () => invoke("app:bot-state"),
  botLogin: () => invoke("app:bot-login"),
  botLogout: () => invoke("app:bot-logout"),
  botSaveCommand: (command) => invoke("app:bot-command", command),
  botDeleteCommand: (id) => invoke("app:bot-command-delete", id),
  botSaveTimer: (timer) => invoke("app:bot-timer", timer),
  botDeleteTimer: (id) => invoke("app:bot-timer-delete", id),
  botSaveFilters: (filters) => invoke("app:bot-filters", filters),
  botSaveRegulars: (logins) => invoke("app:bot-regulars", logins),
  blockedWords: () => invoke("app:blocked-words"),
  saveBlockedWords: (shared) => invoke("app:blocked-words-save", shared),
  botSaveExtras: (patch) => invoke("app:bot-extras", patch),
  botSaveHook: (hook) => invoke("app:bot-hook", hook),
  botDeleteHook: (id) => invoke("app:bot-hook-delete", id),
  botTestHook: (id) => invoke("app:bot-hook-test", id),
  botImportSe: (jwt) => invoke("app:bot-import-se", jwt),
  botImportJson: (payload) => invoke("app:bot-import-json", payload),
  botLink: () => invoke("app:bot-link"),
  saveBotLink: (patch) => invoke("app:bot-link-save", patch),
  botExport: () => invoke("app:bot-export"),
  botExportCanonical: () => invoke("app:bot-export-canonical"),
  botYoutubeLogin: () => invoke("app:bot-youtube-login"),
  botYoutubeLogout: () => invoke("app:bot-youtube-logout"),
  botYoutubeCancel: () => invoke("app:bot-youtube-cancel"),
  botSaveAccounts: (patch) => invoke("app:bot-accounts", patch),
  botSaveGoogleClient: (patch) => invoke("app:bot-google-client", patch),
  youtubeDeskState: () => invoke("app:youtube-desk"),
  youtubeConnect: () => invoke("app:youtube-connect"),
  youtubeCancel: () => invoke("app:youtube-cancel"),
  youtubeLogout: () => invoke("app:youtube-logout"),
  youtubeAllowUploads: () => invoke("app:youtube-allow-uploads"),
  kickDeskState: () => invoke("app:kick-desk"),
  kickConnect: () => invoke("app:kick-connect"),
  kickCancel: () => invoke("app:kick-cancel"),
  kickLogout: () => invoke("app:kick-logout"),
  kickSaveClient: (patch) => invoke("app:kick-client", patch),
  kickSaveRelay: (patch) => invoke("app:kick-relay", patch),
  rumbleDeskState: () => invoke("app:rumble-desk"),
  rumbleSaveApi: (patch) => invoke("app:rumble-api", patch),
  rumbleClearApi: () => invoke("app:rumble-clear"),
  mcpState: () => invoke("app:mcp-state"),
  mcpClientInfo: () => invoke("app:mcp-client-info"),
  mcpSetEnabled: (enabled) => invoke("app:mcp-enabled", enabled),
  mcpGenerate: (label) => invoke("app:mcp-generate", label),
  mcpRevoke: (id) => invoke("app:mcp-revoke", id),
  mcpSetGrants: (id, patch) => invoke("app:mcp-grants", id, patch),
  mcpSetOptOut: (id, patch) => invoke("app:mcp-opt-out", id, patch),
  mcpSetExpiry: (id, expiresAt) => invoke("app:mcp-expiry", id, expiresAt),
  mcpSetAllow: (id, patch) => invoke("app:mcp-allow", id, patch),
  mcpAudit: () => invoke("app:mcp-audit"),
  mcpAuditClear: () => invoke("app:mcp-audit-clear"),
  mcpAuditExport: () => invoke("app:mcp-audit-export"),
  diagnosticsExport: () => invoke("app:diagnostics-export"),
  mcpConfirmRead: () => invoke("app:mcp-confirm-read"),
  mcpConfirmAnswer: (answer) => invoke("app:mcp-confirm-answer", answer),
  askScreen: () => invoke("app:ask-screen"),
  askCreate: () => invoke("app:ask-create"),
  askSave: (profile) => invoke("app:ask-save", profile),
  askDelete: (id) => invoke("app:ask-delete", id),
  askSetKey: (id, key) => invoke("app:ask-key", id, key),
  askSetHook: (id, secret) => invoke("app:ask-hook", id, secret),
  askTest: (id, question, personaId) => invoke("app:ask-test", id, question, personaId),
  askMemory: (id, action, facts) => invoke("app:ask-memory", id, action, facts),
  askImportPreview: (config, persona) => invoke("app:ask-import-preview", config, persona),
  askImportAccept: () => invoke("app:ask-import-accept"),
  askImportDiscard: () => invoke("app:ask-import-discard"),
  askPick: () => invoke("app:ask-pick"),
  pollsState: () => invoke("app:polls-state"),
  pollsStart: (draft) => invoke("app:polls-start", draft),
  pollsEnd: () => invoke("app:polls-end"),
  pollsCancel: () => invoke("app:polls-cancel"),
  pollsAnnounce: (on) => invoke("app:polls-announce", on),
  pollsShowGraph: (on) => invoke("app:polls-show-graph", on),
  pollsGraphStyle: (style) => invoke("app:polls-graph-style", style),
  pollsRerun: (id) => invoke("app:polls-rerun", id),
  highlightsStartRun: (sourcePath) => invoke("app:highlights-start", sourcePath),
  highlightsStartSession: (sessionId) => invoke("app:highlights-start-session", sessionId),
  highlightsTranscriptionState: () => invoke("app:highlights-transcription-state"),
  highlightsTranscriptionProgress: () => invoke("app:highlights-transcription-progress"),
  highlightsTranscriptionSetup: () => invoke("app:highlights-transcription-setup"),
  highlightsTranscriptionToken: (token) => invoke("app:highlights-transcription-token", token),
  highlightsListRuns: () => invoke("app:highlights-list"),
  highlightsGetRun: (runId) => invoke("app:highlights-get", runId),
  highlightsCancelRun: (runId) => invoke("app:highlights-cancel", runId),
  highlightsRetryRun: (runId) => invoke("app:highlights-retry", runId),
  highlightsDiscardRun: (runId) => invoke("app:highlights-discard", runId),
  highlightsSources: () => invoke("app:highlights-sources"),
  highlightsSessions: () => invoke("app:highlights-sessions"),
  highlightsPickFolder: (purpose) => invoke("app:highlights-pick-folder", purpose),
  highlightsCandidates: (runId) => invoke("app:highlights-candidates", runId),
  highlightsSelection: (runId) => invoke("app:highlights-selection-get", runId),
  highlightsSaveSelection: (runId, input) => invoke("app:highlights-selection-set", runId, input),
  highlightsConnections: () => invoke("app:highlights-connections"),
  highlightsModels: (connectionId) => invoke("app:highlights-models", connectionId),
  highlightsProposal: (runId) => invoke("app:highlights-proposal", runId),
  highlightsProposeSelection: (runId) => invoke("app:highlights-propose-selection", runId),
  highlightsDraftTitles: (runId) => invoke("app:highlights-draft-titles", runId),
  highlightsReview: (runId) => invoke("app:highlights-review", runId),
  highlightsReviewStart: (runId, lines) => invoke("app:highlights-review-start", runId, lines),
  highlightsReviewApprove: (runId) => invoke("app:highlights-review-approve", runId),
  highlightsReviewReject: (runId) => invoke("app:highlights-review-reject", runId),
  highlightsReviewRender: (runId) => invoke("app:highlights-review-render", runId),
  highlightsMediaRead: (runId, fileName) => invoke("app:highlights-media-read", runId, fileName),
  highlightsThumbnailGenerate: (runId, input) => invoke("app:highlights-thumbnail-generate", runId, input),
  highlightsThumbnailChoose: (runId, option) => invoke("app:highlights-thumbnail-choose", runId, option),
  highlightsThumbnailChooseVod: (runId, option) => invoke("app:highlights-thumbnail-choose-vod", runId, option),
  highlightsExport: (runId) => invoke("app:highlights-export", runId),
  highlightsPublish: (runId) => invoke("app:highlights-publish", runId),
  highlightsReveal: (runId, bundleName) => invoke("app:highlights-reveal", runId, bundleName),
};

contextBridge.exposeInMainWorld(brand.bridgeGlobal, api);
