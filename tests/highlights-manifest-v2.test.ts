import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore, emptySteps, parseManifest } from "../src/main/highlights/job-store";
import type { JobSource, RunSource } from "../src/shared/highlights";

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

/** A v2 manifest exactly as the pre-v3 writer produced it: a single `source`. */
function v2Manifest(source: JobSource): Record<string, unknown> {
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

/** A v3 manifest, the shape this batch writes. */
function v3Manifest(sources: RunSource[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 3,
    runId: "run-3",
    sources,
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "source",
    steps: emptySteps(),
    heartbeat: 2_000,
    ...extra,
  };
}

const FILE_SOURCE: JobSource = { kind: "file", path: "/recordings/stream.mp4", startMs: 500 };

describe("JobManifest source parsing", () => {
  it("upconverts a v1 manifest to a keyed file source", () => {
    const parsed = parseManifest(JSON.stringify(V1_FIXTURE));
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe(3);
    expect(parsed?.sources).toEqual([{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 123_456 } }]);
    // The steps the v1 writer never knew still exist, defaulted to pending.
    expect(parsed?.steps.clips).toEqual({ status: "pending" });
  });

  it("loads a v1 manifest through the store, upconverted to a keyed file source", () => {
    const root = tempDir();
    const runDir = path.join(root, V1_FIXTURE.runId);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(V1_FIXTURE));
    const store = new HighlightsJobStore({ root });
    const read = store.read(V1_FIXTURE.runId);
    expect(read?.sources).toEqual([{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 123_456 } }]);
    // The view derives the name and kind once from the source.
    expect(store.listRuns().runs[0]).toMatchObject({ sourceName: "stream.mp4", sourceKind: "file", sourcePath: "/recordings/stream.mp4" });
  });

  it("upconverts a v2 file source to a keyed source", () => {
    const parsed = parseManifest(JSON.stringify(v2Manifest(FILE_SOURCE)));
    expect(parsed?.version).toBe(3);
    expect(parsed?.sources).toEqual([{ key: "s1", source: FILE_SOURCE }]);
  });

  it("upconverts a v2 twitch-vod source, including its muted segments", () => {
    const source: JobSource = {
      kind: "twitch-vod",
      vodId: "123",
      broadcasterId: "456",
      sessionStartedAtMs: 1_000,
      vodCreatedAtMs: 2_000,
      vodDurationSec: 300,
      mutedSegments: [{ offsetSec: 10, durationSec: 5 }, { offsetSec: 90, durationSec: 3 }],
    };
    const parsed = parseManifest(JSON.stringify(v2Manifest(source)));
    expect(parsed?.sources).toEqual([{ key: "s1", source }]);

    const nullSegments = parseManifest(JSON.stringify(v2Manifest({ ...source, mutedSegments: null })));
    expect(nullSegments?.sources).toEqual([{ key: "s1", source: { ...source, mutedSegments: null } }]);
  });

  it("rejects a v2 manifest with a missing source", () => {
    const noSource = { ...v2Manifest(FILE_SOURCE) };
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

  it("parses a valid v3 multi-source manifest with keys intact", () => {
    const vod: JobSource = { kind: "twitch-vod", vodId: "v9", broadcasterId: "b1", sessionStartedAtMs: 1, vodCreatedAtMs: 2, vodDurationSec: 300, mutedSegments: null };
    const parsed = parseManifest(JSON.stringify(v3Manifest([
      { key: "s1", source: FILE_SOURCE },
      { key: "s2", source: vod },
    ])));
    expect(parsed?.version).toBe(3);
    expect(parsed?.sources).toEqual([
      { key: "s1", source: FILE_SOURCE },
      { key: "s2", source: vod },
    ]);
  });

  it("rejects a v3 manifest with an empty sources array", () => {
    expect(parseManifest(JSON.stringify(v3Manifest([])))).toBeNull();
  });

  it("rejects a v3 manifest with duplicate source keys", () => {
    expect(parseManifest(JSON.stringify(v3Manifest([
      { key: "s1", source: FILE_SOURCE },
      { key: "s1", source: { kind: "file", path: "/other.mp4", startMs: 0 } },
    ])))).toBeNull();
  });

  it("rejects a v3 manifest with a malformed source member", () => {
    // A member with no key.
    expect(parseManifest(JSON.stringify(v3Manifest([{ source: FILE_SOURCE } as unknown as RunSource])))).toBeNull();
    // A member with an empty key.
    expect(parseManifest(JSON.stringify(v3Manifest([{ key: "", source: FILE_SOURCE }])))).toBeNull();
    // A member whose source is malformed.
    expect(parseManifest(JSON.stringify(v3Manifest([{ key: "s1", source: { kind: "youtube" } } as unknown as RunSource])))).toBeNull();
    // A non-object member.
    expect(parseManifest(JSON.stringify(v3Manifest(["nope"] as unknown as RunSource[])))).toBeNull();
  });

  it("writes a v3 manifest from createRun", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => 1_000 });
    const manifest = await store.createRun(FILE_SOURCE);
    expect(manifest.version).toBe(3);
    expect(manifest.sources).toEqual([{ key: "s1", source: FILE_SOURCE }]);
    const onDisk = JSON.parse(fs.readFileSync(path.join(root, manifest.runId, "job.json"), "utf8")) as Record<string, unknown>;
    expect(onDisk.version).toBe(3);
    expect(onDisk.sources).toEqual([{ key: "s1", source: FILE_SOURCE }]);
  });

  it("keeps noTranscriptSources through a parse/write round trip", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => 1_000 });
    const withKeys = parseManifest(JSON.stringify(v3Manifest(
      [{ key: "s1", source: FILE_SOURCE }],
      { noTranscriptSources: ["s1"] },
    )));
    expect(withKeys?.noTranscriptSources).toEqual(["s1"]);
    if (!withKeys) throw new Error("expected a manifest");
    await store.write(withKeys);
    const reloaded = store.read(withKeys.runId);
    expect(reloaded?.noTranscriptSources).toEqual(["s1"]);
  });

  it("rejects a manifest whose noTranscriptSources is not an array of strings", () => {
    expect(parseManifest(JSON.stringify(v3Manifest([{ key: "s1", source: FILE_SOURCE }], { noTranscriptSources: "s1" })))).toBeNull();
    expect(parseManifest(JSON.stringify(v3Manifest([{ key: "s1", source: FILE_SOURCE }], { noTranscriptSources: [1] })))).toBeNull();
  });
});
