import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readBrandEnv } from "../../../src/shared/brand.ts";
import { parseKickClient, parseKickRelay, parseKickTokens, type KickClientFile, type KickRelayFile, type KickTokens } from "../../../src/shared/kick/account.ts";
import { defaultConfigGuard, type ConfigGuard } from "../../../src/shared/config-guard.ts";
import { tightenFile, writePrivateJson } from "../../../src/shared/private-file.ts";
import { normalizeEnabledIds } from "../../../src/shared/platform/selection.ts";
import { BOT_CHANGE_FILE, readChangeLog, type BotChangeEntry } from "./change-log.ts";
import { MOD_LOG_FILE, readModLog } from "./mod-log.ts";
import { normalizeBotFile, type BotFile, type ModLogEntry } from "./model.ts";
import { enqueueDurableTransform } from "../../../src/shared/durable-write.ts";
import { jsonTextForDisk, revealJson } from "../../../src/shared/secret-vault.ts";
import { parseJsonOrNull, asRecord } from "../../../src/shared/record.ts";

export interface BotTokens {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  userId: string;
  login: string;
}

export interface YoutubeBotTokens {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  channelId: string;
  title: string;
}

export interface GoogleClientFile {
  clientId: string;
  clientSecret: string;
}

export interface BotSecrets {
  apiKey: string;
  sessionSecret: string;
  seJwt: string;
}

export class BotStore {
  readonly configFile: string;
  readonly tokenFile: string;
  readonly secretFile: string;
  readonly youtubeTokenFile: string;
  readonly deskTwitchTokenFile: string;
  readonly deskYoutubeTokenFile: string;
  readonly googleClientFile: string;
  readonly kickClientFile: string;
  readonly kickTokenFile: string;
  readonly kickRelayFile: string;
  readonly enabledPlatformsFile: string;
  /** The moderation log and the change record. Kept beside bot.json, and loaded again on the next start. */
  readonly logFile: string;
  readonly changeLogFile: string;
  /** Newest Google client, including a save that has not reached disk yet. */
  private googleHeld: GoogleClientFile | null = null;

  constructor(
    dir: string,
    private readonly files: ConfigGuard = defaultConfigGuard,
  ) {
    this.configFile = path.join(dir, "bot.json");
    this.tokenFile = path.join(dir, "bot-tokens.json");
    this.secretFile = path.join(dir, "bot-secrets.json");
    this.youtubeTokenFile = path.join(dir, "bot-youtube-tokens.json");
    this.deskTwitchTokenFile = path.join(dir, "tokens.json");
    this.deskYoutubeTokenFile = path.join(dir, "youtube-tokens.json");
    this.googleClientFile = path.join(dir, "google-client.json");
    this.kickClientFile = path.join(dir, "kick-client.json");
    this.kickTokenFile = path.join(dir, "kick-tokens.json");
    this.kickRelayFile = path.join(dir, "kick-relay.json");
    this.enabledPlatformsFile = path.join(dir, "enabled-platforms.json");
    this.logFile = path.join(dir, "bot-log.json");
    this.changeLogFile = path.join(dir, "bot-changes.json");
    tightenFile(this.kickClientFile);
    tightenFile(this.kickTokenFile);
    tightenFile(this.kickRelayFile);
    tightenFile(this.logFile);
    tightenFile(this.changeLogFile);
  }

  /**
   * Null means the bot was never told to hide a platform, so every registered
   * platform stays connected. A saved list is what the desk last chose.
   */
  loadEnabledPlatforms(): string[] | null {
    const row = asRecord(this.readStored(this.enabledPlatformsFile, "every platform turned on"));
    if (!row || !Array.isArray(row.enabled)) return null;
    const enabled = normalizeEnabledIds(row.enabled.filter((id): id is string => typeof id === "string"));
    return enabled.length > 0 ? enabled : ["twitch"];
  }

  saveEnabledPlatforms(ids: readonly string[]): Promise<void> {
    return this.writeStored(this.enabledPlatformsFile, { enabled: [...ids] });
  }

  /** The moderation log bot-log.json holds. A missing, older, or damaged file is an empty log. */
  loadModLog(): ModLogEntry[] {
    return readModLog(this.readStored(this.logFile, "an empty moderation log"));
  }

  /** Saved the way bot.json is: through the store's private, queued write. */
  saveModLog(entries: readonly unknown[]): Promise<void> {
    return this.writeStored(this.logFile, { version: MOD_LOG_FILE.version, entries });
  }

  /** The change record bot-changes.json holds. A missing, older, or damaged file is an empty record. */
  loadChangeLog(): BotChangeEntry[] {
    return readChangeLog(this.readStored(this.changeLogFile, "an empty change record"));
  }

  saveChangeLog(entries: readonly unknown[]): Promise<void> {
    return this.writeStored(this.changeLogFile, { version: BOT_CHANGE_FILE.version, entries });
  }

