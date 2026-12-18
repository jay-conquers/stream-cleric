/**
 * One Python helper for character voices.
 *
 * It speaks JSON lines on stdin and stdout, the same shape as the Piper pool.
 * The process starts on the first request, keeps the shared engine models warm
 * and releases everything after an hour with no character-voice line, restarts
 * once after a crash, and then stays down for a minute. Two slow conversions in a
 * row bypass the helper for two minutes; slow inspections are counted separately
 * and never trip that breaker. Scanning a voices folder never comes through here.
 */

import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { normalizeCharacterDevice, normalizeCharacterIndexRate, normalizeCharacterPitch } from "../../shared/character-voice";
import { readInstalledRvc, rvcRuntimeRoot } from "./rvc-installed";

/** With no character-voice line for this long, the helper unloads everything and stops. */
export const RVC_RELEASE_MS = 60 * 60 * 1000;
export const RVC_BACKOFF_MS = 60 * 1000;
export const RVC_BREAKER_MS = 2 * 60 * 1000;
/** Plan target for a cold start. Phase 0 has not measured it. */
export const RVC_START_MS = 20_000;
/** An inspection started before the line exists. It is not the line's playback budget. */
export const RVC_INSPECT_WARM_MS = 30_000;
/**
 * The warm-up's hang guard, not a line budget. Nothing the listener waits on
 * is charged to it: a cold engine pays the model loads once, here, before the
 * first line. It caps a helper that has wedged so the queue can drain.
 */
export const RVC_WARMUP_MS = 120_000;
export const RVC_SLOW_NOTE = "Character voice was too slow; used the plain voice.";
export const RVC_BREAKER_NOTE = "Character voice is paused for a couple of minutes because it was too slow. The plain voice is used.";
export const RVC_PROTO = 1;
export const RVC_PROTECT = 0.33;
export const RVC_WAV_NAME = /^stream-cleric-rvc-(?:in|out)-\d+-\d+-\d+\.wav$/;
/** One protocol line may not pass this. A helper that sends more is flooding, not answering. */
export const RVC_MAX_LINE_BYTES = 1024 * 1024;
/** Only the tail of an unfinished stderr line is kept. The line log itself is capped by count. */
export const RVC_STDERR_TAIL_BYTES = 8 * 1024;
/** Completed reply lines buffered for a reader that has not asked yet. */
export const RVC_MAX_QUEUED_LINES = 64;
/** Requests waiting on the one helper. Past this a new request fails instead of queueing. */
export const RVC_QUEUE_MAX = 16;

export type RvcCode = "oom" | "model" | "unsafe" | "index" | "audio" | "internal" | "slow" | "busy" | "protocol";

export interface RvcFailure {
  ok: false;
  code: RvcCode;
  message: string;
}

export interface RvcInspected {
  ok: true;
  sr: number;
  version: "v1" | "v2";
  f0: boolean;
  indexOk: boolean;
}

export interface RvcConverted {
  ok: true;
  ms: number;
  sr: number;
  device: string;
  fellBack: boolean;
}

/** A finished warm-up. It carries no measurement: it is not a line. */
export interface RvcWarmed {
  ok: true;
}

export interface RvcSession {
  write(line: string): void;
  /** The next stdout line, or null on timeout or when the process has exited. */
  read(timeoutMs: number): Promise<string | null>;
  readonly exited: boolean;
  readonly logs: readonly string[];
  readonly pid: number | null;
  /** Set when the session killed the process for breaking the protocol. The pending request fails with it. */
  readonly protocolError?: RvcFailure | null;
  close(): void;
}

export type RvcSessionOpener = (command: string, args: string[], env: NodeJS.ProcessEnv) => RvcSession | null;

export interface RvcHelperOptions {
  open?: RvcSessionOpener;
  now?: () => number;
  schedule?: (ms: number, fn: () => void) => () => void;
  releaseMs?: number;
  backoffMs?: number;
  breakerMs?: number;
  startMs?: number;
  command?: string;
  /**
   * The installed engine directory itself: the folder that directly contains
   * `installed.json` and `python/` — that is `<userData>/tts/rvc`, the same
   * directory `RvcRuntime.dir()` installs into and `rvcRuntimeRoot()` returns.
   * It is NOT the parent `tts` folder; passing the parent makes
   * `readInstalledRvc` find no marker, so the installed engine is never used.
   * Empty uses `rvcRuntimeRoot()`. Tests pass a temp engine directory.
   */
  engineRoot?: string;
  script?: string;
  device?: () => string;
  voicesDir?: () => string;
  tmpDir?: () => string;
  hubertDir?: () => string;
  rmvpePath?: () => string;
}

interface Slot {
  session: RvcSession;
}

/**
 * A session that is still starting. It is owned here, not by any one
 * request: its `done` settles when the ready line arrives (the session is
 * promoted to the slot) or when the start fails (the session is closed
 * and the failure is recorded for the next acquire to surface).
 */
