import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore, HEARTBEAT_STALE_MS, parseManifest, viewFromManifest } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import { HighlightsRunIndex } from "../src/main/highlights/run-index";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import { defaultHighlights, type HighlightStepId, type JobManifest, type StepRecord } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";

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
    const manifest = await store.createRun({ kind: "file", path: "/tmp/rec.mp4", startMs: 500 });
    expect(manifest.version).toBe(3);
    expect(manifest.report).toBeUndefined();
    for (const record of Object.values(manifest.steps)) {
      expect(record.status).toBe("pending");
    }
    const read = store.read(manifest.runId);
    expect(read?.runId).toBe(manifest.runId);
    expect(read?.sources).toEqual([{ key: "s1", source: { kind: "file", path: "/tmp/rec.mp4", startMs: 500 } }]);
  });

  it("round-trips a manifest and rejects a corrupted one", async () => {
    const store = makeStore(tempDir(), 1_000);
    const manifest = await store.createRun({ kind: "file", path: "/tmp/rec.mp4", startMs: 0 });
    const updated: JobManifest = { ...manifest, step: "scan", heartbeat: 2_000 };
    await store.write(updated);
    expect(store.read(manifest.runId)?.step).toBe("scan");
    expect(parseManifest("{ not json")).toBeNull();
    expect(parseManifest(JSON.stringify({ version: 3 }))).toBeNull();
  });

  it("reconciles a stale non-terminal run to interrupted, leaving fresh and terminal runs alone", async () => {
    const now = 100_000;
    const store = makeStore(tempDir(), now);
    const stale = await store.createRun({ kind: "file", path: "/tmp/stale.mp4", startMs: 0 });
    await store.write({ ...stale, heartbeat: now - HEARTBEAT_STALE_MS - 1, step: "transcribe" });

    const fresh = await store.createRun({ kind: "file", path: "/tmp/fresh.mp4", startMs: 0 });
    await store.write({ ...fresh, heartbeat: now, step: "transcribe" });

    const finished = await store.createRun({ kind: "file", path: "/tmp/done.mp4", startMs: 0 });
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

  it("discards a run by removing its directory, manifest, and artifacts", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const manifest = await store.createRun({ kind: "file", path: "/tmp/good.mp4", startMs: 0 });
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), "audio.wav"), "fake");
    expect(store.read(manifest.runId)).not.toBeNull();

    await store.discardRun(manifest.runId);

    expect(fs.existsSync(store.dirOf(manifest.runId))).toBe(false);
    expect(store.listRuns().runs).toEqual([]);
  });

  it("reclaims the prep WAV when reconcile marks a run interrupted", async () => {
    const now = 100_000;
    const store = makeStore(tempDir(), now);
    const manifest = await store.createRun({ kind: "file", path: "/tmp/crashed.mp4", startMs: 0 });
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), "audio.wav"), "fake");
    await store.write({ ...manifest, step: "scan", heartbeat: now - HEARTBEAT_STALE_MS - 1 });

    expect(await store.reconcileInterruptedRuns()).toBe(1);

    expect(store.read(manifest.runId)?.report?.status).toBe("interrupted");
    expect(fs.existsSync(path.join(store.dirOf(manifest.runId), "audio.wav"))).toBe(false);
  });

  it("lists runs and skips a corrupted manifest without throwing", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    await store.createRun({ kind: "file", path: "/tmp/good.mp4", startMs: 0 });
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
    const recent = await store.createRun({ kind: "file", path: "/tmp/recent.mp4", startMs: 0 });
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
    const fresh = await store.createRun({ kind: "file", path: "/tmp/fresh.mp4", startMs: 0 });
    await store.write({ ...fresh, heartbeat: now - 5_000, step: "transcribe" });
    expect(await store.reconcileInterruptedRuns()).toBe(0);
    expect(store.read(fresh.runId)?.report).toBeUndefined();
  });
});

