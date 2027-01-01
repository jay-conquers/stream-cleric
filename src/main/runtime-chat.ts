import path from "node:path";
import { CHEER_DEDUPE_MS, cheerDedupeKey, noticeEnabled, placeNotice, shouldThankNotice } from "../shared/feed-toggles";
import { warningAlreadyLogged } from "../shared/moderation";
import { indexChannelEmotes } from "../shared/twitch-emotes";
import { describeAlertOverlay, type AlertOverlayStatus } from "../shared/alert-overlay";
import { chatThankMovedToAlerts, thankYouMovedToAlerts } from "../shared/alerts";
import { shouldPlayChatAlert, type AlertIdentity } from "../shared/chat-alert";
import type { MentionRoster } from "../shared/mentions";
import { isPlatformEnabled, type PlatformSelection } from "../shared/platform/selection";
import { PollService } from "./polls";
import { redactError } from "../shared/redact";
import type { StreamEditRequest, StreamEditResult } from "../shared/stream-edit";
import type { CategoryHit, ChatMessage, ModAction, StreamInfo, StreamUpdate } from "../shared/types";
import type { ActionSayPlatform } from "../shared/action-say.ts";
import type { EventSocketFrame } from "../shared/event-frame";
import { MCP_RECENT_CAP } from "../shared/mcp";
import { addGift, amountAllows, audienceAllows, giftLine, parseTtsChatCommand, renderEventLine, shouldSpeakEvent, triggerAllowed, type GiftBatch } from "../shared/tts-builtin";
import type { ShoutoutClipState } from "../shared/shoutout-play";
import { ShoutoutClips } from "./shoutout-clips";
import { readOverlayLayout } from "./overlay-layout";
import { ActionDeskService } from "./action-desk-service";
import { ChatDeskService } from "./chat-desk-service";
import { LiveReadingsService } from "./live-readings-service";
import type { OptionalCountNotices } from "../shared/optional-counts";
import { RuntimeCore } from "./runtime-core";
import { StreamInfoService } from "./stream-info-service";
import { OptionalCountService } from "./optional-count-service";
import { AskDesk } from "./ask-desk";
import { AskBoard } from "./ask-board";
import type { AskImportView, AskScreen } from "../shared/ask-desk";
import type { AskHistoryEntry } from "../shared/ask-ai";

export class RuntimeChat extends RuntimeCore {
  constructor(deps: ConstructorParameters<typeof RuntimeCore>[0]) {
    super(deps);
    this.liveReadings = new LiveReadingsService({
      twitchOn: () => this.twitchOn(),
      youtubeOn: () => this.youtubeOn(),
      auth: () => this.auth.state(),
      chatChannel: () => this.chatChannel(),
      broadcasterId: () => this.twitchBroadcasterId(),
      viewerCount: (channel) => this.helix.getViewerCount(channel),
      followerTotal: (userId) => this.helix.getFollowerTotal(userId),
      listChatters: (broadcasterId, moderatorId) => this.helix.listChatters(broadcasterId, moderatorId),
      channelSubscribers: () => this.youtubeSend.channelSubscribers(),
      stream: () => this.stream,
      setFollowers: (total) => {
        this.twitchFollowers = total;
      },
      status: () => this.status,
      setStatus: (status) => {
        this.status = status;
      },
      emitStatus: (status) => this.emit({ type: "status", status }),
      pushTwitch: (stream, now) => this.pushTwitch(stream, now),
      pushLive: (fact) => this.pushLive(fact),
      log: this.log,
      twitchLive: () => this.stream?.live === true,
      youtubeState: () => this.status.youtube.state,
      kickLive: () => this.kick.snapshot().live === true,
      onLive: () => this.hooks.live?.(),
      onObsHealthStale: () => this.emit({ type: "obs-health", health: null }),
    });
  }

