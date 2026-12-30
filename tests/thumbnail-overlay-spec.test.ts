import { describe, expect, it } from "vitest";
import {
  LINE_HEIGHT_RATIO,
  MIN_TEXT_SIZE,
  OVERLAY_HEIGHT,
  OVERLAY_WIDTH,
  buildOverlaySpec,
  coverFitRect,
  fitText,
  panelRectangle,
  type MeasureText,
  type OverlayRect,
} from "../src/shared/thumbnail-overlay-spec";
import {
  defaultThumbnailStyleProfile,
  thumbnailStylePresets,
  type ThumbnailLineStyle,
} from "../src/shared/thumbnail-style";
import { recreationProfile } from "./helpers/thumbnail-profiles";

const measure: MeasureText = (text, _font, size) => text.length * size * 0.5;

function line(overrides: Partial<ThumbnailLineStyle> = {}): ThumbnailLineStyle {
  return { show: true, position: "bottom-left", sizeMode: "fixed", size: 56, offsetX: 0, offsetY: 0, ...overrides };
}

function rectsWithin(rect: OverlayRect): boolean {
  return rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= OVERLAY_WIDTH + 1 && rect.y + rect.height <= OVERLAY_HEIGHT + 1;
}

describe("thumbnail overlay draw-op spec", () => {
  it("puts a right-side panel at the expected rect with a gold divider and panel text (#913 recreation)", () => {
    const profile = recreationProfile();
    const spec = buildOverlaySpec(profile, "vod", "Big play", "Full VOD", { measure });
    const fill = spec.ops.find((op) => op.kind === "fill");
    expect(fill).toBeDefined();
    if (fill?.kind !== "fill") throw new Error("expected a panel fill");
    expect(fill.color).toBe("#0b1220");
    expect(fill.rect).toEqual(panelRectangle(profile.vod));
    expect(fill.rect.x).toBe(OVERLAY_WIDTH - Math.round(OVERLAY_WIDTH * 0.38));
    expect(fill.rect.y).toBe(0);
    expect(fill.rect.height).toBe(OVERLAY_HEIGHT);

    const divider = spec.ops.find((op) => op.kind === "divider");
    expect(divider).toBeDefined();
    if (divider?.kind !== "divider") throw new Error("expected a divider");
    expect(divider.color).toBe("#ffd166");
    expect(divider.rect.x).toBe(fill.rect.x);
    expect(divider.rect.height).toBe(OVERLAY_HEIGHT);

    const texts = spec.ops.filter((op) => op.kind === "text");
    expect(texts).toHaveLength(2);
    for (const text of texts) {
      if (text.kind !== "text") continue;
      expect(text.rect.x).toBe(fill.rect.x + 48);
      expect(text.font).toEqual({ kind: "bundled", id: "press-start-2p" });
      expect(text.align).toBe("left");
    }
    expect(texts[0]?.kind === "text" ? texts[0].fill : "").toBe("#ffffff");
    expect(texts[1]?.kind === "text" ? texts[1].fill : "").toBe("#ffd166");
  });

  it("keeps the reel full-bleed with bottom-left stacked lines and the logo top-right (#913 recreation)", () => {
    const profile = recreationProfile();
    const spec = buildOverlaySpec(profile, "reel", "Big play", "Full VOD", { measure });
    expect(spec.ops.some((op) => op.kind === "fill")).toBe(false);
    expect(spec.ops.some((op) => op.kind === "divider")).toBe(false);

    const texts = spec.ops.filter((op) => op.kind === "text");
    expect(texts).toHaveLength(2);
    for (const text of texts) {
      if (text.kind !== "text") continue;
      expect(text.rect.x).toBe(64);
      expect(text.rect.x + text.rect.width).toBeLessThanOrEqual(OVERLAY_WIDTH);
    }
    // Title first, subtitle below it, both anchored to the bottom margin.
    const [title, subtitle] = texts;
    if (title?.kind !== "text" || subtitle?.kind !== "text") throw new Error("expected two text ops");
    expect(title.rect.y).toBeLessThan(subtitle.rect.y);
    expect(subtitle.rect.y + subtitle.rect.height).toBe(OVERLAY_HEIGHT - 64);

    const logo = spec.ops.find((op) => op.kind === "logo");
    expect(logo).toBeDefined();
    if (logo?.kind !== "logo") throw new Error("expected a logo");
    expect(logo.path).toBe("/logos/mark.png");
    expect(logo.rect.x).toBe(OVERLAY_WIDTH - 24 - logo.rect.width);
    expect(logo.rect.y).toBe(24);
  });

  it("orders panel, divider, text, then logo", () => {
    const spec = buildOverlaySpec(recreationProfile(), "vod", "A", "B", { measure });
    const kinds = spec.ops.map((op) => op.kind);
    expect(kinds.indexOf("fill")).toBeLessThan(kinds.indexOf("divider"));
    expect(kinds.indexOf("divider")).toBeLessThan(kinds.indexOf("text"));
    expect(kinds.indexOf("text")).toBeLessThan(kinds.indexOf("logo"));
    expect(kinds.lastIndexOf("text")).toBeLessThan(kinds.indexOf("logo"));
  });

  it("builds sane in-bounds geometry for every preset in both formats", () => {
    for (const preset of thumbnailStylePresets()) {
      for (const format of ["reel", "vod"] as const) {
        const spec = buildOverlaySpec(preset.profile, format, "A pretty long title line", "A second line", { measure });
        expect(spec.width).toBe(1280);
        expect(spec.height).toBe(720);
        for (const op of spec.ops) {
          if (op.kind === "fill" || op.kind === "divider" || op.kind === "image" || op.kind === "logo") {
            expect(rectsWithin(op.rect), `${preset.id}/${format}/${op.kind}`).toBe(true);
          }
          if (op.kind === "text") {
            expect(op.size).toBeGreaterThanOrEqual(MIN_TEXT_SIZE);
            expect(op.lineHeight).toBeGreaterThanOrEqual(op.size);
            expect(op.rect.x).toBeGreaterThanOrEqual(0);
            expect(op.rect.x + op.rect.width).toBeLessThanOrEqual(OVERLAY_WIDTH);
            expect(op.rect.y + op.rect.height).toBeLessThanOrEqual(OVERLAY_HEIGHT);
          }
        }
      }
    }
  });

  it("ships neutral presets and never Jay's pixel-font format", () => {
    const presets = thumbnailStylePresets();
    expect(presets.map((preset) => preset.name)).toEqual(["Clean caption", "Panel", "Full-bleed bold"]);
    for (const preset of presets) {
      expect(preset.profile.font.kind === "bundled" ? preset.profile.font.id : "").not.toBe("press-start-2p");
    }
    expect(presets.some((preset) => preset.profile.logo.path !== null)).toBe(false);
  });

  it("falls back to bottom-left when a line names the panel but no panel is on", () => {
    const profile = defaultThumbnailStyleProfile();
    profile.vod.lines.title.position = "panel";
    const spec = buildOverlaySpec(profile, "vod", "T", "S", { measure });
    const text = spec.ops.find((op) => op.kind === "text");
    if (text?.kind !== "text") throw new Error("expected text");
    expect(text.rect.x).toBe(64);
  });

  it("hides a line when its show flag is off", () => {
    const profile = defaultThumbnailStyleProfile();
    profile.reel.lines.subtitle.show = false;
    const spec = buildOverlaySpec(profile, "reel", "Title", "Subtitle", { measure });
    const texts = spec.ops.filter((op) => op.kind === "text");
    expect(texts).toHaveLength(1);
    if (texts[0]?.kind === "text") expect(texts[0].lines).toEqual(["Title"]);
  });

  it("honours the per-format logo corner override", () => {
    const profile = defaultThumbnailStyleProfile();
    profile.logo.path = "/logo.png";
    profile.logo.alwaysShow = true;
    profile.logo.corner = "top-right";
    profile.vod.logoCorner = "bottom-left";
    const reel = buildOverlaySpec(profile, "reel", "A", "B", { measure });
    const vod = buildOverlaySpec(profile, "vod", "A", "B", { measure });
    const reelLogo = reel.ops.find((op) => op.kind === "logo");
    const vodLogo = vod.ops.find((op) => op.kind === "logo");
    if (reelLogo?.kind !== "logo" || vodLogo?.kind !== "logo") throw new Error("expected logos");
    expect(reelLogo.rect.y).toBe(32);
    expect(vodLogo.rect.y).toBe(OVERLAY_HEIGHT - 32 - vodLogo.rect.height);
    expect(vodLogo.rect.x).toBe(32);
  });

  it("emits no logo op for either format when alwaysShow is off, even with a saved path", () => {
    const profile = defaultThumbnailStyleProfile();
    profile.logo.path = "/logo.png";
    profile.logo.alwaysShow = false;
    for (const format of ["reel", "vod"] as const) {
      const spec = buildOverlaySpec(profile, format, "A", "B", { measure });
      expect(spec.ops.some((op) => op.kind === "logo"), format).toBe(false);
    }
  });

  it("emits the logo op with the expected corner and opacity when alwaysShow is on", () => {
    const profile = defaultThumbnailStyleProfile();
    profile.logo.path = "/logo.png";
    profile.logo.alwaysShow = true;
    profile.logo.opacity = 70;
    profile.logo.corner = "bottom-right";
    for (const format of ["reel", "vod"] as const) {
      const spec = buildOverlaySpec(profile, format, "A", "B", { measure });
      const logo = spec.ops.find((op) => op.kind === "logo");
      if (logo?.kind !== "logo") throw new Error(`expected a logo for ${format}`);
      expect(logo.path).toBe("/logo.png");
      expect(logo.opacity).toBe(0.7);
      expect(logo.rect.x).toBe(OVERLAY_WIDTH - 32 - logo.rect.width);
      expect(logo.rect.y).toBe(OVERLAY_HEIGHT - 32 - logo.rect.height);
    }
  });
});

