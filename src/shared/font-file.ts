/**
 * Font bytes the desk will store.
 * The checker reads the magic number and the name table. It does not
 * interpret glyph bytecode, CFF charstrings, or layout programs, and it
 * never opens a network connection. A family that looks like a URL is
 * still only a name.
 *
 * This module does not import Node, so the desk can share the id rules
 * and the paint helper with the overlay page.
 */

export const FONT_FORMATS = ["ttf", "otf", "woff", "woff2"] as const;
export type FontFormat = (typeof FONT_FORMATS)[number];

/** 32 lowercase hex characters. A path or a CSS family cannot match. */
export const FONT_ID = /^[a-f0-9]{32}$/;
export const FONT_LIMIT = 32;
/** Same cap a package font already has (`PACKAGE_FONT_BYTES`). */
export const FONT_BYTE_LIMIT = 2 * 1024 * 1024;
export const SYSTEM_FONT_LABEL = "System font";

export interface FontDecode {
  /** Brotli for a WOFF2 collection. Absent means a WOFF2 name table cannot be read. */
  brotli?: (bytes: Uint8Array) => Uint8Array;
  /** zlib inflate for a compressed WOFF table. */
  inflate?: (bytes: Uint8Array) => Uint8Array;
}

export type FontCheck =
  | { ok: true; family: string; format: FontFormat }
  | { ok: false; reason: string };

export interface TextPaint {
  fontFamily: string;
  fontSize: string;
  webkitFontSmoothing?: string;
  fontSmooth?: string;
  textRendering?: string;
}

const FAMILY_LIMIT = 200;
const WOFF2_TAGS = [
  "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm",
  "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern",
  "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC",
  "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar",
  "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty",
  "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat",
  "Gloc", "Feat", "Sill",
];

export function fontIdOf(value: unknown): string {
  return typeof value === "string" && FONT_ID.test(value) ? value : "";
}

/**
 * Keep a real font id. A saved CSS family, including `url()`, is the system font.
 * `legacy` is the old `fontFamily` string.
 */
export function storedFontId(value: unknown, legacy?: unknown): string {
  return fontIdOf(value) || fontIdOf(legacy);
}

/** Quoted internal face when the id is installed. Otherwise the system stack. */
export function cssFamily(fontId: string, faces: readonly { id: string }[], fallback: string): string {
  if (fontId && faces.some((face) => face.id === fontId)) return `"sc-${fontId}", ${fallback}`;
  return fallback;
}

/**
 * Size is an integer before it is written. Smoothing off adds the three
 * declarations and does not set `image-rendering`.
 */
export function textPaint(input: {
  fontId: string;
  size: unknown;
  smoothing: boolean;
  faces: readonly { id: string }[];
  fallback: string;
  fallbackSize: number;
}): TextPaint {
  const numeric = typeof input.size === "number" ? input.size : Number(input.size);
  const rounded = Number.isFinite(numeric) ? Math.round(numeric) : input.fallbackSize;
  const paint: TextPaint = {
    fontFamily: cssFamily(input.fontId, input.faces, input.fallback),
    fontSize: `${rounded}px`,
  };
  if (!input.smoothing) {
    paint.webkitFontSmoothing = "none";
    paint.fontSmooth = "never";
    paint.textRendering = "geometricPrecision";
  }
  return paint;
}

export function checkFont(bytes: Uint8Array, filename: string, options: { maxBytes?: number; decode?: FontDecode } = {}): FontCheck {
  const format = extensionOf(filename);
  if (!format) return { ok: false, reason: "Choose a .ttf, .otf, .woff, or .woff2 file." };
  const maxBytes = options.maxBytes ?? FONT_BYTE_LIMIT;
  if (bytes.length > maxBytes) return { ok: false, reason: "That font is larger than 2 MiB." };
  if (magicFormat(bytes) !== format) return { ok: false, reason: "That file's contents do not match its extension." };
  const table = nameTable(bytes, format, options.decode ?? {});
  if (!table) return { ok: false, reason: "That font's name table could not be read." };
  const family = familyName(table);
  if (!family) return { ok: false, reason: "That font has no family name." };
  return { ok: true, family, format };
}

