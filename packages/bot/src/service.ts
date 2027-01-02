import { readBrandEnv } from "../../../src/shared/brand.ts";
import { isYoutubeChannelId } from "../../../src/shared/values.ts";
import { EMPTY_FACTS, liveFlag, type BotPlatform } from "../../../src/shared/platform/bot-platform.ts";
import { targetsPlatform } from "../../../src/shared/platform/target.ts";
import type { NormalizedChatMessage } from "../../../src/shared/platform/types.ts";
import type { BotInvokeInput, BotInvokeOutcome, BotInvokeResult } from "../../../src/shared/bot-invoke.ts";
import {
  activePhase,
  advanceTimer,
  builtInEligibility,
  decideChat,
  elevationLeak,
  expandTemplate,
  portalBase,
  timerIsDue,
  timerMessage,
  type BotDecision,
  type ChannelFacts,
  type ChatLine,
  type CommandReport,
  type CommandReporter,
  type TimerPhase,
} from "./model.ts";
import { safeError } from "./errors.ts";
import { actionSaySkip, type ActionSayOne, type ActionSayPlatform, type ActionSayResult } from "./action-say.ts";
import { singleLine, syntheticTag } from "./bot-invoke.ts";
import { splitCommand } from "./values.ts";
import type { BotTokens, YoutubeBotTokens } from "./store.ts";
import { portalRedirectUri, youtubePublicRedirect } from "./public-url.ts";
import { BotChat } from "./bot-chat.ts";
import type { BotLoginPrompt, BotSnapshot, PlatformSection } from "../../../src/shared/bot-snapshot.ts";
import { VIA_DESK, type BotChange, type BotChangeEntry, type BotChangeVia } from "./change-log.ts";
import type { ModLogEntry } from "./model.ts";

export type { BotLoginPrompt, BotSnapshot, PlatformSection };

/** How many moderation log rows, and how many config change rows, the snapshot carries to the desk. */
const DESK_LOG_ROWS = 80;

export interface ChannelTokenBridge {
  loadTwitch(): BotTokens | null;
  saveTwitch(tokens: BotTokens): void | Promise<void>;
  loadYoutube(): YoutubeBotTokens | null;
  saveYoutube(tokens: YoutubeBotTokens): void | Promise<void>;
}

export class BotService extends BotChat {
  snapshot(portalPort: number): BotSnapshot {
    const base = portalBase(this.file.publicUrl, portalPort);
    const client = this.google();
    const twitch = this.registry.get("twitch");
    const youtube = this.registry.get("youtube");
    const active = twitch?.postingIdentity() ?? null;
    const twitchLive = twitch?.liveStatus();
    return {
      connected: Boolean(active && twitchLive?.connected),
      status: this.statusOverride ?? twitchLive?.detail ?? "Bot is idle.",
      botLogin: active?.login ?? null,
      channelLogin: this.file.channelLogin,
      broadcasterId: this.file.broadcasterId,
      portalUrl: `${base}/portal`,
      redirectUri: portalRedirectUri(this.file.publicUrl, portalPort),
      login: twitch?.loginPrompt() ?? null,
      commands: this.file.commands,
      timers: this.file.timers,
      filters: this.file.filters,
      quotes: this.file.quotes,
      thanks: this.file.thanks,
      shoutout: this.file.shoutout,
      hooks: this.file.hooks.map((hook) => ({ ...hook, secret: "", secretSet: hook.secret.length > 0 })),
      regulars: this.file.regulars,
      // The desk reads these five fields. What a moderation action read and left stays in the log itself.
      log: this.log.tail(DESK_LOG_ROWS, (entry) => ({ t: entry.t, action: entry.action, user: entry.user, text: entry.text, by: entry.by })),
      // The change record's fields as the desk needs them, trimmed the same
      // way: before/after can carry hook secrets and whole config objects, so
      // they stay in bot-changes.json and in the diagnostics export.
      changes: this.changes.tail(DESK_LOG_ROWS, (entry) => ({ t: entry.t, area: entry.area, op: entry.op, name: entry.name, via: entry.via })),
      seJwtSet: this.secrets.seJwt.length > 0,
      platforms: this.platformSections(),
      youtubeLogin: youtube?.loginPrompt() ?? null,
      youtubeRedirectUri: this.youtubeRedirect(),
      googleClientId: client.clientId,
      googleClientSecretSet: client.clientSecret.length > 0,
      googleClientFromEnv: Boolean(readBrandEnv("GOOGLE_CLIENT_ID")),
      youtubeApiPoll: this.file.youtubeApiPoll,
      portalModeratorWrites: this.file.portalModeratorWrites,
    };
  }

