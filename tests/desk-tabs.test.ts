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
  TABS_SUMMARY,
  defaultTabs,
  parseTabs,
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
    expect(DESK_TABS.map((tab) => tab.id)).toEqual(["chat", "redeems", "event-alerts", "sound-timers", "polls", "stream", "overlay", "tts", "ask", "bot", "actions"]);
    expect(tabInBar(defaultTabs(), BOTH, "actions")).toBe(false);
    expect(tabInBar(defaultTabs(), BOTH, "actions", { actions: true })).toBe(true);
    expect(DESK_TABS[0]).toMatchObject({ label: "Chat", view: "desk", locked: true });
    expect(DESK_TABS.find((tab) => tab.id === "redeems")).toMatchObject({ label: "Channel points", view: "redeems", platform: "twitch" });
    expect(DESK_TABS.find((tab) => tab.id === "sound-timers")).toMatchObject({ label: "Background sounds", view: "sound-timers", locked: false });
    expect(DESK_TABS.find((tab) => tab.id === "overlay")).toMatchObject({ label: "Overlay", view: "chat" });
    expect(defaultTabs()).toEqual({ hidden: [] });
    expect(TABS_SUMMARY).toMatch(/Chat and Settings stay/);
    expect(TABS_SUMMARY).toMatch(/does not turn the feature off/);
    expect(tabsPlatformSummary()).toMatch(/Channel points stays hidden while Twitch is off/);
    expect(tabsPlatformSummary()).toMatch(/unless you also hide it here/);
    expect(CHAT_ALWAYS_NOTE).toBe("Chat always shows.");
  });

  it("refuses to hide Chat and drops unknown ids", () => {
    const shown = defaultTabs();
    expect(setTabShown(shown, "chat", false)).toEqual({ hidden: [] });
    expect(setTabShown({ hidden: ["bot"] }, "chat", false)).toEqual({ hidden: ["bot"] });
    expect(tabChosen({ hidden: ["chat", "bot"] }, "chat")).toBe(true);
    expect(tabInBar({ hidden: ["chat"] }, BOTH, "chat")).toBe(true);
    expect(parseTabs({ hidden: ["chat", "bot", "nope", "bot"] })).toEqual({ hidden: ["bot"] });
    expect(parseTabs({ chat: false, bot: false, kick: false })).toEqual({ hidden: ["bot"] });
    expect(parseTabs({ hidden: [], bot: false })).toEqual({ hidden: [] });
    expect(setTabShown(shown, "not-a-tab", false)).toEqual({ hidden: [] });
    const hidden = setTabShown(setTabShown(shown, "bot", false), "tts", false);
    expect(hidden).toEqual({ hidden: ["tts", "bot"] });
    expect(setTabShown(hidden, "tts", true)).toEqual({ hidden: ["bot"] });
    expect(shown).toEqual({ hidden: [] });
  });

  it("treats a missing or broken value as every tab shown", () => {
    for (const value of [undefined, null, [], "bot", 7, {}, { hidden: "bot" }, { hidden: [1, false] }]) {
      expect(parseTabs(value)).toEqual({ hidden: [] });
    }
    expect(tabsFromPatch({ hidden: ["stream"] }, undefined)).toEqual({ hidden: ["stream"] });
    expect(tabsFromPatch({ hidden: ["chat", "stream"] }, undefined)).toEqual({ hidden: ["stream"] });
    expect(tabsFromPatch({ hidden: ["bot"] }, { hidden: ["overlay"] })).toEqual({ hidden: ["overlay"] });
  });

  it("keeps a user-hidden tab hidden across the platform picker, and leaves the saved list alone", () => {
    const chosen: TabSettings = { hidden: [] };
    expect(tabInBar(chosen, BOTH, "redeems")).toBe(true);
    expect(tabInBar(chosen, YOUTUBE_ONLY, "redeems")).toBe(false);
    expect(tabChosen(chosen, "redeems")).toBe(true);
    expect(chosen.hidden).toEqual([]);
    expect(platformGateNote(DESK_TABS.find((tab) => tab.id === "redeems")!, chosen, YOUTUBE_ONLY)).toBe("Hidden while Twitch is off.");
    expect(platformGateNote(DESK_TABS.find((tab) => tab.id === "redeems")!, chosen, BOTH)).toBe("");

    const hidden: TabSettings = { hidden: ["redeems"] };
    expect(tabInBar(hidden, YOUTUBE_ONLY, "redeems")).toBe(false);
    expect(tabInBar(hidden, TWITCH_ONLY, "redeems")).toBe(false);
    expect(tabInBar(hidden, BOTH, "redeems")).toBe(false);
    expect(platformGateNote(DESK_TABS.find((tab) => tab.id === "redeems")!, hidden, YOUTUBE_ONLY)).toBe("Stays hidden after Twitch is turned back on.");
    expect(tabInBar(hidden, YOUTUBE_ONLY, "bot")).toBe(true);
    expect(tabInBar(hidden, YOUTUBE_ONLY, "stream")).toBe(true);
  });

  it("falls back to Chat when the open tab is hidden or its platform is off", () => {
    expect(resolveDeskView("bot", { hidden: ["bot"] }, BOTH)).toBe("desk");
    expect(resolveDeskView("tts", { hidden: [] }, BOTH)).toBe("tts");
    expect(resolveDeskView("chat", { hidden: ["overlay"] }, BOTH)).toBe("desk");
    expect(resolveDeskView("redeems", { hidden: [] }, YOUTUBE_ONLY)).toBe("desk");
    expect(resolveDeskView("redeems", { hidden: ["redeems"] }, BOTH)).toBe("desk");
    expect(resolveDeskView("redeems", { hidden: [] }, BOTH)).toBe("redeems");
    expect(resolveDeskView("desk", { hidden: ["chat", "bot"] }, BOTH)).toBe("desk");
    expect(resolveDeskView("settings", { hidden: ["bot", "tts", "stream", "overlay", "redeems"] }, YOUTUBE_ONLY)).toBe("settings");
    expect(resolveDeskView("nope", { hidden: [] }, BOTH)).toBe("desk");
    expect(resolveDeskView("polls", { hidden: [] }, BOTH)).toBe("polls");
    expect(resolveDeskView("polls", { hidden: ["polls"] }, BOTH)).toBe("desk");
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
      tabs: { chat: false, stream: false, overlay: true },
    });
    expect(new SettingsStore(dir).load().tabs).toEqual({ hidden: ["stream"] });
  });
});

