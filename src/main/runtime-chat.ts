import path from "node:path";
import { TWITCH_MESSAGE_MAX } from "../shared/defaults";
import { KICK_CHAT_MAX } from "../shared/kick/events";
import { CHEER_DEDUPE_MS, cheerDedupeKey, noticeEnabled, placeNotice, shouldThankNotice } from "../shared/feed-toggles";
import { indexChannelEmotes } from "../shared/twitch-emotes";
import { shouldPlayChatAlert, type AlertIdentity } from "../shared/chat-alert";
import { mentionSuggestions, type MentionRoster } from "../shared/mentions";
import { isPlatformEnabled, type PlatformSelection } from "../shared/platform/selection";
import {
  describeDeskMod,
  hasChatterScope,
  moderationOffer,
  parseModerationCommand,
  type ModerationCommand,
  type ModerationContext,
} from "../shared/moderation";
import { redactError } from "../shared/redact";
import { applyStreamEdits, commitKickChannel, commitYoutubeTitle, planStreamEdits, type PlatformStreamDraft, type StreamEditRequest, type StreamEditResult } from "../shared/stream-edit";
import type { CategoryHit, ChatMessage, ModAction, StreamInfo, StreamUpdate } from "../shared/types";
import { stoppedActionSay, type ActionSayPlatform } from "../../packages/bot/src/action-say.ts";
import { actionsAreEnabled, readActionsDisk, writeActionsEnabled, writeActionsRules } from "./actions/file";
import { ruleForTrigger } from "./actions/trigger";
import { readAlertClip } from "./actions/alert-clip";
import { actionSoundFrame } from "./actions/overlay-sound";
import { readChatSoundFile } from "./chat-sound-file";
import { overlayAlertMessage, type EventSocketFrame } from "../shared/event-frame";
import { MCP_RECENT_CAP } from "../shared/mcp";
import { editorRule, planEditorTest } from "../shared/actions-form";
import { alertClipKind } from "../shared/alert-media";
import { placementBox, type VideoPlacement } from "../shared/redeems";
import { addGift, amountAllows, audienceAllows, giftLine, parseTtsChatCommand, renderEventLine, shouldSpeakEvent, triggerAllowed, type GiftBatch } from "../shared/tts-builtin";
import { readOverlayLayout } from "./overlay-layout";
import { ActionRunner } from "./actions/runner";
import { TipClient } from "./actions/tip-client";
import { readBrandEnv, readBrandEnvFlag } from "../shared/brand";
import { loadKickRelay } from "./kick/files";
import { sendActionWebhook } from "./actions/webhook";
import { loadBotLink } from "./bot-link";
import { RemoteBot } from "./bot-remote";
import { followerRefreshDue, nextSubscriberWait } from "../shared/live-feed";
import {
  OPTIONAL_COUNT_MS,
  TWITCH_SUBS_SCOPE,
  YOUTUBE_MEMBERS_SCOPE,
  defaultOptionalCounts,
  defaultOptionalNotices,
  nextOptionalWait,
  optionalCountLog,
  optionalCountWanted,
  optionalFailuresClear,
  scopeGranted,
  type OptionalCountNotice,
  type OptionalCountNotices,
} from "../shared/optional-counts";
import { listInstalledPackages } from "./widget-packages";
import { RuntimeCore } from "./runtime-core";
import { AskBoard } from "./ask-board";
import { AskService, fetchChatCompletion, type AskClip } from "./ask-service";
import type { AskChatLine } from "../shared/ask-ai";
import type { AskImportView, AskScreen } from "../shared/ask-desk";

export class RuntimeChat extends RuntimeCore {
  private actions: ActionRunner | null = null;
  private followersReadAt: number | null = null;
  private subscriberTimer: ReturnType<typeof setTimeout> | null = null;
  private subscriberRefused = false;
  private subscriberArmed = false;
  private subscriberGeneration = 0;
  private countNotices: OptionalCountNotices = defaultOptionalNotices();
  private twitchSubsTimer: ReturnType<typeof setTimeout> | null = null;
  private twitchSubsArmed = false;
  private twitchSubsFailures = 0;
  private twitchSubsGeneration = 0;
  private youtubeMembersTimer: ReturnType<typeof setTimeout> | null = null;
  private youtubeMembersArmed = false;
  private youtubeMembersRefused = false;
  private youtubeMembersFailures = 0;
  private youtubeMembersGeneration = 0;
  private youtubeMembersSetting = false;
  private tips: TipClient | null = null;
  private actionSoundRoute = false;
  private actionCheerAt: { key: string; at: number }[] = [];
  private eventFrames: EventSocketFrame[] = [];
  private askDesk: AskService | null = null;
  protected readonly askBoard = new AskBoard();

  async sendChat(text: string, destinations?: { twitch?: boolean; youtube?: boolean; kick?: boolean }): Promise<void> {
    const message = text.replace(/\r/g, "").trim();
    if (!message) throw new Error("Message is empty.");
    const selection = this.settings.load().platforms;
    const askedTwitch = destinations ? destinations.twitch === true : true;
    const askedYoutube = destinations?.youtube === true;
    const askedKick = destinations?.kick === true;
    if (!askedTwitch && !askedYoutube && !askedKick) throw new Error("Pick a platform.");
    const twitch = askedTwitch && isPlatformEnabled(selection, "twitch");
    const youtube = askedYoutube && isPlatformEnabled(selection, "youtube");
    const kick = askedKick && isPlatformEnabled(selection, "kick");
    if (!twitch && !youtube && !kick) return;
    const youtubeLive = this.status.youtube.state === "live" && this.status.youtube.canSend === true && Boolean(this.status.youtube.videoId);
    const sendYoutube = youtube && youtubeLive;
    const sendTwitch = twitch && this.auth.state().loggedIn;
    const sendKick = kick && Boolean(this.kick.snapshot().userId);
    if (!sendTwitch && !sendYoutube && !sendKick) return;
    if (sendTwitch && message.length > TWITCH_MESSAGE_MAX) throw new Error("Twitch messages stop at 500 characters.");
    if (sendKick && [...message].length > KICK_CHAT_MAX) throw new Error(`Kick messages stop at ${KICK_CHAT_MAX} characters.`);
    if (sendYoutube && message.length > 200) throw new Error("YouTube live chat stops at 200 characters.");
    if (Date.now() - this.lastSend < 800) throw new Error("Wait a moment before sending another message.");
    if (sendTwitch) await this.platforms.get("twitch")?.deliver(message);
    if (sendKick) {
      try {
        await this.platforms.get("kick")?.deliver(message);
      } catch (err) {
        const detail = err instanceof Error ? err.message : "Kick did not accept that message.";
        if (sendTwitch || sendYoutube) throw new Error(`Sent on the other chats. ${detail}`);
        throw err;
      }
    }
    if (sendYoutube) {
      try {
        const result = await this.platforms.get("youtube")?.deliver(message);
        if (result === "not-live") return;
      } catch (err) {
        const detail = err instanceof Error ? err.message : "YouTube did not accept that message.";
        if (sendTwitch) throw new Error(`Sent on Twitch. ${detail}`);
        throw err;
      }
    }
    this.lastSend = Date.now();
  }


