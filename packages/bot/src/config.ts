import { normalizeHooks } from "./chat-hook.ts";
import { normalizeKeywords } from "./keywords.ts";
import { normalizeQuotes } from "./quotes.ts";
import { normalizePlatformTarget } from "../../../src/shared/platform/target.ts";
import { defaultThanks, normalizeThanks } from "./thanks.ts";
import { asRecord, clampInt, commandName, slugToken } from "./values.ts";
import { defaultShoutout } from "../../../src/shared/bot-model.ts";
import { shoutoutAudienceFrom } from "../../../src/shared/shoutout-play.ts";
import { validateBotServerUrl } from "../../../src/shared/bot-server-url.ts";
import { parseBlockedWord } from "../../../src/shared/blocked-words.ts";
import { isYoutubeChannelId } from "../../../src/shared/values.ts";
import type {
  BotAccounts,
  BotCommand,
  BotFile,
  BotFilters,
  BotTimer,
  FilterWord,
  ModLogEntry as DeskLogEntry,
  ShoutoutSettings,
  TimerMode,
  UserLevel,
} from "../../../src/shared/bot-model.ts";

export { commandName, defaultShoutout, validateBotServerUrl };

export type {
  BotAccountMode,
  BotAccounts,
  BotCommand,
  BotDecision,
  BotFile,
  BotFilters,
  BotTimer,
  ChannelFacts,
  ChatHook,
  ChatLine,
  FilterAction,
  FilterWord,
  HelixLookup,
  PlatformTarget,
  Quote,
  ShoutoutSettings,
  ThanksSettings,
  TimerMode,
  TimerPhase,
  UserLevel,
} from "../../../src/shared/bot-model.ts";

/**
 * The viewer a moderation action is about, as the bot read it right before
 * acting: the login, the platform's id for them once it has one, and the
 * chat line when the action is about a message (a filter's punishment). A
 * moderator naming a viewer bans no message, so that one is null.
 */
export interface ModTarget {
  author: string;
  userId: string | null;
  message: { id: string; text: string } | null;
}

/**
 * What a moderation action left behind once it ran: the timeout it set,
 * whether the viewer is banned now, and that it also removed the message.
 * Null when the only thing it did was remove a message: nothing is left.
 */
export type ModResult = null | { deleted?: true; timeoutSec?: number; banned?: boolean };

/**
 * One line of the bot's moderation log. This is the row the desk shows, and
 * `before` and `after` are on an entry only for an action that changes
 * something: a ban, a timeout, an unban, or a deleted message. They are what
 * the action found and what it left. An action that changes nothing (a
 * command, a timer, a hook call) has neither. A `before` of null is a target
 * the platform could not read for the bot; the action is never failed by
 * reading it.
 */
export interface ModLogEntry extends DeskLogEntry {
  before?: ModTarget | null;
  after?: ModResult;
}

export const BOT_SCOPES = [
  "user:read:chat",
  "user:write:chat",
  "user:bot",
  "moderator:manage:chat_messages",
  "moderator:manage:banned_users",
  "moderator:read:followers",
  "moderation:read",
] as const;

export const PORTAL_SCOPES = ["user:read:moderated_channels"] as const;
export const DEFAULT_PORTAL_PORT = 4788;

/** Browser-facing origin. Twitch only accepts localhost, not 127.0.0.1, as a redirect. The socket still binds 127.0.0.1. */
export function portalBase(publicUrl: string, port: number): string {
  const trimmed = publicUrl.trim().replace(/\/$/, "");
  if (trimmed) return trimmed;
  return `http://localhost:${port}`;
}

export function defaultFilters(): BotFilters {
  return {
    blacklist: [],
    whitelist: [],
    links: { enabled: false, action: "delete", timeoutSec: 30, exemptRegulars: true },
    caps: { enabled: false, minLength: 20, maxPercent: 80, action: "delete", timeoutSec: 30, exemptRegulars: true },
    symbols: { enabled: false, minLength: 20, maxPercent: 70, action: "delete", timeoutSec: 30, exemptRegulars: true },
    permitSec: 60,
    platforms: "twitch",
    blacklistExemptRegulars: true,
    presetDecided: false,
  };
}

export function defaultAccounts(): BotAccounts {
  return { twitch: "bot", youtube: "bot" };
}

export function normalizeShoutout(value: unknown): ShoutoutSettings {
  const base = defaultShoutout();
  const row = asRecord(value);
  if (!row) return base;
  const template = typeof row.template === "string" && row.template.trim() ? row.template.trim().slice(0, 450) : base.template;
  return { template, helix: row.helix !== false, audience: shoutoutAudienceFrom(row) };
}

