import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore, HEARTBEAT_STALE_MS, emptySteps, highlightsRoot, runsRoot } from "../src/main/highlights/job-store";
import type { MediaRunner } from "../src/main/highlights/media";
import { HighlightsRunIndex, HIGHLIGHTS_RUN_INDEX_FILE, runIndexRow, type FinishedManifest } from "../src/main/highlights/run-index";
import { HighlightsRunner } from "../src/main/highlights/runner";
import { HighlightsService } from "../src/main/highlights/service";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import type { WhisperRuntime } from "../src/main/highlights/whisper-runtime";
import { defaultHighlights, type HighlightsRunIndexRow, type JobManifest } from "../src/shared/highlights";
import { flushDurableWrites, setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import { expectPrivateMode } from "./expect-mode";

/** Obviously fake secrets. None of these looks like a real credential. */
const FAKE = {
  bearer: "FAKE-BEARER-VALUE-0000",
  queryKey: "FAKE-QUERY-KEY-0000",
};

function row(n: number, patch: Partial<HighlightsRunIndexRow> = {}): HighlightsRunIndexRow {
  return {
    runId: `run-${n}`,
    sourceName: `recording-${n}.mp4`,
    sourceKind: "file",
    status: "success",
    startedAt: 1_700_000_000_000 + n * 10,
    finishedAt: 1_700_000_000_005 + n * 10,
    ...patch,
  };
}

function writeIndexFile(dir: string, value: unknown): void {
  const file = path.join(dir, HIGHLIGHTS_RUN_INDEX_FILE);
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), { mode: 0o600 });
}

function saved(index: HighlightsRunIndex): { version: number; rows: HighlightsRunIndexRow[] } {
  return JSON.parse(fs.readFileSync(index.file, "utf8")) as { version: number; rows: HighlightsRunIndexRow[] };
}

function fakeMedia(options: { hasAudio?: boolean; message?: string } = {}): MediaRunner {
  return {
    probe: async () => (options.hasAudio === false
      ? { ok: false as const, code: "missing" as const, message: options.message ?? "The recording has no audio track." }
      : {
        ok: true as const,
        info: { durationMs: 30_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
      }),
    run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
  } as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {
    transcribe: async () => ({ ok: true as const, segments: [{ start: 0, end: 2, text: "hello", words: [] }] }),
  } as unknown as WhisperHelper;
}

/** A provisioner that is already installed, so no run reaches for the network. */
const installedRuntime = {
  isInstalled: () => true,
  modelPresent: () => true,
  ensureInstalled: async () => ({ ok: true as const, python: "/fake/python" }),
} as unknown as WhisperRuntime;

const dirs: string[] = [];

afterEach(async () => {
  await flushDurableWrites();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

/** A fresh config folder. The Highlights folder and its `runs` folder are derived from it the way the service derives them. */
function configDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-index-"));
  dirs.push(dir);
  return dir;
}

/** A job store, a runner, and the one index both write to. */
function rig(dir: string, media: MediaRunner, now = 1_000) {
  const index = new HighlightsRunIndex({ dir: highlightsRoot(dir) });
  const store = new HighlightsJobStore({ root: runsRoot(dir), now: () => now, index });
  const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => now, index });
  return { index, store, runner };
}

