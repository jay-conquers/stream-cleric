import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import {
  createMcpRouteHandler,
  syncMcpRoute,
  type McpConfirmer,
  type McpReadDesk,
} from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import {
  defaultMcpGrants,
  defaultMcpOptOut,
  MCP_CATEGORIES,
  type McpGrants,
  type McpOptOut,
} from "../src/shared/mcp";
import {
  confirmationSkipped,
  rateBucket,
  toolCategory,
  toolClass,
  toolGranted,
  visibleToolNames,
} from "../src/shared/mcp-policy";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

/**
 * #626: ask_test runs one Ask profile's whole answer pipeline, the memory
 * store included, so it sits behind the same grant as ask_memory_read. Jay's
 * ruling on #626 (option (a), binding): the speech grant gates ask_test, at
 * the points every category-gated tool is enforced. A token that holds the
 * grant keeps the test path it had.
 */

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

const ANSWER = "The dragon is east.";
const QUESTION = "where is the dragon";

function askProfile(): Record<string, unknown> {
  return {
    id: "ask",
    enabled: true,
    command: "ask",
    preset: "custom",
    baseUrl: "",
    webhookUrl: "",
    model: "grok-4",
    memoryEnabled: true,
    memoryExchanges: 5,
    memoryFacts: 3,
    memoryChars: 800,
    personas: [{ id: "jeeves", name: "Jeeves", prompt: "Answer in one dry sentence." }],
  };
}

function screenOf(): unknown {
  return {
    profiles: [{ profile: askProfile(), keySaved: false, hookSaved: false, recall: { exchanges: 2, facts: [] }, spend: { spent: 0, remaining: null, warn: false }, status: "" }],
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
    askProfiles: () => screenOf(),
    testAskText: async () => ANSWER,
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
    result?: { content?: { text?: string }[]; isError?: boolean };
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

function rpc(method: string, params: unknown = {}): string {
  return JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
}

function callTool(port: number, secret: string, args: unknown, session = ""): Promise<RawReply> {
  const headers = session ? mcpHeaders(secret, { "mcp-session-id": session }) : mcpHeaders(secret);
  return raw(port, headers, rpc("tools/call", { name: "ask_test", arguments: args }));
}

const askTest = { id: "ask", question: QUESTION };

async function start(options: {
  confirm?: McpConfirmer;
  grants?: Partial<McpGrants>;
  optOut?: Partial<McpOptOut>;
} = {}): Promise<{ port: number; secret: string; store: McpStore; audit: McpAudit; id: string; testAskText: ReturnType<typeof vi.fn> }> {
  const dir = tempDir("cleric-mcp-ask-test-grant-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  const id = created.state.tokens[0]?.id ?? "";
  if (options.grants) await store.setGrants(id, options.grants);
  if (options.optOut) await store.setOptOut(id, options.optOut);
  const audit = new McpAudit(dir);
  const log = new Logger(null);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  const testAskText = vi.fn(async () => ANSWER);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: desk({ testAskText }),
    tokens: () => store.records(),
    log,
    version: "0.40.2",
    confirm: options.confirm,
    audit,
  }));
  const port = await server.start(0);
  return { port, secret: created.secret, store, audit, id, testAskText };
}

