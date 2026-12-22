// @vitest-environment happy-dom
import { act, useState } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAlertsFile } from "../src/shared/alerts";
import { setDashboardPanelShown } from "../src/shared/dashboard";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { OverlayFocus } from "../src/renderer/components/OverlayJump";
import type { PollDraft, PollHistoryEntry, PollScreen } from "../src/shared/polls";
import type { AuthState, ConnectionStatus, StreamInfo } from "../src/shared/types";
import { DashboardView } from "../src/renderer/components/DashboardView";
import { EventsPanel } from "../src/renderer/components/EventsPanel";
import { PollsView } from "../src/renderer/components/PollsView";

/**
 * The Polls page is a panel on the dashboard now. These pin what moved with
 * it: the panel holds the full editor, the same one the page showed, and a
 * jump to Polls lands on that panel.
 */

const AUTH_IN: AuthState = { loggedIn: true, login: "examplechannel", userId: "123", scopes: [], missingScopes: [], clientIdSet: true };
const KICK_OUT = { loggedIn: false, scopes: [] as string[], title: "", categoryId: "", categoryName: "" };

const HISTORY: PollHistoryEntry = {
  id: "past-1",
  question: "Which map?",
  options: ["Dust", "Mirage"],
  durationSec: 120,
  startedAt: 1_000,
  endedAt: 121_000,
  status: "ended",
  counts: [2, 1],
  total: 3,
  winnerLetters: ["A"],
};

/** An idle poll engine with one past poll, plus whatever a test overrides. */
function pollScreen(patch: Partial<PollScreen> = {}): PollScreen {
  return { announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [HISTORY], ...patch };
}

function status(): ConnectionStatus {
  return {
    twitch: { state: "idle", detail: "" },
    youtube: { state: "idle", detail: "" },
    kick: { state: "idle", detail: "" },
    rumble: { state: "idle", detail: "" },
    overlay: overlayEndpoint(false, "127.0.0.1", 4777),
  };
}

function setValue(element: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function buttonNamed(host: ParentNode, name: string): HTMLButtonElement {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === name);
  if (!button) throw new Error(`no button named ${name}`);
  return button;
}

/** The element carrying a test id. A missing one fails the test by name. */
function field<T extends Element = HTMLElement>(host: ParentNode, testId: string): T {
  const node = host.querySelector<T>(`[data-testid="${testId}"]`);
  if (!node) throw new Error(`no element with test id ${testId}`);
  return node;
}

/** The dashboard's Quick poll panel, which holds the polls editor. */
function panelOf(page: ParentNode): HTMLElement {
  return field(page, "dashboard-quick-poll");
}

const BLOCKED = { enabled: false, reason: "" };
const STREAM: StreamInfo = {
  title: "The run continues",
  gameId: "509658",
  gameName: "King's Field II",
  tags: ["retro"],
  language: "en",
  live: false,
  viewerCount: null,
  startedAt: null,
};

/** A connected desk with every panel on, plus whatever a test overrides. */
function desk(patch: Partial<ComponentProps<typeof DashboardView>> = {}): ComponentProps<typeof DashboardView> {
  const base: ComponentProps<typeof DashboardView> = {
    messages: [],
    enabledIds: ["twitch"],
    offerFor: () => ({ delete: BLOCKED, timeout: BLOCKED, ban: BLOCKED, unban: BLOCKED, warn: BLOCKED }),
    onModerate: () => Promise.resolve(),
    composer: null,
    status: status(),
    auth: AUTH_IN,
    eventAlerts: defaultAlertsFile(),
    stream: STREAM,
    youtube: { loggedIn: false, scopes: [], title: "" },
    kick: KICK_OUT,
    onSaveStream: () => Promise.resolve({ stream: null, results: [] }),
    onSearchCategories: () => Promise.resolve([]),
    chatChannel: "examplechannel",
    onStreamLogin: () => undefined,
    onStreamOpenSettings: () => undefined,
    onOpenStreamInfo: () => undefined,
    actions: null,
    onToggleActions: () => undefined,
    onAlertsChange: () => undefined,
    onOpenView: () => undefined,
    layout: undefined,
    onLayoutChange: () => undefined,
    modLog: { actions: [], enabled: false, twitchMissingReadScopes: false, youtubeConnected: false },
    onOpenModLog: () => undefined,
    obsHealth: null,
    hypeTrain: null,
    polls: null,
    onPollStart: () => Promise.resolve(),
    onPollEnd: () => Promise.resolve(),
    onPollCancel: () => Promise.resolve(),
    onPollAnnounce: () => Promise.resolve(),
    onPollShowGraph: () => Promise.resolve(),
    onPollRerun: () => Promise.resolve(),
    onOpenPolls: () => undefined,
  };
  return { ...base, ...patch };
}

