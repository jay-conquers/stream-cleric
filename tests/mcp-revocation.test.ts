import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { AskBoard, ASK_NOTIFICATION, type AskQuestionCard } from "../src/main/ask-board";
import { Logger } from "../src/main/logger";
import { McpService } from "../src/main/mcp-service";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { defaultMcpGrants, MCP_CATEGORIES, type McpGrants } from "../src/shared/mcp";
import { MCP_RESOURCES, READ_TOOL_NAMES } from "../src/shared/mcp-tools";
import { toolCategory } from "../src/shared/mcp-policy";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

/**
 * G1 revocation propagation: a token's live state follows its stored state.
 *
 * #607: a session server keeps the tools it opened with, so a read that needs a
 * grant category is asked again on every call whether the stored grant still
 * stands.
 *
 * #608: a held Ask session, its SSE stream, follows its token. Once the token
 * is revoked, has expired, the switch is off, or the Ask grant is gone, no
 * question is pushed to the stream and the session is dropped.
 */

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

const REQUEST = { id: "req-1", userId: "u-1", userLogin: "allie", userName: "Allie", text: "please let me back", createdAt: 100 };

/** One Ask profile with a stored memory, the shape the Ask screen answers a memory read from. */
function askScreen(): { profiles: { profile: { id: string; command: string }; recall: { exchanges: number; facts: string[] } }[] } {
  return { profiles: [{ profile: { id: "ask", command: "ask" }, recall: { exchanges: 1, facts: ["They like tea."] } }] };
}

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
    bot: async () => ({ commands: [], timers: [] }),
    // #975: the Highlights-gated thumbnail read needs the saved settings.
    settings: async () => ({ reelThumbnailStyle: null, vodThumbnailStyle: null }),
    polls: async () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    audit: async () => [],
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

function parseMcpBody(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed) as unknown;
  const data = trimmed.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
  return data ? JSON.parse(data) as unknown : {};
}

interface RawReply {
  status: number;
  /** The response as JSON, whichever envelope carried it. */
  body: unknown;
  /** The response text exactly as it arrived. */
  text: string;
  session: string;
}

function rpc(method: string, params: unknown = {}, id: unknown = 1): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

