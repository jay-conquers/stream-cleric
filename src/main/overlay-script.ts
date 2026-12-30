/**
 * Builds the browser scripts the overlay pages inline.
 * The sources in src/overlay are type-checked. esbuild strips the types and
 * bundles the font helpers into each host page. Tokens such as scTokenMediaPath
 * stay in the bundle and are replaced with JSON literals for that request.
 * A packaged app has no sources and no esbuild. It reads dist/overlay, which
 * scripts/build.mjs writes, and still replaces the tokens at request time.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const OVERLAY_ENTRIES = ["alerts", "chat", "layout", "poll", "tts", "widget-bootstrap"] as const;
export type OverlayEntry = (typeof OVERLAY_ENTRIES)[number];

const cache = new Map<string, { stamp: string; code: string }>();

/**
 * The Electron bundle is CommonJS, where import.meta.url is empty.
 * __dirname is that bundle's directory (dist/main). Vitest loads this file
 * as TypeScript, so import.meta.url is src/main.
 */
function here(): string {
  if (typeof __dirname === "string") return __dirname;
  return path.dirname(fileURLToPath(import.meta.url));
}

function bundleRequire(): NodeRequire {
  const from = typeof __dirname === "string" ? path.join(__dirname, "index.cjs") : fileURLToPath(import.meta.url);
  return createRequire(from);
}

export function overlaySourcePath(entry: OverlayEntry): string | null {
  const file = `${entry}.ts`;
  const candidates = [
    path.resolve(here(), "../overlay", file),
    path.resolve(here(), "../../src/overlay", file),
  ];
  return candidates.find((item) => fs.existsSync(item)) ?? null;
}

function overlayDistFile(entry: OverlayEntry): string | null {
  const file = `${entry}.js`;
  const candidates = [
    path.resolve(here(), "../overlay", file),
    path.resolve(process.cwd(), "dist/overlay", file),
  ];
  return candidates.find((item) => fs.existsSync(item)) ?? null;
}

function stampOf(file: string): string {
  const dir = path.dirname(file);
  const extras = ["fonts.ts", "shoutout.ts", "alert-socket.ts", "poll-card.ts"]
    .map((name) => path.join(dir, name))
    .filter((item) => item !== file && fs.existsSync(item));
  const shared = ["clip-loudness.ts", "shoutout-box.ts", "presentation-lock.ts", "tts-card-style.ts", "poll-graph.ts", "media-ticket.ts"]
    .map((name) => path.resolve(dir, "../shared", name))
    .filter((item) => fs.existsSync(item));
  return [file, ...extras, ...shared].map((item) => `${item}:${fs.statSync(item).mtimeMs}`).join("|");
}

function stripSourceComments(code: string): string {
  return code.replace(/^[ \t]*\/\/.*\.ts[ \t]*\r?\n/gm, "");
}

/** esbuild wraps a bundle in an IIFE. The pages run as classic scripts, so the wrapper comes off. */
export function unwrapOverlayBundle(code: string): string {
  let trimmed = code.replace(/\s+$/, "");
  trimmed = trimmed.replace(/^"use strict";\n/, "");
  const open = "(() => {";
  const close = "})();";
  if (!trimmed.startsWith(open) || !trimmed.endsWith(close)) return `${trimmed}\n`;
  const inner = trimmed.slice(open.length, trimmed.length - close.length).replace(/^\n/, "").replace(/\n$/, "");
  return `${inner}\n`;
}

function bundleSource(entryFile: string): string {
  const esbuild = bundleRequire()("esbuild") as typeof import("esbuild");
  const result = esbuild.buildSync({
    entryPoints: [entryFile],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: false,
    treeShaking: false,
    legalComments: "none",
    write: false,
    logLevel: "silent",
  });
  const file = result.outputFiles[0];
  if (!file) throw new Error(`Overlay bundle for ${entryFile} was empty.`);
  return unwrapOverlayBundle(stripSourceComments(file.text));
}

/** Bundle any browser entry into the same IIFE shape overlay pages use. Sibling pages share this. */
export function bundleOverlaySource(entryFile: string): string {
  return bundleSource(entryFile);
}

export function overlayTemplate(entry: OverlayEntry): string {
  const source = overlaySourcePath(entry);
  if (source) {
    const stamp = stampOf(source);
    const hit = cache.get(entry);
    if (hit && hit.stamp === stamp) return hit.code;
    const code = bundleSource(source);
    cache.set(entry, { stamp, code });
    return code;
  }
  const dist = overlayDistFile(entry);
  if (!dist) throw new Error(`Overlay script ${entry} is not in dist/overlay.`);
  const hit = cache.get(`dist:${entry}`);
  if (hit) return hit.code;
  // The desktop build writes already-unwrapped templates. The tenant bot image
  // copies raw esbuild IIFE output, so unwrap it here too; unwrap is a no-op on
  // an already-unwrapped file.
  const code = unwrapOverlayBundle(fs.readFileSync(dist, "utf8"));
  cache.set(`dist:${entry}`, { stamp: "", code });
  return code;
}

export function renderOverlay(entry: OverlayEntry, tokens: Record<string, string> = {}): string {
  let code = overlayTemplate(entry);
  const names = Object.keys(tokens).sort((left, right) => right.length - left.length);
  for (const name of names) {
    const value = tokens[name];
    if (value === undefined) continue;
    code = code.replaceAll(name, value);
  }
  const left = code.match(/\bscToken[A-Za-z0-9]+\b/g);
  if (left) throw new Error(`Unresolved overlay token ${left[0] ?? ""} in ${entry}.`);
  return code;
}

export function writeOverlayTemplates(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const entry of OVERLAY_ENTRIES) {
    const source = overlaySourcePath(entry);
    if (!source) throw new Error(`Missing overlay source ${entry}.ts`);
    fs.writeFileSync(path.join(dir, `${entry}.js`), bundleSource(source));
  }
}
