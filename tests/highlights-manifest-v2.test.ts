import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore, emptySteps, parseManifest } from "../src/main/highlights/job-store";
import type { JobManifest } from "../src/shared/highlights";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-manifest-v2-"));
  dirs.push(dir);
  return dir;
}

/** A v1 manifest exactly as the pre-v2 writer produced it: no `source`, no `clips` step. */
const V1_FIXTURE = {
  version: 1,
  runId: "run-1",
  sourcePath: "/recordings/stream.mp4",
  sourceStartMs: 123_456,
  createdAt: 1_000,
  updatedAt: 2_000,
  step: "source",
  steps: {
    source: { status: "pending" },
    transcribe: { status: "pending" },
    scan: { status: "pending" },
    shortlist: { status: "pending" },
    render: { status: "pending" },
    review: { status: "pending" },
    upload: { status: "pending" },
  },
  heartbeat: 2_000,
};

function v2Manifest(source: JobManifest["source"]): JobManifest {
  return {
    version: 2,
    runId: "run-2",
    source,
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "source",
    steps: emptySteps(),
    heartbeat: 2_000,
  };
}

describe("JobManifest v2 source parsing", () => {
  it("upconverts a v1 manifest to a file source with startMs from startedAtMs", () => {
    const parsed = parseManifest(JSON.stringify(V1_FIXTURE));
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe(2);
    expect(parsed?.source).toEqual({ kind: "file", path: "/recordings/stream.mp4", startMs: 123_456 });
    // The steps the v1 writer never knew still exist, defaulted to pending.
    expect(parsed?.steps.clips).toEqual({ status: "pending" });
  });

  it("loads a v1 manifest through the store, upconverted to a file source", () => {
    const root = tempDir();
    const runDir = path.join(root, V1_FIXTURE.runId);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(V1_FIXTURE));
    const store = new HighlightsJobStore({ root });
    const read = store.read(V1_FIXTURE.runId);
    expect(read?.source).toEqual({ kind: "file", path: "/recordings/stream.mp4", startMs: 123_456 });
    // The view derives the name and kind once from the source.
    expect(store.listRuns().runs[0]).toMatchObject({ sourceName: "stream.mp4", sourceKind: "file", sourcePath: "/recordings/stream.mp4" });
  });

  it("round-trips a v2 file source", () => {
    const manifest = v2Manifest({ kind: "file", path: "/recordings/stream.mp4", startMs: 500 });
    const parsed = parseManifest(JSON.stringify(manifest));
    expect(parsed?.source).toEqual(manifest.source);
  });

  it("round-trips a v2 twitch-vod source, including its muted segments", () => {
    const source: JobManifest["source"] = {
      kind: "twitch-vod",
      vodId: "123",
      broadcasterId: "456",
      sessionStartedAtMs: 1_000,
      vodCreatedAtMs: 2_000,
      vodDurationSec: 300,
      mutedSegments: [{ offsetSec: 10, durationSec: 5 }, { offsetSec: 90, durationSec: 3 }],
    };
    const parsed = parseManifest(JSON.stringify(v2Manifest(source)));
    expect(parsed?.source).toEqual(source);

    const nullSegments = parseManifest(JSON.stringify(v2Manifest({ ...source, mutedSegments: null })));
    expect(nullSegments?.source).toEqual({ ...source, mutedSegments: null });
  });

  it("rejects a v2 manifest with a missing source", () => {
    const noSource = { ...v2Manifest({ kind: "file", path: "/x", startMs: 0 }) } as Record<string, unknown>;
    delete noSource.source;
    expect(parseManifest(JSON.stringify(noSource))).toBeNull();
  });

  it("rejects a malformed source with the parser's usual strictness", () => {
    // A file source with a non-string path.
    expect(parseManifest(JSON.stringify(v2Manifest({ kind: "file", path: 123 as never, startMs: 0 })))).toBeNull();
    // A file source with no startMs.
    expect(parseManifest(JSON.stringify(v2Manifest({ kind: "file", path: "/x" } as never)))).toBeNull();
    // An unknown source kind.
    expect(parseManifest(JSON.stringify(v2Manifest({ kind: "youtube" } as never)))).toBeNull();
    // A twitch-vod source missing a required field.
    expect(parseManifest(JSON.stringify(v2Manifest({ kind: "twitch-vod", vodId: "123" } as never)))).toBeNull();
  });
});
