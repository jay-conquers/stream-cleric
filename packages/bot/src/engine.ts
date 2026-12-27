import { keywordHits } from "./keywords.ts";
import { handleQuote } from "./quotes.ts";
import type { BotInvokeFilter } from "../../../src/shared/bot-invoke.ts";
import { targetsPlatform, type PlatformTarget } from "../../../src/shared/platform/target.ts";
import { expandTemplate } from "./template.ts";
import { parseShoutoutCommand, shoutoutGate } from "../../../src/shared/shoutout-play.ts";
import type { ShoutoutAudience } from "../../../src/shared/bot-model.ts";
import { clampInt, commandName, levelAllows, splitCommand } from "./values.ts";
import {
  type BotCommand,
  type BotDecision,
  type BotFile,
  type BotTimer,
  type ChannelFacts,
  type ChatLine,
  type FilterAction,
  type TimerPhase,
  type UserLevel,
} from "./config.ts";

export { levelAllows };

export function timerMessage(timer: BotTimer): string {
  const messages = timer.messages.length > 0 ? timer.messages : timer.message ? [timer.message] : [];
  if (messages.length === 0) return "";
  const index = ((timer.messageIndex % messages.length) + messages.length) % messages.length;
  return messages[index] ?? timer.message;
}

/**
 * Which schedule applies right now.
 * `live === null` means the platform has not said yet. A timer whose live and offline
 * schedules match can still run; different schedules wait until the status is known.
 */
export function activePhase(timer: BotTimer, live: boolean | null): TimerPhase | null {
  if (!timer.enabled || timerMessage(timer) === "") return null;
  if (timer.mode === "live") return live === true ? "live" : null;
  if (timer.mode === "offline") return live === false ? "offline" : null;
  if (live === true) return "live";
  if (live === false) return "offline";
  if (timer.intervalSec === timer.offlineIntervalSec && timer.minChatLines === timer.offlineMinChatLines) return "live";
  return null;
}

export function timerIsDue(timer: BotTimer, now: number, phase: TimerPhase): boolean {
  if (!timer.enabled || timerMessage(timer) === "") return false;
  if (phase === "offline") {
    return now - timer.offlineLastFiredAt >= timer.offlineIntervalSec * 1000 && timer.offlineLinesSince >= timer.offlineMinChatLines;
  }
  return now - timer.lastFiredAt >= timer.intervalSec * 1000 && timer.linesSince >= timer.minChatLines;
}

/** Rotate to the next message and start that phase's countdown over. */
export function advanceTimer(timer: BotTimer, now: number, phase: TimerPhase): BotTimer {
  const messages = timer.messages.length > 0 ? timer.messages : [timer.message];
  const nextIndex = messages.length === 0 ? 0 : (timer.messageIndex + 1) % messages.length;
  const next = messages[nextIndex] ?? timer.message;
  const rotated = { ...timer, messageIndex: nextIndex, message: next };
  if (phase === "offline") return { ...rotated, offlineLastFiredAt: now, offlineLinesSince: 0 };
  return { ...rotated, lastFiredAt: now, linesSince: 0 };
}

/** Count a chat line toward the schedule that is active on that platform. */
export function countTimerLine(timer: BotTimer, live: boolean | null): BotTimer {
  const phase = activePhase(timer, live);
  if (phase === "offline") return { ...timer, offlineLinesSince: Math.min(100000, timer.offlineLinesSince + 1) };
  if (phase === "live") return { ...timer, linesSince: Math.min(100000, timer.linesSince + 1) };
  return timer;
}

export interface RuntimeMemory {
  globalCooldown: Map<string, number>;
  userCooldown: Map<string, number>;
  permits: Map<string, number>;
}

export function emptyMemory(): RuntimeMemory {
  return { globalCooldown: new Map(), userCooldown: new Map(), permits: new Map() };
}

/**
 * What became of one line, said by the engine at the point where it knows.
 * A caller that asks for it (`DecideExtra.report`) reads this one answer and
 * never works the outcome out for itself.
 */
