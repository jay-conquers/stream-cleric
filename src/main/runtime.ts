import type { ImportApplyResult, ImportPreview } from "../shared/import-preview";
import { brand } from "../shared/brand";
import { isPlatformEnabled } from "../shared/platform/selection";
import { redactError } from "../shared/redact";
import type { RedeemCreateFields, RedeemMapping, RedeemSnapshot, RedeemWriteFields } from "../shared/redeems";
import type { ChatOverlayFile } from "../shared/chat-overlay";
import type { ObsConnectionPublic } from "../shared/obs-connection";
import type { UpdateScreen } from "../shared/app-update";
import { asSettingsPatch } from "./ipc-args";
import type { LayoutWidget, OverlayCanvasPatch, OverlayLayoutScreen, SceneBinding, WidgetTransform } from "../shared/overlay-layout";
import type { TtsPanel } from "../shared/tts";
import type { ShortcutHooks } from "./stages/chat";
import { startStages, stopStages } from "./stages";
import { startEmbeddedBot, stopEmbeddedBot } from "./stages/bot";
import { overlayEndpoint } from "../shared/overlay-address";
import { flushDurableWrites } from "../shared/durable-write";
import path from "node:path";
import type { SoundTimerInput, SoundTimersSnapshot } from "../shared/sound-timers";
import { DEFAULT_ALERT_VOLUME } from "../shared/overlay-audio";
import { mcpAllowPatch, mcpGrantPatch, mcpOptOutPatch, type McpAuditView, type McpGrants, type McpOptOut, type McpPublicState } from "../shared/mcp";
import { AssistantDesk } from "./assistant-desk";
import { McpService } from "./mcp-service";
import { mcpShimScript } from "./mcp-shim";
import type { McpConfirmer } from "./mcp-server";
import { OverlaySpeechService } from "./overlay-speech-service";
import { RedeemImportService } from "./redeem-import-service";
import { RuntimeBot } from "./runtime-bot";
import { listInstalledPackages } from "./widget-packages";
import { HighlightsService } from "./highlights/service";
import { CantripService } from "./cantrip/service";
import { CantripPoolSync, POOL_SYNC_LEDGER_FILE } from "./cantrip/pool-sync";
import { HostedRunOrchestrator } from "./cantrip/hosted";
import { highlightsRoot } from "./highlights/job-store";
import { askHighlightsConnections } from "./highlights/connections";
import { uploadsProvider } from "./highlights/upload";
import { CLIPS_SCOPE } from "../shared/scopes";
import { buildDiagnostics } from "./diagnostics";
import type { SettingsChangeSource } from "./settings-history";
import type { SettingsPatch } from "../shared/api";
import type { Settings } from "../shared/types";

