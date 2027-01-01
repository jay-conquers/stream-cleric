// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpSettings } from "../src/renderer/components/McpSettings";
import {
  MCP_ACT_WARNING,
  MCP_CATEGORIES,
  defaultMcpGrants,
  defaultMcpOptOut,
  nextMcpOptOut,
  type McpAuditView,
  type McpCategoryKey,
  type McpGrants,
  type McpOptOut,
  type McpPublicState,
  type McpPublicToken,
} from "../src/shared/mcp";
import { MCP_TOKEN_PLACEHOLDER } from "../src/shared/mcp-client-config";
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
    delete (navigator as { clipboard?: unknown }).clipboard;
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
        state = {
          enabled: state.enabled,
          tokens: [...state.tokens, { id: "tok-1", label, createdAt: 1, grants: defaultMcpGrants(), optOut: defaultMcpOptOut(), lastUsedAt: null, expiresAt: null, allowChatAsSelf: false, allowNewWebhooks: false }],
        };
        return { secret, state };
      },
      mcpRevoke: async (id: string) => {
        state = { ...state, tokens: state.tokens.filter((token) => token.id !== id) };
        return state;
      },
      mcpSetGrants: async () => state,
      mcpSetOptOut: async () => state,
      mcpAudit: async () => [],
      mcpAuditClear: async () => [],
    } as unknown as StreamClericApi;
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
    // Nothing to export yet.
    expect(host.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-audit-export']")?.disabled).toBe(true);
    expect(host.textContent).not.toContain(secret);
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-revoke-tok-1']")?.click();
    });
    expect(host.textContent).toContain("No tokens yet.");
    expect(host.textContent).not.toContain(secret);
  });

  it("copies both client entries with the revealed token, then a marked placeholder once the reveal is dismissed", async () => {
    const secret = "shown-once-token-value";
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => { copied.push(text); } },
    });
    let state: McpPublicState = { enabled: false, tokens: [] };
    window.streamCleric = {
      mcpState: async () => state,
      mcpClientInfo: async () => ({ port: 4321, shimPath: "/opt/Stream Cleric/resources/mcp-stdio.mjs" }),
      mcpSetEnabled: async (enabled: boolean) => {
        state = { ...state, enabled };
        return state;
      },
      mcpGenerate: async (label: string) => {
        state = {
          enabled: state.enabled,
          tokens: [{ id: "tok-1", label, createdAt: 1, grants: defaultMcpGrants(), optOut: defaultMcpOptOut(), lastUsedAt: null, expiresAt: null, allowChatAsSelf: false, allowNewWebhooks: false }],
        };
        return { secret, state };
      },
      mcpRevoke: async () => state,
      mcpSetGrants: async () => state,
      mcpSetOptOut: async () => state,
      mcpAudit: async () => [],
      mcpAuditClear: async () => [],
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(McpSettings, { overlayPort: 4777 }));
    });
    const copy = () => host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-copy-config']");
    // The copy waits for the shim path, which is the one non-secret value it needs.
    expect(copy()?.disabled).toBe(false);
    expect(host.querySelector("[data-testid='settings-mcp-shim-path']")?.textContent).toContain("/opt/Stream Cleric/resources/mcp-stdio.mjs");

    const label = host.querySelector<HTMLInputElement>("#settings-mcp-label");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(label, "Cursor");
      label?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-generate']")?.click();
    });
    expect(host.querySelector<HTMLInputElement>("[data-testid='settings-mcp-secret']")?.value).toBe(secret);

    await act(async () => {
      copy()?.click();
    });
    expect(copied).toHaveLength(1);
    const revealed = JSON.parse(copied[0] ?? "{}") as {
      mcpServers: Record<string, { url?: string; headers?: { Authorization?: string }; args?: string[]; env?: Record<string, string> }>;
    };
    expect(revealed.mcpServers["stream-cleric-http"]?.url).toBe("http://127.0.0.1:4321/mcp");
    expect(revealed.mcpServers["stream-cleric-http"]?.headers?.Authorization).toBe(`Bearer ${secret}`);
    expect(revealed.mcpServers["stream-cleric-stdio"]?.args).toEqual(["/opt/Stream Cleric/resources/mcp-stdio.mjs"]);
    expect(revealed.mcpServers["stream-cleric-stdio"]?.env?.STREAM_CLERIC_MCP_TOKEN).toBe(secret);
    expect(host.textContent).toContain("Config copied");

    // Done drops the reveal. The copy button stays, and the next copy is a
    // clearly marked placeholder; nothing reads a stored secret to refill it.
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-done']")?.click();
    });
    expect(host.querySelector("[data-testid='settings-mcp-secret']")).toBeNull();
    expect(host.querySelector("[data-testid='settings-mcp-copy-note']")?.textContent).toContain("placeholder");
    await act(async () => {
      copy()?.click();
    });
    expect(copied).toHaveLength(2);
    const gone = copied[1] ?? "";
    expect(gone).toContain(MCP_TOKEN_PLACEHOLDER);
    expect(gone).not.toContain(secret);
    expect((JSON.parse(gone) as { mcpServers: Record<string, { headers: { Authorization: string } }> }).mcpServers["stream-cleric-http"]?.headers.Authorization)
      .toBe(`Bearer ${MCP_TOKEN_PLACEHOLDER}`);
  });

  it("writes the opt-out and the category grant, and filters the audit list", async () => {
    let state: McpPublicState = {
      enabled: true,
      tokens: [{ id: "tok-1", label: "Cursor", createdAt: 1, grants: defaultMcpGrants(), optOut: defaultMcpOptOut(), lastUsedAt: null, expiresAt: null, allowChatAsSelf: false, allowNewWebhooks: false }],
    };
    const grants: unknown[] = [];
    const optOuts: unknown[] = [];
    let audit: McpAuditView[] = [
      { at: 2, label: "Cursor", tool: "chat_send", summary: "post", result: "ok", confirm: "allowed" },
      { at: 1, label: "Claude", tool: "moderate_ban", summary: "ban", result: "denied", confirm: "denied" },
    ];
    window.streamCleric = {
      mcpState: async () => state,
      mcpSetEnabled: async () => state,
      mcpGenerate: async () => ({ secret: "", state }),
      mcpRevoke: async () => state,
      mcpSetGrants: async (id: string, patch: { moderation?: boolean }) => {
        grants.push({ id, patch });
        const token = state.tokens[0];
        if (!token) return state;
        state = { ...state, tokens: [{ ...token, grants: { ...token.grants, ...patch } }] };
        return state;
      },
      mcpSetOptOut: async (id: string, patch: Parameters<typeof nextMcpOptOut>[1]) => {
        optOuts.push({ id, patch });
        const token = state.tokens[0];
        if (!token) return state;
        state = { ...state, tokens: [{ ...token, optOut: nextMcpOptOut(token.optOut, patch) }] };
        return state;
      },
      mcpAudit: async () => audit,
      mcpAuditClear: async () => {
        audit = [];
        return audit;
      },
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(McpSettings, { overlayPort: 4777 }));
    });
    expect(host.textContent).toContain(MCP_ACT_WARNING);
    expect(host.textContent).toContain("post");
    expect(host.textContent).toContain("ban");
    await act(async () => {
      host?.querySelector<HTMLInputElement>("#settings-mcp-act-tok-1")?.click();
    });
    expect(optOuts).toEqual([{ id: "tok-1", patch: { actWithoutAsking: true } }]);
    expect(host.querySelector<HTMLInputElement>("#settings-mcp-skip-moderation-tok-1")?.checked).toBe(true);
    expect(host.querySelector<HTMLInputElement>("#settings-mcp-skip-channel-tok-1")?.checked).toBe(true);
    expect(host.querySelector<HTMLInputElement>("#settings-mcp-skip-deletes-tok-1")?.checked).toBe(true);
    expect(grants).toEqual([]);
    await act(async () => {
      host?.querySelector<HTMLInputElement>("#settings-mcp-grant-moderation-tok-1")?.click();
    });
    expect(grants).toEqual([{ id: "tok-1", patch: { moderation: true } }]);
    const tool = host.querySelector<HTMLSelectElement>("#settings-mcp-audit-tool");
    await act(async () => {
      if (!tool) return;
      tool.value = "chat_send";
      tool.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const rows = [...(host.querySelectorAll("[data-testid='settings-mcp-audit-row']"))];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("chat_send");
    expect(rows[0]?.textContent).not.toContain("moderate_ban");
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-audit-clear']")?.click();
    });
    expect(host.textContent).toContain("No assistant actions yet.");
    expect(host.querySelectorAll("[data-testid='settings-mcp-audit-row']")).toHaveLength(0);
    expect(host.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-audit-export']")?.disabled).toBe(true);
  });

  it("lists a saved token in the audit Token filter before it has any audit rows", async () => {
    const savedToken = (id: string, label: string): McpPublicToken => ({
      id, label, createdAt: 1, grants: defaultMcpGrants(), optOut: defaultMcpOptOut(),
      lastUsedAt: null, expiresAt: null, allowChatAsSelf: false, allowNewWebhooks: false,
    });
    const state: McpPublicState = { enabled: true, tokens: [savedToken("tok-1", "Cursor"), savedToken("tok-2", "Fresh")] };
    const audit: McpAuditView[] = [
      { at: 2, label: "Cursor", tool: "chat_send", summary: "post", result: "ok", confirm: "allowed" },
      // A token that has since been revoked stays selectable from its old row.
      { at: 1, label: "Old helper", tool: "moderate_ban", summary: "ban", result: "denied", confirm: "denied" },
    ];
    window.streamCleric = {
      mcpState: async () => state,
      mcpAudit: async () => audit,
      mcpAuditClear: async () => [],
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(McpSettings, { overlayPort: 4777 }));
    });
    const names = [...host.querySelectorAll<HTMLOptionElement>("#settings-mcp-audit-token option")].map((option) => option.textContent);
    expect(names).toContain("Fresh");
    expect(names).toContain("Cursor");
    expect(names).toContain("Old helper");
    expect(names.filter((name) => name === "Cursor")).toHaveLength(1);
  });

  it("filters the audit list by session, opens a row's full detail, and exports the audit", async () => {
    const state: McpPublicState = {
      enabled: true,
      tokens: [{ id: "tok-1", label: "Cursor", createdAt: 1, grants: defaultMcpGrants(), optOut: defaultMcpOptOut(), lastUsedAt: null, expiresAt: null, allowChatAsSelf: false, allowNewWebhooks: false }],
    };
    const sessionA = "11111111-1111-4111-8111-111111111111";
    const sessionB = "22222222-2222-4222-8222-222222222222";
    let audit: McpAuditView[] = [
      {
        at: 3,
        label: "Cursor",
        tool: "moderate_timeout",
        summary: "Cursor wants to time out @someone.",
        result: "ok",
        confirm: "allowed",
        session: sessionA,
        args: { tool: "moderate_timeout", messageId: "msg-1", seconds: 600 },
        before: { author: "@someone", message: null },
        after: { seconds: 600 },
      },
      {
        at: 2,
        label: "Claude",
        tool: "redeem_delete",
        summary: "Claude wants to delete a channel redeem.",
        result: "error",
        confirm: "skipped",
        session: sessionB,
        error: "Twitch did not answer.",
        args: { tool: "redeem_delete", rewardId: "reward-1" },
        before: null,
      },
      // An entry from before sessions existed.
      { at: 1, label: "Cursor", tool: "chat_send", summary: "Cursor wants to post in chat: hi.", result: "ok", confirm: "allowed" },
    ];
    const exports: boolean[] = [];
    window.streamCleric = {
      mcpState: async () => state,
      mcpSetEnabled: async () => state,
      mcpGenerate: async () => ({ secret: "", state }),
      mcpRevoke: async () => state,
      mcpSetGrants: async () => state,
      mcpSetOptOut: async () => state,
      mcpAudit: async () => audit,
      mcpAuditClear: async () => {
        audit = [];
        return audit;
      },
      mcpAuditExport: async () => {
        exports.push(true);
        return { saved: true };
      },
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(McpSettings, { overlayPort: 4777 }));
    });
    const rows = () => [...(host?.querySelectorAll("[data-testid='settings-mcp-audit-row']") ?? [])];
    expect(rows()).toHaveLength(3);
    // The list line is the same for an old entry and a new one.
    expect(rows()[2]?.textContent).toContain("Cursor wants to post in chat: hi.");
    expect(host.querySelector("[data-testid='settings-mcp-audit-detail']")).toBeNull();

    // Every session present is one option, shown short; the entry without one is left out.
    const session = host.querySelector<HTMLSelectElement>("#settings-mcp-audit-session");
    expect([...(session?.querySelectorAll("option") ?? [])].map((option) => option.textContent)).toEqual([
      "All sessions",
      "Cursor — 11111111…",
      "Claude — 22222222…",
    ]);
    await act(async () => {
      if (!session) return;
      session.value = sessionB;
      session.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain("redeem_delete");

    // The detail shows the fields the entry has, and only those.
    const toggle = (row: number) => rows()[row]?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-audit-detail-toggle']");
    await act(async () => {
      toggle(0)?.click();
    });
    const detail = host.querySelector("[data-testid='settings-mcp-audit-detail']");
    expect(detail?.textContent).toContain("Session");
    expect(detail?.textContent).toContain(sessionB);
    expect(detail?.textContent).toContain("Args");
    expect(detail?.textContent).toContain("\"rewardId\": \"reward-1\"");
    expect(detail?.textContent).toContain("Error");
    expect(detail?.textContent).toContain("Twitch did not answer.");
    expect(detail?.textContent).toContain("Before");
    expect(detail?.textContent).not.toContain("After");
    expect(host.querySelectorAll("[data-testid='settings-mcp-audit-detail']")).toHaveLength(1);

    // Choosing every session again keeps an open row open.
    await act(async () => {
      if (!session) return;
      session.value = "";
      session.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(rows()).toHaveLength(3);
    expect(host.querySelectorAll("[data-testid='settings-mcp-audit-detail']")).toHaveLength(1);
    expect(host.querySelector("[data-testid='settings-mcp-audit-detail']")?.textContent).toContain("redeem_delete");
    // The redeem row is the second row again; close it, then open the first.
    await act(async () => {
      toggle(1)?.click();
    });
    expect(host.querySelectorAll("[data-testid='settings-mcp-audit-detail']")).toHaveLength(0);
    await act(async () => {
      toggle(0)?.click();
    });
    const opened = host.querySelector("[data-testid='settings-mcp-audit-detail']");
    expect(opened?.textContent).toContain("Args");
    expect(opened?.textContent).toContain("\"seconds\": 600");
    expect(opened?.textContent).toContain("Before");
    expect(opened?.textContent).toContain("@someone");
    expect(opened?.textContent).toContain("null");
    expect(opened?.textContent).toContain("After");
    expect(opened?.textContent).not.toContain("Error");

    // An entry from before detail was recorded says so, instead of showing an empty box.
    await act(async () => {
      toggle(2)?.click();
    });
    expect(host.querySelectorAll("[data-testid='settings-mcp-audit-detail']")).toHaveLength(2);
    expect(rows()[2]?.querySelector("[data-testid='settings-mcp-audit-detail']")?.textContent).toContain("Nothing was recorded for this entry");

    const exportButton = host.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-audit-export']");
    expect(exportButton?.disabled).toBe(false);
    await act(async () => {
      exportButton?.click();
    });
    expect(exports).toEqual([true]);

    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-audit-clear']")?.click();
    });
    expect(exports).toHaveLength(1);
    expect(host.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-audit-export']")?.disabled).toBe(true);
  });

  it("turns on the Ask grant without Act without asking or moderation", async () => {
    let state: McpPublicState = {
      enabled: true,
      tokens: [{ id: "tok-1", label: "Cursor", createdAt: 1, grants: defaultMcpGrants(), optOut: defaultMcpOptOut(), lastUsedAt: null, expiresAt: null, allowChatAsSelf: false, allowNewWebhooks: false }],
    };
    const grants: unknown[] = [];
    const optOuts: unknown[] = [];
    window.streamCleric = {
      mcpState: async () => state,
      mcpSetEnabled: async () => state,
      mcpGenerate: async () => ({ secret: "", state }),
      mcpRevoke: async () => state,
      mcpSetGrants: async (id: string, patch: { ask?: boolean; moderation?: boolean }) => {
        grants.push({ id, patch });
        const token = state.tokens[0];
        if (!token) return state;
        state = { ...state, tokens: [{ ...token, grants: { ...token.grants, ...patch } }] };
        return state;
      },
      mcpSetOptOut: async (id: string, patch: Parameters<typeof nextMcpOptOut>[1]) => {
        optOuts.push({ id, patch });
        return state;
      },
      mcpAudit: async () => [],
      mcpAuditClear: async () => [],
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(McpSettings, { overlayPort: 4777 }));
    });
    expect(host.querySelector<HTMLInputElement>("#settings-mcp-ask-tok-1")?.checked).toBe(false);
    await act(async () => {
      host?.querySelector<HTMLInputElement>("#settings-mcp-ask-tok-1")?.click();
    });
    expect(grants).toEqual([{ id: "tok-1", patch: { ask: true } }]);
    expect(optOuts).toEqual([]);
    expect(host.querySelector<HTMLInputElement>("#settings-mcp-ask-tok-1")?.checked).toBe(true);
    expect(host.querySelector<HTMLInputElement>("#settings-mcp-act-tok-1")?.checked).toBe(false);
    expect(host.querySelector<HTMLInputElement>("#settings-mcp-grant-moderation-tok-1")?.checked).toBe(false);
  });
});

