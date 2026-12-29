/**
 * The canvas page that executes a thumbnail overlay draw-op spec (#913, PR 1
 * of 2). This module is Electron-free so both the desktop renderer and the
 * test harness can drive the exact same page.
 *
 * The page script is a sibling of the overlay page bundles: in development it
 * is built from `src/overlay/thumbnail-page.ts` with esbuild, and a packaged
 * app reads the copy `scripts/build.mjs` writes to `dist/overlay`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OVERLAY_HEIGHT, OVERLAY_WIDTH } from "../../shared/thumbnail-overlay-spec";
import type { ThumbnailFormat, ThumbnailStyleProfile } from "../../shared/thumbnail-style";
import { bundleOverlaySource } from "../overlay-script";

/** Run one script in the page and return its evaluated result. */
export type OverlayPageExecute = (script: string) => Promise<unknown>;

export interface OverlayPageFont {
  /** The unique family alias the page registers this face under. */
  family: string;
  weight: number;
  /** The font bytes as a `data:` URL. */
  dataUrl: string;
}

export interface OverlayPageImage {
  path: string;
  dataUrl: string;
}

export interface OverlayRenderRequest {
  profile: ThumbnailStyleProfile;
  format: ThumbnailFormat;
  line1: string;
  line2: string;
  font: OverlayPageFont;
  images: OverlayPageImage[];
  /** The real run frame under the ops, or null for the transparent generator overlay (#913 PR 2). */
  background: OverlayPageImage | null;
}

/**
 * The Electron bundle is CommonJS, where `import.meta.url` is empty.
 * `__dirname` is that bundle's directory (dist/main). Vitest loads this file
 * as TypeScript, so `import.meta.url` is src/main/highlights.
 */
function here(): string {
  if (typeof __dirname === "string") return __dirname;
  return path.dirname(fileURLToPath(import.meta.url));
}

function sourcePath(): string | null {
  const candidates = [
    path.resolve(here(), "../../overlay/thumbnail-page.ts"),
    path.resolve(here(), "../../src/overlay/thumbnail-page.ts"),
    path.resolve(process.cwd(), "src/overlay/thumbnail-page.ts"),
  ];
  return candidates.find((file) => fs.existsSync(file)) ?? null;
}

function distPath(): string | null {
  const candidates = [
    path.resolve(here(), "../overlay/thumbnail-page.js"),
    path.resolve(process.cwd(), "dist/overlay/thumbnail-page.js"),
  ];
  return candidates.find((file) => fs.existsSync(file)) ?? null;
}

let cached: string | null = null;

/** The IIFE page script. Dev builds it from source; a packaged app reads dist. */
export function thumbnailPageScript(): string {
  if (cached) return cached;
  const source = sourcePath();
  if (source) {
    cached = bundleOverlaySource(source);
    return cached;
  }
  const dist = distPath();
  if (!dist) throw new Error("The thumbnail overlay page script is not in dist/overlay.");
  cached = fs.readFileSync(dist, "utf8");
  return cached;
}

/** The complete page a hidden window or a test browser loads. */
export function thumbnailOverlayHtml(): string {
  return "<!doctype html><html><body style=\"margin:0;background:transparent\">"
    + `<canvas id="thumb-overlay" width="${OVERLAY_WIDTH}" height="${OVERLAY_HEIGHT}" style="display:block"></canvas>`
    + `<script>${thumbnailPageScript()}</script>`
    + "</body></html>";
}

/**
 * Ask the loaded page to register the font, load the images, build the spec
 * with its canvas measurement, draw it, and return the PNG bytes.
 *
 * A page that returns anything but a PNG data URL is a hard failure, never a
 * blank-overlay fallback.
 */
export async function runOverlayRender(execute: OverlayPageExecute, request: OverlayRenderRequest): Promise<Uint8Array> {
  const script = `window.__scRenderOverlay(${JSON.stringify(request)})`;
  const result = await execute(script);
  if (typeof result !== "string" || !result.startsWith("data:image/png;base64,")) {
    throw new Error("The thumbnail overlay did not render.");
  }
  return Buffer.from(result.slice("data:image/png;base64,".length), "base64");
}
