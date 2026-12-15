// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DeskTabs } from "../src/renderer/components/DeskTabs";
import { defaultTabs } from "../src/shared/desk-tabs";
import type { PlatformSelection } from "../src/shared/platform/selection";

const BOTH: PlatformSelection = { confirmed: true, enabled: ["twitch", "youtube"] };

describe("hide tab from the keyboard", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("opens Hide tab on Shift+F10 and hides that panel", async () => {
    const hidden: string[] = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(DeskTabs, {
        view: "chat",
        tabs: defaultTabs(),
        platforms: BOTH,
        onOpen: () => undefined,
        onHide: (id) => hidden.push(id),
      }));
    });
    const tab = host.querySelector<HTMLButtonElement>('[data-testid="desk-tab-tts"]');
    expect(tab?.getAttribute("aria-keyshortcuts")).toBe("Shift+F10");
    await act(async () => {
      tab?.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
    });
    expect(host.textContent).toContain("Hide tab");
    await act(async () => {
      host?.querySelector<HTMLButtonElement>('[data-testid="hide-tab"]')?.click();
    });
    expect(hidden).toEqual(["tts"]);
  });
});
