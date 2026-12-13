// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Modal } from "../src/renderer/components/Modal";

describe("shared Modal", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  function mount(props: { onClose?: () => void }): HTMLDivElement {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        createElement(
          Modal,
          { labelledBy: "modal-title", testId: "test-modal", onClose: props.onClose },
          createElement("h2", { id: "modal-title" }, "A dialog"),
          createElement("button", { type: "button", "data-testid": "first" }, "First"),
          createElement("button", { type: "button", "data-testid": "second" }, "Second"),
        ),
      );
    });
    return host;
  }

  it("renders a labelled modal dialog on the shared scrim", () => {
    const page = mount({});
    const dialog = page.querySelector("[data-testid='test-modal']");
    expect(dialog?.getAttribute("role")).toBe("dialog");
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(dialog?.getAttribute("aria-labelledby")).toBe("modal-title");
    expect(dialog?.classList.contains("modal")).toBe(true);
    expect(dialog?.parentElement?.classList.contains("modal-back")).toBe(true);
  });

  it("moves focus to the first focusable control on open", () => {
    const page = mount({});
    const first = page.querySelector("[data-testid='first']");
    expect(document.activeElement).toBe(first);
  });

  it("calls onClose on Escape when the caller offers one", () => {
    let closed = 0;
    mount({
      onClose: () => {
        closed += 1;
      },
    });
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(closed).toBe(1);
  });

  it("ignores Escape when no onClose is offered (a dialog that must be answered)", () => {
    const page = mount({});
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(page.querySelector("[data-testid='test-modal']")).not.toBeNull();
  });
});
