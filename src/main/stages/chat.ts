import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChatOverlayFile } from "../../shared/chat-overlay";
import { MAX_CHAT_MESSAGES } from "../../shared/defaults";
import { filterEnabled } from "../../shared/platform/selection";
import {
  chatBoxRect,
  normalizeChatOverlayFile,
  normalizePreset,
  overlayAuthorIdentity,
  parseTtsBaseUrl,
  projectChatOverlay,
  resolvePreset,
  slugPreset,
  uniquePresetId,
  type OverlayAuthorIdentity,
} from "../../shared/chat-overlay";
import { existingYoutubeDesk } from "../youtube/desk";
import type { TtsPanel } from "../../shared/tts";
import { writePrivateJson } from "../../shared/private-file";
import { overlayHelloMessage } from "../redeems/overlay-page";
import { buildCombinedOverlay, buildLayoutShell, buildTtsOverlayPage, overlayLayer } from "../redeems/combined-overlay";
import {
  applyPageTickets,
  authenticateDocument,
  documentResponseHeaders,
  logicalPage,
  mintChatDocumentTicket,
  mintLegacyChatDocumentTicket,
  sendDocumentRefusal,
} from "../overlay-documents";
import type { TicketBindings } from "../overlay-tickets";
import { audioOwnerIds, publicObsConnection, type ObsConnectionPublic, type ObsSceneInfo } from "../../shared/obs-connection";
import { applyLiveFact, emptyLiveFeed, liveEventFact, liveTextForWidgets, type LiveFeed } from "../../shared/live-feed";
import { readLiveValues, type LivePlatform, type LiveValueKey } from "../../shared/live-snapshot";
import { layoutMessage, resolveLayout, type LayoutWidget, type OverlayCanvasPatch, type OverlayLayoutFile, type OverlayLayoutScreen, type SceneBinding, type WidgetTransform } from "../../shared/overlay-layout";
import { rememberEvents } from "../../shared/overlay-widgets";
import {
  isPreviewTestKind,
  previewAudience,
  previewChatLine,
  previewSpeech,
  previewStreamFrame,
} from "../../shared/overlay-preview";
import { streamEventFrame } from "../../shared/event-frame";
import type { StreamEvent } from "../../shared/stream-event";
import { importLayoutMedia, serveLayoutMedia } from "../overlay-media";
import { ObsClient, type ObsWire } from "../obs/client";
import { loadObsConnection, saveObsConnection, type ObsConnectionPatch } from "../obs/file";
import { OverlayLayouts, readOverlayLayout } from "../overlay-layout";
import { listInstalledPackages, PackageDesk, readInstalledPackageIds, type PackageFetcher } from "../widget-packages";
import { FileWidgetRegistry, checkRegistries, defaultRegistryFetcher, loadRegistryFile, registryPath } from "../widget-registry";
import type { RegistryEntry, RegistryUpdate } from "../../shared/widget-registry";
import { WidgetHost } from "../widget-host";
import { buildChatOverlayPage } from "../chat/page";
import type { AppContext, StageModule } from "./types";
import { TtsClient } from "../tts/client";
import { BuiltinSpeech, type CharacterVoiceOutcome, type CharacterVoiceRequest } from "../tts/builtin";
import { describeAlertOverlay } from "../../shared/alert-overlay";
import { EventAlerts } from "../event-alerts";
import { SessionSignalsRecorder, signalFromStreamEvent } from "../highlights/recorder";
import { HighlightsAutoPrepare } from "../highlights/auto-prepare";
import { streamEdge } from "./stream-edge";
import type { HighlightSignals } from "../../shared/highlights-signals";
import { PresentationLock } from "../../shared/presentation-lock";
import type { AskClip } from "../ask-service";
import { fontCatalogBody, FontLibrary, serveInstalledFont } from "../font-library";
import { ttsSettingsPath } from "../tts/settings-file";
import { jsonObject } from "../../shared/record";
import { layoutFor, readCardImage } from "../tts/card";
import { overlayAsset } from "../../shared/overlay-address";
import { nextScales, SPEECH_CARD_HOME, ttsOverlayVolume, type BuiltinTtsSettings } from "../../shared/tts-builtin";
import { ASK_CHARACTER_PLAIN, askBaseSpeaker, characterEngineStillNeeded, normalizeAskFile, resolveAskCharacterVoice, type AskCharacterSetting } from "../../shared/ask-ai";
import { electronUserDataDir } from "../../shared/paths";
import { readVoiceInference } from "../../shared/piper-voices";
import { TtsLibrary } from "../tts/delivery";
import { CHARACTER_BASE_MODELS_NOTE, CHARACTER_ENGINE_FAILED, CHARACTER_ENGINE_OFF_NOTE, CHARACTER_PREVIEW_LINE, CHARACTER_SETUP_HINT, characterEngineReady, characterVoiceIdFromRelative, normalizeCharacterVoiceId } from "../../shared/character-voice";
import { CharacterImportConflict, CharacterVoices } from "../tts/character-voices";
import { CharacterVoiceService, toCharacterOutcome } from "../tts/character-voice-service";
import { RvcHelper } from "../tts/rvc-helper";
import { RvcRuntime } from "../tts/rvc-runtime";

export interface ShortcutHooks {
  status(): { supported: boolean; detail: string };
  apply(actions: { skip: () => void; togglePause: () => void }): { enabled: boolean; detail: string };
  clear(): void;
}

export class ChatOverlayEngine {
  private readonly filePath: string;
  private data: ChatOverlayFile;
  private readonly page: { html: string; hash: string };
  private readonly clients = new Map<string, { preset: string; editor: boolean }>();
  private timer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  private removeOpen: (() => void) | null = null;
  private removeClose: (() => void) | null = null;
  private removeText: (() => void) | null = null;
  private removeLayoutText: (() => void) | null = null;
  private removeLayoutSent: (() => void) | null = null;
  private shortcutNote = "Global shortcuts are off.";
  private shortcutSupported = true;
  private readonly tts: TtsClient;
  private readonly speech: BuiltinSpeech;
  private readonly presentation = new PresentationLock();
  readonly eventAlerts: EventAlerts;
  private readonly fonts: FontLibrary;
  private readonly library: TtsLibrary;
  private readonly voices: CharacterVoices;
  private readonly characterHelper: RvcHelper;
  private readonly characterService: CharacterVoiceService;
  private readonly characterRuntime: RvcRuntime;
  private readonly clips = new Map<string, Buffer>();
  private readonly layouts: OverlayLayouts;
  private feed: LiveFeed = emptyLiveFeed();
  private readonly layoutSockets = new Map<string, { editor: boolean; pinned: boolean; layoutId: string; openedAt: number; owner: boolean }>();
  private recent: StreamEvent[] = [];
  private goalChain: Promise<void> = Promise.resolve();
  private readonly widgetTimers = new Map<string, { elapsedMs: number; running: boolean; at: number }>();
  private readonly signals: SessionSignalsRecorder;
  /** The last OBS streaming level, for the live/stopped edge. Null before the first sight or after a disconnect. */
  private prevStreaming: boolean | null = null;
  /** Whether the open session was opened by the stream-live edge (so it is archived at stream-stop). */
  private sessionStreamOpened = false;
  /** Whether the open session has already been archived (stream-stop while recording). */
  private sessionArchived = false;
  private autoPrepare: HighlightsAutoPrepare | null = null;
  private signalsChat: (() => void) | null = null;
  private signalsEvents: (() => void) | null = null;
  /** The bus re-notifies on replace; a replaced line is not a second chat message. */
  private readonly signalChatIds = new Set<string>();
  private obs: ObsClient | null = null;
  private obsScenes: ObsSceneInfo[] = [];
  private obsStudio = false;
  private obsConnected = false;
  private obsNotice = "";
  private liveSent = "";
  private obsSent = "";
  private saving: Promise<void> = Promise.resolve();
  private readonly packages: PackageDesk;
  private readonly widgets: WidgetHost;
  private registryOffers = new Map<string, RegistryEntry>();

