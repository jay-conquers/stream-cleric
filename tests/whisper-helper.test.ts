import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchHelperEnv,
  helperEnv,
  WhisperHelper,
  openWhisperProcess,
  whisperHelperScript,
  type WhisperProgress,
  type WhisperSession,
} from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-whisper-"));
  dirs.push(dir);
  return dir;
}

const SEGMENTS = [
  { start: 0, end: 1.2, text: "hello there", words: [{ start: 0, end: 0.5, word: "hello" }, { start: 0.5, end: 1.2, word: "there" }] },
];

/** A scripted session: emits ready, then answers transcribe with fixed segments. */
class Scripted implements WhisperSession {
  readonly logs: string[] = [];
  readonly pid = null;
  exited = false;
  closed = false;
  private lines: string[] = [];
  private waiters: Array<(line: string | null) => void> = [];

  constructor(private readonly mode: "ok" | "die" | "badreply" | "model" | "stall" | "progress" = "ok") {
    if (mode === "die") {
      this.exited = true;
      return;
    }
    this.lines.push(JSON.stringify({ event: "ready", proto: 1 }));
  }

  write(line: string): void {
    const msg = JSON.parse(line) as { id?: number; op?: string };
    if (this.mode === "die") {
      this.exited = true;
      this.push(null);
      return;
    }
    if (this.mode === "stall") {
      // Never answers: the read eventually times out (a stall), not an exit.
      return;
    }
    if (this.mode === "model") {
      // A real helper reports the typed failure and stays alive for the next
      // line, which is exactly how a failed attempt's process state survives.
      this.push(JSON.stringify({ id: msg.id, ok: false, code: "model", message: "The transcription model could not be loaded from this computer." }));
      return;
    }
    if (this.mode === "badreply") {
      this.push(JSON.stringify({ id: (msg.id ?? 0) + 100, ok: true, segments: [] }));
      this.push(JSON.stringify({ id: msg.id, ok: true, segments: SEGMENTS }));
      return;
    }
    if (this.mode === "progress") {
      this.push(JSON.stringify({ id: msg.id, event: "progress", phase: "model" }));
      this.push(JSON.stringify({ id: msg.id, event: "progress", phase: "transcribe", doneSec: 12.5, totalSec: 30 }));
      this.push(JSON.stringify({ id: msg.id, ok: true, segments: SEGMENTS }));
      return;
    }
    this.push(JSON.stringify({ id: msg.id, event: "progress", phase: "model" }));
    this.push(JSON.stringify({ id: msg.id, ok: true, segments: SEGMENTS }));
  }

  read(timeoutMs: number): Promise<string | null> {
    if (this.lines.length > 0) return Promise.resolve(this.lines.shift() ?? null);
    if (this.exited) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const at = this.waiters.indexOf(finish);
        if (at >= 0) this.waiters.splice(at, 1);
        resolve(null);
      }, Math.max(1, timeoutMs));
      const finish = (line: string | null) => {
        clearTimeout(timer);
        resolve(line);
      };
      this.waiters.push(finish);
    });
  }

  close(): void {
    this.closed = true;
    this.exited = true;
    for (const waiter of this.waiters.splice(0)) waiter(null);
  }

  private push(line: string | null): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(line);
    else if (line != null) this.lines.push(line);
  }
}

function waitDead(pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      try {
        process.kill(pid, 0);
        if (Date.now() - started > 2_000) resolve(false);
        else setTimeout(tick, 20);
      } catch {
        resolve(true);
      }
    };
    tick();
  });
}