  private readonly optionalCounts = new OptionalCountService({
    counts: () => this.settings.load().optionalCounts,
    twitchOn: () => this.twitchOn(),
    youtubeOn: () => this.youtubeOn(),
    auth: () => this.auth.state(),
    youtubeScopes: () => this.youtubeSend.scopes(),
    subscriberTotal: (userId) => this.helix.getSubscriberTotal(userId),
    channelMembers: () => this.youtubeSend.channelMembers(),
    configDir: () => path.dirname(this.settings.file),
    files: this.host.files,
    pushLive: (fact) => this.pushLive(fact),
    emitNotices: (notices) => this.emit({ type: "optional-counts", notices }),
    log: this.log,
  });
  private eventFrames: EventSocketFrame[] = [];
  protected readonly askBoard = new AskBoard();
  private readonly streamInfo = new StreamInfoService({
    twitchOn: () => this.twitchOn(),
    youtubeOn: () => this.youtubeOn(),
    kickOn: () => this.kickOn(),
    enabledPlatforms: () => this.settings.load().platforms.enabled,
    auth: () => this.auth.state(),
    requireUser: () => this.requireUser(),
    searchTwitch: (query) => this.helix.searchCategories(query),
    searchKick: (query) => this.kick.searchCategories(query),
    updateTwitch: (userId, update) => this.helix.updateStream(userId, update),
    streamInfo: (userId) => this.helix.getStreamInfo(userId),
    followerTotal: (userId) => this.helix.getFollowerTotal(userId),
    stream: () => this.stream,
    setStream: (stream) => {
      this.stream = stream;
    },
    noteFollowers: (total) => {
      this.twitchFollowers = total;
      this.readings().noteFollowerRead();
    },
    emit: (event) => this.emit(event),
    pushTwitch: (stream, now) => this.pushTwitch(stream, now),
    pushLive: (fact) => this.pushLive(fact),
    noteSoundTimers: () => this.noteSoundTimers(),
    log: this.log,
    timer: () => this.streamTimer,
    setTimer: (timer) => {
      this.streamTimer = timer;
    },
    kickSnapshot: () => this.kick.snapshot(),
    kickScopes: () => this.kick.scopes(),
    readKickChannel: () => this.kick.readChannel(),
    updateKick: (title, categoryId) => this.kick.updateStream(title, categoryId),
    youtubeLoggedIn: () => Boolean(this.youtubeSend.current()),
    youtubeScopes: () => this.youtubeSend.scopes(),
    youtubeVideoId: () => this.status.youtube.videoId,
    updateYoutubeTitle: (title, videoId) => this.youtubeSend.updateLiveTitle(title, videoId),
  });
  private readonly chatDesk = new ChatDeskService({
    now: () => Date.now(),
    settings: () => this.settings.load(),
    auth: () => this.auth.state(),
    youtubeStatus: () => this.status.youtube,
    platforms: () => this.platforms.list(),
    deliver: (id, text) => this.platforms.get(id)?.deliver(text),
    kickSnapshot: () => this.kick.snapshot(),
    kickScopes: () => this.kick.scopes(),
    kickBroadcasterUserId: () => this.kick.broadcasterUserId(),
    kickDeleteMessage: (messageId) => this.kick.deleteMessage(messageId),
    kickBanUser: (userId, reason) => this.kick.banUser(userId, reason),
    kickTimeoutUser: (userId, seconds, reason) => this.kick.timeoutUser(userId, seconds, reason),
    kickUnbanUser: (userId) => this.kick.unbanUser(userId),
    youtubeDesk: () => this.youtubeSend.state(),
    youtubeReady: () => this.youtubeSend.sendReadiness(),
    youtubeDeleteMessage: (messageId) => this.youtubeSend.deleteLiveMessage(messageId),
    youtubeBanUser: (userId, seconds, videoId) => this.youtubeSend.banLiveUser(userId, seconds, videoId),
    youtubeUnbanUser: (userId) => this.youtubeSend.unbanLiveUser(userId),
    requireUser: () => this.requireUser(),
    chatChannel: () => this.chatChannel(),
    broadcasterId: () => this.twitchBroadcasterId(),
    roomId: () => this.roomId,
    findMessage: (id) => this.bus.messages.find((item) => item.id === id),
    forgetMessage: (id) => this.bus.delete(id),
    deleteChatMessage: (broadcasterId, moderatorId, messageId) => this.helix.deleteChatMessage(broadcasterId, moderatorId, messageId),
    banUser: (broadcasterId, moderatorId, userId, seconds, reason) => this.helix.banUser(broadcasterId, moderatorId, userId, seconds, reason),
    unbanUser: (broadcasterId, moderatorId, userId) => this.helix.unbanUser(broadcasterId, moderatorId, userId),
    warnUser: (broadcasterId, moderatorId, userId, reason) => this.helix.warnUser(broadcasterId, moderatorId, userId, reason),
    pushMod: (action) => this.pushMod(action),
  });
  private readonly actionDesk = new ActionDeskService({
    dir: () => path.dirname(this.settings.file),
    files: this.host.files,
    media: this.host.media,
    log: this.log,
    cheerEvents: () => this.cheerEvents,
    channel: () => this.settings.load().twitchChannel || this.auth.state().login || "",
    layoutActive: () => readOverlayLayout(path.dirname(this.settings.file), this.host.files).status === "ready",
    postLocal: (text, platforms) => this.host.bot?.service.postActionChat(text, platforms) ?? null,
    posters: () => this.host.bot?.service.alertPosters() ?? null,
    holdClip: (bytes, mime) => this.host.clips.hold(bytes, mime),
    registerClips: () => this.host.clips.register(this.server),
    broadcast: (event, onlyPath) => this.server.broadcast(event, onlyPath),
    publishFrame: (frame) => {
      this.rememberEventFrame(frame);
      this.server.broadcast(frame, "/ws/events");
      this.host.chat?.ingestStreamEvent(frame);
    },
    injectChat: (line) => {
      void this.host.chat?.inject(line);
    },
    emitActions: (screen) => this.emit({ type: "actions", screen }),
    resyncLive: () => {
      this.notices.resync();
      this.kick.syncActionEvents();
      this.youtubeLiveWatch.poke();
    },
    kickRelayUrl: () => this.settings.load().kickRelayUrl,
    onAlert: (event) => this.host.chat?.eventAlerts.offer(event),
    tipAlerts: () => this.host.chat?.eventAlerts.subscriptions().tip === true,
  });
  /** Replaced once the bot runtime can fold the three blocked-word lists together. */
  protected resyncBlockedWords: () => Promise<void> = async () => undefined;