interface Starting {
  session: RvcSession;
  since: number;
  done: Promise<boolean>;
}

const FIXED: Record<RvcCode, string> = {
  oom: "The voice engine ran out of memory.",
  model: "That character voice could not be read.",
  unsafe: "Unsafe or unsupported file.",
  index: "That index could not be read.",
  audio: "That audio could not be converted.",
  internal: "The voice engine failed.",
  slow: RVC_SLOW_NOTE,
  busy: "The voice engine is busy.",
  protocol: "The voice engine sent a reply that was too long.",
};

const CODES = new Set<RvcCode>(["oom", "model", "unsafe", "index", "audio", "internal", "slow", "busy", "protocol"]);

/**
 * The hard per-line budget from the plan: max(10s, 2 × audio length), capped at 30s.
 * Phase 0 has not measured a replacement.
 */
export function lineBudgetMs(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec < 0) return 10_000;
  return Math.min(30_000, Math.max(10_000, Math.ceil(durationSec * 2_000)));
}

/** Seconds of PCM in a wav, or null when the header is not 16-bit PCM. */
export function wavDurationSec(wav: Buffer): number | null {
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") return null;
  let offset = 12;
  let rate = 0;
  let channels = 0;
  let dataBytes = 0;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (size < 0 || start + size > wav.length) return null;
    if (id === "fmt " && size >= 16) {
      if (wav.readUInt16LE(start) !== 1) return null;
      channels = wav.readUInt16LE(start + 2);
      rate = wav.readUInt32LE(start + 4);
      if (wav.readUInt16LE(start + 14) !== 16) return null;
    } else if (id === "data") {
      dataBytes = size;
    }
    offset = start + size + (size % 2);
  }
  if (rate <= 0 || channels < 1 || dataBytes <= 0) return null;
  return dataBytes / (channels * 2) / rate;
}

export async function sweepLeftoverRvcWavs(dir = os.tmpdir(), olderThanMs = 60_000, now = Date.now(), keep?: ReadonlySet<string>): Promise<void> {
  let names: string[] = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!RVC_WAV_NAME.test(name)) continue;
    if (keep?.has(name)) continue;
    const file = path.join(dir, name);
    try {
      const stat = await fs.promises.stat(file);
      if (now - stat.mtimeMs < olderThanMs) continue;
      await fs.promises.rm(file, { force: true });
    } catch {
      // Another request may have removed it already.
    }
  }
}

/**
 * True when `file` is `root` or a real path inside it.
 * A symlink at `file` itself is false, even when its target stays inside.
 * A missing file is judged from the real path of the directory that does exist,
 * so a temp folder reached through a symlink (macOS `/var` → `/private/var`)
 * still accepts the output wav that conversion has not written yet.
 */