describe("the polls editor in the dashboard panel", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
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

  it("holds the full editor: the presets, a custom duration, the graph controls, and Recent polls", async () => {
    const page = await mount(createElement(DashboardView, desk({ polls: pollScreen() })));
    const panel = panelOf(page);
    expect(panel.className).toBe("dash-panel");
    expect(panel.tabIndex).toBe(-1);
    // The editor is the page's own, embedded: the root class is the only thing that changed.
    expect(field(page, "polls").className).toBe("polls embedded");
    // Every quick choice the page offered, and a custom time beside them.
    expect(field(panel, "poll-presets")).toBeTruthy();
    expect([30, 60, 120, 300].map((preset) => field(panel, `poll-preset-${preset}`).textContent?.trim())).toEqual([
      "30 seconds",
      "1 minute",
      "2 minutes",
      "5 minutes",
    ]);
    expect(field<HTMLInputElement>(panel, "poll-seconds").value).toBe("60");
    // The draft form.
    expect(field<HTMLInputElement>(panel, "poll-question").value).toBe("");
    expect(field<HTMLInputElement>(panel, "poll-option-0")).toBeTruthy();
    expect(field<HTMLInputElement>(panel, "poll-option-1")).toBeTruthy();
    expect(field(panel, "poll-add-option")).toBeTruthy();
    // The graph controls and the announcement switch.
    expect(field(panel, "poll-graph")).toBeTruthy();
    expect(field(panel, "poll-graph-link").textContent?.trim()).toBe("Customize graph look");
    expect(panel.querySelector<HTMLInputElement>("#poll-show-graph")).not.toBeNull();
    expect(panel.querySelector<HTMLInputElement>("#poll-announce")?.checked).toBe(true);
    // Recent polls, with its way to run one again.
    expect(field(panel, "poll-history").textContent).toContain("Recent polls");
    expect(field(panel, "poll-rerun-past-1")).toBeTruthy();
    expect(field(panel, "poll-start")).toBeTruthy();
    // The compact launcher is gone with its way out: the panel is Polls now.
    expect([...panel.querySelectorAll("button")].some((button) => button.textContent?.trim() === "Open Polls")).toBe(false);
  });

  it("starts a poll from the panel with the typed draft, and leaves the announcement setting alone", async () => {
    const drafts: PollDraft[] = [];
    const announceCalls: boolean[] = [];
    const page = await mount(
      createElement(
        DashboardView,
        desk({
          polls: pollScreen({ announce: false }),
          onPollStart: (draft) => {
            drafts.push(draft);
            return Promise.resolve();
          },
          onPollAnnounce: (on) => {
            announceCalls.push(on);
            return Promise.resolve();
          },
        }),
      ),
    );
    const panel = panelOf(page);
    await act(async () => {
      setValue(field<HTMLInputElement>(panel, "poll-question"), "What next?");
      setValue(field<HTMLInputElement>(panel, "poll-option-0"), "King's Field");
      setValue(field<HTMLInputElement>(panel, "poll-option-1"), "SaGa");
    });
    await act(async () => {
      field<HTMLButtonElement>(panel, "poll-preset-300").click();
    });
    expect(field<HTMLInputElement>(panel, "poll-seconds").value).toBe("300");
    await act(async () => {
      field<HTMLButtonElement>(panel, "poll-start").click();
    });
    expect(drafts).toEqual([{ question: "What next?", options: ["King's Field", "SaGa"], durationSec: 300 }]);
    // The panel keeps the editor's semantics: the announcement choice is the row's, so a start never flips it.
    expect(announceCalls).toEqual([]);
    expect(panel.querySelector<HTMLInputElement>("#poll-announce")?.checked).toBe(false);
  });

  it("restores a past poll into the form and runs it again", async () => {
    const reruns: string[] = [];
    const page = await mount(
      createElement(
        DashboardView,
        desk({
          polls: pollScreen(),
          onPollRerun: (id) => {
            reruns.push(id);
            return Promise.resolve();
          },
        }),
      ),
    );
    const panel = panelOf(page);
    expect(field<HTMLInputElement>(panel, "poll-question").value).toBe("");
    await act(async () => {
      field<HTMLButtonElement>(panel, "poll-rerun-past-1").click();
    });
    // The draft fields come back filled in, and the engine is asked to run the same poll.
    expect(field<HTMLInputElement>(panel, "poll-question").value).toBe("Which map?");
    expect(field<HTMLInputElement>(panel, "poll-option-0").value).toBe("Dust");
    expect(field<HTMLInputElement>(panel, "poll-option-1").value).toBe("Mirage");
    expect(field<HTMLInputElement>(panel, "poll-seconds").value).toBe("120");
    expect(reruns).toEqual(["past-1"]);
  });

  it("sends the graph switch and the graph-look jump through the panel", async () => {
    const graph: boolean[] = [];
    const jumps: OverlayFocus[] = [];
    const page = await mount(
      createElement(
        DashboardView,
        desk({
          polls: pollScreen(),
          onPollShowGraph: (on) => {
            graph.push(on);
            return Promise.resolve();
          },
          onOpenOverlay: (focus) => jumps.push(focus),
        }),
      ),
    );
    const panel = panelOf(page);
    await act(async () => {
      panel.querySelector<HTMLInputElement>("#poll-show-graph")?.click();
    });
    expect(graph).toEqual([false]);
    await act(async () => {
      field<HTMLButtonElement>(panel, "poll-graph-link").click();
    });
    // The link opens Overlay on its layout pane with the Poll widget picked.
    expect(jumps).toHaveLength(1);
    expect(jumps[0]).toMatchObject({ pane: "layout", widgetType: "builtin.poll" });
  });

  it("changes only the root class when embedded, and keeps the editor's test id and content", () => {
    const props = {
      screen: pollScreen(),
      onStart: async () => undefined,
      onEnd: async () => undefined,
      onCancel: async () => undefined,
      onAnnounce: async () => undefined,
      onShowGraph: async () => undefined,
      onRerun: async () => undefined,
    };
    const page = renderToStaticMarkup(createElement(PollsView, props));
    const panel = renderToStaticMarkup(createElement(PollsView, { ...props, embedded: true }));
    expect(page).toContain('<section class="polls" data-testid="polls">');
    expect(panel).toContain('<section class="polls embedded" data-testid="polls">');
    // Everything inside the root is the same editor.
    const inside = (html: string) => html.slice(html.indexOf("<header>"));
    expect(inside(panel)).toBe(inside(page));
  });
});

