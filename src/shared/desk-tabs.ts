/**
 * Which panels appear in the desk's top bar, and where a remembered view lands.
 *
 * Every panel shows. Chat is the main panel, the dashboard is the panel the desk
 * lands on, and Settings stays in the bar. A panel tied to a platform stays out
 * of the bar while that platform is off in the platform picker. That is the only
 * thing that takes a button off the bar. Settings is not part of this list.
 *
 * Streamers could hide panels (`settings.tabs`). That is retired. A file from an
 * older build may still carry the list, and `parseLegacyTabs` reads it once, when
 * the file loads, for the migration below. The list is not a setting any more:
 * it hides nothing, and the next save leaves the key out.
 *
 * Channel points, Alerts, and Actions used to be separate panels. They are one
 * Alerts & Rewards panel now. For that migration, a legacy hidden list that names
 * all three of those old ids hid Events, and one that names only some of them
 * did not. Channel points inside Events stays off while Twitch is off. That is
 * the page's own check, not a saved list.
 *
 * Stream info used to be a tab of its own. It is the dashboard's Stream info
 * panel now, so that tab is gone. An old link to that page opens the dashboard.
 *
 * Polls used to be a tab of its own too. It is the dashboard's Quick poll panel
 * now, so that tab is gone the same way.
 *
 * Sound timers used to be a tab of its own as well. It is one group of the
 * Alerts & Rewards page (the Events tab) now, so that tab is gone the same way,
 * and an old link to that page opens Alerts & Rewards on its Sound timers group.
 *
 * Speech and Ask used to be two tabs of their own. They are two tabs of one
 * Voice panel now, so neither is a tab or a view any more. An old link to either
 * one, and a saved On stream page that names one, opens Voice on that tab.
 */

import { isPlatformEnabled, platformLabel, type PlatformSelection } from "./platform/selection";

export type DeskView = "dashboard" | "desk" | "settings" | "events" | "chat" | "voice" | "bot" | "highlights";

/**
 * The two tabs of the Voice area. Speech was the top bar's `tts` tab and Ask
 * its `ask` tab; the remembered one is `voiceTab` on the saved On stream page.
 */
export type VoiceTab = "speech" | "ask";

export const VOICE_TABS: readonly { id: VoiceTab; label: string }[] = [
  { id: "speech", label: "Speech" },
  { id: "ask", label: "Ask" },
];

/** Three groups of the Alerts & Rewards page, the ones a link from the Bot panel can open. */
export type EventsPane = "alerts" | "channel-points" | "actions";

/**
 * The filter chips of the Alerts & Rewards page (the `events` view). Each chip
 * shows one group, and Alerts is the page's default. Sound timers is a group
 * here; it used to be a page of its own.
 */
export type EventsFilter = EventsPane | "sound-timers";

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
  { id: "alerts", label: "Alerts" },
  { id: "channel-points", label: "Channel points" },
  { id: "actions", label: "Custom actions" },
  { id: "sound-timers", label: "Sound timers" },
];

/**
 * Older links and saved view names. `alerts` and `channel-points` are the
 * ids a hand-written panel list may use. `redeems` and `event-alerts` are
 * the ids this app saved before Events. `sound-timers` and
 * `background-sounds` are the old Sound timers page. `all` was the page's
 * "show every group" chip; it opens the Alerts group now.
 */
const LEGACY_EVENT_FILTERS: Record<string, EventsFilter> = {
  all: "alerts",
  alerts: "alerts",
  "event-alerts": "alerts",
  "channel-points": "channel-points",
  channelpoints: "channel-points",
  redeems: "channel-points",
  actions: "actions",
  "sound-timers": "sound-timers",
  "background-sounds": "sound-timers",
};

/** A deep link to one group of the Alerts & Rewards page. Null when `view` is not one of those old names. */
export function eventsPaneFromView(view: string): EventsFilter | null {
  return LEGACY_EVENT_FILTERS[view] ?? null;
}

