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
import { RVC_BASE_MODELS, type RvcFilePin, type RvcVariantId } from "../../shared/rvc-release";

export interface RvcMarker {
  version: 1;
  variant: RvcVariantId;
  device: string;
  pythonSha256: string;
  lock: string;
  lockSha256: string;
  baseModels: "pinned" | "folder" | "missing";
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
  return pins.every((pin) => {
    if (!pin.dest) return false;
    try {
      const stat = fs.lstatSync(path.join(root, "base-models", pin.dest));
      return stat.isFile() && stat.size === pin.bytes;
    } catch {
      return false;
    }
  });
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
  const a = path.resolve(left);
  const b = path.resolve(right);
  const rel = path.relative(a, b);
  const back = path.relative(b, a);
  const inside = (value: string) => value === "" || (!value.startsWith("..") && !path.isAbsolute(value));
  return inside(rel) || inside(back);
}

function readMarker(file: string): RvcMarker | null {
  let row: ReturnType<typeof jsonObject>;
  try {
    row = jsonObject(parseJsonOrNull(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
  if (!row || row.version !== 1) return null;
  if (row.variant !== "cpu" && row.variant !== "cu128" && row.variant !== "rocm") return null;
  if (typeof row.device !== "string" || typeof row.pythonSha256 !== "string" || typeof row.lock !== "string") return null;
  if (!/^[a-f0-9]{64}$/.test(row.pythonSha256) || typeof row.lockSha256 !== "string" || !/^[a-f0-9]{64}$/.test(row.lockSha256)) return null;
  if (row.baseModels !== "pinned" && row.baseModels !== "folder" && row.baseModels !== "missing") return null;
  if (!/^[a-z0-9.-]+$/.test(row.lock)) return null;
  return {
    version: 1,
    variant: row.variant,
    device: row.device,
    pythonSha256: row.pythonSha256,
    lock: row.lock,
    lockSha256: row.lockSha256,
    baseModels: row.baseModels,
    note: typeof row.note === "string" ? row.note : "",
  };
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
