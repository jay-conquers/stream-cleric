/**
 * Token record for the built-in MCP server.
 * The secret is never stored. Grants and the opt-out default off.
 * Settings writes them. The confirmation dialog reads the same flags.
 */
import type { McpAuditAfter, McpAuditBefore } from "./mcp-tools";
import type { McpCall } from "./mcp-policy";

/** The sentence under Act without asking. Ordinary language, not a legal paragraph. */
export const MCP_ACT_WARNING =
  "This assistant can post in chat, change the overlay, ban, time out, delete, and edit the stream title without a confirmation in Stream Cleric. Leave this off unless you trust this assistant with the channel.";

export interface McpGrants {
  moderation: boolean;
  channel: boolean;
  deletes: boolean;
  ask: boolean;
}

export interface McpOptOut {
  actWithoutAsking: boolean;
  moderation: boolean;
  channel: boolean;
  deletes: boolean;
}

export interface McpTokenRecord {
  id: string;
  label: string;
  /** SHA-256 hex of the secret. The secret itself is not stored. */
  digest: string;
  createdAt: number;
  grants: McpGrants;
  optOut: McpOptOut;
}

export interface McpFile {
  version: 1;
  enabled: boolean;
  tokens: McpTokenRecord[];
}

/**
 * One audit row Settings may show. No secret and no digest.
 * The last five fields are optional: an entry written before a field existed
 * simply lacks it, and a record that has nothing to put in one leaves it out.
 */
export interface McpAuditView {
  at: number;
  label: string;
  tool: string;
  summary: string;
  result: "ok" | "error" | "denied" | "timed out";
  confirm: "skipped" | "allowed" | "denied" | "timed out" | "none";
  /**
   * Correlation id. Every call one token makes during one app run shares
   * it, and a call inside a real MCP session uses that session's id instead.
   */
  session?: string;
  /** The complete validated call. A refused or rate-limited call has none to keep, and neither does a read. */
  args?: McpCall;
  /** The failure's own message, redacted and scrubbed. Only on a record made because a call threw. */
  error?: string;
  /** What a state-changing call was about to change, read right before it ran. null when the desk no longer had it. */
  before?: McpAuditBefore | null;
  /** What the call left behind. A call that threw has no after, because the desk did not say. */
  after?: McpAuditAfter | null;
}

/** What Settings may show. No digest and no secret. */
export interface McpPublicToken {
  id: string;
  label: string;
  createdAt: number;
  grants: McpGrants;
  optOut: McpOptOut;
}

export interface McpPublicState {
  enabled: boolean;
  tokens: McpPublicToken[];
}

export interface McpStatusPlatform {
  enabled: boolean;
  loggedIn: boolean;
  login: string | null;
  live: boolean;
}

export interface McpStatus {
  platforms: {
    twitch: McpStatusPlatform;
    youtube: McpStatusPlatform;
    kick: McpStatusPlatform;
  };
  obs: { connected: boolean };
  bot: { placement: "in-process" | "remote" };
}

export const MCP_RECENT_CAP = 50;
export const MCP_BODY_MAX = 32 * 1024;
export const MCP_TOKEN_CAP = 16;
export const MCP_LABEL_MAX = 80;

export const MCP_INSTRUCTIONS =
  "This server is on loopback only. Guarded tools may be hidden. A refused call may be waiting on the person at the PC.";

export function defaultMcpGrants(): McpGrants {
  return { moderation: false, channel: false, deletes: false, ask: false };
}

export function defaultMcpOptOut(): McpOptOut {
  return { actWithoutAsking: false, moderation: false, channel: false, deletes: false };
}

export function emptyMcpFile(): McpFile {
  return { version: 1, enabled: false, tokens: [] };
}

export function publishMcpState(file: McpFile): McpPublicState {
  return {
    enabled: file.enabled,
    tokens: file.tokens.map((token) => ({
      id: token.id,
      label: token.label,
      createdAt: token.createdAt,
      grants: { ...token.grants },
      optOut: { ...token.optOut },
    })),
  };
}

/**
 * Act without asking turns the three finer boxes on, and turning it off clears them.
 * Unchecking one finer box turns the big one off and leaves the other two as they are.
 */
export function nextMcpOptOut(current: McpOptOut, patch: Partial<McpOptOut>): McpOptOut {
  const asked = mcpOptOutPatch(patch);
  if (asked.actWithoutAsking === true) {
    return { actWithoutAsking: true, moderation: true, channel: true, deletes: true };
  }
  if (asked.actWithoutAsking === false) {
    return {
      actWithoutAsking: false,
      moderation: asked.moderation === true,
      channel: asked.channel === true,
      deletes: asked.deletes === true,
    };
  }
  const next: McpOptOut = {
    actWithoutAsking: current.actWithoutAsking,
    moderation: asked.moderation ?? current.moderation,
    channel: asked.channel ?? current.channel,
    deletes: asked.deletes ?? current.deletes,
  };
  if (current.actWithoutAsking && (asked.moderation === false || asked.channel === false || asked.deletes === false)) {
    next.actWithoutAsking = false;
  }
  return next;
}

/** Category grants and the Ask grant. Ask does not turn the others on. */
export function mcpGrantPatch(input: unknown): Partial<McpGrants> {
  return boolPatch(input, ["moderation", "channel", "deletes", "ask"]);
}

/** Opt-out flags the Settings screen can change. */
export function mcpOptOutPatch(input: unknown): Partial<McpOptOut> {
  return boolPatch(input, ["actWithoutAsking", "moderation", "channel", "deletes"]);
}

/** The entries that match every set filter. A row type with extra fields keeps them. */
export function filterMcpAudit<T extends McpAuditView>(
  entries: readonly T[],
  filter: { label?: string; tool?: string; result?: string; session?: string },
): T[] {
  return entries.filter((entry) => {
    if (filter.label && entry.label !== filter.label) return false;
    if (filter.tool && entry.tool !== filter.tool) return false;
    if (filter.result && entry.result !== filter.result) return false;
    if (filter.session && entry.session !== filter.session) return false;
    return true;
  });
}

function boolPatch<K extends string>(input: unknown, keys: readonly K[]): Partial<Record<K, boolean>> {
  const row = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const patch: Partial<Record<K, boolean>> = {};
  for (const key of keys) {
    const value = row[key];
    if (value === true || value === false) patch[key] = value;
  }
  return patch;
}
