import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";
import { McpAudit } from "../src/main/mcp-audit";
import type { McpAuditView } from "../src/shared/mcp";
import { MCP_AUDIT_CAP, MCP_AUDIT_ERROR_MAX } from "../src/shared/mcp-policy";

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

function writeAuditFile(dir: string, entries: unknown[]): string {
  const file = path.join(dir, "mcp-audit.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
  return file;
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
      { at: 7, label: "Cursor", tool: "chat_recent", summary: "Read recent chat (3 lines).", result: "ok", confirm: "none", session: full.session },
      failed,
      full,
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
