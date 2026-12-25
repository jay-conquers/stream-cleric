// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import fs from "node:fs";
import { createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { setAskLeaveGuard } from "../src/renderer/ask-leave";
import { EventsView } from "../src/renderer/components/EventsView";
import type { OverlayFocus } from "../src/renderer/components/OverlayJump";
import { defaultAlertsFile } from "../src/shared/alerts";
import type { ActionsScreen, StreamClericApi } from "../src/shared/api";
import { eventsPaneFromView, resolveDeskView, type EventsFilter } from "../src/shared/desk-tabs";
import type { PlatformSelection } from "../src/shared/platform/selection";
import type { RedeemSnapshot } from "../src/shared/redeems";
import type { SoundTimerInput, SoundTimersSnapshot } from "../src/shared/sound-timers";

const BOTH: PlatformSelection = { confirmed: true, enabled: ["twitch", "youtube"] };
const MINUTE = 60_000;

const REDEEMS: RedeemSnapshot = {
  status: "Log in with Twitch to hear channel points.",
  scopeMissing: false,
  canManage: false,
  overlayUrl: "http://127.0.0.1:4777/overlay",
  overlayCount: 0,
  overlayVersion: "",
  overlayHash: "",
  staleOverlay: false,
  soundFolder: "",
  rewards: [],
  hidden: [],
  queue: { current: null, pending: [] },
  alertVolume: 1,
};

const ACTIONS: ActionsScreen = {
  enabled: true,
  refused: false,
  message: "",
  paused: false,
  rules: [],
  log: [],
};

const SOUND_TIMERS: SoundTimersSnapshot = {
  volume: 0.7,
  overlayUrl: REDEEMS.overlayUrl,
  overlayCount: 0,
  live: false,
  refused: false,
  message: "",
  timers: [{
    id: "t1",
    name: "Farts",
    enabled: true,
    delayMs: 5 * MINUTE,
    minMs: MINUTE,
    maxMs: 5 * MINUTE,
    files: [{ path: "/sounds/missing.wav", exists: false }],
    playable: false,
    issue: "",
  }],
};

/** What each group puts on the page. The Alerts group always carries its heading. */
const GROUPS: Record<EventsFilter, string> = {
  alerts: "<h2>Alerts</h2>",
  "channel-points": 'data-testid="redeems"',
  actions: 'data-testid="actions"',
  "sound-timers": 'data-testid="sound-timers"',
};

const CHIPS: EventsFilter[] = ["alerts", "channel-points", "actions", "sound-timers"];

function pressed(html: string, filter: EventsFilter): boolean {
  return new RegExp(`data-testid="alerts-filter-${filter}"[^>]*aria-pressed="true"`).test(html);
}

function page(patch: {
  filter?: EventsFilter;
  twitchOn?: boolean;
  actionsEnabled?: boolean;
  actionsPaused?: boolean;
  alertsOn?: boolean;
  soundTimers?: SoundTimersSnapshot | null;
} = {}): string {
  const alertsFile = defaultAlertsFile();
  if (patch.alertsOn) alertsFile.alerts = alertsFile.alerts.map((alert, index) => (index === 0 ? { ...alert, enabled: true } : alert));
  return renderToStaticMarkup(createElement(EventsView, {
    filter: patch.filter ?? "alerts",
    twitchOn: patch.twitchOn ?? true,
    actionsEnabled: patch.actionsEnabled ?? false,
    actionsPaused: patch.actionsPaused ?? false,
    onFilter: () => undefined,
    onActions: () => undefined,
    alerts: alertsFile,
    missingScopes: [],
    onAlerts: () => undefined,
    redeems: REDEEMS,
    onLogin: () => undefined,
    actions: ACTIONS,
    onActionsChange: () => undefined,
    overlayCount: 0,
    overlayUrl: REDEEMS.overlayUrl,
    soundTimers: patch.soundTimers === undefined ? SOUND_TIMERS : patch.soundTimers,
    onSoundTimers: () => undefined,
  }));
}

describe("Alerts & Rewards page", () => {
  it("opens on Alerts, with Run actions above the chips and the chosen group below them", () => {
    const html = page();
    expect(html).toContain('data-testid="events"');
    expect(html).toContain("<h2>Alerts &amp; Rewards</h2>");
    expect(html).toContain('id="events-run-actions"');
    expect(html).not.toMatch(/id="events-run-actions"[^>]*checked/);
    expect(html).toContain("Turns custom actions on or off");
    const title = html.indexOf("<h2>Alerts &amp; Rewards</h2>");
    const run = html.indexOf('id="events-run-actions"');
    const chips = html.indexOf('data-testid="alerts-sounds-filters"');
    expect(title).toBeGreaterThan(-1);
    expect(title).toBeLessThan(run);
    expect(run).toBeLessThan(chips);

    // One chip per group, in the page's order, with Alerts the only one pressed.
    // The old "All" chip is gone.
    const row = html.slice(chips, html.indexOf("</div>", chips));
    const at = CHIPS.map((filter) => row.indexOf(`data-testid="alerts-filter-${filter}"`));
    expect(at.every((position) => position > -1)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(row.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(row).toContain(">Alerts<");
    expect(row).toContain(">Channel points<");
    expect(row).toContain(">Custom actions<");
    expect(row).toContain(">Sound timers<");
    expect(row).not.toContain(">All<");

    // Alerts is the group on the page. The others wait for their own chip.
    const groups = Object.values(GROUPS).map((marker) => html.indexOf(marker));
    expect(groups[0]).toBeGreaterThan(chips);
    expect(html).toContain('data-testid="alerts-empty"');
    expect(html).toContain("Alerts are off. Turn one on to show it on stream.");
    expect(html).toContain('data-testid="alerts-show-all"');
    expect(html).not.toContain("Tip (off)");
    expect(html).not.toContain("Channel points are still starting.");
    expect(html).not.toContain("Custom actions are still starting.");
    expect(html).not.toContain("Loading sound timers…");
    // The pane switcher is gone.
    expect(html).not.toContain('data-testid="events-sub"');
    expect(html).not.toContain("events-pane-");
  });

  it("shows the alert rows once any alert is on", () => {
    const html = page({ alertsOn: true });
    expect(html).not.toContain('data-testid="alerts-empty"');
    expect(html).toContain("Tip (off)");
    expect(html).toContain("Kick gifts (off)");
    expect(html).not.toContain("Kick (off)");
    expect(html).toContain("Milestone (off)");
    expect(html).toContain("Stream started (off)");
    expect(html).toContain("Stream ended (off)");
    expect(html).toContain("Channel point reward (off)");
    expect(html).not.toContain("Channel points (off)");
    expect(html).toContain(">Reply<");
    expect(html).toContain("on top of the Alerts level");
    expect(html).toContain("Thank viewers in chat");
    expect(html).toContain("Turns custom actions on or off");
  });

  it("shows only its group on each chip, and still reflects Run actions", () => {
    for (const [filter, marker] of Object.entries(GROUPS) as [EventsFilter, string][]) {
      const html = page({ filter, alertsOn: true, actionsEnabled: true });
      expect(pressed(html, filter)).toBe(true);
      for (const other of Object.values(GROUPS)) expect(html.includes(other), `${filter} shows ${other}`).toBe(other === marker);
      expect(html).toContain('data-testid="alerts-sounds-filters"');
      expect(html).toContain('id="events-run-actions"');
      // The page title stays, whatever chip is chosen.
      expect(html).toContain("<h2>Alerts &amp; Rewards</h2>");
    }
    expect(page({ filter: "channel-points", alertsOn: true })).toContain("<h2>Channel points</h2>");
    const actions = page({ filter: "actions" });
    expect(actions).toContain(">Custom actions</h2>");
    expect(actions).toContain('data-testid="actions-purpose"');
    expect(actions).toContain("Reusable multi-step actions you set up once");
    const timers = page({ filter: "sound-timers" });
    expect(timers).toContain("<h2>Sound timers</h2>");
    expect(timers).toContain('data-testid="sound-timer-list"');
    expect(timers).toContain('data-testid="sound-timer-editor"');
    expect(timers).toContain('data-testid="test-sound-timer"');
    expect(page({ filter: "channel-points", actionsEnabled: true })).toMatch(/id="events-run-actions"[^>]*checked/);
    expect(pressed(page(), "alerts")).toBe(true);

    const custom = page({ filter: "actions", actionsPaused: true });
    expect(custom).toContain("Custom actions");
    expect(custom).toContain("Paused after too many in one minute.");
  });

  it("notes a group whose data is still starting, in that group's place", () => {
    const starting = (filter: EventsFilter) => renderToStaticMarkup(createElement(EventsView, {
      filter,
      twitchOn: true,
      actionsEnabled: false,
      actionsPaused: false,
      onFilter: () => undefined,
      onActions: () => undefined,
      alerts: null,
      missingScopes: [],
      onAlerts: () => undefined,
      redeems: null,
      onLogin: () => undefined,
      actions: null,
      onActionsChange: () => undefined,
      overlayCount: 0,
      overlayUrl: REDEEMS.overlayUrl,
      soundTimers: null,
      onSoundTimers: () => undefined,
    }));
    const notes: Record<EventsFilter, string> = {
      alerts: "Alerts are still starting.",
      "channel-points": "Channel points are still starting.",
      actions: "Custom actions are still starting.",
      "sound-timers": "Loading sound timers…",
    };
    for (const [filter, note] of Object.entries(notes) as [EventsFilter, string][]) {
      const html = starting(filter);
      expect(html, filter).toContain(note);
      for (const [other, text] of Object.entries(notes) as [EventsFilter, string][]) {
        if (other !== filter) expect(html.includes(text), `${filter} shows ${other}'s note`).toBe(false);
      }
    }
    // Sound timers brings its own heading and loading state.
    const timers = starting("sound-timers");
    expect(timers).toContain("<h2>Sound timers</h2>");
    expect(timers).toContain('data-testid="sound-timers"');
  });

  it("leaves out Channel points while Twitch is off, on Alerts and as a chosen chip", () => {
    const alerts = page({ twitchOn: false });
    expect(alerts).not.toContain('data-testid="alerts-filter-channel-points"');
    expect(alerts).not.toContain('data-testid="redeems"');
    expect(alerts).not.toContain("<h2>Channel points</h2>");
    for (const filter of ["alerts", "actions", "sound-timers"] as const) expect(alerts).toContain(`data-testid="alerts-filter-${filter}"`);
    expect(alerts).toContain(GROUPS.alerts);
    expect(pressed(alerts, "alerts")).toBe(true);

    // A saved Channel points chip corrects to Alerts, the page's default.
    const chosen = page({ filter: "channel-points", twitchOn: false });
    expect(pressed(chosen, "alerts")).toBe(true);
    expect(pressed(chosen, "channel-points")).toBe(false);
    expect(chosen).not.toContain('data-testid="redeems"');
  });
});

describe("Alerts & Rewards chips", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    setAskLeaveGuard(null);
    delete window.streamCleric;
  });

  async function mount(element: ReturnType<typeof createElement>): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(element);
    });
    return host;
  }

  function click(page: HTMLElement, testId: string): Promise<void> {
    return act(async () => {
      page.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)?.click();
    });
  }

  function setControl(element: HTMLInputElement | null, value: string): Promise<void> {
    return act(async () => {
      if (!element) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  /** The page as the desk wires it: the chip, Run actions, and the sound timers are App state. */
  function Desk({
    initial = "alerts",
    twitchOn = true,
    calls,
  }: {
    initial?: EventsFilter;
    twitchOn?: boolean;
    calls: { filter: EventsFilter[]; actions: boolean[]; sound: SoundTimersSnapshot[]; overlay: OverlayFocus[] };
  }) {
    const [filter, setFilter] = useState<EventsFilter>(initial);
    const [runActions, setRunActions] = useState(false);
    const [soundTimers, setSoundTimers] = useState<SoundTimersSnapshot | null>(SOUND_TIMERS);
    const alertsFile = defaultAlertsFile();
    alertsFile.alerts = alertsFile.alerts.map((alert, index) => (index === 0 ? { ...alert, enabled: true } : alert));
    return createElement(EventsView, {
      filter,
      twitchOn,
      actionsEnabled: runActions,
      actionsPaused: false,
      onFilter: (next) => {
        calls.filter.push(next);
        setFilter(next);
      },
      onActions: (next) => {
        calls.actions.push(next);
        setRunActions(next);
      },
      alerts: alertsFile,
      missingScopes: [],
      onAlerts: () => undefined,
      redeems: REDEEMS,
      onLogin: () => undefined,
      actions: ACTIONS,
      onActionsChange: () => undefined,
      overlayCount: 0,
      overlayUrl: REDEEMS.overlayUrl,
      soundTimers,
      onSoundTimers: (next) => {
        calls.sound.push(next);
        setSoundTimers(next);
      },
      onOpenOverlay: (focus) => calls.overlay.push(focus),
    });
  }

  const calls = () => ({ filter: [] as EventsFilter[], actions: [] as boolean[], sound: [] as SoundTimersSnapshot[], overlay: [] as OverlayFocus[] });

  function on(page: HTMLElement, testId: string): boolean {
    return page.querySelector(`[data-testid="${testId}"]`)?.getAttribute("aria-pressed") === "true";
  }

  it("shows one group per chip, and Alerts is where the page lands", async () => {
    const log = calls();
    const page = await mount(createElement(Desk, { calls: log }));
    // Alerts is the default group.
    expect(on(page, "alerts-filter-alerts")).toBe(true);
    expect(page.innerHTML).toContain(GROUPS.alerts);
    for (const other of [GROUPS["channel-points"], GROUPS.actions, GROUPS["sound-timers"]]) expect(page.innerHTML).not.toContain(other);

    await click(page, "alerts-filter-sound-timers");
    expect(log.filter).toEqual(["sound-timers"]);
    expect(on(page, "alerts-filter-sound-timers")).toBe(true);
    expect(on(page, "alerts-filter-alerts")).toBe(false);
    expect(page.querySelector('[data-testid="sound-timers"]')).not.toBeNull();
    expect(page.querySelector("[data-testid='redeems']")).toBeNull();
    expect(page.querySelector("[data-testid='actions']")).toBeNull();
    expect(page.querySelector("[data-testid='alerts-empty']")).toBeNull();
    expect(page.querySelector(".events-page > .panel")).toBeNull();

    await click(page, "alerts-filter-alerts");
    expect(log.filter).toEqual(["sound-timers", "alerts"]);
    expect(on(page, "alerts-filter-alerts")).toBe(true);
    expect(page.innerHTML).toContain(GROUPS.alerts);
    expect(page.querySelector('[data-testid="sound-timers"]')).toBeNull();
  });

  it("still toggles Run actions", async () => {
    const log = calls();
    const page = await mount(createElement(Desk, { calls: log }));
    const toggle = page.querySelector<HTMLInputElement>("#events-run-actions");
    expect(toggle?.checked).toBe(false);
    await click(page, "alerts-filter-sound-timers");
    await act(async () => {
      toggle?.click();
    });
    expect(log.actions).toEqual([true]);
    expect(toggle?.checked).toBe(true);
    await act(async () => {
      toggle?.click();
    });
    expect(log.actions).toEqual([true, false]);
    expect(toggle?.checked).toBe(false);
  });

  it("falls back to Alerts when Channel points is chosen while Twitch is off", async () => {
    const off = calls();
    const page = await mount(createElement(Desk, { initial: "channel-points", twitchOn: false, calls: off }));
    expect(on(page, "alerts-filter-alerts")).toBe(true);
    expect(page.querySelector('[data-testid="alerts-filter-channel-points"]')).toBeNull();
    expect(off.filter).toEqual(["alerts"]);

    // Twitch turned off while the chip was chosen: same correction.
    const log = calls();
    const live = await mount(createElement(Desk, { initial: "channel-points", calls: log }));
    expect(on(live, "alerts-filter-channel-points")).toBe(true);
    expect(live.querySelector("[data-testid='redeems']")).not.toBeNull();
    await act(async () => {
      root?.render(createElement(Desk, { initial: "channel-points", twitchOn: false, calls: log }));
    });
    expect(on(live, "alerts-filter-alerts")).toBe(true);
    expect(live.querySelector("[data-testid='redeems']")).toBeNull();
    expect(log.filter).toEqual(["alerts"]);
  });

  it("keeps unsaved alert edits on the Alerts chip, and asks before the Alerts group closes", async () => {
    const log = calls();
    const page = await mount(createElement(Desk, { calls: log }));
    const follow = defaultAlertsFile().alerts.find((alert) => alert.kind === "follow");
    if (!follow) throw new Error("missing follow alert");
    const template = [...page.querySelectorAll<HTMLInputElement>(".events-page > .panel input")].find((node) => node.value === follow.template) ?? null;
    await setControl(template, "Hello there");
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");

    // Re-clicking the Alerts chip does nothing, so the draft stays.
    await click(page, "alerts-filter-alerts");
    expect(log.filter).toEqual([]);
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");

    // A chip that closes the Alerts editor asks first; Cancel stays, Discard leaves.
    await click(page, "alerts-filter-actions");
    expect(page.textContent).toContain("Save changes before leaving?");
    expect(log.filter).toEqual([]);
    await click(page, "leave-cancel");
    expect(page.textContent).not.toContain("Save changes before leaving?");
    expect(on(page, "alerts-filter-alerts")).toBe(true);
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");

    await click(page, "alerts-filter-actions");
    expect(page.textContent).toContain("Save changes before leaving?");
    await click(page, "leave-discard");
    expect(log.filter).toEqual(["actions"]);
    expect(page.querySelector(".events-page > .panel")).toBeNull();
    expect(page.querySelector("[data-testid='actions']")).not.toBeNull();
  });

  it("runs the Sound timers list, editor, and Test flow inside the page", async () => {
    const saved: SoundTimerInput[] = [];
    const tested: string[] = [];
    window.streamCleric = {
      saveSoundTimer: async (input: SoundTimerInput) => {
        saved.push(input);
        return { ...SOUND_TIMERS, live: true, timers: [{ ...SOUND_TIMERS.timers[0]!, name: input.name }] };
      },
      testSoundTimer: async (id: string) => {
        tested.push(id);
      },
      // The other groups on the page read the bridge when they mount.
      alertOverlayStatus: async () => ({ connected: false, count: 0 }),
      onEvent: () => () => undefined,
      botState: () => Promise.reject(new Error("No bot in this test.")),
    } as unknown as StreamClericApi;
    const log = calls();
    const page = await mount(createElement(Desk, { calls: log }));
    await click(page, "alerts-filter-sound-timers");
    expect(page.querySelector("[data-testid='sound-timer-list']")).not.toBeNull();
    expect(page.querySelector("[data-testid='sound-timer-editor']")).not.toBeNull();

    // Save sends the editor's draft up through the page.
    await setControl(page.querySelector<HTMLInputElement>('[aria-label="Timer name"]'), "Birds");
    await act(async () => {
      page.querySelector<HTMLFormElement>('[data-testid="sound-timer-editor"]')?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(saved.map((input) => input.name)).toEqual(["Birds"]);
    expect(log.sound.at(-1)?.timers[0]?.name).toBe("Birds");
    expect(page.textContent).toContain("Birds");

    // Test saves first, then plays in the desk.
    await click(page, "test-sound-timer");
    expect(saved.map((input) => input.name)).toEqual(["Birds", "Birds"]);
    expect(saved[1]).toMatchObject({ id: "t1", enabled: true, filePaths: ["/sounds/missing.wav"], delayMinutes: "5", minMinutes: "1", maxMinutes: "5" });
    expect(tested).toEqual(["t1"]);
    // The snapshot the save returned reaches the page: its Live pill follows it.
    expect(page.querySelector("[data-testid='sound-timer-live']")?.textContent).toBe("Live");

    // The group's Overlay link is the desk's jump.
    await click(page, "sound-timer-open-audio");
    expect(log.overlay.map((focus) => focus.pane)).toEqual(["audio"]);
  });
});

describe("jump preselects", () => {
  it("lands on the page with Sound timers for its old page name, and with Alerts for openEvents(\"alerts\")", () => {
    // An old link to the Sound timers page names its group now, and the desk
    // resolves that page to Events.
    expect(eventsPaneFromView("sound-timers")).toBe("sound-timers");
    expect(eventsPaneFromView("background-sounds")).toBe("sound-timers");
    expect(resolveDeskView("sound-timers", BOTH)).toBe("events");
    expect(resolveDeskView("background-sounds", BOTH)).toBe("events");
    // The retired All view opens the page on Alerts instead.
    expect(eventsPaneFromView("all")).toBe("alerts");
    expect(resolveDeskView("all", BOTH)).toBe("events");
    const timers = page({ filter: "sound-timers" });
    expect(pressed(timers, "sound-timers")).toBe(true);
    expect(timers).toContain(GROUPS["sound-timers"]);
    for (const other of [GROUPS.alerts, GROUPS["channel-points"], GROUPS.actions]) expect(timers).not.toContain(other);

    // openEvents("alerts"), the link from the dashboard, the overlay, Speech, and Bot.
    const alerts = page({ filter: "alerts", alertsOn: true });
    expect(pressed(alerts, "alerts")).toBe(true);
    expect(alerts).toContain(GROUPS.alerts);
    for (const other of [GROUPS["channel-points"], GROUPS.actions, GROUPS["sound-timers"]]) expect(alerts).not.toContain(other);

    // The desk hands each one to the page's filter the same way.
    const app = fs.readFileSync("src/renderer/App.tsx", "utf8");
    expect(app).toMatch(/const legacy = eventsPaneFromView\(view\);\s*if \(legacy\) \{\s*setEventsFilter\(legacy\);\s*setView\("events"\);/);
    expect(app).toMatch(/function openEvents\(filter: EventsFilter\): void \{\s*openView\("events", filter\);/);
    expect(app).toMatch(/<EventsView\s+filter=\{eventsFilter\}/);
    expect(app).toContain('onOpenAlerts={() => openEvents("alerts")}');
    expect(app).toContain('onOpenEvents={() => openEvents("alerts")}');
    expect(app).toContain("onOpenEvents={openEvents}");
    // The old page branch is gone; its group and its snapshot refresh live on the merged page.
    expect(app).not.toContain('shownView === "sound-timers"');
    expect(app).not.toContain("SoundTimersView");
    expect(app).toMatch(/if \(view !== "events"\) return;\s*void api\(\)\?\.soundTimersState\?\.\(\)\.then\(setSoundTimers\)/);
    expect(app).toMatch(/soundTimers=\{soundTimers\}\s*onSoundTimers=\{setSoundTimers\}\s*onOpenOverlay=\{openOverlay\}/);
    // Opening the page by its tab lands on Alerts, the page's default group;
    // only a jump names another one.
    expect(app).toMatch(/useState<EventsFilter>\("alerts"\)/);
    expect(app).toMatch(/if \(next === "events" && \(preselect !== undefined \|\| view !== "events"\)\) setEventsFilter\(preselect \?\? "alerts"\)/);
  });
});
