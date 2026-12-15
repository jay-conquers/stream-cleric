/**
 * Sound timers play a random file from a pool while a channel is confirmed live.
 * The desk saves this in sound-timers.json. A missing file loads as an empty list.
 * Waits are milliseconds. The window edits them in minutes.
 */

import { chooseSoundFile, collectSoundFiles } from "./redeems";

/** Bytes for a timer clip. The alerts page plays these. This is not a browser source. */
export const SOUND_TIMER_MEDIA = "/overlay/timer-sound/";
export const ALERTS_SOCKET = "/ws/alerts";

/** 24 hours. Longer waits are rejected. */
export const MAX_SOUND_TIMER_MS = 24 * 60 * 60 * 1000;
export const MAX_SOUND_TIMERS = 24;
export const DEFAULT_SOUND_TIMER_VOLUME = 0.7;

export interface SoundTimer {
  id: string;
  name: string;
  enabled: boolean;
  /** Play order. Blank entries are kept out. Each play picks one file that is on disk. */
  filePaths: string[];
  /** Wait after a play, and the first wait after going live, before the random wait. */
  delayMs: number;
  minMs: number;
  maxMs: number;
}

export interface SoundTimersConfig {
  version: 1;
  /** 0–1, applied to timer sounds only. Redeem, speech, and the chat chime do not read this. */
  volume: number;
  timers: SoundTimer[];
}

export interface PlatformLiveSignal {
  enabled: boolean;
  /** False until that platform has answered. An unknown channel is not live. */
  known: boolean;
  live: boolean;
}

/**
 * Fields the desk already has. Twitch live is Helix stream info.
 * YouTube live is the page reader's state. Kick live is the signed-in channel identity.
 */
export interface DeskLiveInput {
  twitchEnabled: boolean;
  /** Null until Helix has returned stream info. */
  twitchStream: { live: boolean } | null;
  youtubeEnabled: boolean;
  /** `live` and `offline` are known. Any other state is not. */
  youtubeState: string;
  kickEnabled: boolean;
  kickLiveKnown: boolean;
  kickLive: boolean;
  rumbleEnabled?: boolean;
  rumbleLiveKnown?: boolean;
  rumbleLive?: boolean;
}

export interface SoundTimerFileStatus {
  path: string;
  exists: boolean;
}

export interface SoundTimerView {
  id: string;
  name: string;
  enabled: boolean;
  delayMs: number;
  minMs: number;
  maxMs: number;
  files: SoundTimerFileStatus[];
  /** True when at least one saved path is on disk. */
  playable: boolean;
  issue: string;
}

export interface SoundTimersSnapshot {
  volume: number;
  /** The alerts page the desk already serves. Live timer audio uses this source. */
  overlayUrl: string;
  overlayCount: number;
  /** True only when at least one enabled platform is confirmed live. */
  live: boolean;
  timers: SoundTimerView[];
  refused: boolean;
  message: string;
}

export function defaultSoundTimersConfig(): SoundTimersConfig {
  return { version: 1, volume: DEFAULT_SOUND_TIMER_VOLUME, timers: [] };
}

export function idleSoundTimersSnapshot(): SoundTimersSnapshot {
  return {
    volume: DEFAULT_SOUND_TIMER_VOLUME,
    overlayUrl: "",
    overlayCount: 0,
    live: false,
    timers: [],
    refused: false,
    message: "",
  };
}

export function deskLiveSignals(input: DeskLiveInput): PlatformLiveSignal[] {
  const youtubeKnown = input.youtubeState === "live" || input.youtubeState === "offline";
  return [
    { enabled: input.twitchEnabled, known: input.twitchStream !== null, live: input.twitchStream?.live === true },
    { enabled: input.youtubeEnabled, known: youtubeKnown, live: input.youtubeState === "live" },
    { enabled: input.kickEnabled, known: input.kickLiveKnown, live: input.kickLive === true },
    { enabled: input.rumbleEnabled === true, known: input.rumbleLiveKnown === true, live: input.rumbleLive === true },
  ];
}

