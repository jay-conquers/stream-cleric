// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const happy = (globalThis as { happyDOM?: { settings: { disableIframePageLoading: boolean; enableIframePageLoading: boolean } } }).happyDOM;
if (happy) {
  happy.settings.disableIframePageLoading = false;
  happy.settings.enableIframePageLoading = true;
}
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { OverlayCanvas } from "../src/renderer/components/OverlayCanvas";
import type { OverlayCanvasPatch, ResolvedLayout, ResolvedWidget } from "../src/shared/overlay-layout";

describe("resolution menu", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("confirms 4K, rejects a bad custom size, and undoes a scale", async () => {
    const calls: OverlayCanvasPatch[] = [];
    const layout = makeLayout();
    mount(layout, async (patch) => {
      calls.push(patch);
      if (!patch.width || !patch.height) return null;
      return { ...layout, width: patch.width, height: patch.height };
    });

    const select = requiredSelect(host, "resolution");
    expect(select.value).toBe("1920x1080");
    expect(select.textContent).toContain("854×480 (480p)");
    expect(select.textContent).toContain("3840×2160 (4K)");
    expect(host?.textContent).toContain("Set the OBS browser source to 1920×1080.");

    await act(async () => {
      setSelect(select, "3840x2160");
    });
    expect(host?.textContent).toContain("Change this layout to 3840×2160?");
    expect(host?.textContent).toContain("Scale widgets");
    expect(host?.textContent).toContain("keeps each widget's shape");
    expect(host?.textContent).toContain("ends up on the canvas");
    expect(host?.textContent).toContain("Keep pixel positions");
    expect(host?.textContent).toContain("A shared widget moves only on this layout.");
    expect(host?.textContent).not.toContain("twice the new canvas");

    await act(async () => {
      requiredButton(host, "resolution-cancel").click();
    });
    expect(host?.textContent).not.toContain("Change this layout to 3840×2160?");

    await act(async () => {
      setSelect(select, "custom");
    });
    const width = requiredInput(host, "resolution-width");
    const height = requiredInput(host, "resolution-height");
    await act(async () => {
      setValue(width, "nope");
      setValue(height, "480");
      requiredButton(host, "resolution-apply").click();
    });
    expect(host?.querySelector('[data-testid="resolution-error"]')?.textContent).toBe("Width must be a whole number.");

    await act(async () => {
      setValue(width, "100");
      setValue(height, "480");
      requiredButton(host, "resolution-apply").click();
    });
    expect(host?.querySelector('[data-testid="resolution-error"]')?.textContent).toBe("Width must be from 360 to 3840.");
    expect(calls).toEqual([]);

    await act(async () => {
      setValue(width, "1600");
      setValue(height, "900");
      requiredButton(host, "resolution-apply").click();
    });
    expect(host?.textContent).toContain("Change this layout to 1600×900?");
    await act(async () => {
      requiredButton(host, "resolution-keep").click();
    });
    expect(calls.at(-1)).toMatchObject({ width: 1600, height: 900, fit: "keep" });

    await act(async () => {
      setSelect(requiredSelect(host, "resolution"), "854x480");
    });
    await act(async () => {
      requiredButton(host, "resolution-scale").click();
    });
    expect(calls.at(-1)).toMatchObject({ width: 854, height: 480, fit: "scale" });

    const undo = [...(host?.querySelectorAll("button") ?? [])].find((button) => button.textContent === "Undo");
    if (!(undo instanceof HTMLButtonElement)) throw new Error("missing undo");
    expect(undo.disabled).toBe(false);
    await act(async () => {
      undo.click();
    });
    const restored = calls.at(-1);
    expect(restored).toMatchObject({ width: 1920, height: 1080 });
    expect(restored?.widgets?.some((widget) => widget.id === "chat-1")).toBe(true);
    expect(restored?.widgets?.some((widget) => widget.id === "alerts-1")).toBe(false);
  });

  function mount(layout: ResolvedLayout, onCanvas: (patch: OverlayCanvasPatch) => Promise<ResolvedLayout | null>): void {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(OverlayCanvas, {
        layout,
        previewUrl: "about:blank",
        liveDrag: false,
        onLiveDrag: () => undefined,
        onCommit: async () => undefined,
        onPreview: () => undefined,
        onSettle: () => undefined,
        onPresence: async () => undefined,
        onStack: async () => undefined,
        onCanvas,
        onDuplicate: async () => undefined,
        onUseEverywhere: async () => undefined,
      }));
    });
  }
});

function makeLayout(): ResolvedLayout {
  const chat: ResolvedWidget = widget("chat-1", "builtin.chat", "Chat", { x: 1632, y: 0, width: 288, height: 1080, rotation: 0 }, true);
  const alerts: ResolvedWidget = widget("alerts-1", "builtin.alerts", "Alerts", { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 }, true);
  return {
    id: "main",
    name: "Main",
    width: 1920,
    height: 1080,
    grid: 8,
    snap: true,
    guides: true,
    primaryPlatform: "twitch",
    widgets: [chat, alerts],
  };
}

function widget(id: string, type: string, name: string, transform: ResolvedWidget["transform"], shared: boolean): ResolvedWidget {
  return {
    id,
    type,
    name,
    z: 1,
    locked: type === "builtin.alerts",
    hidden: false,
    opacity: 1,
    transform,
    settings: {},
    packageId: null,
    placeholder: false,
    shared,
  };
}

function requiredSelect(host: HTMLDivElement | null, testId: string): HTMLSelectElement {
  const node = host?.querySelector(`[data-testid="${testId}"]`);
  if (!(node instanceof HTMLSelectElement)) throw new Error(`missing ${testId}`);
  return node;
}

function requiredInput(host: HTMLDivElement | null, testId: string): HTMLInputElement {
  const node = host?.querySelector(`[data-testid="${testId}"]`);
  if (!(node instanceof HTMLInputElement)) throw new Error(`missing ${testId}`);
  return node;
}

function requiredButton(host: HTMLDivElement | null, testId: string): HTMLButtonElement {
  const node = host?.querySelector(`[data-testid="${testId}"]`);
  if (!(node instanceof HTMLButtonElement)) throw new Error(`missing ${testId}`);
  return node;
}

function setSelect(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function setValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
