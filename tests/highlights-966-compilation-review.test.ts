// #966 — a pool-assembled compilation's review shows only the clips the user
// selected. The copied origin candidate list stays on disk for other consumers,
// but the view model is narrowed to the seeded selection, and the finish
// summary says what was assembled instead of inviting a model re-pick.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { HighlightsJobStore, emptySteps } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import { defaultHighlights, type HighlightsSettings, type JobManifest, type JobSource, type RunSource } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE, pickIndexForCandidate } from "../src/shared/highlights-selection";
import type { ShortlistCandidate } from "../src/shared/highlights-shortlist";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import type { HighlightsConnection, HighlightsConnections } from "../src/main/highlights/connections";

const dirs: string[] = [];
const BASE = Date.parse("2026-12-30T12:00:00Z");

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-966-"));
  dirs.push(dir);
  return dir;
}

function runsRoot(configDir: string): string {
  return path.join(configDir, "highlights", "runs");
}

function fileSource(filePath: string): Extract<JobSource, { kind: "file" }> {
  return { kind: "file", path: filePath, startMs: 1_000 };
}

function candidate(startSec: number, endSec: number): ShortlistCandidate {
  return {
    startSec,
    endSec,
    score: 0.5,
    reasons: { loudness: 0.5, chat: 0, events: 0, keywords: 0 },
    seeds: ["loudness"],
  };
}

function fakeMedia(): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs: 300_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
  } as unknown as MediaRunner;
}

function noopWhisper(): WhisperHelper {
  return {
    transcribe: async () => ({
      ok: true as const,
      segments: [{ start: 10, end: 30, text: "a saved moment", words: [] }],
    }),
  } as unknown as WhisperHelper;
}

function makeService(configDir: string, extras: {
  settings?: () => HighlightsSettings;
  connections?: HighlightsConnections;
} = {}): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: extras.settings ?? (() => defaultHighlights()),
    media: fakeMedia(),
    whisper: noopWhisper(),
    ...(extras.connections ? { connections: extras.connections } : {}),
    now: () => BASE,
  });
}

const DONE_STEPS = {
  source: { status: "done" },
  transcribe: { status: "done" },
  scan: { status: "done" },
  shortlist: { status: "done" },
  clips: { status: "done" },
  render: { status: "done" },
  review: { status: "done" },
  upload: { status: "done" },
} as JobManifest["steps"];

/** Lay a finished single-source run on disk with a selection and a candidate list. */
function writeRun(
  configDir: string,
  runId: string,
  source: JobSource,
  picks: { startSec: number; endSec: number }[],
  candidates: ShortlistCandidate[],
): string {
  const runDir = path.join(runsRoot(configDir), runId);
  fs.mkdirSync(runDir, { recursive: true });
  const sources: RunSource[] = [{ key: "s1", source }];
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources,
    createdAt: BASE,
    updatedAt: BASE,
    step: "review",
    steps: { ...emptySteps(), ...DONE_STEPS },
    heartbeat: BASE,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: BASE },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks, updatedAt: BASE }));
  fs.writeFileSync(path.join(runDir, "probe.json"), JSON.stringify({ durationMs: 300_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true }));
  fs.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({
    segments: [{ start: 10, end: 30, text: "a saved moment", words: [] }],
  }));
  fs.writeFileSync(path.join(runDir, "scan.json"), JSON.stringify({ peaks: [], silence: [], scenes: [] }));
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ candidates, quiet: false }));
  return runDir;
}

function writeManifest(configDir: string, runId: string): JobManifest {
  return JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), runId, "job.json"), "utf8")) as JobManifest;
}

function ranges(rows: { startSec: number; endSec: number }[]): [number, number][] {
  return rows.map((row) => [row.startSec, row.endSec]);
}

function connection(): HighlightsConnection {
  return {
    id: "meta",
    label: "meta",
    model: "profile-model",
    endpoint: "https://example.test/v1/chat/completions",
    apiKey: "fake-key-for-tests-0000",
    hasKey: true,
  };
}

function connectionsFor(item: HighlightsConnection): HighlightsConnections {
  return {
    list: () => [{ id: item.id, label: item.label, model: item.model, hasKey: true }],
    resolve: () => ({ ...item, hasKey: true }),
  };
}

function modelSettings(): HighlightsSettings {
  return {
    ...defaultHighlights(),
    selectionModel: { connectionId: "meta", model: "profile-model" },
    selectionBrain: "model",
  };
}

