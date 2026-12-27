import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";
import { Logger } from "../src/shared/logger";
import { McpAudit, type McpAuditRecord } from "../src/main/mcp-audit";
import { AskBoard } from "../src/main/ask-board";
import { McpService } from "../src/main/mcp-service";
import { registerMcpIpc } from "../src/main/ipc/mcp";
import type { WindowIpc } from "../src/main/ipc/types";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { digestSecret, McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { filterMcpAudit, type McpAuditView } from "../src/shared/mcp";
import { setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import { MCP_AUDIT_CAP, MCP_AUDIT_ERROR_MAX, MCP_RATE_LIMITS } from "../src/shared/mcp-policy";
import { AUDITED_READ_TOOL_NAMES, READ_TOOL_NAMES, isAuditedReadTool } from "../src/shared/mcp-tools";
import { redactText } from "../src/shared/redact";
import { testAuth } from "./helpers/overlay-auth";

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

function headerValue(value: string | string[] | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0] ?? "";
  return "";
}

/** An entry as the app wrote it before #470: the six list fields and nothing else. */
function oldEntry(index: number): McpAuditView {
  const results = ["ok", "error", "denied", "timed out"] as const;
  const confirms = ["skipped", "allowed", "denied", "timed out", "none"] as const;
  return {
    at: 1_700_000_000_000 + index,
    label: `Assistant ${index % 3}`,
    tool: index % 2 === 0 ? "chat_send" : "redeem_delete",
    summary: `Summary ${index} of the old ring`,
    result: results[index % results.length],
    confirm: confirms[index % confirms.length],
  };
}

/** A write record, numbered: a bigger number is a newer entry. */
function writeRecord(n: number): McpAuditRecord {
  return { ...oldEntry(n), at: n + 1, label: "Cursor", summary: `write ${n}` };
}

/** A read record of the kind the audit keeps for a read of what people typed, numbered the same way. Its tool goes through the audited reads in turn. */
function readRecord(n: number): McpAuditRecord {
  return { ...writeRecord(n), tool: AUDITED_READ_TOOL_NAMES[n % AUDITED_READ_TOOL_NAMES.length], summary: `read ${n}`, confirm: "none" };
}

/** What a ring holds, newest first: one summary per entry. */
function ringWords(audit: McpAudit): string[] {
  return audit.recent().map((entry) => entry.summary);
}

/** The summaries of entries `from` up to (not including) `to`, oldest first. */
function words(kind: "read" | "write", from: number, to: number): string[] {
  return Array.from({ length: to - from }, (_, index) => `${kind} ${from + index}`);
}

function writeAuditFile(dir: string, entries: unknown[]): string {
  const file = path.join(dir, "mcp-audit.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
  return file;
}

/**
 * A write record as the audit writes one now: the call it validated is kept
 * with it, under the token's session id. `kind` picks the outcome, so a ring
 * can hold successful writes, ones confirmed or skipped, ones denied after a
 * dialog, ones that timed out, and ones that failed at the desk after they ran.
 */
function keptWrite(n: number, kind: "ok" | "skipped" | "denied" | "timed out" | "failed" = "ok"): McpAuditRecord {
  const outcome = {
    ok: { result: "ok", confirm: "allowed" },
    skipped: { result: "ok", confirm: "skipped" },
    denied: { result: "denied", confirm: "denied" },
    "timed out": { result: "timed out", confirm: "timed out" },
    failed: { result: "error", confirm: "none" },
  }[kind] as { result: McpAuditRecord["result"]; confirm: McpAuditRecord["confirm"] };
  return {
    at: n + 1,
    label: "Cursor",
    tool: "chat_send",
    summary: `write ${n}`,
    ...outcome,
    session: "run-1",
    args: { tool: "chat_send", text: `hello ${n}`, platforms: ["twitch"] },
    ...(kind === "failed" ? { error: `desk said no ${n}` } : {}),
  };
}

/** The kinds of write a ring must keep, whatever the order they arrive in. */
const KEPT_KINDS = ["ok", "skipped", "denied", "timed out", "failed"] as const;

/**
 * A call that came to nothing, numbered the same way, alternating a plan
 * refusal and a rate limit. No call was planned, so the record keeps none of
 * it; it carries the session id every record has had since that field existed.
 */
function refusalRecord(n: number): McpAuditRecord {
  return {
    at: n + 1,
    label: "Cursor",
    tool: "chat_send",
    summary: n % 2 === 0 ? "That call is refused." : "rate limit",
    result: "error",
    confirm: "none",
    session: "run-1",
  };
}

/** A reply to a question nobody was waiting for. The reply is kept with it, but nothing came of it. */
function unwaitedReply(n: number): McpAuditRecord {
  return {
    at: n + 1,
    label: "Cursor",
    tool: "ask_reply",
    summary: n % 2 === 0 ? "That question is closed." : "That question has already been answered.",
    result: "error",
    confirm: "none",
    session: "run-1",
    args: { tool: "ask_reply", questionId: `old-${n}`, text: `too late ${n}` },
  };
}

/** A reply that landed: a question was waiting for it, and the record keeps the reply. */
function landedReply(): McpAuditRecord {
  return {
    at: 1,
    label: "Cursor",
    tool: "ask_reply",
    summary: 'Cursor answered an Ask question: "Four".',
    result: "ok",
    confirm: "none",
    session: "run-1",
    args: { tool: "ask_reply", questionId: "q-1", text: "Four" },
  };
}

/** A reply with no question id or no text in it, as ask_reply records it. Nothing of the reply is kept. */
function incompleteReply(n: number): McpAuditRecord {
  return {
    at: n + 1,
    label: "Cursor",
    tool: "ask_reply",
    summary: "That call is incomplete.",
    result: "error",
    confirm: "none",
    session: "run-1",
  };
}

describe("mcp audit ring", () => {
  it("loads every entry of a 200-entry version 1 file, with every field intact", () => {
    const dir = tempDir("cleric-mcp-audit-old-");
    const entries = Array.from({ length: 200 }, (_, index) => oldEntry(index));
    writeAuditFile(dir, entries);

    const audit = new McpAudit(dir);
    const loaded = audit.recent();
    expect(loaded).toHaveLength(200);
    expect(loaded).toEqual([...entries].reverse());
    expect(loaded[0]?.at).toBe(entries[199]?.at);
    // Nothing new was invented for an old row.
    expect(Object.keys(loaded[0] ?? {}).sort()).toEqual(["at", "confirm", "label", "result", "summary", "tool"]);
    expect(loaded.every((entry) => entry.session === undefined)).toBe(true);
  });

  it("keeps 1,000 entries and lets the oldest go, on load and as new ones arrive", async () => {
    expect(MCP_AUDIT_CAP).toBe(1000);
    const dir = tempDir("cleric-mcp-audit-cap-");
    const entries = Array.from({ length: MCP_AUDIT_CAP + 50 }, (_, index) => oldEntry(index));
    writeAuditFile(dir, entries);

    const audit = new McpAudit(dir);
    const loaded = audit.recent();
    expect(loaded).toHaveLength(MCP_AUDIT_CAP);
    expect(loaded[0]?.at).toBe(entries.at(-1)?.at);
    expect(loaded.at(-1)?.at).toBe(entries[50]?.at);
    expect(loaded.some((entry) => entry.at === entries[49]?.at)).toBe(false);

    // The same trim as new entries arrive, starting from a ring three short of the cap.
    const short = entries.slice(50, 50 + MCP_AUDIT_CAP - 3);
    writeAuditFile(dir, short);
    const filling = new McpAudit(dir);
    expect(filling.recent()).toHaveLength(MCP_AUDIT_CAP - 3);
    for (let index = 0; index < 5; index += 1) {
      await filling.record({ label: "Cursor", tool: "tts_skip", summary: `late ${index}`, result: "ok", confirm: "none", at: 10_000 + index });
    }
    const trimmed = filling.recent();
    expect(trimmed).toHaveLength(MCP_AUDIT_CAP);
    expect(trimmed[0]?.summary).toBe("late 4");
    expect(trimmed.at(-1)).toEqual(short[2]);
    expect(trimmed.some((entry) => entry.at === short[0]?.at || entry.at === short[1]?.at)).toBe(false);
    const saved = JSON.parse(fs.readFileSync(filling.file, "utf8")) as { version: number; entries: unknown[] };
    expect(saved.version).toBe(1);
    expect(saved.entries).toHaveLength(MCP_AUDIT_CAP);
    expectPrivateMode(filling.file, 0o600);
  });

  it("round-trips the detail fields through the private file, and keeps a row whose detail is malformed", async () => {
    const dir = tempDir("cleric-mcp-audit-detail-");
    const audit = new McpAudit(dir);
    const full: McpAuditView = {
      at: 5,
      label: "Cursor",
      tool: "moderate_timeout",
      summary: "Cursor wants to time out @someone.",
      result: "ok",
      confirm: "allowed",
      session: "11111111-2222-4333-8444-555555555555",
      args: { tool: "moderate_timeout", messageId: "msg-1", seconds: 600 },
      before: { author: "@someone", message: { id: "msg-1", platform: "twitch", displayName: "someone", text: "hello there", timestamp: 7 } },
      after: { seconds: 600 },
    };
    const failed: McpAuditView = {
      ...full,
      at: 6,
      tool: "redeem_delete",
      summary: "Cursor wants to delete a channel redeem.",
      result: "error",
      confirm: "skipped",
      error: "x".repeat(MCP_AUDIT_ERROR_MAX),
      args: { tool: "redeem_delete", rewardId: "reward-1" },
      before: null,
    };
    delete failed.after;
    await audit.record(full);
    await audit.record(failed);
    await audit.record({ at: 7, label: "Cursor", tool: "chat_recent", summary: "Read recent chat (3 lines).", result: "ok", confirm: "none", session: full.session });
    expectPrivateMode(audit.file, 0o600);

    const reloaded = new McpAudit(dir).recent();
    expect(reloaded).toEqual([
      { at: 7, label: "Cursor", tool: "chat_recent", summary: "Read recent chat (3 lines).", result: "ok", confirm: "none", session: full.session, seq: 3 },
      { ...failed, seq: 2 },
      { ...full, seq: 1 },
    ]);
    expect("after" in (reloaded[1] ?? {})).toBe(false);

    // A hand-edited row loses only the field that is not a value the file can keep.
    writeAuditFile(dir, [
      { ...oldEntry(1), tool: "chat_send", args: { tool: "chat_send", token: "nope" }, before: "not a state", error: 42 },
      { ...oldEntry(2), tool: "layout_show", args: { tool: "chat_send", text: "hi", platforms: ["twitch"] } },
      { ...oldEntry(3), result: "maybe" },
    ]);
    const repaired = new McpAudit(dir).recent();
    expect(repaired).toHaveLength(2);
    expect(repaired[1]).toEqual({ ...oldEntry(1), tool: "chat_send", args: { tool: "chat_send", token: "nope" } });
    expect(repaired[0]).toEqual({ ...oldEntry(2), tool: "layout_show" });
  });
});

describe("mcp audit write chain after a failed save", () => {
  it("records the next entry after one write fails, keeps the failed entry in memory, and never rejects", async () => {
    const dir = tempDir("cleric-mcp-audit-write-failed-");
    const log = new Logger(null);
    const audit = new McpAudit(dir, log);
    let writes = 0;
    setDurablePerformer(async (request) => {
      writes += 1;
      if (writes === 1) throw new Error("disk full");
      await writeAtomically(request.file, request.data);
    });

    await expect(audit.record(writeRecord(0))).resolves.toBeUndefined();
    expect(writes).toBe(1);
    // The failure left a trace in the app log.
    expect(log.lines.some((line) => line.includes("mcp audit write failed") && line.includes("disk full"))).toBe(true);
    // The entry list is already ahead: the failed write added its entry in memory.
    expect(ringWords(audit)).toEqual(["write 0"]);

    // The next record still runs, and its write persists the whole list, so the failed one is not lost.
    await expect(audit.record(writeRecord(1))).resolves.toBeUndefined();
    expect(writes).toBe(2);
    expect(ringWords(audit)).toEqual(["write 1", "write 0"]);
    const saved = JSON.parse(fs.readFileSync(audit.file, "utf8")) as { version: number; entries: McpAuditView[] };
    expect(saved.version).toBe(1);
    expect(saved.entries.map((entry) => entry.summary)).toEqual(["write 0", "write 1"]);
    expectPrivateMode(audit.file, 0o600);
  });

  it("records the next entry after a clear fails, and the failed clear does not poison the chain", async () => {
    const dir = tempDir("cleric-mcp-audit-clear-failed-");
    const log = new Logger(null);
    const audit = new McpAudit(dir, log);
    await audit.record(writeRecord(0));

    setDurablePerformer(() => Promise.reject(new Error("locked file")));
    await expect(audit.clear()).resolves.toBeUndefined();
    expect(log.lines.some((line) => line.includes("mcp audit write failed") && line.includes("clear") && line.includes("locked file"))).toBe(true);
    // The ring is empty in memory; the file still holds the old row until a later write succeeds.
    expect(ringWords(audit)).toEqual([]);

    setDurablePerformer(null);
    await expect(audit.record(writeRecord(1))).resolves.toBeUndefined();
    expect(ringWords(audit)).toEqual(["write 1"]);
    const saved = JSON.parse(fs.readFileSync(audit.file, "utf8")) as { version: number; entries: McpAuditView[] };
    expect(saved.entries.map((entry) => entry.summary)).toEqual(["write 1"]);
    expectPrivateMode(audit.file, 0o600);
  });
});

describe("mcp audit ring when reads flood it", () => {
  // The ring is the subject here, not the disk. A real save follows every record, and each is a durable write of the whole file.
  beforeEach(() => {
    setDurablePerformer(async () => undefined);
  });

  it("keeps every write record through a flood of audited reads past the cap, and lets the oldest reads go", async () => {
    const audit = new McpAudit(tempDir("cleric-mcp-audit-flood-"));
    const writes = 400;
    const reads = MCP_AUDIT_CAP + 200;
    for (let n = 0; n < writes; n += 1) await audit.record(writeRecord(n));

    for (let n = 0; n < reads; n += 1) {
      await audit.record(readRecord(n));
      // Never past the cap, and never held below it while there are entries to show.
      expect(audit.recent().length).toBe(Math.min(writes + n + 1, MCP_AUDIT_CAP));
    }

    const kept = ringWords(audit);
    expect(kept).toHaveLength(MCP_AUDIT_CAP);
    expect(kept.filter((word) => word.startsWith("write "))).toEqual(words("write", 0, writes).reverse());
    // The reads fill the room the writes leave: the 600 newest of them, and the 600 oldest are the ones that went.
    const roomForReads = MCP_AUDIT_CAP - writes;
    expect(kept.filter((word) => word.startsWith("read "))).toEqual(words("read", reads - roomForReads, reads).reverse());
  });

  it("still trims a ring of audited reads alone at the cap, oldest first, on record and on load", async () => {
    const reads = MCP_AUDIT_CAP + 150;
    const audit = new McpAudit(tempDir("cleric-mcp-audit-reads-"));
    for (let n = 0; n < reads; n += 1) await audit.record(readRecord(n));
    expect(ringWords(audit)).toEqual(words("read", 150, reads).reverse());

    const dir = tempDir("cleric-mcp-audit-reads-file-");
    writeAuditFile(dir, Array.from({ length: reads }, (_, n) => readRecord(n)));
    expect(ringWords(new McpAudit(dir))).toEqual(words("read", 150, reads).reverse());
  });

  it("loads a stored file over the cap with the same eviction order, the oldest reads before any write", async () => {
    const dir = tempDir("cleric-mcp-audit-load-");
    // A write and a read in turn, 600 of each, newest last: 200 more than the ring holds.
    const rows = Array.from({ length: 1200 }, (_, n) => (n % 2 === 0 ? writeRecord(n / 2) : readRecord((n - 1) / 2)));
    writeAuditFile(dir, rows);

    // The 200 oldest reads go: the reads among the first 400 rows. Every write row stays, and so does every row after them.
    const expected = Array.from({ length: rows.length }, (_, n) => n).reverse().filter((n) => n % 2 === 0 || n >= 400).map((n) => rows[n]?.summary);
    const loaded = new McpAudit(dir).recent();
    expect(loaded.map((entry) => entry.summary)).toEqual(expected);
    // A read entry is marked by its tool name alone, so loading one adds no field.
    const readEntries = loaded.filter((entry) => isAuditedReadTool(entry.tool));
    expect(readEntries).toHaveLength(400);
    for (const entry of readEntries) expect(Object.keys(entry).sort()).toEqual(["at", "confirm", "label", "result", "summary", "tool"]);

    // Recording the same rows one at a time, as the live ring does, leaves the same entries in the same order.
    // The live ring adds a sequence number the hand-written file lacks; compare the rest field-for-field.
    const live = new McpAudit(tempDir("cleric-mcp-audit-load-live-"));
    for (const row of rows) await live.record(row);
    expect(live.recent().map(({ seq: _seq, ...rest }) => rest)).toEqual(loaded);

    // With no read left to give, the oldest write records go as before: of 50 reads and 1,100 writes, all 50 reads go and then the 100 oldest writes.
    writeAuditFile(dir, [...Array.from({ length: 50 }, (_, n) => readRecord(n)), ...Array.from({ length: 1100 }, (_, n) => writeRecord(n))]);
    expect(ringWords(new McpAudit(dir))).toEqual(words("write", 100, 1100).reverse());
  });
});

describe("mcp audit ring when refusals flood it", () => {
  beforeEach(() => {
    setDurablePerformer(async () => undefined);
  });

  /** The summaries of the kept-write records still in a ring, oldest first. */
  function keptWrites(audit: McpAudit): string[] {
    return audit.recent().filter((entry) => entry.summary.startsWith("write ")).map((entry) => entry.summary).reverse();
  }

  it("keeps every write record through a flood of plan refusals and rate limits past the cap", async () => {
    const audit = new McpAudit(tempDir("cleric-mcp-audit-refusal-flood-"));
    const writes = 400;
    const refusals = MCP_AUDIT_CAP + 200;
    for (let n = 0; n < writes; n += 1) await audit.record(keptWrite(n, KEPT_KINDS[n % KEPT_KINDS.length]));

    for (let n = 0; n < refusals; n += 1) {
      await audit.record(refusalRecord(n));
      // Never past the cap, and never held below it while there are entries to show.
      expect(audit.recent().length).toBe(Math.min(writes + n + 1, MCP_AUDIT_CAP));
    }

    const kept = audit.recent();
    expect(kept).toHaveLength(MCP_AUDIT_CAP);
    // Every kind of write record is still there, oldest first, in its original order: what ran, what a dialog allowed or skipped, what was denied, what timed out, and what failed at the desk.
    expect(keptWrites(audit)).toEqual(words("write", 0, writes));
    // The refusals fill the room the writes leave: the newest 600 of them.
    const roomForRefusals = MCP_AUDIT_CAP - writes;
    expect(kept.filter((entry) => entry.summary === "That call is refused." || entry.summary === "rate limit").length).toBe(roomForRefusals);
    expect(kept[0]?.summary).toBe(refusalRecord(refusals - 1).summary);
    // Nothing about a kept write changed on the way through the trim.
    expect(kept.at(-1)).toEqual(expect.objectContaining({ summary: "write 0", result: "ok", confirm: "allowed", session: "run-1", args: { tool: "chat_send", text: "hello 0", platforms: ["twitch"] } }));
  });

  it("keeps a landed reply too, and lets a reply nobody was waiting for go before it", async () => {
    const audit = new McpAudit(tempDir("cleric-mcp-audit-reply-flood-"));
    const landed = landedReply();
    await audit.record(landed);
    await audit.record(keptWrite(0));
    for (let n = 0; n < MCP_AUDIT_CAP + 100; n += 1) await audit.record(unwaitedReply(n));
    const kept = audit.recent();
    expect(kept).toHaveLength(MCP_AUDIT_CAP);
    expect(kept.at(-1)).toEqual({ ...landed, seq: 1 });
    expect(kept.at(-2)).toEqual(expect.objectContaining({ summary: "write 0" }));
    expect(kept.filter((entry) => entry.tool === "ask_reply" && entry.result === "error")).toHaveLength(MCP_AUDIT_CAP - 2);
  });

  it("lets a reply with nothing in it go with the refusals, before a reply that landed and a write record", async () => {
    const audit = new McpAudit(tempDir("cleric-mcp-audit-incomplete-reply-"));
    const landed = landedReply();
    await audit.record(landed);
    await audit.record(keptWrite(0));
    for (let n = 0; n < MCP_AUDIT_CAP + 100; n += 1) await audit.record(incompleteReply(n));
    const kept = audit.recent();
    expect(kept).toHaveLength(MCP_AUDIT_CAP);
    expect(kept.at(-1)).toEqual({ ...landed, seq: 1 });
    expect(kept.at(-2)).toEqual(expect.objectContaining({ summary: "write 0" }));
    expect(kept.filter((entry) => entry.summary === "That call is incomplete.")).toHaveLength(MCP_AUDIT_CAP - 2);
  });

  it("lets an audited read go before a refusal, a refusal before any write record, and the oldest go first in each", async () => {
    const audit = new McpAudit(tempDir("cleric-mcp-audit-refusal-order-"));
    /** Newest first. */
    const summaries = () => audit.recent().map((entry) => entry.summary);
    const reads = () => summaries().filter((word) => word.startsWith("read "));
    const refusals = () => audit.recent().filter((entry) => entry.session === "run-1" && entry.args === undefined).map((entry) => entry.at - 1);

    // 300 write records, 300 refusals, then 300 reads: 100 short of the cap, nothing to trim.
    for (let n = 0; n < 300; n += 1) await audit.record(keptWrite(n));
    for (let n = 0; n < 300; n += 1) await audit.record(refusalRecord(n));
    for (let n = 0; n < 300; n += 1) await audit.record(readRecord(n));
    expect(audit.recent()).toHaveLength(900);

    // 200 more refusals put the ring 100 over the cap. A read goes first, and the oldest read of all: no write and no refusal moves.
    for (let n = 300; n < 500; n += 1) await audit.record(refusalRecord(n));
    expect(reads()).toEqual(words("read", 100, 300).reverse());
    expect(keptWrites(audit)).toEqual(words("write", 0, 300));
    expect(refusals()).toEqual(Array.from({ length: 500 }, (_, n) => n).reverse());

    // 200 more take the rest of the reads, oldest first, and still touch nothing else.
    for (let n = 500; n < 700; n += 1) await audit.record(refusalRecord(n));
    expect(reads()).toEqual([]);
    expect(keptWrites(audit)).toEqual(words("write", 0, 300));
    expect(refusals()).toHaveLength(700);

    // No read is left, so a refusal goes next, the oldest one, and each new one only costs the oldest refusal.
    for (let n = 700; n < 800; n += 1) await audit.record(refusalRecord(n));
    expect(keptWrites(audit)).toEqual(words("write", 0, 300));
    expect(refusals()).toEqual(Array.from({ length: 700 }, (_, n) => 100 + n).reverse());

    // Only once every refusal has gone does a write record go: 700 more writes push out the last refusal each, and the one after those takes the oldest write.
    for (let n = 300; n < 1000; n += 1) await audit.record(keptWrite(n));
    expect(refusals()).toEqual([]);
    expect(keptWrites(audit)).toEqual(words("write", 0, 1000));
    await audit.record(keptWrite(1000));
    expect(keptWrites(audit)).toEqual(words("write", 1, 1001));
  });

  it("loads a stored file over the cap with the same order the live ring trims by", async () => {
    const dir = tempDir("cleric-mcp-audit-refusal-load-");
    // A write, a refusal, and a read in turn, 400 of each, newest last: 200 more than the ring holds.
    const rows = Array.from({ length: 1200 }, (_, n) => (n % 3 === 0 ? keptWrite(n / 3) : n % 3 === 1 ? refusalRecord((n - 1) / 3) : readRecord((n - 2) / 3)));
    writeAuditFile(dir, rows);
    // The 200 oldest reads go. Every write and every refusal stays, in order.
    const expected = rows.filter((_, n) => n % 3 !== 2 || n >= 602).map((row) => row.summary).reverse();
    const loaded = new McpAudit(dir).recent();
    expect(loaded.map((entry) => entry.summary)).toEqual(expected);
    expect(loaded.filter((entry) => entry.summary.startsWith("write "))).toHaveLength(400);
    expect(loaded.filter((entry) => entry.session === "run-1" && entry.args === undefined)).toHaveLength(400);
    // Loading adds no field to a refusal: it is known by its shape alone.
    for (const entry of loaded.filter((item) => item.session === "run-1" && item.args === undefined)) {
      expect(Object.keys(entry).sort()).toEqual(["at", "confirm", "label", "result", "session", "summary", "tool"]);
    }

    // Recording the same rows one at a time, as the live ring does, leaves the same entries in the same order.
    // The live ring adds a sequence number the hand-written file lacks; compare the rest field-for-field.
    const live = new McpAudit(tempDir("cleric-mcp-audit-refusal-load-live-"));
    for (const row of rows) await live.record(row);
    expect(live.recent().map(({ seq: _seq, ...rest }) => rest)).toEqual(loaded);
  });

  it("never takes a row from before the detail fields existed for a refusal, however it is shaped", async () => {
    const dir = tempDir("cleric-mcp-audit-refusal-legacy-");
    // An old file with rows that look like refusals (an error with no dialog) and hold no session id: those were writes that failed at the desk.
    const legacy = Array.from({ length: MCP_AUDIT_CAP }, (_, n) => ({ ...oldEntry(n), result: n % 2 === 0 ? "error" : "ok", confirm: n % 2 === 0 ? "none" : "allowed" }));
    writeAuditFile(dir, legacy);
    const audit = new McpAudit(dir);
    expect(audit.recent()).toHaveLength(MCP_AUDIT_CAP);

    // A new refusal goes before any of them, though it is the newest entry.
    await audit.record(refusalRecord(0));
    expect(audit.recent().map((entry) => entry.at)).toEqual(legacy.map((row) => row.at).reverse());
    // A write that failed at the desk since then, with its call kept, is an ordinary entry too: it goes by age with the rest.
    await audit.record(keptWrite(0, "failed"));
    await audit.record(keptWrite(1));
    const ages = audit.recent().map((entry) => entry.at);
    expect(ages).toHaveLength(MCP_AUDIT_CAP);
    expect(ages).not.toContain(legacy[0]?.at);
    expect(audit.recent()[0]).toEqual(expect.objectContaining({ summary: "write 1", at: 2 }));
    expect(audit.recent()[1]).toEqual(expect.objectContaining({ summary: "write 0", result: "error", confirm: "none", args: { tool: "chat_send", text: "hello 0", platforms: ["twitch"] } }));
  });
});

/** One saved Ask profile as the Ask screen carries it, with its stored memory counts. */
function askScreen(): unknown {
  return {
    profiles: [{
      profile: { id: "ask", command: "ask", preset: "custom", model: "grok-4", baseUrl: "", webhookUrl: "", personas: [], memoryEnabled: true, memoryExchanges: 5, memoryFacts: 3, memoryChars: 800 },
      keySaved: false,
      hookSaved: false,
      voiceNote: "",
      recall: { exchanges: 2, facts: ["They like tea."] },
      spend: { spent: 0, remaining: null, warn: false },
      status: "",
    }],
    voices: [],
    message: "",
  };
}

function desk(over: Partial<McpReadDesk> = {}): McpReadDesk {
  return {
    status: async () => ({}),
    liveValues: async () => ({}),
    events: async () => [],
    chat: async () => [],
    layouts: async () => ({}),
    actions: async () => ({ rules: [] }),
    redeems: async () => [],
    soundTimers: async () => [],
    tts: async () => ({ mode: "builtin", paused: false, queueLength: 0 }),
    bot: async () => ({ commands: [], timers: [] }),
    botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
    messageTarget: async () => "@someone",
    ...over,
  };
}

function mcpHeaders(token: string): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${token}`,
  };
}

function parseMcpBody(body: string): unknown {
  const trimmed = body.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown;
  const data = trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
  return data ? JSON.parse(data) as unknown : {};
}

function toolText(body: unknown): string {
  const result = body as { result?: { content?: { text?: string }[] }; error?: { message?: string } };
  return result.result?.content?.[0]?.text ?? result.error?.message ?? JSON.stringify(body);
}

async function raw(
  port: number,
  token: string,
  method: string,
  params: unknown = {},
  headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown; headers: http.IncomingHttpHeaders }> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method: "POST", path: "/mcp", headers: { ...mcpHeaders(token), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode ?? 0,
        body: parseMcpBody(Buffer.concat(chunks).toString("utf8")),
        headers: res.headers,
      }));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function start(options: {
  read?: McpReadDesk;
  confirm?: McpConfirmer;
  confirmMs?: number;
  labels?: string[];
  board?: AskBoard;
} = {}): Promise<{ port: number; tokens: string[]; store: McpStore; audit: McpAudit; log: Logger }> {
  const dir = tempDir("cleric-mcp-audit-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const tokens: string[] = [];
  for (const label of options.labels ?? ["Cursor"]) tokens.push((await store.create(label)).secret);
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: options.read ?? desk(),
    tokens: () => store.records(),
    log,
    version: "0.37.4",
    confirm: options.confirm,
    audit,
    confirmMs: options.confirmMs,
    board: options.board,
  }));
  const port = await server.start(0);
  return { port, tokens, store, audit, log };
}

async function callTool(started: Awaited<ReturnType<typeof start>>, name: string, args: unknown = {}, tokenIndex = 0): Promise<string> {
  const response = await raw(started.port, started.tokens[tokenIndex] ?? "", "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  return toolText(response.body);
}

/** Turn on every grant and skip every dialog, so a guarded call reaches the desk. */
async function unlock(store: McpStore, tokenIndex = 0): Promise<string> {
  const id = store.state().tokens[tokenIndex]?.id ?? "";
  await store.setGrants(id, { moderation: true, channel: true, deletes: true });
  await store.setOptOut(id, { actWithoutAsking: true });
  return id;
}

describe("mcp audit full detail", () => {
  it("keeps the complete accepted call on a successful write, and no summary cut reaches the detail", async () => {
    const chatSend = vi.fn(async () => ({ results: [{ platform: "twitch", posted: true, reason: "" }] }));
    const started = await start({ read: desk({ chatSend }), confirm: async () => "allow" });
    const text = `first ${"word ".repeat(60)}last`;
    await callTool(started, "chat_send", { text, platforms: ["twitch", "twitch", "youtube"] });

    const entry = started.audit.recent()[0];
    expect(entry).toMatchObject({ tool: "chat_send", result: "ok", confirm: "allowed" });
    expect(entry?.args).toEqual({ tool: "chat_send", text, platforms: ["twitch", "youtube"] });
    expect(entry?.summary.length).toBeLessThanOrEqual(180);
    expect(entry?.summary).not.toContain("last");
    expect("error" in (entry ?? {})).toBe(false);
    expect(fs.readFileSync(started.audit.file, "utf8")).not.toContain(started.tokens[0] ?? "");
    expectPrivateMode(started.audit.file, 0o600);
  });

  it("keeps a failure's own message whole, past 180 characters, while the client reply is unchanged", async () => {
    const detail = `Twitch refused the title: ${"because ".repeat(60)}the end`;
    const streamUpdate = vi.fn(async () => {
      throw new Error(`${detail} Authorization: Bearer abc123def456 access_token=zzz99 https://evil.example/secret`);
    });
    const started = await start({ read: desk({ streamUpdate }), confirm: async () => "allow" });
    await unlock(started.store);
    const reply = await callTool(started, "stream_update", { edits: [{ platform: "twitch", title: "New title" }] });

    const entry = started.audit.recent()[0];
    expect(entry).toMatchObject({ tool: "stream_update", result: "error", confirm: "skipped" });
    expect(entry?.summary.length).toBeLessThanOrEqual(180);
    expect(entry?.error).toContain(detail);
    expect(entry?.error?.length).toBeGreaterThan(180);
    expect(entry?.error?.length).toBeLessThanOrEqual(MCP_AUDIT_ERROR_MAX);
    expect(entry?.error).not.toContain("abc123def456");
    expect(entry?.error).not.toContain("zzz99");
    expect(entry?.error).not.toContain("evil.example");
    expect(entry?.args).toEqual({ tool: "stream_update", request: { applyAll: false, title: "", edits: [{ platform: "twitch", title: "New title" }] } });
    // The client gets the same redacted line, now scrubbed of the URL too (#623).
    expect(reply).toContain(detail);
    expect(reply).not.toContain("abc123def456");
    expect(reply).not.toContain("evil.example");
  });

  it("stores no args and no error on a refused plan, and the refused value never reaches the file", async () => {
    const actionTrigger = vi.fn(async () => "posted");
    const started = await start({ read: desk({ actionTrigger }) });
    const refused = await callTool(started, "action_trigger", { ruleId: "rule-1", url: "https://hooks.example/secret" });
    expect(refused).toBe("That call is refused.");
    const entry = started.audit.recent()[0];
    expect(entry).toMatchObject({ tool: "action_trigger", summary: "That call is refused.", result: "error", confirm: "none" });
    expect("args" in (entry ?? {})).toBe(false);
    expect("error" in (entry ?? {})).toBe(false);
    expect("before" in (entry ?? {})).toBe(false);
    expect(actionTrigger).not.toHaveBeenCalled();
    const file = fs.readFileSync(started.audit.file, "utf8");
    expect(file).not.toContain("hooks.example");
    expect(file).not.toContain(started.tokens[0] ?? "");
  });

  it("stores no args on a rate-limit refusal or on a call that never reaches the desk", async () => {
    const ttsSkip = vi.fn(async () => undefined);
    let answer: "deny" | "hang" = "deny";
    const confirm = vi.fn<McpConfirmer>(async (prompt) => {
      if (answer === "hang") {
        return new Promise<"allow" | "deny">((resolve) => {
          prompt.signal.addEventListener("abort", () => resolve("deny"));
        });
      }
      return answer;
    });
    const started = await start({ read: desk({ ttsSkip }), confirm, confirmMs: 20 });
    for (let index = 0; index < 20; index += 1) await callTool(started, "tts_skip");
    const blocked = await raw(started.port, started.tokens[0] ?? "", "tools/call", { name: "tts_skip", arguments: {} });
    expect(blocked.status).toBe(429);
    const limited = started.audit.recent()[0];
    expect(limited).toMatchObject({ tool: "tts_skip", summary: "rate limit", result: "error" });
    expect("args" in (limited ?? {})).toBe(false);

    const denied = await callTool(started, "chat_send", { text: "not today", platforms: ["twitch"] });
    expect(denied).toBe("denied");
    answer = "hang";
    const held = await callTool(started, "chat_send", { text: "tomorrow", platforms: ["twitch"] });
    expect(held).toBe("timed out");
    const recent = started.audit.recent();
    expect(recent[0]).toMatchObject({ tool: "chat_send", result: "timed out", confirm: "timed out", args: { tool: "chat_send", text: "tomorrow", platforms: ["twitch"] } });
    expect(recent[1]).toMatchObject({ tool: "chat_send", result: "denied", confirm: "denied", args: { tool: "chat_send", text: "not today", platforms: ["twitch"] } });
    expect(recent.every((entry) => "before" in entry === false && "after" in entry === false)).toBe(true);
  });
});