  private readonly ask = new AskDesk({
    configDir: () => path.dirname(this.settings.file),
    files: () => this.host.files,
    chat: () => this.host.chat,
    bot: () => this.host.bot,
    post: async (text, platform) => {
      await this.actionDesk.postLine(text, [platform]);
    },
    log: this.log,
    seam: this.askBoard,
    resync: () => this.resyncBlockedWords(),
  });
  protected readonly shoutouts = new ShoutoutClips({
    dir: () => path.dirname(this.settings.file),
    files: this.host.files,
    helix: this.helix,
    server: this.server,
    log: this.log,
    fetchImpl: this.fetchImpl,
    audience: () => this.host.bot?.snapshot()?.shoutout.audience ?? { mods: true, vips: false, subscribers: false, followers: false, everyone: false },
    follows: async (userId: string) => {
      const auth = this.auth.state();
      if (!auth.scopes.includes("moderator:read:followers")) return "scope";
      const broadcasterId = await this.twitchBroadcasterId();
      if (!broadcasterId) return "unknown";
      return this.helix.userFollows(broadcasterId, userId);
    },
    raidDelaySec: () => this.host.chat?.readTts().raidDelaySec ?? 0,
    speechLock: () => this.host.chat?.speechLock() ?? null,
    expectRaidSpeech: () => {
      const settings = this.host.chat?.readTts();
      if (!settings) return false;
      return shouldSpeakEvent({
        kind: "raid",
        platform: "twitch",
        youtubeLive: this.status.youtube.state === "live",
        enabled: settings.events && settings.eventKinds.includes("raid"),
        platforms: settings.triggerPlatforms.raid,
      });
    },
  });
  private readonly polls = new PollService({
    dir: () => path.dirname(this.settings.file),
    files: this.host.files,
    now: () => Date.now(),
    sendLayout: (event) => this.server.sendLayout(event, "all"),
    broadcast: (event, onlyPath) => this.server.broadcast(event, onlyPath),
    sendTo: (id, event) => this.server.sendTo(id, event),
    onOpen: (listener) => this.server.onSocketOpen(listener),
    emit: (screen) => this.emit({ type: "polls", screen }),
    announce: (text, platforms) => this.actionDesk.postLine(text, platforms),
    platforms: () => {
      const selected = this.settings.load().platforms;
      return (["twitch", "youtube", "kick"] as const).filter((id) => isPlatformEnabled(selected, id));
    },
    log: this.log,
  });

  shoutoutClipState(): ShoutoutClipState {
    return this.shoutouts.state();
  }

  saveShoutoutClips(patch: unknown): Promise<ShoutoutClipState> {
    return this.shoutouts.save(patch);
  }

  testShoutoutClip(login: string): { ok: boolean; message: string } {
    return this.shoutouts.test(login);
  }

  stopShoutoutClip(): void {
    this.shoutouts.stop();
  }

  async sendChat(text: string, destinations?: { twitch?: boolean; youtube?: boolean; kick?: boolean }): Promise<void> {
    return this.chatDesk.sendChat(text, destinations);
  }


  searchCategories(query: string, platform: "twitch" | "kick" = "twitch"): Promise<CategoryHit[]> {
    return this.streamInfo.searchCategories(query, platform);
  }

  updateStreams(request: StreamEditRequest): Promise<StreamEditResult> {
    return this.streamInfo.updateStreams(request);
  }

