/**
 * Cantrip hosting: the shapes the window sees.
 *
 * A grant is custody on this machine. The renderer never receives the refresh
 * token, the access token, or any other credential: only the connect state,
 * the install's display fields, and an optional subscription summary. The
 * plan's `counts` field is optional by contract; a later server wave may add
 * it, and the card hides it while it is absent.
 */

/** The scopes a grant carries, exactly as the control plane names them. */
export const CANTRIP_SCOPES = ["jobs:submit", "pool:sync", "subscription:read", "jobs:results"] as const;

export type CantripScope = (typeof CANTRIP_SCOPES)[number];

/** Plain words for the card. An unknown scope stays visible as its own name. */
export function cantripScopeLabel(scope: string): string {
  switch (scope) {
    case "jobs:submit":
      return "Run highlight jobs";
    case "pool:sync":
      return "Sync your pool";
    case "subscription:read":
      return "Read your plan";
    case "jobs:results":
      return "Read job results";
    default:
      return scope;
  }
}

/** The subscription summary as the card needs it. Counts are optional. */
export interface CantripSubscription {
  tier: string | null;
  status: string | null;
  counts: Record<string, number> | null;
}

export type CantripStatus =
  | { state: "unlinked"; notice: string | null }
  | {
      state: "awaiting-approval";
      userCode: string;
      expiresAt: number;
      verificationUrl: string;
      notice: string | null;
    }
  | {
      state: "linked";
      installName: string;
      scopes: string[];
      linkedAt: string;
      subscription: CantripSubscription | null;
      reachable: boolean;
      notice: string | null;
    };

/**
 * The verification page may open only when it is https and its origin equals
 * the configured API origin. A loopback API origin may use http so a local
 * development control plane works without TLS. Returns the refusal sentence,
 * or null when the page is safe to open.
 *
 * This is the one rule: the connect service refuses the page before opening it,
 * and the desktop's external-link allowlist accepts exactly the pages this
 * returns null for.
 */
export function verificationUrlProblem(verificationUrl: string, baseUrl: string): string | null {
  let page: URL;
  let base: URL;
  try {
    page = new URL(verificationUrl);
    base = new URL(baseUrl);
  } catch {
    return "Cantrip sent a verification page this app will not open.";
  }
  if (page.protocol !== "https:" && page.protocol !== "http:") {
    return "Cantrip sent a verification page this app will not open.";
  }
  if (page.protocol === "http:" && !isLoopback(base)) {
    return "Cantrip sent an insecure verification page. This app will not open it.";
  }
  if (page.origin !== base.origin) {
    return "Cantrip sent a verification page for another site. This app will not open it.";
  }
  return null;
}

function isLoopback(url: URL): boolean {
  if (url.protocol !== "http:") return false;
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1" || url.hostname === "[::1]";
}
