/**
 * Which panels appear in the desk's top bar.
 *
 * The saved value is `settings.tabs` in settings.json. A missing key, an empty
 * list, or a file from 0.10.0 or earlier shows every tab. Chat is the main
 * panel and is always shown. The dashboard is the landing panel; hiding its
 * tab makes the desk open on Chat instead. Settings stays in the bar so a
 * hidden tab can be turned back on; it is not part of this list.
 *
 * Hiding a tab removes its button. If that panel is open, the desk returns
 * to Chat. The bot, platform connections, overlays, and a headless bot keep
 * running. None of them read this setting.
 *
 * Channel points, Alerts, and Actions used to be separate panels. They are
 * one Events panel now. A saved hidden list that names all three of those
 * old ids hides Events. A list that names only some of them still shows Events.
 * Channel points inside Events stays off while Twitch is off. That does not
 * change the saved hidden list.
 *
 * Stream info used to be a tab of its own. It is the dashboard's Stream info
 * panel now, so that tab is gone. A saved hidden list that still names it
 * loads with no effect, and an old link to that page opens the dashboard.
 *
 * Polls used to be a tab of its own too. It is the dashboard's Quick poll
 * panel now, so that tab is gone the same way: a saved hidden list that still
 * names it loads with no effect, and an old link to that page opens the
 * dashboard.
 *
 * Sound timers used to be a tab of its own as well. It is one group of the
 * Alerts & sounds page (the Events tab) now, so that tab is gone the same
 * way: a saved hidden list that still names it loads with no effect, and an
 * old link to that page opens Alerts & sounds on its Sound timers group.
 */

import { isPlatformEnabled, platformLabel, type PlatformSelection } from "./platform/selection";

export type DeskView = "dashboard" | "desk" | "settings" | "events" | "chat" | "tts" | "ask" | "bot";

/** Three groups of the Alerts & sounds page, the ones a link from the Bot panel can open. */
export type EventsPane = "alerts" | "channel-points" | "actions";

/**
 * The filter chips of the Alerts & sounds page (the `events` view). `all`
 * shows every group; each other chip shows one group. Sound timers is a group
 * here; it used to be a page of its own.
 */
export type EventsFilter = "all" | EventsPane | "sound-timers";

/**
 * The pages the Bot panel used to switch between. Bot is one page now: the
 * command sections, then the automation sections, with a pointer to Chat →
 * Safety at the end. Nothing shows a pane any more. The names stay only so an
 * old link that still names one lands on the part of the page that pane held;
 * `botAnchorFrom` says which part, and App's `openBot` is where a link hands
 * one in.
 */
export type BotPane = "commands" | "automation" | "moderation";

/**
 * Where on the Bot page a link that names one of the old panes lands, as the
 * `data-bot-anchor` the page scrolls to. Null names no section: a link that
 * opens Bot lands at the top of the page, and Bot stays where it is when it
 * is already open.
 *
 * Commands is the top of the page, or the section `anchor` names. Automation
 * is the section `anchor` names, or the start of its sections. Moderation is
 * the page's pointer to Chat → Safety; the filters an old link may still
 * name are on the Safety rail now, not on Bot. A name that was never a pane
 * lands at the top.
 */
export function botAnchorFrom(pane: string, anchor?: string | null): string | null {
  if (pane === "automation") return anchor || "automation";
  if (pane === "moderation") return "moderation";
  if (pane === "commands") return anchor || null;
  return null;
}

export const EVENTS_FILTERS: readonly { id: EventsFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "alerts", label: "Alerts" },
  { id: "channel-points", label: "Channel points" },
  { id: "actions", label: "Custom actions" },
  { id: "sound-timers", label: "Sound timers" },
];

/**
 * Older links and saved view names. `alerts` and `channel-points` are the
 * ids a hand-written panel list may use. `redeems` and `event-alerts` are
 * the ids this app saved before Events. `sound-timers` and
 * `background-sounds` are the old Sound timers page.
 */
const LEGACY_EVENT_FILTERS: Record<string, EventsFilter> = {
  alerts: "alerts",
  "event-alerts": "alerts",
  "channel-points": "channel-points",
  channelpoints: "channel-points",
  redeems: "channel-points",
  actions: "actions",
  "sound-timers": "sound-timers",
  "background-sounds": "sound-timers",
};

/** A deep link to one group of the Alerts & sounds page. Null when `view` is not one of those old names. */
export function eventsPaneFromView(view: string): EventsFilter | null {
  return LEGACY_EVENT_FILTERS[view] ?? null;
}

/** Old panel ids, grouped. Events is hidden only when every group was hidden. */
const EVENT_PREDECESSORS: readonly (readonly string[])[] = [
  ["alerts", "event-alerts"],
  ["channel-points", "channelpoints", "redeems"],
  ["actions"],
];

