import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { McpAudit } from "../src/main/mcp-audit";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { botLifecycleState } from "../src/main/runtime-bot";
import { SettingsStore } from "../src/main/settings";
import { startEmbeddedBot, stopEmbeddedBot } from "../src/main/stages/bot";
import { SETTINGS_BUCKETS, redactHighlightsSettings } from "../src/shared/mcp-tools";
import { defaultThumbnailStyleProfile } from "../src/shared/thumbnail-style";
import type { AppContext } from "../src/main/stages/types";
import { confirmSentence, planMcpCall } from "../src/shared/mcp-policy";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

/**
 * #975 bounded MCP coverage.
 *
 * One harness for the five sub-builds: a real McpStore and audit ring, an
 * OverlayServer with the real /mcp route, and a desk that is either a small
 * fake or the real SettingsStore where persistence must be proven. Guarded
 * calls run with the category grants they need and Act without asking, so the
 * test exercises the planner, dispatch, result redaction, and persistence
 * without a dialog.
 */

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

function baseDesk(over: Partial<McpReadDesk> = {}): McpReadDesk {
  const desk: Partial<McpReadDesk> = {
    status: async () => ({
      platforms: {
        twitch: { enabled: true, loggedIn: true, login: "ace", live: false },
        youtube: { enabled: false, loggedIn: false, login: null, live: false },
        kick: { enabled: false, loggedIn: false, login: null, live: false },
      },
      obs: { connected: false },
      bot: { placement: "in-process" },
    }),
    liveValues: async () => ({}),
    events: async () => [],
    chat: async () => [],
    layouts: async () => ({ layouts: [], scenes: [] }),
    actions: async () => ({ rules: [] }),
    redeems: async () => [],
    soundTimers: async () => [],
    tts: async () => ({ mode: "builtin", paused: false, queueLength: 0 }),
    bot: async () => ({ commands: [], timers: [], hooks: [] }),
    botLink: () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
    ...over,
  };
  return desk as McpReadDesk;
}

async function start(options: {
  read: McpReadDesk;
  grants?: { botconfig?: boolean; highlights?: boolean; safety?: boolean; settings?: boolean };
  confirm?: McpConfirmer;
  /** Defaults on so the harness exercises the planner and dispatch without a dialog. */
  actWithoutAsking?: boolean;
}): Promise<{ port: number; token: string; store: McpStore; audit: McpAudit; dir: string }> {
  const dir = tempDir("cleric-mcp-975-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  const tokenId = store.state().tokens[0]?.id ?? "";
  await store.setGrants(tokenId, {
    botconfig: options.grants?.botconfig === true,
    highlights: options.grants?.highlights === true,
    safety: options.grants?.safety === true,
    settings: options.grants?.settings === true,
  });
  if (options.actWithoutAsking !== false) await store.setOptOut(tokenId, { actWithoutAsking: true });
  const audit = new McpAudit(dir);
  const log = { info: () => undefined, warn: () => undefined, error: () => undefined } as unknown as ConstructorParameters<typeof OverlayServer>[1];
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: options.read,
    tokens: () => store.records(),
    log,
    version: "0.48.1",
    confirm: options.confirm ?? (async () => "allow"),
    audit,
  }));
  const port = await server.start(0);
  return { port, token: created.secret, store, audit, dir };
}

function parseBody(body: string): unknown {
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown;
  const data = trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
  return JSON.parse(data) as unknown;
}

function toolText(body: unknown): string {
  const result = body as { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };
  return result.result?.content?.[0]?.text ?? result.error?.message ?? JSON.stringify(body);
}

