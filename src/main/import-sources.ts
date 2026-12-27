import { channelIdFromJwt, defaultFilters, normalizeRegulars, previewImport, previewTwitchRewards } from "../../packages/bot/src/index.ts";
import type { BotFilters, FilterWord } from "../../packages/bot/src/index.ts";
import { filterReplaceDisclosure, type ImportPreview, type ImportSource, type TwitchRewardDraft } from "../shared/import-preview.ts";

export { previewImport };
import { redact } from "../shared/redact.ts";
import { jsonObject } from "../shared/record.ts";
import { parseBlockedWord } from "../shared/blocked-words.ts";

const SE_COMMANDS = "https://api.streamelements.com/kappa/v2/bot/commands/";
const SE_TIMERS = "https://api.streamelements.com/kappa/v2/bot/timers/";
const SE_FILTERS = "https://api.streamelements.com/kappa/v2/bot/filters/";
const SE_ME = "https://api.streamelements.com/kappa/v2/channels/me";
const NIGHTBOT_COMMANDS = "https://api.nightbot.tv/1/commands";
const NIGHTBOT_TIMERS = "https://api.nightbot.tv/1/timers";
const NIGHTBOT_REGULARS = "https://api.nightbot.tv/1/regulars";
const NIGHTBOT_SPAM = "https://api.nightbot.tv/1/spam_protection";

export type AccountCredential = "jwt" | "token" | "no";

/** A StreamElements JWT has three segments. A Nightbot token is one opaque string. */
export function credentialKind(value: string): AccountCredential {
  const text = value.trim();
  if (!text || text.length > 4000 || /\s/.test(text)) return "no";
  const parts = text.split(".");
  if (parts.length === 3 && parts.every((part) => part.length > 0 && /^[A-Za-z0-9_-]+$/.test(part))) return "jwt";
  if (text.length >= 20 && /^[A-Za-z0-9._~+/-]+=*$/.test(text)) return "token";
  return "no";
}

/**
 * The source an account fetch produced. It holds the API bodies, never the
 * token, so the same derivation can run again when the user applies the
 * import without keeping the one-time credential.
 */
export interface AccountImportSource {
  kind: "nightbot" | "streamelements";
  commands: unknown;
  timers: unknown;
  timersOk: boolean;
  timersStatus: number;
  regulars?: unknown;
  regularsOk?: boolean;
  regularsStatus?: number;
  spam?: unknown;
  spamOk?: boolean;
  spamStatus?: number;
  filters?: unknown;
  filtersOk?: boolean;
  filtersStatus?: number;
}

/**
 * Read commands, timers, regulars, and spam protection once. The token is not
 * returned and the caller must not store it. Response bodies are not copied
 * into errors.
 */
export async function fetchAccountImportSource(secret: string, fetchImpl: typeof fetch = fetch): Promise<AccountImportSource> {
  const kind = credentialKind(secret);
  const token = secret.trim();
  if (kind === "jwt") return fetchStreamElementsSource(token, fetchImpl);
  if (kind === "token") return fetchNightbotSource(token, fetchImpl);
  throw new Error("Paste a StreamElements JWT or a Nightbot token. It is not saved.");
}

/** The one derivation from an account source to what the preview shows and Apply installs. */
export function deriveAccountImport(source: AccountImportSource): ImportPreview {
  return source.kind === "nightbot" ? deriveNightbot(source) : deriveStreamElements(source);
}

export async function fetchAccountImport(secret: string, fetchImpl: typeof fetch = fetch): Promise<ImportPreview> {
  const source = sanitizeAccountSource(await fetchAccountImportSource(secret, fetchImpl), secret.trim());
  return deriveAccountImport(source);
}

export async function previewTwitchLogin(
  auth: { loggedIn: boolean; userId: string | null; missingScopes: readonly string[] },
  list: (userId: string) => Promise<readonly TwitchRewardDraft[]>,
): Promise<ImportPreview> {
  return (await fetchTwitchImport(auth, list)).preview;
}