  searchCategories(query: string, platform: "twitch" | "kick" = "twitch"): Promise<CategoryHit[]> {
    if (platform === "kick") {
      if (!this.kickOn()) throw new Error("Turn Kick on in Settings to edit stream info.");
      return this.kick.searchCategories(query);
    }
    if (!this.twitchOn()) throw new Error("Turn Twitch on in Settings to edit stream info.");
    this.requireUser();
    return this.helix.searchCategories(query);
  }


  async updateStreams(request: StreamEditRequest): Promise<StreamEditResult> {
    const drafts = planStreamEdits({ enabled: this.settings.load().platforms.enabled, request });
    if (drafts.length === 0) throw new Error("Turn a platform on in Settings to edit stream info.");
    const results = await applyStreamEdits(drafts, {
      twitch: (draft) => this.saveTwitchStream(draft),
      youtube: (draft) => this.saveYoutubeStream(draft),
      kick: (draft) => this.saveKickStream(draft),
    });
    if (results.length > 0 && results.every((row) => row.ok)) {
      this.emit({ type: "toast", tone: "ok", text: "Stream info saved." });
    }
    return { results, stream: this.stream };
  }


  /**
   * One read of the signed-in Kick channel for the stream form.
   * This does not poll, and it does not open the relay.
   */
  async kickStream(): Promise<{ title: string; categoryId: string; categoryName: string; live: boolean } | null> {
    if (!this.kickOn()) return null;
    const snap = this.kick.snapshot();
    if (!snap.userId && this.kick.scopes().length === 0) return null;
    try {
      const who = await this.kick.readChannel();
      return { title: who.title, categoryId: who.categoryId, categoryName: who.category, live: who.live };
    } catch (err) {
      this.log.error("kick stream info failed", { message: redactError(err) });
      return null;
    }
  }


  async updateStream(update: StreamUpdate): Promise<StreamInfo> {
    if (!this.twitchOn()) throw new Error("Turn Twitch on in Settings to edit stream info.");
    const user = this.requireUser();
    await this.helix.updateStream(user.userId, update);
    await this.refreshStream(false);
    if (!this.stream) throw new Error("Saved, but Twitch did not return the channel.");
    this.emit({ type: "toast", tone: "ok", text: "Stream info saved." });
    return this.stream;
  }


  private async saveTwitchStream(draft: PlatformStreamDraft): Promise<void> {
    if (!this.twitchOn()) throw new Error("Turn Twitch on in Settings to edit stream info.");
    const auth = this.auth.state();
    if (!auth.loggedIn) throw new Error("Log in with Twitch to change the title and category.");
    if (auth.missingScopes.includes("channel:manage:broadcast")) {
      throw new Error("Re-login needed. This Twitch login is missing channel:manage:broadcast. Log in again to edit the title and category.");
    }
    const user = this.requireUser();
    await this.helix.updateStream(user.userId, { title: draft.title, gameId: draft.gameId ?? "", tags: draft.tags ?? [] });
    await this.refreshStream(false);
  }


  private async saveYoutubeStream(draft: PlatformStreamDraft): Promise<void> {
    if (!this.youtubeOn()) throw new Error("Turn YouTube on in Settings to edit stream info.");
    await commitYoutubeTitle({
      loggedIn: Boolean(this.youtubeSend.current()),
      scopes: this.youtubeSend.scopes(),
      title: draft.title,
      preferredVideoId: this.status.youtube.videoId,
      save: (title, videoId) => this.youtubeSend.updateLiveTitle(title, videoId),
    });
  }


  private async saveKickStream(draft: PlatformStreamDraft): Promise<void> {
    if (!this.kickOn()) throw new Error("Turn Kick on in Settings to edit stream info.");
    const snap = this.kick.snapshot();
    await commitKickChannel({
      loggedIn: Boolean(snap.userId) || this.kick.scopes().length > 0,
      scopes: this.kick.scopes(),
      title: draft.title,
      categoryId: draft.gameId,
      save: (title, categoryId) => this.kick.updateStream(title, categoryId),
    });
  }


  protected async refreshStream(quiet: boolean): Promise<void> {
    if (!this.twitchOn()) return;
    const state = this.auth.state();
    if (!state.loggedIn || !state.userId) return;
    try {
      this.stream = await this.helix.getStreamInfo(state.userId);
      this.emit({ type: "stream", stream: this.stream });
      try {
        const total = await this.helix.getFollowerTotal(state.userId);
        if (typeof total === "number") {
          this.twitchFollowers = total;
          this.followersReadAt = Date.now();
        }
      } catch (followerErr) {
        this.log.error("follower total failed", { message: redactError(followerErr) });
      }
      if (this.stream) this.pushTwitch(this.stream, Date.now());
    } catch (err) {
      this.log.error("stream info failed", { message: redactError(err) });
      this.pushLive({ type: "twitch-poll", ok: false, now: Date.now() });
      if (!quiet) throw err;
    } finally {
      this.noteSoundTimers();
    }
  }


  protected armStreamPoll(): void {
    if (this.streamTimer) return;
    this.streamTimer = setInterval(() => {
      void this.refreshStream(true);
    }, 60_000);
  }


  protected disarmStreamPoll(): void {
    if (!this.streamTimer) return;
    clearInterval(this.streamTimer);
    this.streamTimer = null;
  }


  mentions(query: string): MentionRoster {
    const directories = this.platforms.list().flatMap((platform) => {
      if (!platform.chatters || platform.mentionsOpen?.() !== true) return [];
      return [platform.chatters()];
    });
    return {
      active: directories.map((directory) => ({ id: directory.id, label: directory.label })),
      suggestions: mentionSuggestions(directories, query, 8),
    };
  }


