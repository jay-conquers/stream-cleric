import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";
import { Logger } from "../src/main/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import type { McpAuditView } from "../src/shared/mcp";
import { MCP_AUDIT_CAP, MCP_AUDIT_ERROR_MAX } from "../src/shared/mcp-policy";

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
  const result = body as { result?: { content?: { text?: string }[] } };
  return result.result?.content?.[0]?.text ?? JSON.stringify(body);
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
} = {}): Promise<{ port: number; tokens: string[]; store: McpStore; audit: McpAudit; log: Logger }> {
  const dir = tempDir("cleric-mcp-audit-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const tokens: string[] = [];
  for (const label of options.labels ?? ["Cursor"]) tokens.push((await store.create(label)).secret);
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log);
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: options.read ?? desk(),
    tokens: () => store.records(),
    log,
    version: "0.37.4",
    confirm: options.confirm,
    audit,
    confirmMs: options.confirmMs,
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
    // The client still gets redactError's text, as before.
    expect(reply).toContain(detail);
    expect(reply).not.toContain("abc123def456");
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

describe("mcp audit session ids", () => {
  it("uses the real MCP session id for calls inside an Ask session, and never adopts an id it did not open", async () => {
    const dir = tempDir("cleric-mcp-audit-ask-");
    const store = new McpStore(dir);
    await store.setEnabled(true);
    const created = await store.create("Asker");
    await store.setGrants(created.state.tokens[0]?.id ?? "", { ask: true });
    const audit = new McpAudit(dir);
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log);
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
