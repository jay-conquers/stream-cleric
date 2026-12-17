import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { listZipFile, readZipMember } from "../src/shared/safe-archive";

const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CLASSIC_EOCD = 0x06054b50;

const LIMITS = { maxBytes: 1024 * 1024, maxEntries: 32, maxUncompressed: 1024 * 1024 };

interface FixtureEntry {
  name: string;
  data: Buffer;
  /** Saturate the central 32-bit sizes and local offset and carry a 0x0001 extra with the real values. */
  zip64?: boolean;
  /** Saturate diskStart too, so the ZIP64 extra carries the 4-byte disk number last. */
  zip64Disk?: boolean;
  /** Write these central extra bytes instead of the generated ones (malformed-extra cases). */
  extra?: Buffer;
  /** Force individual central fields to their saturated placeholders. */
  saturate?: ("compressed" | "uncompressed" | "localOffset")[];
}

interface Zip64EocdKnobs {
  /** Entry count written to the ZIP64 record (defaults to the real count). */
  count?: number;
  /** ZIP64 record signature (defaults to the real one). */
  signature?: number;
  /** Record offset written to the locator (defaults to where the record lands). */
  recordOffset?: number;
}

interface FixtureOptions {
  entries: FixtureEntry[];
  /** Emit a ZIP64 EOCD record and locator; undefined keeps the classic-only layout. */
  zip64?: Zip64EocdKnobs;
  /** Set the classic EOCD count/size/offset to their saturated placeholders. */
  saturateClassic?: boolean;
}

const dirs: string[] = [];

function writeFixture(options: FixtureOptions): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cleric-zip64-"));
  dirs.push(dir);
  const file = path.join(dir, "archive.zip");
  writeFileSync(file, zipFixture(options));
  return file;
}

function zip64Extra(values: { uncompressed: number; compressed: number; localOffset: number; disk?: boolean }): Buffer {
  const size = 8 + 8 + 8 + (values.disk ? 4 : 0);
  const extra = Buffer.alloc(4 + size);
  extra.writeUInt16LE(0x0001, 0);
  extra.writeUInt16LE(size, 2);
  extra.writeBigUInt64LE(BigInt(values.uncompressed), 4);
  extra.writeBigUInt64LE(BigInt(values.compressed), 12);
  extra.writeBigUInt64LE(BigInt(values.localOffset), 20);
  if (values.disk) extra.writeUInt32LE(0, 28);
  return extra;
}

