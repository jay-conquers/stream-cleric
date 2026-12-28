import type { ObsStreamHealth } from "./obs-connection";
import type { AuthState, ChatMessage, ConnectionStatus, ModAction, StreamInfo } from "./types";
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

const PLATFORM_IDS = ["twitch", "youtube", "kick", "rumble"] as const;

function sideReady(state: string): boolean {
  return state === "connected" || state === "live";
}

const CONNECTION_LABELS: Record<string, string> = {
  idle: "Not connected",
  connecting: "Connecting",
  connected: "Connected",
  offline: "Not live",
  live: "Live",
  reconnecting: "Reconnecting",
  error: "Problem",
};

/** Short status for a platform card. Never the raw connection word. */
export function platformConnectionLabel(state: string): string {
  return CONNECTION_LABELS[state] ?? "Not connected";
}

export function dashboardReadiness(input: {
  status: ConnectionStatus;
  auth: AuthState;
  enabledIds: readonly string[];
  /** Null while the first bot snapshot is still on its way. */
  bot: { connected: boolean; status: string } | null;
  enabledAlertCount: number;
  /** Dashboard mute. The count still reflects each alert's saved enabled flag. */
  alertsMuted?: boolean;
}): DashboardReadiness {
  const { status, auth, enabledIds, bot, enabledAlertCount, alertsMuted = false } = input;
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

  const alertCount =
    enabledAlertCount > 0
      ? `${enabledAlertCount} alert${enabledAlertCount === 1 ? "" : "s"} turned on.`
      : "No alerts are turned on.";
  items.push({
    id: "alerts",
    label: "Event alerts",
    ok: enabledAlertCount > 0 && !alertsMuted,
    detail: alertsMuted ? `${alertCount} Muted from the dashboard.` : alertCount,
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

/**
 * The dashboard's panel registry and the streamer's saved layout.
 *
 * The main column is a two-column grid of panels from this registry, in
 * the order the streamer left them, minus the ones they turned off. Each
 * panel is either square (half the row) or wide (the whole row); the
 * streamer can override a panel's size in Edit layout, and a panel they
 * have not sized falls back to its registry default. The chat column is
 * not a panel: it is always there and never moves or hides — only which
 * side it sits on is the streamer's choice. The setup guide is not a
 * panel either; until a platform is connected it is the page and the
 * panels stay off.
 *
 * The saved value is `settings.dashboardLayout` in settings.json: an
 * ordered list of panel ids, a hidden list, a per-panel size map, and the
 * chat side. Resolving merges the saved value with the registry, so a
 * panel added by an update appears in its default place (and size) for
 * existing users, and a saved id that no longer exists is dropped.
 */

export type DashboardPanelId = "tonight" | "stream-health" | "readiness" | "ask-activity" | "mod-log" | "stream-info" | "events" | "quick-poll";

/** How a panel lays out in the grid: half the row (square) or the whole row (wide). */
export type DashboardPanelSize = "square" | "wide";
/** Which side of the dashboard the chat column sits on. */
export type DashboardChatSide = "left" | "right";

export interface DashboardPanelDef {
  id: DashboardPanelId;
  label: string;
  /** The panel's default grid size, used until the streamer chooses otherwise. */
  defaultSize: DashboardPanelSize;
}

/** Registry order is the default layout: the order the dashboard shipped with. */
export const DASHBOARD_PANELS: readonly DashboardPanelDef[] = [
  { id: "tonight", label: "Tonight", defaultSize: "wide" },
  { id: "stream-health", label: "Stream health", defaultSize: "square" },
  { id: "readiness", label: "Readiness", defaultSize: "wide" },
  { id: "ask-activity", label: "Ask activity", defaultSize: "square" },
  { id: "mod-log", label: "Mod attention", defaultSize: "square" },
  { id: "stream-info", label: "Stream info", defaultSize: "square" },
  { id: "events", label: "Quick actions & events", defaultSize: "square" },
  { id: "quick-poll", label: "Quick poll", defaultSize: "square" },
];

const PANEL_IDS = DASHBOARD_PANELS.map((panel) => panel.id);

export interface DashboardLayoutSettings {
  /** Panel ids in the streamer's order. May omit panels added since the save. */
  order: string[];
  /** Panel ids the streamer turned off. */
  hidden: string[];
  /**
   * Panels the streamer sized explicitly, keyed by id. A panel with no
   * entry here uses its registry default. Entries for ids the registry
   * no longer knows are dropped on parse.
   */
  sizes: Record<string, DashboardPanelSize>;
  /** Which side the chat column sits on. */
  chatSide: DashboardChatSide;
}

export function defaultDashboardLayout(): DashboardLayoutSettings {
  return { order: [...PANEL_IDS], hidden: [], sizes: {}, chatSide: "right" };
}

function knownIds(ids: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string" || !PANEL_IDS.includes(id as DashboardPanelId) || seen.has(id)) continue;
    seen.add(id);
    kept.push(id);
  }
  return kept;
}

/**
 * Accept the saved `sizes` object, keeping only entries for known panel
 * ids whose value is a real size. A non-object `sizes` (or an array)
 * yields no sizes; inside the object each bad entry is dropped alone.
 */
function knownSizes(sizes: unknown): Record<string, DashboardPanelSize> {
  if (!sizes || typeof sizes !== "object" || Array.isArray(sizes)) return {};
  const kept: Record<string, DashboardPanelSize> = {};
  for (const [id, size] of Object.entries(sizes as Record<string, unknown>)) {
    if (!PANEL_IDS.includes(id as DashboardPanelId)) continue;
    if (size !== "square" && size !== "wide") continue;
    kept[id] = size;
  }
  return kept;
}

/** The saved chat side, defaulting right. Anything but "left" reads as "right". */
function knownChatSide(value: unknown): DashboardChatSide {
  return value === "left" ? "left" : "right";
}

/**
 * Accept the saved `{ order, hidden, sizes, chatSide }` shape.
 * Sanitisation is per field and per value, deliberately: a field that is
 * missing or not the right shape falls back on its own (a non-array
 * `order` to the registry order, a non-array `hidden` to nothing hidden,
 * a non-object `sizes` to the registry defaults, a non-"left" `chatSide`
 * to right) without discarding the other fields' valid values, and
 * inside an array each id the registry no longer knows — and each
 * duplicate — is dropped individually. Only a value that is not a layout
 * object at all falls back to the whole default: every panel in registry
 * order, none hidden, registry sizes, chat right.
 */
export function parseDashboardLayout(saved: unknown): DashboardLayoutSettings {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return defaultDashboardLayout();
  const row = saved as Record<string, unknown>;
  return {
    order: Array.isArray(row.order) ? knownIds(row.order) : [...PANEL_IDS],
    hidden: Array.isArray(row.hidden) ? knownIds(row.hidden) : [],
    sizes: knownSizes(row.sizes),
    chatSide: knownChatSide(row.chatSide),
  };
}

/** Omit the field to keep the current layout. A provided value replaces it. */
export function dashboardLayoutFromPatch(
  current: DashboardLayoutSettings | undefined,
  patch: unknown,
): DashboardLayoutSettings {
  if (patch === undefined) return parseDashboardLayout(current ?? defaultDashboardLayout());
  return parseDashboardLayout(patch);
}

/**
 * The full panel order for a saved layout: the streamer's saved order,
 * with any registry panel missing from it slotted in after its nearest
 * preceding neighbour in the default order (or at the top when it has
 * none), so panels added by an update land where they belong.
 */
export function resolveDashboardOrder(layout: DashboardLayoutSettings | undefined): DashboardPanelId[] {
  const saved = parseDashboardLayout(layout ?? defaultDashboardLayout());
  const resolved: DashboardPanelId[] = [];
  for (const id of saved.order) {
    if (!resolved.includes(id as DashboardPanelId)) resolved.push(id as DashboardPanelId);
  }
  DASHBOARD_PANELS.forEach((panel, defaultIndex) => {
    if (resolved.includes(panel.id)) return;
    // Slot in after the last already-placed panel that precedes this one
    // in the default order — the saved order may have scrambled where
    // those neighbours sit, so the nearest one on paper is not always
    // the last one on screen. With no placed predecessor, go before the
    // first placed successor instead.
    let insertAt = -1;
    for (let before = defaultIndex - 1; before >= 0; before--) {
      const anchor = resolved.indexOf(DASHBOARD_PANELS[before].id);
      if (anchor >= 0) insertAt = Math.max(insertAt, anchor + 1);
    }
    if (insertAt < 0) {
      insertAt = resolved.length;
      for (let after = defaultIndex + 1; after < DASHBOARD_PANELS.length; after++) {
        const anchor = resolved.indexOf(DASHBOARD_PANELS[after].id);
        if (anchor >= 0) insertAt = Math.min(insertAt, anchor);
      }
    }
    resolved.splice(insertAt, 0, panel.id);
  });
  return resolved;
}

/** Panels to render, in order: the resolved order minus the hidden ones. */
export function visibleDashboardPanels(layout: DashboardLayoutSettings | undefined): DashboardPanelId[] {
  const parsed = parseDashboardLayout(layout ?? defaultDashboardLayout());
  const hidden = new Set(parsed.hidden);
  return resolveDashboardOrder(parsed).filter((id) => !hidden.has(id));
}

/** True when the streamer left this panel on. Unknown ids are off. */
export function dashboardPanelShown(layout: DashboardLayoutSettings | undefined, id: string): boolean {
  if (!PANEL_IDS.includes(id as DashboardPanelId)) return false;
  return !parseDashboardLayout(layout ?? defaultDashboardLayout()).hidden.includes(id);
}

/** Turn a panel on or off. The saved order is left as the streamer set it. */
export function setDashboardPanelShown(
  layout: DashboardLayoutSettings | undefined,
  id: string,
  shown: boolean,
): DashboardLayoutSettings {
  const parsed = parseDashboardLayout(layout ?? defaultDashboardLayout());
  if (!PANEL_IDS.includes(id as DashboardPanelId)) return parsed;
  const hidden = new Set(parsed.hidden);
  if (shown) hidden.delete(id);
  else hidden.add(id);
  return {
    order: parsed.order,
    hidden: PANEL_IDS.filter((panelId) => hidden.has(panelId)),
    sizes: parsed.sizes,
    chatSide: parsed.chatSide,
  };
}

/**
 * Move a panel one step up (-1) or down (1) in the order on screen.
 * Works on the resolved order, so the saved order becomes complete.
 * At either end, and for unknown ids, the layout is returned unchanged.
 */
export function moveDashboardPanel(
  layout: DashboardLayoutSettings | undefined,
  id: string,
  direction: -1 | 1,
): DashboardLayoutSettings {
  const parsed = parseDashboardLayout(layout ?? defaultDashboardLayout());
  const order = resolveDashboardOrder(parsed);
  const index = order.indexOf(id as DashboardPanelId);
  const swapWith = index + direction;
  if (index < 0 || swapWith < 0 || swapWith >= order.length) {
    return { order, hidden: parsed.hidden, sizes: parsed.sizes, chatSide: parsed.chatSide };
  }
  const next = [...order];
  [next[index], next[swapWith]] = [next[swapWith], next[index]];
  return { order: next, hidden: parsed.hidden, sizes: parsed.sizes, chatSide: parsed.chatSide };
}

/** The panel's grid size: the streamer's explicit choice, else the registry default. Unknown ids are square. */
export function dashboardPanelSize(layout: DashboardLayoutSettings | undefined, id: string): DashboardPanelSize {
  const parsed = parseDashboardLayout(layout ?? defaultDashboardLayout());
  const explicit = parsed.sizes[id];
  if (explicit === "square" || explicit === "wide") return explicit;
  return DASHBOARD_PANELS.find((panel) => panel.id === id)?.defaultSize ?? "square";
}

/** Set a panel's explicit grid size. Unknown ids leave the layout unchanged. */
export function setDashboardPanelSize(
  layout: DashboardLayoutSettings | undefined,
  id: string,
  size: DashboardPanelSize,
): DashboardLayoutSettings {
  const parsed = parseDashboardLayout(layout ?? defaultDashboardLayout());
  if (!PANEL_IDS.includes(id as DashboardPanelId)) return parsed;
  return {
    order: parsed.order,
    hidden: parsed.hidden,
    sizes: { ...parsed.sizes, [id]: size },
    chatSide: parsed.chatSide,
  };
}

/** The side the chat column sits on. */
export function dashboardChatSide(layout: DashboardLayoutSettings | undefined): DashboardChatSide {
  return parseDashboardLayout(layout ?? defaultDashboardLayout()).chatSide;
}

/** Set the chat column's side. */
export function setDashboardChatSide(
  layout: DashboardLayoutSettings | undefined,
  chatSide: DashboardChatSide,
): DashboardLayoutSettings {
  const parsed = parseDashboardLayout(layout ?? defaultDashboardLayout());
  return { ...parsed, chatSide };
}

/**
 * Swap two panels' positions in the resolved order, for drag-and-drop:
 * dropping panel A onto panel B exchanges their two slots and every
 * other panel keeps its place. Hidden panels and sizes travel with their
 * ids; the layout's hidden list, sizes map and chat side are untouched.
 * Unknown ids and `a === b` leave the order as it is.
 */
export function swapDashboardPanels(
  layout: DashboardLayoutSettings | undefined,
  a: string,
  b: string,
): DashboardLayoutSettings {
  const parsed = parseDashboardLayout(layout ?? defaultDashboardLayout());
  const order = resolveDashboardOrder(parsed);
  const result = { order, hidden: parsed.hidden, sizes: parsed.sizes, chatSide: parsed.chatSide };
  if (a === b) return result;
  const first = order.indexOf(a as DashboardPanelId);
  const second = order.indexOf(b as DashboardPanelId);
  if (first < 0 || second < 0) return result;
  [order[first], order[second]] = [order[second], order[first]];
  return result;
}

/**
 * Move a panel to a position in the resolved order (insert semantics):
 * the panel is lifted out of its current slot and inserted at
 * `targetIndex` (clamped into range), pushing the occupant down. An
 * unknown id leaves the layout unchanged. The dashboard's drag-and-drop
 * does not use this — dropping a panel onto another swaps the two
 * (`swapDashboardPanels`); this stays for callers that need an explicit
 * insert. The ↑/↓ buttons use `moveDashboardPanel` (adjacent steps).
 */
export function moveDashboardPanelTo(
  layout: DashboardLayoutSettings | undefined,
  id: string,
  targetIndex: number,
): DashboardLayoutSettings {
  const parsed = parseDashboardLayout(layout ?? defaultDashboardLayout());
  const order = resolveDashboardOrder(parsed);
  if (!order.includes(id as DashboardPanelId)) {
    return { order, hidden: parsed.hidden, sizes: parsed.sizes, chatSide: parsed.chatSide };
  }
  const without = order.filter((panelId) => panelId !== id);
  const clamped = Math.max(0, Math.min(Math.trunc(targetIndex), without.length));
  without.splice(clamped, 0, id as DashboardPanelId);
  return { order: without, hidden: parsed.hidden, sizes: parsed.sizes, chatSide: parsed.chatSide };
}

export interface ModAttention {
  /** Newest first, at most `limit` rows. */
  recent: ModAction[];
  /** Actions in the log for the platforms shown. The log itself is bounded in main. */
  total: number;
}

/**
 * The mod attention panel's read of the private mod log: the newest few
 * actions plus the log's size. The log arrives oldest-first. This is a
 * glance at what moderation already did — no counts over time, no
 * ranking of names, nothing that turns it into analytics.
 */
export function modAttention(actions: readonly ModAction[], limit = 5): ModAttention {
  const take = Math.max(1, Math.floor(limit));
  return { recent: actions.slice(Math.max(0, actions.length - take)).reverse(), total: actions.length };
}

export interface StreamHealthView {
  streaming: boolean;
  reconnecting: boolean;
  /** OBS output duration, ms. Null while idle or unreported. */
  durationMs: number | null;
  /** Display bitrate, rounded to the nearest 10 kbps. Null until the read settles. */
  bitrateKbps: number | null;
  /** Plain-language bitrate read: "Good", "Low", or "Very low". Empty while there is no read. */
  bitrateRead: string;
  /** Frames the encoder dropped, as OBS counts them. Null when unreported. */
  skippedFrames: number | null;
  totalFrames: number | null;
  /** Skipped share of total frames, 0–100. Null when either count is missing. */
  skippedPct: number | null;
}

/**
 * The stream health panel's read of one OBS health state. Bitrate
 * thresholds are a glance aid, not a grade: 2000 kbps and up reads
 * "Good" for typical 1080p/720p outputs, under 800 is "Very low".
 * Skipped frames are OBS's own encoder count, labelled as such.
 */
export function streamHealthView(health: ObsStreamHealth): StreamHealthView {
  const bitrateKbps = health.bitrateKbps === null ? null : Math.round(health.bitrateKbps / 10) * 10;
  const bitrateRead = bitrateKbps === null ? "" : bitrateKbps >= 2000 ? "Good" : bitrateKbps >= 800 ? "Low" : "Very low";
  const skippedPct =
    health.skippedFrames !== null && health.totalFrames !== null && health.totalFrames > 0
      ? (health.skippedFrames / health.totalFrames) * 100
      : null;
  return {
    streaming: health.streaming,
    reconnecting: health.reconnecting,
    durationMs: health.durationMs,
    bitrateKbps,
    bitrateRead,
    skippedFrames: health.skippedFrames,
    totalFrames: health.totalFrames,
    skippedPct,
  };
}

/** "5,800 kbps", or an em dash while there is no read yet. */
export function formatBitrate(kbps: number | null): string {
  return kbps === null ? "—" : `${kbps.toLocaleString("en-US")} kbps`;
}

export interface SetupStep {
  id: string;
  label: string;
  detail: string;
  done: boolean;
  /**
   * The desk page where this step gets done. `dashboard` is this dashboard's
   * Stream info panel, which holds the sign-in buttons and the title; the
   * guide is on the dashboard already, so Open brings that panel into view.
   */
  view: DeskView;
}

export interface DashboardSetup {
  steps: SetupStep[];
  /**
   * True until a platform is connected (signed in, or a side that is
   * connected or live). The guide is the whole dashboard until then.
   * A connected bot or an alert that is already on does not bring the
   * instrument panel back. This is a first-run state, not a permanent nag.
   */
  show: boolean;
}

/**
 * The stream titles the setup guide may count, one per platform the
 * streamer has enabled. A title still sitting on a platform they have
 * not enabled must not complete the guide's title step: the guide is
 * about the channels they actually stream to.
 */
export function dashboardSetupTitles(
  enabledIds: readonly string[],
  titles: { twitch?: string | null; youtube?: string | null; kick?: string | null },
): string[] {
  const byPlatform: [string, string | null | undefined][] = [
    ["twitch", titles.twitch],
    ["youtube", titles.youtube],
    ["kick", titles.kick],
  ];
  return byPlatform.filter(([id]) => enabledIds.includes(id)).map(([, title]) => title ?? "");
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
      view: "dashboard",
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
      view: "dashboard",
    },
  ];
  return { steps, show: !anyConnected };
}