/** The Twitch reward list, kept so Apply can re-derive instead of trusting the renderer. */
export async function fetchTwitchImport(
  auth: { loggedIn: boolean; userId: string | null; missingScopes: readonly string[] },
  list: (userId: string) => Promise<readonly TwitchRewardDraft[]>,
): Promise<{ preview: ImportPreview; rewards: readonly TwitchRewardDraft[] | null }> {
  if (!auth.loggedIn || !auth.userId) {
    return { preview: emptyPreview("none", ["Log in with Twitch to read channel point rewards."]), rewards: null };
  }
  const missingRead = auth.missingScopes.includes("channel:read:redemptions");
  const missingManage = auth.missingScopes.includes("channel:manage:redemptions");
  if (missingRead && missingManage) {
    return {
      preview: {
        ...emptyPreview("none", ["Reconnect Twitch to read channel point rewards. Chat and moderation keep working until you do."]),
        needsReconnect: true,
      },
      rewards: null,
    };
  }
  try {
    const rewards = await list(auth.userId);
    const preview = previewTwitchRewards(rewards);
    if (missingRead) {
      preview.notes.push("This login can list rewards, but channel:read:redemptions is missing, so redeems are not heard until you reconnect Twitch.");
    }
    return { preview, rewards };
  } catch (err) {
    const message = redact(err instanceof Error ? err.message : "Twitch did not return channel point rewards.");
    if (/403|partner|affiliate/i.test(message)) {
      return { preview: emptyPreview("none", ["Twitch only lists channel point rewards for affiliate and partner channels. The login was left as it is."]), rewards: null };
    }
    return {
      preview: emptyPreview("none", [message.slice(0, 240) || "Twitch did not return channel point rewards. The login was left as it is."]),
      rewards: null,
    };
  }
}

async function fetchStreamElementsSource(jwt: string, fetchImpl: typeof fetch): Promise<AccountImportSource> {
  let channel = channelIdFromJwt(jwt);
  if (!channel) {
    const me = await readJson(SE_ME, jwt, fetchImpl);
    if (!me.ok) throw new Error("StreamElements rejected that JWT. It was not saved.");
    const id = jsonObject(me.body)?._id;
    channel = typeof id === "string" && /^[a-f0-9]{24}$/i.test(id) ? id : "";
  }
  if (!channel) throw new Error("StreamElements did not say which channel this JWT belongs to. It was not saved.");
  const commands = await readJson(`${SE_COMMANDS}${channel}`, jwt, fetchImpl);
  if (!commands.ok) throw new Error("StreamElements did not return commands. The JWT was not saved.");
  const timers = await readJson(`${SE_TIMERS}${channel}`, jwt, fetchImpl);
  const filters = await readJson(`${SE_FILTERS}${channel}`, jwt, fetchImpl);
  return {
    kind: "streamelements",
    commands: commands.body,
    timers: timers.body,
    timersOk: timers.ok,
    timersStatus: timers.status,
    filters: filters.body,
    filtersOk: filters.ok,
    filtersStatus: filters.status,
  };
}

async function fetchNightbotSource(token: string, fetchImpl: typeof fetch): Promise<AccountImportSource> {
  const commands = await readJson(NIGHTBOT_COMMANDS, token, fetchImpl);
  if (commands.status === 401 || commands.status === 403) {
    throw new Error("Nightbot rejected that token. It was not saved. The token needs the commands scope.");
  }
  if (!commands.ok) throw new Error("Nightbot did not return commands. The token was not saved.");
  const timers = await readJson(NIGHTBOT_TIMERS, token, fetchImpl);
  const regulars = await readJson(NIGHTBOT_REGULARS, token, fetchImpl);
  const spam = await readJson(NIGHTBOT_SPAM, token, fetchImpl);
  return {
    kind: "nightbot",
    commands: commands.body,
    timers: timers.body,
    timersOk: timers.ok,
    timersStatus: timers.status,
    regulars: regulars.body,
    regularsOk: regulars.ok,
    regularsStatus: regulars.status,
    spam: spam.body,
    spamOk: spam.ok,
    spamStatus: spam.status,
  };
}

function deriveStreamElements(source: AccountImportSource): ImportPreview {
  const preview = previewAccount(source.commands, source.timersOk ? source.timers : []);
  if (preview.source === "none") preview.source = "streamelements";
  if (!source.timersOk) preview.notes.push("StreamElements did not return timers. Commands can still be saved.");
  if (source.filtersOk) {
    const mapped = mapStreamElementsFilters(source.filters);
    preview.filters = mapped.filters;
    preview.filtersChange = filterReplaceDisclosure("streamelements", mapped.filters);
    preview.skipped.push(...mapped.unmapped);
  } else {
    preview.notes.push("StreamElements did not return filters. Commands and timers can still be saved.");
  }
  preview.notes.push("The StreamElements JWT was not saved.");
  return preview;
}

