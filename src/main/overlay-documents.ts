import type { ServerResponse } from "node:http";
import type { ConfigGuard } from "../shared/config-guard";
import { overlayLayer } from "./redeems/combined-overlay";
import { resolveLayout, type ResolvedLayout } from "../shared/overlay-layout";
import { readOverlayLayout } from "./overlay-layout";
import { hasClaimTicketShape, PAGE_TICKETS_SENTINEL, type Scope, type TicketBindings, type TicketClaims, type TicketSigner } from "./overlay-tickets";
import type { OverlayServerAuth } from "./server";

/**
 * Document-route authentication and the sentinel seam (design §4).
 *
 * The four document GETs are the trust-root channel. "Document" always means
 * the resolved logical page, never the raw pathname: `/overlay` resolves by
 * `layer=` plus the alerts/layout branch, exactly as the builder does. A key
 * fetch takes its bindings from the query; a doc fetch takes them from the
 * ticket and must present the ticket's audience.
 */

export type LogicalOverlayPage = "combined" | "chat" | "alerts" | "tts";

export const OVERLAY_DOCUMENT_PATHS = ["/overlay", "/overlay/chat", "/overlay/alerts", "/overlay/tts"] as const;

/** The token builders leave in the page; every document route replaces it. */
export { PAGE_TICKETS_SENTINEL };

/** The bubble a framed sub-document posts to its parent on an auth failure. */
export const AUTH_FAILED_TYPE = "sc-auth-failed";

/** The page-level audience a doc ticket carries for each logical page. */
export function documentAudience(page: LogicalOverlayPage): string {
  return page;
}

/**
 * Resolve the logical page the way the document builders do. `/overlay`
 * defaults to the combined page when alerts content exists, and to the chat
 * page when it does not (the legacy branch's fall-through).
 */
export function logicalPage(pathname: string, url: URL, alertsAvailable: boolean): LogicalOverlayPage | null {
  if (pathname === "/overlay/chat") return "chat";
  if (pathname === "/overlay/alerts") return "alerts";
  if (pathname === "/overlay/tts") return "tts";
  if (pathname !== "/overlay") return null;
  const layer = overlayLayer(url.searchParams.get("layer"));
  if (layer === "chat") return "chat";
  if (layer === "alerts") return "alerts";
  if (layer === "tts") return "tts";
  return alertsAvailable ? "combined" : "chat";
}

/**
 * The socket scopes a logical page can use: the union of its layers' scopes,
 * minus `events`, which is minted for nobody (design §3/§4).
 *
 * Hosted mode adds `doc` for the pages that carry the alerts script — the
 * standalone alerts document and the combined document that embeds it — because
 * that script appends the credential to redeem-media and shoutout-clip URLs
 * (W3.4). Desktop maps stay exactly as they were.
 */
export function pageScopes(page: LogicalOverlayPage, hosted = false): Scope[] {
  const scopes: Scope[] = page === "chat" ? ["chat"] : page === "alerts" ? ["alerts"] : page === "tts" ? ["tts"] : ["chat", "alerts", "tts", "polls", "layout"];
  if (hosted && (page === "alerts" || page === "combined")) scopes.push("doc");
  return scopes;
}

/** The resolved layout id the page build binds: requested if resolvable, else default/active. */
export function resolveDocumentLayoutId(dir: string, guard: ConfigGuard | undefined, requested: string): string {
  const loaded = readOverlayLayout(dir, guard);
  if (loaded.status !== "ready") return "";
  if (requested) return resolveLayout(loaded.file, requested) ? requested : loaded.file.scenes.defaultLayoutId;
  return loaded.file.activeId;
}

/** The preset a key-fetched chat page uses when no query preset is present. */
export function keyPreset(url: URL): string {
  return url.searchParams.get("preset") || "default";
}

/** The key fetch's claims: query identity plus the resolved layout id. */
export function keyBindings(url: URL, dir: string, guard: ConfigGuard | undefined): TicketBindings {
  const layout = resolveDocumentLayoutId(dir, guard, url.searchParams.get("layout")?.trim() ?? "");
  return {
    preset: keyPreset(url),
    ed: url.searchParams.get("editor") === "1" ? 1 : 0,
    ...(layout ? { layout } : {}),
  };
}

/** The chat iframe's doc ticket: preset from the layout's chat widget, ed from the shell. */
export function mintChatDocumentTicket(signer: TicketSigner, layout: ResolvedLayout, editor: boolean): string {
  const chat = layout.widgets.find((widget) => widget.type === "builtin.chat");
  const preset = chat && typeof chat.settings.presetId === "string" ? chat.settings.presetId : "default";
  return signer.mintDocTicket("chat", { preset, ed: editor ? 1 : 0 });
}

