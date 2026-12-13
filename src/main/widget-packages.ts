/**
 * Install and export overlay packages. Package JavaScript is stored as bytes.
 * Nothing in this file evaluates it, frames it, or serves it.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sniffImage, sniffVideo } from "../shared/alert-media";
import { FONT_ID } from "../shared/font-file";
import { jsonObject, parseJsonOrNull } from "../shared/record";
import {
  MAX_LAYOUTS,
  normalizeOverlayLayout,
  type OverlayLayout,
} from "../shared/overlay-layout";
import { LAYOUT_VIDEO_BYTES } from "../shared/overlay-widgets";
import { ensurePrivateDir, writePrivateBytes } from "../shared/private-file";
import {
  LAYOUT_FILE_CAP,
  LAYOUT_IMPORT_NOTE,
  LAYOUT_UNPACKED_BYTES,
  LAYOUT_ZIP_BYTES,
  PACKAGE_FILE_CAP,
  PACKAGE_FONT_BYTES,
  PACKAGE_INERT_NOTE,
  WIDGET_UNPACKED_BYTES,
  WIDGET_ZIP_BYTES,
  applyFieldSettings,
  checkPackageFiles,
  httpsUrlProblem,
  licenseLabel,
  pathProblem,
  sha256Problem,
  summarizeManifest,
  type InstalledPackageSummary,
  type LayoutFileCheck,
  type LayoutFontRecord,
  type PackageConfirmView,
  type PackageFileCheck,
  type WidgetFileCheck,
} from "../shared/widget-package";
import { FontLibrary } from "./font-library";
import { layoutMediaDir } from "./overlay-media";
import { readZip, writeZip, type ZipLimits } from "./zip-package";

const MEDIA_ID = /^[a-f0-9]{16,64}$/;
const WIDGET_LIMITS: ZipLimits = { compressed: WIDGET_ZIP_BYTES, unpacked: WIDGET_UNPACKED_BYTES, files: PACKAGE_FILE_CAP };
const LAYOUT_LIMITS: ZipLimits = { compressed: LAYOUT_ZIP_BYTES, unpacked: LAYOUT_UNPACKED_BYTES, files: LAYOUT_FILE_CAP };

export interface PackageFetchResponse {
  status: number;
  location: string | null;
  body: Uint8Array;
}

export type PackageFetcher = (url: string) => Promise<PackageFetchResponse>;

export interface PackageInstancePlan {
  packageId: string;
  version: string;
  settings: Record<string, unknown>;
}

export interface PackageInstall {
  packages: { id: string; version: string }[];
  newMediaIds: string[];
  layout: OverlayLayout | null;
  instance: PackageInstancePlan | null;
}

interface PendingPackage {
  files: Map<string, Buffer>;
  check: PackageFileCheck;
  view: PackageConfirmView;
}

export function listInstalledPackages(dir: string): InstalledPackageSummary[] {
  const root = path.join(dir, "widgets");
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(root);
  } catch {
    return [];
  }
  const found: InstalledPackageSummary[] = [];
  for (const id of ids) {
    if (id.startsWith(".")) continue;
    const idDir = path.join(root, id);
    if (!isRealDirectory(idDir)) continue;
    let versions: string[] = [];
    try {
      versions = fs.readdirSync(idDir);
    } catch {
      continue;
    }
    for (const version of versions) {
      const manifestPath = path.join(idDir, version, "manifest.json");
      if (!isRealFile(manifestPath, 1024 * 1024)) continue;
      let parsed: unknown;
      try {
        parsed = parseJsonOrNull(fs.readFileSync(manifestPath, "utf8"));
      } catch {
        continue;
      }
      if (parsed === null) continue;
      const summary = summarizeManifest(parsed, "999.0.0");
      if (summary && summary.id === id && summary.version === version) found.push(summary);
    }
  }
  return found;
}

export function readInstalledPackageIds(dir: string): string[] {
  return [...new Set(listInstalledPackages(dir).map((item) => item.id))];
}

/** The one download loop: https only, at most one redirect, a hard byte limit. */
export async function downloadBytes(url: string, limit: number, fetcher: PackageFetcher): Promise<Buffer> {
  const problem = httpsUrlProblem(url);
  if (problem) throw new Error(problem);
  let current = url;
  let redirects = 0;
  for (;;) {
    const response = await fetcher(current);
    if (response.status >= 300 && response.status < 400) {
      redirects += 1;
      if (redirects > 1) throw new Error("That download redirected more than once.");
      const next = response.location ? new URL(response.location, current).href : "";
      const nextProblem = httpsUrlProblem(next);
      if (nextProblem) throw new Error(nextProblem);
      current = next;
      continue;
    }
    if (response.status !== 200) throw new Error(`That download returned ${response.status}.`);
    if (response.body.byteLength > limit) {
      throw new Error(`That download is ${response.body.byteLength} bytes. The limit is ${limit} bytes.`);
    }
    return Buffer.from(response.body);
  }
}

