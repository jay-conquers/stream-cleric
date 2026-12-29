/**
 * Pure draw-op spec for the styled thumbnail overlay (#913, PR 1 of 2).
 *
 * This module turns one style profile plus a format and two title lines into
 * an ordered list of drawing operations with all geometry already computed.
 * It knows nothing about canvases or ffmpeg: the main process executes the
 * ops. `measure` is injected so wrapping and shrink-to-fit are pure and
 * testable with a stub; the real executor supplies a canvas measurement.
 *
 * Order is deliberate: panel fill, divider, text, logo. Later ops draw on top.
 */

import { THUMBNAIL_HEIGHT, THUMBNAIL_WIDTH } from "./highlights-render";
import {
  type ThumbnailFont,
  type ThumbnailFormat,
  type ThumbnailFormatStyle,
  type ThumbnailLineStyle,
  type ThumbnailStyleProfile,
  type ThumbnailTextStyle,
} from "./thumbnail-style";

export const OVERLAY_WIDTH = THUMBNAIL_WIDTH;
export const OVERLAY_HEIGHT = THUMBNAIL_HEIGHT;

export const TEXT_MARGIN = 64;
export const LINE_GAP = 12;
export const PANEL_SIDE_FRACTION = 0.38;
export const PANEL_BOTTOM_FRACTION = 0.34;
export const PANEL_PADDING = 48;
export const DIVIDER_THICKNESS = 6;
export const MIN_TEXT_SIZE = 12;
export const LINE_HEIGHT_RATIO = 1.2;

export interface OverlayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Canvas text width in pixels for one line at one size. */
export type MeasureText = (text: string, font: ThumbnailFont, size: number) => number;

/** Natural pixel size of a user image, or null when it cannot be read. */
export type ImageSize = (path: string) => { width: number; height: number } | null;

/** A source crop and destination rect for `drawImage`. */
export interface CoverFit {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export interface OverlayFillOp {
  kind: "fill";
  rect: OverlayRect;
  color: string;
}

export interface OverlayImageOp {
  kind: "image";
  rect: OverlayRect;
  path: string;
  opacity: number;
  /** Pre-computed cover crop when the image size was known; null means the executor computes it. */
  crop: CoverFit | null;
}

export interface OverlayDividerOp {
  kind: "divider";
  rect: OverlayRect;
  color: string;
}

export interface OverlayTextOp {
  kind: "text";
  lines: string[];
  /** Top edge of the first line; the executor draws with `textBaseline = "top"`. */
  rect: OverlayRect;
  font: ThumbnailFont;
  size: number;
  lineHeight: number;
  fill: string;
  outline: string;
  outlineWidth: number;
  shadow: boolean;
  align: "left" | "center";
}

export interface OverlayLogoOp {
  kind: "logo";
  rect: OverlayRect;
  path: string;
  opacity: number;
}

export type OverlayOp = OverlayFillOp | OverlayImageOp | OverlayDividerOp | OverlayTextOp | OverlayLogoOp;

export interface OverlaySpec {
  width: number;
  height: number;
  ops: OverlayOp[];
}

export interface BuildOverlayOptions {
  measure: MeasureText;
  imageSize?: ImageSize;
}

/**
 * The source crop and destination rect that fill `target` with `source`,
 * preserving aspect and cover-cropping the overflow. Both the panel image and
 * any future image fill use this.
 */
export function coverFitRect(imageWidth: number, imageHeight: number, target: OverlayRect): CoverFit {
  const iw = Math.max(1, imageWidth);
  const ih = Math.max(1, imageHeight);
  const scale = Math.max(target.width / iw, target.height / ih);
  const sw = Math.min(iw, target.width / scale);
  const sh = Math.min(ih, target.height / scale);
  return {
    sx: (iw - sw) / 2,
    sy: (ih - sh) / 2,
    sw,
    sh,
    dx: target.x,
    dy: target.y,
    dw: target.width,
    dh: target.height,
  };
}

export interface FittedLine {
  lines: string[];
  size: number;
  lineHeight: number;
}

/**
 * Fit one line into `maxWidth`.
 *
 * `fixed` keeps the configured size and word-wraps. `shrink-to-fit` lowers the
 * size until the whole line fits, then wraps at the minimum when it still does
 * not. An empty/whitespace line produces no draw op.
 */
export function fitText(text: string, font: ThumbnailFont, style: ThumbnailLineStyle, maxWidth: number, measure: MeasureText): FittedLine | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const lineHeight = (size: number): number => Math.max(1, Math.round(size * LINE_HEIGHT_RATIO));
  if (style.sizeMode === "fixed") {
    const size = clampSize(style.size);
    return { lines: wrapText(trimmed, font, size, maxWidth, measure), size, lineHeight: lineHeight(size) };
  }
  let size = clampSize(style.size);
  while (size > MIN_TEXT_SIZE && measure(trimmed, font, size) > maxWidth) size -= 1;
  const width = measure(trimmed, font, size);
  if (width <= maxWidth) return { lines: [trimmed], size, lineHeight: lineHeight(size) };
  return { lines: wrapText(trimmed, font, size, maxWidth, measure), size, lineHeight: lineHeight(size) };
}

