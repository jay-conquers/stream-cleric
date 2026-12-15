import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PiperPool, type PiperSession, type PiperVoiceSpec } from "../src/main/tts/piper-pool";

const wav = Buffer.alloc(64, 1);
wav.write("RIFF", 0);

function spec(modelPath: string): PiperVoiceSpec {
  return { bin: "/opt/piper/piper", modelPath, lengthScale: 1, noiseScale: 0.3, noiseW: 0.3, sentenceSilence: 0.2 };
}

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
