import fs from "node:fs";
import path from "node:path";
import { tempDir as makeTemp, writeJson } from "./helpers/tmp";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsStore } from "../src/main/settings";
import { DeskTabs, GROUPS, HideTabMenu, TabPicker } from "../src/renderer/components/DeskTabs";
import { SettingsView } from "../src/renderer/components/SettingsView";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { AuthState, ConnectionStatus } from "../src/shared/types";
import {
  CHAT_ALWAYS_NOTE,
  DESK_TABS,
  EVENTS_FILTERS,
  TABS_SUMMARY,
  defaultTabs,
  eventsPaneFromView,
  navFromPatch,
  parseNav,
  parseTabs,
  rememberOnStream,
  viewForGroup,
  platformGateNote,
  resolveDeskView,
  setTabShown,
  tabChosen,
  tabInBar,
  tabsFromPatch,
  tabsPlatformSummary,
  type TabSettings,
} from "../src/shared/desk-tabs";
import type { PlatformSelection } from "../src/shared/platform/selection";

const BOTH: PlatformSelection = { confirmed: true, enabled: ["twitch", "youtube"] };
const YOUTUBE_ONLY: PlatformSelection = { confirmed: true, enabled: ["youtube"] };
const TWITCH_ONLY: PlatformSelection = { confirmed: true, enabled: ["twitch"] };

const tempDir = () => makeTemp("cleric-tabs-");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith(".ts") || full.endsWith(".tsx") ? [full] : [];
  });
}

