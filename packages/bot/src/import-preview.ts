import { brand } from "../../../src/shared/brand.ts";
import { filterReplaceDisclosure, type ImportedQuote, type ImportPreview, type ImportSource, type TwitchRewardDraft } from "../../../src/shared/import-preview.ts";
import { normalizeCommand, normalizeFilters, normalizeRegulars, normalizeTimer, type BotCommand, type BotTimer, type UserLevel } from "./model.ts";
import { dedupeCommands, dedupeQuotes, dedupeTimers } from "./import-merge.ts";
import { importStreamElements } from "./se.ts";
import { explainFirebotImport } from "../../../src/shared/redeems.ts";
import { jsonObject } from "../../../src/shared/record.ts";
import { numberOr } from "./values.ts";

export type { BotImportAddResult, ImportApplyResult, ImportCollisions, ImportedQuote, ImportPreview, ImportSource, TwitchRewardDraft } from "../../../src/shared/import-preview.ts";

const EMPTY: ImportPreview = {
  source: "none",
  commands: [],
  timers: [],
  effects: [],
  twitchRewards: [],
  filters: null,
  filtersChange: null,
  regulars: [],
  quotes: [],
  collisions: { commands: [], timers: [], regulars: [] },
  skipped: [],
  notes: [],
  needsReconnect: false,
};

/** Read pasted JSON. A token string is refused here so it is not copied into the preview. */
export function previewImport(payload: unknown): ImportPreview {
  let value = payload;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
      return noteOnly("Paste exported JSON in this box. A StreamElements JWT or Nightbot token goes in the token field and is not saved.");
    }
    try {
      value = JSON.parse(trimmed) as unknown;
    } catch {
      return noteOnly("That JSON could not be read.");
    }
  }
  return previewValue(value);
}

/** Rewards returned by Helix Get Custom Reward. No sound or video is included. */
export function previewTwitchRewards(rewards: readonly TwitchRewardDraft[]): ImportPreview {
  const twitchRewards: TwitchRewardDraft[] = [];
  const skipped: string[] = [];
  for (const reward of rewards) {
    const id = reward.id.trim();
    const title = reward.title.trim();
    if (!id || !title) {
      pushSkip(skipped, "A Twitch reward had no title or id.");
      continue;
    }
    if (twitchRewards.length >= 50) {
      pushSkip(skipped, "Further items were skipped.");
      break;
    }
    twitchRewards.push({
      id: id.slice(0, 80),
      title: title.slice(0, 80),
      cost: Number.isFinite(reward.cost) ? Math.max(0, Math.round(reward.cost)) : 0,
      enabled: reward.enabled !== false,
    });
  }
  const notes = twitchRewards.length > 0 ? twitchNotes() : ["Twitch returned no custom rewards."];
  return {
    ...EMPTY,
    source: twitchRewards.length > 0 ? "twitch" : "none",
    twitchRewards,
    skipped,
    notes,
  };
}

