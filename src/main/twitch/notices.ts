import { TWITCH_EVENTSUB_URL } from "../../shared/eventsub-url";
import { parseEventSubEnvelope } from "../../shared/eventsub";
import { applyWordEmotes, type WordEmote } from "../../shared/word-emotes";
import { filterWordEmotes, type EmoteFlags, type FeedToggles } from "../../shared/feed-toggles";
import { readChannelUpdate } from "../../shared/live-feed";
import {
  chatFromCheer,
  chatFromFollow,
  chatFromNotification,
  chatFromStreamStatus,
  modActionFromModerate,
  modActionFromUnbanResolution,
  modActionFromWarningAcknowledge,
  modActionFromWarningSend,
  shieldModeFromEvent,
  unbanRequestFromCreate,
  unbanResolutionFromEvent,
} from "../../shared/parsers/eventsub-events";
import { BITS_READ_SCOPE, CHARITY_SCOPE, GOALS_SCOPE, HYPE_TRAIN_SCOPE, MODERATE_READ_SCOPES, UNBAN_REQUESTS_READ_SCOPE, WARNINGS_READ_SCOPE } from "../../shared/scopes";
import type { AlertSubscriptions } from "../../shared/alerts";
import { eventFromCharity, eventFromGoalBegin, eventFromGoalEnd, eventFromHypeBegin, hypeProgress, type StreamEvent } from "../../shared/stream-event";
import { hypeTrainView, noteHypeBegin, noteHypeEnd, noteHypeProgress, type HypeTrainState, type HypeTrainView } from "../../shared/hype-train";
import { redactError } from "../../shared/redact";
import type { ChatMessage, ModAction } from "../../shared/types";
import { UNBAN_REQUESTS_MANAGE_SCOPE, type UnbanRequest } from "../../shared/unban-requests";
import { SHIELD_MODE_MANAGE_SCOPE, SHIELD_MODE_READ_SCOPE } from "../../shared/chat-settings";
import { EventSubSocket } from "./eventsub-socket";

/** Twitch can replay a notification on reconnect. Keep ids long enough to cover a session. */
const NOTICE_DEDUPE_MS = 10 * 60_000;
const NOTICE_DEDUPE_MAX = 1_000;

/**
 * One EventSub socket for the private mod log, chat notices, and follows.
 * Channel point redeems stay on the redeem engine's own socket.
 */
export class NoticeSocket {
  private readonly socket: EventSubSocket;
  private channelKey = "";
  private hypeTrains: HypeTrainState[] = [];
  private hypeCurrent: string | null = null;
  private lastHypeKey = "";
  /** EventSub message ids already processed, so a redelivery cannot re-enter the pipeline. */
  private readonly seenMessageIds = new Map<string, number>();

  constructor(
    private readonly deps: {
      auth: () => { userId: string | null; login: string | null; scopes: string[] };
      channel: () => string;
      feed: () => FeedToggles;
      broadcasterId: (login: string) => Promise<string>;
      subscribe: (type: string, version: string, condition: Record<string, string>, sessionId: string) => Promise<void>;
      emotes: () => ReadonlyMap<string, WordEmote>;
      onChat: (message: ChatMessage) => void;
      onModAction: (action: ModAction) => void;
      onScopeProblem: (text: string) => void;
      /** True only after channel.cheer version 1 is subscribed. IRC cheers are the source until then. */
      onCheerActive?: (active: boolean) => void;
      /** stream.online and stream.offline are subscribed while actions are on, or a stream alert is on. */
      actionsEnabled?: () => boolean;
      /** channel.update is subscribed only while a layout file is on. It needs no new scope. */
      layoutActive?: () => boolean;
      /** Goals and charity. Subscribed while an alert for them is on, even if actions are off. Hype Train is separate: it is tracked whenever its scope is granted. */
      alertSubs?: () => AlertSubscriptions;
      onStreamEvent?: (event: StreamEvent) => void;
      /** The live Hype Train read for the dashboard. Fires on change only; alerts stay the alert engine's business. */
      onHypeTrain?: (view: HypeTrainView | null) => void;
      /** Unban requests for the Bot panel queue: a create adds a row. */
      onUnbanRequest?: (request: UnbanRequest) => void;
      /** A resolution removes the row; the mod action is the log's row for a moderator's decision, null for a withdrawal. */
      onUnbanRequestResolved?: (resolution: { id: string; status: string }, action: ModAction | null) => void;
      /** Shield Mode flipped somewhere: who did it and when, so the pane's read stays honest. */
      onShieldMode?: (update: { active: boolean; moderatorName: string; at: number }) => void;
      /** Fires once a welcome's subscriptions are in, so the runtime can seed Helix-backed state like the unban queue. */
      onSubscribed?: () => void;
      onChannelUpdate?: (update: { title: string; category: string }) => void;
      log: { info: (message: string, extra?: Record<string, unknown>) => void; error: (message: string, extra?: Record<string, unknown>) => void };
    },
  ) {
    this.socket = new EventSubSocket({
      onMessage: (raw) => this.onMessage(raw),
      log: deps.log,
      socketError: "notice eventsub socket error",
      keepaliveMissed: "notice eventsub keepalive missed",
      welcomeMissed: "notice eventsub welcome never arrived",
    });
  }