  loadConfig(): BotFile {
    return normalizeBotFile(this.readStored(this.configFile, "a fresh bot setup"));
  }

  /** Normalized file plus the save. The file object is ready before the disk write finishes. */
  queueConfig(file: BotFile): { next: BotFile; pending: Promise<void> } {
    const next = normalizeBotFile(file);
    return { next, pending: this.writeStored(this.configFile, next) };
  }

  saveConfig(file: BotFile): Promise<BotFile> {
    const queued = this.queueConfig(file);
    return queued.pending.then(() => queued.next);
  }

  /**
   * A config read-modify-write on the same serial lane every config save uses
   * (#815). The transform runs when the lane reaches it, against the config
   * as it is on disk, so two callers cannot both read the same snapshot and
   * land the same number. It is never coalesced or superseded.
   *
   * The transform is synchronous by design: it sees a normalized copy and
   * returns the next file plus whatever it wants the caller to read back. A
   * null answer skips the write, the way a transform that changes nothing does
   * on the shared lane. The caller folds the landed value into memory itself.
   */
  transformConfig<T>(transform: (file: BotFile) => { next: BotFile; result: T } | null): Promise<{ next: BotFile; result: T } | null> {
    let landed: { next: BotFile; result: T } | null = null;
    this.files.assertCanReplace(this.configFile);
    return enqueueDurableTransform(this.configFile, (current) => {
      const parsed = current ? revealJson(this.configFile, parseJsonOrNull(current.toString("utf8"))) : null;
      const outcome = transform(normalizeBotFile(parsed));
      if (!outcome) return null;
      const next = normalizeBotFile(outcome.next);
      landed = { next, result: outcome.result };
      return Buffer.from(jsonTextForDisk(this.configFile, next));
    }).then(() => {
      if (landed) this.files.markReplaced(this.configFile);
      return landed;
    });
  }

  loadTokens(): BotTokens | null {
    return this.loadTokenRecord(this.readStored(this.tokenFile, "a signed-out bot"));
  }

  private loadTokenRecord(value: unknown): BotTokens | null {
    const row = asRecord(value);
    if (!row || typeof row.accessToken !== "string" || typeof row.refreshToken !== "string") return null;
    return {
      clientId: typeof row.clientId === "string" ? row.clientId : "",
      accessToken: row.accessToken,
      refreshToken: row.refreshToken,
      expiresAt: typeof row.expiresAt === "number" ? row.expiresAt : 0,
      scopes: Array.isArray(row.scopes) ? row.scopes.filter((item): item is string => typeof item === "string") : [],
      userId: typeof row.userId === "string" ? row.userId : "",
      login: typeof row.login === "string" ? row.login : "",
    };
  }

  saveTokens(tokens: BotTokens): Promise<void> {
    return this.writeStored(this.tokenFile, tokens);
  }

  clearTokens(): void {
    this.dropStored(this.tokenFile);
  }

  loadYoutubeTokens(): YoutubeBotTokens | null {
    return readYoutubeTokens(this.readStored(this.youtubeTokenFile, "a signed-out bot"));
  }

  saveYoutubeTokens(tokens: YoutubeBotTokens): Promise<void> {
    return this.writeStored(this.youtubeTokenFile, tokens);
  }

  clearYoutubeTokens(): void {
    this.dropStored(this.youtubeTokenFile);
  }

  loadDeskTwitchTokens(): BotTokens | null {
    return this.loadTokenRecord(this.readStored(this.deskTwitchTokenFile, "a signed-out session"));
  }

  saveDeskTwitchTokens(tokens: BotTokens): Promise<void> {
    return this.writeStored(this.deskTwitchTokenFile, tokens);
  }

  loadDeskYoutubeTokens(): YoutubeBotTokens | null {
    return readYoutubeTokens(this.readStored(this.deskYoutubeTokenFile, "a signed-out session"));
  }

  saveDeskYoutubeTokens(tokens: YoutubeBotTokens): Promise<void> {
    return this.writeStored(this.deskYoutubeTokenFile, tokens);
  }

  clearDeskYoutubeTokens(): void {
    this.dropStored(this.deskYoutubeTokenFile);
  }

  loadGoogleClient(): GoogleClientFile {
    if (this.googleHeld) return { ...this.googleHeld };
    const row = asRecord(this.readStored(this.googleClientFile, "no saved Google client"));
    return {
      clientId: typeof row?.clientId === "string" ? row.clientId.trim() : "",
      clientSecret: typeof row?.clientSecret === "string" ? row.clientSecret : "",
    };
  }

  saveGoogleClient(client: GoogleClientFile): Promise<void> {
    const previous = this.loadGoogleClient();
    const next = {
      clientId: client.clientId.trim(),
      clientSecret: client.clientSecret || previous.clientSecret,
    };
    this.googleHeld = next;
    return this.writeStored(this.googleClientFile, next).then(
      () => undefined,
      (err: unknown) => {
        if (this.googleHeld === next) this.googleHeld = null;
        throw err;
      },
    );
  }

