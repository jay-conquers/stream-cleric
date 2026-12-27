/**
 * One Python helper for transcription, mirroring the RVC helper's shape.
 *
 * It speaks JSON lines on stdin/stdout. The process starts on the first
 * transcription and stays warm for later runs. The model weights are fetched
 * at setup time (`--fetch-model`), never at job time: the worker's environment
 * is offline (`HF_HUB_OFFLINE=1`) and the transcribe path loads from disk only.
 * Model and audio failures are typed. The module imports no Electron, so a
 * later headless seam can reuse it.
 */

import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { electronUserDataDir } from "../../shared/paths";
import type { ShortlistSegment, ShortlistWord } from "../../shared/highlights-shortlist";
import { isWhisperModel } from "../../shared/whisper-release";
import { provisionedWhisperPython } from "./whisper-runtime";

export const WHISPER_PROTO = 1;
/** One protocol line may not pass this. A helper that sends more is flooding, not answering. */
export const WHISPER_MAX_LINE_BYTES = 1024 * 1024;
/** Ready-line wait. A cold start may pull the model, so this is generous. */
export const WHISPER_START_MS = 120_000;
/**
 * The in-request read window. The ready wait (`WHISPER_START_MS`) covers a
 * cold start; once a transcribe is underway this is how long a silent helper
 * is given before it is treated as stalled. Options override via `livenessMs`.
 */
export const WHISPER_LIVENESS_MS = 120_000;
export const WHISPER_STDERR_TAIL_BYTES = 8 * 1024;

export type WhisperCode = "model" | "audio" | "internal" | "protocol" | "unsafe" | "busy" | "env" | "stalled";

export interface WhisperFailure {
  ok: false;
  code: WhisperCode;
  message: string;
  /** Last useful stderr line when the worker exited or stopped answering. */
  detail?: string;
}

export interface WhisperTranscribed {
  ok: true;
  segments: ShortlistSegment[];
}

export interface WhisperProgress {
  phase: "model" | "transcribe";
  /** Seconds of audio transcribed so far, from the helper's progress lines. */
  doneSec?: number;
  /** Total recording duration in seconds, when the helper reports it. */
  totalSec?: number;
}

export interface WhisperSession {
  write(line: string): void;
  read(timeoutMs: number): Promise<string | null>;
  readonly exited: boolean;
  readonly logs: readonly string[];
  readonly pid: number | null;
  readonly protocolError?: WhisperFailure | null;
  close(): void;
}

export type WhisperSessionOpener = (command: string, args: string[], env: NodeJS.ProcessEnv) => WhisperSession | null;

export interface WhisperHelperOptions {
  open?: WhisperSessionOpener;
  now?: () => number;
  startMs?: number;
  command?: string;
  script?: string;
  /** Provisioned interpreter resolver. Defaults to the installed environment. */
  python?: () => string | null;
  /** Model download root under the app data dir. Empty uses `whisperModelsRoot()`. */
  downloadRoot?: string;
  /** App log for a worker that exits or stops answering, plus its stderr. */
  log?: (message: string) => void;
  /** In-request read window (defaults to WHISPER_LIVENESS_MS). */
  livenessMs?: number;
}

export function whisperModelsRoot(): string {
  return path.join(electronUserDataDir(), "whisper");
}

const FIXED: Record<WhisperCode, string> = {
  model: "The transcription model could not be loaded from this computer.",
  audio: "That recording could not be transcribed.",
  internal: "Transcription failed.",
  protocol: "The transcription helper sent a reply that was too long.",
  unsafe: "Unsafe or unsupported file.",
  busy: "Transcription is busy.",
  env: "The transcription environment is not installed yet.",
  stalled: "The transcription helper stopped answering.",
};

const CODES = new Set<WhisperCode>(["model", "audio", "internal", "protocol", "unsafe", "busy", "env", "stalled"]);

export class WhisperHelper {
  private readonly open: WhisperSessionOpener;
  private readonly now: () => number;
  private readonly startMs: number;
  private readonly livenessMs: number;
  private slot: WhisperSession | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private seq = 1;
  private closeGen = 0;

  constructor(options: WhisperHelperOptions = {}) {
    this.open = options.open ?? openWhisperProcess;
    this.now = options.now ?? (() => Date.now());
    this.startMs = options.startMs ?? WHISPER_START_MS;
    this.livenessMs = options.livenessMs ?? WHISPER_LIVENESS_MS;
    this.log = options.log ?? (() => undefined);
    this.options = options;
  }

  private readonly options: WhisperHelperOptions;
  private readonly log: (message: string) => void;