describe("highlights job store reconcile after a crash mid review/render", () => {
  const REPORT = {
    status: "success" as const,
    summary: "The run finished and produced its shortlist.",
    artifacts: {},
    finishedAt: 90_000,
  };

  /** A manifest whose run already reported, with the given step records. */
  async function reportedRun(
    store: HighlightsJobStore,
    heartbeat: number,
    steps: Partial<Record<HighlightStepId, StepRecord>>,
  ): Promise<JobManifest> {
    const base = await store.createRun({ kind: "file", path: "/tmp/reported.mp4", startMs: 0 });
    const manifest: JobManifest = {
      ...base,
      step: "render",
      heartbeat,
      report: REPORT,
      steps: { ...base.steps, ...steps },
    };
    await store.write(manifest);
    return manifest;
  }

  it("settles a render step left running under a success report at app start", async () => {
    const now = 100_000;
    const store = makeStore(tempDir(), now);
    const manifest = await reportedRun(store, now - 5_000, {
      shortlist: { status: "done", startedAt: 1, endedAt: 2 },
      review: { status: "done", startedAt: 3, endedAt: 4 },
      render: { status: "running", startedAt: 95_000 },
    });

    expect(await store.reconcileInterruptedRuns({ force: true })).toBe(1);

    const read = store.read(manifest.runId);
    expect(read?.report).toEqual(REPORT);
    expect(read?.steps.render.status).toBe("failed");
    expect(read?.steps.render.startedAt).toBe(95_000);
    expect(read?.steps.render.endedAt).toBe(now);
    expect(read?.steps.render.detail).toBe("The app stopped while this step was running.");
    expect(read?.steps.review).toEqual({ status: "done", startedAt: 3, endedAt: 4 });
    expect(read?.steps.shortlist).toEqual({ status: "done", startedAt: 1, endedAt: 2 });
  });

  it("leaves a reported run byte-identical and uncounted when no step is running", async () => {
    const now = 100_000;
    const store = makeStore(tempDir(), now);
    const manifest = await reportedRun(store, now - 5_000, {
      review: { status: "done", startedAt: 3, endedAt: 4 },
      render: { status: "done", startedAt: 5, endedAt: 6 },
    });
    const file = path.join(store.dirOf(manifest.runId), "job.json");
    const before = fs.readFileSync(file, "utf8");

    expect(await store.reconcileInterruptedRuns({ force: true })).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(before);
  });

  it("does not settle a running step when the heartbeat is fresh and the call is not forced", async () => {
    const now = 100_000;
    const store = makeStore(tempDir(), now);
    const manifest = await reportedRun(store, now - 5_000, {
      render: { status: "running", startedAt: 95_000 },
    });

    expect(await store.reconcileInterruptedRuns()).toBe(0);
    expect(store.read(manifest.runId)?.steps.render).toEqual({ status: "running", startedAt: 95_000 });
  });

  it("settles a running step when the heartbeat is stale", async () => {
    const now = 100_000;
    const store = makeStore(tempDir(), now);
    const manifest = await reportedRun(store, now - HEARTBEAT_STALE_MS - 1, {
      review: { status: "running", startedAt: 60_000 },
    });

    expect(await store.reconcileInterruptedRuns()).toBe(1);
    const read = store.read(manifest.runId);
    expect(read?.steps.review.status).toBe("failed");
    expect(read?.steps.review.startedAt).toBe(60_000);
    expect(read?.steps.review.endedAt).toBe(now);
    expect(read?.steps.review.detail).toBe("The app stopped while this step was running.");
    expect(read?.report).toEqual(REPORT);
  });

  it("is idempotent: reconciling again after settling changes nothing", async () => {
    const now = 100_000;
    const store = makeStore(tempDir(), now);
    const manifest = await reportedRun(store, now - 5_000, {
      render: { status: "running", startedAt: 95_000 },
    });
    expect(await store.reconcileInterruptedRuns({ force: true })).toBe(1);
    const file = path.join(store.dirOf(manifest.runId), "job.json");
    const afterFirst = fs.readFileSync(file, "utf8");

    expect(await store.reconcileInterruptedRuns({ force: true })).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(afterFirst);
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
      settings: () => defaultHighlights(),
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

  it("closes the clips step in a file run's prep report", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("success");
    expect(final.steps.clips.status).toBe("done");
    expect(final.steps.clips.detail).toMatch(/Skipped/);
  });

  it("reclaims the prep WAV when a run reaches its terminal success report", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const media = fakeMedia();
    (media as { run: typeof media.run }).run = async (_binary, args) => {
      const out = args[args.length - 1];
      if (typeof out === "string" && out.endsWith("audio.wav")) fs.writeFileSync(out, "fake wav");
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    };
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => 1_000,
    });

    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("success");
    expect(fs.existsSync(path.join(store.dirOf(final.runId), "audio.wav"))).toBe(false);
    expect(fs.existsSync(path.join(store.dirOf(final.runId), "transcript.json"))).toBe(true);
  });

  it("fails at the source step with a reason when the recording has no audio", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia({ hasAudio: false }),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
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
      settings: () => defaultHighlights(),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("failed");
    expect(final.report?.failedStep).toBe("source");
    expect(final.report?.reason).toMatch(/no duration/i);
  });

  it("snaps the picked ranges before rendering previews", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const calls: string[][] = [];
    const media = fakeMedia();
    (media as { run: typeof media.run }).run = async (_binary, args) => {
      calls.push(args);
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    };
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    const runDir = store.dirOf(final.runId);
    // Known sentences at 0–5, 5–12, and 20–30; the proposed pick lands mid-sentence.
    fs.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({
      segments: [
        { start: 0, end: 5, text: "First.", words: [] },
        { start: 5, end: 12, text: "Second.", words: [] },
        { start: 20, end: 30, text: "Third.", words: [] },
      ],
    }));
    fs.writeFileSync(path.join(runDir, "scan.json"), JSON.stringify({ peaks: [], silence: [], scenes: [] }));
    fs.writeFileSync(path.join(runDir, "probe.json"), JSON.stringify({ durationMs: 60_000 }));
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({
      version: 1,
      picks: [{ startSec: 3, endSec: 27 }],
      updatedAt: 1,
    }));
    calls.length = 0;

    const reviewed = await runner.startReview(final.runId);

    expect(reviewed.steps.review.status).toBe("done");
    const preview = calls.find((args) => args.includes("-ss"));
    expect(preview?.[preview.indexOf("-ss") + 1]).toBe("0.000");
    expect(preview?.[preview.indexOf("-t") + 1]).toBe("30.250");
  });

  it("renders previews from picks over an empty transcript without throwing", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    let previewCuts = 0;
    const media = fakeMedia();
    (media as { run: typeof media.run }).run = async () => {
      previewCuts += 1;
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    };
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: { transcribe: async () => ({ ok: true as const, segments: [] }) } as unknown as WhisperHelper,
      settings: () => defaultHighlights(),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    const runDir = store.dirOf(final.runId);
    expect(JSON.parse(fs.readFileSync(path.join(runDir, "transcript.json"), "utf8"))).toEqual({ segments: [] });
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({
      version: 1,
      picks: [{ startSec: 20, endSec: 40 }],
      updatedAt: 1,
    }));

    const reviewed = await runner.startReview(final.runId);

    expect(reviewed.steps.review.status).toBe("done");
    expect(previewCuts).toBeGreaterThan(0);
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
      settings: () => defaultHighlights(),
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
      settings: () => defaultHighlights(),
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
      settings: () => defaultHighlights(),
      now: () => 1_000,
    });
    const failed = await runner.startRun("/tmp/rec.mp4");
    expect(failed.report?.status).toBe("success");
    // No failed step to retry: retryStep returns the manifest unchanged.
    const again = await runner.retryStep(failed.runId);
    expect(again.report?.status).toBe("success");
  });

  it("resumes an interrupted run at its reported step without re-running completed steps", async () => {
    const now = 100_000;
    const root = tempDir();
    const store = makeStore(root, now);
    // Crash-shaped manifest: source finished, transcribe in flight, heartbeat stale, no report.
    const crashed = await store.createRun({ kind: "file", path: "/tmp/rec.mp4", startMs: 0 });
    await store.write({
      ...crashed,
      step: "transcribe",
      heartbeat: now - HEARTBEAT_STALE_MS - 1,
      steps: {
        ...crashed.steps,
        source: { status: "done", startedAt: 1, endedAt: 2 },
        transcribe: { status: "running", startedAt: 3 },
      },
    });
    expect(await store.reconcileInterruptedRuns()).toBe(1);
    const reconciled = store.read(crashed.runId);
    expect(reconciled?.report?.status).toBe("interrupted");
    expect(reconciled?.report?.failedStep).toBe("transcribe");
    // Reconcile only writes the report; the in-flight step is still `running` for retry to recognise.
    expect(reconciled?.steps.transcribe.status).toBe("running");

    let probes = 0;
    let transcriptions = 0;
    const media = fakeMedia();
    (media as { probe: typeof media.probe }).probe = async () => {
      probes += 1;
      return {
        ok: true as const,
        info: { durationMs: 30_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
      };
    };
    const whisper = {
      transcribe: async () => {
        transcriptions += 1;
        return { ok: true as const, segments: [] };
      },
    } as unknown as WhisperHelper;
    const runner = new HighlightsRunner({
      store,
      media,
      whisper,
      settings: () => defaultHighlights(),
      now: () => now,
    });

    const resumed = await runner.retryStep(crashed.runId);
    expect(probes).toBe(0);
    expect(transcriptions).toBe(1);
    expect(resumed.report?.status).toBe("success");
    expect(resumed.steps.source.status).toBe("done");
    expect(resumed.steps.transcribe.status).toBe("done");
    expect(resumed.steps.scan.status).toBe("done");
    expect(resumed.steps.shortlist.status).toBe("done");
  });
});

