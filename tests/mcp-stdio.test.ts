import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "./helpers/tmp";

const children: ChildProcessWithoutNullStreams[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

function script(): string {
  return path.join(process.cwd(), "scripts/mcp-stdio.mjs");
}

function listen(token?: string): Promise<{ port: number; hits: { method: string; path: string; authorization: string; session: string }[] }> {
  const hits: { method: string; path: string; authorization: string; session: string }[] = [];
  const server = http.createServer((req, res) => {
    // The shim asks /health, with no token, before it presents a bearer. The
    // answer is not one of the MCP hits the tests assert on. It carries a
    // fresh challenge and a proof the shim checks against its own token.
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(healthBody(token)));
      return;
    }
    const hit = {
      method: req.method ?? "",
      path: req.url ?? "",
      authorization: String(req.headers.authorization ?? ""),
      session: String(req.headers["mcp-session-id"] ?? ""),
    };
    hits.push(hit);
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      res.write("data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\"}\n\n");
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 7, result: { tools: [] } }));
    });
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      resolve({ port, hits });
    });
  });
}

function start(env: NodeJS.ProcessEnv, args: string[] = []): ChildProcessWithoutNullStreams {
  const child = spawn(process.execPath, [script(), ...args], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.push(child);
  return child;
}

function readStdout(child: ChildProcessWithoutNullStreams, count: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("stdio shim timed out")), 3000);
    const onData = (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n").map((line) => line.trim()).filter(Boolean);
      if (lines.length >= count) {
        clearTimeout(timer);
        child.stdout.off("data", onData);
        resolve(lines);
      }
    };
    child.stdout.on("data", onData);
  });
}

