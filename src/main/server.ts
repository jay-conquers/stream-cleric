import crypto from "node:crypto";
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { isAlertPing, isTtsPing } from "../shared/alert-overlay";
import { brand } from "../shared/brand";
import { redactChat, redactChatLine } from "../shared/mcp-tools";
import { redactProse } from "../shared/redact";
import type { ChatMessage } from "../shared/types";
import type { Logger } from "./logger";
import { isAllowedOverlayOrigin, isLoopbackHost } from "./loopback-guard";
import { widgetNavigationAllowed } from "../shared/widget-sandbox";
import { PATH_SCOPE, SOCKET_SESSION_CAP_S, SOCKET_TICKET_TTL_S, type Scope, type TicketClaims, type TicketSigner } from "./overlay-tickets";
import { documentAudience } from "./overlay-documents";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/**
 * A fixed base used only to parse request paths. The request URL is always
 * origin-form (`/…`), so the base contributes no authority; a fixed value keeps
 * parsing safe even when a hosted bind is an IPv6 literal.
 */
const URL_BASE = "http://127.0.0.1";
const MAX_CLIENTS = 40;
/** Per-scope live-client caps (design §7). The three chat paths share the `chat` cap. */
const SCOPE_CAP: Record<Scope, number> = {
  chat: 8,
  alerts: 6,
  tts: 6,
  events: 4,
  polls: 4,
  layout: 8,
  doc: 0,
  widget: 0,
};
/** One WebSocket message, whole or reassembled from fragments, may not pass this. */
const MAX_MESSAGE_BYTES = 1_000_000;
/** A client that lets more than this pile up unsent in its socket buffer is closed. */
const MAX_SOCKET_BUFFER_BYTES = 4_000_000;
/** Protocol ping interval. A client that has not answered the previous ping is closed on the next tick. */
const LIVENESS_PING_MS = 30_000;
/**
 * `/overlay/socket-status` probe budget (#848): at most this many probes per
 * path per window. Legitimate pages probe at most once per failure cycle
 * (reloads are already rate-limited to 1/10 s), so 30/min is far above real use
 * while still closing the bulk-validity/cap oracle.
 */
const SOCKET_STATUS_PROBE_LIMIT = 30;
const SOCKET_STATUS_PROBE_WINDOW_MS = 60_000;

export type RouteHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean | void> | boolean | void;

export interface OverlayRoute {
  method: string;
  path: string;
  handler: RouteHandler;
}

export interface SocketOpenInfo {
  id: string;
  preset: string;
  /** True when the page was opened with `?editor=1`. The desk preview is not the live source. */
  editor: boolean;
  /** Set from `?layout=`. Empty means this client follows the program scene. */
  layoutId: string;
  openedAt: number;
}

/**
 * Ticket auth wiring passed by the runtime (design §5). A server always carries
 * it — the constructor no longer admits an unwired state (#884) — so every
 * socket, document, and side-door request is authenticated.
 */
export interface OverlayServerAuth {
  /** The current ticket signer, rotation-aware. */
  signer: () => TicketSigner;
  /**
   * Constant-time check of a document fetch's `?key=`. The document routes
   * (design §4) use it; socket upgrades never do. Optional, so a wired server
   * without it refuses key fetches.
   */
  verifyRootKey?: (presented: string) => boolean;
  /**
   * Hosted claim-ticket verification (Phase 3 design §3.3). Present only on
   * a hosted runtime; a document fetch's `?claim=` is admitted through it.
   * Desktop construction omits it, so `?claim=` admits nothing.
   */
  verifyClaimTicket?: (token: string) => TicketClaims | null;
  /**
   * True only on a hosted runtime (W3.4). Hosted media and shoutout-clip GETs
   * require the page's `doc` ticket; desktop construction omits this, so those
   * routes stay uncredentialed and byte-for-byte as they are today.
   */
  hosted?: boolean;
}

/**
 * The outer connection guard (design §4). Loopback is the desktop posture; a
 * hosted tenant behind the gateway cannot pass a loopback check, so its runtime
 * substitutes a guard tightened to the tenant's own public hostname.
 */
export type OverlayGuard = { mode: "loopback" } | { mode: "hosted"; publicHostname: string };