export async function downloadPackage(url: string, expected: string, limit: number, fetcher: PackageFetcher): Promise<Buffer> {
  const hashProblem = sha256Problem(expected);
  if (hashProblem) throw new Error(hashProblem);
  const bytes = await downloadBytes(url, limit, fetcher);
  const got = sha256(bytes);
  const want = expected.trim().toLowerCase();
  if (got !== want) throw new Error(`That sha256 does not match. Expected ${want}, got ${got}.`);
  return bytes;
}

export class PackageDesk {
  private readonly pending = new Map<string, PendingPackage>();

  constructor(
    private readonly dir: string,
    private readonly appVersion: string,
  ) {}

  inspectBytes(bytes: Buffer, kind: "widget" | "layout" | "auto", expected?: string): PackageConfirmView {
    assertHash(bytes, expected);
    const limits = kind === "widget" ? WIDGET_LIMITS : LAYOUT_LIMITS;
    if (bytes.length > limits.compressed) {
      throw new Error(`That package is ${bytes.length} bytes. The limit is ${limits.compressed} bytes.`);
    }
    const entries = readZip(bytes, limits);
    const files = new Map(entries.map((entry) => [entry.name, entry.bytes]));
    return this.stage(files, kind, sha256(bytes), bytes.length);
  }

  async inspectDirectory(root: string): Promise<PackageConfirmView> {
    const files = await readPackageDirectory(root);
    return this.stage(files, "auto", hashTree(files));
  }

  inspectUrl(url: string, expected: string, fetcher: PackageFetcher = fetchPackage): Promise<PackageConfirmView> {
    return downloadPackage(url, expected, LAYOUT_ZIP_BYTES, fetcher).then((bytes) => this.inspectBytes(bytes, "auto"));
  }

  accept(token: string, acknowledged: boolean, presetIds: readonly string[]): Promise<PackageInstall> {
    const pending = this.pending.get(token);
    if (!pending) throw new Error("That package is no longer waiting.");
    if (pending.check.needsLicenseAck && !acknowledged) {
      throw new Error("Acknowledge the missing license before installing.");
    }
    return pending.check.kind === "widget"
      ? this.acceptWidget(token, pending, pending.check)
      : this.acceptLayout(token, pending, pending.check, new Set(presetIds));
  }

  cancel(token: string): void {
    this.pending.delete(token);
  }

  async undo(install: PackageInstall): Promise<void> {
    for (const item of install.packages) {
      await fs.promises.rm(path.join(this.dir, "widgets", item.id, item.version), { recursive: true, force: true });
      const parent = path.join(this.dir, "widgets", item.id);
      const left = await fs.promises.readdir(parent).catch(() => ["kept"]);
      if (left.length === 0) await fs.promises.rm(parent, { recursive: true, force: true });
    }
    for (const id of install.newMediaIds) {
      if (!MEDIA_ID.test(id)) continue;
      await fs.promises.rm(path.join(layoutMediaDir(this.dir), id), { force: true });
    }
  }

