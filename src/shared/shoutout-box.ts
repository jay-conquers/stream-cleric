/**
 * Where a shoutout clip sits when the streamer has chosen a spot.
 * `default` leaves the overlay CSS alone: 640×420, centered, 12% from the top.
 */

export interface ClipBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ClipPlacement = { kind: "default" } | ({ kind: "box" } & ClipBox);

export type ClipPlacementPreset = "default" | "large" | "corner" | "full";

export const CLASSIC_SHOUTOUT_WIDTH = 640;
export const CLASSIC_SHOUTOUT_HEIGHT = 420;
/** The combined overlay page when the layout editor is off. */
export const DEFAULT_OVERLAY_WIDTH = 1920;
export const DEFAULT_OVERLAY_HEIGHT = 1080;

const MIN_EDGE = 16;
const MAX_CANVAS = 3840;

/** The built-in CSS spot, in pixels, for a canvas of this size. */
export function classicShoutoutBox(canvas: { width: number; height: number }): ClipBox {
  const width = CLASSIC_SHOUTOUT_WIDTH;
  const height = CLASSIC_SHOUTOUT_HEIGHT;
  return {
    x: Math.round(canvas.width / 2 - width / 2),
    y: Math.round(canvas.height * 0.12),
    width,
    height,
  };
}

/** Large centered, bottom-right corner, or the whole canvas. The name card keeps 84px. */
export function presetShoutoutBox(preset: Exclude<ClipPlacementPreset, "default">, canvas: { width: number; height: number }): ClipBox {
  const width = Math.max(1, Math.round(canvas.width));
  const height = Math.max(1, Math.round(canvas.height));
  if (preset === "full") return { x: 0, y: 0, width, height };
  const margin = Math.round(Math.min(width, height) * 0.03);
  const fraction = preset === "corner" ? 0.28 : 0.66;
  const boxWidth = Math.max(160, Math.round(width * fraction));
  const boxHeight = Math.round((boxWidth * 9) / 16) + 84;
  const raw =
    preset === "corner"
      ? { x: width - boxWidth - margin, y: height - boxHeight - margin, width: boxWidth, height: boxHeight }
      : {
          x: Math.round((width - boxWidth) / 2),
          y: Math.round((height - boxHeight) / 2),
          width: boxWidth,
          height: boxHeight,
        };
  return fitBox(raw, { width, height });
}

export function sameClipBox(left: ClipBox, right: ClipBox): boolean {
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;
}

/** Keep a typed box in the same range the layout editor allows for a widget. */
export function clampClipBox(box: ClipBox, canvas: { width: number; height: number }): ClipBox {
  const widthLimit = Math.max(MIN_EDGE, canvas.width * 2);
  const heightLimit = Math.max(MIN_EDGE, canvas.height * 2);
  const width = Math.min(widthLimit, Math.max(MIN_EDGE, Math.round(box.width)));
  const height = Math.min(heightLimit, Math.max(MIN_EDGE, Math.round(box.height)));
  return {
    x: Math.min(canvas.width * 2, Math.max(-canvas.width * 2, Math.round(box.x))),
    y: Math.min(canvas.height * 2, Math.max(-canvas.height * 2, Math.round(box.y))),
    width,
    height,
  };
}

export function readClipPlacement(value: unknown): ClipPlacement {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  if (!row || row.kind !== "box") return { kind: "default" };
  const box = readBox(row);
  return box ? { kind: "box", ...box } : { kind: "default" };
}

function fitBox(box: ClipBox, canvas: { width: number; height: number }): ClipBox {
  const width = Math.min(canvas.width, Math.max(MIN_EDGE, Math.round(box.width)));
  const height = Math.min(canvas.height, Math.max(MIN_EDGE, Math.round(box.height)));
  return {
    x: Math.min(Math.max(0, Math.round(box.x)), Math.max(0, canvas.width - width)),
    y: Math.min(Math.max(0, Math.round(box.y)), Math.max(0, canvas.height - height)),
    width,
    height,
  };
}

function readBox(row: Record<string, unknown>): ClipBox | null {
  const x = finite(row.x);
  const y = finite(row.y);
  const width = finite(row.width);
  const height = finite(row.height);
  if (x === null || y === null || width === null || height === null) return null;
  const limit = MAX_CANVAS * 2;
  if (width < MIN_EDGE || height < MIN_EDGE || width > limit || height > limit) return null;
  if (x < -limit || y < -limit || x > limit || y > limit) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function finite(value: unknown): number | null {
  const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(numeric) ? numeric : null;
}