const AUTH: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false };
const STATUS: ConnectionStatus = {
  twitch: { state: "idle", detail: "" },
  youtube: { state: "idle", detail: "" },
  kick: { state: "idle", detail: "Kick is off." },
  overlay: overlayEndpoint(false, "127.0.0.1", 4777),
};

describe("desk tab window", () => {
  it("shows Chat first and marks it active while the live chat is open", () => {
    const html = renderToStaticMarkup(
      createElement(DeskTabs, { view: "desk", tabs: defaultTabs(), platforms: BOTH, onOpen: () => undefined, onHide: () => undefined }),
    );
    expect(html.indexOf('data-testid="desk-tab-chat"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-testid="desk-tab-chat"')).toBeLessThan(html.indexOf('data-testid="desk-tab-polls"'));
    expect(html.indexOf('data-testid="desk-tab-polls"')).toBeLessThan(html.indexOf('data-testid="desk-group-on-stream"'));
    expect(html).toMatch(/data-testid="desk-tab-chat"[^>]*class="text-button on"/);
    expect(html).toContain(">Chat<");
    expect(html).toContain(">Polls<");
    expect(html).toContain(">On stream<");
    expect(html).toContain(">Bot<");
    expect(html).toContain(">Channel<");
    expect(html).toContain('data-testid="desk-tab-bot"');
    expect(html).toContain('data-testid="desk-tab-stream"');
    expect(html).not.toContain('data-testid="desk-tab-redeems"');
    expect(html).not.toContain('data-testid="desk-sub"');
    expect(html).not.toContain("Right-click to hide");
    expect(html).not.toContain("Hide tab");
    expect(html.toLowerCase()).not.toContain("jeeves");
    const open = renderToStaticMarkup(
      createElement(DeskTabs, { view: "redeems", tabs: defaultTabs(), platforms: BOTH, onOpen: () => undefined, onHide: () => undefined }),
    );
    expect(open).toContain('data-testid="desk-sub"');
    expect(open.indexOf('data-testid="desk-group-on-stream"')).toBeLessThan(open.indexOf('data-testid="desk-sub"'));
    expect(open.indexOf('data-testid="desk-sub"')).toBeLessThan(open.indexOf('data-testid="desk-tab-redeems"'));
    expect(open).toContain('data-testid="desk-tab-redeems"');
    expect(open).toContain("Channel points");
    expect(open).toContain("Alerts");
    expect(open).toContain("Background sounds");
    expect(open).not.toContain('data-testid="desk-tab-polls" class="text-button on"');
    expect(open.slice(open.indexOf('data-testid="desk-sub"'))).not.toContain(">Polls<");
    expect(open).toContain("Overlay");
    expect(open).toContain("Speech");
    expect(open.indexOf('data-testid="desk-tab-redeems"')).toBeLessThan(open.indexOf('data-testid="desk-tab-event-alerts"'));
    expect(open.indexOf('data-testid="desk-tab-event-alerts"')).toBeLessThan(open.indexOf('data-testid="desk-tab-sound-timers"'));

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
    expect(settings).not.toMatch(/data-testid="desk-tab-stream"[^>]*class="text-button on"/);

    const polls = renderToStaticMarkup(
      createElement(DeskTabs, { view: "polls", tabs: defaultTabs(), platforms: BOTH, onOpen: () => undefined, onHide: () => undefined }),
    );
    expect(polls).toMatch(/data-testid="desk-tab-polls"[^>]*class="text-button on"/);
    expect(polls).not.toContain('data-testid="desk-sub"');
  });

  it("drops a hidden panel, and drops Redeems while Twitch is off without forgetting the checkbox", () => {
    const hidden = renderToStaticMarkup(
      createElement(DeskTabs, {
        view: "redeems",
        tabs: { hidden: ["tts", "bot", "sound-timers"] },
        platforms: BOTH,
        onOpen: () => undefined,
        onHide: () => undefined,
      }),
    );
    expect(hidden).not.toContain('data-testid="desk-tab-tts"');
    expect(hidden).not.toContain('data-testid="desk-tab-bot"');
    expect(hidden).not.toContain('data-testid="desk-tab-sound-timers"');
    expect(hidden).toContain('data-testid="desk-tab-redeems"');
    expect(hidden).toContain('data-testid="desk-tab-stream"');
    expect(hidden).toContain('data-testid="desk-tab-chat"');
    expect(hidden).toContain('data-testid="desk-tab-overlay"');
    expect(hidden).not.toContain(">Bot<");

    const youtube = renderToStaticMarkup(
      createElement(DeskTabs, { view: "desk", tabs: defaultTabs(), platforms: YOUTUBE_ONLY, onOpen: () => undefined, onHide: () => undefined }),
    );
    expect(youtube).not.toContain('data-testid="desk-tab-redeems"');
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
    const more = html.slice(html.indexOf('data-testid="settings-section-advanced"'));
    expect(more).toContain('data-testid="settings-block-tabs"');
    expect(more).toContain(">Panels</h4>");
    expect(html).not.toContain('id="settings-tabs-title"');
    expect(html).toContain(TABS_SUMMARY);
    expect(html).not.toContain(tabsPlatformSummary());
    expect(html).toContain(CHAT_ALWAYS_NOTE);
    expect(html).toMatch(/id="tab-chat"[^>]*checked/);
    expect(html).toMatch(/id="tab-chat"[^>]*disabled/);
    expect(html).toContain('id="tab-redeems"');
    expect(html).toContain('id="tab-event-alerts"');
    expect(html).toContain(">Alerts<");
    const alerts = html.match(/id="tab-event-alerts"[^>]*/)?.[0] ?? "";
    expect(alerts).toContain("checked");
    expect(alerts).not.toContain("disabled");
    expect(html).toContain('id="tab-sound-timers"');
    expect(html).toContain("Background sounds");
    expect(html).toContain('id="tab-stream"');
    expect(html).toContain(">Channel<");
    expect(html).not.toContain("Stream info");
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
    expect(gated).toContain("Hidden while Twitch is off.");
    const redeems = gated.match(/id="tab-redeems"[^>]*/)?.[0] ?? "";
    expect(redeems).toContain("checked");
    expect(redeems).not.toContain("disabled");
    expect(gated).not.toContain('id="tab-actions"');

    const shown = renderToStaticMarkup(
      createElement(TabPicker, {
        tabs: defaultTabs(),
        platforms: BOTH,
        actionsEnabled: true,
        onToggle: () => undefined,
      }),
    );
    expect(shown).toContain('id="tab-actions"');
    expect(shown).toContain("Hiding this does not stop them.");
    expect(shown).toContain("Turn them off with Run actions under Settings, Chat.");
    expect(shown).not.toContain("under Alerts");
    expect(shown).not.toContain("Alerts tab");
    expect(shown).toContain('id="tab-event-alerts"');
    expect(shown).toContain(">Alerts<");
  });

  it("puts every hideable tab in a group, with Alerts after Channel points", () => {
    const placed = GROUPS.flatMap((group) => group.ids);
    for (const tab of DESK_TABS.filter((entry) => !entry.locked)) {
      expect(placed, tab.id).toContain(tab.id);
    }
    const onStream = GROUPS.find((group) => group.id === "on-stream");
    expect(onStream?.ids.slice(0, 3)).toEqual(["redeems", "event-alerts", "sound-timers"]);
    expect(onStream?.ids).not.toContain("polls");
    expect(GROUPS.find((group) => group.id === "polls")?.ids).toEqual(["polls"]);
    expect(GROUPS.map((group) => group.id)).toEqual(["chat", "polls", "on-stream", "bot", "channel"]);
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