/** The reply to one request, once its body has been written and ended. */
function send(req: http.ClientRequest, body: string): Promise<RawReply> {
  return new Promise((resolve, reject) => {
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        const sessionHeader = res.headers["mcp-session-id"];
        try {
          resolve({
            status: res.statusCode ?? 0,
            body: parseMcpBody(text),
            text,
            session: typeof sessionHeader === "string" ? sessionHeader : Array.isArray(sessionHeader) ? sessionHeader[0] ?? "" : "",
          });
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

function raw(port: number, headers: Record<string, string>, body: string): Promise<RawReply> {
  return send(http.request({ hostname: "127.0.0.1", port, method: "POST", path: "/mcp", headers }), body);
}

/**
 * A request whose headers have arrived and whose body has not, and the call
 * that sends its body. The door authenticates a request when its headers
 * arrive and reads the body after, so whatever is done before `arrive` is
 * called happens between the desk admitting the call and running it.
 */
function slowRequest(port: number, token: string, body: string, session = ""): () => Promise<RawReply> {
  const req = http.request({
    hostname: "127.0.0.1",
    port,
    method: "POST",
    path: "/mcp",
    headers: mcpHeaders(token, {
      ...(session ? { "mcp-session-id": session } : {}),
      // The length is known now, so the headers can go first and the body follow.
      "content-length": String(Buffer.byteLength(body)),
    }),
  });
  req.flushHeaders();
  return () => send(req, body);
}

function callTool(port: number, secret: string, name: string, args: unknown, session = ""): Promise<RawReply> {
  const headers = session ? mcpHeaders(secret, { "mcp-session-id": session }) : mcpHeaders(secret);
  return raw(port, headers, rpc("tools/call", { name, arguments: args }));
}

function listTools(port: number, secret: string, session = ""): Promise<RawReply> {
  const headers = session ? mcpHeaders(secret, { "mcp-session-id": session }) : mcpHeaders(secret);
  return raw(port, headers, rpc("tools/list"));
}

/**
 * The text a client reads from a call: a tool result's content for a
 * registered tool, or a JSON-RPC error's message for one the server never
 * registered.
 */
function clientText(body: unknown): string {
  const parsed = body as {
    result?: { content?: { text?: string }[] };
    error?: { message?: string };
  };
  return parsed.result?.content?.[0]?.text ?? parsed.error?.message ?? JSON.stringify(body);
}

function isError(body: unknown): boolean {
  return (body as { result?: { isError?: boolean } }).result?.isError === true;
}

function toolNames(body: unknown): string[] {
  const result = (body as { result?: { tools?: { name?: string }[] } }).result;
  return (result?.tools ?? []).map((tool) => tool.name ?? "");
}

interface Started {
  port: number;
  secret: string;
  id: string;
  store: McpStore;
  board: AskBoard;
  log: Logger;
  /** The tokens of the requests the door has authenticated so far, in order. A request is counted when its headers arrive. */
  admitted: string[];
  /** Puts the route on, or takes it off, to match the store's switch, which is what McpService does after a switch change. */
  attach: () => void;
}

async function start(options: {
  read?: McpReadDesk;
  confirm?: McpConfirmer;
  grants?: Partial<McpGrants>;
  /** The handler's clock, for a test that moves it. The real clock when left out. */
  now?: () => number;
} = {}): Promise<Started> {
  const dir = tempDir("cleric-mcp-revocation-");
  const store = new McpStore(dir);
  await store.setEnabled(true);
  const created = await store.create("Probe");
  const id = created.state.tokens[0]?.id ?? "";
  if (options.grants) await store.setGrants(id, options.grants);
  const log = new Logger(null);
  const board = new AskBoard();
  const admitted: string[] = [];
  const server = new OverlayServer(() => [], log, { auth: testAuth() });
  servers.push(server);
  const handler = createMcpRouteHandler({
    desk: options.read ?? desk(),
    tokens: () => store.records(),
    log,
    version: "0.40.1",
    confirm: options.confirm,
    board,
    now: options.now,
    markUsed: (tokenId) => {
      admitted.push(tokenId);
    },
    // The switch is read from the store the way McpService hands it to the handler.
    enabled: () => store.enabled(),
  });
  const attach = () => syncMcpRoute(server, store.enabled(), handler);
  attach();
  const port = await server.start(0);
  return { port, secret: created.secret, id, store, board, log, admitted, attach };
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
      clientInfo: { name: "test", version: "0.40.1" },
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

interface HeldStream {
  /** The session whose stream this is. */
  session: string;
  req: http.ClientRequest;
  chunks: Buffer[];
  /** Set when the desk ended the stream, which is the only way it ends while the test holds it. */
  ended: boolean;
  text(): string;
  /** How many Ask notifications have arrived on the stream. */
  pushes(): number;
}

/**
 * Opens a session and holds its GET open, the notification stream. The
 * response has arrived by the time this settles, so the desk has seen the
 * GET open and counts the session as connected.
 */
async function hold(port: number, secret: string): Promise<HeldStream> {
  const session = await openSession(port, secret);
  return openStream(port, { ...mcpHeaders(secret, { accept: "text/event-stream" }), "mcp-session-id": session }, session);
}

function openStream(port: number, headers: Record<string, string>, session: string): Promise<HeldStream> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const flags = { ended: false };
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: "GET",
      path: "/mcp",
      headers,
    }, (res) => {
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      // The response ending and its socket closing are the stream ending.
      res.on("end", () => {
        flags.ended = true;
      });
      res.on("close", () => {
        flags.ended = true;
      });
      resolve({
        session,
        req,
        chunks,
        get ended() {
          return flags.ended;
        },
        text: () => Buffer.concat(chunks).toString("utf8"),
        pushes: () => Buffer.concat(chunks).toString("utf8").split(ASK_NOTIFICATION).length - 1,
      });
    });
    req.on("error", reject);
    req.end();
  });
}

function card(questionId: string, question: string): AskQuestionCard {
  return { questionId, displayName: "Ada", platform: "twitch", question };
}

/** What the desk does with a viewer's question: offers it to whoever is connected, and pushes it to every held stream. */
function ask(board: AskBoard, question: AskQuestionCard): void {
  board.offer(question);
  board.notify(question);
}

/**
 * How long a pushed question needs to reach a stream it is delivered to. It
 * is the same window a test first sees a delivered push inside, so a push
 * that is withheld is missing for as long as a delivered one took to arrive.
 */
const PUSH_WINDOW_MS = 400;

async function until(check: () => boolean, ms = PUSH_WINDOW_MS): Promise<boolean> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < ms) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return check();
}