export class Runtime extends RuntimeBot {
  private readonly overlaySpeech = new OverlaySpeechService({
    chat: () => this.host.chat,
    soundTimers: () => this.host.soundTimers,
    setShortcuts: (hooks) => {
      this.host.shortcuts = hooks;
      this.host.chat?.applyShortcuts();
    },
    syncOptionalCounts: () => this.syncOptionalCounts(),
  });
  private readonly redeems = new RedeemImportService({
    engine: () => this.host.redeems,
    auth: () => this.auth.state(),
    listRewards: (userId) => this.helix.listCustomRewards(userId, false),
    addImported: (payload) => this.botOps().addImported(payload),
    botNames: async () => {
      const snapshot = await this.botState();
      return {
        commands: snapshot.commands.map((command) => command.name),
        commandAliases: snapshot.commands.flatMap((command) => command.aliases ?? []),
        commandIds: snapshot.commands.map((command) => command.id),
        timers: snapshot.timers.map((timer) => timer.name),
        timerIds: snapshot.timers.map((timer) => timer.id),
        regulars: snapshot.regulars,
        quoteTexts: snapshot.quotes.map((quote) => quote.text),
        filters: snapshot.filters,
      };
    },
    replaceBlockedWords: (before, after) => this.replaceImportedBlockedWords(before, after),
  });
  private readonly assistant = new AssistantDesk({
    configDir: () => path.dirname(this.settings.file),
    files: () => this.host.files,
    chat: () => this.host.chat,
    events: () => this.recentEventFrames(),
    messages: () => this.bus.messages,
    actions: () => this.actionsState(),
    rewards: () => this.host.redeems?.snapshot().rewards ?? [],
    soundTimers: () => this.soundTimersState().timers,
    saveSoundTimer: (input) => this.saveSoundTimer(input),
    deleteSoundTimer: (id) => this.deleteSoundTimer(id),
    eventAlerts: () => this.eventAlertsScreen(),
    saveEventAlerts: (file) => this.saveEventAlerts(file),
    testEventAlert: (draft) => this.testEventAlert(draft),
    alertVolume: () => this.host.redeems?.snapshot().alertVolume ?? DEFAULT_ALERT_VOLUME,
    shoutoutVolume: () => this.shoutoutClipState().volume,
    saveAlertVolume: (volume) => this.saveAlertVolume(volume),
    saveShoutoutVolume: (volume) => this.saveShoutoutVolume(volume),
    testShoutoutClip: (login) => this.testShoutoutClip(login),
    ttsPanel: () => this.ttsPanel(),
    saveTtsSettings: (patch) => this.saveTtsSettings(patch),
    saveSettings: (patch) => this.updateSettings(asSettingsPatch(patch), "mcp"),
    setUpdateAutoCheck: (on) => this.setUpdateAutoCheck(on),
    connectionStatus: () => this.status,
    obsConnection: () => this.obsConnection(),
    updateStatus: () => this.updateStatus(),
    highlights: () => this.highlights(),
    blockedWords: () => this.syncBlockedWords(),
    saveBlockedWords: (input) => this.saveBlockedWords(input),
    askScreen: () => this.askScreen(),
    saveAskProfile: (profile) => this.askSave(profile),
    deleteAskProfile: (id) => this.askDelete(id),
    clearAskMemory: (id) => this.askClearMemory(id),
    testAskText: (id, question, personaId) => this.askTestText(id, question, personaId),
    botState: () => this.botState(),
    botLink: () => this.botLink(),
    startEmbeddedBot: async () => {
      await startEmbeddedBot(this.stageContext());
      return this.botLifecycleState();
    },
    stopEmbeddedBot: async () => {
      await stopEmbeddedBot(this.stageContext());
      return this.botLifecycleState();
    },
    saveCommand: (input) => this.botSaveCommand(input),
    saveTimer: (input) => this.botSaveTimer(input),
    saveHook: (input) => this.botSaveHook(input),
    deleteHook: (id) => this.botDeleteHook(id),
    testHook: (id) => this.botTestHook(id),
    invokeBotCommand: (input) => this.botInvokeCommand(input),
    polls: () => this.pollsScreen(),
    pollsStart: (draft) => this.pollsStart(draft),
    pollsEnd: () => this.pollsEnd(),
    pollsCancel: () => this.pollsCancel(),
    pollsRerun: (id) => this.pollsRerun(id),
    pollsAnnounce: (on) => Promise.resolve(this.pollsAnnounce(on)),
    pollsShowGraph: (on) => Promise.resolve(this.pollsShowGraph(on)),
    pollsGraphStyle: (style) => Promise.resolve(this.pollsGraphStyle(style)),
    searchCategories: (query, platform) => this.searchCategories(query, platform),
    streamTags: () => this.stream?.tags ?? null,
    soundTimerTest: (id) => this.testSoundTimer(id),
    ttsInject: (payload) => this.ttsInject(payload),
    ttsCommand: (command, id) => this.ttsCommand(command, id),
    alertSkip: () => this.skipAlert(),
    alertClear: () => this.clearAlerts(),
    postBotChat: (text, platforms) => this.postBotChat(text, platforms),
    sendChatAsSelf: (text, platforms) => this.sendChat(text, {
      twitch: platforms.includes("twitch"),
      youtube: platforms.includes("youtube"),
      kick: platforms.includes("kick"),
    }),
    unbanRequests: () => this.snapshot().unbanRequests,
    resolveUnbanRequest: (requestId, decision, resolutionText) => this.resolveUnbanRequest(requestId, decision, resolutionText),
    pinTwitchMessage: (messageId, durationSeconds) => this.pinTwitchMessage(messageId, durationSeconds),
    unpinTwitchMessage: (messageId) => this.unpinTwitchMessage(messageId),
    showOverlayLayout: (layoutId) => this.showOverlayLayout(layoutId),
    saveOverlayScenes: (patch) => this.saveOverlayScenes(patch),
    duplicateOverlayLayout: (layoutId) => this.duplicateOverlayLayout(layoutId),
    createOverlayLayout: (sourceLayoutId, name) => this.createOverlayLayout(sourceLayoutId, name),
    renameOverlayLayout: (layoutId, name) => this.renameOverlayLayout(layoutId, name),
    deleteOverlayLayout: (layoutId) => this.deleteOverlayLayout(layoutId),
    resetOverlayGoal: (widgetId) => this.resetOverlayGoal(widgetId),
    commandOverlayTimer: (widgetId, command) => {
      this.commandOverlayTimer(widgetId, command);
    },
    pressOverlayWidgetButton: (widgetId, fieldId) => {
      this.pressOverlayWidgetButton(widgetId, fieldId);
    },
    widgetPackages: () => listInstalledPackages(path.dirname(this.settings.file)),
    widgetRegistryUpdates: async () => (await this.checkOverlayRegistries()).updates,
    obsScenes: () => this.host.chat?.obsConnection().scenes ?? [],
    testRedeem: (rewardId) => this.testRedeem(rewardId),
    triggerAction: (ruleId) => this.triggerAction(ruleId),
    moderate: (command) => this.moderate(command),
    shieldMode: () => this.shieldModeView(),
    setShieldMode: (active) => this.setShieldMode(active),
    updateStreams: (request) => this.updateStreams(request),
    deleteReward: (rewardId, title) => this.deleteReward(rewardId, title),
    createReward: (title, cost, extras) => this.createReward(title, cost, extras),
    updateReward: (rewardId, patch) => this.updateReward(rewardId, patch),
    redeemCapability: () => {
      // The two flags only: the snapshot's overlay address and sound folder stay in the desk.
      const snapshot = this.host.redeems?.snapshot();
      return snapshot ? { canManage: snapshot.canManage, scopeMissing: snapshot.scopeMissing } : null;
    },
    deleteCommand: (id) => this.botDeleteCommand(id),
    deleteTimer: (id) => this.botDeleteTimer(id),
    actionsSave: (rules) => this.actionsSave(rules),
    actionsSetEnabled: (enabled) => this.actionsSetEnabled(enabled),
    actionsPanic: () => this.actionsPanic(),
    messageTarget: (messageId) => this.messageTarget(messageId),
    settings: () => this.settings.load(),
    auth: () => this.auth.state(),
    youtubeDesk: () => this.youtubeDeskState(),
    kickDesk: () => this.kickDeskState(),
    kickLive: () => this.kick.snapshot().live === true,
    streamLive: () => this.stream?.live === true,
    youtubeState: () => this.status.youtube.state,
    botRemote: () => this.botLink().mode === "server",
  });
  private mcpService: McpService | null = null;
  private mcpConfirm: McpConfirmer = async () => "deny";
  private highlightsService: HighlightsService | null = null;
  private cantripService: CantripService | null = null;
  private hostedOrchestrator: HostedRunOrchestrator | null = null;
  private poolSyncEngine: CantripPoolSync | null = null;
  private poolSyncAccountId: string | null = null;
  /** The updater's own session, attached once index.ts builds it. Reads and the auto-check write only. */
  private updateSession: { screen(): UpdateScreen; setAutoCheck(on: boolean, source?: "ui" | "mcp" | "app"): Promise<UpdateScreen> } | null = null;

