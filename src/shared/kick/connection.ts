import type { KickClientFile, KickTokens } from "./account.ts";
import { KICK_ACTION_EVENT_SUBSCRIPTIONS, KickApi, scopesFromToken, type KickIdentity } from "./api.ts";
import { kickTitleBlock } from "./channel.ts";
import type { CategoryHit } from "../types.ts";
import { waitForKickCallback } from "./callback.ts";
import { KICK_CHAT_MAX, kickTimeoutMinutes, mapKickChatEvent, mapKickFollowEvent, mapKickGiftEvent, mapKickLiveEvent, mapKickModerationEvent, mapKickSubscriptionEvent, type KickChatLine, type KickLiveLine, type KickModerationLine, type KickNoticeLine } from "./events.ts";
import { createKickAuthRequest, exchangeKickCode, refreshKickAccessToken, type KickAuthRequest } from "./oauth.ts";
import { openRelaySocket } from "./relay-client.ts";
import type { RelayEvent } from "./protocol.ts";

export interface KickConnectionDeps {
  fetchImpl?: typeof fetch;
  client: () => KickClientFile;
  tokens: () => KickTokens | null;
  saveTokens: (tokens: KickTokens) => void | Promise<void>;
  clearTokens: () => void;
  relayUrl: () => string;
  relaySecret: () => string;
  log?: (level: "info" | "error", message: string) => void;
  onChat?: (line: KickChatLine) => void;
  onModeration?: (line: KickModerationLine) => void;
  onLive?: (line: KickLiveLine) => void;
  /** The 60-second channel read failed. The next poll tries again. */
  onIdentityFailed?: () => void;
  /** Follows, subscriptions, and gifted subs. Ignored while this returns false. */
  onNotice?: (line: KickNoticeLine) => void;
  /** True only while actions are on. The base chat, live, and ban subscriptions do not use this. */
  actionEvents?: () => boolean;
  onStatus?: (state: "idle" | "connecting" | "connected" | "reconnecting" | "error", detail: string) => void;
  onChange?: () => void;
  /** Called with the authorize URL. The caller opens the browser. The URL is not logged. */
  onLoginUrl?: (url: string) => void;
}

/**
 * One signed-in Kick account: OAuth, the public API, and the relay socket.
 * Closing the socket does not delete the login.
 */
export class KickConnection {
  private prompt: KickAuthRequest | null = null;
  private abort: AbortController | null = null;
  private socket: { close: () => void } | null = null;
  private generation = 0;
  private stopped = true;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private detail = "Kick is off.";
  private state: "idle" | "connecting" | "connected" | "reconnecting" | "error" = "idle";
  private identity: { userId: string; login: string; slug: string; title: string; category: string; categoryId: string; live: boolean; viewers: number | null; startedAt: string } | null = null;
  private subscribed = false;
  private actionEventsOn = false;
  /** The one in-flight token refresh. Concurrent callers share it, like the desktop Twitch OAuth. */
  private refreshing: Promise<string> | null = null;
  /** Consecutive failed connects. Drives the reconnect backoff; a ready relay resets it. */
  private attempt = 0;

  constructor(private readonly deps: KickConnectionDeps) {}

  snapshot(): { detail: string; state: KickConnection["state"]; account: string | null; userId: string | null; live: boolean; liveKnown: boolean; viewers: number | null; title: string; category: string; categoryId: string; startedAt: string } {
    const tokens = this.deps.tokens();
    return {
      detail: this.detail,
      state: this.state,
      account: tokens ? tokens.login || tokens.slug || null : null,
      userId: tokens?.userId || this.identity?.userId || null,
      live: this.identity?.live === true,
      /** False until the channel identity has been read. That read is the live check. */
      liveKnown: this.identity !== null,
      viewers: this.identity?.viewers ?? null,
      title: this.identity?.title ?? "",
      category: this.identity?.category ?? "",
      categoryId: this.identity?.categoryId ?? "",
      startedAt: this.identity?.startedAt ?? "",
    };
  }

  loginPrompt(): { url: string; expiresAt: number } | null {
    return this.prompt ? { url: this.prompt.url, expiresAt: this.prompt.expiresAt } : null;
  }

  /** True while beginLogin is waiting. The abort controller is set for exactly that window. */
  loginWaiting(): boolean {
    return this.abort !== null;
  }

  broadcasterUserId(): string {
    return this.identity?.userId || this.deps.tokens()?.userId || "";
  }

  scopes(): string[] {
    return this.deps.tokens()?.scopes ?? [];
  }