export function pathIsInside(root: string, file: string): boolean {
  if (!root || !file || file.includes("\0") || root.includes("\0")) return false;
  let base: string;
  try {
    base = fs.realpathSync(root);
  } catch {
    return false;
  }
  const target = canonicalPath(file);
  if (!target) return false;
  const rel = path.relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** The real path of `file`, or of the directory that exists plus the names still missing. */
function canonicalPath(file: string): string | null {
  const resolved = path.resolve(file);
  try {
    if (fs.existsSync(resolved)) {
      if (fs.lstatSync(resolved).isSymbolicLink()) return null;
      return fs.realpathSync(resolved);
    }
    const missing: string[] = [];
    let current = resolved;
    while (!fs.existsSync(current)) {
      const parent = path.dirname(current);
      if (parent === current) return null;
      missing.push(path.basename(current));
      current = parent;
    }
    let located = fs.realpathSync(current);
    for (const name of missing.reverse()) located = path.join(located, name);
    return located;
  } catch {
    return null;
  }
}

export class RvcHelper {
  private readonly open: RvcSessionOpener;
  private readonly now: () => number;
  private readonly schedule: (ms: number, fn: () => void) => () => void;
  private readonly releaseMs: number;
  private readonly backoffMs: number;
  private readonly breakerMs: number;
  private readonly startMs: number;
  private slot: Slot | null = null;
  private starting: Starting | null = null;
  /** When a detached start failed with no request waiting on it. The next acquire surfaces it as a failed start. */
  private failedStartAt: number | null = null;
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  private busy = 0;
  private downUntil = 0;
  private convertMisses = 0;
  private inspectMisses = 0;
  /**
   * Voice model paths whose full warm-up finished in the current session. A
   * miss on a voice that is not here is a cold miss: the helper was still
   * loading, not slow, so it must not move the breaker. Cleared wherever the
   * session is dropped or replaced (`drop()`), because the loaded models go
   * with it.
   */
  private readonly warmed = new Set<string>();
  /** Warm-ups in flight, so repeated triggers share one run. */
  private readonly warming = new Map<string, Promise<RvcWarmed | RvcFailure>>();
  private bypassUntil = 0;
  private cancelRelease: (() => void) | null = null;
  /**
   * When the release clock last started: the helper became ready, a warm-up
   * finished, or a conversion finished. 0 means there is nothing to release
   * yet. Inspections never touch it.
   */
  private releaseSince = 0;
  private savedLogs: string[] = [];
  private seq = 1;
  /**
   * Bumped by close(). A request captures the generation when it is
   * queued; if close() runs before its turn (or while it is retrying),
   * the generation no longer matches and the request fails fast instead
   * of spawning the helper close() just stopped. A request made after
   * close() captures the new generation and starts the helper again,
   * exactly as a request after an idle stop does.
   */
  private closeGen = 0;

  constructor(options: RvcHelperOptions = {}) {
    this.open = options.open ?? openRvcProcess;
    this.now = options.now ?? (() => Date.now());
    this.schedule = options.schedule ?? defaultSchedule;
    this.releaseMs = options.releaseMs ?? RVC_RELEASE_MS;
    this.backoffMs = options.backoffMs ?? RVC_BACKOFF_MS;
    this.breakerMs = options.breakerMs ?? RVC_BREAKER_MS;
    this.startMs = options.startMs ?? RVC_START_MS;
    this.options = options;
  }

  private readonly options: RvcHelperOptions;

  /** Start the helper before the line that needs it. A bypass or a backoff does not start it. */
  warm(): void {
    if (this.bypassed() || this.now() < this.downUntil) return;
    const gen = this.closeGen;
    void this.queue(
      () => this.acquire(true, null, gen).then(() => undefined),
      () => undefined,
    );
  }

  /** True once the helper has said it is ready and has not exited. */
  running(): boolean {
    return this.slot != null && !this.slot.session.exited;
  }

  bypassed(): boolean {
    return this.now() < this.bypassUntil;
  }

  logTail(): string[] {
    const live = this.slot?.session.logs ?? this.starting?.session.logs ?? [];
    return [...this.savedLogs, ...live].slice(-40);
  }

  async inspect(model: string, index: string, timeoutMs: number): Promise<RvcInspected | RvcFailure> {
    if (!pathIsInside(this.voicesDir(), model)) return failure("model");
    if (index && !pathIsInside(this.voicesDir(), index)) return failure("model");
    const gen = this.closeGen;
    const result = await this.queue(
      () => this.perform({ op: "inspect", model, index }, timeoutMs, gen),
      () => failure("busy"),
    );
    if (!result.ok || "version" in result) return result;
    return failure("internal");
  }

  /**
   * True once this voice's full warm-up finished in the current session.
   * A drop or a restart forgets every voice: the models were discarded.
   */
  isWarmed(model: string): boolean {
    return this.warmed.has(model);
  }

  /** True while a warm-up for this voice is queued or running. */
  isWarming(model: string): boolean {
    return this.warming.has(model);
  }

  /**
   * Wait for an in-flight warm-up for this voice, if there is one. Settles
   * whether that warm-up succeeded or failed; a caller that is not warming
   * gets an already-settled promise.
   */
  whenWarming(model: string): Promise<void> {
    const running = this.warming.get(model);
    if (!running) return Promise.resolve();
    return running.then(
      () => undefined,
      () => undefined,
    );
  }

  /**
   * Drop one voice's loaded model from the helper, leaving HuBERT, RMVPE, the
   * other loaded voices, and the running session in place. Its warm mark goes
   * too, so a later miss for it is a cold miss again.
   *
   * A warm-up already running for this voice is allowed to finish first:
   * otherwise it would mark the voice warm again after the eviction. Evicting
   * when the helper is not running warms nothing and starts nothing.
   */
  async evict(model: string): Promise<RvcWarmed | RvcFailure> {
    if (!pathIsInside(this.voicesDir(), model)) return failure("model");
    await this.whenWarming(model);
    if (!this.running()) {
      this.warmed.delete(model);
      return { ok: true };
    }
    const gen = this.closeGen;
    const result = await this.queue(
      () => this.perform({ op: "evict", model }, RVC_WARMUP_MS, gen),
      () => failure("busy"),
    );
    if (!result.ok) return result;
    if (gen === this.closeGen) this.warmed.delete(model);
    return { ok: true };
  }

  /**
   * Run the full cold path for one voice with no line deadline: helper start,
   * the synthesizer build, HuBERT, RMVPE, and one throwaway conversion. One
   * run per voice per session; a second call for a warm voice returns at once.
   * The only cap is RVC_WARMUP_MS, a hang guard.
   *
   * A failure is not remembered as warm, so a later trigger retries; it never
   * counts as a budget miss and never moves the breaker.
   */
  warmup(model: string, index: string): Promise<RvcWarmed | RvcFailure> {
    if (!pathIsInside(this.voicesDir(), model)) return Promise.resolve(failure("model"));
    if (index && !pathIsInside(this.voicesDir(), index)) return Promise.resolve(failure("model"));
    if (this.warmed.has(model)) return Promise.resolve({ ok: true });
    const running = this.warming.get(model);
    if (running) return running;
    const job = this.runWarmup(model, index).finally(() => {
      if (this.warming.get(model) === job) this.warming.delete(model);
    });
    this.warming.set(model, job);
    return job;
  }

  /**
   * True when `model` has finished warm-up in this session. Without a model
   * the caller cannot be attributed to a voice, and the miss counts as it
   * always has.
   */
  missedBudget(model?: string): void {
    if (this.bypassed()) return;
    if (model != null && !this.isWarmed(model)) return;
    this.noteMiss("convert", true);
  }

  async convert(input: {
    model: string;
    index: string;
    input: string;
    output: string;
    pitch: number;
    indexRate: number;
    protect: number;
    timeoutMs: number;
  }): Promise<RvcConverted | RvcFailure> {
    if (this.bypassed()) return failure("slow", RVC_BREAKER_NOTE);
    if (!pathIsInside(this.voicesDir(), input.model)) return failure("model");
    if (input.index && !pathIsInside(this.voicesDir(), input.index)) return failure("model");
    if (!wavInside(this.tmpDir(), input.input, "in") || !wavInside(this.tmpDir(), input.output, "out")) return failure("audio");
    const payload = {
      op: "convert",
      model: input.model,
      index: input.index,
      input: input.input,
      output: input.output,
      pitch: normalizeCharacterPitch(input.pitch),
      indexRate: normalizeCharacterIndexRate(input.indexRate),
      protect: clampProtect(input.protect),
      budgetMs: input.timeoutMs,
    };
    const gen = this.closeGen;
    const result = await this.queue(
      () => this.perform(payload, input.timeoutMs, gen),
      () => failure("busy"),
    );
    if (!result.ok || "device" in result) return result;
    return failure("internal");
  }

  close(): void {
    this.closeGen += 1;
    this.cancelRelease?.();
    this.cancelRelease = null;
    this.drop();
    this.discardStarting();
  }

  private async runWarmup(model: string, index: string): Promise<RvcWarmed | RvcFailure> {
    const gen = this.closeGen;
    const result = await this.queue(
      () => this.perform({ op: "warmup", model, index }, RVC_WARMUP_MS, gen),
      () => failure("busy"),
    );
    if (!result.ok) return result;
    // A warm-up that outlived a close() warmed nothing of ours: the session
    // it ran on is gone and the next request starts a fresh one.
    if (gen === this.closeGen) {
      this.warmed.add(model);
      this.releaseSince = this.now();
      this.armRelease();
    }
    return { ok: true };
  }

  /**
   * Serialize requests on the one helper. The queue is capped: past
   * RVC_QUEUE_MAX waiting requests a new one fails with `onFull` instead of
   * queueing behind a helper that may never catch up.
   */
  private queue<T>(work: () => Promise<T>, onFull: () => T): Promise<T> {
    if (this.pending >= RVC_QUEUE_MAX) return Promise.resolve(onFull());
    this.pending += 1;
    const run = this.chain.then(work, work);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run.then(
      (value) => {
        this.pending -= 1;
        return value;
      },
      (err: unknown) => {
        this.pending -= 1;
        throw err;
      },
    );
  }

  private async perform(payload: Record<string, unknown>, timeoutMs: number, gen: number): Promise<RvcInspected | RvcConverted | RvcWarmed | RvcFailure> {
    // Queued before close(): fail fast with the same did-not-start outcome
    // a backed-off helper produces, instead of respawning what was stopped.
    if (gen !== this.closeGen) return failure("internal", "The voice engine did not start.");
    if (payload.op === "convert" && this.bypassed()) return failure("slow", RVC_BREAKER_NOTE);
    if (this.now() < this.downUntil) return failure("internal", "The voice engine did not start.");
    this.busy += 1;
    this.cancelRelease?.();
    this.cancelRelease = null;
    try {
      // One wall-clock deadline for the whole request: helper startup,
      // the attempt, and any retry all draw from the same budget, so a
      // slow start cannot earn the line a second full budget.
      const deadline = this.now() + Math.max(1, timeoutMs);
      return await this.round(payload, deadline, true, gen);
    } finally {
      this.busy -= 1;
      // Only a conversion restarts the release clock. An inspection neither
      // resets it nor leaves a helper that was started for it without a timer.
      if (payload.op === "convert") this.releaseSince = this.now();
      this.armRelease();
    }
  }

  /** Milliseconds left on a request deadline, or null when there is none. */
  private remaining(deadline: number | null): number | null {
    if (deadline == null) return null;
    return deadline - this.now();
  }

  private async round(
    payload: Record<string, unknown>,
    deadline: number,
    retry: boolean,
    gen: number,
  ): Promise<RvcInspected | RvcConverted | RvcWarmed | RvcFailure> {
    const kind = opKind(payload.op);
    // A miss belongs to the state the request was issued against: a warm
    // voice whose slow read drops the session is still a warm miss.
    const warm = kind !== "warmup" && this.isWarmed(String(payload.model ?? ""));
    const slot = await this.acquire(retry, deadline, gen);
    if (!slot) {
      const left = this.remaining(deadline);
      if (left != null && left < 1) {
        this.noteMiss(kind, warm);
        return failure("slow");
      }
      return failure("internal", "The voice engine did not start.");
    }
    const leftBeforeSend = this.remaining(deadline);
    if (leftBeforeSend != null && leftBeforeSend < 1) {
      this.noteMiss(kind, warm);
      return failure("slow");
    }
    const id = this.seq;
    this.seq += 1;
    // The helper's own CPU-retry skip check keys off budgetMs, so it must
    // see the time actually remaining after startup, not the original budget.
    const sent = payload.op === "convert" && leftBeforeSend != null ? { ...payload, budgetMs: Math.floor(leftBeforeSend) } : payload;
    slot.session.write(`${JSON.stringify({ id, ...sent })}\n`);
    const line = await slot.session.read(Math.max(1, leftBeforeSend ?? 1));
    if (line == null) {
      const fatal = slot.session.protocolError ?? null;
      const dead = slot.session.exited;
      this.drop();
      if (fatal) return fatal;
      if (!dead) {
        this.noteMiss(kind, warm);
        return failure("slow");
      }
      // close() killed this session: a retry would respawn the helper it
      // stopped, so settle here instead, without the backoff a dead
      // helper earns — the next explicit request starts fresh.
      if (gen !== this.closeGen) return failure("internal", "The voice engine did not start.");
      if (!retry) {
        this.downUntil = this.now() + this.backoffMs;
        return failure("internal", "The voice engine did not start.");
      }
      const leftAfterDeath = this.remaining(deadline);
      if (leftAfterDeath != null && leftAfterDeath < 1) {
        this.noteMiss(kind, warm);
        return failure("slow");
      }
      return this.round(payload, deadline, false, gen);
    }
    const parsed = parseReply(line, id, kind);
    if (parsed == null) {
      this.drop();
      if (gen !== this.closeGen) return failure("internal", "The voice engine did not start.");
      if (!retry) {
        this.downUntil = this.now() + this.backoffMs;
        return failure("internal", "The voice engine did not start.");
      }
      const leftAfterBadReply = this.remaining(deadline);
      if (leftAfterBadReply != null && leftAfterBadReply < 1) {
        this.noteMiss(kind, warm);
        return failure("slow");
      }
      return this.round(payload, deadline, false, gen);
    }
    if (parsed.ok) {
      if (kind === "inspect") this.inspectMisses = 0;
      if (kind === "convert") this.convertMisses = 0;
    }
    return parsed;
  }

  /**
   * Start the helper, or join the start already in flight. With a
   * deadline (a line request), the wait is capped at the time remaining,
   * so startup is charged to the line's budget; without one (warm-up),
   * it keeps the full start wait. When the line's budget is the cap that
   * runs out, the start is NOT killed: the session stays owned by
   * `starting` and keeps starting against `startMs` in the background,
   * so the next line finds it ready. This line still reports the miss
   * (the caller sees no slot and a spent deadline, which it counts as
   * `slow`). If the detached start later fails, the failure is recorded
   * and the next acquire surfaces it the way a failed start does today:
   * that acquire returns no slot and the backoff applies from the
   * failure, rather than a fresh spawn silently papering over it.
   */
  private async acquire(retry: boolean, deadline: number | null, gen: number): Promise<Slot | null> {
    if (gen !== this.closeGen) return null;
    this.releaseIfIdle();
    if (this.now() < this.downUntil) return null;
    if (this.slot && !this.slot.session.exited) return this.slot;
    this.drop();
    if (this.failedStartAt != null) {
      const failedAt = this.failedStartAt;
      this.failedStartAt = null;
      if (this.now() < failedAt + this.backoffMs) {
        this.downUntil = failedAt + this.backoffMs;
        return null;
      }
      // The backoff was already served while the failure sat unreported.
    }
    const leftBefore = this.remaining(deadline);
    if (leftBefore != null && leftBefore < 1) return null;
    let start = this.starting;
    if (!start) {
      const session = this.spawn();
      if (!session) return this.failedOpen(retry, deadline, gen);
      start = this.beginStart(session);
    }
    const startLeft = Math.max(1, this.startMs - (this.now() - start.since));
    const left = this.remaining(deadline);
    const waitMs = left != null ? Math.min(startLeft, Math.max(1, left)) : startLeft;
    const outcome = await this.waitStart(start, waitMs);
    if (outcome === "ready") return this.slot && !this.slot.session.exited ? this.slot : null;
    if (outcome === "failed") {
      // This acquire handles the failure itself, so it is not left
      // recorded for the next one.
      this.failedStartAt = null;
      return this.failedOpen(retry, deadline, gen);
    }
    if (left != null && left <= startLeft) {
      // The line's budget ran out, not the start budget: detach and let
      // the start finish against startMs for the next line.
      return null;
    }
    // The start budget was the binding cap, so the background start is
    // about to settle as a failure; collect it and treat it as one.
    const ready = await start.done;
    if (ready) return this.slot && !this.slot.session.exited ? this.slot : null;
    this.failedStartAt = null;
    return this.failedOpen(retry, deadline, gen);
  }

  /**
   * Own a freshly spawned session until it is ready. The ready-wait runs
   * for the full `startMs` regardless of which request spawned it, so a
   * request that stops waiting (its line budget expired) does not cut
   * the start short. Exactly one of promotion, failure recording, or
   * discard (via close) settles the session's ownership.
   */
  private beginStart(session: RvcSession): Starting {
    const start: Starting = {
      session,
      since: this.now(),
      done: Promise.resolve(false),
    };
    start.done = (async () => {
      let line: string | null = null;
      try {
        line = await session.read(this.startMs);
      } catch {
        line = null;
      }
      if (this.starting !== start) return false;
      this.starting = null;
      if (line == null || !isReady(line)) {
        this.keepLogs(session);
        session.close();
        this.failedStartAt = this.now();
        return false;
      }
      this.slot = { session };
      // A helper that has only started, with no warm-up or line yet, still
      // releases after the same hour instead of living forever.
      this.releaseSince = this.now();
      this.armRelease();
      return true;
    })();
    this.starting = start;
    return start;
  }

  /** Race a start against a wait, reporting how it ended. */
  private waitStart(start: Starting, waitMs: number): Promise<"ready" | "failed" | "timeout"> {
    return new Promise((resolve) => {
      let settled = false;
      const cancel = this.schedule(waitMs, () => {
        if (settled) return;
        settled = true;
        resolve("timeout");
      });
      void start.done.then((ready) => {
        if (settled) return;
        settled = true;
        cancel();
        resolve(ready ? "ready" : "failed");
      });
    });
  }

  /** Close a still-starting session without recording a start failure. */
  private discardStarting(): void {
    if (!this.starting) return;
    const start = this.starting;
    this.starting = null;
    this.keepLogs(start.session);
    start.session.close();
  }

  private failedOpen(retry: boolean, deadline: number | null, gen: number): Promise<Slot | null> {
    if (gen !== this.closeGen) return Promise.resolve(null);
    if (!retry) {
      // A deadline that expired during startup is not a start failure:
      // backing off would punish the next line for this line's budget.
      const left = this.remaining(deadline);
      if (left == null || left >= 1) this.downUntil = this.now() + this.backoffMs;
      return Promise.resolve(null);
    }
    return this.acquire(false, deadline, gen);
  }

  private spawn(): RvcSession | null {
    const installed = this.options.command ? null : readInstalledRvc(this.options.engineRoot ?? rvcRuntimeRoot());
    const command = this.options.command ?? installed?.python ?? process.env.STREAM_CLERIC_RVC_PYTHON ?? "python3";
    const script = this.options.script ?? rvcHelperScript();
    const args = [script, "--parent-pid", String(process.pid), "--device", normalizeCharacterDevice(this.device()), "--voices", this.voicesDir(), "--tmp", this.tmpDir()];
    const hubert = this.hubertDir(installed?.hubert ?? "");
    const rmvpe = this.rmvpePath(installed?.rmvpe ?? "");
    if (hubert) args.push("--hubert", hubert);
    if (rmvpe) args.push("--rmvpe", rmvpe);
    try {
      return this.open(command, args, helperEnv(hubert, rmvpe));
    } catch {
      return null;
    }
  }

  /**
   * Misses are counted per request kind. The circuit breaker governs
   * converts — the lines a listener is waiting on — so a slow inspection
   * is counted on its own tally and can never trip it. A warm-up or eviction
   * is not a line and has no budget to miss. A miss on a voice that never
   * finished warm-up this session is cold: the helper was still loading the
   * models, so the line never had a fair chance and nothing is counted.
   */
  private noteMiss(kind: "inspect" | "convert" | "warmup" | "evict", warm: boolean): void {
    if (kind === "warmup" || kind === "evict" || !warm) return;
    if (kind === "inspect") {
      this.inspectMisses += 1;
      return;
    }
    this.convertMisses += 1;
    if (this.convertMisses >= 2) {
      this.convertMisses = 0;
      this.bypassUntil = this.now() + this.breakerMs;
    }
  }

  /**
   * Release everything once the release clock has run out, or re-arm for the
   * time left when it has not. The clock starts when the helper becomes ready,
   * when a warm-up finishes, and on each conversion. An inspection never moves
   * it, so looking at a voice cannot keep the engine alive.
   */
  private releaseIfIdle(): void {
    if (this.releaseSince <= 0) return;
    if (!this.slot || this.busy > 0) return;
    if (this.now() - this.releaseSince < this.releaseMs) {
      this.armRelease();
      return;
    }
    // The effect of close(): the session is dropped and the process stops,
    // which releases every loaded model and its graphics memory.
    this.close();
  }

  private armRelease(): void {
    this.cancelRelease?.();
    this.cancelRelease = null;
    if (this.releaseSince <= 0 || !this.slot || this.busy > 0) return;
    const idleFor = this.now() - this.releaseSince;
    if (idleFor >= this.releaseMs) return;
    this.cancelRelease = this.schedule(this.releaseMs - idleFor, () => {
      this.cancelRelease = null;
      this.releaseIfIdle();
    });
  }

  private drop(): void {
    this.releaseSince = 0;
    if (!this.slot) return;
    // Every loaded voice, HuBERT, and the RMVPE pipeline go with the session,
    // so the next one starts cold again.
    this.warmed.clear();
    this.keepLogs(this.slot.session);
    this.slot.session.close();
    this.slot = null;
  }

  private keepLogs(session: RvcSession): void {
    this.savedLogs = [...this.savedLogs, ...session.logs].slice(-40);
  }

  private device(): string {
    return this.options.device?.() ?? "auto";
  }

  private voicesDir(): string {
    return this.options.voicesDir?.() ?? "";
  }

  private tmpDir(): string {
    return this.options.tmpDir?.() ?? os.tmpdir();
  }

  private hubertDir(installed: string): string {
    return this.options.hubertDir?.() ?? process.env.STREAM_CLERIC_RVC_HUBERT ?? installed;
  }

  private rmvpePath(installed: string): string {
    return this.options.rmvpePath?.() ?? process.env.STREAM_CLERIC_RVC_RMVPE ?? installed;
  }
}

export function rvcHelperScript(): string {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? "";
  if (resources) {
    const packaged = path.join(resources, "rvc", "rvc_helper.py");
    try {
      if (fs.existsSync(packaged)) return packaged;
    } catch {
      // The resources directory is unreadable. The checkout path is next.
    }
  }
  const here = helperHere();
  const candidates = [path.resolve(here, "../../../helper/rvc/rvc_helper.py"), path.resolve(here, "../../helper/rvc/rvc_helper.py")];
  return candidates.find((file) => fs.existsSync(file)) ?? candidates[0] ?? "";
}

export function openRvcProcess(command: string, args: string[], env: NodeJS.ProcessEnv): RvcSession | null {
  let child: ChildProcess;
  try {
    child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: true,
      env,
    });
  } catch {
    return null;
  }
  let buffer = "";
  const waiters: Array<(line: string | null) => void> = [];
  const lines: string[] = [];
  const logs: string[] = [];
  let exited = false;
  let stderr = "";
  let protocolError: RvcFailure | null = null;
  const push = (line: string) => {
    if (protocolError) return;
    const waiter = waiters.shift();
    if (waiter) {
      waiter(line);
      return;
    }
    if (lines.length >= RVC_MAX_QUEUED_LINES) {
      overflow();
      return;
    }
    lines.push(line);
  };
  const flush = () => {
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      if (exceedsLineCap(line)) {
        overflow();
        return;
      }
      push(line);
      if (protocolError) return;
      index = buffer.indexOf("\n");
    }
    if (exceedsLineCap(buffer)) overflow();
  };
  const overflow = () => {
    if (protocolError) return;
    protocolError = failure("protocol");
    killChild(child);
    fail();
  };
  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    flush();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
    let index = stderr.indexOf("\n");
    while (index >= 0) {
      const line = stderr.slice(0, index).replace(/\r$/, "");
      logs.push(line.length > RVC_STDERR_TAIL_BYTES ? line.slice(-RVC_STDERR_TAIL_BYTES) : line);
      if (logs.length > 40) logs.shift();
      stderr = stderr.slice(index + 1);
      index = stderr.indexOf("\n");
    }
    if (stderr.length > RVC_STDERR_TAIL_BYTES) stderr = stderr.slice(-RVC_STDERR_TAIL_BYTES);
  });
  const fail = () => {
    if (exited) return;
    exited = true;
    flush();
    if (stderr.trim()) {
      logs.push(stderr.trim());
      if (logs.length > 40) logs.shift();
      stderr = "";
    }
    for (const waiter of waiters.splice(0)) waiter(null);
  };
  child.on("error", fail);
  child.on("close", fail);
  return {
    pid: child.pid ?? null,
    get exited() {
      return exited;
    },
    get protocolError() {
      return protocolError;
    },
    logs,
    write(line: string) {
      if (exited) return;
      child.stdin?.write(line);
    },
    read(timeoutMs: number) {
      if (lines.length > 0) return Promise.resolve(lines.shift() ?? null);
      if (exited) return Promise.resolve(null);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          const at = waiters.indexOf(finish);
          if (at >= 0) waiters.splice(at, 1);
          resolve(null);
        }, Math.max(1, timeoutMs));
        const finish = (line: string | null) => {
          clearTimeout(timer);
          resolve(line);
        };
        waiters.push(finish);
      });
    },
    close() {
      killChild(child);
      fail();
    },
  };
}