  start(): void {
    if (!this.socket.isStopped()) return;
    const auth = this.deps.auth();
    if (!auth.userId) return;
    this.channelKey = this.deps.channel();
    this.socket.start();
  }

  stop(): void {
    this.socket.stop();
    this.deps.onCheerActive?.(false);
    this.hypeCurrent = null;
    this.emitHypeTrain();
  }

  private emitHypeTrain(): void {
    const view = hypeTrainView(this.hypeTrains, this.hypeCurrent);
    const key = view ? `${view.id}:${view.level}:${view.record}:${view.allTimeHigh}` : "";
    if (key === this.lastHypeKey) return;
    this.lastHypeKey = key;
    this.deps.onHypeTrain?.(view);
  }

  /**
   * Open a new session so the welcome handler subscribes again.
   * Used when actions turn on or off, which adds or drops stream start and end.
   */
  resync(): void {
    if (this.socket.isStopped()) return;
    this.socket.open(TWITCH_EVENTSUB_URL);
  }

  /** Reconnect when the chat channel changes so conditions follow that channel. */
  retarget(): void {
    const next = this.deps.channel();
    if (next === this.channelKey && !this.socket.isStopped()) return;
    if (next !== this.channelKey) {
      // The old channel's train is not the new channel's: clear it the way
      // stop() clears the current train, and publish the cleared state.
      this.hypeTrains = [];
      this.hypeCurrent = null;
      this.emitHypeTrain();
    }
    this.channelKey = next;
    if (this.socket.isStopped()) return;
    this.socket.open(TWITCH_EVENTSUB_URL);
  }

