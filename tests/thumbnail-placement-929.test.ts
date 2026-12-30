import { describe, expect, it } from "vitest";
import {
  OVERLAY_HEIGHT,
  OVERLAY_WIDTH,
  anchorRect,
  buildOverlaySpec,
  panelRectangle,
  type MeasureText,
  type OverlayOp,
} from "../src/shared/thumbnail-overlay-spec";
import {
  LOGO_ANCHORS,
  defaultThumbnailStyleProfile,
  logoAnchorPosition,
  logoAnchorSpace,
  sanitizeThumbnailStyleProfile,
  type ThumbnailStyleProfile,
} from "../src/shared/thumbnail-style";
import { recreationProfile } from "./helpers/thumbnail-profiles";

const measure: MeasureText = (text, _font, size) => text.length * size * 0.5;

function profileWithPanel(side: "left" | "right" | "top" | "bottom" = "right"): ThumbnailStyleProfile {
  const profile = defaultThumbnailStyleProfile();
  profile.logo.path = "/logos/mark.png";
  profile.logo.alwaysShow = true;
  profile.vod.panel.enabled = true;
  profile.vod.panel.side = side;
  return profile;
}

function logoRect(profile: ThumbnailStyleProfile, format: "reel" | "vod") {
  const spec = buildOverlaySpec(profile, format, "Title", "Subtitle", { measure });
  const logo = spec.ops.find((op) => op.kind === "logo");
  if (logo?.kind !== "logo") throw new Error("expected a logo op");
  return logo.rect;
}

/**
 * The exact op list the pre-#929 generator produced for `recreationProfile()`.
 * Captured from the base commit before this change. Text entries carry
 * `clip: null` because the new op field is normalised to null before comparing.
 */
const BASE_OPS: Record<"reel" | "vod", OverlayOp[]> = {
  reel: [
    { kind: "text", lines: ["Big play"], rect: { x: 64, y: 519, width: 1152, height: 77 }, font: { kind: "bundled", id: "press-start-2p" }, size: 64, lineHeight: 77, fill: "#ffffff", outline: "#000000", outlineWidth: 2, shadow: false, align: "left", clip: null },
    { kind: "text", lines: ["Full VOD"], rect: { x: 64, y: 608, width: 1152, height: 48 }, font: { kind: "bundled", id: "press-start-2p" }, size: 40, lineHeight: 48, fill: "#ffd166", outline: "#000000", outlineWidth: 2, shadow: false, align: "left", clip: null },
    { kind: "logo", rect: { x: 1026, y: 24, width: 230, height: 230 }, path: "/logos/mark.png", opacity: 0.8 },
  ],
  vod: [
    { kind: "fill", rect: { x: 794, y: 0, width: 486, height: 720 }, color: "#0b1220" },
    { kind: "divider", rect: { x: 794, y: 0, width: 6, height: 720 }, color: "#ffd166" },
    { kind: "text", lines: ["Big play"], rect: { x: 842, y: 48, width: 390, height: 58 }, font: { kind: "bundled", id: "press-start-2p" }, size: 48, lineHeight: 58, fill: "#ffffff", outline: "#000000", outlineWidth: 2, shadow: false, align: "left", clip: null },
    { kind: "text", lines: ["Full VOD"], rect: { x: 842, y: 118, width: 390, height: 38 }, font: { kind: "bundled", id: "press-start-2p" }, size: 32, lineHeight: 38, fill: "#ffd166", outline: "#000000", outlineWidth: 2, shadow: false, align: "left", clip: null },
    { kind: "logo", rect: { x: 1026, y: 24, width: 230, height: 230 }, path: "/logos/mark.png", opacity: 0.8 },
  ],
};

/** Normalise the new `clip` field away: base text ops had no clip. */
function withoutClip(ops: readonly OverlayOp[]): OverlayOp[] {
  return ops.map((op) => (op.kind === "text" ? { ...op, clip: null } : op));
}

/** A pre-#929 profile exactly as it was persisted: no anchor, no offsets. */
function preChangeShapeProfile(): unknown {
  return {
    version: 1,
    font: { kind: "bundled", id: "press-start-2p" },
    text: { fill: "#ffffff", accent: "#ffd166", outline: "#000000", outlineWidth: 2, shadow: false },
    logo: { path: "/logos/mark.png", alwaysShow: true, corner: "top-right", sizePercent: 18, opacity: 80, inset: 24 },
    reel: {
      panel: { enabled: false, side: "right", fill: { kind: "color", color: "#0b1220" }, divider: { enabled: false, color: "#ffd166" } },
      lines: {
        title: { show: true, position: "bottom-left", sizeMode: "fixed", size: 64 },
        subtitle: { show: true, position: "bottom-left", sizeMode: "fixed", size: 40 },
      },
      logoCorner: "top-right",
    },
    vod: {
      panel: { enabled: true, side: "right", fill: { kind: "color", color: "#0b1220" }, divider: { enabled: true, color: "#ffd166" } },
      lines: {
        title: { show: true, position: "panel", sizeMode: "fixed", size: 48 },
        subtitle: { show: true, position: "panel", sizeMode: "fixed", size: 32 },
      },
      logoCorner: "top-right",
    },
  };
}

