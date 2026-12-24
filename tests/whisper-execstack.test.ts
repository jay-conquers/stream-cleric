import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearExecutableStack,
  clearExecutableStackOnDisk,
  patchCtranslate2ExecStack,
} from "../src/main/highlights/whisper-execstack";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-whisper-execstack-"));
  dirs.push(dir);
  return dir;
}

const PT_LOAD = 0x1;
const PT_GNU_STACK = 0x6474e551;

/** A minimal ELF64 little-endian image with a PT_LOAD and (optionally) PT_GNU_STACK. */
function syntheticElf(options: { gnuStackFlags?: number; withGnuStack?: boolean } = {}): Buffer {
  const withGnuStack = options.withGnuStack ?? true;
  const gnuStackFlags = options.gnuStackFlags ?? 0x7;
  const headerSize = 64;
  const programHeaderSize = 56;
  const count = withGnuStack ? 2 : 1;
  const header = Buffer.alloc(headerSize);
  header[0] = 0x7f;
  header[1] = 0x45;
  header[2] = 0x4c;
  header[3] = 0x46;
  header[4] = 2; // ELFCLASS64
  header[5] = 1; // little-endian
  header[6] = 1; // version
  header.writeUInt16LE(2, 16); // ET_EXEC
  header.writeUInt16LE(0x3e, 18); // x86-64
  header.writeUInt32LE(1, 20);
  header.writeBigUInt64LE(BigInt(headerSize), 32);
  header.writeUInt16LE(headerSize, 52);
  header.writeUInt16LE(programHeaderSize, 54);
  header.writeUInt16LE(count, 56);

  const table = Buffer.alloc(programHeaderSize * count);
  table.writeUInt32LE(PT_LOAD, 0);
  table.writeUInt32LE(0x5, 4); // R+X
  table.writeBigUInt64LE(BigInt(0), 8);
  table.writeBigUInt64LE(BigInt(0), 16);
  table.writeBigUInt64LE(BigInt(0), 24);
  table.writeBigUInt64LE(BigInt(0x100), 32);
  table.writeBigUInt64LE(BigInt(0x100), 40);
  table.writeBigUInt64LE(BigInt(0x1000), 48);
  if (withGnuStack) {
    const at = programHeaderSize;
    table.writeUInt32LE(PT_GNU_STACK, at);
    table.writeUInt32LE(gnuStackFlags, at + 4);
    table.writeBigUInt64LE(BigInt(0), at + 8);
    table.writeBigUInt64LE(BigInt(0), at + 16);
    table.writeBigUInt64LE(BigInt(0), at + 24);
    table.writeBigUInt64LE(BigInt(0), at + 32);
    table.writeBigUInt64LE(BigInt(0), at + 40);
    table.writeBigUInt64LE(BigInt(0x10), at + 48);
  }
  return Buffer.concat([header, table, Buffer.from("payload")]);
}

const GNU_STACK_FLAGS_AT = 64 + 56 + 4;

