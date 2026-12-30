/**
 * ffmpeg/ffprobe acquisition and execution for the highlights pipeline.
 *
 * On first need the runner downloads the pinned static build, verifies its
 * sha256, and extracts it into the app data dir. A failed download or
 * verification is a structured error, never a silent fallback. `probe()` and
 * `run()` execute the binaries with argument arrays only — never a shell.
 *
 * This module imports no Electron, so a later headless seam can reuse it.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { electronUserDataDir } from "../../shared/paths";
import { FFMPEG_SHA256, type FfmpegArchive, ffmpegReleaseAsset, ffmpegUnsupportedReason } from "../../shared/ffmpeg-release";
import { extractArchive } from "../../shared/safe-archive";

export interface FfmpegTools {
  ffmpeg: string;
  ffprobe: string;
}

export type MediaErrorCode = "unsupported" | "offline" | "checksum" | "extract" | "missing" | "cancel" | "exit";

export interface MediaFailure {
  ok: false;
  code: MediaErrorCode;
  message: string;
}

export interface ProbeInfo {
  durationMs: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean;
  hasVideo: boolean;
}

export type MediaRunResult = { ok: true; code: number | null; stdout: string; stderr: string } | MediaFailure;

export interface MediaRunnerOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  /** Tools directory. Empty uses `ffmpegToolsRoot()`. */
  root?: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: typeof spawn;
}

export function ffmpegToolsRoot(): string {
  return path.join(electronUserDataDir(), "ffmpeg");
}

const OFFLINE = "Could not download ffmpeg. Check the connection and try again.";
const CHECKSUM = "The ffmpeg download did not match the pinned checksum. Nothing was installed.";

export class MediaRunner {
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly root: string;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: typeof spawn;

  constructor(options: MediaRunnerOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.root = options.root ?? ffmpegToolsRoot();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.spawnImpl = options.spawnImpl ?? spawn;
  }

