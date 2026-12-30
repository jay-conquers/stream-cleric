// #753 Batch MS-5 — normalized multi-source render (render spec, recipe, atomicity).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { computeRenderSpec, normalizedIntermediateArgs, type RenderSpec } from "../src/shared/highlights-render";
import { RENDER_SPEC_FILE, ensureRenderSpec, readRenderSpec } from "../src/main/highlights/render-spec";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import { defaultHighlights, type JobManifest, type JobSource, type RunSource } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE, previewNameForPick } from "../src/shared/highlights-selection";
import type { ClipDownload, HelixClip } from "../src/main/twitch/helix";

const dirs: string[] = [];
const BASE = Date.parse("2026-12-26T12:00:00Z");

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ms5-"));
  dirs.push(dir);
  return dir;
}

function fileSource(name: string): Extract<JobSource, { kind: "file" }> {
  return { kind: "file", path: path.join(tempDir(), name), startMs: 1_000 };
}

function vodSource(vodId: string, title: string): Extract<JobSource, { kind: "twitch-vod" }> {
  return { kind: "twitch-vod", vodId, broadcasterId: "broadcaster-123", sessionStartedAtMs: BASE, vodCreatedAtMs: BASE, vodDurationSec: 3600, mutedSegments: null, title };
}

function fakeWhisper(): WhisperHelper {
  return {
    transcribe: async () => ({ ok: true as const, segments: [{ start: 0, end: 1, text: "hello", words: [] }] }),
  } as unknown as WhisperHelper;
}

function fakeFetch(): typeof fetch {
  return (async () => new Response("fake-clip-bytes", { status: 200 })) as typeof fetch;
}

function fakeClips(): { tokenUserId: () => Promise<string>; createClipFromVod: (input: { vodId: string }) => Promise<{ id: string; editUrl: string }>; getClipsById: (ids: string[]) => Promise<HelixClip[]>; getClipDownloads: (input: { clipIds: string[] }) => Promise<ClipDownload[]>; listClipsByBroadcaster: () => Promise<HelixClip[]> } {
  return {
    tokenUserId: async () => "broadcaster-123",
    createClipFromVod: async (input) => ({ id: `clip-${input.vodId}`, editUrl: "https://clips.twitch.tv/edit" }),
    getClipsById: async (ids) => ids.map((id) => ({ id, vodId: null, durationSec: null, url: null, createdAt: null, viewCount: null, language: null, state: "ready" } as HelixClip)),
    getClipDownloads: async ({ clipIds }) => clipIds.map((clipId) => ({ clipId, landscapeUrl: "https://downloads.twitch.tv/clip.mp4", portraitUrl: null } as ClipDownload)),
    listClipsByBroadcaster: async () => [],
  };
}

interface FakeMediaOptions {
  fail?: (args: string[]) => boolean;
  probe?: { width?: number; height?: number; fps?: number; durationMs?: number };
}

/** A media fake that records args, writes each output file, and can fail a chosen command. */
function fakeMedia(options: FakeMediaOptions = {}): { media: MediaRunner; calls: string[][] } {
  const calls: string[][] = [];
  const width = options.probe?.width ?? 1280;
  const height = options.probe?.height ?? 720;
  const fps = options.probe?.fps ?? 30;
  const durationMs = options.probe?.durationMs ?? 40_000;
  const media = {
    probe: async () => ({ ok: true as const, info: { durationMs, width, height, fps, hasAudio: true, hasVideo: true } }),
    run: async (_binary: string, args: string[]) => {
      calls.push(args);
      if (options.fail?.(args)) return { ok: true as const, code: 1, stdout: "", stderr: "" };
      const out = args[args.length - 1];
      if (typeof out === "string" && out.endsWith(".mp4")) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, "fake");
      }
      if (args.join(" ").includes("print_format=json")) {
        return { ok: true as const, code: 0, stdout: "", stderr: '{ "input_i":"-14.0","input_tp":"-1.0","input_lra":"11.0","input_thresh":"-24.0","target_offset":"0.0" }' };
      }
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
  return { media, calls };
}

function writeProbe(dir: string, key: string, probe: { width: number; height: number; fps: number }): void {
  const sourceDir = path.join(dir, "sources", key);
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, "probe.json"), JSON.stringify({ durationMs: 60_000, width: probe.width, height: probe.height, fps: probe.fps, hasAudio: true, hasVideo: true }));
  fs.writeFileSync(path.join(sourceDir, "transcript.json"), JSON.stringify({ segments: [] }));
  fs.writeFileSync(path.join(sourceDir, "scan.json"), JSON.stringify({ peaks: [], silence: [], scenes: [] }));
}

async function writeRun(
  root: string,
  sources: RunSource[],
  picks: { startSec: number; endSec: number; sourceKey?: string }[],
): Promise<{ store: HighlightsJobStore; manifest: JobManifest; dir: string }> {
  const store = new HighlightsJobStore({ root, now: () => BASE });
  const created = await store.createRun(sources[0].source);
  const manifest: JobManifest = { ...created, sources, noTranscript: true, report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: BASE } };
  await store.write(manifest);
  const dir = store.dirOf(manifest.runId);
  fs.writeFileSync(path.join(dir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks, updatedAt: BASE }));
  return { store, manifest, dir };
}

