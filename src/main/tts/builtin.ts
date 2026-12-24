import fs from "node:fs";
import type { PresentationLock } from "../../shared/presentation-lock";
import { readSpeakerMap, resolvedCharacterLengthScale, ttsOverlayVolume, type BuiltinTtsSettings } from "../../shared/tts-builtin";
import { askUsesSpeechCard, resolveAskCharacterVoice } from "../../shared/ask-ai";
import { CHARACTER_ENGINE_FAILED, CHARACTER_STARTING_NOTE, normalizeCharacterIndexRate, normalizeCharacterPitch, normalizeCharacterVoiceId } from "../../shared/character-voice";
import { layoutFor } from "./card";
import type { TtsState } from "../../shared/tts";
import { BuiltinQueue, type RawSpeechOffer, type SpeechOffer, type SpokenLine } from "./builtin-queue";
import { loadTtsSettings, saveTtsSettings, ttsSettingsPath } from "./settings-file";
import { PiperPool } from "./piper-pool";
import { synthesizeLine, type SpeechProducer } from "./speak";

/** Hear it keeps this many results. A live line is never stored. */
const PREVIEW_CACHE_MAX = 8;

interface PreviewHit {
  key: string;
  wav: Buffer;
  engine: SpeechProducer;
  applied: boolean;
  note: string | null;
  code?: string;
  voiceId: string;
}

interface PreparedReady {
  ok: true;
  wav: Buffer;
  engine: SpeechProducer;
  applied: boolean;
  note: string | null;
  code?: string;
  /** Raw helper output behind a failure note. Shown only in a collapsed details block. */
  detail?: string;
  /** The conversion layer says this line cannot be spoken in its character voice. */
  cannotSpeak?: boolean;
  voiceId: string;
  settings: BuiltinTtsSettings;
}

type PreparedLine = PreparedReady | { ok: false; error: string; settings: BuiltinTtsSettings };

export interface CharacterVoiceRequest {
  voiceId: string;
  pitch: number;
  indexRate: number;
}

export type CharacterVoiceOutcome =
  | { wav: Buffer; note?: string; code?: string; cannotSpeak?: boolean }
  | { error: string; code: string; cannotSpeak?: boolean; detail?: string };

/** Injectable stand-in for the voice engine. Tests pass this. Speech does not spawn Python itself. */
export interface CharacterVoiceBridge {
  convert(wav: Buffer, request: CharacterVoiceRequest): Promise<CharacterVoiceOutcome>;
  /** Start the helper. A voice id also asks for that voice's inspection to be cached. */
  warm?(voiceId?: string): void;
  /** False while the helper process is still starting. */
  ready?(): boolean;
  /** The voice file's current on-disk identity, so the Hear it cache key changes when the file is replaced. */
  voiceIdentity?(voiceId: string): string;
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
  private characterDetail = "";
  private speechLockHeld = false;
  /** True after the current line's audio exists and before playback ends. Later offers can prepare the next line. */
  private readyToPrefetch = false;
  private readonly preparing = new Map<string, Promise<PreparedLine>>();
  private readonly previewCache: PreviewHit[] = [];
  /** Voice and engine device whose out-of-memory result was already logged. */
  private oomLoggedFor = "";
  private oomLoggedDevice = "";
  private readonly voices = new PiperPool();

