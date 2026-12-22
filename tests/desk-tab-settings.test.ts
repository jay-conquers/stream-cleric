// @vitest-environment happy-dom
import { act } from "react";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DeskTabs } from "../src/renderer/components/DeskTabs";
import { defaultTabs } from "../src/shared/desk-tabs";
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

  function mount(view: "settings" | "desk", onOpen: (view: string) => void): void {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(DeskTabs, {
        view,
        tabs: defaultTabs(),
        platforms: BOTH,
        onOpen,
        onHide: () => undefined,
      }));
    });
  }

  function button(testId: string): HTMLButtonElement {
    const node = host?.querySelector(`[data-testid="${testId}"]`);
    if (!(node instanceof HTMLButtonElement)) throw new Error(`missing ${testId}`);
    return node;
  }
});
