import { EMPTY_FACTS, liveFlag, type BotPlatform } from "../../../src/shared/platform/bot-platform.ts";
import { targetsPlatform } from "../../../src/shared/platform/target.ts";
import type { ChatPlatform, NormalizedChatMessage } from "../../../src/shared/platform/types.ts";
import { FOLLOW_SCOPE_MESSAGE, FOLLOW_UNKNOWN_MESSAGE, shoutoutFollowDecision } from "../../../src/shared/shoutout-play.ts";
import { countTimerLine, decideChat, moderates, withRegularRole, type BotDecision, type BotFile, type ChatLine, type ModLogEntry, type ModResult, type ModTarget } from "./model.ts";
import type { CommandReporter } from "./engine.ts";
import { buildHookPayload, consumeOutgoing, decideChatHook, noteOutgoing, redactHookUrl } from "./chat-hook.ts";
import { callChatHook } from "./chat-hook-send.ts";
import { hookError, safeError } from "./errors.ts";
import { flushGiftHold, planThankYou, thankKind } from "./thanks.ts";
import { BotEditing } from "./bot-editing.ts";
import type { CounterReservation } from "./bot-state.ts";

const CHATTER_MS = 10 * 60_000;
/** The most of a message a log entry keeps. No platform's chat line is longer. */
const MOD_MESSAGE_MAX = 500;
const BOT_NAMES = new Set([
  "streamelements",
  "nightbot",
  "fossabot",
  "moobot",
  "streamlabs",
  "soundalerts",
  "wizebot",
  "sery_bot",
  "commanderroot",
  "botisimo",
  "streamholics",
  "kofistreambot",
  "rainmaker",
  "tangia",
  "own3d",
]);

/** What a synthetic invocation carries through settlement (#580): the tag its rows are signed with, and the engine's reporter, which the follow-gate retry must keep. */
export interface SyntheticSettlement {
  tag: string;
  report: CommandReporter;
}

/** What posting a decision's lines left: the lines that posted, and the error when one failed. */
export interface SendResult {
  sent: string[];
  failure: string | null;
}

export class BotChat extends BotEditing {
  noteNotice(input: { platform: string; kind?: string; user: string; amount?: string; text?: string }): void {
    const platformId = input.platform === "youtube" ? "youtube" : "twitch";
    if (!this.platformAllowed(platformId)) return;
    const kind = thankKind(input.kind);
    if (!kind || this.stopped) return;
    const planned = planThankYou({
      thanks: this.file.thanks,
      kind,
      user: input.user,
      amount: input.amount ?? "",
      text: input.text ?? "",
      now: Date.now(),
      hold: this.giftHold,
      facts: this.registry.get("twitch")?.currentFacts() ?? { ...EMPTY_FACTS },
    });
    this.giftHold = planned.hold;
    if (planned.waitMs > 0) this.armGift(planned.waitMs);
    if (planned.say) void this.postBot(input.platform === "youtube" ? "youtube" : "twitch", planned.say);
  }


  protected armGift(waitMs: number): void {
    if (this.giftTimer) clearTimeout(this.giftTimer);
    this.giftTimer = setTimeout(() => {
      this.giftTimer = null;
      const flushed = flushGiftHold(this.file.thanks, this.giftHold, Date.now(), this.registry.get("twitch")?.currentFacts() ?? { ...EMPTY_FACTS }, true);
      this.giftHold = flushed.hold;
      if (flushed.say) void this.postBot("twitch", flushed.say);
    }, waitMs);
    this.giftTimer.unref?.();
  }


