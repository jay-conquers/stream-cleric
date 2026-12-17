import fs from "node:fs";
import path from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";

export interface ArchiveFile {
  name: string;
  bytes: Uint8Array;
  /** Relative symlink target. Empty for a normal file. */
  link: string;
}

/** A path that stays inside root. Absolute paths, drive letters, and .. are refused. */
export function safeChildPath(root: string, entry: string): string | null {
  if (!entry || entry.includes("\0")) return null;
  const normalized = entry.replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return null;
  const parts = normalized.split("/").filter((part) => part.length > 0 && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === "..")) return null;
  const dest = path.resolve(root, ...parts);
  const base = path.resolve(root);
  if (dest !== base && !dest.startsWith(base + path.sep)) return null;
  return dest;
}

export function readTar(bytes: Uint8Array): { ok: true; files: ArchiveFile[] } | { ok: false; error: string } {
  const files: ArchiveFile[] = [];
  let offset = 0;
  let longName = "";
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((byte) => byte === 0)) break;
    const size = parseOctal(header.subarray(124, 136));
    if (size == null || size > bytes.length) return { ok: false, error: "The archive is not a valid tar file." };
    const type = header[156] ?? 0;
    const prefix = textField(header.subarray(345, 500));
    const name = longName || (prefix ? `${prefix}/${textField(header.subarray(0, 100))}` : textField(header.subarray(0, 100)));
    longName = "";
    const data = bytes.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (type === 76) {
      longName = new TextDecoder().decode(data).replace(/\0+$/, "");
      continue;
    }
    if (type === 53) continue;
    if (type === 50) {
      const link = safeLink(textField(header.subarray(157, 257)));
      if (!name || !link) return { ok: false, error: "The archive contains a link that leaves the destination." };
      files.push({ name, bytes: new Uint8Array(), link });
      continue;
    }
    if (type !== 0 && type !== 48) continue;
    if (!name) continue;
    files.push({ name, bytes: data, link: "" });
  }
  return { ok: true, files };
}

export function readTarGz(bytes: Uint8Array): { ok: true; files: ArchiveFile[] } | { ok: false; error: string } {
  try {
    return readTar(gunzipSync(bytes));
  } catch {
    return { ok: false, error: "The archive is not a gzip file." };
  }
}

export function readZip(bytes: Uint8Array): { ok: true; files: ArchiveFile[] } | { ok: false; error: string } {
  const view = Buffer.from(bytes);
  const eocd = findEocd(view);
  if (eocd < 0) return readZipLocal(view);
  const count = view.readUInt16LE(eocd + 10);
  let cursor = view.readUInt32LE(eocd + 16);
  const files: ArchiveFile[] = [];
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > view.length || view.readUInt32LE(cursor) !== 0x02014b50) return { ok: false, error: "The archive is not a valid zip file." };
    const method = view.readUInt16LE(cursor + 10);
    const compressed = view.readUInt32LE(cursor + 20);
    const nameLength = view.readUInt16LE(cursor + 28);
    const extraLength = view.readUInt16LE(cursor + 30);
    const commentLength = view.readUInt16LE(cursor + 32);
    const local = view.readUInt32LE(cursor + 42);
    const name = view.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    cursor += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (local + 30 > view.length || view.readUInt32LE(local) !== 0x04034b50) return { ok: false, error: "The archive is not a valid zip file." };
    const localName = view.readUInt16LE(local + 26);
    const localExtra = view.readUInt16LE(local + 28);
    const start = local + 30 + localName + localExtra;
    const slice = view.subarray(start, start + compressed);
    if (slice.length !== compressed) return { ok: false, error: "The archive is not a valid zip file." };
    const data = inflateZip(method, slice);
    if (!data) return { ok: false, error: "The archive is not a valid zip file." };
    files.push({ name, bytes: data, link: "" });
  }
  return { ok: true, files };
}

