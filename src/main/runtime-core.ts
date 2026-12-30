import path from "node:path";
import type { Appearance } from "../shared/appearance";
import { readBrandEnv } from "../shared/brand";
import { defaultOptionalNotices, type OptionalCountNotices } from "../shared/optional-counts";
import { SessionChatters } from "../shared/mentions";
import { ScopeProblemLatch } from "../shared/scope-problems";
import { secretStorageAvailable } from "../shared/secret-vault";
import { filterEnabled, isPlatformEnabled } from "../shared/platform/selection";
import type { DeskPlatform } from "../shared/platform/desk";
import type { ThumbnailOverlayRenderer } from "./highlights/thumbnail-overlay";
import { PlatformRegistry } from "../shared/platform/registry";
import { registerDeskPlatforms } from "./platform-registration";
import type {
  AppEvent,
  AppSnapshot,
  ChatBadge,
  ChatMessage,
  ModAction,
  ConnectionStatus,
  StreamInfo,
  WithoutSeq,
} from "../shared/types";
import { ChatBus } from "./chat-bus";
import { EmoteCatalog } from "./emotes/catalog";
import { EmoteImageCache } from "./emotes/image-cache";
import { Logger } from "./logger";
import { appLogPath } from "../shared/logger";
import { OverlayServer } from "./server";
import { OverlayAuthStore } from "./overlay-auth";
import { createHostedSigner, type HostedOverlayConfig } from "./overlay-hosted";
import { SettingsStore } from "./settings";
import type { RedeemSnapshot } from "../shared/redeems";
import { keyedOverlayPages, overlayEndpoint, overlayPages, type OverlayKeyedPages } from "../shared/overlay-address";
import type { StreamLiveFlags } from "../shared/app-update";
import { deskLiveSignals, soundTimersShouldRun } from "../shared/sound-timers";
import { DeskHost } from "./desk-host";
import { defaultChatOverlayFile } from "../shared/chat-overlay";
import { TokenStore } from "./tokens";
import { BadgeCatalog } from "./twitch/badges";
import { Helix, HelixPinError } from "./twitch/helix";
import { TwitchIrc } from "./twitch/irc";
import { NoticeSocket } from "./twitch/notices";
import { TwitchAuth } from "./twitch/oauth";
import { normalizeYoutubeReaderMessage } from "../shared/platform/normalize";
import { YoutubeLive } from "../shared/youtube/page-reader";
import { kickChatMessage, kickModAction, kickNoticeMessage } from "../shared/kick/chat";
import { KickConnection } from "../shared/kick/connection";
import { RumblePoller } from "../shared/rumble/poll";
import type { KickModerationLine } from "../shared/kick/events";
import { clearKickTokens, loadKickClient, loadKickRelay, loadKickTokens, saveKickTokens } from "./kick/files";
import { loadRumbleApi } from "./rumble/files";
import { youtubeDesk, type YoutubeDesk } from "./youtube/desk";
import { actionsAreEnabled } from "./actions/file";
import { sharedQuotaMeter } from "../shared/platform/youtube-quota";
import { YoutubeLiveWatch } from "../shared/platform/youtube-live";
import { overlayLayoutActive } from "./overlay-layout";
import { redactChatLine } from "../shared/mcp-tools";
import type { LiveFact } from "../shared/live-feed";
import { LIVE_STALE_MS } from "../shared/live-snapshot";
import { redactError } from "../shared/redact";
import {
  RESOLUTION_TEXT_MAX,
  canManageUnbanRequests,
  mergeUnbanRequests,
  upsertUnbanRequest,
  withoutUnbanRequest,
  type UnbanDecision,
  type UnbanRequest,
} from "../shared/unban-requests";
import {
  canManageChatSettings,
  canManageShieldMode,
  canReadShieldMode,
  chatSettingsPatchProblem,
  readChatSettingsPatch,
} from "../shared/chat-settings";
import { blockedTermProblem, canManageBlockedTerms, canReadBlockedTerms, sortBlockedTerms } from "../shared/blocked-terms";
import {
  PIN_LOGIN_TEXT,
  PIN_RECONNECT_TEXT,
  canManageTwitchPins,
  canReadTwitchPins,
  emptyTwitchPinState,
  pinnableTwitchMessageId,
  readPinDuration,
  type PinnedChatMessage,
  type TwitchPinState,
} from "../shared/twitch-pins";
import type { LiveReadingsService } from "./live-readings-service";

/** The two aliases the chat overlay receives snapshots on. Socket chat frames go here only. */
const CHAT_SOCKET_PATHS = ["/ws", "/ws/chat"] as const;

export class RuntimeCore {
  protected readonly fetchImpl: typeof fetch = fetch;
  protected readonly openExternal?: (url: string) => Promise<void>;
  readonly settings: SettingsStore;
  readonly log: Logger;
  readonly version: string;
  /** The profile-driven thumbnail renderer, supplied by the Electron window owner. */
  protected readonly overlayRenderer?: ThumbnailOverlayRenderer;
  protected readonly tokens: TokenStore;
  protected readonly bus = new ChatBus();
  protected readonly platforms = new PlatformRegistry<DeskPlatform>();
  protected readonly server: OverlayServer;
  /** The desktop trust root. Null in hosted mode, which reads no `overlay-auth.json`. */
  private desktopAuth: OverlayAuthStore | null = null;
  /** The desktop trust root accessor. Hosted mode has none; callers guard first. */
  protected get overlayAuth(): OverlayAuthStore {
    if (!this.desktopAuth) throw new Error("The overlay trust root does not exist in hosted mode.");
    return this.desktopAuth;
  }
  /** The hosted overlay config, or null in desktop mode. */
  protected readonly hostedOverlay: HostedOverlayConfig | null;
  protected readonly auth: TwitchAuth;
  protected readonly helix: Helix;
  protected readonly emotes: EmoteCatalog;
  protected readonly emoteImages: EmoteImageCache;
  protected readonly badges: BadgeCatalog;
  protected readonly irc: TwitchIrc;
  protected readonly notices: NoticeSocket;
  protected readonly youtubeLiveWatch: YoutubeLiveWatch;
  protected readonly youtube: YoutubeLive;
  protected readonly youtubeSend: YoutubeDesk;
  protected readonly kick: KickConnection;
  protected readonly rumble: RumblePoller;
  protected seq = 0;
  private loggedFileNotices = false;
  protected stream: StreamInfo | null = null;
  /** Last Get Channel Followers total. Not cleared by a failed followers call. */
  protected twitchFollowers: number | null = null;
  protected streamTimer: NodeJS.Timeout | null = null;
  protected youtubeViewersHeld: Extract<LiveFact, { type: "youtube-viewers"; ok: true }> | null = null;
  /** Set while the chat runtime is constructing, before any poll runs. */
  protected liveReadings: LiveReadingsService | null = null;
  protected readonly modLog: ModAction[] = [];
  protected readonly scopeLatch = new ScopeProblemLatch();
  /** True only while channel.cheer is subscribed. IRC cheers fill in until then. */
  protected cheerEvents = false;
  /** Current Twitch Hype Train read for the dashboard, mirrored from the notice socket. */
  protected hypeTrain: import("../shared/hype-train").HypeTrainView | null = null;
  /** Pending Twitch unban requests for the Bot panel queue. Private, like the mod log. */
  protected unbanRequests: import("../shared/unban-requests").UnbanRequest[] = [];
  private unbanRefreshPromise: Promise<void> | null = null;
  private unbanRefreshDirty = false;
  /** In-flight unban resolves by request id, so a double submit sends one PATCH (02-L6). */
  private readonly resolvingUnbanRequests = new Map<string, Promise<void>>();
  /** Twitch chat settings as last read back from Helix. */
  protected chatSettings: import("../shared/chat-settings").ChatSettingsView | null = null;
  /** Twitch Shield Mode status as last read back or reported by EventSub. */
  protected shieldMode: import("../shared/chat-settings").ShieldModeView | null = null;
  private chatSettingsRefreshPromise: Promise<void> | null = null;
  private chatSettingsRefreshDirty = false;
  /** The channel's non-private Twitch blocked terms. Private, like the mod log. */
  protected blockedTerms: import("../shared/blocked-terms").BlockedTerm[] = [];
  private blockedTermsRefreshPromise: Promise<void> | null = null;
  private blockedTermsRefreshDirty = false;
  /** In-flight blocked-term removes by term id, so a double submit sends one DELETE (02-L6). */
  private readonly removingBlockedTerms = new Map<string, Promise<void>>();
  /** The channel's current Twitch pin, as last read from Helix. Null when none is pinned. */
  protected twitchPin: TwitchPinState = emptyTwitchPinState();
  private twitchPinRefreshPromise: Promise<TwitchPinState> | null = null;
  private twitchPinRefreshDirty = false;
  protected cheerThanks: { key: string; at: number }[] = [];
  protected roomId: string | null = null;
  protected lastAlertAt: number | null = null;
  protected readonly session = new SessionChatters();
  protected broadcasterCache: { login: string; id: string } | null = null;
  protected sender: ((event: AppEvent) => void) | null = null;
  protected hooks: { alwaysOnTop?: (value: boolean) => void; appearance?: (value: Appearance) => void; live?: () => void } = {};
  protected status: ConnectionStatus;