  /** Attach the updater session the window's `app:update-*` entries already use. */
  attachUpdates(session: { screen(): UpdateScreen; setAutoCheck(on: boolean, source?: "ui" | "mcp" | "app"): Promise<UpdateScreen> }): void {
    this.updateSession = session;
  }

  /** The last recorded update screen. This never starts a check. */
  updateStatus(): UpdateScreen | null {
    return this.updateSession?.screen() ?? null;
  }

  /** The updater's own `setAutoCheck`, the entry `app:update-auto` reaches. */
  setUpdateAutoCheck(on: boolean): Promise<UpdateScreen> {
    if (!this.updateSession) return Promise.reject(new Error("The update check is not available."));
    return this.updateSession.setAutoCheck(on, "mcp");
  }

  /** The in-app dialog. A missing window denies the call. */
  setMcpConfirm(confirm: McpConfirmer): void {
    this.mcpConfirm = confirm;
  }

  /**
   * One shared highlights service for the window IPC and the recorder's
   * auto-prepare edge, so cancelling a run from the desk reaches the runner
   * that started it.
   */
  highlights(): HighlightsService {
    if (!this.highlightsService) {
      this.highlightsService = new HighlightsService({
        configDir: path.dirname(this.settings.file),
        settings: () => this.settings.load().highlights,
        reelThumbnailStyle: () => this.settings.load().reelThumbnailStyle,
        vodThumbnailStyle: () => this.settings.load().vodThumbnailStyle,
        thumbnailRenderer: this.overlayRenderer,
        connections: askHighlightsConnections(() => path.dirname(this.settings.file)),
        fetchImpl: this.fetchImpl,
        log: (message) => this.log.warn(message),
        videos: {
          broadcasterId: async () => {
            if (!this.auth.state().loggedIn) return null;
            const login = this.settings.load().twitchChannel.trim();
            if (!login) return null;
            try {
              return await this.helix.getUserId(login);
            } catch {
              return null;
            }
          },
          getArchivedVideos: (userId, first) => this.helix.getArchivedVideos(userId, first),
        },
        clips: {
          tokenUserId: async () => {
            if (!this.auth.state().loggedIn) return null;
            return this.auth.state().userId;
          },
          createClipFromVod: (input, signal) => this.helix.createClipFromVod(input, signal),
          getClipsById: (ids, signal) => this.helix.getClipsById(ids, signal),
          getClipDownloads: (input, signal) => this.helix.getClipDownloads(input, signal),
          listClipsByBroadcaster: (input, signal) => this.helix.listClipsByBroadcaster(input, signal),
        },
        clipsScope: () => {
          // The picker's "Past streams" group must not offer a start that the
          // clips step would refuse. The check is the same auth state the
          // Accounts per-scope line reads.
          const auth = this.auth.state();
          return auth.loggedIn && !auth.missingScopes.includes(CLIPS_SCOPE);
        },
        hostedResumable: () => this.cantrip().isLinked(),
        hostedRender: (runId) => this.hosted().submitPicksAndDrive(runId),
        hostedValidatePicks: (runId) => this.hosted().validateSelectionPicks(runId),
        hostedCancel: (runId) => this.hosted().cancelHostedRun(runId),
        hostedConvert: (runId) => this.hosted().convertHostedToLocal(runId),
        hostedConvertPreview: (runId) => this.hosted().convertPreview(runId),
        uploads: uploadsProvider({
          connected: () => this.youtubeSend.uploadsConnected(),
          canUpload: () => this.youtubeSend.uploadsCanUpload(),
          publishGuard: () => this.youtubeSend.uploadsGuard(),
          client: (guard) => this.youtubeSend.uploadsClient(guard),
          listVideos: () => this.youtubeSend.listMyVideos(),
          log: (message) => this.log.warn(message),
        }),
      });
    }
    return this.highlightsService;
  }

