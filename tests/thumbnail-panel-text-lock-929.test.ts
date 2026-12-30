import { describe, expect, it } from "vitest";
import {
  MIN_TEXT_SIZE,
  OVERLAY_HEIGHT,
  OVERLAY_WIDTH,
  buildOverlaySpec,
  panelRectangle,
  type MeasureText,
  type OverlayRect,
  type OverlayTextOp,
} from "../src/shared/thumbnail-overlay-spec";
import {
  defaultThumbnailStyleProfile,
  type ThumbnailStyleProfile,
} from "../src/shared/thumbnail-style";

const measure: MeasureText = (text, _font, size) => text.length * size * 0.5;

function panelProfile(): ThumbnailStyleProfile {
  const profile = defaultThumbnailStyleProfile();
  profile.vod.panel.enabled = true;
  profile.vod.panel.side = "right";
  profile.vod.lines.title.position = "panel";
  profile.vod.lines.subtitle.position = "panel";
  return profile;
}

function textOps(profile: ThumbnailStyleProfile, line1: string, line2: string): OverlayTextOp[] {
  return buildOverlaySpec(profile, "vod", line1, line2, { measure }).ops
    .filter((op): op is OverlayTextOp => op.kind === "text");
}

function widestLine(op: OverlayTextOp): number {
  return Math.max(0, ...op.lines.map((line) => measure(line, op.font, op.size)));
}

function inside(inner: OverlayRect, rect: OverlayRect, width: number): void {
  expect(rect.x).toBeGreaterThanOrEqual(inner.x);
  expect(rect.x + width).toBeLessThanOrEqual(inner.x + inner.width);
  expect(rect.y).toBeGreaterThanOrEqual(inner.y);
  expect(rect.y + rect.height).toBeLessThanOrEqual(inner.y + inner.height);
}

describe("panel text lock — height fitting (#929 comment)", () => {
  it("shrinks a fixed-size block that is taller than the panel inner rect", () => {
    const profile = panelProfile();
    profile.vod.lines.title.size = 120;
    profile.vod.lines.subtitle.show = false;
    const panel = panelRectangle(profile.vod);
    const inner = { x: panel.x + 48, y: panel.y + 48, width: panel.width - 96, height: panel.height - 96 };

    const longTitle = Array.from({ length: 40 }, () => "aaaaa").join(" ");
    const [title] = textOps(profile, longTitle, "");
    if (!title) throw new Error("expected a title op");

    expect(title.size).toBeLessThan(120);
    expect(title.size).toBeGreaterThanOrEqual(MIN_TEXT_SIZE);
    inside(inner, title.rect, widestLine(title));
    expect(title.clip).toEqual(panel);
  });

  it("does not shrink a block that already fits the inner rect", () => {
    const profile = panelProfile();
    profile.vod.lines.title.size = 48;
    profile.vod.lines.subtitle.size = 32;
    const panel = panelRectangle(profile.vod);
    const [title, subtitle] = textOps(profile, "Big play", "Full VOD");
    if (!title || !subtitle) throw new Error("expected both panel lines");
    expect(title.size).toBe(48);
    expect(title.rect).toEqual({ x: panel.x + 48, y: 48, width: panel.width - 96, height: 58 });
    expect(subtitle.size).toBe(32);
    expect(subtitle.rect).toEqual({ x: panel.x + 48, y: 118, width: panel.width - 96, height: 38 });
    expect(title.clip).toEqual(panel);
    expect(subtitle.clip).toEqual(panel);
  });

  it("still emits a panel clip for a block that cannot fit even at the minimum size", () => {
    const profile = panelProfile();
    profile.vod.lines.title.size = 200;
    profile.vod.lines.subtitle.show = false;
    const panel = panelRectangle(profile.vod);
    const inner = { x: panel.x + 48, y: panel.y + 48, width: panel.width - 96, height: panel.height - 96 };

    // 100 unbreakable 100-character words: one word per line even at the floor.
    const hopeless = Array.from({ length: 100 }, () => "x".repeat(100)).join(" ");
    const [title] = textOps(profile, hopeless, "");
    if (!title) throw new Error("expected a title op");

    expect(title.size).toBe(MIN_TEXT_SIZE);
    expect(title.rect.y).toBe(inner.y);
    expect(title.rect.height).toBeGreaterThan(inner.height);
    // The clip backstop is what keeps the pixels inside the panel.
    expect(title.clip).toEqual(panel);
  });

  it("clamps panel text nudges inside the inner rect on both axes", () => {
    const profile = panelProfile();
    const panel = panelRectangle(profile.vod);
    const inner = { x: panel.x + 48, y: panel.y + 48, width: panel.width - 96, height: panel.height - 96 };
    profile.vod.lines.title.offsetX = 1000;
    profile.vod.lines.title.offsetY = 1000;
    profile.vod.lines.subtitle.show = false;

    const [title] = textOps(profile, "Big play", "");
    if (!title) throw new Error("expected a title op");

    expect(title.rect.x).toBe(inner.x + inner.width - widestLine(title));
    expect(title.rect.y).toBe(inner.y + inner.height - title.rect.height);
    expect(title.clip).toEqual(panel);
  });

  it("leaves non-panel text unclipped and keeps zero offsets at the preset", () => {
    const profile = defaultThumbnailStyleProfile();
    for (const op of textOps(profile, "Title", "Sub")) {
      expect(op.clip).toBeNull();
    }
  });
});

describe("panel text lock — all sides", () => {
  for (const side of ["left", "right", "top", "bottom"] as const) {
    it(`keeps a tall panel block inside the ${side} panel`, () => {
      const profile = defaultThumbnailStyleProfile();
      profile.vod.panel.enabled = true;
      profile.vod.panel.side = side;
      profile.vod.lines.title.position = "panel";
      profile.vod.lines.subtitle.position = "panel";
      profile.vod.lines.title.size = 110;
      const panel = panelRectangle(profile.vod);
      const inner = { x: panel.x + 48, y: panel.y + 48, width: panel.width - 96, height: panel.height - 96 };
      const longTitle = Array.from({ length: 30 }, () => "aaaaa").join(" ");

      const ops = textOps(profile, longTitle, "Full VOD");
      for (const op of ops) {
        expect(op.clip).toEqual(panel);
        inside(inner, op.rect, widestLine(op));
        expect(op.rect.x + op.rect.width).toBeLessThanOrEqual(OVERLAY_WIDTH);
        expect(op.rect.y + op.rect.height).toBeLessThanOrEqual(OVERLAY_HEIGHT);
      }
    });
  }
});
