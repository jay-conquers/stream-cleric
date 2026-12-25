import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it } from "vitest";
import { fetchWhisperModel, fetchModelArgs, WHISPER_FETCH_TIMEOUT_MS } from "../src/main/highlights/whisper-fetch";

/** One fake child process: tests drive its stdout, stderr, and close. */
class FakeChild extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  killed = false;
  kill(): boolean {
    this.killed = true;
    return true;
  }
  emitClose(code: number | null): void {
    this.emit("close", code);
  }
}

function fakeSpawn(child: FakeChild | null, seen: { command?: string; args?: string[]; env?: NodeJS.ProcessEnv } = {}) {
  return (command: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess => {
    seen.command = command;
    seen.args = args;
    seen.env = env;
    return child as unknown as ChildProcess;
  };
}

describe("whisper model fetch", () => {
  it("spawns the helper in fetch mode on the provisioned interpreter, without the offline switch", async () => {
    const child = new FakeChild();
    const seen: { command?: string; args?: string[]; env?: NodeJS.ProcessEnv } = {};
    const messages: string[] = [];
    const pending = fetchWhisperModel({
      python: "/provisioned/env/python3",
      model: "base",
      downloadRoot: "/models",
      token: "hf_test",
      script: "/helper/whisper_helper.py",
      spawnImpl: fakeSpawn(child, seen),
      onProgress: (message) => messages.push(message),
    });
    child.stdout.emit("data", Buffer.from('{"event":"progress","phase":"model"}\n{"event":"done"}\n'));
    child.emitClose(0);
    expect(await pending).toEqual({ ok: true });
    expect(seen.command).toBe("/provisioned/env/python3");
    expect(seen.args).toEqual(["/helper/whisper_helper.py", "--fetch-model", "base", "--download-root", "/models", "--parent-pid", String(process.pid)]);
    expect(seen.env?.HF_HUB_OFFLINE).toBeUndefined();
    expect(seen.env?.HF_HUB_DISABLE_TELEMETRY).toBe("1");
    expect(seen.env?.HF_TOKEN).toBe("hf_test");
    expect(messages).toEqual(["Downloading the transcription model…"]);
  });

  it("answers anonymous when no token is stored", async () => {
    const child = new FakeChild();
    const seen: { env?: NodeJS.ProcessEnv } = {};
    const pending = fetchWhisperModel({
      python: "/python",
      model: "small",
      downloadRoot: "/models",
      script: "/helper.py",
      spawnImpl: fakeSpawn(child, seen),
    });
    child.stdout.emit("data", Buffer.from('{"event":"done"}\n'));
    child.emitClose(0);
    await pending;
    expect(seen.env?.HF_TOKEN).toBeUndefined();
  });

  it("needs both the done line and exit 0 to call the fetch good", async () => {
    const child = new FakeChild();
    const pending = fetchWhisperModel({
      python: "/python",
      model: "small",
      downloadRoot: "/models",
      script: "/helper.py",
      spawnImpl: fakeSpawn(child),
    });
    child.emitClose(0);
    expect(await pending).toMatchObject({ ok: false });

    const second = new FakeChild();
    const again = fetchWhisperModel({
      python: "/python",
      model: "small",
      downloadRoot: "/models",
      script: "/helper.py",
      spawnImpl: fakeSpawn(second),
    });
    second.stdout.emit("data", Buffer.from('{"event":"done"}\n'));
    second.emitClose(1);
    expect(await again).toMatchObject({ ok: false });
  });

  it("turns a failed fetch into a plain sentence with the last stderr line, path-free", async () => {
    const child = new FakeChild();
    const pending = fetchWhisperModel({
      python: "/python",
      model: "small",
      downloadRoot: "/models",
      script: "/helper.py",
      spawnImpl: fakeSpawn(child),
    });
    child.stderr.emit("data", Buffer.from("model fetch failed: ConnectionError: /models/x stalled\n"));
    child.emitClose(1);
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("could not be downloaded");
      expect(result.message).toContain("ConnectionError");
      expect(result.message).not.toContain("/models");
    }
  });

  it("never echoes the stored token back in a failure sentence", async () => {
    const child = new FakeChild();
    const pending = fetchWhisperModel({
      python: "/python",
      model: "small",
      downloadRoot: "/models",
      token: "hf_secret_value",
      script: "/helper.py",
      spawnImpl: fakeSpawn(child),
    });
    child.stderr.emit("data", Buffer.from("model fetch failed: HTTPError 401 for token hf_secret_value\n"));
    child.emitClose(1);
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).not.toContain("hf_secret_value");
      expect(result.message).toContain("[redacted]");
    }
  });

  it("kills a fetch that outlasts the stall budget", async () => {
    const child = new FakeChild();
    const pending = fetchWhisperModel({
      python: "/python",
      model: "small",
      downloadRoot: "/models",
      script: "/helper.py",
      spawnImpl: fakeSpawn(child),
      timeoutMs: 5,
    });
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("took too long");
    expect(child.killed).toBe(true);
    expect(WHISPER_FETCH_TIMEOUT_MS).toBeGreaterThan(60_000);
  });

  it("refuses when the process cannot be opened at all", async () => {
    const result = await fetchWhisperModel({
      python: "/python",
      model: "small",
      downloadRoot: "/models",
      script: "/helper.py",
      spawnImpl: () => {
        throw new Error("spawn failed");
      },
    });
    expect(result).toMatchObject({ ok: false });
    expect(await fetchWhisperModel({ python: "/python", model: "small", downloadRoot: "/models", script: "/helper.py", spawnImpl: () => null })).toMatchObject({ ok: false });
  });

  it("builds the fetch arguments in one place", () => {
    expect(fetchModelArgs({ script: "/h.py", model: "small", downloadRoot: "/m" })).toEqual(["/h.py", "--fetch-model", "small", "--download-root", "/m", "--parent-pid", String(process.pid)]);
  });
});
