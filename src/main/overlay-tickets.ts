import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Stateless HMAC capability tickets for the overlay socket (design §3).
 *
 * A ticket is `v1.<base64url(JSON claims)>.<base64url(HMAC-SHA256(signingKey, "v1."+payload))>`.
 * Verification recomputes the signature, compares in constant time, then
 * validates claim shape and expiry. Nothing is stored; a ticket that fails any
 * check is simply not a ticket.
 *
 * Enforcement is how the overlay server works, not a mode: a server constructed
 * with the runtime's auth wiring verifies tickets on every socket, document, and
 * widget path. SA-4 removed the staging constant (§13) that used to gate this.
 */

/**
 * The builder token value every document route replaces (design §4's pinned
 * seam). Bare, not JSON-quoted, so the bundle reads
 * `var scTickets = __SC_TICKETS__;` and `renderOverlay`'s leftover-token check
 * does not see an `scToken` name. Main-only: it must never be bundled into a
 * page (the replacement would rewrite the literal).
 */
export const PAGE_TICKETS_SENTINEL = "__SC_TICKETS__";

/** Socket tickets live 600 s; doc and widget tickets 3600 s (design §3). */
export const SOCKET_TICKET_TTL_S = 600;
export const DOC_TICKET_TTL_S = 3600;
export const WIDGET_TICKET_TTL_S = 3600;
/**
 * The longest any ticket class may live (#845): no doc/widget ticket outlives
 * 3600 s, so a minted `exp` beyond now + this bound is a minter bug, not a
 * credential.
 */
export const MAX_TICKET_TTL_S = 3600;
/**
 * The absolute lifetime of one socket session (#778): a socket ticket may be
 * push-refreshed only within this many seconds of its first mint. 24 hours.
 * A leaked ticket stops being refreshable at the cap even if its connection
 * (or a reconnect inside each 600 s window) keeps it alive; only rotating the
 * overlay key revives a session past it.
 */
export const SOCKET_SESSION_CAP_S = 86_400;

/**
 * The expiry leeway a hosted verifier applies (design §3.3): a ticket is valid
 * while `now < exp + TICKET_EXPIRY_LEEWAY_S`, invalid from `exp + 30` onward.
 * Desktop verification keeps its strict `exp > now` posture.
 */
export const TICKET_EXPIRY_LEEWAY_S = 30;

/**
 * The maximum lifetime of a claim ticket (design §3.3): 30 days. The claim
 * minter runs inside the control-plane/KEK boundary (a later wave) and the
 * gateway has no mint endpoint, so this signer only enforces the bound when a
 * bot verifies one.
 */
export const CLAIM_TICKET_MAX_TTL_S = 30 * 86_400;

/** The scope enum, in one place (design §3). Unknown scopes are rejected before path dispatch. */
export const SCOPES = ["chat", "alerts", "tts", "events", "polls", "layout", "doc", "widget"] as const;
export type Scope = (typeof SCOPES)[number];

/** One scope per socket family. `doc` and `widget` are never presented at upgrade. */
export const PATH_SCOPE: ReadonlyMap<string, Scope> = new Map([
  ["/ws", "chat"],
  ["/ws/chat", "chat"],
  ["/ws/overlay-chat", "chat"],
  ["/ws/alerts", "alerts"],
  ["/ws/tts", "tts"],
  ["/ws/events", "events"],
  ["/ws/polls", "polls"],
  ["/ws/layout", "layout"],
]);

/** The scope a socket path maps to, or null for a path with no socket scope. */
export function scopeForPath(pathname: string): Scope | null {
  return PATH_SCOPE.get(pathname) ?? null;
}

/** Claims a ticket carries (design §3). Bindings are optional; `ed` is 0 or 1. */
export interface TicketClaims {
  v: 1;
  scp: Scope;
  /** Unix seconds. */
  exp: number;
  /**
   * The session origin, unix seconds (#778): the time a socket ticket was
   * FIRST minted. Signed, so it cannot be edited without the key. It bounds
   * how long a socket ticket may keep being push-refreshed; a refresh carries
   * it through unchanged. Absent on a ticket minted before this change.
   */
  orig?: number;
  preset?: string;
  layout?: string;
  ed?: 0 | 1;
  /** Doc tickets carry the audience (logical page). */
  aud?: string;
  /** Widget instance tickets (SA-2). */
  inst?: string;
  conn?: string;
  /** Hosted context only (design §3.2): the tenant the ticket was minted for. */
  tnt?: string;
  /** Hosted context only (design §3.4): the claim epoch at mint time. */
  ep?: number;
}