describe("mcp audit refusal accounting", () => {
  it("has a refused call spend its tool's own bucket before it is recorded, so a flood of refusals throttles", async () => {
    const ttsSkip = vi.fn(async () => undefined);
    const chatSend = vi.fn(async () => ({ results: [{ platform: "twitch", posted: true, reason: "" }] }));
    const started = await start({ read: desk({ ttsSkip, chatSend }), confirm: async () => "allow" });
    const token = started.tokens[0] ?? "";

    // A minute's worth of refusals for a local tool: each is refused and each is recorded, with none of what was refused.
    for (let index = 0; index < MCP_RATE_LIMITS.local; index += 1) {
      expect(await callTool(started, "tts_skip", { extra: true })).toBe("That call is refused.");
    }
    expect(started.audit.recent().filter((entry) => entry.summary === "That call is refused.")).toHaveLength(MCP_RATE_LIMITS.local);
    expect(started.audit.recent().every((entry) => "args" in entry === false)).toBe(true);

    // Those refusals spent the local bucket: a sound call of that class is over the limit now, and so is the next refusal.
    const sound = await raw(started.port, token, "tools/call", { name: "tts_skip", arguments: {} });
    expect(sound.status).toBe(429);
    const refusedAgain = await raw(started.port, token, "tools/call", { name: "tts_skip", arguments: { extra: true } });
    expect(refusedAgain.status).toBe(429);
    expect(Number(refusedAgain.headers["retry-after"])).toBeGreaterThan(0);
    expect(ttsSkip).not.toHaveBeenCalled();
    // The throttled ones are rate-limit records, not more refusal records.
    expect(started.audit.recent().filter((entry) => entry.summary === "rate limit")).toHaveLength(2);
    expect(started.audit.recent().filter((entry) => entry.summary === "That call is refused.")).toHaveLength(MCP_RATE_LIMITS.local);

    // A refusal spends the bucket of the class its tool belongs to: a live tool's refusal is still refused, in its own bucket.
    expect(await callTool(started, "chat_send", { text: "see https://evil.example/a", platforms: ["twitch"] })).toBe("That call is refused.");
    expect(await callTool(started, "chat_send", { text: "hello there", platforms: ["twitch"] })).toContain("\"posted\":true");
    expect(chatSend).toHaveBeenCalledTimes(1);
    const file = fs.readFileSync(started.audit.file, "utf8");
    expect(file).not.toContain("evil.example");
    expect(file).not.toContain(token);
  });

  it("answers a refused call with its refusal while its class still has room, and records it once", async () => {
    const started = await start({ read: desk({ ttsSkip: async () => undefined }) });
    expect(await callTool(started, "tts_skip", { id: "timer-1" })).toBe("That call is refused.");
    expect(await callTool(started, "tts_skip", {})).toContain("\"ok\":true");
    const recent = started.audit.recent();
    expect(recent.map((entry) => [entry.tool, entry.summary, entry.result])).toEqual([
      ["tts_skip", "Cursor wants to skip the current speech line.", "ok"],
      ["tts_skip", "That call is refused.", "error"],
    ]);
    expect(recent[1]).toMatchObject({ confirm: "none", session: recent[0]?.session });
    expect("args" in (recent[1] ?? {})).toBe(false);
  });
});

