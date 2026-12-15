import type { AuthState, ConnectionStatus } from "./types";
import { platformLabel } from "./platform/selection";

/**
 * The dashboard's go-live readiness model. Pure on purpose: the view feeds
 * it the desk's live state and renders the result, so the checklist rules
 * (what counts as ready, which platforms appear) stay testable without a
 * window. This is a pre-flight list, not analytics — nothing here scores
 * or ranks the stream.
 */

export interface ReadinessItem {
  id: string;
  label: string;
  ok: boolean;
  /** Short status sentence for the row, e.g. the connection detail. */
  detail: string;
}

export interface DashboardReadiness {
  items: ReadinessItem[];
  passed: number;
  total: number;
  allOk: boolean;
  /** Any enabled platform is broadcasting right now. */
  anyLive: boolean;
}

const PLATFORM_IDS = ["twitch", "youtube", "kick"] as const;

function sideReady(state: string): boolean {
  return state === "connected" || state === "live";
}

export function dashboardReadiness(input: {
  status: ConnectionStatus;
  auth: AuthState;
  enabledIds: readonly string[];
  /** Null while the first bot snapshot is still on its way. */
  bot: { connected: boolean; status: string } | null;
  enabledAlertCount: number;
}): DashboardReadiness {
  const { status, auth, enabledIds, bot, enabledAlertCount } = input;
  const items: ReadinessItem[] = [];
  let anyLive = false;

  for (const id of PLATFORM_IDS) {
    if (!enabledIds.includes(id)) continue;
    const side = status[id];
    if (side.state === "live") anyLive = true;
    if (id === "twitch" && !auth.loggedIn) {
      items.push({ id, label: platformLabel(id), ok: false, detail: "Not signed in on Twitch yet." });
      continue;
    }
    items.push({
      id,
      label: platformLabel(id),
      ok: sideReady(side.state),
      detail: side.detail || (side.state === "live" ? "Live now." : "Not connected."),
    });
  }

  items.push({
    id: "bot",
    label: "Bot",
    ok: bot?.connected === true,
    detail: bot ? bot.status : "Checking the bot…",
  });

  items.push({
    id: "overlay",
    label: "Overlay server",
    ok: status.overlay.listening,
    detail: status.overlay.listening ? status.overlay.urls.combined : "The overlay server is not running.",
  });

  items.push({
    id: "alerts",
    label: "Event alerts",
    ok: enabledAlertCount > 0,
    detail:
      enabledAlertCount > 0
        ? `${enabledAlertCount} alert${enabledAlertCount === 1 ? "" : "s"} turned on.`
        : "No alerts are turned on.",
  });

  const passed = items.filter((item) => item.ok).length;
  return { items, passed, total: items.length, allOk: passed === items.length, anyLive };
}

/** One-line summary for the collapsed bar shown while a stream is live. */
export function readinessSummary(readiness: DashboardReadiness): string {
  if (readiness.anyLive) {
    return readiness.allOk
      ? "You're live — everything on the checklist is passing."
      : `You're live — ${readiness.passed} of ${readiness.total} checks passing.`;
  }
  return readiness.allOk ? "Everything is ready to go live." : `${readiness.passed} of ${readiness.total} checks passing.`;
}