function argsForOutput(calls: string[][], fragment: string): string[] | undefined {
  return calls.find((args) => {
    const out = args[args.length - 1];
    return typeof out === "string" && out.includes(fragment);
  });
}

describe("§7.2 normalized intermediate recipe", () => {
  const spec: RenderSpec = {
    canvas: { width: 1920, height: 1080 },
    fps: 60,
    sources: { s1: { width: 1280, height: 720, fps: 30 } },
  };

  it("fits and pads a 720p segment to a 1080p canvas, with setsar, fps, yuv420p, and stereo AAC", () => {
    const args = normalizedIntermediateArgs("/src.mp4", 10, 40, "/out/preview.mp4", spec);
    const vf = args[args.indexOf("-vf") + 1] ?? "";
    expect(vf).toContain("scale=1920:1080:force_original_aspect_ratio=decrease");
    expect(vf).toContain("pad=1920:1080:(ow-iw)/2:(oh-ih)/2");
    expect(vf).toContain("setsar=1");
    expect(vf).toContain("fps=60");
    expect(vf).toContain("format=yuv420p");
    expect(args[args.indexOf("-ss") + 1]).toBe("10.000");
    expect(args[args.indexOf("-t") + 1]).toBe("30.000");
    expect(args).toContain("libx264");
    expect(args[args.indexOf("-preset") + 1]).toBe("veryfast");
    expect(args[args.indexOf("-crf") + 1]).toBe("20");
    expect(args).toContain("aac");
    expect(args[args.indexOf("-b:a") + 1]).toBe("128k");
    expect(args[args.indexOf("-ar") + 1]).toBe("48000");
    expect(args[args.indexOf("-ac") + 1]).toBe("2");
    expect(args[args.indexOf("-map") + 1]).toBe("0:v:0");
  });

  it("synthesizes full-length stereo silence when the segment has no audio", () => {
    const args = normalizedIntermediateArgs("/src.mp4", 10, 40, "/out/preview.mp4", spec, { hasAudio: false });
    const lavfi = args.indexOf("lavfi");
    expect(lavfi).toBeGreaterThan(-1);
    expect(args[lavfi + 1]).toBe("-t");
    expect(args[lavfi + 2]).toBe("30.000");
    expect(args[lavfi + 3]).toBe("-i");
    expect(args[lavfi + 4]).toContain("anullsrc");
    expect(args[lavfi + 4]).toContain("sample_rate=48000");
    const maps = args.reduce<string[]>((all, arg, index) => (arg === "-map" ? [...all, args[index + 1] ?? ""] : all), []);
    expect(maps).toEqual(["0:v:0", "1:a:0"]);
  });

  it("downscales a source above the canvas cap to 1920×1080 and caps fps at 60", () => {
    const computed = computeRenderSpec({ s1: { width: 3840, height: 2160, fps: 120 } });
    expect(computed.canvas).toEqual({ width: 1920, height: 1080 });
    expect(computed.fps).toBe(60);
  });
});

describe("§7.2 render-spec computation", () => {
  it("takes the largest source, caps it, and uses the highest fps", () => {
    const spec = computeRenderSpec({
      s1: { width: 1920, height: 1080, fps: 30 },
      s2: { width: 1280, height: 720, fps: 60 },
      s3: { width: 2560, height: 1440, fps: 24 },
    });
    expect(spec.canvas).toEqual({ width: 1920, height: 1080 });
    expect(spec.fps).toBe(60);
  });

  it("never downscales to a worse source and rounds odd dimensions down to even", () => {
    const spec = computeRenderSpec({
      s1: { width: 800, height: 600, fps: 25 },
      s2: { width: 1367, height: 769, fps: 29.97 },
    });
    expect(spec.canvas).toEqual({ width: 1366, height: 768 });
    expect(spec.fps).toBeCloseTo(29.97, 5);
  });

  it("is sticky: a second resolve with changed inputs returns the persisted spec", async () => {
    const root = tempDir();
    const a = fileSource("a.mp4");
    const b = fileSource("b.mp4");
    const { manifest, dir } = await writeRun(root, [{ key: "s1", source: a }, { key: "s2", source: b }], [{ startSec: 10, endSec: 30 }]);
    writeProbe(dir, "s1", { width: 1280, height: 720, fps: 30 });
    writeProbe(dir, "s2", { width: 1920, height: 1080, fps: 60 });

    const first = await ensureRenderSpec(manifest, dir);
    expect(first.canvas).toEqual({ width: 1920, height: 1080 });
    expect(first.fps).toBe(60);
    expect(fs.existsSync(path.join(dir, RENDER_SPEC_FILE))).toBe(true);

    // Change the per-source inputs; the persisted spec must still win.
    writeProbe(dir, "s1", { width: 640, height: 360, fps: 24 });
    writeProbe(dir, "s2", { width: 640, height: 360, fps: 24 });
    const second = await ensureRenderSpec(manifest, dir);
    expect(second).toEqual(first);
    expect(readRenderSpec(dir)).toEqual(first);
  });
});