function previewValue(payload: unknown): ImportPreview {
  const notes: string[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  const note = (text: string): void => {
    if (seen.has(text) || notes.length >= 12) return;
    seen.add(text);
    notes.push(text);
  };
  const root = jsonObject(payload);
  if (root && root.format === "stream-cleric-bot") {
    return previewCanonical(root);
  }
  if (root && isRawConfigExport(root)) {
    return previewRawExport(root);
  }
  if (
    root &&
    (typeof root.jwt === "string" ||
      typeof root.seJwt === "string" ||
      typeof root.access_token === "string" ||
      typeof root.accessToken === "string")
  ) {
    note("A token in that file was ignored and was not saved.");
  }

  const firebot = explainFirebotImport(payload);
  for (const line of firebot.skipped) pushSkip(skipped, line);
  const effects = firebot.imported.slice(0, 50);
  if (firebot.imported.length > 50) pushSkip(skipped, "Further items were skipped.");

  const twitchRewards = readHelixRewards(payload, skipped);
  const commandRows = rowsFor(payload, "commands");
  const timerRows = rowsFor(payload, "timers");
  const seCommands: unknown[] = [];
  const seTimers: unknown[] = [];
  const commands: BotCommand[] = [];
  const timers: BotTimer[] = [];
  let nightbotCommands = 0;
  let nightbotTimers = 0;
  let streamClericCommands = 0;
  let streamClericTimers = 0;
  let genericCommands = 0;
  let genericTimers = 0;

  for (const value of commandRows) {
    const row = jsonObject(value);
    if (!row) {
      pushSkip(skipped, "A command was not an object.");
      continue;
    }
    if (isDefaultNightbot(row)) {
      pushSkip(skipped, `Nightbot built-in ${labelName(row)} has no message to copy.`);
      continue;
    }
    if (isNightbotCommand(row)) {
      const mapped = mapNightbotCommand(row, note);
      if (!mapped) {
        pushSkip(skipped, `Nightbot command ${labelName(row)} has no message to copy.`);
        continue;
      }
      if (commands.length >= 200) {
        pushSkip(skipped, "Further items were skipped.");
        continue;
      }
      commands.push(mapped);
      nightbotCommands += 1;
      continue;
    }
    if (isSeCommand(row)) {
      seCommands.push(row);
      continue;
    }
    if (isStreamClericCommand(row)) {
      const mapped = normalizeCommand(row);
      if (!mapped?.response.trim()) {
        pushSkip(skipped, `Command ${labelName(row)} has no response.`);
        continue;
      }
      if (commands.length >= 200) {
        pushSkip(skipped, "Further items were skipped.");
        continue;
      }
      commands.push(mapped);
      streamClericCommands += 1;
      continue;
    }
    const aliased = aliasCommand(row, skipped);
    if (aliased) {
      if (commands.length >= 200) {
        pushSkip(skipped, "Further items were skipped.");
        continue;
      }
      commands.push(aliased);
      genericCommands += 1;
      continue;
    }
    pushSkip(skipped, `Skipped ${labelName(row)} because it had no recognizable message. Fields: ${Object.keys(row).join(", ") || "(none)"}.`);
  }

  for (const value of timerRows) {
    const row = jsonObject(value);
    if (!row) {
      pushSkip(skipped, "A timer was not an object.");
      continue;
    }
    if (isNightbotTimer(row)) {
      const mapped = mapNightbotTimer(row, skipped);
      if (!mapped) continue;
      if (timers.length >= 100) {
        pushSkip(skipped, "Further items were skipped.");
        continue;
      }
      timers.push(mapped);
      nightbotTimers += 1;
      continue;
    }
    if (isSeTimer(row)) {
      seTimers.push(row);
      continue;
    }
    if (isStreamClericTimer(row)) {
      const mapped = normalizeTimer(row);
      if (!mapped) {
        pushSkip(skipped, `Timer ${labelName(row)} has no message.`);
        continue;
      }
      if (timers.length >= 100) {
        pushSkip(skipped, "Further items were skipped.");
        continue;
      }
      timers.push(mapped);
      streamClericTimers += 1;
      continue;
    }
    const aliased = aliasTimer(row, skipped);
    if (aliased) {
      if (timers.length >= 100) {
        pushSkip(skipped, "Further items were skipped.");
        continue;
      }
      timers.push(aliased);
      genericTimers += 1;
      continue;
    }
    pushSkip(skipped, `Skipped ${labelName(row)} because it had no recognizable message. Fields: ${Object.keys(row).join(", ") || "(none)"}.`);
  }

  if (seCommands.length > 0 || seTimers.length > 0) {
    const imported = importStreamElements({ commands: seCommands }, { timers: seTimers });
    for (const command of imported.commands) {
      if (!command.response.trim()) {
        pushSkip(skipped, `Command !${command.name} has no response.`);
        continue;
      }
      if (commands.length >= 200) {
        pushSkip(skipped, "Further items were skipped.");
        continue;
      }
      commands.push(command);
    }
    for (const timer of imported.timers) {
      if (timers.length >= 100) {
        pushSkip(skipped, "Further items were skipped.");
        continue;
      }
      timers.push(timer);
    }
  }

  if (nightbotCommands > 0) note("Nightbot commands start on Twitch. Change a command if it should also run elsewhere.");
  if (nightbotTimers > 0) {
    note("Nightbot timers are copied as live timers.");
    note(`Nightbot line counts are per 5 minutes. ${brand.displayName} waits for that many chat lines since the timer last posted.`);
  }
  if (effects.length > 0) note("Firebot paths are copied onto empty redeems. A redeem that already has a file is left alone.");
  if (twitchRewards.length > 0) notes.push(...twitchNotes().filter((line) => !notes.includes(line)));

  const kinds = new Set<ImportSource>();
  if (effects.length > 0 || firebot.skipped.length > 0) kinds.add("firebot");
  if (twitchRewards.length > 0) kinds.add("twitch");
  if (nightbotCommands > 0 || nightbotTimers > 0) kinds.add("nightbot");
  if (seCommands.length > 0 || seTimers.length > 0) kinds.add("streamelements");
  if (streamClericCommands > 0 || streamClericTimers > 0) kinds.add("stream-cleric");
  if (genericCommands > 0 || genericTimers > 0) kinds.add("generic");
  const source: ImportSource = kinds.size === 0 ? "none" : kinds.size === 1 ? [...kinds][0]! : "mixed";
  if (source === "none") note("That JSON did not contain commands, timers, or rewards.");
  // A generic payload may still carry the bot's own regular and quote lists.
  const genericRegulars = root && Array.isArray(root.regulars) ? normalizeRegulars(root.regulars) : [];
  const genericQuotes = root && Array.isArray(root.quotes) ? canonicalQuotes(root.quotes, skipped, true) : [];
  return {
    source,
    commands: dedupeCommands(commands),
    timers: dedupeTimers(timers),
    effects,
    twitchRewards,
    filters: null,
    filtersChange: null,
    regulars: genericRegulars,
    quotes: genericQuotes,
    collisions: { commands: [], timers: [], regulars: [] },
    skipped,
    notes,
    needsReconnect: false,
  };
}

/** The canonical export (#713): a `format: "stream-cleric-bot"` object read at full fidelity. */
function previewCanonical(root: Record<string, unknown>): ImportPreview {
  const version = root.version;
  // The format doc says a missing version is v1. An explicitly newer or
  // unreadable version still refuses (#813a).
  if (version !== undefined && version !== 1) {
    if (typeof version === "number" && version > 1) {
      return noteOnly(`This export is bot format version ${version}, which is newer than this build reads. Update ${brand.displayName} to import it.`);
    }
    return noteOnly(`This export has no version this build can read. Update ${brand.displayName}, or re-export from a current install.`);
  }

  const skipped: string[] = [];
  const knownTop = new Set(["format", "version", "source", "exportedAt", "commands", "timers", "filters", "regulars", "quotes"]);
  for (const key of Object.keys(root)) {
    if (!knownTop.has(key)) pushSkip(skipped, `Unknown section ${key} was not imported.`);
  }

  const commands = canonicalCommands(root.commands, skipped);
  const timers = canonicalTimers(root.timers, skipped);
  const filters = root.filters !== undefined ? canonicalFilters(root.filters, skipped) : null;
  const regulars = Array.isArray(root.regulars) ? normalizeRegulars(root.regulars) : [];
  const quotes = canonicalQuotes(root.quotes, skipped);

  return {
    source: "stream-cleric",
    commands,
    timers,
    effects: [],
    twitchRewards: [],
    filters,
    filtersChange: filterReplaceDisclosure("stream-cleric", filters),
    regulars,
    quotes,
    collisions: { commands: [], timers: [], regulars: [] },
    skipped,
    notes: [],
    needsReconnect: false,
  };
}

/** The raw config export the desk downloads: every section the bot file holds, with its runtime state. */
const RAW_EXPORT_SECTIONS = new Set([
  "exportedAt",
  "channelLogin",
  "broadcasterId",
  "youtubeChannelId",
  "accounts",
  "commands",
  "timers",
  "filters",
  "quotes",
  "thanks",
  "shoutout",
  "hooks",
  "regulars",
]);

/** Why the raw export's non-portable sections are not applied. Naming them is the fix (#813c). */
const RAW_EXPORT_NOT_IMPORTED: Record<string, string> = {
  channelLogin: "the channel binding is set by the login, not by an import",
  broadcasterId: "the channel binding is set by the login, not by an import",
  youtubeChannelId: "the YouTube channel binding is set by the login, not by an import",
  accounts: "which account posts is a local sign-in choice, not portable configuration",
  thanks: "thank-you settings are not part of the portable import",
  shoutout: "shoutout settings are not part of the portable import",
  hooks: "chat hooks and their signing secrets are not part of the portable import",
};

function isRawConfigExport(root: Record<string, unknown>): boolean {
  // The raw export is the only file the app writes with exportedAt and accounts.
  return typeof root.exportedAt === "string" && root.accounts !== undefined && (Array.isArray(root.commands) || Array.isArray(root.timers));
}

/**
 * The app's own raw config export. Commands, timers, filters, regulars, and
 * quotes import at full fidelity; every other section the export carries is
 * named in the report as not imported, with a reason, so a re-import never
 * silently drops one (#813c).
 */
function previewRawExport(root: Record<string, unknown>): ImportPreview {
  const skipped: string[] = [];
  for (const key of Object.keys(root)) {
    if (RAW_EXPORT_SECTIONS.has(key)) continue;
    pushSkip(skipped, `Section ${key} was not imported: this build does not know it.`);
  }
  for (const [key, reason] of Object.entries(RAW_EXPORT_NOT_IMPORTED)) {
    if (root[key] !== undefined) pushSkip(skipped, `Section ${key} was not imported: ${reason}.`);
  }
  const commands = canonicalCommands(root.commands, skipped);
  const timers = canonicalTimers(root.timers, skipped, true);
  const filters = root.filters !== undefined ? canonicalFilters(root.filters, skipped) : null;
  const regulars = Array.isArray(root.regulars) ? normalizeRegulars(root.regulars) : [];
  const quotes = canonicalQuotes(root.quotes, skipped, true);
  return {
    source: "stream-cleric",
    commands,
    timers,
    effects: [],
    twitchRewards: [],
    filters,
    filtersChange: filterReplaceDisclosure("stream-cleric", filters),
    regulars,
    quotes,
    collisions: { commands: [], timers: [], regulars: [] },
    skipped,
    notes: [],
    needsReconnect: false,
  };
}

/** The fields normalizeFilters reads. Anything else a canonical export carries is dropped, so it is named (#813b). */
const FILTER_KEYS = new Set([
  "blacklist",
  "whitelist",
  "links",
  "caps",
  "symbols",
  "permitSec",
  "platforms",
  "blacklistExemptRegulars",
  "presetDecided",
]);
const LINK_RULE_KEYS = new Set(["enabled", "action", "timeoutSec", "exemptRegulars"]);
const RATIO_RULE_KEYS = new Set(["enabled", "minLength", "maxPercent", "action", "timeoutSec", "exemptRegulars"]);

function canonicalFilters(value: unknown, skipped: string[]): ReturnType<typeof normalizeFilters> {
  const row = jsonObject(value);
  if (row) {
    const unknown: string[] = [];
    for (const key of Object.keys(row)) if (!FILTER_KEYS.has(key)) unknown.push(key);
    for (const [name, keys] of [
      ["links", LINK_RULE_KEYS],
      ["caps", RATIO_RULE_KEYS],
      ["symbols", RATIO_RULE_KEYS],
    ] as const) {
      const rule = jsonObject(row[name]);
      if (!rule) continue;
      for (const key of Object.keys(rule)) if (!keys.has(key)) unknown.push(`${name}.${key}`);
    }
    if (unknown.length > 0) {
      pushSkip(skipped, `Unrecognized spam protection fields were not imported: ${[...new Set(unknown)].join(", ")}.`);
    }
  }
  return normalizeFilters(value);
}

const CANONICAL_COMMAND_KEYS = new Set([
  "id",
  "name",
  "response",
  "enabled",
  "cooldownSec",
  "userCooldownSec",
  "level",
  "aliases",
  "keywords",
  "count",
  "counter",
  "platforms",
]);

const CANONICAL_TIMER_KEYS = new Set([
  "id",
  "name",
  "enabled",
  "messages",
  "mode",
  "intervalSec",
  "minChatLines",
  "offlineIntervalSec",
  "offlineMinChatLines",
  "platforms",
]);

/** Runtime state the raw config export carries. It is not configuration, so it is ignored rather than reported (#813c). */
const TIMER_RUNTIME_KEYS = new Set(["messageIndex", "message", "linesSince", "lastFiredAt", "offlineLinesSince", "offlineLastFiredAt"]);

function canonicalCommands(value: unknown, skipped: string[]): BotCommand[] {
  if (!Array.isArray(value)) return [];
  const out: BotCommand[] = [];
  const unknownFields: string[] = [];
  for (const item of value) {
    const row = jsonObject(item);
    if (!row) {
      pushSkip(skipped, "A command was not an object.");
      continue;
    }
    for (const key of Object.keys(row)) {
      if (!CANONICAL_COMMAND_KEYS.has(key)) unknownFields.push(key);
    }
    const command = normalizeCommand(row);
    if (!command) {
      pushSkip(skipped, `Command ${labelName(row)} has no name.`);
      continue;
    }
    out.push(command);
  }
  if (unknownFields.length > 0) {
    pushSkip(skipped, `Unrecognized command fields were not imported: ${[...new Set(unknownFields)].join(", ")}.`);
  }
  const deduped = dedupeCommands(out);
  // The shared pipeline caps silently; the preview still says so, the way it
  // always has, rather than dropping the overflow unreported (#813).
  if (new Set(out.map((command) => command.name)).size > deduped.length) pushSkip(skipped, "Further items were skipped.");
  return deduped;
}

function canonicalTimers(value: unknown, skipped: string[], allowRuntime = false): BotTimer[] {
  if (!Array.isArray(value)) return [];
  const out: BotTimer[] = [];
  const unknownFields: string[] = [];
  for (const item of value) {
    const row = jsonObject(item);
    if (!row) {
      pushSkip(skipped, "A timer was not an object.");
      continue;
    }
    for (const key of Object.keys(row)) {
      if (CANONICAL_TIMER_KEYS.has(key)) continue;
      if (allowRuntime && TIMER_RUNTIME_KEYS.has(key)) continue;
      unknownFields.push(key);
    }
    // Canonical rows omit runtime state, so normalizeTimer derives the next
    // message from messages[0]. A row with no message is not a timer.
    const timer = normalizeTimer(row);
    if (!timer) {
      pushSkip(skipped, `Timer ${labelName(row)} has no message.`);
      continue;
    }
    out.push(timer);
  }
  if (unknownFields.length > 0) {
    pushSkip(skipped, `Unrecognized timer fields were not imported: ${[...new Set(unknownFields)].join(", ")}.`);
  }
  const deduped = dedupeTimers(out);
  if (new Set(out.map((timer) => timer.name.toLowerCase())).size > deduped.length) pushSkip(skipped, "Further items were skipped.");
  return deduped;
}

function canonicalQuotes(value: unknown, skipped: string[], allowId = false): ImportedQuote[] {
  if (!Array.isArray(value)) return [];
  const out: ImportedQuote[] = [];
  const unknownFields: string[] = [];
  for (const item of value) {
    const row = jsonObject(item);
    if (!row) continue;
    for (const key of Object.keys(row)) {
      if (key === "text" || key === "by" || key === "at") continue;
      if (allowId && key === "id") continue;
      unknownFields.push(key);
    }
    const text = typeof row.text === "string" ? row.text.trim() : "";
    if (!text) {
      pushSkip(skipped, "A quote had no text and was skipped.");
      continue;
    }
    let at = 0;
    if (row.at !== undefined) {
      const parsed =
        typeof row.at === "string"
          ? Date.parse(row.at)
          : typeof row.at === "number" && Number.isFinite(row.at)
            ? row.at
            : Number.NaN;
      if (!Number.isFinite(parsed)) {
        pushSkip(skipped, `Quote "${text.slice(0, 40)}" has an unreadable date and was skipped.`);
        continue;
      }
      at = parsed;
    }
    out.push({
      text: text.slice(0, 400),
      by: typeof row.by === "string" ? row.by.slice(0, 25) : "",
      at,
    });
  }
  if (unknownFields.length > 0) {
    pushSkip(skipped, `Unrecognized quote fields were not imported: ${[...new Set(unknownFields)].join(", ")}.`);
  }
  return dedupeQuotes(out);
}

/** The alias vocabulary from docs/bot-config-format.md, used to rescue foreign rows nothing else recognized. */
const ALIAS_LEVEL_NAMES: Record<string, UserLevel> = {
  everyone: "everyone",
  subscriber: "sub",
  regular: "regular",
  vip: "vip",
  moderator: "mod",
  owner: "broadcaster",
};

function aliasLevel(value: unknown): UserLevel | null {
  if (typeof value === "number" || (typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value)))) {
    const number = Number(value);
    return Number.isFinite(number) ? seLevel(number) : null;
  }
  if (typeof value === "string") {
    const key = value.trim().toLowerCase();
    return ALIAS_LEVEL_NAMES[key] ?? null;
  }
  return null;
}