describe("desk tab rules", () => {
  it("lists Chat first and locks it, then the panels that can be hidden", () => {
    expect(DESK_TABS.map((tab) => tab.id)).toEqual(["chat", "dashboard", "events", "overlay", "tts", "ask", "bot"]);
    expect(DESK_TABS.find((tab) => tab.id === "dashboard")).toMatchObject({ label: "Dashboard", view: "dashboard", locked: false });
    expect(tabInBar(defaultTabs(), BOTH, "events")).toBe(true);
    expect(DESK_TABS[0]).toMatchObject({ label: "Chat", view: "desk", locked: true });
    // The Events tab is the merged page. Its id and view keep the saved names.
    expect(DESK_TABS.find((tab) => tab.id === "events")).toMatchObject({ label: "Alerts & sounds", view: "events", locked: false });
    // Sound timers is a group of Alerts & sounds now: it has no tab of its own.
    expect(DESK_TABS.some((tab) => tab.id === "sound-timers")).toBe(false);
    expect(DESK_TABS.map((tab) => tab.view)).not.toContain("sound-timers");
    expect(EVENTS_FILTERS.map((item) => item.id)).toEqual(["all", "alerts", "channel-points", "actions", "sound-timers"]);
    expect(EVENTS_FILTERS.find((item) => item.id === "sound-timers")).toMatchObject({ label: "Sound timers" });
    // Stream info is the dashboard's panel now: it has no tab of its own.
    expect(DESK_TABS.some((tab) => tab.id === "stream")).toBe(false);
    expect(DESK_TABS.map((tab) => tab.view)).not.toContain("stream");
    // Polls is the dashboard's panel now too: it has no tab of its own either.
    expect(DESK_TABS.some((tab) => tab.id === "polls")).toBe(false);
    expect(DESK_TABS.map((tab) => tab.view)).not.toContain("polls");
    expect(DESK_TABS.find((tab) => tab.id === "overlay")).toMatchObject({ label: "Overlay", view: "chat" });
    expect(defaultTabs()).toEqual({ hidden: [] });
    expect(TABS_SUMMARY).toMatch(/Chat and Settings stay/);
    expect(TABS_SUMMARY).toMatch(/does not turn the feature off/);
    expect(tabsPlatformSummary()).toBe("");
    expect(CHAT_ALWAYS_NOTE).toBe("Chat always shows.");
    expect(eventsPaneFromView("event-alerts")).toBe("alerts");
    expect(eventsPaneFromView("redeems")).toBe("channel-points");
    expect(eventsPaneFromView("actions")).toBe("actions");
    expect(eventsPaneFromView("channel-points")).toBe("channel-points");
    expect(eventsPaneFromView("alerts")).toBe("alerts");
    // The old Sound timers page is a group of the same page now.
    expect(eventsPaneFromView("sound-timers")).toBe("sound-timers");
    expect(eventsPaneFromView("background-sounds")).toBe("sound-timers");
    expect(eventsPaneFromView("events")).toBeNull();
    expect(eventsPaneFromView("all")).toBeNull();
  });

  it("refuses to hide Chat and drops unknown ids", () => {
    const shown = defaultTabs();
    expect(setTabShown(shown, "chat", false)).toEqual({ hidden: [] });
    expect(setTabShown({ hidden: ["bot"] }, "chat", false)).toEqual({ hidden: ["bot"] });
    expect(tabChosen({ hidden: ["chat", "bot"] }, "chat")).toBe(true);
    expect(tabInBar({ hidden: ["chat"] }, BOTH, "chat")).toBe(true);
    expect(parseTabs({ hidden: ["chat", "bot", "nope", "bot"] })).toEqual({ hidden: ["bot"] });
    expect(parseTabs({ hidden: ["alerts", "channel-points", "actions"] })).toEqual({ hidden: ["events"] });
    expect(parseTabs({ hidden: ["redeems", "event-alerts", "actions", "bot"] })).toEqual({ hidden: ["events", "bot"] });
    expect(parseTabs({ hidden: ["actions", "bot"] })).toEqual({ hidden: ["bot"] });
    expect(parseTabs({ hidden: ["event-alerts"] })).toEqual({ hidden: [] });
    expect(parseTabs({ redeems: false, "event-alerts": false, actions: false, bot: false })).toEqual({ hidden: ["events", "bot"] });
    expect(parseTabs({ chat: false, bot: false, kick: false })).toEqual({ hidden: ["bot"] });
    expect(parseTabs({ hidden: [], bot: false })).toEqual({ hidden: [] });
    expect(setTabShown(shown, "not-a-tab", false)).toEqual({ hidden: [] });
    const hidden = setTabShown(setTabShown(shown, "bot", false), "tts", false);
    expect(hidden).toEqual({ hidden: ["tts", "bot"] });
    expect(setTabShown(hidden, "tts", true)).toEqual({ hidden: ["bot"] });
    expect(shown).toEqual({ hidden: [] });
  });

  it("drops the retired Stream info tab from a hidden list without error", () => {
    // Stream info used to be a tab. A list that still names it loads as if it did not.
    expect(parseTabs({ hidden: ["stream"] })).toEqual({ hidden: [] });
    expect(parseTabs({ hidden: ["bot", "stream", "tts"] })).toEqual({ hidden: ["tts", "bot"] });
    expect(tabsFromPatch({ hidden: ["stream"] }, undefined)).toEqual({ hidden: [] });
    expect(tabsFromPatch({ hidden: ["stream"] }, { hidden: ["bot", "stream"] })).toEqual({ hidden: ["bot"] });
    expect(setTabShown(defaultTabs(), "stream", false)).toEqual({ hidden: [] });
    expect(setTabShown({ hidden: ["bot"] }, "stream", false)).toEqual({ hidden: ["bot"] });
    expect(tabChosen({ hidden: ["stream"] }, "stream")).toBe(false);
    expect(tabInBar({ hidden: ["stream"] }, BOTH, "stream")).toBe(false);
  });

  it("drops the retired Polls tab from a hidden list without error", () => {
    // Polls used to be a tab. A list that still names it loads as if it did not.
    expect(parseTabs({ hidden: ["polls"] })).toEqual({ hidden: [] });
    expect(parseTabs({ hidden: ["bot", "polls", "tts"] })).toEqual({ hidden: ["tts", "bot"] });
    expect(tabsFromPatch({ hidden: ["polls"] }, undefined)).toEqual({ hidden: [] });
    expect(tabsFromPatch({ hidden: ["polls"] }, { hidden: ["bot", "polls"] })).toEqual({ hidden: ["bot"] });
    expect(setTabShown(defaultTabs(), "polls", false)).toEqual({ hidden: [] });
    expect(setTabShown({ hidden: ["bot"] }, "polls", false)).toEqual({ hidden: ["bot"] });
    expect(tabChosen({ hidden: ["polls"] }, "polls")).toBe(false);
    expect(tabInBar({ hidden: ["polls"] }, BOTH, "polls")).toBe(false);
    // A hand-written boolean map that names it is dropped the same way.
    expect(parseTabs({ polls: false, bot: false })).toEqual({ hidden: ["bot"] });
  });

  it("drops the retired Sound timers tab from a hidden list without error", () => {
    // Sound timers used to be a tab. It is a group of Alerts & sounds now, and a list
    // that still names it loads as if it did not. It never hid the page it joined.
    expect(parseTabs({ hidden: ["sound-timers"] })).toEqual({ hidden: [] });
    expect(parseTabs({ hidden: ["bot", "sound-timers", "tts"] })).toEqual({ hidden: ["tts", "bot"] });
    expect(tabsFromPatch({ hidden: ["sound-timers"] }, undefined)).toEqual({ hidden: [] });
    expect(tabsFromPatch({ hidden: ["sound-timers"] }, { hidden: ["bot", "sound-timers"] })).toEqual({ hidden: ["bot"] });
    expect(setTabShown(defaultTabs(), "sound-timers", false)).toEqual({ hidden: [] });
    expect(setTabShown({ hidden: ["bot"] }, "sound-timers", false)).toEqual({ hidden: ["bot"] });
    expect(tabChosen({ hidden: ["sound-timers"] }, "sound-timers")).toBe(false);
    expect(tabInBar({ hidden: ["sound-timers"] }, BOTH, "sound-timers")).toBe(false);
    expect(tabInBar({ hidden: ["sound-timers"] }, BOTH, "events")).toBe(true);
    // A hand-written boolean map that names it is dropped the same way.
    expect(parseTabs({ "sound-timers": false, bot: false })).toEqual({ hidden: ["bot"] });
  });

  it("treats a missing or broken value as every tab shown", () => {
    for (const value of [undefined, null, [], "bot", 7, {}, { hidden: "bot" }, { hidden: [1, false] }]) {
      expect(parseTabs(value)).toEqual({ hidden: [] });
    }
    expect(tabsFromPatch({ hidden: ["stream"] }, undefined)).toEqual({ hidden: [] });
    expect(tabsFromPatch({ hidden: ["chat", "stream"] }, undefined)).toEqual({ hidden: [] });
    expect(tabsFromPatch({ hidden: ["bot"] }, { hidden: ["overlay"] })).toEqual({ hidden: ["overlay"] });
  });

  it("keeps a user-hidden tab hidden, and still shows Events while Twitch is off", () => {
    const chosen: TabSettings = { hidden: [] };
    expect(tabInBar(chosen, BOTH, "events")).toBe(true);
    expect(tabInBar(chosen, YOUTUBE_ONLY, "events")).toBe(true);
    expect(tabChosen(chosen, "events")).toBe(true);
    expect(chosen.hidden).toEqual([]);
    expect(platformGateNote(DESK_TABS.find((tab) => tab.id === "events")!, chosen, YOUTUBE_ONLY)).toBe("");

    const hidden: TabSettings = { hidden: ["events"] };
    expect(tabInBar(hidden, YOUTUBE_ONLY, "events")).toBe(false);
    expect(tabInBar(hidden, TWITCH_ONLY, "events")).toBe(false);
    expect(tabInBar(hidden, BOTH, "events")).toBe(false);
    expect(tabInBar(hidden, YOUTUBE_ONLY, "bot")).toBe(true);
    // The retired Stream info tab is never in the bar, whatever the list says.
    expect(tabInBar(hidden, YOUTUBE_ONLY, "stream")).toBe(false);
  });

  it("falls back to Chat when the open tab is hidden", () => {
    expect(resolveDeskView("bot", { hidden: ["bot"] }, BOTH)).toBe("desk");
    expect(resolveDeskView("tts", { hidden: [] }, BOTH)).toBe("tts");
    expect(resolveDeskView("chat", { hidden: ["overlay"] }, BOTH)).toBe("desk");
    expect(resolveDeskView("events", { hidden: [] }, YOUTUBE_ONLY)).toBe("events");
    expect(resolveDeskView("redeems", { hidden: [] }, YOUTUBE_ONLY)).toBe("events");
    expect(resolveDeskView("event-alerts", { hidden: ["events"] }, BOTH)).toBe("desk");
    expect(resolveDeskView("events", { hidden: [] }, BOTH)).toBe("events");
    expect(resolveDeskView("actions", { hidden: ["redeems", "event-alerts", "actions"] }, BOTH)).toBe("desk");
    expect(resolveDeskView("desk", { hidden: ["chat", "bot"] }, BOTH)).toBe("desk");
    expect(resolveDeskView("settings", { hidden: ["bot", "tts", "stream", "overlay", "redeems"] }, YOUTUBE_ONLY)).toBe("settings");
    expect(resolveDeskView("nope", { hidden: [] }, BOTH)).toBe("desk");
    // Polls is a dashboard panel now, so its old name opens the dashboard; a list hiding the old tab changes nothing.
    expect(resolveDeskView("polls", { hidden: [] }, BOTH)).toBe("dashboard");
    expect(resolveDeskView("polls", { hidden: ["polls"] }, BOTH)).toBe("dashboard");
    expect(resolveDeskView("dashboard", { hidden: [] }, BOTH)).toBe("dashboard");
    expect(resolveDeskView("dashboard", { hidden: ["dashboard"] }, BOTH)).toBe("desk");
  });

  it("opens the dashboard for the old Stream info page name", () => {
    // Stream info is a panel on the dashboard now, so a stale link to its page lands there.
    expect(resolveDeskView("stream", defaultTabs(), BOTH)).toBe("dashboard");
    expect(resolveDeskView("stream", undefined, YOUTUBE_ONLY)).toBe("dashboard");
    expect(resolveDeskView("stream", { hidden: ["bot", "tts"] }, BOTH)).toBe("dashboard");
    // Like the old Events names, it still respects a tab the streamer hid.
    expect(resolveDeskView("stream", { hidden: ["dashboard"] }, BOTH)).toBe("desk");
  });

  it("opens the dashboard for the old Polls page name", () => {
    // Polls is a panel on the dashboard now, so a stale link to its page lands there.
    expect(resolveDeskView("polls", defaultTabs(), BOTH)).toBe("dashboard");
    expect(resolveDeskView("polls", undefined, YOUTUBE_ONLY)).toBe("dashboard");
    expect(resolveDeskView("polls", { hidden: ["bot", "tts", "polls"] }, BOTH)).toBe("dashboard");
    // Like the old Events names, it still respects a tab the streamer hid.
    expect(resolveDeskView("polls", { hidden: ["dashboard"] }, BOTH)).toBe("desk");
  });

  it("opens Events for the old Sound timers page name", () => {
    // Sound timers is a group of Alerts & sounds now, so a stale link to its page
    // lands there. A list hiding the old tab changes nothing.
    expect(resolveDeskView("sound-timers", defaultTabs(), BOTH)).toBe("events");
    expect(resolveDeskView("sound-timers", undefined, YOUTUBE_ONLY)).toBe("events");
    expect(resolveDeskView("sound-timers", { hidden: ["bot", "tts", "sound-timers"] }, BOTH)).toBe("events");
    expect(resolveDeskView("background-sounds", { hidden: ["sound-timers"] }, BOTH)).toBe("events");
    // Like the old Events names, it still respects a tab the streamer hid.
    expect(resolveDeskView("sound-timers", { hidden: ["events"] }, BOTH)).toBe("desk");
  });
});