/** Browser helpers for the overlay host pages. Widget documents do not receive this. */
export function fontClientPrelude(fallback: string, styleId = "sc-font-faces"): string {
  const faceStyle = JSON.stringify(styleId);
  return `
  var scFontFaces = [];
  var SC_DEFAULT_FONT = ${JSON.stringify(fallback)};
  function scFontIdOk(id) { return typeof id === "string" && /^[a-f0-9]{32}$/.test(id); }
  function scFamily(id) {
    if (!scFontIdOk(id)) return SC_DEFAULT_FONT;
    for (var i = 0; i < scFontFaces.length; i++) if (scFontFaces[i] && scFontFaces[i].id === id) return '"sc-' + id + '", ' + SC_DEFAULT_FONT;
    return SC_DEFAULT_FONT;
  }
  function scSmoothing(el, on) {
    if (!el || !el.style) return;
    if (on === false) {
      el.style.webkitFontSmoothing = "none";
      el.style.fontSmooth = "never";
      el.style.textRendering = "geometricPrecision";
    } else {
      el.style.webkitFontSmoothing = "";
      el.style.fontSmooth = "";
      el.style.textRendering = "";
    }
  }
  function scPaint(el, id, size, smoothing, fallbackSize) {
    if (!el || !el.style) return;
    var numeric = Number(size);
    var px = Number.isFinite(numeric) ? Math.round(numeric) : fallbackSize;
    el.style.fontFamily = scFamily(id);
    el.style.fontSize = px + "px";
    scSmoothing(el, smoothing);
  }
  function scInstallFaces(fonts, urlPrefix) {
    scFontFaces = [];
    var css = "";
    var list = Array.isArray(fonts) ? fonts : [];
    for (var i = 0; i < list.length; i++) {
      var font = list[i];
      if (!font || !scFontIdOk(font.id)) continue;
      scFontFaces.push({ id: font.id });
      css += '@font-face{font-family:"sc-' + font.id + '";src:url("' + urlPrefix + font.id + '")}';
    }
    var node = document.getElementById(${faceStyle});
    if (!node) {
      node = document.createElement("style");
      node.id = ${faceStyle};
      if (document.head) document.head.append(node);
    }
    node.textContent = css;
  }
  function scLoadFaces(listUrl, urlPrefix, done) {
    var finish = function () { if (done) done(); };
    try {
      fetch(listUrl).then(function (res) { return res.json(); }).then(function (body) {
        scInstallFaces(body && body.fonts, urlPrefix);
        finish();
      }).catch(finish);
    } catch (err) { finish(); }
  }
  `;
}

function extensionOf(filename: string): FontFormat | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(filename.trim());
  if (!match) return null;
  const ext = match[1].toLowerCase();
  return ext === "ttf" || ext === "otf" || ext === "woff" || ext === "woff2" ? ext : null;
}

function magicFormat(bytes: Uint8Array): FontFormat | null {
  if (bytes.length < 4) return null;
  if (bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return "ttf";
  const sig = latin(bytes, 0, 4);
  if (sig === "true" || sig === "typ1") return "ttf";
  if (sig === "OTTO") return "otf";
  if (sig === "wOFF") return "woff";
  if (sig === "wOF2") return "woff2";
  return null;
}

function nameTable(bytes: Uint8Array, format: FontFormat, decode: FontDecode): Uint8Array | null {
  if (format === "woff2") return woff2Name(bytes, decode.brotli);
  if (format === "woff") return woffName(bytes, decode.inflate);
  return sfntName(bytes);
}

function sfntName(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 12) return null;
  const count = u16(bytes, 4);
  if (count < 1 || count > 64 || 12 + count * 16 > bytes.length) return null;
  for (let index = 0; index < count; index += 1) {
    const rec = 12 + index * 16;
    if (latin(bytes, rec, 4) !== "name") continue;
    const offset = u32(bytes, rec + 8);
    const length = u32(bytes, rec + 12);
    if (length < 6 || offset + length > bytes.length) return null;
    return bytes.subarray(offset, offset + length);
  }
  return null;
}

function woffName(bytes: Uint8Array, inflate: FontDecode["inflate"]): Uint8Array | null {
  if (bytes.length < 44) return null;
  const count = u16(bytes, 12);
  if (count < 1 || count > 64 || 44 + count * 20 > bytes.length) return null;
  for (let index = 0; index < count; index += 1) {
    const rec = 44 + index * 20;
    if (latin(bytes, rec, 4) !== "name") continue;
    const offset = u32(bytes, rec + 4);
    const compressed = u32(bytes, rec + 8);
    const original = u32(bytes, rec + 12);
    if (compressed < 6 || offset + compressed > bytes.length) return null;
    const slice = bytes.subarray(offset, offset + compressed);
    if (compressed === original) return slice;
    if (!inflate) return null;
    try {
      const plain = inflate(slice);
      if (plain.length < original) return null;
      return plain.subarray(0, original);
    } catch {
      return null;
    }
  }
  return null;
}

