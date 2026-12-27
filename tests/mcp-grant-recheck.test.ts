import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { Logger } from "../src/main/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import type { McpGrants } from "../src/shared/mcp";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

function desk(over: Partial<McpReadDesk> = {}): McpReadDesk {
  return {
    status: async () => ({
      platforms: {
        twitch: { enabled: true, loggedIn: true, login: "ace", live: false },
        youtube: { enabled: false, loggedIn: false, login: null, live: false },
        kick: { enabled: false, loggedIn: false, login: null, live: false },
      },
      obs: { connected: false },
      bot: { placement: "in-process" },
    }),
    liveValues: async () => ({ "twitch.title": "Old title", "twitch.game": "Old game" }),
    events: async () => [],
    chat: async () => [],
    layouts: async () => ({}),
    actions: async () => ({ rules: [] }),
    redeems: async () => [],
    soundTimers: async () => [],
    tts: async () => ({ mode: "builtin", paused: false, queueLength: 0 }),
    bot: async () => ({
      commands: [{ id: "cmd-1", name: "hi", enabled: true, cooldownSec: 1, userCooldownSec: 2 }],
      timers: [],
    }),
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
    messageTarget: async () => "@someone",
    ...over,
  };
}

function mcpHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${token}`,
    ...extra,
  };
}

function parseMcpBody(body: string): unknown {
  const trimmed = body.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown;
  const data = trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
  return data ? JSON.parse(data) as unknown : {};
}

/**
 * The text a client reads from a call, whichever envelope carried it: a tool
 * result's content for a registered tool, or a JSON-RPC error's message for
 * one the server never registered.
 */
function clientText(body: unknown): string {
  const parsed = body as {
    result?: { content?: { text?: string }[] };
    error?: { message?: string };
  };
  return parsed.result?.content?.[0]?.text ?? parsed.error?.message ?? JSON.stringify(body);
}

function toolNames(body: unknown): string[] {
  const result = (body as { result?: { tools?: { name?: string }[] } }).result;
  return (result?.tools ?? []).map((tool) => tool.name ?? "");
}

interface RawReply {
  status: number;
  body: unknown;
  session: string;
}

function raw(port: number, headers: Record<string, string>, body: string): Promise<RawReply> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: "POST",
      path: "/mcp",
      headers,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const sessionHeader = res.headers["mcp-session-id"];
        try {
          resolve({
            status: res.statusCode ?? 0,
            body: parseMcpBody(Buffer.concat(chunks).toString("utf8")),
            session: typeof sessionHeader === "string" ? sessionHeader : Array.isArray(sessionHeader) ? sessionHeader[0] ?? "" : "",
          });
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function rpc(method: string, params: unknown = {}, id: unknown = 1): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

function callTool(port: number, secret: string, name: string, args: unknown, session = ""): Promise<RawReply> {
  const headers = session ? mcpHeaders(secret, { "mcp-session-id": session }) : mcpHeaders(secret);
  return raw(port, headers, rpc("tools/call", { name, arguments: args }));
}

async function start(options: {
  read?: McpReadDesk;
  confirm?: McpConfirmer;
  grants?: Partial<McpGrants>;
  /** The handler's clock, for a test that moves it. The real clock when left out. */
  now?: () => number;
} = {}): Promise<{ port: number; secret: string; store: McpStore; audit: McpAudit; id: string }> {
  const dir = tempDir("cleric-mcp-recheck-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Probe");
  const id = created.state.tokens[0]?.id ?? "";
  if (options.grants) await store.setGrants(id, options.grants);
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
    now: options.now,
  }));
  const port = await server.start(0);
  return { port, secret: created.secret, store, audit, id };
}

/** Opens an Ask session and completes the initialize handshake on it. */
async function openSession(port: number, secret: string): Promise<string> {
  const opened = await raw(port, mcpHeaders(secret), JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test", version: "0.37.4" },
    },
  }));
  expect(opened.status).toBe(200);
  expect(opened.session).not.toBe("");
  const initialized = await raw(
    port,
    mcpHeaders(secret, { "mcp-session-id": opened.session }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  );
  expect(initialized.status).toBeLessThan(300);
  return opened.session;
}

describe("mcp dispatch grant recheck", () => {
  it("stops a downgraded session's moderate_ban exactly like the stateless path", async () => {
    const moderate = vi.fn(async () => ({}));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ moderate }),
      confirm,
      grants: { moderation: true, ask: true },
    });
    const session = await openSession(started.port, started.secret);

    const working = await callTool(started.port, started.secret, "moderate_ban", { messageId: "msg-1" }, session);
    expect(clientText(working.body)).toContain("\"ok\":true");
    expect(moderate).toHaveBeenCalledTimes(1);

    await started.store.setGrants(started.id, { moderation: false });

    const stateless = await callTool(started.port, started.secret, "moderate_ban", { messageId: "msg-1" });
    expect(stateless.status).toBe(200);
    expect(clientText(stateless.body)).toBe("Tool moderate_ban not found");
    expect(moderate).toHaveBeenCalledTimes(1);

    const inSession = await callTool(started.port, started.secret, "moderate_ban", { messageId: "msg-1" }, session);
    expect(inSession.status).toBe(200);
    expect(clientText(inSession.body)).toBe(clientText(stateless.body));
    expect(moderate).toHaveBeenCalledTimes(1);

    // Registration does not change: the stale session still lists the tool,
    // and dispatch is the enforcement point.
    const listed = await raw(started.port, mcpHeaders(started.secret, { "mcp-session-id": session }), rpc("tools/list"));
    expect(toolNames(listed.body)).toContain("moderate_ban");
    const statelessListed = await raw(started.port, mcpHeaders(started.secret), rpc("tools/list"));
    expect(toolNames(statelessListed.body)).not.toContain("moderate_ban");

    const refusals = started.audit.recent().filter((entry) => entry.summary.includes("withdrawn before the call ran"));
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({
      tool: "moderate_ban",
      result: "error",
      confirm: "none",
      session,
    });
  });

  it("stops channel and deletes downgrades at dispatch through the session", async () => {
    const streamUpdate = vi.fn(async () => ({ results: [{ platform: "twitch", ok: true, message: "done" }] }));
    const commandDelete = vi.fn(async () => ({}));
    const started = await start({
      read: desk({ streamUpdate, commandDelete }),
      confirm: async () => "allow",
      grants: { channel: true, deletes: true, ask: true },
    });
    const session = await openSession(started.port, started.secret);

    const titles = { edits: [{ platform: "twitch", title: "New title" }] };
    const workingStream = await callTool(started.port, started.secret, "stream_update", titles, session);
    expect(clientText(workingStream.body)).toContain("twitch");
    expect(streamUpdate).toHaveBeenCalledTimes(1);
    const workingDelete = await callTool(started.port, started.secret, "command_delete", { id: "cmd-1" }, session);
    expect(clientText(workingDelete.body)).toContain("\"ok\":true");
    expect(commandDelete).toHaveBeenCalledWith("cmd-1");

    await started.store.setGrants(started.id, { channel: false });
    const staleStream = await callTool(started.port, started.secret, "stream_update", titles, session);
    expect(clientText(staleStream.body)).toBe("Tool stream_update not found");
    expect(streamUpdate).toHaveBeenCalledTimes(1);

    await started.store.setGrants(started.id, { deletes: false });
    const staleDelete = await callTool(started.port, started.secret, "command_delete", { id: "cmd-1" }, session);
    expect(clientText(staleDelete.body)).toBe("Tool command_delete not found");
    expect(commandDelete).toHaveBeenCalledTimes(1);

    const refusals = started.audit.recent().filter((entry) => entry.result === "error" && entry.summary.includes("withdrawn before the call ran"));
    expect(refusals.map((entry) => entry.tool).sort()).toEqual(["command_delete", "stream_update"]);
  });

  it("does not dispatch after Allow when the token was revoked while the dialog was open", async () => {
    const moderate = vi.fn(async () => ({}));
    let store: McpStore | null = null;
    let tokenId = "";
    const confirm: McpConfirmer = async () => {
      await store?.revoke(tokenId);
      return "allow";
    };
    const started = await start({
      read: desk({ moderate }),
      confirm,
      grants: { moderation: true },
    });
    store = started.store;
    tokenId = started.id;

    const reply = await callTool(started.port, started.secret, "moderate_ban", { messageId: "msg-1" });
    expect(clientText(reply.body)).toBe("Tool moderate_ban not found");
    expect(moderate).not.toHaveBeenCalled();

    const refusal = started.audit.recent()[0];
    expect(refusal).toMatchObject({
      tool: "moderate_ban",
      result: "error",
      confirm: "allowed",
    });
    expect(refusal?.summary).toContain("withdrawn before the call ran");
  });

  it("does not dispatch after Allow when the token expired while the dialog was open", async () => {
    const moderate = vi.fn(async () => ({}));
    // The handler's clock stands still until a confirm moves it past the token's expiry.
    let clock = 1_700_000_000_000;
    let passes = 0;
    let dialogs = 0;
    const confirm: McpConfirmer = async () => {
      dialogs += 1;
      clock += passes;
      return "allow";
    };
    const started = await start({
      read: desk({ moderate }),
      confirm,
      grants: { moderation: true },
      now: () => clock,
    });
    await started.store.setExpiry(started.id, clock + 60_000);

    // With the expiry still ahead the token runs its call like any other.
    const working = await callTool(started.port, started.secret, "moderate_ban", { messageId: "msg-1" });
    expect(clientText(working.body)).toContain("\"ok\":true");
    expect(moderate).toHaveBeenCalledTimes(1);

    // The expiry passes while the next dialog is open. Allow then refuses the call the way a revoked grant does, and nothing is dispatched.
    passes = 120_000;
    const reply = await callTool(started.port, started.secret, "moderate_ban", { messageId: "msg-1" });
    expect(reply.status).toBe(200);
    expect(clientText(reply.body)).toBe("Tool moderate_ban not found");
    expect(moderate).toHaveBeenCalledTimes(1);
    const refusal = started.audit.recent()[0];
    expect(refusal).toMatchObject({ tool: "moderate_ban", result: "error", confirm: "allowed" });
    expect(refusal?.summary).toContain("withdrawn before the call ran");

    // Once the clock is past the expiry, a request with this secret is refused at the door and no dialog opens.
    const refused = await callTool(started.port, started.secret, "moderate_ban", { messageId: "msg-1" });
    expect(refused.status).toBe(401);
    expect(refused.body).toEqual({});
    expect(dialogs).toBe(2);
    expect(moderate).toHaveBeenCalledTimes(1);
  });

  it("refuses a batch body with 400 and no desk calls, then still serves singles", async () => {
    const moderate = vi.fn(async () => ({}));
    const started = await start({
      read: desk({ moderate }),
      confirm: async () => "allow",
      grants: { moderation: true, channel: true, deletes: true, ask: true },
    });
    const batch = JSON.stringify([1, 2, 3, 4, 5].map((id) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "moderate_ban", arguments: { messageId: "msg-1" } },
    })));

    const refused = await raw(started.port, mcpHeaders(started.secret), batch);
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({});
    expect(moderate).not.toHaveBeenCalled();
    // A batch refusal is a counted summary, not one row per entry (#619).
    expect(started.audit.recent().map((entry) => entry.tool)).toEqual(["batch_refused"]);

    const single = await callTool(started.port, started.secret, "moderate_ban", { messageId: "msg-1" });
    expect(single.status).toBe(200);
    expect(clientText(single.body)).toContain("\"ok\":true");
    expect(moderate).toHaveBeenCalledTimes(1);
  });
});