  readonly host = new DeskHost();

  constructor(deps: {
    dir: string;
    version?: string;
    openExternal?: (url: string) => Promise<void>;
    fetchImpl?: typeof fetch;
    overlayRenderer?: ThumbnailOverlayRenderer;
    hostedOverlay?: HostedOverlayConfig | null;
  }) {
    this.version = deps.version ?? "0.34.0";
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.openExternal = deps.openExternal;
    this.overlayRenderer = deps.overlayRenderer;
    this.hostedOverlay = deps.hostedOverlay ?? null;
    this.log = new Logger(appLogPath(deps.dir));
    this.youtubeSend = youtubeDesk(deps.dir, { log: this.log, fetchImpl: deps.fetchImpl });
    this.youtubeSend.setOnChange(() => this.publishYoutubeSend());
    this.settings = new SettingsStore(deps.dir, this.host.files);
    this.tokens = new TokenStore(deps.dir, this.host.files);
    const settings = this.settings.load();
    const twitchOn = isPlatformEnabled(settings.platforms, "twitch");
    const youtubeOn = isPlatformEnabled(settings.platforms, "youtube");
    const kickOn = isPlatformEnabled(settings.platforms, "kick");
    const rumbleOn = isPlatformEnabled(settings.platforms, "rumble");
    this.status = {
      twitch: !twitchOn
        ? { state: "idle", detail: "Twitch is off." }
        : settings.twitchChannel
          ? { state: "connecting", detail: "Connecting to chat…" }
          : { state: "idle", detail: "Set a Twitch channel in Settings." },
      youtube: {
        state: "idle",
        detail: !youtubeOn
          ? "YouTube is off."
          : settings.youtubeChannelId.trim()
            ? "Waiting to check YouTube"
            : "Set a YouTube channel ID in Settings.",
      },
      kick: { state: "idle", detail: kickOn ? "No relay configured" : "Kick is off." },
      rumble: { state: "idle", detail: rumbleOn ? "Waiting to check Rumble" : "Rumble is off.", viewers: null, title: "", category: "" },
      overlay: overlayEndpoint(false, this.hostedOverlay?.bind ?? "127.0.0.1", settings.overlayPort),
    };
    this.kick = new KickConnection({
      fetchImpl: deps.fetchImpl,
      client: () => loadKickClient(deps.dir, this.host.files),
      tokens: () => loadKickTokens(deps.dir, this.host.files),
      saveTokens: (tokens) => saveKickTokens(deps.dir, tokens, this.host.files),
      clearTokens: () => clearKickTokens(deps.dir),
      relayUrl: () => readBrandEnv("KICK_RELAY_URL")?.trim() || this.settings.load().kickRelayUrl,
      relaySecret: () => loadKickRelay(deps.dir, this.host.files).secret,
      log: (level, message) => this.log[level](message),
      onChat: (line) => this.acceptChat(kickChatMessage(line)),
      onModeration: (line) => this.pushKickMod(line),
      onLive: () => {
        this.noteSoundTimers();
        this.pushKick();
      },
      onIdentityFailed: () => this.pushLive({ type: "kick-poll", ok: false, now: Date.now() }),
      onNotice: (line) => this.acceptChat(kickNoticeMessage(line)),
      actionEvents: () => this.actionsAreOn() || this.host.chat?.eventAlerts.subscriptions().kick === true,
      onStatus: (state, detail) => this.publishKick(state, detail),
      onLoginUrl: (url) => {
        if (!deps.openExternal) return;
        void deps.openExternal(url).catch((err: unknown) => {
          this.emit({ type: "external-open-failed", url });
          this.log.error("could not open the browser", { message: redactError(err) });
        });
      },
    });
    this.rumble = new RumblePoller({
      apiUrl: () => loadRumbleApi(deps.dir, this.host.files).url,
      fetchImpl: deps.fetchImpl,
      onChat: (message) => this.acceptChat(message),
      onEvent: (event) => this.onAlertStreamEvent(event),
      onStatus: (state, detail) => this.publishRumble(state, detail),
      onSnapshot: () => {
        this.pushRumble();
        this.noteSoundTimers();
      },
      log: (level, message) => this.log[level](message),
    });
    if (this.hostedOverlay) {
      // Hosted tenant (Phase 3): no root secret, no overlay-auth.json. The
      // signer comes from provisioning's env contract; the server binds the
      // private interface and guards the tenant's own public hostname.
      const hosted = this.hostedOverlay;
      const hostedSigner = createHostedSigner(hosted);
      this.desktopAuth = null;
      this.server = new OverlayServer(
        () => filterEnabled(this.bus.messages, (message) => message.platform, this.settings.load().platforms),
        this.log,
        {
          host: hosted.bind,
          guard: { mode: "hosted", publicHostname: hosted.hostname },
          // A hosted tenant must never drift to another port behind the gateway.
          strictPort: true,
          auth: {
            signer: () => hostedSigner,
            verifyClaimTicket: (token) => hostedSigner.verifyClaimTicket(token),
            hosted: true,
          },
        },
      );
    } else {
      const store = new OverlayAuthStore(deps.dir, this.log);
      this.desktopAuth = store;
      this.server = new OverlayServer(
        () => filterEnabled(this.bus.messages, (message) => message.platform, this.settings.load().platforms),
        this.log,
        { auth: { signer: () => store.signer(), verifyRootKey: (presented) => store.verifyRootKey(presented) } },
      );
    }
    this.auth = new TwitchAuth({
      clientId: () => this.settings.load().twitchClientId,
      tokens: this.tokens,
      log: this.log,
      fetchImpl: deps.fetchImpl,
      openBrowser: deps.openExternal,
      onBrowserFailed: (url) => this.emit({ type: "external-open-failed", url }),
      onChange: () => {
        this.emit({ type: "auth", auth: this.auth.state() });
        this.emit({ type: "login", login: this.auth.prompt });
        this.applyTwitchChannel();
        this.scopeLatch.reset();
        if (this.auth.state().loggedIn && this.twitchOn()) {
          void this.badges.loadGlobal();
          if (this.roomId) void this.loadTwitchEmotes(this.roomId);
          this.notices.start();
          this.notices.retarget();
          void this.refreshViewers();
          this.armViewerPoll();
          this.armChatterPoll();
          void this.refreshTwitchPin().catch((err: unknown) => {
            this.log.error("twitch pin read after login failed", { message: redactError(err) });
          });
        } else {
          this.notices.stop();
          this.setTwitchViewers(null);
          this.disarmChatterPoll();
          if (!this.twitchOn()) {
            this.disarmViewerPoll();
            this.disarmStreamPoll();
          }
          void this.refreshTwitchPin().catch(() => undefined);
        }
        this.noteOptionalCounts();
      },
    });
    this.helix = new Helix({
      clientId: () => this.settings.load().twitchClientId,
      getToken: () => this.auth.ensureFresh(),
      refresh: () => this.auth.forceRefresh(),
      fetchImpl: deps.fetchImpl,
    });
    this.emotes = new EmoteCatalog({ log: this.log, fetchImpl: deps.fetchImpl, flags: settings.feed.emotes });
    this.emoteImages = new EmoteImageCache({ dir: deps.dir, log: this.log, fetchImpl: deps.fetchImpl });
    this.badges = new BadgeCatalog({
      log: this.log,
      loadGlobal: () => this.helix.getGlobalBadges(),
      loadChannel: (broadcasterId) => this.helix.getChannelBadges(broadcasterId),
      onUpdate: () => this.host.chat?.refresh(),
    });
    this.irc = new TwitchIrc({
      channel: settings.twitchChannel,
      emotes: () => this.emotes.map,
      onMessage: (message) => this.acceptChat(message),
      onDelete: (id) => this.bus.delete(id),
      onClearUser: (username) => this.bus.clearUser("twitch", username),
      onClearAll: () => this.bus.clearPlatform("twitch"),
      onRoomId: (roomId) => {
        this.roomId = roomId;
        void this.emotes.loadChannel(roomId);
        void this.badges.loadChannel(roomId);
        void this.loadTwitchEmotes(roomId);
        void this.refreshTwitchPin().catch((err: unknown) => {
          this.log.error("initial twitch pin read failed", { message: redactError(err) });
        });
      },
      onStatus: (state, detail) => {
        if (!this.twitchOn()) return;
        const viewers = this.status.twitch.viewers;
        this.status = {
          ...this.status,
          twitch: viewers === undefined ? { state, detail } : { state, detail, viewers },
        };
        this.emit({ type: "status", status: this.status });
      },
      log: this.log,
    });
    this.youtube = new YoutubeLive({
      channelId: settings.youtubeChannelId,
      onMessage: (message) => {
        this.acceptChat(message);
        if (message.platform !== "youtube") return;
        const normalized = normalizeYoutubeReaderMessage(message);
        if (normalized) this.host.bot?.service.ingestYoutube(normalized);
      },
      onDelete: (id) => this.bus.delete(id),
      onDeleteAuthor: (authorId) => this.bus.clearAuthor(authorId),
      onModAction: (action) => this.pushMod(action),
      onViewers: (count) => {
        if (!this.youtubeOn()) return;
        this.setYoutubeViewers(count);
      },
      liveViewers: (videoId) => this.readYoutubeViewers(videoId),
      onHealth: (health) => {
        if (!this.youtubeOn()) return;
        this.host.bot?.service.noteYoutubeReader(health.ok);
      },
      onStatus: (youtube) => {
        if (!this.youtubeOn()) return;
        const desk = this.youtubeSend.state();
        const ready = this.youtubeSend.sendReadiness();
        const clearViewers = youtube.state === "offline" || youtube.state === "idle";
        this.status = {
          ...this.status,
          youtube: {
            ...this.status.youtube,
            ...youtube,
            viewers: clearViewers ? null : this.status.youtube.viewers,
            canSend: ready.canSend,
            sendAccount: desk.account,
            sendHint: ready.hint,
            sendGap: ready.gap,
          },
        };
        this.emit({ type: "status", status: this.status });
        this.host.bot?.service.setYoutubeLive({
          live: youtube.state === "live",
          known: youtube.state === "live" || youtube.state === "offline",
          title: youtube.title,
          videoId: youtube.videoId,
        });
        this.noteSoundTimers();
        this.pushYoutube();
      },
      log: this.log,
      fetchImpl: deps.fetchImpl,
    });
    this.notices = new NoticeSocket({
      auth: () => this.auth.state(),
      channel: () => this.chatChannel(),
      feed: () => this.settings.load().feed,
      broadcasterId: (login) => this.helix.getUserId(login),
      subscribe: (type, version, condition, sessionId) => this.helix.subscribeEvent(type, version, condition, sessionId),
      emotes: () => this.emotes.map,
      onChat: (message) => this.acceptChat(message),
      onModAction: (action) => this.pushMod(action),
      onScopeProblem: (text) => this.noteScope(text),
      onCheerActive: (active) => {
        this.cheerEvents = active;
      },
      actionsEnabled: () => this.actionsAreOn(),
      layoutActive: () => overlayLayoutActive(path.dirname(this.settings.file), this.host.files),
      alertSubs: () => this.host.chat?.eventAlerts.subscriptions() ?? { hype: false, goals: false, charity: false, kick: false, stream: false, tip: false },
      onStreamEvent: (event) => this.onAlertStreamEvent(event),
      onHypeTrain: (train) => {
        this.hypeTrain = train;
        this.emit({ type: "hype-train", train });
      },
      onUnbanRequest: (request) => {
        this.replaceUnbanRequests(upsertUnbanRequest(this.unbanRequests, request));
      },
      onUnbanRequestResolved: (resolution, action) => {
        this.replaceUnbanRequests(withoutUnbanRequest(this.unbanRequests, resolution.id));
        if (action) this.pushMod(action);
      },
      onShieldMode: (update) => {
        const next: import("../shared/chat-settings").ShieldModeView = update.active
          ? { active: true, moderatorName: update.moderatorName, lastActivatedAt: update.at }
          : {
              active: false,
              moderatorName: this.shieldMode?.moderatorName ?? "",
              lastActivatedAt: this.shieldMode?.lastActivatedAt ?? null,
            };
        this.shieldMode = next;
        this.emit({ type: "shield-mode", shield: next });
      },
      onSubscribed: () => {
        // Refresh failures are logged inside each refresher; this fire-and-forget
        // path must not turn them into unhandled rejections (02-M4).
        void this.refreshUnbanRequests().catch(() => undefined);
        void this.refreshChatSettings().catch(() => undefined);
        void this.refreshBlockedTerms().catch(() => undefined);
        void this.refreshTwitchPin().catch(() => undefined);
      },
      onChannelUpdate: (update) => this.pushLive({ type: "channel-update", title: update.title, category: update.category }),
      log: this.log,
    });
    this.youtubeLiveWatch = new YoutubeLiveWatch({
      active: () => this.youtubeOn() && (this.actionsAreOn() || this.host.chat?.eventAlerts.subscriptions().stream === true),
      list: () => this.youtubeSend.listOwnLiveBroadcasts(),
      onMessages: (messages) => {
        for (const message of messages) this.acceptChat(message);
      },
      remaining: () => this.youtubeRemaining(),
      channelName: () => this.youtubeSend.state().account || "Channel",
      log: this.log,
    });
    this.bus.setHandlers({
      onMessage: (message) => {
        // The desk/renderer path keeps the full ChatMessage.
        this.emit({ type: "chat", message });
        const line = redactChatLine(message);
        if (line) this.server.broadcast({ type: "chat", message: line }, CHAT_SOCKET_PATHS);
      },
      onDelete: (id) => {
        this.emit({ type: "chat-delete", id });
        this.server.broadcast({ type: "chat-delete", id }, CHAT_SOCKET_PATHS);
      },
      onClear: (platform, username) => {
        this.emit({ type: "chat-clear", platform, username });
        this.server.broadcast({ type: "chat-clear", platform, username }, CHAT_SOCKET_PATHS);
      },
      onReplace: (message) => {
        this.emit({ type: "chat-replace", message });
      },
    });
    registerDeskPlatforms(this.platforms, {
      ircStart: () => this.irc.start(),
      noticesStart: () => this.notices.start(),
      ircStop: () => this.irc.stop(),
      noticesStop: () => this.notices.stop(),
      requireUser: () => this.requireUser(),
      twitchChannel: () => this.settings.load().twitchChannel,
      twitchUserId: (login) => this.helix.getUserId(login),
      sendTwitch: (broadcasterId, senderId, text) => this.helix.sendChat(broadcasterId, senderId, text),
      listedTwitch: () => this.readings().listed(),
      sessionNames: (platform) => this.session.list(platform),
      twitchOn: () => this.twitchOn(),
      youtubeOn: () => this.youtubeOn(),
      kickOn: () => this.kickOn(),
      sendTwitchChat: () => this.settings.load().sendTargets.twitch,
      sendYoutubeChat: () => this.settings.load().sendTargets.youtube,
      sendKickChat: () => this.settings.load().sendTargets.kick === true,
      twitchState: () => this.status.twitch.state,
      youtubeState: () => this.status.youtube.state,
      kickState: () => this.status.kick.state,
      youtubeStart: () => this.youtube.start(),
      youtubeStop: () => this.youtube.stop(),
      youtubeWatchStart: () => this.youtubeLiveWatch.start(),
      youtubeWatchStop: () => this.youtubeLiveWatch.stop(),
      sendYoutube: (text, videoId) => this.youtubeSend.send(text, videoId),
      youtubeVideoId: () => this.status.youtube.videoId,
      kickOpen: () => this.kick.open(),
      kickClose: () => this.kick.close(),
      sendKick: (text) => this.kick.send(text),
    });
  }

