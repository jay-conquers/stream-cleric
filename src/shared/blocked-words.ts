/**
 * One blocked-word list for Bot chat filters, Speech, and Ask.
 * Each feature has a switch. A word is stored once. Bot keeps the action it already had.
 * Speech and Ask used to keep their own copies. Those copies are folded in on load.
 */
import type { FilterAction, FilterWord } from "./bot-model.ts";
import { asRecord } from "./record.ts";

export interface SharedBlockedWords {
  words: FilterWord[];
  /** Delete, time out, or ban chat that contains a listed word. */
  bot: boolean;
  /** Skip a spoken line that contains a listed word. */
  speech: boolean;
  /** Refuse an Ask question that contains a listed word. */
  ask: boolean;
  /** True after the three old lists have been folded in. */
  migrated: boolean;
}

export interface BlockedWordSources {
  bot: readonly FilterWord[];
  speech: readonly string[];
  ask: readonly string[];
}

export interface BlockedWordProjection {
  bot: FilterWord[];
  speech: string[];
  ask: string[];
}

/** Longest one stored word keeps. */
export const BLOCKED_WORD_MAX = 40;
/** Most words the shared list keeps. */
export const BLOCKED_WORDS_MAX = 200;

const WORD_MAX = BLOCKED_WORD_MAX;
const LIST_MAX = BLOCKED_WORDS_MAX;

export function blockedWordKey(word: string): string {
  return word.trim().toLowerCase().replace(/\s+/g, " ").slice(0, WORD_MAX);
}

function keepWord(word: string): boolean {
  if (word.length >= 2) return true;
  return word.startsWith("/") && word.endsWith("/") && word.length > 2;
}

function clampTimeout(value: unknown): number {
  const number = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 60;
  return Math.min(1_209_600, Math.max(1, number));
}

function actionOf(value: unknown): FilterAction {
  return value === "timeout" || value === "ban" ? value : "delete";
}

export function parseBlockedWord(value: unknown): FilterWord | null {
  if (typeof value === "string") {
    const word = blockedWordKey(value);
    return keepWord(word) ? { word, action: "delete", timeoutSec: 60 } : null;
  }
  const row = asRecord(value);
  if (!row || typeof row.word !== "string") return null;
  const word = blockedWordKey(row.word);
  if (!keepWord(word)) return null;
  return { word, action: actionOf(row.action), timeoutSec: clampTimeout(row.timeoutSec) };
}

function wordsFrom(value: unknown): FilterWord[] {
  if (!Array.isArray(value)) return [];
  const out: FilterWord[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const word = parseBlockedWord(item);
    if (!word || seen.has(word.word)) continue;
    seen.add(word.word);
    out.push(word);
    if (out.length >= LIST_MAX) break;
  }
  return out;
}

/** A saved shared file. Null when the file is missing or has not been migrated yet. */
export function parseSharedBlockedWords(value: unknown): SharedBlockedWords | null {
  const row = asRecord(value);
  if (!row || row.migrated !== true) return null;
  return {
    words: wordsFrom(row.words),
    bot: row.bot === true,
    speech: row.speech === true,
    ask: row.ask === true,
    migrated: true,
  };
}

function unionSources(sources: BlockedWordSources): FilterWord[] {
  const out: FilterWord[] = [];
  const seen = new Set<string>();
  const push = (word: FilterWord): void => {
    if (seen.has(word.word) || out.length >= LIST_MAX) return;
    seen.add(word.word);
    out.push(word);
  };
  for (const word of sources.bot) {
    const parsed = parseBlockedWord(word);
    if (parsed) push(parsed);
  }
  for (const word of sources.speech) pushFromText(word, push);
  for (const word of sources.ask) pushFromText(word, push);
  return out;
}

function pushFromText(value: string, push: (word: FilterWord) => void): void {
  const parsed = parseBlockedWord(value);
  if (parsed) push(parsed);
}

function hasNovel(words: readonly FilterWord[], incoming: readonly string[]): boolean {
  const have = new Set(words.map((word) => word.word));
  for (const item of incoming) {
    const word = blockedWordKey(item);
    if (keepWord(word) && !have.has(word)) return true;
  }
  return false;
}

function hasNovelRules(words: readonly FilterWord[], incoming: readonly FilterWord[]): boolean {
  return hasNovel(words, incoming.map((word) => word.word));
}

/**
 * Fold Bot, Speech, and Ask lists into one list.
 * A second pass, given the lists this function already wrote, does not add a duplicate,
 * drop a word, or flip a switch.
 * Ask used to apply Speech and Bot words as well as its own, so its switch starts on
 * when any of those lists had a word.
 */
