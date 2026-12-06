/**
 * Rules for a running package widget. This module checks messages and store
 * values. It does not read files, open a frame, or run package JavaScript.
 */

export const WIDGET_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export const STORE_KEY_MAX = 32;
export const STORE_KEYS_MAX = 32;
export const STORE_BYTES_MAX = 64 * 1024;
export const WIDGET_MESSAGE_MAX = 64 * 1024;

const INSTANCE_PATH = /^\/overlay\/widget\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export type WidgetCommand =
  | { type: "ready" }
  | { type: "store-set"; key: string; value: unknown }
  | { type: "store-get"; key: string }
  | { type: "play-sound"; asset: string }
  | { type: "log"; level: "info" | "warn" | "error"; message: string };

export function widgetInstanceFromPath(pathname: string): string | null {
  const match = INSTANCE_PATH.exec(pathname);
  return match?.[1]?.toLowerCase() ?? null;
}

/** A sandboxed frame sends Origin null. Only its document navigation is allowed through. */
export function widgetNavigationAllowed(method: string, pathname: string, origin: string | undefined): boolean {
  return method.toUpperCase() === "GET" && origin === "null" && widgetInstanceFromPath(pathname) !== null;
}

export function sameFrameSource(source: object | null, frame: object | null): boolean {
  return source !== null && source === frame;
}

export function widgetSoundAllowed(input: { editor: boolean; previewSounds: boolean; audioOwner: boolean }): boolean {
  if (input.editor) return input.previewSounds;
  return input.audioOwner;
}

export function parseWidgetCommand(data: unknown): WidgetCommand | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  if (row.v !== 1 || typeof row.type !== "string" || row.type.length > 32) return null;
  if (row.type === "ready") return { type: "ready" };
  if (row.type === "store-get") return typeof row.key === "string" ? { type: "store-get", key: row.key } : null;
  if (row.type === "store-set") {
    if (typeof row.key !== "string" || !Object.prototype.hasOwnProperty.call(row, "value")) return null;
    return { type: "store-set", key: row.key, value: row.value };
  }
  if (row.type === "play-sound") return typeof row.asset === "string" ? { type: "play-sound", asset: row.asset } : null;
  if (row.type === "log") {
    const message = typeof row.message === "string" ? [...row.message.replace(/[\u0000-\u001f\u007f]/g, "")].slice(0, 200).join("") : "";
    const level = row.level === "warn" || row.level === "error" ? row.level : "info";
    return { type: "log", level, message };
  }
  return null;
}

export function applyWidgetStore(
  current: Record<string, unknown>,
  key: string,
  value: unknown,
): { ok: true; store: Record<string, unknown> } | { ok: false; error: "full" | "key" | "value" } {
  if (!storeKey(key)) return { ok: false, error: "key" };
  const store = cloneStore(current);
  if (value === null) {
    delete store[key];
    return { ok: true, store };
  }
  const json = jsonValue(value, 0);
  if (json === undefined) return { ok: false, error: "value" };
  const adding = !Object.prototype.hasOwnProperty.call(store, key);
  if (adding && Object.keys(store).length >= STORE_KEYS_MAX) return { ok: false, error: "full" };
  store[key] = json;
  if (storeBytes(store) > STORE_BYTES_MAX) return { ok: false, error: "full" };
  return { ok: true, store };
}

export function stripWidgetHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*\bsrc\s*=[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\bsrc\s*=[^>]*\/?>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, "")
    .replace(/<iframe\b[^>]*\/?>/gi, "")
    .replace(/<object\b[^>]*>[\s\S]*?<\/object\s*>/gi, "")
    .replace(/<object\b[^>]*\/?>/gi, "")
    .replace(/<embed\b[^>]*\/?>/gi, "")
    .replace(/<link\b[^>]*>[\s\S]*?<\/link\s*>/gi, "")
    .replace(/<link\b[^>]*\/?>/gi, "")
    .replace(/<meta\b[^>]*http-equiv\s*=[^>]*\/?>/gi, "")
    .replace(/<base\b[^>]*\/?>/gi, "");
}

export function stripWidgetCss(css: string): string {
  return css.replace(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (match, _quote: string, raw: string) => {
    const value = raw.trim();
    if (/^data:/i.test(value) || /^blob:/i.test(value)) return match;
    const name = value.replace(/^\.\//, "");
    if (/^assets\/[A-Za-z0-9._/-]+$/.test(name) && !name.includes("..")) return `url("sc-asset:${name}")`;
    return "none";
  });
}

export function publicWidgetText(value: string): string {
  if (/https?:/i.test(value) || value.includes("127.0.0.1") || value.includes("localhost")) return "";
  return value;
}

export function widgetBody(html: string): string {
  const stripped = stripWidgetHtml(html).replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, "");
  const body = stripped.match(/<body\b[^>]*>([\s\S]*)<\/body\s*>/i);
  const inner = body?.[1] ?? stripped;
  return inner.replace(/<\/?(?:html|body)\b[^>]*>/gi, "");
}

function storeKey(key: string, max = STORE_KEY_MAX): boolean {
  if (key.length < 1 || key.length > max) return false;
  if (key === "__proto__" || key === "constructor" || key === "prototype") return false;
  return !/[\u0000-\u001f\u007f]/.test(key);
}

function storeBytes(store: Record<string, unknown>): number {
  return new TextEncoder().encode(JSON.stringify(store)).length;
}

function cloneStore(current: Record<string, unknown>): Record<string, unknown> {
  const store: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(current)) {
    if (!storeKey(key)) continue;
    const value = jsonValue(current[key], 0);
    if (value !== undefined) store[key] = value;
  }
  return store;
}

function jsonValue(value: unknown, depth: number): unknown {
  if (value === null) return null;
  if (typeof value === "string") return value.length > STORE_BYTES_MAX ? undefined : value;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (depth >= 8) return undefined;
  if (Array.isArray(value)) {
    if (value.length > 40) return undefined;
    const next: unknown[] = [];
    for (const item of value) {
      const child = jsonValue(item, depth + 1);
      if (child === undefined) return undefined;
      next.push(child);
    }
    return next;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value as object);
    if (keys.length > 40) return undefined;
    const next: Record<string, unknown> = Object.create(null);
    for (const key of keys) {
      if (!storeKey(key, 64)) return undefined;
      const child = jsonValue((value as Record<string, unknown>)[key], depth + 1);
      if (child === undefined) return undefined;
      next[key] = child;
    }
    return next;
  }
  return undefined;
}
