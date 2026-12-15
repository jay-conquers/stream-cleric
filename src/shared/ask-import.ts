/**
 * One-time read of a tts-queue !askjeeves config.
 * The secret comes back beside the preview. It is not a field of the preview or the profile.
 * The desk writes that secret into the private store and does not log this return value.
 */

import {
  newAskProfile,
  normalizeAskFile,
  type AskNameRow,
  type AskProfile,
  type AskRegular,
} from "./ask-ai";
import { jsonObject } from "./record";

export interface AskImportPreview {
  found: boolean;
  profile: AskProfile;
  unknownKeys: string[];
  secretPresent: boolean;
  /** The old file had logs or chat capture on. The imported switches stay off. */
  optInWasOn: boolean;
  /** Chat-hook command to turn off, without a leading bang. */
  hookCommand: string;
  /** Persona path named in the old file. This module does not read it. */
  personaFile: string;
}

const KNOWN = new Set([
  "command",
  "audience",
  "platforms",
  "cooldown",
  "global_cooldown",
  "cooldown_ms",
  "user_cooldown",
  "per_user_cooldown",
  "user_cooldown_ms",
  "max_pending",
  "max_question_chars",
  "output",
  "model",
  "reasoning_effort",
  "max_output_tokens",
  "max_tokens",
  "max_completion_tokens",
  "answer_words",
  "timeout",
  "timeout_ms",
  "retries",
  "error_answer",
  "blocked_answer",
  "voice",
  "piper_voice",
  "volume",
  "gain",
  "gain_db",
  "card_x",
  "card_y",
  "card_answer",
  "game_fallback",
  "current_game_fallback",
  "game_names",
  "friendly_names",
  "regulars",
  "variety_count",
  "avoid",
  "avoid_phrases",
  "program_joke_chance",
  "program_joke_hint",
  "joke_hint",
  "joke_chance",
  "cranky",
  "walkback",
  "walk_back",
  "refusal_styles",
  "patterns",
  "prefilter",
  "canned",
  "canned_lines",
  "blocked_words",
  "credit",
  "warn_at",
  "warn_threshold",
  "price_prompt",
  "price_completion",
  "price_reasoning",
  "base_url",
  "live_context",
  "persona",
  "log",
  "logs",
  "jsonl",
  "log_enabled",
  "capture",
  "chat_capture",
  "capture_enabled",
  "capture_sec",
  "enabled",
]);

const SECRET_KEYS = new Set(["api_key", "apikey", "key", "xai_api_key", "openai_api_key"]);

export function readAskImport(input: { config: string; persona?: string }): { preview: AskImportPreview; secret: string } {
  const parsed = parseConfig(input.config);
  if (!parsed.found) {
    return {
      preview: {
        found: false,
        profile: newAskProfile("ask"),
        unknownKeys: parsed.broken ? ["(unreadable)"] : [],
        secretPresent: false,
        optInWasOn: false,
        hookCommand: "",
        personaFile: "",
      },
      secret: "",
    };
  }
  const known = new Map<string, unknown>();
  const unknown: string[] = [...parsed.extraUnknown];
  let secret = "";
  for (const [rawKey, value] of parsed.entries) {
    const key = rawKey.trim().toLowerCase().replace(/-/g, "_");
    if (!key) continue;
    if (SECRET_KEYS.has(key)) {
      const text = scalar(value);
      if (!secret && text) secret = text;
      continue;
    }
    if (!KNOWN.has(key)) {
      unknown.push(rawKey.trim());
      continue;
    }
    known.set(key, value);
  }
  const command = commandOf(scalar(known.get("command")) || "askjeeves");
  const raw: Record<string, unknown> = { id: command === "askjeeves" ? "ask" : command, command, enabled: true };
  applyNumbers(raw, known);
  applyText(raw, known);
  applyLists(raw, known);
  const personaFile = applyPersona(raw, known, input.persona);
  const optInWasOn = optIn(known);
  if (known.has("capture_sec")) raw.captureSec = finite(known.get("capture_sec"));
  raw.logEnabled = false;
  raw.captureEnabled = false;
  const read = normalizeAskFile({ v: 1, profiles: [raw] });
  const profile = read.status === "ready" ? (read.file.profiles[0] ?? newAskProfile(command)) : newAskProfile(command);
  return {
    preview: {
      found: true,
      profile,
      unknownKeys: [...new Set(unknown.filter(Boolean))].sort((a, b) => a.localeCompare(b)),
      secretPresent: secret !== "",
      optInWasOn,
      hookCommand: command,
      personaFile,
    },
    secret,
  };
}