export function migrateBlockedWords(saved: SharedBlockedWords | null, sources: BlockedWordSources): SharedBlockedWords {
  const incoming = unionSources(sources);
  if (!saved) {
    const any = incoming.length > 0;
    return {
      words: incoming,
      bot: any ? sources.bot.length > 0 : true,
      speech: any ? sources.speech.length > 0 : true,
      ask: any ? sources.ask.length > 0 || sources.speech.length > 0 || sources.bot.length > 0 : true,
      migrated: true,
    };
  }
  const words = wordsFrom([...saved.words, ...incoming]);
  return {
    words,
    bot: saved.bot || hasNovelRules(saved.words, sources.bot),
    speech: saved.speech || hasNovel(saved.words, sources.speech),
    ask: saved.ask || hasNovel(saved.words, sources.ask),
    migrated: true,
  };
}

/**
 * Apply an import's filter replace to the shared list. The bot's blocked words
 * are replaced with `after`; a word the bot contributed before and no longer
 * contributes now is removed from the shared list, while words outside the
 * bot's old contribution stay. The caller then writes the result to the shared
 * store and every feature copy, so a later union sync cannot resurrect one.
 */
export function replaceBotBlockedWordsInShared(
  saved: SharedBlockedWords | null,
  before: readonly FilterWord[],
  after: readonly FilterWord[],
): SharedBlockedWords {
  const beforeWords = new Set(wordsFrom(before).map((word) => word.word));
  const afterWords = wordsFrom(after);
  const afterKeys = new Set(afterWords.map((word) => word.word));
  // Drop the bot's old contribution and anything it now re-imports, then put
  // the imported rows first so their action and timeout win over a stale copy.
  const kept = saved ? saved.words.filter((word) => !beforeWords.has(word.word) && !afterKeys.has(word.word)) : [];
  const words = wordsFrom([...afterWords, ...kept]);
  const base: SharedBlockedWords = saved ?? {
    words: [],
    bot: true,
    speech: true,
    ask: true,
    migrated: true,
  };
  return { ...base, words, migrated: true };
}

/** The list each feature should enforce. An off switch yields an empty list. */
export function projectBlockedWords(shared: SharedBlockedWords): BlockedWordProjection {
  const speech = shared.speech ? shared.words.map((word) => word.word).slice(0, 100) : [];
  const ask = shared.ask ? shared.words.map((word) => word.word).slice(0, 100) : [];
  const bot = shared.bot
    ? shared.words.filter((word) => word.word.length >= 2).slice(0, LIST_MAX).map((word) => ({ ...word }))
    : [];
  return { bot, speech, ask };
}

export function sameBlockedWords(a: SharedBlockedWords, b: SharedBlockedWords): boolean {
  if (a.bot !== b.bot || a.speech !== b.speech || a.ask !== b.ask || a.words.length !== b.words.length) return false;
  return a.words.every((word, index) => {
    const other = b.words[index];
    return !!other && word.word === other.word && word.action === other.action && word.timeoutSec === other.timeoutSec;
  });
}

export function sameWordList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((word, index) => word === b[index]);
}

export function sameFilterWords(a: readonly FilterWord[], b: readonly FilterWord[]): boolean {
  return a.length === b.length && a.every((word, index) => {
    const other = b[index];
    return !!other && word.word === other.word && word.action === other.action && word.timeoutSec === other.timeoutSec;
  });
}

/** Accept a save from the window. Unknown fields are ignored. The list replaces the saved one. */
export function sharedBlockedFromInput(value: unknown, fallback: SharedBlockedWords): SharedBlockedWords {
  const row = asRecord(value);
  if (!row) return { ...fallback, migrated: true };
  return {
    words: Array.isArray(row.words) ? wordsFrom(row.words) : fallback.words,
    bot: typeof row.bot === "boolean" ? row.bot : fallback.bot,
    speech: typeof row.speech === "boolean" ? row.speech : fallback.speech,
    ask: typeof row.ask === "boolean" ? row.ask : fallback.ask,
    migrated: true,
  };
}

export function blockedWordsNote(feature: "speech" | "ask", on: boolean, count: number): string {
  if (!on) {
    return feature === "speech" ? "Speech is not skipping blocked words." : "Ask is not filtering blocked words.";
  }
  const noun = count === 1 ? "word" : "words";
  return feature === "speech"
    ? `Speech skips ${count} shared blocked ${noun}.`
    : `Ask filters ${count} shared blocked ${noun}.`;
}
