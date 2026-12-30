/**
 * The worker node's one shared, hash-pinned toolchain (F6).
 *
 * A worker owns exactly one ffmpeg/ffprobe install and exactly one
 * faster-whisper environment plus model. The composition root resolves the
 * node-level root, asserts the payload and marker match the pinned discipline,
 * and only then constructs the shared `MediaRunner` and `WhisperHelper`. No unit,
 * job, or tenant ever provisions its own toolchain; there is no such code path.
 *
 * Verification reuses the acquisition modules' own primitives rather than
 * inventing a parallel check:
 * - `findFfmpegTools` is the same finder `MediaRunner.ensureTools` uses to
 *   decide the toolchain is already installed.
 * - the `installed.json` marker names the archives acquisition actually
 *   installed, and each archive file is checked with `hashMatches` against the
 *   pinned digest map (`FFMPEG_SHA256` in production).
 * - `readWhisperMarker` / `whisperInstalledAt` validate the whisper marker and
 *   interpreter with the same rules the runtime uses, and `whisperModelPresent`
 *   is the same model-presence answer the runner's transcribe step reads.
 *
 * `WORKER_TOOLCHAIN_ROOT` is the node-level base: ffmpeg lives in its usual
 * `<base>/ffmpeg` directory and whisper in its usual `<base>/whisper`
 * directory, exactly as the desktop's `ffmpegToolsRoot()` and
 * `whisperRuntimeRoot()` name them under the app data dir.
 *
 * This module imports no Electron and names no hosting provider.
 */

import fs from "node:fs";
import path from "node:path";
import { defaultHighlights } from "../../shared/highlights";
import {
  FFMPEG_SHA256,
  ffmpegReleaseAsset,
  ffmpegUnsupportedReason,
  hashMatches,
  sha256Hex,
  type FfmpegReleaseAsset,
} from "../../shared/ffmpeg-release";
import {
  isWhisperModel,
  WHISPER_MODEL_NAMES,
  type WhisperModelName,
} from "../../shared/whisper-release";
import { findFfmpegTools, type FfmpegTools } from "../highlights/media";
import {
  readWhisperMarker,
  WHISPER_INSTALL_MARKER,
  whisperInstalledAt,
  whisperInterpreterPath,
  whisperModelPresent,
  type WhisperMarker,
} from "../highlights/whisper-runtime";

export type WorkerToolchainErrorCode = "missing" | "hash_mismatch" | "model_mismatch" | "not_configured";

/** A startup failure that names why the node's one toolchain is unusable. */
export class WorkerToolchainError extends Error {
  readonly code: WorkerToolchainErrorCode;

  constructor(code: WorkerToolchainErrorCode, message: string) {
    super(message);
    this.name = "WorkerToolchainError";
    this.code = code;
  }
}

/** The environment keys this module reads. Kept structural so tests can pass a literal. */
export interface WorkerToolchainEnv {
  WORKER_TOOLCHAIN_ROOT?: string;
  WORKER_WHISPER_MODEL?: string;
  [key: string]: string | undefined;
}

export interface WorkerToolchainOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  /**
   * Test pins. Production uses `FFMPEG_SHA256`; a fixture toolchain can map its
   * archive filename to the digest of the bytes it actually wrote.
   */
  ffmpegPins?: Record<string, string>;
}

/** The paths and expected model a composition root resolves from the environment. */
export interface ResolvedWorkerToolchain {
  /** The node-level base. Empty when the variable is unset. */
  root: string;
  ffmpegRoot: string;
  whisperRoot: string;
  /** The configured expected model id; validated by the assertion. */
  whisperModel: string;
  platform: NodeJS.Platform;
  arch: string;
}

/** The verified value the runner and its checkpoints use. */
export interface WorkerToolchain {
  root: string;
  ffmpegRoot: string;
  whisperRoot: string;
  ffmpeg: FfmpegTools;
  whisperPython: string;
  whisperModel: WhisperModelName;
  /** The pinned archive names and their expected digests. */
  ffmpegArchives: Array<{ archive: string; sha256: string }>;
  marker: WhisperMarker;
  markerDigest: string;
  /**
   * sha256 over the pinned ffmpeg archive digests, the whisper model id, and the
   * marker file digest. Checkpoints stamp this (§4.1).
   */
  toolchainHash: string;
}

const DEFAULT_MODEL: WhisperModelName = defaultHighlights().whisperModel;

/**
 * Read the node-level layout. An unset root is carried as an empty string so the
 * assertion — the one gate that fails loud — can name `not_configured`.
 */
export function resolveWorkerToolchain(env: WorkerToolchainEnv, options: WorkerToolchainOptions = {}): ResolvedWorkerToolchain {
  const root = (env.WORKER_TOOLCHAIN_ROOT ?? "").trim();
  const configured = (env.WORKER_WHISPER_MODEL ?? "").trim();
  return {
    root,
    ffmpegRoot: path.join(root, "ffmpeg"),
    whisperRoot: path.join(root, "whisper"),
    whisperModel: configured || DEFAULT_MODEL,
    platform: options.platform ?? process.platform,
    arch: options.arch ?? process.arch,
  };
}

/**
 * Verify the resolved toolchain and fail loud with a named code. A bad toolchain
 * must stop the worker before its first claim; the composition root calls this
 * before constructing anything that can talk to the job service.
 */
