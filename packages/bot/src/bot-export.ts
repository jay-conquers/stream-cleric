/**
 * The canonical bot export: configuration only, in a shape another desk can
 * read without knowing how this bot stores its files. Credentials, identity,
 * and timer runtime state are left out by construction. The public contract
 * is docs/bot-config-format.md.
 */
import type { BotCommand, BotFile, BotFilters, BotTimer, Quote } from "./model.ts";

export const CANONICAL_BOT_FORMAT = "stream-cleric-bot";
export const CANONICAL_BOT_VERSION = 1;

type CanonicalCommand = Pick<
  BotCommand,
  "id" | "name" | "response" | "enabled" | "cooldownSec" | "userCooldownSec" | "level" | "aliases" | "count" | "platforms"
> & {
  keywords?: string[];
  counter?: boolean;
};

type CanonicalTimer = Pick<
  BotTimer,
  "id" | "name" | "enabled" | "messages" | "mode" | "intervalSec" | "minChatLines" | "offlineIntervalSec" | "offlineMinChatLines" | "platforms"
>;

interface CanonicalQuote {
  text: string;
  by: string;
  at: string;
}

export interface CanonicalBotExport {
  format: typeof CANONICAL_BOT_FORMAT;
  version: typeof CANONICAL_BOT_VERSION;
  source: "Stream Cleric";
  exportedAt: string;
  commands: CanonicalCommand[];
  timers: CanonicalTimer[];
  filters: BotFilters;
  regulars: string[];
  quotes: CanonicalQuote[];
}

/** The canonical document for a saved bot file at one moment. Pure: nothing is read or written. */
export function buildCanonicalExport(file: BotFile, now: number | Date = Date.now()): CanonicalBotExport {
  return {
    format: CANONICAL_BOT_FORMAT,
    version: CANONICAL_BOT_VERSION,
    source: "Stream Cleric",
    exportedAt: isoTimestamp(now),
    commands: file.commands.map(canonicalCommand),
    timers: file.timers.map(canonicalTimer),
    filters: canonicalFilters(file.filters),
    regulars: [...file.regulars],
    quotes: file.quotes.map(canonicalQuote),
  };
}

/** The two strings a download needs, serialized once. */
export function canonicalExportFiles(file: BotFile, now: number | Date = Date.now()): { json: string; summary: string } {
  const document = buildCanonicalExport(file, now);
  return { json: JSON.stringify(document, null, 2), summary: renderCanonicalSummary(document) };
}

/** A human-readable copy of the canonical document. Deterministic for a given document. */
export function renderCanonicalSummary(document: CanonicalBotExport): string {
  const lines: string[] = [];
  lines.push("# Stream Cleric bot export", "");
  lines.push(`Exported ${document.exportedAt}.`, "");
  lines.push(`- Commands: ${document.commands.length}`);
  lines.push(`- Timers: ${document.timers.length}`);
  lines.push(`- Blocked words: ${document.filters.blacklist.length}; allowed words: ${document.filters.whitelist.length}`);
  lines.push(`- Regulars: ${document.regulars.length}`);
  lines.push(`- Quotes: ${document.quotes.length}`, "");

  lines.push("## Commands", "");
  if (document.commands.length === 0) lines.push("No commands yet.");
  for (const command of document.commands) lines.push(commandLine(command));
  lines.push("");

  lines.push("## Timers", "");
  if (document.timers.length === 0) lines.push("No chat timers yet.");
  for (const timer of document.timers) lines.push(timerLine(timer));
  lines.push("");

  lines.push("## Spam protection", "");
  if (document.filters.blacklist.length === 0) lines.push("- Blocked words: none.");
  else {
    lines.push(`- Blocked words: ${document.filters.blacklist.length}`);
    for (const rule of document.filters.blacklist) lines.push(`  - \`${rule.word}\` — ${actionWords(rule)}`);
  }
  lines.push(`- Allowed words: ${document.filters.whitelist.length}`);
  lines.push(`- ${ruleWords("Links", document.filters.links)}`);
  lines.push(`- ${ratioWords("Caps", document.filters.caps)}`);
  lines.push(`- ${ratioWords("Symbols", document.filters.symbols)}`);
  lines.push(`- Permit window: ${durationWords(document.filters.permitSec)}`);
  lines.push("");

  lines.push("## Regulars", "");
  if (document.regulars.length === 0) lines.push("No regulars yet.");
  for (const login of document.regulars) lines.push(`- ${login}`);
  lines.push("");

  lines.push("## Quotes", "");
  if (document.quotes.length === 0) lines.push("No quotes yet.");
  for (const quote of document.quotes) {
    lines.push(`- "${quote.text.replace(/\s+/g, " ").trim()}"${quote.by ? ` — ${quote.by}` : " — no attribution"}`);
  }

  return `${lines.join("\n")}\n`;
}