  /**
   * Download, verify, and extract the pinned build. Idempotent once installed.
   * The per-source signal (#838) aborts the download, verify, and extract work
   * promptly; each attempt stages in its own directory, so two overlapping
   * calls never share a staging path.
   */
  async ensureTools(signal?: AbortSignal): Promise<{ ok: true; tools: FfmpegTools } | MediaFailure> {
    if (signal?.aborted) return CANCELLED();
    const asset = ffmpegReleaseAsset(this.platform, this.arch);
    if (!asset) {
      return { ok: false, code: "unsupported", message: ffmpegUnsupportedReason(this.platform, this.arch) };
    }
    for (const archive of asset.archives) {
      if (!FFMPEG_SHA256[archive.archive]) {
        return { ok: false, code: "unsupported", message: ffmpegUnsupportedReason(this.platform, this.arch) };
      }
    }
    const existing = findFfmpegTools(this.root, asset);
    if (existing) return { ok: true, tools: existing };

    const staging = uniqueStagingPath(this.root);
    try {
      fs.rmSync(staging, { recursive: true, force: true });
      fs.mkdirSync(staging, { recursive: true });
      for (const archive of asset.archives) {
        const downloaded = await this.download(archive, staging, signal);
        if (!downloaded.ok) return downloaded;
        if (signal?.aborted) return CANCELLED();
        const extracted = archive.kind === "zip"
          ? this.extractZip(downloaded.bytes, staging)
          : await this.extractTarXz(downloaded.file, staging);
        if (!extracted.ok) return extracted;
        if (signal?.aborted) return CANCELLED();
      }

      const tools = findFfmpegTools(staging, asset);
      if (!tools) {
        return { ok: false, code: "extract", message: "The ffmpeg archive did not contain the program." };
      }
      for (const binary of [tools.ffmpeg, tools.ffprobe]) {
        if (this.platform !== "win32") fs.chmodSync(binary, 0o755);
      }
      // Another overlapping attempt may have installed the same build while
      // this one was downloading. Prefer the landed install and discard this
      // attempt's private staging tree.
      const installed = findFfmpegTools(this.root, asset);
      if (installed) return { ok: true, tools: installed };
      if (signal?.aborted) return CANCELLED();
      fs.mkdirSync(path.dirname(this.root), { recursive: true });
      fs.rmSync(this.root, { recursive: true, force: true });
      fs.renameSync(staging, this.root);
      fs.writeFileSync(path.join(this.root, "installed.json"), JSON.stringify({ archives: asset.archives.map((archive) => archive.archive) }));
      const moved = findFfmpegTools(this.root, asset);
      return moved ? { ok: true, tools: moved } : { ok: false, code: "extract", message: "The ffmpeg archive did not contain the program." };
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  /** ffprobe stream info: duration, dimensions, fps, audio presence. The optional signal kills a wedged probe (#838). */
  async probe(file: string, options: { signal?: AbortSignal } = {}): Promise<{ ok: true; info: ProbeInfo } | MediaFailure> {
    const tools = await this.ensureTools(options.signal);
    if (!tools.ok) return tools;
    if (options.signal?.aborted) return CANCELLED();
    const result = await this.runBinary(tools.tools.ffprobe, ["-v", "error", "-show_format", "-show_streams", "-of", "json", file], { signal: options.signal });
    if (!result.ok) return result;
    if (result.code !== 0) {
      return { ok: false, code: "missing", message: "That recording could not be read." };
    }
    const info = parseProbeJson(result.stderr, result.stdout);
    if (!info) return { ok: false, code: "missing", message: "That recording could not be read." };
    return { ok: true, info };
  }

  /** Execute ffmpeg or ffprobe with an argument array (no shell), capturing stderr. */
  async run(binary: "ffmpeg" | "ffprobe", args: string[], options: { onStderr?: (line: string) => void; signal?: AbortSignal } = {}): Promise<MediaRunResult> {
    const tools = await this.ensureTools(options.signal);
    if (!tools.ok) return tools;
    return this.runBinary(binary === "ffmpeg" ? tools.tools.ffmpeg : tools.tools.ffprobe, args, options);
  }

  private async runBinary(binary: string, args: string[], options: { onStderr?: (line: string) => void; signal?: AbortSignal }): Promise<MediaRunResult> {
    let child: ChildProcess;
    try {
      child = this.spawnImpl(binary, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      return { ok: false, code: "missing", message: "ffmpeg could not be started." };
    }
    let stderr = "";
    let stdout = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      for (const line of chunk.toString("utf8").split("\n")) {
        if (line.trim()) options.onStderr?.(line);
      }
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    const onAbort = () => killProcessGroup(child);
    if (options.signal) {
      if (options.signal.aborted) {
        killProcessGroup(child);
        return { ok: false, code: "cancel", message: "The task was cancelled." };
      }
      options.signal.addEventListener("abort", onAbort, { once: true });
    }
    const code = await new Promise<number | null>((resolve) => {
      child.on("error", () => resolve(null));
      child.on("close", (value) => resolve(value));
    });
    options.signal?.removeEventListener("abort", onAbort);
    if (options.signal?.aborted) return { ok: false, code: "cancel", message: "The task was cancelled." };
    return { ok: true, code, stdout, stderr };
  }

  private async download(archive: FfmpegArchive, staging: string, signal?: AbortSignal): Promise<{ ok: true; bytes: Uint8Array; file: string } | MediaFailure> {
    const dest = path.join(staging, archive.archive);
    const partial = `${dest}.partial`;
    fs.mkdirSync(staging, { recursive: true });
    await fs.promises.rm(partial, { force: true });
    let handle: fs.promises.FileHandle | null = null;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      if (signal?.aborted) return CANCELLED();
      // Race the fetch itself, not only its body read: a platform fetch that
      // ignores the signal must not outlive the source's timeout (#838).
      const response = await abortable(this.fetchImpl(archive.url, signal ? { signal } : undefined), signal);
      if (!response.ok || !response.body) return { ok: false, code: "offline", message: OFFLINE };
      const hash = createHash("sha256");
      handle = await fs.promises.open(partial, "w", 0o600);
      reader = response.body.getReader();
      for (;;) {
        const step = await abortable(reader.read(), signal, () => {
          void reader?.cancel().catch(() => undefined);
        });
        if (step.done) break;
        hash.update(step.value);
        await handle.write(step.value);
      }
      reader = null;
      await handle.close();
      handle = null;
      if (signal?.aborted) return CANCELLED();
      if (hash.digest("hex") !== FFMPEG_SHA256[archive.archive]) {
        await fs.promises.rm(partial, { force: true });
        return { ok: false, code: "checksum", message: CHECKSUM };
      }
      await fs.promises.rename(partial, dest);
      const bytes = await fs.promises.readFile(dest);
      return { ok: true, bytes, file: dest };
    } catch (err) {
      if (handle) await handle.close().catch(() => undefined);
      if (reader) await reader.cancel().catch(() => undefined);
      await fs.promises.rm(partial, { force: true });
      if (err instanceof MediaAborted || signal?.aborted) return CANCELLED();
      return { ok: false, code: "offline", message: OFFLINE };
    }
  }

  private extractZip(bytes: Uint8Array, staging: string): { ok: true } | MediaFailure {
    const extracted = extractArchive(bytes, staging, "zip");
    if (!extracted.ok) return { ok: false, code: "extract", message: extracted.error };
    return { ok: true };
  }

  private async extractTarXz(file: string, staging: string): Promise<{ ok: true } | MediaFailure> {
    // Linux is the one platform whose pin is `.tar.xz` (yt-dlp publishes no
    // zip/tar.gz for Linux), which the pure-JS `extractArchive` cannot read.
    // The system `tar` (argument array, never a shell) is used only here.
    fs.mkdirSync(staging, { recursive: true });
    let child: ChildProcess;
    try {
      child = this.spawnImpl("tar", ["-xf", file, "-C", staging], { windowsHide: true, stdio: "ignore" });
    } catch {
      return { ok: false, code: "extract", message: "The ffmpeg archive could not be unpacked." };
    }
    const code = await new Promise<number | null>((resolve) => {
      child.on("error", () => resolve(null));
      child.on("close", (value) => resolve(value));
    });
    if (code !== 0) return { ok: false, code: "extract", message: "The ffmpeg archive could not be unpacked." };
    return { ok: true };
  }
}

/**
 * Locate the ffmpeg and ffprobe programs under a tools root. The worker
 * toolchain assertion uses this same finder, so "installed" means exactly what
 * acquisition's idempotency check means.
 */
export function findFfmpegTools(root: string, asset: { ffmpeg: string; ffprobe: string }): FfmpegTools | null {
  const ffmpeg = findBinary(root, asset.ffmpeg);
  const ffprobe = findBinary(root, asset.ffprobe);
  if (!ffmpeg || !ffprobe) return null;
  return { ffmpeg, ffprobe };
}

function CANCELLED(): MediaFailure {
  return { ok: false, code: "cancel", message: "The task was cancelled." };
}

class MediaAborted extends Error {}

/**
 * Race one pending operation (a fetch or a body read) against an abort signal
 * so a wedged operation cannot outlive its source (#838). `onAbort` releases
 * the underlying work (cancel the reader).
 */
function abortable<T>(operation: Promise<T>, signal?: AbortSignal, onAbort?: () => void): Promise<T> {
  if (!signal) return operation;
  if (signal.aborted) {
    onAbort?.();
    return Promise.reject(new MediaAborted());
  }
  return new Promise<T>((resolve, reject) => {
    const onSignal = (): void => {
      signal.removeEventListener("abort", onSignal);
      onAbort?.();
      reject(new MediaAborted());
    };
    signal.addEventListener("abort", onSignal, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener("abort", onSignal);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onSignal);
        reject(err);
      },
    );
  });
}