/** Play only when some enabled platform is confirmed live. Unknown stays off. */
export function soundTimersShouldRun(signals: readonly PlatformLiveSignal[]): boolean {
  return signals.some((signal) => signal.enabled && signal.known && signal.live);
}

export function newSoundTimerId(now = Date.now(), roll = Math.random()): string {
  const time = Math.max(0, Math.floor(now)).toString(36);
  const unit = Number.isFinite(roll) ? Math.min(0.999999999, Math.max(0, roll)) : 0;
  const salt = Math.floor(unit * 36 ** 6).toString(36).padStart(4, "0");
  return `t${time}${salt}`.slice(0, 40);
}

export function formatMinutes(ms: number): string {
  if (!Number.isFinite(ms)) return "0";
  const rounded = Math.round((ms / 60_000) * 1000) / 1000;
  return String(rounded);
}

export function gapText(delayMs: number, minMs: number, maxMs: number): string {
  const low = formatMinutes(delayMs + minMs);
  const high = formatMinutes(delayMs + maxMs);
  if (low === high) return `Sounds are ${low} ${low === "1" ? "minute" : "minutes"} apart.`;
  return `Sounds are ${low} to ${high} minutes apart.`;
}

export function timerIssue(timer: Pick<SoundTimer, "delayMs" | "minMs" | "maxMs">): string {
  if (timer.delayMs < 0 || timer.minMs < 0 || timer.maxMs < 0) return "Waits cannot be negative.";
  if (timer.delayMs > MAX_SOUND_TIMER_MS || timer.minMs > MAX_SOUND_TIMER_MS || timer.maxMs > MAX_SOUND_TIMER_MS) {
    return "Use 24 hours or less.";
  }
  if (timer.minMs > timer.maxMs) return "Minimum random wait is longer than the maximum.";
  return "";
}

export function timerCanSchedule(timer: SoundTimer): boolean {
  return timer.enabled && timerIssue(timer) === "";
}

/** Minutes from the window. Null when the value is blank, negative, or longer than 24 hours. */
export function parseMinutes(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  const ms = Math.round(n * 60_000);
  if (ms > MAX_SOUND_TIMER_MS) return null;
  return ms;
}

export function clampSoundVolume(value: unknown, fallback = DEFAULT_SOUND_TIMER_VOLUME): number {
  const n = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

export function soundTimerPaths(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [];
  return collectSoundFiles("", list);
}

export function normalizeSoundTimers(raw: unknown): { ok: true; config: SoundTimersConfig } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "Sound timers could not be read." };
  const row = raw as Record<string, unknown>;
  if ("version" in row) {
    const version = row.version;
    if (typeof version !== "number" || !Number.isInteger(version) || version > 1) {
      return { ok: false, message: "These sound timers were saved by a newer Stream Cleric. They were left unchanged." };
    }
  }
  const timers = Array.isArray(row.timers) ? row.timers : [];
  const config: SoundTimersConfig = {
    version: 1,
    volume: clampSoundVolume(row.volume),
    timers: timers.map(normalizeTimer).filter((timer): timer is SoundTimer => timer !== null).slice(0, MAX_SOUND_TIMERS),
  };
  return { ok: true, config };
}

function normalizeTimer(value: unknown): SoundTimer | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return null;
  const delayMs = msField(row.delayMs);
  const minMs = msField(row.minMs);
  const maxMs = msField(row.maxMs);
  if (delayMs === null || minMs === null || maxMs === null) return null;
  const name = typeof row.name === "string" ? row.name.trim().slice(0, 80) : "";
  return {
    id,
    name: name || "Timer",
    enabled: row.enabled === true,
    filePaths: soundTimerPaths(row.filePaths),
    delayMs,
    minMs,
    maxMs,
  };
}

function msField(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const ms = Math.round(value);
  if (ms < 0 || ms > MAX_SOUND_TIMER_MS) return null;
  return ms;
}

export interface SoundTimerInput {
  id?: string;
  name?: string;
  enabled?: boolean;
  filePaths?: unknown;
  delayMinutes?: unknown;
  minMinutes?: unknown;
  maxMinutes?: unknown;
}