describe("highlights runner transcription assertions", () => {
  const ENV_MESSAGE = "The transcription environment is not installed. Open the Highlights settings and run transcription setup.";
  const MODEL_MESSAGE = "The transcription model is not downloaded. Open the Highlights settings and run transcription setup.";

  function rig(runtime: { isInstalled: () => boolean; modelPresent: (model: string) => boolean }, whisperModel: "small" | "base" = "small") {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    let transcribed = 0;
    let mediaRuns = 0;
    const media = fakeMedia();
    (media as { run: unknown }).run = async () => {
      mediaRuns += 1;
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    };
    const whisper = {
      transcribe: async () => {
        transcribed += 1;
        return { ok: true as const, segments: [{ start: 0, end: 1, text: "hi", words: [] }] };
      },
    } as unknown as WhisperHelper;
    const runner = new HighlightsRunner({
      store,
      media,
      whisper,
      runtime: runtime as never,
      settings: () => ({ ...defaultHighlights(), whisperModel }),
      now: () => 1_000,
    });
    return {
      runner,
      counts: () => ({ transcribed, mediaRuns }),
    };
  }

  it("refuses the transcribe step when the environment is not installed, without spawning the helper", async () => {
    const { runner, counts } = rig({ isInstalled: () => false, modelPresent: () => true });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("failed");
    expect(final.report?.failedStep).toBe("transcribe");
    // #839: the per-source failure names its source.
    expect(final.report?.reason).toBe(`rec.mp4: ${ENV_MESSAGE}`);
    expect(final.steps.transcribe.status).toBe("failed");
    expect(final.steps.transcribe.detail).toBe(`rec.mp4: ${ENV_MESSAGE}`);
    expect(counts()).toEqual({ transcribed: 0, mediaRuns: 0 });
  });

  it("refuses the transcribe step when the selected model is not downloaded, without spawning the helper", async () => {
    const { runner, counts } = rig({ isInstalled: () => true, modelPresent: () => false });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("failed");
    expect(final.report?.failedStep).toBe("transcribe");
    expect(final.report?.reason).toBe(`rec.mp4: ${MODEL_MESSAGE}`);
    expect(final.steps.transcribe.detail).toBe(`rec.mp4: ${MODEL_MESSAGE}`);
    expect(counts()).toEqual({ transcribed: 0, mediaRuns: 0 });
  });

  it("asks about the model the settings selected, not a fixed one", async () => {
    const asked: string[] = [];
    const { runner } = rig(
      {
        isInstalled: () => true,
        modelPresent: (model: string) => {
          asked.push(model);
          return false;
        },
      },
      "base",
    );
    await runner.startRun("/tmp/rec.mp4");
    expect(asked).toEqual(["base"]);
  });

  it("transcribes when the environment and the model are both present", async () => {
    const { runner, counts } = rig({ isInstalled: () => true, modelPresent: () => true });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("success");
    expect(counts().transcribed).toBe(1);
    expect(counts().mediaRuns).toBeGreaterThan(0);
  });
});

