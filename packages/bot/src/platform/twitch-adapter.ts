import { brand } from "../../../../src/shared/brand.ts";
import type { BotPlatform, HookSubject, LoginPromptView, PlatformAccountCard, PlatformFacts } from "../../../../src/shared/platform/bot-platform.ts";
import { normalizeTwitchChatFields } from "../../../../src/shared/platform/normalize.ts";
import type { NormalizedChatMessage, PlatformCapabilities, PlatformLiveStatus, ChatRole } from "../../../../src/shared/platform/types.ts";
import { safeError } from "../errors.ts";
import { defaultShoutout, type ChatLine, type ShoutoutSettings } from "../model.ts";
import type { BotTokens } from "../store.ts";
import { chatSubscription, HelixBot, parseChatFrame } from "../twitch.ts";
import { TwitchSession } from "./twitch-session.ts";

const CAPABILITIES: PlatformCapabilities = {
  send: true,
  deleteMessage: true,
  timeout: true,
  ban: true,
  unban: true,
};

export class TwitchChatPlatform implements BotPlatform {
  readonly id = "twitch";
  readonly label = "Twitch";
  readonly capabilities = CAPABILITIES;
  private socket: WebSocket | null = null;
  private stopped = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private keepaliveSeconds = 10;
  /** The socket is open but Twitch stopped sending keepalive frames. */
  private socketDead = false;
  private status = "Bot is idle.";
  /** Null until Helix `/streams` has answered. Chat connected does not mean the channel is live. */
  private streamLive: boolean | null = null;
  private readonly listeners = new Set<(message: NormalizedChatMessage) => void>();
  private readonly session: TwitchSession;

  constructor(
    private readonly deps: {
      helix: HelixBot;
      clientId: () => string;
      accessToken: () => Promise<string>;
      broadcasterId: () => string;
      botUserId: () => string;
      botLogin: () => string;
      fetchImpl: typeof fetch;
      log: (level: "info" | "error", message: string, extra?: Record<string, string>) => void;
      onBroadcasterId: (id: string) => void;
      session?: () => BotTokens | null;
      botAccount?: () => BotTokens | null;
      accountMode?: () => "bot" | "channel";
      channelLogin?: () => string;
      statusOverride?: () => string | null;
      setStatus?: (status: string | null) => void;
      saveBotTokens?: (tokens: BotTokens) => void | Promise<void>;
      clearBotTokens?: () => void;
      validate?: (accessToken: string) => Promise<{ login: string; userId: string; scopes: string[] }>;
      shoutout?: () => ShoutoutSettings;
      pushLog?: (entry: { t: number; action: string; user: string; text: string; by: string }) => void;
      productName?: () => string;
      serviceStopped?: () => boolean;
      /** Socket, status text, or the device-code prompt changed. */
      changed?: () => void;
    },
  ) {
    const noop = () => undefined;
    this.session = new TwitchSession({
      helix: deps.helix,
      clientId: deps.clientId,
      fetchImpl: () => deps.fetchImpl,
      session: deps.session ?? (() => null),
      botAccount: deps.botAccount ?? (() => null),
      accountMode: deps.accountMode ?? (() => "bot"),
      broadcasterId: deps.broadcasterId,
      channelLogin: deps.channelLogin ?? (() => ""),
      statusOverride: deps.statusOverride ?? (() => null),
      setStatus: deps.setStatus ?? noop,
      saveBotTokens: deps.saveBotTokens ?? noop,
      clearBotTokens: deps.clearBotTokens ?? noop,
      validate: deps.validate ?? (async () => ({ login: "", userId: "", scopes: [] })),
      shoutout: deps.shoutout ?? (() => defaultShoutout()),
      log: deps.log,
      pushLog: deps.pushLog ?? noop,
      productName: deps.productName ?? (() => brand.displayName),
      stopped: deps.serviceStopped ?? (() => false),
      changed: deps.changed,
      open: () => this.open(),
      disconnect: () => this.disconnect(),
      setStreamLive: (live) => this.setStreamLive(live),
      liveKnown: () => this.liveStatus().liveKnown !== false,
    });
  }

  accountCard(): PlatformAccountCard {
    return this.session.accountCard(this.liveStatus());
  }

  acceptsTimers(): boolean {
    return this.session.acceptsTimers();
  }

  postingIdentity(): { userId: string; login: string } | null {
    return this.session.postingIdentity();
  }