describe("legacy profile identity (#929)", () => {
  it("renders a pre-change shape profile exactly as the base generator did", () => {
    // This test uses only API that existed before #929, so it is green on both
    // the base commit and this branch. That is the point: the frozen BASE_OPS
    // literal was captured from the base commit.
    const upconverted = sanitizeThumbnailStyleProfile(preChangeShapeProfile());
    for (const format of ["reel", "vod"] as const) {
      const spec = buildOverlaySpec(upconverted, format, "Big play", "Full VOD", { measure });
      expect(withoutClip(spec.ops), format).toEqual(BASE_OPS[format]);
    }
  });

  it("upconverts a pre-change shape to the legacy corner path with zero offsets", () => {
    const upconverted = sanitizeThumbnailStyleProfile(preChangeShapeProfile());
    const declared = recreationProfile();
    expect(upconverted.logo.anchor).toBeNull();
    expect(upconverted.logo.offsetX).toBe(0);
    expect(upconverted.logo.offsetY).toBe(0);
    expect(upconverted.reel.lines.title.offsetX).toBe(0);
    expect(upconverted.reel.lines.title.offsetY).toBe(0);
    expect(upconverted.vod.lines.subtitle.offsetX).toBe(0);
    expect(upconverted.vod.lines.subtitle.offsetY).toBe(0);
    // A profile built with the new fields at their defaults and the old shape
    // upconverted to the same data.
    expect(upconverted.logo).toEqual(declared.logo);
    expect(upconverted.reel.lines).toEqual(declared.reel.lines);
    expect(upconverted.vod.lines).toEqual(declared.vod.lines);
  });

  it("keeps a legacy corner logo exactly where it was when offsets are zero", () => {
    const profile = profileWithPanel("right");
    profile.logo.corner = "top-right";
    expect(logoRect(profile, "vod")).toEqual({ x: OVERLAY_WIDTH - 32 - 256, y: 32, width: 256, height: 256 });
  });
});

