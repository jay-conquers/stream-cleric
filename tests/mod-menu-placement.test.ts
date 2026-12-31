// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { readFileSync } from "node:fs";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ModMenu } from "../src/renderer/components/ModMenu";
import { clampModMenuPlacement, MOD_MENU_MARGIN } from "../src/renderer/mod-menu-placement";
import type { ModerationOffer } from "../src/shared/moderation";
import type { ChatMessage } from "../src/shared/types";

const VIEWPORT = { width: 1280, height: 720 };
const MENU = { width: 232, height: 400 };
const LONG_NAME = "philosophicstudentzd0p8e";

const OFFER: ModerationOffer = {
  delete: { enabled: true, reason: "" },
  timeout: { enabled: true, reason: "" },
  ban: { enabled: true, reason: "" },
  unban: { enabled: true, reason: "" },
  warn: { enabled: true, reason: "" },
};

function message(displayName: string): ChatMessage {
  return {
    id: "m1",
    platform: "twitch",
    channel: "examplechannel",
    username: displayName.toLowerCase(),
    displayName,
    color: "#bf94ff",
    badges: [],
    segments: [{ type: "text", text: "hello" }],
    plainText: "hello",
    timestamp: Date.now(),
    kind: "chat",
  };
}

function ruleFor(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? "";
}

describe("moderation menu placement", () => {
  it("shifts up so a menu anchored near the bottom stays above the bottom margin", () => {
    const placement = clampModMenuPlacement({ x: 100, y: 710 }, MENU, VIEWPORT);
    expect(placement.top).toBeGreaterThanOrEqual(MOD_MENU_MARGIN);
    expect(placement.top + MENU.height).toBeLessThanOrEqual(VIEWPORT.height - MOD_MENU_MARGIN);
    expect(placement.top).toBe(VIEWPORT.height - MOD_MENU_MARGIN - MENU.height);
  });

  it("shifts left so a menu anchored near the right edge stays inside the right margin", () => {
    const placement = clampModMenuPlacement({ x: 1270, y: 100 }, MENU, VIEWPORT);
    expect(placement.left).toBeGreaterThanOrEqual(MOD_MENU_MARGIN);
    expect(placement.left + MENU.width).toBeLessThanOrEqual(VIEWPORT.width - MOD_MENU_MARGIN);
    expect(placement.left).toBe(VIEWPORT.width - MOD_MENU_MARGIN - MENU.width);
  });

  it("tops and caps a menu taller than the viewport so it scrolls inside the margins", () => {
    const tall = { width: 232, height: 1200 };
    const placement = clampModMenuPlacement({ x: 100, y: 700 }, tall, VIEWPORT);
    const renderedHeight = Math.min(tall.height, placement.maxHeight);
    expect(placement.top).toBe(MOD_MENU_MARGIN);
    expect(renderedHeight).toBe(VIEWPORT.height - MOD_MENU_MARGIN * 2);
    expect(placement.top + renderedHeight).toBe(VIEWPORT.height - MOD_MENU_MARGIN);
  });
});

describe("moderation menu content containment", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("truncates a long title name with an ellipsis and keeps the platform label inside", () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() =>
      root?.render(
        createElement(ModMenu, {
          message: message(LONG_NAME),
          offer: OFFER,
          x: 10,
          y: 10,
          onModerate: () => Promise.resolve(),
          onClose: () => undefined,
        }),
      ),
    );

    const menu = host.querySelector<HTMLElement>('[data-testid="mod-menu"]');
    const title = menu?.querySelector<HTMLElement>(".mod-menu-title");
    const name = menu?.querySelector<HTMLElement>('[data-testid="mod-menu-name"]');
    const platform = menu?.querySelector<HTMLElement>('[data-testid="mod-menu-platform"]');
    if (!menu || !title || !name || !platform) throw new Error("menu title did not render");

    expect(name.textContent).toBe(LONG_NAME);
    expect(name.className).toBe("mod-menu-name");
    expect(platform.className).toBe("mod-menu-platform");
    expect(title.contains(name)).toBe(true);
    expect(title.textContent).toContain(LONG_NAME);
    expect(title.textContent).toContain("Twitch");
    expect(menu.contains(platform)).toBe(true);
    expect(platform.parentElement).toBe(title);

    const css = readFileSync("src/renderer/styles.css", "utf8");
    const nameRule = ruleFor(css, ".mod-menu-name");
    expect(nameRule).toMatch(/min-width:\s*0/);
    expect(nameRule).toMatch(/overflow:\s*hidden/);
    expect(nameRule).toMatch(/text-overflow:\s*ellipsis/);
    expect(nameRule).toMatch(/white-space:\s*nowrap/);

    expect(ruleFor(css, ".mod-menu-platform")).toMatch(/flex:\s*0 0 auto/);

    const menuRule = ruleFor(css, ".mod-menu");
    expect(menuRule).toMatch(/max-height:\s*calc\(100vh - 16px\)/);
    expect(menuRule).toMatch(/overflow-y:\s*auto/);
  });
});