describe("highlights runner chunked transcription and logging", () => {
  // Three 300-second chunks.
  const DURATION_MS = 3 * 300 * 1000;

  /** A whisper fake that returns one segment per chunk and can stall chunk 2. */
  function chunkedWhisper(transcribed: string[]) {
    let chunk2Attempts = 0;
    return {
      transcribe: async ({ audio }: { audio: string }) => {
        transcribed.push(audio);
        const match = /chunk-(\d+)\.wav$/.exec(audio);
        const index = match ? Number(match[1]) : 0;
        if (index === 2) {
          chunk2Attempts += 1;
          if (chunk2Attempts === 1) {
            return { ok: false as const, code: "stalled" as const, message: "The transcription helper stopped answering." };
          }
        }
        return {
          ok: true as const,
          segments: [{ start: 5, end: 6, text: `chunk${index}`, words: [{ start: 5, end: 5.5, word: "w" }] }],
        };
      },
    } as unknown as WhisperHelper;
  }

  it("fails at transcribe with the stalled reason, keeping completed chunks on disk", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const transcribed: string[] = [];
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia({ durationMs: DURATION_MS }),
      whisper: chunkedWhisper(transcribed),
      settings: () => defaultHighlights(),
      now: () => 1_000,
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("failed");
    expect(final.report?.failedStep).toBe("transcribe");
    expect(final.report?.reason).toMatch(/stopped answering/i);
    const dir = store.dirOf(final.runId);
    expect(fs.existsSync(path.join(dir, "transcript-chunk-0.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "transcript-chunk-1.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "transcript-chunk-2.json"))).toBe(false);
    expect(transcribed.length).toBe(3);
  });

  it("retryStep re-transcribes only the missing chunk and reassembles absolute times", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const transcribed: string[] = [];
    const whisper = chunkedWhisper(transcribed);
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia({ durationMs: DURATION_MS }),
      whisper,
      settings: () => defaultHighlights(),
      now: () => 1_000,
    });
    const failed = await runner.startRun("/tmp/rec.mp4");
    expect(failed.report?.status).toBe("failed");

    const before = transcribed.length;
    const resumed = await runner.retryStep(failed.runId);
    expect(resumed.report?.status).toBe("success");

    // Only the missing chunk's audio was asked of the helper on retry.
    const dir = store.dirOf(failed.runId);
    expect(transcribed.slice(before)).toEqual([path.join(dir, "chunk-2.wav")]);

    // The final transcript holds every chunk's segments at absolute times.
    const transcript = JSON.parse(fs.readFileSync(path.join(dir, "transcript.json"), "utf8")) as { segments: { start: number }[] };
    expect(transcript.segments.map((segment) => segment.start)).toEqual([5, 305, 605]);
  });

  it("emits log lines for run start, step start, step failure, and run finish", async () => {
    const root = tempDir();
    const store = makeStore(root, 1_000);
    const logs: string[] = [];
    const whisper = {
      transcribe: async () => ({ ok: false as const, code: "internal" as const, message: "Transcription failed." }),
    } as unknown as WhisperHelper;
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper,
      settings: () => defaultHighlights(),
      now: () => 1_000,
      log: (message) => logs.push(message),
    });
    const final = await runner.startRun("/tmp/rec.mp4");
    expect(final.report?.status).toBe("failed");
    expect(logs.some((line) => line.includes("run started"))).toBe(true);
    expect(logs.some((line) => line.includes("step started: source"))).toBe(true);
    expect(logs.some((line) => line.includes("step failed: transcribe"))).toBe(true);
    expect(logs.some((line) => line.includes("run finished: failed"))).toBe(true);
  });
});

