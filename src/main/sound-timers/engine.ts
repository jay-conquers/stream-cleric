import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { isSafeSoundPath } from "../../shared/chat-alert";
import { scrubPublicText } from "../../shared/event-frame";
import { defaultConfigGuard, type ConfigGuard } from "../../shared/config-guard";
import {
  ALERTS_SOCKET,
  clampSoundVolume,
  defaultSoundTimersConfig,
  idleSoundTimersSnapshot,
  MAX_SOUND_TIMERS,
  newSoundTimerId,
  pickTimerSound,
  soundTimerFromInput,
  SoundTimerClock,
  SOUND_TIMER_MEDIA,
  timerCanSchedule,
  timerIssue,
  type SoundTimer,
  type SoundTimerInput,
  type SoundTimersConfig,
  type SoundTimersSnapshot,
  type SoundTimerView,
} from "../../shared/sound-timers";
import type { WithoutSeq, AppEvent } from "../../shared/types";
import { localAlertMedia, type AlertMedia } from "../alert-media";
import { readChatSoundFile } from "../chat-sound-file";
import type { Logger } from "../logger";
import type { OverlayServer } from "../server";
import { readSoundTimers, writeSoundTimers } from "./store";

const MEDIA_ID = /^[a-f0-9]{32}$/;
const HOLD_MS = 180_000;
const MAX_HELD = 8;

interface HeldAudio {
  bytes: Buffer;
  mime: string;
  expiresAt: number;
}

interface LoadedSound {
  mime: string;
  bytes: Buffer;
}

export interface SoundTimerEngineDeps {
  dir: string;
  server: OverlayServer;
  log: Logger;
  emit: (event: WithoutSeq<AppEvent>) => void;
  media?: AlertMedia;
  guard?: ConfigGuard;
  random?: () => number;
  readFile?: (filePath: string) => Promise<LoadedSound>;
  /** The name on the now-playing line. Empty means nothing is playing. Never a path. */
  onCue?: (cue: { timerId: string; name: string }) => void;
}

/**
 * Schedules sound timers. A live play goes to the alerts overlay at this section's volume.
 * Test plays in the app at that same volume and does not also play on the overlay.
 * Going offline, switching a timer off, deleting it, or stopping the engine stops that clip.
 */
export class SoundTimerEngine {
  private readonly clock = new SoundTimerClock();
  private readonly held = new Map<string, HeldAudio>();
  private config: SoundTimersConfig = defaultSoundTimersConfig();
  private refused = false;
  private message = "";
  private epoch = 0;
  private pending: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  /** Timer whose Test clip was last started in the desk. Empty when none is in flight. */
  private appTimerId = "";
  /** Name currently announced to now-playing. Never a file path. */
  private overlayCue: { timerId: string; name: string } | null = null;

  constructor(private readonly deps: SoundTimerEngineDeps) {
    const disk = readSoundTimers(deps.dir, deps.guard ?? defaultConfigGuard);
    this.config = disk.config;
    this.refused = disk.refused;
    this.message = disk.message;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.deps.server.registerPrefix("GET", SOUND_TIMER_MEDIA, (_req, res, url) => {
      this.writeMedia(res, url.pathname);
    });
  }

  stop(): void {
    this.started = false;
    this.epoch += 1;
    this.clearPending();
    this.clock.goOffline();
    this.stopPlayback();
  }

  /** Confirmed live. A repeat of the same value leaves the current waits alone. */
  setLive(live: boolean): void {
    if (live === this.clock.isLive()) return;
    this.epoch += 1;
    this.clearPending();
    if (!live) {
      this.clock.goOffline();
      this.stopPlayback();
      this.publish();
      return;
    }
    this.clock.goLive(this.config.timers, Date.now());
    this.arm();
    this.publish();
  }

  snapshot(): SoundTimersSnapshot {
    const base = idleSoundTimersSnapshot();
    const port = this.deps.server.port;
    return {
      ...base,
      volume: this.config.volume,
      overlayUrl: port > 0 ? `http://${this.deps.server.host}:${port}/overlay/alerts` : "",
      overlayCount: this.deps.server.clientCount(ALERTS_SOCKET),
      live: this.clock.isLive(),
      timers: this.config.timers.map((timer) => this.view(timer)),
      refused: this.refused,
      message: this.message,
    };
  }

  publish(): void {
    this.deps.emit({ type: "sound-timers", soundTimers: this.snapshot() });
  }