/**
 * True when a protocol line passes the byte cap. The length check runs
 * first so the byte count is only measured for lines that could be near it
 * (a UTF-8 byte count is never more than four times the string length).
 */
function exceedsLineCap(text: string): boolean {
  if (text.length <= RVC_MAX_LINE_BYTES / 4) return false;
  return Buffer.byteLength(text, "utf8") > RVC_MAX_LINE_BYTES;
}

function killChild(child: ChildProcess): void {
  const pid = child.pid;
  if (pid && process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // The process was not a group leader, or it has already exited.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already exited.
  }
}

/** One third of the cores, at least one. A value already in the environment is the override. */
export function rvcThreadCap(cores = os.cpus().length): string {
  const count = Number.isFinite(cores) && cores > 0 ? cores : 1;
  return String(Math.max(1, Math.floor(count / 3)));
}

/** The CUDA allocator setting. engine.py applies the same default only when this is absent. */
function allocatorEnv(): Record<string, string> {
  const current = process.env.PYTORCH_CUDA_ALLOC_CONF;
  if (current) return {};
  return { PYTORCH_CUDA_ALLOC_CONF: "expandable_segments:True" };
}

function helperEnv(hubert: string, rmvpe: string): NodeJS.ProcessEnv {
  const cap = rvcThreadCap();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HF_HUB_OFFLINE: "1",
    TRANSFORMERS_OFFLINE: "1",
    HF_HUB_DISABLE_TELEMETRY: "1",
    HF_DATASETS_OFFLINE: "1",
    PYTORCH_ENABLE_MPS_FALLBACK: "1",
    // Pair with engine.start in helper/rvc/engine.py. An empty value counts as unset.
    ...allocatorEnv(),
    PYTHONNOUSERSITE: "1",
    PYTHONUTF8: "1",
    STREAM_CLERIC_RVC_HUBERT: hubert,
    STREAM_CLERIC_RVC_RMVPE: rmvpe,
  };
  for (const key of ["OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS"]) {
    if (!env[key]) env[key] = cap;
  }
  return env;
}

