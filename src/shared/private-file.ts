import fs from "node:fs";
import { enqueueDurableWrite } from "./durable-write.ts";
import { chmodPrivate } from "./private-mode.ts";
import { jsonTextForDisk, refuseLockedSecret, revealJson } from "./secret-vault.ts";
import { parseJsonOrNull } from "./record.ts";

/** Create a directory at mode 0700. On Windows, chmod is skipped. */
export function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodPrivate(dir, 0o700);
}

/**
 * Write bytes to a temp file in the same directory, fsync, then rename.
 * The file and its directory are private on POSIX. Windows keeps the profile ACL.
 * The fsync runs off the JavaScript thread. Saves of one file stay ordered, and a
 * save that is still queued is replaced by a newer save of that same file.
 */
export function writePrivateBytes(file: string, data: string | NodeJS.ArrayBufferView): Promise<void> {
  return enqueueDurableWrite(file, toBuffer(data), { coalesce: true });
}

export function writePrivateJson(file: string, value: unknown): Promise<void> {
  refuseLockedSecret(file);
  return writePrivateBytes(file, jsonTextForDisk(file, value));
}

function toBuffer(data: string | NodeJS.ArrayBufferView): Buffer {
  if (typeof data === "string") return Buffer.from(data, "utf8");
  if (Buffer.isBuffer(data)) return Buffer.from(data);
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

export function readJson(file: string): unknown {
  try {
    return revealJson(file, parseJsonOrNull(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

export function tightenFile(file: string): void {
  try {
    const mode = fs.statSync(file).mode & 0o777;
    if (mode !== 0o600) chmodPrivate(file, 0o600);
  } catch {
    // Missing files are created on the next save.
  }
}
