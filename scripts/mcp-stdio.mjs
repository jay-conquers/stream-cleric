/**
 * Stdio door for an assistant that cannot POST to loopback itself.
 * It does not listen. The token comes from the environment or a private file, never from argv.
 * A session id from the desk is kept, and a GET holds that session open for a later Ask notification.
 */
import fs from "node:fs";
import http from "node:http";

const token = readToken();
const port = readPort();
if (!token) {
  process.stderr.write("Set STREAM_CLERIC_MCP_TOKEN, or STREAM_CLERIC_MCP_TOKEN_FILE to a private file.\n");
  process.exit(1);
}

let sessionId = "";
let sessionReq = null;
let buffer = "";

process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let split = buffer.indexOf("\n");
  while (split >= 0) {
    const line = buffer.slice(0, split).replace(/\r$/, "").trim();
    buffer = buffer.slice(split + 1);
    split = buffer.indexOf("\n");
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      process.stderr.write("That message was not JSON.\n");
      continue;
    }
    post(message);
  }
});

function post(message) {
  const body = Buffer.from(JSON.stringify(message));
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${token}`,
    "content-length": String(body.length),
  };
  if (sessionId) headers["mcp-session-id"] = sessionId;
  const req = http.request({
    hostname: "127.0.0.1",
    port,
    method: "POST",
    path: "/mcp",
    headers,
  }, (res) => {
    const nextSession = headerValue(res.headers["mcp-session-id"]);
    if (nextSession && nextSession !== sessionId) {
      sessionId = nextSession;
      holdSession();
    }
    const chunks = [];
    res.on("data", (chunk) => chunks.push(chunk));
    res.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      deliver(message?.id, res.statusCode ?? 0, text, String(res.headers["content-type"] ?? ""));
    });
  });
  req.on("error", () => {
    deliver(message?.id, 0, "", "");
  });
  req.end(body);
}

function holdSession() {
  if (!sessionId || sessionReq) return;
  const req = http.request({
    hostname: "127.0.0.1",
    port,
    method: "GET",
    path: "/mcp",
    headers: {
      accept: "text/event-stream",
      authorization: `Bearer ${token}`,
      "mcp-session-id": sessionId,
    },
  }, (res) => {
    if ((res.statusCode ?? 0) !== 200) {
      res.resume();
      sessionReq = null;
      return;
    }
    let pending = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      pending += chunk;
      let split = pending.indexOf("\n\n");
      while (split >= 0) {
        writeSse(pending.slice(0, split));
        pending = pending.slice(split + 2);
        split = pending.indexOf("\n\n");
      }
    });
    res.on("close", () => {
      if (sessionReq === req) sessionReq = null;
    });
  });
  req.on("error", () => {
    if (sessionReq === req) sessionReq = null;
  });
  sessionReq = req;
  req.end();
}

function deliver(id, status, text, contentType) {
  if (contentType.includes("text/event-stream")) {
    writeSse(text);
    return;
  }
  const trimmed = text.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && parsed.jsonrpc) {
        writeLine(JSON.stringify(parsed));
        return;
      }
    } catch {
      // Fall through to a plain error. The body is not copied.
    }
  }
  if (id === undefined || id === null || status === 200 || status === 202) return;
  const message = status === 401 ? "The assistant token was refused." : "The assistant server is not answering.";
  writeLine(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } }));
}

function writeSse(text) {
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      writeLine(JSON.stringify(JSON.parse(data)));
    } catch {
      // A comment or a partial event is not a message.
    }
  }
}

function writeLine(line) {
  process.stdout.write(`${line}\n`);
}

function headerValue(value) {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return (value[0] ?? "").trim();
  return "";
}

function readPort() {
  const raw = (process.env.STREAM_CLERIC_MCP_PORT ?? "").trim();
  if (!raw) return 4777;
  if (!/^\d+$/.test(raw)) fail("STREAM_CLERIC_MCP_PORT must be the overlay port.");
  const parsed = Number(raw);
  if (parsed < 1 || parsed > 65535) fail("STREAM_CLERIC_MCP_PORT must be the overlay port.");
  return parsed;
}

function readToken() {
  const fromEnv = (process.env.STREAM_CLERIC_MCP_TOKEN ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (fromEnv) return fromEnv;
  const file = (process.env.STREAM_CLERIC_MCP_TOKEN_FILE ?? "").trim();
  if (!file) return "";
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return "";
  }
  if (!stat.isFile()) return "";
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
    fail("The token file must be private to your user.");
  }
  return fs.readFileSync(file, "utf8").replace(/[\u0000-\u001f\u007f]/g, "").trim();
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
