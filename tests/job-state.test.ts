import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { readActiveJob } from "../src/main/highlights/job-state";
import { HighlightsRunIndex } from "../src/main/highlights/run-index";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-job-state-"));
  dirs.push(dir);
  return dir;
}

/** One config-shaped tree: the index beside a `runs` folder, as the service builds it. */
function rig(): { base: string; runs: string; index: HighlightsRunIndex; store: HighlightsJobStore } {
  const base = tempDir();
  const runs = path.join(base, "runs");
  return {
    base,
    runs,
    index: new HighlightsRunIndex({ dir: base }),
    store: new HighlightsJobStore({ root: runs, now: () => 1_000 }),
  };
}

describe("readActiveJob", () => {
  it("reports the newest running run's id, step, and detail", async () => {
    const { runs, index, store } = rig();
    const older = await store.createRun({ kind: "file", path: "/recordings/older.mp4", startMs: 0 });
    await store.write({
      ...older,
      createdAt: 1_000,
      step: "scan",
      steps: { ...older.steps, scan: { status: "running", startedAt: 1_000, detail: "Scanning the audio" } },
    });
    const newer = await store.createRun({ kind: "file", path: "/recordings/newer.mp4", startMs: 0 });
    await store.write({
      ...newer,
      createdAt: 2_000,
      step: "transcribe",
      steps: { ...newer.steps, transcribe: { status: "running", startedAt: 2_000, detail: "Transcribing chunk 2 of 3" } },
    });

    expect(readActiveJob(runs, index)).toEqual({
      runId: newer.runId,
      sourceName: "newer.mp4",
      step: "transcribe",
      detail: "Transcribing chunk 2 of 3",
    });
  });

  it("omits the detail when the current step has none", async () => {
    const { runs, index, store } = rig();
    const manifest = await store.createRun({ kind: "file", path: "/recordings/rec.mp4", startMs: 0 });
    await store.write({ ...manifest, step: "source", steps: { ...manifest.steps, source: { status: "running", startedAt: 1_000 } } });

    expect(readActiveJob(runs, index)).toEqual({ runId: manifest.runId, sourceName: "rec.mp4", step: "source" });
  });

  it("counts a run whose render step is running as active, even under a finished report", async () => {
    const { runs, index, store } = rig();
    const manifest = await store.createRun({ kind: "file", path: "/recordings/rec.mp4", startMs: 0 });
    // Prep already reported and is in the index, but the render step (a
    // post-report step) is still going, so the run is active.
    await store.write({
      ...manifest,
      step: "render",
      report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: 2_000 },
      steps: { ...manifest.steps, render: { status: "running", startedAt: 2_000 } },
    });
    await index.record({
      runId: manifest.runId,
      sourceName: "rec.mp4",
      sourceKind: "file",
      status: "success",
      startedAt: 1_000,
      finishedAt: 2_000,
    });

    expect(readActiveJob(runs, index)).toMatchObject({ runId: manifest.runId, step: "render" });
  });

  it("keeps a reported run with nothing running inactive", async () => {
    const { runs, index, store } = rig();
    const manifest = await store.createRun({ kind: "file", path: "/recordings/rec.mp4", startMs: 0 });
    await store.write({
      ...manifest,
      step: "render",
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
      steps: { ...manifest.steps, render: { status: "done", startedAt: 1_000, endedAt: 2_000 } },
    });

    expect(readActiveJob(runs, index)).toBeNull();
  });

  it("returns null when every run has finished", async () => {
    const { runs, index, store } = rig();
    const manifest = await store.createRun({ kind: "file", path: "/recordings/rec.mp4", startMs: 0 });
    await store.write({
      ...manifest,
      report: { status: "success", summary: "The run finished.", artifacts: {}, finishedAt: 2_000 },
    });

    expect(readActiveJob(runs, index)).toBeNull();
  });

  it("returns null for an empty root and for a root that does not exist", () => {
    const { base, runs, index } = rig();
    expect(readActiveJob(runs, index)).toBeNull();
    expect(readActiveJob(path.join(base, "missing"), index)).toBeNull();
  });

  it("treats a run the index already records as ended as finished, even before its manifest catches up", async () => {
    const { runs, index, store } = rig();
    const manifest = await store.createRun({ kind: "file", path: "/recordings/rec.mp4", startMs: 0 });
    // The runner puts the index row out first; a stop between the two writes
    // leaves a manifest with no report whose run has already ended.
    await index.record({
      runId: manifest.runId,
      sourceName: "rec.mp4",
      sourceKind: "file",
      status: "interrupted",
      startedAt: 1_000,
      finishedAt: 2_000,
      reason: "The app stopped while the source step was running.",
    });

    expect(readActiveJob(runs, index)).toBeNull();
  });

  it("skips an unreadable manifest and still reports the readable run", async () => {
    const { runs, index, store } = rig();
    const broken = path.join(runs, "broken");
    fs.mkdirSync(broken, { recursive: true });
    fs.writeFileSync(path.join(broken, "job.json"), "{ not json");
    const manifest = await store.createRun({ kind: "file", path: "/recordings/rec.mp4", startMs: 0 });

    const active = readActiveJob(runs, index);
    expect(active?.runId).toBe(manifest.runId);
  });

  it("does not write to the runs root while reading", async () => {
    const { runs, index, store } = rig();
    const manifest = await store.createRun({ kind: "file", path: "/recordings/rec.mp4", startMs: 0 });
    const manifestFile = path.join(runs, manifest.runId, "job.json");
    const before = fs.readFileSync(manifestFile, "utf8");
    const namesBefore = fs.readdirSync(runs).sort();

    readActiveJob(runs, index);

    expect(fs.readFileSync(manifestFile, "utf8")).toBe(before);
    expect(fs.readdirSync(runs).sort()).toEqual(namesBefore);
  });
});
