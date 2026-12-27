import fs from "node:fs";
import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { McpService } from "../src/main/mcp-service";
import { createMcpRouteHandler, mediaIdForPath, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { defaultAlertsFile } from "../src/shared/alerts";
import { normalizeOverlayLayout } from "../src/shared/overlay-layout";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";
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
    unbanRequests: async () => [],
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
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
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

  it("speaks a saved voice only after Allow, and refuses an unknown name before the dialog", async () => {
    const ttsSpeak = vi.fn(async () => ({ ok: true }));
    const tts = vi.fn(async () => ({
      characters: {
        voices: [
          { id: "aria", label: "Aria", status: "ready" },
          { id: "gone", label: "Gone", status: "missing" },
        ],
      },
    }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ tts, ttsSpeak }), confirm });

    const allowed = await raw(started.port, started.token, "tools/call", {
      name: "tts_speak",
      arguments: { text: "Welcome back, everyone.", name: "aria" },
    });
    expect(toolText(allowed.body)).toContain("\"ok\":true");
    expect(ttsSpeak).toHaveBeenCalledWith("Welcome back, everyone.", "aria");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0].sentence)
      .toBe("Cursor wants to speak aloud in the saved voice \"Aria\": \"Welcome back, everyone.\"");
    expect(started.audit.recent()[0]).toMatchObject({
      tool: "tts_speak",
      result: "ok",
      confirm: "allowed",
      args: { tool: "tts_speak", text: "Welcome back, everyone.", name: "aria" },
    });

    const unknown = await raw(started.port, started.token, "tools/call", {
      name: "tts_speak",
      arguments: { text: "Not this one.", name: "Nobody" },
    });
    expect(toolText(unknown.body)).toBe("There is no saved voice named \"Nobody\". Saved voices: \"Aria\".");
    expect(ttsSpeak).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(started.audit.recent()[0]).toMatchObject({ tool: "tts_speak", result: "error", confirm: "none" });
    expect(started.audit.recent()[0]?.summary).toContain("Saved voices: \"Aria\"");
  });

  it("does not speak a denied line", async () => {
    const ttsSpeak = vi.fn(async () => ({ ok: true }));
    const confirm = vi.fn<McpConfirmer>(async () => "deny");
    const started = await start({ read: desk({ ttsSpeak }), confirm });
    const denied = await raw(started.port, started.token, "tools/call", {
      name: "tts_speak",
      arguments: { text: "Not today." },
    });
    expect(toolText(denied.body)).toBe("denied");
    expect(ttsSpeak).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "tts_speak", result: "denied", confirm: "denied" });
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

  it("turns Shield Mode on only after Allow, with the exact boolean, and reports the state Twitch left", async () => {
    let shield = { active: false, moderatorName: "", lastActivatedAt: null as number | null };
    const shieldSet = vi.fn(async (active: boolean) => {
      shield = active
        ? { active: true, moderatorName: "Cool Mod", lastActivatedAt: Date.UTC(2026, 11, 23, 12, 0, 0) }
        : { active: false, moderatorName: shield.moderatorName, lastActivatedAt: shield.lastActivatedAt };
      return shield;
    });
    let answer: "allow" | "deny" = "deny";
    const confirm = vi.fn<McpConfirmer>(async () => answer);
    const started = await start({ read: desk({ shieldMode: async () => shield, shieldSet }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { moderation: true });

    const denied = await raw(started.port, started.token, "tools/call", {
      name: "shield_set",
      arguments: { active: true },
    });
    expect(toolText(denied.body)).toBe("denied");
    expect(shieldSet).not.toHaveBeenCalled();
    expect(shield.active).toBe(false);
    expect(started.audit.recent()[0]).toMatchObject({ tool: "shield_set", result: "denied", confirm: "denied" });

    answer = "allow";
    const allowed = await raw(started.port, started.token, "tools/call", {
      name: "shield_set",
      arguments: { active: true },
    });
    const text = toolText(allowed.body);
    expect(text).toContain("\"ok\":true");
    expect(text).toContain("\"active\":true");
    expect(text).toContain("\"moderatorName\":\"Cool Mod\"");
    expect(text).toContain("\"lastActivatedAt\":1798027200000");
    expect(text).not.toContain("/tmp");
    expect(shieldSet).toHaveBeenCalledTimes(1);
    expect(shieldSet).toHaveBeenCalledWith(true);
    expect(confirm.mock.calls[1]?.[0].sentence)
      .toBe("Cursor wants to turn Shield Mode on, so chat switches to your stricter Shield rules right away.");

    const refused = await raw(started.port, started.token, "tools/call", {
      name: "shield_set",
      arguments: { active: false, extra: true },
    });
    expect(toolText(refused.body)).toBe("That call is refused.");
    expect(shieldSet).toHaveBeenCalledTimes(1);
    expect(shield.active).toBe(true);
  });

  it("starts a poll only after Allow, with the exact draft, and never calls the desk start on Deny", async () => {
    const pollsStart = vi.fn(async (draft: { question: string; options: string[]; durationSec: number }) => ({ ...draft }));
    let answer: "allow" | "deny" = "deny";
    const confirm = vi.fn<McpConfirmer>(async () => answer);
    const started = await start({ read: desk({ pollsStart }), confirm });
    const draft = { question: "Best snack?", options: ["Pizza", "Tacos"], durationSec: 60 };

    const denied = await raw(started.port, started.token, "tools/call", { name: "polls_start", arguments: draft });
    expect(toolText(denied.body)).toBe("denied");
    expect(pollsStart).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to start a poll: \"Best snack?\".");
    expect(started.audit.recent()[0]).toMatchObject({ tool: "polls_start", result: "denied", confirm: "denied" });

    answer = "allow";
    const allowed = await raw(started.port, started.token, "tools/call", { name: "polls_start", arguments: draft });
    expect(toolText(allowed.body)).toContain("\"ok\":true");
    expect(pollsStart).toHaveBeenCalledTimes(1);
    expect(pollsStart).toHaveBeenCalledWith(draft);
    expect(started.audit.recent()[0]).toMatchObject({
      tool: "polls_start",
      result: "ok",
      confirm: "allowed",
      args: { tool: "polls_start", draft },
    });

    const refused = await raw(started.port, started.token, "tools/call", {
      name: "polls_start",
      arguments: { ...draft, extra: true },
    });
    expect(toolText(refused.body)).toBe("That call is refused.");
    expect(pollsStart).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("denies a second live poll action before the desk hears it, naming the running poll", async () => {
    const pollsCancel = vi.fn(async () => ({ ok: true }));
    const confirm = vi.fn<McpConfirmer>(async () => "deny");
    const started = await start({
      read: desk({
        polls: async () => ({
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
            options: [
              { letter: "A", text: "Pizza", votes: 2, percent: 67, leading: true },
              { letter: "B", text: "Tacos", votes: 1, percent: 33, leading: false },
            ],
            total: 3,
            winnerLetters: ["A"],
            tie: false,
          },
          history: [],
        }),
        pollsCancel,
      }),
      confirm,
    });
    const denied = await raw(started.port, started.token, "tools/call", { name: "polls_cancel", arguments: {} });
    expect(toolText(denied.body)).toBe("denied");
    expect(pollsCancel).not.toHaveBeenCalled();
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to cancel the poll \"Best snack?\".");
  });

  it("lists the poll tools by class and hides the graph style until the Settings grant", async () => {
    const started = await start();
    const before = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(before).toEqual(expect.arrayContaining([
      "polls_state",
      "polls_start",
      "polls_end",
      "polls_cancel",
      "polls_rerun",
      "polls_announce",
      "polls_graph_show",
    ]));
    expect(before).not.toContain("polls_graph_style");
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { settings: true });
    const after = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(after).toContain("polls_graph_style");
    expect(after).not.toContain("moderate_ban");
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
    expect(toolNames(before.body)).not.toContain("shield_set");
    expect(toolNames(before.body)).not.toContain("stream_update");
    await started.store.setOptOut(id, { actWithoutAsking: true });
    const opted = await raw(started.port, started.token, "tools/list");
    expect(toolNames(opted.body)).not.toContain("moderate_ban");
    await started.store.setOptOut(id, { actWithoutAsking: false });
    await started.store.setGrants(id, { moderation: true });
    await started.store.setOptOut(id, { moderation: true });
    const after = await raw(started.port, started.token, "tools/list");
    const names = toolNames(after.body);
    expect(names).toEqual(expect.arrayContaining(["moderate_delete", "moderate_timeout", "moderate_ban", "moderate_unban", "shield_set"]));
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
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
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

  it("pauses and resumes the queue without a dialog and records them like tts_skip", async () => {
    const ttsPause = vi.fn(async () => undefined);
    const ttsResume = vi.fn(async () => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => "deny");
    const started = await start({ read: desk({ ttsPause, ttsResume }), confirm });

    const paused = await raw(started.port, started.token, "tools/call", { name: "tts_pause", arguments: {} });
    const resumed = await raw(started.port, started.token, "tools/call", { name: "tts_resume", arguments: {} });
    expect(toolText(paused.body)).toContain("\"ok\":true");
    expect(toolText(resumed.body)).toContain("\"ok\":true");
    expect(ttsPause).toHaveBeenCalledTimes(1);
    expect(ttsResume).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(started.audit.recent().slice(0, 2).map((entry) => [entry.tool, entry.result, entry.confirm])).toEqual([
      ["tts_resume", "ok", "none"],
      ["tts_pause", "ok", "none"],
    ]);
    const extra = await raw(started.port, started.token, "tools/call", { name: "tts_pause", arguments: { extra: true } });
    expect(toolText(extra.body)).toBe("That call is refused.");
    expect(ttsPause).toHaveBeenCalledTimes(1);
  });

  it("marks a highlight without a dialog and names the session start, with no path", async () => {
    const startedAt = Date.UTC(2026, 11, 23, 12, 0, 0);
    const highlightsMarker = vi.fn(async () => ({ recording: true, startedAt }));
    const confirm = vi.fn<McpConfirmer>(async () => "deny");
    const started = await start({ read: desk({ highlightsMarker }), confirm });
    const response = await raw(started.port, started.token, "tools/call", { name: "highlights_marker", arguments: {} });
    const text = toolText(response.body);
    expect(text).toContain("\"marked\":true");
    expect(text).toContain("\"sessionStartedAt\":\"2026-12-23T12:00:00.000Z\"");
    expect(text).not.toContain("highlights/");
    expect(highlightsMarker).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({
      tool: "highlights_marker",
      result: "ok",
      confirm: "none",
      args: { tool: "highlights_marker" },
    });
  });

  it("answers a marker with a real error, and audits it, when no recording is open", async () => {
    const highlightsMarker = vi.fn(async () => ({ recording: false, startedAt: null }));
    const started = await start({ read: desk({ highlightsMarker }) });
    const response = await raw(started.port, started.token, "tools/call", { name: "highlights_marker", arguments: {} });
    expect(toolText(response.body)).toContain("No live session");
    expect((response.body as { result?: { isError?: boolean } }).result?.isError).toBe(true);
    expect(started.audit.recent()[0]).toMatchObject({
      tool: "highlights_marker",
      summary: "Cursor wants to mark a highlight in the live session.",
      result: "error",
      confirm: "none",
      error: "No live session is open (not streaming or recording), so there is nothing to mark.",
    });
  });
});

/**
 * A confirmer built the way the desk's is: one dialog at a time, a call that
 * arrives while one is showing waits its turn, and each dialog reports the
 * moment it is shown. The test answers each dialog when it chooses, by its
 * place in the queue. A call that is given up while it waits its turn, or at
 * its own dialog before it is answered, is never shown or never runs, as on
 * the desk.
 */
