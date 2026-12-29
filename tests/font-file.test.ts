import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brotliCompressSync, brotliDecompressSync, deflateSync, inflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { FontLibrary, serveInstalledFont } from "../src/main/font-library";
import { DEFAULT_FONT } from "../src/shared/chat-overlay";
import {
  FONT_BYTE_LIMIT,
  FONT_ID,
  checkFont,
  textPaint,
} from "../src/shared/font-file";
import { PACKAGE_FONT_BYTES } from "../src/shared/widget-package";
import { WIDGET_CSP } from "../src/shared/widget-sandbox";
import { expectPrivateMode } from "./expect-mode";

const hooks = {
  brotli: (bytes: Uint8Array) => brotliDecompressSync(bytes),
  inflate: (bytes: Uint8Array) => inflateSync(bytes),
};

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("font checker", () => {
  it("accepts a generated TTF and refuses a renamed PNG, an oversized file, a bad WOFF2, a duplicate family, and an empty name table", async () => {
    expect(PACKAGE_FONT_BYTES).toBe(FONT_BYTE_LIMIT);
    const face = ttf("Test Face");
    expect(checkFont(face, "TestFace.ttf")).toEqual({ ok: true, family: "Test Face", format: "ttf" });
    expect(checkFont(ttf("True Type", Buffer.from("true")), "face.ttf")).toMatchObject({ ok: true, format: "ttf" });
    expect(checkFont(ttf("Type One", Buffer.from("typ1")), "face.ttf")).toMatchObject({ ok: true, family: "Type One" });
    expect(checkFont(ttf("Open Face", Buffer.from("OTTO")), "face.otf")).toEqual({ ok: true, family: "Open Face", format: "otf" });
    expect(checkFont(woff("Woff Face"), "face.woff", { decode: hooks })).toEqual({ ok: true, family: "Woff Face", format: "woff" });
    expect(checkFont(woffCompressed("Packed Face"), "face.woff", { decode: hooks })).toMatchObject({ ok: true, family: "Packed Face" });
    expect(checkFont(woff2("Woff Two"), "face.woff2", { decode: hooks })).toEqual({ ok: true, family: "Woff Two", format: "woff2" });

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(checkFont(png, "photo.ttf")).toMatchObject({ ok: false, reason: "That file's contents do not match its extension." });
    expect(checkFont(Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.alloc(FONT_BYTE_LIMIT)]), "huge.ttf").ok).toBe(false);
    expect(checkFont(Buffer.from("not a woff2 font"), "bad.woff2")).toMatchObject({ ok: false });
    expect(checkFont(woff2WithoutName(), "noname.woff2", { decode: hooks })).toMatchObject({ ok: false, reason: "That font's name table could not be read." });
    expect(checkFont(woff2Broken(), "broken.woff2", { decode: hooks })).toMatchObject({ ok: false, reason: "That font's name table could not be read." });
    expect(checkFont(emptyNameTtf(), "empty.ttf")).toMatchObject({ ok: false, reason: "That font has no family name." });
    expect(checkFont(ttf("http://example.invalid/face"), "url.ttf")).toMatchObject({ ok: true, family: "http://example.invalid/face" });

    const dir = temp();
    const library = new FontLibrary(dir);
    const first = await library.install(face, "TestFace.ttf");
    expect(FONT_ID.test(first.id)).toBe(true);
    await expect(library.install(ttf("Test Face"), "again.ttf")).rejects.toThrow(/already installed/);
    expect(library.list()).toEqual([first]);
    expect(library.read(first.id)?.bytes.equals(face)).toBe(true);
    expectPrivateMode(path.join(dir, "fonts", `${first.id}.ttf`), 0o600);
    expectPrivateMode(path.join(dir, "fonts.json"), 0o600);

    const saved = JSON.parse(fs.readFileSync(path.join(dir, "fonts.json"), "utf8")) as { fonts: Record<string, unknown>[] };
    expect(saved.fonts[0]).toEqual({
      id: first.id,
      family: "Test Face",
      format: "ttf",
      bytes: face.length,
      sha256: createHash("sha256").update(face).digest("hex"),
    });
    expect(saved.fonts[0]?.path).toBeUndefined();
    expect(saved.fonts[0]?.url).toBeUndefined();

    const canary = path.join(dir, "canary.bin");
    fs.writeFileSync(canary, Buffer.from("CANARY"));
    saved.fonts[0].path = canary;
    saved.fonts[0].url = "http://example.invalid/font.ttf";
    fs.writeFileSync(path.join(dir, "fonts.json"), JSON.stringify(saved));
    const reloaded = new FontLibrary(dir);
    expect(reloaded.read(first.id)?.bytes.equals(face)).toBe(true);
    expect(fs.readFileSync(canary, "utf8")).toBe("CANARY");
    expect(JSON.stringify(reloaded.faces())).not.toContain("canary");
    expect(JSON.stringify(reloaded.faces())).not.toContain("http");

    const ghost = "ab".repeat(16);
    saved.fonts.push({ id: ghost, family: "Ghost", format: "ttf", bytes: 4, sha256: "a".repeat(64), path: canary });
    fs.writeFileSync(path.join(dir, "fonts.json"), JSON.stringify(saved));
    expect(new FontLibrary(dir).read(ghost)).toBeNull();
    expect(fs.readFileSync(canary, "utf8")).toBe("CANARY");

    const tampered = Buffer.from(face);
    tampered[tampered.length - 1] ^= 0xff;
    fs.writeFileSync(path.join(dir, "fonts", `${first.id}.ttf`), tampered);
    expect(new FontLibrary(dir).read(first.id)).toBeNull();
  });

  it("turns a legacy path into an id and clears a missing path", async () => {
    const dir = temp();
    const library = new FontLibrary(dir);
    const file = path.join(dir, "card.ttf");
    fs.writeFileSync(file, ttf("Card Face"));
    const id = await library.adoptPath(file);
    expect(FONT_ID.test(id)).toBe(true);
    expect(library.list()[0]?.family).toBe("Card Face");
    expect(await library.adoptPath(file)).toBe(id);
    expect(await library.adoptPath(path.join(dir, "missing.ttf"))).toBe("");
    const bad = path.join(dir, "bad.ttf");
    fs.writeFileSync(bad, Buffer.from("nope"));
    expect(await library.adoptPath(bad)).toBe("");
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "fonts.json"), "utf8")) as { fonts: Record<string, unknown>[] };
    expect(raw.fonts[0]?.path).toBeUndefined();
  });

  it("serves a font by id and refuses a path in the URL", async () => {
    const dir = temp();
    const library = new FontLibrary(dir);
    const bytes = ttf("Routed");
    const font = await library.install(bytes, "routed.ttf");
    const served = await serveInstalledFont(library, `/overlay/font/${font.id}`);
    expect(served.status).toBe(200);
    expect(served.headers["Cache-Control"]).toBe("no-store");
    expect(served.headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(served.headers["Content-Type"]).toBe("font/ttf");
    expect(served.body?.equals(bytes)).toBe(true);
    expect((await serveInstalledFont(library, "/overlay/font/../secrets")).status).toBe(404);
    expect((await serveInstalledFont(library, `/overlay/font/${encodeURIComponent("../../etc/passwd")}`)).status).toBe(404);
    expect((await serveInstalledFont(library, "/overlay/tts-font")).status).toBe(404);
    expect((await serveInstalledFont(library, `/overlay/font/${"c".repeat(32)}`)).status).toBe(404);
  });

  it("writes the three smoothing declarations and an integer size, and a missing id uses the system font", () => {
    const id = "a".repeat(32);
    const off = textPaint({ fontId: id, size: 18.6, smoothing: false, faces: [{ id }], fallback: DEFAULT_FONT, fallbackSize: 48 });
    expect(off.fontSize).toBe("19px");
    expect(off.webkitFontSmoothing).toBe("none");
    expect(off.fontSmooth).toBe("never");
    expect(off.textRendering).toBe("geometricPrecision");
    expect(off.fontFamily).toBe(`"sc-${id}", ${DEFAULT_FONT}`);
    expect(JSON.stringify(off)).not.toContain("image-rendering");
    const missing = textPaint({ fontId: "b".repeat(32), size: 20.2, smoothing: true, faces: [], fallback: DEFAULT_FONT, fallbackSize: 48 });
    expect(missing.fontFamily).toBe(DEFAULT_FONT);
    expect(missing.fontSize).toBe("20px");
    expect(missing.webkitFontSmoothing).toBeUndefined();
    const client = fs.readFileSync(path.join("src", "overlay", "fonts.ts"), "utf8");
    expect(client).toContain('webkitFontSmoothing = "none"');
    expect(client).toContain('fontSmooth = "never"');
    expect(client).toContain('textRendering = "geometricPrecision"');
    expect(client).not.toContain("image-rendering");
    expect(WIDGET_CSP).toContain("connect-src 'none'");
    expect(WIDGET_CSP).not.toContain("/overlay/font");
    const checker = fs.readFileSync(path.join("src", "shared", "font-file.ts"), "utf8");
    expect(checker).not.toMatch(/from ["']node:/);
    expect(checker).not.toContain("fetch(");
    // The font library still ships no user font binaries. The one exception is
    // the bundled thumbnail starter set (#913), which ships real files with
    // their licence files beside them and an audit table.
    // execFileSync keeps the git invocation shell-free: single-quoted globs are
    // not stripped by cmd.exe on Windows, so execSync matched nothing there.
    // Normalize any separator (and CRLF) so prefix checks work on every OS.
    const tracked = execFileSync("git", ["ls-files", "*.ttf", "*.otf", "*.woff", "*.woff2"], { encoding: "utf8" })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((file) => file.replace(/\\/g, "/"));
    expect(tracked.filter((file) => !file.startsWith("src/main/highlights/bundled-fonts/"))).toEqual([]);
    expect(tracked.length).toBeGreaterThan(0);
  });
});

function temp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-font-"));
  dirs.push(dir);
  return dir;
}