  /**
   * The Cantrip hosting door: a typed client, sealed grant custody, and the
   * device-grant connect state. Built lazily like Highlights and Accounts.
   */
  cantrip(): CantripService {
    if (!this.cantripService) {
      this.cantripService = new CantripService({
        configDir: path.dirname(this.settings.file),
        fetchImpl: this.fetchImpl,
        openExternal: this.openExternal,
        log: (message) => this.log.warn(message),
      });
    }
    return this.cantripService;
  }

  /**
   * The per-account pool-sync engine (Wave 5.6), built lazily from the linked
   * grant's id. It is the desktop half of the pool: metadata sync, explicit
   * keep, delete discipline, and the kept-claim ledger. The ledger holds no
   * secret and lives beside the pool store.
   */
  poolSync(): CantripPoolSync | null {
    const cantrip = this.cantrip();
    const accountId = cantrip.grantId();
    if (!accountId) return null;
    if (this.poolSyncEngine && this.poolSyncAccountId === accountId) return this.poolSyncEngine;
    const highlights = this.highlights();
    const configDir = path.dirname(this.settings.file);
    const engine = new CantripPoolSync({
      ledgerFile: path.join(highlightsRoot(configDir), "pool", POOL_SYNC_LEDGER_FILE),
      accountId,
      client: () => (cantrip.isLinked() ? cantrip.jobClient() : null),
      listEntries: () => highlights.poolSyncEntries(),
      localMediaPresent: (entry) => highlights.poolEntryMediaPresent(entry.poolId),
      buildMedia: (entry) => highlights.buildPoolEntryMedia(entry.poolId),
      log: (message) => this.log.warn(message),
    });
    cantrip.attachPoolSync(engine);
    highlights.setPoolSyncBridge({
      syncOnView: () => engine.syncNow("pool-view"),
      markMutated: () => engine.markPoolMutated(),
      beforeDelete: (entryRef) => engine.beforeLocalDelete(entryRef),
      shelfFor: (entryRef) => engine.shelfFor(entryRef),
      isKeeping: (entryRef) => engine.isKeeping(entryRef),
      keepError: (entryRef) => engine.keepError(entryRef),
      serverIdFor: (entryRef) => engine.serverIdFor(entryRef),
      linked: () => cantrip.isLinked(),
      quota: () => engine.quota(),
      pending: () => engine.isPending(),
      notice: () => engine.lastError(),
    });
    this.poolSyncEngine = engine;
    this.poolSyncAccountId = accountId;
    return engine;
  }