/** The optional identity bindings a socket or doc ticket can carry. */
export interface TicketBindings {
  preset?: string;
  layout?: string;
  ed?: 0 | 1;
}

export interface TicketSigner {
  /** The signer's current clock (Unix seconds), for expiry math the host needs (SA-2F). */
  nowSeconds(): number;
  /** Serialize and sign claims into a ticket token. */
  mint(claims: TicketClaims): string;
  /** Verify a token and return its claims, or null for any failure. Never throws. */
  verify(token: string): TicketClaims | null;
  /** A socket ticket for `scope` with the given bindings, expiring SOCKET_TICKET_TTL_S from now. */
  mintSocketTicket(scope: Scope, bindings?: TicketBindings, orig?: number): string;
  /** A doc ticket for `aud` with the given bindings, expiring DOC_TICKET_TTL_S from now. */
  mintDocTicket(aud: string, bindings?: TicketBindings): string;
  /** A widget instance ticket for `(inst, conn)`, expiring WIDGET_TICKET_TTL_S from now (design §6). */
  mintWidgetTicket(inst: string, conn: string): string;
  /** A per-instance document credential (design §6/SA-3): `doc`, aud bound to that widget document. */
  mintWidgetDocTicket(inst: string): string;
  /**
   * Verify a long-lived claim ticket (design §3.2/§3.3), or null. A desktop
   * signer never admits one; a hosted signer requires exactly the claim shape
   * and applies the same identity, epoch, and expiry checks as `verify`.
   */
  verifyClaimTicket(token: string): TicketClaims | null;
}

/** The audience a package widget's document credential is bound to. */
export function widgetDocumentAudience(instanceId: string): string {
  return `widget:${instanceId}`;
}

const VERSION = "v1";

/** The 128-char cap on string claims (design §3's pinned validation). */
const STRING_CLAIM_MAX = 128;

/** The only claim keys a ticket may carry (design §3). Anything else is malformed. */
const ALLOWED_CLAIMS = new Set(["v", "scp", "exp", "orig", "preset", "layout", "ed", "aud", "inst", "conn", "tnt", "ep"]);

/** A ticket is at most this long; anything longer is refused before any HMAC work. */
const TOKEN_MAX_LENGTH = 1024;

/** The canonical signature: exactly 43 unpadded base64url characters (32 bytes). */
const SIGNATURE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** The payload segment: base64url, no padding, no whitespace. */
const PAYLOAD_SHAPE = /^[A-Za-z0-9_-]+$/;

/**
 * How far an `orig` claim may be in the future before it is treated as
 * malformed (#778). The origin is a past timestamp; this small allowance
 * covers the verifying clock running slightly behind the minter's.
 */
const ORIG_FUTURE_SKEW_S = 60;

/** The hosted verification context: the tenant and the epoch current at verify time. */
interface HostedContext {
  tenantId: string;
  epoch: number;
}

/**
 * Build a ticket signer for one signing key. `nowSeconds` is injectable so
 * tests control time; it defaults to the real clock. `hosted` turns this into a
 * hosted-context signer: every mint stamps `tnt`/`ep`, and verification requires
 * both plus the current epoch. Without it the signer is the desktop signer and
 * refuses to mint or verify any ticket carrying either claim.
 */