function isReady(line: string): boolean {
  try {
    const msg = JSON.parse(line) as { event?: unknown; proto?: unknown };
    return msg.event === "ready" && msg.proto === RVC_PROTO;
  } catch {
    return false;
  }
}

function parseReply(line: string, id: number, kind: "inspect" | "convert" | "warmup" | "evict"): RvcInspected | RvcConverted | RvcWarmed | RvcFailure | null {
  let msg: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== "object") return null;
    msg = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (msg.id !== id) return null;
  if (msg.ok === false) return failure(codeOf(msg.code), typeof msg.message === "string" ? msg.message : undefined);
  if (msg.ok !== true) return null;
  if (kind === "warmup" || kind === "evict") return { ok: true };
  if (kind === "inspect") {
    const version = msg.version === "v1" || msg.version === "v2" ? msg.version : null;
    if (version == null || typeof msg.sr !== "number" || typeof msg.f0 !== "boolean" || typeof msg.indexOk !== "boolean") return null;
    return { ok: true, sr: msg.sr, version, f0: msg.f0, indexOk: msg.indexOk };
  }
  if (typeof msg.sr !== "number" || typeof msg.device !== "string") return null;
  return { ok: true, ms: typeof msg.ms === "number" ? msg.ms : 0, sr: msg.sr, device: msg.device, fellBack: msg.fellBack === true };
}