  /**
   * The hosted highlights orchestrator: it creates ordinary runs through the
   * highlights store, drives the Cantrip job routes through the connect
   * service's typed client, and parks progress in `hosted.json`.
   */
  hosted(): HostedRunOrchestrator {
    if (!this.hostedOrchestrator) {
      const highlights = this.highlights();
      this.hostedOrchestrator = new HostedRunOrchestrator({
        store: highlights.hostedStore(),
        media: highlights.hostedMedia(),
        client: this.cantrip().jobClient(),
        createRun: (input) => highlights.createHostedRun(input),
        createRunFromPool: (entryIds) => highlights.createHostedRunFromPool(entryIds),
        clips: highlights.hostedClipDriver(),
        sessionSignals: (sessionId) => highlights.hostedSessionSignals(sessionId),
        resumeLocal: (runId) => highlights.resumeLocalRun(runId),
        keptKeysFor: ({ sources, fingerprints }) => this.poolSync()?.keptKeysForRun(sources, fingerprints) ?? new Set<string>(),
        onJobCompleted: ({ jobId, poolEntries }) => this.poolSync()?.markSidecarJobCompleted(poolEntries, jobId),
        settings: () => this.settings.load().highlights,
        log: (message) => this.log.warn(message),
      });
    }
    return this.hostedOrchestrator;
  }

  /**
   * Every settings save the app itself makes passes through here: the
   * window's, its close-time flush, and `settings_set`. A Highlights step
   * whose saved brain has just changed, into the agent or out of it, loses
   * every run parked for it in the same breath (#539), so the park is gone
   * when the person reassigns the step rather than the next time something
   * reads it, and the agent's new turn starts with no stale wait. This hook
   * is what an in-app save guarantees; a settings file edited by hand,
   * outside the app, never passes through it. Such a park is neither listed
   * nor submittable while the step's brain is not the agent, and the next
   * in-app save that changes the step's brain clears it. A failed save never
   * reaches this hook, and a park that cannot be cleared fails the save it
   * did not cause.
   */
  override updateSettings(patch: SettingsPatch, source?: SettingsChangeSource): Promise<Settings> {
    const before = this.settings.load().highlights;
    return super.updateSettings(patch, source).then(async (next) => {
      await this.highlightsService?.brainsChanged(before, next.highlights).catch(() => undefined);
      return next;
    });
  }

  protected stageContext() {
    return { ...super.stageContext(), highlights: () => this.highlights() };
  }

  async start(): Promise<void> {
    const settings = this.settings.load();
    const port = await this.server.start(settings.overlayPort);
    this.status = {
      ...this.status,
      overlay: overlayEndpoint(true, this.server.host, port),
    };
    await startStages(this.stageContext());
    try {
      await this.syncBlockedWords();
    } catch (err) {
      this.log.error("blocked words were not migrated", { message: redactError(err) });
    }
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
    // Hosted runs parked by a previous process re-attach here: the server is
    // the source of truth. Fire-and-forget so a slow network never delays app
    // start; the startup reconcile skips their non-terminal sidecars.
    void this.hosted().reattachHostedRuns().catch((err: unknown) => {
      this.log.warn(`hosted: re-attach failed: ${redactError(err)}`);
    });
    // A grant loaded from the vault is the pool-sync service-start trigger.
    // Building the engine is cheap; the sync itself is debounced and offline
    // failures stay pending for the next trigger.
    try {
      this.poolSync();
    } catch (err) {
      this.log.warn(`pool sync: could not start: ${redactError(err)}`);
    }
    this.log.info(`${brand.slug} started`, {
      version: this.version,
      overlayPort: port,
      clientIdSet: settings.twitchClientId.length > 0,
    });
  }


  async stop(): Promise<void> {
    this.stopTips();
    this.cantripService?.stop();
    this.hostedOrchestrator?.stop();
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
    return this.redeems.refresh();
  }


  saveRedeem(mapping: RedeemMapping): Promise<RedeemSnapshot> {
    return this.redeems.save(mapping);
  }