/**
 * Older names of the two Voice tabs, and the tab names themselves. `tts` is the
 * id the Speech tab had, `ask` the id the Ask tab had, and `speech` a name a
 * hand-written link may use.
 */
const LEGACY_VOICE_TABS = new Map<string, VoiceTab>([
  ["speech", "speech"],
  ["tts", "speech"],
  ["ask", "ask"],
]);

/**
 * The Voice tab an old page name names: Speech, or Ask. Null for any other
 * name. `voice` names the whole panel and no tab, so it is null too.
 */
export function voiceTabFromView(view: string): VoiceTab | null {
  return LEGACY_VOICE_TABS.get(view) ?? null;
}

export interface DeskTab {
  id: string;
  label: string;
  /** Renderer view. Chat uses the desk. The chat overlay uses "chat". */
  view: DeskView;
  /** Chat is locked: it is the main panel, and no saved list could name it. */
  locked: boolean;
  /** When set, the platform picker keeps this tab out of the bar while that platform is off. */
  platform?: string;
}

export const DESK_TABS: readonly DeskTab[] = [
  { id: "chat", label: "Chat", view: "desk", locked: true },
  { id: "dashboard", label: "Dashboard", view: "dashboard", locked: false },
  { id: "events", label: "Alerts & Rewards", view: "events", locked: false },
  { id: "overlay", label: "Overlay", view: "chat", locked: false },
  { id: "voice", label: "Voice", view: "voice", locked: false },
  { id: "bot", label: "Bot", view: "bot", locked: false },
  { id: "highlights", label: "Highlights", view: "highlights", locked: false },
];

/**
 * Top-bar groups, in bar order. A tab missing from every group never gets a button.
 * On stream opens the last page used there. With none saved, it opens Overlay.
 * Group ids and tab ids stay as they are, so a legacy hidden list still names
 * the panel it hid when its file loads.
 */
export const GROUPS: { id: string; label: string; ids: string[] }[] = [
  { id: "dashboard", label: "Dashboard", ids: ["dashboard"] },
  { id: "chat", label: "Chat", ids: ["chat"] },
  { id: "on-stream", label: "On stream", ids: ["events", "overlay", "voice"] },
  { id: "highlights", label: "Highlights", ids: ["highlights"] },
  { id: "bot", label: "Bot", ids: ["bot"] },
];

/**
 * Last On stream page. Missing opens Overlay. Stored as `nav` in settings.json.
 * `voiceTab` is the Voice tab that was open last. It is kept whatever the last
 * On stream page was, so returning to Voice opens the tab that was left.
 */
export interface DeskNav {
  onStream?: DeskView;
  /** The Voice tab to open when Voice is the page. Missing is Speech. */
  voiceTab?: VoiceTab;
}

const ON_STREAM_VIEWS = new Set<DeskView>(["events", "chat", "voice"]);

/**
 * Older page names for the On stream row. The event pages and the old Sound
 * timers page are Events now. Speech (`tts`) and Ask are tabs of Voice now.
 */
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
  voice: "voice",
  tts: "voice",
  speech: "voice",
  ask: "voice",
};

/**
 * The saved On stream page. A page name from before a merge is read as the page
 * it is now. A saved Speech or Ask page is Voice, and the tab it names is kept:
 * `tts` and `speech` are the Speech tab, `ask` the Ask tab. A tab saved beside
 * `voice` in `voiceTab` is read the same way. The tab is kept whatever the page
 * is, so it is still there when Voice is opened again. A broken value is
 * dropped, and a page that is not an On stream page names nothing.
 */
export function parseNav(saved: unknown): DeskNav | undefined {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return undefined;
  const row = saved as Record<string, unknown>;
  const raw = row.onStream;
  if (typeof raw !== "string") return undefined;
  const view = LEGACY_ON_STREAM[raw];
  if (!view || !ON_STREAM_VIEWS.has(view)) return undefined;
  const tab = voiceTabFromView(raw) ?? (typeof row.voiceTab === "string" ? voiceTabFromView(row.voiceTab) : null);
  return tab ? { onStream: view, voiceTab: tab } : { onStream: view };
}

