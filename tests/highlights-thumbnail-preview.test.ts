import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import type { ThumbnailOverlayRenderer } from "../src/main/highlights/thumbnail-overlay";
import { defaultHighlights, type JobManifest } from "../src/shared/highlights";
import { sanitizeThumbnailStyleProfile, thumbnailStylePresets, type ThumbnailFormat, type ThumbnailStyleProfile } from "../src/shared/thumbnail-style";
import { transparentPng } from "./helpers/png";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-thumb-preview-"));
  dirs.push(dir);
  return dir;
}

function fakeMedia(): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs: 60_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
  } as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return { transcribe: async () => ({ ok: true as const, segments: [] }) } as unknown as WhisperHelper;
}

/** A finished run with one cached candidate frame, the way the candidates view leaves it. */
function makeRun(): { configDir: string; runId: string; frameFile: string; framePath: string } {
  const configDir = tempDir();
  const runId = "run-1";
  const runDir = path.join(configDir, "highlights", "runs", runId);
  fs.mkdirSync(path.join(runDir, "frames"), { recursive: true });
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
  const frameFile = "frame-10000.png";
  const framePath = path.join(runDir, "frames", frameFile);
  fs.writeFileSync(framePath, transparentPng(320, 180));
  return { configDir, runId, frameFile, framePath };
}

interface PreviewCall {
  profile: unknown;
  format: ThumbnailFormat;
  line1: string;
  line2: string;
  backgroundFile: string;
}

function previewRenderer(): { renderer: ThumbnailOverlayRenderer; calls: PreviewCall[] } {
  const calls: PreviewCall[] = [];
  return {
    calls,
    renderer: {
      render: async () => transparentPng(1280, 720),
      renderPreview: async (profile, format, line1, line2, backgroundFile) => {
        calls.push({ profile, format, line1, line2, backgroundFile });
        return transparentPng(1280, 720);
      },
    },
  };
}

function serviceFor(configDir: string, renderer: ThumbnailOverlayRenderer): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => defaultHighlights(),
    media: fakeMedia(),
    whisper: fakeWhisper(),
    reelThumbnailStyle: () => null,
    vodThumbnailStyle: () => null,
    thumbnailRenderer: renderer,  });
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("thumbnail preview IPC (#913 PR 2)", () => {
  it("renders the draft over the run's own cached frame and returns PNG bytes", async () => {
    const { configDir, runId, frameFile, framePath } = makeRun();
    const { renderer, calls } = previewRenderer();
    const service = serviceFor(configDir, renderer);
    const preset = thumbnailStylePresets()[1]?.profile;
    if (!preset) throw new Error("expected a preset");

    const result = await service.previewThumbnail(runId, {
      profile: preset,
      format: "vod",
      lines: { title: "A real title", subtitle: "A real subtitle" },
      frameFile,
    });

    expect(result.mime).toBe("image/png");
    expect(Buffer.from(result.bytes).subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.format).toBe("vod");
    expect(calls[0]?.line1).toBe("A real title");
    expect(calls[0]?.line2).toBe("A real subtitle");
    expect(calls[0]?.backgroundFile).toBe(framePath);
    // The draft crossed IPC unsanitized; main rebuilt it before rendering.
    expect(calls[0]?.profile).toEqual(sanitizeThumbnailStyleProfile(preset));
  });

  it("carries the placement anchor and offsets through preview sanitization (#929)", async () => {
    const { configDir, runId, frameFile } = makeRun();
    const { renderer, calls } = previewRenderer();
    const service = serviceFor(configDir, renderer);
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");

    await service.previewThumbnail(runId, {
      profile: {
        ...preset,
        logo: { ...preset.logo, anchor: "panel-top-center", offsetX: 24, offsetY: -12 },
        reel: {
          ...preset.reel,
          lines: {
            ...preset.reel.lines,
            title: { ...preset.reel.lines.title, offsetX: 8, offsetY: -3 },
          },
        },
      },
      format: "reel",
      lines: { title: "A", subtitle: "B" },
      frameFile,
    });

    const rendered = calls[0]?.profile as ThumbnailStyleProfile;
    expect(rendered.logo.anchor).toBe("panel-top-center");
    expect(rendered.logo.offsetX).toBe(24);
    expect(rendered.logo.offsetY).toBe(-12);
    expect(rendered.reel.lines.title.offsetX).toBe(8);
    expect(rendered.reel.lines.title.offsetY).toBe(-3);
  });

  it("refuses a frame path outside the run's frames folder, even when the file exists", async () => {
    const { configDir, runId, frameFile } = makeRun();
    const { renderer, calls } = previewRenderer();
    const service = serviceFor(configDir, renderer);
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");
    const outside = path.join(configDir, "outside.png");
    fs.writeFileSync(outside, transparentPng(10, 10));

    for (const frame of [outside, "../outside.png", path.join("frames", frameFile), "thumbnails/option-a.jpg"]) {
      await expect(service.previewThumbnail(runId, {
        profile: preset,
        format: "reel",
        lines: { title: "A", subtitle: "B" },
        frameFile: frame,
      })).rejects.toThrow("That preview frame could not be found.");
    }
    expect(calls).toHaveLength(0);
  });

  it("sanitizes an invalid draft profile before rendering", async () => {
    const { configDir, runId, frameFile } = makeRun();
    const { renderer, calls } = previewRenderer();
    const service = serviceFor(configDir, renderer);

    await service.previewThumbnail(runId, {
      profile: {
        font: { kind: "bundled", id: "not-a-font" },
        text: { fill: "not-a-colour", accent: "also-bad", outline: "#ABCDEF", outlineWidth: 999, shadow: "yes" },
      },
      format: "reel",
      lines: { title: "A", subtitle: "B" },
      frameFile,
    });

    const rendered = calls[0]?.profile as ReturnType<typeof sanitizeThumbnailStyleProfile>;
    expect(rendered.version).toBe(1);
    expect(rendered.font).toEqual({ kind: "bundled", id: "montserrat" });
    expect(rendered.text.fill).toBe("#ffffff");
    expect(rendered.text.outline).toBe("#abcdef");
    expect(rendered.text.outlineWidth).toBe(20);
    expect(rendered.text.shadow).toBe(true);
    expect(rendered.text.accent).toBeNull();
    expect(rendered.reel.lines.title.size).toBe(56);
  });

  it("refuses an unknown format and an unavailable renderer", async () => {
    const { configDir, runId, frameFile } = makeRun();
    const { renderer } = previewRenderer();
    const service = serviceFor(configDir, renderer);
    const preset = thumbnailStylePresets()[0]?.profile;
    if (!preset) throw new Error("expected a preset");

    await expect(service.previewThumbnail(runId, {
      profile: preset,
      format: "square",
      lines: { title: "A", subtitle: "B" },
      frameFile,
    })).rejects.toThrow("Choose a thumbnail format to preview.");

    const noPreview = serviceFor(configDir, { render: async () => transparentPng(1280, 720) });
    await expect(noPreview.previewThumbnail(runId, {
      profile: preset,
      format: "reel",
      lines: { title: "A", subtitle: "B" },
      frameFile,
    })).rejects.toThrow("The thumbnail renderer is not available.");
  });
});