/** A legacy combined page (no layout) derives the chat iframe from the fetch. */
export function mintLegacyChatDocumentTicket(signer: TicketSigner, preset: string, editor: boolean): string {
  return signer.mintDocTicket("chat", { preset: preset || "default", ed: editor ? 1 : 0 });
}

export interface DocumentAuthResult {
  ok: boolean;
  /** The scope→ticket map substituted into the page. */
  tickets: Record<string, string>;
  /** The identity the page build should use. */
  bindings: TicketBindings;
}

const DENIED: DocumentAuthResult = { ok: false, tickets: {}, bindings: {} };

/** One mint set for all scopes the page can use. */
export function mintPageTickets(
  signer: TicketSigner,
  page: LogicalOverlayPage,
  bindings: TicketBindings,
  hosted = false,
): Record<string, string> {
  const tickets: Record<string, string> = {};
  for (const scope of pageScopes(page, hosted)) {
    // `doc` is the page's media credential (W3.4), so it is minted as a document
    // ticket (audience = the logical page) rather than a socket ticket. The other
    // scopes stay socket tickets, exactly as before.
    tickets[scope] = scope === "doc"
      ? signer.mintDocTicket(documentAudience(page), bindings)
      : signer.mintSocketTicket(scope, bindings);
  }
  return tickets;
}

/**
 * Authenticate one document fetch. Returns the ticket set to substitute and the
 * bindings the page build should use, or `ok:false` for a refusal.
 */
export function authenticateDocument(input: {
  server: { overlayAuth: OverlayServerAuth };
  url: URL;
  page: LogicalOverlayPage;
  dir: string;
  guard?: ConfigGuard;
}): DocumentAuthResult {
  const auth = input.server.overlayAuth;

  // Hosted claim admission (design §3.3). Evaluated before the key/doc
  // branches: with a claim verifier wired, a `claim` parameter is the claim
  // credential and a failure is decisive — never a fall-through to a key or doc
  // fetch in the same request. Desktop wiring has no verifier, so `claim`
  // admits nothing and today's behavior is unchanged.
  if (auth.verifyClaimTicket) {
    const claim = input.url.searchParams.get("claim");
    if (claim !== null) {
      const claims = auth.verifyClaimTicket(claim);
      if (!claims) return DENIED;
      // A verified claim substitutes exactly the key-verified fetch's ticket
      // set and bindings.
      const bindings = keyBindings(input.url, input.dir, input.guard);
      return { ok: true, tickets: mintPageTickets(auth.signer(), input.page, bindings, auth.hosted === true), bindings };
    }
  }

  const key = input.url.searchParams.get("key");
  if (key !== null) {
    if (!auth.verifyRootKey?.(key)) return DENIED;
    const bindings = keyBindings(input.url, input.dir, input.guard);
    return { ok: true, tickets: mintPageTickets(auth.signer(), input.page, bindings, auth.hosted === true), bindings };
  }

  const doc = input.url.searchParams.get("doc");
  if (doc === null) return DENIED;
  const claims = auth.signer().verify(doc);
  if (!claims || claims.scp !== "doc") return DENIED;
  if (claims.aud !== documentAudience(input.page)) return DENIED;
  if (contradictsTicket(input.url, claims)) return DENIED;
  const bindings: TicketBindings = {};
  if (claims.preset !== undefined) bindings.preset = claims.preset;
  if (claims.layout !== undefined) bindings.layout = claims.layout;
  if (claims.ed !== undefined) bindings.ed = claims.ed;
  return { ok: true, tickets: mintPageTickets(auth.signer(), input.page, bindings, auth.hosted === true), bindings };
}

/** A doc fetch may not assert an identity the ticket did not carry. */
function contradictsTicket(url: URL, claims: TicketClaims): boolean {
  const preset = url.searchParams.get("preset");
  if (preset !== null && claims.preset !== preset) return true;
  const layout = url.searchParams.get("layout")?.trim();
  if (layout !== undefined && layout !== "" && claims.layout !== layout) return true;
  const editor = url.searchParams.get("editor");
  if (editor !== null && (editor === "1" ? 1 : 0) !== (claims.ed ?? 0)) return true;
  return false;
}

/** Replace the builder's sentinel with one JSON ticket set. */
export function applyPageTickets(html: string, tickets: Record<string, string>): string {
  return html.replaceAll(PAGE_TICKETS_SENTINEL, JSON.stringify(tickets));
}

/**
 * The page audiences the two media routes serve (W3.4/W3.5). The alerts script
 * runs on the standalone alerts page and inside the combined page, so those are
 * the only `aud` values a media credential may carry.
 */
const MEDIA_DOC_AUDIENCES: ReadonlySet<string> = new Set([
  documentAudience("alerts"),
  documentAudience("combined"),
]);

