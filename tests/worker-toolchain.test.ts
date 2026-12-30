// F6 — the worker node's one pinned toolchain: path resolution and the loud
// startup assertion. Fixtures mirror what acquisition leaves on disk.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ffmpegReleaseAsset, sha256Hex } from "../src/shared/ffmpeg-release";
import {
  CTRANSLATE2_VERSION,
  FASTER_WHISPER_VERSION,
  PYAV_VERSION,
  WHISPER_PINS,
  WHISPER_PYTHON_VERSION,
} from "../src/shared/whisper-release";
import { WHISPER_MODEL_MIN_BYTES } from "../src/main/highlights/whisper-runtime";
import { assertWorkerToolchain, resolveWorkerToolchain, WorkerToolchainError } from "../src/main/worker/toolchain";

const PLATFORM = "linux" as const;
const ARCH = "x64";
const ASSET = ffmpegReleaseAsset(PLATFORM, ARCH)!;
const ARCHIVE = ASSET.archives[0]!.archive;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-worker-toolchain-"));
  dirs.push(dir);
  return dir;
}

interface FixtureOptions {
  model?: "small" | "base";
  archiveBytes?: Buffer;
  markerPatch?: Record<string, unknown>;
}

/** A toolchain laid out exactly as acquisition leaves it: archives, marker, env, weights. */
function fixture(options: FixtureOptions = {}): { base: string; archiveBytes: Buffer } {
  const base = tempDir();
  const ffmpegRoot = path.join(base, "ffmpeg");
  fs.mkdirSync(ffmpegRoot, { recursive: true });
  fs.writeFileSync(path.join(ffmpegRoot, ASSET.ffmpeg), "ffmpeg");
  fs.writeFileSync(path.join(ffmpegRoot, ASSET.ffprobe), "ffprobe");
  const archiveBytes = options.archiveBytes ?? Buffer.from("fixture ffmpeg archive");
  fs.writeFileSync(path.join(ffmpegRoot, ARCHIVE), archiveBytes);
  fs.writeFileSync(path.join(ffmpegRoot, "installed.json"), JSON.stringify({ archives: [ARCHIVE] }));

  const whisperRoot = path.join(base, "whisper");
  const python = path.join(whisperRoot, "env", "python", "bin", "python3");
  fs.mkdirSync(path.dirname(python), { recursive: true });
  fs.writeFileSync(python, "");
  const marker = {
    version: 1,
    python: WHISPER_PYTHON_VERSION,
    pythonSha256: WHISPER_PINS["linux-x64"].python.sha256,
    fasterWhisper: FASTER_WHISPER_VERSION,
    ctranslate2: CTRANSLATE2_VERSION,
    pyav: PYAV_VERSION,
    platform: "linux-x64",
    wheels: ["fixture.whl"],
    ...options.markerPatch,
  };
  fs.writeFileSync(path.join(whisperRoot, "installed.json"), JSON.stringify(marker));

  const model = options.model ?? "small";
  const revision = "fixture-revision";
  const modelDir = path.join(whisperRoot, `models--Systran--faster-whisper-${model}`);
  fs.mkdirSync(path.join(modelDir, "refs"), { recursive: true });
  fs.writeFileSync(path.join(modelDir, "refs", "main"), revision);
  const weights = path.join(modelDir, "snapshots", revision, "model.bin");
  fs.mkdirSync(path.dirname(weights), { recursive: true });
  fs.writeFileSync(weights, "");
  fs.truncateSync(weights, WHISPER_MODEL_MIN_BYTES);

  return { base, archiveBytes };
}

function resolved(base: string, overrides: { model?: string } = {}) {
  return resolveWorkerToolchain(
    { WORKER_TOOLCHAIN_ROOT: base, ...(overrides.model ? { WORKER_WHISPER_MODEL: overrides.model } : {}) },
    { platform: PLATFORM, arch: ARCH },
  );
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (err) {
    return err instanceof WorkerToolchainError ? err.code : `unexpected:${String(err)}`;
  }
}

describe("worker toolchain (F6)", () => {
  it("fails not_configured when the root is unset", () => {
    expect(codeOf(() => assertWorkerToolchain(resolveWorkerToolchain({}, { platform: PLATFORM, arch: ARCH })))).toBe("not_configured");
  });

  it("fails not_configured when the root does not exist", () => {
    const base = path.join(tempDir(), "absent");
    expect(codeOf(() => assertWorkerToolchain(resolved(base), { platform: PLATFORM, arch: ARCH }))).toBe("not_configured");
  });

  it("fails missing when the ffmpeg payload is absent", () => {
    const base = tempDir();
    fs.mkdirSync(path.join(base, "ffmpeg"), { recursive: true });
    expect(codeOf(() => assertWorkerToolchain(resolved(base), { platform: PLATFORM, arch: ARCH }))).toBe("missing");
  });

  it("fails hash_mismatch when the ffmpeg payload is tampered", () => {
    const { base } = fixture({ archiveBytes: Buffer.from("not the pinned archive") });
    expect(codeOf(() => assertWorkerToolchain(resolved(base), { platform: PLATFORM, arch: ARCH }))).toBe("hash_mismatch");
  });

  it("fails missing when the whisper marker is absent", () => {
    const { base } = fixture();
    fs.rmSync(path.join(base, "whisper", "installed.json"));
    expect(codeOf(() => assertWorkerToolchain(resolved(base), {
      platform: PLATFORM,
      arch: ARCH,
      ffmpegPins: { [ARCHIVE]: sha256Hex(fixturePins(base)) },
    }))).toBe("missing");
  });

  it("fails hash_mismatch when the whisper marker is tampered", () => {
    const { base } = fixture({ markerPatch: { fasterWhisper: "0.0.0" } });
    expect(codeOf(() => assertWorkerToolchain(resolved(base), {
      platform: PLATFORM,
      arch: ARCH,
      ffmpegPins: { [ARCHIVE]: sha256Hex(fixturePins(base)) },
    }))).toBe("hash_mismatch");
  });

  it("fails model_mismatch when the installed model is not the configured one", () => {
    const { base } = fixture({ model: "base" });
    expect(codeOf(() => assertWorkerToolchain(resolved(base, { model: "small" }), {
      platform: PLATFORM,
      arch: ARCH,
      ffmpegPins: { [ARCHIVE]: sha256Hex(fixturePins(base)) },
    }))).toBe("model_mismatch");
  });

  it("passes a fixture toolchain and keeps the toolchain hash stable across calls", () => {
    const { base } = fixture();
    const pins = { [ARCHIVE]: sha256Hex(fixturePins(base)) };
    const first = assertWorkerToolchain(resolved(base), { platform: PLATFORM, arch: ARCH, ffmpegPins: pins });
    const second = assertWorkerToolchain(resolved(base), { platform: PLATFORM, arch: ARCH, ffmpegPins: pins });
    expect(first.ffmpegRoot).toBe(path.join(base, "ffmpeg"));
    expect(first.whisperRoot).toBe(path.join(base, "whisper"));
    expect(first.whisperModel).toBe("small");
    expect(first.whisperPython).toBe(path.join(base, "whisper", "env", "python", "bin", "python3"));
    expect(first.toolchainHash).toMatch(/^[a-f0-9]{64}$/);
    expect(second.toolchainHash).toBe(first.toolchainHash);
    expect(second.markerDigest).toBe(first.markerDigest);
  });
});

/** The fixture's archive bytes, read back for the injected test pin. */
function fixturePins(base: string): Buffer {
  return fs.readFileSync(path.join(base, "ffmpeg", ARCHIVE));
}