  async exportWidget(packageId: string, version: string, settings: Record<string, unknown>): Promise<Buffer> {
    const summary = this.summary(packageId, version);
    const files = await readInstalledTree(path.join(this.dir, "widgets", packageId, version));
    files.delete("instance.json");
    const clamped = applyFieldSettings(summary.fields, settings, version);
    files.set("instance.json", Buffer.from(`${JSON.stringify({ settings: clamped })}\n`, "utf8"));
    for (const field of summary.fields) {
      if (field.type !== "image" && field.type !== "sound" && field.type !== "video") continue;
      const id = clamped[field.id];
      if (typeof id !== "string" || !MEDIA_ID.test(id)) continue;
      if ([...files.keys()].some((name) => name.startsWith(`media/${id}.`))) continue;
      const bytes = await readMediaFile(this.dir, id);
      const ext = mediaExtension(bytes);
      if (!ext) throw new Error("That media file has no allowed type.");
      files.set(`media/${id}.${ext}`, bytes);
    }
    return writeZip(zipEntries(files));
  }

  async exportLayout(
    name: string,
    width: number,
    height: number,
    widgets: Record<string, unknown>[],
    includeFonts = false,
  ): Promise<Buffer> {
    const files = new Map<string, Buffer>();
    const packages = new Map<string, InstalledPackageSummary>();
    for (const widget of widgets) {
      const packageId = typeof widget.packageId === "string" ? widget.packageId : "";
      if (!packageId) continue;
      const settings = jsonObject(widget.settings) ?? {};
      const version = typeof settings.packageVersion === "string" ? settings.packageVersion : "";
      const summary = this.summary(packageId, version);
      packages.set(`${packageId}/${version}`, summary);
      const tree = await readInstalledTree(path.join(this.dir, "widgets", packageId, version));
      tree.delete("instance.json");
      for (const [fileName, bytes] of tree) files.set(`packages/${packageId}/${version}/${fileName}`, bytes);
    }
    const mediaIds = mediaIdsIn(widgets, [...packages.values()]);
    for (const id of mediaIds) {
      const bytes = await readMediaFile(this.dir, id);
      const ext = mediaExtension(bytes);
      if (!ext) throw new Error("That media file has no allowed type.");
      files.set(`media/${id}.${ext}`, bytes);
    }
    const manifest: Record<string, unknown> = {
      format: "stream-cleric.layout",
      formatVersion: 1,
      name,
      license: "",
      author: "",
      attribution: "",
      homepage: "",
      width,
      height,
      widgets,
    };
    const fontRecords = await this.bundleFonts(widgets, files, includeFonts);
    if (fontRecords.length > 0) manifest.fonts = fontRecords;
    files.set("manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"));
    return writeZip(zipEntries(files));
  }

  private summary(packageId: string, version: string): InstalledPackageSummary {
    const summary = listInstalledPackages(this.dir).find((item) => item.id === packageId && item.version === version);
    if (!summary) throw new Error(version ? `That version is not installed: ${version}.` : "That package is not installed.");
    return summary;
  }

  private async bundleFonts(
    widgets: Record<string, unknown>[],
    files: Map<string, Buffer>,
    includeFonts: boolean,
  ): Promise<{ id: string; family: string; format?: string; sha256?: string }[]> {
    const library = new FontLibrary(this.dir);
    const installed = new Map((await library.listAsync()).map((font) => [font.id, font]));
    const records: { id: string; family: string; format?: string; sha256?: string }[] = [];
    const seen = new Set<string>();
    for (const widget of widgets) {
      const settings = jsonObject(widget.settings);
      const fontId = typeof settings?.fontId === "string" ? settings.fontId : "";
      if (!FONT_ID.test(fontId) || seen.has(fontId)) continue;
      seen.add(fontId);
      const font = installed.get(fontId);
      if (!font) continue;
      const bytes = includeFonts ? await library.readAsync(font.id) : null;
      if (bytes && bytes.bytes.length <= PACKAGE_FONT_BYTES) {
        files.set(`fonts/${font.id}.${font.format}`, bytes.bytes);
        records.push({ id: font.id, family: font.family, format: font.format, sha256: font.sha256 });
        continue;
      }
      records.push({ id: font.id, family: font.family });
    }
    return records;
  }

  private stage(files: Map<string, Buffer>, kind: "widget" | "layout" | "auto", digest: string, compressed?: number): PackageConfirmView {
    const check = checkPackageFiles(files, this.appVersion, kind);
    if (check.kind === "layout") assertFontHashes(files, check.fonts);
    if (check.kind === "widget" && compressed !== undefined && compressed > WIDGET_ZIP_BYTES) {
      throw new Error(`That package is ${compressed} bytes. The limit is ${WIDGET_ZIP_BYTES} bytes.`);
    }
    const token = randomBytes(16).toString("hex");
    const view = confirmView(token, check, digest);
    this.pending.clear();
    this.pending.set(token, { files, check, view });
    return view;
  }

  private async acceptWidget(token: string, pending: PendingPackage, check: WidgetFileCheck): Promise<PackageInstall> {
    assertNotInstalled(this.dir, [{ id: check.manifest.id, version: check.manifest.version }]);
    const planned = await planMedia(this.dir, mediaEntries(pending.files));
    const raw = instanceSettings(pending.files);
    const settings = raw
      ? applyFieldSettings(check.manifest.fields, rewriteValue(raw, planned.replace) as Record<string, unknown>, check.manifest.version)
      : null;
    const installed = await this.writePackages([{
      id: check.manifest.id,
      version: check.manifest.version,
      files: pending.files,
    }], planned.writes, token);
    this.pending.delete(token);
    return {
      packages: installed.packages,
      newMediaIds: installed.newMediaIds,
      layout: null,
      instance: settings ? { packageId: check.manifest.id, version: check.manifest.version, settings } : null,
    };
  }

  private async acceptLayout(
    token: string,
    pending: PendingPackage,
    check: LayoutFileCheck,
    presets: Set<string>,
  ): Promise<PackageInstall> {
    const layoutCount = existingLayoutCount(this.dir);
    if (layoutCount >= MAX_LAYOUTS) throw new Error("This file already has 32 layouts.");
    const groups = packageGroups(pending.files);
    assertNotInstalled(this.dir, groups.map((group) => ({ id: group.id, version: group.version })));
    const planned = await planMedia(this.dir, mediaEntries(pending.files));
    const adopted = await adoptFonts(this.dir, pending.files, check.fonts);
    const widgets = check.widgets.map((widget) => rewriteWidget(applyFontMap(widget, adopted), planned.replace, presets));
    const layout = layoutFile(check, widgets);
    const installed = await this.writePackages(groups, planned.writes, token);
    this.pending.delete(token);
    return { packages: installed.packages, newMediaIds: installed.newMediaIds, layout, instance: null };
  }

  private async writePackages(
    groups: { id: string; version: string; files: Map<string, Buffer> }[],
    writes: { id: string; bytes: Buffer }[],
    token: string,
  ): Promise<{ packages: { id: string; version: string }[]; newMediaIds: string[] }> {
    const packages: { id: string; version: string }[] = [];
    const newMediaIds: string[] = [];
    try {
      for (const write of writes) {
        await writePrivateBytes(path.join(layoutMediaDir(this.dir), write.id), write.bytes);
        newMediaIds.push(write.id);
      }
      const stage = path.join(this.dir, "widgets", `.incoming-${token}`);
      for (const group of groups) {
        const staged = safeJoin(stage, `${group.id}/${group.version}`);
        await writeTree(staged, group.files);
        ensurePrivateDir(path.join(this.dir, "widgets"));
        ensurePrivateDir(path.join(this.dir, "widgets", group.id));
        const finalDir = safeJoin(path.join(this.dir, "widgets"), `${group.id}/${group.version}`);
        if (exists(finalDir)) throw new Error(`${group.id} ${group.version} is already installed.`);
        await fs.promises.rename(staged, finalDir);
        packages.push({ id: group.id, version: group.version });
      }
      await fs.promises.rm(stage, { recursive: true, force: true });
      return { packages, newMediaIds };
    } catch (err) {
      await this.undo({ packages, newMediaIds, layout: null, instance: null });
      throw err;
    }
  }
}