  factsFor(userId: string): Promise<PlatformFacts> {
    return this.session.factsFor(userId);
  }

  currentFacts(): PlatformFacts {
    return this.session.currentFacts();
  }

  builtinLookup(kind: "followage" | "accountage" | "shoutout", login: string, speakerName: string, by?: string): Promise<string> {
    return this.session.builtinLookup(kind, login, speakerName, by);
  }

  speakerFollows(userId: string): Promise<"yes" | "no" | "scope" | "unknown"> {
    return this.session.speakerFollows(userId);
  }

  hookSubject(): HookSubject {
    return this.session.hookSubject();
  }

  echoIds(): HookSubject {
    return this.session.hookSubject();
  }

  async open(): Promise<void> {
    if (!this.deps.session?.() || this.deps.serviceStopped?.()) return;
    // An explicit start is the one place that clears the stopped flag. The
    // reconnect timer calls connect() directly and must not revive a bot
    // the user stopped.
    this.stopped = false;
    this.deps.setStatus?.(null);
    await this.connect();
    await this.refreshModerator();
  }

  async refreshModerator(): Promise<void> {
    await this.session.refreshModerator();
  }

  async reconnect(): Promise<void> {
    await this.open();
  }

  loginPrompt(): LoginPromptView | null {
    return this.session.loginPrompt();
  }

  startAccountLogin(): Promise<void> {
    return this.session.startLogin();
  }

  cancelAccountLogin(): void {
    this.session.cancelLogin();
  }

  logoutAccount(): void {
    this.session.logout();
  }

  ingest(): void {}

  noteReader(): void {}

  setLive(): void {}

  setOptIn(): void {}

  setStreamLive(live: boolean): void {
    this.streamLive = live;
  }

  liveStatus(): PlatformLiveStatus {
    return {
      connected: this.socket !== null && !this.socketDead,
      live: this.streamLive === true,
      liveKnown: this.streamLive !== null,
      detail: this.status,
    };
  }

