/**
 * The optional Hugging Face token, in a main-only file.
 *
 * Mirrors Ask's key file: `whisper-keys.json` lives in the app's config dir,
 * is written with the repo's private, durable write (mode 0600, fsync +
 * rename, sealed when the OS key store is available), and is read only by the
 * main process. The renderer sees a boolean (`hasToken`), never the value.
 * The token's only use is the setup-time model fetch's environment.
 */

import path from "node:path";
import { readJson, writePrivateJson } from "../../shared/private-file";
import { jsonObject } from "../../shared/record";

export const WHISPER_KEYS_FILE = "whisper-keys.json";

interface WhisperKeysFile {
  v: 1;
  keys: { hf: string };
}

export function whisperKeysPath(configDir: string): string {
  return path.join(configDir, WHISPER_KEYS_FILE);
}

/** The saved token, or empty. Missing, unreadable, or sealed-without-cipher is empty. */
export function readHfToken(configDir: string): string {
  const row = jsonObject(readJson(whisperKeysPath(configDir)));
  const keys = jsonObject(row?.keys);
  const token = keys?.hf;
  return typeof token === "string" ? token.trim() : "";
}

/**
 * Save the token, or clear it when the value is empty or whitespace. Never
 * writes the token anywhere else; the returned promise is the write's.
 */
export async function writeHfToken(configDir: string, token: string): Promise<void> {
  const trimmed = token.trim();
  const file: WhisperKeysFile = { v: 1, keys: { hf: trimmed } };
  await writePrivateJson(whisperKeysPath(configDir), file);
}