export function defaultBotFile(): BotFile {
  return {
    channelLogin: "",
    broadcasterId: "",
    youtubeChannelId: "",
    accounts: defaultAccounts(),
    youtubeApiPoll: false,
    portalModeratorWrites: false,
    portalPort: DEFAULT_PORTAL_PORT,
    bindHost: "127.0.0.1",
    publicUrl: "",
    commands: [],
    timers: [],
    filters: defaultFilters(),
    quotes: [],
    thanks: defaultThanks(),
    shoutout: defaultShoutout(),
    hooks: [],
    regulars: [],
  };
}

const LEVELS: UserLevel[] = ["everyone", "regular", "sub", "vip", "mod", "broadcaster"];

export function normalizeBotFile(value: unknown): BotFile {
  const row = asRecord(value);
  const base = defaultBotFile();
  if (!row) return base;
  return {
    channelLogin: cleanLogin(row.channelLogin) || base.channelLogin,
    broadcasterId: digits(row.broadcasterId),
    youtubeChannelId: youtubeChannelId(row.youtubeChannelId),
    accounts: normalizeAccounts(row.accounts),
    youtubeApiPoll: row.youtubeApiPoll === true,
    portalModeratorWrites: row.portalModeratorWrites === true,
    portalPort: clampInt(row.portalPort, 1024, 65535, base.portalPort),
    bindHost: row.bindHost === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1",
    publicUrl: typeof row.publicUrl === "string" ? row.publicUrl.trim().slice(0, 200) : "",
    commands: Array.isArray(row.commands) ? uniqueCommands(row.commands.map(normalizeCommand).filter((item): item is BotCommand => item !== null)) : [],
    timers: Array.isArray(row.timers) ? row.timers.map(normalizeTimer).filter((item): item is BotTimer => item !== null) : [],
    filters: normalizeFilters(row.filters),
    quotes: normalizeQuotes(row.quotes),
    thanks: normalizeThanks(row.thanks),
    shoutout: normalizeShoutout(row.shoutout),
    hooks: normalizeHooks(row.hooks),
    regulars: normalizeRegulars(row.regulars),
  };
}

/**
 * Regulars are login names, stored normalized so no path can persist an
 * unnormalized list: trimmed, lowercased, empties dropped, deduped, and capped.
 */
export function normalizeRegulars(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const login = item.trim().toLowerCase();
    if (!login || out.includes(login)) continue;
    out.push(login);
    if (out.length >= 500) break;
  }
  return out;
}

export function normalizeCommand(value: unknown): BotCommand | null {
  const row = asRecord(value);
  if (!row) return null;
  const name = commandName(typeof row.name === "string" ? row.name : "");
  if (!name) return null;
  const aliases = Array.isArray(row.aliases)
    ? row.aliases.map((item) => commandName(typeof item === "string" ? item : "")).filter((item) => item && item !== name)
    : [];
  return {
    id: slugId(typeof row.id === "string" ? row.id : name),
    name,
    response: typeof row.response === "string" ? row.response.slice(0, 450) : "",
    enabled: row.enabled !== false,
    cooldownSec: clampInt(row.cooldownSec, 0, 86400, 5),
    userCooldownSec: clampInt(row.userCooldownSec, 0, 86400, 15),
    level: LEVELS.includes(row.level as UserLevel) ? (row.level as UserLevel) : "everyone",
    aliases,
    keywords: normalizeKeywords(row.keywords),
    count: clampInt(row.count, 0, 1_000_000_000, 0),
    // `counter` is only written when it is on, so a text command keeps the
    // same shape older files had. Missing reads the same as false.
    ...(row.counter === true ? { counter: true } : {}),
    platforms: normalizePlatformTarget(row.platforms),
  };
}

export function normalizeTimer(value: unknown): BotTimer | null {
  const row = asRecord(value);
  if (!row) return null;
  const name = typeof row.name === "string" ? row.name.trim().slice(0, 40) : "";
  const messages = timerMessagesFrom(row);
  if (!name || messages.length === 0) return null;
  const mode: TimerMode = row.mode === "live" || row.mode === "offline" || row.mode === "both" ? row.mode : "both";
  const intervalSec = clampInt(row.intervalSec, 15, 86400, 600);
  const minChatLines = clampInt(row.minChatLines, 0, 500, 5);
  const messageIndex = clampInt(row.messageIndex, 0, messages.length - 1, 0);
  return {
    id: slugId(typeof row.id === "string" ? row.id : name),
    name,
    enabled: row.enabled !== false,
    messages,
    messageIndex,
    message: messages[messageIndex] ?? messages[0] ?? "",
    mode,
    intervalSec,
    minChatLines,
    linesSince: clampInt(row.linesSince, 0, 100000, 0),
    lastFiredAt: finiteTime(row.lastFiredAt),
    offlineIntervalSec: clampInt(row.offlineIntervalSec, 15, 86400, intervalSec),
    offlineMinChatLines: clampInt(row.offlineMinChatLines, 0, 500, minChatLines),
    offlineLinesSince: clampInt(row.offlineLinesSince, 0, 100000, 0),
    offlineLastFiredAt: finiteTime(row.offlineLastFiredAt),
    platforms: normalizePlatformTarget(row.platforms),
  };
}

