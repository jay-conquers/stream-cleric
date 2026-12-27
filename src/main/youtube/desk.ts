import { readBrandEnv } from "../../shared/brand";
import { YOUTUBE_CLIENT_MISSING, youtubeSendStatus, type YoutubeSendStatus } from "../../shared/platform/youtube-send";
import { YoutubeDataApi, isChatClosedError, isYoutubeNotLive, isYoutubeScopeError, type ChannelMemberRead, type ChannelSubscriberRead, type YoutubeLiveSnapshot, type YoutubeOwnVideoScan } from "../../shared/platform/youtube-api";
import type { LiveStreamingViewers } from "../../shared/parsers/youtube";
import { redactError } from "../../shared/redact";
import { youtubeBroadcastScopeMissing, youtubeTitleBlock } from "../../shared/platform/youtube-broadcast";
import { YOUTUBE_MEMBERS_SCOPE, youtubeAuthScopes, youtubeMembersAuthScopes, youtubeTokenAcceptable, youtubeUploadAuthScopes } from "../../shared/optional-counts";
import { YOUTUBE_UPLOAD_SCOPE, youtubeScopesCanQuery, youtubeScopesCanUpload } from "../../shared/platform/youtube-scope";
import { YoutubeUploadClient, type YoutubeUploadIdentityGuard } from "../../shared/platform/youtube-upload";
import {
  createYoutubeAuthRequest,
  exchangeYoutubeCode,
  refreshYoutubeAccessToken,
  youtubeAuthMessage,
  youtubeRefreshClient,
  YoutubeAuthError,
  type YoutubeAuthKind,
  type YoutubeAuthRequest,
  type YoutubeOAuthClient,
} from "../../shared/platform/youtube-oauth";
import { createRepeatGate, YOUTUBE_REPEAT_LOG_MS } from "../../shared/repeat-gate";
import { sharedQuotaMeter } from "../../shared/platform/youtube-quota";
import { BotStore, type YoutubeBotTokens } from "../../../packages/bot/src/index.ts";
import { waitForYoutubeCallback } from "../../shared/platform/youtube-callback";
import type { YoutubeDeskState } from "../../shared/youtube/desk-state";
import type { Logger } from "../logger";

export type { YoutubeDeskState };

/** The channel login and the bot login are the same Google account. They must be two accounts. */
export const YOUTUBE_SAME_CHANNEL_WARNING =
  "The channel account and the bot account are the same YouTube channel. Connect the bot with a separate account so chat does not post as you.";

/** Where a refresh read its tokens from. A refresh writes back only to this slot. */
type RefreshSource = "desk" | "bot";

const desks = new Map<string, YoutubeDesk>();

/** The desk already opened for this folder, without creating one. */
export function existingYoutubeDesk(dir: string): YoutubeDesk | null {
  return desks.get(dir) ?? null;
}

export function youtubeDesk(dir: string, deps?: { log?: Logger; fetchImpl?: typeof fetch }): YoutubeDesk {
  const existing = desks.get(dir);
  if (existing) {
    if (deps?.log) existing.setLog(deps.log);
    if (deps?.fetchImpl) existing.setFetch(deps.fetchImpl);
    return existing;
  }
  const created = new YoutubeDesk(dir, deps?.log, deps?.fetchImpl);
  desks.set(dir, created);
  return created;
}

/** Channel-account YouTube session for the chat box, stored like the Twitch tokens. */
export class YoutubeDesk {
  private tokens: YoutubeBotTokens | null;
  private prompt: YoutubeAuthRequest | null = null;
  private purpose: "desk" | "bot" | "members" | "upload" | null = null;
  private abort: AbortController | null = null;
  private failBot: ((err: Error) => void) | null = null;
  private note = "";
  private readonly chats = new Map<string, string>();
  /** Ban ids returned by liveChatBans.insert, keyed by the banned channel. YouTube has no list method. */
  private readonly bans = new Map<string, string>();
  private readonly store: BotStore;
  private log: Logger | null;
  private fetchImpl: typeof fetch;
  private onChange: (() => void) | null = null;
  private authBlock: { kind: YoutubeAuthKind; message: string } | null = null;
  /** Overlapping calls for the same slot share one Google refresh instead of racing each other. */
  private refreshInFlight: { source: RefreshSource; token: Promise<string> } | null = null;
  private readonly repeat = createRepeatGate(YOUTUBE_REPEAT_LOG_MS);