  /**
   * The follow check for a follower-gated `!so`. `failure` is set when Twitch
   * could not answer and the line must not post its notice; a chat line posts
   * the notice as it always did, and a synthetic invocation reports it.
   */
  protected async gateShoutoutFollow(
    platform: BotPlatform,
    decision: BotDecision,
    line: ChatLine,
    now: number,
    facts: Awaited<ReturnType<BotPlatform["factsFor"]>>,
    botUserId: string,
    messagePlatform: string,
    chatters: readonly string[],
    synthetic?: SyntheticSettlement,
  ): Promise<{ decision: BotDecision; failure: string | null }> {
    const followerId = decision.lookup?.kind === "shoutout" ? decision.lookup.followerId : "";
    if (!followerId) return { decision, failure: null };
    const target = decision.lookup?.kind === "shoutout" ? decision.lookup.login : "";
    const by = synthetic?.tag ?? line.login;
    const follow = platform.speakerFollows ? await platform.speakerFollows(followerId) : "unknown";
    const next = shoutoutFollowDecision(follow);
    if (next === "allow") return { decision, failure: null };
    if (next === "deny") {
      this.pushLog({ t: Date.now(), action: "shoutout", user: target, text: "gate: follow — not following", by });
      // A synthetic retry carries the origin and the reporter again, or the
      // echo guard drops it as the bot's own line and it reports nothing.
      return {
        decision: decideChat(this.file, this.memory, line, now, facts, botUserId, messagePlatform, {
          chatters,
          skipShoutout: true,
          ...(synthetic ? { origin: "synthetic" as const, filters: "check-only-refuse" as const, report: synthetic.report } : {}),
        }),
        failure: null,
      };
    }
    this.pushLog({
      t: Date.now(),
      action: "shoutout",
      user: target,
      text: next === "report-scope" ? "gate: follow — follow scope missing" : "gate: follow — follow check failed",
      by,
    });
    if (synthetic) {
      // The notice a chatter sees is not a command's reply, so this door posts nothing and says why.
      return {
        decision: { ...decision, lookup: null, say: [] },
        failure: next === "report-scope" ? "Twitch would not say whether the account follows, because the follow scope is missing." : "Twitch could not say whether the account follows.",
      };
    }
    return {
      decision: {
        ...decision,
        lookup: null,
        say: [next === "report-scope" ? FOLLOW_SCOPE_MESSAGE : FOLLOW_UNKNOWN_MESSAGE],
      },
      failure: null,
    };
  }

  protected async onPlatformMessage(message: NormalizedChatMessage): Promise<void> {
    if (!this.platformAllowed(message.platform)) return;
    const platform = this.registry.get(message.platform);
    if (!platform) return;
    // The overlay bridge sees the line as it arrives. It stores and fans out
    // synchronously, so nothing below waits on a slow or dead overlay.
    this.events.noteChat(message);
    const line: ChatLine = {
      messageId: message.messageId,
      userId: message.user.id,
      login: message.user.login,
      displayName: message.user.displayName,
      text: message.text,
      roles: message.user.roles,
      ...(message.replyLogin ? { replyLogin: message.replyLogin } : {}),
    };
    const facts = await platform.factsFor(line.userId);
    // The platform read above is also where Twitch refreshes its stream state.
    this.noteStreamState();
    const botUserId = platform.postingIdentity()?.userId ?? "";
    const now = Date.now();
    const chatters = this.rememberChatter(line, now, botUserId);
    let decision = decideChat(this.file, this.memory, line, now, facts, botUserId, message.platform, { chatters });
    decision = (await this.gateShoutoutFollow(platform, decision, line, now, facts, botUserId, message.platform, chatters)).decision;
    await this.settle(platform, decision, line, null);
    if (decision.chatLine) {
      const live = liveFlag(platform.liveStatus());
      this.file.timers = this.file.timers.map((timer) => (targetsPlatform(timer.platforms, message.platform) ? countTimerLine(timer, live) : timer));
    }
    const subject = platform.hookSubject();
    const gate = {
      platform: message.platform,
      channel: subject.channel,
      botUserId: subject.botUserId,
      botLogin: subject.botLogin,
      channelLogin: subject.channelLogin,
      broadcasterId: subject.broadcasterId,
      publishedAt: message.publishedAt,
      duplicate: this.rememberHookMessage(message.messageId),
      sentByStreamCleric: this.echoOfOurs(platform, line, now),
    };
    const hookDecision = decideChatHook(this.file.hooks, withRegularRole(this.file, line), now, this.memory, gate);
    if (hookDecision.action === "fire") void this.dispatchHook(platform, hookDecision.hook, line, hookDecision.text, now, gate);
    await this.execute(platform, decision, line);
  }

