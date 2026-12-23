import fs from "node:fs";
import path from "node:path";
import { brand } from "./brand";
import { redact } from "./redact";
import { chmodPrivate, chmodPrivateAsync } from "./private-mode";
import { ensurePrivateDir } from "./private-file";

/**
 * Current file plus this many older copies. `stream-cleric.log.1` is the newest archive.
 * Five archives are about 25 MB at the size cap, which covers more of a stream week (#484).
 */
export const LOG_OLD_FILES = 5;

/** Rotate before a line would push the current file past this size. */
export const LOG_MAX_BYTES = 5 * 1024 * 1024;

/** The app log's current file. One place owns the `logs/` folder and the file name. */
export function appLogPath(dir: string): string {
  return path.join(dir, "logs", brand.logFile);
}

/** An archive beside a current log. `.1` is the newest archive. */
export function logArchivePath(file: string, index = 1): string {
  return `${file}.${index}`;
}

export interface LoggerOptions {
  maxBytes?: number;
  oldFiles?: number;
}

/**
 * App log. Lines stay in order on one queue, and the writes run on libuv's
 * thread pool so a slow disk does not freeze the window. `flush` waits until
 * that queue is idle, which is how a normal quit keeps the last lines.
 * A line that is already larger than the cap is written whole, then the next
 * line rotates. Secrets are redacted before anything is queued.
 */
export class Logger {
  readonly lines: string[] = [];
  private file: string | null;
  private readonly maxBytes: number;
  private readonly oldFiles: number;
  private bytes = 0;
  private pending: Promise<void> = Promise.resolve();

  constructor(file: string | null, options?: LoggerOptions) {
    this.file = file;
    this.maxBytes = Math.max(1, options?.maxBytes ?? LOG_MAX_BYTES);
    this.oldFiles = Math.max(1, Math.floor(options?.oldFiles ?? LOG_OLD_FILES));
    if (!file) return;
    try {
      ensurePrivateDir(path.dirname(file));
      fs.closeSync(fs.openSync(file, "a", 0o600));
      chmodPrivate(file, 0o600);
      this.bytes = fs.statSync(file).size;
    } catch {
      this.file = null;
    }
  }

  info(message: string, extra?: Record<string, unknown>): void {
    this.write("info", message, extra);
  }

  warn(message: string, extra?: Record<string, unknown>): void {
    this.write("warn", message, extra);
  }

  error(message: string, extra?: Record<string, unknown>): void {
    this.write("error", message, extra);
  }

  /** Wait until every line queued so far is on disk, including lines queued while waiting. */
  async flush(): Promise<void> {
    let current = this.pending;
    for (;;) {
      await current;
      if (current === this.pending) return;
      current = this.pending;
    }
  }

  private write(level: string, message: string, extra?: Record<string, unknown>): void {
    const suffix = extra ? ` ${redact(safeJson(extra))}` : "";
    const line = `${new Date().toISOString()} ${brand.slug} ${level} ${redact(message)}${suffix}`;
    this.lines.push(line);
    if (this.lines.length > 400) this.lines.splice(0, this.lines.length - 400);
    if (!this.file) return;
    const chunk = `${line}\n`;
    this.pending = this.pending.then(() => this.appendChunk(chunk));
  }

  private async appendChunk(chunk: string): Promise<void> {
    const file = this.file;
    if (!file) return;
    const bytes = Buffer.byteLength(chunk);
    try {
      if (this.bytes > 0 && this.bytes + bytes > this.maxBytes) {
        try {
          await rotateLog(file, this.oldFiles);
          this.bytes = 0;
        } catch {
          // The rename may already have moved the old file. Measure whatever is left
          // so the next line still rotates, and still write this line.
          this.bytes = await fileSize(file);
        }
      }
      await fs.promises.appendFile(file, chunk, { encoding: "utf8", mode: 0o600 });
      this.bytes += bytes;
    } catch {
      // A logging failure must not take chat down.
    }
  }
}

async function rotateLog(file: string, oldFiles: number): Promise<void> {
  await fs.promises.rm(`${file}.${oldFiles}`, { force: true });
  for (let index = oldFiles - 1; index >= 1; index -= 1) {
    await renameIfPresent(`${file}.${index}`, `${file}.${index + 1}`);
  }
  await renameIfPresent(file, `${file}.1`);
  const handle = await fs.promises.open(file, "a", 0o600);
  await handle.close();
  await chmodPrivateAsync(file, 0o600);
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await fs.promises.stat(file)).size;
  } catch {
    return 0;
  }
}

async function renameIfPresent(from: string, to: string): Promise<void> {
  try {
    await fs.promises.rename(from, to);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    throw err;
  }
}

function safeJson(extra: Record<string, unknown>): string {
  try {
    return JSON.stringify(extra);
  } catch {
    return "{}";
  }
}
