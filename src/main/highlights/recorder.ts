/**
 * The live session-signals recorder (#429). While OBS is recording it counts
 * chat messages in five-second buckets and remembers platform events, then
 * writes the HL1 signals file next to the finished recording.
 *
 * Signals are an enhancement: every write is best-effort, and a failure is
 * logged and swallowed so it can never break recording, chat, or alerts.
 */

import fs from "node:fs";
import path from "node:path";
import { enqueueDurableWrite } from "../../shared/durable-write";
import {
  parseHighlightSignals,
  SIGNALS_BUCKET_MS,
  SIGNALS_VERSION,
  type HighlightSignalEvent,
  type HighlightSignals,
  type SignalKind,
} from "../../shared/highlights-signals";
import type { StreamEvent } from "../../shared/stream-event";
import { signalsPathFor } from "./runner";

/** How often the in-progress session is flushed while recording. */
export const LIVE_SIGNALS_FLUSH_MS = 15_000;
/** Name of the in-progress file under `<config>/highlights/`. */
export const LIVE_SIGNALS_FILE = "live-signals.json";

const SIGNAL_KINDS: ReadonlySet<SignalKind> = new Set<SignalKind>(["follow", "raid", "cheer", "sub", "host", "marker"]);

export interface SessionSignalsLog {
  info: (message: string, extra?: Record<string, unknown>) => void;
  error: (message: string, extra?: Record<string, unknown>) => void;
}

export interface SessionSignalsRecorderOptions {
  /** The app config directory. The live file lives under `highlights/` inside it. */
  configDir: string;
  now?: () => number;
  log?: SessionSignalsLog;
  /** Test seam, matching the runner's scheduler. Returns a cancel function. */
  schedule?: (ms: number, fn: () => void) => () => void;
}

/** A mapped platform event, or null when the event does not carry a signal. */
export interface StreamSignal {
  kind: SignalKind;
  magnitude?: number;
}

/** A leftover live-signals file found at construction, ready to hand over once. */
export interface RecoveredSignals {
  signals: HighlightSignals;
  /** The file's last-modified time: the best-known end of the crashed session. */
  endedAtMs: number;
}

/**
 * Map a StreamEvent onto the signals format. Only the kinds HL1 reads are
 * mapped; test alerts are ignored. Magnitudes come from the fields that
 * actually carry them: raid viewer count (`count`) and cheer bits
 * (`amount.minor` when the currency is BITS).
 */
export function signalFromStreamEvent(event: StreamEvent): StreamSignal | null {
  if (event.test) return null;
  const kind: string = event.kind;
  if (kind === "follow") return { kind: "follow" };
  if (kind === "raid") return withMagnitude("raid", raidMagnitude(event));
  if (kind === "cheer") return withMagnitude("cheer", cheerMagnitude(event));
  if (kind === "sub" || kind === "resub" || kind === "gift") return { kind: "sub" };
  if (kind === "host") return { kind: "host" };
  return null;
}

function withMagnitude(kind: SignalKind, magnitude: number | undefined): StreamSignal {
  return magnitude === undefined ? { kind } : { kind, magnitude };
}

/** A missing viewer count reads as 1, so only a value above 1 is real data. */
function raidMagnitude(event: StreamEvent): number | undefined {
  const count = event.count;
  return Number.isFinite(count) && count > 1 ? count : undefined;
}

function cheerMagnitude(event: StreamEvent): number | undefined {
  const amount = event.amount;
  if (!amount || amount.currency !== "BITS") return undefined;
  return Number.isFinite(amount.minor) && amount.minor > 0 ? amount.minor : undefined;
}

export class SessionSignalsRecorder {
  private readonly livePath: string;
  private readonly clock: () => number;
  private readonly log: SessionSignalsLog;
  private readonly schedule: (ms: number, fn: () => void) => () => void;
  private recording = false;
  private startedAtMs = 0;
  private streamStartedAtMs: number | null = null;
  private buckets: number[] = [];
  private events: HighlightSignalEvent[] = [];
  private timer: (() => void) | null = null;
  /** The last live flush, so finalize can wait before it removes or rewrites it. */
  private liveWrite: Promise<void> = Promise.resolve();
  /** A leftover live-signals file from a previous crashed session, memoized at construction. */
  private recovered: RecoveredSignals | null = null;

