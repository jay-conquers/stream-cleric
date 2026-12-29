import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildTags,
  buildUploadMetadata,
  uploadsProvider,
  YOUTUBE_DESCRIPTION_MAX,
  type UploadedReelMatch,
  type UploadsProvider,
  type VodIdentification,
} from "../src/main/highlights/upload";
import type { YoutubeUploadClient } from "../src/shared/platform/youtube-upload";
import type { YoutubeOwnVideoScan } from "../src/shared/platform/youtube-api";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import { defaultHighlights, type JobManifest, type RunSource } from "../src/shared/highlights";
import type { HighlightsProposal } from "../src/shared/highlights-proposal";
import type { HighlightsReview } from "../src/shared/highlights-review";
import { parseReview, vodThumbnailOptionFileName } from "../src/shared/highlights-review";
import { buildReviewView } from "../src/main/highlights/review";
import { HIGHLIGHTS_EXPORT_REEL } from "../src/main/highlights/export";
import { CLIPS_MAP_FILE } from "../src/main/highlights/clips";
import type { MediaRunner } from "../src/main/highlights/media";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ms7-"));
  dirs.push(dir);
  return dir;
}

function review(state: HighlightsReview["state"], extra: Partial<HighlightsReview> = {}): HighlightsReview {
  return { version: 1, state, reelTitleLine: "Reel title", vodTitle: "", vodTitleLine: "VOD title", updatedAt: 1, ...extra };
}

function proposal(picks: { startSec: number; endSec: number; reason: string; sourceKey?: string }[]): HighlightsProposal {
  return {
    version: 1,
    selection: { connectionLabel: "Ask", model: "m", createdAt: 1, picks },
  };
}

