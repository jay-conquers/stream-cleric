/**
 * FW-5 regression tests (#617-#622): audit completeness, gating, and integrity.
 *
 * Each `it` re-materializes a probe from the #602 adversarial-pass findings.
 * They are written to fail on the base commit and pass once the fixes land.
 */

import http from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "./helpers/tmp";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { AskBoard } from "../src/main/ask-board";
import { McpService } from "../src/main/mcp-service";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { setDurablePerformer } from "../src/shared/durable-write";
import { MCP_AUDIT_CAP, MCP_RATE_LIMITS } from "../src/shared/mcp-policy";
import { AUDITED_READ_TOOL_NAMES } from "../src/shared/mcp-tools";
import { redactText } from "../src/shared/redact";
import type { ChatMessage } from "../src/shared/types";
import { testAuth } from "./helpers/overlay-auth";

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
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
  const row = body as { result?: { content?: { text?: string }[] }; error?: { message?: string } };
  return row.result?.content?.[0]?.text ?? row.error?.message ?? JSON.stringify(body);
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
} = {}): Promise<{ port: number; tokens: string[]; store: McpStore; audit: McpAudit; log: Logger; board: AskBoard }> {
  const dir = tempDir("cleric-fw5-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const tokens: string[] = [];
  for (const label of options.labels ?? ["Cursor"]) tokens.push((await store.create(label)).secret);
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const board = options.board ?? new AskBoard();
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
    board,
  }));
  const port = await server.start(0);
  return { port, tokens, store, audit, log, board };
}

async function callTool(started: Awaited<ReturnType<typeof start>>, name: string, args: unknown = {}, tokenIndex = 0): Promise<string> {
  const response = await raw(started.port, started.tokens[tokenIndex] ?? "", "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  return toolText(response.body);
}

async function unlock(store: McpStore, tokenIndex = 0): Promise<string> {
  const id = store.state().tokens[tokenIndex]?.id ?? "";
  await store.setGrants(id, { moderation: true, channel: true, deletes: true });
  await store.setOptOut(id, { actWithoutAsking: true });
  return id;
}

/* ---------------------------------------------------------------- #617 */

describe("FW-5 #617: sensitive reads leave an audit record", () => {
  it("records the GET /api/chat/recent route read, in the chat_recent record shape", async () => {
    const lines = [
      { id: "msg-1", platform: "twitch", displayName: "Ace", plainText: "hello", timestamp: 1 },
    ] as unknown as ChatMessage[];
    const dir = tempDir("cleric-fw5-route-");
    const log = new Logger(null);
    const server = new OverlayServer(() => lines, log, { auth: testAuth() });
    servers.push(server);
    const service = new McpService({ dir, log, server, version: "0.37.4", desk: () => desk({ chat: async () => lines }) });
    const port = await server.start(0);
    const created = await service.generate("Cursor");

    const res = await fetch(`http://127.0.0.1:${port}/api/chat/recent`, { headers: { authorization: `Bearer ${created.secret}` } });
    expect(res.status).toBe(200);

    const recent = service.auditRecent();
    expect(recent.map((entry) => entry.tool)).toContain("chat_recent");
    const entry = recent.find((e) => e.tool === "chat_recent");
    expect(entry).toMatchObject({ result: "ok", confirm: "none", summary: "Read recent chat (1 lines)." });
  });

  it("records unban_requests_list and ask_pending as audited reads", async () => {
    const board = new AskBoard();
    const started = await start({ board, read: desk({ unbanRequests: async () => [{ id: "u1", userName: "Ada", text: "please", createdAt: 1 }] }) });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { moderation: true, ask: true });
    board.offer({ questionId: "q-1", displayName: "Ada", platform: "twitch", question: "where" });

    await callTool(started, "unban_requests_list");
    await callTool(started, "ask_pending");

    const audited = new Set(started.audit.recent().map((entry) => entry.tool));
    expect(audited.has("unban_requests_list")).toBe(true);
    expect(audited.has("ask_pending")).toBe(true);
    expect(started.audit.recent().find((e) => e.tool === "unban_requests_list")?.summary).toBe("Read pending unban requests (1).");
  });

  it("records one entry per Ask question push over the SSE stream", async () => {
    const board = new AskBoard();
    const started = await start({ board });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { ask: true });

    board.notify({ questionId: "q-1", displayName: "Ada", platform: "twitch", question: "where is the tower" });
    // The push record is fire-and-forget; let the ring's write chain run.
    await new Promise((resolve) => setTimeout(resolve, 0));

    const entry = started.audit.recent()[0];
    expect(entry).toMatchObject({ tool: "ask_question", result: "ok", confirm: "none" });
    expect(entry?.summary).toContain("Ada");
    expect(entry?.summary).toContain("where is the tower");
  });

  it("shares the read limiter between the MCP chat_recent tool and the HTTP route", async () => {
    const lines = [{ id: "msg-1", platform: "twitch", displayName: "Ace", plainText: "hello", timestamp: 1 }] as unknown as ChatMessage[];
    const dir = tempDir("cleric-fw5-limit-");
    const log = new Logger(null);
    const server = new OverlayServer(() => lines, log, { auth: testAuth() });
    servers.push(server);
    const service = new McpService({ dir, log, server, version: "0.37.4", desk: () => desk({ chat: async () => lines }) });
    await service.setEnabled(true);
    const port = await server.start(0);
    const created = await service.generate("Busy");
    const token = created.secret;

    // Max the shared read bucket through the MCP door.
    for (let n = 0; n < MCP_RATE_LIMITS.read; n += 1) {
      const r = await raw(port, token, "tools/call", { name: "chat_recent", arguments: {} });
      expect(r.status).toBe(200);
    }
    // The HTTP route draws on the same bucket, so the next route read is refused.
    const res = await fetch(`http://127.0.0.1:${port}/api/chat/recent`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(401);
  });
});