describe("assistant surface demotion", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  function mount(state: McpPublicState): Promise<void> {
    window.streamCleric = {
      mcpState: async () => state,
      mcpSetEnabled: async () => state,
      mcpGenerate: async () => ({ secret: "", state }),
      mcpRevoke: async () => state,
      mcpSetGrants: async () => state,
      mcpSetOptOut: async () => state,
      mcpAudit: async () => [],
      mcpAuditClear: async () => [],
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    return act(async () => {
      root?.render(createElement(McpSettings, { overlayPort: 4777 }));
    });
  }

  it("demotes the block behind the Advanced disclosure when MCP is off with no tokens", async () => {
    await mount({ enabled: false, tokens: [] });
    const details = host?.querySelector("[data-testid='mcp-advanced']");
    expect(details).toBeTruthy();
    expect(details?.querySelector("summary")?.textContent).toBe("Advanced — Assistants (Developer)");
    // The enable switch stays reachable inside the disclosure.
    expect(details?.querySelector("#settings-mcp-enabled")).toBeTruthy();
    // Nothing renders the block open: the switch is not a direct child of the block.
    expect(host?.querySelector("[data-testid='settings-mcp'] > #settings-mcp-enabled")).toBeNull();
  });

  it("renders the block open when MCP is enabled", async () => {
    await mount({ enabled: true, tokens: [] });
    expect(host?.querySelector("[data-testid='mcp-advanced']")).toBeNull();
    expect(host?.querySelector("#settings-mcp-enabled")).toBeTruthy();
  });

  it("renders the block open when a token exists even though MCP is disabled", async () => {
    await mount({
      enabled: false,
      tokens: [{ id: "tok-1", label: "Cursor", createdAt: 1, grants: defaultMcpGrants(), optOut: defaultMcpOptOut(), lastUsedAt: null, expiresAt: null, allowChatAsSelf: false, allowNewWebhooks: false }],
    });
    expect(host?.querySelector("[data-testid='mcp-advanced']")).toBeNull();
    expect(host?.querySelector("#settings-mcp-enabled")).toBeTruthy();
    expect(host?.querySelector("[data-testid='settings-mcp-revoke-tok-1']")).toBeTruthy();
  });
});