  constructor(
    private readonly ctx: AppContext,
    fetchImpl?: typeof fetch,
  ) {
    this.filePath = path.join(path.dirname(ctx.settings.file), "chat-overlay.json");
    this.data = this.read();
    this.page = buildChatOverlayPage(ctx.version);
    this.tts = new TtsClient(() => this.data.ttsBaseUrl, fetchImpl);
    this.library = new TtsLibrary(path.join(electronUserDataDir(), "tts"), fetchImpl);
    this.voices = new CharacterVoices({
      settings: () => this.speech.read(),
      cacheFile: path.join(path.dirname(ctx.settings.file), "character-voices.json"),
    });
    this.fonts = new FontLibrary(path.dirname(ctx.settings.file));
    this.characterHelper = new RvcHelper({
      // The engine directory itself (installed.json + python/ live directly
      // under tts/rvc, where RvcRuntime installs them) — not the tts parent.
      engineRoot: path.join(electronUserDataDir(), "tts", "rvc"),
      voicesDir: () => this.voices.folder(),
      device: () => this.characterDevice(),
      precision: () => this.speech.read().characterVoicePrecision,
    });
    this.characterService = new CharacterVoiceService(this.voices, this.characterHelper);
    this.speech = new BuiltinSpeech(path.dirname(ctx.settings.file), {
      broadcast: (event) => this.ctx.server.broadcast(event, "/ws/tts"),
      overlayCount: () => this.ctx.server.clientCount("/ws/tts"),
      holdWav: (id, wav) => {
        this.clips.set(id, wav);
        if (this.clips.size > 20) {
          const oldest = this.clips.keys().next().value;
          if (oldest) this.clips.delete(oldest);
        }
      },
      playLocal: (deviceId, wav) => this.ctx.emit({ type: "tts-play-local", deviceId, wavBase64: wav.toString("base64") }),
      audioPath: (id) => {
        // The audio route now requires a `tts` ticket (#804); mint a fresh one
        // per URL so the clip stays behind the same auth as the socket upgrade.
        const ticket = this.ctx.server.overlayAuth.signer().mintSocketTicket("tts");
        return overlayAsset("", `/overlay/tts-audio/${id}?ticket=${encodeURIComponent(ticket)}`);
      },
    }, () => Date.now(), ctx.log, undefined, this.presentation, {
      convert: (wav, request) => this.convertCharacter(wav, request),
      warm: (voiceId?: string) => {
        if (voiceId) this.warmCharacterVoice(voiceId);
        else this.warmCharacterEngine();
      },
      ready: () => this.characterHelper.running(),
      voiceIdentity: (voiceId: string) => this.characterService.fileIdentity(voiceId),
    });
    this.characterRuntime = new RvcRuntime({
      root: path.join(electronUserDataDir(), "tts"),
      voicesDir: () => this.voices.folder(),
      preference: () => this.speech.read().characterDevice,
      // Install/repair/remove rotate or delete the tree the helper runs
      // from; stop it first.
      onBeforeMutate: () => this.characterHelper.close(),
    });
    this.eventAlerts = new EventAlerts({
      dir: path.dirname(ctx.settings.file),
      media: ctx.host.media,
      lock: this.presentation,
      speech: this.speech,
      holdClip: (bytes, mime) => ctx.host.clips.hold(bytes, mime),
      registerClips: () => ctx.host.clips.register(ctx.server),
      broadcast: (event) => ctx.server.broadcast(event, "/ws/alerts"),
      overlayCount: () => ctx.server.clientCount("/ws/alerts"),
      say: (platform, text) => {
        ctx.host.bot?.service.postEventThank(platform, text);
      },
      log: ctx.log,
    });
    // The live signals writer sits where chat, alerts, and OBS are all
    // reachable. Its file lives beside the other highlights state.
    this.signals = new SessionSignalsRecorder({
      configDir: path.dirname(ctx.settings.file),
      log: ctx.log,
    });
    this.layouts = new OverlayLayouts({
      dir: path.dirname(ctx.settings.file),
      guard: ctx.host.files,
      broadcast: (frame) => this.ctx.server.sendLayout(frame, "all"),
      preview: (frame) => this.ctx.server.sendLayout(frame, "editors"),
      sendTo: (id, frame) => this.ctx.server.sendTo(id, frame),
      chatFile: () => this.data,
      writeChat: (file) => this.replace(file),
      speech: () => this.speech.read(),
      writeSpeech: (patch) => this.speech.save(patch).then(() => undefined),
      pushSpeechStyle: () => this.pushTtsStyle(),
      pushAlertCaption: () => this.pushAlertCaption(),
      onChange: () => this.publishOverlayScreen(),
    });
    this.packages = new PackageDesk(path.dirname(ctx.settings.file), ctx.version);
    this.widgets = new WidgetHost({
      dir: path.dirname(ctx.settings.file),
      guard: ctx.host.files,
      send: (id, event) => this.ctx.server.sendTo(id, event),
      client: (id) => {
        const row = this.layoutSockets.get(id);
        return row ? { editor: row.editor, layoutId: row.layoutId } : null;
      },
      recents: () => this.recent,
      lines: () => this.widgetChatLines(),
      live: (clientId) => this.liveValuesFor(clientId),
      onLog: () => this.publishWidgetLogs(),
      auth: this.ctx.server.overlayAuth,
    });
    this.ctx.setLiveSink?.((fact) => {
      this.feed = applyLiveFact(this.feed, fact);
      this.alignActivePrimary();
      this.publishLive();
      this.publishLiveValues();
    });
  }

  get overlayHash(): string {
    return this.page.hash;
  }

  listFonts(): Promise<{ id: string; family: string; format: string }[]> {
    return this.fonts.facesAsync();
  }

  installFont(file: string): Promise<{ id: string; family: string; format: string }> {
    return fs.promises.readFile(file).then((bytes) => this.fonts.install(bytes, path.basename(file))).then((font) => {
      this.announceFonts();
      return { id: font.id, family: font.family, format: font.format };
    });
  }