describe("§7.2 both multi-source concat sites use the normalized recipe", () => {
  it("normalizes the slice cuts inside a vod pick for previews and the reel", async () => {
    const root = tempDir();
    // One pick long enough to span two tiles, so cutClipRanges takes its
    // multi-slice path at BOTH concat sites.
    const { store, manifest, dir } = await writeRun(
      root,
      [{ key: "s1", source: vodSource("vod-1", "First") }, { key: "s2", source: vodSource("vod-2", "Second") }],
      [{ startSec: 10, endSec: 110 }, { startSec: 10, endSec: 110, sourceKey: "s2" }],
    );
    const { media, calls } = fakeMedia({ probe: { width: 1280, height: 720, fps: 30, durationMs: 60_000 } });
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => BASE, clips: fakeClips(), fetchImpl: fakeFetch(), delayMs: async () => undefined });

    const reviewed = await runner.startReview(manifest.runId);
    expect(reviewed.steps.review.status).toBe("done");
    // The spec is resolved before the first preview.
    expect(fs.existsSync(path.join(dir, RENDER_SPEC_FILE))).toBe(true);

    const rendered = await runner.renderFinal(manifest.runId);
    expect(rendered.steps.render.status).toBe("done");

    const previewPart = argsForOutput(calls, "preview-s1-0-part-0");
    const reelPart = argsForOutput(calls, "pick-0-part-0");
    expect(previewPart).toBeDefined();
    expect(reelPart).toBeDefined();
    for (const args of [previewPart as string[], reelPart as string[]]) {
      const vf = args[args.indexOf("-vf") + 1] ?? "";
      expect(vf).toContain("scale=1280:720:force_original_aspect_ratio=decrease");
      expect(vf).toContain("pad=1280:720");
      expect(vf).toContain("setsar=1");
      expect(vf).toContain("fps=30");
      expect(vf).toContain("format=yuv420p");
      expect(vf).not.toContain("trunc(iw/2)*2");
    }
  });
});

describe("§7.3 failure atomicity on the multi-source path", () => {
  async function twoFileRun(root: string, picks: { startSec: number; endSec: number; sourceKey?: string }[]) {
    const a = fileSource("a.mp4");
    const b = fileSource("b.mp4");
    const run = await writeRun(root, [{ key: "s1", source: a }, { key: "s2", source: b }], picks);
    writeProbe(run.dir, "s1", { width: 1280, height: 720, fps: 30 });
    writeProbe(run.dir, "s2", { width: 1280, height: 720, fps: 30 });
    return run;
  }

  it("a failed concat leaves a pre-existing reel byte-identical and no partial at the artifact path", async () => {
    const root = tempDir();
    const { store, manifest, dir } = await twoFileRun(root, [{ startSec: 10, endSec: 30 }]);
    fs.writeFileSync(path.join(dir, "reel.mp4"), "OLD-REEL");
    const { media } = fakeMedia({ fail: (args) => args.includes("concat") });
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => BASE });

    const final = await runner.renderFinal(manifest.runId);
    expect(final.steps.render.status).toBe("failed");
    expect(fs.readFileSync(path.join(dir, "reel.mp4"), "utf8")).toBe("OLD-REEL");
    // No temporary reel left behind under the artifact's name pattern.
    expect(fs.readdirSync(dir).some((name) => name.includes("reel.mp4.tmp"))).toBe(false);
  });

  it("a failed intermediate cut leaves the previous preview in place", async () => {
    const root = tempDir();
    const { store, manifest, dir } = await twoFileRun(root, [{ startSec: 10, endSec: 30 }]);
    const previews = path.join(dir, "previews");
    fs.mkdirSync(previews, { recursive: true });
    const previewName = previewNameForPick(undefined, 10, 30);
    fs.writeFileSync(path.join(previews, previewName), "OLD-PREVIEW");
    const { media } = fakeMedia({ fail: (args) => args.some((arg) => arg.includes(`${previewName}.tmp`)) });
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => BASE });

    const reviewed = await runner.startReview(manifest.runId);
    expect(reviewed.steps.review.status).toBe("failed");
    expect(fs.readFileSync(path.join(previews, previewName), "utf8")).toBe("OLD-PREVIEW");
  });

  it("a failing segment's step detail names its pick and source", async () => {
    const root = tempDir();
    const { store, manifest } = await twoFileRun(root, [
      { startSec: 10, endSec: 30 },
      { startSec: 40, endSec: 60, sourceKey: "s2" },
    ]);
    const { media } = fakeMedia({ fail: (args) => args.some((arg) => arg.includes("intermediate-1.mp4.tmp")) });
    const runner = new HighlightsRunner({ store, media, whisper: fakeWhisper(), settings: () => defaultHighlights(), now: () => BASE });

    const final = await runner.renderFinal(manifest.runId);
    expect(final.steps.render.status).toBe("failed");
    expect(final.steps.render.detail).toContain("b.mp4");
    expect(final.steps.render.detail).toContain("0:40–1:00");
  });
});