/** The StreamElements numeric access-level tiers. */
function seLevel(level: number): UserLevel {
  if (level <= 100) return "everyone";
  if (level < 300) return "sub";
  if (level < 400) return "vip";
  if (level < 1000) return "mod";
  return "broadcaster";
}

const ALIAS_COMMAND_KEYS = new Set(["command", "trigger", "name", "message", "reply", "response", "permission", "level"]);
const ALIAS_TIMER_KEYS = new Set(["name", "command", "trigger", "message", "reply", "response", "interval", "intervalMinutes", "chatLines", "lines", "enabled"]);

function aliasCommand(row: Record<string, unknown>, skipped: string[]): BotCommand | null {
  const name = text(row.command) || text(row.trigger) || text(row.name);
  const response = text(row.message) || text(row.reply) || text(row.response);
  if (!name || !response) return null;
  const unknown = Object.keys(row).filter((key) => !ALIAS_COMMAND_KEYS.has(key));
  if (unknown.length > 0) pushSkip(skipped, `Unrecognized command fields were not imported: ${[...new Set(unknown)].join(", ")}.`);
  const level = "permission" in row ? aliasLevel(row.permission) : "level" in row ? aliasLevel(row.level) : null;
  return normalizeCommand({
    name,
    response,
    ...(level ? { level } : {}),
  });
}

