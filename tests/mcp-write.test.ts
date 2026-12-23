import fs from "node:fs";
import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { McpService } from "../src/main/mcp-service";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";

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

function toolNames(body: unknown): string[] {
  const result = (body as { result?: { tools?: { name?: string }[] } }).result;
  return (result?.tools ?? []).map((tool) => tool.name ?? "");
}

async function raw(port: number, token: string, method: string, params: unknown = {}): Promise<{ status: number; body: unknown; retryAfter: string }> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: "POST",
      path: "/mcp",
      headers: mcpHeaders(token),
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          status: res.statusCode ?? 0,
          body: parseMcpBody(text),
          retryAfter: String(res.headers["retry-after"] ?? ""),
        });
      });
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
} = {}): Promise<{ port: number; token: string; store: McpStore; audit: McpAudit }> {
  const dir = tempDir("cleric-mcp-write-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log);
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: options.read ?? desk(),
    tokens: () => store.records(),
    log,
    version: "0.19.1",
    confirm: options.confirm,
    audit,
    confirmMs: options.confirmMs,
  }));
  const port = await server.start(0);
  return { port, token: created.secret, store, audit };
}

describe("mcp writes", () => {
  it("holds chat until Allow, and Deny or a timeout does not post", async () => {
    const chatSend = vi.fn(async () => ({ results: [{ platform: "twitch", posted: true, reason: "", sentText: "secret line" }] }));
    let answer: "allow" | "deny" | "hang" = "allow";
    const confirm = vi.fn<McpConfirmer>(async (prompt) => {
      if (answer === "hang") {
        return new Promise<"allow" | "deny">((resolve) => {
          prompt.signal.addEventListener("abort", () => resolve("deny"));
        });
      }
      return answer;
    });
    const started = await start({
      read: desk({ chatSend }),
      confirm,
      confirmMs: 30,
    });
    const embedded = await raw(started.port, started.token, "tools/call", {
      name: "chat_send",
      arguments: { text: "hello https://evil.example/a there", platforms: ["twitch"] },
    });
    expect(embedded.status).toBe(200);
    expect(toolText(embedded.body)).toBe("That call is refused.");
    expect(chatSend).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();

    const allowed = await raw(started.port, started.token, "tools/call", {
      name: "chat_send",
      arguments: { text: "hello there", platforms: ["twitch"] },
    });
    expect(allowed.status).toBe(200);
    expect(toolText(allowed.body)).toContain("\"posted\":true");
    expect(toolText(allowed.body)).not.toContain("secret line");
    expect(chatSend).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    const sentence = confirm.mock.calls[0]?.[0].sentence ?? "";
    expect(sentence).toBe("Cursor wants to post in chat: hello there");

    answer = "deny";
    const denied = await raw(started.port, started.token, "tools/call", {
      name: "chat_send",
      arguments: { text: "nope", platforms: ["twitch"] },
    });
    expect(toolText(denied.body)).toBe("denied");
    expect(chatSend).toHaveBeenCalledTimes(1);

    answer = "hang";
    const timed = await raw(started.port, started.token, "tools/call", {
      name: "chat_send",
      arguments: { text: "later", platforms: ["twitch"] },
    });
    expect(toolText(timed.body)).toBe("timed out");
    expect(chatSend).toHaveBeenCalledTimes(1);
  });

  it("skips the dialog when Act without asking is on and still confirms chat when only moderation is opted out", async () => {
    const chatSend = vi.fn(async () => ({ results: [{ platform: "twitch", posted: true, reason: "" }] }));
    const moderate = vi.fn(async () => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ chatSend, moderate }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setOptOut(id, { actWithoutAsking: true });
    const posted = await raw(started.port, started.token, "tools/call", {
      name: "chat_send",
      arguments: { text: "hello", platforms: ["twitch"] },
    });
    expect(toolText(posted.body)).toContain("\"posted\":true");
    expect(confirm).not.toHaveBeenCalled();
    expect(chatSend).toHaveBeenCalledTimes(1);
    const skipped = started.audit.recent()[0];
    expect(skipped?.confirm).toBe("skipped");
    expect(skipped?.tool).toBe("chat_send");
    expect(JSON.stringify(started.audit.recent())).not.toContain(started.token);

    await started.store.setOptOut(id, { actWithoutAsking: false, moderation: true });
    await started.store.setGrants(id, { moderation: true });
    const banned = await raw(started.port, started.token, "tools/call", {
      name: "moderate_ban",
      arguments: { messageId: "msg-1" },
    });
    expect(toolText(banned.body)).toContain("\"ok\":true");
    expect(moderate).toHaveBeenCalledWith({ action: "ban", messageId: "msg-1" });
    expect(confirm).not.toHaveBeenCalled();
    const held = await raw(started.port, started.token, "tools/call", {
      name: "chat_send",
      arguments: { text: "still asking", platforms: ["youtube"] },
    });
    expect(toolText(held.body)).toContain("\"posted\":true");
    expect(confirm).toHaveBeenCalledTimes(1);
    expectPrivateMode(started.audit.file, 0o600);
  });

  it("lists guarded tools only after the category grant and refuses the fifth guarded call", async () => {
    const moderate = vi.fn(async () => undefined);
    const started = await start({
      read: desk({ moderate }),
      confirm: async () => "allow",
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    const before = await raw(started.port, started.token, "tools/list");
    expect(toolNames(before.body)).not.toContain("moderate_ban");
    expect(toolNames(before.body)).not.toContain("stream_update");
    await started.store.setOptOut(id, { actWithoutAsking: true });
    const opted = await raw(started.port, started.token, "tools/list");
    expect(toolNames(opted.body)).not.toContain("moderate_ban");
    await started.store.setOptOut(id, { actWithoutAsking: false });
    await started.store.setGrants(id, { moderation: true });
    await started.store.setOptOut(id, { moderation: true });
    const after = await raw(started.port, started.token, "tools/list");
    const names = toolNames(after.body);
    expect(names).toEqual(expect.arrayContaining(["moderate_delete", "moderate_timeout", "moderate_ban", "moderate_unban"]));
    expect(names).not.toContain("stream_update");
    for (let i = 0; i < 4; i += 1) {
      const response = await raw(started.port, started.token, "tools/call", {
        name: "moderate_timeout",
        arguments: { messageId: "msg-1", seconds: 600 },
      });
      expect(response.status).toBe(200);
      expect(toolText(response.body)).toContain("\"ok\":true");
    }
    expect(moderate).toHaveBeenCalledTimes(4);
    const blocked = await raw(started.port, started.token, "tools/call", {
      name: "moderate_timeout",
      arguments: { messageId: "msg-1", seconds: 600 },
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.retryAfter)).toBeGreaterThan(0);
    expect(moderate).toHaveBeenCalledTimes(4);
    expect(started.audit.recent().some((entry) => entry.summary === "rate limit")).toBe(true);
  });

  it("refuses a second guarded call while one is still running", async () => {
    let release: (() => void) | undefined;
    const moderate = vi.fn(() => new Promise<void>((resolve) => {
      release = resolve;
    }));
    const started = await start({
      read: desk({ moderate }),
      confirm: async () => "allow",
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { moderation: true });
    await started.store.setOptOut(id, { moderation: true });
    const first = raw(started.port, started.token, "tools/call", {
      name: "moderate_ban",
      arguments: { messageId: "msg-1" },
    });
    await vi.waitFor(() => expect(moderate).toHaveBeenCalledTimes(1));
    const second = await raw(started.port, started.token, "tools/call", {
      name: "moderate_delete",
      arguments: { messageId: "msg-1" },
    });
    expect(toolText(second.body)).toBe("another moderation call is in progress.");
    expect(moderate).toHaveBeenCalledTimes(1);
    release?.();
    await first;
  });

  it("does not touch OBS when showing a layout, and rejects an action body that includes a URL", async () => {
    const request = vi.fn(async () => ({ ok: true }));
    const layoutShow = vi.fn(async () => ({ showingId: "lay-1", path: "/tmp/layout.json" }));
    const actionTrigger = vi.fn(async () => "posted");
    const started = await start({
      read: desk({ layoutShow, actionTrigger, obs: { request } }),
      confirm: async () => "allow",
    });
    const shown = await raw(started.port, started.token, "tools/call", {
      name: "layout_show",
      arguments: { layoutId: "lay-1" },
    });
    expect(toolText(shown.body)).toContain("lay-1");
    expect(toolText(shown.body)).not.toContain("/tmp/layout.json");
    expect(layoutShow).toHaveBeenCalledWith("lay-1");
    expect(request).not.toHaveBeenCalled();
    const refused = await raw(started.port, started.token, "tools/call", {
      name: "action_trigger",
      arguments: { ruleId: "rule-1", url: "https://hooks.example/secret" },
    });
    expect(toolText(refused.body)).toBe("That call is refused.");
    expect(actionTrigger).not.toHaveBeenCalled();
    const scene = await raw(started.port, started.token, "tools/call", {
      name: "SetCurrentProgramScene",
      arguments: { sceneName: "Live" },
    });
    expect(toolText(scene.body)).toBe("That call is refused.");
    expect(request).not.toHaveBeenCalled();
  });

  it("forwards a live call through the desk service", async () => {
    const dir = tempDir("cleric-mcp-service-");
    const chatSend = vi.fn(async () => ({ results: [{ platform: "twitch", posted: true, reason: "", sentText: "secret line" }] }));
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log);
    servers.push(server);
    const service = new McpService({
      dir,
      log,
      server,
      version: "0.19.1",
      desk: () => desk({ chatSend }),
      confirm: async () => "allow",
    });
    await service.setEnabled(true);
    const created = await service.generate("Cursor");
    const port = await server.start(0);
    const response = await raw(port, created.secret, "tools/call", {
      name: "chat_send",
      arguments: { text: "hello", platforms: ["twitch"] },
    });
    expect(response.status).toBe(200);
    expect(toolText(response.body)).toContain("\"posted\":true");
    expect(toolText(response.body)).not.toContain("secret line");
    expect(chatSend).toHaveBeenCalledWith("hello", ["twitch"]);
  });

  it("names the resolved rule and redeem in the confirm sentence", async () => {
    const actionTrigger = vi.fn(async () => "posted");
    const redeemTest = vi.fn(async () => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({
        actions: async () => ({
          rules: [
            { id: "rule-1", name: "Raid thanks", enabled: true, kinds: ["raid"], steps: [{ type: "webhook" }, { type: "chat" }] },
          ],
        }),
        redeems: async () => [{ id: "reward-1", title: "Horn blast", cost: 100, enabledOnTwitch: true, mapping: { action: "sound" } }],
        actionTrigger,
        redeemTest,
      }),
      confirm,
    });
    await raw(started.port, started.token, "tools/call", { name: "action_trigger", arguments: { ruleId: "rule-1" } });
    await raw(started.port, started.token, "tools/call", { name: "redeem_test", arguments: { rewardId: "reward-1" } });
    const sentences = confirm.mock.calls.map((call) => call[0].sentence);
    expect(sentences).toEqual([
      "Cursor wants to run saved action \"Raid thanks\" (steps: webhook, chat).",
      "Cursor wants to test channel redeem \"Horn blast\".",
    ]);
    expect(actionTrigger).toHaveBeenCalledWith("rule-1");
    expect(redeemTest).toHaveBeenCalledWith("reward-1");
  });

  it("strips format characters from the moderation target and names the message when none resolves", async () => {
    const moderate = vi.fn(async () => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    let targetName = "@Bad\u202eName\u200b";
    const started = await start({
      read: desk({
        chat: async () => [{ id: "msg-1", platform: "twitch", displayName: "Bad", text: "bad words here", timestamp: 1 }],
        messageTarget: async () => targetName,
        moderate,
      }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { moderation: true });

    await raw(started.port, started.token, "tools/call", { name: "moderate_ban", arguments: { messageId: "msg-1" } });
    const first = confirm.mock.calls[0]?.[0].sentence ?? "";
    expect(first).not.toMatch(/\p{Cf}/u);
    expect(first).toBe("Cursor wants to ban @BadName for: \"bad words here\".");

    targetName = "";
    await raw(started.port, started.token, "tools/call", { name: "moderate_ban", arguments: { messageId: "msg-1" } });
    const second = confirm.mock.calls[1]?.[0].sentence ?? "";
    expect(second).toBe("Cursor wants to ban the author of message msg-1 for: \"bad words here\".");
    expect(second).not.toContain("that message");
    expect(moderate).toHaveBeenCalledTimes(2);
  });

  it("runs a local skip without a dialog and records it", async () => {
    const ttsSkip = vi.fn(async () => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => "deny");
    const started = await start({ read: desk({ ttsSkip }), confirm });
    const response = await raw(started.port, started.token, "tools/call", { name: "tts_skip", arguments: {} });
    expect(toolText(response.body)).toContain("\"ok\":true");
    expect(ttsSkip).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "tts_skip", result: "ok", confirm: "none" });
    expect(fs.readFileSync(started.audit.file, "utf8")).not.toContain(started.token);
  });
});
