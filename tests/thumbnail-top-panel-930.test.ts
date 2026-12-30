import { describe, expect, it } from "vitest";
import {
  DIVIDER_THICKNESS,
  OVERLAY_HEIGHT,
  OVERLAY_WIDTH,
  PANEL_PADDING,
  buildOverlaySpec,
  panelRectangle,
  type MeasureText,
  type OverlayTextOp,
} from "../src/shared/thumbnail-overlay-spec";
import {
  PANEL_SIDES,
  defaultThumbnailStyleProfile,
  sanitizeThumbnailStyleProfile,
  thumbnailStylePresets,
  type PanelSide,
  type ThumbnailStyleProfile,
} from "../src/shared/thumbnail-style";

const measure: MeasureText = (text, _font, size) => text.length * size * 0.5;

function vodPanel(side: PanelSide): ThumbnailStyleProfile {
  const profile = defaultThumbnailStyleProfile();
  profile.vod.panel.enabled = true;
  profile.vod.panel.side = side;
  profile.vod.panel.divider.enabled = true;
  profile.vod.lines.title.position = "panel";
  profile.vod.lines.subtitle.position = "panel";
  profile.logo.path = "/logos/mark.png";
  profile.logo.alwaysShow = true;
  return profile;
}

function specFor(profile: ThumbnailStyleProfile) {
  return buildOverlaySpec(profile, "vod", "Big play", "Full VOD", { measure });
}

describe("top panel side (#930)", () => {
  it("lists top as a panel side and sanitizes it end-to-end", () => {
    expect(PANEL_SIDES).toContain("top");
    const kept = sanitizeThumbnailStyleProfile({ vod: { panel: { enabled: true, side: "top" } } });
    expect(kept.vod.panel.side).toBe("top");
    expect(kept.vod.panel.enabled).toBe(true);
    // Every old side still reads back unchanged.
    for (const side of ["left", "right", "bottom"] as const) {
      expect(sanitizeThumbnailStyleProfile({ vod: { panel: { side } } }).vod.panel.side).toBe(side);
    }
  });

  it("places the top band full-width at the canvas top, mirroring the bottom band", () => {
    const top = panelRectangle(vodPanel("top").vod);
    expect(top).toEqual({ x: 0, y: 0, width: OVERLAY_WIDTH, height: Math.round(OVERLAY_HEIGHT * 0.34) });
    const bottom = panelRectangle(vodPanel("bottom").vod);
    expect(top.height).toBe(bottom.height);
    expect(bottom.y).toBe(OVERLAY_HEIGHT - bottom.height);
  });

  it("puts the divider on the band's inner (bottom) edge", () => {
    const profile = vodPanel("top");
    const panel = panelRectangle(profile.vod);
    const divider = specFor(profile).ops.find((op) => op.kind === "divider");
    if (divider?.kind !== "divider") throw new Error("expected a divider");
    expect(divider.rect).toEqual({ x: 0, y: panel.height - DIVIDER_THICKNESS, width: OVERLAY_WIDTH, height: DIVIDER_THICKNESS });
    expect(divider.color).toBe("#ffd166");
  });

  it("fits panel text inside the top band's inner rect with a panel clip", () => {
    const profile = vodPanel("top");
    const panel = panelRectangle(profile.vod);
    const inner = { x: PANEL_PADDING, y: PANEL_PADDING, width: OVERLAY_WIDTH - PANEL_PADDING * 2, height: panel.height - PANEL_PADDING * 2 };
    const texts = specFor(profile).ops.filter((op): op is OverlayTextOp => op.kind === "text");
    expect(texts).toHaveLength(2);
    for (const op of texts) {
      expect(op.clip).toEqual(panel);
      expect(op.rect.y).toBeGreaterThanOrEqual(inner.y);
      expect(op.rect.y + op.rect.height).toBeLessThanOrEqual(inner.y + inner.height);
      expect(op.rect.x).toBe(inner.x);
    }
  });

  it("resolves a panel-top-centre logo against the top band", () => {
    const profile = vodPanel("top");
    profile.logo.anchor = "panel-top-center";
    const logo = specFor(profile).ops.find((op) => op.kind === "logo");
    if (logo?.kind !== "logo") throw new Error("expected a logo");
    // The band is 245px tall, so the 256px logo shrinks to fit inside it.
    expect(logo.rect).toEqual({ x: Math.round((OVERLAY_WIDTH - 181) / 2), y: 32, width: 181, height: 181 });
  });

  it("builds in-bounds geometry for every panel side", () => {
    for (const side of PANEL_SIDES) {
      const profile = vodPanel(side);
      const panel = panelRectangle(profile.vod);
      const spec = specFor(profile);
      for (const op of spec.ops) {
        if (op.kind === "fill" || op.kind === "image" || op.kind === "divider" || op.kind === "logo") {
          expect(op.rect.x, side).toBeGreaterThanOrEqual(0);
          expect(op.rect.y, side).toBeGreaterThanOrEqual(0);
          expect(op.rect.x + op.rect.width, side).toBeLessThanOrEqual(OVERLAY_WIDTH);
          expect(op.rect.y + op.rect.height, side).toBeLessThanOrEqual(OVERLAY_HEIGHT);
        }
        if (op.kind === "text" && op.clip) {
          expect(op.clip, side).toEqual(panel);
          expect(op.rect.x, side).toBeGreaterThanOrEqual(panel.x);
          expect(op.rect.x + op.rect.width, side).toBeLessThanOrEqual(panel.x + panel.width);
          expect(op.rect.y, side).toBeGreaterThanOrEqual(panel.y);
          expect(op.rect.y + op.rect.height, side).toBeLessThanOrEqual(panel.y + panel.height);
        }
      }
    }
  });

  it("keeps the shipped presets on their original sides", () => {
    for (const preset of thumbnailStylePresets()) {
      for (const format of ["reel", "vod"] as const) {
        expect(preset.profile[format].panel.side).toBe("right");
      }
    }
  });
});
