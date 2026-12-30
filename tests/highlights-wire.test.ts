import { describe, expect, it } from "vitest";
import { emptySteps } from "../src/main/highlights/job-store";
import type { JobManifest, JobSource, RunSource } from "../src/shared/highlights";
import {
  WireTranslationError,
  toWireManifest,
  type SourceFingerprint,
} from "../src/shared/highlights-wire";

function manifestOf(sources: RunSource[]): JobManifest {
  return {
    version: 3,
    runId: "run-1",
    sources,
    createdAt: 1_000,
    updatedAt: 1_000,
    step: "source",
    steps: emptySteps(),
    heartbeat: 1_000,
  };
}

const VOD_SOURCE: JobSource = {
  kind: "twitch-vod",
  vodId: "vod-42",
  broadcasterId: "broadcaster-secret-id",
  sessionStartedAtMs: 1_766_000_000_111,
  vodCreatedAtMs: 1_766_000_050_222,
  vodDurationSec: 12_345,
  mutedSegments: [{ offsetSec: 10, durationSec: 20 }],
  title: "A private stream title",
};

const FILE_PATH = "/home/jay/private-recordings/2026-12-30 stream.mp4";
const FILE_SOURCE: JobSource = { kind: "file", path: FILE_PATH, startMs: 500 };
const FINGERPRINT: SourceFingerprint = { sizeBytes: 123_456, probeHash: "sha256:6f1c0d", durationSec: 5_400.5 };

describe("path-free wire translation", () => {
  it("maps a twitch-vod source to its vodId and duration only", () => {
    const wire = toWireManifest(manifestOf([{ key: "s1", source: VOD_SOURCE }]), {
      fingerprints: new Map(),
      keptKeys: new Set(["s1"]),
    });

    expect(wire).toEqual({
      sources: [{ key: "s1", source: { kind: "twitch-vod", vodId: "vod-42", durationSec: 12_345, keptClaim: true } }],
    });
    const source = wire.sources[0].source;
    expect(Object.keys(source).sort()).toEqual(["durationSec", "keptClaim", "kind", "vodId"]);
    const text = JSON.stringify(wire);
    expect(text).not.toContain("broadcaster-secret-id");
    expect(text).not.toContain("A private stream title");
    expect(text).not.toContain("1766000000111");
    expect(text).not.toContain("1766000050222");
    expect(text).not.toContain("mutedSegments");
  });

  it("maps a file source to its registered fingerprint and never carries the path", () => {
    const wire = toWireManifest(manifestOf([{ key: "s1", source: FILE_SOURCE }]), {
      fingerprints: new Map([["s1", FINGERPRINT]]),
      keptKeys: new Set(),
    });

    expect(wire).toEqual({ sources: [{ key: "s1", source: { kind: "file", fingerprint: FINGERPRINT, keptClaim: false } }] });
    const text = JSON.stringify(wire);
    expect(text).not.toContain(FILE_PATH);
    expect(text).not.toContain(pathDirectory(FILE_PATH));
    expect(text).not.toContain("private-recordings");
    expect(text).not.toContain("2026-12-30 stream.mp4");
    expect(wire.sources[0].source).not.toHaveProperty("path");
  });

  it("throws WireTranslationError naming the source key when a file has no fingerprint", () => {
    const manifest = manifestOf([
      { key: "s1", source: FILE_SOURCE },
      { key: "s2", source: { ...FILE_SOURCE, path: "/home/jay/other.mp4" } },
    ]);
    const input = { fingerprints: new Map([["s1", FINGERPRINT]]), keptKeys: new Set<string>() };

    expect(() => toWireManifest(manifest, input)).toThrow(WireTranslationError);
    try {
      toWireManifest(manifest, input);
      throw new Error("expected a translation refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(WireTranslationError);
      expect((error as WireTranslationError).sourceKey).toBe("s2");
      expect((error as Error).message).toContain("s2");
    }
  });

  it("follows keptKeys for both source kinds", () => {
    const manifest = manifestOf([
      { key: "s1", source: FILE_SOURCE },
      { key: "s2", source: VOD_SOURCE },
    ]);
    const wire = toWireManifest(manifest, {
      fingerprints: new Map([["s1", FINGERPRINT]]),
      keptKeys: new Set(["s1"]),
    });
    expect(wire.sources.map(({ source }) => source.keptClaim)).toEqual([true, false]);

    const other = toWireManifest(manifest, {
      fingerprints: new Map([["s1", FINGERPRINT]]),
      keptKeys: new Set(["s2"]),
    });
    expect(other.sources.map(({ source }) => source.keptClaim)).toEqual([false, true]);
  });

  it("preserves source order and keys across a multi-source manifest", () => {
    const manifest = manifestOf([
      { key: "s1", source: VOD_SOURCE },
      { key: "s2", source: FILE_SOURCE },
      { key: "s3", source: { ...FILE_SOURCE, path: "/home/jay/third.mp4" } },
    ]);
    const wire = toWireManifest(manifest, {
      fingerprints: new Map([
        ["s2", FINGERPRINT],
        ["s3", { ...FINGERPRINT, probeHash: "sha256:other" }],
      ]),
      keptKeys: new Set(["s1", "s2", "s3"]),
    });
    expect(wire.sources.map(({ key }) => key)).toEqual(["s1", "s2", "s3"]);
    expect(wire.sources.map(({ source }) => source.kind)).toEqual(["twitch-vod", "file", "file"]);
  });
});

function pathDirectory(file: string): string {
  return file.slice(0, file.lastIndexOf("/"));
}