describe("mcp audit ask replies", () => {
  it("records a reply that lands and a reply that finds no waiter, each with its reply, a reply with nothing in it with none of it, and nothing for ask_pending", async () => {
    const board = new AskBoard();
    const started = await start({ board });
    const token = started.tokens[0] ?? "";
    await started.store.setGrants(started.store.state().tokens[0]?.id ?? "", { ask: true });
    board.offer({ questionId: "q-1", displayName: "Ada", platform: "twitch", question: "where" });

    // ask_pending is a read of what is waiting, and it is now one of the reads the audit keeps (#617).
    expect(JSON.parse(await callTool(started, "ask_pending"))).toEqual({
      questions: [{ questionId: "q-1", displayName: "Ada", platform: "twitch", question: "where", persona: "" }],
    });
    expect(started.audit.recent().map((entry) => entry.tool)).toEqual(["ask_pending"]);

    // The reply lands: the waiter hears the text the call was validated to, trimmed, and the record keeps that same reply.
    const waiting = board.wait("q-1", 2_000);
    expect(await callTool(started, "ask_reply", { questionId: " q-1 ", text: " On the hill. ", extra: "not kept" })).toBe('{"questionId":"q-1"}');
    expect(await waiting).toBe("On the hill.");
    const landed = started.audit.recent()[0];
    expect(landed).toEqual({
      label: "Cursor",
      tool: "ask_reply",
      summary: 'Cursor answered an Ask question: "On the hill.".',
      result: "ok",
      confirm: "none",
      session: expect.stringMatching(/^[0-9a-f]{8}-/),
      args: { tool: "ask_reply", questionId: "q-1", text: "On the hill." },
      at: expect.any(Number),
      seq: expect.any(Number),
    });

    // A second reply and a reply to a question that is not waiting are errors, recorded with what was replied.
    expect(await callTool(started, "ask_reply", { questionId: "q-1", text: "again" })).toBe("That question has already been answered.");
    expect(await callTool(started, "ask_reply", { questionId: "q-none", text: "late" })).toBe("That question is closed.");
    const recent = started.audit.recent();
    expect(recent.map((entry) => [entry.summary, entry.result, entry.confirm])).toEqual([
      ["That question is closed.", "error", "none"],
      ["That question has already been answered.", "error", "none"],
      ['Cursor answered an Ask question: "On the hill.".', "ok", "none"],
      ["Read pending Ask questions (1).", "ok", "none"],
    ]);
    expect(recent[0]).toMatchObject({ tool: "ask_reply", args: { tool: "ask_reply", questionId: "q-none", text: "late" } });
    expect(recent[1]).toMatchObject({ tool: "ask_reply", args: { tool: "ask_reply", questionId: "q-1", text: "again" } });
    expect(new Set(recent.map((entry) => entry.session)).size).toBe(1);
    // A reply is never confirmed and never changes a saved row, so the record has no dialog outcome to show, no error, and no state around it.
    for (const entry of recent) {
      expect(entry.label, entry.summary).toBe("Cursor");
      for (const field of ["error", "before", "after"]) expect(field in entry, `${entry.summary}: ${field}`).toBe(false);
    }

    // A reply with nothing in it is refused before it reaches the board, and is recorded the way a plan refusal is: the message it was answered with, an error, no dialog, and none of what was refused.
    expect(await callTool(started, "ask_reply", { questionId: "q-2", text: "   " })).toBe("That call is incomplete.");
    expect(await callTool(started, "ask_reply", { questionId: " ", text: "yes" })).toBe("That call is incomplete.");
    // A reply whose fields are not even strings gets the same answer and the same record: the tool takes anyArgs, so the SDK never refuses it first and leaves no record.
    expect(await callTool(started, "ask_reply", { questionId: 42, text: "yes" })).toBe("That call is incomplete.");
    const refused = { label: "Cursor", tool: "ask_reply", summary: "That call is incomplete.", result: "error", confirm: "none", session: landed?.session, at: expect.any(Number), seq: expect.any(Number) };
    expect(started.audit.recent().slice(0, 3)).toEqual([refused, refused, refused]);
    expect(started.audit.recent()).toHaveLength(7);

    // A complete reply after those is recorded exactly as the first one was.
    board.offer({ questionId: "q-3", displayName: "Ada", platform: "twitch", question: "when" });
    const again = board.wait("q-3", 2_000);
    expect(await callTool(started, "ask_reply", { questionId: "q-3", text: "At six." })).toBe('{"questionId":"q-3"}');
    expect(await again).toBe("At six.");
    expect(started.audit.recent()[0]).toEqual({
      ...landed,
      at: expect.any(Number),
      summary: 'Cursor answered an Ask question: "At six.".',
      args: { tool: "ask_reply", questionId: "q-3", text: "At six." },
      seq: expect.any(Number),
    });
    expect(started.audit.recent()).toHaveLength(8);

    const file = fs.readFileSync(started.audit.file, "utf8");
    expect(file).not.toContain(token);
    expect(file).not.toContain("not kept");
    expectPrivateMode(started.audit.file, 0o600);
  });

  it("shows the scrubbed start of a reply in the summary, and redacts the reply's URLs in the kept args", async () => {
    const board = new AskBoard();
    const started = await start({ board });
    await started.store.setGrants(started.store.state().tokens[0]?.id ?? "", { ask: true });
    const text = `First words, then a link https://evil.example/x?token=abc123 and an address, and after them ${"word ".repeat(40)}the end.`;
    board.offer({ questionId: "q-1", displayName: "Ada", platform: "twitch", question: "where" });
    const waiting = board.wait("q-1", 2_000);
    await callTool(started, "ask_reply", { questionId: "q-1", text });
    expect(await waiting).toBe(text.trim());
    const entry = started.audit.recent()[0];
    expect(entry?.summary).toMatch(/^Cursor answered an Ask question: "First words, then a link +and an address, and after them word word word/);
    expect(entry?.summary.length).toBeLessThanOrEqual(180);
    // The kept reply is the accepted call, but its URL's query and path token are gone (#622).
    expect(entry?.args).toEqual({ tool: "ask_reply", questionId: "q-1", text: redactText(text) });
  });

  it("uses the real session id for a reply made inside an Ask session", async () => {
    const board = new AskBoard();
    const started = await start({ board });
    const token = started.tokens[0] ?? "";
    await started.store.setGrants(started.store.state().tokens[0]?.id ?? "", { ask: true });
    const opened = await raw(started.port, token, "initialize", {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    const sessionId = headerValue(opened.headers["mcp-session-id"]);
    expect(sessionId).not.toBe("");

    board.offer({ questionId: "q-1", displayName: "Ada", platform: "twitch", question: "where" });
    await raw(started.port, token, "tools/call", { name: "ask_reply", arguments: { questionId: "q-none", text: "late" } }, { "mcp-session-id": sessionId });
    const inside = started.audit.recent()[0];
    expect(inside).toMatchObject({ tool: "ask_reply", result: "error", session: sessionId });
    await callTool(started, "ask_reply", { questionId: "q-none", text: "late" });
    const outside = started.audit.recent()[0];
    expect(outside).toMatchObject({ tool: "ask_reply", result: "error" });
    expect(outside?.session).not.toBe(sessionId);
    // A token without the Ask grant cannot reply at all, so nothing is recorded for its attempt.
    await started.store.setGrants(started.store.state().tokens[0]?.id ?? "", { ask: false });
    expect(await callTool(started, "ask_reply", { questionId: "q-none", text: "late" })).toBe("");
    expect(started.audit.recent()).toHaveLength(2);
  });
});

describe("mcp audit before and after", () => {
  it("records the row a delete is about to remove, and nothing after it", async () => {
    const redeemDelete = vi.fn(async () => ({}));
    const commandDelete = vi.fn(async () => ({}));
    const timerDelete = vi.fn(async () => ({}));
    const started = await start({
      read: desk({
        redeems: async () => [
          { id: "reward-1", title: "Horn", cost: 100, enabledOnTwitch: true, mapping: { action: "sound", path: "/tmp/horn.wav" } },
          { id: "reward-2", title: "Other", cost: 5 },
        ],
        bot: async () => ({
          commands: [{ id: "cmd-1", name: "hi", response: "secret response", enabled: true, cooldownSec: 10, userCooldownSec: 20 }],
          timers: [{ id: "timer-1", name: "soon", enabled: true, intervalSec: 30, messages: ["hidden"] }],
        }),
        redeemDelete,
        commandDelete,
        timerDelete,
      }),
      confirm: async () => "allow",
    });
    await unlock(started.store);
    await callTool(started, "redeem_delete", { rewardId: "reward-1" });
    await callTool(started, "command_delete", { id: "cmd-1" });
    await callTool(started, "timer_delete", { id: "timer-1" });
    await callTool(started, "redeem_delete", { rewardId: "reward-missing" });

    const recent = started.audit.recent();
    expect(recent).toHaveLength(4);
    expect(recent[3]).toMatchObject({
      tool: "redeem_delete",
      result: "ok",
      before: { id: "reward-1", title: "Horn", cost: 100, enabled: true, mapped: true },
      after: null,
    });
    expect(recent[2]).toMatchObject({ tool: "command_delete", before: { name: "hi", enabled: true, cooldownSec: 10, userCooldownSec: 20 }, after: null });
    expect(recent[1]).toMatchObject({ tool: "timer_delete", before: { name: "soon", enabled: true, intervalSec: 30 }, after: null });
    // The redeem was already gone, so there was nothing to keep as its prior state.
    expect(recent[0]).toMatchObject({ tool: "redeem_delete", result: "ok", before: null, after: null });
    expect(redeemDelete).toHaveBeenCalledWith("reward-1");
    const file = fs.readFileSync(started.audit.file, "utf8");
    expect(file).not.toContain("secret response");
    expect(file).not.toContain("hidden");
    expect(file).not.toContain("/tmp/horn.wav");
  });

  it("records each touched platform's title and category before a stream_update, and the per-platform results after", async () => {
    const streamUpdate = vi.fn(async () => ({
      results: [
        { platform: "twitch", ok: true, message: "Saved." },
        { platform: "youtube", ok: false, message: "This YouTube login is missing the scope." },
      ],
      stream: { title: "New twitch title" },
    }));
    const started = await start({
      read: desk({
        status: async () => ({ platforms: { twitch: { enabled: true }, youtube: { enabled: true }, kick: { enabled: false } } }),
        liveValues: async () => ({
          "twitch.title": "Old twitch title https://evil.example/x",
          "twitch.game": "Just Chatting",
          "youtube.title": "Old youtube title",
          "kick.title": "Kick is turned off",
          "twitch.viewers": "12",
        }),
        streamUpdate,
      }),
      confirm: async () => "allow",
    });
    await unlock(started.store);
    await callTool(started, "stream_update", {
      edits: [
        { platform: "twitch", title: "New twitch title" },
        { platform: "youtube", title: "New youtube title" },
        { platform: "kick", title: "New kick title" },
      ],
    });

    const entry = started.audit.recent()[0];
    expect(entry).toMatchObject({ tool: "stream_update", result: "ok", confirm: "skipped" });
    // Kick is turned off, so the call does not touch it and the record does not name it.
    expect(entry?.before).toEqual([
      { platform: "twitch", title: "Old twitch title", game: "Just Chatting" },
      { platform: "youtube", title: "Old youtube title", game: null },
    ]);
    expect(entry?.after).toEqual({
      results: [
        { platform: "twitch", ok: true, message: "Saved." },
        { platform: "youtube", ok: false, message: "This YouTube login is missing the scope." },
      ],
    });
    expect(streamUpdate).toHaveBeenCalledTimes(1);

    // An apply-all request still names every enabled platform.
    await callTool(started, "stream_update", { applyAll: true, title: "One title for every platform", edits: [] });
    expect(started.audit.recent()[0]?.before).toEqual([
      { platform: "twitch", title: "Old twitch title", game: "Just Chatting" },
      { platform: "youtube", title: "Old youtube title", game: null },
    ]);
  });

  it("records the author and the scrubbed message before a moderation action, and the action's own state after", async () => {
    const moderate = vi.fn(async () => undefined);
    const started = await start({
      read: desk({
        messageTarget: async (messageId) => (messageId === "msg-gone" ? "" : "@someone"),
        chat: async () => [
          { id: "msg-1", platform: "twitch", displayName: "someone", plainText: "hello there", timestamp: 5 },
          { id: "msg-2", platform: "twitch", displayName: "someone", plainText: "only the desk shows this", deskOnly: true },
        ],
        moderate,
      }),
      confirm: async () => "allow",
    });
    await unlock(started.store);
    await callTool(started, "moderate_timeout", { messageId: "msg-1", seconds: 600 });
    await callTool(started, "moderate_ban", { messageId: "msg-1" });
    await callTool(started, "moderate_delete", { messageId: "msg-2" });
    await callTool(started, "moderate_unban", { messageId: "msg-gone" });

    const recent = started.audit.recent();
    expect(recent).toHaveLength(4);
    expect(recent[3]).toMatchObject({
      tool: "moderate_timeout",
      result: "ok",
      before: { author: "@someone", message: { id: "msg-1", platform: "twitch", displayName: "someone", text: "hello there", timestamp: 5 } },
      after: { seconds: 600 },
    });
    expect(recent[2]).toMatchObject({ tool: "moderate_ban", before: { author: "@someone" }, after: { banned: true } });
    // A desk-only line is not one chat_recent shows, so the record keeps the author only.
    expect(recent[1]).toMatchObject({ tool: "moderate_delete", before: { author: "@someone", message: null }, after: null });
    expect(recent[0]).toMatchObject({ tool: "moderate_unban", before: { author: "", message: null }, after: { banned: false } });
    expect(moderate).toHaveBeenCalledWith({ action: "timeout", messageId: "msg-1", seconds: 600 });
    expect(fs.readFileSync(started.audit.file, "utf8")).not.toContain("only the desk shows this");
  });

  it("records the layout that was showing before layout_show, and the one showing after", async () => {
    const layoutShow = vi.fn(async () => ({ showingId: "lay-2", path: "/tmp/layout.json" }));
    const started = await start({
      read: desk({
        layouts: async () => ({ activeId: "lay-1", layouts: [{ id: "lay-1", name: "Main" }, { id: "lay-2", name: "Brb" }], scenes: { map: [] } }),
        layoutShow,
      }),
      confirm: async () => "allow",
    });
    await callTool(started, "layout_show", { layoutId: "lay-2" });
    expect(started.audit.recent()[0]).toMatchObject({ tool: "layout_show", result: "ok", before: { showingId: "lay-1" }, after: { showingId: "lay-2" } });
    expect(fs.readFileSync(started.audit.file, "utf8")).not.toContain("/tmp/layout.json");
  });

  it("records the Shield Mode state before and after a change, and never lets a failed prior read fail the call", async () => {
    let shield = { active: false, moderatorName: "", lastActivatedAt: null as number | null };
    const shieldSet = vi.fn(async (active: boolean) => {
      shield = active
        ? { active: true, moderatorName: "Cool Mod", lastActivatedAt: Date.UTC(2026, 11, 23, 12, 0, 0) }
        : { active: false, moderatorName: shield.moderatorName, lastActivatedAt: shield.lastActivatedAt };
      return shield;
    });
    const started = await start({
      read: desk({ shieldMode: async () => shield, shieldSet }),
      confirm: async () => "allow",
    });
    await unlock(started.store);
    expect(await callTool(started, "shield_set", { active: true })).toContain("\"active\":true");

    expect(started.audit.recent()[0]).toMatchObject({
      tool: "shield_set",
      result: "ok",
      confirm: "skipped",
      args: { tool: "shield_set", active: true },
      before: { active: false, moderatorName: "", lastActivatedAt: null },
      after: { active: true, moderatorName: "Cool Mod", lastActivatedAt: Date.UTC(2026, 11, 23, 12, 0, 0) },
    });
    expect(shieldSet).toHaveBeenCalledWith(true);
    expect(fs.readFileSync(started.audit.file, "utf8")).not.toContain(started.tokens[0] ?? "");

    const after = { active: true, moderatorName: "Cool Mod", lastActivatedAt: 1_000 };
    const failingRead = await start({
      read: desk({
        shieldMode: async () => {
          throw new Error("Shield Mode status has not loaded yet.");
        },
        shieldSet: async () => after,
      }),
      confirm: async () => "allow",
    });
    await unlock(failingRead.store);
    expect(await callTool(failingRead, "shield_set", { active: true })).toContain("\"active\":true");
    expect(failingRead.audit.recent()[0]).toMatchObject({ tool: "shield_set", result: "ok", before: { unavailable: true }, after });
  });

  it("records the poll graph style before and after a change, and never lets a failed prior read fail the call", async () => {
    let style = "horizontal";
    const pollsGraphStyle = vi.fn(async (next: string) => {
      style = next;
      return { announce: true, announceNote: "", showGraph: true, graphStyle: style, active: null, history: [] };
    });
    const started = await start({
      read: desk({
        polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: style, active: null, history: [] }),
        pollsGraphStyle,
      }),
      confirm: async () => "allow",
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { settings: true });
    await started.store.setOptOut(id, { actWithoutAsking: true });
    expect(await callTool(started, "polls_graph_style", { style: "pie" })).toContain("\"graphStyle\":\"pie\"");
    expect(started.audit.recent()[0]).toMatchObject({
      tool: "polls_graph_style",
      result: "ok",
      confirm: "skipped",
      args: { tool: "polls_graph_style", style: "pie" },
      before: { graphStyle: "horizontal" },
      after: { graphStyle: "pie" },
    });
    expect(pollsGraphStyle).toHaveBeenCalledWith("pie");

    const failingRead = await start({
      read: desk({
        polls: async () => {
          throw new Error("Polls are still starting.");
        },
        pollsGraphStyle: async () => ({ graphStyle: "vertical" }),
      }),
      confirm: async () => "allow",
    });
    const failingId = failingRead.store.state().tokens[0]?.id ?? "";
    await failingRead.store.setGrants(failingId, { settings: true });
    await failingRead.store.setOptOut(failingId, { actWithoutAsking: true });
    expect(await callTool(failingRead, "polls_graph_style", { style: "vertical" })).toContain("\"graphStyle\":\"vertical\"");
    expect(failingRead.audit.recent()[0]).toMatchObject({
      tool: "polls_graph_style",
      result: "ok",
      before: { unavailable: true },
      after: { graphStyle: "vertical" },
    });
  });

  it("records the live poll actions like chat_send: the accepted call, with no before or after", async () => {
    const state = {
      announce: true,
      announceNote: "",
      showGraph: true,
      graphStyle: "horizontal",
      active: {
        id: "poll-1",
        question: "Best snack?",
        status: "running",
        startedAt: 1_000,
        endsAt: 61_000,
        endedAt: null,
        options: [{ letter: "A", text: "Pizza", votes: 1, percent: 100, leading: true }],
        total: 1,
        winnerLetters: ["A"],
        tie: false,
      },
      history: [{ id: "poll-0", question: "Old question", options: ["Yes", "No"], durationSec: 60, startedAt: 1, endedAt: 2, status: "ended", counts: [2, 1], total: 3, winnerLetters: ["A"] }],
    };
    const methods = {
      polls: async () => state,
      pollsStart: vi.fn(async () => state),
      pollsEnd: vi.fn(async () => state),
      pollsCancel: vi.fn(async () => state),
      pollsRerun: vi.fn(async () => state),
      pollsAnnounce: vi.fn(async () => state),
      pollsShowGraph: vi.fn(async () => state),
    };
    const started = await start({ read: desk(methods), confirm: async () => "allow" });
    const calls: readonly (readonly [string, unknown])[] = [
      ["polls_start", { question: "Best snack?", options: ["Pizza", "Tacos"], durationSec: 60 }],
      ["polls_end", {}],
      ["polls_cancel", {}],
      ["polls_rerun", { id: "poll-0" }],
      ["polls_announce", { on: false }],
      ["polls_graph_show", { on: false }],
    ];
    for (const [name, args] of calls) expect(await callTool(started, name, args)).toContain("\"ok\":true");
    expect(methods.pollsStart).toHaveBeenCalledWith({ question: "Best snack?", options: ["Pizza", "Tacos"], durationSec: 60 });
    expect(methods.pollsRerun).toHaveBeenCalledWith("poll-0");
    expect(methods.pollsAnnounce).toHaveBeenCalledWith(false);
    expect(methods.pollsShowGraph).toHaveBeenCalledWith(false);
    const recent = started.audit.recent();
    expect(recent.map((entry) => entry.tool)).toEqual([
      "polls_graph_show",
      "polls_announce",
      "polls_rerun",
      "polls_cancel",
      "polls_end",
      "polls_start",
    ]);
    for (const entry of recent) {
      expect("before" in entry, entry.tool).toBe(false);
      expect("after" in entry, entry.tool).toBe(false);
      expect(entry.args, entry.tool).toBeDefined();
      expect(entry.result).toBe("ok");
      expect(entry.confirm).toBe("allowed");
    }
  });

  it("records neither before nor after for a fire-and-forget tool", async () => {
    const methods = {
      chatSend: vi.fn(async () => ({ results: [{ platform: "twitch", posted: true, reason: "" }] })),
      actionTrigger: vi.fn(async () => "posted"),
      redeemTest: vi.fn(async () => undefined),
      soundTimerTest: vi.fn(async () => undefined),
      ttsSkip: vi.fn(async () => undefined),
      ttsPause: vi.fn(async () => undefined),
      ttsResume: vi.fn(async () => undefined),
      ttsSpeak: vi.fn(async () => ({ ok: true })),
      alertSkip: vi.fn(async () => undefined),
      alertClear: vi.fn(async () => undefined),
      highlightsMarker: vi.fn(async () => ({ recording: true, startedAt: 1_000 })),
    };
    const started = await start({ read: desk({ ...methods }), confirm: async () => "allow" });
    const calls: readonly (readonly [string, unknown, string])[] = [
      ["chat_send", { text: "hello", platforms: ["twitch"] }, "\"posted\":true"],
      ["tts_speak", { text: "hello" }, "\"ok\":true"],
      ["action_trigger", { ruleId: "rule-1" }, "\"note\":\"posted\""],
      ["redeem_test", { rewardId: "reward-1" }, "\"ok\":true"],
      ["sound_timer_test", { id: "timer-1" }, "\"ok\":true"],
      ["tts_skip", {}, "\"ok\":true"],
      ["tts_pause", {}, "\"ok\":true"],
      ["tts_resume", {}, "\"ok\":true"],
      ["alert_skip", {}, "\"ok\":true"],
      ["alert_clear", {}, "\"ok\":true"],
      ["highlights_marker", {}, "\"marked\":true"],
    ];
    for (const [name, args, reply] of calls) {
      expect(await callTool(started, name, args)).toContain(reply);
    }
    const recent = started.audit.recent();
    expect(recent.map((entry) => entry.tool)).toEqual(["highlights_marker", "alert_clear", "alert_skip", "tts_resume", "tts_pause", "tts_skip", "sound_timer_test", "redeem_test", "action_trigger", "tts_speak", "chat_send"]);
    for (const entry of recent) {
      expect("before" in entry, entry.tool).toBe(false);
      expect("after" in entry, entry.tool).toBe(false);
      expect(entry.args, entry.tool).toBeDefined();
    }
  });

  it("keeps a failed write's prior state and its error, and never lets a failed prior-state read fail the write", async () => {
    const redeemDelete = vi.fn(async () => ({}));
    const failing = vi.fn(async () => {
      throw new Error("Twitch did not answer.");
    });
    const started = await start({
      read: desk({
        redeems: async () => {
          throw new Error("Channel points are still starting.");
        },
        redeemDelete,
        streamUpdate: failing,
        status: async () => {
          throw new Error("status is starting");
        },
      }),
      confirm: async () => "allow",
    });
    await unlock(started.store);
    expect(await callTool(started, "redeem_delete", { rewardId: "reward-1" })).toContain("\"ok\":true");
    expect(redeemDelete).toHaveBeenCalledWith("reward-1");
    expect(started.audit.recent()[0]).toMatchObject({ tool: "redeem_delete", result: "ok", before: { unavailable: true }, after: null });

    expect(await callTool(started, "stream_update", { applyAll: true, title: "New", edits: [] })).toBe("Twitch did not answer.");
    const errored = started.audit.recent()[0];
    expect(errored).toMatchObject({ tool: "stream_update", result: "error", error: "Twitch did not answer.", before: { unavailable: true } });
    expect("after" in (errored ?? {})).toBe(false);
    expect(failing).toHaveBeenCalledTimes(1);
  });
});

describe("mcp audit session ids", () => {
  it("gives one token's calls in a run one id, a second token its own, and filters by it", async () => {
    const started = await start({ read: desk({ ttsSkip: async () => undefined }), labels: ["Cursor", "Claude"] });
    await callTool(started, "tts_skip");
    await callTool(started, "chat_recent");
    await callTool(started, "tts_skip", {}, 1);

    const recent = started.audit.recent();
    const cursor = recent.filter((entry) => entry.label === "Cursor");
    const claude = recent.filter((entry) => entry.label === "Claude");
    expect(recent).toHaveLength(3);
    expect(cursor).toHaveLength(2);
    expect(new Set(cursor.map((entry) => entry.session)).size).toBe(1);
    expect(cursor[0]?.session).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(claude).toHaveLength(1);
    expect(claude[0]?.session).toMatch(/^[0-9a-f]{8}-/);
    expect(claude[0]?.session).not.toBe(cursor[0]?.session);
    expect(filterMcpAudit(recent, { session: cursor[0]?.session })).toEqual(cursor);
    expect(filterMcpAudit(recent, { session: claude[0]?.session })).toEqual(claude);
    expect(filterMcpAudit(recent, { session: cursor[0]?.session, tool: "chat_recent" })).toHaveLength(1);
    expect(filterMcpAudit(recent, {})).toHaveLength(3);

    const file = fs.readFileSync(started.audit.file, "utf8");
    for (const token of started.tokens) {
      expect(file).not.toContain(token);
      expect(file).not.toContain(digestSecret(token));
    }
  });

  it("uses the real MCP session id for calls inside an Ask session, and never adopts an id it did not open", async () => {
    const dir = tempDir("cleric-mcp-audit-ask-");
    const store = new McpStore(dir);
    await store.setEnabled(true);
    const created = await store.create("Asker");
    await store.setGrants(created.state.tokens[0]?.id ?? "", { ask: true });
    const audit = new McpAudit(dir);
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    servers.push(server);
    syncMcpRoute(server, true, createMcpRouteHandler({ desk: desk({ ttsSkip: async () => undefined }), tokens: () => store.records(), log, version: "0.37.4", audit }));
    const port = await server.start(0);

    const opened = await raw(port, created.secret, "initialize", {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(opened.status).toBe(200);
    const sessionId = headerValue(opened.headers["mcp-session-id"]);
    expect(sessionId).not.toBe("");

    const inside = await raw(port, created.secret, "tools/call", { name: "tts_skip", arguments: {} }, { "mcp-session-id": sessionId });
    expect(toolText(inside.body)).toContain("\"ok\":true");
    const plain = await raw(port, created.secret, "tools/call", { name: "tts_skip", arguments: {} });
    expect(toolText(plain.body)).toContain("\"ok\":true");
    const invented = await raw(port, created.secret, "tools/call", { name: "tts_skip", arguments: {} }, { "mcp-session-id": "made-up-session" });
    expect(invented.status).toBe(404);

    const recent = audit.recent();
    expect(recent.map((entry) => entry.session)).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), sessionId]);
    expect(recent[0]?.session).not.toBe(sessionId);
    expect(recent.some((entry) => entry.session === "made-up-session")).toBe(false);
    expect(log.lines.join("\n")).not.toContain(created.secret);
  });
});

describe("mcp audit sensitive reads", () => {
  it("records a chat_recent read with its line count, for the tool and for the resource alike", async () => {
    const started = await start({
      read: desk({
        chat: async () => [
          { id: "msg-3", platform: "twitch", displayName: "c", plainText: "third", timestamp: 3 },
          { id: "msg-2", platform: "kick", displayName: "b", plainText: "second", timestamp: 2 },
          { id: "msg-1", platform: "youtube", displayName: "a", plainText: "first", timestamp: 1 },
          { id: "desk", platform: "twitch", displayName: "me", plainText: "mine", timestamp: 4, deskOnly: true },
        ],
      }),
    });
    const tool = await callTool(started, "chat_recent");
    expect(JSON.parse(tool)).toHaveLength(3);
    const resource = await raw(started.port, started.tokens[0] ?? "", "resources/read", { uri: "streamcleric://chat/recent" });
    expect(resource.status).toBe(200);

    const recent = started.audit.recent();
    expect(recent).toHaveLength(2);
    for (const entry of recent) {
      expect(entry).toMatchObject({ tool: "chat_recent", summary: "Read recent chat (3 lines).", result: "ok", confirm: "none" });
      expect(entry.session).toBeDefined();
      for (const field of ["args", "error", "before", "after"]) expect(field in entry, field).toBe(false);
    }
  });

  it("records an events_recent read, whose frames carry what viewers typed", async () => {
    const started = await start({
      read: desk({
        events: async () => [{ type: "alert", alert: { text: "thanks for the tip" } }, { type: "stream-event", event: { kind: "chat.command", platform: "twitch", text: "gg" } }],
      }),
    });
    await callTool(started, "events_recent");
    expect(started.audit.recent()[0]).toMatchObject({ tool: "events_recent", summary: "Read recent events (2 frames).", result: "ok", confirm: "none" });
  });

  it("leaves an ordinary read out, gates and records audit_recent, and records a failed sensitive read", async () => {
    const started = await start({ read: desk({ status: async () => ({}) }) });
    await callTool(started, "status_read");
    await callTool(started, "layouts_list");
    expect(started.audit.recent()).toHaveLength(0);

    // Without the safety grant audit_recent is refused like an ungated tool (#618).
    const refused = await raw(started.port, started.tokens[0] ?? "", "tools/call", { name: "audit_recent", arguments: {} });
    expect(toolText(refused.body)).toBe("Tool audit_recent not found");
    expect(started.audit.recent()).toHaveLength(0);

    // With the safety grant it serves the entries, and records the read itself.
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { safety: true });
    await callTool(started, "chat_recent");
    const listed = JSON.parse(await callTool(started, "audit_recent")) as McpAuditView[];
    expect(listed.map((entry) => entry.tool)).toEqual(["chat_recent"]);
    // The audit_recent read is itself recorded, newest first, after the chat_recent it listed.
    expect(started.audit.recent().map((entry) => entry.tool)).toEqual(["audit_recent", "chat_recent"]);
    expect(started.audit.recent()[1]?.session).toBe(started.audit.recent()[0]?.session);

    // A failed sensitive read records its error (#619).
    const failing = await start({ read: desk({ chat: async () => { throw new Error("chat is starting"); } }) });
    expect(await callTool(failing, "chat_recent")).toBe("chat is starting");
    expect(failing.audit.recent()[0]).toMatchObject({ tool: "chat_recent", result: "error", error: "chat is starting" });
  });

  it("records exactly the reads the shared list names, one entry each, and audit_recent as its own read", async () => {
    const started = await start({ read: desk({ askProfiles: () => askScreen(), unbanRequests: async () => [] }) });
    // Every audited read needs its grant, and audit_recent needs the safety grant.
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { speech: true, moderation: true, safety: true, ask: true });
    for (const name of READ_TOOL_NAMES) {
      // The memory read takes a profile id; every other read takes none.
      await callTool(started, name, name === "ask_memory_read" ? { id: "ask" } : {});
    }
    // ask_pending is an Ask tool, not a read tool, so it is called on its own.
    await callTool(started, "ask_pending");

    const recent = started.audit.recent();
    const recorded = [...new Set(recent.map((entry) => entry.tool))].sort();
    // The five audited reads, plus audit_recent's own read.
    expect(recorded).toEqual(["ask_memory_read", "ask_pending", "audit_recent", "chat_recent", "events_recent", "unban_requests_list"]);
    // The audited list is the one place that decides which reads are recorded.
    expect(recorded.filter((name) => name !== "audit_recent")).toEqual([...AUDITED_READ_TOOL_NAMES].sort());
  });
});