export function assertWorkerToolchain(resolved: ResolvedWorkerToolchain, options: WorkerToolchainOptions = {}): WorkerToolchain {
  if (!resolved.root) {
    throw new WorkerToolchainError("not_configured", "WORKER_TOOLCHAIN_ROOT is not set. A worker node needs one shared, pinned toolchain.");
  }
  let rootStat: fs.Stats;
  try {
    rootStat = fs.statSync(resolved.root);
  } catch {
    throw new WorkerToolchainError("not_configured", `The worker toolchain root does not exist: ${resolved.root}`);
  }
  if (!rootStat.isDirectory()) {
    throw new WorkerToolchainError("not_configured", `The worker toolchain root is not a directory: ${resolved.root}`);
  }

  const ffmpeg = assertFfmpeg(resolved, options);
  const whisper = assertWhisper(resolved);
  const toolchainHash = sha256Hex(
    Buffer.from([
      ...ffmpeg.archives.map((entry) => `${entry.archive}:${entry.sha256}`).sort(),
      resolved.whisperModel,
      whisper.markerDigest,
    ].join("\n")),
  );
  return {
    root: resolved.root,
    ffmpegRoot: resolved.ffmpegRoot,
    whisperRoot: resolved.whisperRoot,
    ffmpeg: ffmpeg.tools,
    whisperPython: whisper.python,
    whisperModel: resolved.whisperModel as WhisperModelName,
    ffmpegArchives: ffmpeg.archives,
    marker: whisper.marker,
    markerDigest: whisper.markerDigest,
    toolchainHash,
  };
}

function assertFfmpeg(
  resolved: ResolvedWorkerToolchain,
  options: WorkerToolchainOptions,
): { tools: FfmpegTools; archives: Array<{ archive: string; sha256: string }> } {
  const asset = ffmpegReleaseAsset(resolved.platform, resolved.arch);
  if (!asset) {
    throw new WorkerToolchainError("missing", ffmpegUnsupportedReason(resolved.platform, resolved.arch));
  }
  const pins = options.ffmpegPins ?? FFMPEG_SHA256;
  const archives = pinnedArchives(asset, pins);
  const tools = findFfmpegTools(resolved.ffmpegRoot, asset);
  if (!tools) {
    throw new WorkerToolchainError("missing", `The ffmpeg payload is missing under ${resolved.ffmpegRoot}.`);
  }
  const installed = installedArchiveNames(resolved.ffmpegRoot);
  for (const entry of archives) {
    if (!installed.includes(entry.archive)) {
      throw new WorkerToolchainError("missing", `The ffmpeg install marker does not name the pinned archive ${entry.archive}.`);
    }
    const file = path.join(resolved.ffmpegRoot, entry.archive);
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      throw new WorkerToolchainError("missing", `The pinned ffmpeg archive is missing: ${file}`);
    }
    if (!hashMatches(entry.sha256, bytes)) {
      throw new WorkerToolchainError("hash_mismatch", `The ffmpeg payload does not match the pinned checksum for ${entry.archive}.`);
    }
  }
  return { tools, archives };
}

function pinnedArchives(asset: FfmpegReleaseAsset, pins: Record<string, string>): Array<{ archive: string; sha256: string }> {
  return asset.archives.map((archive) => {
    const sha256 = pins[archive.archive];
    if (!sha256) {
      throw new WorkerToolchainError("missing", `No pinned checksum is recorded for ${archive.archive}.`);
    }
    return { archive: archive.archive, sha256 };
  });
}

/** The archive filenames the acquisition marker recorded. Absent or malformed is empty. */
function installedArchiveNames(ffmpegRoot: string): string[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(ffmpegRoot, "installed.json"), "utf8")) as { archives?: unknown };
    return Array.isArray(parsed.archives) ? parsed.archives.filter((name): name is string => typeof name === "string") : [];
  } catch {
    return [];
  }
}

function assertWhisper(resolved: ResolvedWorkerToolchain): { python: string; marker: WhisperMarker; markerDigest: string } {
  const model = resolved.whisperModel;
  if (!isWhisperModel(model)) {
    throw new WorkerToolchainError("model_mismatch", `WORKER_WHISPER_MODEL is not a known transcription model: ${model}`);
  }
  const markerPath = path.join(resolved.whisperRoot, WHISPER_INSTALL_MARKER);
  let markerBytes: Buffer;
  try {
    markerBytes = fs.readFileSync(markerPath);
  } catch {
    throw new WorkerToolchainError("missing", `The whisper runtime marker is missing under ${resolved.whisperRoot}.`);
  }
  const marker = readWhisperMarker(markerPath);
  if (!marker) {
    throw new WorkerToolchainError("hash_mismatch", "The whisper runtime marker does not match the pinned marker shape.");
  }
  if (!whisperInstalledAt(resolved.whisperRoot, resolved.platform, resolved.arch)) {
    const python = whisperInterpreterPath(resolved.whisperRoot, resolved.platform);
    if (!fs.existsSync(python)) {
      throw new WorkerToolchainError("missing", "The whisper interpreter is missing from the installed environment.");
    }
    throw new WorkerToolchainError("hash_mismatch", "The whisper runtime marker does not match the pinned runtime.");
  }
  if (!whisperModelPresent(resolved.whisperRoot, model)) {
    const other = WHISPER_MODEL_NAMES.find((name) => name !== model && whisperModelPresent(resolved.whisperRoot, name));
    if (other) {
      throw new WorkerToolchainError("model_mismatch", `This node serves the '${other}' transcription model, but '${model}' is configured.`);
    }
    throw new WorkerToolchainError("missing", `The '${model}' transcription model weights are missing.`);
  }
  return {
    python: whisperInterpreterPath(resolved.whisperRoot, resolved.platform),
    marker,
    markerDigest: sha256Hex(markerBytes),
  };
}
