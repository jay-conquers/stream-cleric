/**
 * Turns a finished base-voice wav into a character-voice wav.
 *
 * Speech calls this after the base wav exists. A missing file, an unsafe file,
 * or a helper error comes back as a code. The caller keeps the original wav.
 * Inspect and convert share one deadline, so a cold line cannot spend the
 * budget twice. An inspection started earlier is reused, and the full
 * warm-up it triggers is paid outside every line's budget: a line whose voice
 * is still warming waits for that warm-up before its clock starts. One voice
 * at a time stays warm-resident; the engine and its shared models stay hot
 * until the helper's release timer stops it.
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
  /** Full warm sequences started here (inspection plus helper warm-up), per voice. */
  private readonly warmups = new Map<string, Promise<boolean>>();
  /** Temp wavs a conversion is using right now. Sweeps must not take them, however old they look. */
  private readonly activeWavs = new Set<string>();
  /** The one voice kept warm-resident. Empty when none is designated. */
  private resident = "";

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
   * same voice joins the sequence already running; the helper runs the
   * warm-up once per voice per session.
   */
  warmInspection(voiceId: string): Promise<void> {
    if (this.helper.bypassed()) return Promise.resolve();
    const id = normalizeCharacterVoiceId(voiceId);
    if (!id) return Promise.resolve();
    void sweepLeftoverRvcWavs(this.tmpDir(), 60_000, this.now(), this.activeWavs);
    this.voices.view();
    const located = this.voices.locate(id);
    if (!located || located.note) return Promise.resolve();
    return this.warmSequence(id, located).then(
      () => undefined,
      () => undefined,
    );
  }

  /**
   * The whole background warm for one voice: inspect it (shared with any line
   * already asking) and then pay the helper's warm-up. Registered before the
   * first await, so a line that arrives while the inspection or the warm-up
   * runs can wait for it instead of paying for it out of its own budget.
   * Never rejects; true means the voice is warm.
   */
  private warmSequence(id: string, located: LocatedVoice): Promise<boolean> {
    const running = this.warmups.get(id);
    if (running) return running;
    const job = this.runWarmSequence(id, located).finally(() => {
      if (this.warmups.get(id) === job) this.warmups.delete(id);
    });
    this.warmups.set(id, job);
    return job;
  }

  private async runWarmSequence(id: string, located: LocatedVoice): Promise<boolean> {
    try {
      const cached = this.voices.storedInspection(id);
      const inspected = cached
        ? { ok: true as const, ...cached }
        : await this.inspectShared(id, located, RVC_INSPECT_WARM_MS);
      if (!inspected.ok) return false;
      const warmed = await this.helper.warmup(located.pth, inspected.indexOk ? located.index : "");
      return warmed.ok;
    } catch {
      return false;
    }
  }

  /** True when this voice's files are in the folder and pass the structural check. */
  locates(voiceId: string): boolean {
    const id = normalizeCharacterVoiceId(voiceId);
    if (!id) return false;
    const located = this.locate(id);
    return located !== null;
  }

  /** The voice this service keeps warm-resident. Empty when none is designated. */
  residentVoice(): string {
    return this.resident;
  }

  /**
   * Warm this voice and keep it as the one resident voice. A different
   * previous resident is dropped from the engine once the new voice is warm;
   * HuBERT, the engine, and the conversion LRU are untouched. Failures leave
   * the previous designation alone. Callers swallow the rejection.
   */
  async warmResident(voiceId: string): Promise<void> {
    const id = normalizeCharacterVoiceId(voiceId);
    if (!id) return;
    const located = this.locate(id);
    if (!located) return;
    if (!(await this.warmSequence(id, located))) return;
    const previous = this.resident;
    this.resident = id;
    if (previous && previous !== id) await this.evictVoice(previous);
  }

  /**
   * Warm a voice that no line will use — the launch stand-in — and drop it
   * once it is warm. The engine and its shared models stay hot; no voice stays
   * resident. Failures are left to the caller to swallow.
   */
  async warmStandIn(voiceId: string): Promise<void> {
    const id = normalizeCharacterVoiceId(voiceId);
    if (!id) return;
    const located = this.locate(id);
    if (!located) return;
    if (await this.warmSequence(id, located)) await this.helper.evict(located.pth);
  }

  /**
   * Forget the resident designation. A voice that was resident is dropped so
   * the engine stays hot without one; it never blocks the release timer.
   */
  clearResident(): void {
    const previous = this.resident;
    this.resident = "";
    if (previous) void this.evictVoice(previous);
  }

  /** Wait for an in-flight helper warm-up for this voice, if there is one. */
  whenWarming(voiceId: string): Promise<void> {
    const id = normalizeCharacterVoiceId(voiceId);
    if (!id) return Promise.resolve();
    const located = this.voices.locate(id);
    if (!located) return Promise.resolve();
    return this.helper.whenWarming(located.pth);
  }

  private locate(id: string): LocatedVoice | null {
    this.voices.view();
    const located = this.voices.locate(id);
    if (!located || located.note) return null;
    return located;
  }

  private async evictVoice(voiceId: string): Promise<void> {
    const located = this.locate(voiceId);
    if (located) await this.helper.evict(located.pth);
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
    // A warm-up already in flight for this voice is not the line's cost:
    // wait for it to settle before the budget clock starts. This covers a
    // service warm sequence still inspecting, and the helper's warm-up. A
    // failed warm-up resolves here too, and the line still gets its budget.
    const pending = this.warmups.get(id);
    if (pending) await pending;
    await this.helper.whenWarming(located.pth);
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