/** Write every file, or nothing if any name would leave the destination. */
export function extractArchive(bytes: Uint8Array, root: string, kind: "tar.gz" | "zip"): { ok: true; files: string[] } | { ok: false; error: string } {
  const read = kind === "zip" ? readZip(bytes) : readTarGz(bytes);
  if (!read.ok) return read;
  const planned: { dest: string; bytes: Uint8Array; link: string }[] = [];
  for (const file of read.files) {
    const dest = safeChildPath(root, file.name);
    if (!dest || (file.link && !safeLink(file.link))) return { ok: false, error: "The archive contains a path that leaves the destination." };
    planned.push({ dest, bytes: file.bytes, link: file.link });
  }
  fs.mkdirSync(root, { recursive: true });
  const written: string[] = [];
  for (const file of planned) {
    fs.mkdirSync(path.dirname(file.dest), { recursive: true });
    if (file.link) fs.symlinkSync(file.link, file.dest);
    else fs.writeFileSync(file.dest, file.bytes);
    written.push(file.dest);
  }
  return { ok: true, files: written };
}

function safeLink(target: string): string | null {
  if (!target || target.includes("\0") || target.startsWith("/") || /^[A-Za-z]:/.test(target)) return null;
  if (target.replace(/\\/g, "/").split("/").some((part) => part === "..")) return null;
  return target;
}

function textField(bytes: Uint8Array): string {
  const end = bytes.indexOf(0);
  const slice = end >= 0 ? bytes.subarray(0, end) : bytes;
  return new TextDecoder().decode(slice).trim();
}

function parseOctal(bytes: Uint8Array): number | null {
  const text = textField(bytes).replace(/\s/g, "");
  if (!text || !/^[0-7]+$/.test(text)) return null;
  const value = parseInt(text, 8);
  return Number.isFinite(value) ? value : null;
}

function findEocd(view: Buffer): number {
  const start = Math.max(0, view.length - 66_000);
  for (let index = view.length - 22; index >= start; index -= 1) {
    if (view.readUInt32LE(index) === 0x06054b50) return index;
  }
  return -1;
}

function inflateZip(method: number, slice: Buffer): Uint8Array | null {
  if (method === 0) return slice;
  if (method !== 8) return null;
  try {
    return inflateRawSync(slice);
  } catch {
    return null;
  }
}

export interface ZipEntryInfo {
  name: string;
  method: number;
  flags: number;
  compressed: number;
  uncompressed: number;
  localOffset: number;
  /** Unix mode in the high 16 bits when the archiver set one. 0 from many Windows zips. */
  external: number;
}

export interface ZipListLimits {
  /** The zip file itself may not be larger than this. The whole file is not read. */
  maxBytes: number;
  maxEntries: number;
  /** Sum of declared uncompressed sizes. Checked before any inflate. */
  maxUncompressed: number;
}

const ZIP_CENTRAL_MAX = 8 * 1024 * 1024;

/**
 * Read a zip's central directory without inflating it.
 * ZIP64 end-of-central-directory records and per-entry ZIP64 extras are
 * honored (PyTorch writes them even for small archives). Encryption, a
 * malformed ZIP64 structure, and a directory that claims to be huge are
 * refused.
 */
