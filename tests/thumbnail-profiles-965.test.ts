import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { asSettingsPatch } from "../src/main/ipc-args";
import { SettingsStore, type SettingsUpdate } from "../src/main/settings";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import type { ThumbnailOverlayRenderer } from "../src/main/highlights/thumbnail-overlay";
import { defaultHighlights, type JobManifest } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import {
  thumbnailStylePresets,
  type ThumbnailFormat,
  type ThumbnailStyleProfile,
} from "../src/shared/thumbnail-style";
import { flushDurableWrites } from "../src/shared/durable-write";
import { transparentPng } from "./helpers/png";
import { tempDir as makeTemp, writeJson } from "./helpers/tmp";

const dirs: string[] = [];

afterEach(async () => {
  await flushDurableWrites();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(prefix = "cleric-thumb-profiles-965-"): string {
  const dir = makeTemp(prefix);
  dirs.push(dir);
  return dir;
}

function profile(index: number): ThumbnailStyleProfile {
  const found = thumbnailStylePresets()[index]?.profile;
  if (!found) throw new Error(`expected preset ${index}`);
  return found;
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

/** A finished single-source run with four picks so the VOD pair resolves too. */
function makeSingleRun(): { configDir: string; runId: string } {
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
  fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks, updatedAt: 2_000 }));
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

/** A finished two-source compilation, one file source per stream. */
function makeMultiRun(): { configDir: string; runId: string } {
  const configDir = tempDir();
  const runId = "run-1";
  const runDir = path.join(configDir, "highlights", "runs", runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources: [
      { key: "s1", source: { kind: "file", path: "/recordings/a.mp4", startMs: 0 } },
      { key: "s2", source: { kind: "file", path: "/recordings/b.mp4", startMs: 0 } },
    ],
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "shortlist",
    steps: { ...emptySteps(), source: { status: "done" }, transcribe: { status: "done" }, scan: { status: "done" }, shortlist: { status: "done" } },
    heartbeat: 2_000,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({
    version: 1,
    picks: [
      { startSec: 10, endSec: 30, sourceKey: "s1" },
      { startSec: 100, endSec: 120, sourceKey: "s2" },
    ],
    updatedAt: 2_000,
  }));
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({
    candidates: [
      { startSec: 12, endSec: 16, score: 0.1, reasons: { loudness: 0.1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"], sourceKey: "s1" },
      { startSec: 102, endSec: 106, score: 0.9, reasons: { loudness: 0.9, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"], sourceKey: "s2" },
    ],
  }));
  return { configDir, runId };
}

function serviceFor(
  configDir: string,
  media: RecordedMedia,
  renderer: ThumbnailOverlayRenderer,
  options: { reel?: ThumbnailStyleProfile | null; vod?: ThumbnailStyleProfile | null } = {},
): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => defaultHighlights(),
    media,
    whisper: fakeWhisper(),
    reelThumbnailStyle: () => options.reel ?? null,
    vodThumbnailStyle: () => options.vod ?? null,
    thumbnailRenderer: renderer,
  });
}

function recordingRenderer(): { renderer: ThumbnailOverlayRenderer; calls: { profile: ThumbnailStyleProfile; format: ThumbnailFormat }[] } {
  const calls: { profile: ThumbnailStyleProfile; format: ThumbnailFormat }[] = [];
  return {
    calls,
    renderer: {
      render: async (rendered, format) => {
        calls.push({ profile: rendered, format });
        return transparentPng(1280, 720);
      },
    },
  };
}

function thumbnailRuns(media: RecordedMedia): string[][] {
  return media.runs.filter((args) => args.includes("-filter_complex") && args.some((arg) => arg.endsWith(".jpg")));
}

function filterOf(args: string[]): string {
  return args[args.indexOf("-filter_complex") + 1] ?? "";
}

describe("Reel and VOD thumbnail profiles are independent (#965)", () => {
  it("copies the legacy single profile into both per-type profiles once, then removes the old key", async () => {
    const dir = tempDir();
    const legacy = profile(1);
    writeJson(dir, "settings.json", { appearance: "light", thumbnailStyle: legacy });

    const loaded = new SettingsStore(dir).load();
    expect(loaded.reelThumbnailStyle).toEqual(legacy);
    expect(loaded.vodThumbnailStyle).toEqual(legacy);
    await flushDurableWrites();

    const raw = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(raw.thumbnailStyle).toBeUndefined();
    expect(raw.reelThumbnailStyle).toEqual(legacy);
    expect(raw.vodThumbnailStyle).toEqual(legacy);
  });

  it("keeps the other per-type profile untouched when one profile is saved and settings reload", async () => {
    const dir = tempDir();
    const legacy = profile(1);
    const replacement = profile(2);
    writeJson(dir, "settings.json", { thumbnailStyle: legacy });
    new SettingsStore(dir).load();
    await flushDurableWrites();

    const store = new SettingsStore(dir);
    await store.update(asSettingsPatch({ reelThumbnailStyle: replacement }), { commit: true });
    await flushDurableWrites();

    const reloaded = new SettingsStore(dir).load();
    expect(reloaded.reelThumbnailStyle).toEqual(replacement);
    expect(reloaded.vodThumbnailStyle).toEqual(legacy);
  });

  it("keeps only the Reel profile through an unrelated settings save and reload", async () => {
    const dir = tempDir();
    const store = new SettingsStore(dir);
    const reel = profile(0);

    await store.update(asSettingsPatch({ reelThumbnailStyle: reel }), { commit: true });
    await store.update(asSettingsPatch({ appearance: "light" }), { commit: true });
    await flushDurableWrites();

    const reloaded = new SettingsStore(dir).load();
    expect(reloaded.reelThumbnailStyle).toEqual(reel);
    expect(reloaded.vodThumbnailStyle).toBeNull();
    expect(reloaded.appearance).toBe("light");
  });

  it("accepts both per-type keys through the patch sanitizer and never revives the retired key", async () => {
    const reel = profile(0);
    const vod = profile(2);
    const patch = asSettingsPatch({ reelThumbnailStyle: reel, vodThumbnailStyle: vod });
    expect(patch.reelThumbnailStyle).toEqual(reel);
    expect(patch.vodThumbnailStyle).toEqual(vod);
    // The old key is not part of the settings surface any more, even when a
    // stale caller still sends it.
    expect(asSettingsPatch({ thumbnailStyle: reel })).toEqual({});

    const dir = tempDir();
    const store = new SettingsStore(dir);
    await store.update(asSettingsPatch({ reelThumbnailStyle: reel, vodThumbnailStyle: vod }), { commit: true });
    // A raw legacy patch that bypassed the sanitizer is ignored by the store,
    // so it cannot overwrite or couple either per-type profile.
    await store.update({ thumbnailStyle: profile(1) } as SettingsUpdate, { commit: true });
    await flushDurableWrites();

    const reloaded = new SettingsStore(dir).load();
    expect(reloaded.reelThumbnailStyle).toEqual(reel);
    expect(reloaded.vodThumbnailStyle).toEqual(vod);
  });

  it("uses the Reel profile for reel renders and the VOD profile for VOD renders", async () => {
    const { configDir, runId } = makeSingleRun();
    const media = fakeMedia();
    const { renderer, calls } = recordingRenderer();
    const reel = profile(0);
    const vod = profile(2);
    const service = serviceFor(configDir, media, renderer, { reel, vod });

    await service.generateThumbnails(runId, { reelTitleLine: "Reel line", vodTitleLine: "VOD line" });

    expect(calls.map((call) => call.format)).toEqual(["reel", "reel", "vod", "vod"]);
    expect(calls.filter((call) => call.format === "reel").every((call) => call.profile === reel)).toBe(true);
    expect(calls.filter((call) => call.format === "vod").every((call) => call.profile === vod)).toBe(true);
    expect(calls.some((call) => call.profile === vod && call.format === "reel")).toBe(false);
    expect(calls.some((call) => call.profile === reel && call.format === "vod")).toBe(false);
  });

  it("keeps the legacy recipe for VODs when only the Reel profile is saved", async () => {
    const { configDir, runId } = makeSingleRun();
    const media = fakeMedia();
    const { renderer, calls } = recordingRenderer();
    const reel = profile(0);
    const service = serviceFor(configDir, media, renderer, { reel, vod: null });

    await service.generateThumbnails(runId, { reelTitleLine: "Reel line", vodTitleLine: "VOD line" });

    // Only the reel pair went through the styled renderer.
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.format === "reel")).toBe(true);
    expect(calls.every((call) => call.profile === reel)).toBe(true);

    const runs = thumbnailRuns(media);
    expect(runs).toHaveLength(4);
    for (const [index, args] of runs.entries()) {
      const filter = filterOf(args);
      if (index < 2) {
        expect(filter).toContain("overlay=0:0");
        expect(filter).not.toContain("drawtext");
      } else {
        expect(filter).toContain("drawtext");
        expect(filter).toContain("thumbnail-font.ttf");
        expect(filter).not.toContain("overlay=0:0");
      }
    }
  });

  it("fails loudly only for the styled type when the renderer is unavailable", async () => {
    const { configDir, runId } = makeSingleRun();
    const media = fakeMedia();
    const vod = profile(2);
    const service = new HighlightsService({
      configDir,
      settings: () => defaultHighlights(),
      media,
      whisper: fakeWhisper(),
      reelThumbnailStyle: () => null,
      vodThumbnailStyle: () => vod,
    });

    await expect(service.generateThumbnails(runId, { reelTitleLine: "Reel line", vodTitleLine: "VOD line" }))
      .rejects.toThrow("The thumbnail renderer is not available.");

    // The unstyled reel pair still rendered through the legacy recipe before
    // the styled VOD type refused.
    const runs = thumbnailRuns(media);
    expect(runs).toHaveLength(2);
    expect(runs.every((args) => filterOf(args).includes("drawtext"))).toBe(true);
  });

  it("honors each type's profile in the multi-source path too", async () => {
    const { configDir, runId } = makeMultiRun();
    const media = fakeMedia();
    const { renderer, calls } = recordingRenderer();
    const reel = profile(0);
    const vod = profile(2);
    const service = serviceFor(configDir, media, renderer, { reel, vod });

    await service.generateThumbnails(runId, { reelTitleLine: "Reel line", vodTitleLine: "VOD line" });

    expect(calls.map((call) => call.format)).toEqual(["reel", "reel", "vod", "vod", "vod", "vod"]);
    expect(calls.filter((call) => call.format === "reel").every((call) => call.profile === reel)).toBe(true);
    expect(calls.filter((call) => call.format === "vod").every((call) => call.profile === vod)).toBe(true);
  });
});