describe("MS-7 grouped upload metadata", () => {
  it("groups pick lines under per-source headings, resolving reasons by (sourceKey, range)", () => {
    const meta = buildUploadMetadata({
      sourceName: "first.mp4",
      review: review("rendered"),
      // Deliberately out of order: a positional reason lookup would mislabel these.
      proposal: proposal([
        { startSec: 100, endSec: 120, reason: "the second stream's payoff", sourceKey: "s2" },
        { startSec: 10, endSec: 30, reason: "the first stream's joke" },
      ]),
      picks: [
        { startSec: 10, endSec: 30 },
        { startSec: 100, endSec: 120, sourceKey: "s2" },
      ],
      sources: [
        { key: "s1", label: "Stream 1: first.mp4", picks: [{ startSec: 10, endSec: 30 }], vodUrl: "https://www.twitch.tv/videos/111" },
        { key: "s2", label: "Stream 2: second.mp4", picks: [{ startSec: 100, endSec: 120, sourceKey: "s2" }] },
      ],
      gameNames: ["Elden Ring", "Hades", "elden ring"],
    });
    expect(meta.description).toContain("Stream 1: first.mp4");
    expect(meta.description).toContain("0:10–0:30 — the first stream's joke");
    expect(meta.description).toContain("Stream 2: second.mp4");
    expect(meta.description).toContain("1:40–2:00 — the second stream's payoff");
    // A twitch-vod source always knows its VOD; an unidentified file source gets no invented link.
    expect(meta.description).toContain("Full VOD: https://www.twitch.tv/videos/111");
    expect(meta.description.match(/Full VOD:/g)).toHaveLength(1);
    expect(meta.tags).toContain("Elden Ring");
    expect(meta.tags).toContain("Hades");
    expect(meta.tags.filter((tag) => tag.toLowerCase() === "elden ring")).toHaveLength(1);
  });

  it("drops reason text first, keeping every range and every link", () => {
    const longReason = "a long reason that takes up a great deal of room. ".repeat(8);
    const picks = Array.from({ length: 40 }, (_, index) => ({ startSec: index * 20, endSec: index * 20 + 10 }));
    const meta = buildUploadMetadata({
      sourceName: "first.mp4",
      review: review("rendered"),
      proposal: proposal(picks.map((pick) => ({ ...pick, reason: longReason, sourceKey: "s2" }))),
      picks,
      sources: [
        { key: "s1", label: "Stream 1: first.mp4", picks: [{ startSec: 5, endSec: 15 }], vodUrl: "https://www.twitch.tv/videos/1" },
        { key: "s2", label: "Stream 2: second.mp4", picks, vodUrl: "https://www.twitch.tv/videos/2" },
      ],
    });
    expect(meta.description.length).toBeLessThanOrEqual(YOUTUBE_DESCRIPTION_MAX);
    expect(meta.description).not.toContain(longReason.trim());
    expect(meta.description).toContain("Stream 1: first.mp4");
    expect(meta.description).toContain("Stream 2: second.mp4");
    expect(meta.description).toContain("Full VOD: https://www.twitch.tv/videos/1");
    expect(meta.description).toContain("Full VOD: https://www.twitch.tv/videos/2");
    // Every range survives once only reasons need to go.
    expect(meta.description).toContain("0:00–0:10");
    expect(meta.description).toContain("13:00–13:10");
  });

  it("then drops pick lines from the longest section, never a heading or link", () => {
    const picks = Array.from({ length: 2_000 }, (_, index) => ({ startSec: index * 2, endSec: index * 2 + 1 }));
    const meta = buildUploadMetadata({
      sourceName: "first.mp4",
      review: review("rendered"),
      proposal: proposal([]),
      picks,
      sources: [
        { key: "s1", label: "Stream 1: first.mp4", picks, vodUrl: "https://www.twitch.tv/videos/1" },
        { key: "s2", label: "Stream 2: second.mp4", picks: [{ startSec: 3, endSec: 4 }], vodUrl: "https://www.twitch.tv/videos/2" },
      ],
    });
    expect(meta.description.length).toBeLessThanOrEqual(YOUTUBE_DESCRIPTION_MAX);
    expect(meta.description).toContain("Stream 1: first.mp4");
    expect(meta.description).toContain("Stream 2: second.mp4");
    expect(meta.description).toContain("Full VOD: https://www.twitch.tv/videos/1");
    expect(meta.description).toContain("Full VOD: https://www.twitch.tv/videos/2");
    // The short section keeps its pick; the long one is trimmed.
    expect(meta.description).toContain("0:03–0:04");
  });

  it("keeps single-source flat metadata byte-for-byte", () => {
    const meta = buildUploadMetadata({
      sourceName: "stream.mp4",
      review: review("rendered"),
      proposal: proposal([{ startSec: 10, endSec: 30, reason: "the payoff" }]),
      picks: [{ startSec: 10, endSec: 30 }],
      vodUrl: "https://www.twitch.tv/videos/123",
      gameName: "Elden Ring",
    });
    expect(meta.description).toBe("0:10–0:30 — the payoff\nFull VOD: https://www.twitch.tv/videos/123");
    expect(buildTags("Reel", ["A", "B"])).toEqual(["Reel", "A", "B"]);
  });

  it("throws instead of returning over-cap metadata when headings and links alone exceed the description limit", () => {
    const sources = Array.from({ length: 15 }, (_, index) => ({
      key: `s${index + 1}`,
      label: `Stream ${index + 1}: ${"a long stream label ".repeat(24)}`,
      picks: [],
    }));
    expect(() => buildUploadMetadata({
      sourceName: "first.mp4",
      review: review("rendered"),
      proposal: proposal([]),
      picks: [],
      sources,
    })).toThrow(/source list alone exceeds YouTube's 5,000-character description limit/);
  });
});

describe("MS-7 review model", () => {
  it("parses and rebuilds the per-source pick and outcome fields", () => {
    const dir = tempDir();
    const parsed = parseReview({
      version: 1,
      state: "published",
      reelTitleLine: "Reel",
      vodTitleLine: "VOD",
      updatedAt: 1,
      chosenVodThumbnails: { s1: "option-a", s2: "option-b", bad: "nope" },
      vodThumbnails: [
        { sourceKey: "s1", outcome: "set" },
        { sourceKey: "s2", outcome: "skipped-no-pick", note: "Stream 2's VOD: no thumbnail pick — left as-is" },
        { sourceKey: "", outcome: "set" },
      ],
    });
    expect(parsed?.chosenVodThumbnails).toEqual({ s1: "option-a", s2: "option-b" });
    expect(parsed?.vodThumbnails).toHaveLength(2);
    fs.mkdirSync(path.join(dir, "thumbnails"), { recursive: true });
    fs.writeFileSync(path.join(dir, "thumbnails", vodThumbnailOptionFileName("s2", "option-a")), "a");
    const view = buildReviewView("run-1", dir, parsed!);
    expect(view.chosenVodThumbnails).toEqual({ s1: "option-a", s2: "option-b" });
    expect(view.vodThumbnails?.[0]).toEqual({ sourceKey: "s1", outcome: "set" });
    expect(view.vodThumbnailFiles?.s2).toEqual({ "option-a": "vod-s2-option-a.jpg", "option-b": null });
  });
});

interface RunFixture {
  configDir: string;
  runId: string;
  runDir: string;
}

function makeMultiRun(input: {
  sources: RunSource[];
  picks: { startSec: number; endSec: number; sourceKey?: string }[];
  review: HighlightsReview;
  probes?: Record<string, number>;
}): RunFixture {
  const configDir = tempDir();
  const runId = "run-1";
  const runDir = path.join(configDir, "highlights", "runs", runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources: input.sources,
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "upload",
    steps: emptySteps(),
    heartbeat: 2_000,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks: input.picks, updatedAt: 1 }));
  fs.writeFileSync(path.join(runDir, "review.json"), JSON.stringify(input.review));
  fs.writeFileSync(path.join(runDir, HIGHLIGHTS_EXPORT_REEL), "reel");
  fs.mkdirSync(path.join(runDir, "thumbnails"), { recursive: true });
  for (const source of input.sources) {
    const sourceDir = path.join(runDir, "sources", source.key);
    fs.mkdirSync(sourceDir, { recursive: true });
    const durationMs = input.probes?.[source.key] ?? (source.source.kind === "twitch-vod" ? source.source.vodDurationSec : 60);
    fs.writeFileSync(path.join(sourceDir, "probe.json"), JSON.stringify({ durationMs: durationMs * 1000 }));
  }
  return { configDir, runId, runDir };
}

