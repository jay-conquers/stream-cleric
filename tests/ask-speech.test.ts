import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BuiltinSpeech } from "../src/main/tts/builtin";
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

async function until(ready: () => boolean): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > 4_000) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