export function listZipFile(file: string, limits: ZipListLimits): { ok: true; entries: ZipEntryInfo[] } | { ok: false; error: string } {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return { ok: false, error: "That archive is not a valid zip file." };
  }
  if (!stat.isFile()) return { ok: false, error: "That archive is not a valid zip file." };
  if (stat.size > limits.maxBytes) return { ok: false, error: "That archive is too large." };
  if (stat.size < 22) return { ok: false, error: "That archive is not a valid zip file." };
  const fd = fs.openSync(file, "r");
  try {
    const tailLen = Math.min(stat.size, 66_000);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, stat.size - tailLen);
    const eocdRel = findEocd(tail);
    if (eocdRel < 0) return { ok: false, error: "That archive is not a valid zip file." };
    let count = tail.readUInt16LE(eocdRel + 10);
    let centralSize = tail.readUInt32LE(eocdRel + 12);
    let centralOffset = tail.readUInt32LE(eocdRel + 16);
    if (eocdRel >= 20 && tail.readUInt32LE(eocdRel - 20) === 0x07064b50) {
      // A ZIP64 locator sits just before the classic EOCD. Its record holds
      // the true count/size/offset; there is no fallback to the classic
      // fields (those are saturated placeholders in a real ZIP64 archive).
      const recordOffset = tail.readBigUInt64LE(eocdRel - 20 + 8);
      if (recordOffset > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, error: "That archive is too large." };
      const recordAt = Number(recordOffset);
      const record = Buffer.alloc(56);
      if (recordAt + 56 > stat.size || fs.readSync(fd, record, 0, 56, recordAt) !== 56 || record.readUInt32LE(0) !== 0x06064b50) {
        return { ok: false, error: "That archive is not a valid zip file." };
      }
      const count64 = record.readBigUInt64LE(32);
      const size64 = record.readBigUInt64LE(40);
      const offset64 = record.readBigUInt64LE(48);
      const safeMax = BigInt(Number.MAX_SAFE_INTEGER);
      if (count64 > safeMax || size64 > safeMax || offset64 > safeMax) return { ok: false, error: "That archive is too large." };
      count = Number(count64);
      centralSize = Number(size64);
      centralOffset = Number(offset64);
    }
    if (count > limits.maxEntries) return { ok: false, error: "That archive has too many files." };
    if (centralSize > ZIP_CENTRAL_MAX || centralOffset > stat.size || centralSize > stat.size - centralOffset) {
      return { ok: false, error: "That archive is not a valid zip file." };
    }
    const central = Buffer.alloc(centralSize);
    if (centralSize > 0 && fs.readSync(fd, central, 0, centralSize, centralOffset) !== centralSize) {
      return { ok: false, error: "That archive is not a valid zip file." };
    }
    return parseCentral(central, count, limits.maxUncompressed);
  } finally {
    fs.closeSync(fd);
  }
}

/** Inflate one entry, stopping if the output would pass `maxOut`. */
export function readZipMember(file: string, entry: ZipEntryInfo, maxOut: number): { ok: true; bytes: Buffer } | { ok: false; error: string } {
  if (entry.flags & 0x1) return { ok: false, error: "That archive is not a valid zip file." };
  if (entry.method !== 0 && entry.method !== 8) return { ok: false, error: "That archive is not a valid zip file." };
  // The compressed buffer is allocated up front, so it has the same cap as the output.
  if (entry.uncompressed > maxOut || entry.compressed > maxOut) return { ok: false, error: "That archive is too large." };
  if (entry.compressed === 0) return { ok: true, bytes: Buffer.alloc(0) };
  const fd = fs.openSync(file, "r");
  try {
    const header = Buffer.alloc(30);
    if (fs.readSync(fd, header, 0, 30, entry.localOffset) < 30 || header.readUInt32LE(0) !== 0x04034b50) {
      return { ok: false, error: "That archive is not a valid zip file." };
    }
    const nameLen = header.readUInt16LE(26);
    const extraLen = header.readUInt16LE(28);
    const start = entry.localOffset + 30 + nameLen + extraLen;
    const compressed = Buffer.alloc(entry.compressed);
    if (fs.readSync(fd, compressed, 0, entry.compressed, start) !== entry.compressed) {
      return { ok: false, error: "That archive is not a valid zip file." };
    }
    if (entry.method === 0) return { ok: true, bytes: compressed };
    try {
      const out = inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.uncompressed) });
      if (out.length > maxOut) return { ok: false, error: "That archive is too large." };
      return { ok: true, bytes: out };
    } catch {
      return { ok: false, error: "That archive is too large." };
    }
  } finally {
    fs.closeSync(fd);
  }
}

