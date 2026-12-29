// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { defaultAlertsFile } from "../src/shared/alerts";
import { defaultDashboardLayout, setDashboardPanelSize } from "../src/shared/dashboard";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { AuthState, ConnectionStatus, StreamInfo } from "../src/shared/types";
import { DashboardView } from "../src/renderer/components/DashboardView";

/**
 * Edit layout is a banded two-column stack now, not a single column: every
 * slot keeps its Shown checkbox and the ↑/↓ buttons, gains a square/wide
 * size toggle and drag handles, and the bar grows a chat-side control.
 * These pin that shape in edit mode (the drag movement itself is unit-tested
 * on the `swapDashboardPanels` helper, which the drop handler calls).
 */

const AUTH_IN: AuthState = { loggedIn: true, login: "examplechannel", userId: "123", scopes: [], missingScopes: [], clientIdSet: true };
const KICK_OUT = { loggedIn: false, scopes: [] as string[], title: "", categoryId: "", categoryName: "" };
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
const BLOCKED = { enabled: false, reason: "" };

function status(): ConnectionStatus {
  return {
    twitch: { state: "offline", detail: "" },
    youtube: { state: "idle", detail: "" },
    kick: { state: "idle", detail: "" },
    rumble: { state: "idle", detail: "" },
    overlay: overlayEndpoint(true, "127.0.0.1", 4777),
  };
}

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

function buttonNamed(host: ParentNode, name: string): HTMLButtonElement {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === name);
  if (!button) throw new Error(`no button named ${name}`);
  return button;
}

function field<T extends Element = HTMLElement>(host: ParentNode, testId: string): T {
  const node = host.querySelector<T>(`[data-testid="${testId}"]`);
  if (!node) throw new Error(`no element with test id ${testId}`);
  return node;
}

describe("the dashboard layout editor", () => {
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

  it("shows the size toggle and the chat-side control in edit mode", async () => {
    const changes: ReturnType<typeof defaultDashboardLayout>[] = [];
    const page = await mount(
      createElement(
        DashboardView,
        desk({
          layout: setDashboardPanelSize(undefined, "mod-log", "wide"),
          onLayoutChange: (next) => changes.push(next),
        }),
      ),
    );
    await act(async () => {
      buttonNamed(page, "Edit layout").click();
    });
    // The editor bar is up, with a chat-side control beside Reset.
    expect(field(page, "dashboard-layout-editor")).toBeTruthy();
    expect(buttonNamed(page, "Right").getAttribute("aria-pressed")).toBe("true");
    expect(buttonNamed(page, "Left").getAttribute("aria-pressed")).toBe("false");
    // Each chat-side button sits on the side it selects: Left first, Right second.
    const chatSide = field(page, "dashboard-layout-editor").querySelector('[aria-label="Chat side"]');
    expect(chatSide).toBeTruthy();
    expect([...(chatSide?.querySelectorAll("button") ?? [])].map((button) => button.textContent?.trim())).toEqual([
      "Left",
      "Right",
    ]);
    // The wide default (readiness) reads Wide; the explicit wide mod-log reads Wide too.
    expect(buttonNamed(page, "Wide")).toBeTruthy();
    // A square default (quick poll) reads Square.
    const pollSize = field<HTMLButtonElement>(page, "dash-slot-size-quick-poll");
    expect(pollSize.textContent?.trim()).toBe("Square");
    expect(pollSize.getAttribute("aria-pressed")).toBe("false");
  });

  it("sends the toggled size and the chat side through onLayoutChange", async () => {
    const changes: ReturnType<typeof defaultDashboardLayout>[] = [];
    const page = await mount(
      createElement(
        DashboardView,
        desk({
          onLayoutChange: (next) => changes.push(next),
        }),
      ),
    );
    await act(async () => {
      buttonNamed(page, "Edit layout").click();
    });
    await act(async () => {
      field<HTMLButtonElement>(page, "dash-slot-size-quick-poll").click();
    });
    // Quick poll becomes explicitly wide; everything else stays on registry defaults.
    expect(changes).toHaveLength(1);
    expect(changes[0].sizes).toEqual({ "quick-poll": "wide" });
    await act(async () => {
      buttonNamed(page, "Left").click();
    });
    expect(changes).toHaveLength(2);
    expect(changes[1].chatSide).toBe("left");
  });

  it("makes every slot draggable in edit mode", async () => {
    const page = await mount(createElement(DashboardView, desk()));
    await act(async () => {
      buttonNamed(page, "Edit layout").click();
    });
    const slots = [...page.querySelectorAll(".dash-slot")];
    expect(slots.length).toBeGreaterThan(0);
    for (const slot of slots) expect(slot.getAttribute("draggable")).toBe("true");
  });
});
