import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import path from "node:path";
import {
  defaultMcpGrants,
  defaultMcpOptOut,
  emptyMcpFile,
  MCP_LABEL_MAX,
  MCP_TOKEN_CAP,
  nextMcpOptOut,
  publishMcpState,
  type McpFile,
  type McpGrants,
  type McpOptOut,
  type McpPublicState,
  type McpTokenRecord,
} from "../shared/mcp";
import { ensurePrivateDir, readJson, writePrivateJson } from "../shared/private-file";

/**
 * Private token file. The secret is returned once from create() and is not written.
 * Compare is SHA-256 of the presented secret against the stored digest.
 */
export class McpStore {
  readonly file: string;
  private data: McpFile = emptyMcpFile();
  private writing: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    ensurePrivateDir(dir);
    this.file = path.join(dir, "mcp.json");
    this.data = readMcpFile(readJson(this.file));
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

  async revoke(id: string): Promise<McpPublicState> {
    const next = this.data.tokens.filter((token) => token.id !== id);
    if (next.length === this.data.tokens.length) throw new Error("That token is already revoked.");
    this.data = { ...this.data, tokens: next };
    await this.persist();
    return this.state();
  }

  private persist(): Promise<void> {
    const snapshot: McpFile = {
      version: 1,
      enabled: this.data.enabled,
      tokens: this.data.tokens.map((token) => ({ ...token, grants: { ...token.grants }, optOut: { ...token.optOut } })),
    };
    this.writing = this.writing.then(() => writePrivateJson(this.file, snapshot));
    return this.writing;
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

export function digestSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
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

function readMcpFile(input: unknown): McpFile {
  const row = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  if (!row || row.version !== 1) return emptyMcpFile();
  const tokens = Array.isArray(row.tokens) ? row.tokens.flatMap(readToken) : [];
  return { version: 1, enabled: row.enabled === true, tokens };
}

function readToken(input: unknown): McpTokenRecord[] {
  const row = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  if (!row) return [];
  const id = typeof row.id === "string" ? row.id : "";
  const label = typeof row.label === "string" ? cleanLabel(row.label) : "";
  const digest = typeof row.digest === "string" ? row.digest : "";
  const createdAt = typeof row.createdAt === "number" && Number.isFinite(row.createdAt) ? row.createdAt : 0;
  if (!id || !label || !/^[0-9a-f]{64}$/i.test(digest)) return [];
  return [{ id, label, digest, createdAt, grants: grantsOf(row.grants), optOut: optOutOf(row.optOut) }];
}

function grantsOf(input: unknown): McpGrants {
  const row = input && typeof input === "object" ? input as Record<string, unknown> : {};
  return {
    moderation: row.moderation === true,
    channel: row.channel === true,
    deletes: row.deletes === true,
    ask: row.ask === true,
  };
}

function optOutOf(input: unknown): McpOptOut {
  const row = input && typeof input === "object" ? input as Record<string, unknown> : {};
  return {
    actWithoutAsking: row.actWithoutAsking === true,
    moderation: row.moderation === true,
    channel: row.channel === true,
    deletes: row.deletes === true,
  };
}