describe("ELF executable-stack patch", () => {
  it("clears PF_X from an RWE GNU_STACK header and changes nothing else", () => {
    const image = syntheticElf({ gnuStackFlags: 0x7 });
    const before = Buffer.from(image);
    const patch = clearExecutableStack(image);
    expect(patch).toEqual({ ok: true, changed: true, offset: GNU_STACK_FLAGS_AT });
    expect(image.readUInt32LE(GNU_STACK_FLAGS_AT)).toBe(0x6); // RW
    const expected = Buffer.from(before);
    expected.writeUInt32LE(0x6, GNU_STACK_FLAGS_AT);
    expect(image.equals(expected)).toBe(true);
    expect(image.readUInt32LE(64 + 4)).toBe(0x5); // the PT_LOAD flags are untouched
  });

  it("is a no-op on a second run and when the flag is already clear", () => {
    const image = syntheticElf({ gnuStackFlags: 0x7 });
    expect(clearExecutableStack(image)).toMatchObject({ ok: true, changed: true });
    const once = Buffer.from(image);
    expect(clearExecutableStack(image)).toEqual({ ok: true, changed: false, reason: "already-clear" });
    expect(image.equals(once)).toBe(true);

    const clear = syntheticElf({ gnuStackFlags: 0x6 });
    const clearBefore = Buffer.from(clear);
    expect(clearExecutableStack(clear)).toEqual({ ok: true, changed: false, reason: "already-clear" });
    expect(clear.equals(clearBefore)).toBe(true);
  });

  it("is a quiet no-op without a GNU_STACK header", () => {
    const image = syntheticElf({ withGnuStack: false });
    const before = Buffer.from(image);
    expect(clearExecutableStack(image)).toEqual({ ok: true, changed: false, reason: "no-gnu-stack" });
    expect(image.equals(before)).toBe(true);
  });

  it("refuses a file that is not an ELF", () => {
    expect(clearExecutableStack(Buffer.from("not an elf"))).toEqual({ ok: false, reason: "not-elf" });
  });

  it("patches ctranslate2 libraries on Linux, once, and is a no-op elsewhere", () => {
    const env = tempDir();
    // The provisioned layout: the standalone CPython archive unpacks into
    // `<env>/python/`, so site-packages is `<env>/python/lib/pythonX.Y/site-packages`.
    // ctranslate2 ships its shared libraries both in the package directory and
    // in `ctranslate2.libs` under a hashed file name.
    const python = path.join(env, "python");
    fs.mkdirSync(path.join(python, "bin"), { recursive: true });
    fs.writeFileSync(path.join(python, "bin", "python3"), "#!/bin/sh\n");
    const site = path.join(python, "lib", "python3.12", "site-packages");
    fs.mkdirSync(path.join(site, "ctranslate2"), { recursive: true });
    fs.mkdirSync(path.join(site, "ctranslate2.libs"), { recursive: true });
    const extension = path.join(site, "ctranslate2", "_ext.cpython-312-x86_64-linux-gnu.so");
    const library = path.join(site, "ctranslate2.libs", "libctranslate2-4a0c3452.so.4.5.0");
    fs.writeFileSync(extension, syntheticElf({ gnuStackFlags: 0x7 }));
    fs.writeFileSync(library, syntheticElf({ gnuStackFlags: 0x7 }));
    const logs: string[] = [];

    const first = patchCtranslate2ExecStack({ envDir: env, platform: "linux", pythonVersion: "3.12.16", log: (line) => logs.push(line) });
    expect(first.failed).toEqual([]);
    expect(first.patched.sort()).toEqual(["_ext.cpython-312-x86_64-linux-gnu.so", "libctranslate2-4a0c3452.so.4.5.0"]);
    expect(fs.readFileSync(library).readUInt32LE(GNU_STACK_FLAGS_AT)).toBe(0x6);
    expect(fs.readFileSync(extension).readUInt32LE(GNU_STACK_FLAGS_AT)).toBe(0x6);
    expect(logs.join("\n")).toContain("cleared the executable stack flag");

    const second = patchCtranslate2ExecStack({ envDir: env, platform: "linux", pythonVersion: "3.12.16" });
    expect(second).toEqual({ patched: [], failed: [] });

    fs.writeFileSync(library, syntheticElf({ gnuStackFlags: 0x7 }));
    const mac = patchCtranslate2ExecStack({ envDir: env, platform: "darwin", pythonVersion: "3.12.16" });
    expect(mac).toEqual({ patched: [], failed: [] });
    expect(fs.readFileSync(library).readUInt32LE(GNU_STACK_FLAGS_AT)).toBe(0x7);
  });

  it("logs a patch failure without throwing", () => {
    const env = tempDir();
    const site = path.join(env, "python", "lib", "python3.12", "site-packages", "ctranslate2");
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, "broken.so"), "not an elf");
    const logs: string[] = [];
    const result = patchCtranslate2ExecStack({ envDir: env, platform: "linux", pythonVersion: "3.12.16", log: (line) => logs.push(line) });
    expect(result).toEqual({ patched: [], failed: ["broken.so"] });
    expect(logs.join("\n")).toContain("broken.so");
    expect(clearExecutableStackOnDisk(path.join(env, "missing.so"))).toMatchObject({ ok: false });
  });
});