export function createTicketSigner(
  signingKey: Buffer,
  options: { nowSeconds?: () => number; hosted?: { tenantId: string; epoch: () => number } } = {},
): TicketSigner {
  const nowSeconds = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const hosted = options.hosted;

  const signer: TicketSigner = {
    nowSeconds,
    mint(claims: TicketClaims): string {
      // #845/#849: a minter must not sign a ticket that is dead on arrival or
      // outlives every bound. Validate against the same rules `verify` applies
      // and throw a plain error naming the problem, so a bad mint is loud at the
      // mint site instead of surfacing as a mysterious refusal downstream.
      const minted = stampHostedClaims(claims, hosted);
      assertMintableClaims(minted, nowSeconds());
      const payload = Buffer.from(JSON.stringify(minted), "utf8").toString("base64url");
      const sig = createHmac("sha256", signingKey).update(`${VERSION}.${payload}`).digest("base64url");
      return `${VERSION}.${payload}.${sig}`;
    },

    verify(token: string): TicketClaims | null {
      return verifyToken(token, signingKey, nowSeconds(), hostedContext(hosted));
    },

    verifyClaimTicket(token: string): TicketClaims | null {
      const context = hostedContext(hosted);
      if (!context) return null;
      return verifyClaimToken(token, signingKey, nowSeconds(), context);
    },

    mintSocketTicket(scope: Scope, bindings: TicketBindings = {}, orig?: number): string {
      return signer.mint({
        v: 1,
        scp: scope,
        exp: nowSeconds() + SOCKET_TICKET_TTL_S,
        // #778: the session origin bounds how long this ticket may be
        // push-refreshed. No `orig` supplied is a first mint, so it anchors to
        // now; a refresh passes the existing origin through unchanged.
        orig: orig ?? nowSeconds(),
        ...pickBindings(bindings),
      });
    },

    mintDocTicket(aud: string, bindings: TicketBindings = {}): string {
      return signer.mint({
        v: 1,
        scp: "doc",
        exp: nowSeconds() + DOC_TICKET_TTL_S,
        aud,
        ...pickBindings(bindings),
      });
    },

    mintWidgetTicket(inst: string, conn: string): string {
      return signer.mint({
        v: 1,
        scp: "widget",
        exp: nowSeconds() + WIDGET_TICKET_TTL_S,
        inst,
        conn,
      });
    },

    mintWidgetDocTicket(inst: string): string {
      return signer.mint({
        v: 1,
        scp: "doc",
        exp: nowSeconds() + DOC_TICKET_TTL_S,
        aud: widgetDocumentAudience(inst),
        inst,
      });
    },
  };

  return signer;
}

/** The hosted context at this instant, or undefined for the desktop signer. */
function hostedContext(hosted: { tenantId: string; epoch: () => number } | undefined): HostedContext | undefined {
  return hosted ? { tenantId: hosted.tenantId, epoch: hosted.epoch() } : undefined;
}

/**
 * Desktop mints must carry neither hosted claim; hosted mints stamp both and
 * reject a caller-supplied value that disagrees with the signer's own.
 */
function stampHostedClaims(
  claims: TicketClaims,
  hosted: { tenantId: string; epoch: () => number } | undefined,
): TicketClaims {
  const hasTnt = "tnt" in claims;
  const hasEp = "ep" in claims;
  if (!hosted) {
    if (hasTnt || hasEp) throw new Error('A desktop ticket must not carry "tnt" or "ep".');
    return claims;
  }
  const epoch = hosted.epoch();
  if (hasTnt && claims.tnt !== hosted.tenantId) {
    throw new Error('Ticket claim "tnt" does not match this tenant.');
  }
  if (hasEp && claims.ep !== epoch) {
    throw new Error('Ticket claim "ep" does not match the current claim epoch.');
  }
  return { ...claims, tnt: hosted.tenantId, ep: epoch };
}

/** Only present binding fields reach the claims, so an absent binding stays absent. */
function pickBindings(bindings: TicketBindings): Partial<TicketBindings> {
  const out: Partial<TicketBindings> = {};
  if (bindings.preset !== undefined) out.preset = bindings.preset;
  if (bindings.layout !== undefined) out.layout = bindings.layout;
  if (bindings.ed !== undefined) out.ed = bindings.ed;
  return out;
}

/**
 * Validate minted claims against the same rules `verify` applies (#845/#849),
 * throwing a plain error naming the first problem. `verify` treats a malformed
 * `orig` as absent (it only tightens the cap), but a minter that signs one is a
 * bug, so `orig`, when present, is checked for the same sanity `verify` would
 * need to honor it.
 */
function assertMintableClaims(claims: TicketClaims, nowSeconds: number): void {
  const row = claims as unknown as Record<string, unknown>;
  for (const key of Object.keys(row)) {
    if (!ALLOWED_CLAIMS.has(key)) throw new Error(`Ticket claim "${key}" is not allowed.`);
  }
  if (claims.v !== 1) throw new Error('Ticket claim "v" must be 1.');
  if (typeof claims.scp !== "string" || !SCOPES.includes(claims.scp)) {
    throw new Error('Ticket claim "scp" must be a known scope.');
  }
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
    throw new Error('Ticket claim "exp" must be a finite number.');
  }
  if (claims.exp <= nowSeconds) throw new Error('Ticket claim "exp" must be in the future.');
  if (claims.exp > nowSeconds + MAX_TICKET_TTL_S) {
    throw new Error(`Ticket claim "exp" must be at most ${MAX_TICKET_TTL_S} seconds from now.`);
  }
  for (const key of ["preset", "layout", "aud", "inst", "conn"] as const) {
    if (!(key in row)) continue;
    const value = row[key];
    if (typeof value !== "string" || value.length > STRING_CLAIM_MAX) {
      throw new Error(`Ticket claim "${key}" must be a string of at most ${STRING_CLAIM_MAX} characters.`);
    }
  }
  if ("tnt" in row) {
    const tnt = row.tnt;
    if (typeof tnt !== "string" || tnt.length > STRING_CLAIM_MAX) {
      throw new Error(`Ticket claim "tnt" must be a string of at most ${STRING_CLAIM_MAX} characters.`);
    }
  }
  if ("ep" in row) {
    const ep = row.ep;
    if (typeof ep !== "number" || !Number.isSafeInteger(ep) || ep < 0) {
      throw new Error('Ticket claim "ep" must be a non-negative safe integer.');
    }
  }
  if ("ed" in row && row.ed !== 0 && row.ed !== 1) {
    throw new Error('Ticket claim "ed" must be 0 or 1.');
  }
  if ("orig" in row) {
    const orig = row.orig;
    if (typeof orig !== "number" || !Number.isFinite(orig) || orig < 0 || orig > nowSeconds + ORIG_FUTURE_SKEW_S) {
      throw new Error('Ticket claim "orig" must be a finite, non-negative, non-future timestamp.');
    }
  }
}