function u16(value: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
}

function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function nameTable(family: string, count = 1): Buffer {
  const text = Buffer.from(family, "utf16le");
  for (let index = 0; index + 1 < text.length; index += 2) {
    const pair = text.readUInt16LE(index);
    text.writeUInt16BE(pair, index);
  }
  return Buffer.concat([
    u16(0),
    u16(count),
    u16(18),
    u16(3),
    u16(1),
    u16(0x0409),
    u16(1),
    u16(count === 0 ? 0 : text.length),
    u16(0),
    count === 0 ? Buffer.alloc(0) : text,
  ]);
}

function ttf(family: string, magic = Buffer.from([0x00, 0x01, 0x00, 0x00])): Buffer {
  const name = nameTable(family);
  return Buffer.concat([
    magic,
    u16(1),
    u16(16),
    u16(0),
    u16(0),
    Buffer.from("name"),
    u32(0),
    u32(28),
    u32(name.length),
    name,
  ]);
}

function emptyNameTtf(): Buffer {
  const name = Buffer.concat([u16(0), u16(0), u16(6)]);
  return Buffer.concat([
    Buffer.from([0x00, 0x01, 0x00, 0x00]),
    u16(1),
    u16(16),
    u16(0),
    u16(0),
    Buffer.from("name"),
    u32(0),
    u32(28),
    u32(name.length),
    name,
  ]);
}

