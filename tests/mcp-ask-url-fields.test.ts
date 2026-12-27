import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import {
  createMcpRouteHandler,
  syncMcpRoute,
  MCP_ASK_NEW_URL,
  type McpConfirmer,
  type McpReadDesk,
} from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

/**
 * #612: the D3 reuse gate on ask_profiles_save is scoped per field. A base URL
 * may only reuse an address saved as a base URL, and a webhook URL only one
 * saved as a webhook URL. Before the fix both checks read one pooled set, so a
 * webhook URL saved on a profile could become a keyed profile's base URL, and
 * the completion fetch then posted to it with the profile's stored key.
 */

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

/** Two profiles, each with its own address in each field. */
const BASE_A = "https://api-a.example.invalid/v1/chat/completions";
const HOOK_A = "https://hook-a.example.invalid/ask";
const BASE_B = "https://api-b.example.invalid/v1/chat/completions";
const HOOK_B = "https://hook-b.example.invalid/ask";
/** A base URL that is saved as a base URL when the call arrives, and only as a webhook URL by dispatch. */
const LATE_BASE = "https://api-late.example.invalid/v1/chat/completions";
const EVERY_ADDRESS = [BASE_A, HOOK_A, BASE_B, HOOK_B, LATE_BASE];

function askProfile(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "ask",
    enabled: true,
    command: "ask",
    preset: "custom",
    baseUrl: BASE_A,
    webhookUrl: HOOK_A,
    model: "grok-4",
    memoryEnabled: true,
    memoryExchanges: 5,
    memoryFacts: 3,
    memoryChars: 800,
    personas: [{ id: "jeeves", name: "Jeeves", prompt: "Answer in one dry sentence." }],
    ...over,
  };
}

function other(over: Record<string, unknown> = {}): Record<string, unknown> {
  return askProfile({ id: "other", command: "other", baseUrl: BASE_B, webhookUrl: HOOK_B, ...over });
}

/** The Ask screen. Every profile has a key saved: a base URL the gate lets through is one the key would be sent to. */
function screenOf(profiles: Record<string, unknown>[]): unknown {
  return {
    profiles: profiles.map((profile) => ({
      profile,
      keySaved: true,
      hookSaved: true,
      recall: { exchanges: 0, facts: [] },
      spend: { spent: 0, remaining: null, warn: false },
      status: "",
    })),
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
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
    askProfiles: () => screenOf([askProfile(), other()]),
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
  const result = body as { result?: { content?: { text?: string }[]; isError?: boolean } };
  return result.result?.content?.[0]?.text ?? JSON.stringify(body);
}

function toolIsError(body: unknown): boolean {
  return (body as { result?: { isError?: boolean } }).result?.isError === true;
}

async function raw(port: number, token: string, method: string, params: unknown = {}): Promise<{ status: number; body: unknown }> {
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
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: parseMcpBody(Buffer.concat(chunks).toString("utf8")) }));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function start(options: {
  read?: McpReadDesk;
  confirm?: McpConfirmer;
} = {}): Promise<{ port: number; token: string; store: McpStore; audit: McpAudit }> {
  const dir = tempDir("cleric-mcp-ask-urls-");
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
    version: "0.40.2",
    confirm: options.confirm,
    audit,
  }));
  const port = await server.start(0);
  // The one saved-tool gate this file exercises is the speech one, so the token holds it throughout.
  await store.setGrants(store.state().tokens[0]?.id ?? "", { speech: true });
  return { port, token: created.secret, store, audit };
}

function allow(): McpConfirmer {
  return async () => "allow";
}

function save(port: number, token: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  return raw(port, token, "tools/call", { name: "ask_profiles_save", arguments: args });
}

