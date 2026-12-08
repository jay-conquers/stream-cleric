/**
 * Installed fonts live in `fonts.json` and `fonts/<id>.<ext>` beside the
 * other settings. The loader never opens a path or a URL from the JSON.
 * Users do not edit the file by hand; the desk writes it.
 */

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { brotliDecompressSync, inflateSync } from "node:zlib";
import { checkFont, FONT_ID, FONT_LIMIT, type FontFormat } from "../shared/font-file";
import { PACKAGE_FONT_BYTES } from "../shared/widget-package";
import { ensurePrivateDir, readJson, writePrivateBytes, writePrivateJson } from "../shared/private-file";
import { jsonObject } from "../shared/record";

export interface InstalledFont {
  id: string;
  family: string;
  format: FontFormat;
  bytes: number;
  sha256: string;
}

export interface FontFace {
  id: string;
  family: string;
  format: FontFormat;
}

const DECODE = {
  brotli: (bytes: Uint8Array) => brotliDecompressSync(bytes),
  inflate: (bytes: Uint8Array) => inflateSync(bytes),
};

const CONTENT_TYPE: Record<FontFormat, string> = {
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
};

export function fontMime(format: FontFormat): string {
  return CONTENT_TYPE[format];
}

export class FontLibrary {
  private fonts: InstalledFont[] = [];

  constructor(private readonly dir: string) {
    this.fonts = readCatalog(path.join(dir, "fonts.json"));
  }

  /** Faces whose bytes are still the file we wrote. */
  list(): InstalledFont[] {
    return this.fonts.filter((font) => this.readable(font) !== null).map((font) => ({ ...font }));
  }

  /** Same check as `list`, with the file reads off the JavaScript thread. */
  async listAsync(): Promise<InstalledFont[]> {
    const fonts: InstalledFont[] = [];
    for (const font of this.fonts) {
      const file = this.fontPath(font);
      if (!file) continue;
      try {
        if (this.checked(font, await fs.promises.readFile(file))) fonts.push({ ...font });
      } catch {
        // A missing file is not a face.
      }
    }
    return fonts;
  }

  faces(): FontFace[] {
    return this.list().map(({ id, family, format }) => ({ id, family, format }));
  }

  async facesAsync(): Promise<FontFace[]> {
    return (await this.listAsync()).map(({ id, family, format }) => ({ id, family, format }));
  }

  async install(bytes: Buffer, filename: string): Promise<InstalledFont> {
    const checked = checkFont(bytes, filename, { maxBytes: PACKAGE_FONT_BYTES, decode: DECODE });
    if (!checked.ok) throw new Error(checked.reason);
    const installed = await this.listAsync();
    if (installed.some((font) => font.family === checked.family)) {
      throw new Error("That family is already installed.");
    }
    if (installed.length >= FONT_LIMIT) throw new Error("The font library already holds 32 fonts.");
    const font: InstalledFont = {
      id: randomBytes(16).toString("hex"),
      family: checked.family,
      format: checked.format,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
    const file = this.fontPath(font);
    if (!file) throw new Error("Could not store that font.");
    ensurePrivateDir(path.dirname(file));
    await writePrivateBytes(file, bytes);
    const next = [...this.fonts, font];
    await writePrivateJson(path.join(this.dir, "fonts.json"), { fonts: next });
    this.fonts = next;
    return { ...font };
  }

  /**
   * A legacy speech-card path. A missing or invalid file becomes the system
   * font. A family that is already installed keeps that id. This never throws.
   */
  async adoptPath(filePath: string): Promise<string> {
    const trimmed = filePath.trim();
    if (!trimmed) return "";
    let bytes: Buffer;
    try {
      bytes = await fs.promises.readFile(trimmed);
    } catch {
      return "";
    }
    const checked = checkFont(bytes, path.basename(trimmed), { maxBytes: PACKAGE_FONT_BYTES, decode: DECODE });
    if (!checked.ok) return "";
    const existing = (await this.listAsync()).find((font) => font.family === checked.family);
    if (existing) return existing.id;
    try {
      return (await this.install(bytes, path.basename(trimmed))).id;
    } catch {
      return "";
    }
  }

  /** Bytes for `fonts/<id>.<ext>` only. A sha256 mismatch is missing. */
  read(id: string): { bytes: Buffer; format: FontFormat } | null {
    if (!FONT_ID.test(id)) return null;
    const font = this.fonts.find((item) => item.id === id);
    if (!font) return null;
    return this.readable(font);
  }

  /** Same bytes as `read`, loaded off the JavaScript thread. Overlay requests use this. */
  async readAsync(id: string): Promise<{ bytes: Buffer; format: FontFormat } | null> {
    if (!FONT_ID.test(id)) return null;
    const font = this.fonts.find((item) => item.id === id);
    if (!font) return null;
    const file = this.fontPath(font);
    if (!file) return null;
    try {
      return this.checked(font, await fs.promises.readFile(file));
    } catch {
      return null;
    }
  }

  private readable(font: InstalledFont): { bytes: Buffer; format: FontFormat } | null {
    const file = this.fontPath(font);
    if (!file) return null;
    try {
      return this.checked(font, fs.readFileSync(file));
    } catch {
      return null;
    }
  }

  private checked(font: InstalledFont, bytes: Buffer): { bytes: Buffer; format: FontFormat } | null {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== font.sha256 || bytes.length !== font.bytes) return null;
    return { bytes, format: font.format };
  }

