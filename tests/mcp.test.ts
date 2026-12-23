import fs from "node:fs";
import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { expectPrivateMode } from "./expect-mode";
import { createMcpRouteHandler, syncMcpRoute, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore, digestSecret, tokenAccepted } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { redactActions, redactBot, redactLiveValues, redactTts } from "../src/shared/mcp-tools";
import { tempDir } from "./helpers/tmp";

const SECRET_A = "secret-a-not-a-real-token-value";
const SECRET_B = "secret-b-not-a-real-token-value";

function desk(over: Partial<McpReadDesk> = {}): McpReadDesk {
  return {
    status: async () => ({
      platforms: {
        twitch: { enabled: true, loggedIn: true, login: "ace", live: false, userId: "should-drop" },
        youtube: { enabled: false, loggedIn: false, login: null, live: false },
        kick: { enabled: false, loggedIn: false, login: null, live: false },
      },
      obs: { connected: false },
      bot: { placement: "in-process" },
    }),
    liveValues: async () => ({ "twitch.title": "hello https://evil.example/a there" }),
    events: async () => [],
    chat: async () => [],
    layouts: async () => ({ activeId: "lay-1", layouts: [{ id: "lay-1", name: "Main" }], scenes: { map: [] } }),
    actions: async () => ({
      rules: [{
        id: "rule-1",
        name: "Thanks",
        enabled: true,
        kinds: ["follow"],
        steps: [
          { type: "webhook", url: "https://hooks.example/secret" },
          { type: "chat", text: "welcome in" },
        ],
      }],
    }),
    redeems: async () => [],
    soundTimers: async () => [{ id: "timer-1", name: "Horn", enabled: true, delayMs: 60000, files: [{ path: "/tmp/horn.wav" }] }],
    tts: async () => ({ mode: "builtin", paused: false, queueLength: 0 }),
    bot: async () => ({ commands: [], timers: [], hooks: [{ url: "https://hooks.example/bot" }] }),
    audit: async () => [{ secret: SECRET_A }],
    ...over,
  };
}