function aliasTimer(row: Record<string, unknown>, skipped: string[]): BotTimer | null {
  const message = text(row.message) || text(row.reply) || text(row.response);
  if (!message) return null;
  const intervalSec = aliasInterval(row);
  if (intervalSec == null) return null;
  const unknown = Object.keys(row).filter((key) => !ALIAS_TIMER_KEYS.has(key));
  if (unknown.length > 0) pushSkip(skipped, `Unrecognized timer fields were not imported: ${[...new Set(unknown)].join(", ")}.`);
  const name = (text(row.name) || text(row.command) || text(row.trigger) || "timer").slice(0, 40);
  const input: Record<string, unknown> = {
    name,
    message,
    intervalSec,
    offlineIntervalSec: intervalSec,
    platforms: "twitch",
  };
  if (typeof row.chatLines === "number" || typeof row.lines === "number") {
    const lines = typeof row.chatLines === "number" ? row.chatLines : typeof row.lines === "number" ? row.lines : 0;
    input.minChatLines = Math.round(lines);
    input.offlineMinChatLines = Math.round(lines);
  }
  return normalizeTimer(input);
}

function aliasInterval(row: Record<string, unknown>): number | null {
  if (typeof row.interval === "number" && Number.isFinite(row.interval)) return Math.round(row.interval);
  if (typeof row.intervalMinutes === "number" && Number.isFinite(row.intervalMinutes)) return Math.round(row.intervalMinutes * 60);
  return null;
}