function deskLikeConfirmer() {
  /** When each call reached the confirmer, in arrival order. */
  const arrived: number[] = [];
  /** When each dialog was shown, in the order they were shown. */
  const shown: number[] = [];
  /** One per call, resolved when that call is answered or given up, whether or not its dialog was ever shown. */
  const settled: Promise<void>[] = [];
  const answers: Array<(answer: "allow" | "deny") => void> = [];
  let aborted = 0;
  const confirm = vi.fn<McpConfirmer>(async (prompt) => {
    const place = arrived.push(Date.now()) - 1;
    // This call waits behind every call that arrived before it, shown or still waiting, and is shown only once those are done.
    const ahead = settled.slice(0, place);
    let endTurn: () => void = () => undefined;
    settled.push(new Promise<void>((resolve) => {
      endTurn = resolve;
    }));
    try {
      if (ahead.length > 0) await Promise.all(ahead);
      if (prompt.signal.aborted) {
        aborted += 1;
        return "deny";
      }
      prompt.presented?.();
      shown.push(Date.now());
      return await new Promise<"allow" | "deny">((resolve) => {
        let answered = false;
        answers[place] = (answer) => {
          answered = true;
          resolve(answer);
        };
        // Every settled wait is aborted once it settles, an answered one too. Only an abort before the answer gave this call up.
        prompt.signal.addEventListener("abort", () => {
          if (answered) return;
          aborted += 1;
          resolve("deny");
        });
      });
    } finally {
      endTurn();
    }
  });
  return {
    confirm,
    arrived,
    shown,
    answer: (dialog: number, value: "allow" | "deny") => answers[dialog - 1]?.(value),
    aborts: () => aborted,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("confirm clock from presentation", () => {
  /**
   * Two chat calls through a desk-like confirmer, the second arriving just
   * after the first. Each dialog is answered later, when the test chooses.
   * `confirmMs` is one window.
   */
  async function queuedPair(confirmMs: number) {
    const chatSend = vi.fn(async () => ({ results: [{ platform: "twitch", posted: true, reason: "" }] }));
    const deskConfirmer = deskLikeConfirmer();
    const started = await start({ read: desk({ chatSend }), confirm: deskConfirmer.confirm, confirmMs });
    const call = (text: string) => raw(started.port, started.token, "tools/call", { name: "chat_send", arguments: { text, platforms: ["twitch"] } });
    const first = call("first");
    await vi.waitFor(() => expect(deskConfirmer.confirm).toHaveBeenCalledTimes(1), { interval: 5 });
    const second = call("second");
    await vi.waitFor(() => expect(deskConfirmer.confirm).toHaveBeenCalledTimes(2), { interval: 5 });
    let secondDone = false;
    void second.then(() => {
      secondDone = true;
    }, () => undefined);
    return { ...deskConfirmer, started, chatSend, first, second, secondSettled: () => secondDone };
  }

  it("gives a call that waited behind another dialog its whole window once that dialog is its own", async () => {
    const confirmMs = 3_000;
    const run = await queuedPair(confirmMs);

    // The first dialog is answered after four fifths of a window has gone by since the second call arrived, well inside the first dialog's own window.
    await sleep(confirmMs * 0.8);
    expect(run.secondSettled()).toBe(false);
    run.answer(1, "allow");
    const firstReply = await run.first;
    expect(firstReply.status).toBe(200);
    expect(toolText(firstReply.body)).toContain("\"posted\":true");
    await vi.waitFor(() => expect(run.shown).toHaveLength(2), { interval: 5 });
    expect(run.arrived[1]).toBeGreaterThan(run.arrived[0] ?? 0);
    expect(run.shown[1]).toBeGreaterThanOrEqual(run.arrived[1] ?? 0);
    // The second call had waited most of a window by the time its dialog was shown.
    expect((run.shown[1] ?? 0) - (run.arrived[1] ?? 0)).toBeGreaterThan(confirmMs * 0.5);

    // Half a window after it was shown, it is still waiting. A clock that ran from its arrival would have run out three tenths of a window ago.
    await sleep(confirmMs * 0.5);
    expect(run.secondSettled()).toBe(false);
    expect(run.aborts()).toBe(0);
    expect(run.chatSend).toHaveBeenCalledTimes(1);

    // Answered inside its own window, it runs.
    run.answer(2, "allow");
    const reply = await run.second;
    expect(reply.status).toBe(200);
    expect(toolText(reply.body)).toContain("\"posted\":true");
    expect(run.chatSend).toHaveBeenCalledTimes(2);
    expect(run.chatSend).toHaveBeenLastCalledWith("second", ["twitch"]);
    expect(run.started.audit.recent().map((entry) => [entry.result, entry.confirm])).toEqual([["ok", "allowed"], ["ok", "allowed"]]);
  });

  it("records the answer a queued call gets after a clock from its arrival would have run out", async () => {
    const confirmMs = 3_000;
    const run = await queuedPair(confirmMs);
    await sleep(confirmMs * 0.8);
    run.answer(1, "deny");
    expect(toolText((await run.first).body)).toBe("denied");
    await vi.waitFor(() => expect(run.shown).toHaveLength(2), { interval: 5 });
    await sleep(confirmMs * 0.5);
    // Nothing timed this call out while it waited: its dialog is still open, and only the answer closes it.
    expect(run.aborts()).toBe(0);
    run.answer(2, "deny");
    expect(toolText((await run.second).body)).toBe("denied");
    // Each record shows its own dialog's answer. Neither is a timeout.
    const recent = run.started.audit.recent();
    expect(recent.map((entry) => [entry.args && "text" in entry.args ? entry.args.text : "", entry.result, entry.confirm])).toEqual([
      ["second", "denied", "denied"],
      ["first", "denied", "denied"],
    ]);
    expect(run.chatSend).not.toHaveBeenCalled();
  });

  it("gives a call that waited behind two dialogs its whole window once it is the one being shown", async () => {
    const confirmMs = 3_000;
    const chatSend = vi.fn(async () => ({ results: [{ platform: "twitch", posted: true, reason: "" }] }));
    const deskConfirmer = deskLikeConfirmer();
    const started = await start({ read: desk({ chatSend }), confirm: deskConfirmer.confirm, confirmMs });
    const call = (text: string) => raw(started.port, started.token, "tools/call", { name: "chat_send", arguments: { text, platforms: ["twitch"] } });
    const replies = ["first", "second", "third"].map(call);
    let thirdSettled = false;
    void replies[2]?.then(() => {
      thirdSettled = true;
    }, () => undefined);
    await vi.waitFor(() => expect(deskConfirmer.arrived).toHaveLength(3), { interval: 5 });
    expect(deskConfirmer.shown).toHaveLength(1);

    // Each dialog ahead of the third is answered after four fifths of a window, inside its own window.
    await sleep(confirmMs * 0.8);
    deskConfirmer.answer(1, "allow");
    expect(toolText((await replies[0])?.body)).toContain("\"posted\":true");
    await vi.waitFor(() => expect(deskConfirmer.shown).toHaveLength(2), { interval: 5 });
    await sleep(confirmMs * 0.8);
    deskConfirmer.answer(2, "allow");
    expect(toolText((await replies[1])?.body)).toContain("\"posted\":true");
    await vi.waitFor(() => expect(deskConfirmer.shown).toHaveLength(3), { interval: 5 });
    expect(thirdSettled).toBe(false);
    // The third call is shown only now, after waiting more than a whole window. A clock from its arrival would have run out while it was still behind the second dialog.
    expect((deskConfirmer.shown[2] ?? 0) - (deskConfirmer.arrived[2] ?? 0)).toBeGreaterThan(confirmMs);

    // Half a window after it was shown, it is still waiting on its own dialog, and nobody has given the call up.
    await sleep(confirmMs * 0.5);
    expect(thirdSettled).toBe(false);
    expect(deskConfirmer.aborts()).toBe(0);
    expect(chatSend).toHaveBeenCalledTimes(2);

    // Answered inside its own window, it runs.
    deskConfirmer.answer(3, "allow");
    const reply = await replies[2];
    expect(toolText(reply?.body)).toContain("\"posted\":true");
    expect(chatSend).toHaveBeenLastCalledWith("third", ["twitch"]);
    expect(chatSend).toHaveBeenCalledTimes(3);
    expect(started.audit.recent().map((entry) => [entry.result, entry.confirm])).toEqual([
      ["ok", "allowed"],
      ["ok", "allowed"],
      ["ok", "allowed"],
    ]);
  });

  it("still times out a dialog that was shown and never answered, and denies the call", async () => {
    const chatSend = vi.fn(async () => ({ results: [{ platform: "twitch", posted: true, reason: "" }] }));
    let shownAt = 0;
    const confirm = vi.fn<McpConfirmer>(async (prompt) => {
      shownAt = Date.now();
      prompt.presented?.();
      return new Promise<"allow" | "deny">((resolve) => {
        prompt.signal.addEventListener("abort", () => resolve("deny"));
      });
    });
    const confirmMs = 120;
    const started = await start({ read: desk({ chatSend }), confirm, confirmMs });
    const reply = await raw(started.port, started.token, "tools/call", { name: "chat_send", arguments: { text: "later", platforms: ["twitch"] } });
    expect(toolText(reply.body)).toBe("timed out");
    // A full window after the dialog was shown, and no sooner.
    expect(Date.now() - shownAt).toBeGreaterThanOrEqual(confirmMs);
    expect(chatSend).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "chat_send", result: "timed out", confirm: "timed out" });
  });

  it("stops a confirmer that never reports a presentation and never answers at the backstop, ten windows from the arrival", async () => {
    const chatSend = vi.fn(async () => ({ results: [{ platform: "twitch", posted: true, reason: "" }] }));
    const confirm = vi.fn<McpConfirmer>(async (prompt) => {
      return new Promise<"allow" | "deny">((resolve) => {
        prompt.signal.addEventListener("abort", () => resolve("deny"));
      });
    });
    const confirmMs = 40;
    const started = await start({ read: desk({ chatSend }), confirm, confirmMs });
    const sentAt = Date.now();
    const reply = await raw(started.port, started.token, "tools/call", { name: "chat_send", arguments: { text: "later", platforms: ["twitch"] } });
    expect(toolText(reply.body)).toBe("timed out");
    // No presentation ever started the confirm clock, so one window would have been too soon. The call is given up ten windows after it arrived, and the backstop is what ended the wait: nothing restarted it.
    const waited = Date.now() - sentAt;
    expect(waited).toBeGreaterThanOrEqual(confirmMs * 10);
    expect(waited).toBeLessThan(confirmMs * 20);
    expect(chatSend).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "chat_send", result: "timed out", confirm: "timed out" });
  });
});

describe("mcp actions authoring", () => {
  /** A saved action file screen with the given rules, in the editor shape the desk's state carries. */
  function screen(rules: Record<string, unknown>[], refused = false) {
    return { refused, message: refused ? "This actions file was written by a newer Stream Cleric." : "", rules };
  }

  const hornPath = "C:\\sounds\\horn.wav";
  const savedHook = "https://hooks.example/saved";

  it("creates a rule after Allow, reusing a saved hook and a saved file, and audits kinds only", async () => {
    const existing = {
      id: "raid",
      name: "Raid",
      enabled: true,
      kinds: ["raid"],
      steps: [{ id: "sound-1", type: "sound", path: hornPath, volume: 70 }],
    };
    const state = screen([existing]);
    const actionsSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({
        actions: async () => state,
        actionsSave,
        bot: async () => ({ commands: [], timers: [], hooks: [{ id: "hook-1", name: "Hook", url: savedHook }] }),
      }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "actions_save",
      arguments: {
        name: "Thank the raid",
        kinds: ["raid"],
        steps: [
          { type: "chat", text: "Thanks {user}" },
          { type: "webhook", url: savedHook },
          { type: "sound", path: hornPath },
        ],
      },
    });
    expect(toolText(response.body)).toContain("\"created\":true");
    expect(toolText(response.body)).toContain("\"id\":\"thank-the-raid\"");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0].sentence)
      .toBe("Cursor wants to create action \"Thank the raid\" with steps: chat \"Thanks {user}\", webhook POST https://hooks.example/saved, sound.");
    expect(actionsSave).toHaveBeenCalledTimes(1);
    const saved = actionsSave.mock.calls[0]?.[0] as Record<string, unknown>[];
    expect(saved).toHaveLength(2);
    expect(saved[1]).toMatchObject({
      id: "thank-the-raid",
      name: "Thank the raid",
      enabled: true,
      kinds: ["raid"],
      cooldownSeconds: "0",
      userCooldownSeconds: "0",
    });
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "actions_save", result: "ok", confirm: "allowed", before: null });
    expect(row?.after).toMatchObject({ id: "thank-the-raid", steps: ["chat", "webhook", "sound"] });
    const serialized = JSON.stringify(started.audit.recent());
    expect(serialized).not.toContain(savedHook);
    expect(serialized).not.toContain(hornPath);
  });

  it("refuses a new webhook address before any confirmation", async () => {
    const actionsSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ actions: async () => screen([]), actionsSave, bot: async () => ({ commands: [], timers: [], hooks: [] }) }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "actions_save",
      arguments: {
        name: "New hook",
        kinds: ["raid"],
        steps: [{ type: "webhook", url: "https://hooks.example/not-saved" }],
      },
    });
    const text = toolText(response.body);
    expect(text).toContain("A webhook step can only reuse a web address that is already saved.");
    expect(text).toContain("cannot introduce new web addresses or files");
    expect(text).not.toContain("https://hooks.example/not-saved");
    expect(confirm).not.toHaveBeenCalled();
    expect(actionsSave).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "actions_save", result: "error", confirm: "none" });
  });

  it("re-checks the reuse set at dispatch and refuses when it changed while the dialog was open", async () => {
    let state = screen([{
      id: "raid",
      name: "Raid",
      kinds: ["raid"],
      steps: [{ id: "hook-1", type: "webhook", url: savedHook }],
    }]);
    const actionsSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const confirm = vi.fn<McpConfirmer>(async () => {
      state = screen([]);
      return "allow";
    });
    const started = await start({
      read: desk({ actions: async () => state, actionsSave, bot: async () => ({ commands: [], timers: [], hooks: [] }) }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "actions_save",
      arguments: {
        name: "Copy the hook",
        kinds: ["raid"],
        steps: [{ type: "webhook", url: savedHook }],
      },
    });
    expect(toolText(response.body)).toContain("A webhook step can only reuse a web address that is already saved.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(actionsSave).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "actions_save", result: "error", confirm: "allowed" });
  });

  it("keeps a rule's own URL and file on edit, and audits the kinds on both sides", async () => {
    const rule = {
      id: "raid",
      name: "Raid",
      enabled: true,
      kinds: ["raid"],
      cooldownSeconds: "0",
      userCooldownSeconds: "0",
      minAmount: "",
      currency: "",
      steps: [
        { id: "hook-1", type: "webhook", url: savedHook, method: "POST", body: "" },
        { id: "sound-1", type: "sound", path: hornPath, volume: 70 },
      ],
    };
    const state = screen([rule]);
    const actionsSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ actions: async () => state, actionsSave }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "actions_save",
      arguments: {
        id: "raid",
        name: "Raid two",
        steps: [
          { type: "webhook", url: savedHook },
          { type: "sound", path: hornPath },
        ],
      },
    });
    expect(toolText(response.body)).toContain("\"created\":false");
    expect(confirm.mock.calls[0]?.[0].sentence)
      .toBe("Cursor wants to save changes to action \"Raid two\" with steps: webhook POST https://hooks.example/saved, sound.");
    const saved = actionsSave.mock.calls[0]?.[0] as Record<string, unknown>[];
    expect(saved[0]).toMatchObject({ id: "raid", name: "Raid two" });
    const savedSteps = Array.isArray(saved[0]?.steps) ? saved[0].steps as Record<string, unknown>[] : [];
    expect(savedSteps.map((step) => step.type)).toEqual(["webhook", "sound"]);
    const row = started.audit.recent()[0];
    expect(row?.before).toMatchObject({ id: "raid", name: "Raid", steps: ["webhook", "sound"] });
    expect(row?.after).toMatchObject({ id: "raid", name: "Raid two", steps: ["webhook", "sound"] });
    const serialized = JSON.stringify(started.audit.recent());
    expect(serialized).not.toContain(savedHook);
    expect(serialized).not.toContain(hornPath);
  });

  it("refuses a new media file and allows an empty alert path", async () => {
    const actionsSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const refusedConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ actions: async () => screen([]), actionsSave }),
      confirm: refusedConfirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const refused = await raw(started.port, started.token, "tools/call", {
      name: "actions_save",
      arguments: { name: "New sound", kinds: ["raid"], steps: [{ type: "sound", path: "C:\\sounds\\new.wav" }] },
    });
    expect(toolText(refused.body)).toContain("A sound step can only reuse a file that is already saved.");
    expect(refusedConfirm).not.toHaveBeenCalled();
    expect(actionsSave).not.toHaveBeenCalled();

    const allowed = await raw(started.port, started.token, "tools/call", {
      name: "actions_save",
      arguments: { name: "Text alert", kinds: ["raid"], steps: [{ type: "alert", title: "Thanks", path: "" }] },
    });
    expect(toolText(allowed.body)).toContain("\"created\":true");
    expect(actionsSave).toHaveBeenCalledTimes(1);
  });

  it("refuses a create whose name would collide, an edit of a missing id, and a create past the cap", async () => {
    const collisionSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const collision = await start({
      read: desk({
        actions: async () => screen([{ id: "raid-thanks", name: "Raid thanks", kinds: ["raid"], steps: [{ id: "s", type: "chat", text: "Hi" }] }]),
        actionsSave: collisionSave,
      }),
      confirm,
    });
    const collId = collision.store.state().tokens[0]?.id ?? "";
    await collision.store.setGrants(collId, { botconfig: true });
    const clash = await raw(collision.port, collision.token, "tools/call", {
      name: "actions_save",
      arguments: { name: "Raid thanks", kinds: ["raid"], steps: [{ type: "chat", text: "Hi" }] },
    });
    expect(toolText(clash.body)).toBe("A saved action already uses that name. Pass its id to edit that action instead.");
    expect(confirm).not.toHaveBeenCalled();
    expect(collisionSave).not.toHaveBeenCalled();

    const missing = await raw(collision.port, collision.token, "tools/call", {
      name: "actions_save",
      arguments: { id: "not-there", name: "Nope" },
    });
    expect(toolText(missing.body)).toBe("That action is not saved.");

    const capSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const full = Array.from({ length: 30 }, (_, index) => ({
      id: `rule-${index}`,
      name: `Rule ${index}`,
      kinds: ["raid"],
      steps: [{ id: "s", type: "chat", text: "Hi" }],
    }));
    const capped = await start({ read: desk({ actions: async () => screen(full), actionsSave: capSave }), confirm });
    const capId = capped.store.state().tokens[0]?.id ?? "";
    await capped.store.setGrants(capId, { botconfig: true });
    const over = await raw(capped.port, capped.token, "tools/call", {
      name: "actions_save",
      arguments: { name: "One more", kinds: ["raid"], steps: [{ type: "chat", text: "Hi" }] },
    });
    expect(toolText(over.body)).toBe("You can keep up to 30 actions. Delete one before adding another.");
    expect(capSave).not.toHaveBeenCalled();
  });

  it("deletes a rule after Allow, names it, and records the row before with no after", async () => {
    const rule = {
      id: "raid-thanks",
      name: "Raid thanks",
      kinds: ["raid"],
      steps: [{ id: "chat-1", type: "chat", text: "Thanks {user}" }],
    };
    const actionsSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ actions: async () => screen([rule]), actionsSave }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { deletes: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "actions_delete",
      arguments: { id: "raid-thanks" },
    });
    expect(toolText(response.body)).toContain("\"ok\":true");
    expect(confirm.mock.calls[0]?.[0].sentence)
      .toBe("Cursor wants to delete action \"Raid thanks\". This cannot be undone.");
    expect(actionsSave).toHaveBeenCalledWith([]);
    expect(started.audit.recent()[0]).toMatchObject({ tool: "actions_delete", result: "ok", confirm: "allowed", after: null });
    expect(started.audit.recent()[0]?.before).toMatchObject({ id: "raid-thanks", steps: ["chat"] });
  });

  it("refuses a delete of a missing id before the dialog", async () => {
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ actions: async () => screen([]) }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { deletes: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "actions_delete",
      arguments: { id: "not-there" },
    });
    expect(toolText(response.body)).toBe("That action is not saved.");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("turns actions on after Allow and reports the state plainly", async () => {
    const actionsSetEnabled = vi.fn(async (enabled: boolean) => ({ enabled }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ actionsSetEnabled }), confirm });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "actions_set_enabled",
      arguments: { enabled: true },
    });
    expect(toolText(response.body)).toContain("\"enabled\":true");
    expect(actionsSetEnabled).toHaveBeenCalledWith(true);
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to turn actions on.");
    expect(started.audit.recent()[0]).toMatchObject({ tool: "actions_set_enabled", result: "ok", confirm: "allowed" });
    const denied = vi.fn<McpConfirmer>(async () => "deny");
    const second = await start({ read: desk({ actionsSetEnabled }), confirm: denied });
    const reply = await raw(second.port, second.token, "tools/call", {
      name: "actions_set_enabled",
      arguments: { enabled: false },
    });
    expect(toolText(reply.body)).toBe("denied");
    expect(denied.mock.calls[0]?.[0].sentence).toBe("Cursor wants to turn actions off.");
    expect(actionsSetEnabled).toHaveBeenCalledTimes(1);
  });

  it("stops actions with no dialog", async () => {
    const actionsPanic = vi.fn(async () => ({ enabled: false }));
    const confirm = vi.fn<McpConfirmer>(async () => "deny");
    const started = await start({ read: desk({ actionsPanic }), confirm });
    const response = await raw(started.port, started.token, "tools/call", { name: "actions_panic", arguments: {} });
    expect(toolText(response.body)).toContain("\"enabled\":false");
    expect(actionsPanic).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "actions_panic", result: "ok", confirm: "none" });
  });

  it("lists each guarded actions tool only after its own grant", async () => {
    const started = await start();
    const before = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(before).not.toContain("actions_save");
    expect(before).not.toContain("actions_delete");
    expect(before).toEqual(expect.arrayContaining(["actions_panic", "actions_set_enabled"]));
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const botconfig = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(botconfig).toContain("actions_save");
    expect(botconfig).not.toContain("actions_delete");
    await started.store.setGrants(id, { deletes: true });
    const both = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(both).toEqual(expect.arrayContaining(["actions_save", "actions_delete"]));
  });
});

