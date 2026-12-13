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
import type { ResolvedLayout, ResolvedWidget, WidgetTransform } from "../src/shared/overlay-layout";

const BOX: WidgetTransform = { x: 10, y: 20, width: 100, height: 80, rotation: 0 };

describe("inspector number fields", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("keeps a typed X when a poll replaces the layout with the same numbers", async () => {
    const commits: WidgetTransform[] = [];
    const view = render(commits);
    const input = field(view, "inspector-x");
    expect(input.value).toBe("10");
    await act(async () => {
      input.focus();
      setValue(input, "42", "insertText");
    });
    expect(commits).toEqual([]);
    await act(async () => {
      root?.render(element(cloneLayout(view.layout), commits));
    });
    expect(field(view, "inspector-x").value).toBe("42");
    expect(commits).toEqual([]);
    await act(async () => {
      field(view, "inspector-x").blur();
    });
    expect(commits).toHaveLength(1);
    expect(commits[0]?.x).toBe(42);
  });

  it("commits X on Enter", async () => {
    const commits: WidgetTransform[] = [];
    const view = render(commits);
    const input = field(view, "inspector-x");
    await act(async () => {
      input.focus();
      setValue(input, "15", "insertText");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(commits).toHaveLength(1);
    expect(commits[0]?.x).toBe(15);
  });

  it("commits an arrow step", async () => {
    const commits: WidgetTransform[] = [];
    const view = render(commits);
    const input = field(view, "inspector-x");
    await act(async () => {
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(commits).toHaveLength(1);
    expect(commits[0]?.x).toBe(11);
    expect(field(view, "inspector-x").value).toBe("11");
  });

  it("commits a spinner change after a short pause", async () => {
    const commits: WidgetTransform[] = [];
    const view = render(commits);
    const input = field(view, "inspector-y");
    await act(async () => {
      input.focus();
      setValue(input, "21");
    });
    expect(commits).toEqual([]);
    // The commit lands after the step debounce (INSPECTOR_STEP_MS); poll
    // for it instead of sleeping a fixed span past the debounce.
    await act(async () => {
      const start = Date.now();
      while (commits.length === 0) {
        if (Date.now() - start > 4_000) throw new Error("timed out waiting for the spinner commit");
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    });
    expect(commits).toHaveLength(1);
    expect(commits[0]?.y).toBe(21);
  });

  function render(commits: WidgetTransform[]) {
    const layout = makeLayout();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(element(layout, commits));
    });
    return { layout, host };
  }
});

function element(layout: ResolvedLayout, commits: WidgetTransform[]) {
  return createElement(OverlayCanvas, {
    layout,
    previewUrl: "about:blank",
    liveDrag: false,
    initialSelectedId: "label-1",
    onLiveDrag: () => undefined,
    onCommit: async (_widgetId: string, transform: WidgetTransform) => {
      commits.push(transform);
    },
    onPreview: () => undefined,
    onSettle: () => undefined,
    onPresence: async () => undefined,
    onStack: async () => undefined,
    onCanvas: async () => undefined,
    onDuplicate: async () => undefined,
    onUseEverywhere: async () => undefined,
  });
}

function field(view: { host: HTMLDivElement }, testId: string): HTMLInputElement {
  const input = view.host.querySelector(`[data-testid="${testId}"]`);
  if (!(input instanceof HTMLInputElement)) throw new Error(`missing ${testId}`);
  return input;
}

function setValue(input: HTMLInputElement, value: string, inputType?: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  if (inputType) input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
  else input.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeLayout(): ResolvedLayout {
  const widget: ResolvedWidget = {
    id: "label-1",
    type: "builtin.label",
    name: "Label",
    z: 1,
    locked: false,
    hidden: false,
    opacity: 1,
    transform: { ...BOX },
    settings: {},
    packageId: null,
    placeholder: false,
    shared: false,
  };
  return {
    id: "layout-1",
    name: "Main",
    width: 1920,
    height: 1080,
    grid: 8,
    snap: true,
    guides: true,
    primaryPlatform: "twitch",
    widgets: [widget],
  };
}

function cloneLayout(layout: ResolvedLayout): ResolvedLayout {
  return {
    ...layout,
    widgets: layout.widgets.map((widget) => ({
      ...widget,
      transform: { ...widget.transform },
      settings: { ...widget.settings },
    })),
  };
}