function applyNumbers(raw: Record<string, unknown>, known: Map<string, unknown>): void {
  if (known.has("cooldown_ms")) raw.cooldownMs = finite(known.get("cooldown_ms"));
  else if (known.has("cooldown") || known.has("global_cooldown")) {
    raw.cooldownMs = seconds(known.get("cooldown") ?? known.get("global_cooldown"));
  }
  if (known.has("user_cooldown_ms")) raw.userCooldownMs = finite(known.get("user_cooldown_ms"));
  else if (known.has("user_cooldown") || known.has("per_user_cooldown")) {
    raw.userCooldownMs = seconds(known.get("user_cooldown") ?? known.get("per_user_cooldown"));
  }
  if (known.has("timeout_ms")) raw.timeoutMs = finite(known.get("timeout_ms"));
  else if (known.has("timeout")) raw.timeoutMs = seconds(known.get("timeout"));
  if (known.has("max_pending")) raw.pendingCap = finite(known.get("max_pending"));
  if (known.has("max_question_chars")) raw.maxQuestionChars = finite(known.get("max_question_chars"));
  if (known.has("answer_words")) raw.answerWords = finite(known.get("answer_words"));
  if (known.has("retries")) raw.retries = finite(known.get("retries"));
  if (known.has("variety_count")) raw.varietyCount = finite(known.get("variety_count"));
  if (known.has("max_completion_tokens")) {
    raw.maxOutputTokens = finite(known.get("max_completion_tokens"));
    raw.useMaxCompletionTokens = true;
  } else if (known.has("max_output_tokens")) raw.maxOutputTokens = finite(known.get("max_output_tokens"));
  else if (known.has("max_tokens")) {
    raw.maxOutputTokens = finite(known.get("max_tokens"));
    raw.useMaxCompletionTokens = false;
  }
  if (known.has("credit")) raw.credit = finite(known.get("credit"));
  if (known.has("warn_at") || known.has("warn_threshold")) raw.warnAt = finite(known.get("warn_at") ?? known.get("warn_threshold"));
  if (known.has("card_x")) raw.cardX = finite(known.get("card_x"));
  if (known.has("card_y")) raw.cardY = finite(known.get("card_y"));
  if (known.has("volume")) raw.volume = finite(known.get("volume"));
  if (known.has("gain_db") || known.has("gain")) raw.gainDb = finite(known.get("gain_db") ?? known.get("gain"));
  if (known.has("price_prompt") || known.has("price_completion") || known.has("price_reasoning")) {
    raw.prices = {
      promptPerMillion: known.has("price_prompt") ? finite(known.get("price_prompt")) : null,
      completionPerMillion: known.has("price_completion") ? finite(known.get("price_completion")) : null,
      reasoningPerMillion: known.has("price_reasoning") ? finite(known.get("price_reasoning")) : null,
    };
  }
}

function applyText(raw: Record<string, unknown>, known: Map<string, unknown>): void {
  const audience = scalar(known.get("audience")).toLowerCase();
  if (audience === "everyone" || audience === "subs" || audience === "mods") raw.audience = audience;
  const output = scalar(known.get("output")).toLowerCase();
  if (output === "audio" || output === "chat" || output === "both") raw.output = output;
  if (known.has("model")) raw.model = scalar(known.get("model"));
  if (known.has("reasoning_effort")) raw.reasoningEffort = scalar(known.get("reasoning_effort"));
  if (known.has("error_answer")) raw.errorAnswer = scalar(known.get("error_answer"));
  if (known.has("blocked_answer")) raw.blockedAnswer = scalar(known.get("blocked_answer"));
  if (known.has("voice") || known.has("piper_voice")) raw.piperVoice = scalar(known.get("piper_voice") ?? known.get("voice"));
  if (known.has("game_fallback") || known.has("current_game_fallback")) {
    raw.gameFallback = scalar(known.get("game_fallback") ?? known.get("current_game_fallback"));
  }
  const base = scalar(known.get("base_url"));
  if (base) {
    raw.preset = "custom";
    raw.baseUrl = base;
    if (!known.has("max_completion_tokens")) raw.useMaxCompletionTokens = false;
  }
  if (known.has("card_answer")) raw.cardShowAnswer = flag(known.get("card_answer"));
  if (known.has("enabled")) raw.enabled = flag(known.get("enabled"));
  if (known.has("cranky")) raw.cranky = flag(known.get("cranky"));
}

