// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { PollsView } from "../src/renderer/components/PollsView";
import { StreamInfoView } from "../src/renderer/components/StreamInfoView";
import type { PollDraft, PollScreen } from "../src/shared/polls";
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

/**
 * The dashboard's Quick poll panel is the full polls editor now. Its Start
 * sends the draft and leaves the chat announcement setting alone: the choice
 * is the panel's own "Announce in chat" row, which follows the engine. The
 * compact launcher it replaced turned announcements on first and put them
 * back when a start failed; that behaviour retired with the launcher, so the
 * tests that pinned it are re-pinned here to the editor's own contract.
 */
describe("the polls editor in the dashboard panel leaves announcements to its own switch (01-L3)", () => {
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

  interface Handlers {
    polls: PollScreen | null;
    onStart?: (draft: PollDraft) => Promise<void>;
    onAnnounce: (on: boolean) => Promise<void>;
  }

  /** The editor the way the dashboard's Quick poll panel mounts it. */
  function editor(handlers: Handlers) {
    return createElement(PollsView, {
      embedded: true,
      screen: handlers.polls,
      onStart: handlers.onStart ?? (() => Promise.resolve()),
      onEnd: () => Promise.resolve(),
      onCancel: () => Promise.resolve(),
      onAnnounce: handlers.onAnnounce,
      onShowGraph: () => Promise.resolve(),
      onRerun: () => Promise.resolve(),
    });
  }

  async function mount(handlers: Handlers): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(editor(handlers));
    });
    return host;
  }

  function field(page: ParentNode, testId: string): HTMLInputElement {
    const input = page.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
    if (!input) throw new Error(`no ${testId} field`);
    return input;
  }

  /** Types a question and two options and presses Start. */
  async function renderAndStart(handlers: Required<Handlers>): Promise<{ page: HTMLDivElement; start: HTMLButtonElement }> {
    const page = await mount(handlers);
    await act(async () => {
      setValue(field(page, "poll-question"), "What next?");
      setValue(field(page, "poll-option-0"), "King's Field");
      setValue(field(page, "poll-option-1"), "SaGa");
    });
    const start = page.querySelector<HTMLButtonElement>('[data-testid="poll-start"]');
    if (!start) throw new Error("the editor did not render");
    await act(async () => {
      start.click();
    });
    return { page, start };
  }

  function announceRow(page: HTMLDivElement): HTMLInputElement | null {
    return page.querySelector<HTMLInputElement>("#poll-announce");
  }

  it("leaves announcements off when a start fails, because it never turned them on", async () => {
    const announceCalls: boolean[] = [];
    const { page } = await renderAndStart({
      polls: screen(false),
      onAnnounce: (on) => {
        announceCalls.push(on);
        return Promise.resolve();
      },
      onStart: () => Promise.reject(new Error("A poll is already running.")),
    });
    // Nothing was flipped, so there is nothing to put back: the setting stays as it was.
    expect(announceCalls).toEqual([]);
    expect(announceRow(page)?.checked).toBe(false);
    expect(page.querySelector('[data-testid="poll-error"]')?.textContent).toBe("A poll is already running.");
  });

  it("leaves announcements on when they were already on and the start fails", async () => {
    const announceCalls: boolean[] = [];
    const { page } = await renderAndStart({
      polls: screen(true),
      onAnnounce: (on) => {
        announceCalls.push(on);
        return Promise.resolve();
      },
      onStart: () => Promise.reject(new Error("A poll is already running.")),
    });
    expect(announceCalls).toEqual([]);
    expect(announceRow(page)?.checked).toBe(true);
    expect(page.querySelector('[data-testid="poll-error"]')?.textContent).toBe("A poll is already running.");
  });

  it("cannot start while the poll screen has not loaded yet, so it announces nothing", async () => {
    const announceCalls: boolean[] = [];
    let started = false;
    const { start } = await renderAndStart({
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
    // The engine's state is unknown until the screen loads: Start stays off, and the announcement row with it.
    expect(start.disabled).toBe(true);
    expect(started).toBe(false);
    expect(announceCalls).toEqual([]);
  });

  it("sends the typed draft on a successful start and leaves announcements off", async () => {
    const announceCalls: boolean[] = [];
    const drafts: PollDraft[] = [];
    const { page } = await renderAndStart({
      polls: screen(false),
      onAnnounce: (on) => {
        announceCalls.push(on);
        return Promise.resolve();
      },
      onStart: (draft) => {
        drafts.push(draft);
        return Promise.resolve();
      },
    });
    expect(drafts).toEqual([{ question: "What next?", options: ["King's Field", "SaGa"], durationSec: 60 }]);
    expect(announceCalls).toEqual([]);
    expect(announceRow(page)?.checked).toBe(false);
  });

  it("shows Announce in chat following the engine, and saves only an explicit change", async () => {
    const announceCalls: boolean[] = [];
    const onAnnounce = (on: boolean): Promise<void> => {
      announceCalls.push(on);
      return Promise.resolve();
    };
    const off = await mount({ polls: screen(false), onAnnounce });
    expect(announceRow(off)?.checked).toBe(false);
    act(() => root?.unmount());
    host?.remove();

    const on = await mount({ polls: screen(true), onAnnounce });
    // On by default because the engine has it on; nothing is saved until the streamer touches the row.
    expect(announceRow(on)?.checked).toBe(true);
    expect(announceCalls).toEqual([]);
    await act(async () => {
      announceRow(on)?.click();
    });
    expect(announceCalls).toEqual([false]);
  });
});