  loadKickClient(): KickClientFile {
    const fromFile = parseKickClient(this.readStored(this.kickClientFile, "no saved Kick app"));
    return {
      clientId: readBrandEnv("KICK_CLIENT_ID")?.trim() || fromFile.clientId,
      clientSecret: readBrandEnv("KICK_CLIENT_SECRET") ?? fromFile.clientSecret,
    };
  }

  loadKickTokens(): KickTokens | null {
    return parseKickTokens(this.readStored(this.kickTokenFile, "a signed-out Kick session"));
  }

  saveKickTokens(tokens: KickTokens): Promise<void> {
    return this.writeStored(this.kickTokenFile, tokens);
  }

  clearKickTokens(): void {
    this.dropStored(this.kickTokenFile);
  }

  loadKickRelay(): KickRelayFile {
    const fromFile = parseKickRelay(this.readStored(this.kickRelayFile, "no saved relay secret"));
    const secret = readBrandEnv("KICK_RELAY_SECRET") ?? fromFile.secret;
    return { secret };
  }

  /** The desktop stores the relay address in settings.json. An env value wins. */
  loadKickRelayUrl(): string {
    const fromEnv = readBrandEnv("KICK_RELAY_URL")?.trim();
    if (fromEnv) return fromEnv;
    const settings = asRecord(this.readStored(path.join(path.dirname(this.configFile), "settings.json"), "no saved relay address"));
    return typeof settings?.kickRelayUrl === "string" ? settings.kickRelayUrl.trim() : "";
  }

  loadSecrets(): BotSecrets {
    const read = this.files.readUserJson(this.secretFile, { using: "a new bot key for this session" });
    const row = read.kind === "ok" ? asRecord(read.value) : null;
    const apiKey = secretFromEnv("BOT_API_KEY") || (typeof row?.apiKey === "string" && row.apiKey.length >= 16 ? row.apiKey : generateSecret());
    const sessionSecret =
      secretFromEnv("BOT_SESSION_SECRET") ||
      (typeof row?.sessionSecret === "string" && row.sessionSecret.length >= 16 ? row.sessionSecret : generateSecret());
    // The one-time StreamElements token flow is the only supported path now.
    // Older builds persisted an seJwt here; it is never read and is removed on
    // the next load so the credential does not sit on disk indefinitely (#820).
    const legacySeJwt = row !== null && "seJwt" in row;
    const secrets = { apiKey, sessionSecret, seJwt: "" };
    const changed = !row || row.apiKey !== apiKey || row.sessionSecret !== sessionSecret || legacySeJwt;
    const blocked = read.kind === "blocked" || (read.kind === "corrupt" && read.backupPath === null);
    // Write the key out entirely rather than an empty seJwt, so the legacy
    // credential is removed from disk (#820).
    if (changed && !blocked) void this.writeStored(this.secretFile, { apiKey, sessionSecret });
    return secrets;
  }

  saveSecrets(secrets: BotSecrets): Promise<void> {
    return this.writeStored(this.secretFile, secrets);
  }

  private readStored(file: string, using: string): unknown {
    const read = this.files.readUserJson(file, { using });
    return read.kind === "ok" ? read.value : null;
  }

  private writeStored(file: string, value: unknown): Promise<void> {
    this.files.assertCanReplace(file);
    return writePrivateJson(file, value).then(() => {
      this.files.markReplaced(file);
    });
  }

  private dropStored(file: string): void {
    if (!this.files.canDelete(file)) return;
    try {
      fs.rmSync(file);
    } catch {
      // Already gone.
    }
  }
}

function secretFromEnv(suffix: string): string {
  const value = readBrandEnv(suffix)?.trim() ?? "";
  return value.length >= 16 ? value : "";
}

export function generateSecret(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function readYoutubeTokens(value: unknown): YoutubeBotTokens | null {
  const row = asRecord(value);
  if (!row) return null;
  const accessToken = firstText(row, "accessToken", "access_token");
  const refreshToken = firstText(row, "refreshToken", "refresh_token");
  if (!accessToken || !refreshToken) return null;
  return {
    clientId: firstText(row, "clientId", "client_id"),
    accessToken,
    refreshToken,
    expiresAt: firstNumber(row, "expiresAt", "expiry_date", "expiry"),
    scopes: scopeList(row),
    channelId: firstText(row, "channelId", "channel_id"),
    title: firstText(row, "title"),
  };
}

/** The first non-empty string. A blank camelCase field does not hide a filled snake_case one. */
function firstText(row: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function firstNumber(row: Record<string, unknown>, ...keys: string[]): number {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return 0;
}

function scopeList(row: Record<string, unknown>): string[] {
  if (Array.isArray(row.scopes)) return row.scopes.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  const text = typeof row.scope === "string" ? row.scope : typeof row.scopes === "string" ? row.scopes : "";
  return text.split(/\s+/).filter(Boolean);
}