  createReward(title: string, cost: number, extras: RedeemCreateFields = {}): Promise<RedeemSnapshot> {
    return this.redeems.create(title, cost, extras);
  }


  updateReward(rewardId: string, patch: RedeemWriteFields): Promise<RedeemSnapshot> {
    return this.redeems.update(rewardId, patch);
  }

  deleteReward(rewardId: string, title: string): Promise<RedeemSnapshot> {
    return this.redeems.delete(rewardId, title);
  }

  restoreHiddenReward(rewardId: string): Promise<RedeemSnapshot> {
    return this.redeems.restore(rewardId);
  }


  importTwitchPreview(): Promise<ImportPreview> {
    return this.redeems.importTwitch();
  }


  previewPasted(payload: unknown): Promise<ImportPreview> {
    return this.redeems.previewPasted(payload);
  }


  importAccount(secret: string): Promise<ImportPreview> {
    return this.redeems.importAccount(secret);
  }


  applyImport(payload: unknown): Promise<ImportApplyResult> {
    return this.redeems.apply(payload);
  }


  testRedeem(rewardId: string, draft?: RedeemMapping): Promise<void> {
    return this.redeems.test(rewardId, draft);
  }


  skipAlert(): RedeemSnapshot {
    return this.redeems.skip();
  }


  clearAlerts(): RedeemSnapshot {
    return this.redeems.clear();
  }


  listFonts(): Promise<{ id: string; family: string; format: string }[]> {
    return this.overlaySpeech.listFonts();
  }

  installFont(file: string): Promise<{ id: string; family: string; format: string }> {
    return this.overlaySpeech.installFont(file);
  }

  saveChatPreset(preset: unknown): Promise<ChatOverlayFile> {
    return this.overlaySpeech.saveChatPreset(preset);
  }

  createChatPreset(name: string, basedOnId: string): Promise<ChatOverlayFile> {
    return this.overlaySpeech.createChatPreset(name, basedOnId);
  }

  deleteChatPreset(id: string): Promise<ChatOverlayFile> {
    return this.overlaySpeech.deleteChatPreset(id);
  }

  overlayLayoutState(): { active: boolean } {
    return this.overlaySpeech.overlayLayoutState();
  }

  adoptOverlayLayout(presetId: string): Promise<{ active: boolean }> {
    return this.overlaySpeech.adoptOverlayLayout(presetId);
  }

  overlayLayoutScreen(): OverlayLayoutScreen {
    return this.overlaySpeech.overlayLayoutScreen();
  }