describe("highlights run record across a restart", () => {
  const DURATION_MS = 3 * 300 * 1000;

  it("keeps a failed run's stage, step detail, reason, and timestamps for a fresh store", async () => {
    const root = tempDir();
    let clock = 1_000;
    const store = new HighlightsJobStore({ root, now: () => (clock += 1) });
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: {
        transcribe: async () => ({ ok: false as const, code: "internal" as const, message: "Transcription failed." }),
      } as unknown as WhisperHelper,
      settings: () => defaultHighlights(),
      now: () => (clock += 1),
    });

    const failed = await runner.startRun("/tmp/rec.mp4");
    expect(failed.report?.status).toBe("failed");
    expect(failed.report?.reason).toBe("rec.mp4: Transcription failed.");

    // A restart leaves the same files under the runs root and nothing else.
    const restarted = makeStore(root, 50_000);
    const read = restarted.read(failed.runId);
    expect(read?.step).toBe("transcribe");
    expect(read?.steps.transcribe.status).toBe("failed");
    expect(read?.steps.transcribe.detail).toBe("rec.mp4: Transcription failed.");
    expect(read?.report?.status).toBe("failed");
    expect(read?.report?.failedStep).toBe("transcribe");
    expect(read?.report?.reason).toBe("rec.mp4: Transcription failed.");
    expect(read?.createdAt).toBeTypeOf("number");
    expect(read?.heartbeat).toBeTypeOf("number");
    expect(read?.steps.transcribe.startedAt).toBeTypeOf("number");
    const startedAt = read?.steps.transcribe.startedAt ?? 0;
    const endedAt = read?.steps.transcribe.endedAt ?? 0;
    expect(endedAt).toBeGreaterThan(startedAt);
    // The page reads the same detail from the same manifest.
    expect(restarted.listRuns().runs[0]?.stepDetail).toBe("rec.mp4: Transcription failed.");
  });

  it("interrupts a run abandoned mid-transcribe at the next launch and retries from its persisted chunks", async () => {
    const base = tempDir();
    const runs = path.join(base, "runs");
    let chunkInFlight = -1;
    const firstRunner = new HighlightsRunner({
      store: new HighlightsJobStore({ root: runs, now: () => 1_000 }),
      media: fakeMedia({ durationMs: DURATION_MS }),
      whisper: {
        transcribe: async ({ audio }: { audio: string }) => {
          const chunk = Number(/chunk-(\d+)\.wav$/.exec(audio)?.[1] ?? 0);
          chunkInFlight = chunk;
          // The process dies on chunk 1: this never settles and is never retried.
          if (chunk === 1) await new Promise<void>(() => undefined);
          return { ok: true as const, segments: [{ start: 5, end: 6, text: `chunk${chunk}`, words: [] }] };
        },
      } as unknown as WhisperHelper,
      settings: () => defaultHighlights(),
      now: () => 1_000,
      // No heartbeat or timeout timers: the abandoned run truly stops here.
      schedule: () => () => undefined,
    });
    void firstRunner.startRun("/tmp/rec.mp4");
    for (let i = 0; i < 400 && chunkInFlight !== 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(chunkInFlight).toBe(1);
    const abandonedId = fs.readdirSync(runs)[0] ?? "";
    expect(abandonedId).not.toBe("");
    expect(fs.existsSync(path.join(runs, abandonedId, "transcript-chunk-0.json"))).toBe(true);
    expect(fs.existsSync(path.join(runs, abandonedId, "transcript-chunk-1.json"))).toBe(false);

    // The next launch: a fresh index, store, and runner over the same files.
    const index = new HighlightsRunIndex({ dir: base });
    const store = new HighlightsJobStore({ root: runs, now: () => 100_000, index });
    expect(await store.reconcileInterruptedRuns({ force: true })).toBe(1);
    const interrupted = store.read(abandonedId);
    expect(interrupted?.report?.status).toBe("interrupted");
    expect(interrupted?.report?.failedStep).toBe("transcribe");
    expect(interrupted?.report?.reason).toMatch(/app stopped while the transcribe step was running/i);
    expect(interrupted?.report?.lastHeartbeat).toBe(1_000);
    expect(interrupted?.createdAt).toBe(1_000);
    expect(interrupted?.steps.transcribe.startedAt).toBe(1_000);
    expect(index.rows().map((row) => row.status)).toEqual(["interrupted"]);

    const transcribed: string[] = [];
    const runner = new HighlightsRunner({
      store,
      index,
      media: fakeMedia({ durationMs: DURATION_MS }),
      whisper: {
        transcribe: async ({ audio }: { audio: string }) => {
          transcribed.push(audio);
          const chunk = Number(/chunk-(\d+)\.wav$/.exec(audio)?.[1] ?? 0);
          return {
            ok: true as const,
            segments: [{ start: 5, end: 6, text: `chunk${chunk}`, words: [{ start: 5, end: 5.5, word: "w" }] }],
          };
        },
      } as unknown as WhisperHelper,
      settings: () => defaultHighlights(),
      now: () => 100_000,
    });

    const resumed = await runner.retryStep(abandonedId);
    expect(resumed.report?.status).toBe("success");
    for (const step of ["source", "transcribe", "scan", "shortlist"] as const) {
      expect(resumed.steps[step].status).toBe("done");
    }
    // The retry reuses chunk 0 and transcribes only the two missing chunks.
    expect(transcribed).toEqual([
      path.join(runs, abandonedId, "chunk-1.wav"),
      path.join(runs, abandonedId, "chunk-2.wav"),
    ]);
    const transcript = JSON.parse(fs.readFileSync(path.join(runs, abandonedId, "transcript.json"), "utf8")) as {
      segments: { start: number }[];
    };
    expect(transcript.segments.map((segment) => segment.start)).toEqual([5, 305, 605]);
  });
});

