import { describe, expect, it } from "vitest";
import {
  classicShoutoutBox,
  clampClipBox,
  presetShoutoutBox,
  readClipPlacement,
} from "../src/shared/shoutout-box";

const canvas = { width: 1920, height: 1080 };

describe("shoutout clip box", () => {
  it("keeps the built-in top-center spot as the default", () => {
    expect(readClipPlacement(undefined)).toEqual({ kind: "default" });
    expect(readClipPlacement({ kind: "box", width: 10 })).toEqual({ kind: "default" });
    const classic = classicShoutoutBox(canvas);
    expect(classic).toEqual({ x: 640, y: 130, width: 640, height: 420 });
  });

  it("offers a larger center, a corner, and the full canvas", () => {
    const large = presetShoutoutBox("large", canvas);
    const corner = presetShoutoutBox("corner", canvas);
    const full = presetShoutoutBox("full", canvas);
    expect(large.width).toBeGreaterThan(640);
    expect(large.x).toBe(Math.round((canvas.width - large.width) / 2));
    expect(large.y).toBeGreaterThan(0);
    expect(corner.x).toBeGreaterThan(canvas.width / 2);
    expect(corner.y).toBeGreaterThan(canvas.height / 2);
    expect(full).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    const small = presetShoutoutBox("large", { width: 640, height: 360 });
    expect(small.x).toBeGreaterThanOrEqual(0);
    expect(small.y).toBeGreaterThanOrEqual(0);
    expect(small.x + small.width).toBeLessThanOrEqual(640);
    expect(small.y + small.height).toBeLessThanOrEqual(360);
  });

  it("keeps a typed box inside the editor's range", () => {
    expect(clampClipBox({ x: -99999, y: 12, width: 4, height: 9000 }, canvas)).toEqual({
      x: -3840,
      y: 12,
      width: 16,
      height: 2160,
    });
  });
});
