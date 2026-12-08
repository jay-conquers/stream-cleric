// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { McpConfirmDialog } from "../src/renderer/components/McpConfirmDialog";

describe("mcp confirmation dialog", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("shows the sentence and reports Allow or Deny", () => {
    const answers: string[] = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(McpConfirmDialog, {
        sentence: "Cursor wants to time out @someone for 10 minutes.",
        onAnswer: (answer) => answers.push(answer),
      }));
    });
    expect(host.textContent).toContain("Cursor wants to time out @someone for 10 minutes.");
    const deny = host.querySelector<HTMLButtonElement>("[data-testid='mcp-confirm-deny']");
    const allow = host.querySelector<HTMLButtonElement>("[data-testid='mcp-confirm-allow']");
    act(() => deny?.click());
    act(() => allow?.click());
    expect(answers).toEqual(["deny", "allow"]);
  });
});