function opKind(value: unknown): "inspect" | "convert" | "warmup" | "evict" {
  if (value === "inspect" || value === "warmup" || value === "evict") return value;
  return "convert";
}

function codeOf(value: unknown): RvcCode {
  return typeof value === "string" && CODES.has(value as RvcCode) ? (value as RvcCode) : "internal";
}

function failure(code: RvcCode, message?: string): RvcFailure {
  return { ok: false, code, message: publicMessage(code, message) };
}

function publicMessage(code: RvcCode, message: string | undefined): string {
  const fallback = FIXED[code];
  if (!message) return fallback;
  const text = message.trim();
  if (!text || text.length > 160 || /[\\/]/.test(text) || text.includes("\0")) return fallback;
  return text;
}

function wavInside(root: string, file: string, kind: "in" | "out"): boolean {
  if (!pathIsInside(root, file)) return false;
  const match = RVC_WAV_NAME.exec(path.basename(file));
  if (!match) return false;
  return file.includes(`stream-cleric-rvc-${kind}-`);
}

function clampProtect(value: number): number {
  if (!Number.isFinite(value)) return RVC_PROTECT;
  return Math.round(Math.max(0, Math.min(0.5, value)) * 100) / 100;
}

function defaultSchedule(ms: number, fn: () => void): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

function helperHere(): string {
  if (typeof __dirname === "string") return __dirname;
  return path.dirname(fileURLToPath(import.meta.url));
}