  attachSender(sender: (event: AppEvent) => void): void {
    this.sender = sender;
  }

  setHooks(hooks: { alwaysOnTop?: (value: boolean) => void; appearance?: (value: Appearance) => void; live?: () => void }): void {
    this.hooks = hooks;
  }

  /**
   * The keyed overlay URLs, composed on demand for a transient desk surface
   * (copy button, preview iframe, Settings display). Never written into a
   * snapshot, setting, or diagnostic (design §4/F9).
   */
  overlayKeyedUrls(): OverlayKeyedPages {
    if (this.hostedOverlay) {
      throw new Error("Keyed overlay URLs do not exist in hosted mode.");
    }
    const port = this.server.port || this.settings.load().overlayPort;
    return keyedOverlayPages(overlayPages(this.server.host, port), this.overlayAuth.rootSecret());
  }

  /**
   * Rotate the overlay root and drop every connected overlay client (design
   * §2). The desk control calls this over IPC.
   */
  async rotateOverlayAuth(): Promise<void> {
    if (this.hostedOverlay) {
      throw new Error("Overlay key rotation is a control-plane operation in hosted mode.");
    }
    await this.overlayAuth.rotate();
    this.server.dropAllClients();
  }

  /**
   * Set the hosted claim epoch (design §3.4). Monotonic; a no-op in desktop
   * mode. This is the seam a control-plane epoch source plugs into.
   */
  setHostedClaimEpoch(n: number): void {
    this.hostedOverlay?.setClaimEpoch(n);
  }

