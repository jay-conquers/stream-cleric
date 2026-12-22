// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DeskTabs } from "../src/renderer/components/DeskTabs";
import type { DeskView } from "../src/shared/desk-tabs";
import type { PlatformSelection } from "../src/shared/platform/selection";

const BOTH: PlatformSelection = { confirmed: true, enabled: ["twitch", "youtube"] };

/**
 * Panels cannot be hidden any more. Shift+F10, or a right-click, on a page of the
 * On stream row used to open a Hide tab menu. It opens nothing now: the menu is
 * gone, the browser's own menu is not held back, and no shortcut is advertised.
 */
describe("no Hide tab on the desk's pages", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  function mount(view: DeskView, onOpen: (view: DeskView) => void = () => undefined): void {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(DeskTabs, { view, platforms: BOTH, onOpen }));
    });
  }

  it("opens nothing on Shift+F10 or on a right-click, and the page still opens", async () => {
    const opened: DeskView[] = [];
    mount("chat", (view) => opened.push(view));
    const tab = host!.querySelector<HTMLButtonElement>('[data-testid="desk-tab-tts"]');
    expect(tab).not.toBeNull();
    expect(tab?.getAttribute("aria-keyshortcuts")).toBeNull();
    expect(tab?.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }))).toBe(true);
    expect(tab?.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }))).toBe(true);
    expect(tab?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))).toBe(true);
    expect(host!.textContent).not.toContain("Hide tab");
    expect(host!.querySelector('[data-testid="hide-tab"]')).toBeNull();
    expect(host!.querySelector('[data-testid="hide-tab-menu"]')).toBeNull();
    expect(host!.querySelector('[role="menu"]')).toBeNull();
    // The button is only a page link.
    await act(async () => {
      tab?.click();
    });
    expect(opened).toEqual(["tts"]);
  });

  it("has no Hide tab menu anywhere in the bar", () => {
    for (const view of ["desk", "dashboard", "events", "chat", "tts", "ask", "bot", "settings"] as const) {
      mount(view);
      expect(host!.querySelector(".tab-menu"), view).toBeNull();
      expect(host!.querySelector(".tab-menu-host"), view).toBeNull();
      expect(host!.querySelector('[role="menu"]'), view).toBeNull();
      expect(host!.querySelector('[aria-keyshortcuts]'), view).toBeNull();
      expect(host!.textContent, view).not.toContain("Hide tab");
      expect(host!.textContent, view).not.toContain("Right-click");
      act(() => root?.unmount());
      host?.remove();
      root = null;
      host = null;
    }
  });
});
