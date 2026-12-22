// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { QuickPollPanel } from "../src/renderer/components/QuickPollPanel";
import { StreamInfoView } from "../src/renderer/components/StreamInfoView";
import type { PollScreen } from "../src/shared/polls";
import type { AuthState, StreamInfo } from "../src/shared/types";

const AUTH_IN: AuthState = { loggedIn: true, login: "examplechannel", userId: "123", scopes: [], missingScopes: [], clientIdSet: true };

function stream(title: string): StreamInfo {
  return {
    title,
    gameId: "509658",
    gameName: "King's Field II",
    tags: ["retro"],
    language: "en",
    live: false,
    viewerCount: null,
    startedAt: null,
  };
}

function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("dashboard stream info editor drafts (01-L1)", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  /** The dashboard's Stream info panel: the full editor, embedded, with Twitch on and signed in. */
  function editor(title: string) {
    return createElement(StreamInfoView, {
      embedded: true,
      auth: AUTH_IN,
      stream: stream(title),
      chatChannel: "examplechannel",
      enabledIds: ["twitch"],
      youtube: { loggedIn: false, scopes: [], title: "" },
      kick: { loggedIn: false, scopes: [], title: "", categoryId: "", categoryName: "" },
      onSave: () => Promise.resolve({ results: [], stream: null }),
      onSearch: () => Promise.resolve([]),
      onLogin: () => undefined,
      onOpenSettings: () => undefined,
    });
  }

  async function render(title: string): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(editor(title));
    });
    return host;
  }

  /** The editor is always open in the panel, so the draft is the Twitch title field. */
  async function openEditor(page: HTMLDivElement): Promise<HTMLTextAreaElement> {
    const area = page.querySelector<HTMLTextAreaElement>('textarea[data-testid="stream-title"]');
    if (!area) throw new Error("editor did not open");
    return area;
  }

  it("keeps a dirty draft when the saved stream info refreshes underneath it", async () => {
    const page = await render("Original title");
    const area = await openEditor(page);
    await act(async () => {
      setValue(area, "Typed but unsaved");
    });
    // The periodic refresh lands with a different saved title.
    await act(async () => {
      root?.render(editor("Changed elsewhere"));
    });
    expect(page.querySelector("textarea")?.value).toBe("Typed but unsaved");
  });

  it("re-seeds a clean editor when the saved stream info changes", async () => {
    const page = await render("Original title");
    expect(page.querySelector("textarea")?.value).toBe("Original title");
    await openEditor(page);
    await act(async () => {
      root?.render(editor("Changed elsewhere"));
    });
    expect(page.querySelector("textarea")?.value).toBe("Changed elsewhere");
  });
});

describe("quick poll announce restore (01-L3)", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  function screen(announce: boolean): PollScreen {
    return { announce, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] };
  }

  async function renderAndStart(handlers: {
    polls: PollScreen | null;
    onStart: () => Promise<void>;
    onAnnounce: (on: boolean) => Promise<void>;
  }): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        createElement(QuickPollPanel, {
          polls: handlers.polls,
          onStart: handlers.onStart,
          onEnd: () => Promise.resolve(),
          onCancel: () => Promise.resolve(),
          onAnnounce: handlers.onAnnounce,
          onOpenPolls: () => undefined,
        }),
      );
    });
    const inputs = host.querySelectorAll("input");
    await act(async () => {
      setValue(inputs[0], "What next?");
      setValue(inputs[1], "King's Field");
      setValue(inputs[2], "SaGa");
    });
    const form = host.querySelector("form");
    if (!form) throw new Error("poll form did not render");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    return host;
  }

  it("restores the announce setting when the start fails after turning it on", async () => {
    const announceCalls: boolean[] = [];
    const page = await renderAndStart({
      polls: screen(false),
      onAnnounce: (on) => {
        announceCalls.push(on);
        return Promise.resolve();
      },
      onStart: () => Promise.reject(new Error("A poll is already running.")),
    });
    expect(announceCalls).toEqual([true, false]);
    expect(page.textContent).toContain("A poll is already running.");
  });

  it("never turns announcements off when they were already on and the start fails", async () => {
    const announceCalls: boolean[] = [];
    await renderAndStart({
      polls: screen(true),
      onAnnounce: (on) => {
        announceCalls.push(on);
        return Promise.resolve();
      },
      onStart: () => Promise.reject(new Error("A poll is already running.")),
    });
    expect(announceCalls).toEqual([]);
  });

  it("still turns announcements on when the poll screen has not loaded yet", async () => {
    const announceCalls: boolean[] = [];
    let started = false;
    await renderAndStart({
      polls: null,
      onAnnounce: (on) => {
        announceCalls.push(on);
        return Promise.resolve();
      },
      onStart: () => {
        started = true;
        return Promise.resolve();
      },
    });
    expect(announceCalls).toEqual([true]);
    expect(started).toBe(true);
  });

  it("leaves announcements on after a successful start", async () => {
    const announceCalls: boolean[] = [];
    await renderAndStart({
      polls: screen(false),
      onAnnounce: (on) => {
        announceCalls.push(on);
        return Promise.resolve();
      },
      onStart: () => Promise.resolve(),
    });
    expect(announceCalls).toEqual([true]);
  });
});
