import fs from "node:fs";
import path from "node:path";
import { brand } from "./brand.ts";
import { enqueueDurableWrite } from "./durable-write.ts";
import { jsonObject } from "./record.ts";

/**
 * Token and secret files at rest.
 *
 * The desktop installs a cipher backed by Electron `safeStorage` after the app
 * is ready. That cipher uses the OS key store: the macOS Keychain, Windows
 * DPAPI, or a Linux Secret Service / KWallet backend. It is not installed when
 * the store is missing. On Linux, `basic_text` is the hardcoded password
 * Electron uses when no keyring is selected, so that backend counts as missing.
 * The desktop does not call `safeStorage.setUsePlainTextEncryption`.
 *
 * When the cipher is missing, these files stay JSON with mode 0600 (or the
 * Windows profile ACL). That is the fallback for a Linux session without a
 * keyring, and it is the only storage the Docker bot and a server-mode bot
 * have. Those processes do not import Electron and never install a cipher.
 * A sealed file they cannot open is left on disk. Nothing generates a new key
 * over it.
 *
 * Assistant tokens are not in this list. `mcp.json` stores a SHA-256 digest,
 * and the secret itself is shown once and not written. Portal session files
 * store the hash of the cookie id. `bot.json` still holds chat-hook secrets:
 * the headless bot signs those webhooks and has no key store, so sealing the
 * file would make a copied bot config fail. Ko-fi, Fourthwall, and the Twitch
 * client secret are environment variables, not files.
 */

/** Files whose whole JSON value is a credential. Basenames only. */
export const SECRET_FILE_NAMES = [
  "tokens.json",
  "bot-tokens.json",
  "youtube-tokens.json",
  "bot-youtube-tokens.json",
  "bot-secrets.json",
  "google-client.json",
  "kick-client.json",
  "kick-tokens.json",
  "kick-relay.json",
  "rumble-api.json",
  "ask-keys.json",
  "ask-hooks.json",
  "whisper-keys.json",
  "obs-websocket.json",
  "bot-link.json",
  "cantrip-grant.json",
] as const;

export interface SecretCipher {
  /** False when this process must keep the private JSON files. */
  available(): boolean;
  encrypt(plain: string): Uint8Array;
  decrypt(blob: Uint8Array): string;
}

export interface SecretEnvelope {
  streamClericSecret: number;
  scheme: string;
  data: string;
}

export interface SecretMigration {
  /** `plain` means this process is not using the OS key store. */
  mode: "safeStorage" | "plain";
  sealed: string[];
  unchanged: string[];
  /** The previous file is still the one on disk. */
  failed: string[];
}

const SECURE_LINUX_BACKENDS = new Set(["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]);

let cipher: SecretCipher | null = null;

/**
 * True when Electron reports a real OS key store.
 * Linux `basic_text` and `unknown` are not one: the bytes would be encrypted
 * with a hardcoded password, or the backend has not been chosen yet.
 */
export function osKeyStoreAvailable(input: {
  encryptionAvailable: boolean;
  platform: NodeJS.Platform;
  linuxBackend: string | null;
}): boolean {
  if (!input.encryptionAvailable) return false;
  if (input.platform !== "linux") return true;
  return input.linuxBackend !== null && SECURE_LINUX_BACKENDS.has(input.linuxBackend);
}

/** Pass null for the Docker bot, tests, and a desktop session with no key store. */
export function installSecretCipher(next: SecretCipher | null): void {
  cipher = next;
}

export function secretStorageAvailable(): boolean {
  if (!cipher) return false;
  try {
    return cipher.available();
  } catch {
    return false;
  }
}

export function isSecretFile(file: string): boolean {
  return (SECRET_FILE_NAMES as readonly string[]).includes(path.basename(file));
}

export function isSecretEnvelope(value: unknown): value is SecretEnvelope {
  const row = jsonObject(value);
  if (!row) return false;
  return typeof row.streamClericSecret === "number" && typeof row.scheme === "string" && typeof row.data === "string";
}

export function secretLeftUnchanged(file: string): string {
  return `${path.basename(file)} is protected by the system key store, which could not open it. The file was left unchanged.`;
}

/** Shown by the upload script. The message does not include the file body. */
export function sealedUploadMessage(name: string): string {
  return `${name} is protected by the system key store on the computer that saved it. This process cannot read it, and it was not uploaded. Sign in from ${brand.displayName} so the server stores its own copy.`;
}

/**
 * Seal a secret file when the OS key store is available.
 * A seal that does not decrypt back to the same value is discarded, and the
 * caller writes the private JSON instead. That keeps a new login on disk.
 */
export function jsonTextForDisk(file: string, value: unknown): string {
  const plain = `${JSON.stringify(value, null, 2)}\n`;
  if (!isSecretFile(file) || !secretStorageAvailable()) return plain;
  const row = jsonObject(value);
  if (!row) return plain;
  try {
    return sealJson(row);
  } catch {
    return plain;
  }
}

/**
 * Unwrap a secret file after `JSON.parse`. Other files pass through.
 * A sealed file this process cannot open becomes null so callers do not treat
 * the envelope as a login. The write path still refuses to replace that file.
 */
export function revealJson(file: string, parsed: unknown): unknown {
  if (!isSecretFile(file) || !isSecretEnvelope(parsed)) return parsed;
  const opened = openEnvelope(parsed);
  return opened.ok ? opened.value : null;
}

export function openStoredSecret(
  file: string,
  value: Record<string, unknown>,
  using: string,
): { kind: "ok"; value: Record<string, unknown> } | { kind: "locked"; notice: string } {
  if (!isSecretFile(file) || !isSecretEnvelope(value)) return { kind: "ok", value };
  const opened = openEnvelope(value);
  if (opened.ok) return { kind: "ok", value: opened.value };
  const notice = `${secretLeftUnchanged(file)} ${brand.displayName} is using ${using} for now, and it will not save over that file.`;
  return { kind: "locked", notice };
}

/** A sealed file that cannot be opened must not be replaced. */
export function refuseLockedSecret(file: string): void {
  if (!isSecretFile(file)) return;
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    throw new Error(`${path.basename(file)} could not be read, so it was left unchanged.`);
  }
  if (text.trim() === "") return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return;
  }
  if (!isSecretEnvelope(parsed)) return;
  if (!openEnvelope(parsed).ok) throw new Error(secretLeftUnchanged(file));
}