async function callTool(started: Awaited<ReturnType<typeof start>>, name: string, args: unknown = {}): Promise<{ text: string; isError: boolean }> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1",
      port: started.port,
      method: "POST",
      path: "/mcp",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${started.token}`,
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
  expect(response.status).toBe(200);
  const body = parseBody(response.body) as { result?: { isError?: boolean }; error?: unknown };
  return { text: toolText(body), isError: body.result?.isError === true || body.error !== undefined };
}

/* ---- 4a: hook_save ---- */

describe("4a hook_save", () => {
  it("plans a create with the app's hook fields and a partial edit by id", () => {
    const planned = planMcpCall("hook_save", {
      name: "reader",
      trigger: "ask",
      url: "https://hooks.example/in",
      keywords: ["hey bot"],
      enabled: true,
      level: "sub",
      reply: "chat",
      allowBroadcaster: true,
      platforms: "all",
      timeoutMs: 5000,
      cooldownSec: 5,
      userCooldownSec: 15,
    });
    expect(planned.ok).toBe(true);
    if (planned.ok) {
      expect(planned.call).toEqual({
        tool: "hook_save",
        name: "reader",
        trigger: "ask",
        url: "https://hooks.example/in",
        keywords: ["hey bot"],
        enabled: true,
        level: "sub",
        reply: "chat",
        allowBroadcaster: true,
        platforms: "all",
        timeoutMs: 5000,
        cooldownSec: 5,
        userCooldownSec: 15,
      });
    }

    const edit = planMcpCall("hook_save", { id: "hook-1", enabled: false });
    expect(edit.ok && edit.call).toEqual({ tool: "hook_save", id: "hook-1", enabled: false });
  });

  it("refuses a bad level, a bad address, and extra keys", () => {
    expect(planMcpCall("hook_save", { name: "reader", trigger: "ask", url: "https://hooks.example/in", level: "owner" }).ok).toBe(false);
    expect(planMcpCall("hook_save", { name: "reader", trigger: "ask", url: "http://evil.example/in" }).ok).toBe(false);
    expect(planMcpCall("hook_save", { name: "reader", trigger: "ask", url: "https://hooks.example/in", extra: true }).ok).toBe(false);
    // The secret field is refused: this surface does not write a presence-only secret.
    expect(planMcpCall("hook_save", { name: "reader", trigger: "ask", url: "https://hooks.example/in", secret: "abc" }).ok).toBe(false);
  });

  it("saves through the desk, returns the redacted hook, and keeps the address and secret out of the result and audit", async () => {
    const saveHook = vi.fn(async (input: unknown) => {
      const row = input as Record<string, unknown>;
      return { hooks: [{ id: row.id ?? "reader", name: row.name, trigger: row.trigger, url: row.url, secret: "super-secret" }] };
    });
    const started = await start({ read: baseDesk({ saveHook }), grants: { botconfig: true } });
    // This call names a brand-new address, so the D3 gate needs the token's
    // own allowance on. The gate itself is covered in its own block below.
    await started.store.setAllow(started.store.state().tokens[0]?.id ?? "", { allowNewWebhooks: true });
    const reply = await callTool(started, "hook_save", {
      id: "reader",
      name: "reader",
      trigger: "ask",
      url: "https://hooks.example/in?token=hidden",
      enabled: true,
    });

    expect(reply.isError).toBe(false);
    expect(saveHook).toHaveBeenCalledTimes(1);
    expect(reply.text).toContain('"id":"reader"');
    expect(reply.text).toContain('"name":"reader"');
    expect(reply.text).not.toContain("hooks.example");
    expect(reply.text).not.toContain("hidden");
    expect(reply.text).not.toContain("super-secret");

    const entry = started.audit.recent().find((item) => item.tool === "hook_save");
    expect(entry?.result).toBe("ok");
    expect(JSON.stringify(entry)).not.toContain("hooks.example");
    expect(JSON.stringify(entry)).not.toContain("super-secret");
    expect(entry?.args).toMatchObject({ tool: "hook_save", url: "", name: "reader" });
  });

  it("names the hook and whether it is a create or an edit in the confirm sentence", () => {
    const create = confirmSentence("Cursor", { tool: "hook_save", name: "reader", trigger: "ask", url: "https://hooks.example/in" }, "", { name: "reader", created: true });
    expect(create).toContain("create hook \"reader\"");
    const edit = confirmSentence("Cursor", { tool: "hook_save", name: "reader" }, "", { name: "reader", created: false });
    expect(edit).toContain("save changes to hook \"reader\"");
  });

  it("requires a saved address on create and merges an edit from the saved row", async () => {
    const savedHook = { id: "reader", name: "reader", trigger: "ask", url: "https://hooks.example/in", enabled: false, level: "everyone", keywords: [] };
    const saveHook = vi.fn(async (input: unknown) => ({ hooks: [{ ...(input as Record<string, unknown>), url: "https://hooks.example/in", secret: "s" }] }));
    const started = await start({ read: baseDesk({ bot: async () => ({ hooks: [savedHook] }), saveHook }), grants: { botconfig: true } });

    const edit = await callTool(started, "hook_save", { id: "reader", enabled: true });
    expect(edit.isError).toBe(false);
    expect(saveHook.mock.calls[0]?.[0]).toMatchObject({ id: "reader", name: "reader", trigger: "ask", url: "https://hooks.example/in", enabled: true });

    const missing = await callTool(started, "hook_save", { name: "new hook", trigger: "ask" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/address/i);
  });
});

/* ---- 4a: hook_save D3 reuse gate ---- */

describe("4a hook_save D3 reuse gate", () => {
  const savedAddress = "https://hooks.example/saved";
  const newAddress = "https://hooks.example/brand-new";
  const savedHook = { id: "reader", name: "reader", trigger: "ask", url: savedAddress, enabled: false, level: "everyone", keywords: [] };
  const hooksOnly = async () => ({ hooks: [savedHook] });

  it("refuses a create at a brand-new address with no opt-in, before the dialog and without saving", async () => {
    const saveHook = vi.fn(async (input: unknown) => ({ hooks: [input] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ read: baseDesk({ bot: hooksOnly, saveHook }), grants: { botconfig: true }, confirm, actWithoutAsking: false });

    const reply = await callTool(started, "hook_save", { name: "brand new", trigger: "brandnew", url: newAddress });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("A hook can only reuse a web address that is already saved.");
    expect(reply.text).toContain("turn on new webhook addresses for this token in Settings");
    expect(reply.text).not.toContain("hooks.example");
    expect(confirm).not.toHaveBeenCalled();
    expect(saveHook).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "hook_save", result: "error", confirm: "none" });
  });

  it("allows a create that reuses the address a saved hook already uses", async () => {
    const saveHook = vi.fn(async (input: unknown) => ({ hooks: [input] }));
    const started = await start({ read: baseDesk({ bot: hooksOnly, saveHook }), grants: { botconfig: true } });

    const reply = await callTool(started, "hook_save", { name: "second reader", trigger: "secondreader", url: savedAddress });
    expect(reply.isError).toBe(false);
    expect(saveHook).toHaveBeenCalledTimes(1);
    expect(saveHook.mock.calls[0]?.[0]).toMatchObject({ name: "second reader", url: savedAddress });
  });

  it("allows an edit that keeps the hook's own address and refuses an edit that repoints it at a new one", async () => {
    const saveHook = vi.fn(async (input: unknown) => ({ hooks: [input] }));
    const started = await start({ read: baseDesk({ bot: hooksOnly, saveHook }), grants: { botconfig: true } });

    const kept = await callTool(started, "hook_save", { id: "reader", url: savedAddress, enabled: true });
    expect(kept.isError).toBe(false);
    expect(saveHook.mock.calls[0]?.[0]).toMatchObject({ id: "reader", url: savedAddress, enabled: true });

    saveHook.mockClear();
    const repointed = await callTool(started, "hook_save", { id: "reader", url: newAddress });
    expect(repointed.isError).toBe(true);
    expect(repointed.text).toContain("A hook can only reuse a web address that is already saved.");
    expect(repointed.text).not.toContain("hooks.example");
    expect(saveHook).not.toHaveBeenCalled();
  });

  it("allows a create at a new address when the token may use new webhook addresses", async () => {
    const saveHook = vi.fn(async (input: unknown) => ({ hooks: [input] }));
    const started = await start({ read: baseDesk({ bot: hooksOnly, saveHook }), grants: { botconfig: true } });
    await started.store.setAllow(started.store.state().tokens[0]?.id ?? "", { allowNewWebhooks: true });

    const reply = await callTool(started, "hook_save", { name: "brand new", trigger: "brandnew", url: newAddress });
    expect(reply.isError).toBe(false);
    expect(saveHook).toHaveBeenCalledTimes(1);
    expect(saveHook.mock.calls[0]?.[0]).toMatchObject({ name: "brand new", url: newAddress });
  });

  it("re-checks the reuse set at dispatch and refuses when the address left it while the dialog was open", async () => {
    let state: Record<string, unknown> = { hooks: [savedHook] };
    const saveHook = vi.fn(async (input: unknown) => ({ hooks: [input] }));
    const confirm = vi.fn<McpConfirmer>(async () => {
      state = { hooks: [] };
      return "allow";
    });
    const started = await start({
      read: baseDesk({ bot: async () => state, saveHook }),
      grants: { botconfig: true },
      confirm,
      actWithoutAsking: false,
    });

    const reply = await callTool(started, "hook_save", { name: "second reader", trigger: "secondreader", url: savedAddress });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("A hook can only reuse a web address that is already saved.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(saveHook).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "hook_save", result: "error", confirm: "allowed" });
  });
});

/* ---- 4b: bot lifecycle ---- */

describe("4b bot lifecycle", () => {
  it("plans bot_start, bot_stop, and bot_restart with no arguments", () => {
    for (const tool of ["bot_start", "bot_stop", "bot_restart"] as const) {
      expect(planMcpCall(tool, {})).toEqual({ ok: true, call: { tool } });
      expect(planMcpCall(tool, { extra: true }).ok).toBe(false);
    }
  });

  it("refuses all three when the bot link is server-connected, without calling the desk", async () => {
    const startEmbeddedBot = vi.fn(async () => ({ commands: [], timers: [] }));
    const stopEmbeddedBot = vi.fn(async () => ({ commands: [], timers: [] }));
    const started = await start({
      read: baseDesk({
        botLink: () => ({ mode: "server", serverUrl: "https://bot.example", tokenSet: true }),
        startEmbeddedBot,
        stopEmbeddedBot,
      }),
      grants: { botconfig: true },
    });
    for (const tool of ["bot_start", "bot_stop", "bot_restart"]) {
      const reply = await callTool(started, tool);
      expect(reply.isError).toBe(true);
      expect(reply.text).toMatch(/server-connected/i);
    }
    expect(startEmbeddedBot).not.toHaveBeenCalled();
    expect(stopEmbeddedBot).not.toHaveBeenCalled();
  });

  it("starts and stops through the desk and reports the redacted bot state", async () => {
    const startEmbeddedBot = vi.fn(async () => ({ commands: [{ name: "hi", enabled: true, cooldownSec: 5 }], timers: [{ name: "Soon", enabled: false, intervalSec: 600 }], secret: "nope" }));
    const stopEmbeddedBot = vi.fn(async () => ({ commands: [], timers: [] }));
    const started = await start({ read: baseDesk({ startEmbeddedBot, stopEmbeddedBot }), grants: { botconfig: true } });

    const startReply = await callTool(started, "bot_start");
    expect(startReply.isError).toBe(false);
    expect(JSON.parse(startReply.text)).toEqual({ ok: true, bot: { commands: [{ name: "hi", enabled: true, cooldownSec: 5, userCooldownSec: 0 }], timers: [{ name: "Soon", enabled: false, intervalSec: 600 }] } });
    expect(startReply.text).not.toContain("nope");
    expect(startEmbeddedBot).toHaveBeenCalledTimes(1);

    const stopReply = await callTool(started, "bot_stop");
    expect(stopReply.isError).toBe(false);
    expect(stopEmbeddedBot).toHaveBeenCalledTimes(1);
    expect(JSON.parse(stopReply.text)).toEqual({ ok: true, bot: { commands: [], timers: [] } });
  });

  it("restarts stop-then-start and reports the final state", async () => {
    const order: string[] = [];
    const startEmbeddedBot = vi.fn(async () => {
      order.push("start");
      return { commands: [{ name: "back", enabled: true }], timers: [] };
    });
    const stopEmbeddedBot = vi.fn(async () => {
      order.push("stop");
      return { commands: [], timers: [] };
    });
    const started = await start({ read: baseDesk({ startEmbeddedBot, stopEmbeddedBot }), grants: { botconfig: true } });
    const reply = await callTool(started, "bot_restart");
    expect(reply.isError).toBe(false);
    expect(order).toEqual(["stop", "start"]);
    expect(JSON.parse(reply.text)).toMatchObject({ ok: true, bot: { commands: [{ name: "back", enabled: true }] } });
  });

  it("names the lifecycle action in the confirm sentence", () => {
    expect(confirmSentence("Cursor", { tool: "bot_start" })).toContain("start the embedded bot");
    expect(confirmSentence("Cursor", { tool: "bot_stop" })).toContain("stop the embedded bot");
    expect(confirmSentence("Cursor", { tool: "bot_restart" })).toContain("restart the embedded bot");
  });

  it("leaves a running bot alone on start and a stopped bot alone on stop, as the stage entries do", async () => {
    const close = vi.fn(async () => undefined);
    await startEmbeddedBot({ host: { bot: { close } } } as unknown as AppContext);
    expect(close).not.toHaveBeenCalled();

    const host: { bot: { close: typeof close } | null } = { bot: null };
    await stopEmbeddedBot({ host } as unknown as AppContext);
    expect(host.bot).toBeNull();
  });

  it("reports the saved commands and timers when a stopped bot has no live snapshot", async () => {
    const saved = { commands: [{ name: "hi" }], timers: [{ name: "Soon" }] };
    await expect(botLifecycleState(async () => ({ live: true }), () => saved)).resolves.toEqual({ live: true });
    await expect(botLifecycleState(async () => { throw new Error("The local bot is not running."); }, () => saved)).resolves.toBe(saved);
    await expect(botLifecycleState(async () => { throw new Error("stopped"); }, () => { throw new Error("unreadable"); }))
      .resolves.toEqual({ commands: [], timers: [] });
  });
});

/* ---- 4c: highlights settings slice ---- */

describe("4c highlights settings", () => {
  it("reports the lead-in skip and whether an export folder is set, without either folder value", () => {
    const view = redactHighlightsSettings({
      sourceFolder: "/secret/recordings",
      exportFolder: "/secret/exports",
      whisperModel: "base",
      autoPrepare: true,
      aiPreferences: "keep it personal",
      leadInSkipSec: 12,
    });
    expect(view.leadInSkipSec).toBe(12);
    expect(view.exportFolderSet).toBe(true);
    expect(view.sourceFolderSet).toBe(true);
    expect(JSON.stringify(view)).not.toContain("/secret");
  });

  it("plans only the non-path fields: a finite lead-in of at least zero and the auto-prepare toggle", () => {
    expect(planMcpCall("highlights_settings_save", { leadInSkipSec: 10, autoPrepare: true })).toEqual({
      ok: true,
      call: { tool: "highlights_settings_save", leadInSkipSec: 10, autoPrepare: true },
    });
    for (const raw of [
      {},
      { leadInSkipSec: -1 },
      { leadInSkipSec: "10" },
      { leadInSkipSec: Number.POSITIVE_INFINITY },
      { leadInSkipSec: Number.NaN },
      { autoPrepare: "yes" },
      { sourceFolder: "/tmp/x" },
      { exportFolder: "/tmp/x" },
      { leadInSkipSec: 10, extra: true },
    ]) {
      expect(planMcpCall("highlights_settings_save", raw).ok).toBe(false);
    }
    // The app stores whole seconds; a finite fraction is accepted and truncated.
    expect(planMcpCall("highlights_settings_save", { leadInSkipSec: 1.5 })).toEqual({
      ok: true,
      call: { tool: "highlights_settings_save", leadInSkipSec: 1 },
    });
  });

  it("saves through the app's settings entry and returns the saved slice", async () => {
    const saveSettings = vi.fn(async (patch: unknown) => ({
      highlights: { sourceFolder: "", exportFolder: "", whisperModel: "small", autoPrepare: true, aiPreferences: "", leadInSkipSec: 10 },
      patch,
    }));
    const started = await start({ read: baseDesk({ saveSettings }), grants: { highlights: true } });
    const reply = await callTool(started, "highlights_settings_save", { leadInSkipSec: 10, autoPrepare: true });
    expect(reply.isError).toBe(false);
    expect(saveSettings).toHaveBeenCalledWith({ highlights: { leadInSkipSec: 10, autoPrepare: true } });
    expect(JSON.parse(reply.text)).toEqual({ ok: true, leadInSkipSec: 10, autoPrepare: true });
  });

  it("names every field the call changes in the confirm sentence", () => {
    expect(confirmSentence("Cursor", { tool: "highlights_settings_save", leadInSkipSec: 10, autoPrepare: true }))
      .toContain("lead-in skip to 10 seconds and turn auto-prepare on");
    expect(confirmSentence("Cursor", { tool: "highlights_settings_save", autoPrepare: false }))
      .toContain("turn auto-prepare off");
  });

  it("keeps the saved values across an unrelated settings save and a reload from disk", async () => {
    const dir = tempDir("cleric-mcp-975-highlights-");
    const store = new SettingsStore(dir);
    const started = await start({
      read: baseDesk({
        settings: () => store.load(),
        highlightsSettings: () => store.load().highlights,
        saveSettings: (patch) => store.update(patch as never, { commit: true, source: "mcp" }),
      }),
      grants: { highlights: true, settings: true },
    });

    const saved = await callTool(started, "highlights_settings_save", { leadInSkipSec: 42, autoPrepare: true });
    expect(saved.isError).toBe(false);

    // Save an unrelated slice through the same MCP settings path.
    const unrelated = await callTool(started, "settings_set", { slice: "alwaysOnTop", value: true });
    expect(unrelated.isError).toBe(false);

    const reloaded = new SettingsStore(dir).load();
    expect(reloaded.highlights.leadInSkipSec).toBe(42);
    expect(reloaded.highlights.autoPrepare).toBe(true);
    expect(reloaded.alwaysOnTop).toBe(true);
    // The folder paths are untouched and still absent from the read.
    const read = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
    expect(read).not.toContain("/secret");
  });
});

/* ---- 4d: thumbnail style profiles ---- */

describe("4d thumbnail style profiles", () => {
  const withPaths = () => {
    const base = defaultThumbnailStyleProfile();
    return {
      ...base,
      font: { kind: "file" as const, path: "/secret/fonts/display.ttf" },
      logo: { ...base.logo, path: "/secret/logo.png" },
      reel: { ...base.reel, panel: { ...base.reel.panel, fill: { kind: "image" as const, path: "/secret/panel.png" } } },
    };
  };

  it("takes the dedicated-tool route: both keys stay excluded because a profile carries file paths", () => {
    expect(SETTINGS_BUCKETS.reelThumbnailStyle).toBe("excluded");
    expect(SETTINGS_BUCKETS.vodThumbnailStyle).toBe("excluded");
    const profile = withPaths();
    expect(profile.font.kind).toBe("file");
    expect(profile.logo.path).toBe("/secret/logo.png");
    expect(profile.reel.panel.fill.kind).toBe("image");
  });

  it("reads both profiles with every path reduced to a set/not-set flag", async () => {
    const started = await start({
      read: baseDesk({ settings: () => ({ reelThumbnailStyle: withPaths(), vodThumbnailStyle: null }) }),
      grants: { highlights: true },
    });
    const reply = await callTool(started, "thumbnail_style_read");
    expect(reply.isError).toBe(false);
    expect(reply.text).not.toContain("/secret");
    const view = JSON.parse(reply.text) as { reel: Record<string, unknown>; vod: unknown };
    expect(view.vod).toBeNull();
    expect(view.reel.font).toEqual({ kind: "file", fileSet: true });
    expect((view.reel.logo as { pathSet: boolean }).pathSet).toBe(true);
    expect(((view.reel.reel as { panel: { fill: unknown } }).panel.fill)).toEqual({ kind: "image", imageSet: true });
  });

  it("plans a patch, a clear, and refuses a path-bearing profile", () => {
    expect(planMcpCall("thumbnail_style_save", { target: "reel", profile: { text: { fill: "#123456" } } })).toEqual({
      ok: true,
      call: { tool: "thumbnail_style_save", target: "reel", profile: { text: { fill: "#123456" } } },
    });
    expect(planMcpCall("thumbnail_style_save", { target: "vod", profile: null })).toEqual({
      ok: true,
      call: { tool: "thumbnail_style_save", target: "vod", profile: null },
    });
    for (const raw of [
      { profile: { text: { fill: "#123456" } } },
      { target: "reel" },
      { target: "reel", profile: { logo: { path: "/secret/logo.png" } } },
      { target: "reel", profile: { font: { kind: "file", path: "/secret/font.ttf" } } },
      { target: "reel", profile: { reel: { panel: { fill: { kind: "image", path: "/secret/panel.png" } } } } },
      { target: "reel", profile: { text: { fill: "#123456" } }, extra: true },
      { target: "reel", profile: "nope" },
    ]) {
      expect(planMcpCall("thumbnail_style_save", raw).ok).toBe(false);
    }
  });

  it("names the profile and whether it is a save or a clear in the confirm sentence", () => {
    expect(confirmSentence("Cursor", { tool: "thumbnail_style_save", target: "reel", profile: { text: { fill: "#123456" } } }))
      .toContain("save the Reel thumbnail style profile");
    expect(confirmSentence("Cursor", { tool: "thumbnail_style_save", target: "vod", profile: null }))
      .toContain("clear the VOD thumbnail style profile");
  });

  it("persists a profile through the MCP write path across an unrelated save and a reload", async () => {
    const dir = tempDir("cleric-mcp-975-thumbnail-");
    const store = new SettingsStore(dir);
    const started = await start({
      read: baseDesk({
        settings: () => store.load(),
        saveSettings: (patch) => store.update(patch as never, { commit: true, source: "mcp" }),
      }),
      grants: { highlights: true, settings: true },
    });

    const saved = await callTool(started, "thumbnail_style_save", {
      target: "reel",
      profile: { text: { fill: "#123456" }, logo: { sizePercent: 30 } },
    });
    expect(saved.isError).toBe(false);
    expect(saved.text).not.toContain('"path":');

    const unrelated = await callTool(started, "settings_set", { slice: "alwaysOnTop", value: true });
    expect(unrelated.isError).toBe(false);

    const reloaded = new SettingsStore(dir).load();
    expect(reloaded.reelThumbnailStyle?.text.fill).toBe("#123456");
    expect(reloaded.reelThumbnailStyle?.logo.sizePercent).toBe(30);
    expect(reloaded.vodThumbnailStyle).toBeNull();
    expect(reloaded.alwaysOnTop).toBe(true);
  });

  it("leaves a saved path in place when an edit changes only non-path fields, and never reports it", async () => {
    const dir = tempDir("cleric-mcp-975-thumbnail-path-");
    const store = new SettingsStore(dir);
    const current = store.load();
    await store.update({ reelThumbnailStyle: withPaths() }, { commit: true, source: "ui" });
    expect(new SettingsStore(dir).load().reelThumbnailStyle?.logo.path).toBe("/secret/logo.png");

    const started = await start({
      read: baseDesk({
        settings: () => store.load(),
        saveSettings: (patch) => store.update(patch as never, { commit: true, source: "mcp" }),
      }),
      grants: { highlights: true },
    });
    const reply = await callTool(started, "thumbnail_style_save", { target: "reel", profile: { text: { fill: "#abcdef" } } });
    expect(reply.isError).toBe(false);
    expect(reply.text).not.toContain("/secret");
    const reloaded = new SettingsStore(dir).load();
    expect(reloaded.reelThumbnailStyle?.text.fill).toBe("#abcdef");
    expect(reloaded.reelThumbnailStyle?.logo.path).toBe("/secret/logo.png");
    expect(reloaded.reelThumbnailStyle?.font.kind).toBe("file");
    expect(current.reelThumbnailStyle).toBeNull();
  });
});

/* ---- 4e: audit_export ---- */

describe("4e audit_export", () => {
  it("plans audit_export with no arguments and refuses an extra key", () => {
    expect(planMcpCall("audit_export", {})).toEqual({ ok: true, call: { tool: "audit_export" } });
    expect(planMcpCall("audit_export", { extra: true }).ok).toBe(false);
  });

  it("needs the safety grant, like audit_recent", async () => {
    const started = await start({ read: baseDesk() });
    const refused = await callTool(started, "audit_export");
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe("Tool audit_export not found");
  });

  it("returns the service's own name and full text without touching the desk or writing a file", async () => {
    const deskAudit = vi.fn(async () => []);
    const started = await start({ read: baseDesk({ audit: deskAudit }), grants: { safety: true } });
    await started.audit.record({
      label: "Cursor",
      tool: "chat_send",
      summary: "sent a seeded line",
      result: "ok",
      confirm: "skipped",
      session: "run-1",
    });

    const reply = await callTool(started, "audit_export");
    expect(reply.isError).toBe(false);
    const exported = JSON.parse(reply.text) as { ok: boolean; name: string; text: string };
    expect(exported.ok).toBe(true);
    expect(exported.name).toMatch(/\.json$/);
    expect(exported.text).toContain("sent a seeded line");
    expect(exported.text).toContain('"version": 1');
    expect(deskAudit).not.toHaveBeenCalled();
  });

  it("names the export in the confirm sentence", () => {
    expect(confirmSentence("Cursor", { tool: "audit_export" })).toContain("export the full audit log");
  });
});