export interface DeskTab {
  id: string;
  label: string;
  /** Renderer view. Chat uses the desk. The chat overlay uses "chat". */
  view: DeskView;
  /** Locked tabs are always shown and are never stored in `hidden`. */
  locked: boolean;
  /**
   * When set, the platform picker also hides this tab while that platform is off.
   * The saved `hidden` list is left as the user set it.
   */
  platform?: string;
}

export const DESK_TABS: readonly DeskTab[] = [
  { id: "chat", label: "Chat", view: "desk", locked: true },
  { id: "dashboard", label: "Dashboard", view: "dashboard", locked: false },
  { id: "events", label: "Alerts & sounds", view: "events", locked: false },
  { id: "overlay", label: "Overlay", view: "chat", locked: false },
  { id: "tts", label: "Speech", view: "tts", locked: false },
  { id: "ask", label: "Ask", view: "ask", locked: false },
  { id: "bot", label: "Bot", view: "bot", locked: false },
];

/**
 * Top-bar groups, in bar order. A hideable tab missing from every group never gets a button.
 * On stream opens the last page used there. With none saved, it opens Overlay.
 * That group used to open its first page, which was Channel points.
 * Group ids and tab ids stay as they are so a saved hidden list still matches.
 */
export const GROUPS: { id: string; label: string; ids: string[] }[] = [
  { id: "dashboard", label: "Dashboard", ids: ["dashboard"] },
  { id: "chat", label: "Chat", ids: ["chat"] },
  { id: "on-stream", label: "On stream", ids: ["events", "overlay", "tts", "ask"] },
  { id: "bot", label: "Bot", ids: ["bot"] },
];

/** Last On stream page. Missing opens Overlay. Stored as `nav` in settings.json. */
export interface DeskNav {
  onStream?: DeskView;
}

const ON_STREAM_VIEWS = new Set<DeskView>(["events", "chat", "tts", "ask"]);

/** Older page names for the On stream row. The event pages and the old Sound timers page are Events now. */
const LEGACY_ON_STREAM: Record<string, DeskView> = {
  events: "events",
  alerts: "events",
  "event-alerts": "events",
  "channel-points": "events",
  channelpoints: "events",
  redeems: "events",
  actions: "events",
  "sound-timers": "events",
  "background-sounds": "events",
  overlay: "chat",
  chat: "chat",
  tts: "tts",
  speech: "tts",
  ask: "ask",
};

export function parseNav(saved: unknown): DeskNav | undefined {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return undefined;
  const raw = (saved as Record<string, unknown>).onStream;
  if (typeof raw !== "string") return undefined;
  const view = LEGACY_ON_STREAM[raw];
  if (!view || !ON_STREAM_VIEWS.has(view)) return undefined;
  return { onStream: view };
}

/** Keep the saved page when a settings patch does not mention it. A broken value is dropped. */
export function navFromPatch(current: DeskNav | undefined, patch: unknown): DeskNav | undefined {
  if (patch === undefined) return parseNav(current);
  return parseNav(patch);
}

/** Remember an On stream page. Chat, Bot, the dashboard, and Settings are left as they were. */
export function rememberOnStream(current: DeskNav | undefined, view: DeskView): DeskNav | undefined {
  if (!ON_STREAM_VIEWS.has(view)) return current;
  if (current?.onStream === view) return current;
  return { onStream: view };
}

function tabView(id: string): DeskView | undefined {
  return DESK_TABS.find((tab) => tab.id === id)?.view;
}

/**
 * Page a top-bar group opens. On stream uses the last page when that page is still in the bar.
 * Otherwise it opens Overlay. A hidden Overlay falls through to the first page still showing.
 */
export function viewForGroup(groupId: string, visibleIds: readonly string[], nav: DeskNav | undefined): DeskView | null {
  const group = GROUPS.find((item) => item.id === groupId);
  if (!group) return null;
  const visible = group.ids.filter((id) => visibleIds.includes(id));
  const first = visible[0];
  if (!first) return null;
  if (group.id === "on-stream") {
    const remembered = visible.find((id) => tabView(id) === nav?.onStream);
    if (remembered) return tabView(remembered) ?? null;
    if (visible.includes("overlay")) return "chat";
  }
  return tabView(first) ?? null;
}

/** Tab ids the user hid, in bar order. Chat is never included. Empty shows every tab. */
export interface TabSettings {
  hidden: string[];
}

export const TABS_SUMMARY =
  "Choose what shows in the bar. Chat and Settings stay. Hiding a panel does not turn the feature off.";

export const CHAT_ALWAYS_NOTE = "Chat always shows.";

export function defaultTabs(): TabSettings {
  return { hidden: [] };
}

/** One sentence per tab that a platform can also hide. Empty when none can. */
export function tabsPlatformSummary(catalog: readonly DeskTab[] = DESK_TABS): string {
  return catalog
    .filter((tab) => tab.platform)
    .map((tab) => {
      const name = platformLabel(tab.platform ?? "");
      return `${tab.label} stays hidden while ${name} is off, unless you also hide it here.`;
    })
    .join(" ");
}