  /**
   * What a decided line and a synthetic invocation share after the engine has
   * decided: save changed quotes, answer a lookup, count a fired command, and
   * write the decision's rows. `by` is the tag a synthetic invocation signs
   * every row with; a chat line passes null and each row keeps its own author.
   */
  protected async settle(platform: BotPlatform, decision: BotDecision, line: ChatLine, by: string | null): Promise<void> {
    const row = (entry: ModLogEntry): void => this.pushLog(by ? { ...entry, by } : entry);
    if (decision.quotes) await this.rememberConfig({ ...this.file, quotes: decision.quotes });
    let shoutoutLookup: "answered" | "nothing" | null = null;
    if (decision.lookup) {
      const looked = await platform.builtinLookup(decision.lookup.kind, decision.lookup.login, line.displayName, by ?? undefined);
      if (decision.lookup.kind === "shoutout") shoutoutLookup = looked ? "answered" : "nothing";
      if (looked) decision.say.push(looked.slice(0, 450));
    }
    if (decision.countCommandId) {
      const command = this.file.commands.find((item) => item.id === decision.countCommandId);
      if (command) command.count += 1;
      await this.rememberConfig(this.file);
    }
    // A counter adjustment is reserved and landed by execute, only after the
    // reply posts, so a failed send does not consume the increment (#815).
    // A moderation entry is written by execute, once its action has run. Any other entry changes nothing and is written now.
    if (decision.log && !moderates(decision)) row({ t: Date.now(), ...decision.log });
    // Written after the gate entry above so a shoutout reads gate, then lookup, then send.
    if (shoutoutLookup && decision.lookup?.kind === "shoutout") {
      row({ t: Date.now(), action: "shoutout", user: decision.lookup.login, text: `lookup: ${shoutoutLookup}`, by: line.login });
    }
  }


  protected rememberHookMessage(id: string): boolean {
    const key = id.trim();
    if (!key) return false;
    if (this.seenHookIds.has(key)) return true;
    this.seenHookIds.add(key);
    if (this.seenHookIds.size > 500) {
      const first = this.seenHookIds.values().next().value;
      if (first) this.seenHookIds.delete(first);
    }
    return false;
  }


  protected async dispatchHook(
    platform: ChatPlatform,
    hook: BotFile["hooks"][number],
    line: ChatLine,
    text: string,
    now: number,
    gate: { platform: string; channel: string; botUserId: string; botLogin: string; channelLogin: string; broadcasterId: string; publishedAt: number; duplicate: boolean },
  ): Promise<void> {
    try {
      const result = await callChatHook(hook, buildHookPayload(hook, line, text, gate, now), this.fetchImpl());
      this.pushLog({ t: Date.now(), action: "hook", user: line.login, text: `${hook.name} HTTP ${result.status} ${result.ms}ms`, by: platform.id });
      if (result.reply && !this.stopped && platform.capabilities.send) await this.say(platform, result.reply);
    } catch (err) {
      const detail = hookError(err);
      this.pushLog({ t: Date.now(), action: "hook", user: line.login, text: `${hook.name} failed: ${detail}`, by: platform.id });
      this.deps.log("error", "chat hook failed", { hook: hook.name, url: redactHookUrl(hook.url), message: detail });
    }
  }


