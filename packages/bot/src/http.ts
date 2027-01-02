import crypto from "node:crypto";
import http from "node:http";
import { brand, readBrandEnv } from "../../../src/shared/brand.ts";
import { theme } from "../../../src/shared/theme.ts";
import { LOOPBACK_APPROVAL_MESSAGE } from "../../../src/shared/platform/connection-clarity.ts";
import { secretsMatch } from "../../../src/shared/kick/signature.ts";
import { redact, redactError } from "../../../src/shared/redact.ts";
import { formatUrlAuthority } from "./bind.ts";
import { DomainError } from "./errors.ts";
import { IMPORT_BODY_LIMIT } from "./import-limits.ts";
import { classifyIp } from "./hook-guard.ts";
import { PORTAL_SCOPES } from "./model.ts";
import type { BotChangeVia } from "./change-log.ts";
import { portalPage } from "./portal-page.ts";
import { PORTAL_ICONS, portalIcon } from "./portal-assets.ts";
import { actionSayPlatforms } from "./action-say.ts";
import { PORTAL_SESSION_MS, PortalSessions, type PortalRole, type PortalSession } from "./portal-sessions.ts";
import type { BotService } from "./service.ts";

interface PendingLogin {
  verifier: string;
  expiresAt: number;
}

/** How a portal request carried its session credential. */
type PortalTransport = "cookie" | "bearer";

/** The portal credential a request presents, and the transport that carried it. */
interface PortalCredential {
  transport: PortalTransport;
  /**
   * The sealed session value. For a bearer request this is the token itself;
   * for a cookie request it is the portal cookie. Empty when none was sent.
   */
  value: string;
}

/** What a request's portal credential resolved to. */
interface PortalAuth {
  /** The login, or null when nothing verified. */
  session: PortalSession | null;
  /** Which transport authenticated the session; null when nothing did. */
  transport: PortalTransport | null;
}

const OAUTH_COOKIE = `${brand.portalCookie}_oauth`;
const DEFAULT_BODY_LIMIT = IMPORT_BODY_LIMIT;
const DEFAULT_RATE_LIMIT = 600;
const MAX_PENDING = 64;
/** A feed connection that lets more than this pile up unsent skips frames until it drains. */
const EVENT_STREAM_BUFFER_LIMIT = 256_000;
/** A frame comment keeps proxies from holding an idle feed open. */
const EVENT_STREAM_KEEPALIVE_MS = 20_000;

export interface HttpOptions {
  host: string;
  port: number;
  clientId: () => string;
  fetchImpl?: typeof fetch;
  bodyLimit?: number;
  /** Requests per minute for one client address. */
  rateLimit?: number;
  now?: () => number;
  /** When set, portal logins survive a restart. The file stores hashes, not cookie ids. */
  sessionFile?: string;
  /** Receives the redacted detail of an unexpected failure, which the caller never sees. */
  logError?: (message: string) => void;
}


/** Desk calls /api. The browser portal calls /portal/api with the same suffix. Auth is checked before these routes. */
function apiPath(url: URL, suffix: string): boolean {
  return url.pathname === `/api/${suffix}` || url.pathname === `/portal/api/${suffix}`;
}