async function raw(port: number, options: { method?: string; path?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: options.method ?? "POST",
      path: options.path ?? "/mcp",
      headers: options.headers,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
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

function toolNames(body: unknown): string[] {
  const result = (body as { result?: { tools?: { name?: string }[] } }).result;
  return (result?.tools ?? []).map((tool) => tool.name ?? "");
}

function toolText(body: unknown): string {
  const result = body as { result?: { content?: { text?: string }[]; isError?: boolean } };
  return result.result?.content?.[0]?.text ?? JSON.stringify(body);
}

function mcpHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

async function rpc(port: number, token: string, method: string, params: unknown = {}): Promise<{ status: number; body: unknown }> {
  const response = await raw(port, {
    headers: mcpHeaders(token),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: response.status, body: parseMcpBody(response.body) };
}

describe("mcp tokens", () => {
  it("stores a digest, shows the secret once, and stops matching after revoke", async () => {
    const dir = tempDir("cleric-mcp-");
    const store = new McpStore(dir);
    expect(store.state()).toEqual({ enabled: false, tokens: [] });
    const created = await store.create("Cursor");
    const file = fs.readFileSync(store.file, "utf8");
    expect(file).not.toContain(created.secret);
    expect(file).toContain(digestSecret(created.secret));
    expectPrivateMode(store.file, 0o600);
    const saved = JSON.parse(file) as { tokens: { grants: Record<string, boolean>; optOut: Record<string, boolean> }[] };
    expect(saved.tokens[0]?.grants).toEqual({ moderation: false, channel: false, deletes: false, ask: false });
    expect(saved.tokens[0]?.optOut).toEqual({ actWithoutAsking: false, moderation: false, channel: false, deletes: false });
    expect(tokenAccepted(created.secret, store.records())).toBe(true);
    expect(tokenAccepted("", store.records())).toBe(false);
    expect(tokenAccepted("wrong", store.records())).toBe(false);
    const id = created.state.tokens[0]?.id ?? "";
    await store.revoke(id);
    expect(tokenAccepted(created.secret, store.records())).toBe(false);
    expect(fs.readFileSync(store.file, "utf8")).not.toContain(created.secret);
  });

  it("turns the finer opt-outs on with Act without asking and keeps the secret out of the public state", async () => {
    const dir = tempDir("cleric-mcp-flags-");
    const store = new McpStore(dir);
    const created = await store.create("Cursor");
    const id = created.state.tokens[0]?.id ?? "";
    const asking = await store.setOptOut(id, { actWithoutAsking: true });
    expect(asking.tokens[0]?.optOut).toEqual({
      actWithoutAsking: true,
      moderation: true,
      channel: true,
      deletes: true,
    });
    expect(asking.tokens[0]?.grants.moderation).toBe(false);
    const one = await store.setOptOut(id, { actWithoutAsking: false, moderation: true });
    expect(one.tokens[0]?.optOut).toEqual({
      actWithoutAsking: false,
      moderation: true,
      channel: false,
      deletes: false,
    });
    const restored = await store.setOptOut(id, { actWithoutAsking: true });
    expect(restored.tokens[0]?.optOut.actWithoutAsking).toBe(true);
    const dropped = await store.setOptOut(id, { moderation: false });
    expect(dropped.tokens[0]?.optOut).toEqual({
      actWithoutAsking: false,
      moderation: false,
      channel: true,
      deletes: true,
    });
    const granted = await store.setGrants(id, { channel: true });
    expect(granted.tokens[0]?.grants).toEqual({ moderation: false, channel: true, deletes: false, ask: false });
    const file = fs.readFileSync(store.file, "utf8");
    expect(file).not.toContain(created.secret);
    expect(JSON.stringify(granted)).not.toContain(created.secret);
  });
});

describe("mcp route", () => {
  const servers: OverlayServer[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.stop()));
  });

  it("answers 404 when the switch is off and does not listen on a second port", async () => {
    const listen = vi.spyOn(http.Server.prototype, "listen");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log);
    servers.push(server);
    const handler = createMcpRouteHandler({ desk: desk(), tokens: () => [], log, version: "0.19.1" });
    syncMcpRoute(server, false, handler);
    const port = await server.start(0);
    expect(listen).toHaveBeenCalledTimes(1);
    const response = await raw(port, { method: "GET", headers: mcpHeaders(SECRET_A) });
    expect(response.status).toBe(404);
    expect(response.body).toContain("Not found");
    listen.mockRestore();
  });

  it("refuses a non-loopback host and a null origin before the token is read", async () => {
    let reads = 0;
    const { port } = await start(desk(), () => {
      reads += 1;
      return [{ digest: digestSecret(SECRET_A) }];
    });
    const host = await raw(port, { headers: { ...mcpHeaders(SECRET_A), host: "example.com" } });
    const origin = await raw(port, { headers: { ...mcpHeaders(SECRET_A), origin: "null" } });
    expect(host.status).toBe(403);
    expect(origin.status).toBe(403);
    expect(reads).toBe(0);
  });

  it("returns the same 401 for a missing token, a wrong token, a query token, and a revoked digest", async () => {
    const dir = tempDir("cleric-mcp-auth-");
    const store = new McpStore(dir);
    await store.setEnabled(true);
    const created = await store.create("Cursor");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log);
    servers.push(server);
    syncMcpRoute(server, true, createMcpRouteHandler({
      desk: desk(),
      tokens: () => store.records(),
      log,
      version: "0.19.1",
    }));
    const port = await server.start(0);
    const missing = await raw(port, { headers: mcpHeaders(), body: "{}" });
    const wrong = await raw(port, { headers: mcpHeaders(SECRET_B), body: "{}" });
    const query = await raw(port, {
      path: `/mcp?token=${encodeURIComponent(created.secret)}`,
      headers: mcpHeaders(),
      body: "{}",
    });
    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(query.status).toBe(401);
    expect(missing.body).toBe(wrong.body);
    expect(query.body).toBe(missing.body);
    expect(JSON.parse(missing.body)).toEqual({});
    await store.revoke(created.state.tokens[0]?.id ?? "");
    const revoked = await raw(port, { headers: mcpHeaders(created.secret), body: "{}" });
    expect(revoked.status).toBe(401);
    expect(revoked.body).toBe(missing.body);
    const lines = log.lines.join("\n");
    expect(lines).not.toContain(created.secret);
    expect(lines).not.toContain(SECRET_B);
    expect(lines).not.toContain(digestSecret(created.secret));
    expect(lines).toContain("mcp auth refused");
  });

  it("lists read, local, and live tools and redacts live values, actions, and speech", async () => {
    const { port, token } = await start(desk({
      tts: async () => ({
        mode: "builtin",
        state: { paused: true, queue: [], pending: [], current: { text: "spoken secret line" } },
      }),
    }), undefined, true);
    const listed = await rpc(port, token, "tools/list");
    expect(listed.status).toBe(200);
    const names = toolNames(listed.body);
    expect(names).toEqual(expect.arrayContaining([
      "status_read",
      "live_values_read",
      "events_recent",
      "chat_recent",
      "layouts_list",
      "actions_list",
      "redeems_list",
      "sound_timers_list",
      "tts_status",
      "bot_state_read",
      "audit_recent",
    ]));
    expect(names).toEqual(expect.arrayContaining([
      "sound_timer_test",
      "tts_skip",
      "alert_skip",
      "alert_clear",
      "chat_send",
      "layout_show",
      "redeem_test",
      "action_trigger",
    ]));
    for (const hidden of ["moderate_ban", "moderate_delete", "stream_update", "redeem_delete", "ask_pending", "ask_reply"]) {
      expect(names).not.toContain(hidden);
    }
    const live = await rpc(port, token, "tools/call", { name: "live_values_read", arguments: {} });
    const liveText = toolText(live.body);
    expect(liveText).toContain("hello");
    expect(liveText).toContain("there");
    expect(liveText).not.toContain("https://evil.example");
    const actions = await rpc(port, token, "tools/call", { name: "actions_list", arguments: {} });
    const actionText = toolText(actions.body);
    expect(actionText).toContain("webhook");
    expect(actionText).toContain("chat");
    expect(actionText).not.toContain("https://hooks.example");
    expect(actionText).not.toContain("welcome in");
    const speech = await rpc(port, token, "tools/call", { name: "tts_status", arguments: {} });
    const speechText = toolText(speech.body);
    expect(speechText).toContain("paused");
    expect(speechText).not.toContain("spoken secret line");
    const audit = await rpc(port, token, "tools/call", { name: "audit_recent", arguments: {} });
    expect(toolText(audit.body)).toBe("[]");
    const opened = await raw(port, { method: "GET", headers: mcpHeaders() });
    expect(opened.status).toBe(401);
    const allowed = await raw(port, { method: "DELETE", headers: mcpHeaders(token) });
    expect(allowed.status).toBe(200);
  });

  it("refuses a body over 32 KiB before the desk is called", async () => {
    let reads = 0;
    const { port, token } = await start(desk({
      status: async () => {
        reads += 1;
        return {};
      },
    }));
    const response = await raw(port, {
      headers: mcpHeaders(token),
      body: `{"pad":"${"x".repeat(32 * 1024)}"}`,
    });
    expect(response.status).toBe(413);
    expect(reads).toBe(0);
  });

  async function start(
    read: McpReadDesk,
    tokens: (() => readonly { digest: string }[]) | undefined = undefined,
    enabled = true,
  ): Promise<{ port: number; token: string }> {
    const dir = tempDir("cleric-mcp-route-");
    const store = new McpStore(dir);
    if (enabled) await store.setEnabled(true);
    const created = await store.create("Cursor");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log);
    servers.push(server);
    syncMcpRoute(server, enabled, createMcpRouteHandler({
      desk: read,
      tokens: () => (tokens ? tokens() : store.records()),
      log,
      version: "0.19.1",
    }));
    const port = await server.start(0);
    return { port, token: created.secret };
  }
});

