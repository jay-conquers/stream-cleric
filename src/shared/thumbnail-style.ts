/**
 * The per-user thumbnail style profile (#913, PR 1 of 2).
 *
 * One profile is shared across every generated reel and VOD thumbnail. The
 * shared core holds the font, the text treatment, and the one logo/watermark
 * element. The `reel` and `vod` format blocks override the things that may
 * differ per format: the panel, the two line layouts, and the logo corner.
 *
 * `null` is the absence of a profile and means the legacy thumbnail recipe
 * (`thumbnailArgs`) runs untouched. This module is data and sanitizing only —
 * drawing decisions live in `thumbnail-overlay-spec.ts` and the canvas
 * executor in the main process.
 *
 * The API surface here is what PR 2's designer UI consumes: the profile type,
 * the bundled-font list, the defaults, the presets, and one strict sanitizer.
 */

import { asRecord } from "./record";

export const THUMBNAIL_STYLE_VERSION = 1;

/**
 * The fonts that ship with the app. The licence files sit beside each font
 * file and the audit table is `src/main/highlights/bundled-fonts/FONTS.md`.
 * Every entry is verified free to redistribute (SIL OFL 1.1).
 *
 * `weight` is the weight the face is registered at. The Montserrat file is the
 * variable family; registering the face at 800 selects its ExtraBold instance
 * without shipping six static files.
 */
export const BUNDLED_THUMBNAIL_FONTS = [
  { id: "anton", family: "Anton", label: "Anton", file: "Anton-Regular.ttf", licenseFile: "Anton-OFL.txt", weight: 400, license: "OFL-1.1" },
  { id: "archivo-black", family: "Archivo Black", label: "Archivo Black", file: "ArchivoBlack-Regular.ttf", licenseFile: "ArchivoBlack-OFL.txt", weight: 400, license: "OFL-1.1" },
  { id: "bebas-neue", family: "Bebas Neue", label: "Bebas Neue", file: "BebasNeue-Regular.ttf", licenseFile: "BebasNeue-OFL.txt", weight: 400, license: "OFL-1.1" },
  { id: "bangers", family: "Bangers", label: "Bangers", file: "Bangers-Regular.ttf", licenseFile: "Bangers-OFL.txt", weight: 400, license: "OFL-1.1" },
  { id: "montserrat", family: "Montserrat", label: "Montserrat ExtraBold", file: "Montserrat[wght].ttf", licenseFile: "Montserrat-OFL.txt", weight: 800, license: "OFL-1.1" },
  { id: "press-start-2p", family: "Press Start 2P", label: "Press Start 2P", file: "PressStart2P-Regular.ttf", licenseFile: "PressStart2P-OFL.txt", weight: 400, license: "OFL-1.1" },
] as const;

export type BundledThumbnailFont = (typeof BUNDLED_THUMBNAIL_FONTS)[number];
export type BundledThumbnailFontId = BundledThumbnailFont["id"];

const BUNDLED_FONT_IDS = BUNDLED_THUMBNAIL_FONTS.map((font) => font.id);

export function isBundledFontId(value: unknown): value is BundledThumbnailFontId {
  return typeof value === "string" && (BUNDLED_FONT_IDS as readonly string[]).includes(value);
}

export function bundledFont(id: BundledThumbnailFontId): BundledThumbnailFont {
  return BUNDLED_THUMBNAIL_FONTS.find((font) => font.id === id) ?? BUNDLED_THUMBNAIL_FONTS[0];
}

/** A bundled font id, or a user-supplied font file referenced by its path. */
export type ThumbnailFont =
  | { kind: "bundled"; id: BundledThumbnailFontId }
  | { kind: "file"; path: string };

export const LINE_POSITIONS = ["bottom-left", "panel", "top"] as const;
export type LinePosition = (typeof LINE_POSITIONS)[number];

export const SIZE_MODES = ["fixed", "shrink-to-fit"] as const;
export type SizeMode = (typeof SIZE_MODES)[number];

export const THUMBNAIL_CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;
export type ThumbnailCorner = (typeof THUMBNAIL_CORNERS)[number];