  /**
   * One read of the signed-in Kick channel for the stream form.
   * This does not poll, and it does not open the relay.
   */
  kickStream(): Promise<{ title: string; categoryId: string; categoryName: string; live: boolean } | null> {
    return this.streamInfo.kickStream();
  }

  updateStream(update: StreamUpdate): Promise<StreamInfo> {
    return this.streamInfo.updateStream(update);
  }

  protected refreshStream(quiet: boolean): Promise<void> {
    return this.streamInfo.refresh(quiet);
  }

  protected armStreamPoll(): void {
    this.streamInfo.armPoll();
  }

  protected disarmStreamPoll(): void {
    this.streamInfo.disarmPoll();
  }


  mentions(query: string): MentionRoster {
    return this.chatDesk.mentions(query);
  }

  async moderate(input: unknown): Promise<void> {
    return this.chatDesk.moderate(input);
  }


  protected acceptChat(message: ChatMessage): void {
    if (!isPlatformEnabled(this.settings.load().platforms, message.platform)) return;
    this.shoutouts.offer(message);
    if (message.platform === "twitch" && message.noticeKind === "follow") this.readings().noteFollow();
    this.rememberChatter(message);
    const feed = this.settings.load().feed;
    if (message.noticeKind && !noticeEnabled(feed, message.noticeKind)) {
      this.actionDesk.offerChat(message);
      this.host.chat?.eventAlerts.offerChat(message);
      return;
    }
    const placed = placeNotice(this.bus.messages, message);
    if (placed.action === "drop") return;
    this.polls.offer(placed.message);
    const askOwns = this.ask.owns(placed.message);
    if (!askOwns) {
      this.actionDesk.offerChat(placed.message);
      // Alerts dedupe cheer events by their own identity, so a replacement
      // (an emote-rich copy or the other route's copy) must not reuse the
      // placed line's id: two genuine cheers keep two ids and both announce.
      this.host.chat?.eventAlerts.offerChat(message);
    }
    for (const segment of placed.message.segments) {
      if (segment.type === "emote") this.emoteImages.prefetch(segment.url);
    }
    if (placed.action === "replace") {
      this.bus.replace(placed.id, placed.message);
      this.thankNotice(placed.message);
      return;
    }
    this.maybeAlert(placed.message);
    this.maybeTtsCommand(placed.message);
    if (askOwns) this.ask.offer(placed.message);
    this.thankNotice(placed.message);
    this.bus.push(placed.message);
  }


  protected offerRedeem(redemption: {
    redemptionId: string;
    rewardTitle: string;
    userName: string;
    userLogin: string;
    userId: string;
    userInput: string;
  }): void {
    this.actionDesk.offerRedeem(redemption);
  }

  private maybeTtsCommand(message: ChatMessage): void {
    if (message.noticeKind || message.deleted) return;
    const parsed = parseTtsChatCommand(message.plainText);
    if (!parsed || parsed.kind === "ignore") return;
    const chat = this.host.chat;
    if (!chat) return;
    const kinds = message.badges.map((badge) => badge.kind);
    const staff = kinds.includes("mod") || kinds.includes("broadcaster") || kinds.includes("owner");
    if (parsed.kind === "skip" || parsed.kind === "clear") {
      if (!staff) return;
      void chat.command(parsed.kind);
      return;
    }
    if (!triggerAllowed(chat.readTts().triggerPlatforms.command, message.platform)) return;
    if (!audienceAllows(chat.readTts().commandAudience, kinds)) return;
    if (chat.readTts().blockedUsers.some((name) => name.toLowerCase() === message.username.toLowerCase())) return;
    void chat.inject({
      platform: message.platform,
      user: message.displayName || message.username,
      text: parsed.text,
      exempt: kinds.includes("broadcaster") || kinds.includes("owner"),
    });
  }

  /** One thank-you per notice. A cheer thanks from EventSub once that subscription is up. */
  private thankNotice(message: ChatMessage): void {
    if (!message.noticeKind) return;
    if (message.platform === "kick") {
      this.speakNotice(message);
      return;
    }
    const key = message.noticeKind === "cheer" ? cheerDedupeKey(message) : null;
    const alreadyThanked = key ? this.cheerAlreadyThanked(key, message.timestamp) : false;
    if (!shouldThankNotice({
      noticeKind: message.noticeKind,
      cheerVia: message.cheerVia,
      cheerEvents: this.cheerEvents,
      alreadyThanked,
    })) return;
    if (key) this.markCheerThanked(key, message.timestamp);
    if (!chatThankMovedToAlerts(message.noticeKind)) {
      this.host.bot?.service.noteNotice({
        platform: message.platform,
        kind: message.noticeKind,
        user: message.displayName || message.username,
        amount: message.amount,
        text: message.plainText,
      });
    }
    this.speakNotice(message);
  }

