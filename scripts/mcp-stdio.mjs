/**
 * Stdio door for an assistant that cannot POST to loopback itself.
 * It does not listen. The token comes from the environment or a private file, never from argv.
 * A session id from the desk is kept, and a GET holds that session open for a later Ask notification.
 * The desk closes a session that hears nothing for 30 minutes. A request that then finds the
 * session gone is answered by opening a fresh one, from the client's own initialize request.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";

/**
 * A desk request can wait on the in-app confirmation dialog (60 seconds, and
 * possibly behind another dialog), so the default stays above that window. A
 * never-answering request still gets an error answer instead of hanging the
 * client forever. A test may lower it.
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 180_000;

const token = readToken();
const port = readPort();
const requestTimeoutMs = readRequestTimeout();
if (!token) {
  process.stderr.write("Set STREAM_CLERIC_MCP_TOKEN, or STREAM_CLERIC_MCP_TOKEN_FILE to a private file.\n");
  process.exit(1);
}

let sessionId = "";
let sessionReq = null;
let buffer = "";
/** The client's initialize request, as the line it arrived on. It is what opens a fresh session once the desk has closed the first. */
let initializeLine = "";
/** The reopen in flight. Every request that finds the session gone while it runs shares it. */
let reopening = null;
/** The health probe in flight. Concurrent requests share one, and the next request probes again. */
let verifying = null;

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
    if (message?.method === "initialize") initializeLine = line;
    void post(message);
  }
});

/**
 * Send one message to the desk and write the desk's answer to the client.
 *
 * A request that went out under the stored session id and came back "Session
 * not found" has outlived that session. One recovery is tried for it: a fresh
 * session is opened, and the request is sent again under the new id. The
 * retry is never recovered again, so a second "Session not found" reaches
 * the client as it is. A request that went out with no session id is never
 * recovered. An initialize is sent with no session id, because it is itself
 * what opens a session.
 */
async function post(message, retried = false) {
  if (!(await verifyDesk())) {
    fail(`The server on 127.0.0.1:${port} is not Stream Cleric. Nothing was sent.`);
    return;
  }
  // An initialize opens a session. It never belongs to the session this shim
  // still holds, and after a desk restart that id is one the new server does
  // not know. Drop it so the client's own fresh start is not refused forever.
  if (message?.method === "initialize" && sessionId) dropSession(sessionId);
  const carried = sessionId;
  const answer = await send(message, carried);
  adopt(answer.session);
  if (!retried && carried && message?.method !== "initialize" && sessionNotFound(answer)) {
    if (await replaceSession(carried)) return post(message, true);
    // Nothing could reopen the session (no initialize to replay). Drop the id
    // the desk no longer knows so later requests do not carry it forever.
    dropSession(carried);
  }
  deliver(message?.id, answer.status, answer.text, answer.contentType, answer.timedOut === true);
}

/** Forget a session id the desk no longer knows, and let go of the GET held on it. */
function dropSession(id) {
  if (!id || sessionId !== id) return;
  sessionId = "";
  releaseSession();
}

/**
 * Ask the loopback port who it is before presenting a token. /health answers
 * with the app's service name, a fresh challenge, and a proof the desk derives
 * from each stored token digest. The shim derives the same proof from the raw
 * token it holds and refuses unless one matches. Nothing that carries the
 * bearer is sent before this passes. The token is never the probe.
 * Concurrent requests share one probe; the next request asks again, so a
 * server that changes on the port is refused too, and a recorded proof cannot
 * answer a new challenge.
 */
function verifyDesk() {
  if (!verifying) {
    verifying = probeDesk().finally(() => {
      verifying = null;
    });
  }
  return verifying;
}

function probeDesk() {
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: "GET",
      path: "/health",
      headers: { accept: "application/json" },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        let body = null;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          body = null;
        }
        done(deskProofMatches(body));
      });
      res.on("error", () => done(false));
    });
    timer = setTimeout(() => {
      req.destroy();
      done(false);
    }, 5000);
    req.on("error", () => done(false));
    req.end();
  });
}

/**
 * The health answer proves it came from a desk that holds this token. The desk
 * stores only each token's SHA-256 digest, so the proof is HMAC(digest,
 * challenge); the shim derives the digest from the raw token and checks the
 * same value. A right service name alone is not enough.
 */