/* ---------------------------------------------------------------- #618 */

describe("FW-5 #618: audit_recent gated and recorded", () => {
  it("refuses audit_recent to a token without the safety grant, and serves it to one with it", async () => {
    const started = await start({ read: desk({ ttsSkip: async () => undefined }) });
    const id = started.store.state().tokens[0]?.id ?? "";

    const refused = await raw(started.port, started.tokens[0] ?? "", "tools/call", { name: "audit_recent", arguments: {} });
    expect(toolText(refused.body)).toBe("Tool audit_recent not found");

    await started.store.setGrants(id, { safety: true });
    const granted = await raw(started.port, started.tokens[0] ?? "", "tools/call", { name: "audit_recent", arguments: {} });
    expect(granted.status).toBe(200);
  });

  it("records each granted audit_recent read", async () => {
    const started = await start({ read: desk({ ttsSkip: async () => undefined }) });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { safety: true });
    await callTool(started, "tts_skip");
    await callTool(started, "audit_recent");

    const entry = started.audit.recent().find((e) => e.tool === "audit_recent");
    expect(entry).toMatchObject({ result: "ok", confirm: "none" });
    expect(entry?.summary).toMatch(/Read recent audit \(\d+ entries\)\./);
  });
});

/* ---------------------------------------------------------------- #619 */