  private fontPath(font: InstalledFont): string | null {
    if (!FONT_ID.test(font.id)) return null;
    const root = path.resolve(this.dir, "fonts");
    const file = path.resolve(root, `${font.id}.${font.format}`);
    if (path.dirname(file) !== root) return null;
    return file;
  }
}

export async function serveInstalledFont(library: FontLibrary, pathname: string): Promise<{
  status: number;
  headers: Record<string, string | number>;
  body: Buffer | null;
}> {
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  const id = fontIdFromPath(pathname);
  const file = id ? await library.readAsync(id) : null;
  if (!file) return { status: 404, headers, body: null };
  return {
    status: 200,
    headers: {
      ...headers,
      "Content-Type": CONTENT_TYPE[file.format],
      "Content-Length": file.bytes.length,
    },
    body: file.bytes,
  };
}

export async function fontCatalogBody(library: FontLibrary): Promise<string> {
  return JSON.stringify({ fonts: await library.facesAsync() });
}

function fontIdFromPath(pathname: string): string {
  const prefix = "/overlay/font/";
  if (!pathname.startsWith(prefix)) return "";
  let id = pathname.slice(prefix.length);
  try {
    id = decodeURIComponent(id);
  } catch {
    return "";
  }
  return FONT_ID.test(id) ? id : "";
}

function readCatalog(file: string): InstalledFont[] {
  const row = jsonObject(readJson(file));
  const list = row && Array.isArray(row.fonts) ? row.fonts : [];
  const fonts: InstalledFont[] = [];
  for (const item of list) {
    const font = parseRecord(item);
    if (font) fonts.push(font);
  }
  return fonts;
}

function parseRecord(value: unknown): InstalledFont | null {
  const row = jsonObject(value);
  if (!row) return null;
  if (typeof row.id !== "string" || !FONT_ID.test(row.id)) return null;
  if (row.format !== "ttf" && row.format !== "otf" && row.format !== "woff" && row.format !== "woff2") return null;
  if (typeof row.family !== "string") return null;
  const family = row.family.trim().slice(0, 200);
  if (!family) return null;
  if (typeof row.bytes !== "number" || !Number.isInteger(row.bytes) || row.bytes < 1) return null;
  if (typeof row.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(row.sha256)) return null;
  return { id: row.id, family, format: row.format, bytes: row.bytes, sha256: row.sha256 };
}