  /** Twitch, YouTube, Kick, and a connected OBS stream or recording. */
  desktopLiveFlags(): StreamLiveFlags {
    return this.readings().flags();
  }

  /** The OBS socket reported stream and record status. Null means it is not connected. */
  noteObsOutput(output: { streaming: boolean; recording: boolean } | null): void {
    this.readings().noteObs(output);
  }

  /** The OBS socket reported stream-status counters. Emits only when the health read changed. */
  noteObsStreamHealth(sample: import("../shared/obs-connection").ObsStreamSample | null): void {
    if (this.readings().noteObsHealth(sample)) {
      this.emit({ type: "obs-health", health: this.readings().obsHealth() });
    }
  }

  private liveSink: ((fact: LiveFact) => void) | null = null;

  protected readings(): LiveReadingsService {
    if (!this.liveReadings) throw new Error("Live readings are not ready.");
    return this.liveReadings;
  }

  protected pushLive(fact: LiveFact): void {
    this.liveSink?.(fact);
  }

  protected rememberLiveSink(sink: ((fact: LiveFact) => void) | null): void {
    this.liveSink = sink;
    if (!sink) return;
    this.pushHeldLive();
  }

  /** Replay the readings already in memory so a new listener does not wait for the next poll. */
  private pushHeldLive(): void {
    const now = Date.now();
    if (this.stream) this.pushTwitch(this.stream, now);
    this.pushYoutube();
    if (this.youtubeViewersHeld && now - this.youtubeViewersHeld.now < LIVE_STALE_MS) {
      this.pushLive(this.youtubeViewersHeld);
    }
    const subscribers = this.readings().subscribersHeldCount();
    if (subscribers !== null) {
      this.pushLive({ type: "youtube-subscribers", count: subscribers });
    }
    this.pushKick();
    const obs = this.readings().obs();
    if (obs) {
      this.pushLive({ type: "obs-output", streaming: obs.streaming, recording: obs.recording });
    }
  }

  protected pushTwitch(stream: StreamInfo, now: number): void {
    this.pushLive({
      type: "twitch-poll",
      ok: true,
      now,
      title: stream.title,
      game: stream.gameName,
      live: stream.live,
      viewers: stream.viewerCount,
      startedAt: stream.startedAt,
      followers: this.twitchFollowers,
    });
  }

  /**
   * videos.list at the page reader's once-a-minute cadence, only while that reader is live.
   * A skipped or failed read keeps the last count, then the snapshot drops it after three minutes.
   */
  private async readYoutubeViewers(videoId: string) {
    const now = Date.now();
    let result: Awaited<ReturnType<YoutubeDesk["concurrentViewers"]>> = null;
    try {
      result = await this.youtubeSend.concurrentViewers(videoId);
    } catch (err) {
      this.log.error("youtube viewer count failed", { message: redactError(err) });
      result = null;
    }
    if (!result || result.skipped || (result.count === null && !result.ended)) {
      this.pushLive({ type: "youtube-viewers", ok: false, now });
      return result?.skipped ? null : result;
    }
    const sample = {
      type: "youtube-viewers" as const,
      ok: true as const,
      now,
      count: result.count,
      startedAt: result.startedAt ?? null,
      ended: result.ended,
    };
    this.youtubeViewersHeld = sample;
    this.pushLive(sample);
    return result;
  }

  protected forgetYoutubeCounts(): void {
    this.youtubeViewersHeld = null;
    this.readings().clearSubscribers();
  }

  protected pushYoutube(): void {
    const youtube = this.status.youtube;
    this.pushLive({
      type: "youtube",
      known: youtube.state === "live" || youtube.state === "offline",
      live: youtube.state === "live",
      title: youtube.title ?? "",
      viewers: youtube.viewers ?? null,
      now: Date.now(),
    });
  }

  protected pushKick(): void {
    const snap = this.kick.snapshot();
    this.pushLive({
      type: "kick-poll",
      ok: true,
      now: Date.now(),
      liveKnown: snap.liveKnown,
      live: snap.live,
      title: snap.title,
      category: snap.category,
      viewers: snap.viewers,
      startedAt: snap.startedAt,
    });
  }

  protected pushRumble(): void {
    const snap = this.rumble.snapshot();
    this.pushLive({
      type: "rumble-poll",
      ok: true,
      now: Date.now(),
      liveKnown: snap.liveKnown,
      live: snap.live,
      title: snap.title,
      category: snap.category,
      viewers: snap.viewers,
      startedAt: snap.startedAt !== null ? new Date(snap.startedAt).toISOString() : "",
      followers: snap.followers,
    });
  }

  broadcast(event: WithoutSeq<AppEvent>): void {
    this.emit(event);
  }


