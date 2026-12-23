import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Runtime } from "../src/main/runtime";
import { chatStage } from "../src/main/stages/chat";
import type { AppContext } from "../src/main/stages/types";
import { loadTtsSettings, ttsSettingsPath } from "../src/main/tts/settings-file";
import { ASK_FILE_VERSION, newAskProfile, normalizeAskFile } from "../src/shared/ask-ai";
import type { SharedBlockedWords } from "../src/shared/blocked-words";
import { readJson } from "../src/shared/private-file";
import { tempDir } from "./helpers/tmp";

/**
 * #463 — a cleared blocked word came back after a later speech save.
 *
 * The desk here is the real Runtime on a temp config folder with the real chat
 * stage running, so the blocked-words path and the Voice page's speech save
 * touch the same speech engine. The live bot is not running, which is the
 * state that left a stale bot.json behind: the shared store could not reach
 * the bot, so its copy kept the word. The next sync — every page that shows
 * the shared list performs one — folded that copy back into blocked-words.json
 * and tts.json.
 */

const stops: (() => Promise<void>)[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const stop of stops.reverse()) await stop();
  stops.length = 0;
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function sharedWords(dir: string): string[] {
  const row = readJson(path.join(dir, "blocked-words.json")) as { words?: { word: string }[] } | null;
  return row?.words?.map((word) => word.word) ?? [];
}

function speechWords(dir: string): string[] {
  return loadTtsSettings(ttsSettingsPath(dir)).blockedWords;
}

function botWords(dir: string): string[] {
  const row = readJson(path.join(dir, "bot.json")) as { filters?: { blacklist?: { word: string }[] } } | null;
  return row?.filters?.blacklist?.map((word) => word.word) ?? [];
}

function askWords(dir: string): string[] {
  const normalized = normalizeAskFile(readJson(path.join(dir, "ask.json")));
  if (normalized.status !== "ready") return [];
  return normalized.file.profiles.flatMap((profile) => profile.blockedWords);
}

async function desk(): Promise<{ runtime: Runtime; dir: string }> {
  const dir = tempDir("cleric-blocked-resurrect-");
  dirs.push(dir);
  // An Ask profile already exists, so the clear has a profile copy to empty too.
  fs.writeFileSync(
    path.join(dir, "ask.json"),
    JSON.stringify({ v: ASK_FILE_VERSION, profiles: [{ ...newAskProfile("ask"), blockedWords: ["slur"] }] }),
  );
  const runtime = new Runtime({ dir, version: "0.0.0-test" });
  const ctx = (runtime as unknown as { stageContext(): AppContext }).stageContext();
  await ctx.server.start(0);
  await chatStage.start(ctx);
  stops.push(async () => {
    await chatStage.stop?.(ctx);
    await ctx.server.stop();
  });
  return { runtime, dir };
}

const ON: Omit<SharedBlockedWords, "words"> = { bot: true, speech: true, ask: true, migrated: true };

describe("cleared blocked words stay cleared", () => {
  it("does not let a later voice save or page sync bring a cleared word back", async () => {
    const { runtime, dir } = await desk();

    // 1. Add a word through the shared store, as Chat → Safety does.
    await runtime.saveBlockedWords({ ...ON, words: [{ word: "slur", action: "timeout", timeoutSec: 60 }] });
    expect(sharedWords(dir)).toEqual(["slur"]);
    expect(speechWords(dir)).toEqual(["slur"]);
    expect(botWords(dir)).toEqual(["slur"]);
    expect(askWords(dir)).toEqual(["slur"]);

    // 2. Clear it through the same store. Every copy follows, including the
    //    bot file and Ask profiles the next sync reads; they are checked after
    //    the speech save below.
    await runtime.saveBlockedWords({ ...ON, words: [] });
    expect(sharedWords(dir)).toEqual([]);
    expect(speechWords(dir)).toEqual([]);

    // 3. Voice → Speech → Save voice with no edits, then with a stale
    //    blockedWords value, which the speech-settings patch can carry.
    await runtime.saveTtsSettings({ mode: "builtin" });
    await runtime.saveTtsSettings({ mode: "builtin", blockedWords: ["slur"] });

    // Opening a page that shows the shared list syncs it again.
    await runtime.syncBlockedWords();

    expect(sharedWords(dir)).toEqual([]);
    expect(speechWords(dir)).toEqual([]);
    expect(botWords(dir)).toEqual([]);
    expect(askWords(dir)).toEqual([]);
  });
});