async function quiet(ms = PUSH_WINDOW_MS): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("#607 a session's category-gated read follows the stored grant", () => {
  it("answers a downgraded session's unban_requests_list with the stateless refusal and never asks the desk", async () => {
    const unbanRequests = vi.fn(async () => [REQUEST]);
    const started = await start({ read: desk({ unbanRequests }), grants: { moderation: true, ask: true } });
    const session = await openSession(started.port, started.secret);

    // While the grant stands, the session serves the read the moderation category gates.
    const working = await callTool(started.port, started.secret, "unban_requests_list", {}, session);
    expect(working.status).toBe(200);
    expect(isError(working.body)).toBe(false);
    expect(JSON.parse(clientText(working.body))).toEqual([{ id: "req-1", user: "Allie", text: "please let me back", createdAt: 100 }]);
    expect(unbanRequests).toHaveBeenCalledTimes(1);

    await started.store.setGrants(started.id, { moderation: false });

    // The stateless path builds from the stored grants, so it withholds the read.
    const stateless = await callTool(started.port, started.secret, "unban_requests_list", {});
    expect(stateless.status).toBe(200);
    expect(clientText(stateless.body)).toBe("Tool unban_requests_list not found");

    // The session still lists the tool it opened with, but the call is refused: the text is the one the stateless
    // call reads, in the error-result shape every refusal inside a session already has.
    const inSession = await callTool(started.port, started.secret, "unban_requests_list", {}, session);
    expect(inSession.status).toBe(200);
    expect(isError(inSession.body)).toBe(true);
    expect(clientText(inSession.body)).toBe(clientText(stateless.body));
    expect(clientText(inSession.body)).toBe("Tool unban_requests_list not found");
    // The queue was not read again: the refusal came before the desk.
    expect(unbanRequests).toHaveBeenCalledTimes(1);

    expect(toolNames((await listTools(started.port, started.secret, session)).body)).toContain("unban_requests_list");
    expect(toolNames((await listTools(started.port, started.secret)).body)).not.toContain("unban_requests_list");
  });

  it("keeps a still-granted read working after an unrelated category is removed, and the narrowing does not close the session", async () => {
    const unbanRequests = vi.fn(async () => [REQUEST]);
    const streamUpdate = vi.fn(async () => ({ results: [{ platform: "twitch", ok: true, message: "done" }] }));
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    const started = await start({
      read: desk({ unbanRequests, askProfiles: async () => askScreen(), streamUpdate }),
      confirm,
      grants: { moderation: true, speech: true, channel: true, ask: true },
    });
    const session = await openSession(started.port, started.secret);

    expect(isError((await callTool(started.port, started.secret, "unban_requests_list", {}, session)).body)).toBe(false);
    expect(isError((await callTool(started.port, started.secret, "ask_memory_read", { id: "ask" }, session)).body)).toBe(false);

    // An unrelated category goes. The read it has nothing to do with is served as before.
    await started.store.setGrants(started.id, { speech: false });
    const stillGranted = await callTool(started.port, started.secret, "unban_requests_list", {}, session);
    expect(isError(stillGranted.body)).toBe(false);
    expect(JSON.parse(clientText(stillGranted.body))).toEqual([{ id: "req-1", user: "Allie", text: "please let me back", createdAt: 100 }]);
    // The read the removed category gates is withheld, as it was before this change.
    expect(clientText((await callTool(started.port, started.secret, "ask_memory_read", { id: "ask" }, session)).body)).toBe("Tool ask_memory_read not found");

    // The moderation category goes too. Its read is withheld, and nothing else in the session is.
    await started.store.setGrants(started.id, { moderation: false });
    expect(clientText((await callTool(started.port, started.secret, "unban_requests_list", {}, session)).body)).toBe("Tool unban_requests_list not found");

    // A read no category gates, a write the token still holds, and an Ask tool all answer through the same session.
    const status = await callTool(started.port, started.secret, "status_read", {}, session);
    expect(status.status).toBe(200);
    expect(clientText(status.body)).toContain("ace");
    const edits = { edits: [{ platform: "twitch", title: "New title" }] };
    const written = await callTool(started.port, started.secret, "stream_update", edits, session);
    expect(written.status).toBe(200);
    expect(clientText(written.body)).toContain("twitch");
    expect(streamUpdate).toHaveBeenCalledTimes(1);
    expect(isError((await callTool(started.port, started.secret, "ask_pending", {}, session)).body)).toBe(false);
    expect(unbanRequests).toHaveBeenCalledTimes(2);
  });

  it("re-checks every read that needs a category, by the classification the tool list is built from", async () => {
    // The reads a category gates today. A read added to the category table later joins this test on its own.
    const gated = READ_TOOL_NAMES.filter((name) => toolCategory(name) !== null);
    expect(gated).toEqual(["unban_requests_list", "ask_memory_read", "thumbnail_style_read", "audit_recent"]);

    const everything = defaultMcpGrants();
    for (const { key } of MCP_CATEGORIES) everything[key] = true;
    everything.ask = true;
    const started = await start({ read: desk({ unbanRequests: async () => [REQUEST], askProfiles: async () => askScreen() }), grants: everything });
    const session = await openSession(started.port, started.secret);

    for (const name of gated) {
      const category = toolCategory(name);
      if (!category) throw new Error(`${name} has no category`);
      const args = name === "ask_memory_read" ? { id: "ask" } : {};

      // Granted when the session opened, so the tool is on the session and the read is served.
      expect(isError((await callTool(started.port, started.secret, name, args, session)).body), name).toBe(false);

      // The category comes off the stored token. The session's next call for it is the refusal a stateless call gets.
      await started.store.setGrants(started.id, { [category]: false } as Partial<McpGrants>);
      const inSession = await callTool(started.port, started.secret, name, args, session);
      expect(isError(inSession.body), name).toBe(true);
      expect(clientText(inSession.body), name).toBe(`Tool ${name} not found`);
      expect(clientText(inSession.body), name).toBe(clientText((await callTool(started.port, started.secret, name, args)).body));

      // Back on the stored token, the same session serves the read again. The session follows the store both ways.
      await started.store.setGrants(started.id, { [category]: true } as Partial<McpGrants>);
      expect(isError((await callTool(started.port, started.secret, name, args, session)).body), name).toBe(false);
    }
  });

  it("refuses the read when the token is revoked after the door admitted the call and before its body arrived", async () => {
    const unbanRequests = vi.fn(async () => [REQUEST]);
    const started = await start({ read: desk({ unbanRequests }), grants: { moderation: true, ask: true } });
    const session = await openSession(started.port, started.secret);
    const call = rpc("tools/call", { name: "unban_requests_list", arguments: {} });

    // The door has authenticated this request. Its call has not run.
    let admitted = started.admitted.length;
    const throughSession = slowRequest(started.port, started.secret, call, session);
    expect(await until(() => started.admitted.length === admitted + 1)).toBe(true);
    await started.store.revoke(started.id);
    // The revocation took the session with it, so the call ends as one to a session the desk has closed.
    const closed = await throughSession();
    expect(closed.status).toBe(404);
    expect((closed.body as { error?: { message?: string } }).error?.message).toBe("Session not found");

    // The same call with no session id, on the path that builds a server for each request.
    const second = await started.store.create("Second");
    const secondId = second.state.tokens.find((token) => token.label === "Second")?.id ?? "";
    await started.store.setGrants(secondId, { moderation: true });
    admitted = started.admitted.length;
    const stateless = slowRequest(started.port, second.secret, call);
    expect(await until(() => started.admitted.length === admitted + 1)).toBe(true);
    await started.store.revoke(secondId);
    const refused = await stateless();
    expect(refused.status).toBe(200);
    expect(isError(refused.body)).toBe(true);
    expect(clientText(refused.body)).toBe("Tool unban_requests_list not found");

    // Neither call reached the queue.
    expect(unbanRequests).not.toHaveBeenCalled();
  });

  it("has no resource carrying a read a category gates, so the per-call re-check on the tool path leaves no second way to a gated read", () => {
    // Every resource is registered for every token, in a session and out of one, and a resource read is not re-checked
    // against the token. No resource names a category-gated read today. The day one does, that read needs the same
    // re-check on the resource path, and this is where the addition is caught.
    for (const resource of MCP_RESOURCES) {
      expect(toolCategory(resource.tool), resource.uri).toBeNull();
    }
  });
});