export interface CommandReport {
  outcome: "fired" | "on-cooldown" | "permission-refused" | "filter-refused" | "unknown-command" | "disabled-command";
  /** The name that ran or was asked for, folded the way the engine folds names. */
  command: string;
  /** Which kind of command this is about. Left out when nothing ran and nothing was refused. */
  kind?: "custom" | "built-in";
  /** For on-cooldown: the time left, and which cooldown still blocks. */
  remainingMs?: number;
  bucket?: "global" | "user";
  /** For a saved command refused on its level: the level it needs. */
  needs?: UserLevel;
  /** For a line a chat filter would have caught: which filter. */
  filter?: BotInvokeFilter;
}

export type CommandReporter = (report: CommandReport) => void;

export interface DecideExtra {
  chatters?: readonly string[];
  rng?: () => number;
  /** Re-run after Twitch says this viewer does not follow, so a custom !so can still match. */
  skipShoutout?: boolean;
  /**
   * `synthetic` marks the line the command-invoke door builds (#580). It is
   * the one exception to the echo guard below: that line carries the posting
   * account's own id, which the chat path drops. It also keeps a built-in's
   * refusal text out of chat. Only that door sets it; a chat line never has it.
   */
  origin?: "synthetic";
  /**
   * `check-only-refuse`: run the chat filters, and when one would catch the
   * line, refuse it. Nothing is deleted, timed out, or banned, and no filter
   * row is written. Without it a catch punishes the sender, as it does for a
   * chat line.
   */
  filters?: "check-only-refuse";
  /** Hands back what became of the line. The chat path passes none, so chat behavior does not change. */
  report?: CommandReporter;
}

/** What a built-in does, which decides whether the command-invoke door may run it. */
export type BuiltInEligibility = "output-only" | "side-effect" | "moderation-path";

/**
 * The engine's built-ins as the command-invoke door sees them (#580): six
 * groups, twelve names. A name is what `splitCommand` returns, which is what
 * `builtInCommand` compares. `moderation-path` names are refused before the
 * door calls the engine, whatever level the sender would have.
 *
 * The classification test reads the names out of `builtInCommand` and compares
 * them with this table, so a built-in added without an entry fails the test.
 */
export const BUILT_IN_GROUPS: Readonly<Record<string, { eligibility: BuiltInEligibility; names: readonly string[] }>> = {
  permit: { eligibility: "moderation-path", names: ["permit"] },
  moderation: { eligibility: "moderation-path", names: ["timeout", "ban", "unban"] },
  commands: { eligibility: "output-only", names: ["commands", "cmds"] },
  age: { eligibility: "output-only", names: ["followage", "howlong", "accountage"] },
  shoutout: { eligibility: "side-effect", names: ["so", "shoutout"] },
  quote: { eligibility: "side-effect", names: ["quote"] },
};

/** One entry per built-in name: what running it does. */
export const BUILT_IN_ELIGIBILITY: Readonly<Record<string, BuiltInEligibility>> = Object.fromEntries(
  Object.values(BUILT_IN_GROUPS).flatMap((group) => group.names.map((name) => [name, group.eligibility] as const)),
);

/**
 * What a command name does when it is a built-in, or null when it is not one.
 * The table is read by its own keys, so a saved command called `constructor`
 * or `toString` is not mistaken for a built-in.
 */
export function builtInEligibility(name: string): BuiltInEligibility | null {
  return Object.hasOwn(BUILT_IN_ELIGIBILITY, name) ? BUILT_IN_ELIGIBILITY[name] : null;
}

/** The built-in names that are aliases, and the name each answers as. */
const BUILT_IN_ALIASES: Readonly<Record<string, string>> = { cmds: "commands", howlong: "followage", shoutout: "so" };

/** The name a built-in is known by when it ran: an alias is reported by the name it answers as. */
export function builtInCanonical(name: string): string {
  return BUILT_IN_ALIASES[name] ?? name;
}

/**
 * The engine's own decision points that stop a line without running
 * anything. Each is followed by a return, so one call reports at most once.
 */
