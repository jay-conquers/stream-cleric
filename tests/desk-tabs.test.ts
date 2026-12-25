import fs from "node:fs";
import path from "node:path";
import { tempDir as makeTemp, writeJson } from "./helpers/tmp";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsStore } from "../src/main/settings";
import { DeskTabs, GROUPS } from "../src/renderer/components/DeskTabs";
import { SettingsView } from "../src/renderer/components/SettingsView";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { AuthState, ConnectionStatus } from "../src/shared/types";
import {
  DESK_TABS,
  EVENTS_FILTERS,
  eventsPaneFromView,
  navFromPatch,
  parseNav,
  rememberOnStream,
  viewForGroup,
  platformGateNote,
  resolveDeskView,
  tabInBar,
  voiceTabFromView,
  type DeskTab,
  type DeskView,
  type VoiceTab,
  VOICE_TABS,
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

/** The top bar as the desk renders it. */
function bar(view: DeskView, platforms: PlatformSelection = BOTH): string {
  return renderToStaticMarkup(createElement(DeskTabs, { view, platforms, onOpen: () => undefined }));
}

describe("desk tab rules", () => {
  it("lists Chat first and locks it, then the other panels", () => {
    expect(DESK_TABS.map((tab) => tab.id)).toEqual(["chat", "dashboard", "events", "overlay", "voice", "bot", "highlights"]);
    expect(DESK_TABS.find((tab) => tab.id === "dashboard")).toMatchObject({ label: "Dashboard", view: "dashboard", locked: false });
    expect(tabInBar(BOTH, "events")).toBe(true);
    expect(DESK_TABS[0]).toMatchObject({ label: "Chat", view: "desk", locked: true });
    // The Events tab is the merged page. Its id and view keep the saved names.
    expect(DESK_TABS.find((tab) => tab.id === "events")).toMatchObject({ label: "Alerts & Rewards", view: "events", locked: false });
    // Speech and Ask are the two tabs of Voice now: neither is a tab or a view of its own.
    expect(DESK_TABS.find((tab) => tab.id === "voice")).toMatchObject({ label: "Voice", view: "voice", locked: false });
    expect(DESK_TABS.some((tab) => tab.id === "tts" || tab.id === "ask")).toBe(false);
    expect(DESK_TABS.map((tab) => tab.view)).not.toContain("tts");
    expect(DESK_TABS.map((tab) => tab.view)).not.toContain("ask");
    expect(VOICE_TABS.map((tab) => tab.id)).toEqual(["speech", "ask"]);
    expect(VOICE_TABS.map((tab) => tab.label)).toEqual(["Speech", "Ask"]);
    // Sound timers is a group of Alerts & Rewards now: it has no tab of its own.
    expect(DESK_TABS.some((tab) => tab.id === "sound-timers")).toBe(false);
    expect(DESK_TABS.map((tab) => tab.view)).not.toContain("sound-timers");
    // The chips are the four groups, Alerts first. The old "All" chip is gone.
    expect(EVENTS_FILTERS.map((item) => item.id)).toEqual(["alerts", "channel-points", "actions", "sound-timers"]);
    expect(EVENTS_FILTERS.find((item) => item.id === "sound-timers")).toMatchObject({ label: "Sound timers" });
    expect(EVENTS_FILTERS.map((item) => item.id as string)).not.toContain("all");
    // Stream info is the dashboard's panel now: it has no tab of its own.
    expect(DESK_TABS.some((tab) => tab.id === "stream")).toBe(false);
    expect(DESK_TABS.map((tab) => tab.view)).not.toContain("stream");
    // Polls is the dashboard's panel now too: it has no tab of its own either.
    expect(DESK_TABS.some((tab) => tab.id === "polls")).toBe(false);
    expect(DESK_TABS.map((tab) => tab.view)).not.toContain("polls");
    expect(DESK_TABS.find((tab) => tab.id === "overlay")).toMatchObject({ label: "Overlay", view: "chat" });
    expect(eventsPaneFromView("event-alerts")).toBe("alerts");
    expect(eventsPaneFromView("redeems")).toBe("channel-points");
    expect(eventsPaneFromView("actions")).toBe("actions");
    expect(eventsPaneFromView("channel-points")).toBe("channel-points");
    expect(eventsPaneFromView("alerts")).toBe("alerts");
    // The old Sound timers page is a group of the same page now.
    expect(eventsPaneFromView("sound-timers")).toBe("sound-timers");
    expect(eventsPaneFromView("background-sounds")).toBe("sound-timers");
    expect(eventsPaneFromView("events")).toBeNull();
    // The retired "All" view lands on Alerts, the page's default group.
    expect(eventsPaneFromView("all")).toBe("alerts");
  });

  it("has a button for every panel, and none for a name that is not one", () => {
    for (const tab of DESK_TABS) {
      expect(tabInBar(BOTH, tab.id), tab.id).toBe(true);
      expect(tabInBar(YOUTUBE_ONLY, tab.id), tab.id).toBe(true);
    }
    // Chat is locked: it is the main panel.
    expect(tabInBar(BOTH, "chat")).toBe(true);
    // Settings is the gear, not a panel. The retired tabs have no button.
    for (const id of ["settings", "nope", "", "stream", "polls", "sound-timers", "redeems", "actions", "tts", "ask"]) {
      expect(tabInBar(BOTH, id), id).toBe(false);
      expect(tabInBar(YOUTUBE_ONLY, id), id).toBe(false);
    }
  });

  it("still shows Events while Twitch is off", () => {
    // Channel points inside Events stays off while Twitch is off. That is the page's
    // own check. No panel is tied to a platform, so the picker hides no tab.
    expect(DESK_TABS.filter((tab) => tab.platform)).toEqual([]);
    for (const platforms of [BOTH, YOUTUBE_ONLY, TWITCH_ONLY, undefined]) {
      for (const tab of DESK_TABS) {
        expect(tabInBar(platforms, tab.id), `${tab.id} with ${platforms?.enabled.join("+") ?? "no saved choice"}`).toBe(true);
      }
    }
    expect(resolveDeskView("events", YOUTUBE_ONLY)).toBe("events");
    expect(resolveDeskView("redeems", YOUTUBE_ONLY)).toBe("events");
  });

  it("keeps a panel out of the bar while its platform is off", () => {
    // No panel is tied to a platform today. Borrow two for this check, then put them back.
    const borrowed = [DESK_TABS.find((tab) => tab.id === "bot")!, DESK_TABS.find((tab) => tab.id === "dashboard")!];
    const gates = borrowed.map((tab) => tab.platform);
    for (const tab of borrowed) tab.platform = "twitch";
    try {
      for (const tab of borrowed) {
        expect(tabInBar(BOTH, tab.id), tab.id).toBe(true);
        expect(tabInBar(TWITCH_ONLY, tab.id), tab.id).toBe(true);
        expect(tabInBar(YOUTUBE_ONLY, tab.id), tab.id).toBe(false);
        // With no saved choice, Twitch is the one platform on, as on a new install.
        expect(tabInBar(undefined, tab.id), tab.id).toBe(true);
        expect(resolveDeskView(tab.view, BOTH), tab.id).toBe(tab.view);
        expect(resolveDeskView(tab.view, YOUTUBE_ONLY), tab.id).toBe("desk");
        // The note names the platform and nothing else.
        expect(platformGateNote(tab, YOUTUBE_ONLY), tab.id).toBe("Hidden while Twitch is off.");
        expect(platformGateNote(tab, TWITCH_ONLY), tab.id).toBe("");
        expect(platformGateNote(tab, BOTH), tab.id).toBe("");
      }
      // The old Stream info and Polls names open the dashboard, so they follow it.
      for (const name of ["stream", "polls"]) {
        expect(resolveDeskView(name, BOTH), name).toBe("dashboard");
        expect(resolveDeskView(name, YOUTUBE_ONLY), name).toBe("desk");
      }
      // A platform choice changes only the gated panels.
      expect(tabInBar(YOUTUBE_ONLY, "voice")).toBe(true);
      expect(tabInBar(YOUTUBE_ONLY, "chat")).toBe(true);
      const off = bar("desk", YOUTUBE_ONLY);
      expect(off).not.toContain('data-testid="desk-tab-bot"');
      expect(off).not.toContain('data-testid="desk-tab-dashboard"');
      expect(off).toContain('data-testid="desk-tab-chat"');
      const on = bar("desk", BOTH);
      expect(on).toContain('data-testid="desk-tab-bot"');
      expect(on).toContain('data-testid="desk-tab-dashboard"');
    } finally {
      for (const [index, tab] of borrowed.entries()) tab.platform = gates[index];
    }
    expect(tabInBar(YOUTUBE_ONLY, "bot")).toBe(true);
    expect(tabInBar(YOUTUBE_ONLY, "dashboard")).toBe(true);
  });

  it("notes a platform gate only while that platform is off", () => {
    const gated: DeskTab = { id: "gated", label: "Gated", view: "events", locked: false, platform: "youtube" };
    expect(platformGateNote(gated, BOTH)).toBe("");
    expect(platformGateNote(gated, YOUTUBE_ONLY)).toBe("");
    // With no saved choice only Twitch is on.
    expect(platformGateNote(gated, undefined)).toBe("Hidden while YouTube is off.");
    expect(platformGateNote(gated, TWITCH_ONLY)).toBe("Hidden while YouTube is off.");
    const open: DeskTab = { id: "open", label: "Open", view: "voice", locked: false };
    expect(platformGateNote(open, YOUTUBE_ONLY)).toBe("");
    expect(platformGateNote(open, undefined)).toBe("");
  });

  it("falls back to Chat for a name that is not an open panel", () => {
    expect(resolveDeskView("bot", BOTH)).toBe("bot");
    expect(resolveDeskView("voice", BOTH)).toBe("voice");
    // The overlay page is the Chat panel's second view.
    expect(resolveDeskView("chat", BOTH)).toBe("chat");
    expect(resolveDeskView("desk", BOTH)).toBe("desk");
    expect(resolveDeskView("events", YOUTUBE_ONLY)).toBe("events");
    expect(resolveDeskView("redeems", YOUTUBE_ONLY)).toBe("events");
    expect(resolveDeskView("event-alerts", BOTH)).toBe("events");
    expect(resolveDeskView("actions", BOTH)).toBe("events");
    expect(resolveDeskView("settings", YOUTUBE_ONLY)).toBe("settings");
    expect(resolveDeskView("nope", BOTH)).toBe("desk");
    expect(resolveDeskView("", BOTH)).toBe("desk");
    // Polls is a dashboard panel now, so its old name opens the dashboard.
    expect(resolveDeskView("polls", BOTH)).toBe("dashboard");
    expect(resolveDeskView("dashboard", BOTH)).toBe("dashboard");
  });

  it("opens the dashboard for the old Stream info page name", () => {
    // Stream info is a panel on the dashboard now, so a stale link to its page lands there.
    expect(resolveDeskView("stream", BOTH)).toBe("dashboard");
    expect(resolveDeskView("stream", YOUTUBE_ONLY)).toBe("dashboard");
  });

  it("opens the dashboard for the old Polls page name", () => {
    // Polls is a panel on the dashboard now, so a stale link to its page lands there.
    expect(resolveDeskView("polls", BOTH)).toBe("dashboard");
    expect(resolveDeskView("polls", YOUTUBE_ONLY)).toBe("dashboard");
  });

  it("opens Events for the old Sound timers page name", () => {
    // Sound timers is a group of Alerts & Rewards now, so a stale link to its page lands there.
    expect(resolveDeskView("sound-timers", BOTH)).toBe("events");
    expect(resolveDeskView("sound-timers", YOUTUBE_ONLY)).toBe("events");
    expect(resolveDeskView("background-sounds", BOTH)).toBe("events");
  });

  it("lands a saved or linked \"all\" view on Events, on the Alerts group", () => {
    // A saved view name (or an old link) that asked for every group resolves to
    // the page's default group now: Alerts. Nothing errors or goes blank.
    for (const platforms of [BOTH, YOUTUBE_ONLY, TWITCH_ONLY, undefined]) {
      expect(resolveDeskView("all", platforms), platforms?.enabled.join("+") ?? "new install").toBe("events");
    }
    expect(eventsPaneFromView("all")).toBe("alerts");
    expect(eventsPaneFromView("events")).toBeNull();
  });

  it("opens Voice for the old Speech and Ask page names, on the tab each one was", () => {
    // Speech and Ask are tabs of Voice now, so a stale link to either page lands on Voice.
    for (const platforms of [BOTH, YOUTUBE_ONLY, TWITCH_ONLY, undefined]) {
      expect(resolveDeskView("tts", platforms), "tts").toBe("voice");
      expect(resolveDeskView("speech", platforms), "speech").toBe("voice");
      expect(resolveDeskView("ask", platforms), "ask").toBe("voice");
      expect(resolveDeskView("voice", platforms), "voice").toBe("voice");
    }
    // The old Speech names are the Speech tab, and Ask is the Ask tab. `voice` names no tab.
    expect(voiceTabFromView("tts")).toBe("speech");
    expect(voiceTabFromView("speech")).toBe("speech");
    expect(voiceTabFromView("ask")).toBe("ask");
    expect(voiceTabFromView("voice")).toBeNull();
    expect(voiceTabFromView("events")).toBeNull();
    expect(voiceTabFromView("constructor")).toBeNull();
    const tabs: VoiceTab[] = ["speech", "ask"];
    expect(tabs).toEqual(VOICE_TABS.map((tab) => tab.id));
  });
});

describe("desk tab storage", () => {
  it("saves no panel list for a fresh install, and leaves an older file without one as it is", () => {
    const fresh = tempDir();
    const loaded = new SettingsStore(fresh).load();
    expect(loaded).not.toHaveProperty("tabs");
    expect(fs.existsSync(path.join(fresh, "settings.json"))).toBe(false);

    const upgraded = tempDir();
    const older = { twitchChannel: "examplechannel", youtubeChannelId: "UCexamplechannel00000001", platforms: { confirmed: true, enabled: ["twitch", "youtube"] } };
    writeJson(upgraded, "settings.json", older);
    const before = fs.readFileSync(path.join(upgraded, "settings.json"), "utf8");
    const migrated = new SettingsStore(upgraded).load();
    expect(migrated).not.toHaveProperty("tabs");
    expect(migrated.platforms).toEqual({ confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false });
    expect(fs.readFileSync(path.join(upgraded, "settings.json"), "utf8")).toBe(before);
  });

  it("leaves platforms, logins, and other settings in place across saves", async () => {
    const dir = tempDir();
    writeJson(dir, "settings.json", {
      twitchChannel: "examplechannel",
      youtubeChannelId: "UCexamplechannel00000001",
      platforms: { confirmed: true, enabled: ["twitch", "youtube"] },
    });
    writeJson(dir, "tokens.json", { accessToken: "desk-access", login: "examplechannel" });
    writeJson(dir, "youtube-tokens.json", { accessToken: "ya29.token", channelId: "UCexamplechannel00000001" });
    const store = new SettingsStore(dir);
    const saved = await store.update({ alwaysOnTop: true });
    expect(saved.alwaysOnTop).toBe(true);
    expect(saved.platforms).toEqual({ confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false });
    expect(saved.twitchChannel).toBe("examplechannel");
    expect(saved.youtubeChannelId).toBe("UCexamplechannel00000001");
    const file = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(file.alwaysOnTop).toBe(true);
    expect(file).not.toHaveProperty("tabs");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "tokens.json"), "utf8")).login).toBe("examplechannel");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "youtube-tokens.json"), "utf8")).accessToken).toBe("ya29.token");

    const platforms = await store.update({ platforms: { confirmed: true, enabled: ["youtube"] } });
    expect(platforms.alwaysOnTop).toBe(true);
    expect(platforms.platforms).toEqual({ confirmed: true, enabled: ["youtube"], kickAcknowledged: false });
    expect(platforms).not.toHaveProperty("tabs");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "tokens.json"), "utf8")).login).toBe("examplechannel");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "youtube-tokens.json"), "utf8")).accessToken).toBe("ya29.token");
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
    const html = bar("desk");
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
    const open = bar("events");
    expect(open).toContain('data-testid="desk-sub"');
    expect(open.indexOf('data-testid="desk-group-on-stream"')).toBeLessThan(open.indexOf('data-testid="desk-sub"'));
    expect(open.indexOf('data-testid="desk-sub"')).toBeLessThan(open.indexOf('data-testid="desk-tab-events"'));
    expect(open).toContain('data-testid="desk-tab-events"');
    // The Events tab is the merged Alerts & Rewards page, first on the On stream row.
    expect(open).toContain("Alerts &amp; Rewards");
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
    // Voice is one tab where Speech and Ask used to sit. Neither is on the row now.
    expect(open).toContain("Voice");
    expect(open).not.toContain(">Speech<");
    expect(open).not.toContain(">Ask<");
    expect(open).not.toContain('data-testid="desk-tab-tts"');
    expect(open).not.toContain('data-testid="desk-tab-ask"');
    expect(open).toContain('data-testid="desk-tab-voice"');
    expect(open.indexOf('data-testid="desk-tab-events"')).toBeLessThan(open.indexOf('data-testid="desk-tab-overlay"'));
    expect(open.indexOf('data-testid="desk-tab-overlay"')).toBeLessThan(open.indexOf('data-testid="desk-tab-voice"'));

    const elsewhere = bar("voice");
    expect(elsewhere).toMatch(/data-testid="desk-tab-chat"[^>]*class="text-button"/);
    expect(elsewhere).toMatch(/data-testid="desk-tab-voice"[^>]*class="text-button on"/);
    expect(elsewhere).not.toMatch(/data-testid="desk-tab-chat"[^>]*class="text-button on"/);

    const settings = bar("settings");
    expect(settings).toMatch(/data-testid="desk-tab-chat"[^>]*class="text-button"/);
    expect(settings).not.toMatch(/data-testid="desk-tab-chat"[^>]*class="text-button on"/);
    expect(settings).not.toMatch(/data-testid="desk-tab-bot"[^>]*class="text-button on"/);
    expect(settings).not.toMatch(/data-testid="desk-tab-dashboard"[^>]*class="text-button on"/);

    // Polls is the dashboard's panel now: opening it is opening the dashboard,
    // which lights that tab and shows no second row.
    const dashboard = bar("dashboard");
    expect(dashboard).toMatch(/data-testid="desk-tab-dashboard"[^>]*class="text-button on"/);
    expect(dashboard).not.toContain('data-testid="desk-sub"');
    expect(dashboard).not.toContain('data-testid="desk-tab-polls"');
  });

  it("has the same buttons whichever platform is on", () => {
    // On stream is one button on the main row. Its pages sit on the row under it,
    // which only shows while that group is open.
    const youtube = bar("desk", YOUTUBE_ONLY);
    expect(youtube).toBe(bar("desk"));
    expect(youtube).not.toContain('data-testid="desk-tab-events"');
    expect(youtube).toContain('data-testid="desk-group-on-stream"');
    expect(youtube).toContain('data-testid="desk-tab-chat"');
    expect(youtube).toContain('data-testid="desk-tab-bot"');
    expect(bar("events", YOUTUBE_ONLY)).toContain('data-testid="desk-tab-events"');
  });

  it("has no list of panels in Settings", async () => {
    const dir = tempDir();
    const store = new SettingsStore(dir);
    const settings = await store.update({
      platforms: { confirmed: true, enabled: ["twitch", "youtube"] },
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
    expect(more).not.toContain('data-testid="settings-block-tabs"');
    expect(html).not.toContain('data-testid="tab-picker"');
    expect(html).not.toContain('data-setting="tabs"');
    expect(html).not.toContain("Panels");
    expect(html).not.toContain('id="tab-chat"');
    expect(html).not.toContain('id="tab-bot"');
    expect(html).not.toContain("Chat always shows.");
    expect(html).not.toContain('id="settings-tabs-title"');
    // App itself is still there.
    expect(more).toContain('data-setting="appearance"');
    expect(html).not.toContain('id="tab-sound-timers"');
  });

  it("puts every panel in a group, with Events first on On stream", () => {
    const placed = GROUPS.flatMap((group) => group.ids);
    for (const tab of DESK_TABS.filter((entry) => !entry.locked)) {
      expect(placed, tab.id).toContain(tab.id);
    }
    const onStream = GROUPS.find((group) => group.id === "on-stream");
    expect(onStream?.ids).toEqual(["events", "overlay", "voice"]);
    expect(onStream?.ids).not.toContain("redeems");
    expect(onStream?.ids).not.toContain("event-alerts");
    expect(onStream?.ids).not.toContain("actions");
    // Sound timers is a group of Alerts & Rewards now, so it left the row with its tab.
    expect(onStream?.ids).not.toContain("sound-timers");
    expect(onStream?.ids).not.toContain("polls");
    // Speech and Ask are tabs of Voice, so neither is on the row as a tab of its own.
    expect(onStream?.ids).not.toContain("tts");
    expect(onStream?.ids).not.toContain("ask");
    // Polls is the dashboard's panel now: it has no group of its own.
    expect(GROUPS.find((group) => group.id === "polls")).toBeUndefined();
    expect(GROUPS.map((group) => group.id)).toEqual(["dashboard", "chat", "on-stream", "highlights", "bot"]);
    // Stream info has no group either: every group id and tab id still matches a legacy list.
    expect(GROUPS.flatMap((group) => group.ids)).not.toContain("stream");
    expect(GROUPS.flatMap((group) => group.ids)).not.toContain("polls");
    expect(GROUPS.flatMap((group) => group.ids)).not.toContain("sound-timers");
    expect(GROUPS.find((group) => group.id === "dashboard")?.ids).toEqual(["dashboard"]);
  });
});

