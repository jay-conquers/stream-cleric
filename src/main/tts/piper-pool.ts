/**
 * Warm Piper processes, one per voice model.
 *
 * Piper 2023.11.14-2 loads the ONNX file once at process start, then reads
 * JSON lines ({ text, speaker_id, output_file }) until stdin closes. A
 * different speaker in that same model is another line, not another load.
 * A different .onnx file is another process.
 *
 * The cap is 3. A medium Piper voice is often 60–80 MB on disk. The process
 * holds the model, onnxruntime, and espeak data, commonly about 150–400 MB
 * resident. Three warm voices are therefore about 0.5–1.2 GB. Idle voices
 * are stopped after 10 minutes.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSpeakerMap, speakerIdForName } from "../../shared/tts-builtin";

export const PIPER_POOL_CAP = 3;
export const PIPER_IDLE_MS = 10 * 60 * 1000;

export interface PiperVoiceSpec {
  bin: string;
  modelPath: string;
  lengthScale: number;
  noiseScale: number;
  noiseW: number;
  sentenceSilence: number;
}

export interface PiperRequest extends PiperVoiceSpec {
  text: string;
  /** Speaker name from the model's speaker_id_map. Empty uses the model's default. */
  speaker: string;
}

export interface PiperSession {
  write(line: string): void;
  /** The next stdout line, or null when the process closes or the wait expires. */
  read(timeoutMs: number): Promise<string | null>;
  close(): void;
}

export type PiperSessionOpener = (bin: string, args: string[]) => PiperSession | null;

interface Slot {
  key: string;
  modelPath: string;
  session: PiperSession;
  usedAt: number;
  tail: Promise<void>;
  seq: number;
}

/** Keeps recently used Piper models loaded. Speaker changes do not reload them. */
export class PiperPool {
  private slots: Slot[] = [];

  constructor(
    private readonly open: PiperSessionOpener = openPiperProcess,
    private readonly now: () => number = () => Date.now(),
    private readonly cap = PIPER_POOL_CAP,
    private readonly idleMs = PIPER_IDLE_MS,
  ) {}

  /** Start a model before the line that needs it, so a later switch does not pay the load. */
  warm(spec: PiperVoiceSpec): void {
    this.sweep();
    this.slot(spec);
  }

  /**
   * Synthesize on the warm process for this model.
   * `unavailable` means the caller should start a one-shot Piper instead.
   */
  async speak(request: PiperRequest, timeoutMs = 30_000): Promise<{ wav: Buffer } | { error: string }> {
    this.sweep();
    const speakerId = speakerFor(request.modelPath, request.speaker);
    if (typeof speakerId === "string") return { error: speakerId };
    const slot = this.slot(request);
    if (!slot) return { error: "unavailable" };
    const output = path.join(os.tmpdir(), `stream-cleric-tts-${process.pid}-${this.now()}-${slot.seq}.wav`);
    slot.seq += 1;
    slot.usedAt = this.now();
    const payload: Record<string, unknown> = { text: request.text, output_file: output };
    if (speakerId != null) payload.speaker_id = speakerId;
    else if (request.speaker.trim()) payload.speaker = request.speaker.trim();
    const chain = slot.tail.then(async () => {
      slot.session.write(`${JSON.stringify(payload)}\n`);
      const line = await slot.session.read(timeoutMs);
      if (line == null) {
        this.drop(slot);
        return { error: "unavailable" as const };
      }
      try {
        const wav = await fs.promises.readFile(output);
        if (wav.length < 44) return { error: "Piper did not write audio." };
        return { wav };
      } catch {
        return { error: "Piper did not write audio." };
      } finally {
        await fs.promises.rm(output, { force: true });
      }
    });
    slot.tail = chain.then(() => undefined, () => undefined);
    return chain;
  }

  size(): number {
    return this.slots.length;
  }

  close(): void {
    for (const slot of this.slots) slot.session.close();
    this.slots = [];
  }

  private slot(spec: PiperVoiceSpec): Slot | null {
    const key = slotKey(spec);
    const existing = this.slots.find((item) => item.key === key);
    if (existing) {
      existing.usedAt = this.now();
      return existing;
    }
    const session = this.open(spec.bin, warmArgs(spec));
    if (!session) return null;
    while (this.slots.length >= this.cap) this.evict();
    const created: Slot = { key, modelPath: spec.modelPath, session, usedAt: this.now(), tail: Promise.resolve(), seq: 0 };
    this.slots.push(created);
    return created;
  }

  private sweep(): void {
    const now = this.now();
    const idle = this.slots.filter((slot) => now - slot.usedAt > this.idleMs);
    for (const slot of idle) this.drop(slot);
  }

  private evict(): void {
    const oldest = [...this.slots].sort((a, b) => a.usedAt - b.usedAt)[0];
    if (oldest) this.drop(oldest);
  }

  private drop(slot: Slot): void {
    slot.session.close();
    this.slots = this.slots.filter((item) => item !== slot);
  }
}

export function warmArgs(spec: PiperVoiceSpec): string[] {
  return [
    "--model",
    spec.modelPath,
    "--json-input",
    "--quiet",
    "--length_scale",
    String(spec.lengthScale),
    "--noise_scale",
    String(spec.noiseScale),
    "--noise_w",
    String(spec.noiseW),
    "--sentence_silence",
    String(spec.sentenceSilence),
  ];
}

function slotKey(spec: PiperVoiceSpec): string {
  return [spec.modelPath, spec.lengthScale, spec.noiseScale, spec.noiseW, spec.sentenceSilence].join("\0");
}

/** A string is an error. null means the model has no speaker map, so the default speaker is used. */
function speakerFor(modelPath: string, speaker: string): number | null | string {
  const name = speaker.trim();
  if (!name) return null;
  const map = readSpeakerMap(readModelJson(modelPath));
  const names = Object.keys(map);
  if (names.length === 0) return null;
  const id = speakerIdForName(map, name);
  if (id == null) return `That voice has no speaker named ${name}.`;
  return id;
}

function readModelJson(modelPath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(`${modelPath}.json`, "utf8")) as unknown;
  } catch {
    return null;
  }
}

function openPiperProcess(bin: string, args: string[]): PiperSession | null {
  let child;
  try {
    child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
  } catch {
    return null;
  }
  let buffer = "";
  const waiters: Array<(line: string | null) => void> = [];
  const lines: string[] = [];
  let closed = false;
  const push = (line: string) => {
    const waiter = waiters.shift();
    if (waiter) waiter(line);
    else lines.push(line);
  };
  const flush = () => {
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      push(buffer.slice(0, index).replace(/\r$/, ""));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
  };
  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    flush();
  });
  const fail = () => {
    if (closed) return;
    closed = true;
    flush();
    for (const waiter of waiters.splice(0)) waiter(null);
  };
  child.on("error", fail);
  child.on("close", fail);
  return {
    write(line: string) {
      if (closed) return;
      child.stdin?.write(line);
    },
    read(timeoutMs: number) {
      if (lines.length > 0) return Promise.resolve(lines.shift() ?? null);
      if (closed) return Promise.resolve(null);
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
      closed = true;
      child.kill();
    },
  };
}
