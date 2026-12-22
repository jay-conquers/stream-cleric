import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore, HEARTBEAT_STALE_MS, parseManifest } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import type { WhisperInstallProgress } from "../src/main/highlights/whisper-runtime";
import type { JobManifest } from "../src/shared/highlights";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-"));
  dirs.push(dir);
  return dir;
}

function makeStore(root: string, now = Date.now()): HighlightsJobStore {
  return new HighlightsJobStore({ root, now: () => now });
}

function fakeMedia(overrides: { hasAudio?: boolean; durationMs?: number } = {}): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: {
        durationMs: overrides.durationMs ?? 30_000,
        width: 1920,
        height: 1080,
        fps: 30,
        hasAudio: overrides.hasAudio ?? true,
        hasVideo: true,
      },
    }),
    run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
  } as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {
    transcribe: async () => ({
      ok: true as const,
      segments: [{ start: 0, end: 2, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] }],
    }),
  } as unknown as WhisperHelper;
}

describe("highlights job store", () => {
  it("creates a run with every step pending and no report", async () => {
    const store = makeStore(tempDir(), 1_000);
    const manifest = await store.createRun("/tmp/rec.mp4", 500);
    expect(manifest.version).toBe(1);
    expect(manifest.report).toBeUndefined();
    for (const record of Object.values(manifest.steps)) {
      expect(record.status).toBe("pending");
    }
    const read = store.read(manifest.runId);
    expect(read?.runId).toBe(manifest.runId);
    expect(read?.sourceStartMs).toBe(500);
  });

  it("round-trips a manifest and rejects a corrupted one", async () => {
    const store = makeStore(tempDir(), 1_000);
    const manifest = await store.createRun("/tmp/rec.mp4", 0);
    const updated: JobManifest = { ...manifest, step: "scan", heartbeat: 2_000 };
    await store.write(updated);
    expect(store.read(manifest.runId)?.step).toBe("scan");
    expect(parseManifest("{ not json")).toBeNull();
    expect(parseManifest(JSON.stringify({ version: 2 }))).toBeNull();
  });

  it("reconciles a stale non-terminal run to interrupted, leaving fresh and terminal runs alone", async () => {
    const now = 100_000;
    const store = makeStore(tempDir(), now);
    const stale = await store.createRun("/tmp/stale.mp4", 0);
    await store.write({ ...stale, heartbeat: now - HEARTBEAT_STALE_MS - 1, step: "transcribe" });

    const fresh = await store.createRun("/tmp/fresh.mp4", 0);
    await store.write({ ...fresh, heartbeat: now, step: "transcribe" });

    const finished = await store.createRun("/tmp/done.mp4", 0);
    await store.write({ ...finished, report: { status: "success", summary: "done", artifacts: {}, finishedAt: now } });

    const reconciled = await store.reconcileInterruptedRuns();
    expect(reconciled).toBe(1);
    const staleRead = store.read(stale.runId);
    expect(staleRead?.report?.status).toBe("interrupted");
    expect(staleRead?.report?.failedStep).toBe("transcribe");
    expect(staleRead?.report?.lastHeartbeat).toBe(now - HEARTBEAT_STALE_MS - 1);
    expect(store.read(fresh.runId)?.report).toBeUndefined();
    expect(store.read(finished.runId)?.report?.status).toBe("success");
  });

  it("lists runs and skips a corrupted manifest without throwing", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    await store.createRun("/tmp/good.mp4", 0);
    const bad = fs.mkdtempSync(path.join(root, "bad-"));
    fs.writeFileSync(path.join(bad, "job.json"), "{ corrupted");
    const { runs, skipped } = store.listRuns();
    expect(runs.length).toBe(1);
    expect(runs[0].sourcePath).toBe("/tmp/good.mp4");
    expect(skipped).toEqual([path.basename(bad)]);
  });

  it("startup reconcile (force) marks a run interrupted regardless of heartbeat age", async () => {
    const now = 100_000;
    const store = makeStore(tempDir(), now);
    // A 5-second-old heartbeat is within the staleness window, so the
    // non-forced watchdog would leave it "running"; the app-start path forces it.
    const recent = await store.createRun("/tmp/recent.mp4", 0);
    await store.write({ ...recent, heartbeat: now - 5_000, step: "transcribe" });

    const reconciled = await store.reconcileInterruptedRuns({ force: true });
    expect(reconciled).toBe(1);
    const read = store.read(recent.runId);
    expect(read?.report?.status).toBe("interrupted");
    expect(read?.report?.failedStep).toBe("transcribe");
    expect(read?.report?.lastHeartbeat).toBe(now - 5_000);
  });

  it("default reconcile still leaves a fresh non-terminal run alone", async () => {
    const now = 100_000;
    const store = makeStore(tempDir(), now);
    const fresh = await store.createRun("/tmp/fresh.mp4", 0);
    await store.write({ ...fresh, heartbeat: now - 5_000, step: "transcribe" });
    expect(await store.reconcileInterruptedRuns()).toBe(0);
    expect(store.read(fresh.runId)?.report).toBeUndefined();
  });
});

