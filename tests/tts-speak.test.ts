import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { Logger } from "../src/main/logger";
import { BuiltinSpeech } from "../src/main/tts/builtin";
import { setSpeechProcessRunner, sweepLeftoverSpeechWavs, synthesizeLine, type ProcessRun } from "../src/main/tts/speak";
import { TtsView } from "../src/renderer/components/TtsView";
import { explainSpeechFailure } from "../src/shared/speech-failure";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel, TtsState } from "../src/shared/tts";

const piperWav = Buffer.alloc(64, 1);
piperWav.write("RIFF", 0);
const espeakWav = Buffer.alloc(64, 2);
espeakWav.write("RIFF", 0);

const voice = {
  ...DEFAULT_BUILTIN_TTS,
  engine: "piper" as const,
  piperBin: "/opt/piper/piper",
  modelPath: "/voices/multi.onnx",
  speakerName: "",
};

afterEach(() => {
  setSpeechProcessRunner(null);
});

function outputOf(args: string[]): string {
  const fileFlag = args.indexOf("--output_file");
  if (fileFlag >= 0) return args[fileFlag + 1] ?? "";
  const wavFlag = args.indexOf("-w");
  if (wavFlag >= 0) return args[wavFlag + 1] ?? "";
  return "";
}

describe("piper playback", () => {
  it("plays a successful Piper wav and deletes the temp file instead of falling back", async () => {
    const calls: string[] = [];
    let piperFile = "";
    setSpeechProcessRunner(async (bin, args) => {
      calls.push(bin);
      const output = outputOf(args);
      if (bin.includes("piper")) {
        piperFile = output;
        fs.writeFileSync(output, piperWav);
        return { error: "" };
      }
      if (output) fs.writeFileSync(output, espeakWav);
      return { error: "" };
    });
    const result = await synthesizeLine("hello", voice);
    expect(calls).toEqual(["/opt/piper/piper"]);
    expect(result).toMatchObject({ engine: "piper" });
    if ("wav" in result) expect(result.wav.equals(piperWav)).toBe(true);
    expect(piperFile).not.toBe("");
    expect(fs.existsSync(piperFile)).toBe(false);
  });

  it("falls back only when Piper reports a real error, and still removes its wav", async () => {
    let piperFile = "";
    setSpeechProcessRunner(async (bin, args): Promise<ProcessRun> => {
      const output = outputOf(args);
      if (bin.includes("piper")) {
        piperFile = output;
        fs.writeFileSync(output, Buffer.alloc(8));
        return { error: "piper failed" };
      }
      if (output) fs.writeFileSync(output, espeakWav);
      return { error: "" };
    });
    const result = await synthesizeLine("hello", voice);
    expect(result).toMatchObject({ engine: "fallback" });
    if ("wav" in result) expect(result.wav.equals(espeakWav)).toBe(true);
    expect(fs.existsSync(piperFile)).toBe(false);
  });

  it("reads a large Piper wav and deletes the temp file", async () => {
    const big = Buffer.alloc(64 * 1024, 7);
    big.write("RIFF", 0);
    let piperFile = "";
    setSpeechProcessRunner(async (_bin, args) => {
      piperFile = outputOf(args);
      fs.writeFileSync(piperFile, big);
      return { error: "" };
    });
    const result = await synthesizeLine("hello", voice);
    expect("wav" in result && result.wav.equals(big)).toBe(true);
    expect(piperFile).not.toBe("");
    expect(fs.existsSync(piperFile)).toBe(false);
  });

  it("removes leftover speech wavs from the temp directory", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-wav-"));
    const stale = path.join(dir, "stream-cleric-tts-4-100.wav");
    const fresh = path.join(dir, "stream-cleric-tts-4-200.wav");
    const other = path.join(dir, "notes.txt");
    fs.writeFileSync(stale, "old");
    fs.writeFileSync(fresh, "new");
    fs.writeFileSync(other, "keep");
    const past = new Date(Date.now() - 120_000);
    fs.utimesSync(stale, past, past);
    await sweepLeftoverSpeechWavs(dir, 60_000);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.readFileSync(other, "utf8")).toBe("keep");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps each queued persona on its own voice and model", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-voices-"));
    const seen: string[] = [];
    const speech = new BuiltinSpeech(dir, {
      broadcast() {},
      overlayCount: () => 0,
      holdWav() {},
      playLocal() {},
      audioPath: () => "/overlay/tts-audio/1",
    }, () => 1, null, async (_text, settings) => {
      seen.push(`${settings.modelPath}|${settings.speakerName}`);
      return { wav: Buffer.alloc(44), engine: "piper" };
    });
    speech.speakDirect([
      { platform: "twitch", user: "Jeeves", text: "Good evening.", display: "Good evening.", ask: { volume: null, gainDb: null, voice: "obadiah", modelPath: "/voices/obadiah.onnx", cardX: 50, cardY: 8 } },
      { platform: "twitch", user: "Jeff", text: "Hello.", display: "Hello.", ask: { volume: null, gainDb: null, voice: "alan", modelPath: "/voices/alan.onnx", cardX: 50, cardY: 8 } },
    ]);
    await until(() => seen.length === 2);
    expect(seen).toEqual(["/voices/obadiah.onnx|obadiah", "/voices/alan.onnx|alan"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("logs the engine that produced the line", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-log-"));
    const log = new Logger(null);
    const events: { type?: string; platform?: string }[] = [];
    const speech = new BuiltinSpeech(dir, {
      broadcast(event) {
        events.push(event as { type?: string; platform?: string });
      },
      overlayCount: () => 1,
      holdWav() {},
      playLocal() {},
      audioPath: () => "/overlay/tts-audio/1",
    }, () => 1, log, async () => ({ wav: Buffer.alloc(44), engine: "piper" }));
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(
      () =>
        events.some((event) => event.type === "tts-show") &&
        log.lines.some((line) => line.includes("info speech line")),
    );
    expect(log.lines.some((line) => line.includes("info speech line") && line.includes("\"engine\":\"piper\""))).toBe(true);
    expect(events.some((event) => event.type === "tts-show" && event.platform === "test")).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the reason a line could not be spoken", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-fail-"));
    const speech = new BuiltinSpeech(dir, {
      broadcast() {},
      overlayCount: () => 0,
      holdWav() {},
      playLocal() {},
      audioPath: () => "",
    }, () => 1, null, async () => ({ error: "No Piper voice is ready, and espeak is not installed." }));
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(() => speech.lastFailure() !== "");
    expect(speech.lastFailure()).toBe("No Piper voice is ready, and espeak is not installed.");
    const recent = speech.state().recent.at(-1);
    expect(recent?.result).toBe("failed");
    expect(recent?.reason).toBe("No Piper voice is ready, and espeak is not installed.");
    expect(speech.state().stats.failed).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("shows a failed test's reason next to the test, in plain language", () => {
    const reason = "No Piper voice is ready, and espeak is not installed.";
    const state: TtsState = {
      paused: false,
      hold: false,
      status: { twitch: "", youtube: "", youtube_subs: "" },
      overlays_connected: 0,
      current: null,
      queue: [],
      pending: [],
      stats: { accepted: 1, blocked: 0, cooldown: 0, played: 0, skipped: 0, expired: 0, failed: 1 },
      recent: [{ t: "12:00", result: "failed", platform: "test", user: "viewer", text: "This is a test line.", reason }],
    };
    const panel: TtsPanel = {
      baseUrl: "http://127.0.0.1:17761",
      ok: true,
      error: reason,
      state,
      shortcuts: { enabled: false, supported: true, detail: "" },
      mode: "builtin",
      builtin: DEFAULT_BUILTIN_TTS,
      speakers: [],
      library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
      catalog: [],
      characters: { folder: "", runtime: { phase: "idle", message: "", device: "", sizeMb: 0 }, voices: [], lastNote: "" },
    };
    const html = renderToStaticMarkup(createElement(TtsView, { panel }));
    const note = explainSpeechFailure(reason);
    expect(note).toMatch(/Choose a voice or download one/);
    expect(note).not.toMatch(/espeak/i);
    expect(html).toContain('data-testid="tts-test-failure"');
    expect(html).toContain(note);
    expect(html).toContain(">failed<");
    expect(html).not.toContain(reason);
  });
});

async function until(ready: () => boolean): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > 4_000) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
