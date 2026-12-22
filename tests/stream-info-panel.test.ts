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
import type { StreamEditRequest } from "../src/shared/stream-edit";
import type { AuthState, ConnectionStatus, StreamInfo } from "../src/shared/types";
import { DashboardView } from "../src/renderer/components/DashboardView";
import { EventsPanel } from "../src/renderer/components/EventsPanel";
import { StreamInfoView } from "../src/renderer/components/StreamInfoView";

/**
 * The Stream info page is a panel on the dashboard now. These pin what moved
 * with it: the editor in the panel sends the same save requests the page did,
 * and a jump to Stream info lands on that panel.
 */

const AUTH_IN: AuthState = { loggedIn: true, login: "examplechannel", userId: "123", scopes: ["channel:manage:broadcast"], missingScopes: [], clientIdSet: true };
const AUTH_OUT: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: true };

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

const YOUTUBE_IN = { loggedIn: true, scopes: [] as string[], title: "SaGa prep stream" };
const KICK_OUT = { loggedIn: false, scopes: [] as string[], title: "", categoryId: "", categoryName: "" };

function status(): ConnectionStatus {
  return {
    twitch: { state: "idle", detail: "" },
    youtube: { state: "idle", detail: "" },
    kick: { state: "idle", detail: "" },
    rumble: { state: "idle", detail: "" },
    overlay: overlayEndpoint(false, "127.0.0.1", 4777),
  };
}

function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function pressEnter(element: Element): void {
  element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
}

function submit(form: Element | null): void {
  if (!form) throw new Error("form did not render");
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

function buttonNamed(host: ParentNode, name: string): HTMLButtonElement {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === name);
  if (!button) throw new Error(`no button named ${name}`);
  return button;
}

describe("the Stream info editor in the dashboard panel", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const requests: StreamEditRequest[] = [];

  beforeEach(() => {
    requests.length = 0;
  });

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  function editor(enabledIds: string[]) {
    return createElement(StreamInfoView, {
      embedded: true,
      auth: AUTH_IN,
      stream: STREAM,
      chatChannel: "examplechannel",
      enabledIds,
      youtube: YOUTUBE_IN,
      kick: KICK_OUT,
      onSave: (request: StreamEditRequest) => {
        requests.push(request);
        return Promise.resolve({ stream: null, results: [] });
      },
      onSearch: () => Promise.resolve([]),
      onLogin: () => undefined,
      onOpenSettings: () => undefined,
    });
  }

  async function mount(element: ReturnType<typeof createElement>): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(element);
    });
    return host;
  }

  it("sends the edited Twitch tags with a save, from the panel", async () => {
    const page = await mount(editor(["twitch"]));
    const tagInput = page.querySelector<HTMLInputElement>("#tag-input");
    expect(tagInput).not.toBeNull();
    await act(async () => {
      setValue(tagInput!, "cozy");
    });
    await act(async () => {
      pressEnter(tagInput!);
    });
    // The new tag is on the card as a chip before anything is saved.
    expect([...page.querySelectorAll(".chip")].map((chip) => chip.textContent)).toEqual(["retro×", "cozy×"]);

    await act(async () => {
      submit(page.querySelector('form[data-testid="stream-panel"]'));
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      applyAll: false,
      title: "The run continues",
      edits: [{ platform: "twitch", title: "The run continues", gameId: "509658", tags: ["retro", "cozy"] }],
    });
  });

  it("lets a tag be taken off again before the save", async () => {
    const page = await mount(editor(["twitch"]));
    await act(async () => {
      page.querySelectorAll<HTMLButtonElement>(".chip")[0].click();
    });
    await act(async () => {
      submit(page.querySelector('form[data-testid="stream-panel"]'));
    });
    expect(requests[0].edits[0]).toEqual({ platform: "twitch", title: "The run continues", gameId: "509658", tags: [] });
  });

  it("rides the current Twitch tags along on a title-only save", async () => {
    // The planner replaces tags when a save leaves them out, so a title edit must still send them.
    const page = await mount(editor(["twitch"]));
    await act(async () => {
      setValue(page.querySelector<HTMLTextAreaElement>('textarea[data-testid="stream-title"]')!, "A fresh title");
    });
    await act(async () => {
      submit(page.querySelector('form[data-testid="stream-panel"]'));
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].edits[0]).toMatchObject({ platform: "twitch", title: "A fresh title", gameId: "509658" });
    expect(requests[0].edits[0].tags).toEqual(["retro"]);
  });

  it("applies one title to every enabled platform, the way the page did", async () => {
    const page = await mount(editor(["twitch", "youtube"]));
    // Nothing is typed in a shared box until the streamer asks for one.
    expect(page.querySelector('[data-testid="apply-all"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="shared-title"]')).toBeNull();

    await act(async () => {
      page.querySelector<HTMLInputElement>('[data-testid="apply-all"]')!.click();
    });
    const shared = page.querySelector<HTMLTextAreaElement>('[data-testid="shared-title"]');
    expect(shared).not.toBeNull();
    await act(async () => {
      setValue(shared!, "One title everywhere");
    });
    await act(async () => {
      submit(page.querySelector("form"));
    });
    expect(requests).toHaveLength(1);
    expect(requests[0].applyAll).toBe(true);
    expect(requests[0].title).toBe("One title everywhere");
    // Each platform's own draft rides along, so a save never drops a category or the Twitch tags.
    expect(requests[0].edits).toHaveLength(2);
    expect(requests[0].edits[0]).toMatchObject({ platform: "twitch", gameId: "509658", tags: ["retro"] });
    expect(requests[0].edits[1]).toMatchObject({ platform: "youtube", title: "SaGa prep stream" });
  });

  it("changes only the root class when embedded, and keeps the page's test id and content", () => {
    const props = {
      auth: AUTH_IN,
      stream: STREAM,
      chatChannel: "examplechannel",
      enabledIds: ["twitch"],
      youtube: YOUTUBE_IN,
      kick: KICK_OUT,
      onSave: () => Promise.resolve({ stream: null, results: [] }),
      onSearch: () => Promise.resolve([]),
      onLogin: () => undefined,
      onOpenSettings: () => undefined,
    };
    const page = renderToStaticMarkup(createElement(StreamInfoView, props));
    const panel = renderToStaticMarkup(createElement(StreamInfoView, { ...props, embedded: true }));
    expect(page).toContain('<section class="stream-page" data-testid="stream-info">');
    expect(panel).toContain('<section class="stream-page embedded" data-testid="stream-info">');
    // Everything inside the root is the same editor.
    const inside = (html: string) => html.slice(html.indexOf('<div class="stream-page-inner">'));
    expect(inside(panel)).toBe(inside(page));
  });
});

