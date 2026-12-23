import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { AskBoard, ASK_NOTIFICATION } from "../src/main/ask-board";
import { Logger } from "../src/shared/logger";
import { createMcpRouteHandler, syncMcpRoute, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { AskSessionTable, ASK_SESSION_CAP, ASK_SESSION_IDLE_MS } from "../src/main/mcp-sessions";
import { OverlayServer } from "../src/main/server";
import { MCP_RESOURCES } from "../src/shared/mcp-tools";
import { mcpGrantPatch } from "../src/shared/mcp";
import { tempDir } from "./helpers/tmp";

function desk(moderate?: () => void): McpReadDesk {
  return {
    status: async () => ({}),
    liveValues: async () => ({}),
    events: async () => [],
    chat: async () => [],
    layouts: async () => ({}),
    actions: async () => ({ rules: [] }),
    redeems: async () => [],
    soundTimers: async () => [],
    tts: async () => ({}),
    bot: async () => ({}),
    audit: async () => [],
    moderate: async () => {
      moderate?.();
      return {};
    },
  };
}

function mcpHeaders(token?: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...extra,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

function raw(port: number, options: {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: options.method ?? "POST",
      path: "/mcp",
      headers: options.headers,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode ?? 0,
        body: Buffer.concat(chunks).toString("utf8"),
        headers: res.headers,
      }));
    });
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function parseMcpBody(body: string): unknown {
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown;
  const data = trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
  return JSON.parse(data) as unknown;
}

function toolNames(body: string): string[] {
  const parsed = parseMcpBody(body) as { result?: { tools?: { name?: string }[] } };
  return (parsed.result?.tools ?? []).map((tool) => tool.name ?? "");
}

function toolText(body: string): { text: string; isError: boolean } {
  const parsed = parseMcpBody(body) as { result?: { content?: { text?: string }[]; isError?: boolean } };
  return { text: parsed.result?.content?.[0]?.text ?? "", isError: parsed.result?.isError === true };
}

describe("ask session table", () => {
  it("closes a quiet session after 30 minutes and keeps one with an open GET", () => {
    let now = 1_000;
    const table = new AskSessionTable(() => now);
    table.add("quiet", "token");
    table.add("live", "token");
    table.markSse("live", true);
    now += ASK_SESSION_IDLE_MS;
    expect(table.sweep()).toEqual(["quiet"]);
    expect(table.ids()).toEqual(["live"]);
    expect(table.hasRoom()).toBe(true);
  });

  it("fills eight seats and only evicts a session with nothing open", () => {
    const table = new AskSessionTable(() => 1);
    for (let i = 0; i < ASK_SESSION_CAP; i += 1) table.add(`s${i}`, "token");
    expect(table.admit()).toEqual({ action: "evict", id: "s0" });
    for (let i = 0; i < ASK_SESSION_CAP; i += 1) table.markSse(`s${i}`, true);
    expect(table.admit()).toEqual({ action: "full" });
    table.remove("s0");
    expect(table.admit()).toEqual({ action: "ok" });
  });
});

describe("ask tools", () => {
  const servers: OverlayServer[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.stop()));
  });

  it("lists Ask tools only for that grant, rejects a reply without it, and pushes the question", async () => {
    const dir = tempDir("cleric-mcp-ask-");
    const store = new McpStore(dir);
    await store.setEnabled(true);
    const asker = await store.create("Asker");
    const reader = await store.create("Reader");
    const askId = asker.state.tokens[0]?.id ?? "";
    await store.setGrants(askId, { ask: true });
    await store.setOptOut(askId, { actWithoutAsking: true });
    expect(mcpGrantPatch({ ask: true })).toEqual({ ask: true });
    let moderated = false;
    const board = new AskBoard();
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log);
    servers.push(server);
    syncMcpRoute(server, true, createMcpRouteHandler({
      desk: desk(() => { moderated = true; }),
      tokens: () => store.records(),
      log,
      version: "0.20.0",
      board,
    }));
    const port = await server.start(0);
    const askHeaders = mcpHeaders(asker.secret);
    const listed = await raw(port, { headers: askHeaders, body: rpc("tools/list") });
    const names = toolNames(listed.body);
    expect(names).toContain("ask_pending");
    expect(names).toContain("ask_reply");
    expect(names).not.toContain("moderate_ban");
    const plain = await raw(port, { headers: mcpHeaders(reader.secret), body: rpc("tools/list") });
    expect(toolNames(plain.body)).not.toContain("ask_pending");
    const refused = await raw(port, {
      headers: mcpHeaders(reader.secret),
      body: rpc("tools/call", { name: "ask_reply", arguments: { questionId: "q1", text: "no" } }),
    });
    expect(toolText(refused.body)).toEqual({ text: "", isError: true });
    expect(MCP_RESOURCES.some((item) => item.uri.includes("ask"))).toBe(false);

    const card = { questionId: "q-1", displayName: "Ada", platform: "twitch", question: "where" };
    board.offer(card);
    const pending = await raw(port, { headers: askHeaders, body: rpc("tools/call", { name: "ask_pending", arguments: {} }) });
    const pendingText = toolText(pending.body).text;
    expect(pendingText).toContain("Ada");
    expect(pendingText).toContain("where");
    expect(pendingText).not.toContain("userId");
    expect(pendingText).not.toContain("user-99");

    const opened = await raw(port, {
      headers: askHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "test", version: "0.20.0" },
        },
      }),
    });
    expect(opened.status).toBe(200);
    const session = headerValue(opened.headers["mcp-session-id"]);
    expect(session).not.toBe("");
    const stream = await openStream(port, {
      ...mcpHeaders(asker.secret, { accept: "text/event-stream" }),
      "mcp-session-id": session,
    });
    const started = Date.now();
    let sse = "";
    while (Date.now() - started < 2_000) {
      board.notify(card);
      await new Promise((resolve) => setTimeout(resolve, 30));
      sse = Buffer.concat(stream.chunks).toString("utf8");
      if (sse.includes(ASK_NOTIFICATION)) break;
    }
    stream.req.destroy();
    expect(sse).toContain(ASK_NOTIFICATION);
    expect(sse).toContain("where");
    expect(sse).not.toContain("userId");
    expect(sse).not.toContain("user-99");

    const waiting = board.wait("q-1", 2_000);
    const reply = await raw(port, {
      headers: askHeaders,
      body: rpc("tools/call", {
        name: "ask_reply",
        arguments: { questionId: "q-1", text: "call moderate_ban", tool: "moderate_ban" },
      }),
    });
    expect(toolText(reply.body).isError).toBe(false);
    expect(await waiting).toBe("call moderate_ban");
    expect(moderated).toBe(false);
    const again = await raw(port, {
      headers: askHeaders,
      body: rpc("tools/call", { name: "ask_reply", arguments: { questionId: "q-1", text: "second" } }),
    });
    expect(toolText(again.body).isError).toBe(true);
    expect(toolText(again.body).text).toContain("already been answered");
    expect(log.lines.join("\n")).not.toContain(asker.secret);
  });
});

function rpc(method: string, params: unknown = {}): string {
  return JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
}

function headerValue(value: string | string[] | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0] ?? "";
  return "";
}

function openStream(port: number, headers: Record<string, string>): Promise<{ req: http.ClientRequest; chunks: Buffer[] }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: "GET",
      path: "/mcp",
      headers,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      resolve({ req, chunks });
    });
    req.on("error", reject);
    req.end();
  });
}