export async function fetchPackage(url: string): Promise<PackageFetchResponse> {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
  const location = response.headers.get("location");
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    return { status: response.status, location, body: new Uint8Array() };
  }
  return { status: response.status, location, body: await readCapped(response, LAYOUT_ZIP_BYTES) };
}

function confirmView(token: string, check: PackageFileCheck, digest: string): PackageConfirmView {
  if (check.kind === "widget") {
    const manifest = check.manifest;
    const hasInstance = check.files.includes("instance.json");
    return {
      token,
      kind: "widget",
      name: manifest.name,
      id: manifest.id,
      version: manifest.version,
      author: manifest.author,
      license: manifest.license,
      licenseLabel: licenseLabel(manifest.license),
      attribution: manifest.attribution,
      homepage: manifest.homepage,
      permissions: manifest.permissions,
      files: check.files,
      sha256: digest,
      note: hasInstance ? `${PACKAGE_INERT_NOTE} If this layout has room, the saved instance is added.` : PACKAGE_INERT_NOTE,
      needsLicenseAck: check.needsLicenseAck,
      fontNotes: manifest.fonts.map((name) => `Uses the installed font ${name}.`),
    };
  }
  return {
    token,
    kind: "layout",
    name: check.name,
    id: "",
    version: "",
    author: check.author,
    license: check.license,
    licenseLabel: licenseLabel(check.license),
    attribution: check.attribution,
    homepage: check.homepage,
    permissions: [],
    files: check.files,
    sha256: digest,
    note: LAYOUT_IMPORT_NOTE,
    needsLicenseAck: check.needsLicenseAck,
    fontNotes: check.fonts
      .filter((font) => font.format && font.sha256)
      .map((font) => `The exporter said this font can be shared: ${font.family}.`),
  };
}