describe("#608 a held Ask session follows its token", () => {
  it("pushes no question to a revoked token's stream, closes the stream, and stops counting the session", async () => {
    const started = await start({ grants: { ask: true } });
    const held = await hold(started.port, started.secret);
    try {
      // Control: while the token is valid, a question reaches the stream.
      ask(started.board, card("q-1", "where is the dragon"));
      expect(await until(() => held.pushes() === 1)).toBe(true);
      expect(held.text()).toContain("where is the dragon");
      expect(started.board.connected()).toBe(true);
      expect(held.ended).toBe(false);

      await started.store.revoke(started.id);

      // A fresh request and one sent through the session are refused the same way at the door.
      const fresh = await callTool(started.port, started.secret, "ask_pending", {});
      expect(fresh.status).toBe(401);
      expect(fresh.text).toBe("{}");
      const through = await callTool(started.port, started.secret, "ask_pending", {}, held.session);
      expect(through.status).toBe(401);
      expect(through.text).toBe(fresh.text);

      // The next question does not reach the stream, in the window the first one arrived in.
      ask(started.board, card("q-2", "who is on first"));
      await quiet();
      expect(held.text()).not.toContain("who is on first");
      expect(held.pushes()).toBe(1);

      // The stream the dead token held is closed, and the desk no longer counts the session.
      expect(await until(() => held.ended, 2_000)).toBe(true);
      expect(started.board.connected()).toBe(false);
    } finally {
      held.req.destroy();
    }
  });

  it("drops a revoked token's session on the desk's next count, before any further question", async () => {
    const started = await start({ grants: { ask: true } });
    const held = await hold(started.port, started.secret);
    try {
      ask(started.board, card("q-1", "where is the dragon"));
      expect(await until(() => held.pushes() === 1)).toBe(true);

      await started.store.revoke(started.id);

      // No question was pushed. The desk asks who is connected and the dead session is gone.
      expect(started.board.connected()).toBe(false);
      expect(await until(() => held.ended, 2_000)).toBe(true);

      // A question offered afterwards reaches nothing, and the revoked secret cannot open a session again.
      ask(started.board, card("q-2", "who is on first"));
      await quiet();
      expect(held.text()).not.toContain("who is on first");
      const reopen = await raw(started.port, mcpHeaders(started.secret), JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "test", version: "0.40.1" } },
      }));
      expect(reopen.status).toBe(401);
      expect(reopen.text).toBe("{}");
    } finally {
      held.req.destroy();
    }
  });

  it("does the same once the token's expiry has passed", async () => {
    let clock = 1_700_000_000_000;
    const started = await start({ grants: { ask: true }, now: () => clock });
    await started.store.setExpiry(started.id, clock + 60_000);
    const held = await hold(started.port, started.secret);
    try {
      ask(started.board, card("q-1", "where is the dragon"));
      expect(await until(() => held.pushes() === 1)).toBe(true);

      // The clock reaches the expiry.
      clock += 60_000;

      const fresh = await callTool(started.port, started.secret, "ask_pending", {});
      expect(fresh.status).toBe(401);
      expect(fresh.text).toBe("{}");
      expect((await callTool(started.port, started.secret, "ask_pending", {}, held.session)).text).toBe(fresh.text);

      ask(started.board, card("q-2", "who is on first"));
      await quiet();
      expect(held.pushes()).toBe(1);
      expect(await until(() => held.ended, 2_000)).toBe(true);
      expect(started.board.connected()).toBe(false);
    } finally {
      held.req.destroy();
    }
  });

  it("does the same when the switch is turned off", async () => {
    const started = await start({ grants: { ask: true } });
    const held = await hold(started.port, started.secret);
    try {
      ask(started.board, card("q-1", "where is the dragon"));
      expect(await until(() => held.pushes() === 1)).toBe(true);

      // The switch goes off, and the route comes off with it.
      await started.store.setEnabled(false);
      started.attach();

      // The door answers a request through the session as it answers a fresh one.
      const fresh = await raw(started.port, mcpHeaders(started.secret), rpc("tools/list"));
      const through = await raw(started.port, mcpHeaders(started.secret, { "mcp-session-id": held.session }), rpc("tools/list"));
      expect(fresh.status).toBe(404);
      expect(through.status).toBe(fresh.status);
      expect(through.text).toBe(fresh.text);

      ask(started.board, card("q-2", "who is on first"));
      await quiet();
      expect(held.pushes()).toBe(1);
      expect(await until(() => held.ended, 2_000)).toBe(true);
      expect(started.board.connected()).toBe(false);
    } finally {
      held.req.destroy();
    }
  });

  it("does the same when the Ask grant is taken off the token", async () => {
    const started = await start({ grants: { ask: true } });
    const held = await hold(started.port, started.secret);
    try {
      ask(started.board, card("q-1", "where is the dragon"));
      expect(await until(() => held.pushes() === 1)).toBe(true);

      await started.store.setGrants(started.id, { ask: false });

      // The token still works, so a request carrying the old session id is answered like any request of this token,
      // and the Ask tools are withheld from it the way they are from a fresh one.
      const fresh = await listTools(started.port, started.secret);
      const through = await listTools(started.port, started.secret, held.session);
      expect(fresh.status).toBe(200);
      expect(toolNames(fresh.body)).not.toContain("ask_pending");
      expect(through.body).toEqual(fresh.body);
      const askFresh = await callTool(started.port, started.secret, "ask_pending", {});
      expect(isError(askFresh.body)).toBe(true);
      expect((await callTool(started.port, started.secret, "ask_pending", {}, held.session)).body).toEqual(askFresh.body);

      ask(started.board, card("q-2", "who is on first"));
      await quiet();
      expect(held.pushes()).toBe(1);
      expect(await until(() => held.ended, 2_000)).toBe(true);
      expect(started.board.connected()).toBe(false);
    } finally {
      held.req.destroy();
    }
  });

  it("keeps delivering to a still-valid token's session while the other token's sessions are dropped", async () => {
    const started = await start({ grants: { ask: true } });
    const keeper = await started.store.create("Keeper");
    // The record is looked up by its label: the list holds the first token too.
    await started.store.setGrants(keeper.state.tokens.find((token) => token.label === "Keeper")?.id ?? "", { ask: true });

    // The desk holds these in this order: one the revoke will kill, one it will not, and one more it will kill.
    const doomed = await hold(started.port, started.secret);
    const kept = await hold(started.port, keeper.secret);
    const spare = await hold(started.port, started.secret);
    try {
      ask(started.board, card("q-1", "where is the dragon"));
      expect(await until(() => doomed.pushes() === 1 && kept.pushes() === 1 && spare.pushes() === 1)).toBe(true);

      await started.store.revoke(started.id);

      // The next question reaches the stream whose token is valid, and only that one.
      ask(started.board, card("q-2", "who is on first"));
      expect(await until(() => kept.pushes() === 2)).toBe(true);
      expect(kept.text()).toContain("who is on first");
      expect(doomed.text()).not.toContain("who is on first");
      expect(spare.text()).not.toContain("who is on first");
      // Both of the revoked token's streams close, the one the desk opened first and the one after the valid session.
      expect(await until(() => doomed.ended && spare.ended, 2_000)).toBe(true);
      expect(kept.ended).toBe(false);

      // The desk still counts the valid session, and it still answers.
      expect(started.board.connected()).toBe(true);
      const pending = await callTool(started.port, keeper.secret, "ask_pending", {}, kept.session);
      expect(pending.status).toBe(200);
      expect(isError(pending.body)).toBe(false);
      expect(clientText(pending.body)).toContain("who is on first");
    } finally {
      doomed.req.destroy();
      kept.req.destroy();
      spare.req.destroy();
    }
  });

  it("closes the held stream when the switch is turned off through McpService", async () => {
    const dir = tempDir("cleric-mcp-revocation-service-");
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    servers.push(server);
    const board = new AskBoard();
    const service = new McpService({ dir, log, server, version: "0.40.1", desk: () => desk(), board });
    await service.setEnabled(true);
    service.attach();
    const port = await server.start(0);
    const created = await service.generate("Asker");
    await service.setGrants(created.state.tokens[0]?.id ?? "", { ask: true });
    const held = await hold(port, created.secret);
    try {
      ask(board, card("q-1", "where is the dragon"));
      expect(await until(() => held.pushes() === 1)).toBe(true);

      await service.setEnabled(false);

      ask(board, card("q-2", "who is on first"));
      await quiet();
      expect(held.pushes()).toBe(1);
      expect(await until(() => held.ended, 2_000)).toBe(true);
      expect(board.connected()).toBe(false);

      // The switch back on opens the door again, and a client can open a new session.
      await service.setEnabled(true);
      ask(board, card("q-3", "what is the answer"));
      await quiet();
      expect(held.pushes()).toBe(1);
      const reopened = await hold(port, created.secret);
      try {
        ask(board, card("q-4", "why is the sky blue"));
        expect(await until(() => reopened.pushes() === 1)).toBe(true);
      } finally {
        reopened.req.destroy();
      }
    } finally {
      held.req.destroy();
    }
  });
});
