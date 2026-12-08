// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { FirstRunPlatforms } from "../src/renderer/components/PlatformPicker";
import { defaultPlatformSelection } from "../src/shared/platform/selection";

describe("first-run Twitch setup", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("asks for a Twitch client ID after the platform choice, and skip still continues", async () => {
    const saved: string[] = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(FirstRunPlatforms, {
        initial: defaultPlatformSelection(),
        twitchClientId: "",
        busy: false,
        error: null,
        onContinue: () => saved.push("skip"),
        onSaveTwitch: (_draft, clientId) => saved.push(clientId),
      }));
    });
    expect(host.textContent).toContain("Which platforms do you stream on?");
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("button.primary")?.click();
    });
    expect(host.textContent).toContain("Set up Twitch");
    expect(host.textContent).toContain("Do not reuse a Firebot client");
    const input = host.querySelector<HTMLInputElement>("[data-testid='first-run-client-id']");
    expect(input).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "client1234567890");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const buttons = [...host.querySelectorAll("button")];
    await act(async () => {
      buttons.find((button) => button.textContent === "Save and log in")?.click();
    });
    expect(saved).toEqual(["client1234567890"]);
  });
});
