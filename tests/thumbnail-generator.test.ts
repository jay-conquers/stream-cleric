import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ffmpegToolsRoot, MediaRunner } from "../src/main/highlights/media";
import { renderThumbnail } from "../src/main/highlights/render";
import { thumbnailFontPath } from "../src/main/highlights/thumbnail-font";
import { renderStyledThumbnail } from "../src/main/highlights/thumbnail-overlay";
import { thumbnailArgs } from "../src/shared/highlights-render";
import { thumbnailStylePresets } from "../src/shared/thumbnail-style";
import { findBrowser } from "./helpers/browser";
import { createCanvasOverlayRenderer, type CanvasOverlayRenderer } from "./helpers/thumbnail-canvas";
import { recreationProfile } from "./helpers/thumbnail-profiles";

/**
 * The real generator test (#913). It uses ffmpeg's own testsrc/color sources
 * for the frame and logo — real pixels, not artwork — and the real canvas page
 * in an installed Chrome for the overlay.
 *
 * A missing browser or missing ffmpeg skips, the same way the overlay browser
 * tests skip. The args pins and spec geometry tests are the non-skipping gate.
 */

function walkFiles(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function findBinary(name: string): string | null {
  const installed = walkFiles(ffmpegToolsRoot()).find((file) => path.basename(file) === name);
  if (installed) return installed;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

interface TestTools {
  media: MediaRunner;
  cleanup: () => void;
}

function toolsForTest(): TestTools | null {
  const ffmpeg = findBinary("ffmpeg");
  const ffprobe = findBinary("ffprobe");
  if (!ffmpeg || !ffprobe) return null;
  if (path.dirname(ffmpeg) === path.dirname(ffprobe)) {
    return { media: new MediaRunner({ root: path.dirname(ffmpeg) }), cleanup: () => undefined };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ffmpeg-test-"));
  fs.symlinkSync(ffmpeg, path.join(dir, "ffmpeg"));
  fs.symlinkSync(ffprobe, path.join(dir, "ffprobe"));
  return { media: new MediaRunner({ root: dir }), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const browser = findBrowser();
const tools = toolsForTest();
const available = !("reason" in browser) && tools !== null;
const itWhenReady = available ? it : it.skip;

let canvas: CanvasOverlayRenderer | null = null;

beforeAll(async () => {
  if (available) canvas = await createCanvasOverlayRenderer();
}, 60_000);

afterAll(async () => {
  await canvas?.close();
}, 30_000);

describe("profile-driven thumbnail generator (#913)", () => {
  itWhenReady("renders each preset and the recreation profile on a real frame as 1280×720 JPEGs", async () => {
    if (!canvas || !tools) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-thumb-gen-"));
    try {
      const frame = path.join(dir, "frame.png");
      const framed = await tools.media.run("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=1",
        "-frames:v", "1", frame,
      ]);
      expect(framed.ok && framed.code === 0).toBe(true);

      const logo = path.join(dir, "logo.png");
      const logoResult = await tools.media.run("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=c=0xff3366:s=128x128",
        "-frames:v", "1", logo,
      ]);
      expect(logoResult.ok && logoResult.code === 0).toBe(true);

      const recreation = recreationProfile(logo);
      const cases = [
        ...thumbnailStylePresets().map((preset) => ({ name: preset.id, profile: preset.profile, format: "reel" as const })),
        { name: "recreation-reel", profile: recreation, format: "reel" as const },
        { name: "recreation-vod", profile: recreation, format: "vod" as const },
      ];

      const outputs = new Map<string, string>();
      for (const item of cases) {
        const out = path.join(dir, `${item.name}.jpg`);
        const result = await renderStyledThumbnail(
          tools.media, frame, 0, out, canvas.renderer,
          item.profile, item.format, "Big play", "Full VOD",
        );
        expect(result.ok, item.name).toBe(true);
        expect(fs.statSync(out).size).toBeGreaterThan(1_000);
        expect(fs.readFileSync(out).subarray(0, 2).toString("hex")).toBe("ffd8");
        const probe = await tools.media.probe(out);
        expect(probe.ok, item.name).toBe(true);
        if (probe.ok) {
          expect(probe.info.width, item.name).toBe(1280);
          expect(probe.info.height, item.name).toBe(720);
          expect(probe.info.hasVideo, item.name).toBe(true);
        }
        outputs.set(item.name, out);
      }

      // The VOD panel changes real pixels; the reel and VOD outputs differ.
      const reel = outputs.get("recreation-reel");
      const vod = outputs.get("recreation-vod");
      if (!reel || !vod) throw new Error("expected both recreation outputs");
      expect(fs.readFileSync(reel).equals(fs.readFileSync(vod))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);

  itWhenReady("generates a top-band VOD thumbnail over a real frame (#930)", async () => {
    if (!canvas || !tools) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-thumb-top-"));
    try {
      const frame = path.join(dir, "frame.png");
      const framed = await tools.media.run("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=1",
        "-frames:v", "1", frame,
      ]);
      expect(framed.ok && framed.code === 0).toBe(true);

      const logo = path.join(dir, "logo.png");
      const logoResult = await tools.media.run("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=c=0xff3366:s=128x128",
        "-frames:v", "1", logo,
      ]);
      expect(logoResult.ok && logoResult.code === 0).toBe(true);

      const top = recreationProfile(logo);
      top.vod.panel.side = "top";
      top.vod.lines.title.position = "panel";
      top.vod.lines.subtitle.position = "panel";
      top.logo.anchor = "panel-top-center";
      const out = path.join(dir, "top-vod.jpg");
      const result = await renderStyledThumbnail(
        tools.media, frame, 0, out, canvas.renderer, top, "vod", "Big play", "Full VOD",
      );
      expect(result.ok).toBe(true);
      expect(fs.statSync(out).size).toBeGreaterThan(1_000);
      expect(fs.readFileSync(out).subarray(0, 2).toString("hex")).toBe("ffd8");
      const probe = await tools.media.probe(out);
      expect(probe.ok).toBe(true);
      if (probe.ok) {
        expect(probe.info.width).toBe(1280);
        expect(probe.info.height).toBe(720);
        expect(probe.info.hasVideo).toBe(true);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);

  itWhenReady("keeps a no-profile render on the exact legacy recipe", async () => {
    if (!tools) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-thumb-legacy-"));
    try {
      const frame = path.join(dir, "frame.png");
      const framed = await tools.media.run("ffmpeg", [
        "-y", "-hide_banner", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=1",
        "-frames:v", "1", frame,
      ]);
      expect(framed.ok && framed.code === 0).toBe(true);

      const recipe = { line1: "Big play", line2: "Full VOD", fontPath: thumbnailFontPath(), logoPath: null };
      const viaServicePath = path.join(dir, "via-render.jpg");
      const direct = path.join(dir, "direct.jpg");

      // The hard proof: the no-profile path runs `thumbnailArgs` verbatim.
      const recorded: string[][] = [];
      const recording = {
        probe: tools.media.probe.bind(tools.media),
        run: async (binary: "ffmpeg" | "ffprobe", args: string[], options?: { onStderr?: (line: string) => void; signal?: AbortSignal }) => {
          recorded.push(args);
          return tools.media.run(binary, args, options);
        },
      } as MediaRunner;
      const rendered = await renderThumbnail(recording, frame, 0, viaServicePath, recipe);
      expect(rendered.ok).toBe(true);
      expect(recorded).toEqual([thumbnailArgs(frame, 0, viaServicePath, recipe)]);

      const ran = await tools.media.run("ffmpeg", thumbnailArgs(frame, 0, direct, recipe));
      expect(ran.ok && ran.code === 0).toBe(true);

      // Byte-identity is not available for the legacy recipe: ffmpeg's
      // `gradients` filter dithers with a fresh random seed per run, so the
      // lower band legitimately differs. Compare the deterministic top band
      // (above y=320, where the gradient is overlaid) of decoded RGB pixels.
      const rgbA = path.join(dir, "via-render.rgb");
      const rgbB = path.join(dir, "direct.rgb");
      const decodeA = await tools.media.run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", viaServicePath, "-f", "rawvideo", "-pix_fmt", "rgb24", rgbA]);
      const decodeB = await tools.media.run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", direct, "-f", "rawvideo", "-pix_fmt", "rgb24", rgbB]);
      expect(decodeA.ok && decodeA.code === 0).toBe(true);
      expect(decodeB.ok && decodeB.code === 0).toBe(true);
      const pixelsA = fs.readFileSync(rgbA);
      const pixelsB = fs.readFileSync(rgbB);
      expect(pixelsA.length).toBe(1280 * 720 * 3);
      const topBand = 1280 * 3 * 320;
      expect(pixelsA.subarray(0, topBand).equals(pixelsB.subarray(0, topBand))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