  /**
   * The portal's copy of the snapshot. A chat hook's URL is a credential: it
   * can post through the hook from anywhere. Only the portal copy blanks it
   * (the way `secret` is already blanked); the desk's own snapshot below keeps
   * the real URL so the owner can still edit the hook.
   */
  portalSnapshot(portalPort: number): BotSnapshot {
    const snapshot = this.snapshot(portalPort);
    return {
      ...snapshot,
      hooks: snapshot.hooks.map((hook) => ({
        ...hook,
        url: "",
        urlSet: hook.url.length > 0,
        secret: "",
        secretSet: hook.secretSet === true || hook.secret.length > 0,
      })),
    };
  }

  /** Portal moderators may author commands, timers, and filters only when the owner turned it on. */
  portalWritesAllowed(): boolean {
    return this.file.portalModeratorWrites;
  }

  /**
   * The moderation log, oldest first: every entry the bot keeps, with what
   * each moderation action read before it ran and what it left. The desk's
   * snapshot shows the last few rows without those two fields; the
   * diagnostics export reads them here.
   */
  modLog(): ModLogEntry[] {
    return this.log.entries();
  }

  /** The change record, oldest first: every config edit the bot keeps. The diagnostics export reads it here. */
  changeLog(): BotChangeEntry[] {
    return this.changes.entries();
  }

  /** Names and ids Stream Cleric posts as, so a message chime can ignore them. */

  alertPosters(): { selfNames: string[]; selfIds: string[]; botNames: string[]; botIds: string[] } {
    const selfNames: string[] = [];
    const selfIds: string[] = [];
    const botNames: string[] = [];
    const botIds: string[] = [];
    if (this.file.channelLogin) selfNames.push(this.file.channelLogin);
    if (this.file.broadcasterId) selfIds.push(this.file.broadcasterId);
    if (this.file.youtubeChannelId) selfIds.push(this.file.youtubeChannelId);
    const posting = this.activeTwitch();
    if (this.file.accounts.twitch === "bot" && posting) {
      botNames.push(posting.login);
      botIds.push(posting.userId);
    } else if (this.tokens) {
      botNames.push(this.tokens.login);
      botIds.push(this.tokens.userId);
    }
    const youtube = this.file.accounts.youtube === "bot" ? this.youtubeSession() : this.youtubeTokens;
    if (youtube) {
      if (youtube.title) botNames.push(youtube.title);
      botIds.push(youtube.channelId);
    }
    return { selfNames, selfIds, botNames, botIds };
  }