function deriveNightbot(source: AccountImportSource): ImportPreview {
  const preview = previewAccount(source.commands, source.timersOk ? source.timers : []);
  if (preview.source === "none") preview.source = "nightbot";
  if (source.timersStatus === 401 || source.timersStatus === 403) {
    preview.notes.push("Nightbot did not return timers. The token may be missing the timers scope. Commands can still be saved.");
  } else if (!source.timersOk) {
    preview.notes.push("Nightbot did not return timers. Commands can still be saved.");
  }
  if (source.regularsStatus === 401 || source.regularsStatus === 403) {
    preview.notes.push("Nightbot did not return regulars. The token may be missing the regulars scope. Commands and timers can still be saved.");
  } else if (source.regularsOk) {
    preview.regulars = normalizeRegulars(regularLogins(source.regulars));
  } else {
    preview.notes.push("Nightbot did not return regulars. Commands and timers can still be saved.");
  }
  if (source.spamStatus === 401 || source.spamStatus === 403) {
    preview.notes.push("Nightbot did not return spam protection. The token may be missing the spam_protection scope. Commands and timers can still be saved.");
  } else if (source.spamOk) {
    const mapped = mapNightbotFilters(source.spam);
    preview.filters = mapped.filters;
    preview.filtersChange = filterReplaceDisclosure("nightbot", mapped.filters);
    preview.skipped.push(...mapped.unmapped);
  } else {
    preview.notes.push("Nightbot did not return spam protection. Commands and timers can still be saved.");
  }
  preview.notes.push("Nightbot's built-in commands are not carried. Stream Cleric's built-ins live in Commands → Default with their own settings.");
  preview.notes.push("The Nightbot token was not saved.");
  return preview;
}

/**
 * Remove the one-time credential wherever an upstream echoed it, before the
 * fetched source is kept for Apply. The token itself is never stored.
 */
export function sanitizeAccountSource(source: AccountImportSource, secret: string): AccountImportSource {
  if (!secret) return source;
  const lowerSecret = secret.toLowerCase();
  const clean = (value: unknown): unknown => {
    if (typeof value === "string") {
      if (value.includes(secret)) return value.split(secret).join("");
      const lower = value.toLowerCase();
      if (lower.length >= 20 && lowerSecret.includes(lower)) return "";
      return value;
    }
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = clean(item);
      return out;
    }
    return value;
  };
  return {
    ...source,
    commands: clean(source.commands),
    timers: clean(source.timers),
    regulars: clean(source.regulars),
    spam: clean(source.spam),
    filters: clean(source.filters),
  };
}

/** Login names from Nightbot's regulars list, in document order. */
function regularLogins(body: unknown): string[] {
  if (Array.isArray(body)) return body.map((item) => loginOf(item)).filter((login): login is string => login.length > 0);
  const row = jsonObject(body);
  const list = Array.isArray(row?.regulars) ? row.regulars : [];
  return list.map((item) => loginOf(item)).filter((login): login is string => login.length > 0);
}

function loginOf(value: unknown): string {
  const row = jsonObject(value);
  if (!row) return "";
  return typeof row.name === "string" ? row.name.trim() : "";
}

/**
 * Nightbot's spam protection filters, mapped onto the Stream Cleric filter set.
 * The documented filter types are blacklist, links, caps, symbols, emotes, and
 * repetition. Blacklist, links, caps, and symbols map onto Stream Cleric rules;
 * emotes and repetition have no counterpart and are reported as unmapped.
 */