/**
 * Open a token: shape, canonical base64url, and a constant-time signature
 * compare. Returns the decoded JSON object, or null for any failure. Never
 * throws. Shared by ordinary verification and claim-ticket verification.
 */
function openToken(token: string, signingKey: Buffer): Record<string, unknown> | null {
  try {
    if (typeof token !== "string") return null;
    if (token.length > TOKEN_MAX_LENGTH) return null;
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== VERSION) return null;
    const payload = parts[1] ?? "";
    const presentedSig = parts[2] ?? "";

    // Canonical encoding (design §3 / audit F6): reject any non-base64url form —
    // padding, whitespace, standard-alphabet substitution — before any HMAC work,
    // so one credential does not have unboundedly many textual shapes.
    if (!PAYLOAD_SHAPE.test(payload)) return null;
    if (!SIGNATURE_SHAPE.test(presentedSig)) return null;

    // #846: a ticket has one textual form. The signature's last base64url char
    // carries 2 spare bits, so four different final chars decode to the same
    // bytes; only the canonical re-encoding is accepted. Minted payloads are
    // canonical by construction, so applying the same check to the payload
    // segment changes nothing legitimate.
    if (Buffer.from(payload, "base64url").toString("base64url") !== payload) return null;
    if (Buffer.from(presentedSig, "base64url").toString("base64url") !== presentedSig) return null;

    let expectedSig: Buffer;
    let presented: Buffer;
    try {
      expectedSig = createHmac("sha256", signingKey).update(`${VERSION}.${payload}`).digest();
      presented = Buffer.from(presentedSig, "base64url");
    } catch {
      return null;
    }
    if (presented.length !== expectedSig.length || !timingSafeEqual(presented, expectedSig)) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Verify a token. Constant-time signature compare, then shape + expiry. Never throws. */
function verifyToken(
  token: string,
  signingKey: Buffer,
  nowSeconds: number,
  hosted: HostedContext | undefined,
): TicketClaims | null {
  const row = openToken(token, signingKey);
  if (!row) return null;
  return validateClaims(row, nowSeconds, hosted);
}

/** The exact claim-ticket key set (design §3.2), sorted for comparison. */
const CLAIM_TICKET_KEYS = ["ep", "exp", "scp", "tnt", "v"] as const;

/** True when a decoded payload carries exactly the claim-ticket key set. */
function isClaimTicketShape(row: Record<string, unknown>): boolean {
  const keys = Object.keys(row).sort();
  return keys.length === CLAIM_TICKET_KEYS.length && CLAIM_TICKET_KEYS.every((key, index) => keys[index] === key);
}

/**
 * True when the presented token's payload has the exact claim-ticket key set.
 *
 * This is a DISPATCH HINT ONLY: it decodes the payload without checking the
 * signature and never admits a ticket. A caller that routes on it must still
 * verify the token through `verifyClaimTicket`.
 */
export function hasClaimTicketShape(token: string): boolean {
  if (typeof token !== "string" || token.length > TOKEN_MAX_LENGTH) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== VERSION) return false;
  const payload = parts[1] ?? "";
  if (!PAYLOAD_SHAPE.test(payload)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  return isClaimTicketShape(parsed as Record<string, unknown>);
}

/**
 * Verify a long-lived claim ticket (design §3.2/§3.3). After the shared token
 * checks, the claim keys must be EXACTLY `{v, scp, exp, tnt, ep}` (no `aud`, no
 * bindings, no extras), `scp` must be `doc`, the tenant and current epoch must
 * match, and `exp` must be inside both the leeway and the 30-day claim bound.
 */
function verifyClaimToken(
  token: string,
  signingKey: Buffer,
  nowSeconds: number,
  hosted: HostedContext,
): TicketClaims | null {
  const row = openToken(token, signingKey);
  if (!row) return null;
  if (!isClaimTicketShape(row)) return null;
  if (row.v !== 1) return null;
  if (row.scp !== "doc") return null;
  if (row.tnt !== hosted.tenantId || row.ep !== hosted.epoch) return null;
  const exp = row.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp)) return null;
  if (nowSeconds >= exp + TICKET_EXPIRY_LEEWAY_S) return null;
  // W3.5/F8: the claim ceiling carries the same 30 s leeway the gateway applies,
  // so a claim minted a few seconds on the far side of the bound still verifies
  // there and here identically (design §3.2).
  if (exp > nowSeconds + CLAIM_TICKET_MAX_TTL_S + TICKET_EXPIRY_LEEWAY_S) return null;
  return { v: 1, scp: "doc", exp, tnt: row.tnt as string, ep: row.ep as number };
}

