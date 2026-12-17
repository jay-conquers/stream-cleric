/**
 * Turns a finished base-voice wav into a character-voice wav.
 *
 * Speech calls this after the base wav exists. A missing file, an unsafe file,
 * or a helper error comes back as a code. The caller keeps the original wav.
 * Inspect and convert share one deadline, so a cold line cannot spend the
 * budget twice. An inspection started earlier is reused, and the full
 * warm-up it triggers is paid outside every line's budget.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CHARACTER_CPU_SWITCH_NOTE, normalizeCharacterIndexRate, normalizeCharacterPitch, normalizeCharacterVoiceId } from "../../shared/character-voice";
import type { CharacterVoices } from "./character-voices";
import {
  lineBudgetMs,
  RVC_BREAKER_NOTE,
  RVC_INSPECT_WARM_MS,
  RVC_SLOW_NOTE,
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

interface LocatedVoice {
  pth: string;
  index: string;
}

export class CharacterVoiceService {
  private seq = 0;
  private readonly inflight = new Map<string, Promise<RvcInspected | RvcFailure>>();
  /** Temp wavs a conversion is using right now. Sweeps must not take them, however old they look. */
  private readonly activeWavs = new Set<string>();

  constructor(
    private readonly voices: CharacterVoices,
    private readonly helper: RvcHelper,
    private readonly now: () => number = () => Date.now(),
    private readonly tmpDir: () => string = () => os.tmpdir(),
  ) {
    void sweepLeftoverRvcWavs(this.tmpDir(), 60_000, this.now(), this.activeWavs);
  }

  /** The voice file's current identity, for cache keys that must not survive a file swap. */
  fileIdentity(voiceId: string): string {
    return this.voices.fileIdentity(voiceId);
  }

  /**
   * Load a voice's checkpoint before the line that will use it, then pay the
   * rest of the cold path (synthesizer, HuBERT, RMVPE, one throwaway
   * conversion) with no line budget. Ask calls this when a question is
   * accepted. Speech calls it when the line is queued. A second call for the
   * same voice waits on the first inspection; the helper runs the warm-up
   * once per voice per session.
   */
  warmInspection(voiceId: string): Promise<void> {
    if (this.helper.bypassed()) return Promise.resolve();
    const id = normalizeCharacterVoiceId(voiceId);
    if (!id) return Promise.resolve();
    void sweepLeftoverRvcWavs(this.tmpDir(), 60_000, this.now(), this.activeWavs);
    this.voices.view();
    const located = this.voices.locate(id);
    if (!located || located.note) return Promise.resolve();
    const cached = this.voices.storedInspection(id);
    if (cached) {
      this.startWarmup(located, cached.indexOk);
      return Promise.resolve();
    }
    return this.inspectShared(id, located, RVC_INSPECT_WARM_MS).then(
      (result) => {
        if (result.ok) this.startWarmup(located, result.indexOk);
      },
      () => undefined,
    );
  }

  /**
   * Fire-and-forget: the helper's serial queue runs a line's convert behind
   * this warm-up, so the line pays only its own conversion. A failed warm-up
   * is not a line and never counts toward the pause.
   */
  private startWarmup(located: LocatedVoice, indexOk: boolean): void {
    void this.helper.warmup(located.pth, indexOk ? located.index : "").then(
      () => undefined,
      () => undefined,
    );
  }

  async convert(
    wav: Buffer,
    voiceId: string,
    pitch: number,
    indexRate?: number,
  ): Promise<CharacterVoiceResult | RvcFailure> {
    const id = normalizeCharacterVoiceId(voiceId);
    if (!id) return { ok: false, code: "model", message: "That character voice file is not in your voices folder." };
    await sweepLeftoverRvcWavs(this.tmpDir(), 60_000, this.now(), this.activeWavs);
    this.voices.view();
    const located = this.voices.locate(id);
    if (!located) return { ok: false, code: "model", message: "That character voice file is not in your voices folder." };
    if (located.note) return { ok: false, code: "unsafe", message: "Unsafe or unsupported file." };
    if (this.helper.bypassed()) return { ok: false, code: "slow", message: RVC_BREAKER_NOTE };
    const duration = wavDurationSec(wav);
    if (duration == null) return { ok: false, code: "audio", message: "That audio could not be converted." };
    const deadline = this.now() + lineBudgetMs(duration);
    const inspected = await this.inspectionForLine(id, located, deadline);
    if (!inspected.ok) {
      // A line whose inspection burned the whole budget is a missed line,
      // the same as one whose conversion did: it must count toward the
      // two-miss pause, or a voice that always inspects slowly makes every
      // line wait the full budget forever. (The helper still counts
      // inspection misses separately; this is the line-level tally.) A voice
      // that has not finished warm-up this session is cold, and the helper
      // ignores the miss for it.
      if (inspected.code === "slow") this.helper.missedBudget(located.pth);
      return inspected;
    }
    const left = deadline - this.now();
    if (left < 1) {
      this.helper.missedBudget(located.pth);
      return { ok: false, code: "slow", message: RVC_SLOW_NOTE };
    }
    const stamp = `${process.pid}-${this.now()}-${this.seq}`;
    this.seq += 1;
    const dir = this.tmpDir();
    const input = path.join(dir, `stream-cleric-rvc-in-${stamp}.wav`);
    const output = path.join(dir, `stream-cleric-rvc-out-${stamp}.wav`);
    this.activeWavs.add(path.basename(input));
    this.activeWavs.add(path.basename(output));
    try {
      await fs.promises.writeFile(input, wav);
      const converted = await this.helper.convert({
        model: located.pth,
        index: inspected.indexOk ? located.index : "",
        input,
        output,
        pitch: normalizeCharacterPitch(pitch),
        indexRate: indexRate == null ? 0.5 : normalizeCharacterIndexRate(indexRate),
        protect: 0.33,
        timeoutMs: Math.floor(left),
      });
      if (!converted.ok) return converted;
      const out = await fs.promises.readFile(output).catch(() => Buffer.alloc(0));
      if (out.length < 44) return { ok: false, code: "audio", message: "That audio could not be converted." };
      return { wav: out, sr: converted.sr, device: converted.device, fellBack: converted.fellBack, indexOk: inspected.indexOk };
    } finally {
      await fs.promises.rm(input, { force: true });
      await fs.promises.rm(output, { force: true });
      this.activeWavs.delete(path.basename(input));
      this.activeWavs.delete(path.basename(output));
    }
  }

  /**
   * A stored inspection is free. One already running is waited on only until
   * the line's deadline, so a warm-up cannot hand the line a second full budget.
   */
  private async inspectionForLine(id: string, located: LocatedVoice, deadline: number): Promise<RvcInspected | RvcFailure> {
    const cached = this.voices.storedInspection(id);
    if (cached) return { ok: true, ...cached };
    const left = deadline - this.now();
    if (left < 1) return { ok: false, code: "slow", message: RVC_SLOW_NOTE };
    const existing = this.inflight.get(id);
    if (existing) return this.finishOrSlow(existing, left);
    return this.inspectShared(id, located, Math.floor(left));
  }

  private inspectShared(id: string, located: LocatedVoice, timeoutMs: number): Promise<RvcInspected | RvcFailure> {
    const cached = this.voices.storedInspection(id);
    if (cached) return Promise.resolve({ ok: true, ...cached });
    const existing = this.inflight.get(id);
    if (existing) return existing;
    const job = this.runInspect(id, located, Math.max(1, timeoutMs)).finally(() => {
      if (this.inflight.get(id) === job) this.inflight.delete(id);
    });
    this.inflight.set(id, job);
    return job;
  }

  private async runInspect(id: string, located: LocatedVoice, timeoutMs: number): Promise<RvcInspected | RvcFailure> {
    const result = await this.helper.inspect(located.pth, located.index, timeoutMs);
    if (!result.ok) return result;
    this.voices.noteInspection(id, {
      sr: result.sr,
      version: result.version,
      f0: result.f0,
      indexOk: result.indexOk,
    });
    return result;
  }

  private finishOrSlow(job: Promise<RvcInspected | RvcFailure>, ms: number): Promise<RvcInspected | RvcFailure> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, code: "slow", message: RVC_SLOW_NOTE }), Math.max(1, ms));
      timer.unref?.();
      job.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        () => {
          clearTimeout(timer);
          resolve({ ok: false, code: "slow", message: RVC_SLOW_NOTE });
        },
      );
    });
  }
}

/** A converted wav, or the plain-voice reason. `fellBack` becomes the CPU note. */
export function toCharacterOutcome(result: CharacterVoiceResult | RvcFailure): { wav: Buffer; note?: string; code?: string } | { error: string; code: string } {
  if (!("wav" in result)) return { error: result.message, code: result.code };
  if (result.fellBack) return { wav: result.wav, note: CHARACTER_CPU_SWITCH_NOTE, code: "oom" };
  return { wav: result.wav };
}

export type { RvcCode };