describe("jumps to Polls", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  let scrollIntoView: ReturnType<typeof vi.fn> | null = null;
  let originalScrollIntoView: unknown = undefined;

  beforeEach(() => {
    // happy-dom does not scroll. Record what the panel is asked to do instead.
    scrollIntoView = vi.fn();
    originalScrollIntoView = (HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView;
    (HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    (HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = originalScrollIntoView;
    root = null;
    host = null;
    scrollIntoView = null;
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

  it("hand the Quick actions button to the panel, and only open the dashboard without that hand-off", async () => {
    const opened: string[] = [];
    const jumps: number[] = [];
    const page = await mount(
      createElement(EventsPanel, {
        messages: [],
        overlayUrl: "http://127.0.0.1:4777/overlay",
        onOpenView: (view) => opened.push(view),
        onOpenPolls: () => jumps.push(1),
      }),
    );
    await act(async () => {
      buttonNamed(page, "Polls").click();
    });
    expect(jumps).toHaveLength(1);
    expect(opened).toEqual([]);
    act(() => root?.unmount());
    host?.remove();

    const plain = await mount(createElement(EventsPanel, { messages: [], overlayUrl: "", onOpenView: (view) => opened.push(view) }));
    await act(async () => {
      buttonNamed(plain, "Polls").click();
    });
    expect(opened).toEqual(["dashboard"]);
  });

  it("open the dashboard, then put the panel in view and focus it when the jump lands, then let the flag go", async () => {
    const opened: string[] = [];
    let handled = 0;
    const props = desk({ polls: pollScreen() });
    const page = await mount(
      createElement(function FocusHarness() {
        const [focus, setFocus] = useState(false);
        return createElement(DashboardView, {
          ...props,
          // The desk's jump: open the dashboard, then raise the focus flag for its panel.
          onOpenPolls: () => {
            opened.push("dashboard");
            setFocus(true);
          },
          focusQuickPoll: focus,
          onQuickPollFocusHandled: () => {
            handled += 1;
            setFocus(false);
          },
        });
      }),
    );
    const panel = panelOf(page);
    expect(panel.tabIndex).toBe(-1);
    expect(handled).toBe(0);
    expect(document.activeElement).not.toBe(panel);

    // The dashboard is already the view, so the jump is the focus.
    await act(async () => {
      buttonNamed(page.querySelector('[data-testid="dashboard-events"]')!, "Polls").click();
    });
    expect(opened).toEqual(["dashboard"]);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(document.activeElement).toBe(panel);
    expect(handled).toBe(1);

    // A second jump fires again: the flag was handed back, so it can be raised afresh.
    await act(async () => {
      buttonNamed(page.querySelector('[data-testid="dashboard-events"]')!, "Polls").click();
    });
    expect(opened).toEqual(["dashboard", "dashboard"]);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(handled).toBe(2);
  });

  it("count a jump as handled when the streamer has the panel turned off", async () => {
    let handled = 0;
    let jumps = 0;
    const props = desk({ layout: setDashboardPanelShown(undefined, "quick-poll", false) });
    const page = await mount(
      createElement(function OffHarness() {
        const [focus, setFocus] = useState(false);
        return createElement(DashboardView, {
          ...props,
          onOpenPolls: () => {
            jumps += 1;
            setFocus(true);
          },
          focusQuickPoll: focus,
          onQuickPollFocusHandled: () => {
            handled += 1;
            setFocus(false);
          },
        });
      }),
    );
    expect(page.querySelector('[data-testid="dashboard-quick-poll"]')).toBeNull();
    // The rest of the dashboard is still there, Quick actions included.
    expect(page.querySelector('[data-testid="dashboard-events"]')).not.toBeNull();
    await act(async () => {
      buttonNamed(page, "Polls").click();
    });
    expect(jumps).toBe(1);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(handled).toBe(1);
  });
});
