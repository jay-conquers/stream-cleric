/**
 * Signal scans for the shortlist: per-second RMS loudness, silence spans, and
 * scene-change timestamps.
 *
 * Loudness is computed in-process from the decoded 16 kHz mono WAV the
 * transcribe step already produces (`audio.wav`), so the windows are true
 * 1-second RMS values in recording time. The astats-based approach was
 * removed: `astats=metadata=1:reset=1` writes its stderr block as an
 * end-of-stream summary (one value per channel plus overall), not per-window
 * output, so parsing those lines as 1-second windows was wrong on real files.
 *
 * Silence and scene spans still come from ffmpeg (`silencedetect` /
 * `showinfo`); their stderr formats were verified against the pinned binary
 * and are parsed here. The arg builders and parsers are exported so tests can
 * cover the parsing without a real ffmpeg binary.
 */

import fs from "node:fs";
import type { ShortlistLoudness, ShortlistSilence } from "../../shared/highlights-shortlist";
import { transcriptionPrepArgs, type MediaFailure, type MediaRunner } from "./media";

/** Fixed window width for RMS loudness, in recording seconds. */
export const RMS_WINDOW_SEC = 1;
export const SILENCE_NOISE_DB = -30;
export const SILENCE_MIN_SEC = 0.5;
export const SCENE_THRESHOLD = 0.3;
/** dB floor for a silent window. Real silence has RMS 0 (—∞ dB); this keeps the value finite. */
export const RMS_FLOOR_DB = -100;

export interface ScanResult {
  peaks: ShortlistLoudness[];
  silence: ShortlistSilence[];
  scenes: number[];
}

export function silenceArgs(source: string): string[] {
  return ["-hide_banner", "-i", source, "-af", `silencedetect=noise=${SILENCE_NOISE_DB}dB:d=${SILENCE_MIN_SEC}`, "-f", "null", "-"];
}

export function sceneArgs(source: string): string[] {
  return ["-hide_banner", "-i", source, "-vf", `select='gt(scene,${SCENE_THRESHOLD})',showinfo`, "-f", "null", "-"];
}

/** Convert an RMS sample amplitude (0..32768) to dBFS, floored at `RMS_FLOOR_DB`. */
export function rmsToDb(rms: number): number {
  if (!(rms > 0)) return RMS_FLOOR_DB;
  const db = 20 * Math.log10(rms / 32768);
  return db < RMS_FLOOR_DB ? RMS_FLOOR_DB : db;
}

/**
 * Compute per-window RMS dB from mono PCM samples. The final window may be
 * shorter than `windowSec` (the recording tail); it still reports the RMS of
 * the samples it covers.
 */
export function computeRmsWindows(samples: Int16Array, sampleRate: number, windowSec: number = RMS_WINDOW_SEC): number[] {
  const windowSize = Math.max(1, Math.round(sampleRate * windowSec));
  const values: number[] = [];
  for (let offset = 0; offset < samples.length; offset += windowSize) {
    const end = Math.min(offset + windowSize, samples.length);
    let sumSq = 0;
    for (let index = offset; index < end; index += 1) {
      const sample = samples[index] ?? 0;
      sumSq += sample * sample;
    }
    values.push(rmsToDb(Math.sqrt(sumSq / (end - offset))));
  }
  return values;
}

export interface WavPcm {
  sampleRate: number;
  samples: Int16Array;
}

/**
 * Parse a RIFF/WAVE file's 16-bit PCM data, mixing channels down to mono.
 * Returns null for anything that is not a readable 16-bit PCM WAV.
 */
