import { brand, readBrandEnv } from "../../../src/shared/brand.ts";
import type { BotEventFrame, BotEventSnapshot, BotStreamState } from "../../../src/shared/bot-events.ts";
import type { BotPlatform } from "../../../src/shared/platform/bot-platform.ts";
import { normalizeEnabledIds } from "../../../src/shared/platform/selection.ts";
import { PlatformRegistry } from "../../../src/shared/platform/registry.ts";
import { refreshYoutubeAccessToken, youtubeRefreshClient, YOUTUBE_AUTH_IDENTITY, type YoutubeOAuthClient } from "../../../src/shared/platform/youtube-oauth.ts";
import type { NormalizedChatMessage, PlatformLiveStatus } from "../../../src/shared/platform/types.ts";
import { detectLive } from "../../../src/shared/youtube/page-reader.ts";
import { DomainError, safeError } from "./errors.ts";
import type { SentLine } from "./chat-hook.ts";
import { emptyMemory, type BotFile, type ModLogEntry } from "./model.ts";
import type { GiftHold } from "./thanks.ts";
import { KickChatPlatform } from "./platform/kick-adapter.ts";
import { TwitchChatPlatform } from "./platform/twitch-adapter.ts";
import { YoutubeChatPlatform } from "./platform/youtube-adapter.ts";
import { BotStore, type BotTokens, type YoutubeBotTokens } from "./store.ts";
import { HelixBot } from "./twitch.ts";
import { BotChangeLog, VIA_DESK, type BotChange, type BotChangeVia } from "./change-log.ts";
import { ModLog } from "./mod-log.ts";
import type { ChannelTokenBridge } from "./service.ts";
import { counterAdjustment } from "./engine.ts";
import { BotEventFeed } from "./bot-events.ts";

/** A counter increment reserved on the durable lane (#815). */
export interface CounterReservation {
  id: string;
  previous: number;
  landed: number;
}

/** The saved slot a YouTube session was read from. A refresh writes back only there. */
type YoutubeSessionSource = "channel" | "bot";

export class BotState {
  protected file: BotFile;
  /** Last config that reached disk. A failed save rolls memory back to this when nothing newer replaced it. */
  private durableFile!: BotFile;
  protected tokens: BotTokens | null;
  protected youtubeTokens: YoutubeBotTokens | null;
  protected secrets: { apiKey: string; sessionSecret: string; seJwt: string };
  protected memory = emptyMemory();
  /** The moderation log, kept in bot-log.json across restarts. */
  protected readonly log: ModLog;
  /** Every config edit, whoever made it and however it arrived. Kept in bot-changes.json. */
  protected readonly changes: BotChangeLog;
  protected statusOverride: string | null = null;
  protected youtubeNote = "";
  protected stopped = false;
  protected recentChatters = new Map<string, { name: string; at: number }>();
  protected seenHookIds = new Set<string>();
  protected outgoing: SentLine[] = [];
  protected giftHold: GiftHold | null = null;
  protected giftTimer: ReturnType<typeof setTimeout> | null = null;
  protected bridge: ChannelTokenBridge | null = null;
  protected readonly registry = new PlatformRegistry<BotPlatform>();
  /** The overlay live-data feed (Wave D). Chat handling writes to it, never waits on it. */
  protected readonly events = new BotEventFeed();
  /** Null until the desk, or a saved file, names the platforms that should connect. */
  protected enabledPlatforms: readonly string[] | null = null;