describe("logo anchors and offsets (#929)", () => {
  it("resolves panel top-centre against the panel box", () => {
    const profile = profileWithPanel("right");
    profile.logo.anchor = "panel-top-center";
    const panel = panelRectangle(profile.vod);
    const rect = logoRect(profile, "vod");
    expect(rect.y).toBe(32);
    expect(rect.x).toBe(panel.x + Math.round((panel.width - rect.width) / 2));
    expect(rect.width).toBe(256);
  });

  it("resolves canvas anchors for panel-off formats", () => {
    const profile = defaultThumbnailStyleProfile();
    profile.logo.path = "/logos/mark.png";
    profile.logo.alwaysShow = true;
    profile.logo.anchor = "canvas-top-center";
    expect(logoRect(profile, "reel")).toEqual({ x: 512, y: 32, width: 256, height: 256 });

    profile.logo.anchor = "canvas-bottom-center";
    expect(logoRect(profile, "reel")).toEqual({ x: 512, y: OVERLAY_HEIGHT - 32 - 256, width: 256, height: 256 });

    profile.logo.anchor = "canvas-middle-left";
    expect(logoRect(profile, "reel")).toEqual({ x: 32, y: Math.round((OVERLAY_HEIGHT - 256) / 2), width: 256, height: 256 });
  });

  it("falls back to the same grid cell on the canvas when the chosen panel is off", () => {
    const profile = defaultThumbnailStyleProfile();
    profile.logo.path = "/logos/mark.png";
    profile.logo.alwaysShow = true;
    profile.logo.anchor = "panel-top-center";
    // The default profile has no panel on for either format.
    expect(logoRect(profile, "vod")).toEqual({ x: 512, y: 32, width: 256, height: 256 });
  });

  it("resolves a panel anchor per format using that format's panel", () => {
    const profile = profileWithPanel("right");
    profile.logo.anchor = "panel-bottom-right";
    const panel = panelRectangle(profile.vod);
    const rect = logoRect(profile, "vod");
    expect(rect.x).toBe(panel.x + panel.width - 32 - rect.width);
    expect(rect.y).toBe(panel.y + panel.height - 32 - rect.height);
    // The reel panel is off, so the same anchor uses the canvas grid.
    expect(logoRect(profile, "reel")).toEqual({ x: OVERLAY_WIDTH - 32 - 256, y: OVERLAY_HEIGHT - 32 - 256, width: 256, height: 256 });
  });

  it("applies numeric x/y offsets to an anchored logo", () => {
    const profile = profileWithPanel("right");
    profile.logo.anchor = "panel-top-center";
    profile.logo.offsetX = 40;
    profile.logo.offsetY = -10;
    const panel = panelRectangle(profile.vod);
    const base = logoRect(profile, "vod");
    expect(base.x).toBe(panel.x + Math.round((panel.width - base.width) / 2) + 40);
    expect(base.y).toBe(22);
  });

  it("applies numeric x/y offsets to a legacy corner logo", () => {
    const profile = profileWithPanel("right");
    profile.logo.corner = "bottom-left";
    profile.logo.offsetX = -20;
    profile.logo.offsetY = 15;
    expect(logoRect(profile, "vod")).toEqual({ x: 32 - 20, y: OVERLAY_HEIGHT - 32 - 256 + 15, width: 256, height: 256 });
  });

  it("applies numeric x/y offsets to each text line", () => {
    const profile = defaultThumbnailStyleProfile();
    profile.reel.lines.title.offsetX = 10;
    profile.reel.lines.title.offsetY = -5;
    const spec = buildOverlaySpec(profile, "reel", "Title", "Sub", { measure });
    const texts = spec.ops.filter((op) => op.kind === "text");
    const [title, subtitle] = texts;
    if (title?.kind !== "text" || subtitle?.kind !== "text") throw new Error("expected two text ops");
    expect(title.rect.x).toBe(64 + 10);
    expect(title.rect.y).toBe(529 - 5);
    expect(subtitle.rect.x).toBe(64);
    expect(subtitle.rect.y).toBe(608);
  });

  it("sanitizes new placement fields and drops unknown anchors", () => {
    const kept = sanitizeThumbnailStyleProfile({
      logo: { anchor: "panel-top-center", offsetX: -9999, offsetY: 9999 },
      reel: { lines: { title: { offsetX: 12, offsetY: -8 } } },
      vod: { panel: { enabled: true, side: "top" } },
    });
    expect(kept.logo.anchor).toBe("panel-top-center");
    expect(kept.logo.offsetX).toBe(-1000);
    expect(kept.logo.offsetY).toBe(1000);
    expect(kept.reel.lines.title.offsetX).toBe(12);
    expect(kept.reel.lines.title.offsetY).toBe(-8);
    expect(kept.vod.panel.side).toBe("top");

    const bad = sanitizeThumbnailStyleProfile({ logo: { anchor: "panel-middle-nowhere" } });
    expect(bad.logo.anchor).toBeNull();
    const cleared = sanitizeThumbnailStyleProfile({ logo: { anchor: null } }, kept);
    expect(cleared.logo.anchor).toBeNull();
  });

  it("ships the full anchor grid and splits its space and position halves", () => {
    expect(LOGO_ANCHORS).toHaveLength(18);
    expect(LOGO_ANCHORS).toContain("panel-top-center");
    expect(logoAnchorSpace("panel-top-center")).toBe("panel");
    expect(logoAnchorPosition("panel-middle-center")).toBe("middle-center");
    expect(logoAnchorSpace("canvas-bottom-right")).toBe("canvas");
    expect(logoAnchorPosition("canvas-bottom-right")).toBe("bottom-right");
  });

  it("resolves every anchor cell inside its box with the inset kept on touched edges", () => {
    const box = { x: 100, y: 50, width: 400, height: 300 };
    const rect = (position: Parameters<typeof anchorRect>[1]) => anchorRect(box, position, 80, 40, 16);
    expect(rect("top-left")).toEqual({ x: 116, y: 66, width: 80, height: 40 });
    expect(rect("top-center")).toEqual({ x: 260, y: 66, width: 80, height: 40 });
    expect(rect("top-right")).toEqual({ x: 404, y: 66, width: 80, height: 40 });
    expect(rect("middle-left")).toEqual({ x: 116, y: 180, width: 80, height: 40 });
    expect(rect("middle-center")).toEqual({ x: 260, y: 180, width: 80, height: 40 });
    expect(rect("bottom-right")).toEqual({ x: 404, y: 294, width: 80, height: 40 });
  });
});