/**
 * Loopback HTTP + WebSocket server.
 * Stage 2 registers overlay pages with registerRoute().
 * Stage 3's chat overlay subscribes to /ws (also aliased as /ws/chat).
 */
export class OverlayServer {
  port = 0;
  readonly host: string;
  private httpServer: http.Server | null = null;
  private closing = false;
  private clients = new Set<WsClient>();
  private routes: OverlayRoute[] = [];
  private prefixes: OverlayRoute[] = [];
  private textListeners = new Set<(text: string) => void>();
  private layoutTextListeners = new Set<(clientId: string, text: string) => void>();
  private openListeners = new Set<(pathname: string, info: SocketOpenInfo) => void>();
  private closeListeners = new Set<(pathname: string, info: SocketOpenInfo) => void>();
  private layoutSentListeners = new Set<(clientId: string) => void>();
  private chatRecentGuard: ((req: IncomingMessage) => boolean) | null = null;
  /** Proofs for the current health challenge, one per stored token digest. Set by the MCP service. */
  private healthProof: ((challenge: string) => string[]) | null = null;
  private livenessTimer: ReturnType<typeof setInterval> | null = null;
  private readonly livenessMs: number;
  private readonly nowMs: () => number;
  private readonly auth: OverlayServerAuth;
  private readonly guard: OverlayGuard;
  /**
   * Hosted mode binds exactly the configured port (W3.5/F14): a busy port is a
   * startup throw, never a silent fall-through to the next one. Desktop keeps
   * the `port … port+10` fallback so an existing OBS source keeps working.
   */
  private readonly strictPort: boolean;
  /** Probe timestamps per path, for the `/overlay/socket-status` budget (#848). */
  private readonly probeHits = new Map<string, number[]>();

  constructor(
    private readonly recent: () => ChatMessage[],
    private readonly log: Logger,
    options: { livenessMs?: number; nowMs?: () => number; auth: OverlayServerAuth; host?: string; guard?: OverlayGuard; strictPort?: boolean },
  ) {
    this.livenessMs = options.livenessMs ?? LIVENESS_PING_MS;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.auth = options.auth;
    this.host = options.host ?? "127.0.0.1";
    this.guard = options.guard ?? { mode: "loopback" };
    this.strictPort = options.strictPort === true;
  }

  registerRoute(method: string, pathname: string, handler: RouteHandler): void {
    this.routes.push({ method: method.toUpperCase(), path: pathname, handler });
  }

  registerPrefix(method: string, prefix: string, handler: RouteHandler): void {
    this.prefixes.push({ method: method.toUpperCase(), path: prefix, handler });
  }

  setChatRecentGuard(guard: ((req: IncomingMessage) => boolean) | null): void {
    this.chatRecentGuard = guard;
  }

  /**
   * Let the MCP service answer the health probe with proofs. Each answer gets
   * a fresh challenge; a proof is bound to it, so a recorded proof cannot be
   * replayed by a squatter in a later session. The public `ok` and `service`
   * fields stay in the body for every other consumer.
   */
  setHealthProof(provider: ((challenge: string) => string[]) | null): void {
    this.healthProof = provider;
  }

  /** Drop one exact route. Unknown paths then fall through to the same 404. */
  dropRoute(method: string, pathname: string): void {
    const verb = method.toUpperCase();
    this.routes = this.routes.filter((route) => route.method !== verb || route.path !== pathname);
  }

  onSocketOpen(listener: (pathname: string, info: SocketOpenInfo) => void): () => void {
    this.openListeners.add(listener);
    return () => this.openListeners.delete(listener);
  }