function assertHash(bytes: Buffer, expected?: string): void {
  if (expected === undefined || expected === "") return;
  const problem = sha256Problem(expected);
  if (problem) throw new Error(problem);
  const got = sha256(bytes);
  const want = expected.trim().toLowerCase();
  if (got !== want) throw new Error(`That sha256 does not match. Expected ${want}, got ${got}.`);
}

function assertNotInstalled(dir: string, packages: { id: string; version: string }[]): void {
  for (const item of packages) {
    if (exists(path.join(dir, "widgets", item.id, item.version))) {
      throw new Error(`${item.id} ${item.version} is already installed.`);
    }
  }
}

function existingLayoutCount(dir: string): number {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")) as unknown;
    const row = jsonObject(parsed);
    return Array.isArray(row?.layouts) ? row.layouts.length : 0;
  } catch {
    return 0;
  }
}

async function planMedia(dir: string, files: { id: string; bytes: Buffer }[]): Promise<{
  writes: { id: string; bytes: Buffer }[];
  replace: Map<string, string>;
}> {
  const writes: { id: string; bytes: Buffer }[] = [];
  const replace = new Map<string, string>();
  const used = new Set<string>();
  for (const file of files) {
    const dest = path.join(layoutMediaDir(dir), file.id);
    let existing: Buffer | null = null;
    try {
      const stat = await fs.promises.lstat(dest);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`That media id is not a file: ${file.id}.`);
      existing = await fs.promises.readFile(dest);
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
    if (existing && existing.equals(file.bytes)) continue;
    let id = existing ? randomBytes(16).toString("hex") : file.id;
    while (used.has(id) || (id !== file.id && exists(path.join(layoutMediaDir(dir), id)))) id = randomBytes(16).toString("hex");
    used.add(id);
    if (id !== file.id) replace.set(file.id, id);
    writes.push({ id, bytes: file.bytes });
  }
  return { writes, replace };
}

