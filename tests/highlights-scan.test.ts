import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeRmsWindows,
  parseSceneTimes,
  parseSilenceSpans,
  rmsWindowsFromWav,
  scanSignals,
  sceneArgs,
  silenceArgs,
} from "../src/main/highlights/scan";
import type { MediaRunner } from "../src/main/highlights/media";

const SILENCE_STDERR = [
  "[silencedetect @ 0x7f8b2c] silence_start: 5.2",
  "[silencedetect @ 0x7f8b2c] silence_end: 6.1 | silence_duration: 0.9",
  "[silencedetect @ 0x7f8b2c] silence_start: 30.0",
  "[silencedetect @ 0x7f8b2c] silence_end: 33.5 | silence_duration: 3.5",
].join("\n");

const SCENE_STDERR = [
  "[Parsed_showinfo_1 @ 0x7f8b2c] n:0 pts:12000 pts_time:12.0",
  "[Parsed_showinfo_1 @ 0x7f8b2c] n:1 pts:21000 pts_time:21.0",
  "[Parsed_showinfo_1 @ 0x7f8b2c] n:2 pts:21000 pts_time:21.0",
].join("\n");

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-scan-"));
  dirs.push(dir);
  return dir;
}

/** Mono s16le samples → a minimal 16-bit PCM WAV (RIFF header + data chunk). */
function wavFromMono(samples: Int16Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);
  const data = Buffer.alloc(dataBytes);
  for (let index = 0; index < samples.length; index += 1) {
    data.writeInt16LE(samples[index] ?? 0, index * 2);
  }
  return Buffer.concat([header, data]);
}

/** A 5-second mono fixture with a loud 440 Hz burst during exactly second 3. */
function burstFixture(sampleRate = 16_000): Int16Array {
  const samples = new Int16Array(5 * sampleRate);
  for (let index = 0; index < samples.length; index += 1) {
    const t = index / sampleRate;
    const second = Math.floor(t);
    const amplitude = second === 3 ? 20_000 : 200;
    const frequency = second === 3 ? 440 : 60;
    samples[index] = Math.round(Math.sin(2 * Math.PI * frequency * t) * amplitude);
  }
  return samples;
}

describe("scan parsing", () => {
  it("parses silencedetect output into spans", () => {
    expect(parseSilenceSpans(SILENCE_STDERR)).toEqual([
      { start: 5.2, end: 6.1 },
      { start: 30.0, end: 33.5 },
    ]);
  });

  it("parses showinfo scene timestamps, deduplicated and sorted", () => {
    expect(parseSceneTimes(SCENE_STDERR)).toEqual([12.0, 21.0]);
  });

  it("returns empty arrays for empty or unrelated stderr", () => {
    expect(parseSilenceSpans("no matches here")).toEqual([]);
    expect(parseSceneTimes("")).toEqual([]);
  });

  it("builds argument arrays, never a shell string", () => {
    expect(silenceArgs("/tmp/rec.mp4")).toEqual(["-hide_banner", "-i", "/tmp/rec.mp4", "-af", "silencedetect=noise=-30dB:d=0.5", "-f", "null", "-"]);
    expect(sceneArgs("/tmp/rec.mp4")).toEqual(["-hide_banner", "-i", "/tmp/rec.mp4", "-vf", "select='gt(scene,0.3)',showinfo", "-f", "null", "-"]);
    for (const args of [silenceArgs("/x"), sceneArgs("/x")]) {
      for (const arg of args) expect(typeof arg).toBe("string");
    }
  });
});

describe("RMS loudness", () => {
  it("computes one dB value per 1-second window from mono PCM", () => {
    const sampleRate = 16_000;
    const samples = burstFixture(sampleRate);
    const windows = computeRmsWindows(samples, sampleRate);
    expect(windows).toHaveLength(5);
    // The burst second must be strictly the loudest window.
    const loudestIndex = windows.indexOf(Math.max(...windows));
    expect(loudestIndex).toBe(3);
    // The burst is far louder than the quiet baseline.
    expect(windows[3]!).toBeGreaterThan(windows[0]! + 20);
  });

  it("floors a silent window at a finite dB value", () => {
    const silent = new Int16Array(16_000);
    expect(computeRmsWindows(silent, 16_000)).toEqual([-100]);
  });

  it("reads a decoded WAV and reports the loudest window as the burst second (real path)", () => {
    const sampleRate = 16_000;
    const file = path.join(tempDir(), "audio.wav");
    fs.writeFileSync(file, wavFromMono(burstFixture(sampleRate), sampleRate));
    const peaks = rmsWindowsFromWav(file);
    expect(peaks.length).toBe(5);
    expect(peaks[0]).toMatchObject({ start: 0, end: 1 });
    const loudest = peaks.reduce((a, b) => (a.db > b.db ? a : b));
    expect(loudest.start).toBe(3);
    expect(loudest.end).toBe(4);
  });

  it("returns an empty list for a missing or non-PCM wav", () => {
    expect(rmsWindowsFromWav(path.join(tempDir(), "nope.wav"))).toEqual([]);
    const dir = tempDir();
    const file = path.join(dir, "garbage.wav");
    fs.writeFileSync(file, "not a wav at all");
    expect(rmsWindowsFromWav(file)).toEqual([]);
  });

  it("re-derives a reclaimed WAV from the source before scanning", async () => {
    const sampleRate = 16_000;
    const calls: string[][] = [];
    const media = {
      run: async (_binary: string, args: string[]) => {
        calls.push(args);
        if (args.includes("-ar") && args.includes("16000")) {
          const out = args[args.length - 1];
          if (out) fs.writeFileSync(out, wavFromMono(burstFixture(sampleRate), sampleRate));
          return { ok: true as const, code: 0, stdout: "", stderr: "" };
        }
        if (args.includes("-af")) return { ok: true as const, code: 0, stdout: "", stderr: SILENCE_STDERR };
        if (args.includes("-vf")) return { ok: true as const, code: 0, stdout: "", stderr: SCENE_STDERR };
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      },
    } as unknown as MediaRunner;
    const wav = path.join(tempDir(), "audio.wav");
    expect(fs.existsSync(wav)).toBe(false);

    const result = await scanSignals(media, "/recordings/stream.mp4", wav);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.result.peaks).toHaveLength(5);
      expect(result.result.peaks[3]!.db).toBeGreaterThan(result.result.peaks[0]!.db + 20);
      expect(result.result.silence).toEqual([{ start: 5.2, end: 6.1 }, { start: 30.0, end: 33.5 }]);
    }
    expect(fs.existsSync(wav)).toBe(true);
    expect(calls[0]?.join(" ")).toContain("-ar 16000");
  });
});
