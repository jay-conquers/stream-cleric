import path from "node:path";
import { scrubPublicText } from "../shared/event-frame";
import { isAuditedReadTool, type McpAuditAfter, type McpAuditBefore } from "../shared/mcp-tools";
import type { McpAuditView } from "../shared/mcp";
import { MCP_AUDIT_CAP, MCP_AUDIT_ERROR_MAX, type McpCall } from "../shared/mcp-policy";
import { jsonObject } from "../shared/record";
import { redactError } from "../shared/redact";
import { sanitizeEventText } from "../shared/stream-event";
import { readJson, writePrivateJson } from "../shared/private-file";

export type McpAuditEntry = McpAuditView;
export type McpAuditConfirm = McpAuditView["confirm"];
export type McpAuditRecord = Omit<McpAuditEntry, "at" | "summary"> & { at?: number; summary: string };

/** The detail fields, each present only when the record has it. */
export type McpAuditDetail = Partial<Pick<McpAuditEntry, "session" | "args" | "error" | "before" | "after">>;

const PLAIN_DEPTH_MAX = 6;
const PLAIN_ARRAY_MAX = 64;

/**
 * At most MCP_AUDIT_CAP entries, in the config dir, mode 0600. Writes are
 * recorded, and so is each read of what people typed. When the ring is over
 * the cap, one of those read entries goes before any write record does.
 * An entry written before a field existed loads without it. The secret and
 * the digest are not fields on an entry, and an argument that validation
 * refused never reaches this file.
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

  record(entry: McpAuditRecord): Promise<void> {
    const next: McpAuditEntry = {
      at: entry.at ?? Date.now(),
      label: scrubPublicText(entry.label, 80),
      tool: entry.tool.slice(0, 80),
      summary: scrubPublicText(entry.summary, 180),
      result: entry.result,
      confirm: entry.confirm,
      ...detail(entry),
    };
    this.writing = this.writing.then(() => {
      this.entries = trimRing([...this.entries, next]);
      return writePrivateJson(this.file, { version: 1, entries: this.entries.map((item) => ({ ...item })) });
    });
    return this.writing;
  }

  /**
   * Every entry with every field, for a file the user chose to save.
   * Oldest first, pretty. The private file is not touched.
   */
  exportJson(now = Date.now()): { name: string; text: string } {
    const day = new Date(now).toISOString().slice(0, 10);
    const body = JSON.stringify({ version: 1, exportedAt: new Date(now).toISOString(), entries: this.entries.map((item) => ({ ...item })) }, null, 2);
    return { name: `mcp-audit-${day}.json`, text: `${body}\n` };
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
  return trimRing(row.entries.flatMap(readEntry));
}

/**
 * The ring's trim rule, on entries oldest first: at most MCP_AUDIT_CAP stay.
 * An audited read (AUDITED_READ_TOOL_NAMES) goes before any write record, and
 * the oldest read goes first, until the ring is at the cap or no read is left.
 * Only then does the oldest entry go, as it always did. The cap still bounds
 * the total, so reads alone trim at MCP_AUDIT_CAP. A new entry and a stored
 * file go through this one rule.
 */
function trimRing(entries: McpAuditEntry[]): McpAuditEntry[] {
  const over = entries.length - MCP_AUDIT_CAP;
  if (over <= 0) return entries;
  const reads = entries.filter((entry) => isAuditedReadTool(entry.tool));
  // The oldest reads go first: as many as it takes to reach the cap, and never more than there are.
  const readsOut = Math.min(over, reads.length);
  const readsKept = new Set(reads.slice(readsOut));
  const kept = entries.filter((entry) => !isAuditedReadTool(entry.tool) || readsKept.has(entry));
  // If the ring is still over, every read has gone, so the oldest entries go now, and those are all write records.
  return kept.slice(over - readsOut);
}

/** One stored row. A row missing a list field is dropped; a detail field that is malformed is only left out. */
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
    ...detail(row),
  }];
}

/** A source of detail fields: a fresh record, or a row read back from disk. */
type DetailSource = { tool?: unknown; session?: unknown; args?: unknown; error?: unknown; before?: unknown; after?: unknown };

/**
 * The detail fields a record or a stored row carries, scrubbed. A field that
 * is absent, or not a value this file can keep, stays absent.
 */
function detail(row: DetailSource): McpAuditDetail {
  const out: McpAuditDetail = {};
  const session = scrubPublicText(typeof row.session === "string" ? row.session : "", 80);
  if (session) out.session = session;
  if (typeof row.error === "string") out.error = scrubPublicText(redactError(row.error), MCP_AUDIT_ERROR_MAX);
  const args = plain(row.args, 0);
  if (isRecord(args) && args.tool === row.tool) out.args = args as McpCall;
  // A state is an object, an array of rows, or null: never a bare string or number.
  const before = plain(row.before, 0);
  if (before === null || isRecord(before) || Array.isArray(before)) out.before = before as McpAuditBefore;
  const after = plain(row.after, 0);
  if (after === null || isRecord(after)) out.after = after as McpAuditAfter;
  return out;
}

/**
 * A plain copy of a JSON value, bounded: strings up to MCP_AUDIT_ERROR_MAX
 * (nothing planMcpCall accepts is longer), finite numbers, booleans, and
 * null; arrays up to PLAIN_ARRAY_MAX; objects down to PLAIN_DEPTH_MAX.
 * Anything else is undefined, which leaves out that one field and never the row.
 */
function plain(value: unknown, depth: number): unknown {
  if (typeof value === "string") return sanitizeEventText(value, MCP_AUDIT_ERROR_MAX);
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean" || value === null) return value;
  if (depth >= PLAIN_DEPTH_MAX) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, PLAIN_ARRAY_MAX).flatMap((item) => {
      const copy = plain(item, depth + 1);
      return copy === undefined ? [] : [copy];
    });
  }
  if (!isRecord(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "__proto__") continue;
    const copy = plain(item, depth + 1);
    if (copy !== undefined) out[key] = copy;
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return jsonObject(value) !== null;
}