  saveTimer(input: SoundTimerInput): Promise<SoundTimersSnapshot> {
    this.assertWritable();
    const id = typeof input.id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(input.id.trim())
      ? input.id.trim()
      : newSoundTimerId();
    const parsed = soundTimerFromInput(input, id);
    if (!parsed.ok) throw new Error(parsed.message);
    const next = this.config.timers.slice();
    const index = next.findIndex((timer) => timer.id === parsed.timer.id);
    const previous = index >= 0 ? next[index] : undefined;
    if (index >= 0) next[index] = parsed.timer;
    else next.push(parsed.timer);
    if (next.length > MAX_SOUND_TIMERS) throw new Error("That is too many sound timers.");
    return this.persist({ ...this.config, timers: next }).then(() => {
      this.reschedule(parsed.timer, previous);
      this.publish();
      return this.snapshot();
    });
  }

  deleteTimer(id: string): Promise<SoundTimersSnapshot> {
    this.assertWritable();
    if (!this.config.timers.some((timer) => timer.id === id)) throw new Error("That timer is gone.");
    return this.persist({ ...this.config, timers: this.config.timers.filter((timer) => timer.id !== id) }).then(() => {
      this.clock.drop(id);
      this.stopPlayback(id);
      this.arm();
      this.publish();
      return this.snapshot();
    });
  }

  saveAudio(patch: { volume?: unknown }): Promise<SoundTimersSnapshot> {
    this.assertWritable();
    const volume = patch.volume === undefined ? this.config.volume : clampSoundVolume(patch.volume, this.config.volume);
    return this.persist({ ...this.config, volume }).then(() => {
      this.publish();
      return this.snapshot();
    });
  }

  /** The timer name on the layout page, if a live clip is in flight. */
  layoutCue(): { timerId: string; name: string } | null {
    return this.overlayCue ? { timerId: this.overlayCue.timerId, name: this.overlayCue.name } : null;
  }

  /** Plays one file in the app at the timer volume. Does not send it to the overlay. */
  async test(id: string): Promise<void> {
    const timer = this.config.timers.find((item) => item.id === id);
    if (!timer) throw new Error("That timer is gone.");
    const loaded = await this.loadChosen(timer.filePaths);
    if (!loaded) throw new Error("None of these files are on disk.");
    this.playInApp(loaded, timer.id);
  }

  private assertWritable(): void {
    if (this.refused) throw new Error(this.message || "Sound timers could not be saved.");
  }

  private persist(config: SoundTimersConfig): Promise<void> {
    const previous = this.config;
    this.config = config;
    return writeSoundTimers(this.deps.dir, config, this.deps.guard ?? defaultConfigGuard).then(
      (saved) => {
        this.config = saved.config;
        this.refused = saved.refused;
        this.message = saved.message;
      },
      (err: unknown) => {
        if (this.config === config) this.config = previous;
        return Promise.reject(err);
      },
    );
  }

  private reschedule(timer: SoundTimer, previous: SoundTimer | undefined): void {
    if (!timerCanSchedule(timer)) this.stopPlayback(timer.id);
    if (!this.clock.isLive()) return;
    const timingChanged = !previous
      || previous.delayMs !== timer.delayMs
      || previous.minMs !== timer.minMs
      || previous.maxMs !== timer.maxMs
      || previous.enabled !== timer.enabled;
    if (!timerCanSchedule(timer)) {
      this.clock.drop(timer.id);
    } else if (timingChanged || !previous) {
      this.clock.armDelay(timer, Date.now());
    }
    this.arm();
  }

  private arm(): void {
    this.clearPending();
    if (!this.clock.isLive()) return;
    const wait = this.clock.nextIn(Date.now());
    if (wait === null) return;
    this.pending = setTimeout(() => {
      this.pending = null;
      this.tick();
    }, wait);
    this.pending.unref?.();
  }

  private tick(): void {
    const epoch = this.epoch;
    const actions = this.clock.advance(this.config.timers, Date.now(), () => this.roll());
    for (const action of actions) {
      if (!action.play) continue;
      void this.playScheduled(action.id, epoch);
    }
    this.arm();
  }

  private async playScheduled(id: string, epoch: number): Promise<void> {
    if (!this.still(epoch)) return;
    const timer = this.config.timers.find((item) => item.id === id);
    if (!timer || !timerCanSchedule(timer)) return;
    const loaded = await this.loadChosen(timer.filePaths);
    if (!this.still(epoch)) return;
    const current = this.config.timers.find((item) => item.id === id);
    if (!current || !timerCanSchedule(current)) return;
    if (!loaded) {
      this.deps.log.info("sound timer skipped", { name: current.name, reason: "missing" });
      // A zero delay would otherwise schedule the next attempt immediately.
      if (this.clock.isLive() && this.clock.nextIn(Date.now()) === 0) {
        this.clock.armDelay({ ...current, delayMs: 1_000 }, Date.now());
        this.arm();
      }
      return;
    }
    this.playOnOverlay(loaded, current.id);
    this.deps.log.info("sound timer played", { name: current.name });
  }

  private still(epoch: number): boolean {
    return epoch === this.epoch && this.clock.isLive();
  }