  /**
   * Perform a decision: its moderation acts, then each line in `decision.say`.
   * `by` is the tag a synthetic invocation signs its rows with; a chat line
   * passes null and each row keeps its own author. The answer says which
   * lines posted, and the error when one failed.
   */
  protected async execute(platform: ChatPlatform, decision: BotDecision, line: ChatLine, by: string | null = null): Promise<SendResult> {
    const sent: string[] = [];
    const row = (entry: ModLogEntry): void => this.pushLog(by ? { ...entry, by } : entry);
    // A moderation entry is written by this method once the action has run, so it can say what the action read and left.
    const log = decision.log;
    const moderation = log && moderates(decision) ? new ModerationEntry((entry) => this.pushLog(entry), { t: Date.now(), ...log }, decision, line) : null;
    let counterReservation: CounterReservation | null = null;
    try {
      if (decision.deleteMessage) {
        if (platform.capabilities.deleteMessage) {
          moderation?.attempt();
          await platform.deleteMessage(line.messageId);
          moderation?.removed();
        } else {
          row({ t: Date.now(), action: "unsupported", user: line.login, text: "delete", by: platform.id });
        }
      }
      if (decision.timeoutSec !== null) {
        if (!platform.capabilities.timeout) {
          row({ t: Date.now(), action: "unsupported", user: decision.targetLogin, text: "timeout", by: platform.id });
        } else {
          const userId = await this.actOn(platform, decision, line, moderation);
          if (userId) {
            await platform.timeoutUser(userId, decision.timeoutSec, decision.log?.text ?? "");
            moderation?.timedOut(decision.timeoutSec);
          }
        }
      }
      if (decision.ban) {
        if (!platform.capabilities.ban) {
          row({ t: Date.now(), action: "unsupported", user: decision.targetLogin, text: "ban", by: platform.id });
        } else {
          const userId = await this.actOn(platform, decision, line, moderation);
          if (userId) {
            await platform.banUser(userId, decision.log?.text ?? "");
            moderation?.banned(true);
          }
        }
      }
      if (decision.unban) {
        if (!platform.capabilities.unban) {
          row({ t: Date.now(), action: "unsupported", user: decision.targetLogin, text: "unban", by: platform.id });
        } else {
          const userId = await this.actOn(platform, decision, line, moderation);
          if (userId) {
            await platform.unbanUser(userId);
            moderation?.banned(false);
          }
        }
      }
      const shoutout = decision.lookup?.kind === "shoutout" ? decision.lookup.login : "";
      let say = decision.say;
      if (decision.counterAdjust && platform.capabilities.send) {
        counterReservation = await this.reserveCounter(decision.counterAdjust.id, decision.counterAdjust.args);
        // The engine rendered the decide-time snapshot. Replace that number
        // with the value the serialized step actually landed (#815).
        if (counterReservation && decision.counterSet && counterReservation.landed !== decision.counterSet.value) {
          const was = String(decision.counterSet.value);
          const now = String(counterReservation.landed);
          say = say.map((text) => text.split(was).join(now));
        }
      }
      for (const text of say) {
        if (!platform.capabilities.send) {
          if (shoutout) row({ t: Date.now(), action: "shoutout", user: shoutout, text: "send: failed — this platform cannot send chat", by: line.login });
          continue;
        }
        try {
          await this.say(platform, text);
          sent.push(text);
        } catch (err) {
          if (shoutout) row({ t: Date.now(), action: "shoutout", user: shoutout, text: `send: failed — ${safeError(err)}`, by: line.login });
          throw err;
        }
        if (shoutout) row({ t: Date.now(), action: "shoutout", user: shoutout, text: "send: sent", by: line.login });
      }
    } catch (err) {
      // A counter adjustment is only consumed when its reply posts. Put it
      // back through the same lane, leaving a newer change alone (#815).
      if (counterReservation) await this.releaseCounter(counterReservation).catch(() => undefined);
      // The entry comes before the error, as it did before the action carried it.
      moderation?.write();
      row({ t: Date.now(), action: "error", user: line.login, text: safeError(err), by: "bot" });
      this.deps.log("error", "bot action failed", { message: safeError(err) });
      return { sent, failure: safeError(err) };
    }
    moderation?.write();
    return { sent, failure: null };
  }

  /**
   * Resolve the viewer a timeout, ban, or unban names before acting on them.
   * This is the read the entry's `before` comes from: the entry is told the
   * platform was asked, and then what it answered. A platform that cannot
   * find the viewer answers nothing, the entry records that as a null
   * `before`, and nothing else changes.
   */
  private async actOn(platform: ChatPlatform, decision: BotDecision, line: ChatLine, moderation: ModerationEntry | null): Promise<string> {
    moderation?.asking();
    const userId = await this.actionUser(platform, decision, line);
    moderation?.answered(userId);
    return userId;
  }


  protected async say(platform: ChatPlatform, text: string): Promise<void> {
    if (!this.platformAllowed(platform.id)) return;
    this.outgoing = noteOutgoing(this.outgoing, platform.id, text, Date.now());
    await platform.sendMessage(text);
  }


  protected echoOfOurs(platform: BotPlatform, line: ChatLine, now: number): boolean {
    const ids = platform.echoIds();
    const login = line.login.toLowerCase();
    const fromAccount =
      (ids.botUserId && line.userId === ids.botUserId) ||
      (ids.broadcasterId && line.userId === ids.broadcasterId) ||
      (ids.channelLogin && login === ids.channelLogin.toLowerCase()) ||
      (ids.botLogin && login === ids.botLogin.toLowerCase()) ||
      line.roles.includes("broadcaster");
    if (!fromAccount) return false;
    const taken = consumeOutgoing(this.outgoing, platform.id, line.text, now);
    this.outgoing = taken.sent;
    return taken.matched;
  }


  protected async postBot(platformId: string, text: string): Promise<void> {
    if (!this.platformAllowed(platformId)) return;
    const platform = this.registry.get(platformId);
    const line = text.trim().slice(0, 450);
    if (!platform?.capabilities.send || !line || this.stopped) return;
    try {
      await this.say(platform, line);
    } catch (err) {
      this.pushLog({ t: Date.now(), action: "error", user: "", text: safeError(err), by: platformId });
    }
  }


