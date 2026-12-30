// The worker stage-unit runner: claim loop, executors, metering, lease loss,
// scratch hygiene, and the one-unit-at-a-time guarantee.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import type { ShortlistSegment } from "../src/shared/highlights-shortlist";
import { StubWorkerJobService, type WorkUnitLease } from "../src/main/worker/job-service";
import { WorkerRunner } from "../src/main/worker/runner";
import type { WorkerToolchain } from "../src/main/worker/toolchain";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-worker-runner-"));
  dirs.push(dir);
  return dir;
}

const TOOLCHAIN_HASH = "d".repeat(64);

function toolchain(): WorkerToolchain {
  return {
    root: "/toolchain",
    ffmpegRoot: "/toolchain/ffmpeg",
    whisperRoot: "/toolchain/whisper",
    ffmpeg: { ffmpeg: "/toolchain/ffmpeg/ffmpeg", ffprobe: "/toolchain/ffmpeg/ffprobe" },
    whisperPython: "/toolchain/whisper/env/python/bin/python3",
    whisperModel: "small",
    ffmpegArchives: [{ archive: "fixture.tar.xz", sha256: "b".repeat(64) }],
    marker: {} as WorkerToolchain["marker"],
    markerDigest: "c".repeat(64),
    toolchainHash: TOOLCHAIN_HASH,
  };
}

function lease(unitId: string, overrides: Partial<WorkUnitLease> = {}): WorkUnitLease {
  return {
    unitId,
    jobId: "job-1",
    accountId: "acct-1",
    tenantId: "tenant-1",
    sourceKey: "s1",
    stage: "transcribe",
    attempt: 1,
    leaseExpiresAt: Date.now() + 60_000,
    freshOrKept: "fresh",
    mediaDownloadUrl: `https://objects.example/${unitId}/media.mp4`,
    resultUploadUrl: `https://objects.example/${unitId}/result`,
    whisperModel: "small",
    mediaSeconds: 10,
    ...overrides,
  };
}

const SEGMENTS: ShortlistSegment[] = [{ start: 0, end: 1, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] }];

interface FakeMediaOptions {
  failOnPrep?: Error;
}

function fakeMedia(options: FakeMediaOptions = {}): { media: MediaRunner; calls: string[][] } {
  const calls: string[][] = [];
  const media = {
    probe: async () => ({ ok: true as const, info: { durationMs: 10_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true } }),
    run: async (_binary: string, args: string[]) => {
      calls.push(args);
      if (options.failOnPrep && args.includes("-vn")) throw options.failOnPrep;
      const out = args[args.length - 1];
      if (typeof out === "string" && out.endsWith(".wav")) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, "fake-wav");
      }
      if (typeof out === "string" && out.endsWith(".mp4")) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, `fake-mp4:${path.basename(out)}`);
      }
      if (args.join(" ").includes("print_format=json")) {
        return { ok: true as const, code: 0, stdout: "", stderr: '{ "input_i":"-14.0","input_tp":"-1.0","input_lra":"11.0","input_thresh":"-24.0","target_offset":"0.0" }' };
      }
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
  return { media, calls };
}

interface FakeWhisperOptions {
  segments?: ShortlistSegment[];
  /** Wait on the unit's AbortSignal, then answer a normal failure (lease-loss test). */
  waitForAbort?: boolean;
  onTranscribe?: () => void;
}