  private async loadChosen(filePaths: readonly string[]): Promise<LoadedSound | null> {
    const remaining = [...filePaths];
    while (remaining.length > 0) {
      const chosen = pickTimerSound(remaining, (filePath) => this.exists(filePath), () => this.roll());
      if (!chosen) return null;
      try {
        return await this.read(chosen);
      } catch {
        const index = remaining.indexOf(chosen);
        if (index >= 0) remaining.splice(index, 1);
      }
    }
    return null;
  }

  private async read(filePath: string): Promise<LoadedSound> {
    if (this.deps.readFile) return this.deps.readFile(filePath);
    return await readChatSoundFile(filePath, this.media());
  }

  private exists(filePath: string): boolean {
    if (!isSafeSoundPath(filePath)) return false;
    try {
      const stat = this.media().stat(filePath);
      return Boolean(stat?.isFile && stat.size > 0);
    } catch {
      return false;
    }
  }

  private playOnOverlay(sound: LoadedSound, timerId: string): void {
    const id = this.hold(sound.bytes, sound.mime);
    const volume = clampSoundVolume(this.config.volume);
    this.deps.server.broadcast({ type: "sound-timer-play", id, volume, timerId }, ALERTS_SOCKET);
    const timer = this.config.timers.find((item) => item.id === timerId);
    const name = scrubPublicText(timer?.name ?? "", 80);
    this.overlayCue = name ? { timerId, name } : null;
    this.deps.server.sendLayout({ type: "now-playing", timerId, name }, "all");
    this.deps.onCue?.({ timerId, name });
  }

  private playInApp(sound: LoadedSound, timerId: string): void {
    this.appTimerId = timerId;
    this.deps.emit({
      type: "sound-timer-play",
      volume: clampSoundVolume(this.config.volume),
      mime: sound.mime,
      audioBase64: sound.bytes.toString("base64"),
    });
  }

  /**
   * Stops Sound Timer audio in the desk and on the alerts overlay.
   * A timer id stops that timer. No id stops every in-flight timer clip.
   */
  private stopPlayback(timerId?: string): void {
    this.deps.server.broadcast(
      timerId ? { type: "sound-timer-stop", timerId } : { type: "sound-timer-stop" },
      ALERTS_SOCKET,
    );
    if (!timerId || !this.overlayCue || this.overlayCue.timerId === timerId) {
      this.overlayCue = null;
      this.deps.server.sendLayout({ type: "now-playing", timerId: timerId ?? "", name: "" }, "all");
      this.deps.onCue?.({ timerId: timerId ?? "", name: "" });
    }
    if (timerId && this.appTimerId !== timerId) return;
    this.appTimerId = "";
    this.deps.emit({ type: "sound-timer-stop" });
  }

  private hold(bytes: Buffer, mime: string): string {
    const now = Date.now();
    for (const [id, row] of this.held) {
      if (row.expiresAt <= now) this.held.delete(id);
    }
    while (this.held.size >= MAX_HELD) {
      const oldest = this.held.keys().next().value;
      if (!oldest) break;
      this.held.delete(oldest);
    }
    const id = randomBytes(16).toString("hex");
    this.held.set(id, { bytes, mime, expiresAt: now + HOLD_MS });
    return id;
  }

  private writeMedia(res: ServerResponse, pathname: string): void {
    const id = mediaId(pathname);
    const row = id ? this.held.get(id) : undefined;
    if (!id || !row || row.expiresAt <= Date.now()) {
      if (id) this.held.delete(id);
      res.writeHead(404, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": row.mime,
      "Content-Length": row.bytes.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(row.bytes);
  }

  private view(timer: SoundTimer): SoundTimerView {
    const files = timer.filePaths.map((filePath) => ({ path: filePath, exists: this.exists(filePath) }));
    return {
      id: timer.id,
      name: timer.name,
      enabled: timer.enabled,
      delayMs: timer.delayMs,
      minMs: timer.minMs,
      maxMs: timer.maxMs,
      files,
      playable: files.some((file) => file.exists),
      issue: timerIssue(timer),
    };
  }

  private roll(): number {
    const value = this.deps.random ? this.deps.random() : Math.random();
    return Number.isFinite(value) ? value : 0;
  }

  private media(): AlertMedia {
    return this.deps.media ?? localAlertMedia();
  }

  private clearPending(): void {
    if (!this.pending) return;
    clearTimeout(this.pending);
    this.pending = null;
  }
}

function mediaId(pathname: string): string | null {
  let raw = pathname.startsWith(SOUND_TIMER_MEDIA) ? pathname.slice(SOUND_TIMER_MEDIA.length) : "";
  try {
    raw = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (raw.includes("/") || raw.includes("\\") || raw.includes("..")) return null;
  return MEDIA_ID.test(raw) ? raw : null;
}
