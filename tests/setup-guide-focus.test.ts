// @vitest-environment happy-dom
import { act, useState } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { dashboardSetup } from "../src/shared/dashboard";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { AuthState, ConnectionStatus } from "../src/shared/types";
import { SetupGuide } from "../src/renderer/components/SetupGuide";

const AUTH_OUT: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false };

function status(): ConnectionStatus {
  return {
    twitch: { state: "idle", detail: "" },
    youtube: { state: "idle", detail: "" },
    kick: { state: "idle", detail: "" },
    rumble: { state: "idle", detail: "" },
    overlay: overlayEndpoint(false, "127.0.0.1", 4777),
  };
}

function setup() {
  return dashboardSetup({
    status: status(),
    auth: AUTH_OUT,
    enabledIds: ["twitch"],
    bot: null,
    enabledAlertCount: 0,
    titles: [""],
  });
}

describe("setup guide focus after skip", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("focuses the first open step, then drops the flag", async () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    function Harness() {
      const [focus, setFocus] = useState(true);
      return createElement(SetupGuide, {
        setup: setup(),
        onOpenView: () => undefined,
        focusFirstStep: focus,
        onFocusHandled: () => setFocus(false),
      });
    }
    await act(async () => {
      root?.render(createElement(Harness));
    });
    const button = host.querySelector<HTMLButtonElement>("[data-setup-step='connect'] button");
    expect(button?.className).toContain("primary");
    expect(document.activeElement).toBe(button);
    expect(button?.hasAttribute("autofocus")).toBe(false);
  });
});
