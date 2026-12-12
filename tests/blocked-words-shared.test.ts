import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decideChat, defaultBotFile, emptyMemory, normalizeBotFile, type ChatLine } from "../packages/bot/src/model.ts";
import { saveSharedBlockedWords, syncBlockedWords } from "../src/main/blocked-words.ts";
import { loadTtsSettings, saveTtsSettings, ttsSettingsPath } from "../src/main/tts/settings-file.ts";
import { ASK_FILE_VERSION, considerAsk, emptyAskMemory, newAskProfile, normalizeAskFile } from "../src/shared/ask-ai.ts";
import { migrateBlockedWords, sameBlockedWords } from "../src/shared/blocked-words.ts";
import { readJson } from "../src/shared/private-file.ts";
import { DEFAULT_BUILTIN_TTS, screenTtsLine } from "../src/shared/tts-builtin.ts";

const facts = { title: "Ranked", game: "Valorant", uptime: "1h", followage: "1d" };
const now = { queueLength: 0, lastAcceptedAt: 0, nowMs: 1 };

function line(text: string): ChatLine {
  return { messageId: "m1", userId: "7", login: "ace", displayName: "Ace", text, roles: ["everyone"] };
}

function speechOf(dir: string) {
  return loadTtsSettings(ttsSettingsPath(dir));
}

function askWords(dir: string): string[] {
  const normalized = normalizeAskFile(readJson(path.join(dir, "ask.json")));
  if (normalized.status !== "ready") return [];
  return normalized.file.profiles[0]?.blockedWords ?? [];
}

function botFile(dir: string) {
  return normalizeBotFile(readJson(path.join(dir, "bot.json")));
}

describe("shared blocked words", () => {
  it("folds the three lists in once, keeps bot actions, and does not duplicate on a second pass", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-blocked-"));
    fs.writeFileSync(path.join(dir, "bot.json"), JSON.stringify({
      filters: { blacklist: [{ word: "slur", action: "ban", timeoutSec: 90 }, { word: "nope", action: "timeout", timeoutSec: 30 }] },
    }));
    await saveTtsSettings(ttsSettingsPath(dir), { ...DEFAULT_BUILTIN_TTS, blockedWords: ["Nope", "shout"] });
    const profile = { ...newAskProfile("ask"), blockedWords: ["secret", "shout"] };
    fs.writeFileSync(path.join(dir, "ask.json"), JSON.stringify({ v: ASK_FILE_VERSION, profiles: [profile] }));

    const first = await syncBlockedWords(dir);
    expect(first.words.map((word) => word.word)).toEqual(["slur", "nope", "shout", "secret"]);
    expect(first.words.find((word) => word.word === "slur")).toMatchObject({ action: "ban", timeoutSec: 90 });
    expect(first.words.find((word) => word.word === "nope")).toMatchObject({ action: "timeout", timeoutSec: 30 });
    expect(first.bot).toBe(true);
    expect(first.speech).toBe(true);
    expect(first.ask).toBe(true);

    const again = await syncBlockedWords(dir);
    expect(sameBlockedWords(first, again)).toBe(true);
    expect(botFile(dir).filters.blacklist.map((word) => word.word)).toEqual(["slur", "nope", "shout", "secret"]);
    expect(speechOf(dir).blockedWords).toEqual(["slur", "nope", "shout", "secret"]);
    expect(askWords(dir)).toEqual(["slur", "nope", "shout", "secret"]);

    const saved = JSON.parse(fs.readFileSync(path.join(dir, "blocked-words.json"), "utf8")) as { words: { word: string }[] };
    expect(saved.words).toHaveLength(4);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lets each switch turn its own feature off without dropping the words", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-blocked-switch-"));
    fs.writeFileSync(path.join(dir, "bot.json"), JSON.stringify({
      ...defaultBotFile(),
      filters: { ...defaultBotFile().filters, blacklist: [{ word: "slur", action: "ban", timeoutSec: 90 }] },
    }));
    await saveTtsSettings(ttsSettingsPath(dir), { ...DEFAULT_BUILTIN_TTS, blockedWords: ["nope"] });
    fs.writeFileSync(path.join(dir, "ask.json"), JSON.stringify({
      v: ASK_FILE_VERSION,
      profiles: [{ ...newAskProfile("ask"), blockedWords: ["secret"] }],
    }));

    const shared = await syncBlockedWords(dir);
    const quiet = await saveSharedBlockedWords(dir, { ...shared, bot: false, speech: false, ask: true });
    const settled = await syncBlockedWords(dir);
    expect(sameBlockedWords(quiet, settled)).toBe(true);
    expect(settled.words.map((word) => word.word)).toEqual(["slur", "nope", "secret"]);

    const bot = botFile(dir);
    expect(bot.filters.blacklist).toEqual([]);
    expect(decideChat(bot, emptyMemory(), line("you slur"), 1_000, facts, "bot").ban).toBe(false);
    expect(decideChat(bot, emptyMemory(), line("hello nope"), 1_000, facts, "bot").deleteMessage).toBe(false);

    const speech = speechOf(dir);
    expect(speech.blockedWords).toEqual([]);
    expect(screenTtsLine("please nope", speech, now)).toMatchObject({ ok: true });

    const ask = normalizeAskFile(readJson(path.join(dir, "ask.json")));
    expect(ask.status).toBe("ready");
    if (ask.status !== "ready") return;
    const profile = ask.file.profiles[0];
    expect(profile?.blockedWords).toEqual(["slur", "nope", "secret"]);
    const askLine = (text: string) => ({ platform: "twitch" as const, text, displayName: "Ace", login: "ace", userId: "7", roles: [] as string[], echo: false });
    expect(considerAsk(profile!, askLine("!ask the secret"), emptyAskMemory(), 1_000)).toMatchObject({
      type: "skip",
      reason: "blocked",
    });
    expect(considerAsk(profile!, askLine("!ask hello there"), emptyAskMemory(), 1_000).type).toBe("accept");

    const speaking = await saveSharedBlockedWords(dir, { ...settled, speech: true, bot: true });
    expect(screenTtsLine("please nope", speechOf(dir), now)).toMatchObject({ ok: false, reason: "blocked" });
    expect(decideChat(botFile(dir), emptyMemory(), line("you slur"), 1_000, facts, "bot").ban).toBe(true);
    expect(speaking.words).toHaveLength(3);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("starts Ask on when Ask was already using Speech or Bot words, and leaves an empty install alone", () => {
    const fromSpeech = migrateBlockedWords(null, {
      bot: [],
      speech: ["nope"],
      ask: [],
    });
    expect(fromSpeech.speech).toBe(true);
    expect(fromSpeech.bot).toBe(false);
    expect(fromSpeech.ask).toBe(true);
    expect(fromSpeech.words.map((word) => word.word)).toEqual(["nope"]);

    const fresh = migrateBlockedWords(null, { bot: [], speech: [], ask: [] });
    expect(fresh.words).toEqual([]);
    expect(fresh.bot && fresh.speech && fresh.ask).toBe(true);
  });
});