let stagingSequence = 0;

/** A per-attempt staging directory beside the tools root, never shared (#838). */
function uniqueStagingPath(root: string): string {
  stagingSequence += 1;
  return path.join(path.dirname(root), `${path.basename(root)}.staging-${process.pid}-${stagingSequence}`);
}

/** ffmpeg args to extract a 16 kHz mono wav for transcription. */
export function transcriptionPrepArgs(source: string, outWav: string): string[] {
  return ["-y", "-i", source, "-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", outWav];
}

/**
 * ffmpeg args to cut one transcription chunk (at most `durationSec` of the
 * prepared 16 kHz mono WAV, starting at `startSec`) back to the same 16 kHz
 * mono shape. `-ss` before `-i` seeks on input; the source is already PCM so
 * the cut is sample-accurate.
 */
export function transcriptionChunkArgs(audio: string, startSec: number, durationSec: number, outWav: string): string[] {
  return ["-y", "-ss", Math.max(0, startSec).toFixed(3), "-t", Math.max(0, durationSec).toFixed(3), "-i", audio, "-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", outWav];
}

export function parseFps(value: string | null): number | null {
  if (!value) return null;
  const match = /^(\d+)\/(\d+)$/.exec(value);
  if (match) {
    const numerator = Number(match[1]);
    const denominator = Number(match[2]);
    if (denominator > 0) return numerator / denominator;
  }
  const plain = Number(value);
  return Number.isFinite(plain) && plain > 0 ? plain : null;
}

/** Parse ffprobe JSON into stream info. `stderr` may carry the JSON when ffprobe misroutes it. */
export function parseProbeJson(stderr: string, stdout: string): ProbeInfo | null {
  const raw = (stdout || stderr).trim();
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const doc = parsed as Record<string, unknown>;
  const format = doc.format && typeof doc.format === "object" ? (doc.format as Record<string, unknown>) : null;
  const duration = format && typeof format.duration === "string" ? Number(format.duration) : NaN;
  const durationMs = Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) : 0;
  const streams = Array.isArray(doc.streams) ? (doc.streams as Record<string, unknown>[]) : [];
  let width: number | null = null;
  let height: number | null = null;
  let fps: number | null = null;
  let hasAudio = false;
  let hasVideo = false;
  for (const stream of streams) {
    if (stream.codec_type === "audio") hasAudio = true;
    if (stream.codec_type === "video") {
      hasVideo = true;
      if (typeof stream.width === "number") width = stream.width;
      if (typeof stream.height === "number") height = stream.height;
      const rate = parseFps(typeof stream.r_frame_rate === "string" ? stream.r_frame_rate : null) ?? parseFps(typeof stream.avg_frame_rate === "string" ? stream.avg_frame_rate : null);
      if (rate !== null) fps = rate;
    }
  }
  return { durationMs, width, height, fps, hasAudio, hasVideo };
}

function findBinary(root: string, name: string): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      const nested = findBinary(full, name);
      if (nested) return nested;
    } else if (entry.name === name) {
      return full;
    }
  }
  return null;
}

function killProcessGroup(child: ChildProcess): void {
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
