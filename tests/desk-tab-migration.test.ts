// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsStore } from "../src/main/settings";
import { App } from "../src/renderer/App";
import { DeskTabs } from "../src/renderer/components/DeskTabs";
import { SettingsView } from "../src/renderer/components/SettingsView";
import {
  DESK_TABS,
  parseLegacyTabs,
  resolveDeskView,
  resolveLegacyNav,
  tabInBar,
} from "../src/shared/desk-tabs";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import { flushDurableWrites } from "../src/shared/durable-write";
import { defaultOptionalNotices } from "../src/shared/optional-counts";
import { overlayEndpoint } from "../src/shared/overlay-address";
import { emptyTwitchPinState } from "../src/shared/twitch-pins";
import type { StreamClericApi, SettingsPatch } from "../src/shared/api";
import type { AppEvent, AppSnapshot, AuthState, ConnectionStatus, Settings } from "../src/shared/types";
import type { PlatformSelection } from "../src/shared/platform/selection";
import { tempDir as makeTemp, writeJson } from "./helpers/tmp";

/**
 * Tab show/hide is retired. Every panel shows; a panel whose platform is off is
 * the platform picker's business, not a saved list's. A settings file from an
 * older build may still carry `tabs`. These pin what a load does with it: the
 * file loads, the list is read once to resolve the remembered On stream page
 * off a panel that list had hidden, and the key is gone after the next save.
 */

const BOTH: PlatformSelection = { confirmed: true, enabled: ["twitch", "youtube"] };
const YOUTUBE_ONLY: PlatformSelection = { confirmed: true, enabled: ["youtube"] };

const tempDir = () => makeTemp("cleric-tab-migration-");

function settingsFile(dir: string): string {
  return path.join(dir, "settings.json");
}

function savedFile(dir: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(settingsFile(dir), "utf8")) as Record<string, unknown>;
}

interface LegacyFile {
  dir: string;
  store: SettingsStore;
  loaded: Settings;
  /** The file as it was written. A load only reads. */
  before: string;
}

/** A settings file from an older build: a `tabs` value, and whatever else it saved. */
function loadLegacy(tabs: unknown, extra: Record<string, unknown> = {}): LegacyFile {
  const dir = tempDir();
  writeJson(dir, "settings.json", {
    twitchChannel: "examplechannel",
    youtubeChannelId: "UCexamplechannel00000001",
    platforms: { confirmed: true, enabled: ["twitch", "youtube"] },
    ...extra,
    tabs,
  });
  const before = fs.readFileSync(settingsFile(dir), "utf8");
  const store = new SettingsStore(dir);
  // A throw here is the failure: the file loads without error.
  const loaded = store.load();
  return { dir, store, loaded, before };
}

/** The list is not a setting any more: nothing on the loaded settings names it. */
function expectListNotKept(loaded: Settings): void {
  expect(loaded).not.toHaveProperty("tabs");
}

/** Loading only reads. The key goes at the next save, not before. */
function expectFileUnwritten(file: LegacyFile): void {
  expect(fs.readFileSync(settingsFile(file.dir), "utf8")).toBe(file.before);
}

/** After any save the file has no `tabs` key, the rest of the file is in place, and a reload does not bring the key back. */
async function expectKeyDroppedAfterSave(file: LegacyFile): Promise<void> {
  const saved = await file.store.update({ alwaysOnTop: true });
  expect(saved.alwaysOnTop).toBe(true);
  expect(saved).not.toHaveProperty("tabs");
  const onDisk = savedFile(file.dir);
  expect(onDisk).not.toHaveProperty("tabs");
  expect(onDisk).toMatchObject({
    twitchChannel: "examplechannel",
    youtubeChannelId: "UCexamplechannel00000001",
    alwaysOnTop: true,
    platforms: { confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false },
  });
  const again = new SettingsStore(file.dir).load();
  expect(again).not.toHaveProperty("tabs");
  expect(again.alwaysOnTop).toBe(true);
}