function canonicalCommand(command: BotCommand): CanonicalCommand {
  return {
    id: command.id,
    name: command.name,
    response: command.response,
    enabled: command.enabled,
    cooldownSec: command.cooldownSec,
    userCooldownSec: command.userCooldownSec,
    level: command.level,
    aliases: [...command.aliases],
    ...(command.keywords === undefined ? {} : { keywords: [...command.keywords] }),
    count: command.count,
    ...(command.counter === true ? { counter: true } : {}),
    platforms: command.platforms,
  };
}

function canonicalTimer(timer: BotTimer): CanonicalTimer {
  // Only the configuration travels. messageIndex, message, linesSince,
  // lastFiredAt, offlineLinesSince, and offlineLastFiredAt are runtime state.
  return {
    id: timer.id,
    name: timer.name,
    enabled: timer.enabled,
    messages: [...timer.messages],
    mode: timer.mode,
    intervalSec: timer.intervalSec,
    minChatLines: timer.minChatLines,
    offlineIntervalSec: timer.offlineIntervalSec,
    offlineMinChatLines: timer.offlineMinChatLines,
    platforms: timer.platforms,
  };
}

function canonicalQuote(quote: Quote): CanonicalQuote {
  // The numeric id is local sequence, not content: an import assigns fresh ids.
  return { text: quote.text, by: quote.by, at: isoTimestamp(quote.at) };
}

function canonicalFilters(filters: BotFilters): BotFilters {
  return {
    ...filters,
    blacklist: filters.blacklist.map((rule) => ({ ...rule })),
    whitelist: [...filters.whitelist],
    links: { ...filters.links },
    caps: { ...filters.caps },
    symbols: { ...filters.symbols },
  };
}

function isoTimestamp(value: number | Date): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function commandLine(command: CanonicalCommand): string {
  const response = command.response.replace(/\s+/g, " ").trim();
  const preview = response ? (response.length > 80 ? `${response.slice(0, 77)}…` : response) : "(no response)";
  const cooldowns = `${durationWords(command.cooldownSec)} global, ${durationWords(command.userCooldownSec)} per user`;
  const aliases = command.aliases.length > 0 ? command.aliases.join(", ") : "none";
  return `- \`!${command.name}\` — ${preview} (${command.level}; ${cooldowns}; aliases: ${aliases})`;
}

function timerLine(timer: CanonicalTimer): string {
  const lines = `${timer.minChatLines} ${timer.minChatLines === 1 ? "chat line" : "chat lines"}`;
  const mode = timer.mode === "live" ? "live only" : timer.mode === "offline" ? "offline only" : "live and offline";
  const messages = `${timer.messages.length} ${timer.messages.length === 1 ? "message" : "messages"}`;
  return `- **${timer.name}** — every ${durationWords(timer.intervalSec)}, after ${lines}, ${mode}, ${messages}.`;
}

function actionWords(rule: { action: "delete" | "timeout" | "ban"; timeoutSec: number }): string {
  if (rule.action === "ban") return "ban";
  if (rule.action === "timeout") return `${durationWords(rule.timeoutSec)} timeout`;
  return "delete";
}

function ruleWords(label: string, rule: { enabled: boolean; action: "delete" | "timeout"; timeoutSec: number; exemptRegulars: boolean }): string {
  if (!rule.enabled) return `${label}: allowed.`;
  const action = rule.action === "timeout" ? `deleted and timed out for ${durationWords(rule.timeoutSec)}` : "deleted";
  return `${label}: ${action}${rule.exemptRegulars ? "; regulars are exempt" : ""}.`;
}

function ratioWords(
  label: string,
  rule: { enabled: boolean; minLength: number; maxPercent: number; action: "delete" | "timeout"; timeoutSec: number; exemptRegulars: boolean },
): string {
  if (!rule.enabled) return `${label}: allowed.`;
  const action = rule.action === "timeout" ? `deleted and timed out for ${durationWords(rule.timeoutSec)}` : "deleted";
  return `${label}: messages of ${rule.minLength}+ characters with more than ${rule.maxPercent}% ${label.toLowerCase()} are ${action}${rule.exemptRegulars ? "; regulars are exempt" : ""}.`;
}

function durationWords(seconds: number): string {
  if (seconds === 0) return "0 seconds";
  if (seconds % 3600 === 0) return plural(seconds / 3600, "hour");
  if (seconds % 60 === 0) return plural(seconds / 60, "minute");
  return plural(seconds, "second");
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
