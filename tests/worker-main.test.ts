// The worker composition root: config, toolchain-first startup, shared
// media/whisper construction, and a lease run through createWorker.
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
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import { StubWorkerJobService, type WorkUnitLease } from "../src/main/worker/job-service";
import { createWorker, resolveWorkerConfig, WorkerConfigError } from "../src/main/worker/main";
import { WorkerRunner } from "../src/main/worker/runner";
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-worker-main-"));
  dirs.push(dir);
  return dir;
}

/** The same on-disk shape acquisition leaves, plus a fixture archive digest. */
function fixtureToolchain(): { base: string; pin: Record<string, string> } {
  const base = tempDir();
  const ffmpegRoot = path.join(base, "ffmpeg");
  fs.mkdirSync(ffmpegRoot, { recursive: true });
  fs.writeFileSync(path.join(ffmpegRoot, ASSET.ffmpeg), "ffmpeg");
  fs.writeFileSync(path.join(ffmpegRoot, ASSET.ffprobe), "ffprobe");
  const archiveBytes = Buffer.from("fixture ffmpeg archive");
  fs.writeFileSync(path.join(ffmpegRoot, ARCHIVE), archiveBytes);
  fs.writeFileSync(path.join(ffmpegRoot, "installed.json"), JSON.stringify({ archives: [ARCHIVE] }));

  const whisperRoot = path.join(base, "whisper");
  const python = path.join(whisperRoot, "env", "python", "bin", "python3");
  fs.mkdirSync(path.dirname(python), { recursive: true });
  fs.writeFileSync(python, "");
  fs.writeFileSync(path.join(whisperRoot, "installed.json"), JSON.stringify({
    version: 1,
    python: WHISPER_PYTHON_VERSION,
    pythonSha256: WHISPER_PINS["linux-x64"].python.sha256,
    fasterWhisper: FASTER_WHISPER_VERSION,
    ctranslate2: CTRANSLATE2_VERSION,
    pyav: PYAV_VERSION,
    platform: "linux-x64",
    wheels: ["fixture.whl"],
  }));
  const modelDir = path.join(whisperRoot, "models--Systran--faster-whisper-small");
  fs.mkdirSync(path.join(modelDir, "refs"), { recursive: true });
  fs.writeFileSync(path.join(modelDir, "refs", "main"), "fixture-revision");
  const weights = path.join(modelDir, "snapshots", "fixture-revision", "model.bin");
  fs.mkdirSync(path.dirname(weights), { recursive: true });
  fs.writeFileSync(weights, "");
  fs.truncateSync(weights, WHISPER_MODEL_MIN_BYTES);
  return { base, pin: { [ARCHIVE]: sha256Hex(archiveBytes) } };
}

function lease(unitId: string): WorkUnitLease {
  return {
    unitId,
    jobId: "job-1",
    accountId: "acct-1",
    tenantId: "tenant-1",
    sourceKey: "s1",
    stage: "transcribe",
    attempt: 1,
    leaseExpiresAt: Date.now() + 60_000,
    freshOrKept: "kept",
    mediaDownloadUrl: `https://objects.example/${unitId}/media.mp4`,
    resultUploadUrl: `https://objects.example/${unitId}/result`,
    whisperModel: "small",
    mediaSeconds: 10,
  };
}

function fakeMedia(): MediaRunner {
  return {
    probe: async () => ({ ok: true as const, info: { durationMs: 10_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true } }),
    run: async (_binary: string, args: string[]) => {
      const out = args[args.length - 1];
      if (typeof out === "string" && out.endsWith(".wav")) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, "fake-wav");
      }
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {
    transcribe: async () => ({ ok: true as const, segments: [{ start: 0, end: 1, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] }] }),
  } as unknown as WhisperHelper;
}

function fakeFetch(): typeof fetch {
  return (async (_input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") return new Response(null, { status: 200 });
    return new Response(new TextEncoder().encode("source-media"), { status: 200 });
  }) as typeof fetch;
}

describe("worker composition root", () => {
  it("fails a bad toolchain before any job-service construction", () => {
    const error = (() => {
      try {
        createWorker({ WORKER_SCRATCH_ROOT: tempDir(), WORKER_ID: "w-1", WORKER_CLASS: "cpu" });
        return null;
      } catch (err) {
        return err;
      }
    })();
    expect(error).toBeInstanceOf(WorkerToolchainError);
    expect((error as WorkerToolchainError).code).toBe("not_configured");
  });

  it("requires the worker identity and scratch root, and a key with a service URL", () => {
    expect(() => resolveWorkerConfig({ WORKER_ID: "w-1", WORKER_CLASS: "cpu" })).toThrow(WorkerConfigError);
    expect(() => resolveWorkerConfig({ WORKER_SCRATCH_ROOT: "/tmp", WORKER_CLASS: "cpu" })).toThrow(WorkerConfigError);
    expect(() => resolveWorkerConfig({ WORKER_SCRATCH_ROOT: "/tmp", WORKER_ID: "w-1" })).toThrow(WorkerConfigError);
    expect(() => resolveWorkerConfig({ WORKER_SCRATCH_ROOT: "/tmp", WORKER_ID: "w-1", WORKER_CLASS: "cpu", JOB_SERVICE_URL: "https://jobs.example" })).toThrow(WorkerConfigError);
    expect(resolveWorkerConfig({ WORKER_SCRATCH_ROOT: "/tmp", WORKER_ID: "w-1", WORKER_CLASS: "cpu" })).toMatchObject({ jobServiceUrl: null, apiKey: null });
  });

  it("constructs the shared media/whisper pair against the asserted toolchain", () => {
    const { base, pin } = fixtureToolchain();
    const runner = createWorker({
      WORKER_TOOLCHAIN_ROOT: base,
      WORKER_SCRATCH_ROOT: tempDir(),
      WORKER_ID: "w-1",
      WORKER_CLASS: "cpu",
    }, { toolchainOptions: { platform: PLATFORM, arch: ARCH, ffmpegPins: pin } });
    expect(runner).toBeInstanceOf(WorkerRunner);
  });

  it("runs a leased unit end-to-end and stamps the asserted toolchain hash", async () => {
    const { base, pin } = fixtureToolchain();
    const scratchRoot = tempDir();
    const stub = new StubWorkerJobService([lease("u1")]);
    const env = {
      WORKER_TOOLCHAIN_ROOT: base,
      WORKER_SCRATCH_ROOT: scratchRoot,
      WORKER_ID: "w-1",
      WORKER_CLASS: "cpu",
    };
    const toolchainOptions = { platform: PLATFORM, arch: ARCH, ffmpegPins: pin };
    const expected = assertWorkerToolchain(resolveWorkerToolchain(env, toolchainOptions), toolchainOptions);

    const runner = createWorker(env, {
      jobService: stub,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      fetchImpl: fakeFetch(),
      toolchainOptions,
    });
    const controller = new AbortController();
    const run = runner.run(controller.signal);
    const startedAt = Date.now();
    while (stub.checkpoints.length === 0 && Date.now() - startedAt < 3_000) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    controller.abort();
    await run;

    expect(stub.checkpoints).toHaveLength(1);
    expect(stub.checkpoints[0]!.record.status).toBe("completed");
    expect(stub.checkpoints[0]!.record.metering).toMatchObject({
      freshOrKept: "kept",
      stage: "transcribe",
      attempt: 1,
      workerId: "w-1",
      workerClass: "cpu",
      whisperModel: "small",
      toolchainHash: expected.toolchainHash,
    });
    expect(fs.existsSync(path.join(scratchRoot, "u1"))).toBe(false);
  });
});