/** Emit a stored (method 0) zip by hand: locals, central directory, optional ZIP64 EOCD + locator, classic EOCD. */
function zipFixture(options: FixtureOptions): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let localOffset = 0;
  for (const entry of options.entries) {
    const name = Buffer.from(entry.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc32(entry.data), 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, entry.data);

    const saturated = new Set(entry.saturate ?? []);
    const extra = entry.extra ?? (entry.zip64 ? zip64Extra({ uncompressed: entry.data.length, compressed: entry.data.length, localOffset, disk: entry.zip64Disk }) : Buffer.alloc(0));
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0, 8);
    record.writeUInt16LE(0, 10);
    record.writeUInt32LE(crc32(entry.data), 16);
    record.writeUInt32LE(entry.zip64 || saturated.has("compressed") ? 0xffffffff : entry.data.length, 20);
    record.writeUInt32LE(entry.zip64 || saturated.has("uncompressed") ? 0xffffffff : entry.data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt16LE(extra.length, 30);
    record.writeUInt16LE(entry.zip64Disk ? 0xffff : 0, 34);
    record.writeUInt32LE(0o100644 * 0x10000, 38);
    record.writeUInt32LE(entry.zip64 || saturated.has("localOffset") ? 0xffffffff : localOffset, 42);
    central.push(record, name, extra);

    localOffset += local.length + name.length + entry.data.length;
  }

  const centralOffset = localOffset;
  const centralBytes = Buffer.concat(central);
  const count = options.entries.length;
  parts.push(centralBytes);

  const classic = Buffer.alloc(22);
  classic.writeUInt32LE(CLASSIC_EOCD, 0);
  classic.writeUInt16LE(options.saturateClassic ? 0xffff : count, 8);
  classic.writeUInt16LE(options.saturateClassic ? 0xffff : count, 10);
  classic.writeUInt32LE(options.saturateClassic ? 0xffffffff : centralBytes.length, 12);
  classic.writeUInt32LE(options.saturateClassic ? 0xffffffff : centralOffset, 16);

  if (options.zip64) {
    const recordAt = centralOffset + centralBytes.length;
    const record = Buffer.alloc(56);
    record.writeUInt32LE(options.zip64.signature ?? ZIP64_EOCD, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(options.zip64.count ?? count), 24);
    record.writeBigUInt64LE(BigInt(options.zip64.count ?? count), 32);
    record.writeBigUInt64LE(BigInt(centralBytes.length), 40);
    record.writeBigUInt64LE(BigInt(centralOffset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(ZIP64_LOCATOR, 0);
    locator.writeBigUInt64LE(BigInt(options.zip64.recordOffset ?? recordAt), 8);
    locator.writeUInt32LE(1, 16);
    parts.push(record, locator);
  }
  parts.push(classic);
  return Buffer.concat(parts);
}

function list(file: string, limits = LIMITS) {
  return listZipFile(file, limits);
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("listZipFile ZIP64 end of central directory", () => {
  it("reads the true count, size, and offset from the ZIP64 record when the classic fields are saturated", () => {
    const file = writeFixture({
      entries: [
        { name: "a.txt", data: Buffer.from("alpha") },
        { name: "dir/b.bin", data: Buffer.from([1, 2, 3, 4]) },
      ],
      saturateClassic: true,
      zip64: {},
    });
    const listed = list(file);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries.map((entry) => entry.name)).toEqual(["a.txt", "dir/b.bin"]);
    expect(listed.entries.map((entry) => entry.uncompressed)).toEqual([5, 4]);
    // The second local header starts right after the first name + payload.
    expect(listed.entries.map((entry) => entry.localOffset)).toEqual([0, 30 + 5 + 5]);

    const first = readZipMember(file, listed.entries[0]!, 1024);
    expect(first.ok && first.bytes.toString("utf8")).toBe("alpha");
    const second = readZipMember(file, listed.entries[1]!, 1024);
    expect(second.ok && Buffer.from(second.bytes).equals(Buffer.from([1, 2, 3, 4]))).toBe(true);
  });

  it("accepts a PyTorch-style archive whose classic fields are not saturated", () => {
    const file = writeFixture({
      entries: [
        { name: "archive/data.pkl", data: Buffer.from("pickled") },
        { name: "archive/version", data: Buffer.from("3") },
      ],
      zip64: {},
    });
    const listed = list(file);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries.map((entry) => entry.name)).toEqual(["archive/data.pkl", "archive/version"]);
    expect(listed.entries.map((entry) => entry.uncompressed)).toEqual([7, 1]);
    const read = readZipMember(file, listed.entries[0]!, 1024);
    expect(read.ok && read.bytes.toString("utf8")).toBe("pickled");
  });

  it("refuses a ZIP64 record whose signature is wrong, never calling it a size problem", () => {
    const file = writeFixture({
      entries: [{ name: "a.txt", data: Buffer.from("alpha") }],
      saturateClassic: true,
      zip64: { signature: 0x06064b51 },
    });
    expect(list(file)).toEqual({ ok: false, error: "That archive is not a valid zip file." });
  });

  it("refuses a locator whose record offset is past the end of the file", () => {
    const file = writeFixture({
      entries: [{ name: "a.txt", data: Buffer.from("alpha") }],
      saturateClassic: true,
      zip64: { recordOffset: Number.MAX_SAFE_INTEGER },
    });
    expect(list(file)).toEqual({ ok: false, error: "That archive is not a valid zip file." });
  });
});

