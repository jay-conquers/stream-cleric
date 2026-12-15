import fs from "node:fs";
import type { PresentationLock } from "../../shared/presentation-lock";
import { readSpeakerMap, ttsOverlayVolume, type BuiltinTtsSettings } from "../../shared/tts-builtin";
import { askUsesSpeechCard } from "../../shared/ask-ai";
import { layoutFor } from "./card";
import type { TtsState } from "../../shared/tts";
import { BuiltinQueue, type SpokenLine } from "./builtin-queue";
import { loadTtsSettings, saveTtsSettings, ttsSettingsPath } from "./settings-file";
import { PiperPool } from "./piper-pool";
import { synthesizeLine, type SpeechProducer } from "./speak";

export interface TtsPlayback {
  broadcast(event: unknown): void;
  overlayCount(): number;
  holdWav(id: string, wav: Buffer): void;
  playLocal(deviceId: string, wav: Buffer): void;
  audioPath(id: string): string;
}

/** Speaks with Piper, then espeak, and shows the line on /overlay. */
export class BuiltinSpeech {
  readonly queue: BuiltinQueue;
  private settings: BuiltinTtsSettings;
  private readonly synthesize: typeof synthesizeLine;
  private speakingId = "";
  private speakError = "";
  private speechLockHeld = false;
  private readonly voices = new PiperPool();

  constructor(
    private readonly dir: string,
    private readonly playback: TtsPlayback,
    private readonly now: () => number = () => Date.now(),
    private readonly log: { info(message: string, extra?: Record<string, unknown>): void; error(message: string, extra?: Record<string, unknown>): void } | null = null,
    synthesize?: typeof synthesizeLine,
    private readonly lock: PresentationLock | null = null,
  ) {
    this.synthesize = synthesize ?? synthesizeLine;
    this.settings = loadTtsSettings(ttsSettingsPath(dir));
    this.queue = new BuiltinQueue(() => this.settings);
  }

  read(): BuiltinTtsSettings {
    return this.settings;
  }

  save(patch: Partial<BuiltinTtsSettings>): Promise<BuiltinTtsSettings> {
    const next = { ...this.settings };
    for (const [key, value] of Object.entries(patch) as [keyof BuiltinTtsSettings, BuiltinTtsSettings[keyof BuiltinTtsSettings]][]) {
      if (value === undefined) continue;
      next[key] = value as never;
    }
    const previous = this.settings;
    this.settings = next;
    return saveTtsSettings(ttsSettingsPath(this.dir), next).then(
      (saved) => {
        this.settings = saved;
        return saved;
      },
      (err: unknown) => {
        if (this.settings === next) this.settings = previous;
        return Promise.reject(err);
      },
    );
  }

  speakers(): string[] {
    if (!this.settings.modelPath) return [];
    return Object.keys(readSpeakerMap(readJson(`${this.settings.modelPath}.json`)));
  }

  state(): TtsState {
    return this.queue.state(this.playback.overlayCount());
  }

  /** The last line that could not be spoken. Empty after a line produces audio. */
  lastFailure(): string {
    return this.speakError;
  }

  offer(input: { platform: string; user: string; text: string; exempt?: boolean; alert?: boolean; withAlert?: boolean; onDone?: () => void }): { ok: true } | { ok: false; error: string } {
    const result = this.queue.offer(input, this.now());
    if (!result.ok) return { ok: false, error: result.reason };
    this.kick();
    return { ok: true };
  }

  /** Speak Ask clips on this queue. Volume, gain, voice, and card position apply to these clips only. */
  speakDirect(lines: Array<{ platform: string; user: string; text: string; display: string; ask?: SpokenLine["ask"] }>): string[] {
    this.warmQueued(lines);
    const ids = lines.filter((line) => line.text.trim()).map((line) => this.queue.offerRaw(line, this.now()));
    this.kick();
    return ids;
  }

  skip(): void {
    const current = this.queue.speaking();
    const notify = current?.ask?.onDone;
    const done = current?.onDone;
    if (current) current.onDone = undefined;
    this.speakingId = "";
    this.releaseSpeechLock();
    this.queue.skip();
    notify?.();
    done?.();
    this.kick();
  }

  clear(): void {
    const dones = this.queue.claimAskDones();
    const lineDones = this.queue.claimLineDones();
    this.speakingId = "";
    this.releaseSpeechLock();
    this.queue.clear();
    for (const done of dones) done();
    for (const done of lineDones) done();
  }

  pause(): void {
    this.queue.pause();
  }

  resume(): void {
    this.queue.resume();
    this.kick();
  }