  constructor(options: SessionSignalsRecorderOptions) {
    this.livePath = path.join(options.configDir, "highlights", LIVE_SIGNALS_FILE);
    this.clock = options.now ?? (() => Date.now());
    this.log = options.log ?? { info: () => undefined, error: () => undefined };
    this.schedule = options.schedule ?? defaultSchedule;
    this.noteLeftoverLiveFile();
  }

  /** The recorder's injected clock, so wiring records receipt time consistently. */
  now(): number {
    return this.clock();
  }

  /** True while a session is open. Starting again resets the session. */
  isRecording(): boolean {
    return this.recording;
  }

  /**
   * The open session's start on the recorder's clock. null when no session is
   * open. Read-only: it is how a caller (the MCP marker) names the session a
   * note landed in without keeping a second copy of the start time.
   */
  startedAt(): number | null {
    return this.recording ? this.startedAtMs : null;
  }

  startSession(atMs: number): void {
    if (this.recording) this.log.info("a new recording started; the live signals session was reset");
    this.cancelFlush();
    this.recording = true;
    this.startedAtMs = atMs;
    this.streamStartedAtMs = null;
    this.buckets = [];
    this.events = [];
    this.liveWrite = Promise.resolve();
    this.armFlush();
  }

  /**
   * The OBS stream-live edge, recorded once per session (#934). A recording
   * that begins on a Starting Soon screen can open the session before the
   * stream starts; this is the one persisted fact that says where real stream
   * content begins on the recording's clock.
   */
  noteStreamLive(atMs: number): void {
    if (!this.recording) return;
    if (!Number.isFinite(atMs)) return;
    if (this.streamStartedAtMs !== null) return;
    this.streamStartedAtMs = atMs;
    this.flushLive();
  }

  noteChatMessage(atMs: number): void {
    if (!this.recording) return;
    if (!Number.isFinite(atMs)) return;
    const elapsed = atMs - this.startedAtMs;
    if (elapsed < 0) return;
    const index = Math.floor(elapsed / SIGNALS_BUCKET_MS);
    while (this.buckets.length <= index) this.buckets.push(0);
    this.buckets[index] += 1;
  }

  noteEvent(atMs: number, kind: SignalKind, magnitude?: number): void {
    if (!this.recording) return;
    if (!Number.isFinite(atMs) || !SIGNAL_KINDS.has(kind)) return;
    const valid = typeof magnitude === "number" && Number.isFinite(magnitude) ? magnitude : undefined;
    this.events.push(valid === undefined ? { atMs, kind } : { atMs, kind, magnitude: valid });
    this.flushLive();
  }

  /**
   * Finalize the session. With an output path the file lands at
   * `${outputPath}.signals.json` and the live file is removed; without one the
   * live file is completed in place. Never rejects.
   */
  async stopSession(outputPath: string | null): Promise<void> {
    if (!this.recording) return;
    this.cancelFlush();
    this.recording = false;
    const pending = this.liveWrite.catch(() => undefined);
    const final = this.snapshot();
    if (outputPath) {
      const target = signalsPathFor(outputPath);
      try {
        await pending;
        await this.writeSignals(target, final);
        // A recording that started during the await owns the live file now.
        if (!this.recording) await this.removeLiveFile();
        this.log.info("session signals written", { file: target });
      } catch (err) {
        this.log.error("session signals were not written", { message: messageOf(err), file: target });
        await this.finalizeLiveFile(final);
      }
      return;
    }
    await this.finalizeLiveFile(final);
  }

  /**
   * Snapshot the open session's signals to a beside-recording file WITHOUT
   * closing the session (record-stop while still streaming). The live file and
   * the in-memory session both survive, so the later stream-stop can still
   * archive the full session. Never rejects.
   */
  async snapshotToFile(outputPath: string): Promise<void> {
    if (!this.recording) return;
    const target = signalsPathFor(outputPath);
    try {
      await this.liveWrite.catch(() => undefined);
      await this.writeSignals(target, this.snapshot());
      this.log.info("session signals snapshot written", { file: target });
    } catch (err) {
      this.log.error("session signals snapshot was not written", { message: messageOf(err), file: target });
    }
  }

  /**
   * A copy of the open session's signals without closing it (stream-stop while
   * recording). The archive holds the session as of this moment; the in-memory
   * session continues untouched. Null when no session is open.
   */
  snapshotSignals(): HighlightSignals | null {
    return this.recording ? this.snapshot() : null;
  }