/** Greedy word wrap. One over-wide word stays whole rather than being split mid-word. */
export function wrapText(text: string, font: ThumbnailFont, size: number, maxWidth: number, measure: MeasureText): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0] ?? "";
  for (const word of words.slice(1)) {
    const candidate = `${current} ${word}`;
    if (measure(candidate, font, size) <= maxWidth) current = candidate;
    else {
      lines.push(current);
      current = word;
    }
  }
  lines.push(current);
  return lines;
}

function clampSize(value: number): number {
  if (!Number.isFinite(value)) return MIN_TEXT_SIZE;
  return Math.min(200, Math.max(MIN_TEXT_SIZE, Math.round(value)));
}

interface VisibleLine {
  role: "title" | "subtitle";
  text: string;
  style: ThumbnailLineStyle;
  fitted: FittedLine;
}

/** Build the complete overlay spec for one thumbnail. */
export function buildOverlaySpec(
  profile: ThumbnailStyleProfile,
  format: ThumbnailFormat,
  line1: string,
  line2: string,
  options: BuildOverlayOptions,
): OverlaySpec {
  const style = profile[format];
  const panelRect = panelEnabled(style) ? panelRectangle(style) : null;
  const inner = panelRect ? panelInnerRect(panelRect, style) : null;
  const ops: OverlayOp[] = [];

  if (panelRect) {
    ops.push(panelFillOp(style, panelRect, options.imageSize));
    if (style.panel.divider.enabled) ops.push(dividerOp(style, panelRect));
  }

  const visible: VisibleLine[] = [];
  for (const [role, text, lineStyle] of [
    ["title", line1, style.lines.title],
    ["subtitle", line2, style.lines.subtitle],
  ] as const) {
    if (!lineStyle.show) continue;
    // A line that sits in the panel is fitted to the panel's inner width; a
    // line outside it uses the full text column. Both can coexist.
    const inPanel = lineStyle.position === "panel" && inner !== null;
    const fitWidth = inPanel ? inner.width : OVERLAY_WIDTH - TEXT_MARGIN * 2;
    const fitted = fitText(text, profile.font, lineStyle, fitWidth, options.measure);
    if (fitted) visible.push({ role, text, style: lineStyle, fitted });
  }

  ops.push(...textOps(profile.font, profile.text, visible, panelRect, inner));
  const logoOp = buildLogoOp(profile, format, options.imageSize);
  if (logoOp) ops.push(logoOp);

  return { width: OVERLAY_WIDTH, height: OVERLAY_HEIGHT, ops };
}

function panelEnabled(style: ThumbnailFormatStyle): boolean {
  return style.panel.enabled;
}

export function panelRectangle(style: ThumbnailFormatStyle): OverlayRect {
  if (style.panel.side === "bottom") {
    const height = Math.round(OVERLAY_HEIGHT * PANEL_BOTTOM_FRACTION);
    return { x: 0, y: OVERLAY_HEIGHT - height, width: OVERLAY_WIDTH, height };
  }
  const width = Math.round(OVERLAY_WIDTH * PANEL_SIDE_FRACTION);
  return { x: style.panel.side === "right" ? OVERLAY_WIDTH - width : 0, y: 0, width, height: OVERLAY_HEIGHT };
}

function panelInnerRect(panel: OverlayRect, style: ThumbnailFormatStyle): OverlayRect {
  const pad = PANEL_PADDING;
  if (style.panel.side === "bottom") {
    return { x: pad, y: panel.y + pad, width: panel.width - pad * 2, height: panel.height - pad * 2 };
  }
  return { x: panel.x + pad, y: pad, width: panel.width - pad * 2, height: panel.height - pad * 2 };
}

function panelFillOp(style: ThumbnailFormatStyle, rect: OverlayRect, imageSize?: ImageSize): OverlayFillOp | OverlayImageOp {
  const fill = style.panel.fill;
  if (fill.kind === "image") {
    const natural = imageSize?.(fill.path) ?? null;
    return {
      kind: "image",
      rect,
      path: fill.path,
      opacity: 1,
      crop: natural ? coverFitRect(natural.width, natural.height, rect) : null,
    };
  }
  return { kind: "fill", rect, color: fill.color };
}