  private giftBatches: GiftBatch[] = [];
  private giftTimer: ReturnType<typeof setTimeout> | null = null;

  /** Thank-you lines for the built-in voice. Gifted subs from one person are grouped. */
  private speakNotice(message: ChatMessage): void {
    if (message.noticeKind && thankYouMovedToAlerts(message.noticeKind)) return;
    const chat = this.host.chat;
    if (!chat || !message.noticeKind) return;
    const settings = chat.readTts();
    if (!settings.events || !settings.eventKinds.includes(message.noticeKind)) return;
    if (!triggerAllowed(settings.triggerPlatforms[message.noticeKind as keyof typeof settings.triggerPlatforms], message.platform)) return;
    if (message.noticeKind === "cheer" && !amountAllows(settings.bitsMin, message.amount ?? "")) return;
    if (message.noticeKind === "superchat" && !amountAllows(settings.superChatMin, message.amount ?? "")) return;
    if (message.noticeKind === "subgift") {
      const grouped = addGift(this.giftBatches, message.displayName || message.username, message.timestamp, settings.giftWindowSec * 1000);
      this.giftBatches = grouped.batches;
      for (const batch of grouped.ready) this.offerEventLine(giftLine(batch, settings.templates), message.platform);
      if (this.giftTimer) clearTimeout(this.giftTimer);
      this.giftTimer = setTimeout(() => {
        const templates = this.host.chat?.readTts().templates;
        for (const batch of this.giftBatches) this.offerEventLine(giftLine(batch, templates), message.platform);
        this.giftBatches = [];
        this.giftTimer = null;
      }, settings.giftWindowSec * 1000);
      return;
    }
    if (message.noticeKind === "raid" && settings.raidDelaySec > 0) {
      const platform = message.platform;
      const line = renderEventLine(message.noticeKind, {
        user: message.displayName || message.username,
        amount: message.amount ?? "",
        text: "",
      }, settings.templates);
      setTimeout(() => this.offerEventLine(line, platform), settings.raidDelaySec * 1000);
      return;
    }
    if (!shouldSpeakEvent({
      kind: message.noticeKind,
      platform: message.platform,
      youtubeLive: this.status.youtube.state === "live",
      enabled: settings.events,
      platforms: settings.triggerPlatforms[message.noticeKind as keyof typeof settings.triggerPlatforms],
    })) return;
    const userText = settings.readSubMessage && (message.noticeKind === "sub" || message.noticeKind === "resub") ? message.plainText : "";
    const line = renderEventLine(message.noticeKind, {
      user: message.displayName || message.username,
      amount: message.amount ?? "",
      text: message.noticeKind === "redemption" ? (message.amount || message.plainText) : userText,
    }, settings.templates);
    this.offerEventLine(line, message.platform, true);
  }

  private offerEventLine(text: string, platform: ChatMessage["platform"], alert = false): void {
    void this.host.chat?.inject({ platform, user: "", text, alert, exempt: true });
  }


  private cheerAlreadyThanked(key: string, at: number): boolean {
    this.cheerThanks = this.cheerThanks.filter((item) => at - item.at < CHEER_DEDUPE_MS && at - item.at >= 0);
    return this.cheerThanks.some((item) => item.key === key);
  }


  private markCheerThanked(key: string, at: number): void {
    this.cheerThanks.push({ key, at });
  }


  protected maybeAlert(message: ChatMessage): void {
    const settings = this.settings.load().chatAlert;
    const now = Date.now();
    const decision = shouldPlayChatAlert({
      settings,
      message: {
        platform: message.platform,
        username: message.username,
        displayName: message.displayName,
        authorId: message.authorId,
        kind: message.kind,
        noticeKind: message.noticeKind,
        timestamp: message.timestamp,
      },
      identity: this.alertIdentity(),
      now,
      lastPlayedAt: this.lastAlertAt,
      duplicate: false,
    });
    if (!decision.play) return;
    this.lastAlertAt = now;
    this.emit({ type: "chat-alert" });
  }