/** Keep the saved page when a settings patch does not mention it. A broken value is dropped. */
export function navFromPatch(current: DeskNav | undefined, patch: unknown): DeskNav | undefined {
  if (patch === undefined) return parseNav(current);
  return parseNav(patch);
}

/**
 * Remember an On stream page. Chat, Bot, the dashboard, and Settings are left as
 * they were. For Voice, `tab` is the tab to open. Without one the tab remembered
 * before is kept, so opening Voice by its bar button returns to the tab that was
 * left. The remembered tab is kept for the other On stream pages as well.
 */
export function rememberOnStream(current: DeskNav | undefined, view: DeskView, tab?: VoiceTab): DeskNav | undefined {
  if (!ON_STREAM_VIEWS.has(view)) return current;
  const voiceTab = tab ?? current?.voiceTab;
  if (current?.onStream === view && (view !== "voice" || (current.voiceTab ?? "speech") === (voiceTab ?? "speech"))) return current;
  return voiceTab ? { onStream: view, voiceTab } : { onStream: view };
}

function tabView(id: string): DeskView | undefined {
  return DESK_TABS.find((tab) => tab.id === id)?.view;
}

/**
 * Page a top-bar group opens. On stream uses the last page when that page is still in the bar.
 * Otherwise it opens Overlay. An Overlay that is not in the bar falls through to the first page still showing.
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

/**
 * Legacy-load migration for the retired tab show/hide system.
 *
 * A settings file from an older build may still carry `tabs`, the list of panels
 * the streamer had hidden. It is read once, when that file loads, and for one
 * thing: `resolveLegacyNav` moves the remembered On stream page off a panel the
 * list had hidden. The list is not kept, it hides nothing, and the next save
 * leaves the key out.
 *
 * The table says which old ids each panel came from. `groups` are ids that were
 * separate tabs at the same time and are one panel now; the panel counts as
 * hidden only when every one of those groups was hidden, because hiding some
 * of them left the others showing. A panel that was never merged, the dashboard,
 * is its own one group. `joined` are tabs that left the bar later by moving onto
 * that panel as one group or panel of it; a list that named one of them hid
 * that tab only, never the panel it joined. Voice comes from Speech (`tts`)
 * and Ask the same way Events comes from its three panels: it counts as hidden
 * only when both of those tabs were.
 */
const MERGED_PANELS: readonly {
  id: string;
  groups: readonly [readonly string[], ...(readonly string[])[]];
  joined: readonly string[];
}[] = [
  {
    id: "events",
    groups: [
      ["alerts", "event-alerts"],
      ["channel-points", "channelpoints", "redeems"],
      ["actions"],
    ],
    joined: ["sound-timers", "background-sounds"],
  },
  { id: "dashboard", groups: [["dashboard"]], joined: ["stream", "polls"] },
  { id: "voice", groups: [["tts"], ["ask"]], joined: [] },
];

/** Every old id the table knows, the groups and the tabs that joined. */
const OLD_TAB_IDS: readonly string[] = MERGED_PANELS.flatMap((panel) => [...panel.groups.flat(), ...panel.joined]);

/** Panels a saved list could hide, in bar order. Chat is the main panel and is never in a list. */
const HIDEABLE_IDS = DESK_TABS.filter((tab) => !tab.locked).map((tab) => tab.id);

function migrateHiddenIds(ids: readonly string[]): string[] {
  const present = new Set(ids);
  const merged = MERGED_PANELS.filter((panel) => panel.groups.every((group) => group.some((id) => present.has(id))));
  const kept = ids.filter((id) => !OLD_TAB_IDS.includes(id));
  return [...kept, ...merged.map((panel) => panel.id)];
}

