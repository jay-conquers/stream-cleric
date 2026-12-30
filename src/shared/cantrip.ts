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