describe("mcp audit export", () => {
  it("exports every entry with its detail, oldest first, as pretty JSON", async () => {
    const started = await start({ read: desk({ ttsSkip: async () => undefined }) });
    await unlock(started.store);
    await callTool(started, "chat_recent");
    await callTool(started, "tts_skip");
    const packed = started.audit.exportJson(Date.UTC(2026, 11, 23, 9, 30));
    expect(packed.name).toBe("mcp-audit-2026-12-23.json");
    expect(packed.text.startsWith('{\n  "version": 1,\n  "exportedAt": "2026-12-23T09:30:00.000Z",\n  "evicted": 0,\n  "sequence": {\n')).toBe(true);

    const parsed = JSON.parse(packed.text) as { version: number; exportedAt: string; evicted: number; sequence: { first: number; last: number } | null; entries: McpAuditView[] };
    expect(parsed.version).toBe(1);
    expect(parsed.exportedAt).toBe("2026-12-23T09:30:00.000Z");
    expect(parsed.evicted).toBe(0);
    expect(parsed.sequence).toEqual({ first: 1, last: 2 });
    expect(parsed.entries).toEqual([
      { label: "Cursor", tool: "chat_recent", summary: "Read recent chat (0 lines).", result: "ok", confirm: "none", session: expect.stringMatching(/^[0-9a-f-]{36}$/), at: expect.any(Number), seq: 1 },
      expect.objectContaining({ tool: "tts_skip", result: "ok", args: { tool: "tts_skip" } }),
    ]);
    expect(parsed.entries[1]?.session).toBe(parsed.entries[0]?.session);
  });
});