  async start(): Promise<void> {
    await this.saving;
    await this.migrateSpeechFont();
    this.handOverRecoveredSession();
    const server = this.ctx.server;
    const configDir = path.dirname(this.ctx.settings.file);
    const sendPage = (res: ServerResponse, html: string): void => {
      res.writeHead(200, documentResponseHeaders(Buffer.byteLength(html)));
      res.end(html);
    };
    const serveDocument = (res: ServerResponse, url: URL, page: Parameters<typeof authenticateDocument>[0]["page"], html: string): void => {
      const auth = authenticateDocument({ server, url, page, dir: configDir, guard: this.ctx.host.files });
      if (!auth.ok) {
        sendDocumentRefusal(res);
        return;
      }
      sendPage(res, applyPageTickets(html, auth.tickets));
    };
    server.registerRoute("GET", "/overlay/chat", (_req, res, url) => {
      serveDocument(res, url, "chat", this.page.html);
    });
    server.registerRoute("GET", "/overlay", (_req, res, url) => {
      const alertsAvailable = !!this.ctx.host.redeems?.alertsPage();
      const page = logicalPage("/overlay", url, alertsAvailable) ?? "combined";
      const auth = authenticateDocument({ server, url, page, dir: configDir, guard: this.ctx.host.files });
      if (!auth.ok) {
        sendDocumentRefusal(res);
        return;
      }
      sendPage(res, applyPageTickets(this.overlayPage(url, auth.bindings), auth.tickets));
    });
    server.registerRoute("GET", "/overlay/tts", (_req, res, url) => {
      serveDocument(res, url, "tts", buildTtsOverlayPage(""));
    });
    server.registerPrefix("GET", "/overlay/tts-audio/", (_req, res, url) => {
      // #804: the audio route serves only with a valid `tts` ticket, the same
      // readTicket semantics the socket upgrade uses. Any failure is the same
      // empty 401 the upgrade path returns, so a prober learns nothing.
      const ticket = url.searchParams.get("ticket");
      const claims = ticket ? this.ctx.server.overlayAuth.signer().verify(ticket) : null;
      if (!claims || claims.scp !== "tts") {
        res.writeHead(401, { "Content-Length": "0", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        res.end();
        return;
      }
      const id = decodeURIComponent(url.pathname.slice("/overlay/tts-audio/".length));
      const wav = this.clips.get(id);
      if (!wav) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length, "Cache-Control": "no-store" });
      res.end(wav);
    });
    server.registerRoute("GET", "/overlay/tts-card", async (_req, res) => {
      const image = await readCardImage(this.speech.read().cardImagePath);
      if (!image) {
        res.writeHead(404, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": image.mime,
        "Content-Length": image.bytes.length,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(image.bytes);
    });
    server.registerPrefix("GET", "/overlay/layout-media/", (_req, res, url) => {
      return serveLayoutMedia(path.dirname(this.ctx.settings.file), res, url.pathname);
    });
    server.registerPrefix("GET", "/overlay/widget/", async (req, res, url) => {
      await serveWidgetDocument(this.widgets, req, res, url);
    });
    server.registerRoute("GET", "/overlay/fonts", async (_req, res) => {
      const body = await fontCatalogBody(this.fonts);
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(body);
    });
    server.registerPrefix("GET", "/overlay/font/", async (_req, res, url) => {
      const served = await serveInstalledFont(this.fonts, url.pathname);
      res.writeHead(served.status, served.headers);
      res.end(served.body ?? undefined);
    });
    this.removeOpen = server.onSocketOpen((pathname, info) => {
      if (pathname === "/ws/layout") {
        this.layoutSockets.set(info.id, {
          editor: info.editor,
          pinned: info.layoutId.length > 0,
          layoutId: info.layoutId,
          openedAt: info.openedAt,
          owner: false,
        });
        this.layouts.send(info.id, info.layoutId);
        try {
          this.widgets.mintTicketsFor(info.id);
        } catch {
          // a minting throw must not kill a just-admitted socket (F8)
        }
        this.pushWidgetState(info.id);
        this.syncAudioOwners();
        return;
      }
      if (pathname === "/ws/tts") {
        this.pushTtsStyle();
        return;
      }
      if (pathname === "/ws/alerts") {
        this.pushAlertCaption();
        this.publishAlertOverlay();
        return;
      }
      if (pathname !== "/ws/overlay-chat") return;
      this.clients.set(info.id, { preset: info.preset, editor: info.editor });
      server.sendTo(info.id, overlayHelloMessage(this.ctx.version, this.page.hash));
      this.pushOne(info.id, info.preset);
      this.ensureTick();
    });
    this.removeClose = server.onSocketClose((pathname, info) => {
      if (pathname === "/ws/alerts") {
        this.publishAlertOverlay();
        return;
      }
      if (pathname === "/ws/layout") {
        this.layoutSockets.delete(info.id);
        this.widgets.drop(info.id);
        this.syncAudioOwners();
        return;
      }
      if (pathname !== "/ws/overlay-chat") return;
      this.clients.delete(info.id);
      this.ensureTick();
    });
    this.removeText = this.ctx.server.onClientText((text) => {
      let message: { type?: string; id?: string };
      try {
        message = JSON.parse(text) as { type?: string; id?: string };
      } catch {
        return;
      }
      if (message.type === "tts-done") this.speech.done(typeof message.id === "string" ? message.id : "");
    });
    this.removeLayoutText = server.onLayoutText((clientId, text) => this.widgets.handleText(clientId, text));
    this.removeLayoutSent = server.onLayoutSent((clientId) => this.widgets.mintTicketsFor(clientId));
    this.unsubscribe = this.ctx.chat.subscribe({
      onMessage: () => {
        this.pushAll();
        this.pushWidgetChat();
      },
      onDelete: () => {
        this.pushAll();
        this.pushWidgetChat();
      },
      onClear: (_platform, username) => {
        this.pushAll();
        this.pushWidgetChat(username ?? "");
      },
    });
    this.signalsChat = this.ctx.chat.subscribe({
      // Receipt time in the main process is the bucket time. The bus dedupes
      // pushes; the id guard also skips its replace re-notification.
      onMessage: (message) => {
        if (this.signalChatIds.has(message.id)) return;
        this.signalChatIds.add(message.id);
        if (this.signalChatIds.size > MAX_CHAT_MESSAGES) {
          const oldest = this.signalChatIds.values().next().value;
          if (oldest) this.signalChatIds.delete(oldest);
        }
        this.signals.noteChatMessage(this.signals.now());
      },
    });
    this.signalsEvents = this.eventAlerts.subscribe((event) => this.noteSignalEvent(event));
    this.ctx.log.info("chat overlay ready", { hash: this.page.hash });
    this.voices.start();
    this.applyShortcuts();
    const dir = path.dirname(this.ctx.settings.file);
    this.obs = new ObsClient({
      load: () => loadObsConnection(dir, this.ctx.host.files),
      open: (url) => new WebSocket(url) as ObsWire,
      log: this.ctx.log,
      onProgram: (scene) => {
        this.ctx.noteLive?.({ type: "obs-scene", scene: scene.sceneName });
        void this.layouts.applyProgramScene(scene).then(() => this.publishLive());
      },
      onScenes: (scenes) => {
        this.obsScenes = scenes;
        this.publishObs();
      },
      onStudio: (enabled) => {
        this.obsStudio = enabled;
        this.publishObs();
      },
      onConnection: (connected) => {
        this.obsConnected = connected;
        if (!connected) this.ctx.noteObsOutput?.(null);
        this.publishObs();
      },
      onOutput: (output) => this.handleObsOutput(output),
      onRecordStarted: () => this.onRecordStarted(),
      onRecordStopped: (outputPath) => {
        this.onRecordStopped(outputPath);
        this.autoPrepareOnRecordStopped(outputPath);
      },
      onStreamHealth: (sample) => this.ctx.noteObsStreamHealth?.(sample),
      onNotice: (notice) => {
        this.obsNotice = notice;
        this.publishObs();
      },
      onRename: (sceneUuid, sceneName) => {
        void this.layouts.renameScene(sceneUuid, sceneName);
      },
    });
    this.obs.start();
  }

  async stop(): Promise<void> {
    this.characterHelper.close();
    this.speech.close();
    this.voices.stop();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.signalsChat?.();
    this.signalsChat = null;
    this.signalChatIds.clear();
    this.signalsEvents?.();
    this.signalsEvents = null;
    this.signals.dispose();
    this.removeOpen?.();
    this.removeClose?.();
    this.removeText?.();
    this.removeLayoutText?.();
    this.removeLayoutSent?.();
    this.removeOpen = null;
    this.removeClose = null;
    this.removeText = null;
    this.removeLayoutText = null;
    this.removeLayoutSent = null;
    this.clients.clear();
    this.layoutSockets.clear();
    this.ctx.setLiveSink?.(null);
    this.obs?.stop();
    this.obs = null;
    this.obsConnected = false;
    this.ctx.host.shortcuts?.clear();
  }

  file(): ChatOverlayFile {
    return structuredClone(this.data);
  }

  refresh(): void {
    this.pushAll();
  }

  savePreset(input: unknown): Promise<ChatOverlayFile> {
    const existing = this.data.presets.find((preset) => {
      const row = input && typeof input === "object" ? (input as { id?: unknown }).id : undefined;
      return typeof row === "string" && preset.id === row;
    });
    const style = normalizePreset(input, existing);
    if (!style) throw new Error("That chat preset is incomplete.");
    const presets = this.data.presets.some((preset) => preset.id === style.id)
      ? this.data.presets.map((preset) => (preset.id === style.id ? style : preset))
      : [...this.data.presets, style];
    return this.replace({ ...this.data, presets }).then(async (saved) => {
      await this.layouts.followChat(style.id);
      return saved;
    });
  }

  createPreset(name: string, basedOnId: string): Promise<ChatOverlayFile> {
    if (!name.trim()) throw new Error("Name the new preset first.");
    const base = resolvePreset(this.data, basedOnId);
    const id = uniquePresetId(slugPreset(name), this.data.presets.map((preset) => preset.id));
    const style = normalizePreset({ ...base, id, name: name.trim().slice(0, 40) || id }, base);
    if (!style) throw new Error("Name the new preset first.");
    return this.replace({ ...this.data, presets: [...this.data.presets, style] });
  }

  deletePreset(id: string): Promise<ChatOverlayFile> {
    if (id === "default") throw new Error("The main preset stays so the overlay URL keeps working.");
    if (!this.data.presets.some((preset) => preset.id === id)) return Promise.resolve(this.file());
    const presets = this.data.presets.filter((preset) => preset.id !== id);
    if (presets.length === 0) throw new Error("Keep at least one chat preset.");
    return this.replace({ ...this.data, presets });
  }

  readTts(): BuiltinTtsSettings {
    return this.speech.read();
  }

  /** Shared by speech, stream alerts, and shoutout clips. */
  speechLock(): PresentationLock {
    return this.presentation;
  }

  ttsSpeakers(): string[] {
    return this.speech.speakers();
  }

  /** Ask clips skip the chat speech filters. Volume, gain, voice, and card position apply to these clips only. */
  speakAsk(clips: AskClip[], onDone: () => void): void {
    const lines = clips.filter((clip) => clip.spoken.trim());
    if (lines.length === 0) {
      onDone();
      return;
    }
    const ids = this.speech.speakDirect(lines.map((clip, index) => ({
      platform: clip.platform,
      user: clip.user,
      text: clip.spoken,
      display: clip.card,
      ask: {
        volume: clip.volume,
        gainDb: clip.gainDb,
        voice: clip.voice,
        modelPath: clip.modelPath,
        cardX: clip.cardX,
        cardY: clip.cardY,
        characterVoice: clip.characterVoice,
        characterPitch: clip.characterPitch,
        characterLengthScale: clip.characterLengthScale,
        onDone: index === lines.length - 1 ? onDone : undefined,
        expiresAt: clip.expiresAt,
        onExpired: clip.onExpired,
        onCannotSpeak: clip.onCannotSpeak,
      },
    })));
    if (ids.length === 0) onDone();
  }

  liveValues(): ReturnType<typeof readLiveValues> {
    return readLiveValues(this.feed.snapshot);
  }

  overlayLayoutState(): { active: boolean } {
    return { active: this.layouts.active() };
  }

  adoptOverlayLayout(presetId: string): Promise<OverlayLayoutFile> {
    return this.layouts.adopt(presetId).then((file) => {
      this.ctx.resyncNotices?.();
      this.alignActivePrimary();
      this.publishLive();
      return file;
    });
  }

  moveChatWidget(transform: WidgetTransform): Promise<void> {
    return this.layouts.moveChat(transform);
  }

  moveSpeechWidget(transform: WidgetTransform): Promise<void> {
    return this.layouts.moveSpeech(transform);
  }

  overlayLayoutScreen(): OverlayLayoutScreen {
    const screen = this.layouts.screen();
    if (!screen.active || !screen.layout) return screen;
    this.alignActivePrimary();
    return { ...screen, liveValues: readLiveValues(this.feed.snapshot) };
  }

  commitOverlayWidget(widgetId: string, transform: WidgetTransform): Promise<OverlayLayoutScreen> {
    return this.layouts.commitWidget(widgetId, transform);
  }

  previewOverlayWidget(widgetId: string, transform: WidgetTransform, live: boolean): void {
    this.layouts.previewWidget(widgetId, transform, live);
  }

  settleOverlayDrag(): void {
    this.layouts.settle();
  }

  patchOverlayWidget(widgetId: string, patch: { locked?: boolean; hidden?: boolean }): Promise<OverlayLayoutScreen> {
    return this.layouts.patchPresence(widgetId, patch);
  }

  saveOverlayStack(order: { id: string; z: number }[]): Promise<OverlayLayoutScreen> {
    return this.layouts.saveStack(order);
  }

  setOverlayCanvas(patch: OverlayCanvasPatch): Promise<OverlayLayoutScreen> {
    return this.layouts.setCanvas(patch);
  }

  duplicateOverlayWidget(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.layouts.duplicate(widgetId);
  }

  addOverlayWidget(type: string): Promise<OverlayLayoutScreen> {
    return this.layouts.addWidget(type);
  }

  removeOverlayWidget(widgetId: string): Promise<OverlayLayoutScreen> {
    this.widgetTimers.delete(widgetId);
    return this.layouts.removeWidget(widgetId);
  }

  restoreOverlayWidget(widget: LayoutWidget): Promise<OverlayLayoutScreen> {
    return this.layouts.restoreWidget(widget);
  }

  saveOverlayWidgetSettings(widgetId: string, settings: Record<string, unknown>): Promise<OverlayLayoutScreen> {
    return this.layouts.saveSettings(widgetId, settings).then(() => {
      this.widgets.notifySettings(widgetId);
      this.publishLive();
      return this.overlayLayoutScreen();
    });
  }

  resetOverlayGoal(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.layouts.resetGoal(widgetId);
  }

  importOverlayMedia(source: string, kind: "image" | "video" | "sound"): Promise<string> {
    return importLayoutMedia(path.dirname(this.ctx.settings.file), source, kind);
  }

  inspectOverlayPackageBytes(bytes: Buffer, kind: "widget" | "layout" | "auto", expected?: string) {
    this.requireLayout();
    return this.packages.inspectBytes(bytes, kind, expected);
  }

  inspectOverlayPackageDirectory(root: string) {
    this.requireLayout();
    return this.packages.inspectDirectory(root);
  }

  inspectOverlayPackageUrl(url: string, expected: string) {
    this.requireLayout();
    return this.packages.inspectUrl(url, expected);
  }

  checkOverlayRegistries(fetcher: PackageFetcher = defaultRegistryFetcher()): Promise<{ updates: RegistryUpdate[]; notice: string }> {
    this.requireLayout();
    const dir = path.dirname(this.ctx.settings.file);
    const loaded = loadRegistryFile(registryPath(dir));
    if (loaded.sources.length === 0) {
      this.registryOffers.clear();
      return Promise.resolve({ updates: [], notice: loaded.notice || "No registries are configured." });
    }
    return checkRegistries(loaded.sources, listInstalledPackages(dir), fetcher).then((result) => {
      this.registryOffers = new Map(result.offers.map((entry) => [entry.id, entry]));
      const matched = result.updates.length === 0 && !loaded.notice && !result.notice ? "Installed packages match the registries." : "";
      return { updates: result.updates, notice: [loaded.notice, result.notice, matched].filter(Boolean).join(" ") };
    });
  }

  reviewOverlayRegistryPackage(packageId: string, fetcher: PackageFetcher = defaultRegistryFetcher()) {
    this.requireLayout();
    const entry = this.registryOffers.get(packageId);
    if (!entry) throw new Error("Check for updates before installing one.");
    return new FileWidgetRegistry({ id: entry.id }, fetcher).fetch(entry).then((bytes) => {
      return this.packages.inspectBytes(Buffer.from(bytes), "widget", entry.sha256);
    });
  }

  async acceptOverlayPackage(token: string, acknowledged: boolean): Promise<OverlayLayoutScreen> {
    this.requireLayout();
    const result = await this.packages.accept(token, acknowledged, this.data.presets.map((preset) => preset.id));
    try {
      if (result.layout) await this.layouts.importLayout(result.layout);
      if (result.instance) {
        const screen = this.layouts.screen();
        const widgets = screen.layout?.widgets ?? [];
        const room = widgets.length < 32 && widgets.filter((widget) => widget.packageId).length < 8;
        if (room) await this.layouts.addPackageWidget(result.instance.packageId, result.instance.version, result.instance.settings);
      }
    } catch (err) {
      await this.packages.undo(result);
      throw err;
    }
    return this.layouts.screen();
  }

  cancelOverlayPackage(token: string): void {
    this.packages.cancel(token);
  }

  async addOverlayPackage(packageId: string, version: string): Promise<OverlayLayoutScreen> {
    this.requireLayout();
    return this.layouts.addPackageWidget(packageId, version);
  }

  async exportOverlayWidgetPackage(widgetId: string): Promise<{ name: string; bytes: Buffer }> {
    this.requireLayout();
    const widget = this.layouts.screen().layout?.widgets.find((item) => item.id === widgetId);
    if (!widget?.packageId) throw new Error("That widget is not a package.");
    const version = typeof widget.settings.packageVersion === "string" ? widget.settings.packageVersion : "";
    const bytes = await this.packages.exportWidget(widget.packageId, version, widget.settings);
    return { name: `${widget.packageId}-${version}.sc-widget`, bytes };
  }

  async layoutExportFonts(): Promise<{ id: string; family: string }[]> {
    this.requireLayout();
    const widgets = this.layouts.screen().layout?.widgets ?? [];
    const installed = new Map((await this.fonts.facesAsync()).map((font) => [font.id, font.family]));
    const rows: { id: string; family: string }[] = [];
    const seen = new Set<string>();
    for (const widget of widgets) {
      const fontId = typeof widget.settings.fontId === "string" ? widget.settings.fontId : "";
      const family = installed.get(fontId);
      if (!family || seen.has(fontId)) continue;
      seen.add(fontId);
      rows.push({ id: fontId, family });
    }
    return rows;
  }

  async exportOverlayLayoutPackage(includeFonts = false): Promise<{ name: string; bytes: Buffer }> {
    this.requireLayout();
    const layout = this.layouts.screen().layout;
    if (!layout) throw new Error("The layout file has no active layout.");
    const widgets = layout.widgets.map((widget) => ({
      id: widget.id,
      type: widget.type,
      name: widget.name,
      z: widget.z,
      locked: widget.locked,
      hidden: widget.hidden,
      opacity: widget.opacity,
      transform: widget.transform,
      settings: widget.settings,
      packageId: widget.packageId,
    }));
    const bytes = await this.packages.exportLayout(layout.name, layout.width, layout.height, widgets, includeFonts);
    const slug = layout.name.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32) || "layout";
    return { name: `${slug}.sc-layout`, bytes };
  }

  commandOverlayTimer(widgetId: string, command: "start" | "pause" | "reset"): void {
    const screen = this.layouts.screen();
    const widget = screen.layout?.widgets.find((item) => item.id === widgetId);
    if (!widget || widget.type !== "builtin.timer") throw new Error("That timer is not on this layout.");
    if (widget.settings.mode === "uptime") return;
    const now = Date.now();
    const row = this.widgetTimers.get(widgetId) ?? { elapsedMs: 0, running: false, at: now };
    let next = row;
    if (command === "reset") next = { elapsedMs: 0, running: false, at: now };
    else if (command === "pause") {
      const elapsed = row.elapsedMs + (row.running ? Math.max(0, now - row.at) : 0);
      next = { elapsedMs: elapsed, running: false, at: now };
    } else if (command === "start") {
      if (!row.running) next = { elapsedMs: row.elapsedMs, running: true, at: now };
    } else {
      throw new Error("That timer command is not available.");
    }
    this.widgetTimers.set(widgetId, next);
    this.ctx.server.sendLayout({ type: "timers", rows: this.timerRows() }, "all");
  }

  /** The OBS output level: forward it, and derive the stream edge from `streaming`. */
  private handleObsOutput(output: { streaming: boolean; recording: boolean } | null): void {
    this.ctx.noteObsOutput?.(output);
    if (!output) return; // A disconnect is not an edge; OBS reconnecting must not archive mid-stream.
    const edge = streamEdge(this.prevStreaming, output.streaming);
    this.prevStreaming = output.streaming;
    if (edge === "live") this.onStreamLive();
    else if (edge === "stopped") this.onStreamStopped(output.recording);
  }

  /** The stream-live edge: open a session if none is open, and mark the session stream-opened. */
  private onStreamLive(): void {
    if (!this.signals.isRecording()) {
      this.signals.startSession(this.signals.now());
      this.sessionArchived = false;
    }
    // Even when the session opened at record-start, the stream-live edge is
    // the observed content start (#934).
    this.signals.noteStreamLive(this.signals.now());
    this.sessionStreamOpened = true;
  }

  /** The stream-stop edge: archive (and close, when not recording) the stream-opened session. */
  private onStreamStopped(recording: boolean): void {
    if (!this.signals.isRecording()) {
      this.sessionStreamOpened = false;
      this.sessionArchived = false;
      return;
    }
    if (!this.sessionStreamOpened) return; // A record-only session is never archived.
    const endedAtMs = this.signals.now();
    if (recording) {
      // Archive a snapshot as of stream-stop; the in-memory session continues for the recording path.
      if (!this.sessionArchived) {
        const signals = this.signals.snapshotSignals();
        if (signals) this.archiveSession(signals, endedAtMs);
        this.sessionArchived = true;
      }
      return;
    }
    void this.signals.closeSession().then((signals) => {
      if (signals) this.archiveSession(signals, endedAtMs);
    });
    this.sessionStreamOpened = false;
    this.sessionArchived = false;
  }

  /** A recording started. Reconnect is still the same recording, so it does not reset the session. */
  private onRecordStarted(): void {
    if (this.signals.isRecording()) return;
    this.signals.startSession(this.signals.now());
    this.sessionStreamOpened = false;
    this.sessionArchived = false;
  }

  /** A recording stopped. Streaming: snapshot beside-file, stay open. Offline: close, never archived. */
  private onRecordStopped(outputPath: string | null): void {
    if (this.prevStreaming === true) {
      // Snapshot without closing; the session stays open for the stream.
      if (outputPath) void this.signals.snapshotToFile(outputPath);
      return;
    }
    // Record-only: beside-file at record-stop, closes at record-stop, never archived.
    if (outputPath) void this.signals.stopSession(outputPath);
    else void this.signals.closeSession();
    this.sessionStreamOpened = false;
    this.sessionArchived = false;
  }

  /** Hand a finished session to the highlights service; it never throws into chat. */
  private archiveSession(signals: HighlightSignals, endedAtMs: number, opts: { recovered?: boolean } = {}): void {
    // Best-effort stream-id capture (#797): stamp the live stream's Twitch id on
    // the row so the matcher can exact-match later. A failure to learn the id
    // leaves it null and never blocks or fails archiving — interval binding is
    // the fallback. A recovered session belongs to a stream that ended before
    // this process started, so it is never stamped (a refreshed runtime cache
    // may already hold a NEW stream's id, and a null stamp would wipe a
    // previously captured id); the service preserves whatever the row already
    // holds.
    const streamId = opts.recovered ? undefined : this.ctx.streamId?.() ?? null;
    void this.ctx.highlights?.().archiveSession(signals, endedAtMs, { ...opts, streamId }).catch(() => undefined);
  }

  /** Hand over a crash-leftover session once, at startup. */
  private handOverRecoveredSession(): void {
    void this.signals.consumeRecoveredSession().then((recovered) => {
      if (recovered) this.archiveSession(recovered.signals, recovered.endedAtMs, { recovered: true });
    });
  }

  /**
   * A marker in the live session signals, for the desk's MCP
   * highlights_marker tool. A mark pressed while no live session is open is
   * silently dropped by the recorder, but an agent cannot see the button, so
   * the call reports that state instead of letting the agent assume it landed.
   */
  markHighlight(): { recording: boolean; startedAt: number | null } {
    if (!this.signals.isRecording()) return { recording: false, startedAt: null };
    this.signals.noteEvent(this.signals.now(), "marker");
    return { recording: true, startedAt: this.signals.startedAt() };
  }

  /** A recording just stopped: prep it when the setting is on and the path is known. */
  private autoPrepareOnRecordStopped(outputPath: string | null): void {
    const service = this.ctx.highlights?.();
    if (!service) return;
    this.autoPrepare ??= new HighlightsAutoPrepare({
      settings: () => this.ctx.settings.load().highlights,
      service,
      log: (message) => this.ctx.log.warn(message),
    });
    this.autoPrepare.onRecordStopped(outputPath);
  }

  /** One accepted StreamEvent for the live signals file. It never reaches the alert path's failure mode. */
  private noteSignalEvent(event: StreamEvent): void {
    try {
      const signal = signalFromStreamEvent(event);
      if (signal) this.signals.noteEvent(event.at, signal.kind, signal.magnitude);
    } catch {
      // Signals are an enhancement; recording, chat, and alerts continue.
    }
  }

  /** Scrubbed stream events for the event list, goals, and uptime. Nothing is written as a log. */
  ingestStreamEvent(frame: unknown): void {
    if (!this.layouts.active()) return;
    const row = frame && typeof frame === "object" ? frame as { type?: unknown; event?: StreamEvent } : null;
    if (!row || row.type !== "stream-event" || !row.event || typeof row.event.kind !== "string") return;
    const scrubbed = streamEventFrame(row.event);
    if (!scrubbed) return;
    this.recent = rememberEvents(this.recent, scrubbed.event);
    this.ctx.noteLive?.(liveEventFact(scrubbed.event));
    this.ctx.server.sendLayout({ type: "stream-event", event: scrubbed.event }, "all");
    this.widgets.notifyStream(scrubbed.event);
    this.goalChain = this.goalChain.then(() => this.layouts.noteGoal(scrubbed.event)).catch(() => undefined);
  }

  /**
   * One editor preview. The editor client hears it. The live source hears it
   * only when onStream is set. The layout file, the goal totals, and the
   * event buffer are left alone, and a disconnected page is not caught up later.
   */
  previewOverlayTest(kind: string, onStream: boolean): void {
    if (!isPreviewTestKind(kind)) throw new Error("That preview is not available.");
    if (!this.layouts.active()) throw new Error("The layout editor is off.");
    const audience = previewAudience(onStream);
    if (kind === "chat") {
      this.sendPreviewChat(previewChatLine(Date.now()), onStream);
      return;
    }
    if (kind === "speech") {
      this.ctx.server.sendLayout(previewSpeech(), audience);
      return;
    }
    const frame = previewStreamFrame(kind, Date.now());
    if (!frame) throw new Error("That preview is not available.");
    this.ctx.server.sendLayout(frame, audience);
    this.widgets.notifyStream(frame.event, audience);
  }

  previewOverlayAudio(on: boolean): void {
    this.requireLayout();
    this.ctx.server.sendLayout({ type: "preview-audio", on }, "editors");
  }

  pressOverlayWidgetButton(widgetId: string, fieldId: string): void {
    this.requireLayout();
    if (!/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(fieldId)) throw new Error("That button is not on this widget.");
    this.widgets.pressButton(widgetId, fieldId);
  }

  overlayWidgetLogs(): { id: string; level: "info" | "warn" | "error"; message: string }[] {
    this.requireLayout();
    return this.widgets.logs();
  }

  private sendPreviewChat(line: ReturnType<typeof previewChatLine>, onStream: boolean): void {
    const frame = { type: "preview-line", line };
    for (const [id, client] of this.clients) {
      if (!onStream && !client.editor) continue;
      this.ctx.server.sendTo(id, frame);
    }
  }

  private timerRows(): { id: string; elapsedMs: number; running: boolean; at: number }[] {
    return [...this.widgetTimers.entries()].map(([id, row]) => ({
      id,
      elapsedMs: row.elapsedMs,
      running: row.running,
      at: row.at,
    }));
  }

  private pushWidgetState(id: string): void {
    if (this.recent.length > 0) this.ctx.server.sendTo(id, { type: "event-recent", events: this.recent });
    if (this.widgetTimers.size > 0) this.ctx.server.sendTo(id, { type: "timers", rows: this.timerRows() });
    const cue = this.ctx.host.soundTimers?.layoutCue() ?? null;
    if (cue) this.ctx.server.sendTo(id, { type: "now-playing", timerId: cue.timerId, name: cue.name });
    const labels = this.labelsFor(this.layoutSockets.get(id));
    if (labels) this.ctx.server.sendTo(id, { type: "live-text", labels });
  }

  showOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    return this.layouts.showLayout(layoutId).then(() => {
      this.alignActivePrimary();
      this.publishLive();
      return this.overlayLayoutScreen();
    });
  }