describe("#966 a pool-assembled compilation's review", () => {
  it("shows exactly the seeded picks, not the wider origin candidate list", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "recording.mp4");
    fs.writeFileSync(recording, "recording");
    const originCandidates = [candidate(10, 30), candidate(40, 60), candidate(70, 90), candidate(100, 130)];
    writeRun(configDir, "origin-966", fileSource(recording), [{ startSec: 10, endSec: 30 }, { startSec: 70, endSec: 90 }], originCandidates);

    // A single-source run with a model connected uses the LLM-first prep, so
    // the copied origin candidate list is what the review reads.
    const service = makeService(configDir, {
      settings: modelSettings,
      connections: connectionsFor(connection()),
    });
    await service.saveRunToPool("origin-966");
    const entries = (await service.listPoolMaterial()).entries.map((state) => state.entry);
    expect(entries).toHaveLength(2);
    const run = await service.assembleFromPool(entries.map((entry) => entry.poolId));

    const manifest = writeManifest(configDir, run.runId);
    expect(manifest.assembledFromPool).toBe(true);
    const selection = service.readSelection(run.runId);
    expect(ranges(selection.picks)).toEqual([[10, 30], [70, 90]]);

    const view = await service.candidates(run.runId);
    expect(ranges(view.candidates)).toEqual([[10, 30], [70, 90]]);
    expect(view.candidates.every((row) => pickIndexForCandidate(row, selection.picks) >= 0)).toBe(true);

    // Unpicking one keeps both cards on screen so it can be re-picked.
    await service.saveSelection(run.runId, [selection.picks[0]!]);
    const unpicked = await service.candidates(run.runId);
    expect(ranges(unpicked.candidates)).toEqual([[10, 30], [70, 90]]);
    expect(unpicked.candidates.filter((row) => pickIndexForCandidate(row, service.readSelection(run.runId).picks) >= 0)).toHaveLength(1);
    await service.saveSelection(run.runId, selection.picks);
    const repicked = await service.candidates(run.runId);
    expect(repicked.candidates.every((row) => pickIndexForCandidate(row, service.readSelection(run.runId).picks) >= 0)).toBe(true);

    // The copied candidate file stays whole: other consumers still read it.
    const copied = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), run.runId, "candidates.json"), "utf8")) as { candidates: ShortlistCandidate[] };
    expect(ranges(copied.candidates)).toEqual(ranges(originCandidates));
  });

  it("keeps only each source's seeded picks in a grouped compilation", async () => {
    const configDir = tempDir();
    const recordingA = path.join(tempDir(), "a.mp4");
    const recordingB = path.join(tempDir(), "b.mp4");
    fs.writeFileSync(recordingA, "a");
    fs.writeFileSync(recordingB, "b");
    writeRun(configDir, "origin-a", fileSource(recordingA), [{ startSec: 50, endSec: 80 }], [candidate(10, 30), candidate(50, 80)]);
    writeRun(configDir, "origin-b", fileSource(recordingB), [{ startSec: 20, endSec: 40 }, { startSec: 60, endSec: 90 }], [candidate(20, 40), candidate(60, 90), candidate(110, 140)]);

    const service = makeService(configDir);
    await service.saveRunToPool("origin-a");
    await service.saveRunToPool("origin-b");
    const entries = (await service.listPoolMaterial()).entries.map((state) => state.entry);
    expect(entries).toHaveLength(3);
    const run = await service.assembleFromPool(entries.map((entry) => entry.poolId));

    expect(writeManifest(configDir, run.runId).assembledFromPool).toBe(true);
    const view = await service.candidates(run.runId);
    expect(view.groups).toHaveLength(2);
    expect(ranges(view.groups?.[0]?.candidates ?? [])).toEqual([[50, 80]]);
    expect(view.groups?.[0]?.pickedCount).toBe(1);
    expect(view.groups?.[0]?.pickedDurationSec).toBe(30);
    expect(ranges(view.groups?.[1]?.candidates ?? [])).toEqual([[20, 40], [60, 90]]);
    expect(view.groups?.[1]?.pickedCount).toBe(2);
    expect(view.groups?.[1]?.pickedDurationSec).toBe(50);
    expect(ranges(view.candidates)).toEqual([[50, 80], [20, 40], [60, 90]]);
  });
});

describe("#966 ordinary runs keep their whole candidate list", () => {
  it("lists every candidate for an unmarked run", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "ordinary.mp4");
    fs.writeFileSync(recording, "ordinary");
    writeRun(configDir, "ordinary-966", fileSource(recording), [{ startSec: 10, endSec: 30 }], [
      candidate(10, 30),
      candidate(40, 60),
      candidate(70, 90),
    ]);

    const view = await makeService(configDir).candidates("ordinary-966");
    expect(ranges(view.candidates)).toEqual([[10, 30], [40, 60], [70, 90]]);
    expect(writeManifest(configDir, "ordinary-966").assembledFromPool).toBeUndefined();
  });
});

describe("#966 the finish summary", () => {
  it("announces the assembly and its count instead of a pending model pick", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "summary.mp4");
    fs.writeFileSync(recording, "summary");
    writeRun(configDir, "origin-summary", fileSource(recording), [{ startSec: 10, endSec: 30 }, { startSec: 40, endSec: 60 }], [
      candidate(10, 30),
      candidate(40, 60),
      candidate(70, 90),
    ]);

    const service = makeService(configDir, {
      settings: modelSettings,
      connections: connectionsFor(connection()),
    });
    await service.saveRunToPool("origin-summary");
    const entries = (await service.listPoolMaterial()).entries.map((state) => state.entry);
    const run = await service.assembleFromPool(entries.map((entry) => entry.poolId));

    const manifest = writeManifest(configDir, run.runId);
    expect(manifest.assembledFromPool).toBe(true);
    expect(manifest.report?.summary).toBe("The compilation was assembled from 2 selected saved moments. It's ready to review and render.");
    expect(manifest.report?.summary).not.toContain("ready for the model to pick");
  });

  it("leaves an ordinary llm run's summary word-for-word", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: noopWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      pickingDecision: () => ({ mode: "llm", reason: "model-connected" }),
    });

    const final = await runner.startRun(path.join(tempDir(), "llm.mp4"));
    expect(final.assembledFromPool).toBeUndefined();
    expect(final.report?.summary).toBe("The run finished and is ready for the model to pick its clips from the transcript.");
  });
});