  protected alertIdentity(): AlertIdentity {
    const selfNames: string[] = [];
    const selfIds: string[] = [];
    const botNames: string[] = [];
    const botIds: string[] = [];
    const add = (bucket: string[], value?: string | null) => {
      if (value && value.trim()) bucket.push(value.trim());
    };
    const auth = this.auth.state();
    add(selfNames, auth.login);
    add(selfIds, auth.userId);
    const desk = this.youtubeSend.state();
    add(selfNames, desk.account);
    add(selfIds, desk.channelId);
    add(selfIds, this.settings.load().youtubeChannelId);
    const posters = this.host.bot?.service.alertPosters();
    if (posters) {
      selfNames.push(...posters.selfNames);
      selfIds.push(...posters.selfIds);
      botNames.push(...posters.botNames);
      botIds.push(...posters.botIds);
    }
    return { selfNames, selfIds, botNames, botIds };
  }


  protected async loadTwitchEmotes(broadcasterId: string): Promise<void> {
    if (!this.twitchOn() || !this.auth.state().loggedIn) return;
    try {
      this.emotes.setTwitch(indexChannelEmotes(await this.helix.getChannelEmotes(broadcasterId)));
    } catch (err) {
      this.log.error("channel emotes failed", { message: redactError(err) });
    }
  }


  protected pushMod(action: ModAction): void {
    if (!this.settings.load().feed.modLog) return;
    if (this.modLog.some((item) => item.id === action.id)) return;
    // One warning can arrive from the desk, channel.moderate, and
    // channel.warning.send at once. The first report stands — unless the
    // viewer already acknowledged that warning, which makes this a new one.
    if (action.action === "warn" && warningAlreadyLogged(this.modLog, action)) return;
    this.modLog.push(action);
    if (this.modLog.length > 300) this.modLog.splice(0, this.modLog.length - 300);
    this.emit({ type: "mod-log", action });
  }


  protected noteScope(text: string): void {
    // One toast per distinct problem per grant state: the same missing
    // scope must not spam on every retry, but a different problem (or
    // the same problem after the scopes on the login changed) shows.
    const auth = this.auth.state();
    const fingerprint = `${auth.loggedIn ? "in" : "out"}:${(auth.scopes ?? []).join(",")}`;
    if (!this.scopeLatch.note(text, fingerprint)) return;
    this.emit({ type: "toast", tone: "error", text });
  }


  protected chatChannel(): string {
    const configured = this.settings.load().twitchChannel;
    const login = this.auth.state().loggedIn ? this.auth.state().login ?? "" : "";
    return (configured || login).toLowerCase();
  }


  protected refreshViewers(): Promise<void> {
    return this.readings().refreshViewers();
  }

  protected setTwitchViewers(count: number | null): void {
    this.readings().setTwitchViewers(count);
  }

  protected setYoutubeViewers(count: number | null): void {
    this.readings().setYoutubeViewers(count);
  }

  protected armChatterPoll(): void {
    this.readings().armChatters();
  }

  protected disarmChatterPoll(): void {
    this.readings().disarmChatters();
  }

  protected refreshChatters(): Promise<void> {
    return this.readings().refreshChatters();
  }

  protected armViewerPoll(): void {
    this.readings().armViewers();
  }

  protected disarmViewerPoll(): void {
    this.readings().disarmViewers();
  }

  protected forgetStream(): void {
    this.disarmStreamPoll();
    this.stream = null;
    this.twitchFollowers = null;
    this.readings().clearFollowerRead();
    this.emit({ type: "stream", stream: null });
    this.pushLive({ type: "twitch-logout" });
    this.noteSoundTimers();
  }

  /** At most once an hour, and not again after a 403 until YouTube is turned off and on. */
  protected armSubscriberPoll(): void {
    this.readings().armSubscribers();
  }

  protected disarmSubscriberPoll(): void {
    this.readings().disarmSubscribers();
  }


  private rememberChatter(message: ChatMessage): void {
    if (message.kind === "system" && !message.noticeKind) return;
    const name = message.displayName.trim();
    const login = message.username.trim();
    if (!name && !login) return;
    this.session.note(message.platform, { name: name || login, login: login || undefined });
  }


