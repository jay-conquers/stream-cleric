// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ObsConnectionForm } from "../src/renderer/components/ObsConnectionForm";
import type { ObsConnectionPublic } from "../src/shared/obs-connection";

/**
 * The form's port field is free text. A rejected port used to sit in the field
 * while the saved value stayed put, so the screen looked saved. These are the
 * interaction checks; the shared validity rule itself is pinned in
 * tests/obs-websocket.test.ts.
 */

const OBS: ObsConnectionPublic = {
  host: "127.0.0.1",
  port: 4455,
  connect: false,
  allowRemote: false,
  hasPassword: false,
  connected: false,
  studioMode: false,
  scenes: [],
  notice: "",
};

function setControl(element: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element?.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("OBS connection form port field", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  function mount(onSave: (patch: { host?: string; port?: number; password?: string; connect?: boolean; allowRemote?: boolean }) => Promise<void>, obs: ObsConnectionPublic = OBS): HTMLDivElement {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(ObsConnectionForm, { obs, onSave }));
    });
    return host;
  }

  it("reverts a rejected port to the saved value and says which value was kept", () => {
    const saved: { port?: number }[] = [];
    const page = mount(async (patch) => {
      saved.push(patch);
    });
    const input = page.querySelector<HTMLInputElement>("#settings-obs-port");
    act(() => setControl(input, "99999"));
    act(() => {
      page.querySelector<HTMLButtonElement>("button")?.click();
    });
    // The saved value is unchanged, so the field now tells the truth.
    expect(page.querySelector<HTMLInputElement>("#settings-obs-port")?.value).toBe("4455");
    const note = page.querySelector("[data-testid='obs-port-note']");
    expect(note?.textContent).toBe("That port isn't valid — kept 4455.");
    // The save still carries the other fields, with the port left untouched.
    expect(saved).toEqual([{ host: "127.0.0.1", port: undefined, password: "", connect: false, allowRemote: false }]);
  });

  it("clears the note as soon as the streamer types a new port", () => {
    const page = mount(async () => undefined);
    act(() => setControl(page.querySelector<HTMLInputElement>("#settings-obs-port"), "abc"));
    act(() => {
      page.querySelector<HTMLButtonElement>("button")?.click();
    });
    expect(page.querySelector("[data-testid='obs-port-note']")).not.toBeNull();
    act(() => setControl(page.querySelector<HTMLInputElement>("#settings-obs-port"), "4"));
    expect(page.querySelector("[data-testid='obs-port-note']")).toBeNull();
  });

  it("saves a valid port exactly as before, with no note", () => {
    const saved: { port?: number }[] = [];
    const page = mount(async (patch) => {
      saved.push(patch);
    });
    act(() => setControl(page.querySelector<HTMLInputElement>("#settings-obs-port"), "4456"));
    act(() => {
      page.querySelector<HTMLButtonElement>("button")?.click();
    });
    expect(saved[0]?.port).toBe(4456);
    expect(page.querySelector<HTMLInputElement>("#settings-obs-port")?.value).toBe("4456");
    expect(page.querySelector("[data-testid='obs-port-note']")).toBeNull();
  });
});