describe("whisper helper", () => {
  it("routes a reply by id and returns word-level segments, forwarding progress", async () => {
    const helper = new WhisperHelper({ command: "/fake/python", open: () => new Scripted("ok") });
    const progress: string[] = [];
    const result = await helper.transcribe({ audio: "/tmp/audio.wav", model: "small" }, (p) => progress.push(p.phase));
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.segments).toEqual(SEGMENTS);
    expect(progress).toEqual(["model"]);
    helper.close();
  });

  it("fails the pending request with a protocol failure when a reply line is too long", async () => {
    const dir = tempDir();
    const script = path.join(dir, "flooding-whisper.mjs");
    fs.writeFileSync(
      script,
      [
        'process.stdout.write(JSON.stringify({ event: "ready", proto: 1 }) + "\\n");',
        'process.stdin.on("data", () => { process.stdout.write("x".repeat(2 * 1024 * 1024) + "\\n"); });',
      ].join("\n"),
    );
    let pid = 0;
    const helper = new WhisperHelper({
      command: process.execPath,
      script,
      open: (command, args, env) => {
        const session = openWhisperProcess(command, args, env);
        pid = session?.pid ?? 0;
        return session;
      },
    });
    const result = await helper.transcribe({ audio: "/tmp/audio.wav", model: "small" });
    expect(result).toMatchObject({ ok: false, code: "protocol" });
    expect(pid).toBeGreaterThan(0);
    await expect(waitDead(pid)).resolves.toBe(true);
    helper.close();
  });

  it("fails the pending request when the helper exits mid-request", async () => {
    const helper = new WhisperHelper({ command: "/fake/python", open: () => new Scripted("die") });
    const result = await helper.transcribe({ audio: "/tmp/audio.wav", model: "small" });
    expect(result).toMatchObject({ ok: false, code: "internal" });
    helper.close();
  });

  it("logs a failed worker's stderr and carries it as the failure detail", async () => {
    const session = new Scripted("die");
    session.logs.push("model load failed: TypeError: open() got an unexpected keyword argument 'metadata_errors'");
    const logged: string[] = [];
    const helper = new WhisperHelper({ command: "/fake/python", open: () => session, log: (message) => logged.push(message) });
    const result = await helper.transcribe({ audio: "/tmp/audio.wav", model: "small" });
    expect(result).toMatchObject({ ok: false, code: "internal" });
    expect(logged.join("\n")).toContain("metadata_errors");
    expect(result.ok === false && result.detail).toContain("TypeError");
    helper.close();
  });

  it("ignores replies whose id does not match and keeps reading", async () => {
    // A wrong-id reply arrives first; the client ignores it and resolves the correct-id reply that follows.
    const helper = new WhisperHelper({ command: "/fake/python", open: () => new Scripted("badreply") });
    const result = await helper.transcribe({ audio: "/tmp/audio.wav", model: "small" });
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.segments).toEqual(SEGMENTS);
    helper.close();
  });

  it("drops a worker that reported a failed transcribe, so Retry starts fresh", async () => {
    // The interrupted first run can wedge the Python process (its imported
    // faster-whisper / Hugging Face state), while a new process recovers. A
    // retry used to reuse the live-but-wedged worker and fail again until the
    // whole app restarted (#465).
    let opened = 0;
    const wedged = new Scripted("model");
    const helper = new WhisperHelper({
      command: "/fake/python",
      open: () => {
        opened += 1;
        return opened === 1 ? wedged : new Scripted("ok");
      },
    });
    const first = await helper.transcribe({ audio: "/tmp/a.wav", model: "small" });
    expect(first).toMatchObject({ ok: false, code: "model" });
    // The failed process is closed, not kept for the next attempt.
    expect(wedged.closed).toBe(true);
    const second = await helper.transcribe({ audio: "/tmp/a.wav", model: "small" });
    expect(second).toMatchObject({ ok: true });
    expect(opened).toBe(2);
    helper.close();
  });

  it("respawns once and returns the second session's result when the first stalls", async () => {
    let opened = 0;
    const helper = new WhisperHelper({
      command: "/fake/python",
      livenessMs: 20,
      open: () => {
        opened += 1;
        return opened === 1 ? new Scripted("stall") : new Scripted("ok");
      },
    });
    const result = await helper.transcribe({ audio: "/tmp/a.wav", model: "small" });
    expect(result).toMatchObject({ ok: true });
    expect(opened).toBe(2);
    helper.close();
  });

  it("returns the stalled failure when both attempts stall", async () => {
    let opened = 0;
    const helper = new WhisperHelper({
      command: "/fake/python",
      livenessMs: 20,
      open: () => {
        opened += 1;
        return new Scripted("stall");
      },
    });
    const result = await helper.transcribe({ audio: "/tmp/a.wav", model: "small" });
    expect(result).toMatchObject({ ok: false, code: "stalled" });
    expect(result.ok === false && result.message).toBe("The transcription helper stopped answering.");
    expect(opened).toBe(2);
    helper.close();
  });

  it("does not retry a typed helper error internally", async () => {
    let opened = 0;
    const helper = new WhisperHelper({
      command: "/fake/python",
      open: () => {
        opened += 1;
        return new Scripted("model");
      },
    });
    const result = await helper.transcribe({ audio: "/tmp/a.wav", model: "small" });
    expect(result).toMatchObject({ ok: false, code: "model" });
    expect(opened).toBe(1);
    helper.close();
  });

  it("forwards doneSec and totalSec on progress lines", async () => {
    const session = new Scripted("progress");
    const helper = new WhisperHelper({ command: "/fake/python", open: () => session });
    const progress: WhisperProgress[] = [];
    await helper.transcribe({ audio: "/tmp/a.wav", model: "small" }, (p) => progress.push(p));
    expect(progress.some((p) => p.phase === "transcribe" && p.doneSec === 12.5 && p.totalSec === 30)).toBe(true);
    helper.close();
  });

  it("serializes requests on one helper and reuses the session", async () => {
    let opened = 0;
    const session = new Scripted("ok");
    const helper = new WhisperHelper({
      command: "/fake/python",
      open: () => {
        opened += 1;
        return session;
      },
    });
    await helper.transcribe({ audio: "/tmp/a.wav", model: "small" });
    await helper.transcribe({ audio: "/tmp/b.wav", model: "base" });
    expect(opened).toBe(1);
    expect(session.closed).toBe(false);
    helper.close();
    expect(session.closed).toBe(true);
  });

  it("refuses a non-model name without spawning", () => {
    let opened = 0;
    const helper = new WhisperHelper({
      open: () => {
        opened += 1;
        return new Scripted("ok");
      },
    });
    void helper.transcribe({ audio: "/tmp/a.wav", model: "huge" });
    expect(opened).toBe(0);
    helper.close();
  });

  it("closes the session when a transcription request's signal aborts", async () => {
    let closed = false;
    let resolveRead: ((line: string | null) => void) | null = null;
    let readySent = false;
    const session: WhisperSession = {
      logs: [],
      pid: null,
      exited: false,
      protocolError: null,
      write() {},
      read() {
        if (!readySent) {
          readySent = true;
          return Promise.resolve(JSON.stringify({ event: "ready", proto: 1 }));
        }
        return new Promise<string | null>((resolve) => {
          resolveRead = resolve;
        });
      },
      close() {
        closed = true;
        resolveRead?.(null);
      },
    };
    const helper = new WhisperHelper({ command: "/fake/python", open: () => session });
    const controller = new AbortController();
    const pending = helper.transcribe({ audio: "/tmp/a.wav", model: "small" }, undefined, controller.signal);
    // Let it acquire the session, send the request, and settle into the read.
    for (let i = 0; i < 50 && resolveRead == null; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(resolveRead).not.toBeNull();
    controller.abort();
    const result = await pending;
    expect(result).toMatchObject({ ok: false });
    expect(closed).toBe(true);
  });

  // #859: a cold start cut by the source's abort releases the single request
  // chain at once, so the next source's transcription does not queue behind it
  // for up to WHISPER_START_MS.
  it("aborts a cold-start ready wait promptly and lets the next acquire proceed", async () => {
    let coldReadStarted = false;
    let coldClosed = false;
    let coldTimer: ReturnType<typeof setTimeout> | null = null;
    let resolveCold: ((line: string | null) => void) | null = null;
    const cold: WhisperSession = {
      logs: [],
      pid: null,
      exited: false,
      protocolError: null,
      write() {},
      read(timeoutMs: number) {
        coldReadStarted = true;
        return new Promise<string | null>((resolve) => {
          resolveCold = resolve;
          coldTimer = setTimeout(() => resolve(null), Math.max(1, timeoutMs));
        });
      },
      close() {
        coldClosed = true;
        if (coldTimer) clearTimeout(coldTimer);
        resolveCold?.(null);
      },
    };
    let opened = 0;
    const helper = new WhisperHelper({
      command: "/fake/python",
      startMs: 2_000,
      open: () => {
        opened += 1;
        return opened === 1 ? cold : new Scripted("ok");
      },
    });
    const controller = new AbortController();
    const pending = helper.transcribe({ audio: "/tmp/a.wav", model: "small" }, undefined, controller.signal);
    for (let i = 0; i < 100 && !coldReadStarted; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(coldReadStarted).toBe(true);

    const startedAt = Date.now();
    controller.abort();
    const aborted = await pending;
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(aborted).toMatchObject({ ok: false });
    expect(coldClosed).toBe(true);

    // The chain is free: the next request acquires a fresh ready session.
    const next = await helper.transcribe({ audio: "/tmp/b.wav", model: "small" });
    expect(next).toMatchObject({ ok: true });
    helper.close();
  });

  it("points at the packaged whisper helper and runs the python protocol tests", () => {
    expect(fs.existsSync(whisperHelperScript())).toBe(true);
    const protocol = spawnSync("python3", ["helper/whisper/tests/test_protocol.py"], { encoding: "utf8" });
    expect(protocol.status, `${protocol.stdout}\n${protocol.stderr}`).toBe(0);
    const errors = spawnSync("python3", ["helper/whisper/tests/test_errors.py"], { encoding: "utf8" });
    expect(errors.status, `${errors.stdout}\n${errors.stderr}`).toBe(0);
    // The behavioural offline test: a stub faster_whisper records the kwargs
    // the script actually passed, so `local_files_only` is covered by what ran.
    const offline = spawnSync("python3", ["helper/whisper/tests/test_offline.py"], { encoding: "utf8" });
    expect(offline.status, `${offline.stdout}\n${offline.stderr}`).toBe(0);
  });
});