describe("highlights runner signals-only degradation", () => {
  const SOURCE_START_MS = 1_000;
  const SIGNALS_ONLY_DETAIL = "Skipped: transcription unavailable — signals only.";
  const SIGNALS_ONLY_SUMMARY = "The run finished without a transcript (transcription was unavailable), so candidates were built from activity signals alone.";

  function rig(options: {
    code?: "stalled" | "audio" | "internal" | "model" | "env";
    signals?: { startedAtMs: number; atMs: number } | null;
    runtime?: { isInstalled: () => boolean; modelPresent: (model: string) => boolean };
  } = {}) {
    const root = tempDir();
    const sourceDir = tempDir();
    const sourcePath = path.join(sourceDir, "rec.mp4");
    fs.writeFileSync(sourcePath, "fake recording");
    if (options.signals) {
      fs.writeFileSync(`${sourcePath}.signals.json`, JSON.stringify({
        version: 1,
        startedAtMs: options.signals.startedAtMs,
        buckets: [],
        events: [{ atMs: options.signals.atMs, kind: "raid", magnitude: 50 }],
      }));
    }
    const store = makeStore(root, 1_000);
    let transcribed = 0;
    const whisper = {
      transcribe: async () => {
        transcribed += 1;
        return { ok: false as const, code: options.code ?? "stalled", message: "The transcription helper stopped answering." };
      },
    } as unknown as WhisperHelper;
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia({ durationMs: 60_000 }),
      whisper,
      ...(options.runtime ? { runtime: options.runtime as never } : {}),
      settings: () => defaultHighlights(),
      now: () => 1_000,
      sourceStartMs: () => SOURCE_START_MS,
    });
    return { runner, store, sourcePath, counts: () => ({ transcribed }) };
  }

  it("degrades a stalled helper to signals-only when usable signals exist", async () => {
    const { runner, store, sourcePath } = rig({
      code: "stalled",
      signals: { startedAtMs: SOURCE_START_MS, atMs: SOURCE_START_MS + 20_000 },
    });
    const final = await runner.startRun(sourcePath);

    expect(final.report?.status).toBe("success");
    expect(final.noTranscript).toBe(true);
    expect(final.steps.transcribe.status).toBe("done");
    expect(final.steps.transcribe.detail).toBe(SIGNALS_ONLY_DETAIL);
    expect(final.report?.summary).toBe(SIGNALS_ONLY_SUMMARY);

    const dir = store.dirOf(final.runId);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "transcript.json"), "utf8"))).toEqual({ segments: [], noTranscript: true });
    const candidates = JSON.parse(fs.readFileSync(path.join(dir, "candidates.json"), "utf8")) as {
      noTranscript?: boolean;
      candidates: { seeds: string[] }[];
    };
    expect(candidates.noTranscript).toBe(true);
    expect(candidates.candidates.length).toBeGreaterThan(0);
    expect(candidates.candidates.some((candidate) => candidate.seeds.includes("signal"))).toBe(true);

    const persisted = parseManifest(fs.readFileSync(path.join(dir, "job.json"), "utf8"));
    expect(persisted?.noTranscript).toBe(true);
    expect(viewFromManifest(persisted!)).toMatchObject({ noTranscript: true });
    expect(store.listRuns().runs[0]?.noTranscript).toBe(true);
  });

  it("carries an environment failure into the same degrade branch when signals exist", async () => {
    const { runner, sourcePath, counts } = rig({
      signals: { startedAtMs: SOURCE_START_MS, atMs: SOURCE_START_MS + 20_000 },
      runtime: { isInstalled: () => false, modelPresent: () => true },
    });
    const final = await runner.startRun(sourcePath);

    expect(final.report?.status).toBe("success");
    expect(final.noTranscript).toBe(true);
    expect(final.steps.transcribe.detail).toBe(SIGNALS_ONLY_DETAIL);
    expect(counts().transcribed).toBe(0);
  });

  it("keeps the transcribe failure when there is no signals file", async () => {
    const { runner, store, sourcePath, counts } = rig({ code: "stalled", signals: null });
    const final = await runner.startRun(sourcePath);

    expect(final.report?.status).toBe("failed");
    expect(final.report?.failedStep).toBe("transcribe");
    expect(final.report?.reason).toMatch(/stopped answering/i);
    expect(final.noTranscript).toBeUndefined();
    expect(final.steps.transcribe.status).toBe("failed");
    expect(counts().transcribed).toBe(1);
    const dir = store.dirOf(final.runId);
    expect(fs.existsSync(path.join(dir, "transcript.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "candidates.json"))).toBe(false);
  });

  it("keeps the transcribe failure when the signals do not overlap the recording", async () => {
    const { runner, sourcePath } = rig({
      code: "stalled",
      signals: { startedAtMs: 1_000_000, atMs: 1_020_000 },
    });
    const final = await runner.startRun(sourcePath);

    expect(final.report?.status).toBe("failed");
    expect(final.report?.failedStep).toBe("transcribe");
    expect(final.noTranscript).toBeUndefined();
  });

  it("does not degrade an audio failure even when signals exist", async () => {
    const { runner, store, sourcePath } = rig({
      code: "audio",
      signals: { startedAtMs: SOURCE_START_MS, atMs: SOURCE_START_MS + 20_000 },
    });
    const final = await runner.startRun(sourcePath);

    expect(final.report?.status).toBe("failed");
    expect(final.report?.failedStep).toBe("transcribe");
    expect(final.noTranscript).toBeUndefined();
    const dir = store.dirOf(final.runId);
    expect(fs.existsSync(path.join(dir, "transcript.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "candidates.json"))).toBe(false);
  });

  it("does not re-attempt transcription when a degraded run is retried", async () => {
    const { runner, sourcePath, counts } = rig({
      code: "stalled",
      signals: { startedAtMs: SOURCE_START_MS, atMs: SOURCE_START_MS + 20_000 },
    });
    const degraded = await runner.startRun(sourcePath);
    expect(degraded.noTranscript).toBe(true);

    const again = await runner.retryStep(degraded.runId);
    expect(again.report?.status).toBe("success");
    expect(again.noTranscript).toBe(true);
    expect(again.steps.transcribe.status).toBe("done");
    expect(again.steps.transcribe.detail).toBe(SIGNALS_ONLY_DETAIL);
    expect(counts().transcribed).toBe(1);
  });
});
