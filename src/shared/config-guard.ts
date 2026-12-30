import fs from "node:fs";
import path from "node:path";
import { brand } from "./brand.ts";
import { blockReplaceUntil, enqueueDurableWrite } from "./durable-write.ts";
import { openStoredSecret } from "./secret-vault.ts";

/**
 * A missing config file and a file that is present but unreadable are different.
 * Unreadable files are copied aside before anything is allowed to replace them.
 * The original is never deleted here.
 */

export type ConfigHold = "ok" | "recover" | "blocked";

export type UserJson =
  | { kind: "missing" }
  | { kind: "ok"; value: Record<string, unknown> }
  | { kind: "corrupt"; reason: "empty" | "invalid" | "shape"; backupPath: string | null; notice: string }
  | { kind: "blocked"; notice: string };

export interface ConfigIo {
  readFile(file: string): Buffer;
  readdir(dir: string): string[];
  writeFile(file: string, data: Buffer): void | Promise<void>;
}

const reservedBackups = new Set<string>();

const nodeIo: ConfigIo = {
  readFile: (file) => fs.readFileSync(file),
  readdir: (dir) => fs.readdirSync(dir),
  writeFile: (file, data) => enqueueDurableWrite(file, data, { exclusive: true, coalesce: false }),
};

export function backupStamp(now: Date): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}${pad(now.getUTCMilliseconds(), 3)}Z`;
}

/**
 * Notices and replace-holds for one desk. Two desks in one process do not share this list.
 * The exported functions below use `defaultConfigGuard`, which is what tests and a single desk use.
 */
export class ConfigGuard {
  private readonly holds = new Map<string, ConfigHold>();
  private readonly notices = new Map<string, string>();

  readUserJson(file: string, options?: { now?: Date; using?: string; io?: ConfigIo }): UserJson {
  const io = options?.io ?? nodeIo;
  const using = options?.using ?? "the usual starting values";
  const id = path.resolve(file);
  let bytes: Buffer;
  try {
    bytes = io.readFile(file);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      this.setHold(id, "ok");
      return { kind: "missing" };
    }
    const notice =
      code === "EACCES" || code === "EPERM"
        ? `${label(file)} could not be read because the computer refused access. The file was left unchanged. ${brand.displayName} is using ${using} for now, and it will not save over that file.`
        : `${label(file)} could not be read. The file was left unchanged. ${brand.displayName} is using ${using} for now, and it will not save over that file.`;
    this.setHold(id, "blocked", notice);
    return { kind: "blocked", notice };
  }
  const text = bytes.toString("utf8");
  if (text.trim() === "") return this.preserve(file, bytes, "empty", using, options?.now ?? new Date(), io);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return this.preserve(file, bytes, "invalid", using, options?.now ?? new Date(), io);
  }
  if (!isPlainObject(value)) return this.preserve(file, bytes, "shape", using, options?.now ?? new Date(), io);
  const opened = openStoredSecret(file, value, using);
  if (opened.kind === "locked") {
    this.setHold(id, "blocked", opened.notice);
    return { kind: "blocked", notice: opened.notice };
  }
  this.setHold(id, "ok");
  return { kind: "ok", value: opened.value };
}

/** A readable file from a newer build stays on disk and must not be replaced. */
protectFile(file: string, notice: string): void {
  this.setHold(path.resolve(file), "blocked", notice);
}

/** The file parsed, but this app cannot use it. Copy it before a later save replaces it. */
preserveUnusable(file: string, using: string, now = new Date(), io: ConfigIo = nodeIo): string {
  let bytes: Buffer;
  try {
    bytes = io.readFile(file);
  } catch {
    const notice = `${label(file)} could not be used, and it could not be copied. The file was left unchanged. ${brand.displayName} is using ${using} for now, and it will not save over that file.`;
    this.setHold(path.resolve(file), "blocked", notice);
    return notice;
  }
  const backupPath = copyAside(file, bytes, now, io, (pending) => {
    this.holdBackup(file, pending);
  });
  const notice = backupPath
    ? `${brand.displayName} could not use ${label(file)}. A copy of the original file is at ${backupPath}. ${brand.displayName} is using ${using} for now. The next save writes a new ${path.basename(file)} and leaves that copy in place.`
    : `${brand.displayName} could not use ${label(file)}, and it could not make a copy. The file was left unchanged. ${brand.displayName} is using ${using} for now, and it will not save over that file.`;
  this.setHold(path.resolve(file), backupPath ? "recover" : "blocked", notice);
  return notice;
}

fileHold(file: string): ConfigHold {
  return this.holds.get(path.resolve(file)) ?? "ok";
}

configNotice(file: string): string {
  return this.notices.get(path.resolve(file)) ?? "";
}

configNoticeList(): string[] {
  return [...this.notices.values()];
}

assertCanReplace(file: string): void {
  if (this.fileHold(file) === "blocked") {
    throw new Error(this.configNotice(file) || `${path.basename(file)} could not be read, so it was left unchanged.`);
  }
}

markReplaced(file: string): void {
  this.holds.set(path.resolve(file), "ok");
}

/** Logout may remove a file we successfully read. An unreadable file stays. */
canDelete(file: string): boolean {
  return this.fileHold(file) === "ok";
}

clear(): void {
  this.holds.clear();
  this.notices.clear();
}

private preserve(file: string, bytes: Buffer, reason: "empty" | "invalid" | "shape", using: string, now: Date, io: ConfigIo): UserJson {
  const id = path.resolve(file);
  const backupPath = copyAside(file, bytes, now, io, (pending) => {
    this.holdBackup(file, pending);
  });
  const notice = backupPath
    ? `${brand.displayName} could not read ${label(file)}. A copy of the original file is at ${backupPath}. ${brand.displayName} is using ${using} for now. The next save writes a new ${path.basename(file)} and leaves that copy in place.`
    : `${brand.displayName} could not read ${label(file)}, and it could not make a copy. The file was left unchanged. ${brand.displayName} is using ${using} for now, and it will not save over that file.`;
  this.setHold(id, backupPath ? "recover" : "blocked", notice);
  return { kind: "corrupt", reason, backupPath, notice };
}

/** The copy has to finish before a later save replaces the original. A failed copy blocks that save. */
private holdBackup(file: string, pending: Promise<void>): void {
  const id = path.resolve(file);
  blockReplaceUntil(file, pending);
  void pending.catch(() => {
    const notice = `${brand.displayName} could not read ${label(file)}, and it could not make a copy. The file was left unchanged. ${brand.displayName} is using saved values for now, and it will not save over that file.`;
    this.setHold(id, "blocked", notice);
  });
}

private setHold(id: string, hold: ConfigHold, notice = ""): void {
  this.holds.set(id, hold);
  if (hold === "ok") this.notices.delete(id);
  else this.notices.set(id, notice);
}
}

function copyAside(file: string, bytes: Buffer, now: Date, io: ConfigIo, onAsync: (pending: Promise<void>) => void): string | null {
  const dir = path.dirname(file);
  const base = path.basename(file);
  const prefix = `${base}.bak-`;
  try {
    for (const name of io.readdir(dir)) {
      if (!name.startsWith(prefix)) continue;
      const candidate = path.join(dir, name);
      try {
        if (io.readFile(candidate).equals(bytes)) return candidate;
      } catch {
        // A copy we cannot read is not a usable backup.
      }
    }
  } catch {
    // The directory listing failed. Try to write a new copy anyway.
  }
  const stamp = backupStamp(now);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const name = attempt === 0 ? `${prefix}${stamp}` : `${prefix}${stamp}-${attempt}`;
    const dest = path.join(dir, name);
    if (reservedBackups.has(path.resolve(dest))) continue;
    try {
      const written = io.writeFile(dest, bytes);
      if (isPromise(written)) {
        reservedBackups.add(path.resolve(dest));
        void written.finally(() => {
          reservedBackups.delete(path.resolve(dest));
        });
        onAsync(written);
        return dest;
      }
      return dest;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST") continue;
      return null;
    }
  }
  return null;
}

function isPromise(value: unknown): value is Promise<void> {
  return !!value && typeof (value as Promise<void>).then === "function";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function label(file: string): string {
  switch (path.basename(file)) {
    case "settings.json":
      return "your settings (settings.json)";
    case "tokens.json":
      return "the Twitch login (tokens.json)";
    case "bot.json":
      return "the bot setup (bot.json)";
    case "bot-tokens.json":
      return "the bot Twitch login (bot-tokens.json)";
    case "bot-youtube-tokens.json":
      return "the bot YouTube login (bot-youtube-tokens.json)";
    case "youtube-tokens.json":
      return "the YouTube login (youtube-tokens.json)";
    case "actions.json":
      return "actions (actions.json)";
    case "alerts.json":
      return "alerts (alerts.json)";
    case "sound-timers.json":
      return "sound timers (sound-timers.json)";
    case "overlay-audio.json":
      return "overlay audio (overlay-audio.json)";
    case "shoutout-clips.json":
      return "shoutout clips (shoutout-clips.json)";
    case "tts.json":
      return "speech settings (tts.json)";
    case "redeems.json":
      return "channel-point alerts (redeems.json)";
    case "action-seen.json":
      return "the list of tips already handled (action-seen.json)";
    case "bot-secrets.json":
      return "the bot key (bot-secrets.json)";
    case "chat-overlay.json":
      return "the chat overlay (chat-overlay.json)";
    case "bot-link.json":
      return "the bot connection (bot-link.json)";
    case "ask-keys.json":
      return "the Ask keys (ask-keys.json)";
    case "ask-hooks.json":
      return "the Ask webhook secrets (ask-hooks.json)";
    case "whisper-keys.json":
      return "the transcription token (whisper-keys.json)";
    case "kick-tokens.json":
      return "the Kick login (kick-tokens.json)";
    case "kick-client.json":
      return "the Kick app (kick-client.json)";
    case "kick-relay.json":
      return "the relay secret (kick-relay.json)";
    case "overlay-layout.json":
      return "the overlay layout (overlay-layout.json)";
    case "polls.json":
      return "polls (polls.json)";
    case "widget-store.json":
      return "the widget store (widget-store.json)";
    case "registries.json":
      return "the widget registries (registries.json)";
    case "obs-websocket.json":
      return "the OBS WebSocket password (obs-websocket.json)";
    case "google-client.json":
      return "the Google client (google-client.json)";
    case "enabled-platforms.json":
      return "the platform list (enabled-platforms.json)";
    case "cantrip-grant.json":
      return "the Cantrip hosting link (cantrip-grant.json)";
    default:
      return path.basename(file);
  }
}

/** Shared by callers that are not tied to one desk. A desk passes its own guard instead. */
export const defaultConfigGuard = new ConfigGuard();

export function readUserJson(file: string, options?: { now?: Date; using?: string; io?: ConfigIo }): UserJson {
  return defaultConfigGuard.readUserJson(file, options);
}

export function configNoticeList(): string[] {
  return defaultConfigGuard.configNoticeList();
}

export function clearConfigGuards(): void {
  defaultConfigGuard.clear();
}
