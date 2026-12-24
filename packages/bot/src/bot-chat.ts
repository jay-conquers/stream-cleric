import { EMPTY_FACTS, liveFlag, type BotPlatform } from "../../../src/shared/platform/bot-platform.ts";
import { targetsPlatform } from "../../../src/shared/platform/target.ts";
import type { ChatPlatform, NormalizedChatMessage } from "../../../src/shared/platform/types.ts";
import { FOLLOW_SCOPE_MESSAGE, FOLLOW_UNKNOWN_MESSAGE, shoutoutFollowDecision } from "../../../src/shared/shoutout-play.ts";
import { countTimerLine, decideChat, type BotDecision, type BotFile, type ChatLine, type ModLogEntry, type ModResult, type ModTarget } from "./model.ts";
import { buildHookPayload, consumeOutgoing, decideChatHook, noteOutgoing, redactHookUrl } from "./chat-hook.ts";
import { callChatHook } from "./chat-hook-send.ts";
import { hookError, safeError } from "./errors.ts";
import { flushGiftHold, planThankYou, thankKind } from "./thanks.ts";
import { BotEditing } from "./bot-editing.ts";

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


  private async gateShoutoutFollow(
    platform: BotPlatform,
    decision: BotDecision,
    line: ChatLine,
    now: number,
    facts: Awaited<ReturnType<BotPlatform["factsFor"]>>,
    botUserId: string,
    messagePlatform: string,
    chatters: readonly string[],
  ): Promise<BotDecision> {
    const followerId = decision.lookup?.kind === "shoutout" ? decision.lookup.followerId : "";
    if (!followerId) return decision;
    const target = decision.lookup?.kind === "shoutout" ? decision.lookup.login : "";
    const follow = platform.speakerFollows ? await platform.speakerFollows(followerId) : "unknown";
    const next = shoutoutFollowDecision(follow);
    if (next === "allow") return decision;
    if (next === "deny") {
      this.pushLog({ t: Date.now(), action: "shoutout", user: target, text: "gate: follow — not following", by: line.login });
      return decideChat(this.file, this.memory, line, now, facts, botUserId, messagePlatform, { chatters, skipShoutout: true });
    }
    this.pushLog({
      t: Date.now(),
      action: "shoutout",
      user: target,
      text: next === "report-scope" ? "gate: follow — follow scope missing" : "gate: follow — follow check failed",
      by: line.login,
    });
    return {
      ...decision,
      lookup: null,
      say: [next === "report-scope" ? FOLLOW_SCOPE_MESSAGE : FOLLOW_UNKNOWN_MESSAGE],
    };
  }

  protected async onPlatformMessage(message: NormalizedChatMessage): Promise<void> {
    if (!this.platformAllowed(message.platform)) return;
    const platform = this.registry.get(message.platform);
    if (!platform) return;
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
    const botUserId = platform.postingIdentity()?.userId ?? "";
    const now = Date.now();
    const chatters = this.rememberChatter(line, now, botUserId);
    let decision = decideChat(this.file, this.memory, line, now, facts, botUserId, message.platform, { chatters });
    decision = await this.gateShoutoutFollow(platform, decision, line, now, facts, botUserId, message.platform, chatters);
    if (decision.quotes) await this.rememberConfig({ ...this.file, quotes: decision.quotes });
    let shoutoutLookup: "answered" | "nothing" | null = null;
    if (decision.lookup) {
      const looked = await platform.builtinLookup(decision.lookup.kind, decision.lookup.login, line.displayName);
      if (decision.lookup.kind === "shoutout") shoutoutLookup = looked ? "answered" : "nothing";
      if (looked) decision.say.push(looked.slice(0, 450));
    }
    if (decision.countCommandId) {
      const command = this.file.commands.find((item) => item.id === decision.countCommandId);
      if (command) command.count += 1;
      await this.rememberConfig(this.file);
    }
    if (decision.chatLine) {
      const live = liveFlag(platform.liveStatus());
      this.file.timers = this.file.timers.map((timer) => (targetsPlatform(timer.platforms, message.platform) ? countTimerLine(timer, live) : timer));
    }
    // A moderation entry is written by execute, once its action has run. Any other entry changes nothing and is written now.
    if (decision.log && !moderates(decision)) this.pushLog({ t: Date.now(), ...decision.log });
    // Written after the gate entry above so a shoutout reads gate, then lookup, then send.
    if (shoutoutLookup && decision.lookup?.kind === "shoutout") {
      this.pushLog({ t: Date.now(), action: "shoutout", user: decision.lookup.login, text: `lookup: ${shoutoutLookup}`, by: line.login });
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
    const hookDecision = decideChatHook(this.file.hooks, line, now, this.memory, gate);
    if (hookDecision.action === "fire") void this.dispatchHook(platform, hookDecision.hook, line, hookDecision.text, now, gate);
    await this.execute(platform, decision, line);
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


  protected async execute(platform: ChatPlatform, decision: BotDecision, line: ChatLine): Promise<void> {
    // A moderation entry is written by this method once the action has run, so it can say what the action read and left.
    const log = decision.log;
    const moderation = log && moderates(decision) ? new ModerationEntry((entry) => this.pushLog(entry), { t: Date.now(), ...log }, decision, line) : null;
    try {
      if (decision.deleteMessage) {
        if (platform.capabilities.deleteMessage) {
          moderation?.attempt();
          await platform.deleteMessage(line.messageId);
          moderation?.removed();
        } else {
          this.pushLog({ t: Date.now(), action: "unsupported", user: line.login, text: "delete", by: platform.id });
        }
      }
      if (decision.timeoutSec !== null) {
        if (!platform.capabilities.timeout) {
          this.pushLog({ t: Date.now(), action: "unsupported", user: decision.targetLogin, text: "timeout", by: platform.id });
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
          this.pushLog({ t: Date.now(), action: "unsupported", user: decision.targetLogin, text: "ban", by: platform.id });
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
          this.pushLog({ t: Date.now(), action: "unsupported", user: decision.targetLogin, text: "unban", by: platform.id });
        } else {
          const userId = await this.actOn(platform, decision, line, moderation);
          if (userId) {
            await platform.unbanUser(userId);
            moderation?.banned(false);
          }
        }
      }
      const shoutout = decision.lookup?.kind === "shoutout" ? decision.lookup.login : "";
      for (const text of decision.say) {
        if (!platform.capabilities.send) {
          if (shoutout) this.pushLog({ t: Date.now(), action: "shoutout", user: shoutout, text: "send: failed — this platform cannot send chat", by: line.login });
          continue;
        }
        try {
          await this.say(platform, text);
        } catch (err) {
          if (shoutout) this.pushLog({ t: Date.now(), action: "shoutout", user: shoutout, text: `send: failed — ${safeError(err)}`, by: line.login });
          throw err;
        }
        if (shoutout) this.pushLog({ t: Date.now(), action: "shoutout", user: shoutout, text: "send: sent", by: line.login });
      }
    } catch (err) {
      // The entry comes before the error, as it did before the action carried it.
      moderation?.write();
      this.pushLog({ t: Date.now(), action: "error", user: line.login, text: safeError(err), by: "bot" });
      this.deps.log("error", "bot action failed", { message: safeError(err) });
      return;
    }
    moderation?.write();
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

/** True when a decision acts on a viewer or a message: a delete, a timeout, a ban, or an unban. Anything else changes nothing. */
function moderates(decision: BotDecision): boolean {
  return decision.deleteMessage || decision.ban || decision.unban || decision.timeoutSec !== null;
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
