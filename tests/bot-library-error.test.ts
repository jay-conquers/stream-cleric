// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { BotView, IDLE_BOT } from "../src/renderer/components/BotView";
import type { StreamClericApi } from "../src/shared/api";

/**
 * A bot mutation used to leave only the page-level banner to explain the
 * failure, which is easy to miss from a card further down (and, with the bot
 * server unreachable, already said the same thing on mount). The shared card
 * now carries the failed action's own sentence.
 */

function setControl(element: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element?.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("bot library action errors", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  it("shows the failed add and remove on the quotes card, and keeps the typed quote", async () => {
    window.streamCleric = {
      onEvent: () => () => undefined,
      botLink: async () => ({ mode: "server", serverUrl: "http://127.0.0.1:1", tokenSet: true }),
      botState: async () => ({ ...IDLE_BOT, status: "Ready.", quotes: [{ id: 7, text: "old quote", by: "someone", at: 1 }] }),
      botSaveExtras: async (patch: { replaceQuotes?: boolean }) => {
        throw new Error(patch.replaceQuotes ? "Could not remove that quote." : "Could not add that quote.");
      },
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(BotView, { enabledIds: ["twitch"] }));
    });
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    // Quotes is its own Commands sub-view, not a card under the command lists.
    await act(async () => {
      host?.querySelector<HTMLButtonElement>('[data-testid="bot-command-view-quotes"]')?.click();
    });

    act(() => setControl(host?.querySelector<HTMLTextAreaElement>("[data-testid='quote-text']") ?? null, "a new quote"));
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='quote-add']")?.click();
    });
    const error = (): Element | null => host?.querySelector("[data-testid='bot-library-error']") ?? null;
    expect(error()?.textContent).toBe("Could not add that quote.");
    // A failed add keeps the draft, exactly as a failed save keeps the form.
    expect(host.querySelector<HTMLTextAreaElement>("[data-testid='quote-text']")?.value).toBe("a new quote");

    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='quote-remove-7']")?.click();
    });
    expect(error()?.textContent).toBe("Could not remove that quote.");
  });
});
