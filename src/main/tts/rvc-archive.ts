/**
 * Unpack the pinned CPython archive into the engine staging directory.
 *
 * Links that leave the destination are refused. A bad archive writes nothing.
 */

import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { safeChildPath } from "../../shared/safe-archive";

export function extractPythonArchive(bytes: Uint8Array, destDir: string): { ok: true } | { ok: false; error: string } {
  let raw: Buffer;
  try {
    raw = gunzipSync(bytes);
  } catch {
    return { ok: false, error: "The Python archive could not be read. Nothing was installed." };
  }
  const planned: { dest: string; bytes: Uint8Array; link: string }[] = [];
  let offset = 0;
  let longName = "";
  while (offset + 512 <= raw.length) {
    const header = raw.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((byte) => byte === 0)) break;
    const size = parseOctal(header.subarray(124, 136));
    if (size == null || size > raw.length) return { ok: false, error: "The Python archive could not be read. Nothing was installed." };
    const type = header[156] ?? 0;
    const prefix = tarText(header.subarray(345, 500));
    const name = longName || (prefix ? `${prefix}/${tarText(header.subarray(0, 100))}` : tarText(header.subarray(0, 100)));
    longName = "";
    const data = raw.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (type === 76) {
      longName = new TextDecoder().decode(data).replace(/\0+$/, "");
      continue;
    }
    if (type === 53 || !name) continue;
    const dest = safeChildPath(destDir, name);
    if (!dest) return { ok: false, error: "The Python archive contains a path that leaves the destination." };
    if (type === 50) {
      const link = tarText(header.subarray(157, 257));
      if (!archiveLinkOk(name, link)) return { ok: false, error: "The Python archive contains a link that leaves the destination." };
      planned.push({ dest, bytes: new Uint8Array(), link });
      continue;
    }
    if (type !== 0 && type !== 48) continue;
    planned.push({ dest, bytes: data, link: "" });
  }
  fs.mkdirSync(destDir, { recursive: true });
  try {
    for (const file of planned) {
      fs.mkdirSync(path.dirname(file.dest), { recursive: true });
      if (file.link) fs.symlinkSync(file.link, file.dest);
      else fs.writeFileSync(file.dest, file.bytes);
    }
  } catch {
    fs.rmSync(destDir, { recursive: true, force: true });
    return { ok: false, error: "The Python archive could not be unpacked. Nothing was installed." };
  }
  return { ok: true };
}

function tarText(bytes: Uint8Array): string {
  const end = bytes.indexOf(0);
  const slice = end >= 0 ? bytes.subarray(0, end) : bytes;
  return new TextDecoder().decode(slice).trim();
}

function parseOctal(bytes: Uint8Array): number | null {
  const text = tarText(bytes).replace(/\s/g, "");
  if (!text || !/^[0-7]+$/.test(text)) return null;
  const value = parseInt(text, 8);
  return Number.isFinite(value) ? value : null;
}

function archiveLinkOk(entryName: string, target: string): boolean {
  if (!target || target.includes("\0")) return false;
  const raw = target.replace(/\\/g, "/");
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return false;
  const dir = path.posix.dirname(entryName.replace(/\\/g, "/"));
  const resolved = path.posix.normalize(path.posix.join(dir, raw));
  return resolved.length > 0 && resolved !== ".." && !resolved.startsWith("../");
}