function dividerOp(style: ThumbnailFormatStyle, panel: OverlayRect): OverlayDividerOp {
  const t = DIVIDER_THICKNESS;
  if (style.panel.side === "left") {
    return { kind: "divider", rect: { x: panel.width - t, y: 0, width: t, height: OVERLAY_HEIGHT }, color: style.panel.divider.color };
  }
  if (style.panel.side === "right") {
    return { kind: "divider", rect: { x: panel.x, y: 0, width: t, height: OVERLAY_HEIGHT }, color: style.panel.divider.color };
  }
  return { kind: "divider", rect: { x: 0, y: panel.y, width: OVERLAY_WIDTH, height: t }, color: style.panel.divider.color };
}

function textOps(
  font: ThumbnailFont,
  text: ThumbnailTextStyle,
  visible: readonly VisibleLine[],
  panel: OverlayRect | null,
  inner: OverlayRect | null,
): OverlayTextOp[] {
  const panelLines: VisibleLine[] = [];
  const bottom: VisibleLine[] = [];
  const top: VisibleLine[] = [];
  for (const line of visible) {
    if (line.style.position === "panel" && panel && inner) panelLines.push(line);
    else if (line.style.position === "top") top.push(line);
    else bottom.push(line);
  }

  const ops: OverlayTextOp[] = [];
  if (panelLines.length > 0 && inner) {
    ops.push(...stackOps(font, text, panelLines, inner.x, inner.y, inner.width));
  }
  if (bottom.length > 0) {
    const total = bottom.reduce((sum, line) => sum + line.fitted.lines.length * line.fitted.lineHeight, 0)
      + LINE_GAP * Math.max(0, bottom.length - 1);
    const startY = OVERLAY_HEIGHT - TEXT_MARGIN - total;
    ops.push(...stackOps(font, text, bottom, TEXT_MARGIN, startY, OVERLAY_WIDTH - TEXT_MARGIN * 2));
  }
  if (top.length > 0) {
    ops.push(...stackOps(font, text, top, TEXT_MARGIN, TEXT_MARGIN, OVERLAY_WIDTH - TEXT_MARGIN * 2));
  }
  return ops;
}

function stackOps(
  font: ThumbnailFont,
  text: ThumbnailTextStyle,
  lines: readonly VisibleLine[],
  x: number,
  startY: number,
  width: number,
): OverlayTextOp[] {
  const ops: OverlayTextOp[] = [];
  let y = startY;
  for (const line of lines) {
    const height = line.fitted.lines.length * line.fitted.lineHeight;
    ops.push({
      kind: "text",
      lines: line.fitted.lines,
      rect: { x, y, width, height },
      font,
      size: line.fitted.size,
      lineHeight: line.fitted.lineHeight,
      fill: line.role === "subtitle" && text.accent ? text.accent : text.fill,
      outline: text.outline,
      outlineWidth: text.outlineWidth,
      shadow: text.shadow,
      align: "left",
    });
    y += height + LINE_GAP;
  }
  return ops;
}

function buildLogoOp(profile: ThumbnailStyleProfile, format: ThumbnailFormat, imageSize?: ImageSize): OverlayLogoOp | null {
  // The always-show toggle is a runtime gate in v1: a saved logo whose toggle
  // is off produces no logo op, for both formats.
  if (!profile.logo.alwaysShow) return null;
  const path = profile.logo.path;
  if (!path) return null;
  const corner = profile[format].logoCorner ?? profile.logo.corner;
  const inset = profile.logo.inset;
  const availableWidth = Math.max(1, OVERLAY_WIDTH - inset * 2);
  const availableHeight = Math.max(1, OVERLAY_HEIGHT - inset * 2);
  let width = Math.max(1, Math.round((OVERLAY_WIDTH * profile.logo.sizePercent) / 100));
  const natural = imageSize?.(path) ?? null;
  let height = natural && natural.width > 0 ? Math.max(1, Math.round((width * natural.height) / natural.width)) : width;
  const scale = Math.min(1, availableWidth / width, availableHeight / height);
  width = Math.max(1, Math.round(width * scale));
  height = Math.max(1, Math.round(height * scale));
  const x = corner.endsWith("right") ? OVERLAY_WIDTH - inset - width : inset;
  const y = corner.startsWith("bottom") ? OVERLAY_HEIGHT - inset - height : inset;
  return {
    kind: "logo",
    rect: { x: Math.max(0, x), y: Math.max(0, y), width, height },
    path,
    opacity: Math.max(0, Math.min(1, profile.logo.opacity / 100)),
  };
}