  protected rememberChatter(line: ChatLine, now: number, botUserId: string): string[] {
    const login = line.login.toLowerCase();
    const botLogin = (this.registry.get("twitch")?.postingIdentity()?.login ?? "").toLowerCase();
    const channel = this.file.channelLogin.toLowerCase();
    const blocked = !login || line.userId === botUserId || login === channel || login === botLogin || BOT_NAMES.has(login);
    if (!blocked) this.recentChatters.set(login, { name: line.displayName || line.login, at: now });
    return this.recentChatterNames(now);
  }

  /**
   * The display names of the recent chatters, with stale ones dropped. This
   * reads the pool and adds nobody to it: a synthetic invocation is not a
   * chatter, so it takes the pool as a chat line would hand it over.
   */
  protected recentChatterNames(now: number): string[] {
    const names: string[] = [];
    for (const [key, row] of this.recentChatters) {
      if (now - row.at > CHATTER_MS) this.recentChatters.delete(key);
      else names.push(row.name);
    }
    return names;
  }



  protected async actionUser(platform: ChatPlatform, decision: BotDecision, line: ChatLine): Promise<string> {
    const named = decision.targetLogin && decision.targetLogin.toLowerCase() !== line.login.toLowerCase();
    if (named) return (await platform.lookupUser(decision.targetLogin)) || "";
    return decision.targetUserId || (await platform.lookupUser(decision.targetLogin)) || "";
  }

}

/**
 * The moderation log entry for one action, written once the action has run
 * instead of when it was decided. That is what lets it say what the bot read
 * of the viewer right before acting (`before`) and what the action left
 * behind (`after`).
 *
 * `before` is null when the platform could not read the viewer for the bot.
 * That read is for the record only: it never decides whether the action
 * runs. An action the platform cannot perform records neither field, because
 * nothing was attempted and nothing changed. An action that fails records
 * what it read and what it had left behind by then.
 */
class ModerationEntry {
  /** The viewer as the chat line names them. */
  private readonly viewer: ModTarget;
  /** What the bot knew of the viewer when the action ran. Null while a platform read is pending, and for good when it failed. */
  private target: ModTarget | null;
  private readonly left: NonNullable<ModResult> = {};
  private attempted = false;
  private written = false;

  constructor(
    private readonly record: (entry: ModLogEntry) => void,
    private readonly entry: { t: number; action: string; user: string; text: string; by: string },
    decision: BotDecision,
    line: ChatLine,
  ) {
    // A moderator who names another viewer acts on that login. Otherwise the viewer is the one who sent the line.
    const named = decision.targetLogin.toLowerCase() !== line.login.toLowerCase();
    this.viewer = {
      author: named ? decision.targetLogin : line.login,
      userId: named ? null : line.userId,
      // The message a punishment is about. A moderator's !ban names a viewer and no message.
      message: decision.deleteMessage ? { id: line.messageId, text: line.text.slice(0, MOD_MESSAGE_MAX) } : null,
    };
    this.target = this.viewer;
  }

  /** The bot is about to act. */
  attempt(): void {
    this.attempted = true;
  }

  /** The bot asked the platform for the viewer. Until it answers, the target is not known. */
  asking(): void {
    this.attempted = true;
    this.target = null;
  }

  /** The platform's answer: its id for the viewer, or nothing when it could not find them. */
  answered(userId: string): void {
    this.target = userId ? { ...this.viewer, userId } : this.viewer.userId === null ? null : this.viewer;
  }

  removed(): void {
    this.left.deleted = true;
  }

  timedOut(seconds: number): void {
    this.left.timeoutSec = seconds;
  }

  banned(banned: boolean): void {
    this.left.banned = banned;
  }

  /** Write the entry, once only. */
  write(): void {
    if (this.written) return;
    this.written = true;
    const entry: ModLogEntry = { ...this.entry };
    if (this.attempted) entry.before = this.target;
    const { deleted, ...rest } = this.left;
    // A delete leaves nothing behind, so `after` is null. A punishment that also deleted the message says so beside what it left.
    if (Object.keys(rest).length > 0) entry.after = this.left;
    else if (deleted) entry.after = null;
    this.record(entry);
  }
}
