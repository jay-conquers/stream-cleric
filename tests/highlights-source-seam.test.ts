import { describe, expect, it } from "vitest";
import { emptySteps, viewFromManifest } from "../src/main/highlights/job-store";
import { primarySourceOf, runSourceLabel, sourceDisplayName, sourceNamesOf, sourcesOf } from "../src/main/highlights/source";
import type { JobManifest, JobSource, RunSource } from "../src/shared/highlights";

const FILE: JobSource = { kind: "file", path: "/recordings/stream.mp4", startMs: 0 };
const VOD_WITH_TITLE: JobSource = {
  kind: "twitch-vod",
  vodId: "v1",
  broadcasterId: "b1",
  sessionStartedAtMs: 1_000,
  vodCreatedAtMs: Date.UTC(2026, 11, 20, 12),
  vodDurationSec: 300,
  mutedSegments: null,
  title: "The Big One",
};
const VOD_NO_TITLE: JobSource = {
  kind: "twitch-vod",
  vodId: "v2",
  broadcasterId: "b1",
  sessionStartedAtMs: 1_000,
  vodCreatedAtMs: Date.UTC(2026, 11, 20, 12),
  vodDurationSec: 300,
  mutedSegments: null,
};

function manifest(sources: RunSource[]): JobManifest {
  return {
    version: 3,
    runId: "run-1",
    sources,
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "shortlist",
    steps: emptySteps(),
    heartbeat: 2_000,
  };
}

describe("source naming seam (#753 MS-1)", () => {
  it("names a file source by its file name and a vod source by its title", () => {
    expect(sourceDisplayName(FILE)).toBe("stream.mp4");
    expect(sourceDisplayName(VOD_WITH_TITLE)).toBe("The Big One");
  });

  it("falls back to the VOD's date, never the raw vodId, when a vod source has no title", () => {
    expect(sourceDisplayName(VOD_NO_TITLE)).toBe("2026-12-20");
  });

  it("derives sources, names, and the primary source from a manifest", () => {
    const runSources: RunSource[] = [
      { key: "s1", source: FILE },
      { key: "s2", source: VOD_WITH_TITLE },
    ];
    const m = manifest(runSources);
    expect(sourcesOf(m)).toEqual(runSources);
    expect(primarySourceOf(m)).toEqual(FILE);
    expect(sourceNamesOf(m)).toEqual(["stream.mp4", "The Big One"]);
  });

  it("labels a single-source run by its display name, and a multi-source run with the count", () => {
    expect(runSourceLabel(manifest([{ key: "s1", source: FILE }]))).toBe("stream.mp4");
    expect(runSourceLabel(manifest([
      { key: "s1", source: FILE },
      { key: "s2", source: VOD_WITH_TITLE },
      { key: "s3", source: VOD_NO_TITLE },
    ]))).toBe("stream.mp4 + 2 more streams");
  });

  it("projects sourceNames, sourceCount, and the multi label onto the run view", () => {
    const view = viewFromManifest(manifest([
      { key: "s1", source: FILE },
      { key: "s2", source: VOD_WITH_TITLE },
    ]));
    expect(view.sourceNames).toEqual(["stream.mp4", "The Big One"]);
    expect(view.sourceCount).toBe(2);
    expect(view.sourceName).toBe("stream.mp4 + 1 more streams");
    expect(view.sourceKind).toBe("file");
    expect(view.sourcePath).toBe("/recordings/stream.mp4");
  });
});