  /** Start the platforms that are on, and stop the ones that are off, without deleting logins. */
  protected syncEnabledPlatforms(previous?: PlatformSelection): void {
    const twitch = this.twitchOn();
    const youtube = this.youtubeOn();
    const kick = this.kickOn();
    const rumble = this.rumbleOn();
    const wasTwitch = previous ? isPlatformEnabled(previous, "twitch") : twitch;
    if (twitch) {
      this.platforms.get("twitch")?.start();
      if (this.auth.state().loggedIn) {
        if (!wasTwitch) void this.badges.loadGlobal();
        this.notices.start();
        this.armViewerPoll();
        this.armChatterPoll();
        this.armStreamPoll();
        void this.refreshViewers();
        if (this.stream) this.pushTwitch(this.stream, Date.now());
      }
    } else {
      this.platforms.get("twitch")?.stop();
      this.disarmViewerPoll();
      this.disarmChatterPoll();
      this.disarmStreamPoll();
      this.emotes.stop();
      this.badges.stop();
      if (this.auth.prompt) this.auth.cancel();
      this.status = { ...this.status, twitch: { state: "idle", detail: "Twitch is off.", viewers: null } };
      this.emit({ type: "status", status: this.status });
      void this.refreshTwitchPin().catch(() => undefined);
      this.pushLive({ type: "twitch-logout" });
    }
    if (youtube) {
      // start() sets the status itself, including the missing-channel sentence.
      // Writing "Waiting" afterwards used to replace that sentence for the rest of the session.
      this.platforms.get("youtube")?.start();
      this.armSubscriberPoll();
    } else {
      this.disarmSubscriberPoll();
      this.forgetYoutubeCounts();
      this.platforms.get("youtube")?.stop();
      this.status = {
        ...this.status,
        youtube: {
          ...this.status.youtube,
          state: "idle",
          detail: "YouTube is off.",
          viewers: null,
          title: undefined,
          videoId: undefined,
        },
      };
      this.emit({ type: "status", status: this.status });
      this.host.bot?.service.setYoutubeLive({ live: false, known: false });
      this.pushLive({ type: "youtube-logout" });
    }
    if (kick) {
      const wasOff = this.status.kick.detail === "Kick is off.";
      this.platforms.get("kick")?.start();
      if (wasOff) {
        this.status = { ...this.status, kick: { ...this.status.kick, state: "idle", detail: "Connecting to Kick…" } };
        this.emit({ type: "status", status: this.status });
      }
      this.pushKick();
    } else {
      this.platforms.get("kick")?.stop();
      this.status = { ...this.status, kick: { state: "idle", detail: "Kick is off.", viewers: null, account: this.status.kick.account } };
      this.emit({ type: "status", status: this.status });
      this.pushLive({ type: "kick-logout" });
    }
    if (rumble) {
      this.rumble.start();
      this.pushRumble();
    } else {
      this.rumble.stop();
      this.status = { ...this.status, rumble: { state: "idle", detail: "Rumble is off.", viewers: null, title: "", category: "" } };
      this.emit({ type: "status", status: this.status });
      this.pushLive({ type: "rumble-logout" });
    }
    this.host.redeems?.setPlatformEnabled(twitch);
    this.host.chat?.refresh();
    this.noteSoundTimers();
    this.syncOptionalCounts();
  }

  protected noteOptionalCounts(): void {
    this.optionalCounts.note();
  }

  protected optionalCountNotices(): OptionalCountNotices {
    return this.optionalCounts.notices();
  }

  /**
   * Starts or stops the hourly counts. This never starts a login.
   * The poll runs only while the control is on, or a layout or package lists the key, and the token already has the scope.
   */
  protected syncOptionalCounts(): void {
    this.optionalCounts.sync();
  }

  /** Clears a YouTube 403 so the next Allow, or the next off-then-on, can try once. */
  protected resetYoutubeMembersRefusal(): void {
    this.optionalCounts.resetYoutubeRefusal();
  }

  private async twitchBroadcasterId(): Promise<string> {
    if (this.roomId && /^\d+$/.test(this.roomId)) return this.roomId;
    const user = this.requireUser();
    const channel = this.chatChannel();
    if (!channel || channel === user.login.toLowerCase()) return user.userId;
    if (this.broadcasterCache?.login === channel) return this.broadcasterCache.id;
    const id = await this.helix.getUserId(channel);
    this.broadcasterCache = { login: channel, id };
    return id;
  }


  rememberEventFrame(frame: EventSocketFrame): void {
    this.eventFrames.push(frame);
    if (this.eventFrames.length > MCP_RECENT_CAP) this.eventFrames.splice(0, this.eventFrames.length - MCP_RECENT_CAP);
  }

  recentEventFrames(): EventSocketFrame[] {
    return this.eventFrames.slice();
  }

  actionsState() {
    return this.actionDesk.state();
  }

  actionsSetEnabled(enabled: boolean) {
    return this.actionDesk.setEnabled(enabled);
  }

  actionsSave(rules: unknown) {
    return this.actionDesk.save(rules);
  }

  actionsPanic() {
    return this.actionDesk.panic();
  }

  syncTips(): void {
    this.actionDesk.syncTips();
  }

  stopTips(): void {
    this.actionDesk.stopTips();
  }

  actionsSkip() {
    this.actionDesk.skip();
  }

  actionsClear() {
    this.actionDesk.clear();
  }

