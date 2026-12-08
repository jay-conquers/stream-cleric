import type { ImportApplyResult, ImportPreview } from "../shared/import-preview";
import { brand } from "../shared/brand";
import { fetchAccountImport, previewImport, previewTwitchLogin } from "./import-sources";
import { isPlatformEnabled } from "../shared/platform/selection";
import { redactError } from "../shared/redact";
import { jsonObject } from "../shared/record";
import { clampVolume, normalizePlacement, type ImportedMapping, type RedeemMapping, type RedeemSnapshot, type TwitchRewardRef } from "../shared/redeems";
import type { ChatOverlayFile } from "../shared/chat-overlay";
import type { ObsConnectionPublic } from "../shared/obs-connection";
import type { LayoutWidget, OverlayLayoutScreen, SceneBinding, WidgetTransform } from "../shared/overlay-layout";
import type { TtsPanel } from "../shared/tts";
import type { BuiltinTtsSettings } from "../shared/tts-builtin";
import type { ShortcutHooks } from "./stages/chat";
import { startStages, stopStages } from "./stages";
import { overlayEndpoint } from "../shared/overlay-address";
import { flushDurableWrites } from "../shared/durable-write";
import path from "node:path";
import { idleSoundTimersSnapshot, type SoundTimerInput, type SoundTimersSnapshot } from "../shared/sound-timers";
import { mcpGrantPatch, mcpOptOutPatch, type McpAuditView, type McpGrants, type McpOptOut, type McpPublicState, type McpStatus } from "../shared/mcp";
import type { StreamEditRequest } from "../shared/stream-edit";
import { readOverlayLayout } from "./overlay-layout";
import { McpService } from "./mcp-service";
import type { McpConfirmer, McpReadDesk } from "./mcp-server";
import { RuntimeBot } from "./runtime-bot";

export class Runtime extends RuntimeBot {
  private mcpService: McpService | null = null;
  private mcpConfirm: McpConfirmer = async () => "deny";

  /** The in-app dialog. A missing window denies the call. */
  setMcpConfirm(confirm: McpConfirmer): void {
    this.mcpConfirm = confirm;
  }

  async start(): Promise<void> {
    const settings = this.settings.load();
    const port = await this.server.start(settings.overlayPort);
    this.status = {
      ...this.status,
      overlay: overlayEndpoint(true, this.server.host, port),
    };
    await startStages(this.stageContext());
    this.registerEmoteRoute();
    void this.emotes.loadGlobals();
    if (isPlatformEnabled(settings.platforms, "twitch")) void this.badges.loadGlobal();
    this.syncEnabledPlatforms();
    this.publishYoutubeSend();
    await this.auth.restore();
    if (this.auth.state().loggedIn && isPlatformEnabled(this.settings.load().platforms, "twitch")) {
      try {
        await this.refreshStream(true);
      } catch (err) {
        this.log.error("initial stream info failed", { message: redactError(err) });
      }
      this.armStreamPoll();
    }
    await this.syncBotPlatforms();
    this.syncTips();
    this.noteSoundTimers();
    this.mcp().attach();
    this.log.info(`${brand.slug} started`, {
      version: this.version,
      overlayPort: port,
      clientIdSet: settings.twitchClientId.length > 0,
    });
  }


  async stop(): Promise<void> {
    this.stopTips();
    this.disarmStreamPoll();
    this.disarmViewerPoll();
    this.disarmChatterPoll();
    for (const platform of this.platforms.list()) platform.stop();
    this.emotes.stop();
    this.badges.stop();
    await stopStages(this.stageContext());
    await this.server.stop();
    await flushDurableWrites();
    await this.log.flush();
  }


  refreshRedeems(): Promise<RedeemSnapshot> {
    return this.engine().refresh();
  }


  saveRedeem(mapping: RedeemMapping): Promise<RedeemSnapshot> {
    return this.engine().saveMapping(mapping);
  }


