// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import fs from "node:fs";
import path from "node:path";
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

  it("tells Skip apart from saving a client ID, so the guide can focus step 1", async () => {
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
        onContinue: (_draft, how) => saved.push(how ?? "continue"),
        initialStep: "twitch",
      }));
    });
    const skip = [...host.querySelectorAll("button")].find((button) => button.textContent === "Skip for now");
    await act(async () => {
      skip?.click();
    });
    expect(saved).toEqual(["skip"]);
  });
});

describe("first-run checkbox", () => {
  it("does not pad the platform checkbox, which clipped the Twitch checkmark", () => {
    const css = fs.readFileSync(path.join("src", "renderer", "styles.css"), "utf8");
    expect(css).toContain('.first-run-card input:not([type="checkbox"]):not([type="radio"])');
    expect(css).toContain(".first-run-card .check-row input[type=\"checkbox\"]");
    expect(css).not.toMatch(/\.first-run-card input \{[^}]*padding:\s*8px 10px/);
  });
});