/** Opens an Ask session and completes the initialize handshake on it. The token needs the Ask grant to open one. */
async function openSession(port: number, secret: string): Promise<string> {
  const opened = await raw(port, mcpHeaders(secret), JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test", version: "0.40.2" },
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

/** Every category grant but speech, one at a time. */
const OTHER_CATEGORIES = MCP_CATEGORIES.filter(({ key }) => key !== "speech");

describe("ask_test sits behind the speech grant (#626)", () => {
  it("hides ask_test from a token without the speech grant and answers the call as a tool that is not there", async () => {
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ confirm });

    expect(toolNames((await raw(started.port, mcpHeaders(started.secret), rpc("tools/list"))).body)).not.toContain("ask_test");

    const response = await callTool(started.port, started.secret, askTest);
    expect(response.status).toBe(200);
    expect(clientText(response.body)).toBe("Tool ask_test not found");
    // The speech-gated pipeline was never reached, no dialog opened, and nothing was recorded.
    expect(started.testAskText).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(started.audit.recent()).toEqual([]);
  });

  it("answers a malformed ask_test the same way while the grant is off", async () => {
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ confirm });

    const extra = await callTool(started.port, started.secret, { ...askTest, voice: "Robot" });
    expect(clientText(extra.body)).toBe("Tool ask_test not found");
    const missing = await callTool(started.port, started.secret, { id: "ask" });
    expect(clientText(missing.body)).toBe("Tool ask_test not found");
    // Not the planner's own answers: a token that cannot call the tool is told nothing about its arguments.
    expect(confirm).not.toHaveBeenCalled();
    expect(started.audit.recent()).toEqual([]);
  });

  it("keeps the test path for a token with the speech grant: the same entry, confirmation, and record", async () => {
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ confirm, grants: { speech: true } });

    expect(toolNames((await raw(started.port, mcpHeaders(started.secret), rpc("tools/list"))).body)).toContain("ask_test");

    const response = await callTool(started.port, started.secret, askTest);
    expect(clientText(response.body)).toBe(JSON.stringify({ ok: true, id: "ask", text: ANSWER }));
    expect(started.testAskText).toHaveBeenCalledWith("ask", QUESTION, undefined);
    expect(confirm).toHaveBeenCalledTimes(1);
    const row = started.audit.recent()[0];
    expect(row).toMatchObject({ tool: "ask_test", result: "ok", confirm: "allowed" });
    expect(row?.args).toEqual({ tool: "ask_test", id: "ask", question: QUESTION });
  });

  it("shows the question being asked in the confirm sentence", async () => {
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ confirm, grants: { speech: true } });

    await callTool(started.port, started.secret, askTest);
    expect(confirm.mock.calls[0]?.[0].sentence).toBe(
      `Cursor wants to test Ask profile "ask" with one question: "${QUESTION}". The answer comes back as text only: nothing is spoken and nothing is posted.`,
    );

    // With a character named, the sentence names it and still shows the question.
    await callTool(started.port, started.secret, { ...askTest, personaId: "jeeves" });
    expect(confirm.mock.calls[1]?.[0].sentence).toBe(
      `Cursor wants to test Ask profile "ask" as "Jeeves" with one question: "${QUESTION}". The answer comes back as text only: nothing is spoken and nothing is posted.`,
    );
  });

  it("shows a long question as a marked digest, never a silent cut", async () => {
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ confirm, grants: { speech: true } });
    const question = `Why ${"x".repeat(300)}?`;

    await callTool(started.port, started.secret, { ...askTest, question });

    const sentence = confirm.mock.calls[0]?.[0].sentence ?? "";
    expect(sentence).toContain(`with one question: "${question.slice(0, 80)}… (${question.length} chars)".`);
    expect(sentence).not.toContain(question.slice(0, 81));
  });

  it("stops an open session's next ask_test once the speech grant is taken off", async () => {
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({ confirm, grants: { speech: true, ask: true } });
    const session = await openSession(started.port, started.secret);

    const working = await callTool(started.port, started.secret, askTest, session);
    expect(clientText(working.body)).toBe(JSON.stringify({ ok: true, id: "ask", text: ANSWER }));
    expect(started.testAskText).toHaveBeenCalledTimes(1);

    await started.store.setGrants(started.id, { speech: false });

    const stateless = await callTool(started.port, started.secret, askTest);
    expect(stateless.status).toBe(200);
    expect(clientText(stateless.body)).toBe("Tool ask_test not found");

    const inSession = await callTool(started.port, started.secret, askTest, session);
    expect(inSession.status).toBe(200);
    expect(clientText(inSession.body)).toBe(clientText(stateless.body));

    // The speech-gated pipeline was reached once, by the call the token was granted.
    expect(started.testAskText).toHaveBeenCalledTimes(1);
    const refusals = started.audit.recent().filter((entry) => entry.summary.includes("withdrawn before the call ran"));
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({ tool: "ask_test", result: "error", confirm: "none", session });

    // Registration does not change: the stale session still lists the tool, and dispatch is the enforcement point.
    const listed = await raw(started.port, mcpHeaders(started.secret, { "mcp-session-id": session }), rpc("tools/list"));
    expect(toolNames(listed.body)).toContain("ask_test");
    const statelessListed = await raw(started.port, mcpHeaders(started.secret), rpc("tools/list"));
    expect(toolNames(statelessListed.body)).not.toContain("ask_test");
  });

  it("does not dispatch after Allow when the speech grant is taken off while the dialog is open", async () => {
    let store: McpStore | null = null;
    let tokenId = "";
    const confirm = vi.fn<McpConfirmer>(async () => {
      await store?.setGrants(tokenId, { speech: false });
      return "allow";
    });
    const started = await start({ confirm, grants: { speech: true } });
    store = started.store;
    tokenId = started.id;

    const response = await callTool(started.port, started.secret, askTest);
    expect(response.status).toBe(200);
    expect(clientText(response.body)).toBe("Tool ask_test not found");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(started.testAskText).not.toHaveBeenCalled();
    expect(started.audit.recent()[0]).toMatchObject({ tool: "ask_test", result: "error", confirm: "allowed" });
  });

  it("grants ask_test through the speech category and nothing else", () => {
    expect(toolCategory("ask_test")).toBe("speech");
    expect(toolGranted(defaultMcpGrants(), "ask_test")).toBe(false);
    expect(visibleToolNames(defaultMcpGrants())).not.toContain("ask_test");

    const speech = { ...defaultMcpGrants(), speech: true };
    expect(toolGranted(speech, "ask_test")).toBe(true);
    expect(visibleToolNames(speech)).toContain("ask_test");

    // Every other category, and the Ask grant, leave it hidden.
    for (const { key } of OTHER_CATEGORIES) {
      const grants = { ...defaultMcpGrants(), [key]: true };
      expect(toolGranted(grants, "ask_test"), key).toBe(false);
      expect(visibleToolNames(grants), key).not.toContain("ask_test");
    }
    expect(toolGranted({ ...defaultMcpGrants(), ask: true }, "ask_test")).toBe(false);
  });

  it("keeps the live class, the live bucket, and the live confirmation rule it had", () => {
    expect(toolClass("ask_test")).toBe("live");
    expect(rateBucket("ask_test")).toBe("live");
    // A live tool confirms unless Act without asking is on. A category's own
    // "Don't ask for this" box covers guarded tools only, so the speech one does
    // not reach ask_test.
    expect(confirmationSkipped(defaultMcpOptOut(), "ask_test")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), speech: true }, "ask_test")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "ask_test")).toBe(true);
  });

  it("confirms for a granted token as before: the speech box alone does not skip the dialog, Act without asking does", async () => {
    // The speech category's own "Don't ask for this" box is on: the call still confirms.
    const confirming = vi.fn<McpConfirmer>(async () => "allow");
    const asked = await start({ confirm: confirming, grants: { speech: true }, optOut: { speech: true } });
    const first = await callTool(asked.port, asked.secret, askTest);
    expect(clientText(first.body)).toBe(JSON.stringify({ ok: true, id: "ask", text: ANSWER }));
    expect(confirming).toHaveBeenCalledTimes(1);
    expect(asked.audit.recent()[0]).toMatchObject({ tool: "ask_test", result: "ok", confirm: "allowed" });

    // Act without asking skips it, and the record says so.
    const skipping = vi.fn<McpConfirmer>(async () => "allow");
    const unasked = await start({ confirm: skipping, grants: { speech: true }, optOut: { actWithoutAsking: true } });
    const second = await callTool(unasked.port, unasked.secret, askTest);
    expect(clientText(second.body)).toBe(JSON.stringify({ ok: true, id: "ask", text: ANSWER }));
    expect(skipping).not.toHaveBeenCalled();
    expect(unasked.audit.recent()[0]).toMatchObject({ tool: "ask_test", result: "ok", confirm: "skipped" });
  });
});
