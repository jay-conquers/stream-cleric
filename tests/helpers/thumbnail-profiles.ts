/**
 * A test-only profile that expresses Jay's stated format in data (#913):
 * pixel font, VOD right navy panel with a gold divider, full-bleed reel with
 * bottom-left stacked lines, logo top-right. It is never shipped as a preset
 * or a default; it exists to prove the model is expressive.
 */

import {
  THUMBNAIL_STYLE_VERSION,
  type ThumbnailFormatStyle,
  type ThumbnailLineStyle,
  type ThumbnailStyleProfile,
} from "../../src/shared/thumbnail-style";

function line(overrides: Partial<ThumbnailLineStyle> = {}): ThumbnailLineStyle {
  return { show: true, position: "bottom-left", sizeMode: "fixed", size: 56, offsetX: 0, offsetY: 0, ...overrides };
}

function formatStyle(overrides: Partial<ThumbnailFormatStyle> = {}): ThumbnailFormatStyle {
  return {
    panel: { enabled: false, side: "right", fill: { kind: "color", color: "#0b1220" }, divider: { enabled: false, color: "#ffd166" } },
    lines: { title: line({ size: 56 }), subtitle: line({ size: 40 }) },
    logoCorner: null,
    ...overrides,
  };
}

export function recreationProfile(logoPath = "/logos/mark.png"): ThumbnailStyleProfile {
  return {
    version: THUMBNAIL_STYLE_VERSION,
    font: { kind: "bundled", id: "press-start-2p" },
    text: { fill: "#ffffff", accent: "#ffd166", outline: "#000000", outlineWidth: 2, shadow: false },
    logo: { path: logoPath, alwaysShow: true, corner: "top-right", sizePercent: 18, opacity: 80, inset: 24, anchor: null, offsetX: 0, offsetY: 0 },
    reel: formatStyle({
      lines: { title: line({ size: 64 }), subtitle: line({ size: 40 }) },
      logoCorner: "top-right",
    }),
    vod: formatStyle({
      panel: { enabled: true, side: "right", fill: { kind: "color", color: "#0b1220" }, divider: { enabled: true, color: "#ffd166" } },
      lines: { title: line({ position: "panel", size: 48 }), subtitle: line({ position: "panel", size: 32 }) },
      logoCorner: "top-right",
    }),
  };
}