  createReward(title: string, cost: number): Promise<RedeemSnapshot> {
    return this.engine().createReward(title, cost);
  }


  updateReward(rewardId: string, patch: { title?: string; cost?: number; enabled?: boolean }): Promise<RedeemSnapshot> {
    return this.engine().updateTwitchReward(rewardId, patch);
  }

  deleteReward(rewardId: string, title: string): Promise<RedeemSnapshot> {
    return this.engine().deleteReward(rewardId, title);
  }

  restoreHiddenReward(rewardId: string): Promise<RedeemSnapshot> {
    return this.engine().restoreHiddenReward(rewardId);
  }


  importTwitchPreview(): Promise<ImportPreview> {
    return previewTwitchLogin(this.auth.state(), (userId) => this.helix.listCustomRewards(userId, false));
  }


  previewPasted(payload: unknown): ImportPreview {
    return previewImport(payload);
  }


  importAccount(secret: string): Promise<ImportPreview> {
    return fetchAccountImport(secret);
  }


  async applyImport(payload: unknown): Promise<ImportApplyResult> {
    const row = jsonObject(payload) ?? {};
    const commands = Array.isArray(row.commands) ? row.commands.slice(0, 200) : [];
    const timers = Array.isArray(row.timers) ? row.timers.slice(0, 100) : [];
    const effects = cleanEffects(row.effects);
    const twitch = cleanTwitchRewards(row.twitchRewards);
    const result: ImportApplyResult = {
      commandsAdded: 0,
      timersAdded: 0,
      rewardsAdded: 0,
      rewardsFilled: 0,
      rewardsLeft: 0,
      skipped: [],
      error: "",
    };
    if (commands.length === 0 && timers.length === 0 && effects.length === 0 && twitch.length === 0) {
      result.error = "Nothing to import.";
      return result;
    }
    if (commands.length > 0 || timers.length > 0) {
      try {
        const added = await this.botOps().addImported({ commands, timers });
        result.commandsAdded = added.commandsAdded;
        result.timersAdded = added.timersAdded;
        result.skipped = added.skipped;
      } catch (err) {
        result.error = redactError(err);
      }
    }
    if (effects.length > 0 || twitch.length > 0) {
      try {
        const rewards = await this.engine().applyImported(effects, twitch);
        result.rewardsAdded = rewards.added;
        result.rewardsFilled = rewards.filled;
        result.rewardsLeft = rewards.left;
      } catch (err) {
        result.error = [result.error, redactError(err)].filter(Boolean).join(" ");
      }
    }
    return result;
  }


  testRedeem(rewardId: string, draft?: RedeemMapping): Promise<void> {
    return this.engine().test(rewardId, draft);
  }


  skipAlert(): RedeemSnapshot {
    return this.engine().skip();
  }


  clearAlerts(): RedeemSnapshot {
    return this.engine().clearQueue();
  }


  listFonts(): Promise<{ id: string; family: string; format: string }[]> {
    return this.chat().listFonts();
  }


  installFont(file: string): Promise<{ id: string; family: string; format: string }> {
    return this.chat().installFont(file);
  }


  saveChatPreset(preset: unknown): Promise<ChatOverlayFile> {
    return this.chat().savePreset(preset);
  }


  createChatPreset(name: string, basedOnId: string): Promise<ChatOverlayFile> {
    return this.chat().createPreset(name, basedOnId);
  }


  deleteChatPreset(id: string): Promise<ChatOverlayFile> {
    return this.chat().deletePreset(id);
  }

  overlayLayoutState(): { active: boolean } {
    return this.chat().overlayLayoutState();
  }

  adoptOverlayLayout(presetId: string): Promise<{ active: boolean }> {
    return this.chat().adoptOverlayLayout(presetId).then(() => ({ active: true }));
  }

  overlayLayoutScreen(): OverlayLayoutScreen {
    this.syncOptionalCounts();
    return this.chat().overlayLayoutScreen();
  }