  constructor(
    protected readonly store: BotStore,
    protected readonly deps: {
      clientId: () => string;
      fetchImpl?: typeof fetch;
      log: (level: "info" | "error", message: string, extra?: Record<string, string>) => void;
      onAccountsChanged?: () => void;
      /** The desk is showing this bot. Called after a visible snapshot change, on a microtask. */
      onSnapshot?: () => void;
      /** Embedded desk already reads YouTube. Headless mode reads for itself. */
      youtubeReader?: "external" | "own";
    },
  ) {
    this.file = store.loadConfig();
    this.durableFile = this.file;
    this.tokens = store.loadTokens();
    this.youtubeTokens = store.loadYoutubeTokens();
    this.secrets = store.loadSecrets();
    this.log = new ModLog(store, (err) => this.deps.log("error", "could not save the bot moderation log", { message: safeError(err) }));
    this.changes = new BotChangeLog(store, (err) => this.deps.log("error", "could not save the bot change record", { message: safeError(err) }));
    const fetchImpl = deps.fetchImpl ?? fetch;
    const helix = new HelixBot(() => this.deps.clientId(), () => this.accessToken(), fetchImpl);
    const twitch = new TwitchChatPlatform({
      helix,
      clientId: () => this.deps.clientId(),
      accessToken: () => this.accessToken(),
      broadcasterId: () => this.file.broadcasterId,
      botUserId: () => this.activeTwitch()?.userId ?? "",
      botLogin: () => this.activeTwitch()?.login ?? "",
      fetchImpl,
      log: (level, message, extra) => this.deps.log(level, message, extra),
      onBroadcasterId: (id) => {
        if (this.file.broadcasterId || !id) return;
        void this.rememberConfig({ ...this.file, broadcasterId: id }).catch((err: unknown) => {
          this.deps.log("error", "could not save the channel id", { message: err instanceof Error ? err.message : "Could not save." });
        });
      },
      session: () => this.activeTwitch(),
      botAccount: () => this.tokens,
      accountMode: () => this.file.accounts.twitch,
      channelLogin: () => this.file.channelLogin,
      statusOverride: () => this.statusOverride,
      setStatus: (status) => {
        if (this.statusOverride === status) return;
        this.statusOverride = status;
        this.noteSnapshot();
      },
      changed: () => this.noteSnapshot(),
      saveBotTokens: (tokens) => {
        this.tokens = tokens;
        this.noteSnapshot();
        return this.store.saveTokens(tokens);
      },
      clearBotTokens: () => {
        this.tokens = null;
        this.store.clearTokens();
        this.noteSnapshot();
      },
      validate: (accessToken) => this.validate(accessToken),
      shoutout: () => this.file.shoutout,
      pushLog: (entry) => this.pushLog(entry),
      productName: () => brand.displayName,
      serviceStopped: () => this.stopped,
    });
    const youtube = new YoutubeChatPlatform({
      accessToken: () => this.youtubeAccessToken(),
      channelId: () => this.file.youtubeChannelId,
      hasToken: () => this.youtubeSession() !== null,
      fetchImpl,
      discoverVideo: async (channelId, signal) => {
        const live = await detectLive(channelId, fetchImpl, signal);
        return live ? { videoId: live.videoId, title: live.title } : null;
      },
      log: (level, message, extra) => this.deps.log(level, message, extra),
      ownReader: this.deps.youtubeReader !== "external",
      optIn: () => this.file.youtubeApiPoll,
      session: () => this.youtubeSession(),
      separateAccount: () => this.youtubeTokens,
      accountMode: () => this.file.accounts.youtube,
      note: () => this.youtubeNote,
      setNote: (note) => this.noteYoutube(note),
      google: () => this.google(),
      redirect: () => this.youtubeRedirect(),
      saveTokens: (tokens) => {
        this.youtubeTokens = tokens;
        this.noteSnapshot();
        return this.store.saveYoutubeTokens(tokens);
      },
      clearTokens: () => {
        this.youtubeTokens = null;
        this.store.clearYoutubeTokens();
        this.noteSnapshot();
      },
      onChanged: () => this.deps.onAccountsChanged?.(),
      onSnapshot: () => this.noteSnapshot(),
    });
    const kick = new KickChatPlatform({
      store,
      fetchImpl,
      log: (level, message) => this.deps.log(level, message),
      onSnapshot: () => this.noteSnapshot(),
    });
    this.registry.register(twitch);
    this.registry.register(youtube);
    this.registry.register(kick);
    this.enabledPlatforms = store.loadEnabledPlatforms();
    for (const platform of this.registry.list()) {
      platform.onMessage((message) => {
        void this.onPlatformMessage(message);
      });
    }
  }

  /**
   * A missing selection connects Twitch and YouTube, which is what an older bot did.
   * Kick stays off until a saved list names it, so an upgrade does not turn it on.
   */
  protected platformAllowed(id: string): boolean {
    if (id === "kick") return this.enabledPlatforms !== null && this.enabledPlatforms.includes(id);
    return this.enabledPlatforms === null || this.enabledPlatforms.includes(id);
  }

  /** The first frame an SSE consumer receives. */
  eventSnapshot(): BotEventSnapshot {
    return this.events.snapshot();
  }

  /** Frames for one `/api/events` connection. The HTTP layer owns buffering and cleanup. */
  subscribeEvents(listener: (frame: BotEventFrame) => void): () => void {
    return this.events.subscribe(listener);
  }