describe("jumps to Stream info", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  let scrollIntoView: ReturnType<typeof vi.fn> | null = null;

  beforeEach(() => {
    // happy-dom does not scroll. Record what the panel is asked to do instead.
    scrollIntoView = vi.fn();
    (HTMLElement.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scrollIntoView;
  });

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

  const BLOCKED = { enabled: false, reason: "" };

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
      youtube: YOUTUBE_IN,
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

  it("hand the Quick actions button to the panel, and only open the dashboard without that hand-off", async () => {
    const opened: string[] = [];
    const jumps: number[] = [];
    const page = await mount(
      createElement(EventsPanel, {
        messages: [],
        overlayUrl: "http://127.0.0.1:4777/overlay",
        onOpenView: (view) => opened.push(view),
        onOpenStreamInfo: () => jumps.push(1),
      }),
    );
    await act(async () => {
      buttonNamed(page, "Stream info").click();
    });
    expect(jumps).toHaveLength(1);
    expect(opened).toEqual([]);
    act(() => root?.unmount());
    host?.remove();

    const plain = await mount(createElement(EventsPanel, { messages: [], overlayUrl: "", onOpenView: (view) => opened.push(view) }));
    await act(async () => {
      buttonNamed(plain, "Stream info").click();
    });
    expect(opened).toEqual(["dashboard"]);
  });

  it("put the panel in view and focus it when the jump lands, then let the flag go", async () => {
    let handled = 0;
    const props = desk();
    const page = await mount(
      createElement(function FocusHarness() {
        const [focus, setFocus] = useState(false);
        return createElement(DashboardView, {
          ...props,
          onOpenStreamInfo: () => setFocus(true),
          focusStreamInfo: focus,
          onStreamInfoFocusHandled: () => {
            handled += 1;
            setFocus(false);
          },
        });
      }),
    );
    const panel = page.querySelector<HTMLElement>('[data-testid="dashboard-stream-info"]');
    expect(panel).not.toBeNull();
    expect(panel!.tabIndex).toBe(-1);
    expect(handled).toBe(0);
    expect(document.activeElement).not.toBe(panel);

    // The dashboard is already the view, so the jump is only the focus.
    await act(async () => {
      buttonNamed(page.querySelector('[data-testid="dashboard-events"]')!, "Stream info").click();
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(document.activeElement).toBe(panel);
    expect(handled).toBe(1);

    // A second jump fires again: the flag was handed back, so it can be raised afresh.
    await act(async () => {
      buttonNamed(page.querySelector('[data-testid="dashboard-events"]')!, "Stream info").click();
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(handled).toBe(2);
  });

  it("count a jump as handled when the streamer has the panel turned off", async () => {
    let handled = 0;
    let jumps = 0;
    const props = desk({ layout: setDashboardPanelShown(undefined, "stream-info", false) });
    const page = await mount(
      createElement(function OffHarness() {
        const [focus, setFocus] = useState(false);
        return createElement(DashboardView, {
          ...props,
          onOpenStreamInfo: () => {
            jumps += 1;
            setFocus(true);
          },
          focusStreamInfo: focus,
          onStreamInfoFocusHandled: () => {
            handled += 1;
            setFocus(false);
          },
        });
      }),
    );
    expect(page.querySelector('[data-testid="dashboard-stream-info"]')).toBeNull();
    // The rest of the dashboard is still there, Quick actions included.
    expect(page.querySelector('[data-testid="dashboard-events"]')).not.toBeNull();
    await act(async () => {
      buttonNamed(page, "Stream info").click();
    });
    expect(jumps).toBe(1);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(handled).toBe(1);
  });

  it("bring the panel up beside the first-run guide, whose sign-in and title steps open Stream info", async () => {
    const opened: string[] = [];
    const props = desk({ auth: AUTH_OUT, stream: null, onOpenView: (view) => opened.push(view) });
    let jumps = 0;
    const page = await mount(
      createElement(function GuideHarness() {
        const [focus, setFocus] = useState(false);
        return createElement(DashboardView, {
          ...props,
          onOpenStreamInfo: () => {
            jumps += 1;
            setFocus(true);
          },
          focusStreamInfo: focus,
          onStreamInfoFocusHandled: () => setFocus(false),
        });
      }),
    );
    // An untouched desk: the guide is the page, and the panel is not on it.
    expect(page.querySelector('[data-testid="dashboard-setup-guide"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="dashboard-stream-info"]')).toBeNull();
    expect(buttonNamed(page.querySelector('[data-setup-step="connect"]')!, "Open").className).toContain("primary");

    await act(async () => {
      buttonNamed(page.querySelector('[data-setup-step="connect"]')!, "Open").click();
    });
    // The panel comes up beside the guide, and the jump focuses it.
    expect(jumps).toBe(1);
    expect(opened).toEqual([]);
    const panel = page.querySelector<HTMLElement>('[data-testid="dashboard-stream-info"]');
    expect(panel).not.toBeNull();
    expect(page.querySelector('[data-testid="dashboard-setup-guide"]')).not.toBeNull();
    expect(document.activeElement).toBe(panel);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    // It carries the editor's sign-in action, which is the point of the step.
    expect(page.textContent).toContain("Log in with Twitch");

    // The title step opens the same panel; the other steps still open their own pages.
    await act(async () => {
      buttonNamed(page.querySelector('[data-setup-step="title"]')!, "Open").click();
    });
    await act(async () => {
      buttonNamed(page.querySelector('[data-setup-step="bot"]')!, "Open").click();
    });
    expect(jumps).toBe(2);
    expect(opened).toEqual(["bot"]);

    // The guide still hides every other panel.
    expect(page.querySelector('[data-testid="dashboard-readiness"]')).toBeNull();
  });

  it("leave the panel off beside the guide when the streamer turned it off", async () => {
    const props = desk({ auth: AUTH_OUT, stream: null, layout: setDashboardPanelShown(undefined, "stream-info", false) });
    let jumps = 0;
    let handled = 0;
    const page = await mount(
      createElement(function GuideOffHarness() {
        const [focus, setFocus] = useState(false);
        return createElement(DashboardView, {
          ...props,
          onOpenStreamInfo: () => {
            jumps += 1;
            setFocus(true);
          },
          focusStreamInfo: focus,
          onStreamInfoFocusHandled: () => {
            handled += 1;
            setFocus(false);
          },
        });
      }),
    );
    await act(async () => {
      buttonNamed(page.querySelector('[data-setup-step="connect"]')!, "Open").click();
    });
    expect(jumps).toBe(1);
    expect(page.querySelector('[data-testid="dashboard-stream-info"]')).toBeNull();
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(handled).toBe(1);
  });
});