function reportStop(extra: DecideExtra, report: CommandReport): void {
  extra.report?.(report);
}

export function decideChat(
  file: BotFile,
  memory: RuntimeMemory,
  line: ChatLine,
  now: number,
  facts: ChannelFacts,
  botUserId: string,
  platform: PlatformTarget | string = "twitch",
  extra: DecideExtra = {},
): BotDecision {
  const none = emptyDecision(line);
  // The bot does not answer its own lines. The command-invoke door is the one
  // exception: its line is built to carry the posting account's own id.
  if (!line.userId || (line.userId === botUserId && extra.origin !== "synthetic")) return { ...none, chatLine: false };
  // A caller on the regulars list reads as the synthetic `regular` role for
  // everything that runs below (built-ins, the filters, saved commands). The
  // caller's line object is never mutated, so a decision that echoes the
  // original line — its login, id, and text — still echoes the original.
  const effective = withRegularRole(file, line);
  // A denied shoutout is a log entry only. The line still runs the rest of the
  // decision flow as it did before, so the entry is carried here and attached
  // to whatever answer this line gets.
  const denied: { log: BotDecision["log"]; refused: CommandReport | null } = { log: null, refused: null };
  const parsed = splitCommand(line.text);
  const asked = parsed?.name ?? "";
  const builtIn = builtInCommand(file, memory, effective, now, platform, extra.rng, extra.skipShoutout === true, denied, extra);
  if (builtIn) {
    // A built-in that stopped the line on permission already said so; one that
    // answered is the command that ran.
    if (!denied.refused) extra.report?.({ outcome: "fired", command: builtInCanonical(asked), kind: "built-in" });
    return builtIn;
  }
  const withGate = (decision: BotDecision): BotDecision => (denied.log && !decision.log ? { ...decision, log: denied.log } : decision);
  const filter = targetsPlatform(file.filters.platforms, platform) ? applyFilters(file, memory, effective, now) : null;
  if (filter) {
    if (extra.filters === "check-only-refuse") {
      // A filter would have punished the sender. On this path the line is only
      // refused: the punishment decision is dropped here, before any caller
      // could act on it, and nothing is said or logged.
      reportStop(extra, { outcome: "filter-refused", command: asked, filter: caughtBy(filter) });
      return { ...none, chatLine: false };
    }
    return filter;
  }
  const command = matchCommand(file, line.text, platform) ?? matchKeyword(file, line.text, platform);
  if (!command || !command.enabled) {
    // Why the line stopped, in the order the engine tried things. A built-in
    // that refused on permission comes first: the line only went on to saved
    // commands because of that refusal. A retry with `skipShoutout` exists only
    // because the shoutout was refused on the follow gate.
    if (denied.refused) reportStop(extra, denied.refused);
    else if (extra.skipShoutout) reportStop(extra, { outcome: "permission-refused", command: "so", kind: "built-in" });
    else if (command) reportStop(extra, { outcome: "disabled-command", command: command.name, kind: "custom" });
    else reportStop(extra, { outcome: "unknown-command", command: asked });
    return withGate({ ...none, chatLine: true });
  }
  if (!levelAllows(command.level, effective.roles)) {
    reportStop(extra, { outcome: "permission-refused", command: command.name, kind: "custom", needs: command.level });
    return withGate({ ...none, chatLine: true, log: { action: "ignored", user: line.login, text: `!${command.name} needs ${command.level}`, by: "bot" } });
  }
  // A counter command adjusts its value on a `+`, `-`, or `= N` after the name
  // and otherwise just shows it. Only a name-fired line can adjust: a keyword
  // match's trailing text is message text, not an instruction.
  const viaKeyword = !splitCommand(line.text);
  const counterArgs = commandArgs(line.text);
  const counterValue = command.counter === true && !viaKeyword ? counterAdjustment(counterArgs, command.count) : null;
  if (counterValue !== null) {
    // Adjustments need a mod. A non-mod attempt changes nothing and is refused
    // the way the command's own level refusal is. It never falls through to a view.
    if (!levelAllows("mod", effective.roles)) {
      reportStop(extra, { outcome: "permission-refused", command: command.name, kind: "custom", needs: "mod" });
      return withGate({ ...none, chatLine: true, log: { action: "ignored", user: line.login, text: `!${command.name} needs mod`, by: "bot" } });
    }
    const adjusted = expandTemplate(command.response, {
      user: line.displayName,
      touser: counterArgs,
      count: String(counterValue),
      randomPool: "",
      facts,
      args: counterArgs.split(/\s+/).filter(Boolean),
      chatters: extra.chatters,
      rng: extra.rng,
    });
    extra.report?.({ outcome: "fired", command: command.name, kind: "custom" });
    // A mod fixing the count is never throttled, so no cooldown map is touched.
    return withGate({
      ...none,
      say: adjusted ? [adjusted.slice(0, 450)] : [],
      chatLine: true,
      counterSet: { id: command.id, value: counterValue },
      counterAdjust: { id: command.id, args: counterArgs },
      log: { action: "command", user: line.login, text: `!${command.name}`, by: "bot" },
    });
  }
  const globalKey = `${platform}:${command.id}`;
  const userKey = `${platform}:${command.id}:${line.userId}`;
  const globalLeft = (memory.globalCooldown.get(globalKey) ?? 0) - now;
  const userLeft = (memory.userCooldown.get(userKey) ?? 0) - now;
  if (globalLeft > 0 || userLeft > 0) {
    // The cooldown with the longer time left is the one reported. On a tie, the global one.
    const userLonger = userLeft > globalLeft;
    reportStop(extra, {
      outcome: "on-cooldown",
      command: command.name,
      kind: "custom",
      remainingMs: Math.max(globalLeft, userLeft),
      bucket: userLonger ? "user" : "global",
    });
    return withGate({ ...none, chatLine: true });
  }
  if (command.cooldownSec > 0) memory.globalCooldown.set(globalKey, now + command.cooldownSec * 1000);
  if (command.userCooldownSec > 0) memory.userCooldown.set(userKey, now + command.userCooldownSec * 1000);
  const args = commandArgs(line.text);
  const isCounter = command.counter === true;
  const said = expandTemplate(command.response, {
    user: line.displayName,
    touser: args,
    count: String(isCounter ? command.count : command.count + 1),
    randomPool: "",
    facts,
    args: args.split(/\s+/).filter(Boolean),
    chatters: extra.chatters,
    rng: extra.rng,
  });
  extra.report?.({ outcome: "fired", command: command.name, kind: "custom" });
  return withGate({
    ...none,
    say: said ? [said.slice(0, 450)] : [],
    chatLine: true,
    // A counter view shows the current value and changes nothing, so no
    // auto-increment is ever applied to it. A text command still increments.
    ...(isCounter ? {} : { countCommandId: command.id }),
    log: { action: "command", user: line.login, text: viaKeyword ? command.name : `!${command.name}`, by: "bot" },
  });
}