  constructor(
    dir: string,
    log?: Logger,
    fetchImpl?: typeof fetch,
  ) {
    this.store = new BotStore(dir);
    this.tokens = this.store.loadDeskYoutubeTokens();
    this.log = log ?? null;
    this.fetchImpl = fetchImpl ?? fetch;
  }

  setLog(log: Logger): void {
    this.log = log;
  }

  setFetch(fetchImpl: typeof fetch): void {
    this.fetchImpl = fetchImpl;
  }

  setOnChange(listener: (() => void) | null): void {
    this.onChange = listener;
  }

  current(): YoutubeBotTokens | null {
    return this.tokens;
  }

  replace(tokens: YoutubeBotTokens): void {
    this.authBlock = null;
    this.tokens = tokens;
    // In memory first. The file write is intentionally not awaited.
    void this.store.saveDeskYoutubeTokens(tokens);
  }

  /** Why the chat box can or cannot post. Does not throw when the Google client is missing. */
  sendReadiness(): YoutubeSendStatus {
    const fromEnv = readBrandEnv("GOOGLE_CLIENT_ID")?.trim() ?? "";
    const stored = fromEnv ? null : this.store.loadGoogleClient();
    const sender = this.sender();
    return youtubeSendStatus({
      clientId: fromEnv || stored?.clientId || "",
      account: sender ? sender.title || sender.channelId : null,
      scopes: sender?.scopes ?? [],
    });
  }

  scopes(): string[] {
    return this.sender()?.scopes ?? [];
  }

  state(): YoutubeDeskState {
    const sender = this.sender();
    const reconnect = this.authBlock ? { message: this.authBlock.message } : null;
    return {
      connected: sender !== null && reconnect === null,
      account: sender ? sender.title || sender.channelId : null,
      channelId: sender?.channelId || null,
      scopes: sender?.scopes ?? [],
      status: reconnect?.message || this.bindingWarning() || this.note || (sender ? `Signed in as ${sender.title || sender.channelId}.` : "YouTube send is not connected."),
      login: this.prompt ? { verificationUri: this.prompt.url, expiresAt: this.prompt.expiresAt } : null,
      purpose: this.purpose,
      reconnect,
    };
  }

  /** The desk login and the separate bot login must not be the same channel. */
  private bindingWarning(): string {
    const channel = this.tokens?.channelId ?? "";
    const bot = this.store.loadYoutubeTokens()?.channelId ?? "";
    return channel && bot && channel === bot ? YOUTUBE_SAME_CHANNEL_WARNING : "";
  }

  /**
   * Concurrent viewers through the saved YouTube login.
   * Null when nobody is signed in or the request failed, so the page reader can fall back.
   * An ended broadcast is `{ ended: true }`, which clears the count instead of falling back.
   */
  /**
   * Subscriber count through the saved YouTube login.
   * Null when nobody is signed in, so nothing is requested.
   * A 403 comes back as `refused` and the caller does not arm another hourly read.
   */
  async channelSubscribers(): Promise<ChannelSubscriberRead | null> {
    if (!this.sender()) return null;
    try {
      return await this.api().channelSubscriberCount();
    } catch (err) {
      this.noteAuth(err);
      this.noteFailure("youtube subscriber count failed", err);
      return null;
    }
  }

  /**
   * Member count through the saved YouTube login.
   * Null when nobody is signed in, so nothing is requested.
   * The body is not logged. A 403 comes back as `refused`.
   */
  async channelMembers(): Promise<ChannelMemberRead | null> {
    if (!this.sender()) return null;
    return this.api().channelMemberCount();
  }

  /** Google login that adds the members scope. The saved token is replaced only when it keeps every current scope. */
  async allowMembers(): Promise<void> {
    await this.begin("members");
  }

  /**
   * Google login that adds the upload scope (#433). The saved token is
   * replaced only when it keeps every current scope (and force-ssl), the same
   * rule as `allowMembers`. Requested only by the explicit allow-uploads action.
   */
  async allowUploads(): Promise<void> {
    await this.begin("upload");
  }

  /**
   * Whether the DESK (channel account) slot can upload (#433, #865). Publish
   * never falls back to the separate bot slot: that token exists for chat
   * sending, not for uploading to an identity the user never put through the
   * explicit allow-uploads action.
   */
  uploadsCanUpload(): boolean {
    const tokens = this.deskTokens();
    return tokens !== null && youtubeScopesCanUpload(tokens.scopes);
  }