  commitOverlayWidget(widgetId: string, transform: WidgetTransform): Promise<OverlayLayoutScreen> {
    return this.chat().commitOverlayWidget(widgetId, transform);
  }

  previewOverlayWidget(widgetId: string, transform: WidgetTransform, live: boolean): void {
    this.chat().previewOverlayWidget(widgetId, transform, live);
  }

  settleOverlayDrag(): void {
    this.chat().settleOverlayDrag();
  }

  patchOverlayWidget(widgetId: string, patch: { locked?: boolean; hidden?: boolean }): Promise<OverlayLayoutScreen> {
    return this.chat().patchOverlayWidget(widgetId, patch);
  }

  saveOverlayStack(order: { id: string; z: number }[]): Promise<OverlayLayoutScreen> {
    return this.chat().saveOverlayStack(order);
  }

  setOverlayCanvas(patch: { snap?: boolean; guides?: boolean }): Promise<OverlayLayoutScreen> {
    return this.chat().setOverlayCanvas(patch);
  }

  duplicateOverlayWidget(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.chat().duplicateOverlayWidget(widgetId);
  }

  addOverlayWidget(type: string): Promise<OverlayLayoutScreen> {
    return this.chat().addOverlayWidget(type);
  }

  removeOverlayWidget(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.chat().removeOverlayWidget(widgetId);
  }

  restoreOverlayWidget(widget: LayoutWidget): Promise<OverlayLayoutScreen> {
    return this.chat().restoreOverlayWidget(widget);
  }

  saveOverlayWidgetSettings(widgetId: string, settings: Record<string, unknown>): Promise<OverlayLayoutScreen> {
    return this.chat().saveOverlayWidgetSettings(widgetId, settings).then((screen) => {
      this.syncOptionalCounts();
      return screen;
    });
  }

  resetOverlayGoal(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.chat().resetOverlayGoal(widgetId);
  }

  commandOverlayTimer(widgetId: string, command: "start" | "pause" | "reset"): void {
    this.chat().commandOverlayTimer(widgetId, command);
  }

  previewOverlayTest(kind: string, onStream: boolean): void {
    this.chat().previewOverlayTest(kind, onStream);
  }

  previewOverlayAudio(on: boolean): void {
    this.chat().previewOverlayAudio(on);
  }

  pressOverlayWidgetButton(widgetId: string, fieldId: string): void {
    this.chat().pressOverlayWidgetButton(widgetId, fieldId);
  }

  overlayWidgetLogs(): { id: string; level: "info" | "warn" | "error"; message: string }[] {
    return this.chat().overlayWidgetLogs();
  }

  importOverlayMedia(source: string, kind: "image" | "video" | "sound"): Promise<string> {
    return this.chat().importOverlayMedia(source, kind);
  }

  inspectOverlayPackageBytes(bytes: Buffer, kind: "widget" | "layout" | "auto", expected?: string) {
    return this.chat().inspectOverlayPackageBytes(bytes, kind, expected);
  }

  inspectOverlayPackageDirectory(root: string) {
    return this.chat().inspectOverlayPackageDirectory(root);
  }

  inspectOverlayPackageUrl(url: string, expected: string) {
    return this.chat().inspectOverlayPackageUrl(url, expected);
  }

  checkOverlayRegistries() {
    return this.chat().checkOverlayRegistries();
  }

  reviewOverlayRegistryPackage(packageId: string) {
    return this.chat().reviewOverlayRegistryPackage(packageId);
  }

  acceptOverlayPackage(token: string, acknowledged: boolean) {
    return this.chat().acceptOverlayPackage(token, acknowledged);
  }

  cancelOverlayPackage(token: string): void {
    this.chat().cancelOverlayPackage(token);
  }

  addOverlayPackage(packageId: string, version: string) {
    return this.chat().addOverlayPackage(packageId, version);
  }