  async moderate(input: unknown): Promise<void> {
    const command = parseModerationCommand(input);
    const message = this.bus.messages.find((item) => item.id === command.messageId);
    if (!message) throw new Error("That message is no longer in the chat.");
    if (!isPlatformEnabled(this.settings.load().platforms, message.platform)) throw new Error("That platform is turned off.");
    const offer = moderationOffer(message, this.moderationContext());
    if (command.action === "delete") {
      if (!offer.delete.enabled) throw new Error(offer.delete.reason);
      await this.deleteMessage(message);
      this.recordMod(message, command);
      this.bus.delete(message.id);
      return;
    }
    if (command.action === "timeout") {
      if (!offer.timeout.enabled) throw new Error(offer.timeout.reason);
      await this.banMessageUser(message, command.seconds ?? null);
      this.recordMod(message, command);
      return;
    }
    if (command.action === "ban") {
      if (!offer.ban.enabled) throw new Error(offer.ban.reason);
      await this.banMessageUser(message, null);
      this.recordMod(message, command);
      return;
    }
    if (!offer.unban.enabled) throw new Error(offer.unban.reason);
    await this.unbanMessageUser(message);
    this.recordMod(message, command);
  }


  protected acceptChat(message: ChatMessage): void {
    if (!isPlatformEnabled(this.settings.load().platforms, message.platform)) return;
    if (message.platform === "twitch" && message.noticeKind === "follow") this.noteTwitchFollow();
    this.rememberChatter(message);
    const feed = this.settings.load().feed;
    if (message.noticeKind && !noticeEnabled(feed, message.noticeKind)) {
      this.offerAction(message);
      return;
    }
    const placed = placeNotice(this.bus.messages, message);
    if (placed.action === "drop") return;
    const askOwns = this.askOwns(placed.message);
    if (!askOwns) this.offerAction(placed.message);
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
    if (askOwns) this.askOffer(placed.message);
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
    try {
      const channel = this.settings.load().twitchChannel || this.auth.state().login || "";
      this.actionRunner().offerRedeem({ ...redemption, channel });
    } catch (err) {
      this.log.error("action offer failed", { message: redactError(err) });
    }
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

  private offerAction(message: ChatMessage): void {
    if (!this.cheerActionOpen(message)) return;
    try {
      this.actionRunner().offerChat(message);
    } catch (err) {
      this.log.error("action offer failed", { message: redactError(err) });
    }
  }

  /** One action per cheer. EventSub wins once that subscription is up, without changing thank-yous. */
  private cheerActionOpen(message: ChatMessage): boolean {
    if (message.noticeKind !== "cheer") return true;
    const at = message.timestamp;
    this.actionCheerAt = this.actionCheerAt.filter((item) => at - item.at < CHEER_DEDUPE_MS && at - item.at >= 0);
    const key = cheerDedupeKey(message);
    const already = key ? this.actionCheerAt.some((item) => item.key === key) : false;
    if (!shouldThankNotice({
      noticeKind: message.noticeKind,
      cheerVia: message.cheerVia,
      cheerEvents: this.cheerEvents,
      alreadyThanked: already,
    })) return false;
    if (key) this.actionCheerAt.push({ key, at });
    return true;
  }

  private actionRunner(): ActionRunner {
    if (!this.actions) {
      this.actions = new ActionRunner({
        dir: path.dirname(this.settings.file),
        log: this.log,
        postingIds: () => this.actionPostingIds(),
        post: (text, platforms) => this.postActionLine(text, platforms),
        play: (sound) => this.playActionSound(sound),
        show: (clip) => this.showAlertClip(clip),
        hook: (call) => sendActionWebhook(call, fetch, { allowPrivateHttp: readBrandEnvFlag("HOOK_PRIVATE_HTTP") }).then((result) => ({ code: result.code })),
        publish: (frame) => {
          this.rememberEventFrame(frame);
          this.server.broadcast(frame, "/ws/events");
          this.host.chat?.ingestStreamEvent(frame);
        },
        layoutActive: () => readOverlayLayout(path.dirname(this.settings.file), this.host.files).status === "ready",
        speak: (line) => {
          void this.host.chat?.inject({ platform: line.platform, user: line.user, text: line.text });
        },
        onActivity: () => this.emit({ type: "actions", screen: this.actionsState() }),
      });
    }
    return this.actions;
  }

  private actionPostingIds(): string[] {
    const posters = this.host.bot?.service.alertPosters();
    if (!posters) return [];
    return [...posters.botIds, ...posters.botNames, ...posters.selfIds, ...posters.selfNames];
  }

  private async playActionSound(sound: { path: string; volume: number }): Promise<void> {
    try {
      await this.mustPlayActionSound(sound);
    } catch (err) {
      this.log.info("action sound skipped", { reason: soundSkipReason(redactError(err)) });
    }
  }

  private async mustPlayActionSound(sound: { path: string; volume: number }): Promise<void> {
    const file = await readChatSoundFile(sound.path, this.host.media);
    this.ensureActionClipRoute();
    const id = this.host.clips.hold(file.bytes, file.mime);
    this.server.broadcast(actionSoundFrame(id, sound.volume), "/ws/alerts");
  }

  private async showAlertClip(clip: {
    path: string;
    volume: number;
    durationMs: number;
    title: string;
    user: string;
    amount: string;
    text: string;
    placement?: VideoPlacement;
  }): Promise<void> {
    try {
      await this.mustShowAlertClip(clip);
    } catch (err) {
      this.log.info("action alert skipped", { reason: alertClipSkipReason(redactError(err)) });
    }
  }

  private async mustShowAlertClip(clip: {
    path: string;
    volume: number;
    durationMs: number;
    title: string;
    user: string;
    amount: string;
    text: string;
    placement?: VideoPlacement;
  }): Promise<void> {
    const file = await readAlertClip(clip.path, this.host.media);
    this.ensureActionClipRoute();
    const id = this.host.clips.hold(file.bytes, file.mime);
    const box = file.kind === "video" && clip.placement ? placementBox(clip.placement) : null;
    this.server.broadcast(overlayAlertMessage({
      media: file.kind,
      clip: id,
      volume: clip.volume,
      durationMs: clip.durationMs,
      title: clip.title,
      user: clip.user,
      amount: clip.amount,
      text: clip.text,
      box,
    }), "/ws/alerts");
  }

  private ensureActionClipRoute(): void {
    if (this.actionSoundRoute) return;
    this.actionSoundRoute = true;
    this.host.clips.register(this.server);
  }

  private async postActionLine(text: string, platforms: ActionSayPlatform[]) {
    const link = loadBotLink(path.dirname(this.settings.file), this.host.files);
    if (link.mode === "server") {
      if (!link.serverUrl || link.adminToken.length < 16) return stoppedActionSay(platforms, "bot-stopped");
      try {
        return await new RemoteBot(link.serverUrl, link.adminToken).postActionChat(text, platforms);
      } catch (err) {
        const message = redactError(err);
        if (message === "rate") return stoppedActionSay(platforms, "rate");
        this.log.error("action chat failed", { message });
        return stoppedActionSay(platforms, "unreachable");
      }
    }
    const bot = this.host.bot;
    if (!bot) return stoppedActionSay(platforms, "bot-stopped");
    return bot.service.postActionChat(text, platforms);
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
    this.host.bot?.service.noteNotice({
      platform: message.platform,
      kind: message.noticeKind,
      user: message.displayName || message.username,
      amount: message.amount,
      text: message.plainText,
    });
    this.speakNotice(message);
  }

  private giftBatches: GiftBatch[] = [];
  private giftTimer: ReturnType<typeof setTimeout> | null = null;

  /** Thank-you lines for the built-in voice. Gifted subs from one person are grouped. */
  private speakNotice(message: ChatMessage): void {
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
    this.modLog.push(action);
    if (this.modLog.length > 300) this.modLog.splice(0, this.modLog.length - 300);
    this.emit({ type: "mod-log", action });
  }


  protected noteScope(text: string): void {
    if (this.scopeNoted) return;
    this.scopeNoted = true;
    this.emit({ type: "toast", tone: "error", text });
  }


  protected chatChannel(): string {
    const configured = this.settings.load().twitchChannel;
    const login = this.auth.state().loggedIn ? this.auth.state().login ?? "" : "";
    return (configured || login).toLowerCase();
  }


  protected async refreshViewers(): Promise<void> {
    if (!this.twitchOn()) {
      this.setTwitchViewers(null);
      return;
    }
    if (!this.auth.state().loggedIn) {
      this.setTwitchViewers(null);
      return;
    }
    const channel = this.chatChannel();
    if (!channel) {
      this.setTwitchViewers(null);
      return;
    }
    try {
      this.setTwitchViewers(await this.helix.getViewerCount(channel));
    } catch (err) {
      this.log.error("viewer count failed", { message: redactError(err) });
    }
  }


  protected setTwitchViewers(count: number | null): void {
    if (this.status.twitch.viewers === count) return;
    this.status = { ...this.status, twitch: { ...this.status.twitch, viewers: count } };
    this.emit({ type: "status", status: this.status });
  }


  protected setYoutubeViewers(count: number | null): void {
    if (this.status.youtube.viewers === count) return;
    this.status = { ...this.status, youtube: { ...this.status.youtube, viewers: count } };
    this.emit({ type: "status", status: this.status });
  }


  protected armChatterPoll(): void {
    if (this.chatterTimer) return;
    void this.refreshChatters();
    this.chatterTimer = setInterval(() => {
      void this.refreshChatters();
    }, 60_000);
  }


  protected disarmChatterPoll(): void {
    if (this.chatterTimer) clearInterval(this.chatterTimer);
    this.chatterTimer = null;
    this.listedTwitch = [];
  }


  protected async refreshChatters(): Promise<void> {
    if (!this.twitchOn()) return;
    const auth = this.auth.state();
    if (!auth.loggedIn || !auth.userId || !hasChatterScope(auth.scopes)) return;
    if (!this.chatChannel()) return;
    try {
      const broadcasterId = await this.twitchBroadcasterId();
      this.listedTwitch = await this.helix.listChatters(broadcasterId, auth.userId);
    } catch (err) {
      this.log.error("chatters refresh failed", { message: redactError(err) });
    }
  }


  protected armViewerPoll(): void {
    if (this.viewerTimer) return;
    this.viewerTimer = setInterval(() => {
      void this.refreshViewers();
    }, 60_000);
  }


  protected disarmViewerPoll(): void {
    if (!this.viewerTimer) return;
    clearInterval(this.viewerTimer);
    this.viewerTimer = null;
  }


  protected forgetStream(): void {
    this.disarmStreamPoll();
    this.stream = null;
    this.twitchFollowers = null;
    this.followersReadAt = null;
    this.emit({ type: "stream", stream: null });
    this.pushLive({ type: "twitch-logout" });
    this.noteSoundTimers();
  }

  /** One extra Get Channel Followers call after a follow, collapsed across a burst. */
  private noteTwitchFollow(now = Date.now()): void {
    if (!this.twitchOn() || !this.auth.state().loggedIn) return;
    if (!followerRefreshDue(this.followersReadAt, now)) return;
    this.followersReadAt = now;
    void this.refreshFollowers();
  }

  private async refreshFollowers(): Promise<void> {
    const state = this.auth.state();
    if (!this.twitchOn() || !state.loggedIn || !state.userId) return;
    try {
      const total = await this.helix.getFollowerTotal(state.userId);
      if (typeof total !== "number") return;
      this.twitchFollowers = total;
      this.followersReadAt = Date.now();
      if (this.stream) this.pushTwitch(this.stream, Date.now());
      else this.pushLive({ type: "twitch-followers", count: total });
    } catch (err) {
      this.log.error("follower total failed", { message: redactError(err) });
    }
  }

  /** At most once an hour, and not again after a 403 until YouTube is turned off and on. */
  protected armSubscriberPoll(): void {
    if (this.subscriberArmed || this.subscriberRefused) return;
    this.subscriberArmed = true;
    void this.refreshSubscribers();
  }

  protected disarmSubscriberPoll(): void {
    this.subscriberGeneration += 1;
    this.subscriberArmed = false;
    if (this.subscriberTimer) clearTimeout(this.subscriberTimer);
    this.subscriberTimer = null;
    this.subscriberRefused = false;
    this.youtubeSubscribersHeld = null;
  }

  private scheduleSubscriberPoll(): void {
    if (this.subscriberTimer) clearTimeout(this.subscriberTimer);
    const wait = nextSubscriberWait(this.subscriberRefused);
    if (wait === null) {
      this.subscriberTimer = null;
      return;
    }
    const timer = setTimeout(() => {
      this.subscriberTimer = null;
      void this.refreshSubscribers();
    }, wait);
    timer.unref();
    this.subscriberTimer = timer;
  }

  private async refreshSubscribers(): Promise<void> {
    const generation = this.subscriberGeneration;
    if (!this.youtubeOn() || this.subscriberRefused) return;
    let refused = false;
    try {
      const read = await this.youtubeSend.channelSubscribers();
      if (generation !== this.subscriberGeneration || !this.youtubeOn()) return;
      if (read?.status === "refused") {
        refused = true;
        this.subscriberRefused = true;
        this.youtubeSubscribersHeld = null;
        this.pushLive({ type: "youtube-subscribers", refused: true });
      } else if (read?.status === "ok" && typeof read.count === "number") {
        this.youtubeSubscribersHeld = read.count;
        this.pushLive({ type: "youtube-subscribers", count: read.count });
      }
    } catch (err) {
      this.log.error("youtube subscriber count failed", { message: redactError(err) });
    }
    if (generation !== this.subscriberGeneration || !this.youtubeOn()) return;
    if (refused) this.subscriberRefused = true;
    this.scheduleSubscriberPoll();
  }


  private modSeq = 0;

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
      this.pushLive({ type: "twitch-logout" });
    }
    if (youtube) {
      const wasOff = this.status.youtube.detail === "YouTube is off.";
      this.platforms.get("youtube")?.start();
      if (wasOff) {
        this.status = { ...this.status, youtube: { ...this.status.youtube, state: "idle", detail: "Waiting to check YouTube" } };
        this.emit({ type: "status", status: this.status });
      }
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
    this.host.redeems?.setPlatformEnabled(twitch);
    this.host.chat?.refresh();
    this.noteSoundTimers();
    this.syncOptionalCounts();
  }