describe("mcp stdio shim", () => {
  it("forwards a bearer to loopback and keeps the session, without putting the token on the command line", async () => {
    const secret = "shim-secret-not-a-real-token";
    const desk = await listen(secret);
    const child = start({
      STREAM_CLERIC_MCP_TOKEN: secret,
      STREAM_CLERIC_MCP_PORT: String(desk.port),
    }, [secret]);
    const lines = readStdout(child, 2);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) + "\n");
    const output = (await lines).join("\n");
    expect(output).toContain("\"tools\":[]");
    expect(output).toContain("notifications/message");
    expect(output).not.toContain(secret);
    const post = desk.hits.find((hit) => hit.method === "POST");
    const get = desk.hits.find((hit) => hit.method === "GET");
    expect(post?.path).toBe("/mcp");
    expect(post?.authorization).toBe(`Bearer ${secret}`);
    expect(post?.path).not.toContain(secret);
    expect(get?.path).toBe("/mcp");
    expect(get?.session).toBe("sess-1");
    expect(get?.authorization).toBe(`Bearer ${secret}`);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/list" }) + "\n");
    await until(() => desk.hits.filter((hit) => hit.method === "POST").length >= 2);
    const second = desk.hits.filter((hit) => hit.method === "POST")[1];
    expect(second?.session).toBe("sess-1");
  });

  it("reads a private token file where its permissions can be checked, and refuses one on Windows", async () => {
    const secret = "file-secret-not-a-real-token";
    const dir = tempDir("cleric-mcp-shim-");
    const file = path.join(dir, "token");
    fs.writeFileSync(file, `${secret}\n`, { mode: 0o600 });
    const desk = await listen(secret);
    if (process.platform === "win32") {
      // Windows mode bits do not carry an ACL. The shim refuses rather than use
      // a file whose privacy it could not check.
      const refused = await exited(start({
        STREAM_CLERIC_MCP_TOKEN: "",
        STREAM_CLERIC_MCP_TOKEN_FILE: file,
        STREAM_CLERIC_MCP_PORT: String(desk.port),
      }));
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("private");
      expect(refused.stderr).not.toContain(secret);
      expect(desk.hits).toHaveLength(0);
    } else {
      const child = start({
        STREAM_CLERIC_MCP_TOKEN: "",
        STREAM_CLERIC_MCP_TOKEN_FILE: file,
        STREAM_CLERIC_MCP_PORT: String(desk.port),
      });
      const lines = readStdout(child, 1);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) + "\n");
      expect((await lines).join("\n")).not.toContain(secret);
      expect(desk.hits[0]?.authorization).toBe(`Bearer ${secret}`);
      const stopped = exited(child);
      child.kill();
      await stopped;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const before = desk.hits.length;

    if (process.platform !== "win32") {
      const open = path.join(dir, "open-token");
      fs.writeFileSync(open, `${secret}\n`, { mode: 0o644 });
      const result = await exited(start({
        STREAM_CLERIC_MCP_TOKEN: "",
        STREAM_CLERIC_MCP_TOKEN_FILE: open,
        STREAM_CLERIC_MCP_PORT: String(desk.port),
      }, [secret]));
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("private");
      expect(result.stderr).not.toContain(secret);
      expect(desk.hits).toHaveLength(before);
    }

    const beforeMissing = desk.hits.length;
    const missing = await exited(start({
      STREAM_CLERIC_MCP_TOKEN: "",
      STREAM_CLERIC_MCP_TOKEN_FILE: "",
      STREAM_CLERIC_MCP_PORT: String(desk.port),
    }, [secret]));
    expect(missing.code).toBe(1);
    expect(missing.stderr).not.toContain(secret);
    expect(desk.hits).toHaveLength(beforeMissing);
  });

  it("recovers from a session the desk closed: a fresh one is opened from the client's initialize, the request is sent again under it, and the notification stream follows", async () => {
    const desk = await sessionDesk();
    const child = start({ STREAM_CLERIC_MCP_TOKEN: "shim-secret-not-a-real-token", STREAM_CLERIC_MCP_PORT: String(desk.port) });
    const seen = stdoutOf(child);
    child.stdin.write(initialize(1) + "\n");
    await until(() => seen().some((message) => message.id === 1 && message.result?.session === "sess-1"));
    child.stdin.write(toolCall(2) + "\n");
    await until(() => seen().some((message) => message.id === 2 && message.result?.session === "sess-1"));

    // The desk closes the session after a quiet half hour, and from then on answers every request carrying its id with "Session not found".
    desk.sweep();
    child.stdin.write(toolCall(3) + "\n");
    await until(() => seen().some((message) => message.id === 3));

    // The client gets its answer under a fresh session, once. It never sees the refusal, nor a second answer to its initialize.
    expect(seen().filter((message) => message.id === 3)).toEqual([{ jsonrpc: "2.0", id: 3, result: { session: "sess-2" } }]);
    expect(seen().filter((message) => message.id === 1)).toHaveLength(1);
    expect(JSON.stringify(seen())).not.toContain("Session not found");
    const posts = desk.hits.filter((hit) => hit.method === "POST");
    const initializes = posts.filter((hit) => hit.body?.method === "initialize");
    // The fresh session was opened by the client's own initialize, sent as it arrived and with no session id.
    expect(initializes.map((hit) => hit.session)).toEqual(["", ""]);
    expect(initializes[1]?.body).toEqual(JSON.parse(initialize(1)));
    expect(posts.filter((hit) => hit.body?.id === 3).map((hit) => hit.session)).toEqual(["sess-1", "sess-2"]);

    // The notification stream is let go on the closed session and held open on the new one, where a notification reaches the client.
    await until(() => desk.streams.find((stream) => stream.session === "sess-1")?.closed === true);
    await until(() => seen().some((message) => message.method === "notifications/message" && message.params?.session === "sess-2"));
    expect(desk.hits.filter((hit) => hit.method === "GET").map((hit) => hit.session)).toEqual(["sess-1", "sess-2"]);

    // The next request goes out under the new session, with nothing left to recover from.
    child.stdin.write(toolCall(4) + "\n");
    await until(() => seen().some((message) => message.id === 4));
    expect(desk.hits.filter((hit) => hit.body?.id === 4).map((hit) => hit.session)).toEqual(["sess-2"]);
    expect(desk.hits.filter((hit) => hit.body?.method === "initialize")).toHaveLength(2);
  });

  it("opens one fresh session for every request that finds the session gone, not one for each", async () => {
    const desk = await sessionDesk();
    const child = start({ STREAM_CLERIC_MCP_TOKEN: "shim-secret-not-a-real-token", STREAM_CLERIC_MCP_PORT: String(desk.port) });
    const seen = stdoutOf(child);
    child.stdin.write(initialize(1) + "\n");
    await until(() => seen().some((message) => message.id === 1 && message.result?.session === "sess-1"));

    // Two requests arrive together after the session closed, and both find it gone.
    desk.sweep();
    child.stdin.write(toolCall(2) + "\n" + toolCall(3) + "\n");
    await until(() => seen().filter((message) => message.id === 2 || message.id === 3).length === 2);
    for (const id of [2, 3]) expect(seen().filter((message) => message.id === id)).toEqual([{ jsonrpc: "2.0", id, result: { session: "sess-2" } }]);
    expect(desk.hits.filter((hit) => hit.body?.method === "initialize")).toHaveLength(2);
    await until(() => seen().some((message) => message.method === "notifications/message" && message.params?.session === "sess-2"));
    expect(desk.hits.filter((hit) => hit.method === "GET").map((hit) => hit.session)).toEqual(["sess-1", "sess-2"]);
  });

  it("recovers a request once at most: a second Session not found reaches the client as it is", async () => {
    const desk = await sessionDesk();
    const child = start({ STREAM_CLERIC_MCP_TOKEN: "shim-secret-not-a-real-token", STREAM_CLERIC_MCP_PORT: String(desk.port) });
    const seen = stdoutOf(child);
    child.stdin.write(initialize(1) + "\n");
    await until(() => seen().some((message) => message.id === 1 && message.result?.session === "sess-1"));

    // The fresh session is closed before the retried request can reach it, so that request is refused as well.
    desk.sweep();
    desk.sweepOnOpen();
    child.stdin.write(toolCall(2) + "\n");
    await until(() => seen().some((message) => message.error));

    // One recovery was tried, and the refusal of the retry is the desk's own answer, passed along unchanged.
    expect(seen().filter((message) => message.error)).toEqual([{ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Session not found" } }]);
    expect(seen().filter((message) => message.id === 2)).toEqual([]);
    expect(desk.hits.filter((hit) => hit.body?.method === "initialize")).toHaveLength(2);
    expect(desk.hits.filter((hit) => hit.body?.id === 2).map((hit) => hit.session)).toEqual(["sess-1", "sess-2"]);
  });

  it("drops a session the restarted desk no longer knows when the client initializes again, instead of carrying the dead id", async () => {
    const desk = await sessionDesk();
    const child = start({ STREAM_CLERIC_MCP_TOKEN: "shim-secret-not-a-real-token", STREAM_CLERIC_MCP_PORT: String(desk.port) });
    const seen = stdoutOf(child);
    child.stdin.write(initialize(1) + "\n");
    await until(() => seen().some((message) => message.id === 1 && message.result?.session === "sess-1"));

    // The desk restarted, so it no longer knows the session the shim holds. The
    // client initializes again: the stale id is dropped and the client's own
    // initialize opens a fresh session, with no extra initialize on its behalf.
    desk.sweep();
    child.stdin.write(initialize(5) + "\n");
    await until(() => seen().some((message) => message.id === 5));
    expect(seen().filter((message) => message.id === 5)).toEqual([{ jsonrpc: "2.0", id: 5, result: { session: "sess-2" } }]);
    expect(seen().filter((message) => message.error)).toEqual([]);
    // Both initializes are the client's own, and neither carried the dead id.
    expect(desk.hits.filter((hit) => hit.body?.method === "initialize").map((hit) => hit.session)).toEqual(["", ""]);
  });

  it("leaves a request that carried no session id alone, though the client's initialize is held", async () => {
    // A token the desk gives no session to: its initialize is answered without one, so nothing the shim sends carries one. The real desk never answers such a request "Session not found". This desk is made to, to show the shim does not try to recover it.
    const desk = await sessionDesk({ stateless: true });
    const child = start({ STREAM_CLERIC_MCP_TOKEN: "shim-secret-not-a-real-token", STREAM_CLERIC_MCP_PORT: String(desk.port) });
    const seen = stdoutOf(child);
    child.stdin.write(initialize(1) + "\n");
    await until(() => seen().some((message) => message.id === 1));
    child.stdin.write(toolCall(2) + "\n");
    await until(() => seen().some((message) => message.error));
    expect(seen().filter((message) => message.error)).toEqual([{ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Session not found" } }]);
    expect(desk.hits.filter((hit) => hit.body?.method === "initialize")).toHaveLength(1);
  });

  it("refuses a port squatter before presenting the bearer", async () => {
    const secret = "shim-secret-not-a-real-token";
    const squatter = await healthServer("someone-else");
    const child = start({ STREAM_CLERIC_MCP_TOKEN: secret, STREAM_CLERIC_MCP_PORT: String(squatter.port) });
    const done = exited(child);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) + "\n");
    const result = await done;
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not Stream Cleric");
    expect(result.stderr).not.toContain(secret);
    // It asked /health with no token, and nothing that carried the bearer was sent.
    expect(squatter.hits.some((hit) => hit.path === "/health")).toBe(true);
    expect(squatter.hits.every((hit) => hit.authorization === "")).toBe(true);
  });

  it("refuses a right-name squatter that offers no proof", async () => {
    const secret = "shim-secret-not-a-real-token";
    const squatter = await healthServer("stream-cleric");
    const child = start({ STREAM_CLERIC_MCP_TOKEN: secret, STREAM_CLERIC_MCP_PORT: String(squatter.port) });
    const done = exited(child);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) + "\n");
    // A shim without the proof check would stay alive and keep talking; a
    // fixed shim refuses and exits before presenting the bearer.
    const result = await Promise.race([done, delay(800).then(() => null)]);
    expect(result?.code).toBe(1);
    expect(result?.stderr).toContain("not Stream Cleric");
    expect(result?.stderr).not.toContain(secret);
    expect(squatter.hits.some((hit) => hit.path === "/health")).toBe(true);
    expect(squatter.hits.every((hit) => hit.authorization === "")).toBe(true);
  });

  it("refuses a proof computed from a different token", async () => {
    const secret = "shim-secret-not-a-real-token";
    const squatter = await healthServer("stream-cleric", "some-other-token");
    const child = start({ STREAM_CLERIC_MCP_TOKEN: secret, STREAM_CLERIC_MCP_PORT: String(squatter.port) });
    const done = exited(child);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) + "\n");
    const result = await Promise.race([done, delay(800).then(() => null)]);
    expect(result?.code).toBe(1);
    expect(result?.stderr).toContain("not Stream Cleric");
    expect(result?.stderr).not.toContain(secret);
    expect(squatter.hits.every((hit) => hit.authorization === "")).toBe(true);
  });

  it("answers the client with an error when a desk request never answers", async () => {
    const desk = await silentDesk();
    const child = start({
      STREAM_CLERIC_MCP_TOKEN: "shim-secret-not-a-real-token",
      STREAM_CLERIC_MCP_PORT: String(desk.port),
      STREAM_CLERIC_MCP_TIMEOUT_MS: "150",
    });
    const seen = stdoutOf(child);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) + "\n");
    await until(() => seen().some((message) => message.id === 7));
    expect(seen().filter((message) => message.id === 7)).toEqual([
      { jsonrpc: "2.0", id: 7, error: { code: -32000, message: "The assistant server did not answer in time." } },
    ]);
  });
});