export function soundTimerFromInput(input: SoundTimerInput, id: string): { ok: true; timer: SoundTimer } | { ok: false; message: string } {
  const delayMs = parseMinutes(input.delayMinutes);
  const minMs = parseMinutes(input.minMinutes);
  const maxMs = parseMinutes(input.maxMinutes);
  if (delayMs === null || minMs === null || maxMs === null) {
    return { ok: false, message: "Use zero or a positive number of minutes, up to 24 hours. 0.5 is 30 seconds." };
  }
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 80) : "";
  const timer: SoundTimer = {
    id,
    name: name || "Timer",
    enabled: input.enabled === true,
    filePaths: soundTimerPaths(input.filePaths),
    delayMs,
    minMs,
    maxMs,
  };
  const issue = timerIssue(timer);
  if (issue) return { ok: false, message: issue };
  return { ok: true, timer };
}

/** One file that is on disk, or null when every path is missing or unreadable. */
export function pickTimerSound(
  filePaths: readonly string[],
  exists: (filePath: string) => boolean,
  random: () => number = Math.random,
): string | null {
  return chooseSoundFile(collectSoundFiles("", filePaths), exists, random);
}

export function randomWaitMs(timer: Pick<SoundTimer, "minMs" | "maxMs">, random: () => number): number {
  const roll = Number(random());
  const unit = Number.isFinite(roll) ? Math.min(1, Math.max(0, roll)) : 0;
  return timer.minMs + Math.round(unit * (timer.maxMs - timer.minMs));
}

type WaitPhase = "delay" | "random";

/**
 * Per-timer waits. Going live arms the delay and does not play.
 * A finished delay arms the random wait. A finished random wait is a play, then the delay again.
 */
export class SoundTimerClock {
  private live = false;
  private readonly waits = new Map<string, { phase: WaitPhase; dueAt: number }>();

  isLive(): boolean {
    return this.live;
  }

  phase(id: string): WaitPhase | "idle" {
    return this.waits.get(id)?.phase ?? "idle";
  }

  dueAt(id: string): number | null {
    return this.waits.get(id)?.dueAt ?? null;
  }

  goLive(timers: readonly SoundTimer[], now: number): void {
    this.live = true;
    this.waits.clear();
    for (const timer of timers) this.armDelay(timer, now);
  }

  goOffline(): void {
    this.live = false;
    this.waits.clear();
  }

  armDelay(timer: SoundTimer, now: number): void {
    if (!this.live || !timerCanSchedule(timer)) {
      this.waits.delete(timer.id);
      return;
    }
    this.waits.set(timer.id, { phase: "delay", dueAt: now + timer.delayMs });
  }

  drop(id: string): void {
    this.waits.delete(id);
  }

  /**
   * One step for each wait that is due.
   * Delay does not play. Random wait does, then the delay is armed from `now`.
   */
  advance(timers: readonly SoundTimer[], now: number, random: () => number): { id: string; play: boolean }[] {
    if (!this.live) return [];
    const byId = new Map(timers.map((timer) => [timer.id, timer]));
    const actions: { id: string; play: boolean }[] = [];
    for (const [id, wait] of this.waits) {
      if (wait.dueAt > now) continue;
      const timer = byId.get(id);
      if (!timer || !timerCanSchedule(timer)) {
        this.waits.delete(id);
        continue;
      }
      if (wait.phase === "delay") {
        this.waits.set(id, { phase: "random", dueAt: now + randomWaitMs(timer, random) });
        actions.push({ id, play: false });
      } else {
        this.waits.set(id, { phase: "delay", dueAt: now + timer.delayMs });
        actions.push({ id, play: true });
      }
    }
    return actions;
  }

  /** Milliseconds until the next wait ends. Null when nothing is armed. */
  nextIn(now: number): number | null {
    if (!this.live || this.waits.size === 0) return null;
    let soonest = Infinity;
    for (const wait of this.waits.values()) soonest = Math.min(soonest, wait.dueAt);
    return Math.max(0, soonest - now);
  }
}