  setOverlayPrimary(layoutId: string, platform: LivePlatform): Promise<OverlayLayoutScreen> {
    return this.layouts.setPrimary(layoutId, platform).then(() => {
      this.alignActivePrimary();
      this.publishLive();
      return this.overlayLayoutScreen();
    });
  }

  copyOverlayLayout(): Promise<OverlayLayoutScreen> {
    return this.layouts.copyLayout();
  }

  duplicateOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    return this.layouts.duplicateLayout(layoutId);
  }

  createOverlayLayout(sourceLayoutId: string, name: string): Promise<OverlayLayoutScreen> {
    return this.layouts.createLayout(sourceLayoutId, name);
  }

  renameOverlayLayout(layoutId: string, name: string): Promise<OverlayLayoutScreen> {
    return this.layouts.renameLayout(layoutId, name);
  }

  deleteOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    return this.layouts.deleteLayout(layoutId);
  }

  saveOverlayScenes(patch: { defaultLayoutId?: string; transition?: "cut" | "fade"; fadeMs?: number; map?: SceneBinding[] }): Promise<OverlayLayoutScreen> {
    return this.layouts.saveScenes(patch);
  }

  useOverlayPositionEverywhere(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.layouts.useEverywhere(widgetId);
  }

  obsConnection(): ObsConnectionPublic {
    const file = loadObsConnection(path.dirname(this.ctx.settings.file), this.ctx.host.files);
    return publicObsConnection(file, {
      connected: this.obsConnected,
      studioMode: this.obsStudio,
      scenes: this.obsScenes,
      notice: this.obsNotice,
    });
  }

  saveObsConnection(patch: ObsConnectionPatch): Promise<ObsConnectionPublic> {
    const dir = path.dirname(this.ctx.settings.file);
    return saveObsConnection(dir, patch, this.ctx.host.files).then(() => {
      this.obs?.apply();
      return this.obsConnection();
    });
  }

  private requireLayout(): void {
    if (!this.layouts.active()) throw new Error("The layout editor is off.");
  }

  private syncAudioOwners(): void {
    const owners = new Set(audioOwnerIds([...this.layoutSockets.entries()].map(([id, client]) => ({
      id,
      editor: client.editor,
      pinned: client.pinned,
      openedAt: client.openedAt,
    }))));
    for (const [id, client] of this.layoutSockets) {
      const owner = owners.has(id);
      if (client.owner === owner) continue;
      client.owner = owner;
      this.ctx.server.sendTo(id, { type: "audio-owner", owner });
    }
  }

  private overlayPage(url: URL, bindings: TicketBindings): string {
    const layer = overlayLayer(url.searchParams.get("layer"));
    const preset = bindings.preset ?? url.searchParams.get("preset") ?? "";
    const editor = bindings.ed === 1;
    const alertsHtml = this.ctx.host.redeems?.alertsPage() ?? "";
    const signer = this.ctx.server.overlayAuth.signer();
    const legacyChatDoc = mintLegacyChatDocumentTicket(signer, preset, editor);
    const legacy = buildCombinedOverlay({
      alertsHtml,
      chatHtml: this.page.html,
      layer,
      preset,
      chatDocTicket: legacyChatDoc,
    });
    if (layer !== "both" || !alertsHtml) return legacy;
    const dir = path.dirname(this.ctx.settings.file);
    const loaded = readOverlayLayout(dir, this.ctx.host.files);
    if (loaded.status !== "ready") return legacy;
    const requested = (bindings.layout ?? url.searchParams.get("layout")?.trim() ?? "");
    const layoutId = requested
      ? (resolveLayout(loaded.file, requested) ? requested : loaded.file.scenes.defaultLayoutId)
      : loaded.file.activeId;
    const message = layoutMessage(loaded.file, layoutId, { installedPackageIds: readInstalledPackageIds(dir) });
    if (!message) return legacy;
    const chatDoc = mintChatDocumentTicket(signer, message.layout, editor);
    return buildLayoutShell({ alertsHtml, message, editor, chatDocTicket: chatDoc });
  }

  /** The shared blocked-word list. This does not rewrite the overlay file. */
  saveSpeechBlockedWords(words: readonly string[]): Promise<void> {
    return this.speech.saveBlockedWords(words).then(() => undefined);
  }

  async saveTts(patch: { baseUrl?: string; shortcuts?: boolean; cardFontPath?: string } & Partial<BuiltinTtsSettings>): Promise<ChatOverlayFile> {
    const next = { ...this.data };
    if (typeof patch.baseUrl === "string") next.ttsBaseUrl = parseTtsBaseUrl(patch.baseUrl);
    if (typeof patch.shortcuts === "boolean") next.ttsShortcuts = patch.shortcuts;
    const { cardFontPath, baseUrl: _baseUrl, shortcuts: _shortcuts, ...speechPatch } = patch;
    if (typeof cardFontPath === "string") {
      speechPatch.cardFontId = cardFontPath.trim() ? await this.fonts.adoptPath(cardFontPath) : "";
    }
    return this.replace(next).then(async (saved) => {
      await this.speech.save(speechPatch);
      if (speechPatch.characterVoiceEngineEnabled === false) {
        // The switch is the kill switch: free the graphics card now.
        this.characterHelper.close();
      }
      if ("characterVoicePrecision" in speechPatch) {
        // Precision is chosen when the models load, so the next conversion
        // spawns a helper with the new flag. There is no mid-line swap.
        this.characterHelper.close();
      }
      if ("characterVoice" in speechPatch || "characterVoiceEngineEnabled" in speechPatch) {
        // A voice change may leave nothing that needs the engine.
        this.stopCharacterEngineIfIdle();
      }
      if ("characterVoicesDir" in speechPatch || "characterVoice" in speechPatch) void this.voices.rescan();
      if (patch.cardX !== undefined || patch.cardY !== undefined || patch.cardWidth !== undefined) {
        await this.layouts.followSpeech();
      }
      this.applyShortcuts();
      this.pushTtsStyle();
      return saved;
    });
  }

  cardImage(): Promise<{ mime: string; bytes: Buffer } | null> {
    return readCardImage(this.speech.read().cardImagePath);
  }

  private pushTtsStyle(): void {
    const settings = this.speech.read();
    const rev = Date.now();
    this.ctx.server.broadcast({ type: "tts-font", id: settings.cardFontId, rev }, "/ws/tts");
    this.ctx.server.broadcast({ type: "tts-card", ...layoutFor(settings), rev }, "/ws/tts");
    this.ctx.server.broadcast({ type: "tts-volume", volume: ttsOverlayVolume(settings) }, "/ws/tts");
  }

  private async migrateSpeechFont(): Promise<void> {
    const file = ttsSettingsPath(path.dirname(this.ctx.settings.file));
    const row = jsonObject(readJsonFile(file));
    const legacy = row && typeof row.cardFontPath === "string" ? row.cardFontPath.trim() : "";
    if (!legacy) return;
    const id = this.speech.read().cardFontId || await this.fonts.adoptPath(legacy);
    await this.speech.save({ cardFontId: id });
  }

  private announceFonts(): void {
    this.ctx.server.sendLayout({ type: "fonts" }, "all");
    this.pushAll();
    this.pushTtsStyle();
    this.pushAlertCaption();
  }

  private pushAlertCaption(): void {
    const dir = path.dirname(this.ctx.settings.file);
    const loaded = readOverlayLayout(dir, this.ctx.host.files);
    const layout = loaded.status === "ready"
      ? resolveLayout(loaded.file, loaded.file.activeId, { installedPackageIds: readInstalledPackageIds(dir) })
      : null;
    const alerts = layout?.widgets.find((widget) => widget.type === "builtin.alerts");
    const fontId = typeof alerts?.settings.fontId === "string" ? alerts.settings.fontId : "";
    this.ctx.server.broadcast({
      type: "alert-caption",
      fontId,
      smoothing: alerts?.settings.smoothing !== false,
    }, "/ws/alerts");
  }

  private characterDevice(): string {
    return this.speech.read().characterDevice;
  }

  /** The streamer's persistent engine switch. Absent loads as enabled. */
  private characterEngineEnabled(): boolean {
    return this.speech.read().characterVoiceEngineEnabled !== false;
  }

  /**
   * Stop the helper when the switch is off, or when Speech is on the plain
   * voice and no Ask character names one of its own. An empty Ask voice still
   * follows Speech.
   */
  stopCharacterEngineIfIdle(): void {
    if (!this.characterEngineEnabled()) {
      this.characterHelper.close();
      return;
    }
    const speechVoice = this.speech.read().characterVoice;
    const askVoices = this.savedAskCharacterVoices();
    if (askVoices === null) return;
    if (characterEngineStillNeeded(speechVoice, askVoices)) return;
    this.characterHelper.close();
  }

  /** Ids in the voices folder. A missing row the panel adds for Speech is not one of them. */
  characterVoiceIds(): string[] {
    return this.voices.view().voices.filter((voice) => voice.status !== "missing").map((voice) => voice.id);
  }

  /** Question accepted. Start the helper and cache this voice while the answer is generated. */
  warmAskCharacter(persona: AskCharacterSetting): void {
    const choice = resolveAskCharacterVoice(persona, this.speech.read());
    if (!choice.voiceId) return;
    this.warmCharacterVoice(choice.voiceId);
  }

  private savedAskCharacterVoices(): string[] | null {
    const file = path.join(path.dirname(this.ctx.settings.file), "ask.json");
    if (!fs.existsSync(file)) return [];
    const read = normalizeAskFile(readJsonFile(file));
    if (read.status !== "ready") return null;
    return read.file.profiles.flatMap((profile) => profile.personas.map((persona) => persona.characterVoice));
  }

  /** The engine is installed and switched on. Ask and Speech both call this before a line that needs a voice. */
  private warmCharacterEngine(): void {
    if (!this.characterEngineEnabled()) return;
    if (!characterEngineReady(this.characterRuntime.view())) return;
    this.characterHelper.warm();
  }

  /** Start the helper and cache the inspection. The service skips a file that is not in the folder. */
  private warmCharacterVoice(voiceId: string): void {
    if (!this.characterEngineEnabled()) return;
    if (!characterEngineReady(this.characterRuntime.view())) return;
    this.warmCharacterEngine();
    void this.characterService.warmInspection(voiceId);
  }

  private async convertCharacter(wav: Buffer, request: CharacterVoiceRequest): Promise<CharacterVoiceOutcome> {
    if (!this.characterEngineEnabled()) return { error: CHARACTER_ENGINE_OFF_NOTE, code: "off", cannotSpeak: true };
    const runtime = this.characterRuntime.view();
    if (runtime.unavailable) return { error: runtime.unavailable, code: "model" };
    if (!characterEngineReady(runtime)) {
      const missingModels = runtime.installed === true && runtime.baseModels === "missing";
      return { error: missingModels ? CHARACTER_BASE_MODELS_NOTE : CHARACTER_SETUP_HINT, code: "model" };
    }
    try {
      return toCharacterOutcome(await this.characterService.convert(wav, request.voiceId, request.pitch, request.indexRate));
    } catch {
      return { error: CHARACTER_ENGINE_FAILED, code: "internal" };
    }
  }

  private characterPanel(): TtsPanel["characters"] {
    const voices = this.voices.view();
    const spoken = this.speech.lastCharacterNote();
    return { ...voices, lastNote: spoken || voices.lastNote, lastDetail: spoken ? this.speech.lastCharacterDetail() : voices.lastDetail, runtime: this.characterRuntime.view() };
  }

  async panel(): Promise<TtsPanel> {
    const builtin = this.speech.read();
    const shared = {
      baseUrl: this.data.ttsBaseUrl,
      shortcuts: this.shortcutStatus(),
      mode: builtin.mode,
      builtin,
      speakers: this.speech.speakers(),
      library: this.library.view(),
      catalog: this.library.choices(),
      characters: this.characterPanel(),
    };
    if (builtin.mode === "builtin") {
      return { ...shared, ok: true, error: this.speech.lastFailure(), state: this.speech.state() };
    }
    const result = await this.tts.state();
    return {
      ...shared,
      ok: result.ok,
      error: result.ok ? "" : result.error,
      state: result.ok ? result.state : null,
    };
  }

  async command(name: string, id?: string): Promise<TtsPanel> {
    const result = await this.dispatch(name, id);
    const panel = await this.panel();
    if (!result.ok) return { ...panel, error: result.error };
    return panel;
  }

  /**
   * Hear it. The voice and pitch are the ones on screen, which may not be saved yet.
   * An Ask character can also pass its own speaker and voice file.
   */
  previewCharacterVoice(input: { voiceId: string; pitch: number; lengthScale?: number | null; text?: string; voice?: string; profileVoice?: string; modelPath?: string }): Promise<TtsPanel> {
    // Off means off: a character-voice preview is a conversion, so it waits.
    if (!this.characterEngineEnabled() && normalizeCharacterVoiceId(input.voiceId)) {
      this.speech.noteCharacter(CHARACTER_ENGINE_OFF_NOTE);
      return this.panel();
    }
    const text = input.text?.trim() || CHARACTER_PREVIEW_LINE;
    const voice = askBaseSpeaker(input.voice ?? "", input.profileVoice ?? "");
    const modelPath = input.modelPath?.trim() ?? "";
    const lengthScale = input.lengthScale === undefined ? null : input.lengthScale;
    if (voice || modelPath) {
      this.speech.speakDirect([{
        platform: "twitch",
        user: "",
        text,
        display: text,
        preview: true,
        ask: {
          volume: null,
          gainDb: null,
          voice,
          modelPath,
          cardX: SPEECH_CARD_HOME.x,
          cardY: SPEECH_CARD_HOME.y,
          characterVoice: input.voiceId || ASK_CHARACTER_PLAIN,
          characterPitch: input.pitch,
          characterLengthScale: lengthScale,
        },
      }]);
      return this.panel();
    }
    const result = this.speech.offer({
      platform: "twitch",
      user: "",
      text,
      exempt: true,
      preview: true,
      character: { voiceId: input.voiceId, pitch: input.pitch, lengthScale },
    });
    return this.panel().then((panel) => (result.ok ? panel : { ...panel, error: result.error }));
  }

  characterVoices(op: "list" | "rescan" | "open-folder"): Promise<TtsPanel> {
    if (op === "open-folder") this.voices.ensureFolder();
    if (op === "rescan" || op === "open-folder") {
      return this.voices.rescan().then(() => this.panel());
    }
    return this.panel();
  }

  importCharacterVoices(paths: readonly string[], replace = false): Promise<TtsPanel> {
    return this.voices.importFiles(paths, replace).then((result) => {
      if (!result.ok) {
        if (result.conflicts?.length) {
          if (result.added && result.added > 0) {
            this.voices.announce(`Added ${result.added === 1 ? "1 file" : `${result.added} files`}; kept the existing ${result.conflicts.join(", ")}.`);
          }
          throw new CharacterImportConflict(result.conflicts, result.added ?? 0);
        }
        this.voices.announce(`Nothing was added. ${result.error}`);
        return this.panel().then((panel) => ({ ...panel, error: result.error }));
      }
      this.voices.announce(this.importNote(result.added));
      return this.panel();
    });
  }

  /** What landed, and what the scanner still needs for a voice that arrived without an index. */
  private importNote(added: readonly string[]): string {
    if (added.length === 0) return "";
    const names = added.join(", ");
    const missingIndex: string[] = [];
    for (const name of added) {
      if (!name.toLowerCase().endsWith(".pth")) continue;
      const id = characterVoiceIdFromRelative(name);
      const located = id ? this.voices.locate(id) : null;
      if (located && !located.index) missingIndex.push(name);
    }
    const tail = missingIndex.length === 0
      ? ""
      : ` No index was added for ${missingIndex.join(", ")}; ${missingIndex.length === 1 ? "that voice uses" : "those voices use"} the default index rate.`;
    return `Added ${names}.${tail}`;
  }

  async installCharacterVoices(mode: "download" | "skip" | "repair"): Promise<TtsPanel> {
    const result = await this.characterRuntime.install(mode);
    const panel = await this.panel();
    return result.ok ? panel : { ...panel, error: result.error };
  }

  cancelCharacterVoiceInstall(): Promise<TtsPanel> {
    this.characterRuntime.cancel();
    return this.panel();
  }

  removeCharacterVoiceRuntime(): Promise<TtsPanel> {
    return this.characterRuntime.remove().then((result) => {
      if (!result.ok) throw new Error(result.error);
      return this.panel();
    });
  }

  async acceptCharacterBaseModels(folder: string): Promise<TtsPanel> {
    const result = await this.characterRuntime.acceptBaseModels(folder);
    const panel = await this.panel();
    return result.ok ? panel : { ...panel, error: result.error };
  }

  async libraryOp(op: string, id = ""): Promise<TtsPanel> {
    if (op === "install-piper") {
      const result = await this.library.installPiper();
      if (!result.ok && result.error === "already") return this.panel();
      if (result.ok) await this.speech.save({ piperBin: result.bin });
      return this.finishLibrary(result);
    }
    if (op === "catalog") return this.finishLibrary(await this.library.loadCatalog());
    if (op === "use-voice") return this.finishLibrary(await this.useVoice(id, false));
    if (op === "download-voice") return this.finishLibrary(await this.ensureVoice(id));
    if (op === "delete-voice") {
      const current = this.speech.read().modelPath;
      const result = await this.library.deleteVoice(id);
      if (result.ok && current.includes(`${path.sep}voices${path.sep}${id}${path.sep}`)) await this.speech.save({ modelPath: "", speakerName: "" });
      return this.finishLibrary(result);
    }
    if (op === "preview") {
      if (!id) return this.inject({ platform: "twitch", user: "", text: CHARACTER_PREVIEW_LINE, exempt: true });
      const ready = await this.ensureVoice(id);
      if (!ready.ok) return this.finishLibrary(ready);
      // Preview is transient: the candidate model rides this line only. If the
      // external service is in use it cannot take a per-line model, so fall back
      // to a normal preview line without selecting anything.
      if (this.speech.read().mode !== "builtin") {
        return this.inject({ platform: "twitch", user: "", text: CHARACTER_PREVIEW_LINE, exempt: true });
      }
      const speaker = this.library.voice(id)?.speakers[0] ?? "";
      this.speech.speakDirect([{
        platform: "twitch",
        user: "",
        text: CHARACTER_PREVIEW_LINE,
        display: CHARACTER_PREVIEW_LINE,
        preview: true,
        ask: {
          volume: null,
          gainDb: null,
          voice: speaker,
          modelPath: ready.modelPath,
          cardX: SPEECH_CARD_HOME.x,
          cardY: SPEECH_CARD_HOME.y,
          characterVoice: ASK_CHARACTER_PLAIN,
        },
      }]);
      return this.panel();
    }
    if (op === "reset-scales") {
      const settings = this.speech.read();
      const inference = settings.modelPath ? readVoiceInference(readJsonFile(`${settings.modelPath}.json`)) : null;
      await this.speech.save(nextScales(settings, inference, true));
      return this.panel();
    }
    return this.finishLibrary({ ok: false, error: "That speech setup is not available." });
  }

  async inject(payload: unknown): Promise<TtsPanel> {
    const row = payload && typeof payload === "object" ? (payload as { platform?: unknown; user?: unknown; text?: unknown; exempt?: unknown; alert?: unknown }) : {};
    const input = {
      platform: typeof row.platform === "string" ? row.platform : "twitch",
      user: typeof row.user === "string" ? row.user : "",
      text: typeof row.text === "string" ? row.text : "",
    };
    if (this.speech.read().mode === "builtin") {
      const result = this.speech.offer({ ...input, exempt: row.exempt === true, alert: row.alert === true });
      const panel = await this.panel();
      if (!result.ok) return { ...panel, error: result.error };
      return panel;
    }
    const result = await this.tts.inject(input);
    const panel = await this.panel();
    if (!result.ok) return { ...panel, error: result.error };
    return panel;
  }

  applyShortcuts(): void {
    const enabled = this.data.ttsShortcuts;
    const hooks = this.ctx.host.shortcuts;
    if (!hooks) {
      this.shortcutSupported = true;
      this.shortcutNote = enabled ? "Shortcuts turn on when the window is ready." : "Global shortcuts are off.";
      return;
    }
    const support = hooks.status();
    this.shortcutSupported = support.supported;
    if (!support.supported) {
      hooks.clear();
      this.shortcutNote = support.detail;
      return;
    }
    if (!enabled) {
      hooks.clear();
      this.shortcutNote = "Global shortcuts are off. Ctrl+Alt+S skips. Ctrl+Alt+P pauses or resumes.";
      return;
    }
    const result = hooks.apply({
      skip: () => {
        if (this.speech.read().mode === "builtin") this.speech.skip();
        else void this.tts.skip();
      },
      togglePause: () => {
        if (this.speech.read().mode === "builtin") {
          if (this.speech.state().paused) this.speech.resume();
          else this.speech.pause();
        } else void this.tts.togglePause();
      },
    });
    this.shortcutNote = result.detail;
    if (!result.enabled) this.shortcutSupported = false;
  }

  private async finishLibrary(result: { ok: boolean; error?: string }): Promise<TtsPanel> {
    const panel = await this.panel();
    if (!result.ok) return { ...panel, error: result.error || "Speech setup failed." };
    return panel;
  }

  /** Download a voice if it is not on disk. Never changes saved speech settings. */
  private async ensureVoice(id: string): Promise<{ ok: true; modelPath: string } | { ok: false; error: string }> {
    const existing = this.library.modelFile(id);
    if (existing) return { ok: true, modelPath: existing };
    return this.library.downloadVoice(id);
  }

  /** Explicitly select a voice on the Speech page: save the model and its scales. */
  private async useVoice(id: string, reset: boolean): Promise<{ ok: true; modelPath: string } | { ok: false; error: string }> {
    const ready = await this.ensureVoice(id);
    if (!ready.ok && ready.error === "already") return { ok: true, modelPath: this.speech.read().modelPath };
    if (!ready.ok) return ready;
    const settings = this.speech.read();
    const inference = readVoiceInference(readJsonFile(`${ready.modelPath}.json`));
    await this.speech.save({ modelPath: ready.modelPath, ...nextScales(settings, inference, reset) });
    return ready;
  }

  private shortcutStatus(): TtsPanel["shortcuts"] {
    return {
      enabled: this.data.ttsShortcuts,
      supported: this.shortcutSupported,
      detail: this.shortcutNote,
    };
  }

  private async dispatch(name: string, id?: string): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.speech.read().mode === "builtin") {
      if (name === "skip") this.speech.skip();
      else if (name === "clear") this.speech.clear();
      else if (name === "pause") this.speech.pause();
      else if (name === "resume") this.speech.resume();
      else if (name === "hold-on") this.speech.hold(true);
      else if (name === "hold-off") this.speech.hold(false);
      else if (name === "approve-next") this.speech.approveNext();
      else if (name === "approve") this.speech.approve(id ?? "");
      else if (name === "reject") this.speech.reject(id ?? "");
      else if (name === "remove") this.speech.queue.remove(id ?? "");
      else return { ok: false, error: "That TTS control is not available." };
      return { ok: true };
    }
    if (name === "skip") return this.tts.skip();
    if (name === "clear") return this.tts.clear();
    if (name === "pause") return this.tts.pause();
    if (name === "resume") return this.tts.resume();
    if (name === "hold-on") return this.tts.hold(true);
    if (name === "hold-off") return this.tts.hold(false);
    if (name === "approve-next") return this.tts.approveNext();
    if (name === "approve") return this.tts.approve(id ?? "");
    if (name === "reject") return this.tts.reject(id ?? "");
    return { ok: false, error: "Unknown TTS control." };
  }

  private read(): ChatOverlayFile {
    const read = this.ctx.host.files.readUserJson(this.filePath, { using: "the usual chat overlay" });
    if (read.kind === "missing") {
      const next = normalizeChatOverlayFile(undefined);
      this.saving = writePrivateJson(this.filePath, next).then(
        () => undefined,
        (err: unknown) => {
          this.ctx.log.error("could not save the chat overlay", { message: err instanceof Error ? err.message : "save failed" });
        },
      );
      return next;
    }
    if (read.kind !== "ok") return normalizeChatOverlayFile(undefined);
    return normalizeChatOverlayFile(read.value);
  }

  private replace(next: ChatOverlayFile): Promise<ChatOverlayFile> {
    this.ctx.host.files.assertCanReplace(this.filePath);
    const previous = this.data;
    const data = normalizeChatOverlayFile(next);
    this.data = data;
    const pending = writePrivateJson(this.filePath, this.data).then(
      () => {
        this.ctx.host.files.markReplaced(this.filePath);
        this.pushAll();
        return this.file();
      },
      (err: unknown) => {
        if (this.data === data) this.data = previous;
        return Promise.reject(err);
      },
    );
    this.saving = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  private ensureTick(): void {
    const needsFade = [...this.clients.values()].some((client) => resolvePreset(this.data, client.preset).lifetimeSeconds > 0);
    if (this.clients.size === 0 || !needsFade) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      return;
    }
    if (this.timer) return;
    this.timer = setInterval(() => this.pushAll(), 250);
    this.timer.unref?.();
  }

  private widgetChatLines() {
    const style = resolvePreset(this.data, "default");
    return projectChatOverlay(
      filterEnabled(this.ctx.chat.messages, (message) => message.platform, this.ctx.settings.load().platforms),
      style,
      Date.now(),
      this.ctx.badgeImage,
      this.ctx.emoteForOverlay,
      overlayIdentity(this.ctx),
    );
  }

  private alignActivePrimary(): void {
    if (!this.layouts.active()) return;
    const primary = this.layouts.screen().layout?.primaryPlatform;
    if (!primary || this.feed.snapshot.primaryPlatform === primary) return;
    this.feed = applyLiveFact(this.feed, { type: "primary", platform: primary });
  }

  private publishAlertOverlay(): void {
    const status = describeAlertOverlay(this.ctx.server.clientCount("/ws/alerts"));
    this.ctx.emit({ type: "alert-overlay", connected: status.connected, count: status.count });
  }

  private publishOverlayScreen(): void {
    if (!this.layouts.active()) return;
    const screen = this.overlayLayoutScreen();
    this.liveSent = JSON.stringify(screen.liveValues ?? {});
    this.ctx.emit({ type: "overlay-screen", screen });
  }

  private publishLiveValues(): void {
    if (!this.layouts.active()) return;
    const liveValues = readLiveValues(this.feed.snapshot);
    const json = JSON.stringify(liveValues);
    if (json === this.liveSent) return;
    this.liveSent = json;
    this.ctx.emit({ type: "overlay-live", liveValues });
  }

  private publishObs(): void {
    const obs = this.obsConnection();
    const json = JSON.stringify(obs);
    if (json === this.obsSent) return;
    this.obsSent = json;
    this.ctx.emit({ type: "obs-connection", obs });
  }

  private publishWidgetLogs(): void {
    if (!this.layouts.active()) return;
    this.ctx.emit({ type: "widget-logs", logs: this.widgets.logs() });
  }

  /** Each open layout source gets the labels for the layout it is showing. */
  private publishLive(): void {
    this.widgets.notifyLive();
    if (!this.layouts.active()) return;
    for (const [id, client] of this.layoutSockets) {
      const labels = this.labelsFor(client);
      if (labels) this.ctx.server.sendTo(id, { type: "live-text", labels });
    }
  }

  private liveValuesFor(clientId: string): Partial<Record<LiveValueKey, string>> {
    const snapshot = this.snapshotFor(this.layoutSockets.get(clientId));
    return readLiveValues(snapshot ?? this.feed.snapshot);
  }

  private snapshotFor(client: { pinned: boolean; layoutId: string } | undefined) {
    if (!client || !this.layouts.active()) return null;
    const dir = path.dirname(this.ctx.settings.file);
    const loaded = readOverlayLayout(dir, this.ctx.host.files);
    if (loaded.status !== "ready") return null;
    const layoutId = client.pinned && client.layoutId ? client.layoutId : loaded.file.activeId;
    const layout = resolveLayout(loaded.file, layoutId, { installedPackageIds: readInstalledPackageIds(dir) });
    if (!layout) return null;
    if (layout.primaryPlatform === this.feed.snapshot.primaryPlatform) return this.feed.snapshot;
    return applyLiveFact(this.feed, { type: "primary", platform: layout.primaryPlatform }).snapshot;
  }

  private labelsFor(client: { pinned: boolean; layoutId: string } | undefined): Record<string, string> | null {
    if (!client || !this.layouts.active()) return null;
    const dir = path.dirname(this.ctx.settings.file);
    const loaded = readOverlayLayout(dir, this.ctx.host.files);
    if (loaded.status !== "ready") return null;
    const layoutId = client.pinned && client.layoutId ? client.layoutId : loaded.file.activeId;
    const layout = resolveLayout(loaded.file, layoutId, { installedPackageIds: readInstalledPackageIds(dir) });
    if (!layout) return null;
    const snapshot = layout.primaryPlatform === this.feed.snapshot.primaryPlatform
      ? this.feed.snapshot
      : applyLiveFact(this.feed, { type: "primary", platform: layout.primaryPlatform }).snapshot;
    return liveTextForWidgets(layout.widgets, snapshot);
  }

  private pushWidgetChat(clearUser = ""): void {
    this.widgets.syncChat(this.widgetChatLines(), clearUser);
  }

  private pushAll(): void {
    for (const [id, client] of this.clients) this.pushOne(id, client.preset);
    this.ensureTick();
  }

  private pushOne(id: string, preset: string): void {
    const style = resolvePreset(this.data, preset);
    this.ctx.server.sendTo(id, {
      type: "chat-frame",
      style,
      box: chatBoxRect(style.box),
      lines: projectChatOverlay(
        filterEnabled(this.ctx.chat.messages, (message) => message.platform, this.ctx.settings.load().platforms),
        style,
        Date.now(),
        this.ctx.badgeImage,
        this.ctx.emoteForOverlay,
        overlayIdentity(this.ctx),
      ),
    });
  }
}

