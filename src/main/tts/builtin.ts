import fs from "node:fs";
import path from "node:path";
import { readSpeakerMap, ttsOverlayVolume, type BuiltinTtsSettings } from "../../shared/tts-builtin";
import { layoutFor } from "./card";
import type { TtsState } from "../../shared/tts";
import { BuiltinQueue, type SpokenLine } from "./builtin-queue";
import { loadTtsSettings, saveTtsSettings, ttsSettingsPath } from "./settings-file";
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
  private speakingId = "";

  constructor(
    private readonly dir: string,
    private readonly playback: TtsPlayback,
    private readonly now: () => number = () => Date.now(),
    private readonly log: { info(message: string, extra?: Record<string, unknown>): void; error(message: string, extra?: Record<string, unknown>): void } | null = null,
    private readonly synthesize: typeof synthesizeLine = synthesizeLine,
  ) {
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

  offer(input: { platform: string; user: string; text: string; exempt?: boolean; alert?: boolean }): { ok: true } | { ok: false; error: string } {
    const result = this.queue.offer(input, this.now());
    if (!result.ok) return { ok: false, error: result.reason };
    this.kick();
    return { ok: true };
  }

  skip(): void {
    this.speakingId = "";
    this.queue.skip();
    this.kick();
  }

  clear(): void {
    this.speakingId = "";
    this.queue.clear();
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
    this.speakingId = "";
    this.queue.finished(current.id, true);
    this.kick();
  }

  private kick(): void {
    const line = this.queue.speaking();
    if (!line || line.id === this.speakingId) return;
    this.speakingId = line.id;
    void this.speak(line);
  }

  private async speak(line: SpokenLine): Promise<void> {
    const result = await this.synthesize(line.text, this.settings);
    if (this.speakingId !== line.id) return;
    if ("error" in result) {
      this.log?.error("speech line failed", { engine: this.settings.engine, detail: result.error.slice(0, 200) });
      this.queue.finished(line.id, false);
      this.speakingId = "";
      this.kick();
      return;
    }
    this.log?.info("speech line", { engine: result.engine satisfies SpeechProducer });
    this.playback.holdWav(line.id, result.wav);
    const rev = Date.now();
    if (this.settings.cardFontPath) this.playback.broadcast({ type: "tts-font", url: true, rev });
    this.playback.broadcast({
      type: "tts-show",
      id: line.id,
      user: line.user,
      platform: line.platform,
      text: line.display,
      audio: this.playback.audioPath(line.id),
      volume: ttsOverlayVolume(this.settings),
      card: { ...layoutFor(this.settings), rev },
    });
    if (this.settings.outputDeviceId) this.playback.playLocal(this.settings.outputDeviceId, result.wav);
    const timer = setTimeout(() => this.done(line.id), this.settings.maxPlaySec * 1000);
    timer.unref?.();
    if (this.playback.overlayCount() === 0 && !this.settings.outputDeviceId) {
      this.queue.finished(line.id, true);
      this.speakingId = "";
      this.kick();
    }
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

export function fontFileAllowed(filePath: string): boolean {
  return [".ttf", ".otf", ".woff", ".woff2"].includes(path.extname(filePath).toLowerCase());
}