describe("desk tab storage", () => {
  it("shows every tab for a fresh install and for an older file with no saved choice", () => {
    const fresh = tempDir();
    const loaded = new SettingsStore(fresh).load();
    expect(loaded.tabs).toEqual({ hidden: [] });
    expect(fs.existsSync(path.join(fresh, "settings.json"))).toBe(false);

    const upgraded = tempDir();
    const older = { twitchChannel: "examplechannel", youtubeChannelId: "UCexamplechannel00000001", platforms: { confirmed: true, enabled: ["twitch", "youtube"] } };
    writeJson(upgraded, "settings.json", older);
    const before = fs.readFileSync(path.join(upgraded, "settings.json"), "utf8");
    const migrated = new SettingsStore(upgraded).load();
    expect(migrated.tabs).toEqual({ hidden: [] });
    expect(migrated.platforms).toEqual({ confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false });
    expect(fs.readFileSync(path.join(upgraded, "settings.json"), "utf8")).toBe(before);
  });

  it("persists a hidden list across a reload and leaves platforms, logins, and other settings in place", async () => {
    const dir = tempDir();
    writeJson(dir, "settings.json", {
      twitchChannel: "examplechannel",
      youtubeChannelId: "UCexamplechannel00000001",
      platforms: { confirmed: true, enabled: ["twitch", "youtube"] },
    });
    writeJson(dir, "tokens.json", { accessToken: "desk-access", login: "examplechannel" });
    writeJson(dir, "youtube-tokens.json", { accessToken: "ya29.token", channelId: "UCexamplechannel00000001" });
    const store = new SettingsStore(dir);
    const saved = await store.update({ tabs: { hidden: ["chat", "bot", "tts", "nope", "bot"] } });
    expect(saved.tabs).toEqual({ hidden: ["tts", "bot"] });
    expect(saved.platforms).toEqual({ confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false });
    expect(saved.twitchChannel).toBe("examplechannel");
    expect(saved.youtubeChannelId).toBe("UCexamplechannel00000001");
    const again = new SettingsStore(dir).load();
    expect(again.tabs).toEqual({ hidden: ["tts", "bot"] });
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).tabs).toEqual({ hidden: ["tts", "bot"] });
    expect(JSON.parse(fs.readFileSync(path.join(dir, "tokens.json"), "utf8")).login).toBe("examplechannel");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "youtube-tokens.json"), "utf8")).accessToken).toBe("ya29.token");

    const platforms = await store.update({ platforms: { confirmed: true, enabled: ["youtube"] } });
    expect(platforms.tabs).toEqual({ hidden: ["tts", "bot"] });
    expect(platforms.platforms).toEqual({ confirmed: true, enabled: ["youtube"], kickAcknowledged: false });
    expect(new SettingsStore(dir).load().tabs).toEqual({ hidden: ["tts", "bot"] });
  });

  it("keeps a hand-written boolean map and still shows Chat", () => {
    const dir = tempDir();
    writeJson(dir, "settings.json", {
      platforms: { confirmed: true, enabled: ["twitch"] },
      tabs: { chat: false, overlay: false, stream: false },
    });
    // The retired Stream info name is dropped; the panels that still exist are kept.
    expect(new SettingsStore(dir).load().tabs).toEqual({ hidden: ["overlay"] });
  });

  it("loads a saved file that hides the Stream info tab, and hides nothing extra", async () => {
    const dir = tempDir();
    writeJson(dir, "settings.json", {
      twitchChannel: "examplechannel",
      platforms: { confirmed: true, enabled: ["twitch", "youtube"] },
      tabs: { hidden: ["stream", "bot"] },
    });
    const before = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
    const store = new SettingsStore(dir);
    const loaded = store.load();
    expect(loaded.tabs).toEqual({ hidden: ["bot"] });
    expect(loaded.platforms).toEqual({ confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false });
    // Loading only reads: the retired name is dropped in memory, and the file is left as it was.
    expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).toBe(before);
    const saved = await store.update({ alwaysOnTop: true });
    expect(saved.tabs).toEqual({ hidden: ["bot"] });
    expect(saved.alwaysOnTop).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).tabs).toEqual({ hidden: ["bot"] });
    expect(new SettingsStore(dir).load().tabs).toEqual({ hidden: ["bot"] });
  });

  it("loads a saved file that hides the Polls tab, and hides nothing extra", async () => {
    const dir = tempDir();
    writeJson(dir, "settings.json", {
      twitchChannel: "examplechannel",
      platforms: { confirmed: true, enabled: ["twitch", "youtube"] },
      tabs: { hidden: ["polls", "bot"] },
    });
    const before = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
    const store = new SettingsStore(dir);
    const loaded = store.load();
    // The retired name is inert: only the panel that still exists stays hidden.
    expect(loaded.tabs).toEqual({ hidden: ["bot"] });
    expect(loaded.platforms).toEqual({ confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false });
    // Loading only reads: the retired name is dropped in memory, and the file is left as it was.
    expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).toBe(before);
    const saved = await store.update({ alwaysOnTop: true });
    expect(saved.tabs).toEqual({ hidden: ["bot"] });
    expect(saved.alwaysOnTop).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).tabs).toEqual({ hidden: ["bot"] });
    expect(new SettingsStore(dir).load().tabs).toEqual({ hidden: ["bot"] });
  });

  it("loads a saved file that hides the Sound timers tab, and hides nothing extra", async () => {
    const dir = tempDir();
    writeJson(dir, "settings.json", {
      twitchChannel: "examplechannel",
      platforms: { confirmed: true, enabled: ["twitch", "youtube"] },
      tabs: { hidden: ["sound-timers", "bot"] },
    });
    const before = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
    const store = new SettingsStore(dir);
    const loaded = store.load();
    // The retired name is inert: only the panel that still exists stays hidden,
    // and the Alerts & sounds page it joined is not hidden by it.
    expect(loaded.tabs).toEqual({ hidden: ["bot"] });
    expect(tabInBar(loaded.tabs, loaded.platforms, "events")).toBe(true);
    expect(loaded.platforms).toEqual({ confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false });
    // Loading only reads: the retired name is dropped in memory, and the file is left as it was.
    expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).toBe(before);
    const saved = await store.update({ alwaysOnTop: true });
    expect(saved.tabs).toEqual({ hidden: ["bot"] });
    expect(saved.alwaysOnTop).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).tabs).toEqual({ hidden: ["bot"] });
    expect(new SettingsStore(dir).load().tabs).toEqual({ hidden: ["bot"] });
  });

  it("reads a saved Sound timers page as Events and keeps it across a later save", async () => {
    const dir = tempDir();
    writeJson(dir, "settings.json", {
      twitchChannel: "examplechannel",
      platforms: { confirmed: true, enabled: ["twitch"] },
      nav: { onStream: "sound-timers" },
    });
    const before = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
    const store = new SettingsStore(dir);
    const loaded = store.load();
    // On stream opens the page the Sound timers page joined.
    expect(loaded.nav).toEqual({ onStream: "events" });
    expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).toBe(before);
    const saved = await store.update({ alwaysOnTop: true });
    expect(saved.nav).toEqual({ onStream: "events" });
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).nav).toEqual({ onStream: "events" });
  });
});

