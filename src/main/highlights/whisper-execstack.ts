/**
 * Clear the executable-stack flag on the provisioned ctranslate2 libraries.
 *
 * ctranslate2 4.5.0's manylinux wheel ships a GNU_STACK program header with
 * the executable bit set (ELF `RWE`). Current Linux kernels refuse to map such
 * a shared object:
 *
 *   cannot enable executable stack as shared object requires: Invalid argument
 *
 * `patchelf --clear-execstack` fixes it, but users do not have patchelf. This
 * module performs the same program-header edit in place: find `PT_GNU_STACK`
 * and clear `PF_X` in its `p_flags`. Nothing else in the file is touched, and a
 * second run is a no-op because the bit is already clear.
 */

import fs from "node:fs";
import path from "node:path";
import { whisperSitePackagesRelative } from "./whisper-paths";

const ELF_MAGIC = [0x7f, 0x45, 0x4c, 0x46] as const;
const ELFCLASS32 = 1;
const ELFCLASS64 = 2;
const ELFDATA2LSB = 1;
const ELFDATA2MSB = 2;
const PT_GNU_STACK = 0x6474e551;
const PF_X = 0x1;

export type ExecStackPatch =
  | { ok: true; changed: true; offset: number }
  | { ok: true; changed: false; reason: "already-clear" | "no-gnu-stack" }
  | { ok: false; reason: "not-elf" | "unsupported-elf" | "truncated" };

export type ExecStackFilePatch = { ok: true; changed: boolean } | { ok: false; reason: string };

export interface ExecStackProvisionOptions {
  /** Provisioned environment root (`<userData>/whisper/env`). */
  envDir: string;
  platform: NodeJS.Platform;
  /** The pinned CPython version, used to find the tree's `lib/pythonX.Y/site-packages`. */
  pythonVersion: string;
  log?: (message: string) => void;
}

export interface ExecStackProvisionResult {
  /** Library file names whose executable-stack flag was cleared. */
  patched: string[];
  /** Library file names that could not be patched; the install still succeeds. */
  failed: string[];
}

/**
 * Clear `PF_X` on the `PT_GNU_STACK` program header in an ELF image. Returns a
 * new value only in the sense that the passed Buffer is edited in place; the
 * returned `offset` is the patched `p_flags` location.
 */
export function clearExecutableStack(image: Buffer): ExecStackPatch {
  if (image.length < 16 || ELF_MAGIC.some((byte, index) => image[index] !== byte)) {
    return { ok: false, reason: "not-elf" };
  }
  const elfClass = image[4];
  const data = image[5];
  if ((elfClass !== ELFCLASS32 && elfClass !== ELFCLASS64) || (data !== ELFDATA2LSB && data !== ELFDATA2MSB)) {
    return { ok: false, reason: "unsupported-elf" };
  }
  const little = data === ELFDATA2LSB;
  const headerBytes = elfClass === ELFCLASS64 ? 64 : 52;
  if (image.length < headerBytes) return { ok: false, reason: "truncated" };

  const phoff = elfClass === ELFCLASS64 ? readU64(image, 32, little) : readU32(image, 28, little);
  const entsize = readU16(image, elfClass === ELFCLASS64 ? 54 : 42, little);
  const phnum = readU16(image, elfClass === ELFCLASS64 ? 56 : 44, little);
  const minimum = elfClass === ELFCLASS64 ? 56 : 32;
  if (phoff === null || phnum === 0xffff) return { ok: false, reason: "unsupported-elf" };
  if (entsize < minimum) return { ok: false, reason: "unsupported-elf" };
  if (phoff + phnum * entsize > image.length) return { ok: false, reason: "truncated" };

  for (let index = 0; index < phnum; index += 1) {
    const header = phoff + index * entsize;
    if (readU32(image, header, little) !== PT_GNU_STACK) continue;
    const flagsAt = header + (elfClass === ELFCLASS64 ? 4 : 24);
    const flags = readU32(image, flagsAt, little);
    if ((flags & PF_X) === 0) return { ok: true, changed: false, reason: "already-clear" };
    writeU32(image, flagsAt, flags & ~PF_X, little);
    return { ok: true, changed: true, offset: flagsAt };
  }
  return { ok: true, changed: false, reason: "no-gnu-stack" };
}

/** Patch one library on disk, writing only the four `p_flags` bytes when needed. */
export function clearExecutableStackOnDisk(file: string): ExecStackFilePatch {
  let image: Buffer;
  try {
    image = fs.readFileSync(file);
  } catch (err) {
    return { ok: false, reason: errorText(err) };
  }
  const patch = clearExecutableStack(image);
  if (!patch.ok) return { ok: false, reason: patch.reason };
  if (!patch.changed) return { ok: true, changed: false };
  try {
    const fd = fs.openSync(file, "r+");
    try {
      fs.writeSync(fd, image, patch.offset, 4, patch.offset);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    return { ok: false, reason: errorText(err) };
  }
  return { ok: true, changed: true };
}

/**
 * Patch every ctranslate2 shared library in a provisioned environment. Linux
 * only; another platform, a missing package, an already-clear flag, or a file
 * that is not an ELF is a quiet no-op. A patch failure is logged and never
 * fails provisioning: the environment may still work on kernels that allow
 * executable stacks.
 */
export function patchCtranslate2ExecStack(options: ExecStackProvisionOptions): ExecStackProvisionResult {
  const result: ExecStackProvisionResult = { patched: [], failed: [] };
  if (options.platform !== "linux") return result;
  const log = options.log ?? (() => undefined);
  const [major, minor] = options.pythonVersion.split(".");
  if (!major || !minor) return result;
  const sitePackages = path.join(options.envDir, whisperSitePackagesRelative(options.platform, `${major}.${minor}`));
  const files = [...librariesIn(path.join(sitePackages, "ctranslate2")), ...librariesIn(path.join(sitePackages, "ctranslate2.libs"))];
  for (const file of files) {
    const patch = clearExecutableStackOnDisk(file);
    const name = path.basename(file);
    if (!patch.ok) {
      result.failed.push(name);
      log(`whisper: could not clear the executable stack flag on ${name}: ${patch.reason}`);
      continue;
    }
    if (!patch.changed) continue;
    result.patched.push(name);
    log(`whisper: cleared the executable stack flag on ${name}`);
  }
  return result;
}

function librariesIn(dir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...librariesIn(full));
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith(".so") || entry.name.includes(".so.")) files.push(full);
  }
  return files;
}

function readU16(image: Buffer, at: number, little: boolean): number {
  return little ? image.readUInt16LE(at) : image.readUInt16BE(at);
}

function readU32(image: Buffer, at: number, little: boolean): number {
  return little ? image.readUInt32LE(at) : image.readUInt32BE(at);
}

function readU64(image: Buffer, at: number, little: boolean): number | null {
  const value = little ? image.readBigUInt64LE(at) : image.readBigUInt64BE(at);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(value);
}

function writeU32(image: Buffer, at: number, value: number, little: boolean): void {
  if (little) image.writeUInt32LE(value >>> 0, at);
  else image.writeUInt32BE(value >>> 0, at);
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "the file could not be read or written";
}
