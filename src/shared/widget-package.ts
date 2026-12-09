/**
 * Widget and layout package rules. This module reads text and refuses bad
 * packages. It does not run package JavaScript, open a frame, or touch disk.
 */

import { FONT_ID, type FontFormat } from "./font-file";
import { packagePermissionAllowed } from "./live-package";
import { jsonObject } from "./record";
import { SPDX_LICENSE_IDS } from "./spdx-licenses";
import {
  BUILTIN_WIDGET_TYPES,
  MAX_CANVAS,
  MAX_PACKAGE_WIDGETS,
  MAX_WIDGETS,
  MIN_CANVAS,
  SETTINGS_LIMIT,
} from "./overlay-layout";
import { LAYOUT_AUDIO_BYTES, LAYOUT_IMAGE_BYTES, LAYOUT_VIDEO_BYTES } from "./overlay-widgets";

export const WIDGET_ZIP_BYTES = 8 * 1024 * 1024;
export const WIDGET_UNPACKED_BYTES = 16 * 1024 * 1024;
export const LAYOUT_ZIP_BYTES = 32 * 1024 * 1024;
export const LAYOUT_UNPACKED_BYTES = 64 * 1024 * 1024;
export const PACKAGE_FILE_CAP = 40;
export const LAYOUT_FILE_CAP = 200;
export const PACKAGE_FONT_BYTES = 2 * 1024 * 1024;
export const PACKAGE_FIELD_CAP = 40;

export const PACKAGE_INERT_NOTE = "This package runs in a sandbox on the overlay. It cannot reach the network, other widgets, or files on this computer.";
export const LAYOUT_IMPORT_NOTE = "Chat keeps a preset only when this installation already has it. Otherwise it uses default. Speech uses this installation's voice settings. The imported position is kept. Package code runs only in its sandbox.";

const PACKAGE_ID = /^[a-z0-9][a-z0-9.-]{0,62}[a-z0-9]$/;
const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FIELD_ID = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const MEDIA_ID = /^[a-f0-9]{16,64}$/;
const COLOR = /^#[0-9a-f]{6}$/;
const EXTENSIONS = new Set(["json", "html", "css", "js", "png", "jpg", "jpeg", "webp", "gif", "webm", "mp4", "mp3", "ogg", "wav", "woff2"]);
const FIELD_TYPES = new Set(["text", "textarea", "number", "slider", "checkbox", "dropdown", "color", "image", "sound", "video", "button"]);
const BUILTINS = new Set<string>(BUILTIN_WIDGET_TYPES);
const MEDIA_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif", "webm", "mp4", "mp3", "ogg", "wav"]);

export interface PackageField {
  id: string;
  type: "text" | "textarea" | "number" | "slider" | "checkbox" | "dropdown" | "color" | "image" | "sound" | "video" | "button";
  label: string;
  group: string;
  default?: string | number | boolean;
  maxLength?: number;
  min?: number;
  max?: number;
  step?: number;
  options?: { id: string; label: string }[];
}

export interface WidgetManifest {
  id: string;
  name: string;
  version: string;
  minApp: string;
  api: 1;
  license: string;
  author: string;
  attribution: string;
  homepage: string;
  entry: { html: string; css: string; js: string };
  fields: PackageField[];
  permissions: string[];
  assets: string[];
  /** Family names from the streamer's library. At most eight, each at most 80 characters. */
  fonts: string[];
}

export interface InstalledPackageSummary {
  id: string;
  version: string;
  name: string;
  license: string;
  author: string;
  attribution: string;
  homepage: string;
  permissions: string[];
  fields: PackageField[];
}

export interface PackageConfirmView {
  token: string;
  kind: "widget" | "layout";
  name: string;
  id: string;
  version: string;
  author: string;
  license: string;
  licenseLabel: string;
  attribution: string;
  homepage: string;
  permissions: string[];
  files: string[];
  sha256: string;
  note: string;
  needsLicenseAck: boolean;
  /** Share sentences for bundled layout fonts, and package font sentences. */
  fontNotes?: string[];
}

export interface WidgetFileCheck {
  kind: "widget";
  manifest: WidgetManifest;
  files: string[];
  needsLicenseAck: boolean;
}