describe("on stream landing", () => {
  const visible = ["events", "overlay", "voice"];

  it("opens Overlay when nothing is saved, and not the old Channel points page", () => {
    expect(parseNav(undefined)).toBeUndefined();
    expect(parseNav({})).toBeUndefined();
    expect(parseNav({ onStream: "nope" })).toBeUndefined();
    expect(viewForGroup("on-stream", visible, undefined)).toBe("chat");
    expect(viewForGroup("on-stream", visible, {})).toBe("chat");
    expect(viewForGroup("on-stream", visible, undefined)).not.toBe("events");
  });

  it("restores the last On stream page and reads an old Channel points name as Events", () => {
    expect(parseNav({ onStream: "redeems" })).toEqual({ onStream: "events" });
    expect(parseNav({ onStream: "channel-points" })).toEqual({ onStream: "events" });
    // The old Sound timers page is Events now, under both of its old names.
    expect(parseNav({ onStream: "background-sounds" })).toEqual({ onStream: "events" });
    expect(parseNav({ onStream: "sound-timers" })).toEqual({ onStream: "events" });
    expect(parseNav({ onStream: "sound-timers" })).toEqual(parseNav({ onStream: "events" }));
    expect(parseNav({ onStream: "overlay" })).toEqual({ onStream: "chat" });
    // A saved Speech or Ask page is Voice now, and the tab it was stays remembered.
    expect(parseNav({ onStream: "tts" })).toEqual({ onStream: "voice", voiceTab: "speech" });
    expect(parseNav({ onStream: "ask" })).toEqual({ onStream: "voice", voiceTab: "ask" });
    expect(viewForGroup("on-stream", visible, { onStream: "voice" })).toBe("voice");
    expect(viewForGroup("on-stream", visible, { onStream: "voice", voiceTab: "ask" })).toBe("voice");
    expect(viewForGroup("on-stream", visible, { onStream: "events" })).toBe("events");
    expect(rememberOnStream(undefined, "voice")).toEqual({ onStream: "voice" });
    expect(rememberOnStream({ onStream: "voice" }, "desk")).toEqual({ onStream: "voice" });
    expect(rememberOnStream({ onStream: "voice" }, "voice")).toEqual({ onStream: "voice" });
    expect(navFromPatch({ onStream: "voice", voiceTab: "ask" }, undefined)).toEqual({ onStream: "voice", voiceTab: "ask" });
    expect(navFromPatch({ onStream: "voice", voiceTab: "ask" }, { onStream: "speech" })).toEqual({ onStream: "voice", voiceTab: "speech" });
    expect(viewForGroup("on-stream", ["events", "voice"], undefined)).toBe("events");
    // The rule reads the page as the file loads it: a saved Ask page is Voice on the Ask tab.
    expect(viewForGroup("on-stream", ["events", "overlay", "voice"], parseNav({ onStream: "ask" }))).toBe("voice");
    expect(viewForGroup("on-stream", ["events"], parseNav({ onStream: "ask" }))).toBe("events");
    expect(viewForGroup("bot", ["bot"], { onStream: "voice" })).toBe("bot");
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
    // No patch carries a panel list, and nothing in the runtime reads one.
    const ipc = fs.readFileSync("src/main/ipc-args.ts", "utf8");
    expect(ipc).not.toContain("patch.tabs");
    const runtime = fs.readFileSync("src/main/runtime-bot.ts", "utf8");
    expect(runtime).not.toContain("tabs");
  });
});