describe("listZipFile per-entry ZIP64 extras", () => {
  it("resolves saturated compressed, uncompressed, and local offset from the 0x0001 extra", () => {
    const payload = Buffer.from("zip64 payload");
    const file = writeFixture({
      entries: [
        { name: "first.txt", data: Buffer.from("plain") },
        { name: "second.txt", data: payload, zip64: true },
      ],
    });
    const listed = list(file);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const second = listed.entries[1]!;
    expect(second.uncompressed).toBe(payload.length);
    expect(second.compressed).toBe(payload.length);
    expect(second.localOffset).toBe(30 + "first.txt".length + 5);
    const read = readZipMember(file, second, 1024);
    expect(read.ok && Buffer.from(read.bytes).equals(payload)).toBe(true);
  });

  it("consumes the ZIP64 disk number when diskStart is saturated", () => {
    const payload = Buffer.from("disk extra");
    const file = writeFixture({ entries: [{ name: "disk.txt", data: payload, zip64: true, zip64Disk: true }] });
    const listed = list(file);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.entries[0]!.uncompressed).toBe(payload.length);
    expect(listed.entries[0]!.localOffset).toBe(0);
    const read = readZipMember(file, listed.entries[0]!, 1024);
    expect(read.ok && Buffer.from(read.bytes).equals(payload)).toBe(true);
  });

  it("refuses a saturated local offset with no ZIP64 extra block", () => {
    const file = writeFixture({ entries: [{ name: "broken.txt", data: Buffer.from("payload"), saturate: ["localOffset"] }] });
    expect(list(file)).toEqual({ ok: false, error: "That archive is not a valid zip file." });
  });

  it("refuses a saturated uncompressed size whose ZIP64 extra is too short", () => {
    const shortBlock = Buffer.alloc(4);
    shortBlock.writeUInt16LE(0x0001, 0);
    shortBlock.writeUInt16LE(0, 2);
    const file = writeFixture({ entries: [{ name: "short.txt", data: Buffer.from("payload"), saturate: ["uncompressed"], extra: shortBlock }] });
    expect(list(file)).toEqual({ ok: false, error: "That archive is not a valid zip file." });
  });
});

describe("listZipFile caps with ZIP64 values", () => {
  it("refuses a ZIP64 record declaring more entries than maxEntries", () => {
    const file = writeFixture({
      entries: [{ name: "a.txt", data: Buffer.from("alpha") }],
      saturateClassic: true,
      zip64: { count: 40 },
    });
    expect(list(file, { ...LIMITS, maxEntries: 32 })).toEqual({ ok: false, error: "That archive has too many files." });
  });

  it("refuses a resolved uncompressed sum above maxUncompressed", () => {
    const file = writeFixture({
      entries: [
        { name: "a.bin", data: Buffer.alloc(8, 1) },
        { name: "b.bin", data: Buffer.alloc(8, 2) },
      ],
      saturateClassic: true,
      zip64: {},
    });
    expect(list(file, { ...LIMITS, maxUncompressed: 10 })).toEqual({ ok: false, error: "That archive is too large." });
  });
});

describe("listZipFile classic archives", () => {
  it("lists and reads a plain zip exactly as before", () => {
    const file = writeFixture({
      entries: [
        { name: "hello.txt", data: Buffer.from("hello") },
        { name: "nested/world.bin", data: Buffer.from([9, 8, 7]) },
      ],
    });
    expect(list(file, { ...LIMITS, maxEntries: 1 })).toEqual({ ok: false, error: "That archive has too many files." });

    const ok = list(file);
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.entries.map((entry) => entry.name)).toEqual(["hello.txt", "nested/world.bin"]);
    expect(ok.entries.map((entry) => entry.localOffset)).toEqual([0, 30 + 9 + 5]);
    const read = readZipMember(file, ok.entries[1]!, 1024);
    expect(read.ok && Buffer.from(read.bytes).equals(Buffer.from([9, 8, 7]))).toBe(true);
  });
});