describe("highlights run index store", () => {
  function tmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-index-file-"));
    dirs.push(dir);
    return dir;
  }

  it("saves a version 1 file that is private, oldest first, and reads it back in a new index", async () => {
    const dir = tmp();
    const index = new HighlightsRunIndex({ dir });
    expect(index.rows()).toEqual([]);
    await index.record(row(1));
    await index.record(row(2, { status: "failed", failedStep: "transcribe", reason: "The app stopped." }));

    const file = saved(index);
    expect(file.version).toBe(1);
    expect(file.rows.map((item) => item.runId)).toEqual(["run-1", "run-2"]);
    expect(Object.keys(file.rows[0] ?? {}).sort()).toEqual(["finishedAt", "runId", "sourceKind", "sourceName", "startedAt", "status"]);
    expect(Object.keys(file.rows[1] ?? {}).sort()).toEqual(["failedStep", "finishedAt", "reason", "runId", "sourceKind", "sourceName", "startedAt", "status"]);
    expectPrivateMode(index.file, 0o600);

    const again = new HighlightsRunIndex({ dir });
    expect(again.rows()).toEqual(file.rows);
  });

  it("starts empty on a missing, broken, or newer file", () => {
    const broken = tmp();
    writeIndexFile(broken, "{ not json");
    expect(new HighlightsRunIndex({ dir: broken }).rows()).toEqual([]);

    const wrongShape = tmp();
    writeIndexFile(wrongShape, { version: 1, rows: {} });
    expect(new HighlightsRunIndex({ dir: wrongShape }).rows()).toEqual([]);

    const newer = tmp();
    writeIndexFile(newer, { version: 2, rows: [row(1)] });
    expect(new HighlightsRunIndex({ dir: newer }).rows()).toEqual([]);

    expect(new HighlightsRunIndex({ dir: tmp() }).rows()).toEqual([]);
  });

  it("reads an old-format row without sourceKind, defaulting it to a file source", () => {
    const dir = tmp();
    // A row written by a pre-v2 version carries the derived name but no kind.
    writeIndexFile(dir, {
      version: 1,
      rows: [{ runId: "run-1", sourceName: "stream.mp4", status: "success", startedAt: 1, finishedAt: 2 }],
    });
    const index = new HighlightsRunIndex({ dir });
    expect(index.rows()).toEqual([{
      runId: "run-1",
      sourceName: "stream.mp4",
      sourceKind: "file",
      status: "success",
      startedAt: 1,
      finishedAt: 2,
    }]);
  });

  it("records a multi-source row with kind multi and a sourceCount, and compares it", async () => {
    const dir = tmp();
    const index = new HighlightsRunIndex({ dir });
    const manifest: FinishedManifest = {
      version: 3,
      runId: "run-multi",
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 0 } },
        { key: "s2", source: { kind: "twitch-vod", vodId: "v1", broadcasterId: "b", sessionStartedAtMs: 1, vodCreatedAtMs: 2, vodDurationSec: 300, mutedSegments: null } },
      ],
      createdAt: 1_000,
      updatedAt: 2_000,
      step: "render",
      steps: emptySteps(),
      heartbeat: 2_000,
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
    };
    const row = runIndexRow(manifest);
    expect(row.sourceKind).toBe("multi");
    expect(row.sourceCount).toBe(2);
    expect(row.sourceName).toBe("stream.mp4 + 1 more streams");

    await index.record(row);
    expect(saved(index).rows[0]).toMatchObject({ sourceKind: "multi", sourceCount: 2, sourceName: "stream.mp4 + 1 more streams" });

    // Recording the same row again is not a write: sourceCount is compared too.
    let writes = 0;
    setDurablePerformer(async (request) => {
      writes += 1;
      await writeAtomically(request.file, request.data);
    });
    await index.record(row);
    expect(writes).toBe(0);
  });

  it("keeps sourceCount only when it is a positive integer, and reads a row without one as absent", () => {
    const dir = tmp();
    writeIndexFile(dir, {
      version: 1,
      rows: [
        { runId: "a", sourceName: "x.mp4", sourceKind: "multi", sourceCount: 2, status: "success", startedAt: 1, finishedAt: 2 },
        { runId: "b", sourceName: "y.mp4", sourceKind: "multi", sourceCount: 0, status: "success", startedAt: 1, finishedAt: 2 },
        { runId: "c", sourceName: "z.mp4", sourceKind: "multi", sourceCount: "2", status: "success", startedAt: 1, finishedAt: 2 },
        { runId: "d", sourceName: "w.mp4", sourceKind: "multi", status: "success", startedAt: 1, finishedAt: 2 },
      ],
    });
    const index = new HighlightsRunIndex({ dir });
    const rows = index.rows();
    expect(rows.find((item) => item.runId === "a")).toMatchObject({ sourceKind: "multi", sourceCount: 2 });
    expect(rows.find((item) => item.runId === "b")).not.toHaveProperty("sourceCount");
    expect(rows.find((item) => item.runId === "c")).not.toHaveProperty("sourceCount");
    expect(rows.find((item) => item.runId === "d")).not.toHaveProperty("sourceCount");
  });

  it("drops the rows it cannot read, and keeps the newest row for a run the file names twice", () => {
    const dir = tmp();
    const rows: unknown[] = [
      row(1),
      null,
      { sourceName: "no-id.mp4" },
      { ...row(2), status: "running" },
      { ...row(3), failedStep: "not-a-step" },
      row(4, { status: "failed" }),
      row(4, { status: "success" }),
      "text",
    ];
    writeIndexFile(dir, { version: 1, rows });
    const index = new HighlightsRunIndex({ dir });
    expect(index.rows().map((item) => [item.runId, item.status])).toEqual([
      ["run-1", "success"],
      ["run-3", "success"],
      ["run-4", "success"],
    ]);
    expect(index.rows()[1]).not.toHaveProperty("failedStep");
  });

  it("keeps 500 rows and lets the oldest go", async () => {
    const dir = tmp();
    const index = new HighlightsRunIndex({ dir });
    // Plain writes for the flood: what is under test is the ring, not the disk.
    setDurablePerformer(async (request) => {
      fs.writeFileSync(request.file, request.data);
    });
    let last: Promise<void> = Promise.resolve();
    for (let n = 0; n < 550; n += 1) last = index.record(row(n));
    await last;

    const file = saved(index);
    expect(file.version).toBe(1);
    expect(file.rows).toHaveLength(500);
    expect(file.rows[0]?.runId).toBe("run-50");
    expect(file.rows.at(-1)?.runId).toBe("run-549");
    expect(index.rows()).toHaveLength(500);
    expect(index.rows().some((item) => item.runId === "run-49")).toBe(false);
    await index.record(row(550));
    expect(saved(index).rows[0]?.runId).toBe("run-51");
  });

  it("trims a stored file to the cap when it is loaded, keeping the newest", () => {
    const dir = tmp();
    writeIndexFile(dir, { version: 1, rows: Array.from({ length: 550 }, (_, n) => row(n)) });
    const index = new HighlightsRunIndex({ dir });
    expect(index.rows()).toHaveLength(500);
    expect(index.rows()[0]?.runId).toBe("run-50");
    expect(index.rows().at(-1)?.runId).toBe("run-549");
  });

  it("replaces a run's row where it sits, and does not write a row that is already right", async () => {
    const dir = tmp();
    const index = new HighlightsRunIndex({ dir });
    await index.record(row(1));
    await index.record(row(2, { status: "failed", failedStep: "source", reason: "No audio." }));
    await index.record(row(3));

    // The run ends again: it keeps one row and its place.
    await index.record(row(2, { status: "success", failedStep: undefined, reason: undefined }));
    expect(index.rows().map((item) => [item.runId, item.status])).toEqual([
      ["run-1", "success"],
      ["run-2", "success"],
      ["run-3", "success"],
    ]);
    expect(Object.keys(saved(index).rows[1] ?? {})).not.toContain("reason");

    // The same row again is not a write.
    let writes = 0;
    setDurablePerformer(async (request) => {
      writes += 1;
      await writeAtomically(request.file, request.data);
    });
    await index.record(row(2, { status: "success" }));
    await index.record(row(1));
    expect(writes).toBe(0);
    await index.record(row(3, { status: "cancelled", failedStep: "scan", reason: "Cancelled by the user." }));
    expect(writes).toBe(1);
  });

  it("keeps the rows when a save fails, and the next row saves all of them", async () => {
    const index = new HighlightsRunIndex({ dir: tmp() });
    setDurablePerformer(async () => {
      throw new Error("The disk is full.");
    });
    await expect(index.record(row(1))).resolves.toBeUndefined();
    expect(index.rows().map((item) => item.runId)).toEqual(["run-1"]);
    expect(fs.existsSync(index.file)).toBe(false);

    setDurablePerformer(null);
    await index.record(row(2));
    expect(saved(index).rows.map((item) => item.runId)).toEqual(["run-1", "run-2"]);
  });

  it("gives back copies, redacts a secret in the reason, and bounds the row", async () => {
    const index = new HighlightsRunIndex({ dir: tmp() });
    await index.record(row(1, {
      status: "failed",
      failedStep: "scan",
      reason: `Authorization: Bearer ${FAKE.bearer} could not start the scan.`,
      sourceName: "x".repeat(400),
    }));
    const stored = index.rows()[0];
    const text = fs.readFileSync(index.file, "utf8");
    expect(text).not.toContain(FAKE.bearer);
    expect(stored?.reason).toBe("Authorization: Bearer [redacted] could not start the scan.");
    expect(stored?.sourceName).toHaveLength(255);

    // A reason that is a URL keeps its host and path only.
    await index.record(row(2, { status: "failed", reason: `https://api.example.invalid/v1/probe?api_key=${FAKE.queryKey}` }));
    expect(index.rows()[1]?.reason).toBe("api.example.invalid/v1/probe");

    await index.record(row(3, { status: "failed", reason: "r".repeat(2_000) }));
    expect(index.rows()[2]?.reason).toHaveLength(500);

    if (!stored) throw new Error("missing row");
    stored.runId = "changed";
    expect(index.rows().find((item) => item.sourceName.startsWith("x"))?.runId).toBe("run-1");
  });
});