describe("FW-5 #619: attempts that never reached a record", () => {
  it("spends a bucket and records an ungranted guarded tool call", async () => {
    const started = await start({ read: desk({ chatSendSelf: vi.fn(async () => ({})) }) });
    // Token has no grants; chat_send_self is guarded.
    const refused = await raw(started.port, started.tokens[0] ?? "", "tools/call", { name: "chat_send_self", arguments: { text: "hi", platforms: ["twitch"] } });
    expect(toolText(refused.body)).toBe("Tool chat_send_self not found");
    expect(started.audit.recent().some((entry) => entry.tool === "chat_send_self")).toBe(true);
  });

  it("throttles an unknown tool flood at the guarded rate", async () => {
    const started = await start({ read: desk({}) });
    for (let n = 0; n < MCP_RATE_LIMITS.guarded; n += 1) {
      const r = await raw(started.port, started.tokens[0] ?? "", "tools/call", { name: "nonexistent_tool", arguments: {} });
      expect(r.status).toBe(200);
    }
    const blocked = await raw(started.port, started.tokens[0] ?? "", "tools/call", { name: "nonexistent_tool", arguments: {} });
    expect(blocked.status).toBe(429);
    expect(started.audit.recent().some((entry) => entry.tool === "nonexistent_tool")).toBe(true);
  });

  it("records a failed sensitive read with its error", async () => {
    const started = await start({ read: desk({ chat: async () => { throw new Error("chat is starting"); } }) });
    const reply = await callTool(started, "chat_recent");
    expect(reply).toBe("chat is starting");
    expect(started.audit.recent()[0]).toMatchObject({ tool: "chat_recent", result: "error", confirm: "none", error: "chat is starting" });
  });

  it("records a preflight throw as an error row", async () => {
    // messageTarget throws before the dialog: on base the write attempt vanishes entirely.
    const started = await start({
      read: desk({ messageTarget: async () => { throw new Error("moderation is starting"); } }),
      confirm: async () => "allow",
    });
    await unlock(started.store);
    const reply = await callTool(started, "moderate_ban", { messageId: "msg-1" });
    expect(reply).toContain("moderation is starting");
    expect(started.audit.recent()[0]).toMatchObject({ tool: "moderate_ban", result: "error", confirm: "none", error: "moderation is starting" });
  });

  it("records pre-auth refusals as counted summaries, not one row per attempt", async () => {
    const started = await start({ read: desk({}) });
    // No token, then a batch body, then an oversize body.
    for (let n = 0; n < 3; n += 1) {
      await raw(started.port, "", "tools/list", {});
    }
    const authEntries = started.audit.recent().filter((entry) => entry.tool === "auth_refused");
    expect(authEntries.length).toBeLessThanOrEqual(1);
    expect(authEntries[0]?.summary).toMatch(/refused/);
  });
});

/* ---------------------------------------------------------------- #620 */

describe("FW-5 #620: audit fidelity", () => {
  beforeEach(() => {
    setDurablePerformer(async () => undefined);
  });

  it("stores a 5,000-char persona prompt whole, not silently cut at 2,000", async () => {
    const audit = new McpAudit(tempDir("cleric-fw5-prompt-"));
    const prompt = "x".repeat(5_000);
    await audit.record({
      label: "Cursor",
      tool: "ask_profiles_save",
      summary: "Cursor wants to save an Ask profile.",
      result: "ok",
      confirm: "allowed",
      session: "run-1",
      args: { tool: "ask_profiles_save", id: "ask", personas: [{ id: "jeeves", prompt }] },
    });
    const args = audit.recent()[0]?.args as { personas?: { prompt?: string }[] };
    expect(args?.personas?.[0]?.prompt?.length).toBe(5_000);
  });

  it("stores a 100-word blocked list whole, not silently cut at 64", async () => {
    const audit = new McpAudit(tempDir("cleric-fw5-words-"));
    const words = Array.from({ length: 100 }, (_, n) => ({ word: `word${n}`, action: "delete" as const, timeoutSec: 0 }));
    await audit.record({
      label: "Cursor",
      tool: "blocked_terms_set",
      summary: "Cursor wants to replace the blocked words.",
      result: "ok",
      confirm: "allowed",
      session: "run-1",
      args: { tool: "blocked_terms_set", words },
    });
    const args = audit.recent()[0]?.args as { words?: unknown[] };
    expect(args?.words).toHaveLength(100);
  });

  it("records the actions enabled flag before and after a panic and a toggle", async () => {
    let enabled = true;
    const started = await start({
      read: desk({
        actions: async () => ({ enabled, rules: [] }),
        actionsPanic: async () => { enabled = false; return { enabled, rules: [] }; },
        actionsSetEnabled: async (next: boolean) => { enabled = next; return { enabled, rules: [] }; },
      }),
      confirm: async () => "allow",
    });
    await callTool(started, "actions_panic");
    await callTool(started, "actions_set_enabled", { enabled: true });
    const recent = started.audit.recent();
    expect(recent[0]).toMatchObject({ tool: "actions_set_enabled", before: { enabled: false }, after: { enabled: true } });
    expect(recent[1]).toMatchObject({ tool: "actions_panic", before: { enabled: true }, after: { enabled: false } });
  });

  it("distinguishes a snapshot failure from a missing row in before", async () => {
    const started = await start({ read: desk({ redeems: async () => { throw new Error("Channel points are still starting."); }, redeemDelete: vi.fn(async () => ({})) }), confirm: async () => "allow" });
    await unlock(started.store);
    await callTool(started, "redeem_delete", { rewardId: "reward-1" });
    const entry = started.audit.recent()[0];
    expect(entry?.before).toEqual({ unavailable: true });
  });
});