describe("mcp redaction", () => {
  it("drops a url from a title, a webhook url, speech text, and bot secrets", () => {
    expect(redactLiveValues({ "twitch.title": "watch https://evil.example/x now", "not.a.key": "nope" })["twitch.title"]).not.toContain("http");
    const actions = JSON.stringify(redactActions({
      rules: [{ id: "r", name: "n", enabled: true, kinds: ["tip"], steps: [{ type: "webhook", url: "https://hooks.example/a" }] }],
    }));
    expect(actions).toContain("webhook");
    expect(actions).not.toContain("hooks.example");
    const speech = JSON.stringify(redactTts({ mode: "external", state: { paused: false, queue: [{ text: "secret line" }], pending: [], current: null } }));
    expect(speech).not.toContain("secret line");
    expect(speech).toContain("external");
    const bot = JSON.stringify(redactBot({
      commands: [{ name: "hi", enabled: true, cooldownSec: 10, userCooldownSec: 20, response: "token-body" }],
      timers: [{ name: "soon", enabled: false, intervalSec: 30, messages: ["hidden"] }],
      hooks: [{ url: "https://hooks.example/hook" }],
      googleClientSecretSet: true,
    }));
    expect(bot).not.toContain("token-body");
    expect(bot).not.toContain("hooks.example");
    expect(bot).not.toContain("hidden");
  });
});