describe("highlights run index", () => {
  it("lands exactly one row when a run succeeds", async () => {
    const dir = configDir();
    const { index, runner } = rig(dir, fakeMedia());

    const final = await runner.startRun("/recordings/rec.mp4");

    expect(final.report?.status).toBe("success");
    expect(index.rows()).toEqual([{
      runId: final.runId,
      sourceName: "rec.mp4",
      sourceKind: "file",
      status: "success",
      startedAt: 1_000,
      finishedAt: 1_000,
    }]);
    expect(saved(index).rows).toHaveLength(1);
    expectPrivateMode(index.file, 0o600);
    // The index is in the Highlights folder, beside the run folders, not inside one.
    expect(path.relative(dir, index.file)).toBe(path.join("highlights", HIGHLIGHTS_RUN_INDEX_FILE));
  });

  it("lands exactly one row when a run fails at a step", async () => {
    const dir = configDir();
    const { index, runner } = rig(dir, fakeMedia({ hasAudio: false, message: "The recording has no audio track." }));

    const final = await runner.startRun("/recordings/silent.mp4");

    expect(final.report?.status).toBe("failed");
    expect(index.rows()).toEqual([{
      runId: final.runId,
      sourceName: "silent.mp4",
      sourceKind: "file",
      status: "failed",
      startedAt: 1_000,
      finishedAt: 1_000,
      failedStep: "source",
      // #839: the per-source failure names its source.
      reason: "silent.mp4: The recording has no audio track.",
    }]);
    expect(saved(index).rows).toHaveLength(1);
  });

  it("lands one row for a run marked interrupted at load, and a second load does not duplicate it", async () => {
    const dir = configDir();
    const now = 100_000;
    const { index, store } = rig(dir, fakeMedia(), now);
    const crashed = await store.createRun({ kind: "file", path: "/recordings/crashed.mp4", startMs: 0 });
    await store.write({ ...crashed, step: "transcribe", heartbeat: now - HEARTBEAT_STALE_MS - 1 });

    expect(await store.reconcileInterruptedRuns()).toBe(1);
    const rows = index.rows();
    expect(rows).toEqual([{
      runId: crashed.runId,
      sourceName: "crashed.mp4",
      sourceKind: "file",
      status: "interrupted",
      startedAt: now,
      finishedAt: now,
      failedStep: "transcribe",
      reason: "The app stopped while the transcribe step was running.",
    }]);
    expect(saved(index).rows).toHaveLength(1);

    // The next load finds a run that already ended, and leaves its row alone.
    expect(await store.reconcileInterruptedRuns({ force: true })).toBe(0);
    expect(index.rows()).toEqual(rows);
    expect(saved(index).rows).toHaveLength(1);
    // A store built again over the same folder reads the same one row.
    expect(new HighlightsRunIndex({ dir: highlightsRoot(dir) }).rows()).toEqual(rows);
  });

  it("does not record a run again at load when the runner already recorded it", async () => {
    const dir = configDir();
    const { index, store, runner } = rig(dir, fakeMedia());
    const final = await runner.startRun("/recordings/rec.mp4");
    const rows = index.rows();

    expect(await store.reconcileInterruptedRuns({ force: true })).toBe(0);
    expect(index.rows()).toEqual(rows);
    expect(saved(index).rows).toHaveLength(1);
    expect(final.report?.status).toBe("success");
  });

  it("keeps the row when the run's folder is discarded", async () => {
    const dir = configDir();
    const { index, store, runner } = rig(dir, fakeMedia());
    const final = await runner.startRun("/recordings/rec.mp4");
    expect(fs.existsSync(store.dirOf(final.runId))).toBe(true);

    await store.discardRun(final.runId);

    expect(fs.existsSync(store.dirOf(final.runId))).toBe(false);
    expect(store.listRuns().runs).toEqual([]);
    expect(index.rows().map((item) => item.runId)).toEqual([final.runId]);
    expect(saved(index).rows.map((item) => item.runId)).toEqual([final.runId]);
  });

  it("lands one cancelled row for a run the runner finishes more than once", async () => {
    const dir = configDir();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const media = fakeMedia();
    const originalRun = media.run;
    // Hold the transcribe prep open so the run is mid-flight when it is cancelled.
    let held = false;
    (media as { run: typeof media.run }).run = async (binary, args, options) => {
      if (binary === "ffmpeg" && !held) {
        held = true;
        await gate;
      }
      return originalRun(binary, args, options);
    };
    const index = new HighlightsRunIndex({ dir: highlightsRoot(dir) });
    const store = new HighlightsJobStore({ root: runsRoot(dir), now: () => 1_000, index });
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => 1_000, index });

    const pending = runner.startRun("/recordings/rec.mp4");
    for (let i = 0; i < 200 && !held; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    const runId = store.listRuns().runs[0]?.runId ?? "";
    const cancelled = await runner.cancel(runId);
    release();
    const settled = await pending;

    expect(cancelled.report?.status).toBe("cancelled");
    expect(settled.report?.status).toBe("cancelled");
    expect(index.rows()).toHaveLength(1);
    expect(index.rows()[0]).toMatchObject({ runId, status: "cancelled", reason: "Cancelled by the user." });
    expect(saved(index).rows).toHaveLength(1);
  });

  it("keeps one row for a run that is retried, with its latest ending", async () => {
    const dir = configDir();
    const media = fakeMedia({ hasAudio: false });
    const { index, runner } = rig(dir, media);
    const failed = await runner.startRun("/recordings/rec.mp4");
    expect(index.rows()).toEqual([expect.objectContaining({ runId: failed.runId, status: "failed", failedStep: "source" })]);

    // The recording is fixed up; the failed step is retried and the run finishes.
    (media as { probe: typeof media.probe }).probe = async () => ({
      ok: true as const,
      info: { durationMs: 30_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
    });
    await index.record(row(900, { runId: "another-run" }));
    const retried = await runner.retryStep(failed.runId);

    expect(retried.report?.status).toBe("success");
    expect(index.rows().map((item) => [item.runId, item.status])).toEqual([[failed.runId, "success"], ["another-run", "success"]]);
    expect(index.rows()[0]).not.toHaveProperty("failedStep");
    expect(saved(index).rows).toHaveLength(2);
  });

  it("replaces the interrupted row when the run is resumed and finishes", async () => {
    const dir = configDir();
    const now = 100_000;
    const { index, runner, store } = rig(dir, fakeMedia(), now);
    const crashed = await store.createRun({ kind: "file", path: "/recordings/rec.mp4", startMs: 0 });
    await store.write({
      ...crashed,
      step: "transcribe",
      heartbeat: now - HEARTBEAT_STALE_MS - 1,
      steps: { ...crashed.steps, source: { status: "done", startedAt: 1, endedAt: 2 }, transcribe: { status: "running", startedAt: 3 } },
    });
    await store.reconcileInterruptedRuns();
    expect(index.rows()).toEqual([expect.objectContaining({ runId: crashed.runId, status: "interrupted", failedStep: "transcribe" })]);

    const resumed = await runner.retryStep(crashed.runId);

    expect(resumed.report?.status).toBe("success");
    expect(index.rows()).toHaveLength(1);
    expect(index.rows()[0]).toMatchObject({ runId: crashed.runId, status: "success", startedAt: now, finishedAt: now });
    expect(index.rows()[0]).not.toHaveProperty("reason");
  });

  it("sends the row before the manifest, so a stop between the two never loses a finished run", async () => {
    const dir = configDir();
    const order: string[] = [];
    setDurablePerformer(async (request) => {
      order.push(path.basename(request.file));
      await writeAtomically(request.file, request.data);
    });
    const { index, runner } = rig(dir, fakeMedia());

    await runner.startRun("/recordings/rec.mp4");

    expect(order.slice(-2)).toEqual([HIGHLIGHTS_RUN_INDEX_FILE, "job.json"]);
    expect(saved(index).rows).toHaveLength(1);
  });

  it("redacts a secret a step failure put in its reason", async () => {
    const dir = configDir();
    const { index, runner } = rig(dir, fakeMedia({
      hasAudio: false,
      message: `Authorization: Bearer ${FAKE.bearer} could not read the recording.`,
    }));

    await runner.startRun("/recordings/rec.mp4");

    const text = fs.readFileSync(index.file, "utf8");
    expect(text).not.toContain(FAKE.bearer);
    expect(index.rows()[0]).toMatchObject({
      status: "failed",
      failedStep: "source",
      reason: "rec.mp4: Authorization: Bearer [redacted] could not read the recording.",
    });
  });

  it("is read by the service, and by a new service over the same folder after the run is discarded", async () => {
    const dir = configDir();
    const make = () => new HighlightsService({
      configDir: dir,
      settings: () => defaultHighlights(),
      media: fakeMedia(),
      whisper: fakeWhisper(),
      runtime: installedRuntime,
    });
    const service = make();
    const run = await service.startRun("/recordings/rec.mp4");

    expect(run.status).toBe("success");
    expect(service.runIndex()).toEqual([expect.objectContaining({ runId: run.runId, sourceName: "rec.mp4", status: "success" })]);

    await service.discardRun(run.runId);
    const again = make();
    expect(again.listRuns()).toEqual([]);
    expect(again.runIndex()).toEqual(service.runIndex());
  });

  it("puts a run found interrupted at startup in the service's index", async () => {
    const dir = configDir();
    const runId = "crashed-run";
    const runDir = path.join(runsRoot(dir), runId);
    fs.mkdirSync(runDir, { recursive: true });
    const manifest: JobManifest = {
      version: 3,
      runId,
      sources: [{ key: "s1", source: { kind: "file", path: "/recordings/crashed.mp4", startMs: 0 } }],
      createdAt: 5_000,
      updatedAt: 5_000,
      step: "scan",
      steps: { ...emptySteps(), scan: { status: "running", startedAt: 5_000 } },
      heartbeat: 5_000,
    };
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));

    const service = new HighlightsService({
      configDir: dir,
      settings: () => defaultHighlights(),
      media: fakeMedia(),
      whisper: fakeWhisper(),
      runtime: installedRuntime,
    });
    expect(await service.reconcileInterruptedRuns()).toBe(1);

    expect(service.runIndex()).toEqual([{
      runId,
      sourceName: "crashed.mp4",
      sourceKind: "file",
      status: "interrupted",
      startedAt: 5_000,
      finishedAt: expect.any(Number),
      failedStep: "scan",
      reason: "The app stopped while the scan step was running.",
    }]);
    // A second start does not add a second row.
    expect(await service.reconcileInterruptedRuns()).toBe(0);
    expect(new HighlightsRunIndex({ dir: highlightsRoot(dir) }).rows()).toHaveLength(1);
  });
});