function mapNightbotFilters(body: unknown): { filters: BotFilters | null; unmapped: string[] } {
  const list = filterList(body);
  if (list.length === 0) return { filters: null, unmapped: [] };
  const base = defaultFilters();
  const unmapped: string[] = [];
  const blacklist: FilterWord[] = [];
  let links = base.links;
  let caps = base.caps;
  let symbols = base.symbols;
  let sawLinks = false;
  let sawCaps = false;
  let sawSymbols = false;
  let sawBlacklist = false;
  for (const value of list) {
    const row = jsonObject(value);
    if (!row) continue;
    const type = text(row._type).toLowerCase();
    const name = text(row._name) || type || "filter";
    if (type === "blacklist") {
      sawBlacklist = true;
      const timeout = positiveSeconds(row.length);
      const action = timeout > 0 ? "timeout" : "delete";
      for (const phrase of splitPhrases(row.blacklist)) {
        const parsed = parseBlockedWord({ word: phrase, action, timeoutSec: timeout > 0 ? timeout : 60 });
        if (parsed) blacklist.push(parsed);
      }
    } else if (type === "links") {
      sawLinks = true;
      links = mapNightbotLinks(row, base.links);
    } else if (type === "caps") {
      sawCaps = true;
      caps = mapNightbotRatio(row, base.caps);
    } else if (type === "symbols") {
      sawSymbols = true;
      symbols = mapNightbotRatio(row, base.symbols);
    } else {
      unmapped.push(`Nightbot spam protection ${name} has no Stream Cleric counterpart and was not imported.`);
    }
  }
  if (blacklist.length === 0 && !sawBlacklist && !sawLinks && !sawCaps && !sawSymbols) {
    return { filters: null, unmapped };
  }
  return { filters: { ...base, blacklist, links, caps, symbols }, unmapped };
}

/** The links rule: enabled, action, and timeout from the API; the exempt flag takes the model default. */
function mapNightbotLinks(row: Record<string, unknown>, fallback: BotFilters["links"]): BotFilters["links"] {
  const timeout = positiveSeconds(row.length);
  return {
    enabled: row.enabled === true,
    action: timeout > 0 ? "timeout" : "delete",
    timeoutSec: timeout > 0 ? timeout : fallback.timeoutSec,
    exemptRegulars: fallback.exemptRegulars,
  };
}

/** The caps/symbols rule: enabled, threshold, action, and timeout from the API; minLength and the exempt flag take the model default. */
function mapNightbotRatio(row: Record<string, unknown>, fallback: BotFilters["caps"]): BotFilters["caps"] {
  const timeout = positiveSeconds(row.length);
  return {
    enabled: row.enabled === true,
    minLength: fallback.minLength,
    maxPercent: ratioPercent(row.limit, fallback.maxPercent),
    action: timeout > 0 ? "timeout" : "delete",
    timeoutSec: timeout > 0 ? timeout : fallback.timeoutSec,
    exemptRegulars: fallback.exemptRegulars,
  };
}

/** The documented `filters` array on the spam_protection response. */
function filterList(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  const row = jsonObject(body);
  return Array.isArray(row?.filters) ? row.filters : [];
}

/** Nightbot's blacklist/whitelist fields are newline-delimited lists of phrases. */
function splitPhrases(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
}

/** The documented `length` field is a timeout in seconds; 0 or missing is no timeout. */
function positiveSeconds(value: unknown): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : 0;
  return Math.min(1_209_600, Math.max(0, Math.round(number)));
}