const HIDEABLE_IDS = DESK_TABS.filter((tab) => !tab.locked).map((tab) => tab.id);

function migrateHiddenIds(ids: readonly string[]): string[] {
  const present = new Set(ids);
  const groups = EVENT_PREDECESSORS.map((group) => group.some((id) => present.has(id)));
  const stripped = ids.filter((id) => !EVENT_PREDECESSORS.some((group) => group.includes(id)));
  if (groups.every(Boolean)) stripped.push("events");
  return stripped;
}

function normalizeHidden(ids: readonly string[]): TabSettings {
  const migrated = migrateHiddenIds(ids);
  const wanted = new Set(migrated.filter((id) => HIDEABLE_IDS.includes(id)));
  return { hidden: HIDEABLE_IDS.filter((id) => wanted.has(id)) };
}

/**
 * Accept `{ hidden: string[] }` or a hand-written `{ bot: false, tts: false }`.
 * Chat, unknown ids, and a missing or broken value show every tab.
 * When `hidden` is an array it is the whole list, including an empty one.
 */
export function parseTabs(saved: unknown): TabSettings {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return defaultTabs();
  const row = saved as Record<string, unknown>;
  if (Array.isArray(row.hidden)) {
    return normalizeHidden(row.hidden.filter((id): id is string => typeof id === "string"));
  }
  const hidden = DESK_TABS.filter((tab) => !tab.locked && row[tab.id] === false).map((tab) => tab.id);
  const legacy = EVENT_PREDECESSORS.flat().filter((id) => row[id] === false);
  return normalizeHidden([...hidden, ...legacy]);
}

/** Omit the field to keep the current list. A provided value replaces it. */
export function tabsFromPatch(current: TabSettings | undefined, patch: unknown): TabSettings {
  if (patch === undefined) return parseTabs(current ?? defaultTabs());
  return parseTabs(patch);
}

/** Check a tab on or off. Chat and unknown ids stay as they are. */
export function setTabShown(current: TabSettings | undefined, id: string, shown: boolean): TabSettings {
  const tabs = parseTabs(current ?? defaultTabs());
  const tab = DESK_TABS.find((entry) => entry.id === id);
  if (!tab || tab.locked) return tabs;
  const hidden = new Set(tabs.hidden);
  if (shown) hidden.delete(id);
  else hidden.add(id);
  return normalizeHidden([...hidden]);
}

/** The user's checkbox. Chat is always checked. This ignores the platform picker. */
export function tabChosen(tabs: TabSettings | undefined, id: string): boolean {
  const tab = DESK_TABS.find((entry) => entry.id === id);
  if (!tab) return false;
  if (tab.locked) return true;
  return !parseTabs(tabs ?? defaultTabs()).hidden.includes(id);
}

/** True when the button belongs in the bar: the user left it on, and its platform is on. */
export function tabInBar(
  tabs: TabSettings | undefined,
  platforms: PlatformSelection | undefined,
  id: string,
): boolean {
  if (!tabChosen(tabs, id)) return false;
  const tab = DESK_TABS.find((entry) => entry.id === id);
  if (!tab) return false;
  if (tab.platform && !isPlatformEnabled(platforms, tab.platform)) return false;
  return true;
}

/**
 * Short note for a tab the platform picker is currently hiding.
 * Empty when the platform is on, or when this tab has no platform gate.
 */
export function platformGateNote(tab: DeskTab, tabs: TabSettings | undefined, platforms: PlatformSelection | undefined): string {
  if (!tab.platform || isPlatformEnabled(platforms, tab.platform)) return "";
  const name = platformLabel(tab.platform);
  if (parseTabs(tabs ?? defaultTabs()).hidden.includes(tab.id)) return `Stays hidden after ${name} is turned back on.`;
  return `Hidden while ${name} is off.`;
}

/**
 * Settings stays open. A hidden or platform-gated panel falls back to Chat.
 * `stream` is the old Stream info page and `polls` the old Polls page; both
 * are panels on the dashboard now, so those names open the dashboard the way
 * the old Events names open Events. `sound-timers` is the old Sound timers
 * page, a group of Events now, so it opens Events the same way.
 */
export function resolveDeskView(
  view: string,
  tabs: TabSettings | undefined,
  platforms: PlatformSelection | undefined,
): DeskView {
  if (view === "settings") return "settings";
  const page = view === "stream" || view === "polls" ? "dashboard" : view;
  const pane = eventsPaneFromView(page);
  const tab = DESK_TABS.find((entry) => entry.view === (pane ? "events" : page));
  if (tab && tabInBar(tabs, platforms, tab.id)) return tab.view;
  return "desk";
}