  protected noteOptionalCounts(): void {
    this.syncOptionalCounts();
  }

  protected optionalCountNotices(): OptionalCountNotices {
    return this.countNotices;
  }

  /**
   * Starts or stops the hourly counts. This never starts a login.
   * The poll runs only while the control is on, or a layout or package lists the key, and the token already has the scope.
   */
  protected syncOptionalCounts(): void {
    const counts = this.settings.load().optionalCounts ?? defaultOptionalCounts();
    if (counts.youtubeMembers && !this.youtubeMembersSetting && this.youtubeMembersRefused) {
      this.youtubeMembersRefused = false;
      this.youtubeMembersArmed = false;
      if (this.youtubeMembersTimer) clearTimeout(this.youtubeMembersTimer);
      this.youtubeMembersTimer = null;
      this.youtubeMembersGeneration += 1;
    }
    this.youtubeMembersSetting = counts.youtubeMembers;
    const widgets = this.optionalCountWidgets();
    const packages = this.optionalCountPackages();
    const twitchWanted = this.twitchOn() && optionalCountWanted({
      settingsOn: counts.twitchSubs,
      widgets,
      packagePermissions: packages,
      key: "twitch.subs",
    });
    const youtubeWanted = this.youtubeOn() && optionalCountWanted({
      settingsOn: counts.youtubeMembers,
      widgets,
      packagePermissions: packages,
      key: "youtube.members",
    });
    const auth = this.auth.state();
    const twitchGranted = auth.loggedIn && scopeGranted(auth.scopes, TWITCH_SUBS_SCOPE);
    const youtubeGranted = scopeGranted(this.youtubeSend.scopes(), YOUTUBE_MEMBERS_SCOPE);
    if (twitchWanted && twitchGranted) this.armTwitchSubs();
    else this.disarmTwitchSubs(!twitchWanted || !twitchGranted);
    if (youtubeWanted && youtubeGranted) this.armYoutubeMembers();
    else this.disarmYoutubeMembers(!youtubeWanted || !youtubeGranted);
  }