/** Older timers have one message and no mode. They keep posting on that same interval live or offline. */
export function timerMessagesFrom(row: Record<string, unknown>): string[] {
  const out: string[] = [];
  const push = (value: unknown): void => {
    const text = timerLine(value);
    if (!text || out.length >= 30) return;
    out.push(text.slice(0, 450));
  };
  if (Array.isArray(row.messages)) {
    for (const item of row.messages) push(item);
  }
  if (out.length === 0) push(row.message);
  return out;
}

export function normalizeFilters(value: unknown): BotFilters {
  const row = asRecord(value);
  const base = defaultFilters();
  if (!row) return base;
  const links = asRecord(row.links);
  const caps = asRecord(row.caps);
  const symbols = asRecord(row.symbols);
  return {
    blacklist: Array.isArray(row.blacklist) ? row.blacklist.map(parseBlockedWord).filter((item): item is FilterWord => item !== null).slice(0, 200) : [],
    whitelist: stringList(row.whitelist),
    links: {
      enabled: links?.enabled === true,
      action: links?.action === "timeout" ? "timeout" : "delete",
      timeoutSec: clampInt(links?.timeoutSec, 1, 1209600, 30),
      // Only an explicit false turns the exemption off, so an older file or a
      // partial save leaves it on.
      exemptRegulars: links?.exemptRegulars !== false,
    },
    caps: ratioRule(caps, base.caps),
    symbols: ratioRule(symbols, base.symbols),
    permitSec: clampInt(row.permitSec, 5, 3600, 60),
    platforms: normalizePlatformTarget(row.platforms),
    blacklistExemptRegulars: row.blacklistExemptRegulars !== false,
    // Rebuilt field by field, so this must be here: a save that does not
    // mention the flag would otherwise strip it on the way to disk.
    presetDecided: row.presetDecided === true,
  };
}

function ratioRule(
  row: Record<string, unknown> | null,
  fallback: BotFilters["caps"],
): BotFilters["caps"] {
  if (!row) return fallback;
  return {
    enabled: row.enabled === true,
    minLength: clampInt(row.minLength, 5, 200, fallback.minLength),
    maxPercent: clampInt(row.maxPercent, 10, 100, fallback.maxPercent),
    action: row.action === "timeout" ? "timeout" : "delete",
    timeoutSec: clampInt(row.timeoutSec, 1, 1209600, fallback.timeoutSec),
    exemptRegulars: row.exemptRegulars !== false,
  };
}

/** The most commands the bot keeps. A save past the last one is not kept. */
export const COMMAND_CAP = 400;

function uniqueCommands(commands: BotCommand[]): BotCommand[] {
  const seen = new Set<string>();
  const out: BotCommand[] = [];
  for (const command of commands) {
    if (seen.has(command.name)) continue;
    seen.add(command.name);
    out.push(command);
  }
  return out.slice(0, COMMAND_CAP);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const word = item.trim().toLowerCase().slice(0, 60);
    if (word.length < 2 || out.includes(word)) continue;
    out.push(word);
    if (out.length >= 100) break;
  }
  return out;
}

function timerLine(value: unknown): string {
  if (typeof value === "string") return value.trim();
  const row = asRecord(value);
  if (!row || row.enabled === false) return "";
  const text = row.message ?? row.text ?? row.content;
  return typeof text === "string" ? text.trim() : "";
}

function finiteTime(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function slugId(value: string): string {
  return slugToken(value, "id");
}

function cleanLogin(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/^#/, "").toLowerCase().slice(0, 25) : "";
}

function digits(value: unknown): string {
  return typeof value === "string" && /^\d{1,20}$/.test(value) ? value : "";
}

function youtubeChannelId(value: unknown): string {
  return isYoutubeChannelId(value) ? value.trim() : "";
}

function normalizeAccounts(value: unknown): BotAccounts {
  const row = asRecord(value);
  const base = defaultAccounts();
  if (!row) return base;
  return {
    twitch: row.twitch === "channel" ? "channel" : "bot",
    youtube: row.youtube === "channel" ? "channel" : "bot",
  };
}
