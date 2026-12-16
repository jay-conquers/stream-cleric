/**
 * Where the character-voice engine lives, and how a finished install is recognized.
 *
 * The voices folder is never inside this directory. Removing the engine deletes
 * only this tree.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { electronUserDataDir } from "../../shared/paths";
import { chmodPrivate } from "../../shared/private-mode";
import { jsonObject, parseJsonOrNull } from "../../shared/record";
import { RVC_BASE_MODELS, characterDeviceFamily, type RvcDeviceFamily, type RvcFilePin, type RvcVariantId } from "../../shared/rvc-release";

/** Size and mtime recorded when the sha256 was last verified. view() does not hash. */
export interface RvcBaseFileRecord {
  dest: string;
  sha256: string;
  bytes: number;
  mtimeMs: number;
}

export interface RvcMarker {
  version: 1;
  variant: RvcVariantId;
  device: RvcDeviceFamily;
  pythonSha256: string;
  lock: string;
  lockSha256: string;
  baseModels: "pinned" | "folder" | "missing";
  /** Empty on an install from before fingerprints were stored. */
  baseFiles: RvcBaseFileRecord[];
  note: string;
}

export interface InstalledRvc {
  python: string;
  hubert: string;
  rmvpe: string;
  marker: RvcMarker;
  baseModels: boolean;
}

export function rvcRuntimeRoot(): string {
  return path.join(electronUserDataDir(), "tts", "rvc");
}

export function rvcPythonRelative(platform: NodeJS.Platform): string {
  return platform === "win32" ? path.join("python", "python.exe") : path.join("python", "bin", "python3");
}

export function rvcHubertDir(root: string): string {
  return path.join(root, "base-models", "hubert");
}

export function rvcRmvpePath(root: string): string {
  return path.join(root, "base-models", "rmvpe.pt");
}

export function readInstalledRvc(root: string, platform: NodeJS.Platform = process.platform): InstalledRvc | null {
  const marker = readMarker(path.join(root, "installed.json"));
  if (!marker) return null;
  const python = path.join(root, rvcPythonRelative(platform));
  if (!fileInside(root, python)) return null;
  return {
    python,
    hubert: rvcHubertDir(root),
    rmvpe: rvcRmvpePath(root),
    marker,
    baseModels: baseModelsReady(root),
  };
}

export function baseModelsReady(root: string, pins: readonly RvcFilePin[] = RVC_BASE_MODELS): boolean {
  return pins.every((pin) => sizedBaseFile(root, pin));
}

/** Fingerprint the files just verified. Call this only after the sha256 check. */
export function recordBaseFiles(root: string, pins: readonly RvcFilePin[]): RvcBaseFileRecord[] {
  return pins.map((pin) => {
    const stat = fs.lstatSync(path.join(root, "base-models", pin.dest));
    return { dest: pin.dest, sha256: pin.sha256, bytes: stat.size, mtimeMs: Math.round(stat.mtimeMs) };
  });
}

/**
 * Cheap check for view(). A stored fingerprint must still match size and mtime.
 * An install with no fingerprints falls back to the size check. This does not hash.
 */
export function baseModelsFresh(root: string, marker: RvcMarker, pins: readonly RvcFilePin[] = RVC_BASE_MODELS): boolean {
  if (marker.baseModels === "missing") return false;
  if (marker.baseFiles.length === 0) return baseModelsReady(root, pins);
  return pins.every((pin) => {
    const record = marker.baseFiles.find((row) => row.dest === pin.dest);
    if (!record || record.sha256 !== pin.sha256 || record.bytes !== pin.bytes) return false;
    const stat = statBaseFile(root, pin.dest);
    return stat !== null && stat.size === record.bytes && Math.round(stat.mtimeMs) === record.mtimeMs;
  });
}

export function baseModelsNeedRepair(root: string, marker: RvcMarker, pins: readonly RvcFilePin[] = RVC_BASE_MODELS): boolean {
  return marker.baseModels !== "missing" && !baseModelsFresh(root, marker, pins);
}

export function writeMarker(root: string, marker: RvcMarker): void {
  const file = path.join(root, "installed.json");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(marker));
  chmodPrivate(file, 0o600);
}

export function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export function pathsOverlap(left: string, right: string): boolean {
  if (!left || !right) return false;
  const a = canonicalPath(left);
  const b = canonicalPath(right);
  const rel = path.relative(a, b);
  const back = path.relative(b, a);
  const inside = (value: string) => value === "" || (!value.startsWith("..") && !path.isAbsolute(value));
  return inside(rel) || inside(back);
}

function canonicalPath(value: string): string {
  const resolved = path.resolve(value);
  try {
    if (fs.existsSync(resolved)) return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
  return resolved;
}

function readMarker(file: string): RvcMarker | null {
  let row: ReturnType<typeof jsonObject>;
  try {
    row = jsonObject(parseJsonOrNull(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
  if (!row || row.version !== 1) return null;
  if (row.variant !== "cpu" && row.variant !== "cu128" && row.variant !== "rocm" && row.variant !== "directml") return null;
  if (typeof row.device !== "string" || typeof row.pythonSha256 !== "string" || typeof row.lock !== "string") return null;
  if (!/^[a-f0-9]{64}$/.test(row.pythonSha256) || typeof row.lockSha256 !== "string" || !/^[a-f0-9]{64}$/.test(row.lockSha256)) return null;
  if (row.baseModels !== "pinned" && row.baseModels !== "folder" && row.baseModels !== "missing") return null;
  if (!/^[a-z0-9.-]+$/.test(row.lock)) return null;
  const baseFiles = readBaseFiles(row.baseFiles);
  if (!baseFiles) return null;
  return {
    version: 1,
    variant: row.variant,
    device: characterDeviceFamily(row.device),
    pythonSha256: row.pythonSha256,
    lock: row.lock,
    lockSha256: row.lockSha256,
    baseModels: row.baseModels,
    baseFiles,
    note: typeof row.note === "string" ? row.note : "",
  };
}

function readBaseFiles(value: unknown): RvcBaseFileRecord[] | null {
  if (value == null) return [];
  if (!Array.isArray(value)) return null;
  const rows: RvcBaseFileRecord[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const row = item as Record<string, unknown>;
    if (typeof row.dest !== "string" || !row.dest || row.dest.includes("..") || row.dest.includes("\\") || row.dest.startsWith("/")) return null;
    if (typeof row.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(row.sha256)) return null;
    if (typeof row.bytes !== "number" || !Number.isInteger(row.bytes) || row.bytes < 0) return null;
    if (typeof row.mtimeMs !== "number" || !Number.isInteger(row.mtimeMs) || row.mtimeMs < 0) return null;
    rows.push({ dest: row.dest, sha256: row.sha256, bytes: row.bytes, mtimeMs: row.mtimeMs });
  }
  return rows;
}

function sizedBaseFile(root: string, pin: RvcFilePin): boolean {
  if (!pin.dest) return false;
  const stat = statBaseFile(root, pin.dest);
  return stat !== null && stat.size === pin.bytes;
}

function statBaseFile(root: string, dest: string): fs.Stats | null {
  try {
    const stat = fs.lstatSync(path.join(root, "base-models", dest));
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return stat;
  } catch {
    return null;
  }
}

function fileInside(root: string, file: string): boolean {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) {
      const target = fs.realpathSync(file);
      const base = fs.realpathSync(root);
      const rel = path.relative(base, target);
      return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    }
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