  /** Clears a YouTube 403 so the next Allow, or the next off-then-on, can try once. */
  protected resetYoutubeMembersRefusal(): void {
    this.youtubeMembersRefused = false;
    this.youtubeMembersArmed = false;
    if (this.youtubeMembersTimer) clearTimeout(this.youtubeMembersTimer);
    this.youtubeMembersTimer = null;
    this.youtubeMembersGeneration += 1;
  }

  private optionalCountWidgets(): { settings?: unknown }[] {
    try {
      const loaded = readOverlayLayout(path.dirname(this.settings.file), this.host.files);
      if (loaded.status !== "ready") return [];
      const layout = loaded.file.layouts.find((item) => item.id === loaded.file.activeId);
      if (!layout) return [];
      const shared = new Map(loaded.file.sharedWidgets.map((widget) => [widget.id, widget]));
      const widgets = [...layout.widgets];
      for (const id of layout.sharedIds) {
        const widget = shared.get(id);
        if (widget) widgets.push(widget);
      }
      return widgets;
    } catch {
      return [];
    }
  }

  private optionalCountPackages(): string[][] {
    try {
      return listInstalledPackages(path.dirname(this.settings.file)).map((item) => item.permissions);
    } catch {
      return [];
    }
  }

  private armTwitchSubs(): void {
    if (this.twitchSubsArmed) return;
    this.twitchSubsArmed = true;
    void this.refreshTwitchSubs();
  }

  private disarmTwitchSubs(clear: boolean): void {
    const active = this.twitchSubsArmed || this.twitchSubsTimer !== null || this.countNotices.twitch !== "none";
    this.twitchSubsGeneration += 1;
    this.twitchSubsArmed = false;
    if (this.twitchSubsTimer) clearTimeout(this.twitchSubsTimer);
    this.twitchSubsTimer = null;
    this.twitchSubsFailures = 0;
    if (!clear || !active) return;
    this.pushLive({ type: "twitch-subs", clear: true });
    this.setCountNotice("twitch", "none");
  }

  private scheduleTwitchSubs(): void {
    if (!this.twitchSubsArmed) return;
    if (this.twitchSubsTimer) clearTimeout(this.twitchSubsTimer);
    const generation = this.twitchSubsGeneration;
    const timer = setTimeout(() => {
      this.twitchSubsTimer = null;
      if (generation !== this.twitchSubsGeneration) return;
      void this.refreshTwitchSubs();
    }, nextOptionalWait(false) ?? OPTIONAL_COUNT_MS);
    timer.unref();
    this.twitchSubsTimer = timer;
  }