/** Which chat filter caught a line, from the punishment decision the engine built for it. */
function caughtBy(punish: BotDecision): BotInvokeFilter {
  const why = punish.log?.text ?? "";
  return why.startsWith("blacklist") ? "blacklist" : why === "caps" || why === "symbols" ? why : "link";
}

export function dueTimers(file: BotFile, now: number, live: boolean | null = null): BotTimer[] {
  return file.timers.filter((timer) => {
    const phase = activePhase(timer, live);
    return phase !== null && timerIsDue(timer, now, phase);
  });
}

/**
 * A built-in refused the line on permission. It says nothing: a caller that
 * asked to be told gets the refusal, and the line stops here. The marker also
 * keeps the caller from reporting the stop as a command that ran.
 */
function builtInRefused(extra: DecideExtra, denied: { refused: CommandReport | null } | undefined, command: string, none: BotDecision): BotDecision {
  const report: CommandReport = { outcome: "permission-refused", command, kind: "built-in" };
  if (denied) denied.refused = report;
  extra.report?.(report);
  return { ...none, chatLine: true };
}

function builtInCommand(
  file: BotFile,
  memory: RuntimeMemory,
  line: ChatLine,
  now: number,
  platform: string,
  rng?: () => number,
  skipShoutout = false,
  denied?: { log: BotDecision["log"]; refused: CommandReport | null },
  extra: DecideExtra = {},
): BotDecision | null {
  const parsed = splitCommand(line.text);
  if (!parsed) return null;
  const none = emptyDecision(line);
  if (parsed.name === "permit") {
    if (!levelAllows("mod", line.roles)) return builtInRefused(extra, denied, "permit", none);
    const target = commandName(parsed.args.split(/\s+/)[0] ?? "");
    if (!target) return { ...none, say: ["Usage: !permit username"], chatLine: true };
    const seconds = clampInt(Number(parsed.args.split(/\s+/)[1]), 5, 3600, file.filters.permitSec);
    memory.permits.set(target, now + seconds * 1000);
    return { ...none, say: [`${target} can post a link for ${seconds}s.`], permitLogin: target, permitSec: seconds, chatLine: true, log: { action: "permit", user: target, text: `${seconds}s`, by: line.login } };
  }
  if (parsed.name === "timeout" || parsed.name === "ban" || parsed.name === "unban") {
    if (!levelAllows("mod", line.roles)) return builtInRefused(extra, denied, parsed.name, none);
    const [who, rawSeconds, ...reason] = parsed.args.split(/\s+/);
    const target = commandName(who ?? "");
    if (!target) return { ...none, say: [`Usage: !${parsed.name} username`], chatLine: true };
    if (parsed.name === "unban") {
      return { ...none, unban: true, targetLogin: target, chatLine: true, log: { action: "unban", user: target, text: "", by: line.login } };
    }
    if (parsed.name === "ban") {
      return { ...none, ban: true, targetLogin: target, chatLine: true, log: { action: "ban", user: target, text: reason.join(" "), by: line.login } };
    }
    const seconds = clampInt(Number(rawSeconds), 1, 1209600, 600);
    return { ...none, timeoutSec: seconds, targetLogin: target, chatLine: true, log: { action: "timeout", user: target, text: `${seconds}s ${reason.join(" ")}`.trim(), by: line.login } };
  }
  if (parsed.name === "commands" || parsed.name === "cmds") {
    const names = file.commands.filter((command) => command.enabled && targetsPlatform(command.platforms, platform) && levelAllows(command.level, line.roles)).map((command) => `!${command.name}`);
    return { ...none, say: [names.length ? `Commands: ${names.slice(0, 30).join(" ")}` : "No commands yet."], chatLine: true };
  }
  if (parsed.name === "followage" || parsed.name === "howlong" || parsed.name === "accountage") {
    if (platform !== "twitch") return null;
    const login = mentionLogin(parsed.args.split(/\s+/)[0] ?? "", line.login);
    const kind = parsed.name === "accountage" ? "accountage" : "followage";
    return { ...none, lookup: { kind, login }, chatLine: true };
  }
  if (parsed.name === "so" || parsed.name === "shoutout") {
    if (skipShoutout || platform !== "twitch") return null;
    const gate = shoutoutGate(line.roles, file.shoutout.audience);
    const target = parseShoutoutCommand(line.text, line.replyLogin ?? "");
    if (gate === "deny") {
      // A denied shoutout says nothing and looks nothing up. It leaves a log
      // entry naming the audience setting and the roles the asker had. The
      // refusal is remembered too, so a line that then finds nothing else to
      // run is reported as this refusal and not as an unknown command.
      if (denied) {
        denied.refused = { outcome: "permission-refused", command: "so", kind: "built-in" };
        denied.log = {
          action: "shoutout",
          user: target.kind === "play" ? target.login : "",
          text: `gate: deny — audience ${audienceGroups(file.shoutout.audience)}; roles: ${line.roles.length > 0 ? line.roles.join(", ") : "none"}`,
          by: line.login,
        };
      }
      return null;
    }
    if (target.kind === "usage") return { ...none, say: ["Usage: !so username"], chatLine: true };
    if (target.kind !== "play") return null;
    const followerId = gate === "follow" ? line.userId : undefined;
    return {
      ...none,
      lookup: { kind: "shoutout", login: target.login, ...(followerId ? { followerId } : {}) },
      chatLine: true,
      log: { action: "shoutout", user: target.login, text: "", by: line.login },
    };
  }
  if (parsed.name === "quote") {
    const result = handleQuote(file.quotes ?? [], parsed.args, line.login, levelAllows("mod", line.roles), now, rng);
    // From chat, a refused quote change is answered in chat and logged, as it
    // always was. The command-invoke door asks for the refusal instead: no
    // line, no quote row, and the line stops here.
    if (result.refused && extra.origin === "synthetic") return builtInRefused(extra, denied, "quote", none);
    return {
      ...none,
      say: result.say ? [result.say.slice(0, 450)] : [],
      quotes: result.quotes,
      chatLine: true,
      log: { action: "quote", user: line.login, text: parsed.args.slice(0, 80), by: "bot" },
    };
  }
  return null;
}