function provider(overrides: Partial<UploadsProvider> = {}): UploadsProvider {
  return {
    connected: () => true,
    canUpload: () => true,
    uploadFile: async () => ({ ok: true, videoId: "video-1" }),
    setThumbnail: async () => undefined,
    identifyVod: async (): Promise<VodIdentification> => ({ kind: "not-identified", reason: "No upload matches this stream." }),
    findUploadedReel: async (): Promise<UploadedReelMatch> => ({ kind: "none" }),
    ...overrides,
  };
}

function makeService(configDir: string, uploads: UploadsProvider, media?: MediaRunner): HighlightsService {
  return new HighlightsService({ configDir, settings: () => defaultHighlights(), uploads, ...(media ? { media } : {}) });
}

function writeVodOption(runDir: string, key: string, option: "option-a" | "option-b"): void {
  fs.writeFileSync(path.join(runDir, "thumbnails", vodThumbnailOptionFileName(key, option)), "image");
}

describe("MS-7 per-source publish", () => {
  it("identifies each source from its own start and length, and sends each shared video's own pick separately (#795)", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 7_200_000 } },
      ],
      probes: { s1: 600, s2: 900 },
      picks: [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 130, sourceKey: "s2" }],
      review: review("rendered", { chosenVodThumbnails: { s1: "option-a", s2: "option-b" } }),
    });
    writeVodOption(runDir, "s1", "option-a");
    writeVodOption(runDir, "s2", "option-b");
    const identifyVod = vi.fn(async ({ startMs }: { startMs: number }): Promise<VodIdentification> => ({ kind: "identified", videoId: startMs === 1_000 ? "shared-vod" : "shared-vod" }));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    const result = await service.publishRun(runId);
    expect(identifyVod).toHaveBeenCalledWith({ startMs: 1_000, durationSec: 600 });
    expect(identifyVod).toHaveBeenCalledWith({ startMs: 7_200_000, durationSec: 900 });
    // One shared video, but each source sends its OWN pick's file in its OWN
    // call: a `set` never transfers between sources.
    expect(setThumbnail).toHaveBeenCalledTimes(2);
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "shared-vod", imagePath: expect.stringContaining(vodThumbnailOptionFileName("s1", "option-a")) });
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "shared-vod", imagePath: expect.stringContaining(vodThumbnailOptionFileName("s2", "option-b")) });
    expect(result.review.state).toBe("published");
    expect(result.review.vodThumbnails).toEqual([
      { sourceKey: "s1", outcome: "set", videoId: "shared-vod", pick: "option-a" },
      { sourceKey: "s2", outcome: "set", videoId: "shared-vod", pick: "option-b" },
    ]);
  });

  it("sets two different identified VODs separately", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 7_200_000 } },
      ],
      probes: { s1: 600, s2: 900 },
      picks: [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 130, sourceKey: "s2" }],
      review: review("rendered", { chosenVodThumbnails: { s1: "option-a", s2: "option-b" } }),
    });
    writeVodOption(runDir, "s1", "option-a");
    writeVodOption(runDir, "s2", "option-b");
    const identifyVod = vi.fn(async ({ startMs }: { startMs: number }): Promise<VodIdentification> => ({ kind: "identified", videoId: `video-${startMs}` }));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    const result = await service.publishRun(runId);
    expect(setThumbnail).toHaveBeenCalledTimes(2);
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "video-1000", imagePath: expect.stringContaining("vod-s1-option-a.jpg") });
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "video-7200000", imagePath: expect.stringContaining("vod-s2-option-b.jpg") });
    expect(result.review.vodThumbnails?.map((row) => row.outcome)).toEqual(["set", "set"]);
  });

  it("surfaces mixed outcomes per source, checks no-pick before not-identified, and still publishes", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "twitch-vod", vodId: "vod-2", broadcasterId: "b", sessionStartedAtMs: 2_000, vodCreatedAtMs: 3_000, vodDurationSec: 500, mutedSegments: null } },
        { key: "s3", source: { kind: "file", path: "/recordings/c.mp4", startMs: 9_000 } },
      ],
      probes: { s1: 600, s3: 700 },
      picks: [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 130, sourceKey: "s3" }],
      review: review("rendered", { chosenVodThumbnails: { s1: "option-a", s3: "option-a" } }),
    });
    writeVodOption(runDir, "s1", "option-a");
    writeVodOption(runDir, "s3", "option-a");
    const identifyVod = vi.fn(async ({ startMs }: { startMs: number }): Promise<VodIdentification> => {
      if (startMs === 2_000) return { kind: "not-identified", reason: "No upload matches this stream." };
      if (startMs === 9_000) return { kind: "not-identified", reason: "No upload matches this stream." };
      return { kind: "identified", videoId: `vod-${startMs}` };
    });
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    const result = await service.publishRun(runId);
    expect(result.review.state).toBe("published");
    expect(result.review.publishedVideoId).toBe("video-1");
    expect(setThumbnail).toHaveBeenCalledTimes(1);
    expect(result.review.vodThumbnails).toEqual([
      { sourceKey: "s1", outcome: "set", videoId: "vod-1000", pick: "option-a" },
      { sourceKey: "s2", outcome: "skipped-no-pick", note: "Stream 2's VOD: no thumbnail pick — left as-is" },
      { sourceKey: "s3", outcome: "skipped-not-identified", note: "Stream 3's VOD: No upload matches this stream." },
    ]);
  });

  it("persists each source's outcome before the next target begins", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 130, sourceKey: "s2" }],
      review: review("rendered", { chosenVodThumbnails: { s1: "option-a", s2: "option-b" } }),
    });
    writeVodOption(runDir, "s1", "option-a");
    writeVodOption(runDir, "s2", "option-b");
    const seen: string[][] = [];
    const setThumbnail = vi.fn(async () => {
      const saved = JSON.parse(fs.readFileSync(path.join(runDir, "review.json"), "utf8")) as HighlightsReview;
      seen.push((saved.vodThumbnails ?? []).map((row) => row.sourceKey));
    });
    const identifyVod = vi.fn(async ({ startMs }: { startMs: number }): Promise<VodIdentification> => ({ kind: "identified", videoId: `vod-${startMs}` }));
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    await service.publishRun(runId);
    expect(seen).toEqual([[], ["s1"]]);
  });

  it("re-sets a prior `set` outcome when re-identification names a different video", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }],
      review: review("rendered", {
        chosenVodThumbnails: { s1: "option-a" },
        vodThumbnails: [{ sourceKey: "s1", outcome: "set", videoId: "video-X" }],
      }),
    });
    writeVodOption(runDir, "s1", "option-a");
    const identifyVod = vi.fn(async ({ startMs }: { startMs: number }): Promise<VodIdentification> => (
      startMs === 1_000
        ? { kind: "identified", videoId: "video-Y" }
        : { kind: "not-identified", reason: "No upload matches this stream." }
    ));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    const result = await service.publishRun(runId);
    // The recorded set was for X, but this source now identifies Y: set Y.
    expect(setThumbnail).toHaveBeenCalledTimes(1);
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "video-Y", imagePath: expect.stringContaining("vod-s1-option-a.jpg") });
    expect(result.review.vodThumbnails?.[0]).toEqual({ sourceKey: "s1", outcome: "set", videoId: "video-Y", pick: "option-a" });
  });

  it("honors a prior `set` when its recorded video AND pick match the current state", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }],
      review: review("rendered", {
        chosenVodThumbnails: { s1: "option-a" },
        vodThumbnails: [{ sourceKey: "s1", outcome: "set", videoId: "video-Y", pick: "option-a" }],
      }),
    });
    writeVodOption(runDir, "s1", "option-a");
    const identifyVod = vi.fn(async ({ startMs }: { startMs: number }): Promise<VodIdentification> => (
      startMs === 1_000
        ? { kind: "identified", videoId: "video-Y" }
        : { kind: "not-identified", reason: "No upload matches this stream." }
    ));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    const result = await service.publishRun(runId);
    expect(setThumbnail).not.toHaveBeenCalled();
    expect(result.review.vodThumbnails?.[0]).toEqual({ sourceKey: "s1", outcome: "set", videoId: "video-Y", pick: "option-a" });
  });

  it("does not honor a prior `set` whose pick no longer matches: the new pick is sent (#795)", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }],
      review: review("rendered", {
        chosenVodThumbnails: { s1: "option-b" },
        vodThumbnails: [{ sourceKey: "s1", outcome: "set", videoId: "video-Y", pick: "option-a" }],
      }),
    });
    writeVodOption(runDir, "s1", "option-b");
    const identifyVod = vi.fn(async ({ startMs }: { startMs: number }): Promise<VodIdentification> => (
      startMs === 1_000
        ? { kind: "identified", videoId: "video-Y" }
        : { kind: "not-identified", reason: "No upload matches this stream." }
    ));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    const result = await service.publishRun(runId);
    // The prior set sent option-a, but the current pick is option-b: re-send.
    expect(setThumbnail).toHaveBeenCalledTimes(1);
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "video-Y", imagePath: expect.stringContaining("vod-s1-option-b.jpg") });
    expect(result.review.vodThumbnails?.[0]).toEqual({ sourceKey: "s1", outcome: "set", videoId: "video-Y", pick: "option-b" });
  });

  it("does not honor a prior `set` row written without a videoId", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }],
      review: review("rendered", {
        chosenVodThumbnails: { s1: "option-a" },
        vodThumbnails: [{ sourceKey: "s1", outcome: "set" }],
      }),
    });
    writeVodOption(runDir, "s1", "option-a");
    const identifyVod = vi.fn(async ({ startMs }: { startMs: number }): Promise<VodIdentification> => (
      startMs === 1_000
        ? { kind: "identified", videoId: "video-Y" }
        : { kind: "not-identified", reason: "No upload matches this stream." }
    ));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    const result = await service.publishRun(runId);
    expect(setThumbnail).toHaveBeenCalledTimes(1);
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "video-Y", imagePath: expect.stringContaining("vod-s1-option-a.jpg") });
    expect(result.review.vodThumbnails?.[0]).toEqual({ sourceKey: "s1", outcome: "set", videoId: "video-Y", pick: "option-a" });
  });

  it("does not honor a legacy prior `set` row with no recorded pick: the thumbnail is re-sent (#795)", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }],
      review: review("rendered", {
        chosenVodThumbnails: { s1: "option-a" },
        // A `set` row written before the `pick` field existed.
        vodThumbnails: [{ sourceKey: "s1", outcome: "set", videoId: "video-Y" }],
      }),
    });
    writeVodOption(runDir, "s1", "option-a");
    const identifyVod = vi.fn(async ({ startMs }: { startMs: number }): Promise<VodIdentification> => (
      startMs === 1_000
        ? { kind: "identified", videoId: "video-Y" }
        : { kind: "not-identified", reason: "No upload matches this stream." }
    ));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    const result = await service.publishRun(runId);
    // No recorded pick means the prior set cannot be trusted: re-send.
    expect(setThumbnail).toHaveBeenCalledTimes(1);
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "video-Y", imagePath: expect.stringContaining("vod-s1-option-a.jpg") });
    expect(result.review.vodThumbnails?.[0]).toEqual({ sourceKey: "s1", outcome: "set", videoId: "video-Y", pick: "option-a" });
  });

  it("excludes the recorded reel from every source's identification on resume (#791)", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }],
      review: review("rendered"),
    });
    fs.writeFileSync(
      path.join(runDir, "upload.json"),
      JSON.stringify({ version: 1, sessionUri: "https://upload.example/session", totalBytes: 4, updatedAt: 1, videoId: "video-1" }),
    );
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "not-identified", reason: "No upload matches this stream." }));
    const service = makeService(configDir, provider({ identifyVod }));
    await service.publishRun(runId);
    // The reel id threads through to each source's identification.
    expect(identifyVod).toHaveBeenCalledWith({ startMs: 1_000, durationSec: 600, excludeVideoId: "video-1" });
    expect(identifyVod).toHaveBeenCalledWith({ startMs: 2_000, durationSec: 600, excludeVideoId: "video-1" });
  });

  it("re-identifies each source excluding the adopted reel on the session-expired adoption path (#791 M1)", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }],
      review: review("rendered"),
    });
    // A resume whose record has a session but no video id: the #774 premise.
    fs.writeFileSync(
      path.join(runDir, "upload.json"),
      JSON.stringify({ version: 1, sessionUri: "https://upload.example/expired", totalBytes: 4, updatedAt: 1 }),
    );
    const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
      .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
    const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "found", videoId: "video-1" }));
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "not-identified", reason: "No upload matches this stream." }));
    const noProbeMedia = {
      probe: async () => ({ ok: false as const, error: "probe not available in tests" }),
    } as unknown as MediaRunner;
    const service = makeService(configDir, provider({ uploadFile, findUploadedReel, identifyVod }), noProbeMedia);

    await service.publishRun(runId);

    // Pre-upload: each source identified with no exclusion. After the adopted id
    // is known, each source is re-identified excluding it.
    expect(identifyVod).toHaveBeenCalledWith({ startMs: 1_000, durationSec: 600 });
    expect(identifyVod).toHaveBeenCalledWith({ startMs: 2_000, durationSec: 600 });
    expect(identifyVod).toHaveBeenCalledWith({ startMs: 1_000, durationSec: 600, excludeVideoId: "video-1" });
    expect(identifyVod).toHaveBeenCalledWith({ startMs: 2_000, durationSec: 600, excludeVideoId: "video-1" });
  });

  it("does not let one source's missing file poison a shared target's second source", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 130, sourceKey: "s2" }],
      review: review("rendered", { chosenVodThumbnails: { s1: "option-a", s2: "option-b" } }),
    });
    // The first source's chosen file is missing; the second source's exists.
    writeVodOption(runDir, "s2", "option-b");
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "shared-vod" }));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    const result = await service.publishRun(runId);
    expect(setThumbnail).toHaveBeenCalledTimes(1);
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "shared-vod", imagePath: expect.stringContaining("vod-s2-option-b.jpg") });
    expect(result.review.vodThumbnails).toEqual([
      { sourceKey: "s1", outcome: "failed", note: "Stream 1's VOD: The VOD thumbnail file was missing." },
      { sourceKey: "s2", outcome: "set", videoId: "shared-vod", pick: "option-b" },
    ]);
  });

  it("records a source's own missing file, not a shared provider failure (#795)", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 130, sourceKey: "s2" }],
      review: review("rendered", { chosenVodThumbnails: { s1: "option-a", s2: "option-b" } }),
    });
    // Both sources identify the same video. The first source's file exists and
    // its set fails at the provider; the second source's file is never written.
    writeVodOption(runDir, "s1", "option-a");
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "shared-vod" }));
    const setThumbnail = vi.fn(async ({ imagePath }: { videoId: string; imagePath: string }) => {
      if (imagePath.includes(vodThumbnailOptionFileName("s1", "option-a"))) throw new Error("provider down");
      return undefined;
    });
    const service = makeService(configDir, provider({ identifyVod, setThumbnail }));
    const result = await service.publishRun(runId);
    // Only the first source's set was attempted. The second source's outcome is
    // its own missing-file failure, never the shared provider message.
    expect(setThumbnail).toHaveBeenCalledTimes(1);
    expect(result.review.vodThumbnails).toEqual([
      { sourceKey: "s1", outcome: "failed", note: "Stream 1's VOD: provider down" },
      { sourceKey: "s2", outcome: "failed", note: "Stream 2's VOD: The VOD thumbnail file was missing." },
    ]);
  });

  it("refuses a per-source VOD pick when that source's option pair was never generated", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      picks: [{ startSec: 10, endSec: 30 }],
      review: review("draft"),
    });
    const service = makeService(configDir, provider());
    await expect(service.chooseVodThumbnail(runId, "option-a", "s2")).rejects.toThrow(/thumbnail options have not been generated/);
    // With the file present the pick records as before.
    writeVodOption(runDir, "s2", "option-a");
    const view = await service.chooseVodThumbnail(runId, "option-a", "s2");
    expect(view.chosenVodThumbnails).toEqual({ s2: "option-a" });
  });
});