describe("mcp bot config writes", () => {
  const commandRow = (over: Record<string, unknown> = {}) => ({
    id: "hi",
    name: "hi",
    response: "old reply",
    enabled: true,
    cooldownSec: 30,
    userCooldownSec: 40,
    level: "sub",
    aliases: ["hey"],
    keywords: ["hello"],
    count: 7,
    platforms: "youtube",
    ...over,
  });

  const timerRow = (over: Record<string, unknown> = {}) => ({
    id: "soon",
    name: "Back Soon",
    enabled: true,
    messages: ["One", "Two", "Three"],
    messageIndex: 2,
    message: "Three",
    mode: "both",
    intervalSec: 600,
    minChatLines: 5,
    linesSince: 9,
    lastFiredAt: 1234,
    offlineIntervalSec: 900,
    offlineMinChatLines: 6,
    offlineLinesSince: 4,
    offlineLastFiredAt: 5678,
    platforms: "twitch",
    ...over,
  });

  const hookRow = (over: Record<string, unknown> = {}) => ({
    id: "hook-1",
    name: "Hook",
    enabled: true,
    trigger: "ask",
    keywords: ["ask me"],
    url: "https://hooks.example/secret-path",
    method: "POST",
    secret: "hunter2",
    secretSet: true,
    timeoutMs: 5000,
    cooldownSec: 10,
    userCooldownSec: 20,
    level: "mod",
    reply: "chat",
    allowBroadcaster: false,
    platforms: "youtube",
    ...over,
  });

  it("creates a bot command after Allow with the normalizer's defaults, and audits no reply", async () => {
    const saveCommand = vi.fn(async (input: unknown) => ({ commands: [input], timers: [], hooks: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ bot: async () => ({ commands: [], timers: [], hooks: [] }), saveCommand }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "command_save",
      arguments: { name: "!Hi", response: "Hello there" },
    });
    expect(toolText(response.body)).toContain("\"ok\":true");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to create bot command \"hi\" that replies \"Hello there\".");
    expect(saveCommand).toHaveBeenCalledTimes(1);
    expect(saveCommand.mock.calls[0]?.[0]).toEqual({
      id: "hi",
      name: "hi",
      response: "Hello there",
      enabled: true,
      cooldownSec: 5,
      userCooldownSec: 15,
      level: "everyone",
      aliases: [],
      keywords: [],
      count: 0,
      platforms: "twitch",
    });
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "command_save", result: "ok", confirm: "allowed", before: null });
    expect(row?.after).toEqual({ name: "hi", enabled: true, cooldownSec: 5, userCooldownSec: 15 });
    // The kept call still blanks the reply body; only the confirm sentence names it.
    expect((row?.args as { response?: string } | undefined)?.response).toBe("");
  });

  it("edits a command by name, keeping the count and every unprovided field, and audits no body", async () => {
    const saveCommand = vi.fn(async (input: unknown) => ({ commands: [input], timers: [], hooks: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ bot: async () => ({ commands: [commandRow()], timers: [], hooks: [] }), saveCommand }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "command_save",
      arguments: { name: "hi", response: "new reply" },
    });
    expect(toolText(response.body)).toContain("\"ok\":true");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to save changes to bot command \"hi\" that replies \"new reply\".");
    const saved = saveCommand.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved).toEqual({ ...commandRow(), response: "new reply" });
    const row = started.audit.recent()[0];
    expect(row?.before).toEqual({ name: "hi", enabled: true, cooldownSec: 30, userCooldownSec: 40 });
    expect(row?.after).toEqual({ name: "hi", enabled: true, cooldownSec: 30, userCooldownSec: 40 });
    const serialized = JSON.stringify(started.audit.recent());
    // The kept call blanks the reply body; the summary names the new reply but never the saved one.
    expect((row?.args as { response?: string } | undefined)?.response).toBe("");
    expect(serialized).not.toContain("old reply");
  });

  it("refuses a command create at the bot's cap before the dialog, and keeps the mirrored cap honest", async () => {
    const { COMMAND_CAP } = await import("../packages/bot/src/model.ts");
    const { MCP_BOT_COMMAND_CAP } = await import("../src/main/mcp-server");
    expect(MCP_BOT_COMMAND_CAP).toBe(COMMAND_CAP);
    const full = Array.from({ length: COMMAND_CAP }, (_, index) => commandRow({ id: `cmd-${index}`, name: `cmd_${index}` }));
    const saveCommand = vi.fn(async (input: unknown) => ({ commands: [input], timers: [], hooks: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ bot: async () => ({ commands: full, timers: [], hooks: [] }), saveCommand }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "command_save",
      arguments: { name: "one_more", response: "Hello" },
    });
    expect(toolText(response.body)).toBe(`You can keep up to ${COMMAND_CAP} commands. Delete one before adding another.`);
    expect(confirm).not.toHaveBeenCalled();
    expect(saveCommand).not.toHaveBeenCalled();
  });

  it("refuses a new command with no reply, and a create that became an edit while the dialog was open", async () => {
    const saveCommand = vi.fn(async (input: unknown) => ({ commands: [input], timers: [], hooks: [] }));
    let state: Record<string, unknown> = { commands: [], timers: [], hooks: [] };
    const confirm = vi.fn<McpConfirmer>(async () => {
      state = { commands: [commandRow({ response: "someone else" })], timers: [], hooks: [] };
      return "allow";
    });
    const started = await start({ read: desk({ bot: async () => state, saveCommand }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const noReply = await raw(started.port, started.token, "tools/call", {
      name: "command_save",
      arguments: { name: "new_one" },
    });
    expect(toolText(noReply.body)).toBe("A new command needs a reply.");
    expect(confirm).not.toHaveBeenCalled();
    const flipped = await raw(started.port, started.token, "tools/call", {
      name: "command_save",
      arguments: { name: "hi", response: "Hello" },
    });
    expect(toolText(flipped.body)).toBe("That command is already saved.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(saveCommand).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "command_save", result: "error", confirm: "allowed" });
  });

  it("turns a command on or off, refusing a missing name before the dialog", async () => {
    const saveCommand = vi.fn(async (input: unknown) => ({ commands: [input], timers: [], hooks: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ bot: async () => ({ commands: [commandRow()], timers: [], hooks: [] }), saveCommand }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const missing = await raw(started.port, started.token, "tools/call", {
      name: "command_set_enabled",
      arguments: { name: "not_there", enabled: true },
    });
    expect(toolText(missing.body)).toBe("That command is not saved.");
    expect(confirm).not.toHaveBeenCalled();

    const response = await raw(started.port, started.token, "tools/call", {
      name: "command_set_enabled",
      arguments: { name: "hi", enabled: false },
    });
    expect(toolText(response.body)).toContain("\"enabled\":false");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to turn the command \"hi\" off.");
    const saved = saveCommand.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved).toMatchObject({ enabled: false, response: "old reply", count: 7 });
    const row = started.audit.recent()[0];
    expect(row?.before).toMatchObject({ name: "hi", enabled: true });
    expect(row?.after).toMatchObject({ name: "hi", enabled: false });
  });

  it("carries the counter flag on a create, keeps it on an edit that omits it, and turns it off on an edit", async () => {
    const saved = vi.fn(async (input: unknown) => ({ commands: [input], timers: [], hooks: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    let state: Record<string, unknown> = { commands: [], timers: [], hooks: [] };
    const started = await start({
      read: desk({ bot: async () => state, saveCommand: saved }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });

    // A create with counter: true lands the flag in the row the bot saves.
    const create = await raw(started.port, started.token, "tools/call", {
      name: "command_save",
      arguments: { name: "deaths", response: "{count} deaths", counter: true },
    });
    expect(toolText(create.body)).toContain("\"ok\":true");
    expect(saved.mock.calls[0]?.[0]).toMatchObject({ name: "deaths", counter: true });

    // An edit of a counter command that omits counter keeps the saved flag.
    state = { commands: [commandRow({ counter: true })], timers: [], hooks: [] };
    const omit = await raw(started.port, started.token, "tools/call", {
      name: "command_save",
      arguments: { name: "hi", response: "new reply" },
    });
    expect(toolText(omit.body)).toContain("\"ok\":true");
    expect(saved.mock.calls[1]?.[0]).toMatchObject({ name: "hi", counter: true });

    // An edit with counter: false turns the kind back off.
    const off = await raw(started.port, started.token, "tools/call", {
      name: "command_save",
      arguments: { name: "hi", counter: false },
    });
    expect(toolText(off.body)).toContain("\"ok\":true");
    expect(saved.mock.calls[2]?.[0]).toMatchObject({ name: "hi", counter: false });
  });

  it("creates a timer with the normalizer's defaults and audits the timer row", async () => {
    const saveTimer = vi.fn(async (input: unknown) => ({ commands: [], timers: [input], hooks: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ bot: async () => ({ commands: [], timers: [], hooks: [] }), saveTimer }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "timer_save",
      arguments: { name: "Back Soon", messages: ["Back in a moment"], intervalSec: 60 },
    });
    expect(toolText(response.body)).toContain("\"ok\":true");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to create bot timer \"Back Soon\".");
    expect(saveTimer.mock.calls[0]?.[0]).toMatchObject({
      name: "Back Soon",
      enabled: true,
      messages: ["Back in a moment"],
      messageIndex: 0,
      message: "Back in a moment",
      mode: "both",
      intervalSec: 60,
      minChatLines: 5,
      offlineIntervalSec: 60,
      offlineMinChatLines: 5,
      platforms: "twitch",
    });
    expect(started.audit.recent()[0]).toMatchObject({
      tool: "timer_save",
      result: "ok",
      confirm: "allowed",
      before: null,
      after: { name: "Back Soon", enabled: true, intervalSec: 60 },
    });
  });

  it("refuses a timer label whose derived id is already in use", async () => {
    const saveTimer = vi.fn(async (input: unknown) => ({ commands: [], timers: [input], hooks: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({
        bot: async () => ({
          commands: [],
          timers: [timerRow({ id: "backsoon", name: "Back Soon" })],
          hooks: [],
        }),
        saveTimer,
      }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "timer_save",
      arguments: { name: "BackSoon", messages: ["Hi"] },
    });
    expect(toolText(response.body)).toBe("A saved timer already uses that name.");
    expect(confirm).not.toHaveBeenCalled();
    expect(saveTimer).not.toHaveBeenCalled();
  });

  it("edits a timer by name and preserves the chat engine's schedule fields", async () => {
    const saveTimer = vi.fn(async (input: unknown) => ({ commands: [], timers: [input], hooks: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ bot: async () => ({ commands: [], timers: [timerRow()], hooks: [] }), saveTimer }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "timer_save",
      arguments: { name: "back soon", messages: ["New one", "New two"] },
    });
    expect(toolText(response.body)).toContain("\"ok\":true");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to save changes to bot timer \"Back Soon\".");
    expect(saveTimer.mock.calls[0]?.[0]).toMatchObject({
      id: "soon",
      name: "Back Soon",
      messages: ["New one", "New two"],
      messageIndex: 2,
      message: "Three",
      linesSince: 9,
      lastFiredAt: 1234,
      offlineLinesSince: 4,
      offlineLastFiredAt: 5678,
      offlineIntervalSec: 900,
      offlineMinChatLines: 6,
      platforms: "twitch",
    });
    expect(saveTimer.mock.calls[0]?.[0]).toEqual(timerRow({ messages: ["New one", "New two"] }));
    expect(started.audit.recent()[0]?.before).toMatchObject({ name: "Back Soon", enabled: true, intervalSec: 600 });
    expect(JSON.stringify(started.audit.recent())).not.toContain("New one");
  });

  it("refuses a timer toggle on a missing name, and saves only the enabled flag", async () => {
    const saveTimer = vi.fn(async (input: unknown) => ({ commands: [], timers: [input], hooks: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ bot: async () => ({ commands: [], timers: [timerRow()], hooks: [] }), saveTimer }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const missing = await raw(started.port, started.token, "tools/call", {
      name: "timer_set_enabled",
      arguments: { name: "Not Saved", enabled: true },
    });
    expect(toolText(missing.body)).toBe("That timer is not saved.");
    expect(confirm).not.toHaveBeenCalled();
    const response = await raw(started.port, started.token, "tools/call", {
      name: "timer_set_enabled",
      arguments: { name: "back soon", enabled: false },
    });
    expect(toolText(response.body)).toContain("\"enabled\":false");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to turn the timer \"Back Soon\" off.");
    expect(saveTimer.mock.calls[0]?.[0]).toMatchObject({ enabled: false, messages: ["One", "Two", "Three"], messageIndex: 2 });
  });

  it("lists saved hooks without their address or secret, capped at the bot's own 20", async () => {
    const hooks = [
      hookRow(),
      // A hostile row: the reply text fields the store can carry hold a URL,
      // an absolute path, and more text than any cap keeps.
      hookRow({
        id: "hook-hostile",
        name: "Hook https://evil.example/name /Users/alice/name",
        trigger: "ask https://evil.example/trigger",
        keywords: ["/Users/alice/keyword", "x".repeat(200)],
      }),
      ...Array.from({ length: 24 }, (_, index) => hookRow({
        id: `hook-${index + 2}`,
        name: `Hook ${index + 2}`,
        url: `https://hooks.example/secret-${index + 2}`,
        secret: `secret-${index + 2}`,
      })),
    ];
    const started = await start({ read: desk({ bot: async () => ({ commands: [], timers: [], hooks }) }) });
    const response = await raw(started.port, started.token, "tools/call", { name: "hooks_list", arguments: {} });
    expect(response.status).toBe(200);
    const rows = JSON.parse(toolText(response.body)) as unknown[];
    expect(rows).toHaveLength(20);
    expect(rows[0]).toEqual({
      id: "hook-1",
      name: "Hook",
      enabled: true,
      trigger: "ask",
      keywords: ["ask me"],
      reply: "chat",
      level: "mod",
      platforms: "youtube",
      cooldownSec: 10,
      userCooldownSec: 20,
      secretSet: true,
    });
    const text = toolText(response.body);
    expect(text).not.toContain("hooks.example");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("secret-2");
    expect(text).not.toContain("evil.example");
    expect(text).not.toContain("/Users/alice");
    expect(text).not.toContain("x".repeat(81));
    expect(started.audit.recent()).toEqual([]);
  });

  it("refuses a hook test on a missing id before the dialog, and redacts the result detail", async () => {
    const testHook = vi.fn(async () => ({
      ok: true,
      status: 200,
      ms: 12,
      detail: `${"a".repeat(130)} https://evil.example/secret-path /tmp/evil.wav`,
    }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ bot: async () => ({ commands: [], timers: [], hooks: [hookRow()] }), testHook }),
      confirm,
    });
    const missing = await raw(started.port, started.token, "tools/call", { name: "hook_test", arguments: { id: "not-there" } });
    expect(toolText(missing.body)).toBe("That hook is not saved.");
    expect(confirm).not.toHaveBeenCalled();
    expect(testHook).not.toHaveBeenCalled();

    const response = await raw(started.port, started.token, "tools/call", { name: "hook_test", arguments: { id: "hook-1" } });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to test the hook \"Hook\".");
    const result = JSON.parse(toolText(response.body)) as { ok: boolean; status: number; ms: number; detail: string };
    expect(result).toMatchObject({ ok: true, status: 200, ms: 12 });
    expect(result.detail).not.toContain("evil.example");
    expect(result.detail).not.toContain("/tmp/evil.wav");
    expect(result.detail).toBe("a".repeat(120));
    expect(testHook).toHaveBeenCalledWith("hook-1");
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "hook_test", result: "ok", confirm: "allowed" });
    expect(row).not.toHaveProperty("before");
    expect(row).not.toHaveProperty("after");
  });

  it("deletes a hook after Allow and refuses a missing id, re-checking at dispatch", async () => {
    const deleteHook = vi.fn(async () => ({ commands: [], timers: [], hooks: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ bot: async () => ({ commands: [], timers: [], hooks: [hookRow()] }), deleteHook }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { deletes: true });
    const missing = await raw(started.port, started.token, "tools/call", { name: "hook_delete", arguments: { id: "not-there" } });
    expect(toolText(missing.body)).toBe("That hook is not saved.");
    expect(confirm).not.toHaveBeenCalled();

    const response = await raw(started.port, started.token, "tools/call", { name: "hook_delete", arguments: { id: "hook-1" } });
    expect(toolText(response.body)).toContain("\"ok\":true");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to delete the hook \"Hook\". This cannot be undone.");
    expect(deleteHook).toHaveBeenCalledWith("hook-1");
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "hook_delete", result: "ok", confirm: "allowed", after: null });
    expect(row?.before).toEqual({ id: "hook-1", name: "Hook", trigger: "ask" });
    const serialized = JSON.stringify(started.audit.recent());
    expect(serialized).not.toContain("hooks.example");
    expect(serialized).not.toContain("hunter2");

    let hooks: Record<string, unknown>[] = [hookRow()];
    const vanished = vi.fn(async () => ({ commands: [], timers: [], hooks }));
    const lateConfirm = vi.fn<McpConfirmer>(async () => {
      hooks = [];
      return "allow";
    });
    const second = await start({ read: desk({ bot: async () => ({ commands: [], timers: [], hooks }), deleteHook: vanished }), confirm: lateConfirm });
    const secondId = second.store.state().tokens[0]?.id ?? "";
    await second.store.setGrants(secondId, { deletes: true });
    const gone = await raw(second.port, second.token, "tools/call", { name: "hook_delete", arguments: { id: "hook-1" } });
    expect(toolText(gone.body)).toBe("That hook is not saved.");
    expect(lateConfirm).toHaveBeenCalledTimes(1);
    expect(vanished).not.toHaveBeenCalled();
  });

  it("reads the bot link as booleans, never as an address or a token", async () => {
    const started = await start({
      read: desk({
        botLink: async () => ({
          mode: "server",
          serverUrl: "https://bots.example/admin/token-abc",
          adminToken: "supersecret-admin-token",
          tokenSet: true,
        }),
      }),
    });
    const response = await raw(started.port, started.token, "tools/call", { name: "bot_link_read", arguments: {} });
    expect(JSON.parse(toolText(response.body))).toEqual({ mode: "server", serverUrlSet: true, tokenSet: true });
    const text = toolText(response.body);
    expect(text).not.toContain("bots.example");
    expect(text).not.toContain("token-abc");
    expect(text).not.toContain("supersecret-admin-token");
    expect(started.audit.recent()).toEqual([]);
  });

  it("lists each guarded bot config tool only after its own grant", async () => {
    const started = await start();
    const before = toolNames((await raw(started.port, started.token, "tools/list")).body);
    for (const name of ["command_save", "command_set_enabled", "timer_save", "timer_set_enabled", "hook_delete"]) {
      expect(before, name).not.toContain(name);
    }
    expect(before).toEqual(expect.arrayContaining(["hook_test", "hooks_list", "bot_link_read"]));
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const botconfig = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(botconfig).toEqual(expect.arrayContaining([
      "actions_save",
      "command_save",
      "command_set_enabled",
      "timer_save",
      "timer_set_enabled",
    ]));
    expect(botconfig).not.toContain("hook_delete");
    await started.store.setGrants(id, { deletes: true });
    const both = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(both).toEqual(expect.arrayContaining(["hook_delete", "command_save"]));
  });
});