function deskProofMatches(body) {
  if (!body || body.ok !== true || body.service !== "stream-cleric") return false;
  if (typeof body.challenge !== "string" || !body.challenge) return false;
  const proofs = Array.isArray(body.proofs) ? body.proofs.filter((item) => typeof item === "string") : [];
  if (proofs.length === 0) return false;
  const digest = crypto.createHash("sha256").update(token).digest("hex");
  const expected = Buffer.from(crypto.createHmac("sha256", digest).update(body.challenge).digest("hex"), "hex");
  return proofs.some((proof) => {
    if (!/^[0-9a-f]{64}$/i.test(proof)) return false;
    const given = Buffer.from(proof, "hex");
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

/** One request to the desk, sent with `session` as its session id when it has one. Resolves to the desk's answer; it never rejects. */
function send(message, session) {
  const body = Buffer.from(JSON.stringify(message));
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${token}`,
    "content-length": String(body.length),
  };
  if (session) headers["mcp-session-id"] = session;
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const done = (answer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(answer);
    };
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: "POST",
      path: "/mcp",
      headers,
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        done({
          status: res.statusCode ?? 0,
          text: Buffer.concat(chunks).toString("utf8"),
          contentType: String(res.headers["content-type"] ?? ""),
          session: headerValue(res.headers["mcp-session-id"]),
        });
      });
      res.on("error", () => done({ status: 0, text: "", contentType: "", session: "" }));
    });
    timer = setTimeout(() => {
      done({ status: 0, text: "", contentType: "", session: "", timedOut: true });
      req.destroy();
    }, requestTimeoutMs);
    req.on("error", () => {
      done({ status: 0, text: "", contentType: "", session: "" });
    });
    req.end(body);
  });
}

/** The desk named a session on its answer, so it is kept, and held open for a notification. */
function adopt(next) {
  if (next && next !== sessionId) {
    sessionId = next;
    holdSession();
  }
}

/** The desk's answer to a request for a session it no longer holds. */
function sessionNotFound(answer) {
  if (answer.status !== 404) return false;
  try {
    return JSON.parse(answer.text)?.error?.message === "Session not found";
  } catch {
    return false;
  }
}

/**
 * The session id a request retries under once the session it carried is
 * gone, or none when the desk gave no new session. One reopen serves every
 * request that finds the session gone while it runs. A request whose session
 * was replaced after it was sent retries under the replacement, with no
 * reopen of its own.
 */
async function replaceSession(carried) {
  if (sessionId && sessionId !== carried) return sessionId;
  if (!reopening) reopening = reopen().finally(() => {
    reopening = null;
  });
  return reopening;
}

/**
 * Open a fresh session the way the client first did: its own initialize
 * request, sent with no session id. The old session is let go first, with
 * the notification GET held open on it. The desk's answer names the new
 * session, which is kept and held open the same way, and is not shown to the
 * client, which did not ask for it. Resolves to the new session id, or to
 * none when the desk did not give one.
 */
async function reopen() {
  if (!initializeLine) return "";
  sessionId = "";
  releaseSession();
  const answer = await send(JSON.parse(initializeLine), "");
  if (!answer.session) return "";
  sessionId = answer.session;
  holdSession();
  return sessionId;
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
    // A stream the desk cuts off, or that the shim lets go of, ends with an error. It is over either way.
    res.on("error", () => {
      if (sessionReq === req) sessionReq = null;
    });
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

/** Let go of the held notification GET. It belongs to the session it was opened on, which is gone. */
function releaseSession() {
  const req = sessionReq;
  sessionReq = null;
  req?.destroy();
}

function deliver(id, status, text, contentType, timedOut = false) {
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
  const message = timedOut
    ? "The assistant server did not answer in time."
    : status === 401 ? "The assistant token was refused." : "The assistant server is not answering.";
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

function readRequestTimeout() {
  const raw = (process.env.STREAM_CLERIC_MCP_TIMEOUT_MS ?? "").trim();
  if (!raw) return DEFAULT_REQUEST_TIMEOUT_MS;
  if (!/^\d+$/.test(raw)) fail("STREAM_CLERIC_MCP_TIMEOUT_MS must be a whole number of milliseconds.");
  const parsed = Number(raw);
  if (parsed < 50 || parsed > 600_000) fail("STREAM_CLERIC_MCP_TIMEOUT_MS must be between 50 and 600000.");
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
  // Windows mode bits do not carry an ACL. The check cannot run there, so the
  // file is refused rather than used with its privacy unverified.
  if (process.platform === "win32") {
    fail("This shim cannot verify that a token file is private on Windows. Set STREAM_CLERIC_MCP_TOKEN instead.");
  }
  if ((stat.mode & 0o077) !== 0) {
    fail("The token file must be private to your user.");
  }
  return fs.readFileSync(file, "utf8").replace(/[\u0000-\u001f\u007f]/g, "").trim();
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
