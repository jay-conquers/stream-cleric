import { describe, expect, it } from "vitest";
import {
  concatArgs,
  concatList,
  escapeDrawtext,
  intermediateArgs,
  loudnormApplyArgs,
  loudnormMeasureArgs,
  parseLoudnormJson,
  styledThumbnailArgs,
  thumbnailArgs,
  thumbnailOptionMidpoints,
  thumbnailOptionMidpointsQuad,
} from "../src/shared/highlights-render";
import { loudnormTwoPass } from "../src/main/highlights/render";
import type { MediaRunner } from "../src/main/highlights/media";

describe("highlights render arg builders", () => {
  it("cuts a pick to the uniform intermediate spec at source resolution (H.264 + AAC, even dimensions, faststart)", () => {
    const args = intermediateArgs("/src.mp4", 10, 40, "/out/preview.mp4");
    expect(args).toContain("libx264");
    expect(args).toContain("aac");
    expect(args).toContain("+faststart");
    expect(args[args.indexOf("-ss") + 1]).toBe("10.000");
    expect(args[args.indexOf("-t") + 1]).toBe("30.000");
    const vf = args[args.indexOf("-vf") + 1];
    // The source resolution is preserved; only odd dimensions round down 1px.
    expect(vf).toContain("trunc(iw/2)*2");
    expect(vf).toContain("trunc(ih/2)*2");
    expect(vf).not.toContain("min(1920,iw)");
    expect(vf).not.toContain("min(1080,ih)");
    // No frame-rate conversion and no dimension cap anywhere in the recipe.
    expect(args).not.toContain("-r");
    expect(args.join(" ")).not.toMatch(/\bfps=|\bmin\(/);
  });

  it("builds a concat list in order with escaped paths", () => {
    expect(concatList(["/a/intermediate-0.mp4", "/a/intermediate-1.mp4"])).toBe(
      "file '/a/intermediate-0.mp4'\nfile '/a/intermediate-1.mp4'\n",
    );
    expect(concatList(["/a/it's.mp4"])).toBe("file '/a/it'\\''s.mp4'\n");
  });

  it("concats with the demuxer and copy codec", () => {
    const args = concatArgs("/list.txt", "/out/reel.mp4");
    expect(args).toEqual(["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", "/list.txt", "-c", "copy", "-movflags", "+faststart", "/out/reel.mp4"]);
  });

  it("measures loudnorm with print_format=json in pass 1", () => {
    const args = loudnormMeasureArgs("/reel.mp4");
    expect(args.join(" ")).toContain("print_format=json");
    expect(args.join(" ")).toContain("loudnorm=I=-14:TP=-1:LRA=11");
  });

  it("parses the measured values from loudnorm's JSON block", () => {
    const stderr = 'noise\n  {\n    "input_i" : "-14.50",\n    "input_tp" : "-1.20",\n    "input_lra" : "10.00",\n    "input_thresh" : "-24.50",\n    "output_i" : "-14.00",\n    "target_offset" : "0.10"\n  }\n';
    const measured = parseLoudnormJson(stderr);
    expect(measured).toEqual({ i: -14.5, tp: -1.2, lra: 10, thresh: -24.5, offset: 0.1 });
    expect(parseLoudnormJson("no json here")).toBeNull();
  });

  it("applies the measured values in pass 2", () => {
    const args = loudnormApplyArgs("/reel.mp4", { i: -14.5, tp: -1.2, lra: 10, thresh: -24.5, offset: 0.1 }, "/out/reel.mp4");
    const af = args[args.indexOf("-af") + 1];
    expect(af).toContain("measured_I=-14.5");
    expect(af).toContain("measured_TP=-1.2");
    expect(af).toContain("measured_LRA=10");
    expect(af).toContain("measured_thresh=-24.5");
    expect(af).toContain("offset=0.1");
    expect(af).toContain("linear=true");
    expect(args).toContain("aac");
  });

  it("builds a 1280×720 thumbnail with a gradient, two drawtext lines, and no logo by default", () => {
    const args = thumbnailArgs("/src.mp4", 20, "/out/option-a.jpg", { line1: "Big moment", line2: "Full VOD", fontPath: "/fonts/NotoSans.ttf", logoPath: null });
    const fc = args[args.indexOf("-filter_complex") + 1];
    expect(fc).toContain("scale=1280:720");
    expect(fc).toContain("gradients");
    expect(fc).toContain("drawtext");
    expect(fc).toContain("Big moment");
    expect(fc).toContain("Full VOD");
    expect(fc).toContain("/fonts/NotoSans.ttf");
  });

  it("overlays a logo top-right at a fixed relative size when supplied", () => {
    const args = thumbnailArgs("/src.mp4", 20, "/out/option-a.jpg", { line1: "A", line2: "B", fontPath: "/f.ttf", logoPath: "/logo.png" });
    expect(args).toContain("/logo.png");
    const fc = args[args.indexOf("-filter_complex") + 1];
    expect(fc).toContain("overlay=W-w-32:32");
    expect(fc).toContain("[1:v]scale=w=256:h=-2");
  });

  it("escapes drawtext metacharacters in user titles", () => {
    expect(escapeDrawtext("a:b,c'd")).toBe("a\\:b\\,c\\'d");
  });

  it("picks the first pick's midpoint and the highest-scored pick's midpoint", () => {
    const picks = [
      { startSec: 0, endSec: 20 },
      { startSec: 40, endSec: 60 },
    ];
    const candidates = [
      { startSec: 0, endSec: 20, score: 0.3 },
      { startSec: 40, endSec: 60, score: 0.9 },
    ];
    expect(thumbnailOptionMidpoints(picks, candidates)).toEqual({ a: 10, b: 50 });
  });

  it("adds c and d as the next distinct pick midpoints in score order (#912)", () => {
    const picks = [
      { startSec: 0, endSec: 20 },
      { startSec: 40, endSec: 60 },
      { startSec: 80, endSec: 100 },
      { startSec: 120, endSec: 140 },
    ];
    const candidates = [
      { startSec: 0, endSec: 20, score: 0.3 },
      { startSec: 40, endSec: 60, score: 0.9 },
      { startSec: 80, endSec: 100, score: 0.5 },
      { startSec: 120, endSec: 140, score: 0.1 },
    ];
    const quad = thumbnailOptionMidpointsQuad(picks, candidates);
    const pair = thumbnailOptionMidpoints(picks, candidates);
    // The reel pair is byte-identical to today's pair.
    expect({ a: quad.a, b: quad.b }).toEqual(pair);
    // Ranked: pick 2 (50), pick 3 (90), pick 1 (10, already a), pick 4 (130).
    expect(quad).toEqual({ a: 10, b: 50, c: 90, d: 130 });
    expect(new Set([quad.a, quad.b, quad.c, quad.d]).size).toBe(4);
  });

  it("has no c or d when the pick pool has no further distinct midpoint", () => {
    const picks = [
      { startSec: 0, endSec: 20 },
      { startSec: 40, endSec: 60 },
    ];
    const candidates = [
      { startSec: 0, endSec: 20, score: 0.3 },
      { startSec: 40, endSec: 60, score: 0.9 },
    ];
    expect(thumbnailOptionMidpointsQuad(picks, candidates)).toEqual({ a: 10, b: 50, c: null, d: null });
  });

  it("has c and d null for a single pick", () => {
    const picks = [{ startSec: 10, endSec: 30 }];
    const candidates = [{ startSec: 10, endSec: 30, score: 0.8 }];
    expect(thumbnailOptionMidpointsQuad(picks, candidates)).toEqual({ a: 20, b: 20, c: null, d: null });
  });
});

/**
 * The fallback gate (#913): these pin `thumbnailArgs`' exact legacy output.
 * The function is untouched by the style-profile work, so the same assertions
 * hold against the base build. The styled recipe is a sibling and never
 * replaces this output.
 */
describe("legacy thumbnail args are pinned exactly", () => {
  const NO_LOGO_FILTER =
    "[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,format=yuv420p[bg];"
    + "gradients=s=1280x400:c0=black@0:c1=black@0.75:x0=0:y0=0:x1=0:y1=400:type=linear[grad];"
    + "[bg][grad]overlay=0:320[base];"
    + "[base]drawtext=fontfile='/fonts/NotoSans.ttf':text='Big moment':fontcolor=white:fontsize=56:x=64:y=520:shadowcolor=black@0.8:shadowx=2:shadowy=2[one];"
    + "[one]drawtext=fontfile='/fonts/NotoSans.ttf':text='Full VOD':fontcolor=white:fontsize=40:x=64:y=596:shadowcolor=black@0.8:shadowx=2:shadowy=2[two];"
    + "[two]null[out]";

  it("pins a representative recipe with no logo", () => {
    expect(thumbnailArgs("/src.mp4", 20, "/out/option-a.jpg", {
      line1: "Big moment",
      line2: "Full VOD",
      fontPath: "/fonts/NotoSans.ttf",
      logoPath: null,
    })).toEqual([
      "-y", "-hide_banner", "-loglevel", "error", "-ss", "20.000", "-i", "/src.mp4",
      "-filter_complex", NO_LOGO_FILTER,
      "-map", "[out]", "-frames:v", "1", "-q:v", "4", "/out/option-a.jpg",
    ]);
  });

  it("pins a representative recipe with a logo", () => {
    const filter = NO_LOGO_FILTER
      .replace("[two]null[out]", "[1:v]scale=w=256:h=-2[logo];[two][logo]overlay=W-w-32:32[out]");
    expect(thumbnailArgs("/src.mp4", 20, "/out/option-a.jpg", {
      line1: "Big moment",
      line2: "Full VOD",
      fontPath: "/fonts/NotoSans.ttf",
      logoPath: "/logo.png",
    })).toEqual([
      "-y", "-hide_banner", "-loglevel", "error", "-ss", "20.000", "-i", "/src.mp4", "-i", "/logo.png",
      "-filter_complex", filter,
      "-map", "[out]", "-frames:v", "1", "-q:v", "4", "/out/option-a.jpg",
    ]);
  });
});

describe("styled thumbnail args (#913)", () => {
  it("extracts the same frame and composites the overlay PNG at 0:0", () => {
    expect(styledThumbnailArgs("/src.mp4", 20, "/out/option-a.jpg", "/tmp/overlay.png")).toEqual([
      "-y", "-hide_banner", "-loglevel", "error", "-ss", "20.000", "-i", "/src.mp4", "-i", "/tmp/overlay.png",
      "-filter_complex",
      "[0:v]scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,format=rgba[bg];[bg][1:v]overlay=0:0,format=yuv420p[out]",
      "-map", "[out]", "-frames:v", "1", "-q:v", "4", "/out/option-a.jpg",
    ]);
  });
});

describe("highlights two-pass loudnorm", () => {
  function fakeMedia(stderr: string): MediaRunner {
    const runs: string[][] = [];
    const media = {
      runs,
      run: async (binary: string, args: string[]) => {
        runs.push([binary, ...args]);
        // Pass 1 (measure) returns the JSON; pass 2 (apply) succeeds.
        if (args.join(" ").includes("print_format=json")) return { ok: true as const, code: 0, stdout: "", stderr };
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      },
    } as unknown as MediaRunner & { runs: string[][] };
    return media;
  }

  it("carries pass 1's measured values into pass 2's args", async () => {
    const media = fakeMedia('  { "input_i" : "-15.00", "input_tp" : "-2.00", "input_lra" : "9.00", "input_thresh" : "-25.00", "target_offset" : "0.50" } ');
    const result = await loudnormTwoPass(media, "/reel.mp4", "/out/reel.mp4");
    expect(result.ok).toBe(true);
    const calls = (media as unknown as { runs: string[][] }).runs;
    expect(calls).toHaveLength(2);
    const pass2 = calls[1]?.join(" ");
    expect(pass2).toContain("measured_I=-15");
    expect(pass2).toContain("measured_TP=-2");
    expect(pass2).toContain("measured_LRA=9");
    expect(pass2).toContain("measured_thresh=-25");
    expect(pass2).toContain("offset=0.5");
  });

  it("fails with a structured error when pass 1 prints no measurement", async () => {
    const media = fakeMedia("no json");
    const result = await loudnormTwoPass(media, "/reel.mp4", "/out/reel.mp4");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/measured/i);
  });
});