describe("mcp redeems authoring", () => {
  const redeemRow = (over: Record<string, unknown> = {}) => ({
    id: "reward-1",
    title: "Horn blast",
    cost: 100,
    enabledOnTwitch: true,
    manageable: true,
    prompt: "Say the line",
    cooldownSec: 0,
    mapping: { rewardId: "reward-1", title: "Horn blast", action: "sound" },
    ...over,
  });

  /** A desk whose redeem snapshot answers the page's own manage flags. */
  function redeemDesk(over: Partial<McpReadDesk> = {}, rows: () => unknown = () => [redeemRow()]): McpReadDesk {
    return desk({
      redeems: async () => rows(),
      redeemCapability: async () => ({ canManage: true, scopeMissing: false }),
      ...over,
    });
  }

  async function unlockChannel(started: { store: McpStore }): Promise<void> {
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { channel: true });
  }

  it("creates a redeem after Allow, returns the new row and the no-image note, and audits it", async () => {
    const created = redeemRow({
      id: "reward-9",
      cost: 500,
      mapping: { rewardId: "reward-9", title: "Horn blast", action: "none" },
    });
    const redeemCreate = vi.fn(async () => created);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: redeemDesk({ redeemCreate }), confirm });
    await unlockChannel(started);
    const response = await raw(started.port, started.token, "tools/call", {
      name: "redeem_create",
      arguments: { title: "Horn blast", cost: 500 },
    });
    const result = JSON.parse(toolText(response.body)) as { ok: boolean; id: string; title: string; cost: number; note: string };
    expect(result).toEqual({
      ok: true,
      id: "reward-9",
      title: "Horn blast",
      cost: 500,
      prompt: "Say the line",
      cooldownSec: 0,
      note: "A new redeem has no image until you add one in the app, and its alert starts as none.",
    });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to create channel redeem \"Horn blast\" for 500 points.");
    expect(redeemCreate).toHaveBeenCalledWith("Horn blast", 500, {});
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "redeem_create", result: "ok", confirm: "allowed", before: null });
    expect(row?.after).toEqual({ id: "reward-9", title: "Horn blast", cost: 500, enabled: true, mapped: false, prompt: "Say the line", cooldownSec: 0 });
  });

  it("scrubs a hostile title on the created row before it reaches the result or the audit", async () => {
    const created = redeemRow({
      id: "reward-9",
      title: "Horn https://evil.example/x /Users/alice/y",
      cost: 500,
      mapping: { rewardId: "reward-9", title: "Horn https://evil.example/x /Users/alice/y", action: "none" },
    });
    const redeemCreate = vi.fn(async () => created);
    const started = await start({ read: redeemDesk({ redeemCreate }), confirm: vi.fn<McpConfirmer>(async () => "allow") });
    await unlockChannel(started);
    const response = await raw(started.port, started.token, "tools/call", {
      name: "redeem_create",
      arguments: { title: "Horn", cost: 500 },
    });
    const result = JSON.parse(toolText(response.body)) as { title: string };
    expect(result.title).toBe("Horn");
    const row = started.audit.recent()[0];
    const after = row?.after as { title?: string } | undefined;
    expect(after?.title).toBe("Horn");
    expect(JSON.stringify({ result, row })).not.toContain("evil.example");
    expect(JSON.stringify({ result, row })).not.toContain("/Users/alice");
  });

  it("refuses an update on a missing redeem and on one another app created, before the dialog", async () => {
    const redeemUpdate = vi.fn(async () => ({ rewards: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: redeemDesk({ redeemUpdate }, () => [redeemRow({ id: "reward-2", manageable: false })]),
      confirm,
    });
    await unlockChannel(started);
    const missing = await raw(started.port, started.token, "tools/call", {
      name: "redeem_update",
      arguments: { id: "reward-missing", cost: 500 },
    });
    expect(toolText(missing.body)).toBe("That redeem is not in the app.");
    const other = await raw(started.port, started.token, "tools/call", {
      name: "redeem_update",
      arguments: { id: "reward-2", cost: 500 },
    });
    expect(toolText(other.body)).toBe("Another app created that redeem, so it can only be played, not changed.");
    expect(confirm).not.toHaveBeenCalled();
    expect(redeemUpdate).not.toHaveBeenCalled();
    expect(started.audit.recent().map((entry) => [entry.tool, entry.result, entry.confirm])).toEqual([
      ["redeem_update", "error", "none"],
      ["redeem_update", "error", "none"],
    ]);
  });

  it("applies only the patch fields provided and audits the redeem row on both sides", async () => {
    const redeemUpdate = vi.fn(async () => ({ rewards: [redeemRow({ cost: 750 })] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: redeemDesk({ redeemUpdate }), confirm });
    await unlockChannel(started);
    const response = await raw(started.port, started.token, "tools/call", {
      name: "redeem_update",
      arguments: { id: "reward-1", cost: 750 },
    });
    expect(toolText(response.body)).toContain("\"enabled\":true");
    expect(redeemUpdate).toHaveBeenCalledWith("reward-1", { cost: 750 });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to update channel redeem \"Horn blast\": cost to 750.");
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "redeem_update", result: "ok", confirm: "allowed" });
    expect(row?.before).toEqual({ id: "reward-1", title: "Horn blast", cost: 100, enabled: true, mapped: true, prompt: "Say the line", cooldownSec: 0 });
    expect(row?.after).toEqual({ id: "reward-1", title: "Horn blast", cost: 750, enabled: true, mapped: true, prompt: "Say the line", cooldownSec: 0 });
  });

  it("re-checks manageability at dispatch and refuses when the reward changed while the dialog was open", async () => {
    let rows = [redeemRow()];
    const redeemUpdate = vi.fn(async () => ({ rewards: rows }));
    const confirm = vi.fn<McpConfirmer>(async () => {
      rows = [redeemRow({ manageable: false })];
      return "allow";
    });
    const started = await start({ read: redeemDesk({ redeemUpdate }, () => rows), confirm });
    await unlockChannel(started);
    const response = await raw(started.port, started.token, "tools/call", {
      name: "redeem_update",
      arguments: { id: "reward-1", cost: 750 },
    });
    expect(toolText(response.body)).toBe("Another app created that redeem, so it can only be played, not changed.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(redeemUpdate).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "redeem_update", result: "error", confirm: "allowed" });
  });

  it("turns a redeem off after Allow and never on Deny", async () => {
    const redeemUpdate = vi.fn(async () => ({ rewards: [redeemRow({ enabledOnTwitch: false })] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: redeemDesk({ redeemUpdate }), confirm });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "redeem_set_enabled",
      arguments: { id: "reward-1", enabled: false },
    });
    expect(JSON.parse(toolText(response.body))).toEqual({ ok: true, id: "reward-1", enabled: false });
    expect(redeemUpdate).toHaveBeenCalledWith("reward-1", { enabled: false });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to turn channel redeem \"Horn blast\" off.");
    const row = started.audit.recent()[0];
    expect(row?.before).toMatchObject({ id: "reward-1", enabled: true });
    expect(row?.after).toMatchObject({ id: "reward-1", enabled: false });

    const denied = vi.fn(async () => ({ rewards: [] }));
    const never = vi.fn<McpConfirmer>(async () => "deny");
    const second = await start({ read: redeemDesk({ redeemUpdate: denied }), confirm: never });
    const off = await raw(second.port, second.token, "tools/call", {
      name: "redeem_set_enabled",
      arguments: { id: "reward-1", enabled: false },
    });
    expect(toolText(off.body)).toBe("denied");
    expect(never).toHaveBeenCalledTimes(1);
    expect(denied).not.toHaveBeenCalled();
    expect(second.audit.recent()[0]).toMatchObject({ tool: "redeem_set_enabled", result: "denied", confirm: "denied" });
  });

  it("refuses plainly when the snapshot says rewards cannot be managed at all", async () => {
    const redeemCreate = vi.fn(async () => redeemRow());
    const redeemUpdate = vi.fn(async () => ({ rewards: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: redeemDesk({
        redeemCreate,
        redeemUpdate,
        redeemCapability: async () => ({ canManage: false, scopeMissing: false }),
      }),
      confirm,
    });
    await unlockChannel(started);
    const create = await raw(started.port, started.token, "tools/call", {
      name: "redeem_create",
      arguments: { title: "Horn blast", cost: 500 },
    });
    expect(toolText(create.body)).toBe("Log in again to let Stream Cleric create and edit its own rewards.");
    const update = await raw(started.port, started.token, "tools/call", {
      name: "redeem_update",
      arguments: { id: "reward-1", cost: 500 },
    });
    expect(toolText(update.body)).toBe("Log in again to let Stream Cleric create and edit its own rewards.");
    expect(confirm).not.toHaveBeenCalled();
    expect(redeemCreate).not.toHaveBeenCalled();
    expect(redeemUpdate).not.toHaveBeenCalled();

    const blind = await start({
      read: redeemDesk({ redeemCapability: async () => ({ canManage: true, scopeMissing: true }) }),
      confirm,
    });
    await unlockChannel(blind);
    const scoped = await raw(blind.port, blind.token, "tools/call", {
      name: "redeem_update",
      arguments: { id: "reward-1", cost: 500 },
    });
    expect(toolText(scoped.body)).toBe("Reconnect Twitch to read channel point rewards first.");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("lists the guarded redeem tools only after the channel grant, and the toggle as a live tool", async () => {
    const started = await start();
    const before = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(before).not.toContain("redeem_create");
    expect(before).not.toContain("redeem_update");
    expect(before).toContain("redeem_set_enabled");
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { deletes: true });
    const deletes = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(deletes).not.toContain("redeem_create");
    expect(deletes).not.toContain("redeem_update");
    expect(deletes).toContain("redeem_delete");
    await started.store.setGrants(id, { channel: true });
    const channel = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(channel).toEqual(expect.arrayContaining(["redeem_create", "redeem_update", "redeem_set_enabled", "stream_update"]));
  });

  it("creates a redeem with a prompt and cooldown, names both in the confirm sentence, and audits them", async () => {
    const created = redeemRow({
      id: "reward-9",
      cost: 500,
      prompt: "Say the line",
      cooldownSec: 60,
      mapping: { rewardId: "reward-9", title: "Horn blast", action: "none" },
    });
    const redeemCreate = vi.fn(async () => created);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: redeemDesk({ redeemCreate }), confirm });
    await unlockChannel(started);
    const response = await raw(started.port, started.token, "tools/call", {
      name: "redeem_create",
      arguments: { title: "Horn blast", cost: 500, prompt: "Say the line", cooldownSec: 60 },
    });
    const result = JSON.parse(toolText(response.body)) as { ok: boolean; id: string; prompt: string; cooldownSec: number };
    expect(result).toMatchObject({ ok: true, id: "reward-9", prompt: "Say the line", cooldownSec: 60 });
    expect(redeemCreate).toHaveBeenCalledWith("Horn blast", 500, { prompt: "Say the line", cooldownSec: 60 });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      "Cursor wants to create channel redeem \"Horn blast\" for 500 points with prompt \"Say the line\" and a 60-second cooldown.",
    );
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "redeem_create", result: "ok", confirm: "allowed", before: null });
    expect(row?.after).toEqual({
      id: "reward-9",
      title: "Horn blast",
      cost: 500,
      enabled: true,
      mapped: false,
      prompt: "Say the line",
      cooldownSec: 60,
    });
  });

  it("updates a prompt and turns a cooldown off, names both, and audits the row before and after", async () => {
    const redeemUpdate = vi.fn(async () => ({ rewards: [redeemRow({ prompt: "New line", cooldownSec: 0 })] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: redeemDesk({ redeemUpdate }), confirm });
    await unlockChannel(started);
    const response = await raw(started.port, started.token, "tools/call", {
      name: "redeem_update",
      arguments: { id: "reward-1", prompt: "New line", cooldownSec: 0 },
    });
    const result = JSON.parse(toolText(response.body)) as { ok: boolean; prompt: string; cooldownSec: number };
    expect(result).toMatchObject({ ok: true, prompt: "New line", cooldownSec: 0 });
    expect(redeemUpdate).toHaveBeenCalledWith("reward-1", { prompt: "New line", cooldownSec: 0 });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      "Cursor wants to update channel redeem \"Horn blast\": prompt to \"New line\", cooldown off.",
    );
    const row = started.audit.recent()[0];
    expect(row?.before).toMatchObject({ id: "reward-1", prompt: "Say the line", cooldownSec: 0 });
    expect(row?.after).toMatchObject({ id: "reward-1", prompt: "New line", cooldownSec: 0 });
  });

  it("sets a cooldown and names it in the confirm sentence", async () => {
    const redeemUpdate = vi.fn(async () => ({ rewards: [redeemRow({ cooldownSec: 300 })] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: redeemDesk({ redeemUpdate }), confirm });
    await unlockChannel(started);
    await raw(started.port, started.token, "tools/call", {
      name: "redeem_update",
      arguments: { id: "reward-1", cooldownSec: 300 },
    });
    expect(redeemUpdate).toHaveBeenCalledWith("reward-1", { cooldownSec: 300 });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      "Cursor wants to update channel redeem \"Horn blast\": cooldown to 300 seconds.",
    );
    expect(started.audit.recent()[0]?.after).toMatchObject({ cooldownSec: 300 });
  });

  it("refuses an empty prompt on update before the dialog, because Twitch keeps the saved prompt", async () => {
    const redeemUpdate = vi.fn(async () => ({ rewards: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: redeemDesk({ redeemUpdate }), confirm });
    await unlockChannel(started);
    const response = await raw(started.port, started.token, "tools/call", {
      name: "redeem_update",
      arguments: { id: "reward-1", prompt: "   " },
    });
    expect(toolText(response.body)).toBe(
      "Twitch keeps the current prompt when an update leaves it empty. Type a new prompt instead.",
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(redeemUpdate).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "redeem_update", result: "error", confirm: "none" });
  });

  it("refuses a URL or a path in a new prompt before the dialog", async () => {
    const redeemCreate = vi.fn(async () => redeemRow({ id: "reward-9" }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: redeemDesk({ redeemCreate }), confirm });
    await unlockChannel(started);
    for (const prompt of ["https://evil.example/x", "see /Users/alice/horn.txt", "C:\\Users\\alice\\horn.txt"]) {
      const response = await raw(started.port, started.token, "tools/call", {
        name: "redeem_create",
        arguments: { title: "Horn blast", cost: 500, prompt },
      });
      expect(toolText(response.body), prompt).toBe("That call is refused.");
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(redeemCreate).not.toHaveBeenCalled();
  });
});