  snapshot(): AppSnapshot {
    const fileNotices = this.host.files.configNoticeList();
    if (!this.loggedFileNotices && fileNotices.length > 0) {
      this.loggedFileNotices = true;
      for (const message of fileNotices) this.log.error("saved file needs attention", { message });
    }
    return {
      seq: this.seq,
      messages: this.bus.messages.map((message) => ({ ...message })),
      modLog: this.modLog.map((action) => ({ ...action })),
      obsHealth: this.liveReadings?.obsHealth() ?? null,
      hypeTrain: this.hypeTrain,
      unbanRequests: this.unbanRequests.map((request) => ({ ...request })),
      chatSettings: this.chatSettings ? { ...this.chatSettings } : null,
      shieldMode: this.shieldMode ? { ...this.shieldMode } : null,
      blockedTerms: this.blockedTerms.map((term) => ({ ...term })),
      twitchPin: this.twitchPin,
      status: this.status,
      auth: this.auth.state(),
      settings: this.settings.load(),
      stream: this.stream,
      login: this.auth.prompt,
      redeems: this.host.redeems?.snapshot() ?? this.emptyRedeems(),
      chatOverlay: this.host.chat?.file() ?? defaultChatOverlayFile(),
      version: this.version,
      fileNotices,
      cipherAvailable: secretStorageAvailable(),
      optionalCountNotices: this.optionalCountNotices(),
    };
  }

  private replaceUnbanRequests(next: UnbanRequest[]): void {
    this.unbanRequests = next;
    this.emit({ type: "unban-requests", requests: next });
  }

  /** The chat channel's broadcaster id and the signed-in moderator id, or null when Twitch is not ready. */
  private async modChannelIds(): Promise<{ broadcasterId: string; moderatorId: string } | null> {
    // Shared by the unban queue, chat settings, and Shield Mode.
    const auth = this.auth.state();
    if (!auth.userId) return null;
    const login = (this.chatChannel() || auth.login || "").toLowerCase();
    if (!login) return null;
    let broadcasterId = auth.userId;
    if (login !== (auth.login || "").toLowerCase()) {
      try {
        broadcasterId = await this.helix.getUserId(login);
      } catch {
        return null;
      }
    }
    return { broadcasterId, moderatorId: auth.userId };
  }

  /**
   * Reload the pending unban queue from Helix. Runs when the notice socket
   * finishes subscribing and when the streamer asks for a refresh; EventSub
   * keeps it current in between. Without a read or manage unban-requests
   * scope there is nothing Twitch will show, so the queue just empties.
   */
  async refreshUnbanRequests(): Promise<void> {
    if (this.unbanRefreshPromise) {
      // A refresh requested while one is in flight is not dropped: it marks
      // the loop dirty so a trailing run happens in finally-fashion (02-L4),
      // and this caller waits for (and hears failures from) that run.
      this.unbanRefreshDirty = true;
      return this.unbanRefreshPromise;
    }
    const promise = this.runUnbanRefreshLoop();
    this.unbanRefreshPromise = promise;
    try {
      await promise;
    } finally {
      if (this.unbanRefreshPromise === promise) this.unbanRefreshPromise = null;
    }
  }

  private async runUnbanRefreshLoop(): Promise<void> {
    let firstError: unknown = null;
    do {
      this.unbanRefreshDirty = false;
      try {
        await this.refreshUnbanRequestsOnce();
      } catch (err) {
        firstError ??= err;
      }
    } while (this.unbanRefreshDirty);
    if (firstError) throw firstError;
  }

  private async refreshUnbanRequestsOnce(): Promise<void> {
    const auth = this.auth.state();
    const scopes = auth.scopes ?? [];
    if (!auth.userId || (!scopes.includes("moderator:read:unban_requests") && !canManageUnbanRequests(scopes))) {
      if (this.unbanRequests.length > 0) this.replaceUnbanRequests([]);
      return;
    }
    const ids = await this.modChannelIds();
    if (!ids) return;
    const fetchStartedAt = Date.now();
    const idsAtFetchStart = new Set(this.unbanRequests.map((request) => request.id));
    try {
      const result = await this.helix.listUnbanRequestsPaged(ids.broadcasterId, ids.moderatorId, "pending");
      if (result.truncated) this.log.error("unban request list truncated at the page cap", {});
      // Merge, never replace: live creates/resolutions that landed during the
      // fetch survive the seed (02-M1).
      this.replaceUnbanRequests(mergeUnbanRequests(this.unbanRequests, result.items, idsAtFetchStart, fetchStartedAt));
    } catch (err) {
      // Reads must be honest: log and propagate so the panel shows its error
      // line instead of presenting stale state as truth (02-M4).
      this.log.error("unban request list failed", { message: redactError(err) });
      throw err;
    }
  }

  /**
   * Approve or deny one pending unban request. Approving unbans the viewer.
   * The decision lands in the private mod log here; the EventSub resolve
   * echo carries the same entry id, so the two reports fold into one.
   */
  async resolveUnbanRequest(requestId: unknown, decision: unknown, resolutionText?: unknown): Promise<void> {
    // A second overlapping call for the same id joins the first instead of
    // sending a second PATCH that Twitch rejects as already resolved (02-L6).
    if (typeof requestId === "string" && requestId) {
      const inFlight = this.resolvingUnbanRequests.get(requestId);
      if (inFlight) return inFlight;
      const promise = this.resolveUnbanRequestOnce(requestId, decision, resolutionText);
      this.resolvingUnbanRequests.set(requestId, promise);
      try {
        await promise;
      } finally {
        if (this.resolvingUnbanRequests.get(requestId) === promise) this.resolvingUnbanRequests.delete(requestId);
      }
      return;
    }
    return this.resolveUnbanRequestOnce(requestId, decision, resolutionText);
  }

  private async resolveUnbanRequestOnce(requestId: unknown, decision: unknown, resolutionText?: unknown): Promise<void> {
    if (typeof requestId !== "string" || !requestId) throw new Error("That unban request is already gone.");
    if (decision !== "approved" && decision !== "denied") throw new Error("Choose approve or deny.");
    const note = typeof resolutionText === "string" ? resolutionText.trim() : "";
    if (note.length > RESOLUTION_TEXT_MAX) throw new Error("Resolution notes stop at 500 characters.");
    const auth = this.auth.state();
    if (!auth.userId) throw new Error("Log in to Twitch first.");
    if (!canManageUnbanRequests(auth.scopes)) {
      throw new Error("Log in again to grant moderator:manage:unban_requests.");
    }
    const request = this.unbanRequests.find((entry) => entry.id === requestId);
    if (!request) {
      void this.refreshUnbanRequests().catch(() => undefined);
      throw new Error("That unban request is no longer pending. The queue was refreshed.");
    }
    const ids = await this.modChannelIds();
    if (!ids) throw new Error("Twitch is not ready yet. Try again in a moment.");
    await this.helix.resolveUnbanRequest(ids.broadcasterId, ids.moderatorId, requestId, decision as UnbanDecision, note || undefined);
    this.replaceUnbanRequests(withoutUnbanRequest(this.unbanRequests, requestId));
    const actor = auth.login ?? "";
    const target = request.userName || request.userLogin;
    this.pushMod({
      id: `unban-resolve-${requestId}`,
      platform: "twitch",
      channel: this.chatChannel(),
      timestamp: Date.now(),
      action: "unban-request",
      actor,
      target,
      durationSeconds: null,
      reason: note,
      summary: `${actor || "You"} ${decision} ${target}'s unban request.${note ? ` Note: ${note}` : ""}`,
    });
  }

