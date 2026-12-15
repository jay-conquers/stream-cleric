import fs from "node:fs";
import type { PresentationLock } from "../../shared/presentation-lock";
import { readSpeakerMap, ttsOverlayVolume, type BuiltinTtsSettings } from "../../shared/tts-builtin";
import { askUsesSpeechCard, resolveAskCharacterVoice } from "../../shared/ask-ai";
import { CHARACTER_ENGINE_FAILED, CHARACTER_STARTING_NOTE, normalizeCharacterIndexRate, normalizeCharacterPitch, normalizeCharacterVoiceId } from "../../shared/character-voice";
import { layoutFor } from "./card";
import type { TtsState } from "../../shared/tts";
import { BuiltinQueue, type SpokenLine } from "./builtin-queue";
import { loadTtsSettings, saveTtsSettings, ttsSettingsPath } from "./settings-file";
import { PiperPool } from "./piper-pool";
import { synthesizeLine, type SpeechProducer } from "./speak";

export interface CharacterVoiceRequest {
  voiceId: string;
  pitch: number;
  indexRate: number;
}

export type CharacterVoiceOutcome =
  | { wav: Buffer; note?: string; code?: string }
  | { error: string; code: string };

/** Injectable stand-in for the voice engine. Tests pass this. Speech does not spawn Python itself. */
export interface CharacterVoiceBridge {
  convert(wav: Buffer, request: CharacterVoiceRequest): Promise<CharacterVoiceOutcome>;
  warm?(): void;
  /** False while the helper process is still starting. */
  ready?(): boolean;
}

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
  private characterNotice = "";
  private speechLockHeld = false;
  private readonly voices = new PiperPool();

  constructor(
    private readonly dir: string,
    private readonly playback: TtsPlayback,
    private readonly now: () => number = () => Date.now(),
    private readonly log: { info(message: string, extra?: Record<string, unknown>): void; error(message: string, extra?: Record<string, unknown>): void } | null = null,
    synthesize?: typeof synthesizeLine,
    private readonly lock: PresentationLock | null = null,
    private readonly bridge: CharacterVoiceBridge | null = null,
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

  /** Why the last character voice fell back to the plain voice. Empty after a converted line. */
  lastCharacterNote(): string {
    return this.characterNotice;
  }

  offer(input: { platform: string; user: string; text: string; exempt?: boolean; alert?: boolean; withAlert?: boolean; onDone?: () => void; character?: SpokenLine["character"] }): { ok: true } | { ok: false; error: string } {
    const result = this.queue.offer(input, this.now());
    if (!result.ok) return { ok: false, error: result.reason };
    this.warmFor(input.character);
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
    const character = this.resolvedCharacter(ask);
    return {
      ...this.settings,
      volume,
      gainDb: ask.gainDb == null ? this.settings.gainDb : ask.gainDb,
      speakerName: ask.voice.trim() ? ask.voice : this.settings.speakerName,
      modelPath: ask.modelPath?.trim() ? ask.modelPath : this.settings.modelPath,
      cardX: home ? this.settings.cardX : ask.cardX,
      cardY: home ? this.settings.cardY : ask.cardY,
      characterVoice: character.voiceId,
      characterPitch: character.pitch,
    };
  }

  /** Ask "" follows Speech. Ask "-" is the plain voice. A name is that voice. */
  private resolvedCharacter(ask?: SpokenLine["ask"]): { voiceId: string; pitch: number } {
    if (!ask) {
      return {
        voiceId: normalizeCharacterVoiceId(this.settings.characterVoice),
        pitch: normalizeCharacterPitch(this.settings.characterPitch),
      };
    }
    return resolveAskCharacterVoice(
      {
        characterVoice: ask.characterVoice ?? "",
        characterPitch: ask.characterPitch === undefined ? null : ask.characterPitch,
      },
      this.settings,
    );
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
    const asks = lines.filter((line) => line.ask);
    if (asks.length === 0) this.warmFor();
    else {
      for (const line of asks) this.warmFor(this.resolvedCharacter(line.ask));
    }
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

  /** Start the helper when this line will use a character voice. A preview passes its own choice. */
  private warmFor(character?: SpokenLine["character"]): void {
    const id = normalizeCharacterVoiceId(character ? character.voiceId : this.settings.characterVoice);
    if (!id) return;
    this.bridge?.warm?.();
  }

  private dropStarting(): void {
    if (!this.speakingId && this.characterNotice === CHARACTER_STARTING_NOTE) this.characterNotice = "";
  }

  /**
   * Convert after the base wav exists. Any error, throw, or timeout plays that
   * wav and leaves the reason on the panel. The log gets the code and the voice id.
   */
  private async applyCharacter(lineId: string, wav: Buffer, voiceId: string, pitch: number, indexRate: number): Promise<{ wav: Buffer; applied: boolean }> {
    if (!voiceId) {
      this.characterNotice = "";
      return { wav, applied: false };
    }
    if (!this.bridge) return { wav, applied: false };
    if (this.bridge.ready && !this.bridge.ready()) this.characterNotice = CHARACTER_STARTING_NOTE;
    let outcome: CharacterVoiceOutcome;
    try {
      outcome = await this.bridge.convert(wav, { voiceId, pitch, indexRate: normalizeCharacterIndexRate(indexRate) });
    } catch {
      outcome = { error: CHARACTER_ENGINE_FAILED, code: "internal" };
    }
    if (this.speakingId !== lineId) return { wav, applied: false };
    if ("wav" in outcome && outcome.wav.length > 0) {
      this.characterNotice = outcome.note ? panelNote(outcome.note) : "";
      if (outcome.note) this.log?.info("speech character voice", { code: outcome.code ?? "oom", voiceId, characterApplied: true });
      return { wav: outcome.wav, applied: true };
    }
    const failure = "error" in outcome ? outcome : { error: CHARACTER_ENGINE_FAILED, code: "internal" };
    this.characterNotice = panelNote(failure.error);
    this.log?.info("speech character voice", { code: failure.code, voiceId, characterApplied: false });
    return { wav, applied: false };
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
    const voiceId = normalizeCharacterVoiceId(line.character ? line.character.voiceId : settings.characterVoice);
    const pitch = normalizeCharacterPitch(line.character ? line.character.pitch : settings.characterPitch);
    const spoken = await this.applyCharacter(line.id, result.wav, voiceId, pitch, settings.characterIndexRate);
    if (this.speakingId !== line.id) {
      this.dropStarting();
      return;
    }
    this.log?.info("speech line", { engine: result.engine satisfies SpeechProducer, characterApplied: spoken.applied });
    this.playback.holdWav(line.id, spoken.wav);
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
    if (settings.outputDeviceId) this.playback.playLocal(settings.outputDeviceId, spoken.wav);
    const timer = setTimeout(() => this.done(line.id), settings.maxPlaySec * 1000);
    timer.unref?.();
    if (this.playback.overlayCount() === 0 && !settings.outputDeviceId) this.release(line, true);
  }
}

/** A panel note never carries a path from the user's drive. */
function panelNote(message: string): string {
  const text = message.trim();
  if (!text || text.length > 160 || /[\\/]/.test(text) || text.includes("\0")) return CHARACTER_ENGINE_FAILED;
  return text;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}