/** A fresh challenge and the proof a shim holding `token` expects for it. */
function healthBody(token?: string): Record<string, unknown> {
  const challenge = randomBytes(32).toString("hex");
  const digest = token ? createHash("sha256").update(token).digest("hex") : "";
  const proofs = digest ? [createHmac("sha256", digest).update(challenge).digest("hex")] : [];
  return { ok: true, service: "stream-cleric", stage: 1, challenge, proofs };
}

/** A loopback server that answers /health with the given service name (and, for a token, a valid proof) and records every hit. */
function healthServer(service: string, token?: string): Promise<{
  port: number;
  hits: { method: string; path: string; authorization: string }[];
}> {
  const hits: { method: string; path: string; authorization: string }[] = [];
  const server = http.createServer((req, res) => {
    hits.push({
      method: req.method ?? "",
      path: req.url ?? "",
      authorization: String(req.headers.authorization ?? ""),
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...healthBody(token), service }));
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ port: address && typeof address === "object" ? address.port : 0, hits });
    });
  });
}

/** A desk that answers the identity probe, then leaves every MCP request unanswered. */
function silentDesk(token = "shim-secret-not-a-real-token"): Promise<{ port: number }> {
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(healthBody(token)));
      return;
    }
    // Deliberately no response, so the shim's request timeout is the only way out.
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ port: address && typeof address === "object" ? address.port : 0 });
    });
  });
}