  constructor(
    private readonly dir: string,
    private readonly playback: TtsPlayback,
    private readonly now: () => number = () => Date.now(),
    private readonly log: {
      info(message: string, extra?: Record<string, unknown>): void;
      error(message: string, extra?: Record<string, unknown>): void;
      warn?(message: string, extra?: Record<string, unknown>): void;
    } | null = null,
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

  /**
   * A speech save never writes the blocked-word list. The shared blocked-word
   * store owns it; this reads the copy it last wrote so a stale in-memory list
   * cannot be written back over a clear.
   */
  save(patch: Partial<BuiltinTtsSettings>): Promise<BuiltinTtsSettings> {
    const next = { ...this.settings };
    for (const [key, value] of Object.entries(patch) as [keyof BuiltinTtsSettings, BuiltinTtsSettings[keyof BuiltinTtsSettings]][]) {
      if (value === undefined || key === "blockedWords") continue;
      next[key] = value as never;
    }
    next.blockedWords = loadTtsSettings(ttsSettingsPath(this.dir)).blockedWords;
    return this.persist(next);
  }

  /** The shared blocked-word store's copy. The only writer of `blockedWords`. */
  saveBlockedWords(words: readonly string[]): Promise<BuiltinTtsSettings> {
    return this.persist({ ...this.settings, blockedWords: [...words] });
  }

  private persist(next: BuiltinTtsSettings): Promise<BuiltinTtsSettings> {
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

  /** Why the last character line was not converted. Empty after a converted line. */
  lastCharacterNote(): string {
    return this.characterNotice;
  }

  /** The helper output behind the note, when there is one. Empty otherwise. */
  lastCharacterDetail(): string {
    return this.characterDetail;
  }

  /** Show a one-line character-voice note in the panel. The next converted line clears it. */
  noteCharacter(message: string, detail = ""): void {
    this.characterNotice = message;
    this.characterDetail = detail;
  }

  offer(input: SpeechOffer): { ok: true } | { ok: false; error: string } {
    const result = this.queue.offer(input, this.now());
    if (!result.ok) return { ok: false, error: result.reason };
    this.warmFor(input.character);
    this.kick();
    return { ok: true };
  }

  /** Speak Ask clips on this queue. Volume, gain, voice, and card position apply to these clips only. */
  speakDirect(lines: RawSpeechOffer[]): string[] {
    this.warmQueued(lines);
    const ids = lines.filter((line) => line.text.trim()).map((line) => this.queue.offerRaw(line, this.now()));
    this.kick();
    return ids;
  }

  skip(): void {
    const current = this.queue.speaking();
    const notify = current?.ask?.onDone;
    const done = current?.onDone;
    if (current) {
      current.onDone = undefined;
      this.preparing.delete(current.id);
    }
    this.readyToPrefetch = false;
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
    this.preparing.clear();
    this.readyToPrefetch = false;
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
    this.preparing.delete(id);
  }

  /** Stop the warm Piper processes. Called when the chat stage stops. */
  close(): void {
    this.voices.close();
  }

  /**
   * Drop prepared lines the queue no longer holds (rejected, removed, or
   * expired). A prepared line carries a full wav buffer, so an entry whose
   * line will never be spoken must not sit in the map for the session.
   */
  private prunePreparing(): void {
    if (this.preparing.size === 0) return;
    const live = this.queue.liveIds();
    for (const id of this.preparing.keys()) {
      if (!live.has(id)) this.preparing.delete(id);
    }
  }

  approveNext(): void {
    this.queue.approveNext();
    this.kick();
  }

  done(id: string): void {
    const current = this.queue.speaking();
    // Only the line that is actually speaking may be released. An empty id is
    // not a wildcard: the internal skip/clear paths bypass done().
    if (!current || current.id !== id) return;
    this.release(current, true);
  }

  private kick(): void {
    this.prunePreparing();
    const line = this.queue.speaking();
    if (!line || line.id === this.speakingId) {
      if (this.readyToPrefetch) this.prefetchNext();
      return;
    }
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
        characterLengthScale: ask.characterLengthScale === undefined ? null : ask.characterLengthScale,
      },
      this.settings,
    );
  }