export interface LayoutFontRecord {
  id: string;
  family: string;
  /** Empty when the export recorded the name and left the bytes out. */
  format: FontFormat | "";
  sha256: string;
}

export interface LayoutFileCheck {
  kind: "layout";
  name: string;
  license: string;
  author: string;
  attribution: string;
  homepage: string;
  width: number;
  height: number;
  widgets: Record<string, unknown>[];
  packages: { id: string; version: string; manifest: WidgetManifest }[];
  fonts: LayoutFontRecord[];
  files: string[];
  needsLicenseAck: boolean;
}

const LAYOUT_FONT_PATH = /^fonts\/([a-f0-9]{32})\.(ttf|otf|woff|woff2)$/;

/** A layout zip may carry `fonts/<id>.<ext>`. A package asset may not use this name to enter the shared library. */
export function layoutFontPath(name: string): { id: string; format: FontFormat } | null {
  const match = LAYOUT_FONT_PATH.exec(name);
  const format = match?.[2];
  if (!match?.[1] || (format !== "ttf" && format !== "otf" && format !== "woff" && format !== "woff2")) return null;
  return { id: match[1], format };
}

export function archiveExtensionProblem(name: string): string | null {
  if (layoutFontPath(name)) return null;
  return extensionProblem(name);
}

export type PackageFileCheck = WidgetFileCheck | LayoutFileCheck;

export function licenseLabel(license: string): string {
  return license ? license : "No license declared";
}

export function pathProblem(name: string): string | null {
  if (!name || name.includes("\0")) return "That path is empty.";
  if (name.includes("\\")) return `That path contains a backslash: ${name}.`;
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return `That path is absolute: ${name}.`;
  const parts = name.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return `That path leaves the package: ${name}.`;
  if (name.length > 200) return `That path is too long: ${name}.`;
  return null;
}

export function extensionProblem(name: string): string | null {
  const base = name.split("/").pop() ?? "";
  if (base.startsWith(".")) return `That file is hidden: ${base}.`;
  const parts = base.split(".");
  if (parts.length < 2 || parts.some((part) => part.length === 0)) return `That file has an extra extension: ${base}.`;
  if (parts.length !== 2) return `That file has an extra extension: ${base}.`;
  const ext = parts[1].toLowerCase();
  if (ext === "svg") return "SVG files are refused.";
  if (!EXTENSIONS.has(ext)) return `That file type is not allowed: ${ext}.`;
  return null;
}

export function httpsUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "That URL is not https.";
  }
  if (url.username || url.password) return "That URL contains a username.";
  if (url.protocol !== "https:" || !url.hostname) return "That URL is not https.";
  return null;
}

export function sha256Problem(value: string): string | null {
  return /^[a-f0-9]{64}$/.test(value.trim().toLowerCase()) ? null : "That sha256 is not 64 hex characters.";
}

export function compareSemver(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) === (b[i] ?? 0)) continue;
    return (a[i] ?? 0) < (b[i] ?? 0) ? -1 : 1;
  }
  return 0;
}