  /**
   * The current stream state as far as the bot knows it. One combined reading:
   * the first allowed platform that is live, else the first with a known flag,
   * else the first configured one. Fields the bot has not observed are absent.
   * Viewer counts are absent because the bot does not read them.
   */
  protected streamState(): BotStreamState | null {
    const candidates: { id: BotStreamState["platform"]; platform: BotPlatform; status: PlatformLiveStatus }[] = [];
    for (const id of ["twitch", "youtube", "kick"] as const) {
      if (!this.platformAllowed(id)) continue;
      const platform = this.registry.get(id);
      if (!platform) continue;
      candidates.push({ id, platform, status: platform.liveStatus() });
    }
    if (candidates.length === 0) return null;
    const chosen =
      candidates.find((candidate) => candidate.status.liveKnown !== false && candidate.status.live) ??
      candidates.find((candidate) => candidate.status.liveKnown !== false) ??
      candidates[0]!;
    const facts = chosen.platform.currentFacts();
    const title = chosen.status.title?.trim() || facts.title.trim();
    const category = facts.game.trim();
    const state: BotStreamState = { platform: chosen.id };
    if (chosen.status.liveKnown !== false) state.live = chosen.status.live;
    if (title) state.title = title;
    if (category) state.category = category;
    // Platform alone is not a known fact; an entirely unknown stream stays absent.
    if (state.live === undefined && !state.title && !state.category) return null;
    return state;
  }

  /** Re-read the stream state and emit a frame only when it changed. */
  protected noteStreamState(): void {
    this.events.noteStream(this.streamState());
  }

  /** Remember the desk's choice before the first connect, without opening sockets yet. */
  rememberEnabledPlatforms(ids: readonly string[]): Promise<void> {
    const enabled = normalizeEnabledIds(ids);
    if (enabled.length === 0) throw new DomainError("Choose at least one platform.");
    this.enabledPlatforms = enabled;
    return this.store.saveEnabledPlatforms(enabled);
  }

  /**
   * Connect the chosen platforms and disconnect the rest.
   * Disconnect stops sockets and polls. It does not delete tokens.
   *
   * The desk calls this without a `via`: it is the layer the call came
   * through, so that is what a platform toggle records unless the HTTP API
   * or the portal, which pass theirs, made the change.
   */
  async setEnabledPlatforms(ids: readonly string[], via: BotChangeVia = VIA_DESK): Promise<void> {
    const enabled = normalizeEnabledIds(ids);
    if (enabled.length === 0) throw new DomainError("Choose at least one platform.");
    const previous = this.enabledPlatforms;
    const same =
      previous !== null && previous.length === enabled.length && previous.every((id, index) => id === enabled[index]);
    this.enabledPlatforms = enabled;
    // Before is null when no list was saved yet and every platform was on.
    const changes: BotChange[] = same
      ? []
      : [{ area: "platforms", op: "update", name: "enabled", before: previous ? [...previous] : null, after: [...enabled], via }];
    await this.recordWhenSaved(this.store.saveEnabledPlatforms(enabled), changes);
    if (same || this.stopped) return;
    for (const platform of this.registry.list()) {
      if (this.platformAllowed(platform.id)) await platform.open();
      else {
        platform.cancelAccountLogin();
        await platform.disconnect();
      }
    }
  }