  hold(on: boolean): void {
    this.queue.setHold(on);
  }

  approve(id: string): void {
    this.queue.approve(id);
    this.kick();
  }

  reject(id: string): void {
    this.queue.reject(id);
  }

  approveNext(): void {
    this.queue.approveNext();
    this.kick();
  }

  done(id: string): void {
    const current = this.queue.speaking();
    if (!current || (id && current.id !== id)) return;
    this.release(current, true);
  }

  private kick(): void {
    const line = this.queue.speaking();
    if (!line || line.id === this.speakingId) return;
    this.speakingId = line.id;
    void this.speak(line);
  }

  private clipSettings(line: SpokenLine): BuiltinTtsSettings {
    const ask = line.ask;
    if (!ask) return this.settings;
    const volume = ask.volume == null ? this.settings.volume : Math.round(Math.min(1, Math.max(0, ask.volume)) * 100);
    const home = askUsesSpeechCard(ask.cardX, ask.cardY);
    return {
      ...this.settings,
      volume,
      gainDb: ask.gainDb == null ? this.settings.gainDb : ask.gainDb,
      speakerName: ask.voice.trim() ? ask.voice : this.settings.speakerName,
      modelPath: ask.modelPath?.trim() ? ask.modelPath : this.settings.modelPath,
      cardX: home ? this.settings.cardX : ask.cardX,
      cardY: home ? this.settings.cardY : ask.cardY,
    };
  }

  private release(line: SpokenLine, ok: boolean, failure = ""): void {
    const notify = line.ask?.onDone;
    const done = line.onDone;
    this.speakingId = "";
    this.queue.finished(line.id, ok, failure);
    this.releaseSpeechLock();
    notify?.();
    done?.();
    this.kick();
  }

  /** Load every model in this batch before the first line finishes, up to the pool cap. */
  private warmQueued(lines: readonly { ask?: SpokenLine["ask"] }[]): void {
    const settings = this.settings;
    if (!settings.piperBin || settings.engine === "espeak" || settings.engine === "system") return;
    const models = new Set<string>();
    if (settings.modelPath) models.add(settings.modelPath);
    for (const line of lines) {
      const model = line.ask?.modelPath?.trim();
      if (model) models.add(model);
    }
    for (const modelPath of models) {
      this.voices.warm({
        bin: settings.piperBin,
        modelPath,
        lengthScale: settings.lengthScale,
        noiseScale: settings.noiseScale,
        noiseW: settings.noiseW,
        sentenceSilence: settings.sentenceSilence,
      });
    }
  }

  private releaseSpeechLock(): void {
    if (!this.speechLockHeld) return;
    this.speechLockHeld = false;
    this.lock?.release();
  }

  private async speak(line: SpokenLine): Promise<void> {
    if (!line.withAlert && this.lock) {
      await this.lock.acquire("speech");
      if (this.speakingId !== line.id) {
        this.lock.release();
        return;
      }
      this.speechLockHeld = true;
    }
    const settings = this.clipSettings(line);
    let result: Awaited<ReturnType<typeof this.synthesize>>;
    try {
      result = await this.synthesize(line.text, settings, this.voices);
    } catch {
      if (this.speakingId !== line.id) return;
      this.speakError = "Speech could not play that line.";
      this.release(line, false, this.speakError);
      return;
    }
    if (this.speakingId !== line.id) return;
    if ("error" in result) {
      this.speakError = result.error;
      this.log?.error("speech line failed", { engine: settings.engine, detail: result.error.slice(0, 200) });
      this.release(line, false, result.error);
      return;
    }
    this.speakError = "";
    this.log?.info("speech line", { engine: result.engine satisfies SpeechProducer });
    this.playback.holdWav(line.id, result.wav);
    const rev = Date.now();
    this.playback.broadcast({ type: "tts-font", id: settings.cardFontId, rev });
    const card = { ...layoutFor(settings), rev };
    this.playback.broadcast({
      type: "tts-show",
      id: line.id,
      user: line.user,
      platform: line.platform,
      text: line.display,
      audio: this.playback.audioPath(line.id),
      volume: ttsOverlayVolume(settings),
      withAlert: line.withAlert === true,
      card: line.withAlert ? { ...card, show: false } : card,
    });
    if (settings.outputDeviceId) this.playback.playLocal(settings.outputDeviceId, result.wav);
    const timer = setTimeout(() => this.done(line.id), settings.maxPlaySec * 1000);
    timer.unref?.();
    if (this.playback.overlayCount() === 0 && !settings.outputDeviceId) this.release(line, true);
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}
