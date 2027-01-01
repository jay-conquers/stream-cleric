// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const happy = (globalThis as { happyDOM?: { settings: { disableIframePageLoading: boolean } } }).happyDOM;
if (happy) happy.settings.disableIframePageLoading = true;

import { createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { BotView, IDLE_BOT } from "../src/renderer/components/BotView";
import { ChatOverlayView } from "../src/renderer/components/ChatOverlayView";
import type { StreamClericApi } from "../src/shared/api";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import { defaultShoutoutClips } from "../src/shared/shoutout-play";

/**
 * #983: the Shoutout clips volume slider lives on Overlay → Audio, and the Bot
 * library's Shoutout section mirrors it. Both are the one saved volume: each
 * reads `shoutoutClipState()` on mount and writes `saveShoutoutVolume`, so the
 * value a streamer sets in either place shows up in the other.
 */

/** The saved volume for these tests. 0.35 is distinctive: a hardcoded 100 would show. */
const SAVED = 0.35;

/** The bridge. The clip state answers with SAVED; both clip save paths are recorded. */
function bridge(): { api: StreamClericApi; volumeSaves: number[]; clipSaves: unknown[] } {
  const volumeSaves: number[] = [];
  const clipSaves: unknown[] = [];
  const api = {
    getSnapshot: async () => ({} as never),
    onEvent: () => () => undefined,
    botState: async () => IDLE_BOT,
    botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    shoutoutClipState: async () => ({ ...defaultShoutoutClips(), volume: SAVED }),
    saveShoutoutVolume: async (volume: number) => {
      volumeSaves.push(volume);
      return volume;
    },
    saveShoutoutClips: async (patch: Partial<ReturnType<typeof defaultShoutoutClips>>) => {
      clipSaves.push(patch);
      return { ...defaultShoutoutClips(), ...patch, volume: SAVED };
    },
    overlayLayoutState: async () => ({ active: false }),
    ttsState: async () => ({ builtin: { volume: 100 } }),
    soundTimersState: async () => ({ volume: 1 }),
    listFonts: async () => [],
  } as unknown as StreamClericApi;
  return { api, volumeSaves, clipSaves };
}

/** Set a controlled range input the way a person dragging it would. */
function setControl(element: HTMLInputElement | null, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
  element?.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("the Shoutout clips volume slider", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  /** Mount a tree over the bridge and let its first IPC answer land. */
  async function mount(element: ReactElement): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(element);
    });
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    return host;
  }

  function bot(): Promise<HTMLDivElement> {
    return mount(createElement(BotView, { enabledIds: ["twitch"] }));
  }

  it("is in the Bot library's Shoutout settings, showing the saved volume", async () => {
    const state = bridge();
    window.streamCleric = state.api;
    const page = await bot();
    const slider = page.querySelector<HTMLInputElement>('[data-testid="shoutout-volume"]');
    expect(slider).not.toBeNull();
    expect(slider!.type).toBe("range");
    expect(slider!.value).toBe("35");
    // The label carries the level, in the Overlay → Audio slider's shape.
    expect(slider!.parentElement?.textContent?.trim().startsWith("Clip volume 35")).toBe(true);
    // It sits in the Shoutout section, with the loudness switch it explains.
    const section = page.querySelector('[data-testid="shoutouts"]');
    expect(section?.querySelector('[data-testid="shoutout-volume"]')).not.toBeNull();
    expect(section?.querySelector("#shoutout-normalize")).not.toBeNull();
    // Nothing is saved by simply reading it.
    expect(state.volumeSaves).toEqual([]);
    expect(state.clipSaves).toEqual([]);
  });

  it("commits a move as the 0–1 fraction through saveShoutoutVolume only", async () => {
    const state = bridge();
    window.streamCleric = state.api;
    const page = await bot();
    const slider = page.querySelector<HTMLInputElement>('[data-testid="shoutout-volume"]');
    // The draft follows the drag; the save waits for the release.
    await act(async () => {
      setControl(slider, "50");
    });
    await act(async () => {
      setControl(slider, "60");
    });
    expect(state.volumeSaves).toEqual([]);
    expect(slider!.value).toBe("60");
    await act(async () => {
      slider!.dispatchEvent(new Event("pointerup", { bubbles: true }));
    });
    expect(state.volumeSaves).toEqual([0.6]);
    // The volume is not a ShoutoutClipSettings field: it never goes through saveShoutoutClips.
    expect(state.clipSaves).toEqual([]);
    // Leaving the slider commits the same way.
    await act(async () => {
      slider!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(state.volumeSaves).toEqual([0.6, 0.6]);
  });

  it("still renders on Overlay → Audio, off the same saved volume", async () => {
    const state = bridge();
    window.streamCleric = state.api;
    const page = await mount(createElement(ChatOverlayView, {
      file: defaultChatOverlayFile(),
      messages: [],
      overlayUrl: "http://127.0.0.1:4777/overlay/chat",
      onFile: () => undefined,
    }));
    const mixer = page.querySelector<HTMLInputElement>('[data-testid="mixer-shoutouts"]');
    expect(mixer).not.toBeNull();
    expect(mixer!.value).toBe("35");
    expect(mixer!.parentElement?.textContent?.trim().startsWith("Shoutout clips 35")).toBe(true);
    // The mixer's own loudness switch is still there, reading the same state.
    expect(page.querySelector("#mixer-shoutout-normalize")).not.toBeNull();
    await act(async () => {
      setControl(mixer, "45");
    });
    await act(async () => {
      mixer!.dispatchEvent(new Event("pointerup", { bubbles: true }));
    });
    expect(state.volumeSaves).toEqual([0.45]);
    expect(state.clipSaves).toEqual([]);
  });

  it("says in the Bot section where the other copy of the slider is", async () => {
    const state = bridge();
    window.streamCleric = state.api;
    const page = await bot();
    const shown = page.querySelector('[data-testid="shoutouts"]')?.textContent ?? "";
    expect(shown).toContain("The Clip volume slider here sets how loud the leveled clip is.");
    expect(shown).toContain("The same slider is on Overlay → Audio.");
    expect(shown).toContain("The official Twitch player can't use it.");
    // The old copy sent the streamer to Overlay → Audio for a slider that is now here too.
    expect(shown).not.toContain("The Shoutout clips slider on Overlay → Audio sets how loud the leveled clip is.");
  });
});