function normalizeHidden(ids: readonly string[]): string[] {
  const migrated = new Set(migrateHiddenIds(ids));
  return HIDEABLE_IDS.filter((id) => migrated.has(id));
}

/**
 * Legacy-load migration. The panels a saved `tabs` value says the streamer had
 * hidden, in bar order. It takes `{ hidden: string[] }` or a hand-written
 * `{ bot: false, tts: false }`. Chat, an id that is not a panel, a tab that joined
 * another panel, and a missing or broken value hide nothing. When `hidden` is an
 * array it is the whole list, including an empty one.
 */
export function parseLegacyTabs(saved: unknown): string[] {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return [];
  const row = saved as Record<string, unknown>;
  if (Array.isArray(row.hidden)) {
    return normalizeHidden(row.hidden.filter((id): id is string => typeof id === "string"));
  }
  const hidden = DESK_TABS.filter((tab) => !tab.locked && row[tab.id] === false).map((tab) => tab.id);
  const old = OLD_TAB_IDS.filter((id) => row[id] === false);
  return normalizeHidden([...hidden, ...old]);
}

/**
 * Legacy-load migration. The remembered On stream page, once the panels a saved
 * hidden list had hidden are taken as out of the bar. The rule is the On stream
 * group's own (see `viewForGroup`): the remembered page when the list did not
 * hide it, else Overlay when the list did not hide Overlay, else the first page
 * the list left alone. A list that hid every page of the group leaves the
 * remembered page as it was saved. The platform picker is not consulted here;
 * it keeps deciding at the bar.
 */
export function resolveLegacyNav(nav: DeskNav | undefined, legacyHidden: readonly string[]): DeskNav | undefined {
  const page = nav?.onStream;
  // Only an On stream page is remembered here. Anything else is not this list's to move.
  if (!page || !ON_STREAM_VIEWS.has(page)) return nav;
  const shown = (GROUPS.find((group) => group.id === "on-stream")?.ids ?? []).filter((id) => !legacyHidden.includes(id));
  if (shown.some((id) => tabView(id) === page)) return nav;
  const landing = shown.includes("overlay") ? "chat" : tabView(shown[0] ?? "");
  if (!landing) return nav;
  return { onStream: landing };
}

/** True when the button belongs in the bar: it is a panel, and its platform is on when it has one. */
export function tabInBar(platforms: PlatformSelection | undefined, id: string): boolean {
  const tab = DESK_TABS.find((entry) => entry.id === id);
  if (!tab) return false;
  if (tab.platform && !isPlatformEnabled(platforms, tab.platform)) return false;
  return true;
}

/**
 * Short note for a tab the platform picker is currently hiding.
 * Empty when the platform is on, or when this tab has no platform gate.
 */
export function platformGateNote(tab: DeskTab, platforms: PlatformSelection | undefined): string {
  if (!tab.platform || isPlatformEnabled(platforms, tab.platform)) return "";
  return `Hidden while ${platformLabel(tab.platform)} is off.`;
}

/**
 * Settings stays open. A panel whose platform is off falls back to Chat.
 * `stream` is the old Stream info page and `polls` the old Polls page; both
 * are panels on the dashboard now, so those names open the dashboard the way
 * the old Events names open Events. `sound-timers` is the old Sound timers
 * page, a group of Events now, so it opens Events the same way. `tts`,
 * `speech`, and `ask` are the old Speech and Ask pages, two tabs of Voice now,
 * so each opens Voice; `voiceTabFromView` says which tab.
 */
export function resolveDeskView(view: string, platforms: PlatformSelection | undefined): DeskView {
  if (view === "settings") return "settings";
  const page = view === "stream" || view === "polls" ? "dashboard" : voiceTabFromView(view) ? "voice" : view;
  const pane = eventsPaneFromView(page);
  const tab = DESK_TABS.find((entry) => entry.view === (pane ? "events" : page));
  if (tab && tabInBar(platforms, tab.id)) return tab.view;
  return "desk";
}