  running(): boolean {
    return this.slot != null && !this.slot.exited;
  }

  transcribe(input: { audio: string; model: string }, onProgress?: (progress: WhisperProgress) => void, signal?: AbortSignal): Promise<WhisperTranscribed | WhisperFailure> {
    if (!isWhisperModel(input.model)) return Promise.resolve(failure("internal"));
    const gen = this.closeGen;
    const run = this.chain.then(() => this.perform(input, onProgress, gen, signal));
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  close(): void {
    this.closeGen += 1;
    this.drop();
  }

  private async perform(input: { audio: string; model: string }, onProgress: ((progress: WhisperProgress) => void) | undefined, gen: number, signal: AbortSignal | undefined): Promise<WhisperTranscribed | WhisperFailure> {
    if (gen !== this.closeGen || signal?.aborted) return failure("internal");
    const acquired = await this.acquire(gen, signal);
    if (!acquired.ok) return acquired.failure;
    let slot = acquired.session;
    if (signal?.aborted) {
      this.drop();
      return failure("internal");
    }
    // A request that dies without a typed result (a stall or an exit) gets one
    // fresh session and one re-issue. A typed result — ok or a helper error
    // code — is never retried internally. Only a second untyped death is a
    // terminal failure: a stall then reports `stalled`, an exit the existing
    // internal failure.
    let respawned = false;
    for (;;) {
      if (gen !== this.closeGen || signal?.aborted) {
        this.drop();
        return failure("internal");
      }
      const outcome = await this.attempt(input, onProgress, slot, signal);
      if (outcome.kind === "result") {
        // A failed transcribe drops the session so a later retry starts fresh
        // (#465), even when the result is typed.
        if (!outcome.result.ok) this.drop();
        return outcome.result;
      }
      this.drop();
      // An abort or a close during the read is not a respawn case: the caller
      // ended the request, so report the ordinary internal failure.
      if (signal?.aborted || gen !== this.closeGen) return failure("internal");
      if (respawned) {
        return outcome.mode === "stall"
          ? failure("stalled", undefined, outcome.detail)
          : failure("internal", undefined, outcome.detail);
      }
      respawned = true;
      const reacquired = await this.acquire(gen, signal);
      if (!reacquired.ok) return reacquired.failure;
      slot = reacquired.session;
    }
  }

  private async attempt(input: { audio: string; model: string }, onProgress: ((progress: WhisperProgress) => void) | undefined, slot: WhisperSession, signal: AbortSignal | undefined): Promise<Attempt> {
    const id = this.seq;
    this.seq += 1;
    slot.write(`${JSON.stringify({ id, op: "transcribe", audio: input.audio, model: input.model })}\n`);
    // The protocol has no cancel message, so an abort closes the helper for
    // this request (mirroring the RVC helper's close semantics): the process
    // is killed and the next request respawns a fresh session.
    const onAbort = () => this.drop();
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        if (signal?.aborted) {
          this.drop();
          return { kind: "result", result: failure("internal") };
        }
        const line = await slot.read(this.livenessMs);
        if (line == null) {
          const fatal = slot.protocolError ?? null;
          const dead = slot.exited;
          const detail = this.recordStderr(slot, dead ? "exited mid-request" : "stopped answering");
          if (fatal) return { kind: "result", result: detail ? { ...fatal, detail } : fatal };
          return { kind: "dead", mode: dead ? "exit" : "stall", detail };
        }
        const parsed = parseReply(line, id);
        if (parsed === null) continue; // not ours yet (e.g. a late ready line)
        if (parsed.kind === "progress") {
          onProgress?.(parsed.progress);
          continue;
        }
        return { kind: "result", result: parsed.result };
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  private async acquire(gen: number, signal?: AbortSignal): Promise<{ ok: true; session: WhisperSession } | { ok: false; failure: WhisperFailure }> {
    if (gen !== this.closeGen) return { ok: false, failure: failure("internal") };
    if (signal?.aborted) return { ok: false, failure: failure("internal") };
    if (this.slot && !this.slot.exited) return { ok: true, session: this.slot };
    this.drop();
    const spawned = this.spawn();
    if (!spawned.ok) return spawned;
    const ready = await waitReady(spawned.session, this.now, this.startMs, signal);
    if (!ready) {
      // A cold-start wait cut by the source's abort closes the helper at once
      // (#859), so this acquire leaves the request chain promptly instead of
      // holding the next source's transcription for WHISPER_START_MS.
      const aborted = signal?.aborted === true;
      const detail = aborted ? undefined : this.recordStderr(spawned.session, "did not become ready");
      spawned.session.close();
      return { ok: false, failure: failure("internal", undefined, detail) };
    }
    this.slot = spawned.session;
    return { ok: true, session: spawned.session };
  }

  private spawn(): { ok: true; session: WhisperSession } | { ok: false; failure: WhisperFailure } {
    const resolved = this.resolveCommand();
    if (!resolved.ok) return resolved;
    const script = this.options.script ?? whisperHelperScript();
    const args = [script, "--parent-pid", String(process.pid), "--download-root", this.downloadRoot()];
    try {
      const session = this.open(resolved.command, args, helperEnv());
      return session ? { ok: true, session } : { ok: false, failure: failure("internal") };
    } catch {
      return { ok: false, failure: failure("internal") };
    }
  }

  /**
   * Where to run the helper. An explicit command (tests) wins, then the
   * development override, then the provisioned environment. There is no bare
   * `python3` fallback: without a provisioned environment the helper reports
   * a typed `env` failure and the runner provisions first.
   */
  private resolveCommand(): { ok: true; command: string } | { ok: false; failure: WhisperFailure } {
    if (this.options.command) return { ok: true, command: this.options.command };
    const override = (process.env.STREAM_CLERIC_WHISPER_PYTHON ?? "").trim();
    if (override) return { ok: true, command: override };
    const provisioned = (this.options.python ?? provisionedWhisperPython)();
    if (provisioned) return { ok: true, command: provisioned };
    return { ok: false, failure: failure("env") };
  }

  private downloadRoot(): string {
    return this.options.downloadRoot ?? whisperModelsRoot();
  }

  /**
   * Put a failing worker's stderr in the app log and return the last useful
   * line for the run's failure detail. stderr is a log channel, so this is the
   * only place it is read; the stdout JSON protocol does not change.
   */
  private recordStderr(session: WhisperSession, reason: string): string | undefined {
    const lines = session.logs
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(-6);
    if (lines.length === 0) return undefined;
    this.log(`whisper helper ${reason}: ${lines.join(" | ").slice(-1000)}`);
    return publicDetail(lines[lines.length - 1] ?? "");
  }

  private drop(): void {
    if (!this.slot) return;
    this.slot.close();
    this.slot = null;
  }
}

type Reply = { kind: "progress"; progress: WhisperProgress } | { kind: "result"; result: WhisperTranscribed | WhisperFailure };

type Attempt = { kind: "result"; result: WhisperTranscribed | WhisperFailure } | { kind: "dead"; mode: "stall" | "exit"; detail?: string };

function parseReply(line: string, id: number): Reply | null {
  let msg: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== "object") return null;
    msg = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (msg.id !== id) return null;
  if (msg.event === "progress") {
    const phase = msg.phase === "model" || msg.phase === "transcribe" ? msg.phase : "transcribe";
    const progress: WhisperProgress = { phase };
    if (typeof msg.doneSec === "number") progress.doneSec = msg.doneSec;
    if (typeof msg.totalSec === "number") progress.totalSec = msg.totalSec;
    return { kind: "progress", progress };
  }
  if (msg.ok === false) return { kind: "result", result: failure(codeOf(msg.code), typeof msg.message === "string" ? msg.message : undefined) };
  if (msg.ok !== true) return null;
  const segments = parseSegments(msg.segments);
  if (!segments) return null;
  return { kind: "result", result: { ok: true, segments } };
}

function parseSegments(value: unknown): ShortlistSegment[] | null {
  if (!Array.isArray(value)) return null;
  const segments: ShortlistSegment[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const row = item as Record<string, unknown>;
    if (typeof row.start !== "number" || typeof row.end !== "number" || typeof row.text !== "string") return null;
    const words: ShortlistWord[] = [];
    if (row.words !== undefined) {
      if (!Array.isArray(row.words)) return null;
      for (const word of row.words) {
        if (!word || typeof word !== "object" || Array.isArray(word)) return null;
        const w = word as Record<string, unknown>;
        if (typeof w.start !== "number" || typeof w.end !== "number" || typeof w.word !== "string") return null;
        words.push({ start: w.start, end: w.end, word: w.word });
      }
    }
    segments.push({ start: row.start, end: row.end, text: row.text, words });
  }
  return segments;
}

function codeOf(value: unknown): WhisperCode {
  return typeof value === "string" && CODES.has(value as WhisperCode) ? (value as WhisperCode) : "internal";
}

function failure(code: WhisperCode, message?: string, detail?: string): WhisperFailure {
  const failureMessage = publicMessage(code, message);
  return detail ? { ok: false, code, message: failureMessage, detail } : { ok: false, code, message: failureMessage };
}

/** One stderr line safe for a user-facing failure detail: no paths, no newlines. */
function publicDetail(line: string): string | undefined {
  const text = line
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[\\/]/g, " ")
    .trim();
  if (!text) return undefined;
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

function publicMessage(code: WhisperCode, message: string | undefined): string {
  const fallback = FIXED[code];
  if (!message) return fallback;
  const text = message.trim();
  if (!text || text.length > 160 || /[\\/]/.test(text) || text.includes("\0")) return fallback;
  return text;
}

export function whisperHelperScript(): string {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? "";
  if (resources) {
    const packaged = path.join(resources, "whisper", "whisper_helper.py");
    try {
      if (fs.existsSync(packaged)) return packaged;
    } catch {
      // The resources directory is unreadable. The checkout path is next.
    }
  }
  const here = helperHere();
  const candidates = [path.resolve(here, "../../../helper/whisper/whisper_helper.py"), path.resolve(here, "../../helper/whisper/whisper_helper.py")];
  return candidates.find((file) => fs.existsSync(file)) ?? candidates[0] ?? "";
}

export function openWhisperProcess(command: string, args: string[], env: NodeJS.ProcessEnv): WhisperSession | null {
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
  let protocolError: WhisperFailure | null = null;
  const push = (line: string) => {
    if (protocolError) return;
    const waiter = waiters.shift();
    if (waiter) {
      waiter(line);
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
      logs.push(line.length > WHISPER_STDERR_TAIL_BYTES ? line.slice(-WHISPER_STDERR_TAIL_BYTES) : line);
      if (logs.length > 40) logs.shift();
      stderr = stderr.slice(index + 1);
      index = stderr.indexOf("\n");
    }
    if (stderr.length > WHISPER_STDERR_TAIL_BYTES) stderr = stderr.slice(-WHISPER_STDERR_TAIL_BYTES);
  });
  const fail = () => {
    if (exited) return;
    exited = true;
    flush();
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
 * Wait for a cold helper's ready line. The abort signal closes the session,
 * which resolves the pending read, so an abandoned acquire releases its place
 * in the single request chain immediately (#859). The in-flight attempt's own
 * abort handling and the single-slot guarantee are unchanged.
 */
function waitReady(session: WhisperSession, now: () => number, startMs: number, signal?: AbortSignal): Promise<boolean> {
  const deadline = now() + startMs;
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (ready: boolean): void => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", onAbort);
      resolve(ready);
    };
    const onAbort = (): void => {
      session.close();
      finish(false);
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    const step = async (): Promise<void> => {
      if (done) return;
      const line = await session.read(Math.min(startMs, Math.max(1, deadline - now())));
      if (done) return;
      if (line == null) {
        finish(false);
        return;
      }
      if (isReady(line)) {
        finish(true);
        return;
      }
      if (now() < deadline) void step();
      else finish(false);
    };
    void step();
  });
}

function isReady(line: string): boolean {
  try {
    const msg = JSON.parse(line) as { event?: unknown; proto?: unknown };
    return msg.event === "ready" && msg.proto === WHISPER_PROTO;
  } catch {
    return false;
  }
}

function exceedsLineCap(text: string): boolean {
  if (text.length <= WHISPER_MAX_LINE_BYTES / 4) return false;
  return Buffer.byteLength(text, "utf8") > WHISPER_MAX_LINE_BYTES;
}

function killChild(child: ChildProcess): void {
  const pid = child.pid;
  if (pid && process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Not a group leader, or already gone.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already exited.
  }
}

/**
 * The job-time helper environment: fully offline. The model is resolved at
 * setup time (`setupTranscription`), so the worker must never reach the
 * network for weights; a missing model is a typed load failure, not a stall.
 */
export function helperEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HF_HUB_DISABLE_TELEMETRY: "1",
    HF_HUB_OFFLINE: "1",
    PYTHONNOUSERSITE: "1",
    PYTHONUTF8: "1",
  };
}

/**
 * The one network path in the feature: the setup-time model fetch. Same
 * environment as the helper but with the offline switch cleared, plus the
 * stored Hugging Face token when there is one. Job-time code never calls this.
 */
export function fetchHelperEnv(token?: string): NodeJS.ProcessEnv {
  const env = helperEnv();
  delete env.HF_HUB_OFFLINE;
  const trimmed = (token ?? "").trim();
  if (trimmed) env.HF_TOKEN = trimmed;
  return env;
}

function helperHere(): string {
  if (typeof __dirname === "string") return __dirname;
  return path.dirname(fileURLToPath(import.meta.url));
}