/**
 * The pinned claim validation (design §3): `v` 1; `exp` a finite number and in
 * the future; `scp` in the scope enum; string claims capped at 128 chars; `ed`
 * in {0,1} when present. Anything else is a malformed ticket.
 *
 * Desktop context rejects any `tnt`/`ep` claim outright; hosted context requires
 * both to match its tenant and current epoch, and applies the 30 s expiry
 * leeway (design §3.2/§3.3).
 */
function validateClaims(input: unknown, nowSeconds: number, hosted: HostedContext | undefined): TicketClaims | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const row = input as Record<string, unknown>;
  // A key outside the allowlist is a malformed ticket (design §3 "anything else"),
  // not a dropped extra. Dropping can mask a minter bug that then silently vanishes.
  for (const key of Object.keys(row)) {
    if (!ALLOWED_CLAIMS.has(key)) return null;
  }
  if (row.v !== 1) return null;

  const scp = row.scp;
  if (typeof scp !== "string" || !SCOPES.includes(scp as Scope)) return null;

  if (hosted) {
    if (row.tnt !== hosted.tenantId) return null;
    if (row.ep !== hosted.epoch) return null;
  } else if ("tnt" in row || "ep" in row) {
    // Design §3.2: a desktop verifier rejects any ticket carrying a hosted
    // claim, even one validly signed by the same key.
    return null;
  }

  const exp = row.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp)) return null;
  if (hosted) {
    if (nowSeconds >= exp + TICKET_EXPIRY_LEEWAY_S) return null;
    // W3.5/F8: a hosted non-claim credential may not outlive MAX_TICKET_TTL_S
    // plus the same 30 s leeway. This mirrors the mint-side bound and the
    // gateway, and applies only where tnt/ep are required; desktop verification
    // keeps its exact pre-change posture (there is no ceiling there).
    if (exp > nowSeconds + MAX_TICKET_TTL_S + TICKET_EXPIRY_LEEWAY_S) return null;
  } else if (exp <= nowSeconds) {
    return null;
  }

  const claims: TicketClaims = { v: 1, scp: scp as Scope, exp };
  if (hosted) {
    claims.tnt = row.tnt as string;
    claims.ep = row.ep as number;
  }

  for (const key of ["preset", "layout", "aud", "inst", "conn"] as const) {
    if (!(key in row)) continue;
    if (!validString(row[key])) return null;
    (claims as unknown as Record<string, unknown>)[key] = row[key];
  }

  if ("ed" in row) {
    const ed = row.ed;
    if (ed !== 0 && ed !== 1) return null;
    claims.ed = ed;
  }

  // `orig` is the optional session-origin claim (#778). A malformed value — not
  // a finite number, negative, or in the future beyond a small clock-skew
  // allowance — is treated as ABSENT rather than failing the ticket: the claim
  // only tightens the refresh cap, so a dropped origin falls back to the legacy
  // inference (exp − TTL) at refresh time without widening any hole.
  if ("orig" in row) {
    const orig = row.orig;
    if (typeof orig === "number" && Number.isFinite(orig) && orig >= 0 && orig <= nowSeconds + ORIG_FUTURE_SKEW_S) {
      claims.orig = orig;
    }
  }

  return claims;
}

function validString(value: unknown): value is string {
  return typeof value === "string" && value.length <= STRING_CLAIM_MAX;
}