  private async refreshTwitchSubs(): Promise<void> {
    const generation = this.twitchSubsGeneration;
    const state = this.auth.state();
    if (!this.twitchSubsArmed || !this.twitchOn() || !state.loggedIn || !state.userId) return;
    if (!scopeGranted(state.scopes, TWITCH_SUBS_SCOPE)) return;
    try {
      const read = await this.helix.getSubscriberTotal(state.userId);
      if (generation !== this.twitchSubsGeneration) return;
      if (read.kind === "ok") {
        this.twitchSubsFailures = 0;
        this.setCountNotice("twitch", "none");
        this.log.info("twitch subscriber count", optionalCountLog(read.count));
        this.pushLive({ type: "twitch-subs", count: read.count });
      } else if (read.kind === "retry") {
        this.noteOptionalFailure("twitch");
      } else {
        this.twitchSubsFailures = 0;
        this.setCountNotice("twitch", "error");
        this.pushLive({ type: "twitch-subs", clear: true });
        this.log.info("twitch subscriber count", { status: "absent" });
      }
    } catch (err) {
      if (generation !== this.twitchSubsGeneration) return;
      this.noteOptionalFailure("twitch");
      this.log.error("twitch subscriber count failed", { message: redactError(err) });
    }
    if (generation !== this.twitchSubsGeneration) return;
    this.scheduleTwitchSubs();
  }

  private armYoutubeMembers(): void {
    if (this.youtubeMembersRefused || this.youtubeMembersArmed) return;
    this.youtubeMembersArmed = true;
    void this.refreshYoutubeMembers();
  }

  private disarmYoutubeMembers(clear: boolean): void {
    const active = this.youtubeMembersArmed || this.youtubeMembersTimer !== null || this.countNotices.youtube !== "none" || this.youtubeMembersRefused;
    this.youtubeMembersGeneration += 1;
    this.youtubeMembersArmed = false;
    if (this.youtubeMembersTimer) clearTimeout(this.youtubeMembersTimer);
    this.youtubeMembersTimer = null;
    this.youtubeMembersFailures = 0;
    if (!clear || !active) return;
    this.youtubeMembersRefused = false;
    this.pushLive({ type: "youtube-members", clear: true });
    this.setCountNotice("youtube", "none");
  }

  private scheduleYoutubeMembers(): void {
    if (this.youtubeMembersTimer) clearTimeout(this.youtubeMembersTimer);
    const wait = nextOptionalWait(this.youtubeMembersRefused);
    if (wait === null || !this.youtubeMembersArmed) {
      this.youtubeMembersTimer = null;
      return;
    }
    const generation = this.youtubeMembersGeneration;
    const timer = setTimeout(() => {
      this.youtubeMembersTimer = null;
      if (generation !== this.youtubeMembersGeneration) return;
      void this.refreshYoutubeMembers();
    }, wait);
    timer.unref();
    this.youtubeMembersTimer = timer;
  }

  private async refreshYoutubeMembers(): Promise<void> {
    const generation = this.youtubeMembersGeneration;
    if (!this.youtubeMembersArmed || !this.youtubeOn() || this.youtubeMembersRefused) return;
    if (!scopeGranted(this.youtubeSend.scopes(), YOUTUBE_MEMBERS_SCOPE)) return;
    let stop = false;
    try {
      const read = await this.youtubeSend.channelMembers();
      if (generation !== this.youtubeMembersGeneration) return;
      if (!read || read.status === "skipped") {
        // A blocked meter spends nothing and is not a failed read.
      } else if (read.status === "ok") {
        this.youtubeMembersFailures = 0;
        this.setCountNotice("youtube", "none");
        this.log.info("youtube member count", optionalCountLog(read.count));
        this.pushLive({ type: "youtube-members", count: read.count });
      } else if (read.status === "retry") {
        this.noteOptionalFailure("youtube");
      } else if (read.status === "refused") {
        stop = true;
        this.youtubeMembersRefused = true;
        this.youtubeMembersFailures = 0;
        this.setCountNotice("youtube", "error");
        this.pushLive({ type: "youtube-members", clear: true });
        this.log.info("youtube member count", { status: "refused" });
      } else {
        this.youtubeMembersFailures = 0;
        this.setCountNotice("youtube", "error");
        this.pushLive({ type: "youtube-members", clear: true });
        this.log.info("youtube member count", { status: "absent" });
      }
    } catch (err) {
      if (generation !== this.youtubeMembersGeneration) return;
      this.noteOptionalFailure("youtube");
      this.log.error("youtube member count failed", { message: redactError(err) });
    }
    if (generation !== this.youtubeMembersGeneration) return;
    if (stop) this.youtubeMembersRefused = true;
    this.scheduleYoutubeMembers();
  }

  private noteOptionalFailure(which: "twitch" | "youtube"): void {
    if (which === "twitch") {
      this.twitchSubsFailures += 1;
      if (optionalFailuresClear(this.twitchSubsFailures)) {
        this.twitchSubsFailures = 0;
        this.setCountNotice("twitch", "none");
        this.pushLive({ type: "twitch-subs", clear: true });
      } else this.setCountNotice("twitch", "stale");
      return;
    }
    this.youtubeMembersFailures += 1;
    if (optionalFailuresClear(this.youtubeMembersFailures)) {
      this.youtubeMembersFailures = 0;
      this.setCountNotice("youtube", "none");
      this.pushLive({ type: "youtube-members", clear: true });
    } else this.setCountNotice("youtube", "stale");
  }

  private setCountNotice(which: "twitch" | "youtube", notice: OptionalCountNotice): void {
    if (this.countNotices[which] === notice) return;
    this.countNotices = { ...this.countNotices, [which]: notice };
    this.emit({ type: "optional-counts", notices: this.countNotices });
  }