/**
 * Admit one redeem-media or shoutout-clip GET (W3.4/W3.5). Hosted runtimes
 * require the `doc` credential the alerts page appends to those URLs.
 *
 * Two credential shapes are accepted, each through its own verifier:
 * - a claim ticket (exact `{v, scp, tnt, ep, exp}` key set) is admitted only
 *   through the hosted claim verifier, so a present-but-invalid claim ticket
 *   cannot fall through to the ordinary doc check;
 * - any other ticket must be a `doc` credential whose `aud` is one of the page
 *   audiences the media routes serve. A foreign or missing `aud` is refused.
 *
 * Missing or invalid is a refusal before any media lookup, so a prober learns
 * nothing about file existence. Desktop wiring has no hosted flag, so every
 * media request is admitted exactly as before — no credential is read and no
 * behavior changes.
 */
export function mediaTicketAllowed(auth: OverlayServerAuth, url: URL): boolean {
  if (!auth.hosted) return true;
  const token = url.searchParams.get("doc");
  if (!token) return false;
  if (hasClaimTicketShape(token)) {
    if (!auth.verifyClaimTicket) return false;
    const claims = auth.verifyClaimTicket(token);
    return !!claims && claims.scp === "doc";
  }
  const claims = auth.signer().verify(token);
  return !!claims
    && claims.scp === "doc"
    && typeof claims.aud === "string"
    && MEDIA_DOC_AUDIENCES.has(claims.aud);
}

/** The TTS audio clip GET prefix (inventory row 6). */
export const TTS_AUDIO_PREFIX = "/overlay/tts-audio/";

/**
 * The `/overlay/tts-audio/` content route (inventory row 6). Extracted from the
 * chat stage so the desktop runtime and the standalone hosted overlay process
 * share one verification-bearing handler. A missing or non-`tts` ticket is the
 * same empty 401 the socket upgrade returns; a verified request with no held
 * clip is a plain 404, exactly what the desktop handler does for an unheld id.
 */
export function serveTtsAudioClip(input: {
  auth: OverlayServerAuth;
  url: URL;
  res: ServerResponse;
  clip: (id: string) => Buffer | undefined;
}): void {
  // #804: the audio route serves only with a valid `tts` ticket, the same
  // readTicket semantics the socket upgrade uses. Any failure is the same
  // empty 401 the upgrade path returns, so a prober learns nothing.
  const ticket = input.url.searchParams.get("ticket");
  const claims = ticket ? input.auth.signer().verify(ticket) : null;
  if (!claims || claims.scp !== "tts") {
    input.res.writeHead(401, { "Content-Length": "0", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    input.res.end();
    return;
  }
  const id = decodeURIComponent(input.url.pathname.slice(TTS_AUDIO_PREFIX.length));
  const wav = input.clip(id);
  if (!wav) {
    input.res.writeHead(404);
    input.res.end();
    return;
  }
  input.res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length, "Cache-Control": "no-store" });
  input.res.end(wav);
}

/**
 * The one refusal every hosted media route returns: 401, no file bytes, and no
 * difference between an id that exists and one that does not.
 */
export function sendMediaRefusal(res: ServerResponse): void {
  const body = JSON.stringify({ error: "Unauthorized" });
  res.writeHead(401, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(body)),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

/** The inline backstop the refusal page carries (design §4). */
export function refusalBubbleScript(): string {
  return `(function(){try{var w=window;if(w.parent&&w.parent!==w)w.parent.postMessage({type:"${AUTH_FAILED_TYPE}"},"*");}catch(e){}})();`;
}

/** The small HTML explanation page: words, not a void. No external subresources. */
export function refusalPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Cache-Control" content="no-store" />
  <title>Overlay needs the current URL</title>
  <style>
    html, body { margin: 0; height: 100%; background: transparent; color: #f4f4f5; font: 600 28px system-ui, sans-serif; }
    body { display: grid; place-items: center; text-align: center; padding: 4vw; box-sizing: border-box; }
    p { max-width: 34em; line-height: 1.35; text-shadow: 0 2px 6px #000; }
  </style>
</head>
<body>
  <p>This overlay source needs the current overlay URL from Stream Cleric. Copy it in Stream Cleric under Settings → Integrations → Overlay key, and paste it into this source's URL.</p>
  <script>${refusalBubbleScript()}</script>
</body>
</html>`;
}

/** The headers every document response carries (design §4). */
export function documentResponseHeaders(length: number): Record<string, string> {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(length),
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    // Deliberately no WWW-Authenticate: CEF would prompt instead of rendering.
  };
}

/** Send the §4 refusal: HTML, no-store, no challenge, no-referrer. */
export function sendDocumentRefusal(res: ServerResponse): void {
  const body = refusalPage();
  res.writeHead(401, documentResponseHeaders(Buffer.byteLength(body)));
  res.end(body);
}