/** Every panel has its button, whatever the old list said and whichever platform is on. */
function expectEveryTabInBar(settings: Settings): void {
  // Alerts & Rewards is open, so its row is in the markup and every panel has its button.
  const html = renderToStaticMarkup(
    createElement(DeskTabs, { view: "events", platforms: settings.platforms, onOpen: () => undefined }),
  );
  for (const tab of DESK_TABS) {
    expect(tabInBar(settings.platforms, tab.id), tab.id).toBe(true);
    expect(resolveDeskView(tab.view, settings.platforms), tab.id).toBe(tab.view);
    expect(html, tab.id).toContain(`data-testid="desk-tab-${tab.id}"`);
  }
}

describe("legacy hidden lists at load", () => {
  it("(a) loads a file that hides Bot, shows Bot, and drops the key at the next save", async () => {
    const file = loadLegacy({ hidden: ["bot"] });
    expectListNotKept(file.loaded);
    const mapping = parseLegacyTabs({ hidden: ["bot"] });
    expect(mapping).toEqual(["bot"]);
    // Bot was hidden. Nothing the desk remembers names Bot, so the list resolves
    // nothing: the panel is in the bar and its view is its own.
    expect(resolveLegacyNav(undefined, mapping)).toBeUndefined();
    expect(file.loaded.nav).toBeUndefined();
    expectEveryTabInBar(file.loaded);
    expectFileUnwritten(file);
    await expectKeyDroppedAfterSave(file);
  });

  it("(b) reads all three old event panels as Events hidden, for view resolution only", async () => {
    // `redeems` is a name this app saved before Events. It is the remembered On
    // stream page here, the way an old file may still have it.
    const file = loadLegacy({ hidden: ["alerts", "redeems", "actions"] }, { nav: { onStream: "redeems" } });
    expectListNotKept(file.loaded);
    const mapping = parseLegacyTabs({ hidden: ["alerts", "redeems", "actions"] });
    expect(mapping).toEqual(["events"]);
    // Events counts as hidden while the remembered page is resolved, so that page
    // lands on the next one the list left alone: Overlay.
    expect(resolveLegacyNav({ onStream: "events" }, mapping)).toEqual({ onStream: "chat" });
    expect(file.loaded.nav).toEqual({ onStream: "chat" });
    // The page itself shows now. A link to Events opens Events.
    expectEveryTabInBar(file.loaded);
    expect(resolveDeskView("events", file.loaded.platforms)).toBe("events");
    expect(resolveDeskView("redeems", file.loaded.platforms)).toBe("events");
    expectFileUnwritten(file);
    await expectKeyDroppedAfterSave(file);
    expect(savedFile(file.dir)).toMatchObject({ nav: { onStream: "chat" } });
  });

  it("(c) reads some of the old event panels as Events shown", async () => {
    const file = loadLegacy({ hidden: ["alerts", "redeems"] }, { nav: { onStream: "events" } });
    expectListNotKept(file.loaded);
    const mapping = parseLegacyTabs({ hidden: ["alerts", "redeems"] });
    expect(mapping).toEqual([]);
    // Two of three old panels were hidden. Events is not, so the remembered page stays.
    expect(resolveLegacyNav({ onStream: "events" }, mapping)).toEqual({ onStream: "events" });
    expect(file.loaded.nav).toEqual({ onStream: "events" });
    expectEveryTabInBar(file.loaded);
    expectFileUnwritten(file);
    await expectKeyDroppedAfterSave(file);
    expect(savedFile(file.dir)).toMatchObject({ nav: { onStream: "events" } });
  });

  it("(d) reads a hand-written list the same way", async () => {
    const file = loadLegacy({ bot: false, tts: false }, { nav: { onStream: "tts" } });
    expectListNotKept(file.loaded);
    const mapping = parseLegacyTabs({ bot: false, tts: false });
    // Speech and Ask are tabs of one Voice panel now, so Voice counts as hidden
    // only when both of them were. Speech alone was hidden and Ask still showed,
    // so Voice shows: the remembered Speech page is Voice on the Speech tab,
    // and it stays.
    expect(mapping).toEqual(["bot"]);
    expect(resolveLegacyNav({ onStream: "voice", voiceTab: "speech" }, mapping)).toEqual({ onStream: "voice", voiceTab: "speech" });
    expect(file.loaded.nav).toEqual({ onStream: "voice", voiceTab: "speech" });
    expectEveryTabInBar(file.loaded);
    expectFileUnwritten(file);
    await expectKeyDroppedAfterSave(file);
    expect(savedFile(file.dir)).toMatchObject({ nav: { onStream: "voice", voiceTab: "speech" } });

    // With Speech and Ask both hidden, Voice was hidden, so the remembered Speech page lands on Overlay.
    const both = loadLegacy({ bot: false, tts: false, ask: false }, { nav: { onStream: "tts" } });
    const bothMapping = parseLegacyTabs({ bot: false, tts: false, ask: false });
    expect(bothMapping).toEqual(["voice", "bot"]);
    expect(resolveLegacyNav({ onStream: "voice", voiceTab: "speech" }, bothMapping)).toEqual({ onStream: "chat" });
    expect(both.loaded.nav).toEqual({ onStream: "chat" });
    expectEveryTabInBar(both.loaded);
    expectFileUnwritten(both);
    await expectKeyDroppedAfterSave(both);
    expect(savedFile(both.dir)).toMatchObject({ nav: { onStream: "chat" } });

    // The old event panels in the hand-written form follow the three-of-three rule too.
    expect(parseLegacyTabs({ "event-alerts": false, redeems: false, actions: false })).toEqual(["events"]);
    expect(parseLegacyTabs({ "event-alerts": false, actions: false, bot: false })).toEqual(["bot"]);
    // A `hidden` list, even an empty one, is the whole list when both forms are present.
    expect(parseLegacyTabs({ hidden: [], bot: false })).toEqual([]);
    // Ask alone was hidden and Speech still showed, so Voice shows.
    expect(parseLegacyTabs({ hidden: ["ask"], bot: false })).toEqual([]);
    // Both hidden hides Voice. The `hidden` list is the whole list, so `bot` outside it is not read.
    expect(parseLegacyTabs({ hidden: ["tts", "ask"], bot: false })).toEqual(["voice"]);
    expect(parseLegacyTabs({ hidden: ["tts", "ask", "bot"] })).toEqual(["voice", "bot"]);

    // A hand-written map that also names Chat and a retired tab hides only the panels that exist.
    const mixed = loadLegacy({ chat: false, overlay: false, stream: false }, { nav: { onStream: "chat" } });
    expectListNotKept(mixed.loaded);
    expect(parseLegacyTabs({ chat: false, overlay: false, stream: false })).toEqual(["overlay"]);
    // Overlay was hidden, so the remembered Overlay page lands on the first page left alone.
    expect(mixed.loaded.nav).toEqual({ onStream: "events" });
    expectEveryTabInBar(mixed.loaded);
    await expectKeyDroppedAfterSave(mixed);
  });

  it("(e) drops a name that is no longer a panel, silently", async () => {
    const file = loadLegacy({ hidden: ["nope", "bot"] }, { nav: { onStream: "tts" } });
    expectListNotKept(file.loaded);
    const mapping = parseLegacyTabs({ hidden: ["nope", "bot"] });
    expect(mapping).toEqual(["bot"]);
    expect(resolveLegacyNav({ onStream: "voice", voiceTab: "speech" }, mapping)).toEqual({ onStream: "voice", voiceTab: "speech" });
    expect(file.loaded.nav).toEqual({ onStream: "voice", voiceTab: "speech" });
    expectEveryTabInBar(file.loaded);
    expectFileUnwritten(file);
    await expectKeyDroppedAfterSave(file);

    // Tabs that became panels of another page hid nothing when they left, and hide
    // nothing now: Stream info and Polls are dashboard panels, Sound timers is a
    // group of Alerts & Rewards. An unknown id in the hand-written form is dropped too.
    expect(parseLegacyTabs({ hidden: ["stream", "polls", "sound-timers", "background-sounds"] })).toEqual([]);
    expect(parseLegacyTabs({ stream: false, polls: false, "sound-timers": false, nope: false })).toEqual([]);
    // Sound timers is not one of the three old event panels: it neither hides
    // Events by itself nor is needed to.
    expect(parseLegacyTabs({ hidden: ["sound-timers"] })).toEqual([]);
    expect(parseLegacyTabs({ hidden: ["sound-timers", "alerts", "redeems", "actions"] })).toEqual(["events"]);

    // At load the same names hide nothing, and the remembered page is still read
    // the way it always was: the old Sound timers page is Events.
    for (const hidden of [["stream"], ["polls"], ["sound-timers"], ["background-sounds"], ["stream", "polls", "sound-timers"]]) {
      const retired = loadLegacy({ hidden }, { nav: { onStream: "sound-timers" } });
      expectListNotKept(retired.loaded);
      expect(retired.loaded.nav).toEqual({ onStream: "events" });
      expectEveryTabInBar(retired.loaded);
      await expectKeyDroppedAfterSave(retired);
      expect(savedFile(retired.dir)).toMatchObject({ nav: { onStream: "events" } });
    }
  });

  it("(f) reads a broken value as nothing hidden and still drops the key", async () => {
    const broken: [string, unknown][] = [
      ["null", null],
      ["a string", "bot"],
      ["a number", 7],
      ["true", true],
      ["a list", ["bot"]],
      ["an empty object", {}],
      ["a list that is not a list", { hidden: "bot" }],
      ["a null list", { hidden: null }],
      ["a list of non-strings", { hidden: [1, false, null] }],
    ];
    for (const [name, value] of broken) {
      const file = loadLegacy(value, { nav: { onStream: "tts" } });
      expectListNotKept(file.loaded);
      expect(parseLegacyTabs(value), name).toEqual([]);
      // Nothing is hidden, so the remembered page stays as it was saved. The old
      // Speech page is Voice now, on its Speech tab.
      expect(file.loaded.nav, name).toEqual({ onStream: "voice", voiceTab: "speech" });
      expectEveryTabInBar(file.loaded);
      await expectKeyDroppedAfterSave(file);
      expect(savedFile(file.dir), name).toMatchObject({ nav: { onStream: "voice", voiceTab: "speech" } });
    }
    // Only the strings in a list count.
    expect(parseLegacyTabs({ hidden: ["bot", 1, false, "nope"] })).toEqual(["bot"]);
  });

  it("keeps Chat in the bar and leaves the remembered page alone when the list hid every On stream page", async () => {
    // Chat is the main panel. A list that names it hides nothing.
    const chat = loadLegacy({ hidden: ["chat"] });
    expect(parseLegacyTabs({ hidden: ["chat"] })).toEqual([]);
    expect(chat.loaded.nav).toBeUndefined();
    expect(resolveDeskView("desk", chat.loaded.platforms)).toBe("desk");
    await expectKeyDroppedAfterSave(chat);

    // There is no page the list left alone to resolve to, so the remembered page
    // stays as it was saved. Every one of them shows now.
    const all = loadLegacy({ hidden: ["events", "overlay", "tts", "ask"] }, { nav: { onStream: "tts" } });
    // Speech and Ask were both hidden, so Voice was hidden with them: every On stream page is.
    expect(parseLegacyTabs({ hidden: ["events", "overlay", "tts", "ask"] })).toEqual(["events", "overlay", "voice"]);
    expect(all.loaded.nav).toEqual({ onStream: "voice", voiceTab: "speech" });
    expectEveryTabInBar(all.loaded);
    await expectKeyDroppedAfterSave(all);
    expect(savedFile(all.dir)).toMatchObject({ nav: { onStream: "voice", voiceTab: "speech" } });
  });

  it("moves the remembered page off a hidden page, one page at a time", () => {
    // The rule mirrors the On stream group: the remembered page, else Overlay,
    // else the first page the list left alone.
    expect(resolveLegacyNav(undefined, ["overlay"])).toBeUndefined();
    expect(resolveLegacyNav({ onStream: "voice", voiceTab: "ask" }, [])).toEqual({ onStream: "voice", voiceTab: "ask" });
    // Overlay was hidden too, so the first page left alone is Events.
    expect(resolveLegacyNav({ onStream: "chat" }, ["overlay"])).toEqual({ onStream: "events" });
    expect(resolveLegacyNav({ onStream: "chat" }, ["overlay", "events"])).toEqual({ onStream: "voice" });
    // Nothing is left, so the remembered page stays as it was saved.
    expect(resolveLegacyNav({ onStream: "chat" }, ["overlay", "events", "voice"])).toEqual({ onStream: "chat" });
    expect(resolveLegacyNav({ onStream: "voice", voiceTab: "speech" }, ["events", "overlay", "voice", "bot"])).toEqual({ onStream: "voice", voiceTab: "speech" });
    // The list is in tab ids. A remembered page is only ever moved by the panel it is.
    expect(resolveLegacyNav({ onStream: "voice", voiceTab: "ask" }, ["bot", "dashboard"])).toEqual({ onStream: "voice", voiceTab: "ask" });
    // Only an On stream page is remembered. Any other name is left alone, whatever the list says.
    expect(resolveLegacyNav({ onStream: "bot" }, ["bot"])).toEqual({ onStream: "bot" });
    expect(resolveLegacyNav({ onStream: "desk" }, ["events", "overlay"])).toEqual({ onStream: "desk" });
    // A list from a file never reaches this as anything but strings, and a name that
    // is not a panel hides nothing.
    expect(resolveLegacyNav({ onStream: "voice" }, ["nope"])).toEqual({ onStream: "voice" });
  });

  it("resolves the remembered page at load and keeps it across later saves", async () => {
    const file = loadLegacy({ hidden: ["overlay"] }, { nav: { onStream: "chat" } });
    expect(file.loaded.nav).toEqual({ onStream: "events" });
    // The page is saved like any remembered page after that.
    const saved = await file.store.update({ platforms: { confirmed: true, enabled: ["youtube"] } });
    expect(saved.nav).toEqual({ onStream: "events" });
    expect(savedFile(file.dir)).toMatchObject({ nav: { onStream: "events" } });
    expect(savedFile(file.dir)).not.toHaveProperty("tabs");
    expect(new SettingsStore(file.dir).load().nav).toEqual({ onStream: "events" });
    // A remembered page the list did not hide is left exactly as it was saved.
    const kept = loadLegacy({ hidden: ["bot"] }, { nav: { onStream: "sound-timers" } });
    expect(kept.loaded.nav).toEqual({ onStream: "events" });
    const keptSaved = await kept.store.update({ alwaysOnTop: true });
    expect(keptSaved.nav).toEqual({ onStream: "events" });
  });

  it("saves without the key when a newer build sends one anyway", async () => {
    // Nothing in this build writes `tabs`. A patch that still carries it changes
    // nothing and is not saved.
    const dir = tempDir();
    const store = new SettingsStore(dir);
    const stale: Record<string, unknown> = { alwaysOnTop: true, tabs: { hidden: ["bot"] } };
    const saved = await store.update(stale as Partial<Settings>);
    expect(saved.alwaysOnTop).toBe(true);
    expect(saved).not.toHaveProperty("tabs");
    expect(savedFile(dir)).not.toHaveProperty("tabs");
    expect(new SettingsStore(dir).load()).not.toHaveProperty("tabs");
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

function htmlFor(settings: Settings): string {
  return renderToStaticMarkup(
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
}

/** A desk bridge whose settings are the store's, so a save in the desk writes the file. */
function bridgeFor(store: SettingsStore): StreamClericApi {
  const listeners = new Set<(event: AppEvent) => void>();
  const snapshot = {
    seq: 0,
    messages: [],
    modLog: { actions: [], enabled: true, twitchMissingReadScopes: false, youtubeConnected: false },
    obsHealth: null,
    hypeTrain: null,
    unbanRequests: [],
    chatSettings: null,
    shieldMode: null,
    blockedTerms: [],
    twitchPin: emptyTwitchPinState(),
    status: STATUS,
    auth: AUTH,
    settings: store.load(),
    stream: null,
    login: null,
    redeems: null,
    chatOverlay: defaultChatOverlayFile(),
    version: "0.14.5",
    fileNotices: [],
    cipherAvailable: true,
    optionalCountNotices: defaultOptionalNotices(),
  } as unknown as AppSnapshot;
  return {
    getSnapshot: async () => snapshot,
    onEvent: (listener: (event: AppEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    actionsState: async () => null,
    eventAlerts: async () => null,
    pollsState: async () => null,
    updateScreen: async () => null,
    youtubeDeskState: async () => null,
    kickDeskState: async () => null,
    botState: async () => null,
    blockedWords: async () => null,
    botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    obsConnection: async () => null,
    // The assistant card on Integrations loads with the bridge. It is not part of this surface.
    mcpState: async () => Promise.reject(new Error("No assistant in this test.")),
    mcpAudit: async () => Promise.reject(new Error("No assistant in this test.")),
    updateSettings: (patch: SettingsPatch) => store.update(patch),
  } as unknown as StreamClericApi;
}

describe("a legacy file in the desk", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  async function openDesk(store: SettingsStore): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = bridgeFor(store);
    await act(async () => {
      root?.render(createElement(App));
    });
    // The desk's first snapshot is one IPC answer away.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(host.querySelector('[data-testid="desk-tab-chat"]')).not.toBeNull();
    return host;
  }

  function active(page: HTMLElement, testId: string): boolean {
    return page.querySelector(`[data-testid="${testId}"]`)?.className.includes(" on") === true;
  }

  it("shows every panel, with no way to hide one and no Panels picker, and saves without the key", async () => {
    // Bot and Overlay were hidden. Overlay was also the last On stream page used.
    const file = loadLegacy({ hidden: ["bot", "overlay"] }, { nav: { onStream: "chat" } });
    const page = await openDesk(file.store);

    // Every panel has its button. Bot is back, and the desk lands on the dashboard.
    for (const testId of ["desk-tab-chat", "desk-tab-dashboard", "desk-group-on-stream", "desk-tab-bot"]) {
      expect(page.querySelector(`[data-testid="${testId}"]`), testId).not.toBeNull();
    }
    expect(active(page, "desk-tab-dashboard")).toBe(true);
    expect(page.textContent).not.toContain("Hide tab");

    // On stream opens on the page the old list left alone, and every page is on the row.
    await act(async () => {
      page.querySelector<HTMLButtonElement>('[data-testid="desk-group-on-stream"]')?.click();
    });
    for (const testId of ["desk-tab-events", "desk-tab-overlay", "desk-tab-voice"]) {
      expect(page.querySelector(`[data-testid="${testId}"]`), testId).not.toBeNull();
    }
    expect(page.querySelector('[data-testid="desk-tab-tts"]')).toBeNull();
    expect(page.querySelector('[data-testid="desk-tab-ask"]')).toBeNull();
    expect(active(page, "desk-tab-events")).toBe(true);

    // A right-click, or Shift+F10, on a page opens nothing: there is no Hide tab.
    const speech = page.querySelector<HTMLButtonElement>('[data-testid="desk-tab-voice"]');
    expect(speech).not.toBeNull();
    expect(speech?.getAttribute("aria-keyshortcuts")).toBeNull();
    expect(speech?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))).toBe(true);
    expect(speech?.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }))).toBe(true);
    expect(page.querySelector('[data-testid="hide-tab-menu"]')).toBeNull();
    expect(page.querySelector('[data-testid="hide-tab"]')).toBeNull();
    expect(page.textContent).not.toContain("Hide tab");

    // Opening a page saves settings. That save leaves the key out.
    await act(async () => {
      speech?.click();
      await flushDurableWrites();
    });
    expect(active(page, "desk-tab-voice")).toBe(true);
    expect(savedFile(file.dir)).not.toHaveProperty("tabs");
    expect(savedFile(file.dir)).toMatchObject({ nav: { onStream: "voice" } });

    // Settings → App has no Panels picker. The rest of App is there.
    await act(async () => {
      page.querySelector<HTMLButtonElement>('button[title="Settings"]')?.click();
    });
    const app = page.querySelector('[data-testid="settings-section-app"]');
    expect(app).not.toBeNull();
    expect(app?.querySelector('[data-testid="settings-block-tabs"]')).toBeNull();
    expect(app?.querySelector('[data-testid="tab-picker"]')).toBeNull();
    expect(app?.querySelector('[data-setting="tabs"]')).toBeNull();
    expect(app?.textContent).not.toContain("Panels");
    expect(app?.querySelector('[data-setting="appearance"][value="dark"]')).not.toBeNull();
    expect(app?.querySelector('[data-testid="settings-version"]')).not.toBeNull();

    // A save from Settings leaves the key out as well.
    await act(async () => {
      app?.querySelector<HTMLInputElement>('[data-setting="appearance"][value="light"]')?.click();
      await flushDurableWrites();
    });
    const saved = savedFile(file.dir);
    expect(saved).not.toHaveProperty("tabs");
    expect(saved.appearance).toBe("light");
  });

  it("keeps the Panels picker out of Settings for a file that hid panels", () => {
    // Bot was hidden. Settings shows no list of panels, with nothing checked or unchecked.
    const file = loadLegacy({ hidden: ["bot"] });
    const html = htmlFor(file.loaded);
    expect(html).not.toContain('data-testid="settings-block-tabs"');
    expect(html).not.toContain('data-testid="tab-picker"');
    expect(html).not.toContain('data-setting="tabs"');
    expect(html).not.toContain("Panels");
    expect(html).not.toContain('id="tab-bot"');
    expect(html).not.toContain("Chat always shows.");
    expect(html).toContain('data-setting="appearance"');
  });

  it("shows the same buttons for a platform choice as before", () => {
    // No panel is tied to a platform today, so a platform choice hides none of them,
    // whichever platform is turned off. Channel points inside Alerts & Rewards is the
    // page's own Twitch check and is not a tab.
    const youtube = renderToStaticMarkup(
      createElement(DeskTabs, { view: "desk", platforms: YOUTUBE_ONLY, onOpen: () => undefined }),
    );
    const both = renderToStaticMarkup(
      createElement(DeskTabs, { view: "desk", platforms: BOTH, onOpen: () => undefined }),
    );
    expect(youtube).toBe(both);
    for (const testId of ["desk-tab-chat", "desk-tab-dashboard", "desk-group-on-stream", "desk-tab-bot"]) {
      expect(youtube, testId).toContain(`data-testid="${testId}"`);
    }
    for (const tab of DESK_TABS) {
      expect(tabInBar(YOUTUBE_ONLY, tab.id), tab.id).toBe(tabInBar(BOTH, tab.id));
    }
    expect(resolveDeskView("events", YOUTUBE_ONLY)).toBe("events");
    expect(resolveDeskView("bot", YOUTUBE_ONLY)).toBe("bot");
  });
});