describe("assistant token categories", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  /** Every grant and opt-out change the screen wrote, in order. */
  const grants: { id: string; patch: unknown }[] = [];
  const optOuts: { id: string; patch: unknown }[] = [];
  /** Every allowance change the screen wrote, in order. */
  const allows: { id: string; patch: unknown }[] = [];
  /** Every expiry change the screen wrote, in order. */
  const expiries: { id: string; expiresAt: number | null }[] = [];

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    grants.splice(0);
    optOuts.splice(0);
    allows.splice(0);
    expiries.splice(0);
    delete window.streamCleric;
  });

  /** A token whose categories are on where `on` names them, and off everywhere else. */
  function token(over: Partial<Omit<McpPublicToken, "allowChatAsSelf" | "allowNewWebhooks">> = {}, on: McpCategoryKey[] = [], skip: McpCategoryKey[] = []): McpPublicToken {
    const flags = (keys: McpCategoryKey[]) => Object.fromEntries(keys.map((key) => [key, true]));
    return {
      id: "tok-1",
      label: "Cursor",
      createdAt: 1,
      grants: { ...defaultMcpGrants(), ...flags(on) },
      optOut: { ...defaultMcpOptOut(), ...flags(skip) },
      lastUsedAt: null,
      expiresAt: null,
      allowChatAsSelf: false,
      allowNewWebhooks: false,
      ...over,
    };
  }

  const box = (name: string) => host?.querySelector<HTMLInputElement>(`#settings-mcp-${name}-tok-1`);
  const click = (name: string) => act(async () => { box(name)?.click(); });

  async function mount(first: McpPublicToken): Promise<void> {
    let state: McpPublicState = { enabled: true, tokens: [first] };
    window.streamCleric = {
      mcpState: async () => state,
      mcpSetEnabled: async () => state,
      mcpGenerate: async () => ({ secret: "", state }),
      mcpRevoke: async () => state,
      mcpSetGrants: async (id: string, patch: Partial<McpGrants>) => {
        grants.push({ id, patch });
        state = { ...state, tokens: state.tokens.map((row) => (row.id === id ? { ...row, grants: { ...row.grants, ...patch } } : row)) };
        return state;
      },
      mcpSetOptOut: async (id: string, patch: Partial<McpOptOut>) => {
        optOuts.push({ id, patch });
        state = { ...state, tokens: state.tokens.map((row) => (row.id === id ? { ...row, optOut: nextMcpOptOut(row.optOut, patch) } : row)) };
        return state;
      },
      mcpSetAllow: async (id: string, patch: Partial<{ allowChatAsSelf: boolean; allowNewWebhooks: boolean }>) => {
        allows.push({ id, patch });
        state = { ...state, tokens: state.tokens.map((row) => (row.id === id ? { ...row, ...patch } : row)) };
        return state;
      },
      mcpSetExpiry: async (id: string, expiresAt: number | null) => {
        expiries.push({ id, expiresAt });
        state = { ...state, tokens: state.tokens.map((row) => (row.id === id ? { ...row, expiresAt } : row)) };
        return state;
      },
      mcpAudit: async () => [],
      mcpAuditClear: async () => [],
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(McpSettings, { overlayPort: 4777 }));
    });
  }

  it("renders one grant box, its detail, and its own don't-ask box for every category in the shared list", async () => {
    await mount(token({}, ["moderation", "speech", "safety"], ["channel", "botconfig"]));
    expect(host?.querySelectorAll(".mcp-grant")).toHaveLength(MCP_CATEGORIES.length);
    // In the order the list names them, each with the label and the detail the list gives.
    for (const category of MCP_CATEGORIES) {
      expect(box(`grant-${category.key}`)).toBeTruthy();
      expect(box(`grant-${category.key}`)?.closest("label")?.textContent).toBe(category.label);
      expect(host?.querySelector(`[data-testid='settings-mcp-detail-${category.key}-tok-1']`)?.textContent).toBe(category.detail);
      expect(box(`skip-${category.key}`)?.closest("label")?.textContent).toBe("Don't ask for this");
      // Each box shows its own flag. The others being on or off does not move it.
      expect(box(`grant-${category.key}`)?.checked).toBe(["moderation", "speech", "safety"].includes(category.key));
      expect(box(`skip-${category.key}`)?.checked).toBe(["channel", "botconfig"].includes(category.key));
    }
    expect([...(host?.querySelectorAll(".mcp-grant input[id^='settings-mcp-grant-']") ?? [])].map((input) => input.id))
      .toEqual(MCP_CATEGORIES.map(({ key }) => `settings-mcp-grant-${key}-tok-1`));
    // The new categories sit with the first three and under the same warning. Act without asking is still off.
    expect(host?.textContent).toContain(MCP_ACT_WARNING);
    expect(box("act")?.checked).toBe(false);
    expect(grants).toEqual([]);
    expect(optOuts).toEqual([]);
  });

  it("renders both per-token allowances with warning copy, and patches each on its own", async () => {
    await mount(token());
    expect(box("chat-as-self")?.checked).toBe(false);
    expect(box("new-webhooks")?.checked).toBe(false);
    expect(host?.textContent).toContain("Messages it sends appear under your name, as if you typed them. Only turn this on for an assistant you trust completely.");
    expect(host?.textContent).toContain("A webhook can send stream events to an address the assistant chooses. Only turn this on for an assistant you trust.");

    await click("chat-as-self");
    expect(allows).toEqual([{ id: "tok-1", patch: { allowChatAsSelf: true } }]);
    expect(box("chat-as-self")?.checked).toBe(true);
    expect(box("new-webhooks")?.checked).toBe(false);

    await click("new-webhooks");
    expect(allows).toEqual([
      { id: "tok-1", patch: { allowChatAsSelf: true } },
      { id: "tok-1", patch: { allowNewWebhooks: true } },
    ]);
    expect(box("chat-as-self")?.checked).toBe(true);
    expect(box("new-webhooks")?.checked).toBe(true);
    // Neither box is a grant or an opt-out, and neither patch touches the other.
    expect(grants).toEqual([]);
    expect(optOuts).toEqual([]);

    await click("chat-as-self");
    expect(allows.at(-1)).toEqual({ id: "tok-1", patch: { allowChatAsSelf: false } });
    expect(box("chat-as-self")?.checked).toBe(false);
    expect(box("new-webhooks")?.checked).toBe(true);
  });

  it("writes a category's grant and its opt-out as a change to that one key", async () => {    await mount(token());
    await click("grant-speech");
    expect(grants).toEqual([{ id: "tok-1", patch: { speech: true } }]);
    expect(box("grant-speech")?.checked).toBe(true);
    // A grant is its own key. It does not touch any other flag.
    expect(box("grant-moderation")?.checked).toBe(false);
    expect(box("skip-speech")?.checked).toBe(false);
    expect(optOuts).toEqual([]);

    await click("skip-settings");
    expect(optOuts).toEqual([{ id: "tok-1", patch: { settings: true } }]);
    expect(box("skip-settings")?.checked).toBe(true);
    expect(box("act")?.checked).toBe(false);
    expect(box("grant-settings")?.checked).toBe(false);
    expect(grants).toHaveLength(1);
  });

  it("turns every don't-ask box on with Act without asking, and turns it off when any one is unchecked", async () => {
    await mount(token());
    await click("act");
    expect(optOuts).toEqual([{ id: "tok-1", patch: { actWithoutAsking: true } }]);
    for (const { key } of MCP_CATEGORIES) expect(box(`skip-${key}`)?.checked).toBe(true);
    // No grant came on with it.
    expect(grants).toEqual([]);
    for (const { key } of MCP_CATEGORIES) expect(box(`grant-${key}`)?.checked).toBe(false);

    await click("skip-highlights");
    expect(optOuts).toEqual([{ id: "tok-1", patch: { actWithoutAsking: true } }, { id: "tok-1", patch: { highlights: false } }]);
    expect(box("act")?.checked).toBe(false);
    expect(box("skip-highlights")?.checked).toBe(false);
    for (const { key } of MCP_CATEGORIES) {
      if (key !== "highlights") expect(box(`skip-${key}`)?.checked).toBe(true);
    }
  });

  it("shows when the token was made and when it was last used, or Never until it has been used", async () => {
    const shown = (at: number) => new Date(at).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
    const line = () => host?.querySelector("[data-testid='settings-mcp-last-used-tok-1']")?.textContent;

    await mount(token({ lastUsedAt: null }));
    expect(line()).toBe(`Created ${shown(1)} · Never · #tok-1`);

    const used = 1_700_000_000_000;
    await mount(token({ lastUsedAt: used }));
    expect(line()).toBe(`Created ${shown(1)} · Last used ${shown(used)} · #tok-1`);
  });

  it("says when a token expires on its date line, or that it has expired, and nothing at all with no expiry", async () => {
    const shown = (at: number) => new Date(at).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
    const line = () => host?.querySelector("[data-testid='settings-mcp-last-used-tok-1']")?.textContent;
    const day = 24 * 60 * 60 * 1000;

    const ahead = Date.now() + 30 * day;
    await mount(token({ expiresAt: ahead }));
    expect(line()).toBe(`Created ${shown(1)} · Never · Expires ${shown(ahead)} · #tok-1`);

    await mount(token({ expiresAt: Date.now() - day }));
    expect(line()).toBe(`Created ${shown(1)} · Never · Expired · #tok-1`);
  });

  it("reads a token as expired once the clock passes its expiry while the screen is open", async () => {
    // Only the clock and the interval are faked. React's own scheduling keeps the real timers.
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      const start = 1_700_000_000_000;
      vi.setSystemTime(start);
      await mount(token({ expiresAt: start + 30_000 }));
      const line = () => host?.querySelector("[data-testid='settings-mcp-last-used-tok-1']")?.textContent ?? "";
      const control = () => host?.querySelector<HTMLSelectElement>("#settings-mcp-expiry-tok-1")?.value;
      expect(line()).toContain("Expires ");
      expect(control()).toBe("7");

      // The screen's clock moves once a minute.
      vi.setSystemTime(start + 60_000);
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(line()).toContain("Expired");
      expect(control()).toBe("expired");
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers Never and three durations on a token's row, and writes the choice as an expiry from now, or none at all", async () => {
    const day = 24 * 60 * 60 * 1000;
    await mount(token());
    const control = () => host?.querySelector<HTMLSelectElement>("#settings-mcp-expiry-tok-1");
    const options = () => [...(control()?.querySelectorAll("option") ?? [])].map((option) => option.textContent);
    const choose = (value: string) => act(async () => {
      const select = control();
      if (!select) return;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

    // The four choices, and Never showing for a token that has no expiry.
    expect(control()).toBeTruthy();
    expect(options()).toEqual(["Never", "7 days", "30 days", "90 days"]);
    expect(control()?.value).toBe("never");
    expect(expiries).toEqual([]);

    // Each duration is written as that long from now.
    for (const [choice, days] of [["7", 7], ["30", 30], ["90", 90]] as const) {
      const before = Date.now();
      await choose(choice);
      const written = expiries.at(-1);
      expect(written?.id).toBe("tok-1");
      expect(written?.expiresAt).toBeGreaterThanOrEqual(before + days * day);
      expect(written?.expiresAt).toBeLessThanOrEqual(Date.now() + days * day);
    }
    expect(expiries).toHaveLength(3);

    // Never takes the expiry off, and the row shows the token as it was written each time.
    await choose("never");
    expect(expiries.at(-1)).toEqual({ id: "tok-1", expiresAt: null });
    expect(control()?.value).toBe("never");
    expect(host?.querySelector("[data-testid='settings-mcp-last-used-tok-1']")?.textContent).not.toContain("Expires");
  });

  it("shows the window a token's time left fits, so the control reads the same after a reload", async () => {
    const day = 24 * 60 * 60 * 1000;
    const control = () => host?.querySelector<HTMLSelectElement>("#settings-mcp-expiry-tok-1")?.value;
    await mount(token({ expiresAt: Date.now() + 3 * day }));
    expect(control()).toBe("7");
    await mount(token({ expiresAt: Date.now() + 20 * day }));
    expect(control()).toBe("30");
    await mount(token({ expiresAt: Date.now() + 89 * day }));
    expect(control()).toBe("90");
  });

  it("shows a token that has already expired as expired, with every choice still there to repair it", async () => {
    await mount(token({ expiresAt: Date.now() - 1_000 }));
    const control = host?.querySelector<HTMLSelectElement>("#settings-mcp-expiry-tok-1");
    const entries = [...(control?.querySelectorAll("option") ?? [])];
    // The entry that says why the token no longer works is shown, and it is not a choice.
    expect(control?.value).toBe("expired");
    expect(entries.map((option) => option.textContent)).toEqual(["Never", "7 days", "30 days", "90 days", "Expired"]);
    const expired = entries.find((option) => option.value === "expired");
    expect(expired?.disabled).toBe(true);

    // Either repair can still be picked: a new expiry from now, or Never.
    for (const choice of ["7", "never"]) {
      await act(async () => {
        if (!control) return;
        control.value = choice;
        control.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    expect(expiries).toHaveLength(2);
    expect(expiries[0]?.id).toBe("tok-1");
    expect(expiries[0]?.expiresAt).toBeGreaterThan(Date.now());
    expect(expiries[1]).toEqual({ id: "tok-1", expiresAt: null });
    expect(host?.querySelector<HTMLSelectElement>("#settings-mcp-expiry-tok-1")?.value).toBe("never");
  });

  it("applies the create form's expiry to the new token right after Generate, which itself still takes only a label", async () => {
    const secret = "shown-once-token-value";
    const written: { id: string; expiresAt: number | null }[] = [];
    let failing = false;
    let state: McpPublicState = { enabled: false, tokens: [] };
    // Like the real store, each generate appends one token with an id of its own.
    let made = 0;
    const generate = vi.fn(async (label: string) => {
      made += 1;
      const fresh: McpPublicToken = { id: `tok-new-${made}`, label, createdAt: 1, grants: defaultMcpGrants(), optOut: defaultMcpOptOut(), lastUsedAt: null, expiresAt: null, allowChatAsSelf: false, allowNewWebhooks: false };
      state = { enabled: false, tokens: [...state.tokens, fresh] };
      return { secret, state };
    });
    window.streamCleric = {
      mcpState: async () => state,
      mcpSetEnabled: async () => state,
      mcpGenerate: generate,
      mcpRevoke: async () => state,
      mcpSetGrants: async () => state,
      mcpSetOptOut: async () => state,
      mcpSetExpiry: async (id: string, expiresAt: number | null) => {
        if (failing) throw new Error("The expiry could not be saved.");
        written.push({ id, expiresAt });
        state = { ...state, tokens: state.tokens.map((row) => (row.id === id ? { ...row, expiresAt } : row)) };
        return state;
      },
      mcpAudit: async () => [],
      mcpAuditClear: async () => [],
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(McpSettings, { overlayPort: 4777 }));
    });

    const form = () => host?.querySelector<HTMLSelectElement>("#settings-mcp-expiry-new");
    const shown = () => host?.querySelector<HTMLInputElement>("[data-testid='settings-mcp-secret']")?.value;
    const type = (text: string) => act(async () => {
      const input = host?.querySelector<HTMLInputElement>("#settings-mcp-label");
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const pick = (choice: string) => act(async () => {
      const select = form();
      if (!select) return;
      select.value = choice;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const generateClick = () => act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-generate']")?.click();
    });
    const day = 24 * 60 * 60 * 1000;

    // The form offers the same four choices, and starts on Never.
    expect([...(form()?.querySelectorAll("option") ?? [])].map((option) => option.textContent)).toEqual(["Never", "7 days", "30 days", "90 days"]);
    expect(form()?.value).toBe("never");

    // With Never chosen, Generate makes the token and writes nothing more. Generate is handed the label and nothing else.
    await type("Cursor");
    await generateClick();
    expect(generate.mock.calls).toEqual([["Cursor"]]);
    expect(written).toEqual([]);
    expect(shown()).toBe(secret);

    // A duration is applied to the new token right after it exists, and the form goes back to Never for the next token.
    await type("Cursor");
    await pick("30");
    const before = Date.now();
    await generateClick();
    expect(generate.mock.calls).toEqual([["Cursor"], ["Cursor"]]);
    expect(written).toHaveLength(1);
    expect(written[0]?.id).toBe("tok-new-2");
    expect(written[0]?.expiresAt).toBeGreaterThanOrEqual(before + 30 * day);
    expect(written[0]?.expiresAt).toBeLessThanOrEqual(Date.now() + 30 * day);
    expect(form()?.value).toBe("never");
    expect(shown()).toBe(secret);
    expect(host?.querySelector("[data-testid='settings-mcp-last-used-tok-new-2']")?.textContent).toContain("Expires ");

    // The secret is shown this one time whatever happens after, so it still shows when the expiry could not be written.
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-done']")?.click();
    });
    await type("Cursor");
    await pick("7");
    failing = true;
    await generateClick();
    expect(shown()).toBe(secret);
    expect(host?.textContent).toContain("The expiry could not be saved.");
  });
});

describe("assistant token creation feedback", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  /** What the desk refuses Generate with, or empty when it accepts. */
  let refusal = "";
  const secret = "shown-once-token-value";

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    refusal = "";
    delete window.streamCleric;
  });

  /** A live token as the desk publishes one. */
  function saved(id: string, label: string, over: Partial<McpPublicToken> = {}): McpPublicToken {
    return {
      id,
      label,
      createdAt: 1,
      grants: defaultMcpGrants(),
      optOut: defaultMcpOptOut(),
      lastUsedAt: null,
      expiresAt: null,
      allowChatAsSelf: false,
      allowNewWebhooks: false,
      ...over,
    };
  }

  /** Mount the panel on these tokens. Each Generate the desk accepts appends one token with a fresh id. */
  async function mount(tokens: McpPublicToken[] = []): Promise<void> {
    let state: McpPublicState = { enabled: true, tokens };
    let made = 0;
    window.streamCleric = {
      mcpState: async () => state,
      mcpSetEnabled: async () => state,
      mcpGenerate: async (label: string) => {
        if (refusal) throw new Error(refusal);
        made += 1;
        state = { ...state, tokens: [...state.tokens, saved(`tok-new-${made}`, label)] };
        return { secret, state };
      },
      mcpRevoke: async () => state,
      mcpSetGrants: async () => state,
      mcpSetOptOut: async () => state,
      mcpAudit: async () => [],
      mcpAuditClear: async () => [],
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(McpSettings, { overlayPort: 4777 }));
    });
  }

  const name = () => host?.querySelector<HTMLInputElement>("#settings-mcp-label");
  const reveal = () => host?.querySelector("[data-testid='settings-mcp-reveal']");
  const shown = () => host?.querySelector<HTMLInputElement>("[data-testid='settings-mcp-secret']")?.value;
  const type = (text: string) => act(async () => {
    const input = name();
    if (!input) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const generate = () => act(async () => {
    host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-generate']")?.click();
  });
  const done = () => act(async () => {
    host?.querySelector<HTMLButtonElement>("[data-testid='settings-mcp-done']")?.click();
  });

  it("names the token it made in the reveal, above the secret, and keeps the typed name until Done", async () => {
    await mount();
    await type("Muse");
    await generate();

    // The reveal says what was made, in the panel's own copy, before it shows the secret.
    expect(reveal()).toBeTruthy();
    const note = reveal()?.firstElementChild;
    expect(note?.textContent).toBe('Token "Muse" created. Copy this token now. It will not be shown again.');
    expect(shown()).toBe(secret);
    // The typed name stays in the box, so the panel does not look like the Generate failed.
    expect(name()?.value).toBe("Muse");

    await done();
    // Done clears the secret, the created name, and the Name box.
    expect(reveal()).toBeNull();
    expect(shown()).toBeUndefined();
    expect(name()?.value).toBe("");
    expect(host?.textContent).not.toContain('Token "Muse" created.');
    expect(host?.textContent).not.toContain(secret);
  });

  it("names the second token it made after the first one was dismissed", async () => {
    await mount();
    await type("Muse");
    await generate();
    await done();
    await type("Muse editor");
    await generate();
    expect(reveal()?.firstElementChild?.textContent).toBe('Token "Muse editor" created. Copy this token now. It will not be shown again.');
    expect(name()?.value).toBe("Muse editor");
    await done();
    expect(name()?.value).toBe("");
  });

  it("shows a duplicate name's refusal on the error line, with no reveal and the typed name still in the box", async () => {
    await mount([saved("tok-1", "Muse")]);
    refusal = 'A token named "Muse" already exists. Revoke it or pick a different name.';
    await type("Muse");
    await generate();
    // No reveal opened, the secret is nowhere, and the name the person typed is still there to edit.
    expect(reveal()).toBeNull();
    expect(shown()).toBeUndefined();
    expect(name()?.value).toBe("Muse");
    expect(host?.textContent).toContain(refusal);
  });

  it("tells two tokens of one name apart by a short id fragment on the times line", async () => {
    const before = new Date(1).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
    const first = "1d4f4495-1111-4111-8111-111111111111";
    const second = "be990011-2222-4222-8222-222222222222";
    // A file written before names had to be unique: two live tokens both called Muse.
    await mount([saved(first, "Muse"), saved(second, "Muse")]);
    const line = (id: string) => host?.querySelector(`[data-testid='settings-mcp-last-used-${id}']`)?.textContent;
    expect(line(first)).toBe(`Created ${before} · Never · #1d4f4495`);
    expect(line(second)).toBe(`Created ${before} · Never · #be990011`);
    // Both names still read as they were saved; the fragment is what tells the rows apart.
    expect([...(host?.querySelectorAll(".mcp-token-head > span") ?? [])].map((span) => span.textContent)).toEqual(["Muse", "Muse"]);
  });

  it("shows the id fragment on a row even when it has no time to show", async () => {
    await mount([saved("1d4f4495-1111-4111-8111-111111111111", "Muse", { createdAt: 0 })]);
    const line = host?.querySelector("[data-testid='settings-mcp-last-used-1d4f4495-1111-4111-8111-111111111111']")?.textContent;
    // A row with no creation time still reads its last-used part, and the fragment is on it.
    expect(line).toBe("Never · #1d4f4495");
  });
});