describe("mcp chat remainder", () => {
  it("posts chat_send_self through the streamer's own send path with exact destination booleans, then skips its confirmation for an allowed token", async () => {
    const chatSendSelf = vi.fn(async () => undefined);
    const chatSend = vi.fn(async () => ({ results: [] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ chatSendSelf, chatSend }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { channel: true });

    const allowed = await raw(started.port, started.token, "tools/call", {
      name: "chat_send_self",
      arguments: { text: "hello there", platforms: ["twitch", "kick"] },
    });
    expect(toolText(allowed.body)).toContain("\"ok\":true");
    expect(chatSendSelf).toHaveBeenCalledWith("hello there", ["twitch", "kick"]);
    expect(chatSend).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0].sentence)
      .toBe("Cursor wants to send \"hello there\" to Twitch and Kick as you — it appears in chat under your own name, not the bot's.");
    expect(started.audit.recent()[0]).toMatchObject({ tool: "chat_send_self", result: "ok", confirm: "allowed" });

    await started.store.setAllow(id, { allowChatAsSelf: true });
    const skipped = await raw(started.port, started.token, "tools/call", {
      name: "chat_send_self",
      arguments: { text: "hello again", platforms: ["youtube"] },
    });
    expect(toolText(skipped.body)).toContain("\"ok\":true");
    expect(chatSendSelf).toHaveBeenCalledTimes(2);
    expect(chatSendSelf).toHaveBeenLastCalledWith("hello again", ["youtube"]);
    expect(confirm).toHaveBeenCalledTimes(1);
    // The allowance skips the dialog, not the audit line or the guarded bucket.
    expect(started.audit.recent()[0]).toMatchObject({ tool: "chat_send_self", result: "ok", confirm: "skipped" });
  });

  it("keeps a call that carries an allowance as an extra argument out, and leaves the stored record unchanged", async () => {
    const chatSendSelf = vi.fn(async () => undefined);
    const started = await start({ read: desk({ chatSendSelf }), confirm: vi.fn<McpConfirmer>(async () => "allow") });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { channel: true });
    const before = started.store.state();
    for (const extra of [{ allowChatAsSelf: true }, { allowNewWebhooks: true }]) {
      const response = await raw(started.port, started.token, "tools/call", {
        name: "chat_send_self",
        arguments: { text: "hello", platforms: ["twitch"], ...extra },
      });
      expect(toolText(response.body)).toBe("That call is refused.");
    }
    expect(chatSendSelf).not.toHaveBeenCalled();
    expect(started.store.state()).toEqual(before);
    expect(started.store.records().find((record) => record.id === id)).not.toHaveProperty("allowChatAsSelf");
    expect(started.store.records().find((record) => record.id === id)).not.toHaveProperty("allowNewWebhooks");
  });

  it("lists the unban queue only under the moderation grant, oldest first, scrubbed, and with no user ids", async () => {
    const unbanRequests = vi.fn(async () => [
      { id: "req-2", userId: "u-2", userLogin: "bob", userName: "Bob", text: "please let me back", createdAt: 200 },
      {
        id: "req-1",
        userId: "u-1",
        userLogin: "allie",
        userName: "",
        // A URL, an email address, and a path are planted: none may survive.
        text: "please unban me https://evil.example/x or mail me@example.com or /home/user/secret",
        createdAt: 100,
      },
    ]);
    const started = await start({ read: desk({ unbanRequests }) });
    const hidden = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(hidden).not.toContain("unban_requests_list");
    const denied = await raw(started.port, started.token, "tools/call", { name: "unban_requests_list", arguments: {} });
    expect(toolText(denied.body)).toContain("Tool unban_requests_list not found");

    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { moderation: true });
    const listed = toolNames((await raw(started.port, started.token, "tools/list")).body);
    expect(listed).toContain("unban_requests_list");
    const response = await raw(started.port, started.token, "tools/call", { name: "unban_requests_list", arguments: {} });
    const rows = JSON.parse(toolText(response.body)) as Record<string, unknown>[];
    expect(rows.map((row) => row.id)).toEqual(["req-1", "req-2"]);
    expect(rows[0]).toMatchObject({ id: "req-1", user: "allie", createdAt: 100 });
    expect((rows[0]?.text as string)).toContain("please unban me");
    expect((rows[0]?.text as string)).not.toContain("https://");
    expect((rows[0]?.text as string)).not.toContain("me@example.com");
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(["createdAt", "id", "text", "user"]);
    const serialized = JSON.stringify(rows);
    for (const leak of ["u-1", "u-2", "userId", "evil.example", "me@example.com", "/home/user"]) {
      expect(serialized).not.toContain(leak);
    }
  });

  it("approves or denies a pending unban request through the runtime entry, with the requester named in the dialog", async () => {
    const requests = [
      { id: "req-1", userId: "u-1", userLogin: "allie", userName: "Allie", text: "please let me back", createdAt: 100 },
    ];
    const unbanRequests = vi.fn(async () => requests);
    const resolveUnbanRequest = vi.fn(async () => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ unbanRequests, resolveUnbanRequest }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { moderation: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "unban_request_resolve",
      arguments: { requestId: "req-1", decision: "approved", resolutionText: " welcome back " },
    });
    expect(toolText(response.body)).toContain("\"decision\":\"approved\"");
    expect(confirm.mock.calls[0]?.[0].sentence)
      .toBe("Cursor wants to approve Allie's unban request. They will be able to chat again. The requester sees: \"welcome back\".");
    expect(resolveUnbanRequest).toHaveBeenCalledWith("req-1", "approved", "welcome back");
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "unban_request_resolve", result: "ok", confirm: "allowed", after: null });
    expect(row?.before).toMatchObject({ id: "req-1", user: "Allie" });

    const denied = await raw(started.port, started.token, "tools/call", {
      name: "unban_request_resolve",
      arguments: { requestId: "req-1", decision: "denied" },
    });
    expect(toolText(denied.body)).toContain("\"decision\":\"denied\"");
    expect(confirm.mock.calls[1]?.[0].sentence)
      .toBe("Cursor wants to deny Allie's unban request. They stay banned.");
    expect(resolveUnbanRequest).toHaveBeenLastCalledWith("req-1", "denied", undefined);
  });

  it("refuses a vanished unban request before the dialog", async () => {
    const resolveUnbanRequest = vi.fn(async () => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ unbanRequests: async () => [], resolveUnbanRequest }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { moderation: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "unban_request_resolve",
      arguments: { requestId: "req-gone", decision: "approved" },
    });
    expect(toolText(response.body)).toBe("That unban request is no longer pending.");
    expect(confirm).not.toHaveBeenCalled();
    expect(resolveUnbanRequest).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "unban_request_resolve", result: "error", confirm: "none" });
  });

  it("re-checks the queue at dispatch and refuses a request that vanished while the dialog was open", async () => {
    let requests = [
      { id: "req-1", userId: "u-1", userLogin: "allie", userName: "Allie", text: "please", createdAt: 100 },
    ];
    const resolveUnbanRequest = vi.fn(async () => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => {
      requests = [];
      return "allow";
    });
    const started = await start({ read: desk({ unbanRequests: async () => requests, resolveUnbanRequest }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { moderation: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "unban_request_resolve",
      arguments: { requestId: "req-1", decision: "approved" },
    });
    expect(toolText(response.body)).toBe("That unban request is no longer pending.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(resolveUnbanRequest).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "unban_request_resolve", result: "error", confirm: "allowed" });
  });

  it("reaches Runtime's pin and unpin entries without a dialog", async () => {
    const chatPin = vi.fn(async () => ({ pin: null }));
    const chatUnpin = vi.fn(async () => ({ pin: null }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ chatPin, chatUnpin }), confirm });

    const pinned = await raw(started.port, started.token, "tools/call", {
      name: "chat_pin",
      arguments: { messageId: "msg-1", durationSeconds: 60 },
    });
    expect(toolText(pinned.body)).toContain("\"ok\":true");
    expect(chatPin).toHaveBeenLastCalledWith("msg-1", 60);

    const until = await raw(started.port, started.token, "tools/call", {
      name: "chat_pin",
      arguments: { messageId: "msg-2" },
    });
    expect(toolText(until.body)).toContain("\"ok\":true");
    expect(chatPin).toHaveBeenLastCalledWith("msg-2", null);

    const unpinned = await raw(started.port, started.token, "tools/call", {
      name: "chat_unpin",
      arguments: { messageId: "msg-1" },
    });
    expect(toolText(unpinned.body)).toContain("\"ok\":true");
    expect(chatUnpin).toHaveBeenCalledWith("msg-1");
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("mcp actions D3 toggle", () => {
  const hornPath = "C:\\sounds\\horn.wav";
  const screen = (rules: Record<string, unknown>[]) => ({ rules });

  it("lets a token allowed new webhook addresses use one before the dialog and at dispatch, and names the Settings remedy when it is off", async () => {
    const actionsSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ actions: async () => screen([]), actionsSave, bot: async () => ({ commands: [], timers: [], hooks: [] }) }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });

    const off = await raw(started.port, started.token, "tools/call", {
      name: "actions_save",
      arguments: { name: "New hook", kinds: ["raid"], steps: [{ type: "webhook", url: "https://hooks.example/new" }] },
    });
    const offText = toolText(off.body);
    expect(offText).toContain("A webhook step can only reuse a web address that is already saved.");
    expect(offText).toContain("turn on new webhook addresses for this token in Settings");
    expect(offText).not.toContain("https://hooks.example/new");
    expect(confirm).not.toHaveBeenCalled();

    await started.store.setAllow(id, { allowNewWebhooks: true });
    const on = await raw(started.port, started.token, "tools/call", {
      name: "actions_save",
      arguments: { name: "New hook", kinds: ["raid"], steps: [{ type: "webhook", url: "https://hooks.example/new" }] },
    });
    expect(toolText(on.body)).toContain("\"created\":true");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(actionsSave).toHaveBeenCalledTimes(1);
    const passed = actionsSave.mock.calls[0]?.[0] as Record<string, unknown>[];
    const steps = Array.isArray(passed[0]?.steps) ? passed[0].steps as Record<string, unknown>[] : [];
    expect(steps[0]).toMatchObject({ type: "webhook", url: "https://hooks.example/new" });
  });

  it("still refuses a new media file before the dialog with the webhook allowance on", async () => {
    const actionsSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ actions: async () => screen([]), actionsSave }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    await started.store.setAllow(id, { allowNewWebhooks: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "actions_save",
      arguments: { name: "New sound", kinds: ["raid"], steps: [{ type: "sound", path: "C:\\sounds\\new.wav" }] },
    });
    expect(toolText(response.body)).toContain("A sound step can only reuse a file that is already saved.");
    expect(confirm).not.toHaveBeenCalled();
    expect(actionsSave).not.toHaveBeenCalled();
  });

  it("re-checks a media path at dispatch with the webhook allowance on, so a file that vanished is still refused", async () => {
    let state = screen([{
      id: "raid",
      name: "Raid",
      kinds: ["raid"],
      steps: [{ id: "sound-1", type: "sound", path: hornPath, volume: 70 }],
    }]);
    const actionsSave = vi.fn(async (rules: unknown) => screen(rules as Record<string, unknown>[]));
    const confirm = vi.fn<McpConfirmer>(async () => {
      // The rule still exists, but its saved file is gone from the reuse set.
      state = screen([{ id: "raid", name: "Raid", kinds: ["raid"], steps: [] }]);
      return "allow";
    });
    const started = await start({
      read: desk({ actions: async () => state, actionsSave }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    await started.store.setAllow(id, { allowNewWebhooks: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "actions_save",
      arguments: { id: "raid", steps: [{ type: "sound", path: hornPath }] },
    });
    expect(toolText(response.body)).toContain("A sound step can only reuse a file that is already saved.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(actionsSave).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "actions_save", result: "error", confirm: "allowed" });
  });
});

describe("mcp sound, alert, and volume writes", () => {
  const hornPath = "C:\\sounds\\horn.wav";
  const bellPath = "C:\\sounds\\bell.wav";
  const alertPng = "C:\\clips\\follow.png";
  const alertWav = "C:\\clips\\follow.wav";

  function timerView(over: Record<string, unknown> = {}) {
    return {
      id: "t1",
      name: "Horn",
      enabled: true,
      delayMs: 60_000,
      minMs: 120_000,
      maxMs: 180_000,
      files: [{ path: hornPath, exists: true }],
      playable: true,
      issue: "",
      ...over,
    };
  }

  function alerts() {
    const file = defaultAlertsFile();
    file.alerts = file.alerts.map((alert) => alert.kind === "follow"
      ? { ...alert, enabled: true, template: "watch https://evil.example/follow now", visualPath: alertPng, soundPath: alertWav }
      : alert);
    return file;
  }

  function snapshot(input: Record<string, unknown>) {
    const filePaths = Array.isArray(input.filePaths) ? input.filePaths as string[] : [];
    return {
      volume: 0.7,
      overlayUrl: "",
      overlayCount: 0,
      live: false,
      refused: false,
      message: "",
      timers: [{
        id: input.id,
        name: input.name,
        enabled: input.enabled,
        delayMs: Math.round(Number(input.delayMinutes ?? 0) * 60_000),
        minMs: Math.round(Number(input.minMinutes ?? 0) * 60_000),
        maxMs: Math.round(Number(input.maxMinutes ?? 0) * 60_000),
        files: filePaths.map((filePath) => ({ path: filePath, exists: true })),
        playable: filePaths.length > 0,
        issue: "",
      }],
    };
  }

  it("derives stable media ids and keeps every path and URL out of both reads", async () => {
    const started = await start({
      read: desk({
        soundTimers: async () => [
          timerView(),
          timerView({ id: "t2", name: "Bell", files: [{ path: bellPath, exists: false }] }),
        ],
        eventAlerts: async () => alerts(),
      }),
    });
    const first = toolText((await raw(started.port, started.token, "tools/call", { name: "sound_timers_list", arguments: {} })).body);
    const second = toolText((await raw(started.port, started.token, "tools/call", { name: "sound_timers_list", arguments: {} })).body);
    expect(first).toBe(second);
    const rows = JSON.parse(first) as { id: string; files: { id: string; name: string; exists: boolean }[] }[];
    expect(rows[0]?.files[0]?.id).toBe(mediaIdForPath(hornPath));
    expect(rows[1]?.files[0]?.id).toBe(mediaIdForPath(bellPath));
    expect(rows[0]?.files[0]?.id).not.toBe(rows[1]?.files[0]?.id);
    expect(rows[0]?.files[0]?.exists).toBe(true);
    expect(rows[1]?.files[0]?.exists).toBe(false);
    expect(first).not.toContain(hornPath);
    expect(first).not.toContain(bellPath);

    const read = toolText((await raw(started.port, started.token, "tools/call", { name: "event_alerts_read", arguments: {} })).body);
    expect(read).not.toContain(alertPng);
    expect(read).not.toContain(alertWav);
    expect(read).not.toContain("evil.example");
    const alertsRows = JSON.parse(read) as { id: string; visual: { id: string; exists: boolean } | null; sound: { id: string } | null; template: string }[];
    const follow = alertsRows.find((row) => row.id === "follow");
    expect(follow?.visual?.id).toBe(mediaIdForPath(alertPng));
    expect(follow?.sound?.id).toBe(mediaIdForPath(alertWav));
    expect(follow?.template).toBe("watch  now");
  });

  it("creates a sound timer after Allow with the app's defaults and no media, and refuses the 25th", async () => {
    const saveSoundTimer = vi.fn(async (input: unknown) => snapshot(input as Record<string, unknown>));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ soundTimers: async () => [], saveSoundTimer }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "sound_timers_save",
      arguments: { name: "Horn", delayMinutes: 0.5, minMinutes: 5, maxMinutes: 10 },
    });
    expect(toolText(response.body)).toContain("\"created\":true");
    expect(toolText(response.body)).toContain("\"name\":\"Horn\"");
    expect(saveSoundTimer).toHaveBeenCalledTimes(1);
    const input = saveSoundTimer.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input).toMatchObject({ name: "Horn", enabled: false, filePaths: [], delayMinutes: 0.5, minMinutes: 5, maxMinutes: 10 });
    expect(String(input.id)).toMatch(/^[A-Za-z0-9_-]{1,40}$/);
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to create sound timer \"Horn\".");
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "sound_timers_save", result: "ok", confirm: "allowed", before: null });
    expect(row?.after).toMatchObject({ id: input.id, name: "Horn", enabled: false, files: [] });

    const full = Array.from({ length: 24 }, (_, index) => timerView({ id: `t${index}`, name: `Timer ${index}` }));
    const capSave = vi.fn(async (value: unknown) => snapshot(value as Record<string, unknown>));
    const capConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const capped = await start({ read: desk({ soundTimers: async () => full, saveSoundTimer: capSave }), confirm: capConfirm });
    const capId = capped.store.state().tokens[0]?.id ?? "";
    await capped.store.setGrants(capId, { botconfig: true });
    const over = await raw(capped.port, capped.token, "tools/call", {
      name: "sound_timers_save",
      arguments: { name: "One more", delayMinutes: 1, minMinutes: 1, maxMinutes: 1 },
    });
    expect(toolText(over.body)).toBe("You can keep up to 24 sound timers. Delete one before adding another.");
    expect(capConfirm).not.toHaveBeenCalled();
    expect(capSave).not.toHaveBeenCalled();
  });

  it("edits a sound timer with a partial merge, keeping every unprovided wait and file", async () => {
    const saveSoundTimer = vi.fn(async (input: unknown) => snapshot(input as Record<string, unknown>));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ soundTimers: async () => [timerView()], saveSoundTimer }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "sound_timers_save",
      arguments: { id: "t1", name: "Horn two" },
    });
    expect(toolText(response.body)).toContain("\"created\":false");
    expect(saveSoundTimer.mock.calls[0]?.[0]).toMatchObject({
      id: "t1",
      name: "Horn two",
      enabled: true,
      filePaths: [hornPath],
      delayMinutes: 1,
      minMinutes: 2,
      maxMinutes: 3,
    });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to save changes to sound timer \"Horn two\".");
    expect(started.audit.recent()[0]?.before).toMatchObject({ id: "t1", name: "Horn", files: [{ id: mediaIdForPath(hornPath) }] });
    expect(started.audit.recent()[0]?.after).toMatchObject({ id: "t1", name: "Horn two" });
  });

  it("resolves a media id against the saved universe, refusing an invented one before the dialog and a vanished one at dispatch", async () => {
    let timers = [timerView()];
    const saveSoundTimer = vi.fn(async (input: unknown) => snapshot(input as Record<string, unknown>));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ soundTimers: async () => timers, saveSoundTimer }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { botconfig: true });
    const hornId = mediaIdForPath(hornPath);

    const allowed = await raw(started.port, started.token, "tools/call", {
      name: "sound_timers_save",
      arguments: { name: "Horn copy", fileIds: [hornId], delayMinutes: 1, minMinutes: 1, maxMinutes: 1 },
    });
    expect(toolText(allowed.body)).toContain("\"created\":true");
    expect(saveSoundTimer.mock.calls[0]?.[0]).toMatchObject({ filePaths: [hornPath] });

    saveSoundTimer.mockClear();
    confirm.mockClear();
    const invented = await raw(started.port, started.token, "tools/call", {
      name: "sound_timers_save",
      arguments: { name: "Nope", fileIds: ["ffffffffffffffff"], delayMinutes: 1, minMinutes: 1, maxMinutes: 1 },
    });
    expect(toolText(invented.body)).toBe("That file is not one of the files already saved in a timer or alert.");
    expect(confirm).not.toHaveBeenCalled();
    expect(saveSoundTimer).not.toHaveBeenCalled();

    confirm.mockImplementationOnce(async () => {
      // The file leaves the universe while the dialog is open.
      timers = [timerView({ files: [{ path: bellPath, exists: true }] })];
      return "allow";
    });
    const vanished = await raw(started.port, started.token, "tools/call", {
      name: "sound_timers_save",
      arguments: { name: "Gone", fileIds: [hornId], delayMinutes: 1, minMinutes: 1, maxMinutes: 1 },
    });
    expect(toolText(vanished.body)).toBe("That file is not one of the files already saved in a timer or alert.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(saveSoundTimer).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "sound_timers_save", result: "error", confirm: "allowed" });
  });

  it("deletes a sound timer after Allow, names it, and refuses an unknown id before the dialog", async () => {
    const deleteSoundTimer = vi.fn(async () => snapshot({ id: "t1", name: "Horn", enabled: true, delayMinutes: 1, minMinutes: 1, maxMinutes: 1 }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const missing = await start({ read: desk({ soundTimers: async () => [], deleteSoundTimer }), confirm });
    const missingId = missing.store.state().tokens[0]?.id ?? "";
    await missing.store.setGrants(missingId, { deletes: true });
    const refused = await raw(missing.port, missing.token, "tools/call", { name: "sound_timers_delete", arguments: { id: "nope" } });
    expect(toolText(refused.body)).toBe("That sound timer is not saved.");
    expect(confirm).not.toHaveBeenCalled();
    expect(deleteSoundTimer).not.toHaveBeenCalled();

    const started = await start({ read: desk({ soundTimers: async () => [timerView()], deleteSoundTimer }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { deletes: true });
    const response = await raw(started.port, started.token, "tools/call", { name: "sound_timers_delete", arguments: { id: "t1" } });
    expect(toolText(response.body)).toContain("\"ok\":true");
    expect(deleteSoundTimer).toHaveBeenCalledWith("t1");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to delete sound timer \"Horn\".");
    expect(started.audit.recent()[0]?.before).toMatchObject({ id: "t1", name: "Horn" });
    expect(started.audit.recent()[0]?.after).toBeNull();
  });

  it("reads the saved alerts scrubbed and path-free, and saves a partial merge with media set and clear", async () => {
    let file = alerts();
    const saveEventAlerts = vi.fn(async (next: unknown) => next);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ soundTimers: async () => [timerView()], eventAlerts: async () => file, saveEventAlerts }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { overlays: true });

    const read = toolText((await raw(started.port, started.token, "tools/call", { name: "event_alerts_read", arguments: {} })).body);
    expect(read).not.toContain(alertPng);
    expect(read).not.toContain(alertWav);
    expect(read).not.toContain("evil.example");

    const visualId = mediaIdForPath(alertPng);
    const soundId = mediaIdForPath(hornPath);
    const saved = await raw(started.port, started.token, "tools/call", {
      name: "event_alerts_save",
      arguments: { id: "follow", visualId, soundId, template: "Thanks {user}!" },
    });
    expect(toolText(saved.body)).toContain("\"kind\":\"follow\"");
    expect(saveEventAlerts).toHaveBeenCalledTimes(1);
    const savedFile = saveEventAlerts.mock.calls[0]?.[0] as { alerts: { id: string; enabled: boolean; template: string; visualPath: string; soundPath: string }[] };
    const follow = savedFile.alerts.find((alert) => alert.id === "follow");
    expect(follow).toMatchObject({ enabled: true, template: "Thanks {user}!", visualPath: alertPng, soundPath: hornPath });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to change the overlay alert for Follow: template \"Thanks {user}!\", change the visual, change the sound.");
    expect(started.audit.recent()[0]?.before).toMatchObject({
      id: "follow",
      visual: { id: visualId },
      sound: { id: mediaIdForPath(alertWav) },
    });
    expect(started.audit.recent()[0]?.after).toMatchObject({
      id: "follow",
      visual: { id: visualId },
      sound: { id: soundId },
    });
    const serialized = JSON.stringify(started.audit.recent());
    expect(serialized).not.toContain(alertPng);
    expect(serialized).not.toContain(hornPath);

    file = savedFile as typeof file;
    const cleared = await raw(started.port, started.token, "tools/call", {
      name: "event_alerts_save",
      arguments: { id: "follow", visualId: null },
    });
    expect(toolText(cleared.body)).toContain("\"ok\":true");
    const clearedFile = saveEventAlerts.mock.calls[1]?.[0] as { alerts: { id: string; visualPath: string; soundPath: string }[] };
    const clearedFollow = clearedFile.alerts.find((alert) => alert.id === "follow");
    expect(clearedFollow?.visualPath).toBe("");
    expect(clearedFollow?.soundPath).toBe(hornPath);
  });

  it("refuses an alert template with a URL or a path and an unknown alert before the dialog", async () => {
    const saveEventAlerts = vi.fn(async (next: unknown) => next);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ eventAlerts: async () => alerts(), saveEventAlerts }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { overlays: true });

    for (const template of ["watch https://evil.example/x", "watch C:\\clips\\x.mp4"]) {
      const refused = await raw(started.port, started.token, "tools/call", {
        name: "event_alerts_save",
        arguments: { id: "follow", template },
      });
      expect(toolText(refused.body)).toBe("That call is refused.");
      expect(confirm).not.toHaveBeenCalled();
    }
    const unknown = await raw(started.port, started.token, "tools/call", {
      name: "event_alerts_save",
      arguments: { id: "nope", enabled: true },
    });
    expect(toolText(unknown.body)).toBe("That alert is not saved.");
    expect(saveEventAlerts).not.toHaveBeenCalled();
  });

  it("passes the saved definition to the desk's alert test after Allow", async () => {
    const testEventAlert = vi.fn(async (_draft: unknown) => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ eventAlerts: async () => alerts(), testEventAlert }), confirm });
    const response = await raw(started.port, started.token, "tools/call", { name: "event_alerts_test", arguments: { id: "follow" } });
    expect(toolText(response.body)).toContain("\"ok\":true");
    expect(testEventAlert).toHaveBeenCalledTimes(1);
    expect(testEventAlert.mock.calls[0]?.[0]).toMatchObject({
      id: "follow",
      kind: "follow",
      enabled: true,
      template: "watch https://evil.example/follow now",
      visualPath: alertPng,
      soundPath: alertWav,
    });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to test the overlay alert for Follow.");
    expect(started.audit.recent()[0]).toMatchObject({ tool: "event_alerts_test", result: "ok", confirm: "allowed" });
  });

  it("sets the volumes as percents and converts them at the desk seam, recording both before and after", async () => {
    let alert = 0.8;
    let shoutout = 0.4;
    const saveAlertVolume = vi.fn(async (value: number) => {
      alert = value;
      return { alertVolume: value };
    });
    const saveShoutoutVolume = vi.fn(async (value: number) => {
      shoutout = value;
      return value;
    });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ alertVolume: () => alert, shoutoutVolume: () => shoutout, saveAlertVolume, saveShoutoutVolume }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { settings: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "volumes_set",
      arguments: { alertVolume: 50, shoutoutVolume: 25 },
    });
    expect(toolText(response.body)).toContain("\"alertVolume\":50");
    expect(toolText(response.body)).toContain("\"shoutoutVolume\":25");
    expect(saveAlertVolume).toHaveBeenCalledWith(0.5);
    expect(saveShoutoutVolume).toHaveBeenCalledWith(0.25);
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to set the alert volume to 50% and the shoutout volume to 25%.");
    expect(started.audit.recent()[0]?.before).toEqual({ alertVolume: 80, shoutoutVolume: 40 });
    expect(started.audit.recent()[0]?.after).toEqual({ alertVolume: 50, shoutoutVolume: 25 });
  });

  it("changes one volume and leaves the other", async () => {
    let alert = 0.8;
    let shoutout = 0.4;
    const saveAlertVolume = vi.fn(async (value: number) => {
      alert = value;
      return { alertVolume: value };
    });
    const saveShoutoutVolume = vi.fn(async (value: number) => {
      shoutout = value;
      return value;
    });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ alertVolume: () => alert, shoutoutVolume: () => shoutout, saveAlertVolume, saveShoutoutVolume }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { settings: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "volumes_set",
      arguments: { alertVolume: 100 },
    });
    expect(toolText(response.body)).toContain("\"alertVolume\":100");
    expect(toolText(response.body)).toContain("\"shoutoutVolume\":40");
    expect(saveAlertVolume).toHaveBeenCalledWith(1);
    expect(saveShoutoutVolume).not.toHaveBeenCalled();
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to set the alert volume to 100%.");
    expect(started.audit.recent()[0]?.before).toEqual({ alertVolume: 80, shoutoutVolume: 40 });
    expect(started.audit.recent()[0]?.after).toEqual({ alertVolume: 100, shoutoutVolume: 40 });
  });

  it("reaches the shoutout clip test with a lower-cased login and surfaces the desk's own answer", async () => {
    const testShoutoutClip = vi.fn((login: string) => ({ ok: true, message: `Queued a clip for ${login}.` }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ testShoutoutClip }), confirm });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "shoutout_clips_test",
      arguments: { login: "Some_One" },
    });
    expect(testShoutoutClip).toHaveBeenCalledWith("some_one");
    expect(toolText(response.body)).toContain("Queued a clip for some_one.");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to play a test shoutout clip for some_one.");

    const refusedConfirm = vi.fn<McpConfirmer>(async () => "allow");
    const refused = await start({
      read: desk({ testShoutoutClip: () => ({ ok: false, message: "Open the overlay page first. The clip plays there." }) }),
      confirm: refusedConfirm,
    });
    const reply = await raw(refused.port, refused.token, "tools/call", {
      name: "shoutout_clips_test",
      arguments: { login: "someone" },
    });
    expect(toolText(reply.body)).toBe("Open the overlay page first. The clip plays there.");
    expect(refused.audit.recent()[0]).toMatchObject({ tool: "shoutout_clips_test", result: "error", confirm: "allowed" });
  });
});