export async function startHttp(service: BotService, options: HttpOptions): Promise<{ port: number; close: () => Promise<void> }> {
  const pending = new Map<string, PendingLogin>();
  const buckets = new Map<string, number[]>();
  const eventStreams = new Set<http.ServerResponse>();
  const fetchImpl = options.fetchImpl ?? fetch;
  const bodyLimit = options.bodyLimit ?? DEFAULT_BODY_LIMIT;
  const rateLimit = options.rateLimit ?? DEFAULT_RATE_LIMIT;
  const now = options.now ?? (() => Date.now());
  const sessions = new PortalSessions(options.sessionFile, now());
  const server = http.createServer((req, res) => {
    void handle(req, res).catch((err) => {
      if (res.writableEnded) return;
      if (err instanceof DomainError) {
        // A sentence the bot wrote for its caller, with its status.
        sendJson(res, err.statusCode, { error: redact(err.message) });
        return;
      }
      if (errorStatus(err) === 413) {
        sendJson(res, 413, { error: "Request body is too large." });
        return;
      }
      // Anything else is internal — a path, an upstream body, a host name.
      // The caller gets the generic sentence; the redacted detail goes to
      // the server log, where the operator can still find it.
      options.logError?.(`bot request failed: ${redactError(err)}`);
      sendJson(res, 500, { error: "Bot request failed." });
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 20_000;
  server.maxHeadersCount = 100;

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = requestTarget(req, options.host);
    const method = (req.method ?? "GET").toUpperCase();
    const port = serverPort(server, options.port);
    // The portal's copy blanks credentials (a chat-hook URL can post through
    // the hook). The desk's /api copy keeps the real URL for hook editing.
    const snapshotForRequest = (): ReturnType<BotService["snapshot"]> =>
      url.pathname.startsWith("/portal/api/") ? service.portalSnapshot(port) : service.snapshot(port);
    if (tooMany(buckets, clientAddress(req), rateLimit, now())) {
      sendJson(res, 429, { error: "Too many requests." });
      return;
    }
    if (method === "GET" && redirectLoopbackPortal(req, res, service.snapshot(port).redirectUri, port)) return;
    if (method === "GET" && (url.pathname === "/health" || url.pathname === "/healthz")) {
      sendJson(res, 200, { ok: true, service: brand.botHealthService });
      return;
    }
    // The portal's installable assets are public on purpose: a browser fetches
    // the manifest and icons before anyone logs in, so they sit ahead of the
    // portal session gate and the bot-key gate. They carry no session data.
    if (method === "GET" && url.pathname === "/portal/manifest.webmanifest") {
      sendManifest(res, {
        name: `${brand.displayName} Bot`,
        short_name: `${brand.displayName} Bot`,
        start_url: "/portal",
        scope: "/portal",
        display: "standalone",
        background_color: theme.navy,
        theme_color: theme.bg,
        icons: PORTAL_ICONS.map(({ path, sizes, purpose }) => ({ src: path, sizes, type: "image/png", purpose })),
      });
      return;
    }
    const icon = method === "GET" ? portalIcon(url.pathname) : undefined;
    if (icon) {
      sendPng(res, icon.bytes);
      return;
    }
    if (method === "GET" && url.pathname === "/portal") {
      const html = portalPage();
      res.writeHead(200, {
        ...baseHeaders(),
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": portalCsp(),
        "Content-Length": Buffer.byteLength(html),
      });
      res.end(html);
      return;
    }
    if (method === "GET" && url.pathname === "/portal/login") {
      const clientId = options.clientId();
      if (!clientId) {
        sendJson(res, 400, { error: "Set the Twitch client ID before using the portal." });
        return;
      }
      sweep(sessions, pending, now());
      while (pending.size >= MAX_PENDING) {
        const oldest = pending.keys().next().value;
        if (!oldest) break;
        pending.delete(oldest);
      }
      const state = crypto.randomBytes(16).toString("hex");
      const verifier = crypto.randomBytes(32).toString("base64url");
      const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
      pending.set(state, { verifier, expiresAt: now() + 10 * 60 * 1000 });
      const redirect = service.snapshot(serverPort(server, options.port)).redirectUri;
      const authorize = new URL("https://id.twitch.tv/oauth2/authorize");
      authorize.searchParams.set("client_id", clientId);
      authorize.searchParams.set("redirect_uri", redirect);
      authorize.searchParams.set("response_type", "code");
      authorize.searchParams.set("scope", PORTAL_SCOPES.join(" "));
      authorize.searchParams.set("state", state);
      authorize.searchParams.set("code_challenge", challenge);
      authorize.searchParams.set("code_challenge_method", "S256");
      res.writeHead(302, {
        Location: authorize.toString(),
        "Cache-Control": "no-store",
        "Set-Cookie": cookieHeader(OAUTH_COOKIE, state, redirect, 600),
      });
      res.end();
      return;
    }
    if (method === "GET" && url.pathname === "/youtube/callback") {
      const redirect = service.youtubeRedirect();
      if (requestHostname(req) !== new URL(redirect).hostname.toLowerCase()) {
        res.writeHead(400, { ...baseHeaders(), "Content-Type": "text/plain; charset=utf-8" });
        res.end("Open the YouTube login from its public address.");
        return;
      }
      const code = url.searchParams.get("code") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const error = url.searchParams.get("error") ?? "";
      const accepted = service.acceptYoutubeCallback({ code, state, error });
      const page = accepted && !error ? LOOPBACK_APPROVAL_MESSAGE : `That YouTube login was not waiting. Start it again from ${brand.displayName}.`;
      res.writeHead(accepted ? 200 : 400, { ...baseHeaders(), "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>YouTube</title><p>${page}</p>`);
      return;
    }
    if (method === "GET" && url.pathname === "/portal/callback") {
      const code = url.searchParams.get("code") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const redirect = service.snapshot(port).redirectUri;
      if (!portalHostMatches(req, redirect)) {
        sendJson(res, 400, { error: "Open the portal on its public address and log in again." });
        return;
      }
      const cookieState = readCookie(req, OAUTH_COOKIE);
      if (!cookieState || !secretsMatch(cookieState, state)) {
        sendJson(res, 400, { error: "That login expired. Start again." });
        return;
      }
      const flow = pending.get(state);
      pending.delete(state);
      if (!flow || flow.expiresAt < now() || !code) {
        sendJson(res, 400, { error: "That login expired. Start again." });
        return;
      }
      const session = await finishPortalLogin(service, options.clientId(), flow.verifier, code, redirect, fetchImpl);
      const cookie = sessions.issue(session, now(), service.sessionSecret());
      await sessions.whenSaved();
      res.writeHead(302, {
        Location: "/portal",
        "Cache-Control": "no-store",
        "Set-Cookie": [cookieHeader(brand.portalCookie, cookie, redirect, PORTAL_SESSION_MS / 1000), cookieHeader(OAUTH_COOKIE, "", redirect, 0)],
      });
      res.end();
      return;
    }
    if (method === "POST" && url.pathname === "/portal/logout") {
      const redirect = service.snapshot(port).redirectUri;
      // Logout revokes whichever credential the caller presented, so a Bearer
      // client ends its own login instead of walking away from a live session.
      sessions.delete(openSession(portalCredential(req, brand.portalCookie).value, service.sessionSecret()) ?? "");
      await sessions.whenSaved();
      res.writeHead(302, {
        Location: "/portal",
        "Cache-Control": "no-store",
        "Set-Cookie": [cookieHeader(brand.portalCookie, "", redirect, 0), cookieHeader(OAUTH_COOKIE, "", redirect, 0)],
      });
      res.end();
      return;
    }
    // The one place a portal session is resolved from a request. Every
    // consumer below (the /portal/api gate, ownerOnly, authorOnly, the session
    // routes) sees this result, so both transports reach the same store and
    // the same role.
    const portal = resolvePortal(req, brand.portalCookie, service.sessionSecret(), sessions, now());
    const portalSession = portal.session;
    const local = authorizedLocal(req, service.apiKey());
    const ownerOnly = (): boolean => {
      if (local || portalSession?.role === "owner") return false;
      sendJson(res, 403, { error: "Only the channel owner can do that." });
      return true;
    };
    // Commands, timers, filters, and the thanks/shoutout/quotes extras
    // author what the bot says in chat, so a moderator session may write
    // them only when the owner turned that on.
    // Reads and the local desk are never gated here.
    const authorOnly = (): boolean => {
      if (local || portalSession?.role === "owner" || service.portalWritesAllowed()) return false;
      sendJson(res, 403, { error: "Only the channel owner can do that." });
      return true;
    };
    if (url.pathname.startsWith("/portal/api/")) {
      if (!portalSession) {
        sendJson(res, 401, { error: "Log in with Twitch." });
        return;
      }
    } else if (url.pathname.startsWith("/api/") && !local) {
      sendJson(res, 401, { error: "Missing bot API key." });
      return;
    }
    // The overlay bridge (Wave D, chat slice). An exact /api path, so a portal
    // session never reaches it; the auth gate above is the same bot-key gate
    // every other /api route uses. The snapshot frame is written before any
    // subscription, so it is always first.
    if (method === "GET" && url.pathname === "/api/events") {
      openEventStream(req, res, service, eventStreams);
      return;
    }
    // A cookie-borne portal write rides an ambient credential, which
    // SameSite=Lax does not stop a cross-origin simple request from sending.
    // Check Origin (or the Referer when Origin is absent) against the origin
    // the portal sees, and require a JSON body on every transport so a
    // text/plain form cannot reach a handler (#861).
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS" && url.pathname.startsWith("/portal/api/")) {
      // A bearer token is not an ambient credential: the browser does not
      // attach it to another site's request, so a cross-site page cannot ride
      // one. A cookie is ambient, and that is the whole reason for the split —
      // a cookie-authenticated write keeps the Origin check exactly, and a
      // bearer-authenticated write needs none. The JSON content-type rule
      // below still applies on both transports.
      if (portal.transport !== "bearer" && !originMatches(req, service.snapshot(port).redirectUri)) {
        sendJson(res, 403, { error: "That request came from another site." });
        return;
      }
      if (hasBody(req) && !jsonContentType(req)) {
        sendJson(res, 415, { error: "Send the request body as JSON." });
        return;
      }
    }
    // The layer a write came through, for the change record. A /portal/api route is a browser session and an /api route is the bot key. Each edit below passes it to the service, which records the change.
    const via: BotChangeVia = url.pathname.startsWith("/portal/api/") ? "portal" : "api";
    if (method === "GET" && apiPath(url, "state")) {
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    // The control plane's owner surface. An exact /api path, like
    // /api/identity, so a portal session never reaches it; the portal keeps
    // its own session management.
    if (method === "GET" && url.pathname === "/api/sessions") {
      sendJson(res, 200, { sessions: sessions.list(now()) });
      return;
    }
    if (method !== "GET" && overLimit(req, bodyLimit)) {
      sendJson(res, 413, { error: "Request body is too large." });
      req.destroy();
      return;
    }
    const parsedBody: BodyResult = method === "GET" ? { ok: true, value: {} } : await readBody(req, bodyLimit);
    if (!parsedBody.ok && parsedBody.reason === "too-big") {
      if (!res.writableEnded) sendJson(res, 413, { error: "Request body is too large." });
      req.destroy();
      return;
    }
    if (!parsedBody.ok) {
      sendJson(res, 400, { error: "invalid JSON" });
      return;
    }
    const body = parsedBody.value;
    if (method === "POST" && apiPath(url, "login")) {
      if (ownerOnly()) return;
      await service.startLogin();
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/logout") {
      service.logout();
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && apiPath(url, "commands")) {
      if (authorOnly()) return;
      await service.saveCommand(body, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && apiPath(url, "commands/delete")) {
      if (authorOnly()) return;
      await service.deleteCommand(text(body.id), via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && apiPath(url, "timers")) {
      if (authorOnly()) return;
      await service.saveTimer(body, Date.now(), via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && apiPath(url, "timers/delete")) {
      if (authorOnly()) return;
      await service.deleteTimer(text(body.id), via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && apiPath(url, "filters")) {
      if (authorOnly()) return;
      await service.saveFilters(body, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && apiPath(url, "regulars")) {
      if (authorOnly()) return;
      await service.saveRegulars(body, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    // The legacy import routes skipped the Phase 5 preview/confirm flow and
    // replaced by name. The hosted package keeps them as named refusals so a
    // caller gets a clear answer instead of a silent 404 (#814). The supported
    // apply route (/api/import/add) stays wired.
    if (method === "POST" && (url.pathname === "/api/import/streamelements" || url.pathname === "/api/import/json")) {
      sendJson(res, 410, {
        error: "This import route is retired. Preview the import, then confirm it through the supported preview/confirm flow (POST /api/import/add).",
      });
      return;
    }
    if (method === "POST" && url.pathname === "/api/import/add") {
      sendJson(res, 200, await service.addImported(body, via));
      return;
    }
    if (method === "GET" && apiPath(url, "export")) {
      if (ownerOnly()) return;
      sendJson(res, 200, service.exportConfig());
      return;
    }
    if (method === "GET" && url.pathname === "/api/export/canonical") {
      if (ownerOnly()) return;
      sendJson(res, 200, service.exportCanonical());
      return;
    }
    if (method === "POST" && url.pathname === "/api/import/config") {
      await service.importConfig(body, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/import/tokens") {
      await service.importTokens(body, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/import/youtube-tokens") {
      await service.importYoutubeTokens(body, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/youtube/login") {
      await service.startYoutubeLogin();
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/youtube/logout") {
      service.logoutYoutube();
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/youtube/cancel") {
      service.cancelYoutubeLogin();
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/twitch/login") {
      await service.startLogin();
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/twitch/logout") {
      service.logout();
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/twitch/cancel") {
      service.cancelLogin();
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && apiPath(url, "extras")) {
      if (authorOnly()) return;
      await service.saveExtras(body, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && apiPath(url, "sessions/revoke-all")) {
      if (ownerOnly()) return;
      // The answer to a leaked moderator cookie: every portal login dies,
      // including the owner's own, and the empty list is what a restart
      // reloads. Sessions surviving restarts is deliberate (see the Fly
      // runbook); this is the eviction that matches it.
      sessions.clear();
      await sessions.whenSaved();
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    // One person's logins, for the control plane's owner surface. Exact path:
    // /portal/api is the bot portal and has no revoke-one route.
    if (method === "POST" && url.pathname === "/api/sessions/revoke") {
      const userId = typeof body.userId === "string" ? body.userId : "";
      if (!userId.trim()) {
        sendJson(res, 400, { error: "Name the person whose session to revoke." });
        return;
      }
      sessions.deleteByUser(userId);
      await sessions.whenSaved();
      sendJson(res, 200, { sessions: sessions.list(now()) });
      return;
    }
    if (method === "POST" && apiPath(url, "hooks")) {
      if (ownerOnly()) return;
      await service.saveHook(body, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && apiPath(url, "hooks/delete")) {
      if (ownerOnly()) return;
      await service.deleteHook(typeof body.id === "string" ? body.id : "", via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && apiPath(url, "hooks/test")) {
      if (ownerOnly()) return;
      sendJson(res, 200, await service.testHook(typeof body.id === "string" ? body.id : ""));
      return;
    }
    if (method === "POST" && url.pathname === "/api/accounts") {
      await service.setAccounts(body, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    // The bot API's one identity write. An exact path, like /api/accounts, so
    // a portal session never reaches it: only the bot API key sets identity.
    if (method === "POST" && url.pathname === "/api/identity") {
      await service.setIdentity(body);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/google-client") {
      await service.saveGoogleClient(body, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/platforms") {
      const enabled = Array.isArray(body.enabled) ? body.enabled.filter((id): id is string => typeof id === "string") : [];
      await service.setEnabledPlatforms(enabled, via);
      sendJson(res, 200, snapshotForRequest());
      return;
    }
    if (method === "POST" && url.pathname === "/api/action-say") {
      const platforms = actionSayPlatforms(body.platforms);
      if (!platforms || typeof body.text !== "string") {
        sendJson(res, 400, { error: "Say which platforms, and give the line as text." });
        return;
      }
      sendJson(res, 200, await service.postActionChat(body.text, platforms));
      return;
    }
    if (method === "POST" && url.pathname === "/api/command-invoke") {
      // Desk only, like action-say: an exact path, so a portal moderator session never reaches it.
      if (typeof body.platform !== "string" || typeof body.command !== "string" || typeof body.by !== "string" || (body.args !== undefined && typeof body.args !== "string")) {
        sendJson(res, 400, { error: "Name the platform and the command, and say which assistant is asking." });
        return;
      }
      sendJson(res, 200, await service.invokeCommand({ platform: body.platform, command: body.command, args: typeof body.args === "string" ? body.args : "", by: body.by }));
      return;
    }
    sendJson(res, 404, { error: "Not found" });
  }

  await listen(server, options.port, options.host);
  const port = serverPort(server, options.port);
  const timer = setInterval(() => {
    sweep(sessions, pending, now());
    void service.tick();
  }, 5000);
  timer.unref?.();
  return {
    port,
    close: async () => {
      clearInterval(timer);
      // End every open feed first: an SSE connection has no natural end, and
      // server.close() waits for it.
      for (const stream of eventStreams) {
        try {
          stream.end();
        } catch {
          // Already gone.
        }
      }
      eventStreams.clear();
      service.stop();
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}

/**
 * One `/api/events` connection: the snapshot first, then every feed frame.
 * Writes never await the bot. A connection that stops draining is skipped
 * until it catches up, and a closed request tears down its subscription.
 */
function openEventStream(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  service: BotService,
  active: Set<http.ServerResponse>,
): void {
  res.writeHead(200, {
    ...baseHeaders(),
    "Content-Type": "text/event-stream; charset=utf-8",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  active.add(res);
  let closed = false;
  let unsubscribe: (() => void) | null = null;
  let keepalive: ReturnType<typeof setInterval> | null = null;
  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    unsubscribe?.();
    unsubscribe = null;
    if (keepalive) clearInterval(keepalive);
    keepalive = null;
    active.delete(res);
  };
  const write = (frame: unknown): void => {
    if (closed || res.writableEnded || res.destroyed) return;
    // Per-connection drop policy: a consumer that has stopped reading skips
    // frames instead of growing the process. It catches up on its own or the
    // socket closes; the bot's chat path never waits for either.
    if (res.writableLength > EVENT_STREAM_BUFFER_LIMIT) return;
    try {
      res.write(`data: ${JSON.stringify(frame)}\n\n`);
    } catch {
      cleanup();
    }
  };
  write(service.eventSnapshot());
  if (!closed) unsubscribe = service.subscribeEvents(write);
  keepalive = setInterval(() => {
    if (closed || res.writableEnded || res.destroyed) return;
    if (res.writableLength > EVENT_STREAM_BUFFER_LIMIT) return;
    try {
      res.write(": keepalive\n\n");
    } catch {
      cleanup();
    }
  }, EVENT_STREAM_KEEPALIVE_MS);
  keepalive.unref?.();
  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);
}

async function finishPortalLogin(service: BotService, clientId: string, verifier: string, code: string, redirect: string, fetchImpl: typeof fetch): Promise<PortalSession> {
  const snap = service.snapshot(0);
  // The client secret stays in this server-side request to Twitch. It is not written to the response, the snapshot, or the log.
  const tokenRes = await fetchImpl("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirect,
      code_verifier: verifier,
      ...(twitchClientSecret() ? { client_secret: twitchClientSecret() } : {}),
    }),
  });
  if (!tokenRes.ok) throw new DomainError("Twitch did not finish the portal login.", 502);
  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  if (!tokenJson.access_token) throw new DomainError("Twitch did not finish the portal login.", 502);
  const headers = { "Client-Id": clientId, Authorization: `Bearer ${tokenJson.access_token}` };
  const userRes = await fetchImpl("https://api.twitch.tv/helix/users", { headers });
  if (!userRes.ok) throw new DomainError("Twitch did not identify that login.", 502);
  const user = ((await userRes.json()) as { data?: { id?: string; login?: string }[] }).data?.[0];
  if (!user?.id || !user.login) throw new DomainError("Twitch did not identify that login.", 502);
  const identified = { id: user.id, login: user.login };
  const allowed = identified.id === snap.broadcasterId || identified.login.toLowerCase() === snap.channelLogin.toLowerCase() || (await moderates(fetchImpl, headers, identified.id, snap));
  if (!allowed) throw new DomainError("That Twitch account is not a moderator of this channel.", 403);
  return { userId: identified.id, login: identified.login, role: portalRole(identified, snap), expiresAt: 0 };
}

function portalRole(user: { id: string; login: string }, snap: { broadcasterId: string; channelLogin: string }): PortalRole {
  if (snap.broadcasterId && user.id === snap.broadcasterId) return "owner";
  if (snap.channelLogin && user.login.toLowerCase() === snap.channelLogin.toLowerCase()) return "owner";
  return "moderator";
}

async function moderates(fetchImpl: typeof fetch, headers: Record<string, string>, userId: string, snap: { broadcasterId: string; channelLogin: string }): Promise<boolean> {
  const response = await fetchImpl(`https://api.twitch.tv/helix/moderation/channels?user_id=${encodeURIComponent(userId)}`, { headers });
  if (!response.ok) return false;
  const rows = ((await response.json()) as { data?: { broadcaster_id?: string; broadcaster_login?: string }[] }).data ?? [];
  return rows.some((row) => row.broadcaster_id === snap.broadcasterId || (row.broadcaster_login ?? "").toLowerCase() === snap.channelLogin.toLowerCase());
}

function twitchClientSecret(): string {
  return readBrandEnv("TWITCH_CLIENT_SECRET") || process.env.TWITCH_CLIENT_SECRET || "";
}

/**
 * The Bearer token on the request, or null when there is no Authorization
 * header or it names another scheme. Only the Bearer scheme is the portal's
 * token transport, so only it commits the caller to a token.
 */
function bearerCredential(req: http.IncomingMessage): string | null {
  // Parsed by hand, not by regex: the header is uncontrolled input, and a
  // pattern with two adjacent consumers over the same characters invites
  // polynomial backtracking on a crafted value (CodeQL js/polynomial-redos).
  const header = headerValue(req.headers.authorization).trim();
  const scheme = "bearer";
  if (header.slice(0, scheme.length).toLowerCase() !== scheme) return null;
  const rest = header.slice(scheme.length);
  if (rest !== "" && rest[0] !== " " && rest[0] !== "\t") return null;
  return rest.trim();
}

/**
 * The portal credential this request presents. A Bearer header is the sealed
 * session value a thin web or native client holds; with no Bearer header the
 * portal cookie is read exactly as before. The two are exclusive on purpose —
 * presenting a token commits the caller to it (the control plane's 5A
 * discipline), so a bad token never falls back to a good cookie.
 */
function portalCredential(req: http.IncomingMessage, cookieName: string): PortalCredential {
  const bearer = bearerCredential(req);
  return bearer === null ? { transport: "cookie", value: readCookie(req, cookieName) } : { transport: "bearer", value: bearer };
}

/**
 * The one place a portal session is resolved from a request: the same sealed
 * session id (`PortalSessions.issue()` returns `id.hmac`) opened from either
 * transport and read from the same store. One credential, two transports, one
 * session store — so logout, revoke, and expiry end both at the same moment.
 */
function resolvePortal(req: http.IncomingMessage, cookieName: string, secret: string, sessions: PortalSessions, nowMs: number): PortalAuth {
  const credential = portalCredential(req, cookieName);
  const id = openSession(credential.value, secret);
  const session = id === null ? null : sessions.read(id, nowMs);
  return { session, transport: session === null ? null : credential.transport };
}

/** Opens the sealed session value (`id.hmac`) into its raw id, or null when it does not verify. */
function openSession(value: string, secret: string): string | null {
  if (!secret || value.length < 40 || value.length > 200) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = crypto.createHmac("sha256", secret).update(id).digest("base64url");
  if (!secretsMatch(sig, expected)) return null;
  return id;
}

function sweep(sessions: PortalSessions, pending: Map<string, PendingLogin>, nowMs: number): void {
  sessions.sweep(nowMs);
  for (const [state, flow] of pending) {
    if (flow.expiresAt <= nowMs) pending.delete(state);
  }
}

function redirectLoopbackPortal(req: http.IncomingMessage, res: http.ServerResponse, redirectUri: string, port: number): boolean {
  if (new URL(redirectUri).hostname !== "localhost") return false;
  const url = requestTarget(req, "localhost");
  if (url.pathname !== "/portal" && url.pathname !== "/portal/" && url.pathname !== "/portal/login" && url.pathname !== "/portal/callback") return false;
  const host = requestHostname(req);
  if (host === "localhost" || (host !== "127.0.0.1" && host !== "::1")) return false;
  const dest = new URL(`${url.pathname}${url.search}`, `http://localhost:${port}`);
  res.writeHead(302, { Location: dest.toString(), "Cache-Control": "no-store" });
  res.end();
  return true;
}

function portalHostMatches(req: http.IncomingMessage, redirectUri: string): boolean {
  return requestHostname(req) === new URL(redirectUri).hostname.toLowerCase();
}

function cookieHeader(name: string, value: string, redirectUri: string, maxAge: number): string {
  const secure = new URL(redirectUri).protocol === "https:" ? "; Secure" : "";
  return `${name}=${value}; HttpOnly; SameSite=Lax; Path=/${secure}; Max-Age=${maxAge}`;
}

function requestHostname(req: http.IncomingMessage): string {
  const raw = headerValue(req.headers.host);
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return (end === -1 ? raw : raw.slice(1, end)).toLowerCase();
  }
  return (raw.split(":")[0] ?? "").toLowerCase();
}

/**
 * The portal's own origin as this request sees it: the scheme the portal uses
 * for cookies and absolute URLs, and the Host this request arrived on. A
 * browser's Origin (or Referer, when Origin is absent) must match it. Both
 * headers absent is a non-browser client and is allowed.
 */
function originMatches(req: http.IncomingMessage, redirectUri: string): boolean {
  const presented = headerValue(req.headers.origin) || headerValue(req.headers.referer);
  if (!presented) return true;
  let seen: URL;
  let own: URL;
  try {
    seen = new URL(presented);
    const protocol = new URL(redirectUri).protocol;
    own = new URL(`${protocol}//${headerValue(req.headers.host)}`);
  } catch {
    return false;
  }
  return seen.origin === own.origin;
}

/** Whether the request declares or streams a body. An empty POST needs no content type. */
function hasBody(req: http.IncomingMessage): boolean {
  const declared = headerValue(req.headers["content-length"]);
  if (declared && Number(declared) > 0) return true;
  return headerValue(req.headers["transfer-encoding"]).length > 0;
}

/** `application/json`, with an optional charset or a `+json` structured suffix. */
function jsonContentType(req: http.IncomingMessage): boolean {
  const type = headerValue(req.headers["content-type"]).split(";")[0]?.trim().toLowerCase() ?? "";
  return type === "application/json" || type.endsWith("+json");
}

function requestTarget(req: http.IncomingMessage, host: string): URL {
  const raw = req.url ?? "/";
  const authority = formatUrlAuthority(host);
  if (!raw.startsWith("/") || raw.startsWith("//")) return new URL("/invalid", `http://${authority}`);
  return new URL(raw, `http://${authority}`);
}

function authorizedLocal(req: http.IncomingMessage, apiKey: string): boolean {
  const header = headerValue(req.headers.authorization);
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  return secretsMatch(presented, apiKey);
}

function readCookie(req: http.IncomingMessage, name: string): string {
  const raw = headerValue(req.headers.cookie);
  for (const part of raw.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    const key = part.slice(0, separator).trim();
    if (key === name) return part.slice(separator + 1).trim();
  }
  return "";
}

function overLimit(req: http.IncomingMessage, limit: number): boolean {
  const declared = req.headers["content-length"];
  if (Array.isArray(declared)) return true;
  if (typeof declared !== "string" || !declared) return false;
  const length = Number(declared);
  return !Number.isFinite(length) || length < 0 || length > limit;
}

type BodyResult = { ok: true; value: Record<string, unknown> } | { ok: false; reason: "too-big" | "invalid" };

/**
 * An empty body is a valid `{}`. A body that is not a JSON object is not:
 * the route answers 400 instead of running the handler on an empty object,
 * so a truncated import fails loudly instead of importing nothing with a 200.
 */
function readBody(req: http.IncomingMessage, limit: number): Promise<BodyResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on("data", (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        resolve({ ok: false, reason: "too-big" });
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (failed) return;
      if (chunks.length === 0) {
        resolve({ ok: true, value: {} });
        return;
      }
      // A body is JSON only when it says it is. A text/plain body can be a
      // cross-origin simple request, so it is never parsed as this route's
      // object (#861).
      if (!jsonContentType(req)) {
        resolve({ ok: false, reason: "invalid" });
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
        resolve(
          parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? { ok: true, value: parsed as Record<string, unknown> }
            : { ok: false, reason: "invalid" },
        );
      } catch {
        resolve({ ok: false, reason: "invalid" });
      }
    });
    req.on("error", () => {
      if (!failed) resolve({ ok: true, value: {} });
    });
  });
}

function tooMany(buckets: Map<string, number[]>, ip: string, limit: number, nowMs: number): boolean {
  const recent = (buckets.get(ip) ?? []).filter((at) => nowMs - at < 60_000);
  if (recent.length >= limit) {
    buckets.set(ip, recent);
    return true;
  }
  recent.push(nowMs);
  buckets.set(ip, recent);
  if (buckets.size > 2000) {
    const oldest = buckets.keys().next().value;
    if (oldest) buckets.delete(oldest);
  }
  return false;
}

function clientAddress(req: http.IncomingMessage): string {
  const peer = stripMapped(req.socket.remoteAddress ?? "");
  const kind = peer ? classifyIp(peer) : "blocked";
  // Caddy and Fly connect from a private address and set X-Forwarded-For.
  // A public client cannot pick its own bucket by sending that header.
  if (kind === "loopback" || kind === "private") {
    const forwarded = headerValue(req.headers["x-forwarded-for"]).split(",")[0]?.trim() ?? "";
    if (forwarded && forwarded.length <= 80 && !/[\s/]/.test(forwarded)) return forwarded;
  }
  return peer || "unknown";
}

function stripMapped(address: string): string {
  return address.startsWith("::ffff:") ? address.slice("::ffff:".length) : address;
}

function headerValue(value: string | string[] | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0] ?? "";
  return "";
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function errorStatus(err: unknown): number {
  if (err && typeof err === "object" && "statusCode" in err && (err as { statusCode?: number }).statusCode === 413) return 413;
  return 500;
}

function portalCsp(): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "img-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

function baseHeaders(): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  };
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...baseHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendManifest(res: http.ServerResponse, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(200, {
    ...baseHeaders(),
    "Content-Type": "application/manifest+json",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendPng(res: http.ServerResponse, bytes: Buffer): void {
  res.writeHead(200, {
    ...baseHeaders(),
    "Content-Type": "image/png",
    "Content-Length": bytes.length,
  });
  res.end(bytes);
}

function serverPort(server: http.Server, fallback: number): number {
  const address = server.address();
  return typeof address === "object" && address ? address.port : fallback;
}

function listen(server: http.Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
}