function woff(family: string): Buffer {
  const name = nameTable(family);
  const header = Buffer.alloc(44);
  header.write("wOFF", 0, "ascii");
  header.writeUInt32BE(0x00010000, 4);
  header.writeUInt32BE(64 + name.length, 8);
  header.writeUInt16BE(1, 12);
  const directory = Buffer.alloc(20);
  directory.write("name", 0, "ascii");
  directory.writeUInt32BE(64, 4);
  directory.writeUInt32BE(name.length, 8);
  directory.writeUInt32BE(name.length, 12);
  return Buffer.concat([header, directory, name]);
}

function woffCompressed(family: string): Buffer {
  const name = nameTable(family);
  const packed = deflateSync(name);
  const header = Buffer.alloc(44);
  header.write("wOFF", 0, "ascii");
  header.writeUInt32BE(0x00010000, 4);
  header.writeUInt32BE(64 + packed.length, 8);
  header.writeUInt16BE(1, 12);
  const directory = Buffer.alloc(20);
  directory.write("name", 0, "ascii");
  directory.writeUInt32BE(64, 4);
  directory.writeUInt32BE(packed.length, 8);
  directory.writeUInt32BE(name.length, 12);
  return Buffer.concat([header, directory, packed]);
}

function woff2(family: string, collection = nameTable(family), tag = 5): Buffer {
  const compressed = brotliCompressSync(collection);
  const directory = Buffer.from([tag, collection.length]);
  const header = Buffer.alloc(48);
  header.write("wOF2", 0, "ascii");
  header.writeUInt32BE(0x00010000, 4);
  header.writeUInt32BE(48 + directory.length + compressed.length, 8);
  header.writeUInt16BE(1, 12);
  header.writeUInt32BE(compressed.length, 20);
  return Buffer.concat([header, directory, compressed]);
}

function woff2WithoutName(): Buffer {
  return woff2("unused", Buffer.from("cmap"), 0);
}

function woff2Broken(): Buffer {
  const header = Buffer.alloc(48);
  header.write("wOF2", 0, "ascii");
  header.writeUInt32BE(0x00010000, 4);
  header.writeUInt16BE(1, 12);
  const directory = Buffer.from([5, 32]);
  const junk = Buffer.alloc(8, 1);
  header.writeUInt32BE(48 + directory.length + junk.length, 8);
  header.writeUInt32BE(junk.length, 20);
  return Buffer.concat([header, directory, junk]);
}