export function parseWavPcm(buffer: Buffer): WavPcm | null {
  if (buffer.length < 12 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") return null;
  let offset = 12;
  let fmt: { channels: number; sampleRate: number; bits: number; format: number } | null = null;
  let data: Buffer | null = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (body + size > buffer.length) break;
    if (id === "fmt ") {
      if (size >= 16) {
        fmt = {
          format: buffer.readUInt16LE(body),
          channels: buffer.readUInt16LE(body + 2),
          sampleRate: buffer.readUInt32LE(body + 4),
          bits: buffer.readUInt16LE(body + 14),
        };
      }
    } else if (id === "data") {
      data = buffer.subarray(body, body + size);
    }
    offset = body + size + (size % 2);
  }
  if (!fmt || !data || fmt.format !== 1 || fmt.bits !== 16 || fmt.channels < 1) return null;
  const bytesPerSample = 2;
  const frameBytes = fmt.channels * bytesPerSample;
  const frameCount = Math.floor(data.length / frameBytes);
  const samples = new Int16Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < fmt.channels; channel += 1) {
      sum += data.readInt16LE(frame * frameBytes + channel * bytesPerSample);
    }
    samples[frame] = Math.round(sum / fmt.channels);
  }
  return { sampleRate: fmt.sampleRate, samples };
}

/** Read a decoded WAV and produce 1-second RMS loudness windows, in recording time. */
export function rmsWindowsFromWav(file: string): ShortlistLoudness[] {
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(file);
  } catch {
    return [];
  }
  const pcm = parseWavPcm(buffer);
  if (!pcm) return [];
  return computeRmsWindows(pcm.samples, pcm.sampleRate).map((db, index) => ({
    start: index * RMS_WINDOW_SEC,
    end: (index + 1) * RMS_WINDOW_SEC,
    db,
  }));
}

/** Extract silence spans from `silencedetect` output. */
export function parseSilenceSpans(stderr: string): ShortlistSilence[] {
  const spans: ShortlistSilence[] = [];
  let open: number | null = null;
  for (const match of stderr.matchAll(/silence_(start|end):\s*(-?\d+(?:\.\d+)?)/g)) {
    const time = Number(match[2]);
    if (match[1] === "start") open = time;
    else if (match[1] === "end" && open !== null) {
      spans.push({ start: open, end: time });
      open = null;
    }
  }
  return spans;
}

/** Extract scene-change timestamps from `showinfo` output. */
export function parseSceneTimes(stderr: string): number[] {
  const times = new Set<number>();
  for (const match of stderr.matchAll(/pts_time:\s*(-?\d+(?:\.\d+)?)/g)) {
    const value = Number(match[1]);
    if (Number.isFinite(value)) times.add(value);
  }
  return [...times].sort((a, b) => a - b);
}

/**
 * Make sure the scan has the decoded 16 kHz mono WAV it reads loudness from.
 * A terminal run reclaims that WAV, so a later retry of the scan step decodes
 * it from the source recording again with the transcribe step's exact args.
 */
export async function ensureScanWav(media: MediaRunner, source: string, wavPath: string, signal?: AbortSignal): Promise<{ ok: true } | MediaFailure> {
  if (fs.existsSync(wavPath)) return { ok: true };
  const prep = await media.run("ffmpeg", transcriptionPrepArgs(source, wavPath), { signal });
  if (!prep.ok) return prep;
  if (prep.code !== 0) return { ok: false, code: "exit", message: "The recording could not be decoded for scanning." };
  return { ok: true };
}

/**
 * Run the signal scans. Loudness comes from `wavPath` (the transcribe step's
 * 16 kHz mono `audio.wav`); silence and scene spans come from ffmpeg. The WAV
 * is re-derived from the source when a terminal run's reclaim removed it.
 */
export async function scanSignals(media: MediaRunner, source: string, wavPath: string, signal?: AbortSignal): Promise<{ ok: true; result: ScanResult } | MediaFailure> {
  const wav = await ensureScanWav(media, source, wavPath, signal);
  if (!wav.ok) return wav;
  const silence = await media.run("ffmpeg", silenceArgs(source), { signal });
  if (!silence.ok) return silence;
  const scene = await media.run("ffmpeg", sceneArgs(source), { signal });
  if (!scene.ok) return scene;

  return {
    ok: true,
    result: {
      peaks: rmsWindowsFromWav(wavPath),
      silence: parseSilenceSpans(silence.stderr),
      scenes: parseSceneTimes(scene.stderr),
    },
  };
}