/** Twitch user id, YouTube channel ids, and the broadcaster badge. Names are left out on purpose. */
function overlayIdentity(ctx: AppContext): OverlayAuthorIdentity {
  const auth = typeof ctx.auth?.state === "function" ? ctx.auth.state() : null;
  const settings = ctx.settings.load();
  const account = existingYoutubeDesk(path.dirname(ctx.settings.file))?.state().channelId;
  return overlayAuthorIdentity({
    twitchUserId: auth?.userId,
    youtubeChannelId: settings.youtubeChannelId,
    youtubeAccountChannelId: account,
    extraIds: ctx.host.bot?.service.alertPosters().selfIds,
  });
}

/**
 * The package-widget document route (SA-2/SA-3). Exported so the route-level
 * test exercises the same `?ticket=` / `?doc=` extraction the app registers.
 */
export async function serveWidgetDocument(
  widgets: Pick<WidgetHost, "serve">,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  const dest = req.headers["sec-fetch-dest"];
  const fetchDest = typeof dest === "string" ? dest : Array.isArray(dest) ? dest[0] : undefined;
  const credential = url.searchParams.get("ticket") ?? url.searchParams.get("doc") ?? undefined;
  const served = await widgets.serve(url.pathname, fetchDest, credential);
  res.writeHead(served.status, served.headers);
  res.end(served.body);
}

function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

export const chatStage: StageModule = {
  id: "chat-overlay",
  async start(ctx: AppContext) {
    ctx.host.chat = new ChatOverlayEngine(ctx);
    await ctx.host.chat.start();
  },
  async stop(ctx: AppContext) {
    await ctx.host.chat?.stop();
    ctx.host.chat = null;
  },
};