  /** Whether the DESK (channel account) slot is connected (#433, #865). */
  uploadsConnected(): boolean {
    return this.deskTokens() !== null;
  }

  /**
   * Snapshot the identity and upload-scope grant the publish gate checked
   * (#866). Null when the desk slot is not connected.
   */
  uploadsGuard(): YoutubeUploadIdentityGuard | null {
    const tokens = this.deskTokens();
    if (!tokens) return null;
    return { channelId: tokens.channelId, canUpload: youtubeScopesCanUpload(tokens.scopes) };
  }

  /**
   * An upload client bound to the desk slot's token handling. Raw tokens never
   * leave the desk (#433). When a guard is supplied, every token fetch refuses
   * if the desk identity or its upload grant no longer matches the snapshot
   * (#866).
   */
  uploadsClient(guard?: YoutubeUploadIdentityGuard): YoutubeUploadClient {
    return new YoutubeUploadClient({
      token: () => this.publishToken(guard),
      fetchImpl: this.fetchImpl,
      meter: sharedQuotaMeter(),
    });
  }

  /** The channel's own uploads, for VOD identification (#433). Empty when the desk slot is not signed in. */
  async listMyVideos(): Promise<YoutubeOwnVideoScan> {
    if (!this.deskTokens()) return { videos: [], complete: true };
    return this.publishApi().listMyVideos();
  }

  async concurrentViewers(videoId: string): Promise<LiveStreamingViewers | null> {
    if (!videoId.trim() || !this.sender()) return null;
    try {
      return await this.api().concurrentViewers(videoId);
    } catch (err) {
      this.noteAuth(err);
      this.noteFailure("youtube viewer count failed", err);
      return null;
    }
  }

  /**
   * Active broadcasts for the signed-in channel. Null when nobody is signed in
   * or the saved scopes cannot list broadcasts, so the caller does not spend quota.
   * A connected account uses the existing youtube.force-ssl login. Nothing new is requested.
   */
  async listOwnLiveBroadcasts(): Promise<YoutubeLiveSnapshot[] | null> {
    if (!this.sender()) return null;
    if (youtubeBroadcastScopeMissing(this.scopes())) return null;
    try {
      return await this.api().listOwnLiveBroadcasts();
    } catch (err) {
      if (isYoutubeNotLive(err)) throw err;
      this.noteAuth(err);
      throw err;
    }
  }

  /** Fetch the active or upcoming broadcast, then change its title. Not polled. */
  async updateLiveTitle(title: string, preferredVideoId?: string): Promise<void> {
    const block = youtubeTitleBlock({ loggedIn: Boolean(this.sender()), scopes: this.scopes() });
    if (block) throw new Error(block);
    await this.api().updateLiveTitle(title, preferredVideoId);
  }

  /** Google login for the account the chat box sends as. */
  async connectDesk(): Promise<void> {
    await this.begin("desk");
  }

  /**
   * Google login that resolves to tokens for a bot process.
   * The chat-box session is left as it was.
   */
  loginForBot(): Promise<YoutubeBotTokens> {
    return new Promise((resolve, reject) => {
      this.failBot = reject;
      void this.begin("bot", resolve).catch((err: unknown) => {
        this.failBot = null;
        reject(err instanceof Error ? err : new Error("YouTube login failed."));
      });
    });
  }

  cancel(): void {
    this.abort?.abort();
    this.abort = null;
    this.prompt = null;
    this.purpose = null;
    this.failBot?.(new Error("The YouTube login was cancelled."));
    this.failBot = null;
    this.onChange?.();
  }

  logout(): void {
    this.cancel();
    this.authBlock = null;
    this.tokens = null;
    this.store.clearDeskYoutubeTokens();
    this.note = "YouTube account logged out.";
    this.chats.clear();
    this.bans.clear();
    this.onChange?.();
  }

  async deleteLiveMessage(messageId: string): Promise<void> {
    if (!messageId.trim()) throw new Error("Choose a message to delete.");
    await this.api().deleteMessage(messageId);
  }

  /** Temporary ban when seconds is set. Permanent ban when it is null. */
  async banLiveUser(channelId: string, seconds: number | null, videoId: string | undefined): Promise<void> {
    const api = this.api();
    const liveChatId = await this.lookupChat(api, videoId, false);
    if (!liveChatId) throw new Error("YouTube is not live, so this chat cannot be moderated.");
    const banId = await api.banUser(liveChatId, channelId, seconds);
    if (banId) this.bans.set(channelId, banId);
  }