/** True when a decision acts on a viewer or a message: a delete, a timeout, a ban, or an unban. Anything else changes nothing. */
export function moderates(decision: BotDecision): boolean {
  return decision.deleteMessage || decision.ban || decision.unban || decision.timeoutSec !== null;
}

/**
 * Whether a decision does something only a moderator's line may do (#580).
 * The command-invoke door builds its line with no roles, so a decision that
 * moderates, grants a link permit, or changes the quotes means permission was
 * gained somewhere it must not be. The door acts on none of such a decision.
 *
 * A link permit is the one effect the engine applies while it decides, so a
 * caught permit is taken back here, in the same synchronous stretch the
 * decision was read in: no other line can use it in between.
 */
export function elevationLeak(decision: BotDecision, memory: RuntimeMemory): string | null {
  if (moderates(decision)) return "the decision acts on a viewer or a message";
  if (decision.permitLogin) {
    memory.permits.delete(decision.permitLogin);
    return "the decision grants a link permit";
  }
  if (decision.quotes) return "the decision changes the quotes";
  return null;
}

/**
 * The synthetic role a line on the regulars list reads as. The caller's line
 * is never touched: a copy is returned only when the login is a regular and
 * the role is not already there, so echoed and logged lines keep their real
 * roles. Trim/lowercase matches the normalization the loader applies.
 */