  /** Start the relay, or say why it cannot start. Does not delete a saved login. */
  async open(): Promise<void> {
    this.stopped = false;
    const generation = ++this.generation;
    this.clearRetry();
    await this.connect(generation);
  }

  async close(): Promise<void> {
    this.stopped = true;
    this.generation += 1;
    this.cancelLogin();
    this.clearRetry();
    this.clearPoll();
    this.socket?.close();
    this.socket = null;
    this.subscribed = false;
    this.setStatus("idle", "Kick is off.");
  }

  cancelLogin(): void {
    this.abort?.abort();
    this.abort = null;
    this.prompt = null;
  }

  logout(): void {
    this.cancelLogin();
    this.deps.clearTokens();
    this.identity = null;
    this.subscribed = false;
    this.stopped = true;
    this.generation += 1;
    this.clearRetry();
    this.clearPoll();
    this.socket?.close();
    this.socket = null;
    this.setStatus("idle", "Log in with Kick.");
    this.deps.onChange?.();
  }

  async beginLogin(): Promise<void> {
    if (this.abort) throw new Error("Kick login is already waiting.");
    const client = this.deps.client();
    const request = createKickAuthRequest(client);
    this.prompt = request;
    const controller = new AbortController();
    this.abort = controller;
    let savedTokens = false;
    try {
      const callback = await waitForKickCallback({
        signal: controller.signal,
        expectedState: request.state,
        onListening: () => {
          this.deps.onLoginUrl?.(request.url);
          this.deps.onChange?.();
        },
      });
      if (controller.signal.aborted) return;
      if (callback.state !== request.state || !callback.code) throw new Error("That Kick login did not match. Start again.");
      const exchanged = await exchangeKickCode(client, request, callback.code, this.fetchImpl());
      if (controller.signal.aborted) return;
      if (!exchanged.refreshToken) throw new Error("Kick did not return a refresh token. Approve the prompt again.");
      const tokens: KickTokens = {
        clientId: client.clientId.trim(),
        accessToken: exchanged.accessToken,
        refreshToken: exchanged.refreshToken,
        expiresAt: Date.now() + exchanged.expiresIn * 1000,
        scopes: scopesFromToken(exchanged),
        userId: "",
        login: "",
        slug: "",
      };
      await this.deps.saveTokens(tokens);
      savedTokens = true;
      if (controller.signal.aborted) {
        this.deps.clearTokens();
        return;
      }
      const api = new KickApi({ token: async () => tokens.accessToken, fetchImpl: this.fetchImpl() });
      const who = await api.identity();
      if (controller.signal.aborted) {
        this.deps.clearTokens();
        return;
      }
      await this.deps.saveTokens({ ...tokens, userId: who.userId, login: who.name || who.slug, slug: who.slug });
      if (controller.signal.aborted) {
        this.deps.clearTokens();
        return;
      }
      this.remember(who);
      this.prompt = null;
      this.deps.log?.("info", "kick login succeeded");
      this.deps.onChange?.();
      this.stopped = false;
      await this.open();
    } catch (err) {
      if (controller.signal.aborted) {
        // A failure that lands after a cancel still leaves no login behind.
        if (savedTokens) this.deps.clearTokens();
        return;
      }
      this.prompt = null;
      const message = err instanceof Error ? err.message : "Kick login failed.";
      this.deps.log?.("error", "kick login failed");
      this.setStatus("error", message);
      this.deps.onChange?.();
      throw err instanceof Error ? err : new Error(message);
    } finally {
      if (this.abort === controller) this.abort = null;
    }
  }

  async send(text: string): Promise<void> {
    const message = text.replace(/\r/g, "").trim();
    if (!message) throw new Error("Message is empty.");
    if ([...message].length > KICK_CHAT_MAX) throw new Error(`Kick messages stop at ${KICK_CHAT_MAX} characters.`);
    const api = await this.api();
    await api.sendMessage(this.broadcasterUserId(), message);
  }

  async deleteMessage(messageId: string): Promise<void> {
    await (await this.api()).deleteMessage(messageId);
  }

  async timeoutUser(userId: string, seconds: number, reason = ""): Promise<void> {
    await (await this.api()).moderate(this.broadcasterUserId(), userId, kickTimeoutMinutes(seconds), reason);
  }

  async banUser(userId: string, reason = ""): Promise<void> {
    await (await this.api()).moderate(this.broadcasterUserId(), userId, null, reason);
  }

  async unbanUser(userId: string): Promise<void> {
    await (await this.api()).unmoderate(this.broadcasterUserId(), userId);
  }