const AUTH: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false };
const STATUS: ConnectionStatus = {
  twitch: { state: "idle", detail: "" },
  youtube: { state: "idle", detail: "" },
  kick: { state: "idle", detail: "Kick is off." },
  rumble: { state: "idle", detail: "Rumble is off." },
  overlay: overlayEndpoint(false, "127.0.0.1", 4777),
};

describe("desk tab window", () => {
  it("shows Chat first and marks it active while the live chat is open", () => {
    const html = renderToStaticMarkup(
      createElement(DeskTabs, { view: "desk", tabs: defaultTabs(), platforms: BOTH, onOpen: () => undefined, onHide: () => undefined }),
    );
    expect(html.indexOf('data-testid="desk-tab-chat"')).toBeGreaterThan(-1);
    // Polls no longer sits between them: Chat still comes first, ahead of the On stream group.
    expect(html.indexOf('data-testid="desk-tab-chat"')).toBeLessThan(html.indexOf('data-testid="desk-group-on-stream"'));
    expect(html).toMatch(/data-testid="desk-tab-chat"[^>]*class="text-button on"/);
    expect(html).toContain(">Chat<");
    // Polls is a dashboard panel now: no tab and no group of its own.
    expect(html).not.toContain(">Polls<");
    expect(html).not.toContain('data-testid="desk-tab-polls"');
    expect(html).not.toContain('data-testid="desk-group-polls"');
    expect(html).toContain(">On stream<");
    expect(html).toContain(">Bot<");
    // Stream info is a dashboard panel now: no tab and no group of its own.
    expect(html).not.toContain(">Stream info<");
    expect(html).not.toContain('data-testid="desk-tab-stream"');
    expect(html).not.toContain('data-testid="desk-group-channel"');
    expect(html).not.toContain(">Channel<");
    expect(html).toContain('data-testid="desk-tab-bot"');
    expect(html).not.toContain('data-testid="desk-tab-redeems"');
    expect(html).not.toContain('data-testid="desk-sub"');
    expect(html).not.toContain("Right-click to hide");
    expect(html).not.toContain("Hide tab");
    expect(html.toLowerCase()).not.toContain("jeeves");
    const open = renderToStaticMarkup(
      createElement(DeskTabs, { view: "events", tabs: defaultTabs(), platforms: BOTH, onOpen: () => undefined, onHide: () => undefined }),
    );
    expect(open).toContain('data-testid="desk-sub"');
    expect(open.indexOf('data-testid="desk-group-on-stream"')).toBeLessThan(open.indexOf('data-testid="desk-sub"'));
    expect(open.indexOf('data-testid="desk-sub"')).toBeLessThan(open.indexOf('data-testid="desk-tab-events"'));
    expect(open).toContain('data-testid="desk-tab-events"');
    // The Events tab is the merged Alerts & sounds page, first on the On stream row.
    expect(open).toContain("Alerts &amp; sounds");
    expect(open).not.toContain(">Events<");
    expect(open).not.toContain('data-testid="desk-tab-redeems"');
    expect(open).not.toContain('data-testid="desk-tab-event-alerts"');
    expect(open).not.toContain('data-testid="desk-tab-actions"');
    // Sound timers is a group of that page now: no tab, on either row.
    expect(open).not.toContain('data-testid="desk-tab-sound-timers"');
    expect(open).not.toContain(">Sound timers<");
    expect(open).not.toContain("Background sounds");
    // Polls has no tab, so none can light up or sit on the row under On stream.
    expect(open).not.toContain('data-testid="desk-tab-polls"');
    expect(open).toContain("Overlay");
    expect(open).toContain("Speech");
    expect(open.indexOf('data-testid="desk-tab-events"')).toBeLessThan(open.indexOf('data-testid="desk-tab-overlay"'));

    const elsewhere = renderToStaticMarkup(
      createElement(DeskTabs, { view: "tts", tabs: defaultTabs(), platforms: BOTH, onOpen: () => undefined, onHide: () => undefined }),
    );
    expect(elsewhere).toMatch(/data-testid="desk-tab-chat"[^>]*class="text-button"/);
    expect(elsewhere).toMatch(/data-testid="desk-tab-tts"[^>]*class="text-button on"/);
    expect(elsewhere).not.toMatch(/data-testid="desk-tab-chat"[^>]*class="text-button on"/);

    const settings = renderToStaticMarkup(
      createElement(DeskTabs, { view: "settings", tabs: defaultTabs(), platforms: BOTH, onOpen: () => undefined, onHide: () => undefined }),
    );
    expect(settings).toMatch(/data-testid="desk-tab-chat"[^>]*class="text-button"/);
    expect(settings).not.toMatch(/data-testid="desk-tab-chat"[^>]*class="text-button on"/);
    expect(settings).not.toMatch(/data-testid="desk-tab-bot"[^>]*class="text-button on"/);
    expect(settings).not.toMatch(/data-testid="desk-tab-dashboard"[^>]*class="text-button on"/);

    // Polls is the dashboard's panel now: opening it is opening the dashboard,
    // which lights that tab and shows no second row.
    const dashboard = renderToStaticMarkup(
      createElement(DeskTabs, { view: "dashboard", tabs: defaultTabs(), platforms: BOTH, onOpen: () => undefined, onHide: () => undefined }),
    );
    expect(dashboard).toMatch(/data-testid="desk-tab-dashboard"[^>]*class="text-button on"/);
    expect(dashboard).not.toContain('data-testid="desk-sub"');
    expect(dashboard).not.toContain('data-testid="desk-tab-polls"');
  });

  it("drops a hidden panel, and drops Redeems while Twitch is off without forgetting the checkbox", () => {
    // The retired Sound timers name in the list hides nothing: the page it joined stays.
    const hidden = renderToStaticMarkup(
      createElement(DeskTabs, {
        view: "events",
        tabs: { hidden: ["tts", "bot", "sound-timers"] },
        platforms: BOTH,
        onOpen: () => undefined,
        onHide: () => undefined,
      }),
    );
    expect(hidden).not.toContain('data-testid="desk-tab-tts"');
    expect(hidden).not.toContain('data-testid="desk-tab-bot"');
    expect(hidden).not.toContain('data-testid="desk-tab-sound-timers"');
    expect(hidden).toContain('data-testid="desk-tab-events"');
    expect(hidden).toContain('data-testid="desk-tab-dashboard"');
    expect(hidden).toContain('data-testid="desk-tab-chat"');
    expect(hidden).toContain('data-testid="desk-tab-overlay"');
    expect(hidden).not.toContain(">Bot<");

    const youtube = renderToStaticMarkup(
      createElement(DeskTabs, { view: "desk", tabs: defaultTabs(), platforms: YOUTUBE_ONLY, onOpen: () => undefined, onHide: () => undefined }),
    );
    expect(youtube).not.toContain('data-testid="desk-tab-events"');
    expect(youtube).toContain('data-testid="desk-tab-chat"');
    expect(youtube).toContain('data-testid="desk-tab-bot"');

    const menu = renderToStaticMarkup(createElement(HideTabMenu, { x: 12, y: 16, onHide: () => undefined }));
    expect(menu).toContain("Hide tab");
    expect(menu).toContain('data-testid="hide-tab"');
  });

  it("lists every tab in Settings, with Chat checked and locked", async () => {
    const dir = tempDir();
    const store = new SettingsStore(dir);
    const settings = await store.update({
      platforms: { confirmed: true, enabled: ["twitch", "youtube"] },
      tabs: { hidden: ["bot"] },
    });
    const html = renderToStaticMarkup(
      createElement(SettingsView, {
        settings,
        auth: AUTH,
        status: STATUS,
        version: "0.14.5",
        onSave: async () => undefined,
        onLogin: () => undefined,
        onLogout: () => undefined,
        onOpenConsole: () => undefined,
      }),
    );
    const more = html.slice(html.indexOf('data-testid="settings-section-app"'));
    expect(more).toContain('data-testid="settings-block-tabs"');
    expect(more).toContain(">Panels</h4>");
    expect(html).not.toContain('id="settings-tabs-title"');
    expect(html).toContain(TABS_SUMMARY);
    if (tabsPlatformSummary()) expect(html).not.toContain(tabsPlatformSummary());
    expect(html).toContain(CHAT_ALWAYS_NOTE);
    expect(html).toMatch(/id="tab-chat"[^>]*checked/);
    expect(html).toMatch(/id="tab-chat"[^>]*disabled/);
    expect(html).toContain('id="tab-events"');
    expect(html).not.toContain('id="tab-redeems"');
    expect(html).not.toContain('id="tab-event-alerts"');
    expect(html).toContain(">Alerts &amp; sounds<");
    expect(html).not.toContain(">Events<");
    const events = html.match(/id="tab-events"[^>]*/)?.[0] ?? "";
    expect(events).toContain("checked");
    expect(events).not.toContain("disabled");
    expect(html).toContain("Channel points stay hidden while Twitch is off.");
    // The note names the merged page, and Sound timers has no row of its own.
    expect(html).toContain("Hiding Alerts &amp; sounds does not turn Run actions off.");
    expect(html).not.toContain("Hiding Events");
    expect(html).not.toContain('id="tab-sound-timers"');
    expect(html).not.toContain(">Sound timers<");
    expect(html).not.toContain("Background sounds");
    expect(html).not.toContain('id="tab-stream"');
    expect(html).not.toContain(">Stream info<");
    expect(html).not.toContain(">Channel<");
    expect(html).not.toContain('id="tab-polls"');
    expect(html).not.toContain(">Polls<");
    expect(html).toContain('id="tab-overlay"');
    expect(html).toContain('id="tab-tts"');
    expect(html).toContain('id="tab-bot"');
    expect(html).not.toContain('id="tab-actions"');
    const bot = html.match(/id="tab-bot"[^>]*/)?.[0] ?? "";
    expect(bot).not.toContain("checked");
    expect(bot).not.toContain("disabled");
    expect(html.toLowerCase()).not.toContain("jeeves");

    const gated = renderToStaticMarkup(
      createElement(TabPicker, {
        tabs: defaultTabs(),
        platforms: YOUTUBE_ONLY,
        onToggle: () => undefined,
      }),
    );
    expect(gated).toContain("Channel points stay hidden while Twitch is off.");
    const eventsTab = gated.match(/id="tab-events"[^>]*/)?.[0] ?? "";
    expect(eventsTab).toContain("checked");
    expect(eventsTab).not.toContain("disabled");
    expect(gated).not.toContain('id="tab-actions"');
    expect(gated).not.toContain("Turn them off with Run actions under Settings, Chat.");
    expect(gated).toContain("does not turn Run actions off");
    expect(gated).toContain("Hiding Alerts &amp; sounds does not turn Run actions off.");
  });

  it("puts every hideable tab in a group, with Events first on On stream", () => {
    const placed = GROUPS.flatMap((group) => group.ids);
    for (const tab of DESK_TABS.filter((entry) => !entry.locked)) {
      expect(placed, tab.id).toContain(tab.id);
    }
    const onStream = GROUPS.find((group) => group.id === "on-stream");
    expect(onStream?.ids).toEqual(["events", "overlay", "tts", "ask"]);
    expect(onStream?.ids).not.toContain("redeems");
    expect(onStream?.ids).not.toContain("event-alerts");
    expect(onStream?.ids).not.toContain("actions");
    // Sound timers is a group of Alerts & sounds now, so it left the row with its tab.
    expect(onStream?.ids).not.toContain("sound-timers");
    expect(onStream?.ids).not.toContain("polls");
    // Polls is the dashboard's panel now: it has no group of its own.
    expect(GROUPS.find((group) => group.id === "polls")).toBeUndefined();
    expect(GROUPS.map((group) => group.id)).toEqual(["dashboard", "chat", "on-stream", "bot"]);
    // Stream info has no group either: every group id and tab id still matches a saved list.
    expect(GROUPS.flatMap((group) => group.ids)).not.toContain("stream");
    expect(GROUPS.flatMap((group) => group.ids)).not.toContain("polls");
    expect(GROUPS.flatMap((group) => group.ids)).not.toContain("sound-timers");
    expect(GROUPS.find((group) => group.id === "dashboard")?.ids).toEqual(["dashboard"]);
  });
});