  exportOverlayWidgetPackage(widgetId: string) {
    return this.chat().exportOverlayWidgetPackage(widgetId);
  }

  layoutExportFonts() {
    return this.chat().layoutExportFonts();
  }

  exportOverlayLayoutPackage(includeFonts = false) {
    return this.chat().exportOverlayLayoutPackage(includeFonts);
  }

  showOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    return this.chat().showOverlayLayout(layoutId);
  }

  copyOverlayLayout(): Promise<OverlayLayoutScreen> {
    return this.chat().copyOverlayLayout();
  }

  saveOverlayScenes(patch: { defaultLayoutId?: string; transition?: "cut" | "fade"; fadeMs?: number; map?: SceneBinding[] }): Promise<OverlayLayoutScreen> {
    return this.chat().saveOverlayScenes(patch);
  }

  setOverlayPrimary(layoutId: string, platform: "twitch" | "youtube" | "kick"): Promise<OverlayLayoutScreen> {
    return this.chat().setOverlayPrimary(layoutId, platform);
  }

  useOverlayPositionEverywhere(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.chat().useOverlayPositionEverywhere(widgetId);
  }

  obsConnection(): ObsConnectionPublic {
    return this.chat().obsConnection();
  }

  saveObsConnection(patch: { host?: string; port?: number; password?: string; connect?: boolean; allowRemote?: boolean }): Promise<ObsConnectionPublic> {
    return this.chat().saveObsConnection(patch);
  }


  ttsPanel(): Promise<TtsPanel> {
    return this.chat().panel();
  }


  ttsCommand(command: string, id?: string): Promise<TtsPanel> {
    return this.chat().command(command, id);
  }


  ttsInject(payload: unknown): Promise<TtsPanel> {
    return this.chat().inject(payload);
  }

  ttsLibrary(op: string, id = ""): Promise<TtsPanel> {
    return this.chat().libraryOp(op, id);
  }


  async saveTtsSettings(patch: unknown): Promise<TtsPanel> {
    const row = patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
    const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
    await this.chat().saveTts({
      baseUrl: typeof row.baseUrl === "string" ? row.baseUrl : undefined,
      shortcuts: typeof row.shortcuts === "boolean" ? row.shortcuts : undefined,
      mode: row.mode === "builtin" || row.mode === "external" ? row.mode : undefined,
      piperBin: typeof row.piperBin === "string" ? row.piperBin : undefined,
      modelPath: typeof row.modelPath === "string" ? row.modelPath : undefined,
      speakerName: typeof row.speakerName === "string" ? row.speakerName : undefined,
      lengthScale: number(row.lengthScale),
      noiseScale: number(row.noiseScale),
      noiseW: number(row.noiseW),
      sentenceSilence: number(row.sentenceSilence),
      cardFontId: typeof row.cardFontId === "string" ? row.cardFontId : undefined,
      cardFontPath: typeof row.cardFontPath === "string" ? row.cardFontPath : undefined,
      cardSmoothing: typeof row.cardSmoothing === "boolean" ? row.cardSmoothing : undefined,
      cardImagePath: typeof row.cardImagePath === "string" ? row.cardImagePath : undefined,
      cardX: number(row.cardX),
      cardY: number(row.cardY),
      cardWidth: number(row.cardWidth),
      cardFontSize: number(row.cardFontSize),
      cardColor: typeof row.cardColor === "string" ? row.cardColor : undefined,
      cardAlign: row.cardAlign === "left" || row.cardAlign === "center" || row.cardAlign === "right" ? row.cardAlign : undefined,
      cardTextX: number(row.cardTextX),
      cardTextY: number(row.cardTextY),
      cardTextWidth: number(row.cardTextWidth),
      cardShow: typeof row.cardShow === "boolean" ? row.cardShow : undefined,
      cardNameLayout: row.cardNameLayout === "name-above" || row.cardNameLayout === "name-message" || row.cardNameLayout === "message" ? row.cardNameLayout : undefined,
      cardNameColor: typeof row.cardNameColor === "string" ? row.cardNameColor : undefined,
      cardNameSize: number(row.cardNameSize),
      cardPlate: typeof row.cardPlate === "boolean" ? row.cardPlate : undefined,
      cardPlateFill: typeof row.cardPlateFill === "string" ? row.cardPlateFill : undefined,
      cardPlateBorder: typeof row.cardPlateBorder === "string" ? row.cardPlateBorder : undefined,
      cardPlateBorderWidth: number(row.cardPlateBorderWidth),
      cardPlatePadding: number(row.cardPlatePadding),
      cardPlateMaxWidth: number(row.cardPlateMaxWidth),
      cardBadge: typeof row.cardBadge === "boolean" ? row.cardBadge : undefined,
      cardBadgeTwitch: typeof row.cardBadgeTwitch === "string" ? row.cardBadgeTwitch : undefined,
      cardBadgeYoutube: typeof row.cardBadgeYoutube === "string" ? row.cardBadgeYoutube : undefined,
      cardBadgeKick: typeof row.cardBadgeKick === "string" ? row.cardBadgeKick : undefined,
      cardBadgeTest: typeof row.cardBadgeTest === "string" ? row.cardBadgeTest : undefined,
      cardProgress: typeof row.cardProgress === "boolean" ? row.cardProgress : undefined,
      cardProgressFill: typeof row.cardProgressFill === "string" ? row.cardProgressFill : undefined,
      cardProgressTrack: typeof row.cardProgressTrack === "string" ? row.cardProgressTrack : undefined,
      cardProgressHeight: number(row.cardProgressHeight),
      cardMotion: typeof row.cardMotion === "boolean" ? row.cardMotion : undefined,
      outputDeviceId: typeof row.outputDeviceId === "string" ? row.outputDeviceId : undefined,
      pronunciations: Array.isArray(row.pronunciations) ? row.pronunciations as { from: string; to: string }[] : undefined,
      maxChars: number(row.maxChars),
      maxQueue: number(row.maxQueue),
      cooldownMs: number(row.cooldownMs),
      blockedWords: Array.isArray(row.blockedWords) ? row.blockedWords.filter((item): item is string => typeof item === "string") : undefined,
      events: typeof row.events === "boolean" ? row.events : undefined,
      eventKinds: Array.isArray(row.eventKinds) ? row.eventKinds.filter((item): item is string => typeof item === "string") : undefined,
      readSubMessage: typeof row.readSubMessage === "boolean" ? row.readSubMessage : undefined,
      dismissedBuiltinBanner: typeof row.dismissedBuiltinBanner === "boolean" ? row.dismissedBuiltinBanner : undefined,
      bitsMin: number(row.bitsMin),
      superChatMin: number(row.superChatMin),
      giftWindowSec: number(row.giftWindowSec),
      raidDelaySec: number(row.raidDelaySec),
      volume: number(row.volume),
      gainDb: number(row.gainDb),
      userCooldownMs: number(row.userCooldownMs),
      commandAudience: row.commandAudience === "everyone" || row.commandAudience === "subs" || row.commandAudience === "vips" || row.commandAudience === "mods" ? row.commandAudience : undefined,
      engine: row.engine === "piper" || row.engine === "system" || row.engine === "espeak" ? row.engine : undefined,
      blockedUsers: Array.isArray(row.blockedUsers) ? row.blockedUsers.filter((item): item is string => typeof item === "string") : undefined,
      scalesCustom: typeof row.scalesCustom === "boolean" ? row.scalesCustom : undefined,
      templates: row.templates && typeof row.templates === "object" ? row.templates as BuiltinTtsSettings["templates"] : undefined,
      triggerPlatforms: row.triggerPlatforms && typeof row.triggerPlatforms === "object" ? row.triggerPlatforms as BuiltinTtsSettings["triggerPlatforms"] : undefined,
    });
    return this.chat().panel();
  }

  ttsCardImage(): Promise<{ mime: string; bytes: Buffer } | null> {
    return this.chat().cardImage();
  }


  setShortcutHooks(hooks: ShortcutHooks | null): void {
    this.host.shortcuts = hooks;
    this.host.chat?.applyShortcuts();
  }


  soundTimersState(): SoundTimersSnapshot {
    return this.host.soundTimers?.snapshot() ?? idleSoundTimersSnapshot();
  }

  saveSoundTimer(input: SoundTimerInput): Promise<SoundTimersSnapshot> {
    const engine = this.host.soundTimers;
    if (!engine) throw new Error("Sound timers are still starting.");
    return engine.saveTimer(input);
  }

  deleteSoundTimer(id: string): Promise<SoundTimersSnapshot> {
    const engine = this.host.soundTimers;
    if (!engine) throw new Error("Sound timers are still starting.");
    return engine.deleteTimer(id);
  }

  saveAlertVolume(volume: unknown): Promise<RedeemSnapshot> {
    return this.engine().setAlertVolume(volume);
  }

  saveSoundTimerAudio(patch: { volume?: unknown }): Promise<SoundTimersSnapshot> {
    const engine = this.host.soundTimers;
    if (!engine) throw new Error("Sound timers are still starting.");
    return engine.saveAudio(patch);
  }

  testSoundTimer(id: string): Promise<void> {
    const engine = this.host.soundTimers;
    if (!engine) throw new Error("Sound timers are still starting.");
    return engine.test(id);
  }

  protected engine() {
    const engine = this.host.redeems;
    if (!engine) throw new Error("Channel points are still starting.");
    return engine;
  }


  protected chat() {
    const engine = this.host.chat;
    if (!engine) throw new Error("Chat overlay is still starting.");
    return engine;
  }

  mcpState(): McpPublicState {
    return this.mcp().state();
  }

  mcpSetEnabled(enabled: boolean): Promise<McpPublicState> {
    return this.mcp().setEnabled(enabled);
  }

  mcpGenerate(label: string): Promise<{ secret: string; state: McpPublicState }> {
    return this.mcp().generate(label);
  }

  mcpRevoke(id: string): Promise<McpPublicState> {
    return this.mcp().revoke(id);
  }

  mcpSetGrants(id: string, patch: Partial<McpGrants> | unknown): Promise<McpPublicState> {
    return this.mcp().setGrants(id, mcpGrantPatch(patch));
  }

  mcpSetOptOut(id: string, patch: Partial<McpOptOut> | unknown): Promise<McpPublicState> {
    return this.mcp().setOptOut(id, mcpOptOutPatch(patch));
  }

  mcpAudit(): McpAuditView[] {
    return this.mcp().auditRecent();
  }

  mcpAuditClear(): Promise<McpAuditView[]> {
    return this.mcp().auditClear();
  }

  private mcp(): McpService {
    if (!this.mcpService) {
      this.mcpService = new McpService({
        dir: path.dirname(this.settings.file),
        log: this.log,
        server: this.server,
        version: this.version,
        desk: () => this.mcpDesk(),
        confirm: (prompt) => this.mcpConfirm(prompt),
        board: this.askBoard,
      });
    }
    return this.mcpService;
  }

  private mcpDesk(): McpReadDesk {
    return {
      status: () => this.mcpStatus(),
      liveValues: () => this.host.chat?.liveValues() ?? {},
      events: () => this.recentEventFrames(),
      chat: () => this.bus.messages,
      layouts: () => readOverlayLayout(path.dirname(this.settings.file), this.host.files),
      actions: () => this.actionsState(),
      redeems: () => this.host.redeems?.snapshot().rewards ?? [],
      soundTimers: () => this.soundTimersState().timers,
      tts: () => this.host.chat ? this.ttsPanel() : { mode: "builtin", paused: false, queueLength: 0 },
      bot: () => this.botState(),
      audit: () => [],
      soundTimerTest: (id) => this.testSoundTimer(id),
      ttsSkip: async () => {
        const chat = this.host.chat;
        if (!chat) throw new Error("Speech is still starting.");
        await chat.command("skip");
      },
      alertSkip: async () => this.skipAlert(),
      alertClear: async () => this.clearAlerts(),
      chatSend: (text, platforms) => this.postBotChat(text, platforms.filter((id): id is "twitch" | "youtube" | "kick" => id === "twitch" || id === "youtube" || id === "kick")),
      layoutShow: (layoutId) => this.showOverlayLayout(layoutId),
      redeemTest: (rewardId) => this.testRedeem(rewardId),
      actionTrigger: (ruleId) => this.triggerAction(ruleId),
      moderate: (command) => this.moderate(command),
      streamUpdate: (request) => this.updateStreams(request as StreamEditRequest),
      redeemDelete: async (rewardId) => {
        const reward = this.host.redeems?.snapshot().rewards.find((item) => item.id === rewardId);
        await this.deleteReward(rewardId, reward?.title ?? "");
      },
      commandDelete: (id) => this.botDeleteCommand(id),
      timerDelete: (id) => this.botDeleteTimer(id),
      messageTarget: (messageId) => this.messageTarget(messageId),
    };
  }

  private mcpStatus(): McpStatus {
    const settings = this.settings.load();
    const auth = this.auth.state();
    const youtube = this.youtubeDeskState();
    const kickDesk = this.kickDeskState();
    const kick = this.kick.snapshot();
    return {
      platforms: {
        twitch: {
          enabled: isPlatformEnabled(settings.platforms, "twitch"),
          loggedIn: auth.loggedIn,
          login: auth.login,
          live: this.stream?.live === true,
        },
        youtube: {
          enabled: isPlatformEnabled(settings.platforms, "youtube"),
          loggedIn: youtube.connected,
          login: youtube.account,
          live: this.status.youtube.state === "live",
        },
        kick: {
          enabled: isPlatformEnabled(settings.platforms, "kick"),
          loggedIn: kickDesk.loggedIn,
          login: kickDesk.account,
          live: kick.live === true,
        },
      },
      obs: { connected: this.host.chat?.obsConnection().connected === true },
      bot: { placement: this.botLink().mode === "server" ? "remote" : "in-process" },
    };
  }

}

