/**
 * Read and write the shared blocked-word list, and copy it into the three
 * files the features already read. A second call with the same files does not
 * add a word, drop a word, or flip a switch.
 */
import fs from "node:fs";
import path from "node:path";
import { normalizeAskFile, type AskFile, type AskProfile } from "../shared/ask-ai.ts";
import {
  blockedWordKey,
  migrateBlockedWords,
  parseBlockedWord,
  parseSharedBlockedWords,
  projectBlockedWords,
  replaceBotBlockedWordsInShared,
  sameBlockedWords,
  sameFilterWords,
  sameWordList,
  type BlockedWordSources,
  type SharedBlockedWords,
} from "../shared/blocked-words.ts";
import type { FilterWord } from "../shared/bot-model.ts";
import { readJson, writePrivateJson } from "../shared/private-file.ts";
import { asRecord } from "../shared/record.ts";
import { loadTtsSettings, saveTtsSettings, ttsSettingsPath } from "./tts/settings-file.ts";

export interface BlockedWordApply {
  /** Push the bot list into the running bot. The disk write is the fallback. */
  bot?: (blacklist: FilterWord[]) => Promise<void>;
  /** Push the speech list into the running speech engine. */
  speech?: (words: string[]) => Promise<void>;
  /** Push the Ask list into every saved profile. */
  ask?: (words: string[]) => Promise<void>;
  /** Bot words already in memory. Disk is used when this is omitted. */
  botWords?: readonly FilterWord[];
  /** Where a live apply that failed and fell back to the file is reported. */
  log?: (message: string, extra?: Record<string, unknown>) => void;
}

function sharedPath(dir: string): string {
  return path.join(dir, "blocked-words.json");
}

function botPath(dir: string): string {
  return path.join(dir, "bot.json");
}

function askPath(dir: string): string {
  return path.join(dir, "ask.json");
}

function exists(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function wordKeys(words: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of words) {
    const word = blockedWordKey(item);
    const parsed = parseBlockedWord(word);
    if (!parsed || seen.has(parsed.word)) continue;
    seen.add(parsed.word);
    out.push(parsed.word);
  }
  return out;
}

function readBotFileWords(dir: string): FilterWord[] {
  const filters = asRecord(asRecord(readJson(botPath(dir)))?.filters);
  if (!Array.isArray(filters?.blacklist)) return [];
  const out: FilterWord[] = [];
  for (const item of filters.blacklist) {
    const word = parseBlockedWord(item);
    if (!word || out.some((have) => have.word === word.word)) continue;
    out.push(word);
  }
  return out;
}

function readSpeechFileWords(dir: string): string[] {
  const file = ttsSettingsPath(dir);
  if (!exists(file)) return [];
  return wordKeys(loadTtsSettings(file).blockedWords);
}

interface AskDisk {
  file: AskFile | null;
  newer: boolean;
  missing: boolean;
  words: string[];
}

function readAskDisk(dir: string): AskDisk {
  const file = askPath(dir);
  if (!exists(file)) return { file: null, newer: false, missing: true, words: [] };
  const normalized = normalizeAskFile(readJson(file));
  if (normalized.status !== "ready") return { file: null, newer: true, missing: false, words: [] };
  return {
    file: normalized.file,
    newer: false,
    missing: false,
    words: wordKeys(normalized.file.profiles.flatMap((profile) => profile.blockedWords)),
  };
}

function mergeBotWords(disk: readonly FilterWord[], memory: readonly FilterWord[] | undefined): FilterWord[] {
  const map = new Map<string, FilterWord>();
  for (const word of disk) map.set(word.word, word);
  for (const word of memory ?? []) {
    const parsed = parseBlockedWord(word);
    if (!parsed) continue;
    map.set(parsed.word, parsed);
  }
  return [...map.values()];
}

function sourcesFrom(dir: string, botWords: readonly FilterWord[] | undefined): BlockedWordSources {
  const ask = readAskDisk(dir);
  return {
    bot: mergeBotWords(readBotFileWords(dir), botWords),
    speech: readSpeechFileWords(dir),
    ask: ask.words,
  };
}

function speechMatches(dir: string, words: readonly string[]): boolean {
  const file = ttsSettingsPath(dir);
  if (!exists(file)) return words.length === 0;
  return sameWordList(loadTtsSettings(file).blockedWords, words);
}

function botMatches(dir: string, words: readonly FilterWord[]): boolean {
  if (!exists(botPath(dir))) return words.length === 0;
  return sameFilterWords(readBotFileWords(dir), words);
}

function askMatches(disk: AskDisk, words: readonly string[]): boolean {
  if (disk.newer) return true;
  if (disk.missing || !disk.file || disk.file.profiles.length === 0) return words.length === 0;
  return disk.file.profiles.every((profile) => sameWordList(profile.blockedWords, words));
}

function failureMessage(err: unknown): string {
  return err instanceof Error ? err.message : "the live apply failed";
}

/** The Speech copy the engine loads on restart, and the one a later speech save reads. */
async function writeSpeechFile(dir: string, words: readonly string[]): Promise<void> {
  const file = ttsSettingsPath(dir);
  const current = loadTtsSettings(file);
  await saveTtsSettings(file, { ...current, blockedWords: [...words] });
}