  onSocketClose(listener: (pathname: string, info: SocketOpenInfo) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  /** Fired for each layout client a *layout* frame (with a `layout` body) is delivered to. */
  onLayoutSent(listener: (clientId: string) => void): () => void {
    this.layoutSentListeners.add(listener);
    return () => this.layoutSentListeners.delete(listener);
  }

  /** The ticket auth wiring the runtime passed in, for stages that mint or verify tickets (SA-2). */
  get overlayAuth(): OverlayServerAuth {
    return this.auth;
  }

  sendTo(id: string, event: unknown): void {
    const payload = JSON.stringify(event);
    for (const client of this.clients) {
      if (client.id === id) client.send(payload);
    }
  }

  clientCount(pathname: string): number {
    let count = 0;
    for (const client of this.clients) if (client.path === pathname) count += 1;
    return count;
  }

  private scopeCount(scope: Scope): number {
    let count = 0;
    for (const client of this.clients) if (client.scope === scope) count += 1;
    return count;
  }

  onClientText(listener: (text: string) => void): () => void {
    this.textListeners.add(listener);
    return () => this.textListeners.delete(listener);
  }

  /** Text from one `/ws/layout` page. The events socket stays silent. */
  onLayoutText(listener: (clientId: string, text: string) => void): () => void {
    this.layoutTextListeners.add(listener);
    return () => this.layoutTextListeners.delete(listener);
  }

  async start(preferredPort: number): Promise<number> {
    if (this.httpServer) await this.stop();
    const server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    server.on("upgrade", (req, socket, head) => this.upgrade(req, socket, head));
    const ports = this.strictPort
      ? [preferredPort]
      : [preferredPort, ...Array.from({ length: 10 }, (_, index) => preferredPort + 1 + index)];
    let lastError: unknown;
    for (const port of ports) {
      try {
        await listen(server, port, this.host);
        const address = server.address();
        const actual = typeof address === "object" && address ? address.port : port;
        this.httpServer = server;
        this.closing = false;
        this.port = actual;
        this.livenessTimer = setInterval(() => this.checkLiveness(), this.livenessMs);
        this.livenessTimer.unref?.();
        this.log.info("overlay server listening", { host: this.host, port: actual });
        return actual;
      } catch (err) {
        lastError = err;
        if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") throw err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Could not bind the overlay server.");
  }

  async stop(): Promise<void> {
    this.closing = true;
    if (this.livenessTimer) {
      clearInterval(this.livenessTimer);
      this.livenessTimer = null;
    }
    const server = this.httpServer;
    this.httpServer = null;
    for (const client of this.clients) client.close();
    this.clients.clear();
    if (!server) return;
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    // close() alone waits for keep-alive sockets, and an OBS browser source
    // can hold one open indefinitely. Destroy what is left so stop() returns.
    server.closeAllConnections();
    await closed;
  }

  /**
   * Close every connected client through the normal per-client close path, so
   * close listeners fire and cleanup runs. Rotation wiring uses this; `stop()`
   * is teardown, not rotation.
   */
  dropAllClients(): void {
    // close() destroys each socket, whose "close" event removes the client on
    // a later tick, so iterating the live set is safe here.
    for (const client of this.clients) client.close();
  }

  /**
   * Side-door admission (design §8): the `x-overlay-ticket` header must carry a
   * valid ticket whose scope is exactly `scope`. The header value is never logged.
   */
  checkSideDoor(req: IncomingMessage, scope: Scope): boolean {
    const header = req.headers["x-overlay-ticket"];
    const token = typeof header === "string" ? header : Array.isArray(header) ? header[0] : undefined;
    if (!token) return false;
    const claims = this.auth.signer().verify(token);
    return !!claims && claims.scp === scope;
  }

  broadcast(event: unknown, onlyPath?: string | readonly string[]): void {
    const payload = JSON.stringify(event);
    const paths = typeof onlyPath === "string" ? new Set([onlyPath]) : onlyPath ? new Set(onlyPath) : null;
    for (const client of this.clients) {
      if (paths && !paths.has(client.path)) continue;
      client.send(payload);
    }
  }

  /**
   * One protocol liveness tick. A client that did not answer the previous ping
   * is closed (its normal close cleanup removes it and frees a MAX_CLIENTS slot);
   * everyone else gets a new ping. The browser/OBS WebSocket stack answers
   * pings itself, so no page JavaScript is involved.
   */
  private checkLiveness(): void {
    // close() destroys the socket, whose "close" event removes the client on a
    // later tick, so iterating the live set is safe here.
    for (const client of this.clients) {
      if (client.awaitingPong) client.close();
      else client.ping();
    }
    this.pushRefresh();
  }

  /**
   * Push-refresh (design §4): for each authenticated client whose ticket is
   * within 60 s of expiring, and for which a refresh has not already been sent
   * for the current expiry, mint a fresh ticket with the same scope + binding
   * claims and send it. Instance (`widget`) and `doc` tickets are never
   * refreshed here (SA-2 / §4).
   */
  private pushRefresh(): void {
    const nowSec = Math.floor(this.nowMs() / 1000);
    for (const client of this.clients) {
      if (!client.claims || !client.scope) continue;
      if (client.scope === "doc" || client.scope === "widget") continue;
      if (client.ticketExp - nowSec > 60) continue;
      if (client.refreshSentForExp === client.ticketExp) continue;
      // Record the expiry the refresh is sent *for* (the ticketExp current at
      // send time), not the new ticket's expiry. Otherwise `refreshSentForExp`
      // would equal `client.ticketExp` forever after the first refresh and the
      // guard above would block every subsequent refresh, leaving a live page
      // on a stale ticket — exactly what §4 exists to prevent.
      const forExp = client.ticketExp;
      // #778: a socket session may be refreshed only within an absolute cap of
      // SOCKET_SESSION_CAP_S from its first mint. The origin is signed (`orig`)
      // and carried forward from the bootstrap mint; once the cap is reached the
      // refresh is refused, so the ticket expires at its current `exp` and the
      // connection drops through the existing expiry path — no new error
      // surface. A ticket minted before this change carries no `orig`, so its
      // origin is inferred as `exp - SOCKET_TICKET_TTL_S`, its first mint under
      // the pre-cap model. `client.claims` is the connection-time claims and is
      // never updated by a refresh, so the inferred origin stays anchored to the
      // first mint rather than re-anchoring to each refreshed `exp`.
      const orig = client.claims.orig ?? client.claims.exp - SOCKET_TICKET_TTL_S;
      if (nowSec - orig >= SOCKET_SESSION_CAP_S) continue;
      const fresh = this.auth.signer().mintSocketTicket(client.scope, {
        preset: client.claims.preset,
        layout: client.claims.layout,
        ed: client.claims.ed,
      }, orig);
      const verified = this.auth.signer().verify(fresh);
      if (!verified) continue;
      client.send(JSON.stringify({ type: "ticket-refresh", scope: client.scope, ticket: fresh, exp: verified.exp }));
      client.ticketExp = verified.exp;
      client.refreshSentForExp = forExp;
      // W3.5/F15: a hosted alerts page's ticket set also carries the media `doc`
      // credential (the standalone alerts page and the combined page both embed
      // the alerts script). Refresh it on the same cadence and under the same
      // session cap as the socket ticket, so an overlay open past the doc TTL
      // keeps serving redeem media and shoutout clips. The page-side
      // `applyTicketRefresh` is scope-generic and swaps `doc` like any other.
      // Desktop has no doc ticket in the map, so nothing new is sent there.
      if (this.auth.hosted === true && client.scope === "alerts") {
        const doc = this.auth.signer().mintDocTicket(documentAudience("alerts"));
        const docClaims = this.auth.signer().verify(doc);
        if (docClaims && docClaims.scp === "doc") {
          client.send(JSON.stringify({ type: "ticket-refresh", scope: "doc", ticket: doc, exp: docClaims.exp }));
        }
      }
    }
  }

  /** `/ws/layout` only. `editors` is the desk preview. `stream` is every other layout client. A pinned client only hears its own layout. */
  sendLayout(event: unknown, audience: "all" | "editors" | "stream"): void {
    const payload = JSON.stringify(event);
    const frameId = frameLayoutId(event);
    for (const client of this.clients) {
      if (client.path !== "/ws/layout") continue;
      if (audience === "editors" && !client.editor) continue;
      if (audience === "stream" && client.editor) continue;
      if (client.layoutId && frameId && client.layoutId !== frameId) continue;
      client.send(payload);
      // A layout frame (one carrying a `layout` body) is the pre-mint trigger
      // for widget instance tickets (design §6 / SA-2). A minting throw must not
      // abort delivery to the remaining clients (F8), so listeners run guarded.
      if (frameId) {
        for (const listener of this.layoutSentListeners) {
          try {
            listener(client.id);
          } catch {
            // swallow — a failed re-mint must not break layout delivery
          }
        }
      }
    }
  }

  /**
   * A page's failed socket attempt asks what an upgrade would have answered,
   * because the browser WebSocket API does not expose the HTTP status. This
   * probe performs the same whitelist/ticket/cap checks and returns the same
   * status, without a 101 and without logging. 503 means pool backoff; 401
   * means the page reloads (design §4).
   *
   * #848: the unknown-path 404 and the invalid-ticket 401 collapse to one 401,
   * and a per-path probe budget (30/60 s) bounds how many times a prober can
   * turn a VALID ticket into a status (invalid candidates are answered 401
   * before the budget is consulted and are indistinguishable from one another).
   * Past the budget the answer is 401 — the same as an invalid ticket — so the
   * limiter itself leaks nothing.
   */
  private handleSocketStatus(url: URL, res: ServerResponse): void {
    const pathname = url.searchParams.get("path") ?? "";
    const scope = PATH_SCOPE.get(pathname) ?? null;
    // #848: an unknown path and an invalid/wrong-scope ticket collapse to the
    // same 401 — the path set is public in the page JS, so the 404/401
    // distinction only served a prober.
    if (!scope) {
      sendEmptyStatus(res, 401);
      return;
    }
    const claims = this.readTicket(url, scope);
    if (!claims) {
      sendEmptyStatus(res, 401);
      return;
    }
    // Per-path probe budget: at most 30 probes per 60 s. Past the budget, answer
    // 401 — the same as an invalid ticket — so the limiter itself leaks nothing.
    if (!this.allowProbe(pathname)) {
      sendEmptyStatus(res, 401);
      return;
    }
    if (this.scopeCount(scope) >= SCOPE_CAP[scope] || this.clients.size >= MAX_CLIENTS) {
      sendEmptyStatus(res, 503);
      return;
    }
    sendEmptyStatus(res, 204);
  }

  /** Budget a `/overlay/socket-status` probe, keyed per path (WidgetHost.allow shape). */
  private allowProbe(pathname: string): boolean {
    const now = this.nowMs();
    const rows = (this.probeHits.get(pathname) ?? []).filter((at) => now - at < SOCKET_STATUS_PROBE_WINDOW_MS);
    if (rows.length >= SOCKET_STATUS_PROBE_LIMIT) {
      this.probeHits.set(pathname, rows);
      return false;
    }
    rows.push(now);
    this.probeHits.set(pathname, rows);
    return true;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (!this.allowRequest(req, res)) return;
      const raw = req.url ?? "/";
      if (!raw.startsWith("/") || raw.startsWith("//")) {
        sendText(res, 400, "Bad request");
        return;
      }
      const url = new URL(raw, URL_BASE);
      const method = (req.method ?? "GET").toUpperCase();
      if (method === "OPTIONS") {
        res.writeHead(204, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        res.end();
        return;
      }
      for (const route of this.routes) {
        if (route.method === method && route.path === url.pathname) {
          const handled = await route.handler(req, res, url);
          if (handled === false) continue;
          if (!res.writableEnded) return;
          return;
        }
      }
      for (const route of this.prefixes) {
        if (route.method === method && url.pathname.startsWith(route.path)) {
          const handled = await route.handler(req, res, url);
          if (handled === false) continue;
          if (!res.writableEnded) return;
          return;
        }
      }
      if (method === "GET" && url.pathname === "/overlay/socket-status") {
        this.handleSocketStatus(url, res);
        return;
      }
      if (method === "GET" && url.pathname === "/health") {
        const challenge = crypto.randomBytes(32).toString("hex");
        const proofs = this.healthProof?.(challenge) ?? [];
        sendJson(res, 200, { ok: true, service: brand.healthService, stage: 1, port: this.port, challenge, proofs });
        return;
      }
      if (method === "GET" && url.pathname === "/api/chat/recent") {
        if (!this.chatRecentGuard?.(req)) {
          sendJson(res, 401, { error: "Unauthorized" });
          return;
        }
        sendJson(res, 200, { messages: redactChat(this.recent()) });
        return;
      }
      if (method === "GET" && (url.pathname === "/overlays" || url.pathname === "/overlays/")) {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(`${brand.displayName} overlays: /overlay, /overlay/alerts, and /overlay/chat\n`);
        return;
      }
      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      this.log.error("overlay request failed", { message: redactProse(err instanceof Error ? err.message : String(err)) });
      if (!res.writableEnded) sendJson(res, 500, { error: "Overlay request failed." });
    }
  }

  private allowRequest(req: IncomingMessage, res: ServerResponse): boolean {
    if (this.guard.mode === "hosted") {
      if (!this.hostedGuardAllows(req)) {
        sendText(res, 403, "Forbidden");
        return false;
      }
      return true;
    }
    const host = typeof req.headers.host === "string" ? req.headers.host : undefined;
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (!isLoopbackHost(host)) {
      sendText(res, 403, "Forbidden");
      return false;
    }
    // A sandboxed widget frame has an opaque origin. Only its document GET is
    // let through. Asset paths, the chat API, and every other route stay closed.
    const method = (req.method ?? "GET").toUpperCase();
    let pathname = "/";
    try {
      pathname = new URL(req.url ?? "/", URL_BASE).pathname;
    } catch {
      pathname = "/";
    }
    if (widgetNavigationAllowed(method, pathname, origin)) return true;
    if (!isAllowedOverlayOrigin(origin, this.port)) {
      sendText(res, 403, "Forbidden");
      return false;
    }
    return true;
  }

  /**
   * Hosted outer guard (design §4.1): the Host header's hostname must be the
   * tenant's public overlay hostname (any port ignored), and an Origin, when
   * present, must be exactly `https://<publicHostname>`. An absent Origin is
   * allowed. Credential verification remains the actual gate on every route;
   * this replaces the loopback check, which can never pass behind the gateway.
   */
  private hostedGuardAllows(req: IncomingMessage): boolean {
    if (this.guard.mode !== "hosted") return true;
    const publicHostname = this.guard.publicHostname.toLowerCase();
    const host = typeof req.headers.host === "string" ? req.headers.host : undefined;
    if (!host || hostnameOf(host) !== publicHostname) return false;
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (origin === undefined) return true;
    return origin.toLowerCase() === `https://${publicHostname}`;
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    try {
      this.acceptUpgrade(req, socket, head);
    } catch (err) {
      // A malformed upgrade request must never escape the listener: the
      // socket is destroyed and the HTTP server keeps serving.
      this.log.error("overlay upgrade failed", { message: redactProse(err instanceof Error ? err.message : String(err)) });
      socket.destroy();
    }
  }

  /** Verify the `ticket` query param against the path's scope. Null on any failure. */
  private readTicket(url: URL, scope: Scope | null): TicketClaims | null {
    const token = url.searchParams.get("ticket");
    if (!token) return null;
    const claims = this.auth.signer().verify(token);
    if (!claims || claims.scp !== scope) return null;
    return claims;
  }

  private acceptUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.closing) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    const host = typeof req.headers.host === "string" ? req.headers.host : undefined;
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
    if (this.guard.mode === "hosted") {
      if (!this.hostedGuardAllows(req)) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 9\r\n\r\nForbidden");
        socket.destroy();
        return;
      }
    } else if (!isLoopbackHost(host) || !isAllowedOverlayOrigin(origin, this.port)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 9\r\n\r\nForbidden");
      socket.destroy();
      return;
    }
    // §5's pinned order is the only order: Host/Origin → path whitelist → WS
    // headers → ticket → per-scope cap → global cap → 101.
    const url = new URL(req.url ?? "/", URL_BASE);
    const scope = PATH_SCOPE.get(url.pathname) ?? null;
    if (!scope) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string" || String(req.headers.upgrade ?? "").toLowerCase() !== "websocket") {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const claims = this.readTicket(url, scope);
    if (!claims) {
      // Identical empty 401 for missing/malformed/bad-signature/expired/
      // wrong-scope. No WWW-Authenticate (a challenge would make CEF prompt
      // instead of rendering), and no per-attempt log line.
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    if (this.scopeCount(scope) >= SCOPE_CAP[scope]) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    if (this.clients.size >= MAX_CLIENTS) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const client = new WsClient(socket, (text) => {
      if (url.pathname === "/ws/events" || url.pathname === "/ws/polls") return;
      if (url.pathname === "/ws/layout") {
        for (const listener of this.layoutTextListeners) listener(client.id, text);
        return;
      }
      // The page cannot send a protocol ping. Answer its application ping so silence means the server is gone.
      if (url.pathname === "/ws/alerts" && isAlertPing(text)) {
        client.send(JSON.stringify({ type: "alert-pong" }));
        return;
      }
      if (url.pathname === "/ws/tts" && isTtsPing(text)) {
        client.send(JSON.stringify({ type: "tts-pong" }));
        return;
      }
      // Path gate (design §5/F5): a leaked ticket admits only its own scope, so
      // these text commands are delivered only from the socket that owns them.
      const type = frameType(text);
      if (type === "tts-done" && url.pathname !== "/ws/tts") return;
      if (type === "overlay-hello" && url.pathname !== "/ws/alerts") return;
      for (const listener of this.textListeners) listener(text);
    });
    client.id = crypto.randomUUID();
    client.path = url.pathname;
    client.scope = scope;
    client.claims = claims;
    client.ticketExp = claims.exp;
    client.refreshSentForExp = 0;
    // Identity comes from the verified claims; the query params are not read.
    client.preset = claims.preset ?? "";
    client.editor = claims.ed === 1;
    client.layoutId = (claims.layout ?? "").trim();
    client.openedAt = this.nowMs();
    this.clients.add(client);
    if (url.pathname === "/ws/alerts") {
      this.log.info("alert overlay connected", { clients: this.clientCount("/ws/alerts") });
    }
    if (url.pathname === "/ws/tts") {
      this.log.info("speech overlay connected", { clients: this.clientCount("/ws/tts") });
    }
    const info: SocketOpenInfo = {
      id: client.id,
      preset: client.preset,
      editor: client.editor,
      layoutId: client.layoutId,
      openedAt: client.openedAt,
    };
    const cleanup = () => {
      if (!this.clients.delete(client)) return;
      if (client.path === "/ws/alerts") {
        this.log.info("alert overlay disconnected", { clients: this.clientCount("/ws/alerts") });
      }
      if (client.path === "/ws/tts") {
        this.log.info("speech overlay disconnected", { clients: this.clientCount("/ws/tts") });
      }
      for (const listener of this.closeListeners) listener(client.path, info);
    };
    socket.on("close", cleanup);
    // A client that vanishes at the TCP level (killed OBS, no close frame)
    // half-closes the socket: "end" fires but "close" may never follow, so
    // clean up on "end" too and finish the socket off.
    socket.on("end", () => {
      cleanup();
      socket.destroy();
    });
    socket.on("error", () => {
      socket.destroy();
    });
    socket.on("data", (chunk: Buffer) => client.push(chunk));
    if (head.length > 0) client.push(head);
    if (url.pathname === "/ws/alerts" || url.pathname === "/ws/overlay-chat" || url.pathname === "/ws/tts" || url.pathname === "/ws/events" || url.pathname === "/ws/layout" || url.pathname === "/ws/polls") {
      // The owning stage sends hello with that page's build hash.
    } else {
      client.send(JSON.stringify({ type: "hello", service: brand.healthService, stage: 1 }));
      client.send(JSON.stringify({
        type: "snapshot",
        messages: this.recent()
          .filter((m) => !m.deskOnly && !m.deleted)
          .slice(-200)
          .flatMap((m) => {
            const line = redactChatLine(m);
            return line ? [line] : [];
          }),
      }));
    }
    for (const listener of this.openListeners) listener(url.pathname, info);
  }
}

