/**
 * Builds the document a package widget runs in. The package's JavaScript is
 * inlined as text. This file does not evaluate it.
 */

import fs from "node:fs";
import path from "node:path";
import { pathProblem } from "../shared/widget-package";
import { LAYOUT_VIDEO_BYTES } from "../shared/overlay-widgets";
import { stripWidgetCss, widgetBody, WIDGET_CSP } from "../shared/widget-sandbox";

const PACKAGE_ID = /^[a-z0-9][a-z0-9.-]{0,62}[a-z0-9]$/;
const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

const BOOTSTRAP = `<script>(function () {
  var blobs = Object.create(null);
  function rewrite(value) {
    if (typeof value === "string") return Object.prototype.hasOwnProperty.call(blobs, value) ? blobs[value] : value;
    if (!value || typeof value !== "object") return value;
    var out = Array.isArray(value) ? [] : {};
    for (var key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      out[key] = rewrite(value[key]);
    }
    return out;
  }
  function paintStyle() {
    var style = document.getElementById("widget-style");
    if (!style || !style.textContent) return;
    style.textContent = style.textContent.replace(/url\\("sc-asset:([^"]+)"\\)/g, function (_all, name) {
      return blobs[name] ? "url(\\"" + blobs[name] + "\\")" : "none";
    });
  }
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.v !== 1 || data.type !== "font-faces") return;
    event.stopImmediatePropagation();
    var faces = data.faces || [];
    var css = "";
    for (var i = 0; i < faces.length; i++) {
      var face = faces[i];
      if (!face || typeof face.family !== "string" || !face.bytes) continue;
      var url = URL.createObjectURL(new Blob([face.bytes], { type: typeof face.mime === "string" ? face.mime : "font/ttf" }));
      var quoted = '"' + face.family.replace(/[\\\\"{}]/g, "") + '"';
      css += '@font-face{font-family:' + quoted + ';src:url("' + url + '")}';
    }
    var node = document.getElementById("widget-fonts");
    if (!node) {
      node = document.createElement("style");
      node.id = "widget-fonts";
      if (document.head) document.head.appendChild(node);
    }
    node.textContent = css;
  }, true);
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.v !== 1 || typeof data.type !== "string") return;
    if (data.type === "asset-bytes") {
      event.stopImmediatePropagation();
      var files = data.files || [];
      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        if (!file || typeof file.name !== "string" || !file.bytes) continue;
        blobs[file.name] = URL.createObjectURL(new Blob([file.bytes], { type: typeof file.mime === "string" ? file.mime : "" }));
      }
      paintStyle();
      return;
    }
    if (data.type === "widget-load" || data.type === "widget-settings") {
      if (data.fieldData) data.fieldData = rewrite(data.fieldData);
      if (data.assets) data.assets = rewrite(data.assets);
    }
  });
})();</script>`;

export function widgetDocumentHeaders(): Record<string, string> {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": WIDGET_CSP,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  };
}

export function buildWidgetDocument(parts: { html: string; css: string; js: string }): string {
  const css = escapeStyle(stripWidgetCss(parts.css));
  const html = widgetBody(parts.html);
  const js = escapeScript(parts.js);
  return `<!doctype html><html><head><meta charset="utf-8"><style id="widget-style">${css}</style></head><body>${BOOTSTRAP}${html}<script>${js}</script></body></html>`;
}

export function readPackageBytes(dir: string, packageId: string, version: string, name: string): Buffer | null {
  const resolved = packageFile(dir, packageId, version, name);
  if (!resolved) return null;
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(resolved);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size <= 0 || stat.size > LAYOUT_VIDEO_BYTES) return null;
  return fs.readFileSync(resolved);
}

/** Overlay documents and assets. The path checks match `readPackageBytes`. */
export async function readPackageBytesAsync(dir: string, packageId: string, version: string, name: string): Promise<Buffer | null> {
  const resolved = packageFile(dir, packageId, version, name);
  if (!resolved) return null;
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(resolved);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size <= 0 || stat.size > LAYOUT_VIDEO_BYTES) return null;
  return fs.promises.readFile(resolved);
}

function packageFile(dir: string, packageId: string, version: string, name: string): string | null {
  if (!PACKAGE_ID.test(packageId) || !packageId.includes(".") || packageId.startsWith("builtin")) return null;
  if (!SEMVER.test(version)) return null;
  if (pathProblem(name)) return null;
  const root = path.resolve(dir, "widgets", packageId, version);
  const resolved = path.resolve(root, name);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return resolved;
}

export function assetMime(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "webp": return "image/webp";
    case "gif": return "image/gif";
    case "webm": return "video/webm";
    case "mp4": return "video/mp4";
    case "mp3": return "audio/mpeg";
    case "ogg": return "audio/ogg";
    case "wav": return "audio/wav";
    case "woff2": return "font/woff2";
    default: return "application/octet-stream";
  }
}

function escapeScript(source: string): string {
  return source.replace(/<\/(script)/gi, "<\\/$1");
}

function escapeStyle(source: string): string {
  return source.replace(/<\/(style)/gi, "<\\/$1");
}