  private async onMessage(raw: string): Promise<void> {
    const frame = parseEventSubEnvelope(raw);
    if (frame.type === "welcome") {
      this.socket.setKeepaliveSeconds(frame.keepaliveSeconds);
      this.socket.arm();
      if (frame.sessionId) await this.subscribeAll(frame.sessionId);
      return;
    }
    if (frame.type === "keepalive") {
      this.socket.arm();
      return;
    }
    if (frame.type === "reconnect") {
      this.socket.open(frame.url);
      return;
    }
    if (frame.type === "revocation") {
      this.deps.onScopeProblem("Twitch revoked a chat or moderation subscription. Log in again to grant it.");
      return;
    }
    if (frame.type !== "notification") return;
    this.socket.arm();
    if (frame.messageId && this.duplicateNotification(frame.messageId)) {
      this.deps.log.info("eventsub notification duplicate dropped", { messageId: frame.messageId, type: frame.subscriptionType });
      return;
    }
    const type = frame.subscriptionType;
    const body = frame.body;
    const channel = this.deps.channel();
    if (type === "channel.moderate") {
      const action = modActionFromModerate(body);
      if (action) this.deps.onModAction(action);
      return;
    }
    if (type === "channel.warning.send") {
      const action = modActionFromWarningSend(body);
      if (action) this.deps.onModAction(action);
      return;
    }
    if (type === "channel.warning.acknowledge") {
      const action = modActionFromWarningAcknowledge(body);
      if (action) this.deps.onModAction(action);
      return;
    }
    if (type === "channel.unban_request.create") {
      const request = unbanRequestFromCreate(body);
      if (request) this.deps.onUnbanRequest?.(request);
      return;
    }
    if (type === "channel.unban_request.resolve") {
      const resolution = unbanResolutionFromEvent(body);
      if (resolution) this.deps.onUnbanRequestResolved?.(resolution, modActionFromUnbanResolution(body));
      return;
    }
    if (type === "channel.shield_mode.begin" || type === "channel.shield_mode.end") {
      const update = shieldModeFromEvent(body, type);
      if (update) this.deps.onShieldMode?.(update);
      return;
    }
    if (type === "channel.follow") {
      const message = chatFromFollow(body, channel);
      if (message) this.deps.onChat(message);
      return;
    }
    if (type === "channel.cheer") {
      const message = chatFromCheer(body, channel);
      if (message) {
        this.deps.log.info("cheer event received", { user: message.displayName, eventId: message.id, bits: message.amount });
        this.deps.onChat(message);
      }
      return;
    }
    if (type === "stream.online" || type === "stream.offline") {
      const message = chatFromStreamStatus(body, type, channel);
      if (message) this.deps.onChat(message);
      return;
    }
    if (type === "channel.update") {
      const update = readChannelUpdate(body);
      if (update) this.deps.onChannelUpdate?.(update);
      return;
    }
    if (type === "channel.hype_train.begin") {
      const event = eventFromHypeBegin(body);
      if (!event) return;
      this.deps.onStreamEvent?.(event);
      const noted = noteHypeBegin(this.hypeTrains, event);
      this.hypeTrains = noted.trains;
      this.hypeCurrent = event.sourceId;
      this.emitHypeTrain();
      if (noted.record) this.deps.onStreamEvent?.(noted.record);
      return;
    }
    if (type === "channel.hype_train.progress") {
      const progress = hypeProgress(body);
      if (!progress) return;
      const noted = noteHypeProgress(this.hypeTrains, progress.id, progress.level, Date.now(), progress.allTimeHighLevel ?? null);
      this.hypeTrains = noted.trains;
      if (!this.hypeCurrent) this.hypeCurrent = progress.id;
      this.emitHypeTrain();
      if (noted.record) this.deps.onStreamEvent?.(noted.record);
      return;
    }
    if (type === "channel.hype_train.end") {
      const ended = hypeProgress(body);
      if (ended) {
        this.hypeTrains = noteHypeEnd(this.hypeTrains, ended.id);
        if (this.hypeCurrent === ended.id) this.hypeCurrent = null;
        this.emitHypeTrain();
      }
      return;
    }
    if (type === "channel.goal.begin") {
      const event = eventFromGoalBegin(body);
      if (event) this.deps.onStreamEvent?.(event);
      return;
    }
    if (type === "channel.goal.end") {
      const event = eventFromGoalEnd(body);
      if (event) this.deps.onStreamEvent?.(event);
      return;
    }
    if (type === "channel.charity_campaign.donate") {
      const event = eventFromCharity(body);
      if (event) this.deps.onStreamEvent?.(event);
      return;
    }
    if (type === "channel.chat.notification") {
      const message = chatFromNotification(body, channel);
      if (!message) return;
      const flags: EmoteFlags = this.deps.feed().emotes;
      this.deps.onChat({
        ...message,
        segments: applyWordEmotes(message.segments, filterWordEmotes(this.deps.emotes(), flags)),
      });
    }
  }

  /** True when this EventSub message id was already handled. Prunes ids older than ten minutes. */
  private duplicateNotification(messageId: string, now = Date.now()): boolean {
    for (const [id, at] of this.seenMessageIds) {
      if (now - at > NOTICE_DEDUPE_MS) this.seenMessageIds.delete(id);
    }
    if (this.seenMessageIds.has(messageId)) return true;
    this.seenMessageIds.set(messageId, now);
    while (this.seenMessageIds.size > NOTICE_DEDUPE_MAX) {
      const oldest = this.seenMessageIds.keys().next().value;
      if (oldest === undefined) break;
      this.seenMessageIds.delete(oldest);
    }
    return false;
  }