export const PANEL_SIDES = ["left", "right", "bottom"] as const;
export type PanelSide = (typeof PANEL_SIDES)[number];

export interface ThumbnailTextStyle {
  /** Line fill colour, `#rrggbb`. */
  fill: string;
  /** Optional second tone, used for the subtitle line. Null means the fill. */
  accent: string | null;
  /** Outline colour, `#rrggbb`; ignored when the width is 0. */
  outline: string;
  /** Outline width in pixels, 0–20. */
  outlineWidth: number;
  shadow: boolean;
}

export interface ThumbnailLineStyle {
  show: boolean;
  /** Where this line sits. `panel` falls back to bottom-left when no panel is on. */
  position: LinePosition;
  sizeMode: SizeMode;
  /** Base size in pixels before shrink-to-fit. */
  size: number;
}

export interface ThumbnailLogoStyle {
  /** User image path. Null means no logo. */
  path: string | null;
  /** Persisted preference: draw the logo on every thumbnail. */
  alwaysShow: boolean;
  corner: ThumbnailCorner;
  /** Logo width as a percentage of the thumbnail width, 1–100. */
  sizePercent: number;
  /** Opacity percentage, 0–100. */
  opacity: number;
  /** Distance in pixels from the chosen corner. */
  inset: number;
}

export type PanelFill =
  | { kind: "color"; color: string }
  | { kind: "image"; path: string };

export interface ThumbnailPanelStyle {
  enabled: boolean;
  side: PanelSide;
  fill: PanelFill;
  /** An optional divider line at the panel's inner edge. */
  divider: { enabled: boolean; color: string };
}

export interface ThumbnailFormatStyle {
  panel: ThumbnailPanelStyle;
  lines: { title: ThumbnailLineStyle; subtitle: ThumbnailLineStyle };
  /** Overrides the shared logo corner for this format. Null keeps the shared corner. */
  logoCorner: ThumbnailCorner | null;
}

export interface ThumbnailStyleProfile {
  version: typeof THUMBNAIL_STYLE_VERSION;
  font: ThumbnailFont;
  text: ThumbnailTextStyle;
  logo: ThumbnailLogoStyle;
  reel: ThumbnailFormatStyle;
  vod: ThumbnailFormatStyle;
}

export type ThumbnailFormat = "reel" | "vod";

function lineStyle(overrides: Partial<ThumbnailLineStyle> = {}): ThumbnailLineStyle {
  return {
    show: true,
    position: "bottom-left",
    sizeMode: "fixed",
    size: 56,
    ...overrides,
  };
}

function panelStyle(overrides: Partial<ThumbnailPanelStyle> = {}): ThumbnailPanelStyle {
  return {
    enabled: false,
    side: "right",
    fill: { kind: "color", color: "#0b1220" },
    divider: { enabled: false, color: "#ffd166" },
    ...overrides,
  };
}

function formatStyle(overrides: Partial<ThumbnailFormatStyle> = {}): ThumbnailFormatStyle {
  return {
    panel: panelStyle(),
    lines: {
      title: lineStyle({ size: 56 }),
      subtitle: lineStyle({ size: 40 }),
    },
    logoCorner: null,
    ...overrides,
  };
}

/** The profile a fresh install would build if the streamer opened the designer. */
export function defaultThumbnailStyleProfile(): ThumbnailStyleProfile {
  return {
    version: THUMBNAIL_STYLE_VERSION,
    font: { kind: "bundled", id: "montserrat" },
    text: { fill: "#ffffff", accent: null, outline: "#000000", outlineWidth: 0, shadow: true },
    logo: { path: null, alwaysShow: false, corner: "top-right", sizePercent: 20, opacity: 100, inset: 32 },
    reel: formatStyle(),
    vod: formatStyle(),
  };
}

/**
 * Neutral starters. They carry no channel's look: a plain caption, a panel,
 * and a bold full-bleed treatment. The user edits from here.
 */