function applyLists(raw: Record<string, unknown>, known: Map<string, unknown>): void {
  if (known.has("platforms")) raw.platforms = tokens(known.get("platforms")).map((item) => item.toLowerCase());
  if (known.has("patterns") || known.has("prefilter")) raw.prefilter = tokens(known.get("patterns") ?? known.get("prefilter"));
  if (known.has("canned") || known.has("canned_lines")) {
    const value = known.has("canned") ? known.get("canned") : known.get("canned_lines");
    const lines = phrases(value);
    const explicitEmpty = Array.isArray(value) || (typeof value === "string" && value.trim().startsWith("["));
    if (lines.length > 0 || explicitEmpty) raw.cannedLines = lines;
  }
  if (known.has("blocked_words")) raw.blockedWords = tokens(known.get("blocked_words"));
  if (known.has("avoid") || known.has("avoid_phrases")) raw.avoidPhrases = phrases(known.get("avoid") ?? known.get("avoid_phrases"));
  if (known.has("live_context")) raw.liveContext = tokens(known.get("live_context"));
  if (known.has("game_names") || known.has("friendly_names")) raw.gameNames = gameNames(known.get("game_names") ?? known.get("friendly_names"));
  if (known.has("regulars")) raw.regulars = regulars(known.get("regulars"));
  if (known.has("program_joke_chance") || known.has("joke_chance")) {
    raw.jokeChance = finite(known.get("program_joke_chance") ?? known.get("joke_chance"));
    raw.jokeHint = scalar(known.get("program_joke_hint") ?? known.get("joke_hint"));
  }
  if (known.has("walkback") || known.has("walk_back") || known.has("refusal_styles")) {
    raw.walkbackStyles = phrases(known.get("walkback") ?? known.get("walk_back") ?? known.get("refusal_styles"));
  }
}

function applyPersona(raw: Record<string, unknown>, known: Map<string, unknown>, persona: string | undefined): string {
  if (typeof persona === "string") {
    raw.persona = persona;
    return "";
  }
  if (!known.has("persona")) return "";
  const value = scalar(known.get("persona"));
  if (!value) return "";
  if (value.includes("\n") || value.length > 120) {
    raw.persona = value;
    return "";
  }
  if (/\.md$/i.test(value) || value.includes("/") || value.includes("\\")) return value;
  raw.persona = value;
  return "";
}

function optIn(known: Map<string, unknown>): boolean {
  const logs = ["log", "logs", "jsonl", "log_enabled"].some((key) => known.has(key) && flag(known.get(key)));
  const capture = ["capture", "chat_capture", "capture_enabled"].some((key) => known.has(key) && flag(known.get(key)));
  return logs || capture;
}

function parseConfig(config: string): { entries: Array<[string, unknown]>; found: boolean; broken: boolean; extraUnknown: string[] } {
  const text = config.trim();
  if (!text) return { entries: [], found: false, broken: false, extraUnknown: [] };
  // An INI section also starts with "[". JSON for this importer is an object.
  if (text.startsWith("{")) return parseJson(text);
  return parseIni(text);
}

function parseJson(text: string): { entries: Array<[string, unknown]>; found: boolean; broken: boolean; extraUnknown: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { entries: [], found: false, broken: true, extraUnknown: [] };
  }
  const row = jsonObject(parsed);
  if (!row) return { entries: [], found: false, broken: false, extraUnknown: [] };
  const wrapper = Object.keys(row).find((key) => key.toLowerCase() === "askjeeves");
  if (wrapper) {
    const body = jsonObject(row[wrapper]);
    if (!body) return { entries: [], found: false, broken: false, extraUnknown: [] };
    const extraUnknown = Object.keys(row).filter((key) => key !== wrapper);
    return { entries: Object.entries(body), found: true, broken: false, extraUnknown };
  }
  return { entries: Object.entries(row), found: Object.keys(row).length > 0, broken: false, extraUnknown: [] };
}