/** Nightbot's `limit` is a percentage barrier for the caps/symbols filters. */
function ratioPercent(value: unknown, fallback: number): number {
  const number = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  return Math.min(100, Math.max(10, Math.round(number)));
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * StreamElements bot filters, mapped onto the Stream Cleric filter set. The
 * documented filter keys are caps, links, symbols, banphrases, emotes,
 * paragraph, repetition, onemanspam, and zalgo. Caps, links, and symbols map
 * onto Stream Cleric rules; banned phrases (the top-level `banphrases` array)
 * map onto the blacklist. Everything else has no counterpart and is reported
 * as unmapped.
 */
function mapStreamElementsFilters(body: unknown): { filters: BotFilters | null; unmapped: string[] } {
  const root = jsonObject(body);
  const botFilters = jsonObject(root?.botFilters) ?? {};
  const groups = banphraseGroups(root?.banphrases);
  if (Object.keys(botFilters).length === 0 && groups.length === 0) return { filters: null, unmapped: [] };
  const base = defaultFilters();
  const unmapped: string[] = [];
  const blacklist: FilterWord[] = [];
  let links = base.links;
  let caps = base.caps;
  let symbols = base.symbols;
  let sawLinks = false;
  let sawCaps = false;
  let sawSymbols = false;
  const sawBanphrases = groups.length > 0;
  for (const [key, value] of Object.entries(botFilters)) {
    const filter = jsonObject(value);
    if (!filter) continue;
    if (key === "caps") {
      sawCaps = true;
      caps = mapSeRatio(filter, base.caps);
    } else if (key === "links") {
      sawLinks = true;
      links = mapSeLinks(filter, base.links);
    } else if (key === "symbols") {
      sawSymbols = true;
      symbols = mapSeRatio(filter, base.symbols);
    } else if (key === "banphrases") {
      // The toggle only; the phrases themselves live in the top-level array.
      continue;
    } else {
      unmapped.push(`StreamElements filter ${key} has no Stream Cleric counterpart and was not imported.`);
    }
  }
  for (const group of groups) {
    const rawTimeout = group.timeoutLength;
    const timeout = positiveSeconds(rawTimeout);
    const permanent = typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout < 0;
    const action = timeout > 0 ? "timeout" : permanent ? "ban" : "delete";
    for (const phrase of groupPhrases(group.phrases)) {
      const parsed = parseBlockedWord({ word: phrase, action, timeoutSec: timeout > 0 ? timeout : 60 });
      if (parsed) blacklist.push(parsed);
    }
  }
  if (blacklist.length === 0 && !sawBanphrases && !sawLinks && !sawCaps && !sawSymbols) {
    return { filters: null, unmapped };
  }
  return { filters: { ...base, blacklist, links, caps, symbols }, unmapped };
}

/** The caps/symbols rule: enabled, threshold, action, and timeout from the API; the exempt flag takes the model default. */
function mapSeRatio(filter: Record<string, unknown>, fallback: BotFilters["caps"]): BotFilters["caps"] {
  const settings = jsonObject(filter.settings) ?? {};
  const timeout = positiveSeconds(jsonObject(filter.timeout)?.length);
  return {
    enabled: filter.enabled === true,
    minLength: clampInt(settings.min, 5, 200, fallback.minLength),
    maxPercent: ratioPercent(settings.percent, fallback.maxPercent),
    action: timeout > 0 ? "timeout" : "delete",
    timeoutSec: timeout > 0 ? timeout : fallback.timeoutSec,
    exemptRegulars: fallback.exemptRegulars,
  };
}

/** The links rule: enabled, action, and timeout from the API; the exempt flag takes the model default. */
function mapSeLinks(filter: Record<string, unknown>, fallback: BotFilters["links"]): BotFilters["links"] {
  const timeout = positiveSeconds(jsonObject(filter.timeout)?.length);
  return {
    enabled: filter.enabled === true,
    action: timeout > 0 ? "timeout" : "delete",
    timeoutSec: timeout > 0 ? timeout : fallback.timeoutSec,
    exemptRegulars: fallback.exemptRegulars,
  };
}

/** The top-level banphrases array of groups. */
function banphraseGroups(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => jsonObject(item)).filter((item): item is Record<string, unknown> => item !== null);
}

/** The phrases inside one banphrase group, in order. */
function groupPhrases(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const row = jsonObject(item);
    const phrase = typeof row?.phrase === "string" ? row.phrase.trim() : "";
    if (phrase) out.push(phrase);
  }
  return out;
}

/** Clamp an integer to [min, max], falling back when the value is not a finite number. */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, number));
}

async function readJson(url: string, secret: string, fetchImpl: typeof fetch): Promise<{ ok: boolean; status: number; body: unknown }> {
  if (!url.startsWith("https://api.streamelements.com/") && !url.startsWith("https://api.nightbot.tv/")) {
    throw new Error("That address is not an import source.");
  }
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("The account could not be reached. Nothing was saved.");
  }
  if (response.status >= 300 && response.status < 400) throw new Error("The account sent a redirect. Nothing was saved.");
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = null;
    }
  }
  return { ok: response.ok, status: response.status, body };
}

function previewAccount(commandsBody: unknown, timersBody: unknown): ImportPreview {
  const commands = listBody(commandsBody, "commands");
  const docs = jsonObject(commandsBody);
  const fromDocs = docs && Array.isArray(docs.docs) ? docs.docs : [];
  return previewImport({ commands: commands.length > 0 ? commands : fromDocs, timers: listBody(timersBody, "timers") });
}

function listBody(body: unknown, key: "commands" | "timers"): unknown[] {
  if (Array.isArray(body)) return body;
  const row = jsonObject(body);
  if (row && Array.isArray(row[key])) return row[key];
  return [];
}

function emptyPreview(source: ImportSource, notes: string[]): ImportPreview {
  return {
    source,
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
    notes,
    needsReconnect: false,
  };
}