describe("thumbnail text fitting", () => {
  it("word-wraps at a fixed size", () => {
    const fitted = fitText("aaaa bbbb cccc", { kind: "bundled", id: "anton" }, line({ sizeMode: "fixed", size: 50 }), 150, measure);
    expect(fitted).not.toBeNull();
    expect(fitted?.size).toBe(50);
    expect(fitted?.lines).toEqual(["aaaa", "bbbb", "cccc"]);
    expect(fitted?.lineHeight).toBe(Math.round(50 * LINE_HEIGHT_RATIO));
  });

  it("shrinks to fit one line before wrapping", () => {
    const fitted = fitText("abcdefghij", { kind: "bundled", id: "anton" }, line({ sizeMode: "shrink-to-fit", size: 100 }), 200, measure);
    expect(fitted?.size).toBe(40);
    expect(fitted?.lines).toEqual(["abcdefghij"]);
  });

  it("returns null for a blank line", () => {
    expect(fitText("   ", { kind: "bundled", id: "anton" }, line(), 500, measure)).toBeNull();
  });
});

describe("cover fit", () => {
  it("crops the long side of a wide image into a square target", () => {
    const fit = coverFitRect(400, 200, { x: 10, y: 20, width: 100, height: 100 });
    expect(fit.dx).toBe(10);
    expect(fit.dy).toBe(20);
    expect(fit.dw).toBe(100);
    expect(fit.dh).toBe(100);
    expect(fit.sw).toBe(200);
    expect(fit.sh).toBe(200);
    expect(fit.sx).toBe(100);
    expect(fit.sy).toBe(0);
  });

  it("crops the tall side of a tall image into a wide target", () => {
    const fit = coverFitRect(200, 400, { x: 0, y: 0, width: 400, height: 100 });
    expect(fit.sw).toBe(200);
    expect(fit.sh).toBe(50);
    expect(fit.sx).toBe(0);
    expect(fit.sy).toBe(175);
  });

  it("keeps an exact-ratio image uncropped", () => {
    const fit = coverFitRect(1280, 720, { x: 0, y: 0, width: 640, height: 360 });
    expect(fit.sx).toBe(0);
    expect(fit.sy).toBe(0);
    expect(fit.sw).toBe(1280);
    expect(fit.sh).toBe(720);
  });
});
