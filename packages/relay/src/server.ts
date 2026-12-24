import http from "node:http";
import type { Duplex } from "node:stream";
import { parseFourthwallWebhook, parseKofiWebhook, type DonationNotice } from "../../../src/shared/donations.ts";
import { KICK_WEBHOOK_PATH, RELAY_SOCKET_PATH, relayEvent, type RelayEvent } from "../../../src/shared/kick/protocol.ts";
import { pemFromPublicKeyBody, secretsMatch, verifyKickSignature } from "../../../src/shared/kick/signature.ts";
import { Logger } from "../../../src/shared/logger.ts";
import { acceptKey, encodeServerFrame, MAX_FRAME, readFrames } from "./ws.ts";

const MAX_BODY = 1_000_000;
const MAX_KEY_BYTES = 16_384;
/** A client that lets more than this sit unsent is not reading; its frames are skipped. */
const BUFFER_CAP_BYTES = 1_000_000;
/** How long a client may stay over the buffer cap before it is dropped. */
const BUFFER_GRACE_MS = 5_000;
const AUTH_WAIT_MS = 5_000;
const DEDUP_MS = 10 * 60_000;
const SPOOL_MS = 10 * 60_000;
const SPOOL_CAP = 50;
const KEY_HOUR_MS = 60 * 60_000;
const KEY_RETRY_MS = 60_000;
const DEFAULT_MAX_CLIENTS = 32;

export interface RelayOptions {
  secret: string;
  port?: number;
  host?: string;
  /** Tests inject a key. Production fetches Kick's key so a rotation still verifies. */
  publicKeyPem?: string;
  publicKeyUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Open sockets, including ones still waiting to authenticate. */
  maxClients?: number;
  /** Tests use a short value. An upgraded socket must stay open past it. */
  requestTimeoutMs?: number;
  /** Tests use small values. A client past this many unsent bytes stops receiving frames. */
  maxBufferedBytes?: number;
  /** Tests use a short value. How long a client may stay over the buffer cap before it is dropped. */
  bufferGraceMs?: number;
  /** Ko-fi verification token. Empty means POST /webhooks/kofi answers 404. */
  kofiToken?: string;
  /** Fourthwall shop webhook secret. Empty means POST /webhooks/fourthwall answers 404. */
  fourthwallSecret?: string;
  /** Persistent log file. Defaults to RELAY_LOG_FILE, then ./relay.log in the working directory. */
  logFile?: string;
  /** Tests inject a logger to use a temp file or smaller rotation caps. */
  logger?: Logger;
}

export interface RelayHandle {
  port: number;
  close: () => Promise<void>;
}

interface Client {
  socket: Duplex;
  authed: boolean;
  buffer: Buffer;
  timer: NodeJS.Timeout | null;
  closed: boolean;
  /** When the client's unsent bytes first passed the cap, or null while it drains. */
  overSince: number | null;
}

/**
 * Receives Kick webhooks, checks the signature, and fans the event out to
 * authenticated sockets. No account data is stored here.
 */
