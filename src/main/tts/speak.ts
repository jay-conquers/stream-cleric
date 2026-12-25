import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PiperPool } from "./piper-pool";
import { espeakArgs, piperArgs, readSpeakerMap, speakerIdForName, type BuiltinTtsSettings } from "../../shared/tts-builtin";

/** Which program wrote the wav that the overlay plays. `fallback` is espeak after Piper or the system voice failed. */
export type SpeechProducer = "piper" | "system" | "espeak" | "fallback";

/** A finished process. Success is an empty `error`. A missing key is not how success is reported. */
export interface ProcessRun {
  error: string;
}

export type ProcessRunner = (bin: string, args: string[], text: string, env?: Record<string, string>) => Promise<ProcessRun>;

let processRunner: ProcessRunner = runProcess;

/** Tests stand in for Piper and espeak. Passing null restores the real process. */
export function setSpeechProcessRunner(runner: ProcessRunner | null): void {
  processRunner = runner ?? runProcess;
}

const SPEECH_WAV_NAME = /^stream-cleric-tts-(?:system-)?\d+-\d+\.wav$/;

const SPEECH_SWEEP_INTERVAL_MS = 5 * 60_000;
let lastSpeechSweepAt = 0;

/** Forget the last background sweep so the next line starts one. Tests only. */
export function resetSpeechSweepClockForTests(): void {
  lastSpeechSweepAt = 0;
}

/** Start a sweep without making synthesis wait for the temp-directory walk. */
function sweepSpeechWavsInBackground(now = Date.now()): void {
  if (now - lastSpeechSweepAt < SPEECH_SWEEP_INTERVAL_MS) return;
  lastSpeechSweepAt = now;
  void sweepLeftoverSpeechWavs().catch(() => undefined);
}

/**
 * Delete speech wavs left in the temp directory.
 * A successful Piper run used to return before the file was removed.
 */
export async function sweepLeftoverSpeechWavs(dir = os.tmpdir(), olderThanMs = 60_000, now = Date.now()): Promise<void> {
  let names: string[] = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!SPEECH_WAV_NAME.test(name)) continue;
    const file = path.join(dir, name);
    try {
      const stat = await fs.promises.stat(file);
      if (now - stat.mtimeMs < olderThanMs) continue;
      await fs.promises.rm(file, { force: true });
    } catch {
      // Another line may have removed it already.
    }
  }
}

export async function synthesizeLine(
  text: string,
  settings: BuiltinTtsSettings,
  pool?: PiperPool | null,
): Promise<{ wav: Buffer; engine: SpeechProducer } | { error: string }> {
  sweepSpeechWavsInBackground();
  if (settings.engine === "espeak") {
    const spoken = await speakEspeak(text);
    return "wav" in spoken ? { wav: spoken.wav, engine: "espeak" } : spoken;
  }
  if (settings.engine === "system") {
    const system = await speakSystem(text);
    if ("wav" in system) return { wav: system.wav, engine: "system" };
  }
  if (settings.piperBin && settings.modelPath) {
    if (pool) {
      const warmed = await pool.speak({
        bin: settings.piperBin,
        modelPath: settings.modelPath,
        text,
        speaker: settings.speakerName,
        lengthScale: settings.lengthScale,
        noiseScale: settings.noiseScale,
        noiseW: settings.noiseW,
        sentenceSilence: settings.sentenceSilence,
      });
      if ("wav" in warmed) return { wav: warmed.wav, engine: "piper" };
      if (warmed.error !== "unavailable") return warmed;
    }
    const spoken = await speakPiper(text, settings);
    if ("wav" in spoken) return { wav: spoken.wav, engine: "piper" };
  }
  const fallback = await speakEspeak(text);
  return "wav" in fallback ? { wav: fallback.wav, engine: "fallback" } : fallback;
}

/** Windows reads the line from stdin so the text is never part of the PowerShell script. */
export const WINDOWS_SPEECH_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Speech",
  "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
  "$synth.SetOutputToWaveFile($env:STREAMCLERIC_TTS_WAV)",
  "$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)",
  "$synth.Speak($reader.ReadToEnd())",
  "$synth.Dispose()",
].join("\n");

