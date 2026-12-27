// #838 — the per-source signal reaches the ffprobe probe and the tools
// download, and two overlapping tool installs stage in private directories.
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MediaRunner } from "../src/main/highlights/media";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-media-abort-"));
  dirs.push(dir);
  return dir;
}

/** A child process that closes after its normal delay, or at once when killed. */
class SlowChild extends EventEmitter {
  readonly stderr = new EventEmitter();
  readonly stdout = new EventEmitter();
  readonly pid = undefined;
  private timer: ReturnType<typeof setTimeout>;

  constructor(delayMs = 250) {
    super();
    this.timer = setTimeout(() => this.emit("close", 0), delayMs);
  }

  kill(): boolean {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.emit("close", null), 0);
    return true;
  }
}

function installFakeTools(root: string): void {
  fs.mkdirSync(root, { recursive: true });
  for (const name of ["ffmpeg", "ffprobe"]) fs.writeFileSync(path.join(root, name), "fake");
}

function stagingDirs(root: string): string[] {
  const base = `${path.basename(root)}.staging`;
  return fs.readdirSync(path.dirname(root)).filter((name) => name === base || name.startsWith(`${base}-`));
}

describe("#838 media signal and per-attempt staging", () => {
  it("aborts a wedged ffprobe promptly when the per-source signal fires", async () => {
    const root = path.join(tempDir(), "ffmpeg");
    installFakeTools(root);
    const runner = new MediaRunner({
      root,
      spawnImpl: (() => new SlowChild(250) as never) as never,
    });
    const controller = new AbortController();
    const startedAt = Date.now();
    setTimeout(() => controller.abort(), 20);
    const result = await runner.probe("/tmp/recording.mp4", { signal: controller.signal });
    expect(Date.now() - startedAt).toBeLessThan(150);
    expect(result).toMatchObject({ ok: false, code: "cancel" });
  });

  it("gives two overlapping ensureTools attempts different staging directories", async () => {
    const root = path.join(tempDir(), "ffmpeg");
    const fetchImpl: typeof fetch = (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
    const runner = new MediaRunner({ root, fetchImpl });
    const first = new AbortController();
    const second = new AbortController();
    const one = runner.ensureTools(first.signal);
    const two = runner.ensureTools(second.signal);
    // Both attempts reach their staging setup before their first fetch await.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(new Set(stagingDirs(root)).size).toBe(2);

    first.abort();
    second.abort();
    // New code settles promptly. On base the fetch ignores the signal, so the
    // race lets the test reach its assertions without waiting forever.
    await Promise.race([
      Promise.allSettled([one, two]),
      new Promise((resolve) => setTimeout(resolve, 100)),
    ]);
  });
});