function twitchNotes(): string[] {
  return [
    "Twitch does not include sound or video files. Each reward is saved as a redeem with no file.",
    "Rewards you already saved are left as they are, including any file you set.",
    "This does not create rewards on Twitch and does not create actions.",
  ];
}

function readHelixRewards(payload: unknown, skipped: string[]): TwitchRewardDraft[] {
  const root = jsonObject(payload);
  const list = Array.isArray(payload)
    ? payload
    : root && Array.isArray(root.data)
      ? root.data
      : root && Array.isArray(root.rewards)
        ? root.rewards
        : [];
  const out: TwitchRewardDraft[] = [];
  for (const value of list) {
    if (!isHelixReward(value)) continue;
    const row = jsonObject(value);
    if (!row || typeof row.id !== "string" || typeof row.title !== "string") continue;
    if (out.length >= 50) {
      pushSkip(skipped, "Further items were skipped.");
      break;
    }
    out.push({
      id: row.id.trim().slice(0, 80),
      title: row.title.trim().slice(0, 80),
      cost: typeof row.cost === "number" && Number.isFinite(row.cost) ? Math.max(0, Math.round(row.cost)) : 0,
      enabled: row.is_enabled !== false,
    });
  }
  return out;
}

function isHelixReward(value: unknown): boolean {
  const row = jsonObject(value);
  if (!row || "effects" in row || "twitchData" in row) return false;
  return (
    typeof row.id === "string" &&
    typeof row.title === "string" &&
    typeof row.cost === "number" &&
    (typeof row.is_enabled === "boolean" || typeof row.broadcaster_id === "string")
  );
}