  async lookupUser(login: string): Promise<string | null> {
    return (await this.api()).lookupSlug(login);
  }

  /**
   * Read the signed-in channel. This is a public API call and does not open the relay.
   */
  async readChannel(): Promise<KickIdentity> {
    const who = await (await this.api()).identity();
    this.remember(who);
    return who;
  }

  /** Category search for the stream form. Does not require channel:write or a relay. */
  searchCategories(query: string): Promise<CategoryHit[]> {
    if (!this.deps.tokens()) throw new Error("Log in with Kick.");
    return this.api().then((api) => api.searchCategories(query));
  }

  /**
   * PATCH the title and category. A missing channel:write scope fails before any request.
   * The relay is not used.
   */
  async updateStream(title: string, categoryId = ""): Promise<void> {
    const block = kickTitleBlock({ loggedIn: Boolean(this.deps.tokens()), scopes: this.scopes() });
    if (block) throw new Error(block);
    const api = await this.api();
    await api.updateChannel({ title, categoryId });
    try {
      this.remember(await api.identity());
    } catch {
      // The title was saved. A later read fills the form.
    }
  }

  private async connect(generation: number): Promise<void> {
    if (this.stopped || generation !== this.generation) return;
    const tokens = this.deps.tokens();
    if (!tokens) {
      this.setStatus("idle", "Log in with Kick.");
      return;
    }
    const relayUrl = this.deps.relayUrl().trim();
    const relaySecret = this.deps.relaySecret();
    if (!relayUrl || relaySecret.length < 16) {
      this.setStatus("idle", "No relay configured");
      return;
    }
    this.setStatus(this.socket ? "reconnecting" : "connecting", "Connecting to the relay…");
    try {
      const api = await this.api();
      if (!this.identity) {
        const who = await api.identity();
        this.remember(who);
        this.deps.onLive?.({ live: who.live, title: who.title, broadcasterId: who.userId, channelSlug: who.slug });
      }
      if (!this.subscribed) {
        this.actionEventsOn = this.wantsActionEvents();
        const problem = await api.ensureSubscriptions(this.actionEventsOn ? KICK_ACTION_EVENT_SUBSCRIPTIONS : []);
        // Only a caller that opts into action events may remove them. The bot shares this connection and must leave the desk's webhooks alone.
        if (!this.actionEventsOn && this.deps.actionEvents) await api.releaseActionSubscriptions().catch(() => undefined);
        this.subscribed = true;
        if (problem) this.deps.log?.("error", "kick subscription was refused");
      }
    } catch (err) {
      if (this.stopped || generation !== this.generation) return;
      const message = err instanceof Error ? err.message : "Kick did not answer.";
      this.setStatus("error", message);
      this.schedule(generation);
      return;
    }
    if (this.stopped || generation !== this.generation) return;
    this.socket?.close();
    this.socket = openRelaySocket({
      url: relayUrl,
      secret: relaySecret,
      onReady: () => {
        if (generation !== this.generation) return;
        this.attempt = 0;
        this.setStatus("connected", "Relay connected");
        this.armPoll(generation);
      },
      onEvent: (event) => this.take(event),
      onClose: () => {
        if (this.stopped || generation !== this.generation) return;
        this.socket = null;
        this.setStatus("reconnecting", "Reconnecting to the relay…");
        this.schedule(generation);
      },
    });
  }

  private take(event: RelayEvent): void {
    if (event.source !== "kick") return;
    if (event.eventType === "chat.message.sent") {
      const line = mapKickChatEvent(event.body);
      if (line) this.deps.onChat?.(line);
      return;
    }
    if (event.eventType === "moderation.banned") {
      const line = mapKickModerationEvent(event.body);
      if (line) this.deps.onModeration?.(line);
      return;
    }
    if (event.eventType === "channel.followed") {
      this.forwardNotice(mapKickFollowEvent(event.body, event.id));
      return;
    }
    if (event.eventType === "channel.subscription.new" || event.eventType === "channel.subscription.renewal") {
      const kind = event.eventType === "channel.subscription.renewal" ? "resub" : "sub";
      this.forwardNotice(mapKickSubscriptionEvent(event.body, event.id, kind));
      return;
    }
    if (event.eventType === "channel.subscription.gifts") {
      this.forwardNotice(mapKickGiftEvent(event.body, event.id));
      return;
    }
    if (event.eventType === "livestream.status.updated") {
      const line = mapKickLiveEvent(event.body);
      if (!line) return;
      if (this.identity) this.identity = { ...this.identity, live: line.live, title: line.title || this.identity.title };
      this.deps.onLive?.(line);
    }
  }