export function thumbnailStylePresets(): readonly { id: string; name: string; profile: ThumbnailStyleProfile }[] {
  return [
    {
      id: "clean-caption",
      name: "Clean caption",
      profile: {
        ...defaultThumbnailStyleProfile(),
        font: { kind: "bundled", id: "montserrat" },
        reel: formatStyle({ lines: { title: lineStyle({ size: 56 }), subtitle: lineStyle({ size: 40 }) } }),
        vod: formatStyle({ lines: { title: lineStyle({ size: 56 }), subtitle: lineStyle({ size: 40 }) } }),
      },
    },
    {
      id: "panel",
      name: "Panel",
      profile: {
        ...defaultThumbnailStyleProfile(),
        font: { kind: "bundled", id: "archivo-black" },
        text: { fill: "#ffffff", accent: "#ffd166", outline: "#000000", outlineWidth: 0, shadow: true },
        reel: formatStyle({
          panel: panelStyle({ enabled: true, side: "right", fill: { kind: "color", color: "#0b1220" }, divider: { enabled: true, color: "#ffd166" } }),
          lines: { title: lineStyle({ position: "panel", size: 48 }), subtitle: lineStyle({ position: "panel", size: 32 }) },
          logoCorner: "top-right",
        }),
        vod: formatStyle({
          panel: panelStyle({ enabled: true, side: "right", fill: { kind: "color", color: "#0b1220" }, divider: { enabled: true, color: "#ffd166" } }),
          lines: { title: lineStyle({ position: "panel", size: 48 }), subtitle: lineStyle({ position: "panel", size: 32 }) },
          logoCorner: "top-right",
        }),
      },
    },
    {
      id: "full-bleed-bold",
      name: "Full-bleed bold",
      profile: {
        ...defaultThumbnailStyleProfile(),
        font: { kind: "bundled", id: "anton" },
        text: { fill: "#ffffff", accent: "#ffd400", outline: "#000000", outlineWidth: 4, shadow: true },
        reel: formatStyle({ lines: { title: lineStyle({ size: 92, sizeMode: "shrink-to-fit" }), subtitle: lineStyle({ size: 52 }) } }),
        vod: formatStyle({ lines: { title: lineStyle({ size: 92, sizeMode: "shrink-to-fit" }), subtitle: lineStyle({ size: 52 }) } }),
      },
    },
  ];
}

const HEX_COLOUR = /^#[0-9a-f]{6}$/i;

function colour(value: unknown, fallback: string): string {
  return typeof value === "string" && HEX_COLOUR.test(value.trim()) ? value.trim().toLowerCase() : fallback;
}