function rowsFor(payload: unknown, key: "commands" | "timers"): unknown[] {
  if (Array.isArray(payload)) {
    if (key === "commands") return payload.some((item) => isCommandRow(item)) ? payload : [];
    return payload.some((item) => isTimerRow(item)) && !payload.some((item) => isCommandRow(item)) ? payload : [];
  }
  const root = jsonObject(payload);
  if (!root) return [];
  if (Array.isArray(root[key])) return root[key];
  if (key === "commands" && Array.isArray(root.docs)) return root.docs;
  return [];
}

function isCommandRow(value: unknown): boolean {
  const row = jsonObject(value);
  if (!row || isTimerRow(row) || "effects" in row || "twitchData" in row || isHelixReward(row)) return false;
  return typeof row.name === "string" || typeof row.command === "string";
}

function isTimerRow(value: unknown): boolean {
  const row = jsonObject(value);
  if (!row) return false;
  return typeof row.interval === "string" || typeof row.intervalSec === "number" || jsonObject(row.online) !== null || jsonObject(row.offline) !== null;
}

function isDefaultNightbot(row: Record<string, unknown>): boolean {
  return typeof row._name === "string" && text(row.message).length === 0 && text(row.response).length === 0;
}

function isNightbotCommand(row: Record<string, unknown>): boolean {
  if (typeof row.accessLevel === "number" || typeof row.command === "string" || typeof row.reply === "string") return false;
  return typeof row.userLevel === "string" || typeof row.coolDown === "number";
}

