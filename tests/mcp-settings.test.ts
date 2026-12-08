// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { McpSettings } from "../src/renderer/components/McpSettings";
import type { McpPublicState } from "../src/shared/mcp";
import type { StreamClericApi } from "../src/shared/api";

describe("assistant token settings", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  it("shows a generated token once and drops it when Done is clicked", async () => {
    const secret = "shown-once-token-value";
    let state: McpPublicState = { enabled: false, tokens: [] };
    window.streamCleric = {
      mcpState: async () => state,
      mcpSetEnabled: async (enabled: boolean) => {
        state = { ...state, enabled };
        return state;
      },
      mcpGenerate: async (label: string) => {
        state = { enabled: state.enabled, tokens: [...state.tokens, { id: "tok-1", label, createdAt: 1 }] };
        return { secret, state };
      },
      mcpRevoke: async (id: string) => {
        state = { ...state, tokens: state.tokens.filter((token) => token.id !== id) };
        return state;
      },
    } as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(McpSettings, { overlayPort: 4777 }));
    });
    expect(host.textContent).toContain("No tokens yet.");
    expect(host.querySelector("[data-testid='settings-mcp-secret']")).toBeNull();
    const label = host.querySelector<HTMLInputElement>("#settings-mcp-label");
    const generate = host.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-generate']");
    expect(label).toBeTruthy();
    await act(async () => {
      if (!label) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(label, "Cursor");
      label.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      generate?.click();
    });
    const revealed = host.querySelector<HTMLInputElement>("[data-testid='settings-mcp-secret']");
    expect(revealed?.value).toBe(secret);
    expect(host.textContent).toContain("Cursor");
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-done']")?.click();
    });
    expect(host.querySelector("[data-testid='settings-mcp-secret']")).toBeNull();
    expect(host.textContent).not.toContain(secret);
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-revoke-tok-1']")?.click();
    });
    expect(host.textContent).toContain("No tokens yet.");
    expect(host.textContent).not.toContain(secret);
  });
});