  /** Run one saved rule now. The client passes an id, not a rule body or a URL. */
  triggerAction(ruleId: string): Promise<string> {
    return this.actionDesk.trigger(ruleId);
  }

  postBotChat(text: string, platforms: ActionSayPlatform[]) {
    return this.actionDesk.postLine(text, platforms);
  }

  messageTarget(messageId: string): string {
    const message = this.bus.messages.find((item) => item.id === messageId);
    const name = message?.displayName || message?.username || "";
    // Unicode format characters (bidi controls, zero-width marks) are stripped
    // here so every consumer of this name gets the stripped form.
    const cleaned = name.replace(/^@+/, "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\p{Cf}/gu, "").trim();
    if (!cleaned || cleaned.length > 40 || cleaned.includes("://")) return "";
    return `@${cleaned}`;
  }

  actionsTest(rule: unknown): Promise<string> {
    return this.actionDesk.test(rule);
  }

  askScreen(): AskScreen {
    return this.ask.screen();
  }

  askCreate(): Promise<AskScreen> {
    return this.ask.create();
  }

  askSave(profile: unknown): Promise<AskScreen> {
    return this.ask.save(profile);
  }

  /** Copy the Ask half of the shared blocked-word list onto every profile. */
  applyAskBlockedWords(words: readonly string[]): Promise<void> {
    return this.ask.projectBlockedWords(words);
  }

  askDelete(id: string): Promise<AskScreen> {
    return this.ask.delete(id);
  }

  askSetKey(id: string, key: string): Promise<AskScreen> {
    return this.ask.setKey(id, key);
  }

  askSetHook(id: string, secret: string): Promise<AskScreen> {
    return this.ask.setHook(id, secret);
  }

  askTest(id: string, question: string, personaId = ""): Promise<AskScreen> {
    return this.ask.test(id, question, personaId);
  }

  /**
   * The silent test entry: the same answer pipeline as `askTest`, but the
   * answer text comes back and no speech plan is built, whatever the profile's
   * output. The window's "Hear it" path still uses `askTest`.
   */
  askTestText(id: string, question: string, personaId = ""): Promise<string> {
    return this.ask.testText(id, question, personaId);
  }

  /** Every stored Ask history entry, newest first, for the diagnostics export (#489). */
  askHistory(): AskHistoryEntry[] {
    return this.ask.recentHistory();
  }

  askClearMemory(id: string): Promise<AskScreen> {
    return this.ask.clearMemory(id);
  }

  askSaveFacts(id: string, facts: unknown): Promise<AskScreen> {
    return this.ask.saveFacts(id, facts);
  }

  askImportPreview(config: string, persona: string): AskImportView {
    return this.ask.importPreview(config, persona);
  }

  askImportAccept(): Promise<AskScreen> {
    return this.ask.importAccept();
  }

  askImportDiscard(): AskScreen {
    return this.ask.importDiscard();
  }

  pollsScreen() {
    return this.polls.screen();
  }

  pollsStart(draft: unknown) {
    return this.polls.start(draft);
  }

  pollsEnd() {
    return this.polls.end();
  }

  pollsCancel() {
    return this.polls.cancel();
  }

  pollsAnnounce(on: boolean) {
    return this.polls.setAnnounce(on);
  }

  pollsShowGraph(on: boolean) {
    return this.polls.setShowGraph(on);
  }

  pollsGraphStyle(style: unknown) {
    return this.polls.setGraphStyle(style);
  }

  pollsRerun(id: string) {
    return this.polls.rerun(id);
  }

  protected override onAlertStreamEvent(event: import("../shared/stream-event").StreamEvent): void {
    super.onAlertStreamEvent(event);
    this.actionDesk.offerEvent(event);
  }

  eventAlertsScreen() {
    return this.host.chat?.eventAlerts.screen() ?? null;
  }

  saveEventAlerts(value: unknown) {
    const alerts = this.host.chat?.eventAlerts;
    if (!alerts) return Promise.reject(new Error("Alerts are not ready yet."));
    return alerts.save(value).then((screen) => {
      this.notices.resync();
      this.kick.syncActionEvents();
      this.youtubeLiveWatch.poke();
      this.actionDesk.syncTips();
      this.emit({ type: "event-alerts", screen });
      return screen;
    });
  }

  testEventAlert(draft: unknown): Promise<void> {
    const alerts = this.host.chat?.eventAlerts;
    if (!alerts) return Promise.reject(new Error("Alerts are not ready yet."));
    return alerts.test(draft);
  }

  alertOverlayStatus(): AlertOverlayStatus {
    return describeAlertOverlay(this.server.clientCount("/ws/alerts"));
  }

}