  commitOverlayWidget(widgetId: string, transform: WidgetTransform): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.commitOverlayWidget(widgetId, transform);
  }

  previewOverlayWidget(widgetId: string, transform: WidgetTransform, live: boolean): void {
    this.overlaySpeech.previewOverlayWidget(widgetId, transform, live);
  }

  settleOverlayDrag(): void {
    this.overlaySpeech.settleOverlayDrag();
  }

  patchOverlayWidget(widgetId: string, patch: { locked?: boolean; hidden?: boolean }): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.patchOverlayWidget(widgetId, patch);
  }

  saveOverlayStack(order: { id: string; z: number }[]): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.saveOverlayStack(order);
  }

  setOverlayCanvas(patch: OverlayCanvasPatch): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.setOverlayCanvas(patch);
  }

  duplicateOverlayWidget(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.duplicateOverlayWidget(widgetId);
  }

  addOverlayWidget(type: string): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.addOverlayWidget(type);
  }

  removeOverlayWidget(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.removeOverlayWidget(widgetId);
  }

  restoreOverlayWidget(widget: LayoutWidget): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.restoreOverlayWidget(widget);
  }

  saveOverlayWidgetSettings(widgetId: string, settings: Record<string, unknown>): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.saveOverlayWidgetSettings(widgetId, settings);
  }

  resetOverlayGoal(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.resetOverlayGoal(widgetId);
  }

  commandOverlayTimer(widgetId: string, command: "start" | "pause" | "reset"): void {
    this.overlaySpeech.commandOverlayTimer(widgetId, command);
  }

  previewOverlayTest(kind: string, onStream: boolean): void {
    this.overlaySpeech.previewOverlayTest(kind, onStream);
  }

  previewOverlayAudio(on: boolean): void {
    this.overlaySpeech.previewOverlayAudio(on);
  }

  pressOverlayWidgetButton(widgetId: string, fieldId: string): void {
    this.overlaySpeech.pressOverlayWidgetButton(widgetId, fieldId);
  }

  overlayWidgetLogs(): { id: string; level: "info" | "warn" | "error"; message: string }[] {
    return this.overlaySpeech.overlayWidgetLogs();
  }

  importOverlayMedia(source: string, kind: "image" | "video" | "sound"): Promise<string> {
    return this.overlaySpeech.importOverlayMedia(source, kind);
  }

  inspectOverlayPackageBytes(bytes: Buffer, kind: "widget" | "layout" | "auto", expected?: string) {
    return this.overlaySpeech.inspectOverlayPackageBytes(bytes, kind, expected);
  }

  inspectOverlayPackageDirectory(root: string) {
    return this.overlaySpeech.inspectOverlayPackageDirectory(root);
  }

  inspectOverlayPackageUrl(url: string, expected: string) {
    return this.overlaySpeech.inspectOverlayPackageUrl(url, expected);
  }

  checkOverlayRegistries() {
    return this.overlaySpeech.checkOverlayRegistries();
  }

  reviewOverlayRegistryPackage(packageId: string) {
    return this.overlaySpeech.reviewOverlayRegistryPackage(packageId);
  }

  acceptOverlayPackage(token: string, acknowledged: boolean) {
    return this.overlaySpeech.acceptOverlayPackage(token, acknowledged);
  }

  cancelOverlayPackage(token: string): void {
    this.overlaySpeech.cancelOverlayPackage(token);
  }

  addOverlayPackage(packageId: string, version: string) {
    return this.overlaySpeech.addOverlayPackage(packageId, version);
  }

  exportOverlayWidgetPackage(widgetId: string) {
    return this.overlaySpeech.exportOverlayWidgetPackage(widgetId);
  }

  layoutExportFonts() {
    return this.overlaySpeech.layoutExportFonts();
  }

  exportOverlayLayoutPackage(includeFonts = false) {
    return this.overlaySpeech.exportOverlayLayoutPackage(includeFonts);
  }

  showOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.showOverlayLayout(layoutId);
  }

  copyOverlayLayout(): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.copyOverlayLayout();
  }

  duplicateOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.duplicateOverlayLayout(layoutId);
  }

  createOverlayLayout(sourceLayoutId: string, name: string): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.createOverlayLayout(sourceLayoutId, name);
  }

  renameOverlayLayout(layoutId: string, name: string): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.renameOverlayLayout(layoutId, name);
  }

  deleteOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.deleteOverlayLayout(layoutId);
  }

  saveOverlayScenes(patch: { defaultLayoutId?: string; transition?: "cut" | "fade"; fadeMs?: number; map?: SceneBinding[] }): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.saveOverlayScenes(patch);
  }

  setOverlayPrimary(layoutId: string, platform: "twitch" | "youtube" | "kick" | "rumble"): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.setOverlayPrimary(layoutId, platform);
  }

  useOverlayPositionEverywhere(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.overlaySpeech.useOverlayPositionEverywhere(widgetId);
  }

  obsConnection(): ObsConnectionPublic {
    return this.overlaySpeech.obsConnection();
  }

  saveObsConnection(patch: { host?: string; port?: number; password?: string; connect?: boolean; allowRemote?: boolean }): Promise<ObsConnectionPublic> {
    return this.overlaySpeech.saveObsConnection(patch);
  }

  ttsPanel(): Promise<TtsPanel> {
    return this.overlaySpeech.ttsPanel();
  }

  ttsCommand(command: string, id?: string): Promise<TtsPanel> {
    return this.overlaySpeech.ttsCommand(command, id);
  }

  ttsInject(payload: unknown): Promise<TtsPanel> {
    return this.overlaySpeech.ttsInject(payload);
  }

  ttsLibrary(op: string, id = ""): Promise<TtsPanel> {
    return this.overlaySpeech.ttsLibrary(op, id);
  }

  characterVoices(op: "list" | "rescan" | "open-folder"): Promise<TtsPanel> {
    return this.overlaySpeech.characterVoices(op);
  }

  previewCharacterVoice(input: { voiceId: string; pitch: number; lengthScale?: number | null; text?: string; voice?: string; profileVoice?: string; modelPath?: string }): Promise<TtsPanel> {
    return this.overlaySpeech.previewCharacterVoice(input);
  }

  importCharacterVoices(paths: readonly string[], replace = false): Promise<TtsPanel> {
    return this.overlaySpeech.importCharacterVoices(paths, replace);
  }

  installCharacterVoices(mode: "download" | "skip" | "repair"): Promise<TtsPanel> {
    const which = mode === "skip" || mode === "repair" ? mode : "download";
    return this.overlaySpeech.installCharacterVoices(which);
  }

  cancelCharacterVoiceInstall(): Promise<TtsPanel> {
    return this.overlaySpeech.cancelCharacterVoiceInstall();
  }

  removeCharacterVoiceRuntime(): Promise<TtsPanel> {
    return this.overlaySpeech.removeCharacterVoiceRuntime();
  }

  acceptCharacterBaseModels(folder: string): Promise<TtsPanel> {
    return this.overlaySpeech.acceptCharacterBaseModels(folder);
  }

  async saveTtsSettings(patch: unknown): Promise<TtsPanel> {
    return this.overlaySpeech.saveTtsSettings(patch);
  }

  ttsCardImage(): Promise<{ mime: string; bytes: Buffer } | null> {
    return this.overlaySpeech.ttsCardImage();
  }

  setShortcutHooks(hooks: ShortcutHooks | null): void {
    this.overlaySpeech.setShortcutHooks(hooks);
  }

  soundTimersState(): SoundTimersSnapshot {
    return this.overlaySpeech.soundTimersState();
  }

  saveSoundTimer(input: SoundTimerInput): Promise<SoundTimersSnapshot> {
    return this.overlaySpeech.saveSoundTimer(input);
  }

  deleteSoundTimer(id: string): Promise<SoundTimersSnapshot> {
    return this.overlaySpeech.deleteSoundTimer(id);
  }

  saveAlertVolume(volume: unknown): Promise<RedeemSnapshot> {
    return this.redeems.setAlertVolume(volume);
  }

  saveShoutoutVolume(volume: unknown): Promise<number> {
    return this.redeems.setShoutoutVolume(volume);
  }

  saveSoundTimerAudio(patch: { volume?: unknown }): Promise<SoundTimersSnapshot> {
    return this.overlaySpeech.saveSoundTimerAudio(patch);
  }

  testSoundTimer(id: string): Promise<void> {
    return this.overlaySpeech.testSoundTimer(id);
  }


  mcpState(): McpPublicState {
    return this.mcp().state();
  }

  /**
   * The two non-secret values the Settings copy action needs. The token is not
   * here and there is no read of the store's digests: the window already has
   * the secret only while the show-once reveal is on screen.
   */
  mcpClientInfo(): { port: number; shimPath: string } {
    const bound = this.server.port;
    return {
      port: bound > 0 ? bound : this.settings.load().overlayPort,
      shimPath: mcpShimScript(),
    };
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

  mcpSetExpiry(id: string, expiresAt: number | null): Promise<McpPublicState> {
    return this.mcp().setExpiry(id, expiresAt);
  }

  mcpSetAllow(id: string, patch: unknown): Promise<McpPublicState> {
    return this.mcp().setAllow(id, mcpAllowPatch(patch));
  }

  mcpAudit(): McpAuditView[] {
    return this.mcp().auditRecent();
  }

  mcpAuditClear(): Promise<McpAuditView[]> {
    return this.mcp().auditClear();
  }

  mcpAuditExport(): { name: string; text: string } {
    return this.mcp().auditExport();
  }

  /**
   * One JSON bundle for support (#489). The save dialog and file write stay
   * in the window IPC handler; this call assembles in the main process and
   * returns the text to that handler, never to the window.
   */
  diagnosticsExport(): { name: string; text: string } {
    const dir = path.dirname(this.settings.file);
    return buildDiagnostics({
      dir,
      settings: this.settings,
      mcpAuditExport: () => this.mcp().auditExport(),
      mcpEnabled: () => this.mcp().state().enabled,
      modLog: () => this.host.bot?.service.modLog() ?? [],
      changeLog: () => this.host.bot?.service.changeLog() ?? [],
      highlightsIndex: () => this.highlights().runIndex(),
      highlightsReport: (runId) => this.highlights().runReport(runId),
      askHistory: () => this.askHistory(),
      appVersion: this.version,
      platform: process.platform,
      arch: process.arch,
      now: () => Date.now(),
      botMode: () => this.botLink().mode,
    });
  }

  private mcp(): McpService {
    if (!this.mcpService) {
      this.mcpService = new McpService({
        dir: path.dirname(this.settings.file),
        log: this.log,
        server: this.server,
        version: this.version,
        desk: () => this.assistant.desk(),
        confirm: (prompt) => this.mcpConfirm(prompt),
        board: this.askBoard,
      });
    }
    return this.mcpService;
  }

}

