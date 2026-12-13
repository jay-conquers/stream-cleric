import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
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

function listen(): Promise<{ port: number; hits: { method: string; path: string; authorization: string; session: string }[] }> {
  const hits: { method: string; path: string; authorization: string; session: string }[] = [];
  const server = http.createServer((req, res) => {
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
    const desk = await listen();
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

  it("reads a private token file and refuses a token that is only an argument", async () => {
    const secret = "file-secret-not-a-real-token";
    const dir = tempDir("cleric-mcp-shim-");
    const file = path.join(dir, "token");
    fs.writeFileSync(file, `${secret}\n`, { mode: 0o600 });
    const desk = await listen();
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
    const before = desk.hits.length;

    const open = path.join(dir, "open-token");
    fs.writeFileSync(open, `${secret}\n`, { mode: 0o644 });
    if (process.platform !== "win32") {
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
});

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
