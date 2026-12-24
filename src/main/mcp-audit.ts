import path from "node:path";
import { scrubPublicText } from "../shared/event-frame";
import { isAuditedReadTool, type McpAuditAfter, type McpAuditBefore } from "../shared/mcp-tools";
import type { McpAuditView } from "../shared/mcp";
import { MCP_AUDIT_CAP, MCP_AUDIT_ERROR_MAX, type McpAskReplyCall, type McpCall } from "../shared/mcp-policy";
import { jsonObject } from "../shared/record";
import { redactError } from "../shared/redact";
import { sanitizeEventText } from "../shared/stream-event";
import { readJson, writePrivateJson } from "../shared/private-file";
import type { Logger } from "./logger";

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
 * the cap, the entries that matter least go before any write record does: an
 * audited read, then a call that came to nothing.
 * An entry written before a field existed loads without it. The secret and
 * the digest are not fields on an entry, and an argument that validation
 * refused never reaches this file. A write that fails is logged and stops no
 * later write: the in-memory ring is already ahead, so the next write saves it.
 */
export class McpAudit {
  readonly file: string;
  private entries: McpAuditEntry[] = [];
  private writing: Promise<void> = Promise.resolve();

  constructor(dir: string, private readonly log?: Logger) {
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
      return this.save({ version: 1, entries: this.entries.map((item) => ({ ...item })) }, "record");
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
      return this.save({ version: 1, entries: [] }, "clear");
    });
    return this.writing;
  }

  /**
   * One write, caught on its own, so this chain never rejects and a caller of
   * record() or clear() never waits on the disk. A failed clear leaves the file
   * as it was; a later write still runs and saves the ring as it is then.
   */
  private async save(value: unknown, operation: "record" | "clear"): Promise<void> {
    try {
      await writePrivateJson(this.file, value);
    } catch (err) {
      this.log?.error("mcp audit write failed", { operation, file: this.file, message: redactError(err) });
    }
  }
}

function readEntries(input: unknown): McpAuditEntry[] {
  const row = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : null;
  if (!row || row.version !== 1 || !Array.isArray(row.entries)) return [];
  return trimRing(row.entries.flatMap(readEntry));
}

/**
 * The ring's trim rule, on entries oldest first: at most MCP_AUDIT_CAP stay.
 * When the ring is over the cap, the lowest class goes before any other, and
 * the oldest of that class goes first, until the ring is at the cap or none
 * of that class is left. The classes, lowest first: an audited read
 * (AUDITED_READ_TOOL_NAMES), then a call that came to nothing, and then every
 * other entry, the oldest ones as it always did. So a flood of chat polling or
 * of refused calls cannot push out the write history the log exists to keep.
 * The cap still bounds the total, so one class alone trims at MCP_AUDIT_CAP. A
 * new entry and a stored file go through this one rule.
 */
function trimRing(entries: McpAuditEntry[]): McpAuditEntry[] {
  const over = entries.length - MCP_AUDIT_CAP;
  if (over <= 0) return entries;
  const out = new Set<number>();
  for (const rank of [0, 1, 2] as const) {
    // Each class gives as many as it takes to reach the cap, oldest first, and never more than it has.
    for (let index = 0; index < entries.length && out.size < over; index += 1) {
      if (evictionRank(entries[index]) === rank) out.add(index);
    }
  }
  return entries.filter((_, index) => !out.has(index));
}

/**
 * An entry's place in the order the ring gives entries up: 0 goes first, 2
 * last. A read of what people typed goes first, by its tool name alone. Then
 * goes a call that came to nothing: a plan refusal or a rate limit, which
 * keeps no call because none was ever planned, and an answer to a question
 * nobody was waiting for, or a reply with no question id or no text in it.
 * Everything else is a write record and stays: what ran, what was confirmed
 * or denied, and what failed once it was under way.
 *
 * A refusal is known by its shape, so the file needs no field to mark it: a
 * record with no call (no `args`) that failed with no dialog (`result` error,
 * `confirm` none). The shape is read only on a record that carries a session
 * id, which every record has had since those fields existed. A row from before
 * then has no call either way, so it could be a write that failed at the desk,
 * and such a row stays an ordinary entry.
 */
function evictionRank(entry: McpAuditEntry): 0 | 1 | 2 {
  if (isAuditedReadTool(entry.tool)) return 0;
  if (cameToNothing(entry)) return 1;
  return 2;
}

function cameToNothing(entry: McpAuditEntry): boolean {
  if (entry.tool === "ask_reply") return entry.result === "error";
  return entry.session !== undefined && entry.args === undefined && entry.result === "error" && entry.confirm === "none";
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
  if (isRecord(args) && args.tool === row.tool) out.args = args as McpCall | McpAskReplyCall;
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