function fakeWhisper(options: FakeWhisperOptions = {}): WhisperHelper {
  return {
    transcribe: async (_input: { audio: string; model: string }, _onProgress: unknown, signal?: AbortSignal) => {
      options.onTranscribe?.();
      if (options.waitForAbort) {
        await new Promise<void>((resolve) => {
          if (!signal || signal.aborted) return resolve();
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { ok: false as const, code: "internal" as const, message: "aborted" };
      }
      return { ok: true as const, segments: options.segments ?? SEGMENTS };
    },
  } as unknown as WhisperHelper;
}

interface Upload {
  url: string;
  method: string;
  body: Uint8Array;
  contentType: string | undefined;
}

function fakeTransfer(downloadBody = "source-media-bytes"): { fetchImpl: typeof fetch; uploads: Upload[] } {
  const uploads: Upload[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "PUT") {
      const body = init.body instanceof Uint8Array ? init.body : new Uint8Array();
      const headers = new Headers(init.headers);
      uploads.push({ url, method: "PUT", body, contentType: headers.get("content-type") ?? undefined });
      return new Response(null, { status: 200 });
    }
    return new Response(new TextEncoder().encode(downloadBody), { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, uploads };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("WorkerRunner", () => {
  it("runs a transcribe unit end-to-end and stamps the lease's metering", async () => {
    const scratchRoot = tempDir();
    const stub = new StubWorkerJobService([lease("u1", { mediaSeconds: 10 })]);
    const { media } = fakeMedia();
    const whisper = fakeWhisper();
    const { fetchImpl, uploads } = fakeTransfer();
    let clock = Date.now();
    const runner = new WorkerRunner({
      jobService: stub,
      toolchain: toolchain(),
      media,
      whisper,
      scratchRoot,
      workerId: "w-1",
      workerClass: "cpu",
      now: () => (clock += 50),
      fetchImpl,
      pollIntervalMs: 5,
    });

    const controller = new AbortController();
    const run = runner.run(controller.signal);
    await waitFor(() => stub.checkpoints.length === 1);
    controller.abort();
    await run;

    const checkpoint = stub.checkpoints[0]!.record;
    expect(checkpoint.status).toBe("completed");
    expect(checkpoint.metering).toMatchObject({
      jobId: "job-1",
      accountId: "acct-1",
      tenantId: "tenant-1",
      sourceKey: "s1",
      stage: "transcribe",
      attempt: 1,
      freshOrKept: "fresh",
      workerId: "w-1",
      workerClass: "cpu",
      whisperModel: "small",
      toolchainHash: TOOLCHAIN_HASH,
      mediaSeconds: 10,
      outcome: "completed",
    });
    expect(checkpoint.metering.wallSeconds).toBeGreaterThan(0);
    expect(checkpoint.metering.gpuSeconds).toBeGreaterThan(0);
    expect(checkpoint.metering.bytesStaged).toBe(Buffer.byteLength("source-media-bytes"));
    expect(checkpoint.metering.bytesReturned).toBe(uploads[0]!.body.byteLength);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.url).toBe("https://objects.example/u1/result");
    expect(uploads[0]!.contentType).toBe("application/json");
    const envelope = JSON.parse(Buffer.from(uploads[0]!.body).toString("utf8")) as { stage: string; transcript: { segments: ShortlistSegment[] }; candidates: { candidates: unknown[] } };
    expect(envelope.stage).toBe("transcribe");
    expect(envelope.transcript.segments).toEqual(SEGMENTS);
    expect(Array.isArray(envelope.candidates.candidates)).toBe(true);
    expect(fs.existsSync(path.join(scratchRoot, "u1"))).toBe(false);
  });

  it("runs a render unit, cuts the lease's picks, and uploads the reel bytes", async () => {
    const scratchRoot = tempDir();
    const stub = new StubWorkerJobService([lease("u1", {
      stage: "render",
      mediaSeconds: 20,
      picks: [{ startSec: 1, endSec: 3 }, { startSec: 5, endSec: 7 }],
    })]);
    const { media, calls } = fakeMedia();
    const { fetchImpl, uploads } = fakeTransfer();
    const runner = new WorkerRunner({
      jobService: stub,
      toolchain: toolchain(),
      media,
      whisper: fakeWhisper(),
      scratchRoot,
      workerId: "w-1",
      workerClass: "gpu",
      fetchImpl,
      pollIntervalMs: 5,
    });

    const controller = new AbortController();
    const run = runner.run(controller.signal);
    await waitFor(() => stub.checkpoints.length === 1);
    controller.abort();
    await run;

    const checkpoint = stub.checkpoints[0]!.record;
    expect(checkpoint.status).toBe("completed");
    expect(checkpoint.metering).toMatchObject({ stage: "render", freshOrKept: "fresh", workerClass: "gpu", mediaSeconds: 20 });
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.contentType).toBe("video/mp4");
    expect(Buffer.from(uploads[0]!.body).toString("utf8")).toBe("fake-mp4:concat.mp4");
    // Two intermediate cuts plus the concat, all through the shared media runner.
    expect(calls.filter((args) => args.includes("-ss"))).toHaveLength(2);
    expect(calls.some((args) => args.join(" ").includes("concat"))).toBe(true);
    expect(fs.existsSync(path.join(scratchRoot, "u1"))).toBe(false);
  });

  it("aborts a unit on lease loss, wipes scratch, records nothing, and claims the next unit", async () => {
    const scratchRoot = tempDir();
    const stub = new StubWorkerJobService([lease("u1", { leaseExpiresAt: Date.now() + 90 }), lease("u2", { leaseExpiresAt: Date.now() + 90 })], {
      expireOnClaim: ["u1"],
    });
    const { media } = fakeMedia();
    const runner = new WorkerRunner({
      jobService: stub,
      toolchain: toolchain(),
      media,
      whisper: fakeWhisper({ waitForAbort: true }),
      scratchRoot,
      workerId: "w-1",
      workerClass: "cpu",
      fetchImpl: fakeTransfer().fetchImpl,
      pollIntervalMs: 5,
    });

    const controller = new AbortController();
    const run = runner.run(controller.signal);
    await waitFor(() => stub.claims.length >= 2);
    controller.abort();
    await run;

    expect(stub.checkpoints.some((entry) => entry.unitId === "u1")).toBe(false);
    expect(stub.checkpoints.every((entry) => entry.unitId !== "u1")).toBe(true);
    expect(fs.existsSync(path.join(scratchRoot, "u1"))).toBe(false);
  });

  it("records one failed checkpoint with the executor error's name", async () => {
    class PrepExplosion extends Error {
      constructor() {
        super("prep exploded");
        this.name = "PrepExplosion";
      }
    }
    const scratchRoot = tempDir();
    const stub = new StubWorkerJobService([lease("u1")]);
    const { media } = fakeMedia({ failOnPrep: new PrepExplosion() });
    const runner = new WorkerRunner({
      jobService: stub,
      toolchain: toolchain(),
      media,
      whisper: fakeWhisper(),
      scratchRoot,
      workerId: "w-1",
      workerClass: "cpu",
      fetchImpl: fakeTransfer().fetchImpl,
      pollIntervalMs: 5,
    });

    const controller = new AbortController();
    const run = runner.run(controller.signal);
    await waitFor(() => stub.checkpoints.length === 1);
    controller.abort();
    await run;

    expect(stub.checkpoints).toHaveLength(1);
    expect(stub.checkpoints[0]!.record.status).toBe("failed");
    expect(stub.checkpoints[0]!.record.errorName).toBe("PrepExplosion");
    expect(stub.checkpoints[0]!.record.metering.outcome).toBe("failed");
    expect(fs.existsSync(path.join(scratchRoot, "u1"))).toBe(false);
  });

  it("never executes two units concurrently", async () => {
    const scratchRoot = tempDir();
    const stub = new StubWorkerJobService([lease("u1"), lease("u2")]);
    let active = 0;
    let maxActive = 0;
    let announceStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      announceStarted = resolve;
    });
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const whisper = {
      transcribe: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        announceStarted();
        await released;
        active -= 1;
        return { ok: true as const, segments: SEGMENTS };
      },
    } as unknown as WhisperHelper;
    const runner = new WorkerRunner({
      jobService: stub,
      toolchain: toolchain(),
      media: fakeMedia().media,
      whisper,
      scratchRoot,
      workerId: "w-1",
      workerClass: "cpu",
      fetchImpl: fakeTransfer().fetchImpl,
      pollIntervalMs: 5,
    });

    const controller = new AbortController();
    const run = runner.run(controller.signal);
    await started;
    expect(stub.claims).toHaveLength(1);
    expect(stub.checkpoints).toHaveLength(0);
    release();
    await waitFor(() => stub.checkpoints.length === 2);
    controller.abort();
    await run;

    expect(maxActive).toBe(1);
  });
});