  private moderationContext(): ModerationContext {
    const auth = this.auth.state();
    const settings = this.settings.load();
    const desk = this.youtubeSend.state();
    const ready = this.youtubeSend.sendReadiness();
    const channel = this.chatChannel();
    const sameLogin = Boolean(auth.login && channel && auth.login.toLowerCase() === channel);
    const twitch = isPlatformEnabled(settings.platforms, "twitch");
    const youtube = isPlatformEnabled(settings.platforms, "youtube");
    const kick = isPlatformEnabled(settings.platforms, "kick");
    const kickTokens = this.kick.snapshot();
    return {
      twitch: {
        loggedIn: twitch && auth.loggedIn,
        scopes: auth.scopes,
        login: auth.login,
        userId: auth.userId,
        channelLogin: channel,
        broadcasterId: this.roomId && /^\d+$/.test(this.roomId) ? this.roomId : sameLogin ? auth.userId : null,
      },
      youtube: {
        canModerate: youtube && ready.canSend && desk.connected,
        live: youtube && (this.status.youtube.state === "live" || Boolean(this.status.youtube.videoId)),
        channelId: settings.youtubeChannelId.trim(),
        accountChannelId: desk.channelId,
      },
      kick: {
        loggedIn: kick && Boolean(kickTokens.userId),
        scopes: this.kick.scopes(),
        userId: kickTokens.userId,
        broadcasterUserId: this.kick.broadcasterUserId() || kickTokens.userId,
      },
    };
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


  private async deleteMessage(message: ChatMessage): Promise<void> {
    if (message.platform === "twitch") {
      const user = this.requireUser();
      await this.helix.deleteChatMessage(await this.twitchBroadcasterId(), user.userId, message.id);
      return;
    }
    if (message.platform === "kick") {
      await this.kick.deleteMessage(message.id);
      return;
    }
    await this.youtubeSend.deleteLiveMessage(message.id);
  }


  private async banMessageUser(message: ChatMessage, seconds: number | null): Promise<void> {
    if (!message.authorId) throw new Error("This message has no user id.");
    if (message.platform === "twitch") {
      const user = this.requireUser();
      await this.helix.banUser(await this.twitchBroadcasterId(), user.userId, message.authorId, seconds, "");
      return;
    }
    if (message.platform === "kick") {
      if (seconds === null) await this.kick.banUser(message.authorId, "");
      else await this.kick.timeoutUser(message.authorId, seconds, "");
      return;
    }
    await this.youtubeSend.banLiveUser(message.authorId, seconds, this.status.youtube.videoId);
  }


  private async unbanMessageUser(message: ChatMessage): Promise<void> {
    if (!message.authorId) throw new Error("This message has no user id.");
    if (message.platform === "twitch") {
      const user = this.requireUser();
      await this.helix.unbanUser(await this.twitchBroadcasterId(), user.userId, message.authorId);
      return;
    }
    if (message.platform === "kick") {
      await this.kick.unbanUser(message.authorId);
      return;
    }
    await this.youtubeSend.unbanLiveUser(message.authorId);
  }


  private recordMod(message: ChatMessage, command: ModerationCommand): void {
    const action = command.action;
    const durationSeconds = action === "timeout" ? command.seconds ?? null : null;
    const actor = message.platform === "twitch"
      ? this.auth.state().login || "A moderator"
      : message.platform === "kick"
        ? this.kick.snapshot().account || "A moderator"
        : this.youtubeSend.state().account || "A moderator";
    const target = message.displayName || message.username;
    this.pushMod({
      id: `desk-${action}-${message.id}-${Date.now()}-${this.modSeq++}`,
      platform: message.platform,
      channel: message.channel,
      timestamp: Date.now(),
      action,
      actor,
      target,
      durationSeconds,
      reason: "",
      summary: describeDeskMod({ platform: message.platform, actor, target, action, durationSeconds }),
    });
  }

  rememberEventFrame(frame: EventSocketFrame): void {
    this.eventFrames.push(frame);
    if (this.eventFrames.length > MCP_RECENT_CAP) this.eventFrames.splice(0, this.eventFrames.length - MCP_RECENT_CAP);
  }

  recentEventFrames(): EventSocketFrame[] {
    return this.eventFrames.slice();
  }

  actionsState() {
    const disk = readActionsDisk(path.dirname(this.settings.file), this.host.files);
    const activity = this.actionRunner().activity();
    return { ...disk, paused: activity.paused, log: activity.log, allowPrivateHttp: readBrandEnvFlag("HOOK_PRIVATE_HTTP") };
  }

  actionsSetEnabled(enabled: boolean) {
    return writeActionsEnabled(path.dirname(this.settings.file), enabled, this.host.files).then(() => {
      if (enabled) this.actionRunner().clearBreaker();
      this.syncTips();
      this.syncLiveEventSources();
      return this.actionsState();
    });
  }

  /** Stream start, stream end, and Kick follow or subscription webhooks follow the actions switch. */
  private syncLiveEventSources(): void {
    this.notices.resync();
    this.kick.syncActionEvents();
    this.youtubeLiveWatch.poke();
  }

  actionsSave(rules: unknown) {
    if (!Array.isArray(rules)) throw new Error("Could not save actions.");
    return writeActionsRules(path.dirname(this.settings.file), rules, this.host.files).then(() => this.actionsState());
  }

  actionsPanic() {
    return this.actionsSetEnabled(false);
  }

  syncTips(): void {
    try {
      this.tipClient().sync();
    } catch (err) {
      this.log.error("tip relay skipped", { message: redactError(err) });
    }
  }

  stopTips(): void {
    this.tips?.stop();
  }

  private tipClient(): TipClient {
    if (this.tips) return this.tips;
    const dir = path.dirname(this.settings.file);
    this.tips = new TipClient({
      dir,
      relayUrl: () => readBrandEnv("KICK_RELAY_URL")?.trim() || this.settings.load().kickRelayUrl,
      relaySecret: () => loadKickRelay(dir, this.host.files).secret,
      actionsEnabled: () => actionsAreEnabled(dir, this.host.files),
      files: this.host.files,
      onTip: (event) => {
        this.actionRunner().offerStream(event);
        this.tips?.sync();
      },
      log: this.log,
    });
    return this.tips;
  }

  actionsSkip() {
    this.server.broadcast({ type: "overlay-alert-skip" }, "/ws/alerts");
  }

  actionsClear() {
    this.server.broadcast({ type: "overlay-alert-clear" }, "/ws/alerts");
  }

  /** Run one saved rule now. The client passes an id, not a rule body or a URL. */
  async triggerAction(ruleId: string): Promise<string> {
    const disk = readActionsDisk(path.dirname(this.settings.file), this.host.files);
    const rule = ruleForTrigger(disk.rules, ruleId);
    if (!rule) throw new Error("That action is not saved.");
    return this.actionsTest(rule);
  }

  postBotChat(text: string, platforms: ActionSayPlatform[]) {
    return this.postActionLine(text, platforms);
  }

  messageTarget(messageId: string): string {
    const message = this.bus.messages.find((item) => item.id === messageId);
    const name = message?.displayName || message?.username || "";
    const cleaned = name.replace(/^@+/, "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!cleaned || cleaned.length > 40 || cleaned.includes("://")) return "";
    return `@${cleaned}`;
  }

  async actionsTest(rule: unknown): Promise<string> {
    const plan = planEditorTest(editorRule(rule));
    if (plan.error) throw new Error(plan.error);
    let note = "";
    for (const step of plan.ops) {
      if (step.type === "sound") {
        try {
          await this.mustPlayActionSound({ path: step.path, volume: step.volume });
        } catch (err) {
          throw plainFileError(err);
        }
      }
      if (step.type === "alert") {
        if (step.path) {
          try {
            await this.mustShowAlertClip({
            path: step.path,
            volume: step.volume,
            durationMs: step.durationMs,
            title: step.title,
            user: "Test",
            amount: "",
            text: "",
            placement: alertClipKind(step.path) === "video" ? step.placement : undefined,
          });
          } catch (err) {
            throw plainFileError(err);
          }
        } else {
          this.server.broadcast(overlayAlertMessage({
            media: "",
            clip: "",
            volume: 0,
            durationMs: step.durationMs,
            title: step.title,
            user: "Test",
            amount: "",
            text: "",
          }), "/ws/alerts");
        }
      }
      if (step.type === "chat") await this.postActionLine(step.text, step.platforms);
      if (step.type === "tts") void this.host.chat?.inject({ platform: "twitch", user: "test", text: step.text });
      if (step.type === "webhook") {
        const result = await sendActionWebhook(
          { url: step.url, method: step.method, body: step.text },
          fetch,
          { allowPrivateHttp: readBrandEnvFlag("HOOK_PRIVATE_HTTP") },
        );
        if (!result.ok) throw new Error(result.message);
        note = result.message;
      }
    }
    return note;
  }

  askScreen(): AskScreen {
    return this.asks().screen();
  }

  askCreate(): Promise<AskScreen> {
    return this.asks().create();
  }

  askSave(profile: unknown): Promise<AskScreen> {
    return this.asks().save(profile);
  }

  askDelete(id: string): Promise<AskScreen> {
    return this.asks().delete(id);
  }

  askSetKey(id: string, key: string): Promise<AskScreen> {
    return this.asks().setKey(id, key);
  }

  askSetHook(id: string, secret: string): Promise<AskScreen> {
    return this.asks().setHook(id, secret);
  }

  askTest(id: string, question: string): Promise<AskScreen> {
    return this.asks().test(id, question);
  }

  askImportPreview(config: string, persona: string): AskImportView {
    return this.asks().importPreview(config, persona);
  }

  askImportAccept(): Promise<AskScreen> {
    return this.asks().importAccept();
  }

  askImportDiscard(): AskScreen {
    return this.asks().importDiscard();
  }

  private asks(): AskService {
    if (this.askDesk) return this.askDesk;
    const dir = path.dirname(this.settings.file);
    this.askDesk = new AskService({
      dir,
      now: () => Date.now(),
      random: () => Math.random(),
      live: () => liveRecord(this.host.chat?.liveValues() ?? {}),
      blockedWords: () => {
        const speech = this.host.chat?.readTts().blockedWords ?? [];
        const bot = this.host.bot?.snapshot().filters.blacklist.map((item) => item.word) ?? [];
        return [...speech, ...bot];
      },
      voices: () => this.host.chat?.ttsSpeakers() ?? [],
      fetchCompletion: fetchChatCompletion,
      speech: {
        speak: (clips: AskClip[], onDone: () => void) => {
          const chat = this.host.chat;
          if (!chat) {
            onDone();
            return;
          }
          chat.speakAsk(clips, onDone);
        },
      },
      chat: {
        post: async (text, platform) => {
          if (platform !== "twitch" && platform !== "youtube" && platform !== "kick") return;
          await this.postActionLine(text, [platform]);
        },
      },
      conflicts: (command) => this.askConflicts(command),
      seam: this.askBoard,
    });
    return this.askDesk;
  }

  private askOwns(message: ChatMessage): boolean {
    if (message.noticeKind || message.deleted) return false;
    if (message.platform !== "twitch" && message.platform !== "youtube" && message.platform !== "kick") return false;
    return this.asks().owns(message.plainText, message.platform);
  }

  private askOffer(message: ChatMessage): void {
    if (message.noticeKind || message.deleted) return;
    if (message.platform !== "twitch" && message.platform !== "youtube" && message.platform !== "kick") return;
    const botLogin = this.host.bot?.snapshot().botLogin ?? "";
    const echo = botLogin.length > 0 && message.username.toLowerCase() === botLogin.toLowerCase();
    const line: AskChatLine = {
      platform: message.platform,
      text: message.plainText,
      displayName: message.displayName,
      login: message.username,
      userId: message.authorId ?? "",
      roles: message.badges.map((badge) => badge.kind),
      echo,
    };
    void this.asks().offer(line).catch((err: unknown) => {
      this.log.error("ask failed", { message: redactError(err) });
    });
  }

  private askConflicts(command: string): { hooks: string[]; actions: string[] } {
    const name = command.trim().toLowerCase();
    if (!name) return { hooks: [], actions: [] };
    const hooks = (this.host.bot?.snapshot().hooks ?? [])
      .filter((hook) => hook.trigger.toLowerCase() === name)
      .map((hook) => hook.name);
    let actions: string[] = [];
    try {
      const disk = readActionsDisk(path.dirname(this.settings.file), this.host.files);
      actions = disk.rules.filter((rule) => rule.command.toLowerCase() === name).map((rule) => rule.name);
    } catch {
      actions = [];
    }
    return { hooks, actions };
  }

}

function liveRecord(values: Partial<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

function plainFileError(err: unknown): Error {
  const message = err instanceof Error ? err.message : "";
  if (message && !message.includes("/") && !message.includes("\\") && message.length < 160) return new Error(message);
  return new Error("That file could not be played.");
}

function alertClipSkipReason(message: string): string {
  if (/does not match its type/i.test(message)) return "not-media";
  if (/local audio, image, or video/i.test(message)) return "unsafe-path";
  if (/too large/i.test(message)) return "too-large";
  return "missing";
}

function soundSkipReason(message: string): string {
  if (/does not look like an audio file/i.test(message)) return "not-audio";
  if (/local audio/i.test(message)) return "unsafe-path";
  if (/empty or larger/i.test(message)) return "unreadable";
  return "missing";
}