export function withRegularRole(file: BotFile, line: ChatLine): ChatLine {
  const login = line.login.trim().toLowerCase();
  if (!login || line.roles.includes("regular") || !file.regulars.includes(login)) return line;
  return { ...line, roles: [...line.roles, "regular"] };
}

function applyFilters(file: BotFile, memory: RuntimeMemory, line: ChatLine, now: number): BotDecision | null {
  if (levelAllows("mod", line.roles)) return null;
  const permitted = (memory.permits.get(line.login.toLowerCase()) ?? 0) > now;
  const none = emptyDecision(line);
  const regular = line.roles.includes("regular");
  if (!permitted && file.filters.links.enabled && !(regular && file.filters.links.exemptRegulars) && hasLink(line.text)) {
    return punish(none, line, file.filters.links.action, file.filters.links.timeoutSec, "link");
  }
  if (file.filters.caps.enabled && !(regular && file.filters.caps.exemptRegulars) && tooMany(line.text, file.filters.caps.minLength, file.filters.caps.maxPercent, (char) => char >= "A" && char <= "Z", (char) => /[A-Za-z]/.test(char))) {
    return punish(none, line, file.filters.caps.action, file.filters.caps.timeoutSec, "caps");
  }
  if (file.filters.symbols.enabled && !(regular && file.filters.symbols.exemptRegulars) && tooMany(line.text, file.filters.symbols.minLength, file.filters.symbols.maxPercent, (char) => /[^\p{L}\p{N}\s]/u.test(char), () => true)) {
    return punish(none, line, file.filters.symbols.action, file.filters.symbols.timeoutSec, "symbols");
  }
  const whitelist = new Set(file.filters.whitelist.map((item) => item.toLowerCase()));
  if (!(regular && file.filters.blacklistExemptRegulars)) {
    for (const rule of file.filters.blacklist) {
      const word = rule.word.toLowerCase();
      if (!word || whitelist.has(word)) continue;
      if (line.text.toLowerCase().includes(word)) return punish(none, line, rule.action, rule.timeoutSec, `blacklist:${word}`);
    }
  }
  return null;
}