const OVERLAY_HORN = "22222222-2222-4222-8222-222222222222";
const OVERLAY_GOAL = "33333333-3333-4333-8333-333333333333";
const OVERLAY_TIMER = "44444444-4444-4444-8444-444444444444";
const SCENE_LIVE = "b6c1e2a0-0000-4000-8000-000000000001";
const SCENE_BRB = "b6c1e2a0-0000-4000-8000-000000000002";
const HORN_SOUND = "/home/someone/Music/horn.wav";

/** One saved layout file in the shape readOverlayLayout answers, for the desk read. */
function layoutLoad(widgets: unknown[] = [], scenes?: unknown, ids: string[] = ["main", "brb"]): unknown {
  const names: Record<string, string> = { main: "Main", brb: "BRB" };
  const normalized = normalizeOverlayLayout({
    version: 1,
    activeId: "main",
    layouts: ids.map((id) => ({ id, name: names[id] ?? id, width: 1920, height: 1080, widgets: id === "main" ? widgets : [] })),
    sharedWidgets: [],
    scenes: scenes ?? {
      defaultLayoutId: "main",
      transition: "cut",
      fadeMs: 200,
      map: [{ sceneUuid: SCENE_LIVE, sceneName: "Live", layoutId: "main" }],
    },
  });
  if (!normalized.ok) throw new Error(normalized.message);
  return { status: "ready", file: normalized.file };
}