function woff2Name(bytes: Uint8Array, brotli: FontDecode["brotli"]): Uint8Array | null {
  if (!brotli || bytes.length < 48) return null;
  const count = u16(bytes, 12);
  if (count < 1 || count > 64) return null;
  let cursor = 48;
  let dataAt = 0;
  let nameAt = -1;
  let nameLen = 0;
  for (let index = 0; index < count; index += 1) {
    if (cursor >= bytes.length) return null;
    const flags = bytes[cursor];
    cursor += 1;
    const tagIndex = flags & 0x3f;
    const version = flags >> 6;
    let tag = "";
    if (tagIndex === 63) {
      if (cursor + 4 > bytes.length) return null;
      tag = latin(bytes, cursor, 4);
      cursor += 4;
    } else if (tagIndex >= WOFF2_TAGS.length) {
      return null;
    } else {
      tag = WOFF2_TAGS[tagIndex] ?? "";
    }
    const original = readBase128(bytes, cursor);
    if (!original) return null;
    cursor = original.next;
    const transformed = tag === "glyf" || tag === "loca" ? version !== 3 : version !== 0;
    let stored = original.value;
    if (transformed) {
      const transformedLen = readBase128(bytes, cursor);
      if (!transformedLen) return null;
      cursor = transformedLen.next;
      stored = transformedLen.value;
    }
    if (tag === "name") {
      if (version !== 0) return null;
      nameAt = dataAt;
      nameLen = original.value;
    }
    dataAt += stored;
    if (dataAt > 16 * 1024 * 1024) return null;
  }
  if (nameAt < 0 || nameLen < 6) return null;
  const compressedSize = u32(bytes, 20);
  if (compressedSize < 1 || cursor + compressedSize > bytes.length) return null;
  let plain: Uint8Array;
  try {
    plain = brotli(bytes.subarray(cursor, cursor + compressedSize));
  } catch {
    return null;
  }
  if (plain.length > 16 * 1024 * 1024 || nameAt + nameLen > plain.length) return null;
  return plain.subarray(nameAt, nameAt + nameLen);
}

function familyName(table: Uint8Array): string {
  if (table.length < 6) return "";
  const format = u16(table, 0);
  if (format !== 0 && format !== 1) return "";
  const count = u16(table, 2);
  const stringOffset = u16(table, 4);
  if (count > 256 || 6 + count * 12 > table.length) return "";
  let best = "";
  let bestRank = -1;
  for (let index = 0; index < count; index += 1) {
    const rec = 6 + index * 12;
    const platform = u16(table, rec);
    const encoding = u16(table, rec + 2);
    const nameId = u16(table, rec + 6);
    const length = u16(table, rec + 8);
    const offset = u16(table, rec + 10);
    if (nameId !== 16 && nameId !== 1) continue;
    const start = stringOffset + offset;
    if (length < 1 || start + length > table.length) continue;
    const text = cleanFamily(decodeName(table.subarray(start, start + length), platform, encoding));
    if (!text) continue;
    const rank = (nameId === 16 ? 4 : 2) + (platform === 0 || platform === 3 ? 1 : 0);
    if (rank > bestRank) {
      best = text;
      bestRank = rank;
    }
  }
  return best;
}

function decodeName(bytes: Uint8Array, platform: number, encoding: number): string {
  if ((platform === 0 || platform === 3) && (encoding === 1 || encoding === 10 || platform === 0)) {
    if (bytes.length % 2 !== 0) return "";
    let text = "";
    for (let index = 0; index + 1 < bytes.length; index += 2) {
      text += String.fromCharCode((bytes[index] << 8) | bytes[index + 1]);
    }
    return text;
  }
  if (platform === 1) {
    let text = "";
    for (const byte of bytes) {
      if (byte === 0) break;
      text += String.fromCharCode(byte);
    }
    return text;
  }
  return "";
}

function cleanFamily(value: string): string {
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, FAMILY_LIMIT);
  return text;
}

function readBase128(bytes: Uint8Array, offset: number): { value: number; next: number } | null {
  let value = 0;
  for (let index = 0; index < 5; index += 1) {
    if (offset >= bytes.length) return null;
    const byte = bytes[offset];
    offset += 1;
    if (value > 0x1ffffff) return null;
    value = value * 128 + (byte & 0x7f);
    if (value > 0xffffffff) return null;
    if ((byte & 0x80) === 0) return { value, next: offset };
  }
  return null;
}

function latin(bytes: Uint8Array, offset: number, length: number): string {
  let text = "";
  for (let index = 0; index < length; index += 1) text += String.fromCharCode(bytes[offset + index] ?? 0);
  return text;
}

function u16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function u32(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) * 0x1000000) + ((bytes[offset + 1] ?? 0) << 16) + ((bytes[offset + 2] ?? 0) << 8) + (bytes[offset + 3] ?? 0)) >>> 0;
}
