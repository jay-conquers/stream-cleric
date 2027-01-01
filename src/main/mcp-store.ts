import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import path from "node:path";
import {
  defaultMcpGrants,
  defaultMcpOptOut,
  emptyMcpFile,
  MCP_CATEGORIES,
  MCP_LABEL_MAX,
  MCP_LAST_USED_WRITE_MS,
  MCP_TOKEN_CAP,
  nextMcpOptOut,
  publishMcpState,
  type McpCategoryFlags,
  type McpAllow,
  type McpFile,
  type McpGrants,
  type McpOptOut,
  type McpPublicState,
  type McpTokenRecord,
} from "../shared/mcp";
import { ensurePrivateDir, readJson, writePrivateJson } from "../shared/private-file";
import { useInstallSecret } from "./install-ids";

/**
 * Private token file. The secret is returned once from create() and is not written.
 * Compare is SHA-256 of the presented secret against the stored digest.
 */
export class McpStore {
  readonly file: string;
  private data: McpFile = emptyMcpFile();
  private writing: Promise<void> = Promise.resolve();
  /** Per token, the `now` of the last write its use caused. A token missing here has not been written for its use. */
  private readonly usedWritten = new Map<string, number>();

  constructor(dir: string) {
    ensurePrivateDir(dir);
    this.file = path.join(dir, "mcp.json");
    const loaded = readMcpFile(readJson(this.file));
    const generated = !loaded.secret;
    const secret = loaded.secret ?? randomBytes(32).toString("hex");
    this.data = { ...loaded, secret };
    useInstallSecret(secret);
    // A first run saves the secret with the rest of the file. Any later write
    // carries it too, so a crash before this one still leaves the id stable
    // from the first Settings change onward. Queueing the write here, rather
    // than through a microtask, lets a test flush it at once.
    if (generated) {
      this.writing = writePrivateJson(this.file, this.fileSnapshot()).catch(() => undefined);
    }
  }

  /** The per-install secret media and source ids derive from. Never a public state field. */
  installSecret(): string {
    return this.data.secret ?? "";
  }

  state(): McpPublicState {
    return publishMcpState(this.data);
  }

  records(): readonly McpTokenRecord[] {
    return this.data.tokens;
  }

  enabled(): boolean {
    return this.data.enabled;
  }

  async setEnabled(enabled: boolean): Promise<McpPublicState> {
    this.data = { ...this.data, enabled };
    await this.persist();
    return this.state();
  }

  async create(label: string): Promise<{ secret: string; state: McpPublicState }> {
    const name = cleanLabel(label);
    if (!name) throw new Error("Type a label for this assistant.");
    if (this.data.tokens.length >= MCP_TOKEN_CAP) throw new Error("Revoke a token before adding another.");
    // One name, one token. Two live tokens sharing a name cannot be told
    // apart on the card or in the audit, so a grant edited onto the wrong one
    // is a real mistake. The comparison is on the cleaned label and ignores
    // case, which is the way a person reads the two as the same name.
    if (this.data.tokens.some((token) => sameName(token.label, name))) {
      throw new Error(`A token named "${name}" already exists. Revoke it or pick a different name.`);
    }
    const secret = randomBytes(32).toString("base64url");
    const record: McpTokenRecord = {
      id: randomUUID(),
      label: name,
      digest: digestSecret(secret),
      createdAt: Date.now(),
      grants: defaultMcpGrants(),
      optOut: defaultMcpOptOut(),
    };
    this.data = { ...this.data, tokens: [...this.data.tokens, record] };
    await this.persist();
    return { secret, state: this.state() };
  }

  async setGrants(id: string, patch: Partial<McpGrants>): Promise<McpPublicState> {
    if (!this.data.tokens.some((token) => token.id === id)) throw new Error("That token is already revoked.");
    this.data = {
      ...this.data,
      tokens: this.data.tokens.map((token) => token.id === id ? { ...token, grants: { ...token.grants, ...flags(patch) } } : token),
    };
    await this.persist();
    return this.state();
  }