  async unbanLiveUser(channelId: string): Promise<void> {
    const banId = this.bans.get(channelId);
    if (!banId) {
      throw new Error(
        "YouTube can only lift a timeout or ban created in this session. The Data API deletes a ban by the id returned when it was created.",
      );
    }
    await this.api().unban(banId);
    this.bans.delete(channelId);
  }

  async send(text: string, videoId: string | undefined): Promise<void> {
    const message = text.replace(/\s+/g, " ").trim();
    if (!message) throw new Error("Message is empty.");
    if (message.length > 200) throw new Error("YouTube live chat stops at 200 characters.");
    const api = this.api();
    const liveChatId = await this.lookupChat(api, videoId, false);
    if (!liveChatId) throw new Error("YouTube is not live, so this message cannot be sent.");
    try {
      await api.insertMessage(liveChatId, message);
    } catch (err) {
      if (!videoId || !isChatClosedError(err)) throw err;
      this.chats.delete(videoId);
      const fresh = await this.lookupChat(api, videoId, true);
      if (!fresh || fresh === liveChatId) throw err;
      await api.insertMessage(fresh, message);
    }
  }

  /**
   * The page reader's video is the one on screen. Its activeLiveChatId is the
   * chat that can take a message. liveBroadcasts can list a stale upcoming
   * broadcast first; that chat id is not used when this video has an active chat.
   * If this video has no active chat, a broadcast whose lifecycle is live is used.
   */
  private async lookupChat(api: YoutubeDataApi, videoId: string | undefined, ignoreCache: boolean): Promise<string | null> {
    const id = videoId?.trim() || "";
    if (id && !ignoreCache) {
      const cached = this.chats.get(id);
      if (cached) return cached;
    }
    if (id) {
      const chat = await api.liveChatForVideo(id);
      if (chat?.liveChatId) {
        this.chats.set(id, chat.liveChatId);
        return chat.liveChatId;
      }
    }
    const own = await api.listActiveBroadcast(id || undefined);
    if (!own) return null;
    this.chats.set(own.videoId, own.liveChatId);
    if (id) this.chats.set(id, own.liveChatId);
    return own.liveChatId;
  }

  /**
   * The chat/publish-agnostic sender: the desk slot when present, else the bot
   * slot. Chat sending keeps this fallback; every publish-facing surface uses
   * `deskTokens()` instead (#865).
   */
  private sender(): YoutubeBotTokens | null {
    return this.tokens ?? this.store.loadYoutubeTokens();
  }

  /** The desk (channel account) slot only. Publish never uses the bot slot. */
  private deskTokens(): YoutubeBotTokens | null {
    return this.tokens;
  }

  /** A publish token from the desk slot, refusing if the checked identity/grant changed (#866). */
  private async publishToken(guard?: YoutubeUploadIdentityGuard): Promise<string> {
    if (!this.deskTokens()) throw new Error("Connect your YouTube channel account before publishing.");
    const token = await this.freshToken("desk");
    if (guard) this.assertUploadGuard(guard);
    return token;
  }

  private assertUploadGuard(guard: YoutubeUploadIdentityGuard): void {
    const tokens = this.deskTokens();
    const stillGranted = tokens !== null
      && tokens.channelId === guard.channelId
      && youtubeScopesCanUpload(tokens.scopes);
    if (!guard.canUpload || !stillGranted) {
      throw new Error(
        "The YouTube connection changed while this publish was running, so it stopped before using a different channel or a narrower grant. Publish again from the same channel with uploads allowed.",
      );
    }
  }

  private async begin(purpose: "desk" | "bot" | "members" | "upload", onBot?: (tokens: YoutubeBotTokens) => void): Promise<void> {
    if (this.abort) throw new Error("YouTube login is already waiting.");
    this.authBlock = null;
    const client = this.google();
    const saved = this.sender()?.scopes ?? [];
    const deskSaved = this.deskTokens()?.scopes ?? [];
    // A routine desk re-login asks for every optional scope the channel account
    // already has, so it never narrows the grant away (#832). The finish check
    // below still refuses if Google returns less than that.
    const scopes =
      purpose === "members"
        ? youtubeMembersAuthScopes(saved)
        : purpose === "upload"
          ? youtubeUploadAuthScopes(saved)
          : purpose === "desk" && deskSaved.includes(YOUTUBE_UPLOAD_SCOPE)
            ? youtubeUploadAuthScopes(deskSaved)
            : purpose === "desk" && deskSaved.includes(YOUTUBE_MEMBERS_SCOPE)
              ? youtubeMembersAuthScopes(deskSaved)
              : youtubeAuthScopes(false);
    const request = createYoutubeAuthRequest(client, undefined, undefined, scopes);
    this.prompt = request;
    this.purpose = purpose;
    this.note = "Waiting for Google to approve YouTube.";
    const controller = new AbortController();
    this.abort = controller;
    this.onChange?.();
    void this.finish(client, request, controller, purpose, onBot);
  }