  setIdentity(patch: { channelLogin?: string; broadcasterId?: string; publicUrl?: string; youtubeChannelId?: string }): Promise<void> {
    const previousChannel = this.file.youtubeChannelId;
    if (typeof patch.channelLogin === "string") this.file.channelLogin = patch.channelLogin.trim().replace(/^#/, "").toLowerCase();
    if (typeof patch.broadcasterId === "string" && /^\d*$/.test(patch.broadcasterId)) this.file.broadcasterId = patch.broadcasterId;
    if (typeof patch.publicUrl === "string") this.file.publicUrl = patch.publicUrl.trim().replace(/\/$/, "").slice(0, 200);
    if (typeof patch.youtubeChannelId === "string") {
      const value = patch.youtubeChannelId.trim();
      this.file.youtubeChannelId = isYoutubeChannelId(value) || value === "" ? value : this.file.youtubeChannelId;
    }
    const pending = this.rememberConfig(this.file);
    if (this.platformAllowed("twitch") && this.registry.get("twitch")?.postingIdentity()) void this.connect();
    if (previousChannel !== this.file.youtubeChannelId && this.platformAllowed("youtube")) void this.registry.get("youtube")?.reconnect();
    return pending;
  }


  /** Choose which account posts, and whether YouTube chat is polled. A save that changes neither is not recorded. */
  setAccounts(patch: { twitch?: unknown; youtube?: unknown; youtubeApiPoll?: unknown }, via: BotChangeVia = VIA_DESK): Promise<void> {
    const twitch = patch.twitch === "channel" ? "channel" : patch.twitch === "bot" ? "bot" : this.file.accounts.twitch;
    const youtube = patch.youtube === "channel" ? "channel" : patch.youtube === "bot" ? "bot" : this.file.accounts.youtube;
    const youtubeApiPoll = typeof patch.youtubeApiPoll === "boolean" ? patch.youtubeApiPoll : this.file.youtubeApiPoll;
    const before = { twitch: this.file.accounts.twitch, youtube: this.file.accounts.youtube, youtubeApiPoll: this.file.youtubeApiPoll };
    const after = { twitch, youtube, youtubeApiPoll };
    const changes: BotChange[] =
      before.twitch === twitch && before.youtube === youtube && before.youtubeApiPoll === youtubeApiPoll
        ? []
        : [{ area: "accounts", op: "update", name: "posting accounts", before, after, via }];
    const pending = this.rememberConfig({ ...this.file, accounts: { twitch, youtube }, youtubeApiPoll }, changes);
    for (const platform of this.registry.list()) platform.setOptIn?.(youtubeApiPoll);
    this.statusOverride = null;
    if (patch.twitch !== undefined && this.platformAllowed("twitch")) void this.connect();
    if (patch.youtube !== undefined && this.platformAllowed("youtube")) void this.registry.get("youtube")?.reconnect();
    return pending;
  }


  ingestYoutube(message: NormalizedChatMessage): void {
    if (!this.platformAllowed("youtube")) return;
    this.registry.get("youtube")?.ingest?.(message);
  }


  noteYoutubeReader(ok: boolean): void {
    this.registry.get("youtube")?.noteReader?.(ok);
  }


  setYoutubeLive(input: { live: boolean; known?: boolean; title?: string; videoId?: string }): void {
    this.registry.get("youtube")?.setLive?.(input);
  }


  async startLogin(): Promise<void> {
    await this.registry.get("twitch")?.startAccountLogin();
  }


  cancelLogin(): void {
    this.registry.get("twitch")?.cancelAccountLogin();
  }


  logout(): void {
    this.registry.get("twitch")?.logoutAccount();
  }


  youtubeRedirect(): string {
    return youtubePublicRedirect(this.file.publicUrl);
  }

  /** The public HTTPS callback lands here. Loopback logins do not. */

  acceptYoutubeCallback(input: { code: string; state: string; error: string }): boolean {
    return this.registry.get("youtube")?.acceptLoginCallback?.(input) ?? false;
  }


  async startYoutubeLogin(): Promise<void> {
    await this.registry.get("youtube")?.startAccountLogin();
  }


  cancelYoutubeLogin(): void {
    this.registry.get("youtube")?.cancelAccountLogin();
  }


  logoutYoutube(): void {
    this.registry.get("youtube")?.logoutAccount();
  }


  async tick(): Promise<void> {
    if (this.stopped) return;
    const now = Date.now();
    const facts = (await this.registry.get("twitch")?.factsFor("")) ?? { ...EMPTY_FACTS };
    // This read refreshes the Twitch stream status, so the feed notices a
    // live/offline or title change even while chat is quiet.
    this.noteStreamState();
    let changed = false;
    const timers = [...this.file.timers];
    for (let index = 0; index < timers.length; index += 1) {
      let timer = timers[index];
      if (!timer) continue;
      const buckets = new Map<TimerPhase, BotPlatform[]>();
      for (const platform of this.registry.list()) {
        if (!this.platformAllowed(platform.id)) continue;
        if (!targetsPlatform(timer.platforms, platform.id)) continue;
        if (!platform.acceptsTimers()) continue;
        const live = liveFlag(platform.liveStatus());
        const phase = activePhase(timer, live);
        if (!phase || !timerIsDue(timer, now, phase)) continue;
        const list = buckets.get(phase) ?? [];
        list.push(platform);
        buckets.set(phase, list);
      }
      for (const phase of ["live", "offline"] as const) {
        const targets = buckets.get(phase);
        if (!targets || targets.length === 0) continue;
        const text = expandTemplate(timerMessage(timer), { user: "chat", touser: "", count: "0", randomPool: "", facts });
        if (!text.trim()) continue;
        for (const platform of targets) {
          try {
            await this.say(platform, text);
          } catch (err) {
            this.pushLog({ t: now, action: "error", user: "", text: safeError(err), by: platform.id });
          }
        }
        timer = advanceTimer(timer, now, phase);
        changed = true;
        this.pushLog({ t: now, action: "timer", user: "", text: `${timer.name} (${phase})`, by: "bot" });
      }
      timers[index] = timer;
    }
    if (!changed) return;
    await this.rememberConfig({ ...this.file, timers });
  }


  stop(): void {
    this.stopped = true;
    if (this.giftTimer) clearTimeout(this.giftTimer);
    this.giftTimer = null;
    // Rows pushed in this turn have not been handed to the store yet. Save them now, before the durable writes are flushed.
    void this.log.save();
    void this.changes.save();
    for (const platform of this.registry.list()) {
      platform.cancelAccountLogin();
      void platform.disconnect();
    }
  }

  /** Opens every registered platform. Twitch no-ops until it has a posting account. */

  async openPlatforms(): Promise<void> {
    if (this.stopped) return;
    for (const platform of this.registry.list()) {
      if (this.platformAllowed(platform.id)) await platform.open();
    }
    this.noteStreamState();
  }


  async connect(): Promise<void> {
    await this.registry.get("twitch")?.open();
  }


  async connectYoutube(): Promise<void> {
    await this.registry.get("youtube")?.open();
  }

  /** Close and open one platform again. Tokens stay. A platform that is off stays closed. */
  async reconnectPlatform(id: string): Promise<void> {
    const platform = this.registry.get(id);
    if (!platform || this.stopped) return;
    if (!this.platformAllowed(id)) {
      platform.cancelAccountLogin();
      await platform.disconnect();
      this.noteStreamState();
      return;
    }
    await platform.reconnect();
    this.noteStreamState();
  }



  /** Chat thank-you for one stream event. The alert row owns the wording. */
  postEventThank(platform: string, text: string): void {
    const id = platform === "youtube" ? "youtube" : platform === "kick" ? "kick" : "twitch";
    void this.postBot(id, text);
  }

  /** Posts one action line through the bot account. Never uses the desk's signed-in chat. */
  async postActionChat(text: string, platforms: readonly ActionSayPlatform[]): Promise<ActionSayResult> {
    const results: ActionSayOne[] = [];
    for (const platformId of platforms) {
      results.push(await this.postActionOn(platformId, text));
    }
    return { results };
  }

  /**
   * Run one bot command through the engine as the account the bot posts as
   * (#580). The line is built here and carries the posting account's own id
   * and no roles: it runs what a viewer's line would run, and its reply posts
   * under the account the bot is set to post as on that platform, which can
   * be the channel's own account.
   *
   * The engine decides, and its own account of what became of the line is
   * the answer. Only a bot that could not take the line at all answers with
   * a reason instead. Nothing here throws for a command the engine decided.
   *
   * `by` is the calling assistant's label, already scrubbed by the desk. It
   * is scrubbed again and signs every bot-log row this attempt writes. It is
   * never taken from the command or its argument.
   */
  async invokeCommand(input: BotInvokeInput): Promise<BotInvokeResult> {
    const platformId = input.platform;
    if (this.stopped) return { ok: false, reason: "bot-stopped" };
    if (!this.platformAllowed(platformId)) return { ok: false, reason: "platform-off" };
    const platform = this.registry.get(platformId);
    if (!platform || !platform.capabilities.send) return { ok: false, reason: "cannot-send" };
    const identity = platform.postingIdentity();
    if (!identity) return { ok: false, reason: "no-account" };
    if (platformId === "twitch" && !this.file.broadcasterId) return { ok: false, reason: "cannot-send" };

    const tag = syntheticTag(input.by);
    // The line is built the way the engine would read it from chat. The argument is kept to one line whatever a direct caller sends.
    const args = singleLine(input.args).trim();
    const parsed = splitCommand(`!${input.command}${args ? ` ${args}` : ""}`);
    const asked = parsed?.name ?? "";
    const chatters = this.recentChatterNames(Date.now());
    const finish = (outcome: BotInvokeOutcome): BotInvokeResult => {
      // The row says the outcome and, where there is one, the reason: the time left, the level needed, why it is not a level refusal, or the filter.
      const notes: string[] = [];
      if (outcome.remainingSec !== undefined) notes.push(`${outcome.remainingSec}s left (${outcome.cooldown ?? "global"})`);
      if (outcome.needs !== undefined) notes.push(`needs ${outcome.needs}`);
      if (outcome.reason === "excluded-moderation") notes.push("a moderation command, which this door never runs");
      if (outcome.filter !== undefined) notes.push(`chat filter: ${outcome.filter}`);
      if (outcome.outcome === "engine-error") notes.push(safeError(new Error(outcome.detail ?? "The engine did not say what went wrong.")));
      const note = notes.length > 0 ? ` — ${notes.join("; ")}` : "";
      this.pushLog({
        t: Date.now(),
        action: "invoke",
        user: identity.login,
        text: `${outcome.outcome} !${outcome.command}${args ? ` ${args.slice(0, 80)}` : ""}${note}`.slice(0, 400),
        by: tag,
      });
      return { ok: true, outcome };
    };
    const failed = (detail: string): BotInvokeResult => finish({ outcome: "engine-error", platform: platformId, command: asked, detail });

    // A built-in on a moderation path is refused here, before the engine sees
    // the line. That holds whatever level the sender would have had, and for a
    // name the engine's folding turns into one of these.
    if (builtInEligibility(asked) === "moderation-path") {
      return finish({ outcome: "permission-refused", platform: platformId, command: asked, reason: "excluded-moderation" });
    }

    const line: ChatLine = {
      // No platform message is behind this line. Nothing reads the id unless a decision moderates, which this door never runs.
      messageId: "synthetic-invoke",
      userId: identity.userId,
      login: identity.login,
      displayName: identity.login,
      text: `!${input.command}${args ? ` ${args}` : ""}`,
      // No roles: no tier comes from the bot's or the channel's real standing.
      roles: [],
    };
    const reports: CommandReport[] = [];
    const report: CommandReporter = (item) => {
      reports.push(item);
    };
    const now = Date.now();
    let decision: BotDecision;
    let facts: ChannelFacts;
    try {
      facts = await platform.factsFor(line.userId);
      decision = decideChat(this.file, this.memory, line, now, facts, identity.userId, platformId, {
        chatters,
        origin: "synthetic",
        filters: "check-only-refuse",
        report,
      });
    } catch (err) {
      return failed(`The bot could not decide the command: ${safeError(err)}`);
    }
    // The gate before anything is acted on. A decision that moderates, grants
    // a link permit, or changes the quotes is not one a viewer's line can
    // produce; none of it is run, and a permit is taken back at once.
    const leak = elevationLeak(decision, this.memory);
    if (leak) return failed(`The engine answered with something a viewer's line cannot produce (${leak}), so nothing was run.`);
    let settled: { decision: BotDecision; failure: string | null };
    try {
      settled = await this.gateShoutoutFollow(platform, decision, line, now, facts, identity.userId, platformId, chatters, { tag, report });
    } catch (err) {
      return failed(`The bot could not finish the shoutout's follow check: ${safeError(err)}`);
    }
    decision = settled.decision;
    // The follow check may have decided the line again; that decision passes the same gate.
    const retryLeak = elevationLeak(decision, this.memory);
    if (retryLeak) return failed(`The engine answered with something a viewer's line cannot produce (${retryLeak}), so nothing was run.`);
    if (settled.failure) return failed(settled.failure);

    let sent: string[] = [];
    let sendFailure: string | null = null;
    try {
      await this.settle(platform, decision, line, tag);
      const posted = await this.execute(platform, decision, line, tag);
      sent = posted.sent;
      sendFailure = posted.failure;
    } catch (err) {
      return failed(`The command ran but the bot could not finish it: ${safeError(err)}`);
    }
    // The attempt is the last decision the engine made for it. A follower-gate
    // retry decides the line a second time, and that later answer is the one
    // that was acted on.
    const last = reports[reports.length - 1];
    if (!last) return failed("The engine did not say what became of the command.");
    if (last.outcome === "fired" && sendFailure) return failed(`The reply did not post: ${sendFailure}`);
    if (last.outcome === "fired") {
      return finish({ outcome: "fired", platform: platformId, command: last.command, ...(last.kind ? { kind: last.kind } : {}), sent });
    }
    if (last.outcome === "on-cooldown") {
      return finish({
        outcome: "on-cooldown",
        platform: platformId,
        command: last.command,
        remainingSec: Math.max(1, Math.ceil((last.remainingMs ?? 0) / 1000)),
        cooldown: last.bucket ?? "global",
      });
    }
    if (last.outcome === "permission-refused") {
      return finish({ outcome: "permission-refused", platform: platformId, command: last.command, ...(last.needs ? { needs: last.needs } : {}) });
    }
    if (last.outcome === "filter-refused") {
      return finish({ outcome: "filter-refused", platform: platformId, command: last.command, ...(last.filter ? { filter: last.filter } : {}) });
    }
    return finish({ outcome: last.outcome, platform: platformId, command: last.command });
  }

  private async postActionOn(platformId: ActionSayPlatform, text: string): Promise<ActionSayOne> {
    const blank = (reason: ActionSayOne["reason"], detail = ""): ActionSayOne => ({
      platform: platformId, posted: false, reason, detail, sentText: "",
    });
    if (this.stopped) return blank("bot-stopped");
    const platform = this.registry.get(platformId);
    if (!this.platformAllowed(platformId)) return blank("platform-off");
    if (!platform || !platform.capabilities.send) return blank("cannot-send");
    if (!platform.postingIdentity()) return blank("no-account");
    if (platformId === "twitch" && !this.file.broadcasterId) return blank("cannot-send");
    const skip = actionSaySkip(platformId, text);
    if (skip) return skip;
    const line = text.replace(/\r/g, "").trim();
    try {
      await this.say(platform, line);
      return { platform: platformId, posted: true, reason: "", detail: "", sentText: line };
    } catch (err) {
      const detail = safeError(err);
      if (/not live/i.test(detail)) return blank("not-live", detail);
      return blank("error", detail);
    }
  }

  protected platformSections(): PlatformSection[] {
    return this.registry.list().filter((platform) => this.platformAllowed(platform.id)).map((platform) => ({
      id: platform.id,
      label: platform.label,
      ...platform.accountCard(),
      capabilities: platform.capabilities,
    }));
  }

  /**
   * A built-in command copies the sender's id into the decision, then names the real target.
   * When those two people differ, the named login is the one to act on.
   */
}