  /**
   * Read the channel's current pin from Helix. Runs on chat connect, when the
   * login changes, and after our own pin or unpin. Twitch has no EventSub
   * topic for pin changes, so this is never polled.
   */
  async refreshTwitchPin(): Promise<TwitchPinState> {
    if (this.twitchPinRefreshPromise) {
      this.twitchPinRefreshDirty = true;
      return this.twitchPinRefreshPromise;
    }
    const promise = this.runTwitchPinRefreshLoop();
    this.twitchPinRefreshPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.twitchPinRefreshPromise === promise) this.twitchPinRefreshPromise = null;
    }
  }

  private async runTwitchPinRefreshLoop(): Promise<TwitchPinState> {
    let firstError: unknown = null;
    do {
      this.twitchPinRefreshDirty = false;
      try {
        await this.refreshTwitchPinOnce();
      } catch (err) {
        firstError ??= err;
      }
    } while (this.twitchPinRefreshDirty);
    if (firstError) throw firstError;
    return this.twitchPin;
  }

  private async refreshTwitchPinOnce(): Promise<void> {
    const auth = this.auth.state();
    const scopes = auth.scopes ?? [];
    const canRead = canReadTwitchPins(scopes);
    const canManage = canManageTwitchPins(scopes);
    const reconnect = canManage ? "" : PIN_RECONNECT_TEXT;
    if (!this.twitchOn() || !auth.loggedIn || !auth.userId) {
      this.replaceTwitchPin({ pin: null, canRead, canManage, reconnect: auth.loggedIn ? reconnect : PIN_LOGIN_TEXT });
      return;
    }
    // A token without the read or manage scope gets no banner and no call.
    if (!canRead) {
      this.replaceTwitchPin({ pin: null, canRead: false, canManage, reconnect });
      return;
    }
    const ids = await this.modChannelIds();
    if (!ids) {
      this.replaceTwitchPin({ pin: this.twitchPin.pin, canRead, canManage, reconnect });
      return;
    }
    try {
      const pin = await this.helix.getPinnedChatMessage(ids.broadcasterId, ids.moderatorId);
      this.replaceTwitchPin({ pin, canRead, canManage, reconnect });
    } catch (err) {
      if (err instanceof HelixPinError && err.kind === "permission") {
        this.replaceTwitchPin({ pin: null, canRead: false, canManage: false, reconnect: PIN_RECONNECT_TEXT });
        return;
      }
      this.log.error("twitch pin read failed", { message: redactError(err) });
      throw err;
    }
  }

  /**
   * Pin one chat message as the signed-in moderator, then read the channel's
   * pin back. A token without the manage scope gets the reconnect state
   * instead of a throw, so the desk never strands an older login.
   */
  async pinTwitchMessage(messageIdInput: unknown, durationInput: unknown = null): Promise<TwitchPinState> {
    const messageId = typeof messageIdInput === "string" ? messageIdInput.trim() : "";
    if (!messageId) throw new Error("Choose a message to pin.");
    if (!pinnableTwitchMessageId(messageId)) throw new Error("That line has no Twitch message id to pin.");
    const duration = readPinDuration(durationInput);
    if (!duration.ok) throw new Error(duration.problem);
    const auth = this.auth.state();
    if (!auth.loggedIn || !auth.userId) return this.setPinProblem(PIN_LOGIN_TEXT);
    if (!canManageTwitchPins(auth.scopes ?? [])) return this.setPinProblem(PIN_RECONNECT_TEXT);
    if (!this.twitchOn()) throw new Error("Turn Twitch on to pin messages.");
    const ids = await this.modChannelIds();
    if (!ids) return this.setPinProblem("Twitch chat is not connected yet.");
    try {
      await this.helix.pinChatMessage(ids.broadcasterId, ids.moderatorId, messageId, duration.seconds);
    } catch (err) {
      if (err instanceof HelixPinError && err.kind === "permission") return this.setPinProblem(err.message);
      this.log.error("twitch pin failed", { message: redactError(err) });
      throw err;
    }
    try {
      await this.refreshTwitchPin();
    } catch {
      // The pin landed even if the read-back did not. Keep a local banner.
      this.replaceTwitchPin({ pin: this.pinnedFromMessage(messageId, duration.seconds), canRead: true, canManage: true, reconnect: "" });
    }
    return this.twitchPin;
  }

  /**
   * Unpin the current message as the signed-in moderator. The banner clears
   * as soon as Twitch accepts the DELETE; a failed DELETE leaves it in place.
   * The read-back then reflects a replacement pin or an empty room.
   */
  async unpinTwitchMessage(messageIdInput?: unknown): Promise<TwitchPinState> {
    const messageId = typeof messageIdInput === "string" && messageIdInput.trim()
      ? messageIdInput.trim()
      : this.twitchPin.pin?.messageId ?? "";
    if (!messageId) return this.twitchPin;
    if (!pinnableTwitchMessageId(messageId)) throw new Error("That line has no Twitch message id to unpin.");
    const auth = this.auth.state();
    if (!auth.loggedIn || !auth.userId) return this.setPinProblem(PIN_LOGIN_TEXT);
    if (!canManageTwitchPins(auth.scopes ?? [])) return this.setPinProblem(PIN_RECONNECT_TEXT);
    if (!this.twitchOn()) throw new Error("Turn Twitch on to unpin messages.");
    const ids = await this.modChannelIds();
    if (!ids) return this.setPinProblem("Twitch chat is not connected yet.");
    try {
      await this.helix.unpinChatMessage(ids.broadcasterId, ids.moderatorId, messageId);
    } catch (err) {
      if (err instanceof HelixPinError && err.kind === "permission") return this.setPinProblem(err.message);
      this.log.error("twitch unpin failed", { message: redactError(err) });
      throw err;
    }
    this.replaceTwitchPin({ ...this.twitchPin, pin: null });
    try {
      await this.refreshTwitchPin();
    } catch {
      // Keep the cleared banner. The next connect read will correct it.
    }
    return this.twitchPin;
  }

  private setPinProblem(reason: string): TwitchPinState {
    const auth = this.auth.state();
    const next: TwitchPinState = {
      pin: this.twitchPin.pin,
      canRead: canReadTwitchPins(auth.scopes ?? []),
      canManage: false,
      reconnect: reason,
    };
    this.replaceTwitchPin(next);
    return next;
  }

  private replaceTwitchPin(next: TwitchPinState): void {
    this.twitchPin = next;
    this.emit({ type: "twitch-pin", pin: next });
  }

  /** A best-effort banner when the pin succeeded but the read-back did not. */
  private pinnedFromMessage(messageId: string, durationSeconds: number | null): PinnedChatMessage | null {
    const message = this.bus.messages.find((item) => item.id === messageId && item.platform === "twitch");
    if (!message) return null;
    const auth = this.auth.state();
    const now = new Date();
    return {
      messageId,
      text: message.plainText,
      authorId: message.authorId ?? "",
      authorLogin: message.username,
      authorName: message.displayName || message.username,
      pinnedById: auth.userId ?? "",
      pinnedByLogin: auth.login ?? "",
      pinnedByName: auth.login ?? "",
      startsAt: now.toISOString(),
      endsAt: durationSeconds === null ? null : new Date(now.getTime() + durationSeconds * 1000).toISOString(),
      updatedAt: now.toISOString(),
    };
  }

  /**
   * Read the chat settings and Shield Mode status back from Helix. Runs when
   * the notice socket finishes subscribing and on demand; the pane always
   * shows a read-back, never the app's own last write.
   */
  async refreshChatSettings(): Promise<void> {
    if (this.chatSettingsRefreshPromise) {
      this.chatSettingsRefreshDirty = true;
      return this.chatSettingsRefreshPromise;
    }
    const promise = this.runChatSettingsRefreshLoop();
    this.chatSettingsRefreshPromise = promise;
    try {
      await promise;
    } finally {
      if (this.chatSettingsRefreshPromise === promise) this.chatSettingsRefreshPromise = null;
    }
  }

  private async runChatSettingsRefreshLoop(): Promise<void> {
    let firstError: unknown = null;
    do {
      this.chatSettingsRefreshDirty = false;
      try {
        await this.refreshChatSettingsOnce();
      } catch (err) {
        firstError ??= err;
      }
    } while (this.chatSettingsRefreshDirty);
    if (firstError) throw firstError;
  }

  private async refreshChatSettingsOnce(): Promise<void> {
    const auth = this.auth.state();
    if (!auth.userId) return;
    const scopes = auth.scopes ?? [];
    const readSettings = scopes.includes("moderator:read:chat_settings") || canManageChatSettings(scopes);
    const readShield = canReadShieldMode(scopes);
    if (!readSettings && !readShield) return;
    const ids = await this.modChannelIds();
    if (!ids) return;
    try {
      if (readSettings) {
        const settings = await this.helix.getChatSettings(ids.broadcasterId, ids.moderatorId);
        if (settings) {
          this.chatSettings = settings;
          this.emit({ type: "chat-settings", settings });
        }
      }
      if (readShield) {
        const shield = await this.helix.getShieldMode(ids.broadcasterId, ids.moderatorId);
        if (shield) {
          this.shieldMode = shield;
          this.emit({ type: "shield-mode", shield });
        }
      }
    } catch (err) {
      this.log.error("chat settings read failed", { message: redactError(err) });
      throw err;
    }
  }

  /** Save chat settings through Helix, then read them back before showing them. */
  async updateChatSettings(patchInput: unknown): Promise<void> {
    const patch = readChatSettingsPatch(patchInput);
    if (Object.keys(patch).length === 0) throw new Error("Change a setting first.");
    const problem = chatSettingsPatchProblem(patch);
    if (problem) throw new Error(problem);
    const auth = this.auth.state();
    if (!auth.userId) throw new Error("Log in to Twitch first.");
    if (!canManageChatSettings(auth.scopes)) {
      throw new Error("Log in again to grant moderator:manage:chat_settings.");
    }
    const ids = await this.modChannelIds();
    if (!ids) throw new Error("Twitch is not ready yet. Try again in a moment.");
    // The PATCH answer is Twitch's new state too (02-L5): keep it so a failed
    // re-read does not turn a successful save into a reported failure.
    const written = await this.helix.updateChatSettings(ids.broadcasterId, ids.moderatorId, patch);
    let settings: import("../shared/chat-settings").ChatSettingsView | null = null;
    let rereadFailed = false;
    try {
      settings = await this.helix.getChatSettings(ids.broadcasterId, ids.moderatorId);
    } catch (err) {
      rereadFailed = true;
      this.log.error("chat settings re-read after save failed", { message: redactError(err) });
    }
    const shown = settings ?? written;
    if (shown) {
      this.chatSettings = shown;
      this.emit({ type: "chat-settings", settings: shown });
    } else if (rereadFailed) {
      throw new Error("Chat settings were saved, but the updated settings could not be read back. Refresh to check.");
    }
  }

  /** The last-known Shield Mode status, as a copy, for the MCP desk read. */
  shieldModeView(): import("../shared/chat-settings").ShieldModeView | null {
    return this.shieldMode ? { ...this.shieldMode } : null;
  }

  /** Turn Shield Mode on or off, then read the status back before showing it. */
  async setShieldMode(activeInput: unknown): Promise<void> {
    if (typeof activeInput !== "boolean") throw new Error("Shield Mode is on or off.");
    const auth = this.auth.state();
    if (!auth.userId) throw new Error("Log in to Twitch first.");
    if (!canManageShieldMode(auth.scopes)) {
      throw new Error("Log in again to grant moderator:manage:shield_mode.");
    }
    const ids = await this.modChannelIds();
    if (!ids) throw new Error("Twitch is not ready yet. Try again in a moment.");
    const written = await this.helix.setShieldMode(ids.broadcasterId, ids.moderatorId, activeInput);
    let shield: import("../shared/chat-settings").ShieldModeView | null = null;
    let rereadFailed = false;
    try {
      shield = await this.helix.getShieldMode(ids.broadcasterId, ids.moderatorId);
    } catch (err) {
      rereadFailed = true;
      this.log.error("shield mode re-read after change failed", { message: redactError(err) });
    }
    const shown = shield ?? written;
    if (shown) {
      this.shieldMode = shown;
      this.emit({ type: "shield-mode", shield: shown });
    } else if (rereadFailed) {
      throw new Error("Shield Mode was changed, but its new status could not be read back. Refresh to check.");
    }
  }

  /**
   * Reload the channel's blocked terms from Helix. Runs when the notice
   * socket finishes subscribing, on demand, and after every add or remove —
   * the list on screen is always Twitch's answer.
   */
  async refreshBlockedTerms(): Promise<void> {
    if (this.blockedTermsRefreshPromise) {
      this.blockedTermsRefreshDirty = true;
      return this.blockedTermsRefreshPromise;
    }
    const promise = this.runBlockedTermsRefreshLoop();
    this.blockedTermsRefreshPromise = promise;
    try {
      await promise;
    } finally {
      if (this.blockedTermsRefreshPromise === promise) this.blockedTermsRefreshPromise = null;
    }
  }

  private async runBlockedTermsRefreshLoop(): Promise<void> {
    let firstError: unknown = null;
    do {
      this.blockedTermsRefreshDirty = false;
      try {
        await this.refreshBlockedTermsOnce();
      } catch (err) {
        firstError ??= err;
      }
    } while (this.blockedTermsRefreshDirty);
    if (firstError) throw firstError;
  }

  private async refreshBlockedTermsOnce(): Promise<void> {
    const auth = this.auth.state();
    if (!auth.userId || !canReadBlockedTerms(auth.scopes)) {
      if (this.blockedTerms.length > 0) {
        this.blockedTerms = [];
        this.emit({ type: "blocked-terms", terms: [] });
      }
      return;
    }
    const ids = await this.modChannelIds();
    if (!ids) return;
    try {
      const result = await this.helix.listBlockedTermsPaged(ids.broadcasterId, ids.moderatorId);
      if (result.truncated) this.log.error("blocked term list truncated at the page cap", {});
      this.blockedTerms = result.items;
      this.emit({ type: "blocked-terms", terms: result.items });
    } catch (err) {
      this.log.error("blocked term list failed", { message: redactError(err) });
      throw err;
    }
  }

  /** Block a word or phrase on Twitch, then re-read the list. */
  async addBlockedTerm(textInput: unknown): Promise<void> {
    if (typeof textInput !== "string") throw new Error("Type the word or phrase to block first.");
    const problem = blockedTermProblem(textInput);
    if (problem) throw new Error(problem);
    const auth = this.auth.state();
    if (!auth.userId) throw new Error("Log in to Twitch first.");
    if (!canManageBlockedTerms(auth.scopes)) {
      throw new Error("Log in again to grant moderator:manage:blocked_terms.");
    }
    const ids = await this.modChannelIds();
    if (!ids) throw new Error("Twitch is not ready yet. Try again in a moment.");
    // The POST answer is Twitch's new term too (02-L5): keep it so a failed
    // re-read does not turn a successful add into a reported failure.
    const written = await this.helix.addBlockedTerm(ids.broadcasterId, ids.moderatorId, textInput);
    let rereadFailed = false;
    try {
      await this.refreshBlockedTerms();
    } catch (err) {
      rereadFailed = true;
      this.log.error("blocked term re-read after add failed", { message: redactError(err) });
    }
    if (rereadFailed) {
      if (written) {
        this.blockedTerms = sortBlockedTerms([...this.blockedTerms.filter((term) => term.id !== written.id), written]);
        this.emit({ type: "blocked-terms", terms: this.blockedTerms });
      } else {
        throw new Error("The term was blocked, but the updated blocked terms could not be read back. Refresh to check.");
      }
    }
  }

  /** Remove one blocked term from Twitch, then re-read the list. */
  async removeBlockedTerm(idInput: unknown): Promise<void> {
    if (typeof idInput === "string" && idInput) {
      const inFlight = this.removingBlockedTerms.get(idInput);
      if (inFlight) return inFlight;
      const promise = this.removeBlockedTermOnce(idInput);
      this.removingBlockedTerms.set(idInput, promise);
      try {
        await promise;
      } finally {
        if (this.removingBlockedTerms.get(idInput) === promise) this.removingBlockedTerms.delete(idInput);
      }
      return;
    }
    return this.removeBlockedTermOnce(idInput);
  }

  private async removeBlockedTermOnce(idInput: unknown): Promise<void> {
    if (typeof idInput !== "string" || !idInput) throw new Error("That blocked term is already gone.");
    const auth = this.auth.state();
    if (!auth.userId) throw new Error("Log in to Twitch first.");
    if (!canManageBlockedTerms(auth.scopes)) {
      throw new Error("Log in again to grant moderator:manage:blocked_terms.");
    }
    const ids = await this.modChannelIds();
    if (!ids) throw new Error("Twitch is not ready yet. Try again in a moment.");
    await this.helix.removeBlockedTerm(ids.broadcasterId, ids.moderatorId, idInput);
    // The DELETE has no answer to fall back to, but its effect is known
    // (02-L5): drop the term locally so a failed re-read does not turn a
    // successful remove into a reported failure.
    let rereadFailed = false;
    try {
      await this.refreshBlockedTerms();
    } catch (err) {
      rereadFailed = true;
      this.log.error("blocked term re-read after remove failed", { message: redactError(err) });
    }
    if (rereadFailed) {
      this.blockedTerms = this.blockedTerms.filter((term) => term.id !== idInput);
      this.emit({ type: "blocked-terms", terms: this.blockedTerms });
    }
  }

  /** Overridden once the hourly counts exist. A login change can start a poll. It cannot start Allow. */
  protected noteOptionalCounts(): void {}

  protected optionalCountNotices(): OptionalCountNotices {
    return defaultOptionalNotices();
  }


  protected emptyRedeems(): RedeemSnapshot {
    const port = this.server.port || this.settings.load().overlayPort;
    return {
      status: "Starting…",
      scopeMissing: false,
      canManage: false,
      overlayUrl: `http://${this.server.host}:${port}/overlay/alerts`,
      overlayCount: 0,
      overlayVersion: this.version,
      overlayHash: "",
      staleOverlay: false,
      soundFolder: "",
      rewards: [],
      hidden: [],
      queue: { current: null, pending: [] },
      alertVolume: 1,
    };
  }


  protected stageContext() {
    return {
      host: this.host,
      log: this.log,
      settings: this.settings,
      tokens: this.tokens,
      chat: this.bus,
      server: this.server,
      helix: this.helix,
      auth: this.auth,
      emit: (event: WithoutSeq<AppEvent>) => this.emit(event),
      version: this.version,
      badgeImage: (badge: ChatBadge) => this.badges.imageFor(badge),
      youtubeAuthChanged: () => this.publishYoutubeSend(),
      acceptChat: (message: ChatMessage) => this.acceptChat(message),
      offerRedeem: (redemption: {
        redemptionId: string;
        rewardTitle: string;
        userName: string;
        userLogin: string;
        userId: string;
        userInput: string;
      }) => this.offerRedeem(redemption),
      emoteForOverlay: (url: string) => this.emoteImages.overlayUrl(url, this.server.port),
      noteObsOutput: (output: { streaming: boolean; recording: boolean } | null) => this.noteObsOutput(output),
      noteObsStreamHealth: (sample: import("../shared/obs-connection").ObsStreamSample | null) => this.noteObsStreamHealth(sample),
      noteLive: (fact: LiveFact) => this.pushLive(fact),
      setLiveSink: (sink: ((fact: LiveFact) => void) | null) => this.rememberLiveSink(sink),
      resyncNotices: () => this.notices.resync(),
      streamId: () => this.stream?.streamId ?? null,
    };
  }


  protected requireUser(): { login: string; userId: string } {
    const state = this.auth.state();
    if (!state.loggedIn || !state.login || !state.userId) throw new Error("Log in with Twitch first.");
    return { login: state.login, userId: state.userId };
  }


  protected registerEmoteRoute(): void {
    this.server.registerPrefix("GET", "/emote/", async (_req, res, url) => {
      const hash = url.pathname.slice("/emote/".length);
      const image = await this.emoteImages.read(hash);
      if (!image) {
        res.writeHead(404, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": image.type,
        "Content-Length": String(image.body.length),
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(image.body);
    });
  }


  protected emit(event: WithoutSeq<AppEvent>): void {
    this.seq += 1;
    this.sender?.({ ...event, seq: this.seq } as AppEvent);
  }

  protected acceptChat(_message: ChatMessage): void {}

  protected offerRedeem(_redemption: {
    redemptionId: string;
    rewardTitle: string;
    userName: string;
    userLogin: string;
    userId: string;
    userInput: string;
  }): void {}
  protected pushMod(_action: ModAction): void {}
  protected pushKickMod(line: KickModerationLine): void {
    this.pushMod(kickModAction(line));
  }

  protected publishKick(state: "idle" | "connecting" | "connected" | "reconnecting" | "error", detail: string): void {
    const snap = this.kick.snapshot();
    this.status = {
      ...this.status,
      kick: {
        state: this.kickOn() ? state : "idle",
        detail: this.kickOn() ? detail : "Kick is off.",
        viewers: snap.viewers,
        account: snap.account,
      },
    };
    this.emit({ type: "status", status: this.status });
    this.noteSoundTimers();
  }

  protected publishRumble(state: ConnectionStatus["rumble"]["state"], detail: string): void {
    const snap = this.rumble.snapshot();
    const on = this.rumbleOn();
    this.status = {
      ...this.status,
      rumble: {
        state: on ? state : "idle",
        detail: on ? detail : "Rumble is off.",
        viewers: snap.live ? snap.viewers : null,
        title: snap.title,
        category: snap.category,
      },
    };
    this.emit({ type: "status", status: this.status });
    // A failed poll must reach the live feed too, the way Kick's identity
    // failure does: without it the snapshot keeps the last live state and
    // Sound Timers and overlays freeze as "live" for the whole outage.
    if (state === "error") this.pushLive({ type: "rumble-poll", ok: false, now: Date.now() });
    this.noteSoundTimers();
  }

  /**
   * Sound timers use the live flags the desk already keeps.
   * Twitch is Helix stream info, YouTube is the page reader, and Kick is the channel identity.
   * Unknown stays off, so a timer cannot play before a check has answered.
   */
  protected noteSoundTimers(): void {
    const kick = this.kick.snapshot();
    const rumble = this.rumble.snapshot();
    const live = soundTimersShouldRun(deskLiveSignals({
      twitchEnabled: this.twitchOn(),
      twitchStream: this.stream ? { live: this.stream.live } : null,
      youtubeEnabled: this.youtubeOn(),
      youtubeState: this.status.youtube.state,
      kickEnabled: this.kickOn(),
      kickLiveKnown: kick.liveKnown,
      kickLive: kick.live,
      rumbleEnabled: this.rumbleOn(),
      rumbleLiveKnown: rumble.liveKnown,
      rumbleLive: rumble.live,
    }));
    this.host.soundTimers?.setLive(live);
    this.hooks.live?.();
  }

  protected applyTwitchChannel(): void {}
  protected loadTwitchEmotes(_id: string): Promise<void> { return Promise.resolve(); }
  protected noteScope(_text: string): void {}
  protected refreshViewers(): Promise<void> { return Promise.resolve(); }
  protected armViewerPoll(): void {}
  protected disarmViewerPoll(): void {}
  protected setTwitchViewers(_count: number | null): void {}
  protected setYoutubeViewers(_count: number | null): void {}
  protected publishYoutubeSend(): void {}
  protected refreshStream(_quiet: boolean): Promise<void> { return Promise.resolve(); }
  protected armStreamPoll(): void {}
  protected disarmStreamPoll(): void {}
  protected armChatterPoll(): void {}
  protected disarmChatterPoll(): void {}
  protected chatChannel(): string { return ""; }

  protected twitchOn(): boolean {
    return isPlatformEnabled(this.settings.load().platforms, "twitch");
  }

  protected youtubeOn(): boolean {
    return isPlatformEnabled(this.settings.load().platforms, "youtube");
  }

  protected onAlertStreamEvent(event: import("../shared/stream-event").StreamEvent): void {
    this.host.chat?.eventAlerts.offer(event);
  }

  protected actionsAreOn(): boolean {
    return actionsAreEnabled(path.dirname(this.settings.file), this.host.files);
  }

  protected youtubeRemaining(): number {
    try {
      return sharedQuotaMeter().remaining();
    } catch {
      return 0;
    }
  }

  protected kickOn(): boolean {
    return isPlatformEnabled(this.settings.load().platforms, "kick");
  }

  protected rumbleOn(): boolean {
    return isPlatformEnabled(this.settings.load().platforms, "rumble");
  }
}
