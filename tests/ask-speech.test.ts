import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BuiltinSpeech, type CharacterVoiceBridge } from "../src/main/tts/builtin";
import type { SpokenLine } from "../src/main/tts/builtin-queue";
import { saveTtsSettings, ttsSettingsPath } from "../src/main/tts/settings-file";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";

describe("ask speech clips", () => {
  it("speaks a filtered line and uses that clip's card and volume", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ask-speech-"));
    await saveTtsSettings(ttsSettingsPath(dir), { ...DEFAULT_BUILTIN_TTS, blockedWords: ["sudo"], volume: 100, gainDb: 0 });
    const events: { type?: string; text?: string; volume?: number; card?: { x?: number; y?: number } }[] = [];
    let done = 0;
    const speech = new BuiltinSpeech(dir, {
      broadcast(event) {
        events.push(event as { type?: string; text?: string; volume?: number; card?: { x?: number; y?: number } });
      },
      overlayCount: () => 0,
      holdWav() {},
      playLocal() {},
      audioPath: () => "/overlay/tts-audio/ask",
    }, () => 1, null, async () => ({ wav: Buffer.alloc(44), engine: "espeak" }));
    expect(speech.offer({ platform: "twitch", user: "ada", text: "!sudo reboot" }).ok).toBe(false);
    expect(speech.offer({ platform: "twitch", user: "ada", text: "sudo reboot" }).ok).toBe(false);
    speech.speakDirect([{
      platform: "twitch",
      user: "ada",
      text: "sudo reboot",
      display: "where is it",
      ask: { volume: 0.5, gainDb: 0, voice: "", cardX: 12, cardY: 20, onDone: () => { done += 1; } },
    }]);
    await until(() => done === 1);
    const shown = events.find((event) => event.type === "tts-show");
    expect(shown?.text).toBe("where is it");
    expect(shown?.volume).toBeCloseTo(0.5);
    expect(shown?.card).toMatchObject({ x: 12, y: 20 });
    expect(done).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("ask conversion cannot speak", () => {
  it("does not play the plain voice when the conversion layer reports a slow character line, and tells the desk once", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ask-slow-"));
    await saveTtsSettings(ttsSettingsPath(dir), { ...DEFAULT_BUILTIN_TTS });
    const events: { type?: string; text?: string }[] = [];
    let cannotSpeak = 0;
    let done = 0;
    const speech = new BuiltinSpeech(dir, {
      broadcast(event) {
        events.push(event as { type?: string; text?: string });
      },
      overlayCount: () => 0,
      holdWav() {},
      playLocal() {},
      audioPath: (id) => `/overlay/tts-audio/${id}`,
    }, () => 1, null, async () => ({ wav: Buffer.alloc(44), engine: "espeak" }), null, {
      convert: async () => ({ error: "Character voice was too slow; the answer goes to chat as text.", code: "slow", cannotSpeak: true }),
    });
    speech.speakDirect([{
      platform: "twitch",
      user: "Jeeves",
      text: "The dragon is east.",
      display: "The dragon is east.",
      ask: {
        volume: null,
        gainDb: null,
        voice: "",
        cardX: 50,
        cardY: 8,
        characterVoice: "Robot",
        characterPitch: 0,
        onCannotSpeak: () => { cannotSpeak += 1; },
        onDone: () => { done += 1; },
      },
    }]);
    await until(() => done === 1);
    expect(cannotSpeak).toBe(1);
    expect(events.some((event) => event.type === "tts-show" && event.text?.includes("dragon"))).toBe(false);
    expect(speech.lastCharacterNote()).toContain("chat as text");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("ask freshness at dequeue (04-M1)", () => {
  function rig(now: () => number, bridge: CharacterVoiceBridge | null = null) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ask-fresh-"));
    const shown: { type?: string; text?: string }[] = [];
    const held: Buffer[] = [];
    const speech = new BuiltinSpeech(dir, {
      broadcast(event) {
        shown.push(event as { type?: string; text?: string });
      },
      overlayCount: () => 1,
      holdWav(_id, wav) {
        held.push(wav);
      },
      playLocal() {},
      audioPath: (id) => `/overlay/tts-audio/${id}`,
    }, now, null, async () => ({ wav: Buffer.alloc(44), engine: "espeak" }), null, bridge);
    return { dir, speech, shown, held };
  }

  it("does not speak an answer that sat in the queue past its deadline, and hands it back once", async () => {
    let now = 1_000_000;
    const { dir, speech, shown } = rig(() => now);
    let expired = 0;
    let done = 0;
    expect(speech.offer({ platform: "twitch", user: "ada", text: "A long line ahead.", exempt: true }).ok).toBe(true);
    await until(() => shown.some((event) => event.type === "tts-show" && event.text === "A long line ahead."));
    const expiresAt = now + 90_000;
    speech.speakDirect([
      rigAsk("Intro clip.", expiresAt),
      rigAsk("Answer clip.", expiresAt, { onExpired: () => { expired += 1; }, onDone: () => { done += 1; } }),
    ]);
    now += 91_000;
    speech.done(speech.queue.speaking()?.id ?? "");
    await until(() => expired === 1 && done === 1);
    expect(shown.some((event) => event.type === "tts-show" && event.text?.includes("clip."))).toBe(false);
    expect(speech.state().stats.expired).toBe(2);
    fs.rmSync(dir, { recursive: true, force: true });

    function rigAsk(text: string, at: number, extra: Partial<SpokenLine["ask"]> = {}) {
      return {
        platform: "twitch",
        user: "Jeeves",
        text,
        display: text,
        ask: { volume: null, gainDb: null, voice: "", cardX: 50, cardY: 8, expiresAt: at, ...extra },
      };
    }
  });

  it("speaks an answer dequeued inside the window", async () => {
    let now = 1_000_000;
    const { dir, speech, shown } = rig(() => now);
    let expired = 0;
    expect(speech.offer({ platform: "twitch", user: "ada", text: "A short line ahead.", exempt: true }).ok).toBe(true);
    await until(() => shown.some((event) => event.type === "tts-show" && event.text === "A short line ahead."));
    speech.speakDirect([{
      platform: "twitch",
      user: "Jeeves",
      text: "Fresh answer.",
      display: "Fresh answer.",
      ask: { volume: null, gainDb: null, voice: "", cardX: 50, cardY: 8, expiresAt: now + 90_000, onExpired: () => { expired += 1; } },
    }]);
    now += 30_000;
    speech.done(speech.queue.speaking()?.id ?? "");
    await until(() => shown.some((event) => event.type === "tts-show" && event.text === "Fresh answer."));
    expect(expired).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("does not play a prepared-ahead ask line that expires before its turn", async () => {
    let now = 1_000_000;
    let conversions = 0;
    const { dir, speech, shown, held } = rig(() => now, {
      convert: async () => {
        conversions += 1;
        return { wav: Buffer.alloc(48, 9) };
      },
    });
    let expired = 0;
    let done = 0;
    expect(speech.offer({ platform: "twitch", user: "ada", text: "Playing now.", exempt: true }).ok).toBe(true);
    await until(() => shown.some((event) => event.type === "tts-show" && event.text === "Playing now."));
    speech.speakDirect([{
      platform: "twitch",
      user: "Jeeves",
      text: "Prepared answer.",
      display: "Prepared answer.",
      ask: {
        volume: null, gainDb: null, voice: "", cardX: 50, cardY: 8,
        characterVoice: "Robot", characterPitch: 0,
        expiresAt: now + 90_000,
        onExpired: () => { expired += 1; },
        onDone: () => { done += 1; },
      },
    }]);
    // The line is synthesized and converted while the current line plays (#308 prepare-ahead).
    await until(() => conversions === 1);
    now += 91_000;
    speech.done(speech.queue.speaking()?.id ?? "");
    await until(() => expired === 1 && done === 1);
    expect(shown.some((event) => event.type === "tts-show" && event.text === "Prepared answer.")).toBe(false);
    expect(held).toHaveLength(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("never expires a line that carries no ask deadline", async () => {
    let now = 1_000_000;
    const { dir, speech, shown } = rig(() => now);
    expect(speech.offer({ platform: "twitch", user: "ada", text: "First line.", exempt: true }).ok).toBe(true);
    expect(speech.offer({ platform: "twitch", user: "bea", text: "Patient line.", exempt: true }).ok).toBe(true);
    await until(() => shown.some((event) => event.type === "tts-show" && event.text === "First line."));
    now += 91_000;
    speech.done(speech.queue.speaking()?.id ?? "");
    await until(() => shown.some((event) => event.type === "tts-show" && event.text === "Patient line."));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

async function until(ready: () => boolean): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > 4_000) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
