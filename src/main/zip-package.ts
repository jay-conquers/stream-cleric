/**
 * Read and write the zip packages the layout editor installs.
 * Names and sizes are taken from the central directory. The bytes stay in
 * memory. Nothing here writes a path from the archive onto disk.
 */

import { deflateRawSync, inflateRawSync } from "node:zlib";
import { archiveExtensionProblem, pathProblem } from "../shared/widget-package";

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

export interface ZipLimits {
  compressed: number;
  unpacked: number;
  files: number;
}

export interface ZipEntry {
  name: string;
  bytes: Buffer;
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

export function readZip(buffer: Buffer, limits: ZipLimits): ZipEntry[] {
  if (buffer.length > limits.compressed) {
    throw new Error(`That package is ${buffer.length} bytes. The limit is ${limits.compressed} bytes.`);
  }
  const eocd = findEocd(buffer);
  if (eocd < 0) throw new Error("That zip is not a package.");
  if (eocd >= 20 && buffer.readUInt32LE(eocd - 20) === ZIP64_LOCATOR) throw new Error("That zip uses Zip64.");
  if (buffer.readUInt16LE(eocd + 4) !== 0 || buffer.readUInt16LE(eocd + 6) !== 0) throw new Error("That zip is not a package.");
  const count = buffer.readUInt16LE(eocd + 10);
  const size = buffer.readUInt32LE(eocd + 12);
  const offset = buffer.readUInt32LE(eocd + 16);
  if (offset > buffer.length || size > buffer.length - offset) throw new Error("That zip is not a package.");
  return readCentral(buffer, offset, count, limits);
}

export function writeZip(entries: readonly ZipEntry[]): Buffer {
  const names = new Set<string>();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    if (names.has(entry.name)) throw new Error(`That package lists ${entry.name} twice.`);
    names.add(entry.name);
    const problem = pathProblem(entry.name) ?? archiveExtensionProblem(entry.name);
    if (problem) throw new Error(problem);
    const compressed = deflateRawSync(entry.bytes);
    const method = compressed.length < entry.bytes.length ? 8 : 0;
    const payload = method === 8 ? compressed : entry.bytes;
    const crc = crc32(entry.bytes);
    const name = Buffer.from(entry.name, "utf8");
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(1 << 11, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    locals.push(local, payload);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(1 << 11, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(entry.bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + payload.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(EOCD, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

function readCentral(buffer: Buffer, start: number, count: number, limits: ZipLimits): ZipEntry[] {
  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let unpacked = 0;
  let cursor = start;
  for (let index = 0; index < count; index += 1) {
    need(buffer, cursor, 46);
    if (buffer.readUInt32LE(cursor) !== CENTRAL) throw new Error("That zip is not a package.");
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const external = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    if ([compressedSize, uncompressedSize, localOffset].includes(0xffffffff)) throw new Error("That zip uses Zip64.");
    need(buffer, cursor + 46, nameLength + extraLength + commentLength);
    const name = decodeName(buffer.subarray(cursor + 46, cursor + 46 + nameLength));
    cursor += 46 + nameLength + extraLength + commentLength;
    if ((external >>> 16 & 0o170000) === 0o120000) throw new Error(`That package contains a symlink: ${name}.`);
    if (name.endsWith("/")) {
      const problem = pathProblem(name.slice(0, -1));
      if (problem) throw new Error(problem);
      continue;
    }
    const path = pathProblem(name);
    if (path) throw new Error(path);
    const extension = archiveExtensionProblem(name);
    if (extension) throw new Error(extension);
    if (seen.has(name)) throw new Error(`That package lists ${name} twice.`);
    seen.add(name);
    if (entries.length >= limits.files) throw new Error(`That package has ${entries.length + 1} files. The limit is ${limits.files}.`);
    if (flags & 1) throw new Error("That zip is encrypted.");
    if (method !== 0 && method !== 8) throw new Error(`That zip uses compression method ${method}.`);
    if (uncompressedSize > limits.unpacked || unpacked > limits.unpacked - uncompressedSize) {
      throw new Error(`That package unpacks past ${limits.unpacked} bytes.`);
    }
    const bytes = readLocal(buffer, localOffset, method, compressedSize, uncompressedSize, crc, name);
    unpacked += bytes.length;
    entries.push({ name, bytes });
  }
  if (cursor > buffer.length) throw new Error("That zip is not a package.");
  return entries;
}

function readLocal(
  buffer: Buffer,
  offset: number,
  method: number,
  compressedSize: number,
  uncompressedSize: number,
  crc: number,
  name: string,
): Buffer {
  need(buffer, offset, 30);
  if (buffer.readUInt32LE(offset) !== LOCAL) throw new Error("That zip is not a package.");
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const dataAt = offset + 30 + nameLength + extraLength;
  need(buffer, dataAt, compressedSize);
  const compressed = buffer.subarray(dataAt, dataAt + compressedSize);
  let bytes: Buffer;
  if (method === 0) {
    if (compressed.length !== uncompressedSize) throw new Error(`That zip entry size does not match: ${name}.`);
    bytes = Buffer.from(compressed);
  } else {
    try {
      bytes = inflateRawSync(compressed, { maxOutputLength: uncompressedSize });
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (code === "ERR_BUFFER_TOO_LARGE") throw new Error(`That package unpacks past ${uncompressedSize} bytes.`);
      throw new Error(`That zip entry is corrupt: ${name}.`);
    }
    if (bytes.length !== uncompressedSize) throw new Error(`That zip entry size does not match: ${name}.`);
  }
  if (crc32(bytes) !== crc) throw new Error(`That zip entry is corrupt: ${name}.`);
  return bytes;
}

function findEocd(buffer: Buffer): number {
  const start = Math.max(0, buffer.length - (22 + 65535));
  for (let i = buffer.length - 22; i >= start; i -= 1) {
    if (buffer.readUInt32LE(i) !== EOCD) continue;
    const comment = buffer.readUInt16LE(i + 20);
    if (i + 22 + comment === buffer.length) return i;
  }
  return -1;
}

function decodeName(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("That zip is not a package.");
  }
}

function need(buffer: Buffer, offset: number, length: number): void {
  if (offset < 0 || length < 0 || offset + length > buffer.length) throw new Error("That zip is not a package.");
}

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