/**
 * The live apply is preferred, but its file must match either way. A consumer's
 * live list can be the only copy it updated (a linked bot keeps its own file),
 * or the live apply can fail. Writing the file here keeps the next sync from
 * folding back a word the shared store no longer has.
 */
async function writeSpeech(dir: string, words: readonly string[], apply: BlockedWordApply): Promise<void> {
  if (speechMatches(dir, words)) return;
  if (apply.speech) {
    try {
      await apply.speech([...words]);
    } catch (err) {
      apply.log?.("speech did not take the blocked words live; the file copy was written instead", { message: failureMessage(err) });
    }
  }
  if (!speechMatches(dir, words)) await writeSpeechFile(dir, words);
}

async function writeBotFile(dir: string, blacklist: readonly FilterWord[]): Promise<void> {
  const file = botPath(dir);
  const raw = readJson(file);
  const row = asRecord(raw);
  if (!row) {
    if (blacklist.length === 0) return;
    await writePrivateJson(file, { filters: { blacklist: blacklist.map((word) => ({ ...word })) } });
    return;
  }
  const filters = asRecord(row.filters) ?? {};
  await writePrivateJson(file, { ...row, filters: { ...filters, blacklist: blacklist.map((word) => ({ ...word })) } });
}

async function writeAskFile(dir: string, words: readonly string[], disk: AskDisk): Promise<void> {
  if (disk.newer || !disk.file || disk.file.profiles.length === 0) return;
  const profiles: AskProfile[] = disk.file.profiles.map((profile) => ({ ...profile, blockedWords: [...words] }));
  const normalized = normalizeAskFile({ v: disk.file.v, profiles });
  if (normalized.status !== "ready") return;
  await writePrivateJson(askPath(dir), normalized.file);
}

async function writeBot(dir: string, blacklist: readonly FilterWord[], apply: BlockedWordApply): Promise<void> {
  if (botMatches(dir, blacklist)) return;
  if (apply.bot) {
    try {
      await apply.bot(blacklist.map((word) => ({ ...word })));
    } catch (err) {
      apply.log?.("the bot did not take the blocked words live; the file copy was written instead", { message: failureMessage(err) });
    }
  }
  if (!botMatches(dir, blacklist)) await writeBotFile(dir, blacklist);
}

async function writeAsk(dir: string, words: readonly string[], disk: AskDisk, apply: BlockedWordApply): Promise<void> {
  if (askMatches(disk, words)) return;
  if (apply.ask) {
    try {
      await apply.ask([...words]);
    } catch (err) {
      apply.log?.("Ask did not take the blocked words live; the file copy was written instead", { message: failureMessage(err) });
    }
  }
  const fresh = readAskDisk(dir);
  if (askMatches(fresh, words)) return;
  await writeAskFile(dir, words, fresh);
}

/**
 * Fold any lists still on disk into the shared file, then copy the result
 * back to each feature that is switched on. Safe to call on every launch.
 */
export async function syncBlockedWords(dir: string, apply: BlockedWordApply = {}): Promise<SharedBlockedWords> {
  const saved = exists(sharedPath(dir)) ? parseSharedBlockedWords(readJson(sharedPath(dir))) : null;
  const askDisk = readAskDisk(dir);
  const sources = sourcesFrom(dir, apply.botWords);
  const next = migrateBlockedWords(saved, sources);
  const projected = projectBlockedWords(next);
  const sharedDirty = next.words.length > 0 && (!saved || !sameBlockedWords(saved, next));
  const speechDirty = !speechMatches(dir, projected.speech);
  const botDirty = !botMatches(dir, projected.bot);
  const askDirty = !askMatches(askDisk, projected.ask);
  if (sharedDirty) await writePrivateJson(sharedPath(dir), next);
  if (speechDirty) await writeSpeech(dir, projected.speech, apply);
  if (botDirty) await writeBot(dir, projected.bot, apply);
  if (askDirty) await writeAsk(dir, projected.ask, askDisk, apply);
  return next;
}

/**
 * An import replaced the bot's filter set. Replace the bot's contribution to
 * the shared list, then write the result to every feature copy so the next
 * union sync has nothing to resurrect.
 */
export async function replaceBotBlockedWords(
  dir: string,
  before: readonly FilterWord[],
  after: readonly FilterWord[],
  apply: BlockedWordApply = {},
): Promise<SharedBlockedWords> {
  const saved = exists(sharedPath(dir)) ? parseSharedBlockedWords(readJson(sharedPath(dir))) : null;
  const next = replaceBotBlockedWordsInShared(saved, before, after);
  return saveSharedBlockedWords(dir, next, apply);
}

/** Replace the shared list from the window, then update each feature. */
export async function saveSharedBlockedWords(
  dir: string,
  shared: SharedBlockedWords,
  apply: BlockedWordApply = {},
): Promise<SharedBlockedWords> {
  const next: SharedBlockedWords = { ...shared, migrated: true };
  await writePrivateJson(sharedPath(dir), next);
  const projected = projectBlockedWords(next);
  const askDisk = readAskDisk(dir);
  await writeSpeech(dir, projected.speech, apply);
  await writeBot(dir, projected.bot, apply);
  await writeAsk(dir, projected.ask, askDisk, apply);
  return next;
}
