// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { OverlayAddress } from "../src/renderer/components/OverlayAddress";

describe("overlay port field", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  async function mount(onPort: (port: number) => Promise<void>): Promise<HTMLInputElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(OverlayAddress, {
        url: "http://127.0.0.1:4777/overlay",
        listening: true,
        onPort,
      }));
    });
    const input = host.querySelector<HTMLInputElement>("#overlay-port");
    if (!input) throw new Error("missing overlay port");
    return input;
  }

  function typeInto(input: HTMLInputElement, value: string): void {
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: value }));
  }

  it("saves a new port on blur and keeps the saved port in the patch range", async () => {
    const saved: number[] = [];
    const input = await mount(async (port) => {
      saved.push(port);
    });
    expect(input.value).toBe("4777");
    expect(host?.textContent).toContain("Listening on 127.0.0.1:4777");

    await act(async () => {
      typeInto(input, "4801");
    });
    expect(input.value).toBe("4801");
    await act(async () => {
      input.blur();
    });
    expect(saved).toEqual([4801]);

    await act(async () => {
      typeInto(input, "80");
    });
    await act(async () => {
      input.blur();
    });
    expect(saved).toEqual([4801]);
    expect(host?.textContent).toContain("Overlay port must be between 1024 and 65535.");
  });

  it("shows the server error when the save is refused", async () => {
    const input = await mount(async () => {
      throw new Error("Error invoking remote method 'app:update-settings': Error: Overlay port must be between 1024 and 65535.");
    });
    await act(async () => {
      typeInto(input, "4801");
    });
    await act(async () => {
      input.blur();
    });
    expect(host?.textContent).toContain("Overlay port must be between 1024 and 65535.");
    expect(host?.textContent).not.toContain("Error invoking remote method");
  });
});