  async setOptOut(id: string, patch: Partial<McpOptOut>): Promise<McpPublicState> {
    if (!this.data.tokens.some((token) => token.id === id)) throw new Error("That token is already revoked.");
    this.data = {
      ...this.data,
      tokens: this.data.tokens.map((token) => token.id === id ? { ...token, optOut: nextMcpOptOut(token.optOut, patch) } : token),
    };
    await this.persist();
    return this.state();
  }

  /**
   * Set when this token stops working, in ms since the epoch, or take the
   * expiry off with null. Like the other setters it writes at once and it
   * answers for a token that is not there the way they do. A time that is
   * not a finite positive number is refused, so nothing here ever writes one.
   */
  async setExpiry(id: string, expiresAt: number | null): Promise<McpPublicState> {
    if (!this.data.tokens.some((token) => token.id === id)) throw new Error("That token is already revoked.");
    if (expiresAt !== null && !isExpiryTime(expiresAt)) throw new Error(EXPIRY_MESSAGE);
    this.data = {
      ...this.data,
      tokens: this.data.tokens.map((token) => (token.id === id ? withExpiry(token, expiresAt) : token)),
    };
    await this.persist();
    return this.state();
  }

  /**
   * Set the two per-token allowances Settings owns. A field the patch does
   * not carry keeps its stored value; false takes the field off, which is the
   * same as off. Only the Settings validator builds a patch, so no tool can
   * reach this with a key it invented.
   */
  async setAllow(id: string, patch: Partial<McpAllow>): Promise<McpPublicState> {
    if (!this.data.tokens.some((token) => token.id === id)) throw new Error("That token is already revoked.");
    this.data = {
      ...this.data,
      tokens: this.data.tokens.map((token) => (token.id === id ? withAllow(token, patch) : token)),
    };
    await this.persist();
    return this.state();
  }

  async revoke(id: string): Promise<McpPublicState> {
    const next = this.data.tokens.filter((token) => token.id !== id);
    if (next.length === this.data.tokens.length) throw new Error("That token is already revoked.");
    this.usedWritten.delete(id);
    this.data = { ...this.data, tokens: next };
    await this.persist();
    return this.state();
  }

  /**
   * A request authenticated with this token at `now`, in ms.
   *
   * The record in memory moves on every call, so Settings and the next read
   * show the real time at once. The file is not written on every call: a use
   * within MCP_LAST_USED_WRITE_MS of this token's last write for its use only
   * moves the record, and the time that is waiting reaches the file with the
   * next write for any reason, because every write saves the records as they
   * are in memory now. So one token costs at most one write a minute, however
   * often it calls.
   *
   * The result settles when the write this call made has finished, and at
   * once when it made none. It never rejects, so a caller that does not wait
   * on the file can leave it alone. A token that is not there, which means
   * revoked, is left alone.
   */
  markUsed(id: string, now: number): Promise<void> {
    // The load keeps only a finite positive time, so a record in memory never holds one it would drop.
    if (!Number.isFinite(now) || now <= 0) return Promise.resolve();
    if (!this.data.tokens.some((token) => token.id === id)) return Promise.resolve();
    this.data = {
      ...this.data,
      tokens: this.data.tokens.map((token) => (token.id === id ? { ...token, lastUsedAt: now } : token)),
    };
    // Inside a minute of that token's last write the record only moves. A clock that has moved back is not inside it.
    const written = this.usedWritten.get(id);
    if (written !== undefined && now >= written && now - written < MCP_LAST_USED_WRITE_MS) return Promise.resolve();
    this.usedWritten.set(id, now);
    return this.persistUsed();
  }

  private persist(): Promise<void> {
    const file = this.fileSnapshot();
    this.writing = this.writing.then(() => writePrivateJson(this.file, file));
    return this.writing;
  }