describe("whisper helper environment", () => {
  it("runs the job-time helper fully offline", () => {
    const env = helperEnv();
    expect(env.HF_HUB_OFFLINE).toBe("1");
    expect(env.HF_HUB_DISABLE_TELEMETRY).toBe("1");
  });

  it("clears the offline switch for the setup-time fetch and adds only a stored token", () => {
    const anonymous = fetchHelperEnv();
    expect(anonymous.HF_HUB_OFFLINE).toBeUndefined();
    expect(anonymous.HF_HUB_DISABLE_TELEMETRY).toBe("1");
    const withToken = fetchHelperEnv("  hf_example  ");
    expect(withToken.HF_HUB_OFFLINE).toBeUndefined();
    expect(withToken.HF_TOKEN).toBe("hf_example");
    // The helper environment is not mutated by building a fetch one.
    expect(helperEnv().HF_HUB_OFFLINE).toBe("1");
  });
});

describe("whisper interpreter resolution", () => {
  const originalOverride = process.env.STREAM_CLERIC_WHISPER_PYTHON;

  afterEach(() => {
    if (originalOverride === undefined) delete process.env.STREAM_CLERIC_WHISPER_PYTHON;
    else process.env.STREAM_CLERIC_WHISPER_PYTHON = originalOverride;
  });

  it("prefers the STREAM_CLERIC_WHISPER_PYTHON override over a provisioned environment", async () => {
    process.env.STREAM_CLERIC_WHISPER_PYTHON = "/override/python3";
    let opened = "";
    const helper = new WhisperHelper({
      python: () => "/provisioned/env/python3",
      open: (command) => {
        opened = command;
        return new Scripted("ok");
      },
    });
    const result = await helper.transcribe({ audio: "/tmp/a.wav", model: "small" });
    expect(result).toMatchObject({ ok: true });
    expect(opened).toBe("/override/python3");
    helper.close();
  });

  it("uses the provisioned environment when no override is set", async () => {
    delete process.env.STREAM_CLERIC_WHISPER_PYTHON;
    let opened = "";
    const helper = new WhisperHelper({
      python: () => "/provisioned/env/python3",
      open: (command) => {
        opened = command;
        return new Scripted("ok");
      },
    });
    await helper.transcribe({ audio: "/tmp/a.wav", model: "small" });
    expect(opened).toBe("/provisioned/env/python3");
    helper.close();
  });

  it("reports a typed environment failure instead of falling back to a system python", async () => {
    delete process.env.STREAM_CLERIC_WHISPER_PYTHON;
    let opened = 0;
    const helper = new WhisperHelper({
      python: () => null,
      open: () => {
        opened += 1;
        return new Scripted("ok");
      },
    });
    const result = await helper.transcribe({ audio: "/tmp/a.wav", model: "small" });
    expect(result).toMatchObject({ ok: false, code: "env" });
    expect(result.ok === false && result.message).toMatch(/not installed/i);
    expect(opened).toBe(0);
    helper.close();
  });
});