  private async subscribeAll(sessionId: string): Promise<void> {
    const auth = this.deps.auth();
    if (!auth.userId) return;
    const login = (this.deps.channel() || auth.login || "").toLowerCase();
    let broadcasterId = auth.userId;
    if (login && login !== (auth.login || "").toLowerCase()) {
      try {
        broadcasterId = await this.deps.broadcasterId(login);
      } catch (err) {
        this.deps.log.error("notice channel lookup failed", { message: redactError(err) });
        this.deps.onCheerActive?.(false);
        return;
      }
    }
    const granted = new Set(auth.scopes);
    const missing: string[] = [];
    const missingMod = MODERATE_READ_SCOPES.filter((scope) => !granted.has(scope));
    if (missingMod.length > 0) missing.push("the moderator read scopes for the private mod log");
    if (!granted.has("user:read:chat")) missing.push("user:read:chat for watch streaks, mod anniversaries, and EventSub notices");
    if (!granted.has("moderator:read:followers")) missing.push("moderator:read:followers for new follows");
    if (!granted.has(BITS_READ_SCOPE)) missing.push("bits:read for cheer events");
    if (missing.length > 0) {
      this.deps.onScopeProblem(`Log in again to grant ${missing.join("; ")}. Chat keeps working until you do.`);
    }
    // Each topic is gated on the scope(s) it genuinely needs, so a token
    // missing one scope degrades only its own feature. channel.moderate v2
    // is the exception: Twitch rejects it unless every moderator read scope
    // is present (see scopes.ts).
    if (missingMod.length === 0) {
      await this.trySubscribe(
        "channel.moderate",
        "2",
        { broadcaster_user_id: broadcasterId, moderator_user_id: auth.userId },
        sessionId,
        "Log in again to grant moderator read scopes. The private mod log needs them.",
      );
    } else {
      this.deps.log.info("eventsub topic skipped: missing scopes", { type: "channel.moderate", feature: "private mod log", missingScopes: missingMod.join(", ") });
    }
    // Warnings need only moderator:read:warnings. channel.moderate also
    // carries a warn action; the mod log dedupes the two reports of one
    // warning. Acknowledgements arrive only on their own topic.
    if (granted.has(WARNINGS_READ_SCOPE)) {
      await this.trySubscribe(
        "channel.warning.send",
        "1",
        { broadcaster_user_id: broadcasterId, moderator_user_id: auth.userId },
        sessionId,
        "Log in again to grant moderator:read:warnings. The private mod log needs it for warnings.",
      );
      await this.trySubscribe(
        "channel.warning.acknowledge",
        "1",
        { broadcaster_user_id: broadcasterId, moderator_user_id: auth.userId },
        sessionId,
        "Log in again to grant moderator:read:warnings. The private mod log needs it for warnings.",
      );
    } else {
      this.deps.log.info("eventsub topic skipped: missing scope", { type: "channel.warning.send", feature: "warning notices", missingScope: WARNINGS_READ_SCOPE });
    }
    // Unban requests: the read or the manage unban-requests scope satisfies
    // both topics (the same pair the Helix queue seed in runtime-core accepts).
    if (granted.has(UNBAN_REQUESTS_READ_SCOPE) || granted.has(UNBAN_REQUESTS_MANAGE_SCOPE)) {
      await this.trySubscribe(
        "channel.unban_request.create",
        "1",
        { broadcaster_user_id: broadcasterId, moderator_user_id: auth.userId },
        sessionId,
        "Log in again to grant moderator:read:unban_requests. The unban request queue needs it.",
      );
      await this.trySubscribe(
        "channel.unban_request.resolve",
        "1",
        { broadcaster_user_id: broadcasterId, moderator_user_id: auth.userId },
        sessionId,
        "Log in again to grant moderator:read:unban_requests. The unban request queue needs it.",
      );
    } else {
      this.deps.log.info("eventsub topic skipped: missing scope", { type: "channel.unban_request.create", feature: "unban request queue", missingScope: UNBAN_REQUESTS_READ_SCOPE });
    }
    if (granted.has("user:read:chat")) {
      await this.trySubscribe(
        "channel.chat.notification",
        "1",
        { broadcaster_user_id: broadcasterId, user_id: auth.userId },
        sessionId,
        "Log in again to grant user:read:chat so subs, raids, watch streaks, and mod anniversaries can arrive.",
      );
    }
    if (granted.has("moderator:read:followers")) {
      await this.trySubscribe(
        "channel.follow",
        "2",
        { broadcaster_user_id: broadcasterId, moderator_user_id: auth.userId },
        sessionId,
        "Log in again to grant moderator:read:followers so new follows show in chat.",
      );
    }
    const cheer = granted.has(BITS_READ_SCOPE)
      ? await this.trySubscribe(
          "channel.cheer",
          "1",
          { broadcaster_user_id: broadcasterId },
          sessionId,
          "Log in again to grant bits:read so cheers can arrive from EventSub.",
        )
      : false;
    this.deps.onCheerActive?.(cheer);
    if (this.deps.layoutActive?.() === true) {
      await this.trySubscribe(
        "channel.update",
        "2",
        { broadcaster_user_id: broadcasterId },
        sessionId,
        "Twitch did not subscribe to channel updates. The category still refreshes on the minute poll.",
      );
    }
    const alerts = this.deps.alertSubs?.() ?? { hype: false, goals: false, charity: false, kick: false, stream: false, tip: false };
    // Hype Train state is tracked whenever the scope is granted, whether or not a hype alert is on:
    // the dashboard indicator reads it, and whether an alert fires stays the alert engine's call.
    // Without the scope there is nothing to subscribe and nothing to nag about here — the accounts
    // screen already flags the re-login that would grant it.
    if (granted.has(HYPE_TRAIN_SCOPE)) {
      await this.trySubscribe("channel.hype_train.begin", "2", { broadcaster_user_id: broadcasterId }, sessionId, "Log in again to grant channel:read:hype_train so Hype Train updates can arrive.");
      await this.trySubscribe("channel.hype_train.progress", "2", { broadcaster_user_id: broadcasterId }, sessionId, "Log in again to grant channel:read:hype_train so Hype Train updates can arrive.");
      await this.trySubscribe("channel.hype_train.end", "2", { broadcaster_user_id: broadcasterId }, sessionId, "Log in again to grant channel:read:hype_train so Hype Train updates can arrive.");
    }
    if (alerts.goals) {
      if (granted.has(GOALS_SCOPE)) {
        await this.trySubscribe("channel.goal.begin", "1", { broadcaster_user_id: broadcasterId }, sessionId, "Log in again to grant channel:read:goals so goal alerts can arrive.");
        await this.trySubscribe("channel.goal.end", "1", { broadcaster_user_id: broadcasterId }, sessionId, "Log in again to grant channel:read:goals so goal alerts can arrive.");
      } else {
        this.deps.onScopeProblem("Log in again to grant channel:read:goals so goal alerts can arrive.");
      }
    }
    if (alerts.charity) {
      if (granted.has(CHARITY_SCOPE)) {
        await this.trySubscribe("channel.charity_campaign.donate", "1", { broadcaster_user_id: broadcasterId }, sessionId, "Log in again to grant channel:read:charity so charity alerts can arrive.");
      } else {
        this.deps.onScopeProblem("Log in again to grant channel:read:charity so charity alerts can arrive.");
      }
    }
    if (this.deps.actionsEnabled?.() === true || alerts.stream) {
      await this.trySubscribe(
        "stream.online",
        "1",
        { broadcaster_user_id: broadcasterId },
        sessionId,
        "Twitch did not subscribe to stream start. Other notices keep working.",
      );
      await this.trySubscribe(
        "stream.offline",
        "1",
        { broadcaster_user_id: broadcasterId },
        sessionId,
        "Twitch did not subscribe to stream end. Other notices keep working.",
      );
    }
    // Shield Mode topics take the read or the manage shield scope; the
    // manage scope is the one current logins carry.
    if (granted.has(SHIELD_MODE_READ_SCOPE) || granted.has(SHIELD_MODE_MANAGE_SCOPE)) {
      await this.trySubscribe(
        "channel.shield_mode.begin",
        "1",
        { broadcaster_user_id: broadcasterId, moderator_user_id: auth.userId },
        sessionId,
        "Log in again to grant moderator:manage:shield_mode so Shield Mode changes can arrive.",
      );
      await this.trySubscribe(
        "channel.shield_mode.end",
        "1",
        { broadcaster_user_id: broadcasterId, moderator_user_id: auth.userId },
        sessionId,
        "Log in again to grant moderator:manage:shield_mode so Shield Mode changes can arrive.",
      );
    }
    this.deps.onSubscribed?.();
  }

  private async trySubscribe(
    type: string,
    version: string,
    condition: Record<string, string>,
    sessionId: string,
    failure: string,
  ): Promise<boolean> {
    try {
      await this.deps.subscribe(type, version, condition, sessionId);
      this.deps.log.info("eventsub subscription ready", { type });
      return true;
    } catch (err) {
      const message = redactError(err);
      if (/409|already exists/i.test(message)) return true;
      this.deps.log.error("eventsub subscribe failed", { type, message });
      this.deps.onScopeProblem(/403|scope|auth/i.test(message) ? failure : message);
      return false;
    }
  }

}