  /**
   * Close the session and return its final signals (stream-stop while not
   * recording, or a record-only close). The live file is removed, so the
   * session is not recovered again on the next start. Null when no session is
   * open. Never rejects.
   */
  async closeSession(): Promise<HighlightSignals | null> {
    if (!this.recording) return null;
    this.cancelFlush();
    this.recording = false;
    const final = this.snapshot();
    await this.liveWrite.catch(() => undefined);
    // A session that started during the await owns the live file now (the
    // same guard stopSession keeps); removing it would orphan that session.
    if (!this.recording) await this.removeLiveFile();
    return final;
  }

  /**
   * The leftover live-signals file found at construction, if any, as a
   * recovered session. Read-only: it does not clear or remove anything.
   */
  recoveredSession(): RecoveredSignals | null {
    return this.recovered ? { signals: this.copyOf(this.recovered.signals), endedAtMs: this.recovered.endedAtMs } : null;
  }

  /**
   * Hand the recovered session over once, clearing the memoized copy and
   * removing the leftover file so the next start does not recover it again.
   * Null when there is nothing to hand over. Never rejects.
   */
  async consumeRecoveredSession(): Promise<RecoveredSignals | null> {
    const recovered = this.recovered;
    this.recovered = null;
    if (!recovered) return null;
    await this.removeLiveFile();
    return recovered;
  }

  /** Stop the flush timer. The last live flush is left on disk for crash recovery. */
  dispose(): void {
    this.cancelFlush();
  }

  private noteLeftoverLiveFile(): void {
    try {
      if (!fs.existsSync(this.livePath)) return;
      this.log.info("left a live signals file from a previous session", { file: this.livePath });
      const text = fs.readFileSync(this.livePath, "utf8");
      const signals = parseHighlightSignals(text);
      if (!signals) return;
      let endedAtMs = signals.startedAtMs;
      try {
        endedAtMs = fs.statSync(this.livePath).mtimeMs;
      } catch {
        // The file is already open; keep the session start as the best-known end.
      }
      this.recovered = { signals, endedAtMs };
    } catch (err) {
      this.log.error("could not check for a previous live signals file", { message: messageOf(err) });
    }
  }

  private armFlush(): void {
    const tick = () => {
      if (!this.recording) return;
      this.flushLive();
      this.timer = this.schedule(LIVE_SIGNALS_FLUSH_MS, tick);
    };
    this.timer = this.schedule(LIVE_SIGNALS_FLUSH_MS, tick);
  }

  private cancelFlush(): void {
    this.timer?.();
    this.timer = null;
  }

  /** Chat does not trigger a flush; the timer and platform events do. */
  private flushLive(): void {
    if (!this.recording) return;
    this.liveWrite = this.liveWrite
      .catch(() => undefined)
      .then(() => this.writeSignals(this.livePath))
      .catch((err: unknown) => {
        this.log.error("live signals were not flushed", { message: messageOf(err), file: this.livePath });
      });
  }

  private async finalizeLiveFile(final = this.snapshot()): Promise<void> {
    try {
      await this.liveWrite.catch(() => undefined);
      await this.writeSignals(this.livePath, final);
      this.log.info("session signals finalized in the live file", { file: this.livePath });
    } catch (err) {
      this.log.error("session signals were not finalized", { message: messageOf(err), file: this.livePath });
    }
  }

  private writeSignals(file: string, payload = this.snapshot()): Promise<void> {
    return enqueueDurableWrite(file, Buffer.from(JSON.stringify(payload)));
  }

  private snapshot(): HighlightSignals {
    return {
      version: SIGNALS_VERSION,
      startedAtMs: this.startedAtMs,
      ...(this.streamStartedAtMs !== null ? { streamStartedAtMs: this.streamStartedAtMs } : {}),
      buckets: [...this.buckets],
      events: this.events.map((event) => ({ ...event })),
    };
  }

  private copyOf(signals: HighlightSignals): HighlightSignals {
    return {
      version: signals.version,
      startedAtMs: signals.startedAtMs,
      ...(signals.streamStartedAtMs !== undefined ? { streamStartedAtMs: signals.streamStartedAtMs } : {}),
      buckets: [...signals.buckets],
      events: signals.events.map((event) => ({ ...event })),
    };
  }

  private async removeLiveFile(): Promise<void> {
    try {
      await fs.promises.rm(this.livePath, { force: true });
    } catch (err) {
      this.log.error("live signals file was not removed", { message: messageOf(err), file: this.livePath });
    }
  }
}

function defaultSchedule(ms: number, fn: () => void): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : "signals write failed";
}