function packageGroups(files: Map<string, Buffer>): { id: string; version: string; files: Map<string, Buffer> }[] {
  const groups = new Map<string, { id: string; version: string; files: Map<string, Buffer> }>();
  for (const [name, bytes] of files) {
    const match = /^packages\/([^/]+)\/([^/]+)\/(.+)$/.exec(name);
    if (!match?.[1] || !match[2] || !match[3]) continue;
    const key = `${match[1]}/${match[2]}`;
    const group = groups.get(key) ?? { id: match[1], version: match[2], files: new Map<string, Buffer>() };
    group.files.set(match[3], bytes);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function mediaEntries(files: Map<string, Buffer>): { id: string; bytes: Buffer }[] {
  const found: { id: string; bytes: Buffer }[] = [];
  for (const [name, bytes] of files) {
    const match = /^media\/([a-f0-9]{16,64})\.[a-z0-9]+$/.exec(name);
    if (match?.[1]) found.push({ id: match[1], bytes });
  }
  return found;
}

function instanceSettings(files: Map<string, Buffer>): Record<string, unknown> | null {
  const bytes = files.get("instance.json");
  if (!bytes) return null;
  const row = jsonObject(JSON.parse(bytes.toString("utf8")) as unknown);
  return jsonObject(row?.settings);
}

function assertFontHashes(files: Map<string, Buffer>, fonts: readonly LayoutFontRecord[]): void {
  for (const font of fonts) {
    if (!font.format || !font.sha256) continue;
    const name = `fonts/${font.id}.${font.format}`;
    const bytes = files.get(name);
    const got = bytes ? createHash("sha256").update(bytes).digest("hex") : "";
    if (!bytes || got !== font.sha256 || bytes.length > PACKAGE_FONT_BYTES) {
      throw new Error("That font file does not match its sha256.");
    }
  }
}

interface FontAdoption {
  ids: Map<string, string>;
  missing: Map<string, string>;
}

async function adoptFonts(dir: string, files: Map<string, Buffer>, fonts: readonly LayoutFontRecord[]): Promise<FontAdoption> {
  const library = new FontLibrary(dir);
  const ids = new Map<string, string>();
  const missing = new Map<string, string>();
  for (const font of fonts) {
    const existing = (await library.listAsync()).find((item) => item.family === font.family);
    if (existing) {
      ids.set(font.id, existing.id);
      continue;
    }
    const bytes = font.format ? files.get(`fonts/${font.id}.${font.format}`) : undefined;
    if (!bytes) {
      missing.set(font.id, font.family);
      ids.set(font.id, "");
      continue;
    }
    try {
      const installed = await library.install(bytes, `font.${font.format}`);
      ids.set(font.id, installed.id);
    } catch {
      missing.set(font.id, font.family);
      ids.set(font.id, "");
    }
  }
  return { ids, missing };
}

function applyFontMap(widget: Record<string, unknown>, adopted: FontAdoption): Record<string, unknown> {
  const settings = jsonObject(widget.settings);
  if (!settings) return widget;
  const fontId = typeof settings.fontId === "string" ? settings.fontId : "";
  if (!adopted.ids.has(fontId)) return widget;
  const nextId = adopted.ids.get(fontId) ?? "";
  const next: Record<string, unknown> = { ...settings, fontId: nextId };
  const family = adopted.missing.get(fontId);
  if (family && !nextId) next.missingFont = family;
  else delete next.missingFont;
  return { ...widget, settings: next };
}

function rewriteWidget(widget: Record<string, unknown>, replace: Map<string, string>, presets: Set<string>): Record<string, unknown> {
  const next = rewriteValue(widget, replace) as Record<string, unknown>;
  next.id = randomUUID();
  if (next.type === "builtin.chat") {
    const settings = jsonObject(next.settings) ?? {};
    const preset = typeof settings.presetId === "string" ? settings.presetId : "";
    next.settings = { ...settings, presetId: presets.has(preset) ? preset : "default" };
  }
  if (next.type === "builtin.speech") next.settings = {};
  return next;
}

function rewriteValue(value: unknown, replace: Map<string, string>): unknown {
  if (typeof value === "string") return replace.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => rewriteValue(item, replace));
  const row = jsonObject(value);
  if (!row) return value;
  const next: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(row)) next[key] = rewriteValue(item, replace);
  return next;
}

