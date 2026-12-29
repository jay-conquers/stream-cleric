/**
 * Where the bundled thumbnail fonts live, in development and in a packaged app.
 *
 * The files ship through `electron-builder.yml`'s `extraResources` as
 * `resources/bundled-fonts`. A dev checkout reads the source folder. The
 * licence files sit beside each font and the audit table is `FONTS.md`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundledFont, type BundledThumbnailFontId, type ThumbnailFont } from "../../shared/thumbnail-style";

/** The Electron bundle is CommonJS; vitest loads this file as TypeScript. */
function here(): string {
  if (typeof __dirname === "string") return __dirname;
  return path.dirname(fileURLToPath(import.meta.url));
}

function resourceRoot(): string | null {
  const resources = typeof process.resourcesPath === "string" ? process.resourcesPath : "";
  return resources ? path.join(resources, "bundled-fonts") : null;
}

function candidates(): string[] {
  return [
    resourceRoot(),
    path.resolve(here(), "bundled-fonts"),
    path.resolve(here(), "../../src/main/highlights/bundled-fonts"),
    path.resolve(process.cwd(), "src/main/highlights/bundled-fonts"),
  ].filter((item): item is string => Boolean(item));
}

/** The first bundled-font folder that exists, or null. */
export function bundledFontDir(): string | null {
  return candidates().find((dir) => fs.existsSync(dir)) ?? null;
}

/** The absolute file for a bundled font id, or null when the folder/file is missing. */
export function bundledFontPath(id: BundledThumbnailFontId): string | null {
  const dir = bundledFontDir();
  if (!dir) return null;
  const file = bundledFont(id).file;
  const full = path.join(dir, file);
  return fs.existsSync(full) ? full : null;
}

export interface ResolvedThumbnailFont {
  path: string;
  /** The unique CSS family alias the overlay page registers. */
  family: string;
  weight: number;
}

/**
 * Resolve a profile's font reference to a real file. A missing bundled file or
 * a missing user font is an honest error — the styled render must not quietly
 * draw with a different face.
 */
export function resolveThumbnailFont(font: ThumbnailFont): ResolvedThumbnailFont {
  if (font.kind === "bundled") {
    const file = bundledFontPath(font.id);
    if (!file) throw new Error(`The bundled font "${bundledFont(font.id).label}" is missing from this install.`);
    return { path: file, family: `scb-${font.id}`, weight: bundledFont(font.id).weight };
  }
  const trimmed = font.path.trim();
  if (!trimmed || !fs.existsSync(trimmed)) throw new Error("That thumbnail font file could not be found.");
  return { path: trimmed, family: "scb-user", weight: 400 };
}