  private release(line: SpokenLine, ok: boolean, failure = ""): void {
    const notify = line.ask?.onDone;
    const done = line.onDone;
    this.readyToPrefetch = false;
    this.preparing.delete(line.id);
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

  /** Start the helper, and cache this voice's inspection, when the line is queued. */
  private warmFor(character?: SpokenLine["character"]): void {
    const id = normalizeCharacterVoiceId(character ? character.voiceId : this.settings.characterVoice);
    if (!id) return;
    this.bridge?.warm?.(id);
  }

  private dropStarting(): void {
    if (!this.speakingId && this.characterNotice === CHARACTER_STARTING_NOTE) this.characterNotice = "";
  }

  /**
   * Make the wav before taking the playback lock, and keep the result if this
   * line is only being prepared while another line plays.
   */
  private prepare(line: SpokenLine): Promise<PreparedLine> {
    const existing = this.preparing.get(line.id);
    if (existing) return existing;
    const job = this.build(line);
    this.preparing.set(line.id, job);
    return job;
  }

  private prefetchNext(): void {
    const next = this.queue.next();
    if (!next || next.id === this.speakingId) return;
    // An already-stale Ask line is dropped when it becomes current; do not spend the prepare slot on it.
    if (this.expired(next)) return;
    void this.prepare(next);
  }

  /** Only Ask lines carry a deadline. Every other line never expires this way. */
  private expired(line: SpokenLine): boolean {
    return line.ask?.expiresAt !== undefined && this.now() > line.ask.expiresAt;
  }

  /**
   * A stale Ask line is not spoken (04-M1). The answer's onExpired hands it back
   * to the Ask service, whose fallback posts it to chat as text; the normal
   * completion callbacks still fire so the Ask pump is freed for the next answer.
   */
  private expire(line: SpokenLine): void {
    const onExpired = line.ask?.onExpired;
    const notify = line.ask?.onDone;
    const done = line.onDone;
    this.preparing.delete(line.id);
    this.readyToPrefetch = false;
    this.speakingId = "";
    this.queue.expireCurrent();
    onExpired?.();
    notify?.();
    done?.();
    this.kick();
  }

  /**
   * Drop a line whose conversion cannot speak it, and tell the Ask desk so it
   * can post the answer as text. Other character-voice call sites keep the
   * plain voice: only a line carrying the callback comes through here.
   */
  private suppress(line: SpokenLine, prepared: PreparedReady): void {
    const onCannotSpeak = line.ask?.onCannotSpeak;
    const notify = line.ask?.onDone;
    const done = line.onDone;
    if (prepared.note !== null) this.noteCharacter(prepared.note, prepared.detail ?? "");
    this.preparing.delete(line.id);
    this.readyToPrefetch = false;
    this.speakingId = "";
    this.queue.expireCurrent();
    void Promise.resolve(onCannotSpeak?.()).finally(() => {
      notify?.();
      done?.();
      this.kick();
    });
  }

  private async build(line: SpokenLine): Promise<PreparedLine> {
    const base = this.clipSettings(line);
    const character = line.character
      ? { voiceId: line.character.voiceId, pitch: line.character.pitch }
      : this.resolvedCharacter(line.ask);
    const voiceId = normalizeCharacterVoiceId(character.voiceId);
    const pitch = normalizeCharacterPitch(character.pitch);
    // A character line takes its pace before conversion. A line without one
    // always keeps the base lengthScale.
    const personaLengthScale = line.character
      ? line.character.lengthScale ?? null
      : line.ask
        ? line.ask.characterLengthScale ?? null
        : null;
    const lengthScale = voiceId ? resolvedCharacterLengthScale(base, personaLengthScale) : base.lengthScale;
    const settings = lengthScale === base.lengthScale ? base : { ...base, lengthScale };
    const key = line.preview ? previewKey(line, settings, voiceId, pitch, voiceId ? (this.bridge?.voiceIdentity?.(voiceId) ?? "") : "") : "";
    if (key) {
      const hit = this.takePreview(key);
      if (hit) return { ok: true, ...hit, settings };
    }
    let result: Awaited<ReturnType<typeof this.synthesize>>;
    try {
      result = await this.synthesize(line.text, settings, this.voices);
    } catch {
      return { ok: false, error: "Speech could not play that line.", settings };
    }
    if ("error" in result) return { ok: false, error: result.error, settings };
    const spoken = await this.applyCharacter(line.id, result.wav, voiceId, pitch, settings.characterIndexRate);
    if (key && spoken.wav.length > 0 && (voiceId === "" || spoken.applied)) {
      this.rememberPreview({ key, wav: spoken.wav, engine: result.engine, applied: spoken.applied, note: spoken.note, code: spoken.code, voiceId });
    }
    return { ok: true, wav: spoken.wav, engine: result.engine, applied: spoken.applied, note: spoken.note, code: spoken.code, detail: spoken.detail, cannotSpeak: spoken.cannotSpeak, voiceId, settings };
  }

  /**
   * Convert after the base wav exists. Any error, throw, or timeout keeps that
   * wav. The panel note is applied when the line plays, so a prepared line
   * does not overwrite the one the listener is hearing.
   */
  private async applyCharacter(lineId: string, wav: Buffer, voiceId: string, pitch: number, indexRate: number): Promise<{ wav: Buffer; applied: boolean; note: string | null; code?: string; detail?: string; cannotSpeak?: boolean }> {
    if (!voiceId || !this.bridge) return { wav, applied: false, note: null };
    if (this.speakingId === lineId && this.bridge.ready && !this.bridge.ready()) this.characterNotice = CHARACTER_STARTING_NOTE;
    let outcome: CharacterVoiceOutcome;
    try {
      outcome = await this.bridge.convert(wav, { voiceId, pitch, indexRate: normalizeCharacterIndexRate(indexRate) });
    } catch {
      outcome = { error: CHARACTER_ENGINE_FAILED, code: "internal" };
    }
    if ("wav" in outcome && outcome.wav.length > 0) {
      return { wav: outcome.wav, applied: true, note: outcome.note ? panelNote(outcome.note) : "", code: outcome.code };
    }
    const failure = "error" in outcome ? outcome : { error: CHARACTER_ENGINE_FAILED, code: "internal" };
    return { wav, applied: false, note: panelNote(failure.error), code: failure.code, detail: failure.detail, cannotSpeak: failure.cannotSpeak === true };
  }

  private async speak(line: SpokenLine): Promise<void> {
    // Freshness is judged when the line is dequeued, not when it was handed over (04-M1).
    if (this.expired(line)) {
      this.expire(line);
      return;
    }
    const prepared = await this.prepare(line);
    if (this.speakingId !== line.id) {
      this.dropStarting();
      return;
    }
    // Synthesis or a character conversion can itself run past the deadline.
    if (this.expired(line)) {
      this.expire(line);
      return;
    }
    if (!prepared.ok) {
      this.speakError = prepared.error;
      this.log?.error("speech line failed", { engine: prepared.settings.engine, detail: prepared.error.slice(0, 200) });
      this.release(line, false, prepared.error);
      return;
    }
    // The Ask desk asked to be told when the conversion layer cannot speak
    // this answer. Suppress the plain-voice substitute and let it post text.
    if (prepared.cannotSpeak && line.ask?.onCannotSpeak) {
      this.suppress(line, prepared);
      return;
    }
    this.readyToPrefetch = true;
    this.prefetchNext();
    if (!line.withAlert && this.lock) {
      await this.lock.acquire("speech");
      if (this.speakingId !== line.id) {
        this.lock.release();
        this.dropStarting();
        return;
      }
      // The wait behind an alert can itself carry the line past its deadline.
      if (this.expired(line)) {
        this.lock.release();
        this.expire(line);
        return;
      }
      this.speechLockHeld = true;
    }
    if (this.speakingId !== line.id) {
      this.dropStarting();
      return;
    }
    this.present(line, prepared);
  }

  /** The playback lock is already held, or this line belongs to the alert that holds it. */
  private present(line: SpokenLine, prepared: PreparedReady): void {
    const settings = prepared.settings;
    this.speakError = "";
    if (prepared.note !== null) this.noteCharacter(prepared.note, prepared.detail ?? "");
    if (prepared.voiceId && prepared.note !== null && (prepared.note !== "" || !prepared.applied)) {
      const device = settings.characterDevice;
      const code = prepared.code ?? (prepared.applied ? "noted" : "internal");
      const alreadyLogged = code === "oom" && this.oomLoggedFor === prepared.voiceId && this.oomLoggedDevice === device;
      if (code === "oom") {
        this.oomLoggedFor = prepared.voiceId;
        this.oomLoggedDevice = device;
      }
      if (!alreadyLogged) {
        this.log?.info("speech character voice", {
          code,
          voiceId: prepared.voiceId,
          characterApplied: prepared.applied,
        });
      }
    }
    this.log?.info("speech line", { engine: prepared.engine satisfies SpeechProducer, characterApplied: prepared.applied });
    this.playback.holdWav(line.id, prepared.wav);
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
    if (settings.outputDeviceId) this.playback.playLocal(settings.outputDeviceId, prepared.wav);
    const timer = setTimeout(() => this.done(line.id), settings.maxPlaySec * 1000);
    timer.unref?.();
    if (this.playback.overlayCount() === 0 && !settings.outputDeviceId) {
      const detail = { id: line.id, user: line.user, platform: line.platform };
      if (this.log?.warn) this.log.warn("speech line had no overlay listener", detail);
      else this.log?.info("speech line had no overlay listener", detail);
      this.release(line, true);
    }
  }

  private takePreview(key: string): Omit<PreviewHit, "key"> | null {
    const index = this.previewCache.findIndex((item) => item.key === key);
    if (index < 0) return null;
    const [hit] = this.previewCache.splice(index, 1);
    if (!hit) return null;
    this.previewCache.push(hit);
    return { wav: hit.wav, engine: hit.engine, applied: hit.applied, note: hit.note, code: hit.code, voiceId: hit.voiceId };
  }

  private rememberPreview(hit: PreviewHit): void {
    const rest = this.previewCache.filter((item) => item.key !== hit.key);
    rest.push(hit);
    this.previewCache.length = 0;
    const kept = rest.slice(-PREVIEW_CACHE_MAX);
    this.previewCache.push(...kept);
  }
}

/** Hear it identity: the spoken text, the base voice, the character voice, the engine device, and that file's current identity. */
function previewKey(line: SpokenLine, settings: BuiltinTtsSettings, voiceId: string, pitch: number, fileIdentity: string): string {
  return JSON.stringify([
    line.text,
    settings.engine,
    settings.modelPath,
    settings.speakerName,
    settings.lengthScale,
    settings.noiseScale,
    settings.noiseW,
    settings.sentenceSilence,
    settings.gainDb,
    voiceId,
    pitch,
    normalizeCharacterIndexRate(settings.characterIndexRate),
    settings.characterDevice,
    fileIdentity,
  ]);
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
