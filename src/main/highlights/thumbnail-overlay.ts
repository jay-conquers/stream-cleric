/**
 * Profile-driven thumbnail composition (#913, PR 1 of 2).
 *
 * A profile renders a transparent 1280×720 overlay PNG in a hidden Electron
 * window, then ffmpeg composites it over the extracted frame. The page and
 * every drawing decision live elsewhere:
 *
 * - `src/shared/thumbnail-overlay-spec.ts` maps the profile to draw ops.
 * - `src/overlay/thumbnail-page.ts` runs the ops with real canvas measurement.
 * - This module supplies fonts/images and runs ffmpeg.
 *
 * A failure here is surfaced to the caller; there is no silent fall back to the
 * legacy recipe. `null` is the only profile state that chooses the legacy path.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { styledThumbnailArgs } from "../../shared/highlights-render";
import type { ThumbnailFormat, ThumbnailStyleProfile } from "../../shared/thumbnail-style";
import { resolveThumbnailFont } from "./bundled-fonts";
import type { MediaFailure, MediaRunner } from "./media";
import {
  runOverlayRender,
  type OverlayPageFont,
  type OverlayPageImage,
  type OverlayRenderRequest,
} from "./thumbnail-overlay-page";

/**
 * Something that can turn a profile and two lines into overlay PNG bytes.
 * The desktop app supplies a hidden-window page session from `src/main/index.ts`
 * (the one file allowed to import Electron); tests inject a real browser page.
 */
export interface ThumbnailOverlayRenderer {
  render(profile: ThumbnailStyleProfile, format: ThumbnailFormat, line1: string, line2: string): Promise<Uint8Array>;
  /**
   * The designer's preview (#913 PR 2): the same draw ops over a real run
   * frame. `backgroundFile` is a validated, run-scoped frame path. Optional so
   * the generator's existing fakes stay valid; the service refuses a preview
   * when the supplied renderer cannot do it.
   */
  renderPreview?(
    profile: ThumbnailStyleProfile,
    format: ThumbnailFormat,
    line1: string,
    line2: string,
    backgroundFile: string,
  ): Promise<Uint8Array>;
}

/** One loaded page that can evaluate scripts. Supplied by the Electron window owner. */
export interface OverlayPageSession {
  execute(script: string): Promise<unknown>;
  close?(): void;
}

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
};

function imageMime(file: string): string {
  return IMAGE_MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

async function fileDataUrl(file: string, mime: string): Promise<string> {
  const bytes = await fs.promises.readFile(file);
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

/** Build the exact request the page consumes; a missing font/image throws. */
export async function overlayRenderRequest(
  profile: ThumbnailStyleProfile,
  format: ThumbnailFormat,
  line1: string,
  line2: string,
  backgroundFile?: string | null,
): Promise<OverlayRenderRequest> {
  const resolved = resolveThumbnailFont(profile.font);
  const fontBytes = await fs.promises.readFile(resolved.path);
  // A user font changes bytes; a content hash keeps its alias from colliding
  // with a previously registered face of the same family.
  const family = resolved.family === "scb-user"
    ? `scb-user-${createHash("sha256").update(fontBytes).digest("hex").slice(0, 8)}`
    : resolved.family;
  const font: OverlayPageFont = {
    family,
    weight: resolved.weight,
    dataUrl: `data:font/ttf;base64,${fontBytes.toString("base64")}`,
  };

  const images: OverlayPageImage[] = [];
  const seen = new Set<string>();
  const add = async (file: string | null): Promise<void> => {
    if (!file || seen.has(file)) return;
    seen.add(file);
    images.push({ path: file, dataUrl: await fileDataUrl(file, imageMime(file)) });
  };
  const style = profile[format];
  if (style.panel.enabled && style.panel.fill.kind === "image") await add(style.panel.fill.path);
  await add(profile.logo.path);
  const background = backgroundFile
    ? (images.find((item) => item.path === backgroundFile) ?? (await fileImage(backgroundFile)))
    : null;
  if (background && !images.some((item) => item.path === background.path)) images.push(background);
  return { profile, format, line1, line2, font, images, background };
}

async function fileImage(file: string): Promise<OverlayPageImage> {
  return { path: file, dataUrl: await fileDataUrl(file, imageMime(file)) };
}

/**
 * Compose a renderer from a page opener. The opener is the only Electron-aware
 * part and lives in `src/main/index.ts`; tests pass a puppeteer-backed page.
 * The session is opened once and reused until it fails to open.
 */
export function createOverlayRenderer(open: () => Promise<OverlayPageSession>): ThumbnailOverlayRenderer {
  let pending: Promise<OverlayPageSession> | null = null;

  const page = (): Promise<OverlayPageSession> => {
    if (!pending) {
      pending = open().catch((err: unknown) => {
        pending = null;
        throw err;
      });
    }
    return pending;
  };

  return {
    async render(profile, format, line1, line2) {
      const request = await overlayRenderRequest(profile, format, line1, line2);
      const session = await page();
      return runOverlayRender((script) => session.execute(script), request);
    },
    async renderPreview(profile, format, line1, line2, backgroundFile) {
      const request = await overlayRenderRequest(profile, format, line1, line2, backgroundFile);
      const session = await page();
      return runOverlayRender((script) => session.execute(script), request);
    },
  };
}

/**
 * Render one styled thumbnail: ask the renderer for the overlay PNG, write it
 * to a private temp file, and run the compositing ffmpeg recipe that leaves
 * `thumbnailArgs` untouched.
 */
export async function renderStyledThumbnail(
  media: MediaRunner,
  source: string,
  midSec: number,
  out: string,
  renderer: ThumbnailOverlayRenderer,
  profile: ThumbnailStyleProfile,
  format: ThumbnailFormat,
  line1: string,
  line2: string,
  signal?: AbortSignal,
): Promise<{ ok: true } | MediaFailure> {
  const png = await renderer.render(profile, format, line1, line2);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cleric-thumb-overlay-"));
  const overlay = path.join(dir, "overlay.png");
  try {
    await fs.promises.writeFile(overlay, png, { mode: 0o600 });
    const result = await media.run("ffmpeg", styledThumbnailArgs(source, midSec, out, overlay), { signal });
    if (!result.ok) return result;
    if (result.code !== 0) return { ok: false, code: "exit", message: "The thumbnail could not be rendered." };
    return { ok: true };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