export function systemSpeechCommand(platform: NodeJS.Platform, wavPath: string, text: string): { bin: string; args: string[]; stdin: string; output: string; env?: Record<string, string> } | null {
  if (platform === "win32") {
    return {
      bin: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SPEECH_SCRIPT],
      stdin: text,
      output: wavPath,
      env: { STREAMCLERIC_TTS_WAV: wavPath },
    };
  }
  if (platform === "darwin") {
    const output = wavPath.replace(/\.wav$/, ".aiff");
    return { bin: "say", args: ["-o", output, text], stdin: "", output };
  }
  if (platform === "linux") return { bin: "spd-say", args: ["-w", "-e", wavPath, text], stdin: "", output: wavPath };
  return null;
}

async function speakSystem(text: string): Promise<{ wav: Buffer } | { error: string }> {
  const output = path.join(os.tmpdir(), `stream-cleric-tts-system-${process.pid}-${Date.now()}.wav`);
  const command = systemSpeechCommand(process.platform, output, text);
  if (!command) return { error: "This system voice cannot write a file for the overlay." };
  const run = await processRunner(command.bin, command.args, command.stdin, command.env);
  if (run.error) return { error: "System voice is not available." };
  try {
    const wav = await fs.promises.readFile(command.output);
    if (wav.length < 44) return { error: "System voice did not write audio." };
    return { wav };
  } catch {
    return { error: "System voice did not write audio." };
  } finally {
    await fs.promises.rm(output, { force: true });
    await fs.promises.rm(command.output, { force: true });
  }
}

async function speakPiper(text: string, settings: BuiltinTtsSettings): Promise<{ wav: Buffer } | { error: string }> {
  let speakerId: number | null = null;
  if (settings.speakerName) {
    const map = readSpeakerMap(readModelJson(settings.modelPath));
    speakerId = speakerIdForName(map, settings.speakerName);
    if (speakerId == null) return { error: `That voice has no speaker named ${settings.speakerName}.` };
  }
  const output = path.join(os.tmpdir(), `stream-cleric-tts-${process.pid}-${Date.now()}.wav`);
  const args = piperArgs(settings, speakerId, output);
  const run = await processRunner(settings.piperBin, args, text);
  // runProcess always returns an `error` field. An empty string is success.
  if (run.error) {
    await fs.promises.rm(output, { force: true });
    return { error: run.error };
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
}

async function speakEspeak(text: string): Promise<{ wav: Buffer } | { error: string }> {
  const output = path.join(os.tmpdir(), `stream-cleric-tts-${process.pid}-${Date.now()}.wav`);
  const bin = (await processRunner("espeak-ng", espeakArgs(output), text)).error
    ? await processRunner("espeak", espeakArgs(output), text)
    : { error: "" };
  if (bin.error) {
    await fs.promises.rm(output, { force: true });
    return { error: "No Piper voice is ready, and espeak is not installed." };
  }
  try {
    const wav = await fs.promises.readFile(output);
    if (wav.length < 44) return { error: "espeak did not write audio." };
    return { wav };
  } catch {
    return { error: "espeak did not write audio." };
  } finally {
    await fs.promises.rm(output, { force: true });
  }
}

function readModelJson(modelPath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(`${modelPath}.json`, "utf8")) as unknown;
  } catch {
    return null;
  }
}

function runProcess(bin: string, args: string[], text: string, env?: Record<string, string>): Promise<ProcessRun> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { stdio: ["pipe", "ignore", "pipe"], env: env ? { ...process.env, ...env } : process.env });
    } catch {
      resolve({ error: "missing" });
      return;
    }
    let failed = "";
    child.on("error", () => resolve({ error: "missing" }));
    child.stderr?.on("data", (chunk: Buffer) => {
      failed += chunk.toString("utf8");
    });
    child.on("close", (code) => {
      if (code === 0) resolve({ error: "" });
      else resolve({ error: failed.trim().slice(0, 200) || "Speech failed." });
    });
    child.stdin?.end(text);
  });
}