/**
 * Rewrite plain secret files in place. Each file is sealed only after the
 * sealed bytes decrypt to the same value, then read back and checked again.
 * A failure restores the previous bytes. A sealed file is not rewritten.
 * Missing files are skipped. The directory is not created.
 */
export async function migrateSecretDirectory(dir: string): Promise<SecretMigration> {
  const result: SecretMigration = {
    mode: secretStorageAvailable() ? "safeStorage" : "plain",
    sealed: [],
    unchanged: [],
    failed: [],
  };
  if (result.mode === "plain") return result;
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return result;
  }
  for (const name of SECRET_FILE_NAMES) {
    if (!names.includes(name)) continue;
    const outcome = await migrateOne(path.join(dir, name));
    result[outcome].push(name);
  }
  return result;
}

async function migrateOne(file: string): Promise<"sealed" | "unchanged" | "failed"> {
  let original: Buffer;
  try {
    original = fs.readFileSync(file);
  } catch {
    return "failed";
  }
  const text = original.toString("utf8");
  if (text.trim() === "") return "unchanged";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return "unchanged";
  }
  if (isSecretEnvelope(parsed)) return "unchanged";
  const row = jsonObject(parsed);
  if (!row) return "unchanged";
  let sealed: string;
  try {
    sealed = sealJson(row);
  } catch {
    return "failed";
  }
  try {
    await enqueueDurableWrite(file, Buffer.from(sealed, "utf8"), { coalesce: false });
  } catch {
    return restoreOriginal(file, original, row);
  }
  if (sealedCopyMatches(file, row)) return "sealed";
  return restoreOriginal(file, original, row);
}

function sealedCopyMatches(file: string, row: Record<string, unknown>): boolean {
  try {
    const back = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    const opened = openEnvelope(back);
    return opened.ok && sameJson(opened.value, row);
  } catch {
    return false;
  }
}

async function restoreOriginal(file: string, original: Buffer, row: Record<string, unknown>): Promise<"sealed" | "failed"> {
  try {
    await enqueueDurableWrite(file, original, { coalesce: false });
    if (fs.readFileSync(file).equals(original)) return "failed";
  } catch {
    // The sealed copy may still be readable. Prefer that over reporting a loss.
  }
  return sealedCopyMatches(file, row) ? "sealed" : "failed";
}

function sealJson(value: Record<string, unknown>): string {
  if (!cipher) throw new Error("Secure storage is not available.");
  const blob = cipher.encrypt(JSON.stringify(value));
  const data = Buffer.from(blob).toString("base64");
  if (!data) throw new Error("Secure storage returned empty ciphertext.");
  const envelope: SecretEnvelope = { streamClericSecret: 1, scheme: "safeStorage", data };
  const text = `${JSON.stringify(envelope)}\n`;
  const opened = openEnvelope(JSON.parse(text) as unknown);
  if (!opened.ok || !sameJson(opened.value, value)) throw new Error("Secure storage could not round-trip this file.");
  return text;
}

function openEnvelope(value: unknown): { ok: true; value: Record<string, unknown> } | { ok: false } {
  if (!isSecretEnvelope(value)) return { ok: false };
  if (value.streamClericSecret !== 1 || value.scheme !== "safeStorage") return { ok: false };
  if (!secretStorageAvailable() || !cipher) return { ok: false };
  try {
    const blob = Buffer.from(value.data, "base64");
    if (blob.length === 0) return { ok: false };
    const parsed = JSON.parse(cipher.decrypt(blob)) as unknown;
    const row = jsonObject(parsed);
    if (!row) return { ok: false };
    return { ok: true, value: row };
  } catch {
    return { ok: false };
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(",")}]`;
  const row = value as Record<string, unknown>;
  const keys = Object.keys(row).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(row[key])}`).join(",")}}`;
}
