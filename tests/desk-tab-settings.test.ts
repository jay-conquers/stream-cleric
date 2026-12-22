// @vitest-environment happy-dom
import { act } from "react";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DeskTabs } from "../src/renderer/components/DeskTabs";
import type { DeskView } from "../src/shared/desk-tabs";
import type { PlatformSelection } from "../src/shared/platform/selection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BOTH: PlatformSelection = { confirmed: true, enabled: ["twitch", "youtube"] };

describe("settings tab and Chat", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("leaves Settings when Chat, Bot, or Dashboard is clicked", async () => {
    const opened: string[] = [];
    mount("settings", (view) => opened.push(view));
    const chat = button("desk-tab-chat");
    expect(chat.classList.contains("on")).toBe(false);
    await act(async () => {
      chat.click();
    });
    expect(opened).toEqual(["desk"]);

    // Stream info is a dashboard panel now: its tab is gone from the bar.
    expect(host?.querySelector('[data-testid="desk-tab-stream"]')).toBeNull();
    // Polls is a dashboard panel now too: its tab is gone from the bar as well.
    expect(host?.querySelector('[data-testid="desk-tab-polls"]')).toBeNull();
    await act(async () => {
      button("desk-tab-bot").click();
      button("desk-tab-dashboard").click();
    });
    expect(opened).toEqual(["desk", "bot", "dashboard"]);
  });

  it("does not reopen Chat when Chat is already showing", async () => {
    const opened: string[] = [];
    mount("desk", (view) => opened.push(view));
    expect(button("desk-tab-chat").classList.contains("on")).toBe(true);
    await act(async () => {
      button("desk-tab-chat").click();
    });
    expect(opened).toEqual([]);
  });

  it("opens Alerts & sounds from the On stream row, which has no Sound timers tab of its own", async () => {
    const opened: string[] = [];
    mount("events", (view) => opened.push(view));
    const tab = button("desk-tab-events");
    expect(tab.textContent).toBe("Alerts & sounds");
    expect(tab.classList.contains("on")).toBe(true);
    // Sound timers is a group of that page now, so it has no button on the row.
    expect(host?.querySelector('[data-testid="desk-tab-sound-timers"]')).toBeNull();
    expect(host?.textContent).not.toContain("Sound timers");
    // The row is Alerts & sounds, Overlay, and Voice. Speech and Ask are tabs of Voice, not buttons of their own.
    expect(host?.querySelectorAll('[data-testid="desk-sub"] button')).toHaveLength(3);
    expect(host?.textContent).toContain("Voice");
    expect(host?.textContent).not.toContain("Speech");
    expect(host?.textContent).not.toContain("Ask");
    await act(async () => {
      tab.click();
    });
    // The tab opens the page by its unchanged view id; the page itself opens on every group.
    expect(opened).toEqual(["events"]);
  });

  function mount(view: DeskView, onOpen: (view: string) => void): void {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(DeskTabs, {
        view,
        platforms: BOTH,
        onOpen,
      }));
    });
  }

  function button(testId: string): HTMLButtonElement {
    const node = host?.querySelector(`[data-testid="${testId}"]`);
    if (!(node instanceof HTMLButtonElement)) throw new Error(`missing ${testId}`);
    return node;
  }
});