describe("mcp audit export channel", () => {
  function harness(picked: { path: string | null; exports: { name: string; text: string }[]; dialogs: unknown[]; service: McpService }): WindowIpc {
    return {
      ipc: {
        handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => Promise<unknown>) => {
          handlers.set(channel, fn);
        },
        on: () => undefined,
      },
      dialog: {
        showSaveDialog: async (options: unknown) => {
          picked.dialogs.push(options);
          return { canceled: picked.path === null, filePath: picked.path ?? undefined };
        },
      },
      shell: {},
      runtime: {
        mcpAuditExport: () => {
          const packed = picked.service.auditExport();
          picked.exports.push(packed);
          return packed;
        },
      },
      requireUpdates: () => {
        throw new Error("no updates in this harness");
      },
    } as unknown as WindowIpc;
  }
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();

  it("saves the full audit where the person chose, and writes nothing when the save is cancelled", async () => {
    const dir = tempDir("cleric-mcp-audit-export-");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    servers.push(server);
    const service = new McpService({
      dir,
      log,
      server,
      version: "0.37.4",
      desk: () => desk({
        chat: async () => [{ id: "msg-1", platform: "twitch", displayName: "someone", plainText: "hello", timestamp: 1 }],
        soundTimerTest: async () => {
          throw new Error("Sound timers are still starting.");
        },
      }),
    });
    await service.setEnabled(true);
    const created = await service.generate("Cursor");
    const port = await server.start(0);
    const token = created.secret;
    await raw(port, token, "tools/call", { name: "chat_recent", arguments: {} });
    await raw(port, token, "tools/call", { name: "tts_skip", arguments: {} });
    await raw(port, token, "tools/call", { name: "sound_timer_test", arguments: { id: "timer-1" } });

    const picked: { path: string | null; exports: { name: string; text: string }[]; dialogs: unknown[]; service: McpService } = {
      path: path.join(dir, "exported-audit.json"),
      exports: [],
      dialogs: [],
      service,
    };
    registerMcpIpc(harness(picked));
    const handler = handlers.get("app:mcp-audit-export");
    if (!handler) throw new Error("handler missing");

    expect(await handler({})).toEqual({ saved: true });
    expect(picked.dialogs).toEqual([{
      title: "Export assistant actions",
      defaultPath: expect.stringMatching(/^mcp-audit-\d{4}-\d{2}-\d{2}\.json$/),
      filters: [{ name: "Audit log", extensions: ["json"] }],
    }]);
    const exported = JSON.parse(fs.readFileSync(picked.path ?? "", "utf8")) as { version: number; entries: McpAuditView[] };
    expect(exported.version).toBe(1);
    expect(exported.entries.map((entry) => entry.tool)).toEqual(["chat_recent", "tts_skip", "sound_timer_test"]);
    expect(exported.entries[0]).toMatchObject({ tool: "chat_recent", summary: "Read recent chat (1 lines)." });
    expect(exported.entries[2]).toMatchObject({
      tool: "sound_timer_test",
      result: "error",
      args: { tool: "sound_timer_test", id: "timer-1" },
      error: "Sound timers are still starting.",
    });
    expect(new Set(exported.entries.map((entry) => entry.session)).size).toBe(1);
    // The export is a copy: the private file keeps its own shape and its mode.
    const privateFile = path.join(dir, "mcp-audit.json");
    expectPrivateMode(privateFile, 0o600);
    expect((JSON.parse(fs.readFileSync(privateFile, "utf8")) as { entries: unknown[] }).entries).toHaveLength(3);
    expect(fs.readFileSync(picked.path ?? "", "utf8")).not.toContain(token);

    // A cancelled dialog chooses no file, so the channel writes none.
    const files = fs.readdirSync(dir).length;
    picked.path = null;
    expect(await handler({})).toBeNull();
    expect(fs.readdirSync(dir)).toHaveLength(files);
  });
});
