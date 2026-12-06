import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { brand } from "../shared/brand";
import type { StreamClericApi } from "../shared/api";
import type { AppEvent } from "../shared/types";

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

const api: StreamClericApi = {
  getSnapshot: () => ipcRenderer.invoke("app:snapshot"),
  onEvent: (listener) => {
    const wrapped = (_event: IpcRendererEvent, payload: AppEvent) => listener(payload);
    ipcRenderer.on("app:event", wrapped);
    return () => ipcRenderer.removeListener("app:event", wrapped);
  },
  sendChat: (text, destinations) => ipcRenderer.invoke("app:send-chat", text, destinations),
  moderate: (command) => ipcRenderer.invoke("app:moderate", command),
  mentions: (query) => ipcRenderer.invoke("app:mentions", query),
  searchCategories: (query, platform) => ipcRenderer.invoke("app:search-categories", query, platform),
  updateStream: (update) => ipcRenderer.invoke("app:update-stream", update),
  updateStreams: (request) => ipcRenderer.invoke("app:update-streams", request),
  kickStream: () => ipcRenderer.invoke("app:kick-stream"),
  updateSettings: (patch) => ipcRenderer.invoke("app:update-settings", patch),
  startLogin: () => ipcRenderer.invoke("app:login"),
  cancelLogin: () => ipcRenderer.invoke("app:cancel-login"),
  logout: () => ipcRenderer.invoke("app:logout"),
  openExternal: (url) => ipcRenderer.invoke("app:open-external", url),
  setAlwaysOnTop: (value) => ipcRenderer.invoke("app:always-on-top", value),
  refreshRedeems: () => ipcRenderer.invoke("app:redeems-refresh"),
  saveRedeem: (mapping) => ipcRenderer.invoke("app:redeems-save", mapping),
  createReward: (title, cost) => ipcRenderer.invoke("app:redeems-create", title, cost),
  updateReward: (rewardId, patch) => ipcRenderer.invoke("app:redeems-update", rewardId, patch),
  deleteReward: (rewardId, title) => ipcRenderer.invoke("app:redeems-delete", rewardId, title),
  restoreHiddenReward: (rewardId) => ipcRenderer.invoke("app:redeems-restore", rewardId),
  importTwitchPreview: () => ipcRenderer.invoke("app:import-twitch"),
  importAccount: (secret) => ipcRenderer.invoke("app:import-account", secret),
  importApply: (payload) => ipcRenderer.invoke("app:import-apply", payload),
  testRedeem: (rewardId, mapping) => ipcRenderer.invoke("app:redeems-test", rewardId, mapping),
  soundTimersState: () => ipcRenderer.invoke("app:sound-timers-state"),
  saveSoundTimer: (input) => ipcRenderer.invoke("app:sound-timers-save", input),
  deleteSoundTimer: (id) => ipcRenderer.invoke("app:sound-timers-delete", id),
  saveSoundTimerAudio: (patch) => ipcRenderer.invoke("app:sound-timers-audio", patch),
  saveAlertVolume: (volume) => ipcRenderer.invoke("app:alert-volume", volume),
  readTtsCardImage: () => ipcRenderer.invoke("app:tts-card-image"),
  testSoundTimer: (id) => ipcRenderer.invoke("app:sound-timers-test", id),
  skipAlert: () => ipcRenderer.invoke("app:redeems-skip"),
  clearAlerts: () => ipcRenderer.invoke("app:redeems-clear"),
  pickMediaFile: (kind) => ipcRenderer.invoke("app:pick-media", kind),
  actionsState: () => ipcRenderer.invoke("app:actions-state"),
  actionsSetEnabled: (enabled) => ipcRenderer.invoke("app:actions-enabled", enabled),
  actionsSave: (rules) => ipcRenderer.invoke("app:actions-save", rules),
  actionsPanic: () => ipcRenderer.invoke("app:actions-panic"),
  actionsTest: (rule) => ipcRenderer.invoke("app:actions-test", rule),
  actionsSkip: () => ipcRenderer.invoke("app:actions-skip"),
  actionsClear: () => ipcRenderer.invoke("app:actions-clear"),
  pickChatSound: () => ipcRenderer.invoke("app:chat-sound-pick"),
  readChatSound: (filePath) => ipcRenderer.invoke("app:chat-sound-read", filePath),
  saveChatPreset: (preset) => ipcRenderer.invoke("app:chat-overlay-save", preset),
  createChatPreset: (name, basedOnId) => ipcRenderer.invoke("app:chat-overlay-create", name, basedOnId),
  deleteChatPreset: (id) => ipcRenderer.invoke("app:chat-overlay-delete", id),
  overlayLayoutState: () => ipcRenderer.invoke("app:overlay-layout-state"),
  adoptOverlayLayout: (presetId) => ipcRenderer.invoke("app:overlay-layout-adopt", presetId),
  overlayLayoutScreen: () => ipcRenderer.invoke("app:overlay-layout-screen"),
  commitOverlayWidget: (widgetId, transform) => ipcRenderer.invoke("app:overlay-layout-commit", widgetId, transform),
  previewOverlayWidget: (widgetId, transform, live) => ipcRenderer.invoke("app:overlay-layout-preview", widgetId, transform, live),
  settleOverlayDrag: () => ipcRenderer.invoke("app:overlay-layout-settle"),
  patchOverlayWidget: (widgetId, patch) => ipcRenderer.invoke("app:overlay-layout-presence", widgetId, patch),
  saveOverlayStack: (order) => ipcRenderer.invoke("app:overlay-layout-stack", order),
  setOverlayCanvas: (patch) => ipcRenderer.invoke("app:overlay-layout-canvas", patch),
  duplicateOverlayWidget: (widgetId) => ipcRenderer.invoke("app:overlay-layout-duplicate", widgetId),
  addOverlayWidget: (type) => ipcRenderer.invoke("app:overlay-layout-add", type),
  removeOverlayWidget: (widgetId) => ipcRenderer.invoke("app:overlay-layout-remove", widgetId),
  restoreOverlayWidget: (widget) => ipcRenderer.invoke("app:overlay-layout-restore", widget),
  saveOverlayWidgetSettings: (widgetId, settings) => ipcRenderer.invoke("app:overlay-layout-settings", widgetId, settings),
  resetOverlayGoal: (widgetId) => ipcRenderer.invoke("app:overlay-layout-goal-reset", widgetId),
  commandOverlayTimer: (widgetId, command) => ipcRenderer.invoke("app:overlay-layout-timer", widgetId, command),
  previewOverlayTest: (kind, onStream) => ipcRenderer.invoke("app:overlay-layout-preview-test", kind, onStream),
  previewOverlayAudio: (on) => ipcRenderer.invoke("app:overlay-preview-audio", on),
  pressOverlayWidgetButton: (widgetId, fieldId) => ipcRenderer.invoke("app:overlay-widget-button", widgetId, fieldId),
  overlayWidgetLogs: () => ipcRenderer.invoke("app:overlay-widget-logs"),
  pickOverlayMedia: (kind) => ipcRenderer.invoke("app:overlay-layout-media", kind),
  inspectOverlayPackageFile: () => ipcRenderer.invoke("app:overlay-package-file"),
  inspectOverlayPackageFolder: () => ipcRenderer.invoke("app:overlay-package-folder"),
  inspectOverlayPackageUrl: (url, sha256) => ipcRenderer.invoke("app:overlay-package-url", url, sha256),
  acceptOverlayPackage: (token, acknowledged) => ipcRenderer.invoke("app:overlay-package-accept", token, acknowledged),
  cancelOverlayPackage: (token) => ipcRenderer.invoke("app:overlay-package-cancel", token),
  addOverlayPackage: (packageId, version) => ipcRenderer.invoke("app:overlay-package-add", packageId, version),
  exportOverlayWidgetPackage: (widgetId) => ipcRenderer.invoke("app:overlay-package-export-widget", widgetId),
  exportOverlayLayoutPackage: () => ipcRenderer.invoke("app:overlay-package-export-layout"),
  showOverlayLayout: (layoutId) => ipcRenderer.invoke("app:overlay-layout-show", layoutId),
  copyOverlayLayout: () => ipcRenderer.invoke("app:overlay-layout-copy"),
  saveOverlayScenes: (patch) => ipcRenderer.invoke("app:overlay-layout-scenes", patch),
  useOverlayPositionEverywhere: (widgetId) => ipcRenderer.invoke("app:overlay-layout-everywhere", widgetId),
  obsConnection: () => ipcRenderer.invoke("app:obs-connection"),
  saveObsConnection: (patch) => ipcRenderer.invoke("app:obs-connection-save", patch),
  ttsState: () => ipcRenderer.invoke("app:tts-state"),
  ttsCommand: (command, id) => ipcRenderer.invoke("app:tts-command", command, id),
  ttsInject: (payload) => ipcRenderer.invoke("app:tts-inject", payload),
  ttsLibrary: (op, id) => ipcRenderer.invoke("app:tts-library", op, id),
  saveTtsSettings: (patch) => ipcRenderer.invoke("app:tts-settings", patch),
  botState: () => ipcRenderer.invoke("app:bot-state"),
  botLogin: () => ipcRenderer.invoke("app:bot-login"),
  botLogout: () => ipcRenderer.invoke("app:bot-logout"),
  botSaveCommand: (command) => ipcRenderer.invoke("app:bot-command", command),
  botDeleteCommand: (id) => ipcRenderer.invoke("app:bot-command-delete", id),
  botSaveTimer: (timer) => ipcRenderer.invoke("app:bot-timer", timer),
  botDeleteTimer: (id) => ipcRenderer.invoke("app:bot-timer-delete", id),
  botSaveFilters: (filters) => ipcRenderer.invoke("app:bot-filters", filters),
  botSaveExtras: (patch) => ipcRenderer.invoke("app:bot-extras", patch),
  botSaveHook: (hook) => ipcRenderer.invoke("app:bot-hook", hook),
  botDeleteHook: (id) => ipcRenderer.invoke("app:bot-hook-delete", id),
  botTestHook: (id) => ipcRenderer.invoke("app:bot-hook-test", id),
  botImportSe: (jwt) => ipcRenderer.invoke("app:bot-import-se", jwt),
  botImportJson: (payload) => ipcRenderer.invoke("app:bot-import-json", payload),
  botLink: () => ipcRenderer.invoke("app:bot-link"),
  saveBotLink: (patch) => ipcRenderer.invoke("app:bot-link-save", patch),
  botExport: () => ipcRenderer.invoke("app:bot-export"),
  botYoutubeLogin: () => ipcRenderer.invoke("app:bot-youtube-login"),
  botYoutubeLogout: () => ipcRenderer.invoke("app:bot-youtube-logout"),
  botYoutubeCancel: () => ipcRenderer.invoke("app:bot-youtube-cancel"),
  botSaveAccounts: (patch) => ipcRenderer.invoke("app:bot-accounts", patch),
  botSaveGoogleClient: (patch) => ipcRenderer.invoke("app:bot-google-client", patch),
  youtubeDeskState: () => ipcRenderer.invoke("app:youtube-desk"),
  youtubeConnect: () => ipcRenderer.invoke("app:youtube-connect"),
  youtubeCancel: () => ipcRenderer.invoke("app:youtube-cancel"),
  youtubeLogout: () => ipcRenderer.invoke("app:youtube-logout"),
  kickDeskState: () => ipcRenderer.invoke("app:kick-desk"),
  kickConnect: () => ipcRenderer.invoke("app:kick-connect"),
  kickCancel: () => ipcRenderer.invoke("app:kick-cancel"),
  kickLogout: () => ipcRenderer.invoke("app:kick-logout"),
  kickSaveClient: (patch) => ipcRenderer.invoke("app:kick-client", patch),
  kickSaveRelay: (patch) => ipcRenderer.invoke("app:kick-relay", patch),
};

contextBridge.exposeInMainWorld(brand.bridgeGlobal, api);