describe("on stream landing", () => {
  const visible = ["events", "overlay", "tts", "ask"];

  it("opens Overlay when nothing is saved, and not the old Channel points page", () => {
    expect(parseNav(undefined)).toBeUndefined();
    expect(parseNav({})).toBeUndefined();
    expect(parseNav({ onStream: "nope" })).toBeUndefined();
    expect(viewForGroup("on-stream", visible, undefined)).toBe("chat");
    expect(viewForGroup("on-stream", visible, {})).toBe("chat");
    expect(viewForGroup("on-stream", visible, undefined)).not.toBe("events");
  });

  it("restores the last On stream page and reads an old Channel points name as Events", () => {
    expect(parseNav({ onStream: "tts" })).toEqual({ onStream: "tts" });
    expect(parseNav({ onStream: "redeems" })).toEqual({ onStream: "events" });
    expect(parseNav({ onStream: "channel-points" })).toEqual({ onStream: "events" });
    // The old Sound timers page is Events now, under both of its old names.
    expect(parseNav({ onStream: "background-sounds" })).toEqual({ onStream: "events" });
    expect(parseNav({ onStream: "sound-timers" })).toEqual({ onStream: "events" });
    expect(parseNav({ onStream: "sound-timers" })).toEqual(parseNav({ onStream: "events" }));
    expect(parseNav({ onStream: "overlay" })).toEqual({ onStream: "chat" });
    expect(viewForGroup("on-stream", visible, { onStream: "tts" })).toBe("tts");
    expect(viewForGroup("on-stream", visible, { onStream: "ask" })).toBe("ask");
    expect(viewForGroup("on-stream", visible, { onStream: "events" })).toBe("events");
    expect(rememberOnStream(undefined, "tts")).toEqual({ onStream: "tts" });
    expect(rememberOnStream({ onStream: "tts" }, "desk")).toEqual({ onStream: "tts" });
    expect(rememberOnStream({ onStream: "tts" }, "tts")).toEqual({ onStream: "tts" });
    expect(navFromPatch({ onStream: "ask" }, undefined)).toEqual({ onStream: "ask" });
    expect(navFromPatch({ onStream: "ask" }, { onStream: "speech" })).toEqual({ onStream: "tts" });
    expect(viewForGroup("on-stream", ["events", "tts", "ask"], undefined)).toBe("events");
    expect(viewForGroup("on-stream", ["events", "overlay", "tts"], { onStream: "ask" })).toBe("chat");
    expect(viewForGroup("on-stream", ["events", "tts"], { onStream: "ask" })).toBe("events");
    expect(viewForGroup("bot", ["bot"], { onStream: "tts" })).toBe("bot");
    // The Stream info group is gone with its tab.
    expect(viewForGroup("channel", ["stream"], undefined)).toBeNull();
  });

  it("keeps a saved page across another settings write and leaves a file without one unchanged", async () => {
    const dir = tempDir();
    writeJson(dir, "settings.json", {
      twitchChannel: "examplechannel",
      platforms: { confirmed: true, enabled: ["twitch"] },
      nav: { onStream: "channel-points" },
      feed: { modLog: false },
    });
    const store = new SettingsStore(dir);
    const loaded = store.load();
    expect(loaded.nav).toEqual({ onStream: "events" });
    expect(loaded.feed.modLog).toBe(false);
    expect(loaded.twitchChannel).toBe("examplechannel");
    const saved = await store.update({ alwaysOnTop: true });
    expect(saved.nav).toEqual({ onStream: "events" });
    expect(saved.alwaysOnTop).toBe(true);
    expect(saved.feed.modLog).toBe(false);
    const file = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as { nav?: { onStream?: string }; feed?: { modLog?: boolean } };
    expect(file.nav).toEqual({ onStream: "events" });
    expect(file.feed?.modLog).toBe(false);

    const fresh = tempDir();
    writeJson(fresh, "settings.json", {
      twitchChannel: "examplechannel",
      platforms: { confirmed: true, enabled: ["twitch"] },
    });
    const before = fs.readFileSync(path.join(fresh, "settings.json"), "utf8");
    expect(new SettingsStore(fresh).load().nav).toBeUndefined();
    expect(fs.readFileSync(path.join(fresh, "settings.json"), "utf8")).toBe(before);
  });
});

describe("desk tabs stay a window choice", () => {
  it("is read by settings storage and not by the bot or the connection runtime", () => {
    const main = sourceFiles("src/main").filter((file) => !file.endsWith(`${path.sep}settings.ts`));
    const bot = sourceFiles("packages/bot/src");
    for (const file of [...main, ...bot]) {
      const text = fs.readFileSync(file, "utf8");
      expect(text, file).not.toContain("desk-tabs");
      expect(text, file).not.toContain("tabInBar");
      expect(text, file).not.toContain("resolveDeskView");
    }
    const ipc = fs.readFileSync("src/main/ipc-args.ts", "utf8");
    expect(ipc).toContain("patch.tabs");
    const runtime = fs.readFileSync("src/main/runtime-bot.ts", "utf8");
    expect(runtime).not.toContain("tabs");
  });
});