  private async finish(
    client: YoutubeOAuthClient,
    request: YoutubeAuthRequest,
    controller: AbortController,
    purpose: "desk" | "bot" | "members" | "upload",
    onBot?: (tokens: YoutubeBotTokens) => void,
  ): Promise<void> {
    try {
      const callback = await waitForYoutubeCallback({ signal: controller.signal, expectedState: request.state });
      if (controller.signal.aborted) return;
      if (callback.state !== request.state || !callback.code) throw new Error("That YouTube login did not match. Start again.");
      const exchanged = await exchangeYoutubeCode(client, request, callback.code, this.fetchImpl);
      const api = new YoutubeDataApi({
        token: async () => exchanged.accessToken,
        fetchImpl: this.fetchImpl,
        meter: sharedQuotaMeter(),
      });
      const identity = await api.myChannel();
      const tokens: YoutubeBotTokens = {
        clientId: client.clientId,
        accessToken: exchanged.accessToken,
        refreshToken: exchanged.refreshToken || "",
        expiresAt: Date.now() + exchanged.expiresIn * 1000,
        scopes: exchanged.scope.split(/\s+/).filter(Boolean),
        channelId: identity.channelId,
        title: identity.title,
      };
      if (!tokens.refreshToken) throw new Error("Google did not return a refresh token. Approve the prompt again.");
      if (purpose === "desk") {
        // A routine channel re-login must never narrow a previously granted
        // scope away (#832). This is the same superset rule members/upload
        // enforce; a narrowing response is refused and the wider stored grant
        // is kept, with the reason surfaced through the desk's status.
        const saved = this.deskTokens()?.scopes ?? [];
        if (!youtubeTokenAcceptable(saved, tokens.scopes)) {
          throw new Error("Google did not keep the permissions this login already had.");
        }
        this.replace(tokens);
      } else if (purpose === "members" || purpose === "upload") {
        const saved = this.sender()?.scopes ?? [];
        if (!youtubeTokenAcceptable(saved, tokens.scopes)) {
          throw new Error("Google did not keep the permissions this login already had.");
        }
        this.replace(tokens);
      }
      onBot?.(tokens);
      this.failBot = null;
      this.prompt = null;
      this.purpose = null;
      this.note = "";
      this.log?.info("youtube desk login succeeded", { channel: identity.channelId });
      this.onChange?.();
    } catch (err) {
      if (controller.signal.aborted) return;
      this.prompt = null;
      this.purpose = null;
      this.note = err instanceof Error ? err.message : "YouTube login failed.";
      this.failBot?.(err instanceof Error ? err : new Error(this.note));
      this.failBot = null;
      this.log?.error("youtube desk login failed", { message: this.note });
      this.onChange?.();
    } finally {
      if (this.abort === controller) this.abort = null;
    }
  }

  private async freshToken(slot: "any" | "desk" = "any"): Promise<string> {
    const tokens = slot === "desk" ? this.deskTokens() : this.sender();
    if (!tokens) throw new Error("Connect a YouTube account under Settings → Accounts & connections, on the YouTube card, before sending.");
    if (!tokens.refreshToken.trim()) {
      this.blockAuth("missing");
      throw new YoutubeAuthError("missing");
    }
    if (!youtubeScopesCanQuery(tokens.scopes)) {
      this.blockAuth("scope");
      throw new YoutubeAuthError("scope");
    }
    if (tokens.expiresAt - Date.now() > 60_000) return tokens.accessToken;
    // Capture the slot before Google answers. This is what keeps a desk refresh
    // from ever landing in the bot token file, and the other way round. The
    // publish path passes `desk`, so it can never refresh the bot slot.
    const source: RefreshSource = slot === "desk" ? "desk" : this.tokens ? "desk" : "bot";
    const inFlight = this.refreshInFlight;
    if (inFlight?.source === source) return inFlight.token;
    if (this.authBlock) throw new YoutubeAuthError(this.authBlock.kind, this.authBlock.message);
    const flight = this.refresh(tokens, source);
    this.refreshInFlight = { source, token: flight };
    try {
      return await flight;
    } finally {
      if (this.refreshInFlight?.token === flight) this.refreshInFlight = null;
    }
  }