function isSeCommand(row: Record<string, unknown>): boolean {
  return (
    typeof row.accessLevel === "number" ||
    typeof row.command === "string" ||
    typeof row.reply === "string" ||
    jsonObject(row.cooldown) !== null ||
    typeof row.enabledOnline === "boolean"
  );
}

function isStreamClericCommand(row: Record<string, unknown>): boolean {
  return typeof row.name === "string" && typeof row.response === "string";
}

function isNightbotTimer(row: Record<string, unknown>): boolean {
  return typeof row.interval === "string" && !isSeTimer(row);
}

function isSeTimer(row: Record<string, unknown>): boolean {
  return jsonObject(row.online) !== null || jsonObject(row.offline) !== null || typeof row.onlineInterval === "number" || typeof row.chatLines === "number";
}

function isStreamClericTimer(row: Record<string, unknown>): boolean {
  return typeof row.intervalSec === "number" && (typeof row.message === "string" || Array.isArray(row.messages));
}

function mapNightbotCommand(row: Record<string, unknown>, note: (text: string) => void): BotCommand | null {
  const name = text(row.name);
  const message = text(row.message);
  if (!name || !message) return null;
  if (/\$[({]\s*channel\s*[)}]/.test(message)) note(`Nightbot $(channel) is left as written. ${brand.displayName} does not fill that variable.`);
  return normalizeCommand({
    id: text(row._id) || name,
    name,
    response: message,
    enabled: true,
    cooldownSec: numberOr(row.coolDown, 30),
    userCooldownSec: 15,
    level: nightbotLevel(row.userLevel, note),
    aliases: [],
    count: numberOr(row.count, 0),
    platforms: "twitch",
  });
}