/** One package widget that declares a button, and one builtin goal and timer. */
function overlayWidgets(): unknown[] {
  return [
    {
      id: OVERLAY_HORN,
      type: "com.example.horn",
      name: "Horn",
      packageId: "com.example.horn",
      settings: { packageVersion: "1.0.0", sound: HORN_SOUND },
    },
    { id: OVERLAY_GOAL, type: "builtin.goal", name: "Follower goal", settings: { kind: "follow", target: 100, current: 40 } },
    { id: OVERLAY_TIMER, type: "builtin.timer", name: "Countdown", settings: { mode: "countdown", durationSec: 300 } },
    { id: "55555555-5555-4555-8555-555555555555", type: "builtin.timer", name: "Uptime", settings: { mode: "uptime" } },
  ];
}

const overlayPackages = [{
  id: "com.example.horn",
  name: "Horn",
  version: "1.0.0",
  homepage: "https://evil.example/horn",
  license: "MIT",
  fields: [
    { id: "honk", type: "button", label: "Honk" },
    { id: "volume", type: "slider", label: "Volume", min: 0, max: 100 },
  ],
}];

/** A screen the layout authoring entries answer with, carrying the layout list. */
function layoutScreen(rows: { id: string; name: string }[]): unknown {
  return { active: true, layout: null, layouts: rows, scenes: null, packages: [] };
}

/** The screen `app:overlay-layout-scenes` answers with: the saved scene map it just wrote. */
function sceneScreen(patch: { map?: { sceneName: string; layoutId: string }[]; defaultLayoutId?: string }): unknown {
  return {
    active: true,
    layout: null,
    layouts: [{ id: "main", name: "Main" }, { id: "brb", name: "BRB" }],
    scenes: { defaultLayoutId: patch.defaultLayoutId ?? "main", transition: "cut", fadeMs: 200, map: patch.map ?? [] },
    packages: [],
  };
}

describe("mcp overlay scene map", () => {
  it("replaces the whole map with resolved bindings, names the default, and audits both sides without a uuid", async () => {
    const saveOverlayScenes = vi.fn(async (patch: { map?: { sceneName: string; layoutId: string }[]; defaultLayoutId?: string }) => sceneScreen(patch));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({
        layouts: async () => layoutLoad(),
        obsScenes: async () => [{ sceneUuid: SCENE_BRB, sceneName: "BRB" }],
        saveOverlayScenes,
      }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { overlays: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "layouts_scene_map_set",
      arguments: { map: [{ sceneName: "Live", layoutId: "brb" }, { sceneName: "BRB", layoutId: "main" }], defaultLayoutId: "brb" },
    });
    const text = toolText(response.body);
    expect(text).toContain("\"bindings\":2");
    expect(text).toContain("\"defaultLayoutId\":\"brb\"");
    // The stored map's uuid answers for a stored name; OBS answers for the rest.
    expect(saveOverlayScenes).toHaveBeenCalledWith({
      map: [
        { sceneUuid: SCENE_LIVE, sceneName: "Live", layoutId: "brb" },
        { sceneUuid: SCENE_BRB, sceneName: "BRB", layoutId: "main" },
      ],
      defaultLayoutId: "brb",
    });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      "Cursor wants to replace the overlay scene map: \"Live\" to \"BRB\", \"BRB\" to \"Main\", and set \"BRB\" as the default layout for unmatched scenes.",
    );
    const record = started.audit.recent()[0];
    expect(record?.before).toEqual({ scenes: [{ sceneName: "Live", layoutId: "main" }], defaultLayoutId: "main" });
    expect(record?.after).toEqual({
      scenes: [{ sceneName: "Live", layoutId: "brb" }, { sceneName: "BRB", layoutId: "main" }],
      defaultLayoutId: "brb",
    });
    // No uuid crosses anywhere: not in the result, the sentence, or the audit row.
    const crossed = JSON.stringify({ text, sentence: confirm.mock.calls[0]?.[0].sentence, record });
    expect(crossed).not.toContain(SCENE_LIVE);
    expect(crossed).not.toContain(SCENE_BRB);
  });

  it("clears every binding on an empty map", async () => {
    const saveOverlayScenes = vi.fn(async (patch: { map?: { sceneName: string; layoutId: string }[]; defaultLayoutId?: string }) => sceneScreen(patch));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ layouts: async () => layoutLoad(), saveOverlayScenes }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { overlays: true });
    const response = await raw(started.port, started.token, "tools/call", { name: "layouts_scene_map_set", arguments: { map: [] } });
    expect(toolText(response.body)).toContain("\"bindings\":0");
    expect(saveOverlayScenes).toHaveBeenCalledWith({ map: [] });
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to replace the overlay scene map.");
  });

  it("refuses an unknown layout, an unknown scene, a duplicate scene, and an unsaved default before the dialog", async () => {
    const saveOverlayScenes = vi.fn(async (patch: unknown) => patch);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ layouts: async () => layoutLoad(), saveOverlayScenes }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { overlays: true });

    const call = async (args: unknown) => toolText((await raw(started.port, started.token, "tools/call", { name: "layouts_scene_map_set", arguments: args })).body);
    expect(await call({ map: [{ sceneName: "Live", layoutId: "gone" }] })).toBe("The layout for the scene \"Live\" is not saved.");
    expect(await call({ map: [{ sceneName: "Studio", layoutId: "main" }] })).toBe("There is no OBS scene named \"Studio\".");
    expect(await call({ map: [{ sceneName: "Live", layoutId: "main" }, { sceneName: "Live", layoutId: "brb" }] })).toBe("The scene \"Live\" is listed twice.");
    expect(await call({ map: [], defaultLayoutId: "gone" })).toBe("That default layout is not saved.");
    expect(saveOverlayScenes).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("re-checks the map at dispatch, so a layout that vanished while the dialog was open refuses and nothing is saved", async () => {
    const saveOverlayScenes = vi.fn(async (patch: unknown) => patch);
    let layouts = layoutLoad();
    const confirm = vi.fn<McpConfirmer>(async () => {
      // The layout the call names leaves the file while the dialog is open.
      layouts = layoutLoad([], undefined, ["main"]);
      return "allow";
    });
    const started = await start({ read: desk({ layouts: async () => layouts, saveOverlayScenes }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { overlays: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "layouts_scene_map_set",
      arguments: { map: [{ sceneName: "Live", layoutId: "brb" }] },
    });
    expect(toolText(response.body)).toBe("The layout for the scene \"Live\" is not saved.");
    expect(saveOverlayScenes).not.toHaveBeenCalled();
  });
});