/** The hostname from a `Host` header, lowercased, with any port removed. */
function hostnameOf(hostHeader: string): string {
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end === -1 ? value : value.slice(0, end + 1);
  }
  const colon = value.indexOf(":");
  return colon === -1 ? value : value.slice(0, colon);
}

function frameLayoutId(event: unknown): string {
  if (!event || typeof event !== "object") return "";
  const layout = (event as { layout?: { id?: unknown } }).layout;
  return layout && typeof layout.id === "string" ? layout.id : "";
}

/** The `type` of a JSON text frame, parsed once and guarded. "" when unparseable. */
function frameType(text: string): string {
  try {
    const parsed = JSON.parse(text) as { type?: unknown };
    return typeof parsed.type === "string" ? parsed.type : "";
  } catch {
    return "";
  }
}

class WsClient {
  id = "";
  path = "";
  preset = "";
  editor = false;
  layoutId = "";
  openedAt = 0;
  scope: Scope | null = null;
  claims: TicketClaims | null = null;
  ticketExp = 0;
  refreshSentForExp = 0;
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentBytes = 0;
  private closed = false;
  private pendingPing = false;

  /** True while the previous protocol ping is still unanswered. */
  get awaitingPong(): boolean {
    return this.pendingPing;
  }

  constructor(
    private readonly socket: Duplex,
    private readonly onText: (text: string) => void,
  ) {}