export async function startRelay(options: RelayOptions): Promise<RelayHandle> {
  const secret = options.secret;
  if (secret.trim().length < 16) throw new Error("RELAY_SECRET must be at least 16 characters.");
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;
  const keyUrl = options.publicKeyUrl ?? "https://api.kick.com/public/v1/public-key";
  const maxClients = options.maxClients && options.maxClients > 0 ? Math.floor(options.maxClients) : DEFAULT_MAX_CLIENTS;
  let pem = options.publicKeyPem?.trim() ?? "";
  let fetchedAt = pem ? now() : 0;
  let nextFetchAt = 0;
  const seen = new Map<string, number>();
  const spool: { at: number; event: RelayEvent }[] = [];
  const clients = new Set<Client>();
  const kofiToken = options.kofiToken?.trim() ?? "";
  const fourthwallSecret = options.fourthwallSecret?.trim() ?? "";
  const listenHost = options.host ?? "127.0.0.1";
  const log =
    options.logger ??
    new Logger(options.logFile?.trim() || process.env.RELAY_LOG_FILE?.trim() || "./relay.log");

  async function publicKey(force: boolean): Promise<string> {
    const fresh = Boolean(pem) && (Boolean(options.publicKeyPem) || now() - fetchedAt < KEY_HOUR_MS);
    if (fresh && !force) return pem;
    if (now() < nextFetchAt) {
      log.warn("kick public key fetch deferred", { reason: "retry window", hasKey: Boolean(pem) });
      if (pem) return pem;
      throw new Error("Kick public key was not available.");
    }
    nextFetchAt = now() + KEY_RETRY_MS;
    const response = await fetchImpl(keyUrl, { redirect: "error" });
    if (!response.ok) {
      log.warn("kick public key fetch failed", { reason: "http status", status: response.status });
      throw new Error("Kick public key was not available.");
    }
    const next = pemFromPublicKeyBody(await readPublicKeyBody(response));
    if (!next.includes("BEGIN PUBLIC KEY")) {
      log.warn("kick public key fetch failed", { reason: "not a PEM key" });
      throw new Error("Kick public key was not a PEM key.");
    }
    const rotated = Boolean(pem) && pem !== next;
    pem = next;
    fetchedAt = now();
    log.info("kick public key fetched", { outcome: "ok", rotated, force });
    return pem;
  }

  function remember(id: string): boolean {
    const at = now();
    for (const [key, seenAt] of seen) {
      if (at - seenAt > DEDUP_MS) seen.delete(key);
    }
    if (seen.has(id)) return false;
    seen.set(id, at);
    if (seen.size > 2000) {
      const oldest = seen.keys().next().value;
      if (oldest) seen.delete(oldest);
    }
    return true;
  }

  const bufferCap = options.maxBufferedBytes && options.maxBufferedBytes > 0 ? Math.floor(options.maxBufferedBytes) : BUFFER_CAP_BYTES;
  const bufferGrace = options.bufferGraceMs !== undefined && options.bufferGraceMs >= 0 ? Math.floor(options.bufferGraceMs) : BUFFER_GRACE_MS;

  /**
   * One frame to one client. A client that is not reading lets its send
   * buffer grow without bound, so past the cap its frames are skipped, and
   * if it still has not drained after the grace it is dropped. Returns false
   * when the frame was skipped or the client is gone.
   */
  function writeFrame(client: Client, frame: Buffer): boolean {
    if (client.closed) return false;
    if (client.socket.writableLength > bufferCap) {
      const since = client.overSince ?? now();
      client.overSince = since;
      if (now() - since >= bufferGrace) {
        log.warn("relay client dropped", {
          reason: "buffer cap",
          bufferedBytes: client.socket.writableLength,
          capBytes: bufferCap,
          frameBytes: frame.length,
          authed: client.authed,
        });
        drop(client, "buffer cap");
      }
      return false;
    }
    client.overSince = null;
    try {
      client.socket.write(frame);
      return true;
    } catch {
      drop(client, "write failed");
      return false;
    }
  }

  function broadcast(event: RelayEvent): void {
    const text = JSON.stringify(event);
    const frame = encodeServerFrame(1, Buffer.from(text));
    for (const client of clients) {
      if (!client.authed || client.closed) continue;
      writeFrame(client, frame);
    }
  }

  function drop(client: Client, reason: string): void {
    if (client.closed) return;
    client.closed = true;
    if (client.timer) clearTimeout(client.timer);
    clients.delete(client);
    log.info("relay client disconnected", { reason, authed: client.authed, remaining: clients.size });
    client.socket.destroy();
  }

  function sendJson(client: Client, value: unknown): boolean {
    return writeFrame(client, encodeServerFrame(1, Buffer.from(JSON.stringify(value))));
  }

  function onFrame(client: Client, opcode: number, payload: Buffer): void {
    if (client.closed) return;
    if (opcode === 0x8) {
      drop(client, "client close frame");
      return;
    }
    if (opcode === 0x9) {
      writeFrame(client, encodeServerFrame(0xa, payload));
      return;
    }
    if (opcode !== 0x1) return;
    if (client.authed) return;
    let parsed: { type?: unknown; secret?: unknown };
    try {
      parsed = JSON.parse(payload.toString("utf8")) as { type?: unknown; secret?: unknown };
    } catch {
      log.warn("relay client auth failed", { reason: "malformed auth frame" });
      drop(client, "malformed auth frame");
      return;
    }
    if (parsed.type !== "auth" || typeof parsed.secret !== "string" || !secretsMatch(parsed.secret, secret)) {
      log.warn("relay client auth failed", { reason: parsed.type !== "auth" ? "not an auth frame" : "secret mismatch" });
      drop(client, "authentication failed");
      return;
    }
    client.authed = true;
    if (client.timer) clearTimeout(client.timer);
    client.timer = null;
    log.info("relay client authenticated", { clients: clients.size });
    sendJson(client, { type: "ready" });
    replayTips(client);
  }

  function accept(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== RELAY_SOCKET_PATH) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string" || !key.trim() || String(req.headers.upgrade ?? "").toLowerCase() !== "websocket") {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    if (clients.size >= maxClients) {
      log.warn("relay client refused", { reason: "client cap", clients: clients.size, maxClients });
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
    );
    // Authentication is in-band only: the client sends its auth frame after
    // the upgrade and is dropped if it does not arrive in time. There is no
    // Bearer-at-upgrade path; the desk's relay client never sent one.
    const client: Client = { socket, authed: false, buffer: Buffer.from(head), timer: null, closed: false, overSince: null };
    clients.add(client);
    log.info("relay client connected", { clients: clients.size });
    client.timer = setTimeout(() => drop(client, "auth timeout"), AUTH_WAIT_MS);
    client.timer.unref?.();
    const consume = () => {
      if (client.closed) return;
      try {
        const parsed = readFrames(client.buffer);
        client.buffer = parsed.rest;
        if (client.buffer.length > MAX_FRAME + 14) throw new Error("frame too large");
        for (const frame of parsed.frames) onFrame(client, frame.opcode, frame.payload);
      } catch {
        drop(client, "frame error");
      }
    };
    consume();
    socket.on("data", (chunk: Buffer) => {
      if (client.closed) return;
      client.buffer = Buffer.concat([client.buffer, chunk]);
      consume();
    });
    socket.on("error", () => drop(client, "socket error"));
    socket.on("close", () => {
      if (client.timer) clearTimeout(client.timer);
      if (!client.closed) {
        client.closed = true;
        clients.delete(client);
        log.info("relay client disconnected", { reason: "socket closed", authed: client.authed, remaining: clients.size });
      }
    });
  }

  async function webhook(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const messageId = header(req, "kick-event-message-id");
    const timestamp = header(req, "kick-event-message-timestamp");
    const signature = header(req, "kick-event-signature");
    const eventType = header(req, "kick-event-type");
    const version = header(req, "kick-event-version") || "1";
    if (!messageId || !timestamp || !signature) {
      log.warn("kick webhook rejected", { platform: "kick", reason: "missing signature headers", status: 400 });
      reject(req, res, 400);
      return;
    }
    let raw = "";
    try {
      raw = (await readBody(req)).toString("utf8");
    } catch (err) {
      const tooBig = err instanceof Error && err.message === "body too large";
      log.warn("kick webhook rejected", { platform: "kick", reason: tooBig ? "body too large" : "body unreadable", status: tooBig ? 413 : 400 });
      reject(req, res, tooBig ? 413 : 400);
      return;
    }
    let key = "";
    try {
      key = await publicKey(false);
    } catch (err) {
      log.warn("kick webhook rejected", {
        platform: "kick",
        reason: "public key unavailable",
        error: err instanceof Error ? err.message : String(err),
        status: 503,
      });
      reject(req, res, 503);
      return;
    }
    let ok = verifyKickSignature({ publicKeyPem: key, messageId, timestamp, rawBody: raw, signature, now: now() });
    if (!ok && !options.publicKeyPem && now() >= nextFetchAt) {
      try {
        key = await publicKey(true);
        ok = verifyKickSignature({ publicKeyPem: key, messageId, timestamp, rawBody: raw, signature, now: now() });
        log.info("kick public key retry", { outcome: ok ? "verified" : "still failing", reason: "signature failure" });
      } catch (err) {
        log.warn("kick public key retry", {
          outcome: "key fetch failed",
          reason: err instanceof Error ? err.message : String(err),
        });
        ok = false;
      }
    }
    if (!ok) {
      log.warn("kick webhook signature verification failed", { platform: "kick", reason: "signature mismatch" });
      reject(req, res, 401);
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(raw) as unknown;
    } catch {
      log.warn("kick webhook rejected", { platform: "kick", reason: "malformed body", status: 400 });
      reject(req, res, 400);
      return;
    }
    if (remember(messageId)) {
      broadcast(relayEvent({ source: "kick", id: messageId, eventType, version, body }));
    }
    send(res, 204);
  }

  function keepTip(notice: DonationNotice): void {
    const event = relayEvent({
      source: notice.provider,
      id: notice.sourceId,
      eventType: "tip",
      version: "1",
      body: notice,
    });
    const at = now();
    for (let i = spool.length - 1; i >= 0; i -= 1) {
      if (at - spool[i].at > SPOOL_MS) spool.splice(i, 1);
    }
    spool.push({ at, event });
    while (spool.length > SPOOL_CAP) spool.shift();
    broadcast(event);
  }

  function replayTips(client: Client): void {
    const at = now();
    for (const item of spool) {
      if (at - item.at > SPOOL_MS) continue;
      // A client that stops draining does not get the rest of the burst.
      if (!sendJson(client, item.event)) break;
    }
  }

  async function kofiWebhook(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!kofiToken) {
      log.warn("kofi webhook rejected", { provider: "kofi", reason: "verification token not configured", status: 404 });
      reject(req, res, 404);
      return;
    }
    let raw = "";
    try {
      raw = (await readBody(req)).toString("utf8");
    } catch (err) {
      const tooBig = err instanceof Error && err.message === "body too large";
      log.warn("kofi webhook rejected", { provider: "kofi", reason: tooBig ? "body too large" : "body unreadable", status: tooBig ? 413 : 400 });
      reject(req, res, tooBig ? 413 : 400);
      return;
    }
    const parsed = parseKofiWebhook(raw, header(req, "content-type"), kofiToken);
    if (parsed.status !== 200) {
      log.warn("kofi webhook rejected", { provider: "kofi", reason: parsed.status === 401 ? "verification failed" : "malformed payload", status: parsed.status });
      reject(req, res, parsed.status);
      return;
    }
    const forwarded = Boolean(parsed.notice?.sourceId && remember(`kofi:${parsed.notice.sourceId}`));
    if (forwarded && parsed.notice) keepTip(parsed.notice);
    log.info("kofi webhook accepted", {
      provider: "kofi",
      reason: forwarded ? "tip forwarded" : parsed.notice ? "duplicate tip" : "no tip in payload",
      status: 200,
    });
    send(res, 200);
  }

  async function fourthwallWebhook(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!fourthwallSecret) {
      log.warn("fourthwall webhook rejected", { provider: "fourthwall", reason: "webhook secret not configured", status: 404 });
      reject(req, res, 404);
      return;
    }
    let raw = "";
    try {
      raw = (await readBody(req)).toString("utf8");
    } catch (err) {
      const tooBig = err instanceof Error && err.message === "body too large";
      log.warn("fourthwall webhook rejected", { provider: "fourthwall", reason: tooBig ? "body too large" : "body unreadable", status: tooBig ? 413 : 400 });
      reject(req, res, tooBig ? 413 : 400);
      return;
    }
    const parsed = parseFourthwallWebhook(raw, header(req, "x-fourthwall-hmac-sha256"), fourthwallSecret);
    if (parsed.status !== 200) {
      log.warn("fourthwall webhook rejected", {
        provider: "fourthwall",
        reason: parsed.status === 401 ? "verification failed" : "malformed payload",
        status: parsed.status,
      });
      reject(req, res, parsed.status);
      return;
    }
    const forwarded = Boolean(parsed.notice?.sourceId && remember(`fourthwall:${parsed.notice.sourceId}`));
    if (forwarded && parsed.notice) keepTip(parsed.notice);
    log.info("fourthwall webhook accepted", {
      provider: "fourthwall",
      reason: forwarded ? "tip forwarded" : parsed.notice ? "duplicate tip" : "no tip in payload",
      status: 200,
    });
    send(res, 200);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, service: "relay" }));
      return;
    }
    if (req.method === "POST" && url.pathname === KICK_WEBHOOK_PATH) {
      void webhook(req, res);
      return;
    }
    if (req.method === "POST" && url.pathname === "/webhooks/kofi") {
      void kofiWebhook(req, res);
      return;
    }
    if (req.method === "POST" && url.pathname === "/webhooks/fourthwall") {
      void fourthwallWebhook(req, res);
      return;
    }
    reject(req, res, 404);
  });
  server.requestTimeout = options.requestTimeoutMs ?? 20_000;
  server.headersTimeout = Math.min(10_000, server.requestTimeout);
  server.on("upgrade", (req, socket, head) => accept(req, socket, head));

  await new Promise<void>((resolve, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(options.port ?? 0, listenHost, () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : (options.port ?? 0);
  log.info("relay starting", {
    host: listenHost,
    port,
    relaySecret: true,
    kickPublicKey: options.publicKeyPem?.trim() ? "set" : "fetch",
    kofiToken: Boolean(kofiToken),
    fourthwallSecret: Boolean(fourthwallSecret),
  });
  log.info(`relay listening on ${listenHost}:${port}`);
  return {
    port,
    close: async () => {
      log.info("relay closing");
      for (const client of clients) drop(client, "server closing");
      await new Promise<void>((resolve) => server.close(() => resolve()));
      log.info("relay stopped");
      await log.flush();
    },
  };
}

function header(req: http.IncomingMessage, name: string): string {
  const value = req.headers[name];
  return typeof value === "string" ? value.trim() : "";
}

function send(res: http.ServerResponse, status: number): void {
  // The bot's API sends these on every response; the relay's acks match it.
  res.writeHead(status, {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  });
  res.end();
}

function reject(req: http.IncomingMessage, res: http.ServerResponse, status: number): void {
  if (!res.writableEnded) {
    res.writeHead(status, { "Cache-Control": "no-store", Connection: "close" });
    res.end(() => req.destroy());
    return;
  }
  req.destroy();
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    const fail = (err: Error) => {
      if (failed) return;
      failed = true;
      req.pause();
      rejectBody(err);
    };
    req.on("data", (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        fail(new Error("body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on("error", (err: Error) => fail(err));
  });
}

async function readPublicKeyBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_KEY_BYTES) throw new Error("Kick public key was not a PEM key.");
  if (!response.body) {
    const text = await response.text();
    if (text.length > MAX_KEY_BYTES) throw new Error("Kick public key was not a PEM key.");
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    size += step.value.byteLength;
    if (size > MAX_KEY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("Kick public key was not a PEM key.");
    }
    chunks.push(step.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
