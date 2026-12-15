import type { AuthState, ChatMessage, ConnectionStatus, StreamInfo } from "./types";
import type { DeskView } from "./desk-tabs";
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

export interface TonightPlatformViewers {
  id: string;
  label: string;
  /** Null when the platform does not report a count right now. */
  viewers: number | null;
  live: boolean;
}

export interface TonightStats {
  anyLive: boolean;
  /** Epoch ms the current stream started, when a platform reports it. Only Twitch does today. */
  liveSince: number | null;
  platforms: TonightPlatformViewers[];
  /** Sum of the counts the platforms report; null when none of them report one. */
  totalViewers: number | null;
}

/**
 * The tonight strip's numbers: how long the stream has been up, who is
 * watching where. Session facts only — nothing here is a trend, a score,
 * or a comparison against another stream.
 */
export function tonightStats(input: {
  status: ConnectionStatus;
  stream: StreamInfo | null;
  enabledIds: readonly string[];
}): TonightStats {
  const { status, stream, enabledIds } = input;
  const platforms: TonightPlatformViewers[] = [];
  for (const id of PLATFORM_IDS) {
    if (!enabledIds.includes(id)) continue;
    const side = status[id];
    platforms.push({
      id,
      label: platformLabel(id),
      viewers: typeof side.viewers === "number" ? side.viewers : null,
      live: side.state === "live",
    });
  }
  const known = platforms.filter((row) => row.viewers !== null);
  const started = stream?.live && stream.startedAt ? Date.parse(stream.startedAt) : Number.NaN;
  return {
    anyLive: platforms.some((row) => row.live) || stream?.live === true,
    liveSince: Number.isFinite(started) ? started : null,
    platforms,
    totalViewers: known.length > 0 ? known.reduce((sum, row) => sum + (row.viewers ?? 0), 0) : null,
  };
}

/** "12:34" under an hour, "1:23:45" past it. Negative or broken input reads as zero. */
export function formatDuration(ms: number): string {
  const totalSec = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export interface RecentEvent {
  id: string;
  platform: string;
  /** The notice kind: follow, sub, raid, cheer, redemption, and friends. */
  kind: string;
  text: string;
  timestamp: number;
}

/**
 * The recent-events feed, read out of the chat lines the desk already
 * holds: follows, subs, raids, cheers, redemptions and the rest already
 * arrive as notice lines in the unified feed, so the dashboard needs no
 * second event store. Newest first, bounded to `limit`.
 */
export function recentEvents(messages: readonly ChatMessage[], limit = 8): RecentEvent[] {
  const events: RecentEvent[] = [];
  for (let index = messages.length - 1; index >= 0 && events.length < limit; index--) {
    const message = messages[index];
    if (!message.noticeKind || message.deleted) continue;
    events.push({
      id: message.id,
      platform: message.platform,
      kind: message.noticeKind,
      text: message.notice ?? message.plainText,
      timestamp: message.timestamp,
    });
  }
  return events;
}

/** "just now", "5m ago", "2h ago", "3d ago" — coarse on purpose for a glanceable feed. */
export function formatRelativeTime(timestamp: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export interface SetupStep {
  id: string;
  label: string;
  detail: string;
  done: boolean;
  /** The desk page where this step gets done. */
  view: DeskView;
}

export interface DashboardSetup {
  steps: SetupStep[];
  /**
   * True only while the desk looks untouched — nothing connected, the bot
   * not in, no alerts on. Once any of those exists the streamer has
   * started setting up, and the readiness checklist takes over as the
   * guide. This is a first-run state, not a permanent nag.
   */
  show: boolean;
}

export function dashboardSetup(input: {
  status: ConnectionStatus;
  auth: AuthState;
  enabledIds: readonly string[];
  bot: { connected: boolean } | null;
  enabledAlertCount: number;
  /** Current stream titles across the platforms, blanks included. */
  titles: readonly string[];
}): DashboardSetup {
  const { status, auth, enabledIds, bot, enabledAlertCount, titles } = input;
  const anyConnected =
    auth.loggedIn || PLATFORM_IDS.some((id) => enabledIds.includes(id) && sideReady(status[id].state));
  const botConnected = bot?.connected === true;
  const steps: SetupStep[] = [
    {
      id: "connect",
      label: "Sign in and connect a platform",
      detail: "Chat, events and viewers all come from the platforms you connect.",
      done: anyConnected,
      view: "stream",
    },
    {
      id: "bot",
      label: "Connect the bot",
      detail: "The bot posts in chat, runs commands, and counts poll votes.",
      done: botConnected,
      view: "bot",
    },
    {
      id: "alerts",
      label: "Turn on an alert",
      detail: "Follows, subs and raids deserve a moment on screen.",
      done: enabledAlertCount > 0,
      view: "events",
    },
    {
      id: "title",
      label: "Set your stream title",
      detail: "Say what tonight is, on every channel you stream to.",
      done: titles.some((title) => title.trim().length > 0),
      view: "stream",
    },
  ];
  return { steps, show: !anyConnected && !botConnected && enabledAlertCount === 0 };
}