  protected async accessToken(): Promise<string> {
    const tokens = this.activeTwitch();
    if (!tokens) throw new DomainError("Log in the bot account first.");
    if (tokens.expiresAt - Date.now() > 30 * 60 * 1000) return tokens.accessToken;
    const response = await this.fetchImpl()("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.deps.clientId(), grant_type: "refresh_token", refresh_token: tokens.refreshToken }),
    });
    if (!response.ok) {
      if (this.file.accounts.twitch !== "channel") this.logout();
      throw new DomainError("Bot session expired. Log in again.", 502);
    }
    const json = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!json.access_token || !json.refresh_token) throw new DomainError("Twitch did not refresh the bot session.", 502);
    const next = { ...tokens, accessToken: json.access_token, refreshToken: json.refresh_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
    await this.saveActiveTwitch(next);
    // A refreshed session is a fresh chance to learn the bot's standing.
    if (this.file.accounts.twitch === "bot") void this.registry.get("twitch")?.refreshModerator?.();
    return next.accessToken;
  }


  protected async youtubeAccessToken(): Promise<string> {
    const tokens = this.youtubeSession();
    if (!tokens) throw new DomainError("Connect a YouTube account first.");
    if (tokens.expiresAt - Date.now() > 60_000) return tokens.accessToken;
    // Capture the slot before Google answers. A mode flip during the refresh
    // must not move this save into the other account's token file.
    const source: YoutubeSessionSource = this.file.accounts.youtube === "channel" ? "channel" : "bot";
    const next = await refreshYoutubeAccessToken(this.youtubeRefreshClient(tokens.clientId), tokens.refreshToken, this.fetchImpl());
    const saved: YoutubeBotTokens = {
      ...tokens,
      accessToken: next.accessToken,
      refreshToken: next.refreshToken,
      expiresAt: Date.now() + next.expiresIn * 1000,
    };
    await this.saveYoutubeSession(source, saved);
    return saved.accessToken;
  }


  protected async validate(accessToken: string): Promise<{ login: string; userId: string; scopes: string[] }> {
    const response = await this.fetchImpl()("https://id.twitch.tv/oauth2/validate", { headers: { Authorization: `OAuth ${accessToken}` } });
    if (!response.ok) throw new DomainError("Twitch did not accept the bot token.", 502);
    const json = (await response.json()) as { login?: string; user_id?: string; scopes?: string[] };
    if (!json.login || !json.user_id) throw new DomainError("Twitch did not identify the bot account.", 502);
    return { login: json.login, userId: json.user_id, scopes: json.scopes ?? [] };
  }


  /**
   * Reserve a counter adjustment on the config store's serial read-modify-write
   * lane (#815). The value is computed from the config as it is on disk when
   * the lane reaches this step, so two concurrent invocations land two
   * consecutive values rather than both landing the same decide-time snapshot.
   * A send that fails calls releaseCounter to put the value back.
   */
  protected async reserveCounter(id: string, args: string): Promise<CounterReservation | null> {
    const outcome = await this.store.transformConfig((file) => {
      const command = file.commands.find((item) => item.id === id);
      if (!command) return null;
      const landed = counterAdjustment(args, command.count);
      if (landed === null) return null;
      const reservation = { id, previous: command.count, landed };
      command.count = landed;
      return { next: file, result: reservation };
    });
    if (!outcome) return null;
    const live = this.file.commands.find((item) => item.id === id);
    if (live) live.count = outcome.result.landed;
    const durable = this.durableFile.commands.find((item) => item.id === id);
    if (durable) durable.count = outcome.result.landed;
    this.noteSnapshot();
    return outcome.result;
  }

  /** Put a reservation back after its reply failed to send. Another change to the same counter is left alone. */
  protected async releaseCounter(reservation: CounterReservation): Promise<void> {
    const outcome = await this.store.transformConfig((file) => {
      const command = file.commands.find((item) => item.id === reservation.id);
      if (!command || command.count !== reservation.landed) return null;
      command.count = reservation.previous;
      return { next: file, result: true };
    });
    if (!outcome) return;
    const live = this.file.commands.find((item) => item.id === reservation.id);
    if (live && live.count === reservation.landed) live.count = reservation.previous;
    const durable = this.durableFile.commands.find((item) => item.id === reservation.id);
    if (durable && durable.count === reservation.landed) durable.count = reservation.previous;
    this.noteSnapshot();
  }

  /** Remember a config in memory immediately and write it after any save already
   * queued for the same file. A failed write restores the last durable config
   * when this one is still current.
   *
   * `changes` says what an edit changed (see BotChange). An edit is recorded
   * only once its write has landed, because a write that failed changed
   * nothing. The chat engine's own saves (a timer's schedule, a command's use
   * counter, a quote) pass no change: they are not an edit anyone made.
   */
  protected rememberConfig(file: BotFile, changes: readonly BotChange[] = []): Promise<void> {
    const queued = this.store.queueConfig(file);
    this.file = queued.next;
    this.noteSnapshot();
    const saved = queued.pending.then(
      () => {
        this.durableFile = queued.next;
      },
      (err: unknown) => {
        if (this.file === queued.next) this.file = this.durableFile;
        throw err;
      },
    );
    return this.recordWhenSaved(saved, changes);
  }

  /** Record each change once `saved` has landed. A save that fails records nothing and fails for its own reason, as before. */
  protected recordWhenSaved(saved: Promise<void>, changes: readonly BotChange[]): Promise<void> {
    if (changes.length === 0) return saved;
    return saved.then(() => {
      for (const change of changes) this.recordChange(change);
    });
  }

  /** Add one change to the record. It never throws: the edit has already been made, and recording it is not what the caller sees fail. */
  protected recordChange(change: BotChange): void {
    try {
      this.changes.push({ t: Date.now(), ...change });
    } catch {
      // The record keeps what it holds in memory, and the next change tries to save again.
    }
  }

  protected activeTwitch(): BotTokens | null {
    if (this.file.accounts.twitch === "channel") return this.bridge?.loadTwitch() ?? this.store.loadDeskTwitchTokens();
    return this.tokens;
  }


  protected saveActiveTwitch(tokens: BotTokens): Promise<void> {
    if (this.file.accounts.twitch === "channel") {
      if (this.bridge) return Promise.resolve(this.bridge.saveTwitch(tokens));
      return this.store.saveDeskTwitchTokens(tokens);
    }
    this.tokens = tokens;
    return this.store.saveTokens(tokens);
  }


  protected youtubeSession(): YoutubeBotTokens | null {
    if (this.file.accounts.youtube === "channel") return this.bridge?.loadYoutube() ?? this.store.loadDeskYoutubeTokens();
    return this.youtubeTokens;
  }


  /**
   * A refresh writes only to the slot it read. If that slot now holds a
   * different channel, keep the saved binding and refuse the token.
   */
  protected saveYoutubeSession(source: YoutubeSessionSource, tokens: YoutubeBotTokens): Promise<void> {
    const slot = source === "channel" ? (this.bridge?.loadYoutube() ?? this.store.loadDeskYoutubeTokens()) : this.store.loadYoutubeTokens();
    if (!slot || slot.channelId !== tokens.channelId) {
      this.noteYoutube(YOUTUBE_AUTH_IDENTITY);
      throw new DomainError(YOUTUBE_AUTH_IDENTITY);
    }
    if (source === "channel") {
      if (this.bridge) return Promise.resolve(this.bridge.saveYoutube(tokens));
      return this.store.saveDeskYoutubeTokens(tokens);
    }
    this.youtubeTokens = tokens;
    return this.store.saveYoutubeTokens(tokens);
  }


  /** The note the YouTube card shows for auth problems. */
  protected noteYoutube(note: string): void {
    if (this.youtubeNote === note) return;
    this.youtubeNote = note;
    this.noteSnapshot();
  }


  protected google(): YoutubeOAuthClient {
    const clientId = readBrandEnv("GOOGLE_CLIENT_ID")?.trim() ?? "";
    const clientSecret = readBrandEnv("GOOGLE_CLIENT_SECRET") ?? "";
    if (clientId) return { clientId, clientSecret };
    return this.store.loadGoogleClient();
  }

  /** Refresh uses the client id stored with the token, not a different environment client. */
  protected youtubeRefreshClient(tokenClientId: string): YoutubeOAuthClient {
    const stored = this.store.loadGoogleClient();
    const client = youtubeRefreshClient({
      tokenClientId,
      envClientId: readBrandEnv("GOOGLE_CLIENT_ID")?.trim() ?? "",
      envClientSecret: readBrandEnv("GOOGLE_CLIENT_SECRET") ?? "",
      storedClientId: stored.clientId,
      storedClientSecret: stored.clientSecret,
    });
    if (!client.clientId) throw new DomainError("Add a Google client ID before connecting YouTube.");
    return client;
  }


  protected pushLog(entry: ModLogEntry): void {
    this.log.push(entry);
    this.noteSnapshot();
  }

  private snapshotQueued = false;

  /** One notice per turn, after every sync change in that turn has landed. */
  protected noteSnapshot(): void {
    if (!this.deps.onSnapshot || this.snapshotQueued) return;
    this.snapshotQueued = true;
    queueMicrotask(() => {
      this.snapshotQueued = false;
      this.deps.onSnapshot?.();
    });
  }


  protected fetchImpl(): typeof fetch {
    return this.deps.fetchImpl ?? fetch;
  }

  /** Subclasses replace these. The real instance is a BotService, so the override runs. */
  connect(): Promise<void> {
    return Promise.resolve();
  }

  logout(): void {}

  youtubeRedirect(): string {
    return "";
  }

  protected onPlatformMessage(_message: NormalizedChatMessage): Promise<void> {
    return Promise.resolve();
  }
}