  async connect(): Promise<void> {
    if (this.stopped) return;
    const url = "wss://eventsub.wss.twitch.tv/ws";
    const socket = new WebSocket(url);
    const previous = this.socket;
    this.socket = socket;
    this.socketDead = false;
    this.clearWatchdog();
    previous?.close();
    this.mark("Connecting to Twitch chat…");
    socket.addEventListener("message", (event) => {
      void this.onFrame(String(event.data)).catch((err: unknown) => {
        this.deps.log("error", "bot chat frame failed", { detail: safeError(err) });
      });
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket || this.stopped) return;
      this.socket = null;
      this.clearWatchdog();
      this.mark("Chat disconnected. Reconnecting…");
      this.scheduleReconnect();
    });
  }

  async disconnect(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.clearWatchdog();
    this.socket?.close();
    this.socket = null;
    this.mark();
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped) return;
      void this.connect();
    }, 3000);
  }

  /**
   * Mirrors the desk's EventSubSocket.arm(): every frame re-arms the
   * watchdog, and a lapse past the negotiated keepalive plus grace means
   * the connection died without closing, so drop it and reconnect.
   */
  private armWatchdog(): void {
    this.clearWatchdog();
    if (this.stopped) return;
    this.watchdogTimer = setTimeout(() => {
      this.watchdogTimer = null;
      if (this.stopped || !this.socket) return;
      this.deps.log("error", "bot chat keepalive missed", {});
      this.socketDead = true;
      const dead = this.socket;
      this.socket = null;
      dead.close();
      this.mark("Chat disconnected. Reconnecting…");
      this.scheduleReconnect();
    }, (this.keepaliveSeconds + 5) * 1000);
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer) clearTimeout(this.watchdogTimer);
    this.watchdogTimer = null;
  }

  async sendMessage(text: string): Promise<void> {
    const message = text.trim().slice(0, 450);
    const broadcaster = this.deps.broadcasterId();
    const sender = this.deps.botUserId();
    if (!message || !broadcaster || !sender) return;
    await this.deps.helix.send(broadcaster, sender, message);
  }

  async deleteMessage(messageId: string): Promise<void> {
    await this.deps.helix.deleteMessage(this.deps.broadcasterId(), this.deps.botUserId(), messageId);
  }

  async timeoutUser(userId: string, seconds: number, reason: string): Promise<void> {
    await this.deps.helix.moderate(this.deps.broadcasterId(), this.deps.botUserId(), userId, seconds, reason);
  }

  async banUser(userId: string, reason: string): Promise<void> {
    await this.deps.helix.moderate(this.deps.broadcasterId(), this.deps.botUserId(), userId, null, reason);
  }

  async unbanUser(userId: string): Promise<void> {
    await this.deps.helix.unban(this.deps.broadcasterId(), this.deps.botUserId(), userId);
  }

  async lookupUser(login: string): Promise<string | null> {
    const user = await this.deps.helix.userByLogin(login);
    return user?.id || null;
  }

  onMessage(listener: (message: NormalizedChatMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async onFrame(raw: string): Promise<void> {
    const frame = parseChatFrame(raw);
    if (frame.kind === "welcome") {
      this.keepaliveSeconds = frame.keepaliveSeconds;
      this.armWatchdog();
      await this.subscribe(frame.sessionId);
      return;
    }
    if (frame.kind === "reconnect") {
      this.socket?.close();
      return;
    }
    if (frame.kind === "keepalive" || frame.kind === "chat") this.armWatchdog();
    if (frame.kind !== "chat") return;
    if (frame.broadcasterId) this.deps.onBroadcasterId(frame.broadcasterId);
    const message = fromLine(frame.line, frame.broadcasterId);
    for (const listener of this.listeners) listener(message);
  }

  private async subscribe(sessionId: string): Promise<void> {
    const botUser = this.deps.botUserId();
    let broadcaster = this.deps.broadcasterId();
    // An unset channel id used to be a dead end: the frame path that learns it
    // (onBroadcasterId) only runs once a subscription delivers chat, and a
    // subscription is what this method is trying to make. One Helix lookup
    // per attempt closes that loop.
    if (!broadcaster && botUser) broadcaster = await this.resolveBroadcasterId();
    if (!broadcaster || !botUser) {
      this.mark("Set the channel, then connect the bot.");
      return;
    }
    let response: Response;
    try {
      const token = await this.deps.accessToken();
      response = await this.deps.fetchImpl("https://api.twitch.tv/helix/eventsub/subscriptions", {
        method: "POST",
        headers: { "Client-Id": this.deps.clientId(), Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(chatSubscription(sessionId, broadcaster, botUser)),
      });
    } catch (err) {
      // Without a subscription this socket will never deliver chat. Close
      // it so the reconnect path retries the subscription instead of
      // sitting open and silent.
      this.deps.log("error", "bot chat subscription failed", { detail: safeError(err) });
      this.socket?.close();
      this.mark("Twitch did not subscribe the bot to chat.");
      return;
    }
    const login = this.deps.botLogin();
    this.mark(response.ok ? `Listening as ${login || "the bot"}.` : "Twitch did not subscribe the bot to chat.");
    if (!response.ok) this.deps.log("error", "bot chat subscription failed", { status: String(response.status) });
  }

  /**
   * One Helix lookup for the channel behind the configured login. A hit is
   * persisted through the same onBroadcasterId the chat frames use, so the
   * bot keeps the id after this socket. A miss or a thrown error leaves the
   * caller with an empty id, which is today's "set the channel" path.
   */
  private async resolveBroadcasterId(): Promise<string> {
    const login = this.deps.channelLogin?.()?.trim() ?? "";
    if (!login) return "";
    try {
      const profile = await this.deps.helix.userByLogin(login);
      if (profile) {
        this.deps.onBroadcasterId(profile.id);
        this.deps.log("info", "bot chat broadcaster id resolved", { login: profile.login || login, id: profile.id });
        return profile.id;
      }
      this.deps.log("error", "bot chat broadcaster lookup failed", { login, detail: "no user for that login" });
    } catch (err) {
      this.deps.log("error", "bot chat broadcaster lookup failed", { login, detail: safeError(err) });
    }
    return "";
  }

  private mark(status?: string): void {
    if (status !== undefined) this.status = status;
    this.deps.changed?.();
  }
}

function fromLine(line: ChatLine, channelId: string): NormalizedChatMessage {
  return normalizeTwitchChatFields({
    messageId: line.messageId,
    channelId,
    text: line.text,
    userId: line.userId,
    login: line.login,
    displayName: line.displayName,
    // A chat frame only ever carries platform roles; the engine's synthetic
    // "regular" role never appears in a parsed frame, so it is dropped here
    // rather than leaking into a platform message.
    roles: line.roles.filter((role): role is ChatRole => role !== "regular"),
    ...(line.replyLogin ? { replyLogin: line.replyLogin } : {}),
  });
}