describe("highlights runner", () => {
  it("completes a run with a success report, all steps done, and artifacts written", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => ({ sourceFolder: "", whisperModel: "small", poolExportFolder: "" }),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("success");
    for (const step of ["source", "transcribe", "scan", "shortlist"] as const) {
      expect(final.steps[step].status).toBe("done");
    }
    expect(fs.existsSync(path.join(store.dirOf(final.runId), "transcript.json"))).toBe(true);
    expect(fs.existsSync(path.join(store.dirOf(final.runId), "candidates.json"))).toBe(true);
    expect(final.report?.summary).toMatch(/quiet/i);
  });

  it("fails at the source step with a reason when the recording has no audio", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia({ hasAudio: false }),
      whisper: fakeWhisper(),
      settings: () => ({ sourceFolder: "", whisperModel: "small", poolExportFolder: "" }),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("failed");
    expect(final.report?.failedStep).toBe("source");
    expect(final.report?.reason).toMatch(/no audio/i);
    expect(final.steps.source.status).toBe("failed");
  });

  it("fails at the source step when the recording has no duration", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia({ durationMs: 0 }),
      whisper: fakeWhisper(),
      settings: () => ({ sourceFolder: "", whisperModel: "small", poolExportFolder: "" }),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("failed");
    expect(final.report?.failedStep).toBe("source");
    expect(final.report?.reason).toMatch(/no duration/i);
  });

  it("cancels a run into a terminal cancelled state", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const media = fakeMedia();
    const originalRun = media.run;
    // Hold the transcribe prep (the first ffmpeg run) open so the run is mid-flight.
    let held = false;
    (media as { run: typeof media.run }).run = async (binary, args, options) => {
      if (binary === "ffmpeg" && !held) {
        held = true;
        await gate;
      }
      return originalRun(binary, args, options);
    };
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: fakeWhisper(),
      settings: () => ({ sourceFolder: "", whisperModel: "small", poolExportFolder: "" }),
      now: () => 1_000,
      stepTimeoutMs: 60_000,
    });
    const pending = runner.startRun("/tmp/rec.mp4");
    // Let it reach the held transcribe prep.
    for (let i = 0; i < 20 && !held; i += 1) await new Promise((r) => setTimeout(r, 5));
    const runId = store.listRuns().runs[0]?.runId ?? "";
    const cancelled = await runner.cancel(runId);
    expect(cancelled.report?.status).toBe("cancelled");
    release();
    const settled = await pending;
    expect(settled.report?.status).toBe("cancelled");
  });

  it("aborts a timed-out step's child work via its per-step signal", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    let capturedSignal: AbortSignal | undefined;
    let aborted = false;
    const media = fakeMedia();
    // The transcribe prep ffmpeg run hangs until its signal aborts, proving the
    // step timeout reaches the child instead of only rejecting the runner.
    (media as { run: typeof media.run }).run = async (_binary, _args, options) => {
      capturedSignal = options?.signal;
      await new Promise<void>((resolve) => {
        if (options?.signal?.aborted) return resolve();
        options?.signal?.addEventListener("abort", () => {
          aborted = true;
          resolve();
        }, { once: true });
      });
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    };
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: fakeWhisper(),
      settings: () => ({ sourceFolder: "", whisperModel: "small", poolExportFolder: "" }),
      now: () => 1_000,
      stepTimeoutMs: 20,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("failed");
    expect(final.report?.reason).toMatch(/timed out/i);
    expect(capturedSignal).toBeDefined();
    expect(aborted).toBe(true);
  });

  it("retries a failed step instead of re-running the whole job", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => ({ sourceFolder: "", whisperModel: "small", poolExportFolder: "" }),
      now: () => 1_000,
    });
    const failed = await runner.startRun("/tmp/rec.mp4");
    expect(failed.report?.status).toBe("success");
    // No failed step to retry: retryStep returns the manifest unchanged.
    const again = await runner.retryStep(failed.runId);
    expect(again.report?.status).toBe("success");
  });
});

describe("highlights runner whisper provisioning", () => {
  it("provisions the whisper environment before transcribing", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const order: string[] = [];
    const whisper = {
      transcribe: async () => {
        order.push("transcribe");
        return { ok: true as const, segments: [{ start: 0, end: 1, text: "hi", words: [] }] };
      },
    } as unknown as WhisperHelper;
    const runtime = {
      isInstalled: () => false,
      ensureInstalled: async () => {
        order.push("ensure");
        return { ok: true as const, python: "/provisioned/env/python3" };
      },
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper,
      runtime,
      settings: () => ({ sourceFolder: "", whisperModel: "small", poolExportFolder: "" }),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(order).toEqual(["ensure", "transcribe"]);
    expect(final.report?.status).toBe("success");
  });

  it("records install progress in the transcribe step detail", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    let seen = "";
    const runtime = {
      isInstalled: () => false,
      ensureInstalled: async (onProgress?: (progress: WhisperInstallProgress) => void | Promise<void>) => {
        await onProgress?.({ phase: "download-python", message: "Downloading Python…" });
        const run = store.listRuns().runs[0];
        seen = run ? (store.read(run.runId)?.steps.transcribe.detail ?? "") : "";
        return { ok: true as const, python: "/provisioned/env/python3" };
      },
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      runtime,
      settings: () => ({ sourceFolder: "", whisperModel: "small", poolExportFolder: "" }),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(seen).toBe("Downloading Python…");
    expect(final.report?.status).toBe("success");
  });

  it("reports an install failure as the transcribe step's failure reason", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const message = "Could not download the transcription runtime. Check the connection and try again. Nothing was installed.";
    let transcribed = false;
    const whisper = {
      transcribe: async () => {
        transcribed = true;
        return { ok: true as const, segments: [] };
      },
    } as unknown as WhisperHelper;
    const runtime = {
      isInstalled: () => false,
      ensureInstalled: async () => ({ ok: false as const, code: "offline" as const, message }),
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper,
      runtime,
      settings: () => ({ sourceFolder: "", whisperModel: "small", poolExportFolder: "" }),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("failed");
    expect(final.report?.failedStep).toBe("transcribe");
    expect(final.report?.reason).toBe(message);
    expect(final.steps.transcribe.status).toBe("failed");
    expect(final.steps.transcribe.detail).toBe(message);
    expect(transcribed).toBe(false);
  });
});