function parseCentral(view: Buffer, count: number, maxUncompressed: number): { ok: true; entries: ZipEntryInfo[] } | { ok: false; error: string } {
  const entries: ZipEntryInfo[] = [];
  let cursor = 0;
  let unpacked = 0;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > view.length || view.readUInt32LE(cursor) !== 0x02014b50) return { ok: false, error: "That archive is not a valid zip file." };
    const flags = view.readUInt16LE(cursor + 8);
    const method = view.readUInt16LE(cursor + 10);
    let compressed = view.readUInt32LE(cursor + 20);
    let uncompressed = view.readUInt32LE(cursor + 24);
    const nameLength = view.readUInt16LE(cursor + 28);
    const extraLength = view.readUInt16LE(cursor + 30);
    const commentLength = view.readUInt16LE(cursor + 32);
    const diskStart = view.readUInt16LE(cursor + 34);
    const external = view.readUInt32LE(cursor + 38);
    let localOffset = view.readUInt32LE(cursor + 42);
    const name = view.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const extraStart = cursor + 46 + nameLength;
    cursor += 46 + nameLength + extraLength + commentLength;
    const need = {
      uncompressed: uncompressed === 0xffffffff,
      compressed: compressed === 0xffffffff,
      localOffset: localOffset === 0xffffffff,
      diskStart: diskStart === 0xffff,
    };
    if (need.uncompressed || need.compressed || need.localOffset || need.diskStart) {
      const resolved = readZip64Extra(view, extraStart, extraStart + extraLength, need);
      if (!resolved.ok) return resolved;
      if (resolved.uncompressed !== undefined) uncompressed = resolved.uncompressed;
      if (resolved.compressed !== undefined) compressed = resolved.compressed;
      if (resolved.localOffset !== undefined) localOffset = resolved.localOffset;
    }
    if (!name.endsWith("/")) {
      unpacked += uncompressed;
      if (unpacked > maxUncompressed) return { ok: false, error: "That archive is too large." };
    }
    entries.push({ name, method, flags, compressed, uncompressed, localOffset, external });
  }
  return { ok: true, entries };
}

/** Resolve the saturated classic fields from the entry's ZIP64 extra block (0x0001). */
function readZip64Extra(
  view: Buffer,
  start: number,
  end: number,
  need: { uncompressed: boolean; compressed: boolean; localOffset: boolean; diskStart: boolean },
): { ok: true; uncompressed?: number; compressed?: number; localOffset?: number } | { ok: false; error: string } {
  const invalid = { ok: false, error: "That archive is not a valid zip file." } as const;
  if (end > view.length || start > end) return invalid;
  const values: { uncompressed?: number; compressed?: number; localOffset?: number } = {};
  let cursor = start;
  while (cursor + 4 <= end) {
    const headerId = view.readUInt16LE(cursor);
    const dataSize = view.readUInt16LE(cursor + 2);
    const dataStart = cursor + 4;
    const dataEnd = dataStart + dataSize;
    if (dataEnd > end) return invalid;
    if (headerId === 0x0001) {
      let at = dataStart;
      // ZIP64 values appear in a fixed order, each only for a saturated
      // 32-bit counterpart. Read them in that order, bounds-checked.
      const take = (key: "uncompressed" | "compressed" | "localOffset"): { ok: false; error: string } | null => {
        if (at + 8 > dataEnd) return invalid;
        const value = view.readBigUInt64LE(at);
        at += 8;
        if (value > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, error: "That archive is too large." };
        values[key] = Number(value);
        return null;
      };
      if (need.uncompressed) {
        const problem = take("uncompressed");
        if (problem) return problem;
      }
      if (need.compressed) {
        const problem = take("compressed");
        if (problem) return problem;
      }
      if (need.localOffset) {
        const problem = take("localOffset");
        if (problem) return problem;
      }
      // The disk number is four bytes; the value is unused.
      if (need.diskStart && at + 4 > dataEnd) return invalid;
      return { ok: true, ...values };
    }
    cursor = dataEnd;
  }
  return invalid;
}

function readZipLocal(view: Buffer): { ok: true; files: ArchiveFile[] } | { ok: false; error: string } {
  const files: ArchiveFile[] = [];
  let offset = 0;
  while (offset + 30 <= view.length) {
    if (view.readUInt32LE(offset) !== 0x04034b50) break;
    const flags = view.readUInt16LE(offset + 6);
    const method = view.readUInt16LE(offset + 8);
    const compressed = view.readUInt32LE(offset + 18);
    const nameLength = view.readUInt16LE(offset + 26);
    const extraLength = view.readUInt16LE(offset + 28);
    if (flags & 0x1 || flags & 0x8) return { ok: false, error: "The archive is not a valid zip file." };
    const name = view.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const start = offset + 30 + nameLength + extraLength;
    const slice = view.subarray(start, start + compressed);
    offset = start + compressed;
    if (name.endsWith("/")) continue;
    const data = inflateZip(method, slice);
    if (!data) return { ok: false, error: "The archive is not a valid zip file." };
    files.push({ name, bytes: data, link: "" });
  }
  return { ok: true, files };
}