function punish(base: BotDecision, line: ChatLine, action: FilterAction | "delete" | "timeout", seconds: number, why: string): BotDecision {
  return {
    ...base,
    deleteMessage: true,
    timeoutSec: action === "timeout" ? seconds : null,
    ban: action === "ban",
    targetLogin: line.login,
    targetUserId: line.userId,
    chatLine: false,
    log: { action, user: line.login, text: why, by: "filter" },
  };
}

function matchCommand(file: BotFile, text: string, platform: string): BotCommand | null {
  const parsed = splitCommand(text);
  if (!parsed) return null;
  return (
    file.commands.find(
      (command) => (command.name === parsed.name || command.aliases.includes(parsed.name)) && targetsPlatform(command.platforms, platform),
    ) ?? null
  );
}

function matchKeyword(file: BotFile, text: string, platform: string): BotCommand | null {
  if (text.trim().startsWith("!")) return null;
  let best: { command: BotCommand; length: number } | null = null;
  for (const command of file.commands) {
    if (!command.enabled || !targetsPlatform(command.platforms, platform)) continue;
    for (const keyword of command.keywords ?? []) {
      if (!keywordHits(text, keyword)) continue;
      if (!best || keyword.length > best.length) best = { command, length: keyword.length };
    }
  }
  return best?.command ?? null;
}

function mentionLogin(value: string, fallback: string): string {
  const name = commandName(value.replace(/^@/, ""));
  return name || fallback;
}

function commandArgs(text: string): string {
  return splitCommand(text)?.args ?? "";
}

/**
 * The value a counter command moves to for a trimmed adjustment, or null when
 * the text is not one. `+` and `-` move by one (a `-` never goes below 0);
 * `= N` sets the counter, clamped at 0 so a negative cannot be set.
 */
export function counterAdjustment(args: string, current: number): number | null {
  const trimmed = args.trim();
  if (trimmed === "+") return current + 1;
  if (trimmed === "-") return Math.max(0, current - 1);
  const set = /^=\s*(-?\d+)$/.exec(trimmed);
  if (set) return Math.max(0, parseInt(set[1], 10));
  return null;
}

function hasLink(text: string): boolean {
  return /\b(?:https?:\/\/|www\.)\S+/i.test(text) || /\b[\w-]+\.(?:com|net|tv|gg|io|org|link|ly)\b/i.test(text);
}

function tooMany(text: string, minLength: number, maxPercent: number, hit: (char: string) => boolean, base: (char: string) => boolean): boolean {
  const chars = [...text];
  const pool = chars.filter(base);
  if (pool.length < minLength) return false;
  const hits = pool.filter(hit).length;
  return (hits / pool.length) * 100 >= maxPercent;
}

/** The groups a shoutout audience lets in, named for a gate's log entry. */
function audienceGroups(audience: ShoutoutAudience): string {
  const groups = (["mods", "vips", "subscribers", "followers", "everyone"] as const).filter((group) => audience[group]);
  return groups.length > 0 ? groups.join(", ") : "nobody";
}

/** The decision a line starts as, before anything is matched: it says and changes nothing. */
export function emptyDecision(line: ChatLine): BotDecision {
  return {
    say: [],
    deleteMessage: false,
    timeoutSec: null,
    ban: false,
    unban: false,
    targetLogin: line.login,
    targetUserId: line.userId,
    log: null,
    permitLogin: null,
    permitSec: 0,
    countCommandId: null,
    chatLine: false,
    lookup: null,
    quotes: null,
    counterSet: null,
    counterAdjust: null,
  };
}