function mapNightbotTimer(row: Record<string, unknown>, skipped: string[]): BotTimer | null {
  const rawName = text(row.name);
  // A row whose name was all credential material is dropped by the account
  // sanitizer; do not invent the fallback name for it.
  if ("name" in row && !rawName) return null;
  const name = rawName.slice(0, 40) || "timer";
  const message = text(row.message);
  if (!message) {
    pushSkip(skipped, `Timer ${name} has no message.`);
    return null;
  }
  const seconds = cronEveryMinutes(text(row.interval));
  if (seconds == null) {
    pushSkip(skipped, `${name}: timer interval ${text(row.interval).slice(0, 40)} is not every N minutes.`);
    return null;
  }
  return normalizeTimer({
    id: text(row._id) || name,
    name,
    enabled: row.enabled !== false,
    messages: [message],
    message,
    mode: "live",
    intervalSec: seconds,
    minChatLines: numberOr(row.lines, 0),
    offlineIntervalSec: seconds,
    offlineMinChatLines: numberOr(row.lines, 0),
    platforms: "twitch",
  });
}

function nightbotLevel(value: unknown, note: (text: string) => void): UserLevel {
  const level = text(value).toLowerCase();
  if (!level || level === "everyone") return "everyone";
  if (level === "regular") {
    note("Nightbot regular is treated as everyone.");
    return "everyone";
  }
  if (level === "subscriber") return "sub";
  if (level === "vip" || level === "twitch_vip") return "vip";
  if (level === "soop_vip") {
    note("SOOP VIP is treated as VIP.");
    return "vip";
  }
  if (level === "moderator") return "mod";
  if (level === "owner") return "broadcaster";
  if (level === "admin") {
    note("Nightbot admin is treated as broadcaster.");
    return "broadcaster";
  }
  note(`Nightbot user level ${level.slice(0, 40)} is treated as everyone.`);
  return "everyone";
}

/** Nightbot's every-N-minutes cron, in seconds. Any other cron is refused. */
export function cronEveryMinutes(interval: string): number | null {
  const match = interval.trim().match(/^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/);
  if (!match) return null;
  const minutes = Number(match[1]);
  if (!Number.isInteger(minutes) || minutes < 1) return null;
  const seconds = minutes * 60;
  if (seconds < 15 || seconds > 86400) return null;
  return seconds;
}

function noteOnly(text: string): ImportPreview {
  return { ...EMPTY, notes: [text] };
}

function pushSkip(skipped: string[], text: string): void {
  if (skipped.includes("Further items were skipped.")) return;
  if (skipped.length >= 40) {
    skipped.push("Further items were skipped.");
    return;
  }
  skipped.push(text);
}

function labelName(row: Record<string, unknown>): string {
  return (text(row.name) || text(row.command) || text(row._name) || "item").slice(0, 40);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