/**
 * A desk with sessions, the way the real one behaves for a token with the
 * Ask grant. An initialize sent with no session id opens the next session and
 * names it in the answer's header. A request carrying the open session is
 * answered under it, and one carrying any other session id is answered 404
 * "Session not found", the real desk's answer to a session it no longer
 * holds. A GET on the open session is held open and sends one notification
 * naming that session.
 */
function sessionDesk(options: { stateless?: boolean; token?: string } = {}): Promise<{
  port: number;
  hits: { method: string; body: { id?: number; method?: string } | null; session: string }[];
  streams: { session: string; closed: boolean }[];
  /**
   * Forget the open session, as the desk does after 30 quiet minutes, so
   * every request carrying its id is refused. The stream it opened is left
   * alone here, where the real desk closes it with the session, so a test can
   * see the shim let go of it.
   */
  sweep: () => void;
  /** Also forget each session from the moment it is opened, before any request can reach it. */
  sweepOnOpen: () => void;
}> {
  const stateless = options.stateless ?? false;
  const token = options.token ?? "shim-secret-not-a-real-token";
  const hits: { method: string; body: { id?: number; method?: string } | null; session: string }[] = [];
  const streams: { session: string; closed: boolean }[] = [];
  let opened = 0;
  let open = "";
  let sweepOnNextOpen = false;
  const server = http.createServer((req, res) => {
    // The shim's unauthenticated identity probe. It is not an MCP hit.
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(healthBody(token)));
      return;
    }
    const session = String(req.headers["mcp-session-id"] ?? "");
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const message = body ? JSON.parse(body) as { id?: number; method?: string } : null;
      hits.push({ method: req.method ?? "", body: message, session });
      if (req.method === "GET") {
        if (session !== open) {
          notFound(res);
          return;
        }
        const stream = { session, closed: false };
        streams.push(stream);
        res.on("close", () => {
          stream.closed = true;
        });
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { session } })}\n\n`);
        return;
      }
      if (message?.method === "initialize" && !session) {
        opened += 1;
        open = `sess-${opened}`;
        res.writeHead(200, { "content-type": "application/json", ...(stateless ? {} : { "mcp-session-id": open }) });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { session: stateless ? "" : open } }));
        if (sweepOnNextOpen) open = "";
        return;
      }
      // With no session to carry, a request is answered "Session not found" only where the test asks for it.
      if (session !== open && (session !== "" || stateless)) {
        notFound(res);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: message?.id ?? null, result: { session } }));
    });
  });
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: address && typeof address === "object" ? address.port : 0,
        hits,
        streams,
        sweep: () => {
          open = "";
        },
        sweepOnOpen: () => {
          sweepOnNextOpen = true;
        },
      });
    });
  });
}

/** The desk's own answer to a session it no longer holds. */
function notFound(res: http.ServerResponse): void {
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Session not found" } }));
}

const initialize = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: "2026-07-28", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
const toolCall = (id: number) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "status_read", arguments: {} } });

/** Every message the shim has written to stdout so far. */
function stdoutOf(child: ChildProcessWithoutNullStreams): () => Line[] {
  const seen: Line[] = [];
  let pending = "";
  child.stdout.on("data", (chunk: Buffer) => {
    pending += chunk.toString("utf8");
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) seen.push(JSON.parse(line) as Line);
  });
  return () => seen;
}

interface Line {
  id?: number | null;
  method?: string;
  result?: { session?: string };
  error?: { code?: number; message?: string };
  params?: { session?: string };
}

function exited(child: ChildProcessWithoutNullStreams): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("exit", (code) => {
      setImmediate(() => resolve({ code, stderr }));
    });
  });
}

async function until(ready: () => boolean): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > 4_000) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
