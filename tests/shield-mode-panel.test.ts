// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ShieldModePanel } from "../src/renderer/components/ShieldModePanel";
import type { ShieldModeView } from "../src/shared/chat-settings";

const ON: ShieldModeView = { active: true, moderatorName: "Mod", lastActivatedAt: 1_000 };
const OFF: ShieldModeView = { active: false, moderatorName: "", lastActivatedAt: 1_000 };
const ON_AGAIN: ShieldModeView = { active: true, moderatorName: "Other Mod", lastActivatedAt: 2_000 };

describe("ShieldModePanel confirm", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  function render(shield: ShieldModeView): void {
    if (!host) {
      host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
    }
    act(() => {
      root?.render(createElement(ShieldModePanel, { shield, canManage: true }));
    });
  }

  function button(text: string): HTMLButtonElement | undefined {
    return [...(host?.querySelectorAll("button") ?? [])].find((candidate) => candidate.textContent === text);
  }

  it("disarms an armed confirm when the shield state changes externally", () => {
    render(ON);
    // Arm the two-step confirm.
    act(() => {
      button("Turn shield mode off")?.click();
    });
    expect(host?.textContent).toContain("Turn shield mode off?");
    expect(button("Turn off")).toBeDefined();

    // Shield mode is turned off and back on from outside the panel while
    // the confirm is armed: the confirm must not survive the flip.
    render(OFF);
    render(ON_AGAIN);
    expect(host?.textContent).not.toContain("Turn shield mode off?");
    expect(button("Turn off")).toBeUndefined();
    // Turning off takes a fresh click on the (unarmed) button again.
    expect(button("Turn shield mode off")).toBeDefined();
  });

  it("keeps an armed confirm while the observed state does not change", () => {
    render(ON);
    act(() => {
      button("Turn shield mode off")?.click();
    });
    render(ON);
    expect(host?.textContent).toContain("Turn shield mode off?");
    expect(button("Turn off")).toBeDefined();
  });
});
