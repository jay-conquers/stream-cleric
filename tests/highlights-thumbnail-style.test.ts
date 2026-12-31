import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import { defaultHighlights, type JobManifest } from "../src/shared/highlights";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import type { ThumbnailOverlayRenderer } from "../src/main/highlights/thumbnail-overlay";
import { thumbnailStylePresets, type ThumbnailFormat, type ThumbnailStyleProfile } from "../src/shared/thumbnail-style";
import { transparentPng } from "./helpers/png";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-thumb-style-service-"));
  dirs.push(dir);
  return dir;
}

interface RecordedMedia extends MediaRunner {
  runs: string[][];
}

function fakeMedia(): RecordedMedia {
  const runs: string[][] = [];
  const media = {
    runs,
    probe: async () => ({
      ok: true as const,
      info: { durationMs: 60_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async (_binary: string, args: string[]) => {
      runs.push(args);
      const out = args[args.length - 1];
      if (typeof out === "string" && (out.endsWith(".mp4") || out.endsWith(".jpg"))) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, "fake");
      }
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as RecordedMedia;
  return media;
}

function fakeWhisper(): WhisperHelper {
  return { transcribe: async () => ({ ok: true as const, segments: [] }) } as unknown as WhisperHelper;
}

/** A finished run with four picks so the VOD pair resolves too. */
function makeRun(): { configDir: string; runId: string } {
  const configDir = tempDir();
  const runId = "run-1";
  const runDir = path.join(configDir, "highlights", "runs", runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources: [{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 0 } }],
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "shortlist",
    steps: { ...emptySteps(), source: { status: "done" }, transcribe: { status: "done" }, scan: { status: "done" }, shortlist: { status: "done" } },
    heartbeat: 2_000,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  const picks = [
    { startSec: 10, endSec: 30 },
    { startSec: 50, endSec: 70 },
    { startSec: 90, endSec: 110 },
    { startSec: 130, endSec: 150 },
  ];
  fs.writeFileSync(
    path.join(runDir, HIGHLIGHTS_SELECTION_FILE),
    JSON.stringify({ version: 1, picks, updatedAt: 2_000 }),
  );
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({
    candidates: [
      { startSec: 10, endSec: 30, score: 0.8, reasons: { loudness: 0.8, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
      { startSec: 50, endSec: 70, score: 0.9, reasons: { loudness: 0.9, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
      { startSec: 90, endSec: 110, score: 0.5, reasons: { loudness: 0.5, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
      { startSec: 130, endSec: 150, score: 0.1, reasons: { loudness: 0.1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
    ],
  }));
  return { configDir, runId };
}

function serviceFor(
  configDir: string,
  media: RecordedMedia,
  options: { reelStyle?: ThumbnailStyleProfile | null; vodStyle?: ThumbnailStyleProfile | null; renderer?: ThumbnailOverlayRenderer } = {},
): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => defaultHighlights(),
    media,
    whisper: fakeWhisper(),
    reelThumbnailStyle: () => options.reelStyle ?? null,
    vodThumbnailStyle: () => options.vodStyle ?? null,
    thumbnailRenderer: options.renderer,
  });
}

function thumbnailRuns(media: RecordedMedia): string[][] {
  return media.runs.filter((args) => args.includes("-filter_complex") && args.some((arg) => arg.endsWith(".jpg")));
}

describe("thumbnail style path selection (#913)", () => {
  it("keeps the legacy drawtext recipe and never touches the overlay renderer when no profile is set", async () => {
    const { configDir, runId } = makeRun();
    const media = fakeMedia();
    let calls = 0;
    const renderer: ThumbnailOverlayRenderer = {
      render: async () => {
        calls += 1;
        return transparentPng(1280, 720);
      },
    };
    const service = serviceFor(configDir, media, { reelStyle: null, vodStyle: null, renderer });
    await service.generateThumbnails(runId, { reelTitleLine: "Reel line", vodTitleLine: "VOD line" });

    expect(calls).toBe(0);
    const runs = thumbnailRuns(media);
    expect(runs).toHaveLength(4);
    for (const args of runs) {
      const filter = args[args.indexOf("-filter_complex") + 1];
      expect(filter).toContain("drawtext");
      expect(filter).toContain("thumbnail-font.ttf");
      expect(filter).not.toContain("overlay=0:0");
    }
  });

  it("uses the styled overlay for every reel and VOD option when a profile is set", async () => {
    const { configDir, runId } = makeRun();
    const media = fakeMedia();
    const formats: ThumbnailFormat[] = [];
    const renderer: ThumbnailOverlayRenderer = {
      render: async (_profile, format) => {
        formats.push(format);
        return transparentPng(1280, 720);
      },
    };
    const style = thumbnailStylePresets()[0]?.profile;
    if (!style) throw new Error("expected a preset");
    const service = serviceFor(configDir, media, { reelStyle: style, vodStyle: style, renderer });
    await service.generateThumbnails(runId, { reelTitleLine: "Reel line", vodTitleLine: "VOD line" });

    expect(formats).toEqual(["reel", "reel", "vod", "vod"]);
    const runs = thumbnailRuns(media);
    expect(runs).toHaveLength(4);
    for (const args of runs) {
      const filter = args[args.indexOf("-filter_complex") + 1];
      expect(filter).toContain("overlay=0:0");
      expect(filter).not.toContain("drawtext");
      expect(args.some((arg) => arg.endsWith("overlay.png"))).toBe(true);
    }
  });

  it("surfaces a renderer failure instead of silently falling back to legacy", async () => {
    const { configDir, runId } = makeRun();
    const media = fakeMedia();
    const style = thumbnailStylePresets()[0]?.profile;
    if (!style) throw new Error("expected a preset");
    const renderer: ThumbnailOverlayRenderer = {
      render: async () => {
        throw new Error("The thumbnail overlay did not render.");
      },
    };
    const service = serviceFor(configDir, media, { reelStyle: style, vodStyle: style, renderer });
    await expect(service.generateThumbnails(runId, { reelTitleLine: "A", vodTitleLine: "B" }))
      .rejects.toThrow("did not render");
    // The legacy path never ran as a cover-up.
    for (const args of thumbnailRuns(media)) {
      const filter = args[args.indexOf("-filter_complex") + 1] ?? "";
      expect(filter).not.toContain("drawtext");
    }
  });
});