function integer(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function pathString(value: unknown, fallback: string | null): string | null {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function oneOf<T extends string>(value: unknown, choices: readonly T[], fallback: T): T {
  return typeof value === "string" && (choices as readonly string[]).includes(value) ? (value as T) : fallback;
}

function fontFrom(value: unknown, fallback: ThumbnailFont): ThumbnailFont {
  const row = asRecord(value);
  if (!row) return fallback;
  if (row.kind === "bundled" && isBundledFontId(row.id)) return { kind: "bundled", id: row.id };
  if (row.kind === "file") {
    const path = pathString(row.path, null);
    if (path) return { kind: "file", path };
  }
  return fallback;
}

function textFrom(value: unknown, fallback: ThumbnailTextStyle): ThumbnailTextStyle {
  const row = asRecord(value);
  if (!row) return fallback;
  return {
    fill: colour(row.fill, fallback.fill),
    accent: row.accent === null
      ? null
      : typeof row.accent === "string" && HEX_COLOUR.test(row.accent.trim())
        ? row.accent.trim().toLowerCase()
        : fallback.accent,
    outline: colour(row.outline, fallback.outline),
    outlineWidth: integer(row.outlineWidth, 0, 20, fallback.outlineWidth),
    shadow: boolean(row.shadow, fallback.shadow),
  };
}

function lineFrom(value: unknown, fallback: ThumbnailLineStyle): ThumbnailLineStyle {
  const row = asRecord(value);
  if (!row) return { ...fallback };
  return {
    show: boolean(row.show, fallback.show),
    position: oneOf(row.position, LINE_POSITIONS, fallback.position),
    sizeMode: oneOf(row.sizeMode, SIZE_MODES, fallback.sizeMode),
    size: integer(row.size, 8, 200, fallback.size),
  };
}

function logoFrom(value: unknown, fallback: ThumbnailLogoStyle): ThumbnailLogoStyle {
  const row = asRecord(value);
  if (!row) return { ...fallback };
  return {
    path: pathString(row.path, fallback.path),
    alwaysShow: boolean(row.alwaysShow, fallback.alwaysShow),
    corner: oneOf(row.corner, THUMBNAIL_CORNERS, fallback.corner),
    sizePercent: integer(row.sizePercent, 1, 100, fallback.sizePercent),
    opacity: integer(row.opacity, 0, 100, fallback.opacity),
    inset: integer(row.inset, 0, 400, fallback.inset),
  };
}

function fillFrom(value: unknown, fallback: PanelFill): PanelFill {
  const row = asRecord(value);
  if (!row) return { ...fallback };
  if (row.kind === "image") {
    const path = pathString(row.path, null);
    if (path) return { kind: "image", path };
    return { ...fallback };
  }
  if (row.kind === "color") return { kind: "color", color: colour(row.color, fallback.kind === "color" ? fallback.color : "#0b1220") };
  return { ...fallback };
}

function panelFrom(value: unknown, fallback: ThumbnailPanelStyle): ThumbnailPanelStyle {
  const row = asRecord(value);
  if (!row) {
    return { ...fallback, fill: { ...fallback.fill }, divider: { ...fallback.divider } };
  }
  const dividerRow = asRecord(row.divider);
  return {
    enabled: boolean(row.enabled, fallback.enabled),
    side: oneOf(row.side, PANEL_SIDES, fallback.side),
    fill: fillFrom(row.fill, fallback.fill),
    divider: {
      enabled: boolean(dividerRow?.enabled, fallback.divider.enabled),
      color: colour(dividerRow?.color, fallback.divider.color),
    },
  };
}

function formatFrom(value: unknown, fallback: ThumbnailFormatStyle): ThumbnailFormatStyle {
  const row = asRecord(value);
  if (!row) {
    return {
      panel: panelFrom(null, fallback.panel),
      lines: { title: { ...fallback.lines.title }, subtitle: { ...fallback.lines.subtitle } },
      logoCorner: fallback.logoCorner,
    };
  }
  const lines = asRecord(row.lines);
  return {
    panel: panelFrom(row.panel, fallback.panel),
    lines: {
      title: lineFrom(lines?.title, fallback.lines.title),
      subtitle: lineFrom(lines?.subtitle, fallback.lines.subtitle),
    },
    logoCorner: row.logoCorner === undefined
      ? fallback.logoCorner
      : row.logoCorner === null
        ? null
        : oneOf(row.logoCorner, THUMBNAIL_CORNERS, fallback.logoCorner ?? "top-right"),
  };
}

/**
 * Strict field-by-field rebuild. Unknown keys never survive because only the
 * named fields are read. Bad colours fall back, numbers clamp, and unknown
 * enum values use the base profile's value. The base is the current profile
 * when a patch arrives, `defaultThumbnailStyleProfile()` otherwise.
 */
export function sanitizeThumbnailStyleProfile(value: unknown, base: ThumbnailStyleProfile = defaultThumbnailStyleProfile()): ThumbnailStyleProfile {
  const row = asRecord(value);
  if (!row) return cloneProfile(base);
  return {
    version: THUMBNAIL_STYLE_VERSION,
    font: fontFrom(row.font, base.font),
    text: textFrom(row.text, base.text),
    logo: logoFrom(row.logo, base.logo),
    reel: formatFrom(row.reel, base.reel),
    vod: formatFrom(row.vod, base.vod),
  };
}

/** A null clears the profile; a missing key keeps what is saved. */
export function thumbnailStyleFromPatch(
  patch: unknown,
  current: ThumbnailStyleProfile | null,
): ThumbnailStyleProfile | null {
  if (patch === null) return null;
  if (patch === undefined) return current;
  return sanitizeThumbnailStyleProfile(patch, current ?? defaultThumbnailStyleProfile());
}

function cloneProfile(profile: ThumbnailStyleProfile): ThumbnailStyleProfile {
  return sanitizeThumbnailStyleProfile(profile, defaultThumbnailStyleProfile());
}