export function stripComments(source: string, kind: "js" | "css" | "html"): string {
  if (kind === "html") return source.replace(/<!--[\s\S]*?-->/g, " ");
  if (kind === "css") return source.replace(/\/\*[\s\S]*?\*\//g, " ");
  return stripJsComments(source);
}

export function remoteAddressProblem(name: string, source: string, kind: "js" | "css" | "html"): string | null {
  return /https?:/i.test(stripComments(source, kind)) ? `That package contains a remote address in ${name}.` : null;
}

export function checkPackageFiles(
  files: ReadonlyMap<string, Buffer>,
  appVersion: string,
  expectedKind: "widget" | "layout" | "auto",
): PackageFileCheck {
  const manifestBytes = files.get("manifest.json");
  if (!manifestBytes) throw new Error("That package has no manifest.json.");
  const manifest = parseJson(manifestBytes, "manifest.json");
  const format = manifest.format;
  if (format !== "stream-cleric.widget" && format !== "stream-cleric.layout") {
    throw new Error(`That format is not supported: ${shown(format)}.`);
  }
  if (expectedKind === "widget" && format !== "stream-cleric.widget") throw new Error("That file is a layout package, not a widget.");
  if (expectedKind === "layout" && format !== "stream-cleric.layout") throw new Error("That file is a widget package, not a layout.");
  if (format === "stream-cleric.widget") return checkWidgetMap(files, appVersion, true);
  return checkLayoutMap(files, appVersion);
}

export function packageManifest(value: unknown, appVersion: string): WidgetManifest | null {
  const row = jsonObject(value);
  if (!row) return null;
  try {
    return widgetManifest(row, appVersion);
  } catch {
    return null;
  }
}

export function summarizeManifest(value: unknown, appVersion: string): InstalledPackageSummary | null {
  const manifest = packageManifest(value, appVersion);
  if (!manifest) return null;
  try {
    return {
      id: manifest.id,
      version: manifest.version,
      name: manifest.name,
      license: manifest.license,
      author: manifest.author,
      attribution: manifest.attribution,
      homepage: manifest.homepage,
      permissions: manifest.permissions,
      fields: manifest.fields,
    };
  } catch {
    return null;
  }
}

export function fieldDefaults(fields: readonly PackageField[], version: string): Record<string, unknown> {
  return applyFieldSettings(fields, {}, version);
}

export function applyFieldSettings(
  fields: readonly PackageField[],
  values: Record<string, unknown>,
  version: string,
): Record<string, unknown> {
  const settings: Record<string, unknown> = { packageVersion: version };
  for (const field of fields) {
    if (field.type === "button") continue;
    const has = Object.prototype.hasOwnProperty.call(values, field.id);
    settings[field.id] = clampField(field, has ? values[field.id] : field.default);
  }
  const size = new TextEncoder().encode(JSON.stringify(settings)).length;
  if (size > SETTINGS_LIMIT) throw new Error(`Those settings are ${size} bytes. The limit is ${SETTINGS_LIMIT} bytes.`);
  return settings;
}

export function fileByteProblem(name: string, size: number): string | null {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const image = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
  if (image.has(ext) && size > LAYOUT_IMAGE_BYTES) return `That image is ${size} bytes. The limit is ${LAYOUT_IMAGE_BYTES} bytes.`;
  if ((ext === "webm" || ext === "mp4") && size > LAYOUT_VIDEO_BYTES) return `That video is ${size} bytes. The limit is ${LAYOUT_VIDEO_BYTES} bytes.`;
  if ((ext === "mp3" || ext === "ogg" || ext === "wav") && size > LAYOUT_AUDIO_BYTES) return `That audio is ${size} bytes. The limit is ${LAYOUT_AUDIO_BYTES} bytes.`;
  if (ext === "woff2" && size > PACKAGE_FONT_BYTES) return `That font is ${size} bytes. The limit is ${PACKAGE_FONT_BYTES} bytes.`;
  return null;
}

function checkWidgetMap(files: ReadonlyMap<string, Buffer>, appVersion: string, topLevel: boolean): WidgetFileCheck {
  if (topLevel) assertArchiveCaps(files, WIDGET_UNPACKED_BYTES, PACKAGE_FILE_CAP);
  const manifest = widgetManifest(parseJson(required(files, "manifest.json"), "manifest.json"), appVersion);
  const expected = new Set<string>(["manifest.json", manifest.entry.html, manifest.entry.css, manifest.entry.js, ...manifest.assets]);
  if (files.has("instance.json")) expected.add("instance.json");
  for (const name of files.keys()) {
    if (name.startsWith("media/") && mediaName(name)) expected.add(name);
  }
  for (const name of files.keys()) {
    if (!expected.has(name)) throw new Error(`That package contains an unexpected file: ${name}.`);
    const size = fileByteProblem(name, files.get(name)?.length ?? 0);
    if (size) throw new Error(size);
  }
  for (const name of manifest.assets) {
    if (!files.has(name)) throw new Error(`The manifest lists ${name}, and that file is not in the package.`);
  }
  for (const name of [manifest.entry.html, manifest.entry.css, manifest.entry.js]) {
    if (!files.has(name)) throw new Error(`That package is missing ${name}.`);
  }
  scanSources(files);
  if (files.has("instance.json")) parseJson(required(files, "instance.json"), "instance.json");
  return {
    kind: "widget",
    manifest,
    files: [...files.keys()].sort(),
    needsLicenseAck: manifest.license === "",
  };
}

function checkLayoutMap(files: ReadonlyMap<string, Buffer>, appVersion: string): LayoutFileCheck {
  assertArchiveCaps(files, LAYOUT_UNPACKED_BYTES, LAYOUT_FILE_CAP);
  const row = parseJson(required(files, "manifest.json"), "manifest.json");
  requireFormatVersion(row.formatVersion);
  const name = plainText(row.name, "name");
  const fonts = layoutFontsOf(row.fonts);
  const declaredFonts = new Set(fonts.filter((font) => font.format).map((font) => `fonts/${font.id}.${font.format}`));
  const license = licenseId(row.license);
  const author = plainText(row.author, "author");
  const attribution = plainText(row.attribution, "attribution");
  const homepage = row.homepage === undefined ? "" : homepageOf(row.homepage);
  const width = canvasEdge(row.width, "width");
  const height = canvasEdge(row.height, "height");
  if (!Array.isArray(row.widgets)) throw new Error("widgets must be a list.");
  if (row.widgets.length > MAX_WIDGETS) throw new Error(`That layout has ${row.widgets.length} widgets. The limit is ${MAX_WIDGETS}.`);

  const groups = new Map<string, Map<string, Buffer>>();
  for (const fileName of files.keys()) {
    if (fileName === "manifest.json") continue;
    const packed = packedPackage(fileName);
    if (packed) {
      const key = `${packed.id}/${packed.version}`;
      const group = groups.get(key) ?? new Map<string, Buffer>();
      group.set(packed.rest, required(files, fileName));
      groups.set(key, group);
      continue;
    }
    if (mediaName(fileName)) {
      const size = fileByteProblem(fileName, files.get(fileName)?.length ?? 0);
      if (size) throw new Error(size);
      continue;
    }
    if (layoutFontPath(fileName)) {
      if (!declaredFonts.has(fileName)) throw new Error(`That layout contains an unexpected file: ${fileName}.`);
      const size = files.get(fileName)?.length ?? 0;
      if (size > PACKAGE_FONT_BYTES) throw new Error(`That font is ${size} bytes. The limit is ${PACKAGE_FONT_BYTES} bytes.`);
      continue;
    }
    throw new Error(`That layout contains an unexpected file: ${fileName}.`);
  }

  const packages: { id: string; version: string; manifest: WidgetManifest }[] = [];
  let needsLicenseAck = license === "";
  for (const [key, group] of groups) {
    const [id, version] = key.split("/");
    if (!id || !version) throw new Error(`That package path is not allowed: ${key}.`);
    const checked = checkWidgetMap(group, appVersion, false);
    if (checked.manifest.id !== id || checked.manifest.version !== version) {
      throw new Error(`That package path does not match its manifest: ${key}.`);
    }
    if (group.size > PACKAGE_FILE_CAP) throw new Error(`That package has ${group.size} files. The limit is ${PACKAGE_FILE_CAP}.`);
    let unpacked = 0;
    for (const bytes of group.values()) unpacked += bytes.length;
    if (unpacked > WIDGET_UNPACKED_BYTES) throw new Error(`That package unpacks to ${unpacked} bytes. The limit is ${WIDGET_UNPACKED_BYTES} bytes.`);
    if (checked.needsLicenseAck) needsLicenseAck = true;
    packages.push({ id, version, manifest: checked.manifest });
  }

  const widgets = row.widgets.map((item) => layoutWidget(item, packages));
  const packageCount = widgets.filter((widget) => widget.packageId).length;
  if (packageCount > MAX_PACKAGE_WIDGETS) throw new Error(`That layout has ${packageCount} package widgets. The limit is ${MAX_PACKAGE_WIDGETS}.`);
  const singletons = new Map<string, number>();
  for (const widget of widgets) {
    if (!BUILTINS.has(String(widget.type)) || !["builtin.chat", "builtin.alerts", "builtin.speech", "builtin.shoutout"].includes(String(widget.type))) continue;
    singletons.set(String(widget.type), (singletons.get(String(widget.type)) ?? 0) + 1);
  }
  for (const [type, count] of singletons) {
    if (count > 1) throw new Error(`That layout has more than one ${type} widget.`);
  }
  return {
    kind: "layout",
    name,
    license,
    author,
    attribution,
    homepage,
    width,
    height,
    widgets,
    packages,
    fonts,
    files: [...files.keys()].sort(),
    needsLicenseAck,
  };
}

function layoutWidget(value: unknown, packages: { id: string; version: string }[]): Record<string, unknown> {
  const row = jsonObject(value);
  if (!row) throw new Error("That layout widget is not an object.");
  const type = typeof row.type === "string" ? row.type.trim().toLowerCase() : "";
  if (!type) throw new Error("That widget is missing a type.");
  const id = typeof row.id === "string" ? row.id.trim().toLowerCase() : "";
  if (!UUID.test(id)) throw new Error("That widget id is not a UUID.");
  const settings = jsonObject(row.settings) ?? {};
  const size = new TextEncoder().encode(JSON.stringify(settings)).length;
  if (size > SETTINGS_LIMIT) throw new Error(`Those settings are ${size} bytes. The limit is ${SETTINGS_LIMIT} bytes.`);
  if (BUILTINS.has(type)) {
    if (row.packageId !== null && row.packageId !== undefined) throw new Error("A built-in widget cannot name a package.");
    return { ...row, id, type, packageId: null, settings };
  }
  const packageId = typeof row.packageId === "string" ? row.packageId.trim().toLowerCase() : "";
  if (!packageId) throw new Error(`That widget does not name a package: ${type}.`);
  if (packageIdProblem(packageId)) throw new Error(`That package id is not allowed: ${packageId}.`);
  if (packageId !== type) throw new Error(`That widget type does not match its package: ${type}.`);
  const version = typeof settings.packageVersion === "string" ? settings.packageVersion : "";
  const matches = packages.filter((item) => item.id === packageId);
  const chosen = version ? matches.find((item) => item.version === version) : matches.length === 1 ? matches[0] : undefined;
  if (!chosen) {
    throw new Error(version
      ? `That widget names ${packageId} ${version}, and that package is not in the layout.`
      : `That widget does not say which version of ${packageId} it uses.`);
  }
  return { ...row, id, type, packageId, settings: { ...settings, packageVersion: chosen.version } };
}

function widgetManifest(row: Record<string, unknown>, appVersion: string): WidgetManifest {
  requireFormatVersion(row.formatVersion);
  if (row.format !== "stream-cleric.widget") throw new Error(`That format is not supported: ${shown(row.format)}.`);
  const id = typeof row.id === "string" ? row.id.trim().toLowerCase() : "";
  if (packageIdProblem(id)) throw new Error(`That package id is not allowed: ${id || shown(row.id)}.`);
  const version = semverText(row.version, "version");
  const minApp = semverText(row.minApp, "minApp");
  semverText(appVersion, "app");
  if (compareSemver(minApp, appVersion) > 0) throw new Error(`This build is ${appVersion}. That package needs ${minApp}.`);
  if (row.api !== 1) throw new Error(`api ${shown(row.api)} is not supported.`);
  const entry = jsonObject(row.entry);
  if (!entry) throw new Error("That package is missing its entry files.");
  return {
    id,
    name: plainText(row.name, "name"),
    version,
    minApp,
    api: 1,
    license: licenseId(row.license),
    author: plainText(row.author, "author"),
    attribution: plainText(row.attribution, "attribution"),
    homepage: homepageOf(row.homepage),
    entry: {
      html: entryPath(entry.html, "html"),
      css: entryPath(entry.css, "css"),
      js: entryPath(entry.js, "js"),
    },
    fields: fieldsOf(row.fields),
    permissions: permissionsOf(row.permissions),
    assets: assetsOf(row.assets),
    fonts: fontsOf(row.fonts),
  };
}

function scanSources(files: ReadonlyMap<string, Buffer>): void {
  for (const [name, bytes] of files) {
    const kind = sourceKind(name);
    if (!kind) continue;
    const problem = remoteAddressProblem(name, textFile(bytes, name), kind);
    if (problem) throw new Error(problem);
  }
}

function sourceKind(name: string): "js" | "css" | "html" | null {
  if (name.endsWith(".js")) return "js";
  if (name.endsWith(".css")) return "css";
  if (name.endsWith(".html")) return "html";
  return null;
}

function assertArchiveCaps(files: ReadonlyMap<string, Buffer>, unpackedCap: number, fileCap: number): void {
  if (files.size > fileCap) throw new Error(`That package has ${files.size} files. The limit is ${fileCap}.`);
  let unpacked = 0;
  for (const bytes of files.values()) unpacked += bytes.length;
  if (unpacked > unpackedCap) throw new Error(`That package unpacks to ${unpacked} bytes. The limit is ${unpackedCap} bytes.`);
}

function packedPackage(name: string): { id: string; version: string; rest: string } | null {
  const match = /^packages\/([^/]+)\/([^/]+)\/(.+)$/.exec(name);
  if (!match) return null;
  const id = match[1] ?? "";
  const version = match[2] ?? "";
  const rest = match[3] ?? "";
  if (packageIdProblem(id) || !SEMVER.test(version) || pathProblem(rest) || extensionProblem(rest)) {
    throw new Error(`That package path is not allowed: ${name}.`);
  }
  return { id, version, rest };
}

function mediaName(name: string): boolean {
  const match = /^media\/([a-f0-9]{16,64})\.([a-z0-9]+)$/.exec(name);
  return Boolean(match && MEDIA_EXT.has(match[2] ?? ""));
}

function requireFormatVersion(value: unknown): void {
  if (value !== 1) throw new Error(`formatVersion ${shown(value)} is not supported.`);
}

export function validPackageId(id: string): boolean {
  return !packageIdProblem(id);
}

export function validSemver(value: string): boolean {
  return SEMVER.test(value);
}

function packageIdProblem(id: string): boolean {
  return !PACKAGE_ID.test(id) || !id.includes(".") || id.startsWith("builtin");
}

function semverText(value: unknown, label: string): string {
  if (typeof value !== "string" || !SEMVER.test(value)) throw new Error(`That ${label} is not MAJOR.MINOR.PATCH: ${shown(value)}.`);
  return value;
}

function licenseId(value: unknown): string {
  if (value === "") return "";
  if (typeof value !== "string" || !SPDX_LICENSE_IDS.has(value)) throw new Error(`That license is not an SPDX identifier: ${shown(value)}.`);
  return value;
}

function homepageOf(value: unknown): string {
  if (value === "") return "";
  if (typeof value !== "string") throw new Error("homepage must be text.");
  if (value.length > 200) throw new Error("That homepage is longer than 200 characters.");
  const problem = httpsUrlProblem(value);
  if (problem) throw new Error(problem);
  return value;
}

function plainText(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  if (value.length > 80) throw new Error(`${label} is longer than 80 characters.`);
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${label} must be plain text.`);
  return value;
}

function entryPath(value: unknown, ext: string): string {
  if (typeof value !== "string") throw new Error(`That entry file is missing a ${ext} path.`);
  if (pathProblem(value) || extensionProblem(value) || !value.endsWith(`.${ext}`)) {
    throw new Error(`That entry path is not allowed: ${typeof value === "string" ? value : shown(value)}.`);
  }
  if (value.startsWith("assets/") || value.startsWith("media/") || value.startsWith("packages/")) {
    throw new Error(`That entry path is not allowed: ${value}.`);
  }
  return value;
}

function assetsOf(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("assets must be a list.");
  const assets: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || pathProblem(item) || extensionProblem(item) || !item.startsWith("assets/")) {
      throw new Error(`That asset path is not allowed: ${shown(item)}.`);
    }
    if (assets.includes(item)) throw new Error(`That asset is listed twice: ${item}.`);
    assets.push(item);
  }
  return assets;
}

function fontsOf(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("fonts must be a list.");
  if (value.length > 8) throw new Error(`That package names ${value.length} fonts. The limit is 8.`);
  const fonts: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new Error("That font name must be text.");
    const name = item.trim();
    if (!name) throw new Error("That font name is empty.");
    if (name.length > 80) throw new Error("That font name is longer than 80 characters.");
    if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error("That font name must be plain text.");
    if (fonts.includes(name)) throw new Error(`That font is listed twice: ${name}.`);
    fonts.push(name);
  }
  return fonts;
}

function layoutFontsOf(value: unknown): LayoutFontRecord[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("fonts must be a list.");
  const fonts: LayoutFontRecord[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    const row = jsonObject(item);
    if (!row) throw new Error("That font entry is not an object.");
    const id = typeof row.id === "string" ? row.id : "";
    if (!FONT_ID.test(id)) throw new Error("That font id is not allowed.");
    if (ids.has(id)) throw new Error("That font is listed twice.");
    ids.add(id);
    const family = fontFamilyText(row.family);
    const format = row.format;
    const sha256 = row.sha256;
    if (format === undefined && sha256 === undefined) {
      fonts.push({ id, family, format: "", sha256: "" });
      continue;
    }
    if (format !== "ttf" && format !== "otf" && format !== "woff" && format !== "woff2") {
      throw new Error("That font format is not allowed.");
    }
    if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error("That font file does not match its sha256.");
    }
    fonts.push({ id, family, format, sha256 });
  }
  return fonts;
}

function fontFamilyText(value: unknown): string {
  if (typeof value !== "string") throw new Error("That font name must be text.");
  const name = value.trim().replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").slice(0, 200);
  if (!name) throw new Error("That font has no family name.");
  return name;
}

function permissionsOf(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("permissions must be a list.");
  const permissions: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !packagePermissionAllowed(item)) throw new Error(`That permission is not allowed: ${shown(item)}.`);
    if (!permissions.includes(item)) permissions.push(item);
  }
  return permissions;
}

function fieldsOf(value: unknown): PackageField[] {
  if (!Array.isArray(value)) throw new Error("fields must be a list.");
  if (value.length > PACKAGE_FIELD_CAP) throw new Error(`That package has ${value.length} fields. The limit is ${PACKAGE_FIELD_CAP}.`);
  const fields: PackageField[] = [];
  for (const item of value) fields.push(fieldOf(item, fields));
  return fields;
}

function fieldOf(value: unknown, existing: readonly PackageField[]): PackageField {
  const row = jsonObject(value);
  if (!row) throw new Error("That field is not an object.");
  const id = typeof row.id === "string" ? row.id : "";
  if (!FIELD_ID.test(id)) throw new Error(`That field id is not allowed: ${shown(row.id)}.`);
  if (existing.some((field) => field.id === id)) throw new Error(`That field is listed twice: ${id}.`);
  const type = typeof row.type === "string" ? row.type : "";
  if (type === "hidden" || type === "googleFont") throw new Error(`${type} is not a field type.`);
  if (!FIELD_TYPES.has(type)) throw new Error(`That field type is not allowed: ${shown(row.type)}.`);
  const field: PackageField = {
    id,
    type: type as PackageField["type"],
    label: plainText(row.label, "label"),
    group: row.group === undefined ? "" : plainText(row.group, "group"),
  };
  if (type === "text" || type === "textarea") {
    const cap = type === "text" ? 200 : 2000;
    const maxLength = row.maxLength === undefined ? cap : whole(row.maxLength, "maxLength", 1, cap);
    field.maxLength = maxLength;
    if (row.default !== undefined) field.default = textDefault(row.default, maxLength);
  } else if (type === "number" || type === "slider") {
    const min = row.min === undefined ? 0 : finite(row.min, "min");
    const max = row.max === undefined ? min : finite(row.max, "max");
    if (min > max) throw new Error("That field minimum is above its maximum.");
    field.min = min;
    field.max = max;
    if (row.step !== undefined) {
      const step = finite(row.step, "step");
      if (step <= 0) throw new Error("That field step must be greater than 0.");
      field.step = step;
    }
    if (row.default !== undefined) field.default = finite(row.default, "default");
  } else if (type === "checkbox") {
    if (row.default !== undefined) {
      if (typeof row.default !== "boolean") throw new Error("That checkbox default must be true or false.");
      field.default = row.default;
    }
  } else if (type === "dropdown") {
    field.options = optionsOf(row.options);
    if (row.default !== undefined) field.default = textDefault(row.default, 32);
  } else if (type === "color") {
    if (row.default !== undefined) field.default = textDefault(row.default, 7);
  }
  return field;
}

function optionsOf(value: unknown): { id: string; label: string }[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > PACKAGE_FIELD_CAP) throw new Error("That dropdown needs a list of options.");
  const options: { id: string; label: string }[] = [];
  for (const item of value) {
    const row = jsonObject(item);
    const id = typeof row?.id === "string" ? row.id : "";
    if (!row || !FIELD_ID.test(id) || options.some((option) => option.id === id)) throw new Error(`That option id is not allowed: ${shown(row?.id)}.`);
    options.push({ id, label: plainText(row.label, "label") });
  }
  return options;
}

function clampField(field: PackageField, value: unknown): string | number | boolean {
  if (field.type === "text" || field.type === "textarea") return clipText(value, field.maxLength ?? (field.type === "text" ? 200 : 2000));
  if (field.type === "number" || field.type === "slider") return clampNumber(field, value);
  if (field.type === "checkbox") return typeof value === "boolean" ? value : field.default === true;
  if (field.type === "dropdown") {
    const id = typeof value === "string" ? value : "";
    const options = field.options ?? [];
    if (options.some((option) => option.id === id)) return id;
    return options[0]?.id ?? "";
  }
  if (field.type === "color") {
    const color = typeof value === "string" ? value.trim().toLowerCase() : "";
    return COLOR.test(color) ? color : "#ffffff";
  }
  if (field.type === "image" || field.type === "sound" || field.type === "video") {
    const id = typeof value === "string" ? value.trim().toLowerCase() : "";
    return MEDIA_ID.test(id) ? id : "";
  }
  return "";
}

function clampNumber(field: PackageField, value: unknown): number {
  const min = field.min ?? 0;
  const max = field.max ?? min;
  const fallback = typeof field.default === "number" && Number.isFinite(field.default) ? field.default : min;
  const numeric = typeof value === "number" && Number.isFinite(value) ? value : fallback;
  let next = Math.min(max, Math.max(min, numeric));
  if (field.step && field.step > 0) next = min + Math.round((next - min) / field.step) * field.step;
  next = Math.min(max, Math.max(min, next));
  return Object.is(next, -0) ? 0 : next;
}

function clipText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.length > max ? value.slice(0, max) : value;
}

function textDefault(value: unknown, max: number): string {
  if (typeof value !== "string") throw new Error("That field default must be text.");
  if (value.length > max) throw new Error(`That field default is longer than ${max} characters.`);
  return value;
}

function finite(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`That field ${label} must be a number.`);
  return value;
}

function whole(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`That field ${label} must be from ${min} to ${max}.`);
  }
  return value;
}

function canvasEdge(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`${label} must be a whole number.`);
  if (value < MIN_CANVAS || value > MAX_CANVAS) throw new Error(`${label} ${value} is outside ${MIN_CANVAS}..${MAX_CANVAS}.`);
  return value;
}

function parseJson(bytes: Buffer, name: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(textFile(bytes, name));
  } catch (err) {
    if (err instanceof Error && err.message.endsWith("is not UTF-8.")) throw err;
    throw new Error(`${name} is not JSON.`);
  }
  const row = jsonObject(value);
  if (!row) throw new Error(`${name} is not a JSON object.`);
  return row;
}

function textFile(bytes: Buffer, name: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${name} is not UTF-8.`);
  }
}

function required(files: ReadonlyMap<string, Buffer>, name: string): Buffer {
  const bytes = files.get(name);
  if (!bytes) throw new Error(`That package is missing ${name}.`);
  return bytes;
}

function shown(value: unknown): string {
  if (value === undefined) return "missing";
  try {
    const text = JSON.stringify(value);
    return text.length > 40 ? `${text.slice(0, 40)}…` : text;
  } catch {
    return "missing";
  }
}

function stripJsComments(source: string): string {
  let out = "";
  let i = 0;
  let quote = "";
  while (i < source.length) {
    const char = source[i] ?? "";
    const next = source[i + 1] ?? "";
    if (quote) {
      out += char;
      if (char === "\\") {
        out += next;
        i += 2;
        continue;
      }
      if (char === quote) quote = "";
      i += 1;
      continue;
    }
    if (char === "'" || char === "\"" || char === "`") {
      quote = char;
      out += char;
      i += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    out += char;
    i += 1;
  }
  return out;
}
