/**
 * The browser entry for the styled thumbnail overlay (#913, PR 1 of 2).
 *
 * This page is deliberately dumb. The main process hands it a request (the
 * style profile, the format, the two title lines, one registered font, and the
 * user images as data URLs). It registers the font, loads the images, asks
 * `buildOverlaySpec` for the ops using its own canvas measurement, draws the
 * ops, and returns a PNG data URL. Every decision lives in the shared spec.
 */

import { buildOverlaySpec, coverFitRect, type OverlayOp, type OverlaySpec } from "../shared/thumbnail-overlay-spec";
import type { ThumbnailFormat, ThumbnailStyleProfile } from "../shared/thumbnail-style";

export interface OverlayPageFont {
  family: string;
  weight: number;
  dataUrl: string;
}

export interface OverlayPageImage {
  path: string;
  dataUrl: string;
}

export interface OverlayPageRequest {
  profile: ThumbnailStyleProfile;
  format: ThumbnailFormat;
  line1: string;
  line2: string;
  font: OverlayPageFont;
  images: OverlayPageImage[];
  /**
   * A real run frame drawn under the ops, cover-fit to 1280×720 (#913 PR 2).
   * The generator never sets it; the designer's preview does.
   */
  background: OverlayPageImage | null;
}

declare global {
  interface Window {
    __scRenderOverlay?: (request: OverlayPageRequest) => Promise<string>;
  }
}

type Images = Map<string, HTMLImageElement>;

async function render(request: OverlayPageRequest): Promise<string> {
  const canvas = document.getElementById("thumb-overlay") as HTMLCanvasElement | null;
  if (!canvas) throw new Error("The thumbnail overlay canvas is missing.");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("The thumbnail overlay canvas could not be created.");

  const face = new FontFace(request.font.family, `url(${request.font.dataUrl})`, { weight: String(request.font.weight) });
  await face.load();
  document.fonts.add(face);
  await document.fonts.ready;

  const images: Images = new Map();
  for (const item of request.images) {
    if (images.has(item.path)) continue;
    const image = new Image();
    image.src = item.dataUrl;
    try {
      await image.decode();
    } catch {
      throw new Error("A thumbnail image could not be read.");
    }
    images.set(item.path, image);
  }

  const spec = buildOverlaySpec(request.profile, request.format, request.line1, request.line2, {
    measure: (text, _font, size) => {
      ctx.font = `${request.font.weight} ${size}px "${request.font.family}"`;
      return ctx.measureText(text).width;
    },
    imageSize: (path) => {
      const image = images.get(path);
      return image ? { width: image.naturalWidth, height: image.naturalHeight } : null;
    },
  });

  draw(ctx, spec, request.font, images, request.background);
  return canvas.toDataURL("image/png");
}

function draw(
  ctx: CanvasRenderingContext2D,
  spec: OverlaySpec,
  font: OverlayPageFont,
  images: Images,
  background: OverlayPageImage | null,
): void {
  ctx.save();
  ctx.clearRect(0, 0, spec.width, spec.height);
  if (background) {
    const image = images.get(background.path);
    if (!image) throw new Error("The preview frame was not loaded before drawing.");
    const crop = coverFitRect(image.naturalWidth, image.naturalHeight, { x: 0, y: 0, width: spec.width, height: spec.height });
    ctx.drawImage(image, crop.sx, crop.sy, crop.sw, crop.sh, crop.dx, crop.dy, crop.dw, crop.dh);
  }
  ctx.textBaseline = "top";
  for (const op of spec.ops) drawOp(ctx, op, font, images);
  ctx.restore();
}

function drawOp(ctx: CanvasRenderingContext2D, op: OverlayOp, font: OverlayPageFont, images: Images): void {
  ctx.globalAlpha = 1;
  ctx.shadowColor = "rgba(0, 0, 0, 0)";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  if (op.kind === "fill" || op.kind === "divider") {
    ctx.fillStyle = op.color;
    ctx.fillRect(op.rect.x, op.rect.y, op.rect.width, op.rect.height);
    return;
  }
  if (op.kind === "image" || op.kind === "logo") {
    const image = images.get(op.path);
    if (!image) throw new Error("A thumbnail image was not loaded before drawing.");
    ctx.globalAlpha = op.opacity;
    if (op.kind === "image" && op.crop) {
      ctx.drawImage(image, op.crop.sx, op.crop.sy, op.crop.sw, op.crop.sh, op.crop.dx, op.crop.dy, op.crop.dw, op.crop.dh);
    } else {
      ctx.drawImage(image, op.rect.x, op.rect.y, op.rect.width, op.rect.height);
    }
    ctx.globalAlpha = 1;
    return;
  }
  if (op.kind === "text") {
    // The panel-text lock (#929): clip to the panel rectangle before drawing,
    // so wrapped or nudged text can never spill onto the frame or divider.
    if (op.clip) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(op.clip.x, op.clip.y, op.clip.width, op.clip.height);
      ctx.clip();
    }
    ctx.font = `${font.weight} ${op.size}px "${font.family}"`;
    ctx.textAlign = op.align === "center" ? "center" : "left";
    const x = op.align === "center" ? op.rect.x + op.rect.width / 2 : op.rect.x;
    if (op.shadow) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.8)";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 3;
      ctx.shadowOffsetY = 3;
    }
    if (op.outlineWidth > 0) {
      ctx.lineWidth = op.outlineWidth;
      ctx.strokeStyle = op.outline;
      ctx.lineJoin = "round";
      for (const [index, line] of op.lines.entries()) ctx.strokeText(line, x, op.rect.y + index * op.lineHeight);
    }
    ctx.fillStyle = op.fill;
    for (const [index, line] of op.lines.entries()) ctx.fillText(line, x, op.rect.y + index * op.lineHeight);
    if (op.clip) ctx.restore();
  }
}

window.__scRenderOverlay = (request) => render(request);
