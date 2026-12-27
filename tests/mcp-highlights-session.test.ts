import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { McpAudit } from "../src/main/mcp-audit";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

/** A twitch-vod run view, as the desk's start would return it. */
const CLIP_RUN = {
  runId: "run-1",
  sourcePath: "",
  sourceName: "vod-1",
  sourceKind: "twitch-vod" as const,
  createdAt: 1,
  step: "shortlist",
  status: "success",
  heartbeat: 2,
  noTranscript: true,
};

interface SessionDesk {
  desk: McpReadDesk;
  startSession: ReturnType<typeof vi.fn>;
  setSessions: (rows: unknown[]) => void;
}

function sessionDesk(over: { sessions?: unknown[]; start?: (sessionId: string) => Promise<unknown> } = {}): SessionDesk {
  let sessions: unknown[] = over.sessions ?? [];
  const startSession = over.start
    ? vi.fn(over.start)
    : vi.fn(async (_sessionId: string) => ({ ...CLIP_RUN }));
  const desk: McpReadDesk = {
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
    highlightsSessions: () => sessions,
    startHighlightSession: startSession,
  };
  return {
    desk,
    startSession,
    setSessions: (rows: unknown[]) => {
      sessions = rows;
    },
  };
}

const BOUND = { sessionId: "1735123200000", startedAtMs: 1_735_123_200_000, endedAtMs: 1_735_126_200_000, binding: { kind: "bound", vodId: "vod-1" } };
const UNBOUND = { sessionId: "1735123200000", startedAtMs: 1_735_123_200_000, endedAtMs: 1_735_126_200_000, binding: { kind: "unbound" } };

function mcpHeaders(token: string): Record<string, string> {
  return { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` };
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

async function raw(port: number, token: string, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method: "POST", path: "/mcp", headers: mcpHeaders(token) }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve(toolText(parseMcpBody(Buffer.concat(chunks).toString("utf8")))));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function start(read: McpReadDesk, confirm: McpConfirmer = async () => "allow"): Promise<{ port: number; token: string }> {
  const dir = tempDir("cleric-mcp-session-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Cursor");
  const id = store.state().tokens[0]?.id ?? "";
  await store.setGrants(id, { highlights: true });
  const log = new Logger(null);
  const audit = new McpAudit(dir);
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  syncMcpRoute(server, true, createMcpRouteHandler({
    desk: read,
    tokens: () => store.records(),
    log,
    version: "0.44.0",
    confirm,
    audit,
  }));
  const port = await server.start(0);
  return { port, token: created.secret };
}

describe("highlights_run_start session payload", () => {
  it("refuses when both a source id and a session id are present, naming the exactly-one rule", async () => {
    const f = sessionDesk();
    const started = await start(f.desk, vi.fn<McpConfirmer>(async () => "allow"));
    const text = await raw(started.port, started.token, "highlights_run_start", { sourceId: "0000000000000000", sessionId: "1735123200000" });
    expect(text).toContain("exactly one");
    expect(f.startSession).not.toHaveBeenCalled();
  });

  it("refuses when neither a source id nor a session id is present", async () => {
    const f = sessionDesk();
    const started = await start(f.desk, vi.fn<McpConfirmer>(async () => "allow"));
    const text = await raw(started.port, started.token, "highlights_run_start", {});
    expect(text).toContain("exactly one");
    expect(f.startSession).not.toHaveBeenCalled();
  });

  it("refuses an unknown session id", async () => {
    const f = sessionDesk({ sessions: [] });
    const started = await start(f.desk, vi.fn<McpConfirmer>(async () => "allow"));
    const text = await raw(started.port, started.token, "highlights_run_start", { sessionId: "1735123200000" });
    expect(text).toBe("That session could not be found.");
    expect(f.startSession).not.toHaveBeenCalled();
  });

  it("refuses an unbound session, naming the missing binding", async () => {
    const f = sessionDesk({ sessions: [UNBOUND] });
    const started = await start(f.desk, vi.fn<McpConfirmer>(async () => "allow"));
    const text = await raw(started.port, started.token, "highlights_run_start", { sessionId: "1735123200000" });
    expect(text).toContain("no VOD binding");
    expect(f.startSession).not.toHaveBeenCalled();
  });

  it("starts a bound session through the desk's start entry, the same way a file start runs prep", async () => {
    const f = sessionDesk({ sessions: [BOUND] });
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start(f.desk, confirm);
    const text = await raw(started.port, started.token, "highlights_run_start", { sessionId: "1735123200000" });
    expect(text).toContain("\"ok\":true");
    // The dispatch reaches the same start seam a file start reaches; prep runs
    // immediately, with no auto-prepare gate consulted by the MCP path.
    expect(f.startSession).toHaveBeenCalledWith("1735123200000");
    expect(confirm.mock.calls[0]?.[0].sentence).toContain("session");
  });
});