function cleanEffects(value: unknown): ImportedMapping[] {
  if (!Array.isArray(value)) return [];
  const out: ImportedMapping[] = [];
  for (const item of value.slice(0, 50)) {
    const row = jsonObject(item);
    if (!row) continue;
    const title = typeof row.title === "string" ? row.title.trim().slice(0, 80) : "";
    const filePath = typeof row.filePath === "string" ? row.filePath.trim() : "";
    const action = row.action === "video" || row.action === "sound" ? row.action : null;
    if (!title || !filePath || !action || filePath.length > 500 || /^https?:\/\//i.test(filePath)) continue;
    out.push({
      twitchId: typeof row.twitchId === "string" ? row.twitchId.trim().slice(0, 80) : "",
      title,
      action,
      filePath,
      volume: clampVolume(row.volume),
      placement: action === "video" ? normalizePlacement(row.placement) : undefined,
    });
  }
  return out;
}

function cleanTwitchRewards(value: unknown): TwitchRewardRef[] {
  if (!Array.isArray(value)) return [];
  const out: TwitchRewardRef[] = [];
  for (const item of value.slice(0, 50)) {
    const row = jsonObject(item);
    if (!row || typeof row.id !== "string" || typeof row.title !== "string") continue;
    const id = row.id.trim();
    const title = row.title.trim().slice(0, 80);
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || !title) continue;
    out.push({ id, title });
  }
  return out;
}