describe("MS-7 publish listing reuse (#826)", () => {
  it("fetches the uploads listing once for a two-source publish, not once per source", async () => {
    const { configDir, runId } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      probes: { s1: 600, s2: 600 },
      picks: [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 130, sourceKey: "s2" }],
      review: review("rendered"),
    });
    // An array carrying the scan fields works for both shapes: the pre-#826
    // provider reads it as a plain video list; the fixed provider reads
    // `videos`/`complete` and caches it for the publish attempt.
    const emptyScan = Object.assign([], { videos: [], complete: true }) as unknown as YoutubeOwnVideoScan;
    let listingCalls = 0;
    const listVideos = async (): Promise<YoutubeOwnVideoScan> => {
      listingCalls += 1;
      return emptyScan;
    };
    const client = {
      uploadVideo: async () => ({ ok: true as const, videoId: "video-1" }),
      setThumbnail: async () => undefined,
      updateVideoMetadata: async () => undefined,
    } as unknown as YoutubeUploadClient;
    const uploads = uploadsProvider({
      connected: () => true,
      canUpload: () => true,
      client: () => client,
      listVideos,
    });
    const service = makeService(configDir, uploads);

    await service.publishRun(runId);

    expect(listingCalls).toBe(1);
  });
});

describe("MS-7 per-source thumbnail generation", () => {
  it("renders a file source from its recording and a vod source from its tile at the in-file offset", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "twitch-vod", vodId: "vod-2", broadcasterId: "b", sessionStartedAtMs: 1_000, vodCreatedAtMs: 3_000, vodDurationSec: 600, mutedSegments: null } },
      ],
      picks: [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 120, sourceKey: "s2" }],
      review: review("draft"),
    });
    const tileFile = path.join(runDir, "sources", "s2", "tile.mp4");
    fs.writeFileSync(tileFile, "tile");
    // Pick 100–120 plots one tile: span 95–125, clip start 90, midpoint 110 → offset 20.
    fs.writeFileSync(
      path.join(runDir, "sources", "s2", CLIPS_MAP_FILE),
      JSON.stringify({ version: 1, segments: { "t95000-125000": { state: "ready", clipId: "clip-1", localFile: tileFile, durationSec: 40 } } }),
    );
    fs.writeFileSync(
      path.join(runDir, "sources", "s1", "candidates.json"),
      JSON.stringify({ candidates: [{ startSec: 10, endSec: 30, score: 0.8, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] }] }),
    );
    fs.writeFileSync(
      path.join(runDir, "sources", "s2", "candidates.json"),
      JSON.stringify({ candidates: [{ startSec: 100, endSec: 120, score: 0.7, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"], sourceKey: "s2" }] }),
    );
    const calls: string[][] = [];
    const media = {
      probe: async () => ({ ok: true as const, info: { durationMs: 60_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true } }),
      run: async (_binary: string, args: string[]) => {
        calls.push(args);
        const out = args[args.length - 1];
        if (typeof out === "string" && out.endsWith(".jpg")) {
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, "fake");
        }
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      },
    } as unknown as MediaRunner;
    const service = makeService(configDir, provider(), media);
    const view = await service.generateThumbnails(runId, { reelTitleLine: "Reel", vodTitleLine: "VOD" });
    expect(view.vodThumbnailFiles?.s1).toEqual({ "option-a": "vod-s1-option-a.jpg", "option-b": "vod-s1-option-b.jpg" });
    expect(view.vodThumbnailFiles?.s2).toEqual({ "option-a": "vod-s2-option-a.jpg", "option-b": "vod-s2-option-b.jpg" });
    expect(fs.existsSync(path.join(runDir, "thumbnails", "option-a.jpg"))).toBe(true);
    expect(fs.existsSync(path.join(runDir, "thumbnails", "vod-s2-option-a.jpg"))).toBe(true);

    const fileCall = calls.find((args) => args[args.length - 1].endsWith("vod-s1-option-a.jpg"));
    expect(fileCall).toBeDefined();
    expect(fileCall).toContain("/recordings/a.mp4");
    expect(fileCall?.[fileCall.indexOf("-ss") + 1]).toBe("20.000");

    const vodCall = calls.find((args) => args[args.length - 1].endsWith("vod-s2-option-a.jpg"));
    expect(vodCall).toBeDefined();
    expect(vodCall).toContain(tileFile);
    expect(vodCall?.[vodCall.indexOf("-ss") + 1]).toBe("20.000");
  });

  it("leaves the previous complete set intact when a later source's render fails (#831)", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      picks: [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 130, sourceKey: "s2" }],
      review: review("draft"),
    });
    // The previous generation is complete on disk.
    for (const key of ["s1", "s2"]) {
      writeVodOption(runDir, key, "option-a");
      writeVodOption(runDir, key, "option-b");
    }
    const media = {
      probe: async () => ({ ok: true as const, info: { durationMs: 60_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true } }),
      run: async (_binary: string, args: string[]) => {
        const out = args[args.length - 1];
        if (typeof out === "string" && out.endsWith(".jpg")) {
          if (out.includes("vod-s2-")) return { ok: false as const, code: "exit" as const, message: "second source render failed" };
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, "new generation");
        }
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      },
    } as unknown as MediaRunner;
    const service = makeService(configDir, provider(), media);

    await expect(service.generateThumbnails(runId, { reelTitleLine: "Reel", vodTitleLine: "VOD" })).rejects.toThrow(/second source render failed/);

    // Every file still belongs to the previous complete generation: nothing
    // from the failed run was swapped in, so publish cannot see a mixed set.
    for (const key of ["s1", "s2"]) {
      for (const option of ["option-a", "option-b"] as const) {
        expect(fs.readFileSync(path.join(runDir, "thumbnails", vodThumbnailOptionFileName(key, option)), "utf8")).toBe("image");
      }
    }
    expect(fs.readdirSync(path.join(runDir, "thumbnails")).filter((name) => name.startsWith(".thumb-generation-"))).toEqual([]);
  });

  it("resolves each reel option frame from the source of the pick that produced its midpoint", async () => {
    const { configDir, runId, runDir } = makeMultiRun({
      sources: [
        { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 1_000 } },
        { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 2_000 } },
      ],
      // Overlapping ranges: s1 is 10–30 (midpoint 20), s2 is 20–40 (midpoint 30).
      picks: [{ startSec: 10, endSec: 30 }, { startSec: 20, endSec: 40, sourceKey: "s2" }],
      review: review("draft"),
    });
    // s2's candidate scores highest and overlaps s1's range too, so a scoring
    // pass that ignores sourceKey would pick s1's midpoint instead.
    fs.writeFileSync(
      path.join(runDir, "candidates.json"),
      JSON.stringify({
        candidates: [
          { startSec: 12, endSec: 16, score: 0.1, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
          { startSec: 24, endSec: 28, score: 0.9, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"], sourceKey: "s2" },
        ],
      }),
    );
    const calls: string[][] = [];
    const media = {
      probe: async () => ({ ok: true as const, info: { durationMs: 60_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true } }),
      run: async (_binary: string, args: string[]) => {
        calls.push(args);
        const out = args[args.length - 1];
        if (typeof out === "string" && out.endsWith(".jpg")) {
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, "fake");
        }
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      },
    } as unknown as MediaRunner;
    const service = makeService(configDir, provider(), media);
    await service.generateThumbnails(runId, { reelTitleLine: "Reel", vodTitleLine: "VOD" });

    // Generation now renders into a staging folder and swaps the set in, so the
    // render destination is `<staging>/option-a.jpg`, still the shared pair.
    const optionACall = calls.find((args) => args[args.length - 1].endsWith(`${path.sep}option-a.jpg`));
    expect(optionACall).toBeDefined();
    expect(optionACall).toContain("/recordings/a.mp4");
    expect(optionACall?.[optionACall.indexOf("-ss") + 1]).toBe("20.000");

    const optionBCall = calls.find((args) => args[args.length - 1].endsWith(`${path.sep}option-b.jpg`));
    expect(optionBCall).toBeDefined();
    expect(optionBCall).toContain("/recordings/b.mp4");
    expect(optionBCall?.[optionBCall.indexOf("-ss") + 1]).toBe("30.000");
  });
});