/* ---------------------------------------------------------------- #621 */

describe("FW-5 #621: ring self-washing is detectable", () => {
  beforeEach(() => {
    setDurablePerformer(async () => undefined);
  });

  it("numbers entries monotonically and reports the dropped count and range in the export header", async () => {
    const audit = new McpAudit(tempDir("cleric-fw5-ring-"));
    await audit.record({ label: "Cursor", tool: "moderate_ban", summary: "marked write", result: "ok", confirm: "allowed", session: "run-1", args: { tool: "moderate_ban", messageId: "msg-1" } });
    for (let n = 0; n < MCP_AUDIT_CAP + 5; n += 1) {
      await audit.record({ label: "Cursor", tool: "tts_skip", summary: `skip ${n}`, result: "ok", confirm: "none", session: "run-1", args: { tool: "tts_skip" } });
    }
    const recent = audit.recent();
    expect(recent).toHaveLength(MCP_AUDIT_CAP);
    expect(recent.some((entry) => entry.summary === "marked write")).toBe(false);

    const seqs = recent.map((entry) => (entry as { seq?: number }).seq).filter((s): s is number => typeof s === "number");
    expect(seqs).toHaveLength(MCP_AUDIT_CAP);
    // recent() is newest-first, so the sequence runs down; every entry has its own number.
    for (let i = 1; i < seqs.length; i += 1) expect(seqs[i - 1]).toBeGreaterThan(seqs[i]);

    const exported = JSON.parse(audit.exportJson().text) as { evicted?: number; sequence?: { first: number; last: number }; entries: unknown[] };
    expect(exported.evicted).toBe(6);
    expect(exported.sequence?.first).toBe(7);
    expect(exported.sequence?.last).toBe(MCP_AUDIT_CAP + 6);
  });
});

/* ---------------------------------------------------------------- #622 */

describe("FW-5 #622: secret-shaped args stored redacted", () => {
  beforeEach(() => {
    setDurablePerformer(async () => undefined);
  });

  it("redacts a bearer-shaped string in a chat_send text, in the entry and the export", async () => {
    const audit = new McpAudit(tempDir("cleric-fw5-redact-"));
    const secret = "Bearer abc123def456ghi789";
    await audit.record({
      label: "Cursor",
      tool: "chat_send",
      summary: "Cursor wants to post in chat.",
      result: "ok",
      confirm: "allowed",
      session: "run-1",
      args: { tool: "chat_send", text: `hello ${secret}`, platforms: ["twitch"] },
    });
    const args = audit.recent()[0]?.args as { text?: string };
    expect(args?.text).not.toContain("abc123def456ghi789");
    expect(args?.text).toContain("[redacted]");
    const exported = audit.exportJson().text;
    expect(exported).not.toContain("abc123def456ghi789");
    expect(exported).toContain("[redacted]");
    expect(redactText(`hello ${secret}`)).toContain("[redacted]");
  });
});

/* ---------------------------------------------------------------- shared list */

describe("FW-5 audited read list", () => {
  it("names the five audited reads", () => {
    expect([...AUDITED_READ_TOOL_NAMES].sort()).toEqual(["ask_memory_read", "ask_pending", "chat_recent", "events_recent", "unban_requests_list"]);
  });
});