function parseIni(text: string): { entries: Array<[string, unknown]>; found: boolean; broken: boolean; extraUnknown: string[] } {
  let section = "";
  let found = false;
  const entries: Array<[string, unknown]> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      section = (header[1] ?? "").trim().toLowerCase();
      if (section === "askjeeves") found = true;
      continue;
    }
    if (section !== "askjeeves") continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    entries.push([key, parseIniValue(line.slice(eq + 1).trim())]);
  }
  return { entries, found, broken: false, extraUnknown: [] };
}

function parseIniValue(value: string): unknown {
  const text = unquote(value.trim());
  if (!text) return "";
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

function regulars(value: unknown): AskRegular[] {
  const parsed = asJson(value);
  if (Array.isArray(parsed)) {
    return parsed.flatMap((item) => {
      const row = jsonObject(item);
      const name = scalar(row?.name);
      if (!name) return [];
      const aliases = Array.isArray(row?.aliases) ? tokens(row.aliases) : tokens(row?.aliases);
      return [{ name, aliases }];
    });
  }
  const people: AskRegular[] = [];
  for (const part of scalar(value).split(";")) {
    const eq = part.indexOf(":");
    if (eq < 0) {
      const name = part.trim();
      if (name) people.push({ name, aliases: [] });
      continue;
    }
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    people.push({ name, aliases: tokens(part.slice(eq + 1)) });
  }
  return people;
}

function gameNames(value: unknown): AskNameRow[] {
  const parsed = asJson(value);
  if (Array.isArray(parsed)) {
    return parsed.flatMap((item) => {
      const row = jsonObject(item);
      const from = scalar(row?.from);
      const to = scalar(row?.to);
      return from && to ? [{ from, to }] : [];
    });
  }
  const record = jsonObject(parsed);
  if (record) {
    return Object.entries(record).flatMap(([from, to]) => {
      const name = scalar(to);
      return from.trim() && name ? [{ from: from.trim(), to: name }] : [];
    });
  }
  const rows: AskNameRow[] = [];
  const raw = scalar(value);
  const parts = raw.includes("|") ? raw.split("|") : [raw];
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const from = part.slice(0, eq).trim();
    const to = part.slice(eq + 1).trim();
    if (from && to) rows.push({ from, to });
  }
  return rows;
}

function tokens(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => scalar(item)).filter(Boolean);
  const raw = scalar(value);
  if (!raw) return [];
  const parsed = asJson(raw);
  if (Array.isArray(parsed)) return parsed.map((item) => scalar(item)).filter(Boolean);
  const splitter = raw.includes("|") ? "|" : ",";
  return raw.split(splitter).map((item) => item.trim()).filter(Boolean);
}

function phrases(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => scalar(item)).filter(Boolean);
  const raw = scalar(value);
  if (!raw) return [];
  const parsed = asJson(raw);
  if (Array.isArray(parsed)) return parsed.map((item) => scalar(item)).filter(Boolean);
  if (raw.includes("|")) return raw.split("|").map((item) => item.trim()).filter(Boolean);
  return [raw];
}

function asJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text.startsWith("[") && !text.startsWith("{")) return value;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return value;
  }
}

function commandOf(value: string): string {
  const text = value.trim().replace(/^!+/, "").toLowerCase();
  const match = /^[a-z0-9_]{1,40}/.exec(text);
  return match?.[0] || "askjeeves";
}

function seconds(value: unknown): number | null {
  const amount = finite(value);
  return amount === null ? null : Math.round(amount * 1000);
}

function finite(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function flag(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const text = scalar(value).toLowerCase();
  return text === "true" || text === "yes" || text === "on" || text === "1";
}

function scalar(value: unknown): string {
  if (typeof value === "string") return unquote(value.trim());
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function unquote(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}