describe("ask_profiles_save reuses an address only within its own field (#612)", () => {
  it.each([
    ["another profile's webhook URL as the keyed profile's base URL", { baseUrl: HOOK_B }],
    ["the keyed profile's own webhook URL as its base URL", { baseUrl: HOOK_A }],
    ["another profile's base URL as the webhook URL", { webhookUrl: BASE_B }],
    ["the profile's own base URL as the webhook URL", { webhookUrl: BASE_A }],
  ])("refuses %s before the dialog, naming no saved address", async (_case, crossField) => {
    const saveAskProfile = vi.fn(async (profile: Record<string, unknown>) => screenOf([profile, other()]));
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ saveAskProfile }), confirm });

    const refused = await save(started.port, started.token, { id: "ask", preset: "custom", ...crossField });

    expect(refused.status).toBe(200);
    expect(toolIsError(refused.body)).toBe(true);
    expect(toolText(refused.body)).toBe(MCP_ASK_NEW_URL);
    // The refusal names neither the refused address nor any saved one.
    for (const address of EVERY_ADDRESS) expect(toolText(refused.body)).not.toContain(address);
    // Refused at the gate: no dialog, no save, one plan-refusal record.
    expect(confirm).not.toHaveBeenCalled();
    expect(saveAskProfile).not.toHaveBeenCalled();
    expect(started.audit.recent()).toHaveLength(1);
    expect(started.audit.recent()[0]).toMatchObject({ tool: "ask_profiles_save", result: "error", confirm: "none" });
    // The refused call's record never carries an address either.
    for (const address of EVERY_ADDRESS) expect(JSON.stringify(started.audit.recent()[0])).not.toContain(address);
  });

  it("refuses again at dispatch when the address stops being saved in that field while the dialog is open", async () => {
    let profiles = [askProfile(), other({ baseUrl: LATE_BASE })];
    const saveAskProfile = vi.fn(async (profile: Record<string, unknown>) => screenOf([profile]));
    const confirm = vi.fn<McpConfirmer>(async () => {
      // The other profile's base URL is turned off and the same address is saved
      // as its webhook URL instead, so by dispatch it is saved only in the
      // other field.
      profiles = [askProfile(), other({ baseUrl: "", webhookUrl: LATE_BASE })];
      return "allow";
    });
    const started = await start({ read: desk({ askProfiles: () => screenOf(profiles), saveAskProfile }), confirm });

    // At arrival LATE_BASE is a saved base URL, so the gate lets the call reach the dialog.
    const response = await save(started.port, started.token, { id: "ask", preset: "custom", baseUrl: LATE_BASE });
    expect(confirm).toHaveBeenCalledTimes(1);
    // The dispatch re-read sees it only as a webhook URL now, and refuses the base URL.
    expect(toolIsError(response.body)).toBe(true);
    expect(toolText(response.body)).toBe(MCP_ASK_NEW_URL);
    expect(toolText(response.body)).not.toContain("api-late.example.invalid");
    expect(saveAskProfile).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "ask_profiles_save", result: "error", confirm: "allowed" });
  });

  it("still accepts a saved base URL as the base URL and a saved webhook URL as the webhook URL", async () => {
    const saveAskProfile = vi.fn(async (profile: Record<string, unknown>) => screenOf([profile, other()]));
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ saveAskProfile }), confirm });

    const response = await save(started.port, started.token, { id: "ask", baseUrl: BASE_B, webhookUrl: HOOK_B });

    expect(toolIsError(response.body)).toBe(false);
    const saved = saveAskProfile.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved.baseUrl).toBe(BASE_B);
    expect(saved.webhookUrl).toBe(HOOK_B);
    // Same-field reuse from another profile is still reuse, so the confirm sentence names both destinations (#614).
    const sentence = confirm.mock.calls[0]?.[0].sentence ?? "";
    expect(sentence).toContain(BASE_B);
    expect(sentence).toContain(HOOK_B);
  });

  it("still saves a keyed profile whose new base URL is one another profile already saves as a base URL", async () => {
    const saveAskProfile = vi.fn(async (profile: Record<string, unknown>) => screenOf([profile, other()]));
    const confirm = vi.fn<McpConfirmer>(allow());
    const started = await start({ read: desk({ saveAskProfile }), confirm });

    const edited = await save(started.port, started.token, { id: "ask", baseUrl: BASE_B });
    expect(toolIsError(edited.body)).toBe(false);
    // The keyed profile now posts its completion fetch to a genuine saved base URL; its own webhook URL is untouched.
    expect(saveAskProfile.mock.calls[0]?.[0]).toMatchObject({ id: "ask", baseUrl: BASE_B, webhookUrl: HOOK_A });

    // A new profile may start from a saved base URL the same way.
    saveAskProfile.mockClear();
    const created = await save(started.port, started.token, { command: "ask3", preset: "custom", model: "grok-4", baseUrl: BASE_B });
    expect(toolIsError(created.body)).toBe(false);
    expect(saveAskProfile.mock.calls[0]?.[0]).toMatchObject({ id: "ask3", baseUrl: BASE_B });
  });
});
