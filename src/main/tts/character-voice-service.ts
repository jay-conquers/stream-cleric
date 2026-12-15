/**
 * Turns a finished base-voice wav into a character-voice wav.
 *
 * Speech calls this after the base wav exists. A missing file, an unsafe file,
 * or a helper error comes back as a code. The caller keeps the original wav.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CHARACTER_CPU_SWITCH_NOTE, normalizeCharacterIndexRate, normalizeCharacterPitch, normalizeCharacterVoiceId } from "../../shared/character-voice";
import type { CharacterVoices } from "./character-voices";
import {
  lineBudgetMs,
  sweepLeftoverRvcWavs,
  wavDurationSec,
  type RvcCode,
  type RvcFailure,
  type RvcHelper,
  type RvcInspected,
} from "./rvc-helper";

export interface CharacterVoiceResult {
  wav: Buffer;
  sr: number;
  device: string;
  fellBack: boolean;
  indexOk: boolean;
}

export class CharacterVoiceService {
  private seq = 0;

  constructor(
    private readonly voices: CharacterVoices,
    private readonly helper: RvcHelper,
    private readonly now: () => number = () => Date.now(),
    private readonly tmpDir: () => string = () => os.tmpdir(),
  ) {}

  async convert(
    wav: Buffer,
    voiceId: string,
    pitch: number,
    indexRate?: number,
  ): Promise<CharacterVoiceResult | RvcFailure> {
    const id = normalizeCharacterVoiceId(voiceId);
    if (!id) return { ok: false, code: "model", message: "That character voice file is not in your voices folder." };
    await sweepLeftoverRvcWavs(this.tmpDir(), 60_000, this.now());
    this.voices.view();
    const located = this.voices.locate(id);
    if (!located) return { ok: false, code: "model", message: "That character voice file is not in your voices folder." };
    if (located.note) return { ok: false, code: "unsafe", message: "Unsafe or unsupported file." };
    const duration = wavDurationSec(wav);
    if (duration == null) return { ok: false, code: "audio", message: "That audio could not be converted." };
    const budget = lineBudgetMs(duration);
    // A stored inspection is reused while the voice files are unchanged, so
    // a line does not pay a full checkpoint load before every conversion.
    // The helper only looks again when a file's size or mtime moved.
    const cached = this.voices.storedInspection(id);
    let inspected: RvcInspected;
    if (cached) {
      inspected = { ok: true, ...cached };
    } else {
      const result = await this.helper.inspect(located.pth, located.index, budget);
      if (!result.ok) return result;
      inspected = result;
      this.voices.noteInspection(id, {
        sr: inspected.sr,
        version: inspected.version,
        f0: inspected.f0,
        indexOk: inspected.indexOk,
      });
    }
    const stamp = `${process.pid}-${this.now()}-${this.seq}`;
    this.seq += 1;
    const dir = this.tmpDir();
    const input = path.join(dir, `stream-cleric-rvc-in-${stamp}.wav`);
    const output = path.join(dir, `stream-cleric-rvc-out-${stamp}.wav`);
    await fs.promises.writeFile(input, wav);
    try {
      const converted = await this.helper.convert({
        model: located.pth,
        index: inspected.indexOk ? located.index : "",
        input,
        output,
        pitch: normalizeCharacterPitch(pitch),
        indexRate: indexRate == null ? 0.5 : normalizeCharacterIndexRate(indexRate),
        protect: 0.33,
        timeoutMs: budget,
      });
      if (!converted.ok) return converted;
      const out = await fs.promises.readFile(output).catch(() => Buffer.alloc(0));
      if (out.length < 44) return { ok: false, code: "audio", message: "That audio could not be converted." };
      return { wav: out, sr: converted.sr, device: converted.device, fellBack: converted.fellBack, indexOk: inspected.indexOk };
    } finally {
      await fs.promises.rm(input, { force: true });
      await fs.promises.rm(output, { force: true });
    }
  }
}

/** A converted wav, or the plain-voice reason. `fellBack` becomes the CPU note. */
export function toCharacterOutcome(result: CharacterVoiceResult | RvcFailure): { wav: Buffer; note?: string; code?: string } | { error: string; code: string } {
  if (!("wav" in result)) return { error: result.message, code: result.code };
  if (result.fellBack) return { wav: result.wav, note: CHARACTER_CPU_SWITCH_NOTE, code: "oom" };
  return { wav: result.wav };
}

export type { RvcCode };