  /**
   * The same save as persist, for a use. It waits its turn behind the writes
   * already queued. Its failure is dropped here and is not left on the queue,
   * so it does not reject the saves a later change makes: those still report
   * their own failure as before.
   */
  private persistUsed(): Promise<void> {
    const file = this.fileSnapshot();
    const write = this.writing.then(() => writePrivateJson(this.file, file)).catch(() => undefined);
    this.writing = write;
    return write;
  }

  /** The file as the records are in memory now. A last-used time waiting there goes to the file with the next write, whatever caused it. */
  private fileSnapshot(): McpFile {
    return {
      version: 1,
      enabled: this.data.enabled,
      tokens: this.data.tokens.map((token) => ({ ...token, grants: { ...token.grants }, optOut: { ...token.optOut } })),
      ...(this.data.secret ? { secret: this.data.secret } : {}),
    };
  }
}

/** SHA-256 of the presented secret, then a constant-time compare with every stored digest. */
export function matchingToken<T extends { digest: string }>(presented: string, tokens: readonly T[]): T | null {
  const hash = createHash("sha256").update(presented).digest();
  const rows: readonly (T | null)[] = tokens.length > 0 ? tokens : [null];
  let found: T | null = null;
  for (const token of rows) {
    const digest = token?.digest ?? "0".repeat(64);
    if (!/^[0-9a-f]{64}$/i.test(digest)) continue;
    const stored = Buffer.from(digest, "hex");
    if (stored.length !== hash.length) continue;
    if (timingSafeEqual(hash, stored) && presented.length > 0 && token) found = token;
  }
  return presented.length > 0 ? found : null;
}

/** SHA-256 of the presented secret, then a constant-time compare with the stored digest. */
export function tokenAccepted(presented: string, tokens: readonly { digest: string }[]): boolean {
  return matchingToken(presented, tokens) !== null;
}

/**
 * Whether a record has stopped working at `now`, in ms since the epoch. A
 * record with no expiry never expires. One with an expiry is expired from
 * that moment on, and an expiry that is not a finite positive time is
 * expired already, so a record that reached memory without going through
 * the load is refused as well. Every door asks this one question: the MCP
 * route when a request arrives, its re-check before a write runs, and the
 * gate on the recent-chat route.
 */
export function tokenExpired(token: Pick<McpTokenRecord, "expiresAt">, now: number): boolean {
  const at = token.expiresAt;
  if (at === undefined) return false;
  return !isExpiryTime(at) || at <= now;
}

export function digestSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/**
 * The desk's proof for one health challenge. The desk holds each token's
 * digest, never the secret; the shim holds the raw secret, hashes it the same
 * way, and computes the same value. A fresh challenge per health request binds
 * the proof, so a recording cannot be replayed. The digest is a token
 * derivative and stays on the desk.
 */
export function tokenProof(digest: string, challenge: string): string {
  return createHmac("sha256", digest).update(challenge).digest("hex");
}

function flags<T extends Record<string, boolean>>(patch: Partial<T>): Partial<T> {
  const out: Partial<T> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === true || value === false) out[key as keyof T] = value as T[keyof T];
  }
  return out;
}

function cleanLabel(label: string): string {
  const cleaned = label.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return [...cleaned].slice(0, MCP_LABEL_MAX).join("").trim();
}

/**
 * Whether two token labels are the same name. Both sides are already cleaned
 * when this is asked on create; the case is folded because a person reads
 * "Muse" and "muse" as one name, and the card shows them the same way.
 */
