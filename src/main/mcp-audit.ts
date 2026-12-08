import path from "node:path";
import type { McpAuditView } from "../shared/mcp";
import { MCP_AUDIT_CAP } from "../shared/mcp-policy";
import { scrubPublicText } from "../shared/event-frame";
import { readJson, writePrivateJson } from "../shared/private-file";

export type McpAuditEntry = McpAuditView;
export type McpAuditConfirm = McpAuditView["confirm"];

/**
 * The last 200 write entries, in the config dir, mode 0600.
 * Reads are not recorded. The secret and the digest are not fields on an entry.
 */
export class McpAudit {
  readonly file: string;
  private entries: McpAuditEntry[] = [];
  private writing: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    this.file = path.join(dir, "mcp-audit.json");
    this.entries = readEntries(readJson(this.file));
  }

  /** Newest first. Already scrubbed. */
  recent(): McpAuditEntry[] {
    return this.entries.slice().reverse();
  }

  record(entry: Omit<McpAuditEntry, "at" | "summary"> & { at?: number; summary: string }): Promise<void> {
    const next: McpAuditEntry = {
      at: entry.at ?? Date.now(),
      label: scrubPublicText(entry.label, 80),
      tool: entry.tool.slice(0, 80),
      summary: scrubPublicText(entry.summary, 180),
      result: entry.result,
      confirm: entry.confirm,
    };
    this.writing = this.writing.then(() => {
      this.entries.push(next);
      if (this.entries.length > MCP_AUDIT_CAP) this.entries.splice(0, this.entries.length - MCP_AUDIT_CAP);
      return writePrivateJson(this.file, { version: 1, entries: this.entries.map((item) => ({ ...item })) });
    });
    return this.writing;
  }

  /** Drop every row. Settings is the only caller. */
  clear(): Promise<void> {
    this.writing = this.writing.then(() => {
      this.entries = [];
      return writePrivateJson(this.file, { version: 1, entries: [] });
    });
    return this.writing;
  }
}

function readEntries(input: unknown): McpAuditEntry[] {
  const row = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  if (!row || row.version !== 1 || !Array.isArray(row.entries)) return [];
  return row.entries.flatMap(readEntry).slice(-MCP_AUDIT_CAP);
}

function readEntry(input: unknown): McpAuditEntry[] {
  const row = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  if (!row) return [];
  const result = row.result;
  const confirm = row.confirm;
  if (result !== "ok" && result !== "error" && result !== "denied" && result !== "timed out") return [];
  if (confirm !== "skipped" && confirm !== "allowed" && confirm !== "denied" && confirm !== "timed out" && confirm !== "none") return [];
  if (typeof row.tool !== "string" || typeof row.label !== "string") return [];
  const at = typeof row.at === "number" && Number.isFinite(row.at) ? row.at : 0;
  return [{
    at,
    label: scrubPublicText(row.label, 80),
    tool: row.tool.slice(0, 80),
    summary: scrubPublicText(typeof row.summary === "string" ? row.summary : "", 180),
    result,
    confirm,
  }];
}