  /** One Google refresh shared by every overlapping caller, saved back to the slot it read. */
  private async refresh(tokens: YoutubeBotTokens, source: RefreshSource): Promise<string> {
    try {
      const next = await refreshYoutubeAccessToken(this.refreshClient(tokens), tokens.refreshToken, this.fetchImpl);
      const granted = next.scope.split(/\s+/).filter(Boolean);
      if (granted.length > 0 && !youtubeScopesCanQuery(granted)) {
        this.blockAuth("scope");
        throw new YoutubeAuthError("scope");
      }
      const saved: YoutubeBotTokens = {
        ...tokens,
        accessToken: next.accessToken,
        refreshToken: next.refreshToken || tokens.refreshToken,
        expiresAt: Date.now() + next.expiresIn * 1000,
        scopes: granted.length > 0 ? granted : tokens.scopes,
      };
      this.saveRefreshed(source, saved);
      this.onChange?.();
      return saved.accessToken;
    } catch (err) {
      if (err instanceof YoutubeAuthError) this.blockAuth(err.kind);
      throw err;
    }
  }

  /**
   * A refresh may only write to the slot it read. A slot that now holds a
   * different channel was rebound while Google answered, so keep it and refuse
   * the token instead of overwriting the binding.
   */
  private saveRefreshed(source: RefreshSource, saved: YoutubeBotTokens): void {
    const slot = source === "desk" ? this.tokens : this.store.loadYoutubeTokens();
    if (!slot || slot.channelId !== saved.channelId) throw new YoutubeAuthError("identity");
    this.authBlock = null;
    if (source === "desk") this.replace(saved);
    // Bot token file. Not awaited, so a refresh still returns as soon as Google answers.
    else void this.store.saveYoutubeTokens(saved);
  }

  /** The client id stored on the token, with the secret that belongs to that same id. */
  private refreshClient(tokens: YoutubeBotTokens): YoutubeOAuthClient {
    const stored = this.store.loadGoogleClient();
    const client = youtubeRefreshClient({
      tokenClientId: tokens.clientId,
      envClientId: readBrandEnv("GOOGLE_CLIENT_ID")?.trim() ?? "",
      envClientSecret: readBrandEnv("GOOGLE_CLIENT_SECRET") ?? "",
      storedClientId: stored.clientId,
      storedClientSecret: stored.clientSecret,
    });
    if (!client.clientId) throw new Error(YOUTUBE_CLIENT_MISSING);
    return client;
  }

  private blockAuth(kind: YoutubeAuthKind): void {
    const message = youtubeAuthMessage(kind);
    if (this.authBlock?.kind === kind && this.authBlock.message === message) return;
    this.authBlock = { kind, message };
    this.onChange?.();
  }

  private noteAuth(err: unknown): void {
    if (err instanceof YoutubeAuthError) this.blockAuth(err.kind);
    else if (isYoutubeScopeError(err)) this.blockAuth("scope");
  }

  private noteFailure(event: string, err: unknown): void {
    if (isYoutubeNotLive(err)) return;
    const message = redactError(err);
    if (!this.repeat.allow(`${event}\n${message}`)) return;
    this.log?.error(event, { message });
  }

  private api(): YoutubeDataApi {
    return new YoutubeDataApi({
      token: () => this.freshToken(),
      fetchImpl: this.fetchImpl,
      meter: sharedQuotaMeter(),
    });
  }

  /** A Data API bound to the desk slot only, for publish-side reads (#865). */
  private publishApi(): YoutubeDataApi {
    return new YoutubeDataApi({
      token: () => this.freshToken("desk"),
      fetchImpl: this.fetchImpl,
      meter: sharedQuotaMeter(),
    });
  }

  private google(): YoutubeOAuthClient {
    const clientId = readBrandEnv("GOOGLE_CLIENT_ID")?.trim() ?? "";
    const clientSecret = readBrandEnv("GOOGLE_CLIENT_SECRET") ?? "";
    if (clientId) return { clientId, clientSecret };
    const stored = this.store.loadGoogleClient();
    if (!stored.clientId) throw new Error(YOUTUBE_CLIENT_MISSING);
    return stored;
  }
}