  /** Subscribe or drop follow and subscription webhooks after the actions switch changes. */
  syncActionEvents(): void {
    const next = this.wantsActionEvents();
    if (next === this.actionEventsOn && this.subscribed) return;
    this.actionEventsOn = next;
    if (this.stopped || !this.subscribed) return;
    void this.pushActionSubscriptions();
  }

  private wantsActionEvents(): boolean {
    return this.deps.actionEvents?.() === true;
  }

  private forwardNotice(line: KickNoticeLine | null): void {
    if (!line || !this.wantsActionEvents()) return;
    this.deps.onNotice?.(line);
  }

  private async pushActionSubscriptions(): Promise<void> {
    try {
      const api = await this.api();
      if (!this.actionEventsOn) {
        await api.releaseActionSubscriptions();
        return;
      }
      const problem = await api.ensureSubscriptions(KICK_ACTION_EVENT_SUBSCRIPTIONS);
      if (problem) this.deps.log?.("error", "kick subscription was refused");
    } catch {
      this.deps.log?.("error", "kick subscription failed");
    }
  }

  private async api(): Promise<KickApi> {
    const access = await this.accessToken();
    return new KickApi({ token: async () => access, fetchImpl: this.fetchImpl() });
  }

  private async accessToken(): Promise<string> {
    const tokens = this.deps.tokens();
    if (!tokens) throw new Error("Log in with Kick.");
    if (tokens.expiresAt - Date.now() > 60_000) return tokens.accessToken;
    // Kick rotates the refresh token, so parallel refreshes race: one wins
    // and the others fail or save a stale set. Share one in-flight refresh.
    if (!this.refreshing) {
      this.refreshing = this.refresh(tokens).finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async refresh(tokens: KickTokens): Promise<string> {
    const client = this.deps.client();
    const next = await refreshKickAccessToken(client, tokens.refreshToken, this.fetchImpl());
    const saved: KickTokens = {
      ...tokens,
      clientId: client.clientId.trim() || tokens.clientId,
      accessToken: next.accessToken,
      refreshToken: next.refreshToken,
      expiresAt: Date.now() + next.expiresIn * 1000,
      scopes: scopesFromToken(next).length > 0 ? scopesFromToken(next) : tokens.scopes,
    };
    await this.deps.saveTokens(saved);
    return saved.accessToken;
  }

  private schedule(generation: number): void {
    this.clearRetry();
    // Capped exponential backoff, the Twitch IRC client's shape: a relay
    // or API that stays down is retried at 1s, 2s, 4s … up to 30s, not
    // hammered every 3 seconds for a whole stream.
    const wait = Math.min(30_000, 1000 * 2 ** Math.min(this.attempt, 5));
    this.attempt += 1;
    this.retry = setTimeout(() => {
      if (!this.stopped && generation === this.generation) void this.connect(generation);
    }, wait);
    this.retry.unref?.();
  }

  private armPoll(generation: number): void {
    this.clearPoll();
    this.poll = setInterval(() => {
      if (this.stopped || generation !== this.generation) return;
      void this.refreshIdentity(generation);
    }, 60_000);
    this.poll.unref?.();
  }

  private async refreshIdentity(generation: number): Promise<void> {
    try {
      const who = await (await this.api()).identity();
      // A close or logout during the read makes this result stale: the
      // channel it describes is no longer the connected one.
      if (this.stopped || generation !== this.generation) return;
      this.remember(who);
      this.deps.onLive?.({ live: who.live, title: who.title, broadcasterId: who.userId, channelSlug: who.slug });
    } catch {
      if (this.stopped || generation !== this.generation) return;
      this.deps.onIdentityFailed?.();
    }
  }

  private clearRetry(): void {
    if (!this.retry) return;
    clearTimeout(this.retry);
    this.retry = null;
  }

  private clearPoll(): void {
    if (!this.poll) return;
    clearInterval(this.poll);
    this.poll = null;
  }

  private setStatus(state: KickConnection["state"], detail: string): void {
    this.state = state;
    this.detail = detail;
    this.deps.onStatus?.(state, detail);
  }

  private remember(who: KickIdentity): void {
    this.identity = {
      userId: who.userId,
      login: who.name || who.slug,
      slug: who.slug,
      title: who.title,
      category: who.category,
      categoryId: who.categoryId,
      live: who.live,
      viewers: who.viewers,
      startedAt: who.startedAt,
    };
  }

  private fetchImpl(): typeof fetch {
    return this.deps.fetchImpl ?? fetch;
  }
}