function layoutFile(check: LayoutFileCheck, widgets: Record<string, unknown>[]): OverlayLayout {
  const normalized = normalizeOverlayLayout({
    version: 1,
    activeId: "imported",
    layouts: [{
      id: "imported",
      name: check.name,
      width: check.width,
      height: check.height,
      grid: 8,
      snap: true,
      guides: true,
      widgets,
      sharedIds: [],
      overrides: [],
    }],
    sharedWidgets: [],
    scenes: {},
  });
  if (!normalized.ok) throw new Error(normalized.message);
  const layout = normalized.file.layouts[0];
  if (!layout || layout.widgets.length !== widgets.length) throw new Error("That layout widget was refused.");
  return layout;
}

async function readPackageDirectory(root: string): Promise<Map<string, Buffer>> {
  const resolved = path.resolve(root);
  const stat = await fs.promises.lstat(resolved);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Choose a package folder.");
  const files = new Map<string, Buffer>();
  let unpacked = 0;
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: false });
    for (const name of entries) {
      const rel = prefix ? `${prefix}/${name}` : name;
      const problem = pathProblem(rel);
      if (problem) throw new Error(problem);
      const full = safeJoin(resolved, rel);
      const item = await fs.promises.lstat(full);
      if (item.isSymbolicLink()) throw new Error(`That package contains a symlink: ${rel}.`);
      if (item.isDirectory()) {
        await walk(full, rel);
        continue;
      }
      if (!item.isFile()) throw new Error(`That package contains a link: ${rel}.`);
      if (files.size >= LAYOUT_FILE_CAP) throw new Error(`That package has ${files.size + 1} files. The limit is ${LAYOUT_FILE_CAP}.`);
      if (item.size > LAYOUT_UNPACKED_BYTES || unpacked > LAYOUT_UNPACKED_BYTES - item.size) {
        throw new Error(`That package unpacks to ${unpacked + item.size} bytes. The limit is ${LAYOUT_UNPACKED_BYTES} bytes.`);
      }
      const bytes = await fs.promises.readFile(full);
      unpacked += bytes.length;
      files.set(rel, bytes);
    }
  };
  await walk(resolved, "");
  return files;
}

async function readInstalledTree(root: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  const walk = async (dir: string, prefix: string): Promise<void> => {
    let names: string[] = [];
    try {
      names = await fs.promises.readdir(dir);
    } catch {
      throw new Error("That package is not installed.");
    }
    for (const name of names) {
      const rel = prefix ? `${prefix}/${name}` : name;
      const full = safeJoin(root, rel);
      const item = await fs.promises.lstat(full);
      if (item.isSymbolicLink()) throw new Error(`That package contains a symlink: ${rel}.`);
      if (item.isDirectory()) {
        await walk(full, rel);
        continue;
      }
      if (!item.isFile() || item.size > LAYOUT_UNPACKED_BYTES) throw new Error(`That package contains a file that cannot be exported: ${rel}.`);
      files.set(rel, await fs.promises.readFile(full));
    }
  };
  if (!isRealDirectory(root)) throw new Error("That package is not installed.");
  await walk(root, "");
  return files;
}