function sameName(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function readMcpFile(input: unknown): McpFile {
  const row = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  if (!row || row.version !== 1) return emptyMcpFile();
  const tokens = Array.isArray(row.tokens) ? row.tokens.flatMap(readToken) : [];
  const secret = typeof row.secret === "string" && /^[0-9a-f]{64}$/i.test(row.secret) ? row.secret : undefined;
  return { version: 1, enabled: row.enabled === true, tokens, ...(secret ? { secret } : {}) };
}

function readToken(input: unknown): McpTokenRecord[] {
  const row = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  if (!row) return [];
  const id = typeof row.id === "string" ? row.id : "";
  const label = typeof row.label === "string" ? cleanLabel(row.label) : "";
  const digest = typeof row.digest === "string" ? row.digest : "";
  const createdAt = typeof row.createdAt === "number" && Number.isFinite(row.createdAt) ? row.createdAt : 0;
  if (!id || !label || !/^[0-9a-f]{64}$/i.test(digest)) return [];
  return [{
    id,
    label,
    digest,
    createdAt,
    grants: grantsOf(row.grants),
    optOut: optOutOf(row.optOut),
    // A finite positive time is kept and anything else is never used, which is what a row written before the field existed is.
    ...(typeof row.lastUsedAt === "number" && Number.isFinite(row.lastUsedAt) && row.lastUsedAt > 0 ? { lastUsedAt: row.lastUsedAt } : {}),
    ...expiryOf(row),
    // Only a literal true turns an allowance on. A missing key, and any other value, is off.
    ...(row.allowChatAsSelf === true ? { allowChatAsSelf: true } : {}),
    ...(row.allowNewWebhooks === true ? { allowNewWebhooks: true } : {}),
  }];
}

/** The record with this expiry. null takes the field off, which is the state of a row that never had one. */
function withExpiry(token: McpTokenRecord, expiresAt: number | null): McpTokenRecord {
  const next: McpTokenRecord = { ...token };
  delete next.expiresAt;
  return expiresAt === null ? next : { ...next, expiresAt };
}

/**
 * The record with this allowance patch applied. A field the patch does not
 * carry keeps its stored value. false takes the field off, which is how a row
 * written before the field existed reads: off.
 */
function withAllow(token: McpTokenRecord, patch: Partial<McpAllow>): McpTokenRecord {
  const next: McpTokenRecord = { ...token };
  if (patch.allowChatAsSelf !== undefined) {
    delete next.allowChatAsSelf;
    if (patch.allowChatAsSelf === true) next.allowChatAsSelf = true;
  }
  if (patch.allowNewWebhooks !== undefined) {
    delete next.allowNewWebhooks;
    if (patch.allowNewWebhooks === true) next.allowNewWebhooks = true;
  }
  return next;
}

/**
 * The expiry a stored row loads with. No key is no expiry, and that token
 * never expires. A key holding a finite positive time is kept. A key that is
 * there with anything else loads as a time in the past: the record, its
 * label, and its grants are kept and the person can repair it in Settings,
 * but the token reads as expired. It is never read as no expiry, which would
 * extend the token, and the record is never dropped, which would revoke it.
 */
function expiryOf(row: Record<string, unknown>): { expiresAt?: number } {
  if (!("expiresAt" in row)) return {};
  return { expiresAt: isExpiryTime(row.expiresAt) ? row.expiresAt : 1 };
}

/** A time the file can keep as an expiry: a finite number after the epoch. */
function isExpiryTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

const EXPIRY_MESSAGE = "Choose Never, 7 days, 30 days, or 90 days for this token's expiry.";

/** A stored flags row, or an empty one when the file has nothing there. */
function flagRow(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" ? input as Record<string, unknown> : {};
}

/**
 * The category flags of a stored row. Only literal true is true. A key an
 * older file does not have, and any other value, loads as off.
 */
function categoryFlagsOf(row: Record<string, unknown>): McpCategoryFlags {
  const flags = {} as McpCategoryFlags;
  for (const { key } of MCP_CATEGORIES) flags[key] = row[key] === true;
  return flags;
}

function grantsOf(input: unknown): McpGrants {
  const row = flagRow(input);
  return { ...categoryFlagsOf(row), ask: row.ask === true };
}

function optOutOf(input: unknown): McpOptOut {
  const row = flagRow(input);
  return { actWithoutAsking: row.actWithoutAsking === true, ...categoryFlagsOf(row) };
}
