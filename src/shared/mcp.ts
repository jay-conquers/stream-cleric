/**
 * Token record for the built-in MCP server.
 * The secret is never stored. Grants and the opt-out default off.
 * The Settings checkboxes that change them are a later phase. The dialog already honors the flags.
 */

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

/** What Settings may show. No digest and no secret. */
export interface McpPublicToken {
  id: string;
  label: string;
  createdAt: number;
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
    tokens: file.tokens.map((token) => ({ id: token.id, label: token.label, createdAt: token.createdAt })),
  };
}