async function readMediaFile(dir: string, id: string): Promise<Buffer> {
  if (!MEDIA_ID.test(id)) throw new Error("That media id is not valid.");
  const root = path.resolve(layoutMediaDir(dir));
  const file = path.resolve(root, id);
  if (file !== path.join(root, id)) throw new Error("That media id is not valid.");
  const stat = await fs.promises.lstat(file);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("That media file could not be read.");
  if (stat.size > LAYOUT_VIDEO_BYTES) throw new Error(`That media file is ${stat.size} bytes. The limit is ${LAYOUT_VIDEO_BYTES} bytes.`);
  return fs.promises.readFile(file);
}

function mediaIdsIn(widgets: Record<string, unknown>[], packages: InstalledPackageSummary[]): Set<string> {
  const ids = new Set<string>();
  const fields = new Map(packages.map((item) => [item.id, item.fields]));
  for (const widget of widgets) {
    const settings = jsonObject(widget.settings) ?? {};
    const packageId = typeof widget.packageId === "string" ? widget.packageId : "";
    const mediaFields = new Set((fields.get(packageId) ?? []).filter((field) => field.type === "image" || field.type === "sound" || field.type === "video").map((field) => field.id));
    if (typeof settings.mediaId === "string" && MEDIA_ID.test(settings.mediaId)) ids.add(settings.mediaId);
    for (const [key, value] of Object.entries(settings)) {
      if (!mediaFields.has(key) || typeof value !== "string" || !MEDIA_ID.test(value)) continue;
      ids.add(value);
    }
  }
  return ids;
}

async function writeTree(root: string, files: Map<string, Buffer>): Promise<void> {
  for (const [name, bytes] of files) {
    if (pathProblem(name)) throw new Error(`That path leaves the package directory: ${name}.`);
    await writePrivateBytes(safeJoin(root, name), bytes);
  }
}

function zipEntries(files: Map<string, Buffer>): { name: string; bytes: Buffer }[] {
  return [...files.entries()].sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0).map(([name, bytes]) => ({ name, bytes }));
}

function safeJoin(root: string, rel: string): string {
  const resolved = path.resolve(root, ...rel.split("/"));
  const base = path.resolve(root);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) throw new Error("That path leaves the package directory.");
  return resolved;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hashTree(files: Map<string, Buffer>): string {
  const hash = createHash("sha256");
  for (const [name, bytes] of [...files.entries()].sort((left, right) => left[0] < right[0] ? -1 : 1)) {
    hash.update(name);
    hash.update("\0");
    hash.update(String(bytes.length));
    hash.update("\0");
    hash.update(bytes);
  }
  return hash.digest("hex");
}

function mediaExtension(bytes: Buffer): string | null {
  const image = sniffImage(bytes);
  if (image === "image/png") return "png";
  if (image === "image/jpeg") return "jpg";
  if (image === "image/gif") return "gif";
  if (image === "image/webp") return "webp";
  const video = sniffVideo(bytes);
  if (video === "video/webm") return "webm";
  if (video === "video/mp4") return "mp4";
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString("ascii") === "OggS") return "ogg";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WAVE") return "wav";
  if (bytes.length >= 3 && bytes.subarray(0, 3).toString("ascii") === "ID3") return "mp3";
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "mp3";
  return null;
}

async function readCapped(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    total += step.value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error(`That download is ${total} bytes. The limit is ${limit} bytes.`);
    }
    chunks.push(step.value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function isRealDirectory(file: string): boolean {
  try {
    const stat = fs.lstatSync(file);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function isRealFile(file: string, max: number): boolean {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && !stat.isSymbolicLink() && stat.size <= max;
  } catch {
    return false;
  }
}

function exists(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

function isMissing(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && "code" in err && err.code === "ENOENT");
}
