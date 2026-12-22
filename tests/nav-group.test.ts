// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DeskTabs } from "../src/renderer/components/DeskTabs";
import { rememberOnStream, type DeskNav, type DeskView } from "../src/shared/desk-tabs";
import type { PlatformSelection } from "../src/shared/platform/selection";

const BOTH: PlatformSelection = { confirmed: true, enabled: ["twitch", "youtube"] };

function Harness({
  hidden = [],
  initialNav,
  initialView = "desk",
}: {
  hidden?: string[];
  initialNav?: DeskNav;
  initialView?: DeskView;
}) {
  const [view, setView] = useState<DeskView>(initialView);
  const [nav, setNav] = useState<DeskNav | undefined>(initialNav);
  const [opens, setOpens] = useState<DeskView[]>([]);
  return createElement(
    "div",
    { "data-opens": opens.join(",") },
    createElement(DeskTabs, {
      view,
      nav,
      tabs: { hidden },
      platforms: BOTH,
      onHide: () => undefined,
      onOpen: (next: DeskView) => {
        setOpens((current) => [...current, next]);
        setView(next);
        setNav((current) => rememberOnStream(current, next));
      },
    }),
  );
}

describe("top bar group memory", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  async function render(props: { hidden?: string[]; initialNav?: DeskNav; initialView?: DeskView } = {}): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(Harness, props));
    });
    return host;
  }

  function click(page: HTMLElement, testId: string): Promise<void> {
    return act(async () => {
      page.querySelector<HTMLButtonElement>(`[data-testid='${testId}']`)?.click();
    });
  }

  function current(page: HTMLElement, testId: string): boolean {
    return page.querySelector(`[data-testid='${testId}']`)?.className.includes(" on") === true;
  }

  it("opens Overlay from On stream, then returns to the last page instead of the first", async () => {
    const page = await render();
    await click(page, "desk-group-on-stream");
    expect(page.querySelector("[data-opens]")?.getAttribute("data-opens")).toBe("chat");
    expect(current(page, "desk-tab-overlay")).toBe(true);
    expect(current(page, "desk-tab-events")).toBe(false);
    // Events is the merged Alerts & sounds page. Sound timers is a group on it,
    // not a tab of its own any more.
    expect(page.textContent).toContain("Alerts & sounds");
    expect(page.textContent).not.toContain("Sound timers");
    // Stream info had a group of its own; it is a dashboard panel now.
    expect(page.textContent).not.toContain("Stream info");
    // Polls had a group of its own; it is a dashboard panel now.
    expect(page.textContent).not.toContain("Polls");
    expect(page.textContent).not.toContain("Background sounds");

    await click(page, "desk-tab-tts");
    expect(current(page, "desk-tab-tts")).toBe(true);

    await click(page, "desk-tab-chat");
    expect(page.querySelector("[data-testid='desk-sub']")).toBeNull();

    await click(page, "desk-group-on-stream");
    expect(current(page, "desk-tab-tts")).toBe(true);
    expect(current(page, "desk-tab-events")).toBe(false);
    expect(current(page, "desk-tab-overlay")).toBe(false);
    expect(page.querySelector("[data-opens]")?.getAttribute("data-opens")).toBe("chat,tts,desk,tts");
  });

  it("uses a saved page, and falls back to the first visible page when Overlay is hidden", async () => {
    const saved = await render({ initialNav: { onStream: "ask" } });
    await click(saved, "desk-group-on-stream");
    expect(current(saved, "desk-tab-ask")).toBe(true);
    expect(current(saved, "desk-tab-overlay")).toBe(false);

    act(() => root?.unmount());
    host?.remove();
    const hidden = await render({ hidden: ["overlay"] });
    await click(hidden, "desk-group-on-stream");
    expect(current(hidden, "desk-tab-events")).toBe(true);
    expect(hidden.querySelector("[data-testid='desk-tab-overlay']")).toBeNull();
    expect(hidden.querySelector("[data-opens]")?.getAttribute("data-opens")).toBe("events");
  });
});