  send(text: string): void {
    if (this.closed || this.socket.destroyed) return;
    if (this.socket.writableLength > MAX_SOCKET_BUFFER_BYTES) {
      // The page stopped reading. Buffering for it without bound would grow
      // the main process, so the socket is closed as if it had gone away.
      this.fail(1009);
      return;
    }
    try {
      this.socket.write(encodeFrame(0x1, Buffer.from(text)));
    } catch {
      this.close();
    }
  }

  /**
   * Send a protocol ping (opcode 0x9). This is a control frame, not text:
   * encoding it as one would make the page's JS see a message.
   */
  ping(): void {
    if (this.closed || this.socket.destroyed) return;
    if (this.socket.writableLength > MAX_SOCKET_BUFFER_BYTES) {
      this.fail(1009);
      return;
    }
    try {
      this.socket.write(encodeFrame(0x9, Buffer.alloc(0)));
      this.pendingPing = true;
    } catch {
      this.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.write(encodeFrame(0x8, Buffer.alloc(0)));
    } catch {
      // Already gone.
    }
    this.socket.destroy();
  }

  /** Close with a status code, for a client that broke a size cap. */
  private fail(code: number): void {
    if (this.closed) return;
    this.closed = true;
    this.fragments = [];
    this.fragmentBytes = 0;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code, 0);
    try {
      // End rather than write-then-destroy. On Windows the write completes
      // asynchronously, so an immediate destroy() can discard the close
      // frame before it ever leaves the process; and destroying while the
      // client's remaining fragments sit unread turns the close into a RST
      // that can take the frame down with it. end() flushes the frame and
      // follows it with FIN, and incoming data keeps being drained (push
      // ignores it once closed) until the peer finishes the handshake.
      this.socket.end(encodeFrame(0x8, payload));
    } catch {
      // Already gone.
      this.socket.destroy();
      return;
    }
    // A peer that never completes the close handshake must not pin the
    // socket, or a later server stop waiting on it, forever.
    setTimeout(() => this.socket.destroy(), 1000).unref();
  }

  push(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2 && !this.closed) {
      const first = this.buffer[0] ?? 0;
      const second = this.buffer[1] ?? 0;
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        const wide = this.buffer.readBigUInt64BE(2);
        if (wide > BigInt(MAX_MESSAGE_BYTES)) {
          this.fail(1009);
          return;
        }
        length = Number(wide);
        offset = 10;
      }
      if (length > MAX_MESSAGE_BYTES) {
        this.fail(1009);
        return;
      }
      const maskLength = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLength + length) return;
      let payload = this.buffer.subarray(offset + maskLength, offset + maskLength + length);
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const copy = Buffer.alloc(payload.length);
        for (let i = 0; i < payload.length; i++) copy[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
        payload = copy;
      } else {
        payload = Buffer.from(payload);
      }
      this.buffer = this.buffer.subarray(offset + maskLength + length);
      this.frame(fin, opcode, payload);
    }
  }

  private frame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode === 0x8) {
      this.close();
      return;
    }
    if (opcode === 0x9) {
      if (!this.closed) this.socket.write(encodeFrame(0xa, payload));
      return;
    }
    if (opcode === 0xa) {
      this.pendingPing = false;
      return;
    }
    if (opcode === 0x1 || opcode === 0x0) {
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > MAX_MESSAGE_BYTES) {
        // Fragments are capped as one message, not per frame: twenty small
        // continuation frames must not assemble into an unbounded string.
        this.fail(1009);
        return;
      }
      this.fragments.push(payload);
      if (!fin) return;
      const text = Buffer.concat(this.fragments).toString("utf8");
      this.fragments = [];
      this.fragmentBytes = 0;
      if (opcode === 0x1 || text) this.onText(text);
      return;
    }
    this.fragments = [];
    this.fragmentBytes = 0;
  }
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

function listen(server: http.Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    // The bot's API sends these on every response; the desk's APIs match it.
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  });
  res.end(payload);
}

function sendText(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

/** An empty status answer for the socket-admission probe. No challenge header. */
function sendEmptyStatus(res: ServerResponse, status: number): void {
  res.writeHead(status, {
    "Content-Length": "0",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end();
}
