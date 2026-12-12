/**
 * Which panels appear in the desk's top bar.
 *
 * The saved value is `settings.tabs` in settings.json. A missing key, an empty
 * list, or a file from 0.10.0 or earlier shows every tab. Chat is the main
 * panel and is always shown. Settings stays in the bar so a hidden tab can
 * be turned back on; it is not part of this list.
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
 */

import { isPlatformEnabled, platformLabel, type PlatformSelection } from "./platform/selection";

export type DeskView = "desk" | "settings" | "events" | "sound-timers" | "polls" | "stream" | "chat" | "tts" | "ask" | "bot";

/** Pages inside the Events panel. Alerts is the one that opens first. */
export type EventsPane = "alerts" | "channel-points" | "actions";

/** Pages inside the Bot panel. Commands is the one that opens first. */
export type BotPane = "commands" | "automation" | "moderation";

export const BOT_PANES: readonly { id: BotPane; label: string }[] = [
  { id: "commands", label: "Commands" },
  { id: "automation", label: "Automation" },
  { id: "moderation", label: "Moderation" },
];

export const EVENTS_PANES: readonly { id: EventsPane; label: string }[] = [
  { id: "alerts", label: "Alerts" },
  { id: "channel-points", label: "Channel points" },
  { id: "actions", label: "Custom actions" },
];

/**
 * Older links and saved view names. `alerts` and `channel-points` are the
 * ids a hand-written panel list may use. `redeems` and `event-alerts` are
 * the ids this app saved before Events.
 */
const LEGACY_EVENT_PANES: Record<string, EventsPane> = {
  alerts: "alerts",
  "event-alerts": "alerts",
  "channel-points": "channel-points",
  channelpoints: "channel-points",
  redeems: "channel-points",
  actions: "actions",
};

/** A deep link to one Events page. Null when `view` is not one of those old names. */
export function eventsPaneFromView(view: string): EventsPane | null {
  return LEGACY_EVENT_PANES[view] ?? null;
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
  { id: "events", label: "Events", view: "events", locked: false },
  { id: "sound-timers", label: "Background sounds", view: "sound-timers", locked: false },
  { id: "polls", label: "Polls", view: "polls", locked: false },
  { id: "stream", label: "Channel", view: "stream", locked: false },
  { id: "overlay", label: "Overlay", view: "chat", locked: false },
  { id: "tts", label: "Speech", view: "tts", locked: false },
  { id: "ask", label: "Ask", view: "ask", locked: false },
  { id: "bot", label: "Bot", view: "bot", locked: false },
];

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

/** Settings stays open. A hidden or platform-gated panel falls back to Chat. */
export function resolveDeskView(
  view: string,
  tabs: TabSettings | undefined,
  platforms: PlatformSelection | undefined,
): DeskView {
  if (view === "settings") return "settings";
  const pane = eventsPaneFromView(view);
  const tab = DESK_TABS.find((entry) => entry.view === (pane ? "events" : view));
  if (tab && tabInBar(tabs, platforms, tab.id)) return tab.view;
  return "desk";
}
