import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PiperPool, type PiperSession, type PiperVoiceSpec } from "../src/main/tts/piper-pool";

const wav = Buffer.alloc(64, 1);
wav.write("RIFF", 0);

function spec(modelPath: string): PiperVoiceSpec {
  return { bin: "/opt/piper/piper", modelPath, lengthScale: 1, noiseScale: 0.3, noiseW: 0.3, sentenceSilence: 0.2 };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Piper voice pool", () => {
  it("keeps one model warm and switches speakers without opening it again", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-piper-"));
    const model = path.join(dir, "voice.onnx");
    fs.writeFileSync(model, "model");
    fs.writeFileSync(`${model}.json`, JSON.stringify({ speaker_id_map: { obadiah: 3, alan: 7 } }));
    const opened: string[][] = [];
    const sessions: FakeSession[] = [];
    const pool = new PiperPool((bin, args) => {
      opened.push([bin, ...args]);
      const session = new FakeSession();
      sessions.push(session);
      return session;
    }, () => 1_000, 2);
    const first = await pool.speak({ ...spec(model), text: "Good evening.", speaker: "Obadiah" });
    const second = await pool.speak({ ...spec(model), text: "Hello.", speaker: "alan" });
    expect("wav" in first && first.wav.equals(wav)).toBe(true);
    expect("wav" in second && second.wav.equals(wav)).toBe(true);
    expect(opened).toHaveLength(1);
    expect(sessions[0]?.payloads.map((item) => item.speaker_id)).toEqual([3, 7]);
    await expect(pool.speak({ ...spec(model), text: "nope", speaker: "nobody" })).resolves.toEqual({
      error: "That voice has no speaker named nobody.",
    });
    expect(opened).toHaveLength(1);
    pool.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("stops the least recently used model when the cap is full", async () => {
    let now = 1_000;
    const closed: string[] = [];
    const pool = new PiperPool((_bin, args) => {
      const model = args[args.indexOf("--model") + 1] ?? "";
      return {
        write() {},
        read() {
          return Promise.resolve("");
        },
        close() {
          closed.push(model);
        },
      } satisfies PiperSession;
    }, () => now, 2);
    pool.warm(spec("/voices/a.onnx"));
    now = 2_000;
    pool.warm(spec("/voices/b.onnx"));
    now = 3_000;
    pool.warm(spec("/voices/c.onnx"));
    expect(closed).toEqual(["/voices/a.onnx"]);
    expect(pool.size()).toBe(2);
    now = 200_000;
    pool.warm(spec("/voices/b.onnx"));
    now = 3_000 + 10 * 60 * 1000 + 1;
    pool.warm(spec("/voices/b.onnx"));
    expect(closed).toContain("/voices/c.onnx");
    expect(closed).not.toContain("/voices/b.onnx");
    pool.close();
  });

  it("stops a warm voice after the idle deadline with no further pool calls, and activity re-arms it", () => {
    vi.useFakeTimers();
    let now = 0;
    const closed: string[] = [];
    const pool = new PiperPool((_bin, args) => {
      const model = args[args.indexOf("--model") + 1] ?? "";
      return {
        write() {},
        read() {
          return Promise.resolve("");
        },
        close() {
          closed.push(model);
        },
      } satisfies PiperSession;
    }, () => now, 3, 1_000);
    const advance = (ms: number) => {
      now += ms;
      vi.advanceTimersByTime(ms);
    };
    pool.warm(spec("/voices/a.onnx"));
    advance(600);
    pool.warm(spec("/voices/a.onnx"));
    advance(600);
    expect(closed).toEqual([]);
    expect(pool.size()).toBe(1);
    advance(401);
    expect(closed).toEqual(["/voices/a.onnx"]);
    expect(pool.size()).toBe(0);
    pool.close();
  });

  it("does not sweep or evict a voice while a synthesis is in flight", async () => {
    let now = 0;
    const closed: string[] = [];
    let releaseRead: (line: string | null) => void = () => undefined;
    const pool = new PiperPool((_bin, args) => {
      const model = args[args.indexOf("--model") + 1] ?? "";
      return {
        write(line: string) {
          const payload = JSON.parse(line) as { output_file?: string };
          if (payload.output_file) fs.writeFileSync(payload.output_file, wav);
        },
        read() {
          return new Promise<string | null>((resolve) => {
            releaseRead = resolve;
          });
        },
        close() {
          closed.push(model);
        },
      } satisfies PiperSession;
    }, () => now, 2, 1_000);
    const pending = pool.speak({ ...spec("/voices/a.onnx"), text: "hello", speaker: "" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    now = 5_000;
    pool.warm(spec("/voices/b.onnx"));
    pool.warm(spec("/voices/c.onnx"));
    expect(closed).toEqual(["/voices/b.onnx"]);
    expect(pool.size()).toBe(2);
    releaseRead("spoken");
    const result = await pending;
    expect("wav" in result && result.wav.equals(wav)).toBe(true);
    now = 10_000;
    pool.warm(spec("/voices/b.onnx"));
    expect(closed).toContain("/voices/a.onnx");
    pool.close();
  });

  it("removes the temp wav when a synthesis times out, and never reuses an output name across slots", async () => {
    const deadOutputs: string[] = [];
    const dead = new PiperPool(() => ({
      write(line: string) {
        const payload = JSON.parse(line) as { output_file?: string };
        if (payload.output_file) {
          deadOutputs.push(payload.output_file);
          fs.writeFileSync(payload.output_file, Buffer.alloc(8));
        }
      },
      read() {
        return Promise.resolve(null);
      },
      close() {},
    }), () => 42, 3);
    await expect(dead.speak({ ...spec("/voices/a.onnx"), text: "hello", speaker: "" })).resolves.toEqual({ error: "unavailable" });
    expect(deadOutputs).toHaveLength(1);
    expect(fs.existsSync(deadOutputs[0] ?? "")).toBe(false);
    dead.close();

    const liveOutputs: string[] = [];
    const live = new PiperPool(() => ({
      write(line: string) {
        const payload = JSON.parse(line) as { output_file?: string };
        if (payload.output_file) {
          liveOutputs.push(payload.output_file);
          fs.writeFileSync(payload.output_file, wav);
        }
      },
      read() {
        return Promise.resolve("spoken");
      },
      close() {},
    }), () => 42, 3);
    await live.speak({ ...spec("/voices/a.onnx"), text: "one", speaker: "" });
    await live.speak({ ...spec("/voices/b.onnx"), text: "two", speaker: "" });
    expect(liveOutputs).toHaveLength(2);
    expect(liveOutputs[0]).not.toBe(liveOutputs[1]);
    live.close();
  });

  it("closes every slot even when one slot's close throws, in close() and in an idle sweep", () => {
    let now = 1_000;
    const closed: string[] = [];
    const pool = new PiperPool((_bin, args) => {
      const model = args[args.indexOf("--model") + 1] ?? "";
      return {
        write() {},
        read() {
          return Promise.resolve("");
        },
        close() {
          if (model.endsWith("bad.onnx")) throw new Error("kill EINVAL");
          closed.push(model);
        },
      } satisfies PiperSession;
    }, () => now, 3, 1_000);
    pool.warm(spec("/voices/bad.onnx"));
    pool.warm(spec("/voices/good.onnx"));
    expect(() => pool.close()).not.toThrow();
    expect(closed).toEqual(["/voices/good.onnx"]);
    expect(pool.size()).toBe(0);

    const swept: string[] = [];
    const sweepPool = new PiperPool((_bin, args) => {
      const model = args[args.indexOf("--model") + 1] ?? "";
      return {
        write() {},
        read() {
          return Promise.resolve("");
        },
        close() {
          if (model.endsWith("bad.onnx")) throw new Error("kill EINVAL");
          swept.push(model);
        },
      } satisfies PiperSession;
    }, () => now, 3, 1_000);
    sweepPool.warm(spec("/voices/bad.onnx"));
    sweepPool.warm(spec("/voices/good.onnx"));
    now += 1_000;
    // The next warm triggers sweep(): both idle slots must be retired even
    // though the first one's close throws.
    sweepPool.warm(spec("/voices/good.onnx"));
    expect(swept).toEqual(["/voices/good.onnx"]);
    expect(sweepPool.size()).toBe(1);
    sweepPool.close();
  });

  it("does not reopen a voice after close", async () => {
    const pool = new PiperPool(() => ({
      write() {},
      read() {
        return Promise.resolve("");
      },
      close() {},
    }), () => 1, 3);
    pool.warm(spec("/voices/a.onnx"));
    expect(pool.size()).toBe(1);
    pool.close();
    await expect(pool.speak({ ...spec("/voices/a.onnx"), text: "hello", speaker: "" })).resolves.toEqual({ error: "unavailable" });
    expect(pool.size()).toBe(0);
  });
});

class FakeSession implements PiperSession {
  readonly payloads: Array<{ speaker_id?: number; output_file?: string; text?: string }> = [];

  write(line: string): void {
    const payload = JSON.parse(line) as { speaker_id?: number; output_file?: string; text?: string };
    this.payloads.push(payload);
    if (payload.output_file) fs.writeFileSync(payload.output_file, wav);
  }

  read(): Promise<string | null> {
    return Promise.resolve("spoken");
  }

  close(): void {}
}
