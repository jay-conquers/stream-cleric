// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const happy = (globalThis as { happyDOM?: { settings: { disableIframePageLoading: boolean } } }).happyDOM;
if (happy) happy.settings.disableIframePageLoading = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ChatOverlayView } from "../src/renderer/components/ChatOverlayView";
import type { StreamClericApi } from "../src/shared/api";
import { defaultChatOverlayFile, type ChatOverlayStyle } from "../src/shared/chat-overlay";

describe("Chat look preview", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  async function mount(recorded: { saved: ChatOverlayStyle[] }): Promise<HTMLDivElement> {
    const file = defaultChatOverlayFile();
    window.streamCleric = {
      onEvent: () => () => undefined,
      overlayLayoutState: async () => ({ active: false }),
      ttsState: async () => ({ builtin: { volume: 100 } }),
      soundTimersState: async () => ({ volume: 1 }),
      shoutoutClipState: async () => ({ volume: 1, normalizeLoudness: true }),
      saveChatPreset: async (next: ChatOverlayStyle) => {
        recorded.saved.push(next);
        return { ...file, presets: file.presets.map((item) => (item.id === next.id ? next : item)) };
      },
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(ChatOverlayView, {
        file,
        messages: [],
        enabledIds: ["twitch", "youtube"],
        overlayUrl: "http://127.0.0.1:4777/overlay/chat",
        onFile: () => undefined,
        fonts: [],
      }));
    });
    return host;
  }

  it("renders sample messages in the real overlay chat markup beside the settings", async () => {
    const recorded = { saved: [] as ChatOverlayStyle[] };
    const page = await mount(recorded);
    const preview = page.querySelector("[data-testid='chat-look-preview']");
    expect(preview).not.toBeNull();
    // Nothing is saved just by opening the pane.
    expect(recorded.saved).toEqual([]);

    const log = preview?.querySelector(".overlay-log");
    expect(log).not.toBeNull();
    // The same markup shape the overlay page paints: a row per message with a name.
    const rows = [...(preview?.querySelectorAll(".overlay-row") ?? [])];
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(preview?.textContent).toContain("Ace");
    expect(preview?.textContent).toContain("Moderator");
    expect(preview?.textContent).toContain("That last clip was perfect");
    // The emote sample renders as an image, like the overlay does.
    expect(preview?.querySelector(".overlay-row .emote")?.getAttribute("alt")).toBe("Kappa");
    // The caption names it as a preview.
    expect(page.querySelector("[data-testid='chat-look-preview-caption']")?.textContent).toContain("Preview.");
  });

  it("follows the draft as a control changes, without waiting for a save", async () => {
    const recorded = { saved: [] as ChatOverlayStyle[] };
    const page = await mount(recorded);
    const log = page.querySelector<HTMLElement>(".overlay-log");
    expect(log?.style.fontSize).toBe("28px");

    const slider = page.querySelector<HTMLInputElement>("[data-testid='chat-look-font-size']");
    expect(slider).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, "52");
      slider?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // The preview reads the same draft object the controls write: no save needed.
    expect(page.querySelector<HTMLElement>(".overlay-log")?.style.fontSize).toBe("52px");
    expect(recorded.saved).toEqual([]);
  });
});
