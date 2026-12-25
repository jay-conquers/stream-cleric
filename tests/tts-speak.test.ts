import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { Logger } from "../src/shared/logger";
import { BuiltinSpeech, type CharacterVoiceBridge } from "../src/main/tts/builtin";
import type { PiperPool } from "../src/main/tts/piper-pool";
import { toCharacterOutcome } from "../src/main/tts/character-voice-service";
import { resetSpeechSweepClockForTests, setSpeechProcessRunner, sweepLeftoverSpeechWavs, synthesizeLine, type ProcessRun } from "../src/main/tts/speak";
import { saveTtsSettings, ttsSettingsPath } from "../src/main/tts/settings-file";
import { CHARACTER_CPU_SWITCH_NOTE, CHARACTER_ENGINE_FAILED, CHARACTER_STARTING_NOTE } from "../src/shared/character-voice";
import { PresentationLock } from "../src/shared/presentation-lock";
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

  it("does not wait for the leftover-wav sweep before synthesizing a line", async () => {
    const previousTmp = {
      TMPDIR: process.env.TMPDIR,
      TMP: process.env.TMP,
      TEMP: process.env.TEMP,
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-sweep-"));
    process.env.TMPDIR = dir;
    process.env.TMP = dir;
    process.env.TEMP = dir;
    const base = Date.now();
    const stale = new Set(Array.from({ length: 64 }, (_, index) =>
      `stream-cleric-tts-${process.pid}-${base + index}.wav`,
    ));
    const staleIn = async (): Promise<number> => {
      const names = await fs.promises.readdir(os.tmpdir());
      return names.filter((name) => stale.has(name)).length;
    };
    const past = new Date(Date.now() - 120_000);
    try {
      for (const name of stale) {
        const file = path.join(os.tmpdir(), name);
        fs.writeFileSync(file, "stale");
        fs.utimesSync(file, past, past);
      }
      resetSpeechSweepClockForTests();
      let staleAtRunner: number | null = null;
      setSpeechProcessRunner(async (_bin, args) => {
        if (staleAtRunner === null) {
          staleAtRunner = fs.readdirSync(os.tmpdir()).filter((name) => stale.has(name)).length;
        }
        const output = outputOf(args);
        if (output) fs.writeFileSync(output, espeakWav);
        return { error: "" };
      });
      const result = await synthesizeLine("hello", { ...DEFAULT_BUILTIN_TTS, engine: "espeak" });
      expect(result).toMatchObject({ engine: "espeak" });
      expect(staleAtRunner).toBe(stale.size);
      await until(async () => (await staleIn()) === 0, 10_000, 50);
      expect(await staleIn()).toBe(0);
    } finally {
      for (const [key, value] of Object.entries(previousTmp)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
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

  it("uses the character length scale for a character line and the base scale otherwise", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-length-scale-"));
    await saveTtsSettings(ttsSettingsPath(dir), {
      ...DEFAULT_BUILTIN_TTS,
      outputDeviceId: "speakers",
      lengthScale: 1.15,
      characterLengthScale: 0.9,
      characterVoice: "Narrator",
    });
    const seen: number[] = [];
    const speech = new BuiltinSpeech(dir, {
      broadcast() {},
      overlayCount: () => 1,
      holdWav() {},
      playLocal() {},
      audioPath: () => "/overlay/tts-audio/1",
    }, () => 1, null, async (_text, settings) => {
      seen.push(settings.lengthScale);
      return { wav: Buffer.alloc(44), engine: "piper" };
    });
    expect(speech.offer({ platform: "test", user: "viewer", text: "from the character", exempt: true }).ok).toBe(true);
    await until(() => seen.length === 1);
    expect(seen).toEqual([0.9]);
    speech.done(speech.queue.speaking()?.id ?? "");
    await speech.save({ characterVoice: "" });
    expect(speech.offer({ platform: "test", user: "viewer", text: "plain voice", exempt: true }).ok).toBe(true);
    await until(() => seen.length === 2);
    expect(seen[1]).toBe(1.15);
    speech.done(speech.queue.speaking()?.id ?? "");
    speech.speakDirect([{
      platform: "twitch",
      user: "Snake",
      text: "persona pace",
      display: "persona pace",
      ask: { volume: null, gainDb: null, voice: "", cardX: 50, cardY: 8, characterVoice: "Narrator", characterPitch: 0, characterLengthScale: 0.75 },
    }]);
    await until(() => seen.length === 3);
    expect(seen[2]).toBe(0.75);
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

  it("warns once when a speech line has no overlay listener and still releases it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-no-listener-"));
    const log = new Logger(null);
    const events: { type?: string }[] = [];
    const speech = new BuiltinSpeech(dir, {
      broadcast(event) {
        events.push(event as { type?: string });
      },
      overlayCount: () => 0,
      holdWav() {},
      playLocal() {},
      audioPath: () => "/overlay/tts-audio/1",
    }, () => 1, log, async () => ({ wav: Buffer.alloc(44), engine: "piper" }));
    expect(speech.offer({ platform: "test", user: "viewer", text: "nobody hears this", exempt: true }).ok).toBe(true);
    await until(() => log.lines.some((line) => line.includes("speech line had no overlay listener")));
    const warnings = log.lines.filter((line) => line.includes("speech line had no overlay listener"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("warn speech line had no overlay listener");
    expect(warnings[0]).toContain("\"user\":\"viewer\"");
    expect(warnings[0]).toContain("\"platform\":\"test\"");
    expect(warnings[0]).toContain("\"id\":");
    expect(events.some((event) => event.type === "tts-show")).toBe(true);
    expect(speech.state().recent.at(-1)?.result).toBe("played");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("does not warn when a speech overlay listener is connected", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-listener-"));
    const log = new Logger(null);
    const events: { type?: string }[] = [];
    const speech = new BuiltinSpeech(dir, {
      broadcast(event) {
        events.push(event as { type?: string });
      },
      overlayCount: () => 1,
      holdWav() {},
      playLocal() {},
      audioPath: () => "/overlay/tts-audio/1",
    }, () => 1, log, async () => ({ wav: Buffer.alloc(44), engine: "piper" }));
    expect(speech.offer({ platform: "test", user: "viewer", text: "someone hears this", exempt: true }).ok).toBe(true);
    await until(() => events.some((event) => event.type === "tts-show"));
    expect(log.lines.some((line) => line.includes("speech line had no overlay listener"))).toBe(false);
    speech.done(speech.queue.speaking()?.id ?? "");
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

const baseWav = Buffer.from("RIFF-base-voice-wav-bytes-0123456789");
const convertedWav = Buffer.from("RIFF-character-voice-wav-0123456789");

describe("character voice on a spoken line", () => {
  it("maps a CPU retry to a note and keeps a helper error as the plain voice", () => {
    const converted = toCharacterOutcome({ wav: convertedWav, sr: 40000, device: "cpu", fellBack: true, indexOk: true });
    expect(converted).toMatchObject({ note: CHARACTER_CPU_SWITCH_NOTE, code: "oom" });
    expect("wav" in converted && converted.wav.equals(convertedWav)).toBe(true);
    expect(toCharacterOutcome({ ok: false, code: "slow", message: "Character voice was too slow; the answer goes to chat as text." })).toEqual({
      error: "Character voice was too slow; the answer goes to chat as text.",
      code: "slow",
      cannotSpeak: true,
    });
  });

  it("plays the converted wav on the overlay and the output device", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-ok-"));
    const log = new Logger(null);
    const seen: { voiceId: string; pitch: number; indexRate: number }[] = [];
    const { speech, held, local, shown } = await openSpeech(dir, { characterVoice: "Narrator", characterPitch: 2, characterIndexRate: 0.25 }, {
      convert: async (_wav, request) => {
        seen.push(request);
        return { wav: convertedWav };
      },
    }, log);
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(() => held.length === 1);
    expect(seen).toEqual([{ voiceId: "Narrator", pitch: 2, indexRate: 0.25 }]);
    expect(held[0]?.equals(convertedWav)).toBe(true);
    expect(local[0]?.equals(convertedWav)).toBe(true);
    expect(shown.some((event) => event.type === "tts-show" && event.audio?.includes("/overlay/tts-audio/"))).toBe(true);
    expect(log.lines.some((line) => line.includes("\"characterApplied\":true"))).toBe(true);
    expect(speech.lastCharacterNote()).toBe("");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("speaks the plain wav and notes every engine failure", async () => {
    const cases: { code: string; message: string }[] = [
      { code: "oom", message: "The voice engine ran out of memory." },
      { code: "model", message: "That character voice file is not in your voices folder." },
      { code: "unsafe", message: "Unsafe or unsupported file." },
      { code: "index", message: "That index could not be read." },
      { code: "audio", message: "That audio could not be converted." },
      { code: "internal", message: "The voice engine did not start." },
      { code: "slow", message: "Character voice was too slow; the answer goes to chat as text." },
      { code: "busy", message: "The voice engine is busy." },
      { code: "protocol", message: "The voice engine sent a reply that was too long." },
    ];
    for (const item of cases) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-fail-"));
      const log = new Logger(null);
      const { speech, held, local } = await openSpeech(dir, { characterVoice: "Narrator" }, {
        convert: async () => ({ error: item.message, code: item.code }),
      }, log);
      expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
      await until(() => held.length === 1);
      expect(held[0]?.equals(baseWav)).toBe(true);
      expect(local[0]?.equals(baseWav)).toBe(true);
      expect(speech.lastCharacterNote()).toBe(item.message);
      expect(log.lines.some((line) => line.includes(`"code":"${item.code}"`) && line.includes("\"voiceId\":\"Narrator\""))).toBe(true);
      expect(log.lines.join("\n")).not.toMatch(/[\\/]Users|[\\/]tmp/);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("logs an out-of-memory fallback once when later lines also fail", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-oom-"));
    const log = new Logger(null);
    let calls = 0;
    const { speech, held } = await openSpeech(dir, { characterVoice: "Narrator" }, {
      convert: async () => {
        calls += 1;
        return { error: "The voice engine ran out of memory.", code: "oom" };
      },
    }, log);
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(() => held.length === 1);
    speech.done(speech.queue.speaking()?.id ?? "");
    expect(speech.offer({ platform: "test", user: "viewer", text: "again", exempt: true }).ok).toBe(true);
    await until(() => held.length === 2);
    const oom = log.lines.filter((line) => line.includes("\"code\":\"oom\""));
    expect(oom).toHaveLength(1);
    speech.done(speech.queue.speaking()?.id ?? "");
    expect(speech.offer({ platform: "test", user: "viewer", text: "other", exempt: true, character: { voiceId: "Robot", pitch: 0 } }).ok).toBe(true);
    await until(() => held.length === 3);
    const again = log.lines.filter((line) => line.includes("\"code\":\"oom\""));
    expect(again).toHaveLength(2);
    expect(again.some((line) => line.includes("\"voiceId\":\"Robot\""))).toBe(true);
    expect(calls).toBe(3);
    expect(held[0]?.equals(baseWav)).toBe(true);
    expect(held[1]?.equals(baseWav)).toBe(true);
    expect(speech.lastCharacterNote()).toBe("The voice engine ran out of memory.");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the helper's raw output behind a collapsed detail", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-detail-"));
    const detail = "ModuleNotFoundError: No module named 'configs'";
    const { speech, held } = await openSpeech(dir, { characterVoice: "Narrator" }, {
      convert: async () => ({ error: "That character voice could not be read.", code: "model", detail }),
    });
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(() => held.length === 1);
    expect(speech.lastCharacterNote()).toBe("That character voice could not be read.");
    expect(speech.lastCharacterDetail()).toBe(detail);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("plays the plain wav when conversion throws or the note contains a path", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-throw-"));
    const thrown = await openSpeech(dir, { characterVoice: "Narrator" }, {
      convert: async () => {
        throw new Error("helper exploded");
      },
    });
    expect(thrown.speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(() => thrown.held.length === 1);
    expect(thrown.held[0]?.equals(baseWav)).toBe(true);
    expect(thrown.speech.lastCharacterNote()).toBe(CHARACTER_ENGINE_FAILED);
    const logged = new Logger(null);
    const pathed = await openSpeech(dir, { characterVoice: "Narrator" }, {
      convert: async () => ({ error: "Could not read C:\\Users\\someone\\voice.pth", code: "model" }),
    }, logged);
    expect(pathed.speech.offer({ platform: "test", user: "viewer", text: "hello again", exempt: true }).ok).toBe(true);
    await until(() => pathed.held.length === 1);
    expect(pathed.held[0]?.equals(baseWav)).toBe(true);
    expect(pathed.speech.lastCharacterNote()).toBe(CHARACTER_ENGINE_FAILED);
    expect(logged.lines.join("\n")).not.toContain("Users");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the converted wav when the engine switches to CPU", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-cpu-"));
    const { speech, held, local } = await openSpeech(dir, { characterVoice: "Narrator" }, {
      convert: async () => ({ wav: convertedWav, note: CHARACTER_CPU_SWITCH_NOTE, code: "oom" }),
    });
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(() => held.length === 1);
    expect(held[0]?.equals(convertedWav)).toBe(true);
    expect(local[0]?.equals(convertedWav)).toBe(true);
    expect(speech.lastCharacterNote()).toBe(CHARACTER_CPU_SWITCH_NOTE);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("hears the unsaved voice and pitch without writing them", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-preview-"));
    const seen: { voiceId: string; pitch: number }[] = [];
    let during = "";
    const { speech, held } = await openSpeech(dir, { characterVoice: "", characterPitch: 1 }, {
      ready: () => false,
      warm() { return undefined; },
      convert: async (_wav, request) => {
        during = speech.lastCharacterNote();
        seen.push({ voiceId: request.voiceId, pitch: request.pitch });
        return { wav: convertedWav };
      },
    });
    const before = fs.readFileSync(ttsSettingsPath(dir), "utf8");
    expect(speech.offer({
      platform: "test",
      user: "",
      text: "hello",
      exempt: true,
      character: { voiceId: "Narrator", pitch: 5 },
    }).ok).toBe(true);
    await until(() => held.length === 1);
    expect(seen).toEqual([{ voiceId: "Narrator", pitch: 5 }]);
    expect(during).toBe(CHARACTER_STARTING_NOTE);
    expect(speech.lastCharacterNote()).toBe("");
    expect(held[0]?.equals(convertedWav)).toBe(true);
    expect(fs.readFileSync(ttsSettingsPath(dir), "utf8")).toBe(before);
    expect(speech.read().characterVoice).toBe("");
    expect(speech.read().characterPitch).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("does not convert a plain preview, and warms a saved voice when the line is queued", async () => {
    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-plain-"));
    let plainCalls = 0;
    const plain = await openSpeech(plainDir, { characterVoice: "Narrator" }, {
      warm() { plainCalls += 1; },
      convert: async () => {
        plainCalls += 1;
        return { wav: convertedWav };
      },
    });
    expect(plain.speech.offer({
      platform: "test",
      user: "",
      text: "hello",
      exempt: true,
      character: { voiceId: "", pitch: 4 },
    }).ok).toBe(true);
    await until(() => plain.held.length === 1);
    expect(plainCalls).toBe(0);
    expect(plain.held[0]?.equals(baseWav)).toBe(true);
    fs.rmSync(plainDir, { recursive: true, force: true });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-warm-"));
    let warmed = 0;
    let calls = 0;
    const { speech, held } = await openSpeech(dir, { characterVoice: "Narrator", engine: "espeak" }, {
      warm() { warmed += 1; },
      convert: async () => {
        calls += 1;
        return { wav: convertedWav };
      },
    });
    speech.speakDirect([{ platform: "twitch", user: "Narrator", text: "Again.", display: "Again." }]);
    await until(() => held.length === 1);
    expect(warmed).toBe(1);
    expect(calls).toBe(1);
    expect(held[0]?.equals(convertedWav)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lets two ask characters use different voices without a second warm for a plain one", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ask-character-"));
    const seen: string[] = [];
    let warmed = 0;
    const { speech, held } = await openSpeech(dir, { characterVoice: "Narrator", characterPitch: 4 }, {
      warm() { warmed += 1; },
      convert: async (_wav, request) => {
        seen.push(`${request.voiceId}:${request.pitch}`);
        return request.voiceId === "Gone"
          ? { error: "That character voice file is not in your voices folder.", code: "model" }
          : { wav: convertedWav };
      },
    });
    const ask = (user: string, characterVoice: string, characterPitch: number | null) => ({
      platform: "twitch",
      user,
      text: `line ${user}`,
      display: user,
      ask: {
        volume: null,
        gainDb: null,
        voice: "",
        modelPath: "",
        cardX: 50,
        cardY: 8,
        characterVoice,
        characterPitch,
      },
    });
    speech.speakDirect([
      ask("follow", "", null),
      ask("plain", "-", 2),
      ask("own", "Robot", -3),
      ask("gone", "Gone", 1),
    ]);
    await until(() => held.length === 1);
    speech.done(speech.queue.speaking()?.id ?? "");
    await until(() => held.length === 2);
    speech.done(speech.queue.speaking()?.id ?? "");
    await until(() => held.length === 3);
    speech.done(speech.queue.speaking()?.id ?? "");
    await until(() => held.length === 4);
    expect(seen).toEqual(["Narrator:4", "Robot:-3", "Gone:1"]);
    expect(warmed).toBe(3);
    expect(held[0]?.equals(convertedWav)).toBe(true);
    expect(held[1]?.equals(baseWav)).toBe(true);
    expect(held[2]?.equals(convertedWav)).toBe(true);
    expect(held[3]?.equals(baseWav)).toBe(true);
    expect(speech.lastCharacterNote()).toBe("That character voice file is not in your voices folder.");
    speech.speakDirect([ask("plain-after", "-", null)]);
    speech.done(speech.queue.speaking()?.id ?? "");
    await until(() => held.length === 5);
    expect(speech.lastCharacterNote()).toBe("That character voice file is not in your voices folder.");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("passes the queued voice id when it warms the helper", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-warm-id-"));
    const warmed: string[] = [];
    const { speech } = await openSpeech(dir, { characterVoice: "Narrator" }, {
      warm(id?: string) {
        if (id) warmed.push(id);
      },
      convert: async () => ({ wav: convertedWav }),
    });
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    speech.speakDirect([{
      platform: "twitch",
      user: "Host",
      text: "Again.",
      display: "Again.",
      ask: { volume: null, gainDb: null, voice: "", modelPath: "", cardX: 50, cardY: 8, characterVoice: "Robot", characterPitch: 1 },
    }]);
    expect(warmed).toEqual(["Narrator", "Robot"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lets an alert take the lock while a character voice is still converting", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-lock-"));
    await saveTtsSettings(ttsSettingsPath(dir), { ...DEFAULT_BUILTIN_TTS, outputDeviceId: "speakers", characterVoice: "Narrator" });
    const lock = new PresentationLock();
    let started = false;
    let releaseConvert: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseConvert = resolve;
    });
    const held: Buffer[] = [];
    const speech = new BuiltinSpeech(dir, {
      broadcast() {},
      overlayCount: () => 1,
      holdWav(_id, wav) { held.push(wav); },
      playLocal() {},
      audioPath: (id) => `/overlay/tts-audio/${id}`,
    }, () => 1, null, async () => ({ wav: Buffer.from(baseWav), engine: "piper" }), lock, {
      convert: async () => {
        started = true;
        await gate;
        return { wav: convertedWav };
      },
    });
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(() => started);
    expect(lock.holder()).toBeNull();
    await lock.acquire("alert");
    expect(lock.holder()).toBe("alert");
    releaseConvert();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(held).toHaveLength(0);
    lock.release();
    await until(() => held.length === 1);
    expect(held[0]?.equals(convertedWav)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lets an alert take the lock while the plain voice is still being made", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-plain-lock-"));
    await saveTtsSettings(ttsSettingsPath(dir), { ...DEFAULT_BUILTIN_TTS, outputDeviceId: "speakers", characterVoice: "" });
    const lock = new PresentationLock();
    let started = false;
    let releaseSynth: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseSynth = resolve;
    });
    const held: Buffer[] = [];
    const speech = new BuiltinSpeech(dir, {
      broadcast() {},
      overlayCount: () => 1,
      holdWav(_id, wav) { held.push(wav); },
      playLocal() {},
      audioPath: (id) => `/overlay/tts-audio/${id}`,
    }, () => 1, null, async () => {
      started = true;
      await gate;
      return { wav: Buffer.from(baseWav), engine: "piper" };
    }, lock, null);
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(() => started);
    expect(lock.holder()).toBeNull();
    await lock.acquire("alert");
    expect(lock.holder()).toBe("alert");
    releaseSynth();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(held).toHaveLength(0);
    lock.release();
    await until(() => held.length === 1);
    expect(held[0]?.equals(baseWav)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("converts the next line while the current one plays", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-ahead-"));
    const started: string[] = [];
    const finished: string[] = [];
    let releaseSecond: () => void = () => undefined;
    const second = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const { speech, held } = await openSpeech(dir, { characterVoice: "" }, {
      convert: async (_wav, request) => {
        started.push(request.voiceId);
        if (request.voiceId === "Robot") await second;
        finished.push(request.voiceId);
        return { wav: convertedWav };
      },
    });
    const ask = (user: string, characterVoice: string) => ({
      platform: "twitch",
      user,
      text: `line ${user}`,
      display: user,
      ask: {
        volume: null,
        gainDb: null,
        voice: "",
        modelPath: "",
        cardX: 50,
        cardY: 8,
        characterVoice,
        characterPitch: 0,
      },
    });
    speech.speakDirect([ask("one", "Narrator"), ask("two", "Robot"), ask("three", "Host")]);
    await until(() => held.length === 1 && finished.includes("Narrator"));
    expect(started).toEqual(["Narrator", "Robot"]);
    expect(finished).toEqual(["Narrator"]);
    releaseSecond();
    await until(() => finished.includes("Robot"));
    expect(started).not.toContain("Host");
    speech.done(speech.queue.speaking()?.id ?? "");
    await until(() => held.length === 2 && started.includes("Host"));
    expect(held[1]?.equals(convertedWav)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reuses a hear-it wav and still converts a live line and a new pitch", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-cache-"));
    let calls = 0;
    const { speech, held } = await openSpeech(dir, { characterVoice: "", characterPitch: 0, characterIndexRate: 0.5 }, {
      convert: async () => {
        calls += 1;
        return { wav: convertedWav };
      },
    });
    const preview = (pitch: number) => ({
      platform: "test",
      user: "",
      text: "hello",
      exempt: true,
      preview: true,
      character: { voiceId: "Narrator", pitch },
    });
    expect(speech.offer(preview(5)).ok).toBe(true);
    await until(() => held.length === 1);
    speech.done(speech.queue.speaking()?.id ?? "");
    expect(speech.offer(preview(5)).ok).toBe(true);
    await until(() => held.length === 2);
    expect(calls).toBe(1);
    speech.done(speech.queue.speaking()?.id ?? "");
    expect(speech.offer(preview(6)).ok).toBe(true);
    await until(() => held.length === 3);
    expect(calls).toBe(2);
    speech.done(speech.queue.speaking()?.id ?? "");
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true, character: { voiceId: "Narrator", pitch: 5 } }).ok).toBe(true);
    await until(() => held.length === 4);
    expect(calls).toBe(3);
    for (const pitch of [7, 8, 9, 10, 11, 12, 4]) {
      speech.done(speech.queue.speaking()?.id ?? "");
      const expected = calls + 1;
      expect(speech.offer(preview(pitch)).ok).toBe(true);
      await until(() => calls === expected);
    }
    speech.done(speech.queue.speaking()?.id ?? "");
    const before = calls;
    expect(speech.offer(preview(5)).ok).toBe(true);
    await until(() => calls === before + 1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("re-converts a hear-it preview when the voice file is replaced", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-cache-swap-"));
    let calls = 0;
    let identity = "100:1:50:1";
    const { speech, held } = await openSpeech(dir, { characterVoice: "", characterPitch: 0, characterIndexRate: 0.5 }, {
      convert: async () => {
        calls += 1;
        return { wav: convertedWav };
      },
      voiceIdentity: () => identity,
    });
    const preview = {
      platform: "test",
      user: "",
      text: "hello",
      exempt: true,
      preview: true,
      character: { voiceId: "Narrator", pitch: 5 },
    };
    expect(speech.offer(preview).ok).toBe(true);
    await until(() => held.length === 1);
    expect(calls).toBe(1);
    speech.done(speech.queue.speaking()?.id ?? "");
    expect(speech.offer(preview).ok).toBe(true);
    await until(() => held.length === 2);
    expect(calls).toBe(1);
    speech.done(speech.queue.speaking()?.id ?? "");
    // Same name, same settings, new file: the cached preview is the old voice.
    identity = "240:2:50:1";
    expect(speech.offer(preview).ok).toBe(true);
    await until(() => held.length === 3);
    expect(calls).toBe(2);
    speech.done(speech.queue.speaking()?.id ?? "");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("re-renders a hear-it preview when the character device choice changes", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-character-cache-device-"));
    let calls = 0;
    const { speech, held } = await openSpeech(dir, { characterVoice: "", characterPitch: 0, characterIndexRate: 0.5, characterDevice: "cpu" }, {
      convert: async () => {
        calls += 1;
        return { wav: convertedWav };
      },
    });
    const preview = {
      platform: "test",
      user: "",
      text: "hello",
      exempt: true,
      preview: true,
      character: { voiceId: "Narrator", pitch: 5 },
    };
    expect(speech.offer(preview).ok).toBe(true);
    await until(() => held.length === 1);
    expect(calls).toBe(1);
    speech.done(speech.queue.speaking()?.id ?? "");
    expect(speech.offer(preview).ok).toBe(true);
    await until(() => held.length === 2);
    expect(calls).toBe(1);
    speech.done(speech.queue.speaking()?.id ?? "");
    await speech.save({ characterDevice: "cuda" });
    expect(speech.offer(preview).ok).toBe(true);
    await until(() => held.length === 3);
    expect(calls).toBe(2);
    speech.done(speech.queue.speaking()?.id ?? "");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("drops a prepared line from the prepare map when it is rejected", async () => {
    const { speech, preparing, seen, dir } = await openPreparingSpeech();
    expect(speech.offer({ platform: "test", user: "a", text: "first line", exempt: true }).ok).toBe(true);
    await until(() => seen.includes("first line"));
    expect(speech.offer({ platform: "test", user: "b", text: "second line", exempt: true }).ok).toBe(true);
    await until(() => seen.includes("second line"));
    const secondId = speech.state().queue[0]?.id ?? "";
    expect(secondId).not.toBe("");
    expect(preparing.has(secondId)).toBe(true);
    speech.reject(secondId);
    expect(preparing.has(secondId)).toBe(false);
    speech.done(speech.queue.speaking()?.id ?? "");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("drops a prepared line from the prepare map when it expires unspoken", async () => {
    const { speech, preparing, seen, advance, dir } = await openPreparingSpeech();
    expect(speech.offer({ platform: "test", user: "a", text: "first line", exempt: true }).ok).toBe(true);
    await until(() => seen.includes("first line"));
    expect(speech.offer({ platform: "test", user: "b", text: "second line", exempt: true }).ok).toBe(true);
    await until(() => seen.includes("second line"));
    const secondId = speech.state().queue[0]?.id ?? "";
    expect(secondId).not.toBe("");
    expect(preparing.has(secondId)).toBe(true);
    advance(121_000);
    expect(speech.offer({ platform: "test", user: "c", text: "third line", exempt: true }).ok).toBe(true);
    expect(preparing.has(secondId)).toBe(false);
    speech.done(speech.queue.speaking()?.id ?? "");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("closes the warm Piper pool when the speech service closes", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-speech-close-"));
    const holder: { pool: PiperPool | null } = { pool: null };
    const speech = new BuiltinSpeech(dir, {
      broadcast() {},
      overlayCount: () => 0,
      holdWav() {},
      playLocal() {},
      audioPath: () => "/overlay/tts-audio/1",
    }, () => 1, null, async (_text, _settings, voices) => {
      holder.pool = voices ?? null;
      return { wav: Buffer.alloc(44), engine: "piper" };
    });
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(() => holder.pool !== null);
    const warm = holder.pool;
    if (!warm) throw new Error("synthesizer never saw the pool");
    // process.execPath stands in for the Piper binary: it exists on every
    // platform (unlike /bin/true on Windows) and exits at once on the
    // Piper arguments, which is all this close-path test needs.
    warm.warm({ bin: process.execPath, modelPath: "/voices/x.onnx", lengthScale: 1, noiseScale: 0.3, noiseW: 0.3, sentenceSilence: 0.2 });
    expect(warm.size()).toBe(1);
    speech.close();
    expect(warm.size()).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("wires speech shutdown into the chat stage stop path", () => {
    const chat = fs.readFileSync(new URL("../src/main/stages/chat.ts", import.meta.url), "utf8");
    const stop = chat.slice(chat.indexOf("async stop()"), chat.indexOf("file(): ChatOverlayFile"));
    expect(stop).toContain("this.speech.close()");
  });
});

async function openPreparingSpeech() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-prepare-map-"));
  await saveTtsSettings(ttsSettingsPath(dir), { ...DEFAULT_BUILTIN_TTS, outputDeviceId: "speakers" });
  let now = 1_000;
  const seen: string[] = [];
  const speech = new BuiltinSpeech(dir, {
    broadcast() {},
    overlayCount: () => 1,
    holdWav() {},
    playLocal() {},
    audioPath: (id) => `/overlay/tts-audio/${id}`,
  }, () => now, null, async (text) => {
    seen.push(text);
    return { wav: Buffer.alloc(44), engine: "piper" };
  });
  const preparing = (speech as unknown as { preparing: Map<string, unknown> }).preparing;
  return {
    speech,
    preparing,
    seen,
    advance: (ms: number) => {
      now += ms;
    },
    dir,
  };
}

async function openSpeech(
  dir: string,
  patch: Partial<typeof DEFAULT_BUILTIN_TTS>,
  bridge: CharacterVoiceBridge | null,
  log: Logger | null = null,
) {
  await saveTtsSettings(ttsSettingsPath(dir), { ...DEFAULT_BUILTIN_TTS, outputDeviceId: "speakers", ...patch });
  const held: Buffer[] = [];
  const local: Buffer[] = [];
  const shown: { type?: string; audio?: string }[] = [];
  const speech = new BuiltinSpeech(dir, {
    broadcast(event) { shown.push(event as { type?: string; audio?: string }); },
    overlayCount: () => 1,
    holdWav(_id, wav) { held.push(wav); },
    playLocal(_device, wav) { local.push(wav); },
    audioPath: (id) => `/overlay/tts-audio/${id}`,
  }, () => 1, log, async () => ({ wav: Buffer.from(baseWav), engine: "piper" }), null, bridge);
  return { speech, held, local, shown };
}

async function until(ready: () => boolean | Promise<boolean>, timeoutMs = 4_000, intervalMs = 15): Promise<void> {
  const start = Date.now();
  while (!(await ready())) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