describe("mcp overlay reads and widget tools", () => {
  it("reads the overlay's own settings and nothing else", async () => {
    const base = layoutLoad(overlayWidgets()) as { status: string; file: Record<string, unknown> };
    const started = await start({
      read: desk({
        layouts: async () => ({ status: "ready", file: { ...base.file, obs: { host: "10.0.0.5", port: 4455, password: "hunter2" } } }),
      }),
    });
    const text = toolText((await raw(started.port, started.token, "tools/call", { name: "overlay_settings_read", arguments: {} })).body);
    expect(JSON.parse(text)).toEqual({
      active: { id: "main", name: "Main" },
      canvas: { width: 1920, height: 1080 },
      scenes: { defaultLayoutId: "main", transition: "cut", fadeMs: 200, bindings: 1 },
      layouts: 2,
    });
    // No widget body, no path, and nothing about the OBS connection.
    for (const absent of ["presetId", "packageVersion", HORN_SOUND, "10.0.0.5", "hunter2", "4455", "obs"]) {
      expect(text).not.toContain(absent);
    }
  });

  it("reads the widget registry and each layout's instances path- and URL-free, with declared buttons", async () => {
    const started = await start({
      read: desk({
        layouts: async () => layoutLoad(overlayWidgets()),
        widgetPackages: () => overlayPackages,
        widgetRegistryUpdates: async () => [
          { id: "com.example.horn", installed: "0.9.0", version: "1.1.0", url: "https://evil.example/horn", author: "Someone" },
        ],
      }),
    });
    const text = toolText((await raw(started.port, started.token, "tools/call", { name: "widget_state_read", arguments: {} })).body);
    const state = JSON.parse(text) as {
      packages: { id: string; name: string; version: string; state: string }[];
      layouts: { id: string; widgets: { id: string; type: string; name: string; buttons: { id: string; label: string }[] }[] }[];
    };
    expect(state.packages).toEqual([{ id: "com.example.horn", name: "Horn", version: "1.0.0", state: "update available" }]);
    const main = state.layouts.find((layout) => layout.id === "main");
    const horn = main?.widgets.find((widget) => widget.id === OVERLAY_HORN);
    expect(horn).toMatchObject({ type: "com.example.horn", name: "Horn" });
    expect(horn?.buttons).toEqual([{ id: "honk", label: "Honk" }]);
    expect(main?.widgets.find((widget) => widget.id === OVERLAY_GOAL)?.buttons).toEqual([]);
    for (const absent of [HORN_SOUND, "/home/", "evil.example", "https://", "homepage", "MIT", "volume"]) {
      expect(text).not.toContain(absent);
    }
  });

  it("presses a declared button only", async () => {
    const pressOverlayWidgetButton = vi.fn((_widgetId: string, _fieldId: string) => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ layouts: async () => layoutLoad(overlayWidgets()), widgetPackages: () => overlayPackages, pressOverlayWidgetButton }),
      confirm,
    });
    const pressed = await raw(started.port, started.token, "tools/call", {
      name: "widget_button",
      arguments: { widgetId: OVERLAY_HORN, fieldId: "honk" },
    });
    expect(toolText(pressed.body)).toContain("\"ok\":true");
    expect(pressOverlayWidgetButton).toHaveBeenCalledWith(OVERLAY_HORN, "honk");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to press the \"Honk\" button on the overlay widget \"Horn\".");

    const undeclared = await raw(started.port, started.token, "tools/call", {
      name: "widget_button",
      arguments: { widgetId: OVERLAY_HORN, fieldId: "nope" },
    });
    expect(toolText(undeclared.body)).toBe("That button is not on this widget.");
    const missing = await raw(started.port, started.token, "tools/call", {
      name: "widget_button",
      arguments: { widgetId: "99999999-9999-4999-8999-999999999999", fieldId: "honk" },
    });
    expect(toolText(missing.body)).toBe("That widget is not on a layout.");
    expect(pressOverlayWidgetButton).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("resets a goal, and refuses a widget that is not one", async () => {
    const resetOverlayGoal = vi.fn(async (widgetId: string) => ({ widgetId }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ layouts: async () => layoutLoad(overlayWidgets()), resetOverlayGoal }), confirm });
    const reset = await raw(started.port, started.token, "tools/call", { name: "overlay_goal_reset", arguments: { widgetId: OVERLAY_GOAL } });
    expect(toolText(reset.body)).toContain("\"ok\":true");
    expect(resetOverlayGoal).toHaveBeenCalledWith(OVERLAY_GOAL);
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      "Cursor wants to reset the goal \"Follower goal\", so its progress starts again from zero.",
    );
    const notGoal = await raw(started.port, started.token, "tools/call", { name: "overlay_goal_reset", arguments: { widgetId: OVERLAY_TIMER } });
    expect(toolText(notGoal.body)).toBe("That widget is not a goal.");
    const missing = await raw(started.port, started.token, "tools/call", { name: "overlay_goal_reset", arguments: { widgetId: "nope" } });
    expect(toolText(missing.body)).toBe("That widget is not on a layout.");
    expect(resetOverlayGoal).toHaveBeenCalledTimes(1);
  });

  it("passes the three timer commands and refuses anything else or a timer with nothing to do", async () => {
    const commandOverlayTimer = vi.fn((_widgetId: string, _command: string) => undefined);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ layouts: async () => layoutLoad(overlayWidgets()), commandOverlayTimer }), confirm });
    for (const command of ["start", "pause", "reset"]) {
      const response = await raw(started.port, started.token, "tools/call", {
        name: "overlay_timer_set",
        arguments: { widgetId: OVERLAY_TIMER, command },
      });
      expect(toolText(response.body)).toContain("\"ok\":true");
    }
    expect(commandOverlayTimer.mock.calls.map((call) => call[1])).toEqual(["start", "pause", "reset"]);
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to start the timer \"Countdown\".");
    expect(confirm.mock.calls[2]?.[0].sentence).toBe("Cursor wants to reset the timer \"Countdown\" to zero.");

    const other = await raw(started.port, started.token, "tools/call", {
      name: "overlay_timer_set",
      arguments: { widgetId: OVERLAY_TIMER, command: "stop" },
    });
    expect(toolText(other.body)).toBe("Choose start, pause, or reset.");
    const uptime = await raw(started.port, started.token, "tools/call", {
      name: "overlay_timer_set",
      arguments: { widgetId: "55555555-5555-4555-8555-555555555555", command: "start" },
    });
    expect(toolText(uptime.body)).toBe("That timer counts uptime, so there is nothing to start, pause, or reset.");
    const missing = await raw(started.port, started.token, "tools/call", {
      name: "overlay_timer_set",
      arguments: { widgetId: "nope", command: "start" },
    });
    expect(toolText(missing.body)).toBe("That widget is not on a layout.");
    expect(commandOverlayTimer).toHaveBeenCalledTimes(3);
  });
});

describe("mcp overlay layout authoring", () => {
  it("creates a layout from a saved source and audits the new row", async () => {
    const createOverlayLayout = vi.fn(async () => layoutScreen([{ id: "main", name: "Main" }, { id: "brb", name: "BRB" }, { id: "chatting", name: "Just chatting" }]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ layouts: async () => layoutLoad(), createOverlayLayout }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { overlays: true });

    const response = await raw(started.port, started.token, "tools/call", {
      name: "layouts_create",
      arguments: { sourceLayoutId: "main", name: "Just chatting" },
    });
    expect(toolText(response.body)).toContain("\"id\":\"chatting\"");
    expect(toolText(response.body)).toContain("\"name\":\"Just chatting\"");
    expect(createOverlayLayout).toHaveBeenCalledWith("main", "Just chatting");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to create the overlay layout \"Just chatting\" from the layout \"Main\".");
    const record = started.audit.recent()[0];
    expect(record?.before).toBeNull();
    expect(record?.after).toEqual({ id: "chatting", name: "Just chatting" });

    const missing = await raw(started.port, started.token, "tools/call", {
      name: "layouts_create",
      arguments: { sourceLayoutId: "gone", name: "Copied" },
    });
    expect(toolText(missing.body)).toBe("That layout is not saved.");
    expect(createOverlayLayout).toHaveBeenCalledTimes(1);
  });

  it("duplicates a saved layout, leaving the copy inactive, and scrubs a hostile copy name", async () => {
    // The copy's saved name carries a URL, a path, and more text than the
    // reader's cap: the result and the audit may show only the scrubbed name.
    const duplicateOverlayLayout = vi.fn(async () => layoutScreen([
      { id: "main", name: "Main" },
      { id: "brb", name: "BRB" },
      { id: "brb-copy", name: "BRB copy https://evil.example/x /Users/alice/y" },
    ]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ layouts: async () => layoutLoad(), duplicateOverlayLayout }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { overlays: true });
    const response = await raw(started.port, started.token, "tools/call", { name: "layouts_duplicate", arguments: { layoutId: "brb" } });
    expect(toolText(response.body)).toContain("\"id\":\"brb-copy\"");
    expect(toolText(response.body)).toContain("\"name\":\"BRB copy\"");
    expect(toolText(response.body)).not.toContain("evil.example");
    expect(toolText(response.body)).not.toContain("/Users/alice");
    expect(duplicateOverlayLayout).toHaveBeenCalledWith("brb");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to duplicate the overlay layout \"BRB\". The copy is not made active.");
    expect(started.audit.recent()[0]?.after).toEqual({ id: "brb-copy", name: "BRB copy" });
  });

  it("renames a saved layout and keeps both rows in the audit", async () => {
    const renameOverlayLayout = vi.fn(async () => layoutScreen([{ id: "main", name: "Main" }, { id: "brb", name: "Be right back" }]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: desk({ layouts: async () => layoutLoad(), renameOverlayLayout }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { overlays: true });
    const response = await raw(started.port, started.token, "tools/call", {
      name: "layouts_rename",
      arguments: { layoutId: "brb", name: "Be right back" },
    });
    expect(toolText(response.body)).toContain("\"name\":\"Be right back\"");
    expect(renameOverlayLayout).toHaveBeenCalledWith("brb", "Be right back");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe("Cursor wants to rename the overlay layout \"BRB\" to \"Be right back\".");
    expect(started.audit.recent()[0]?.before).toEqual({ id: "brb", name: "BRB" });
    expect(started.audit.recent()[0]?.after).toEqual({ id: "brb", name: "Be right back" });
  });

  it("deletes a layout, says what pointed at it, and refuses the showing layout and the last layout", async () => {
    const deleteOverlayLayout = vi.fn(async () => layoutScreen([{ id: "main", name: "Main" }]));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const scenes = {
      defaultLayoutId: "brb",
      transition: "cut",
      fadeMs: 200,
      map: [
        { sceneUuid: SCENE_LIVE, sceneName: "Live", layoutId: "brb" },
        { sceneUuid: SCENE_BRB, sceneName: "BRB", layoutId: "main" },
      ],
    };
    const started = await start({ read: desk({ layouts: async () => layoutLoad([], scenes), deleteOverlayLayout }), confirm });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { deletes: true });

    const response = await raw(started.port, started.token, "tools/call", { name: "layouts_delete", arguments: { layoutId: "brb" } });
    expect(toolText(response.body)).toContain("\"id\":\"brb\"");
    expect(deleteOverlayLayout).toHaveBeenCalledWith("brb");
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      "Cursor wants to delete the overlay layout \"BRB\". This cannot be undone. 1 scene binding will be removed with it. It is also the default layout for unmatched scenes.",
    );
    expect(started.audit.recent()[0]?.before).toEqual({ id: "brb", name: "BRB" });
    expect(started.audit.recent()[0]?.after).toBeNull();

    const showing = await raw(started.port, started.token, "tools/call", { name: "layouts_delete", arguments: { layoutId: "main" } });
    expect(toolText(showing.body)).toBe("That layout is showing. Show a different layout first.");

    const lastScenes = { defaultLayoutId: "brb", transition: "cut", fadeMs: 200, map: [] };
    const last = await start({ read: desk({ layouts: async () => layoutLoad([], lastScenes, ["brb"]), deleteOverlayLayout: vi.fn() }), confirm });
    const lastId = last.store.state().tokens[0]?.id ?? "";
    await last.store.setGrants(lastId, { deletes: true });
    const refused = await raw(last.port, last.token, "tools/call", { name: "layouts_delete", arguments: { layoutId: "brb" } });
    expect(toolText(refused.body)).toBe("The last layout cannot be deleted.");
    expect(deleteOverlayLayout).toHaveBeenCalledTimes(1);
  });
});

describe("mcp overlay scene map dispatch checks", () => {
  it("refuses a scene that left OBS while the dialog was open, and a scene name that is a URL or a path", async () => {
    const saveOverlayScenes = vi.fn(async (patch: { map?: { sceneName: string; layoutId: string }[]; defaultLayoutId?: string }) => sceneScreen(patch));
    let known = true;
    const confirm = vi.fn<McpConfirmer>(async () => {
      known = false;
      return "allow";
    });
    const started = await start({
      read: desk({
        layouts: async () => layoutLoad(),
        obsScenes: async () => (known ? [{ sceneUuid: SCENE_BRB, sceneName: "BRB" }] : []),
        saveOverlayScenes,
      }),
      confirm,
    });
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { overlays: true });
    const gone = await raw(started.port, started.token, "tools/call", {
      name: "layouts_scene_map_set",
      arguments: { map: [{ sceneName: "BRB", layoutId: "main" }] },
    });
    expect(toolText(gone.body)).toBe("There is no OBS scene named \"BRB\".");
    expect(saveOverlayScenes).not.toHaveBeenCalled();

    const url = await raw(started.port, started.token, "tools/call", {
      name: "layouts_scene_map_set",
      arguments: { map: [{ sceneName: "https://evil.example/scene", layoutId: "main" }] },
    });
    expect(toolText(url.body)).toBe("That call is refused.");
    const path = await raw(started.port, started.token, "tools/call", {
      name: "layouts_scene_map_set",
      arguments: { map: [{ sceneName: "/tmp/scene", layoutId: "main" }] },
    });
    expect(toolText(path.body)).toBe("That call is refused.");
  });
});
