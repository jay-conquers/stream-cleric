import type { IpcMain, WebContents } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerDeskIpc } from "../src/main/ipc/desk";
import { registerPollIpc } from "../src/main/ipc/polls";
import { handled, installDeskSender, NOT_DESK_MESSAGE } from "../src/main/ipc/guard";
import type { WindowIpc } from "../src/main/ipc/types";

type InvokeHandler = (event: { sender: WebContents }, ...args: unknown[]) => Promise<unknown>;
type SyncListener = (event: { sender: WebContents; returnValue: unknown }, ...args: unknown[]) => void;

const deskSender = { id: 1 } as unknown as WebContents;
const otherSender = { id: 2 } as unknown as WebContents;

function fakeIpc() {
  const handlers = new Map<string, InvokeHandler>();
  const listeners = new Map<string, SyncListener>();
  const ipc = {
    handle: (channel: string, fn: InvokeHandler) => handlers.set(channel, fn),
    on: (channel: string, fn: SyncListener) => listeners.set(channel, fn),
  } as unknown as IpcMain;
  return { ipc, handlers, listeners };
}

afterEach(() => {
  installDeskSender(() => true);
});

describe("desk sender validation", () => {
  it("answers any sender until the window installs its check", async () => {
    const { ipc, handlers } = fakeIpc();
    const on = handled(ipc);
    on("app:test-open", () => "ran");
    const handler = handlers.get("app:test-open");
    if (!handler) throw new Error("handler missing");
    await expect(handler({ sender: otherSender })).resolves.toBe("ran");
  });

  it("refuses a call that did not come from the desk window", async () => {
    installDeskSender((event) => event.sender === deskSender);
    const { ipc, handlers } = fakeIpc();
    const fn = vi.fn(() => "ran");
    const on = handled(ipc);
    on("app:test-gated", fn);
    const handler = handlers.get("app:test-gated");
    if (!handler) throw new Error("handler missing");
    await expect(handler({ sender: otherSender })).rejects.toThrow(NOT_DESK_MESSAGE);
    expect(fn).not.toHaveBeenCalled();
    await expect(handler({ sender: deskSender })).resolves.toBe("ran");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("gates the desk module's own channels, including the snapshot", async () => {
    installDeskSender((event) => event.sender === deskSender);
    const { ipc, handlers } = fakeIpc();
    const snapshot = vi.fn(() => ({ ok: true }));
    const deps = {
      ipc,
      dialog: {},
      shell: {},
      runtime: {
        snapshot,
        updateSettings: async () => ({}),
        setAlwaysOnTop: () => undefined,
        log: { error: () => undefined },
      },
      requireUpdates: () => {
        throw new Error("no updates in this harness");
      },
    } as unknown as WindowIpc;
    registerDeskIpc(deps);
    const handler = handlers.get("app:snapshot");
    if (!handler) throw new Error("handler missing");
    await expect(handler({ sender: otherSender })).rejects.toThrow(NOT_DESK_MESSAGE);
    expect(snapshot).not.toHaveBeenCalled();
    await expect(handler({ sender: deskSender })).resolves.toEqual({ ok: true });
  });

  it("gates the polls channels, which once registered without the check", async () => {
    installDeskSender((event) => event.sender === deskSender);
    const { ipc, handlers } = fakeIpc();
    const pollsStart = vi.fn(() => ({}));
    const deps = {
      ipc,
      dialog: {},
      shell: {},
      runtime: {
        pollsScreen: () => ({}),
        pollsStart,
        pollsEnd: () => ({}),
        pollsCancel: () => ({}),
        pollsAnnounce: () => ({}),
        pollsShowGraph: () => ({}),
        pollsGraphStyle: () => ({}),
        pollsRerun: () => ({}),
      },
      requireUpdates: () => {
        throw new Error("no updates in this harness");
      },
    } as unknown as WindowIpc;
    registerPollIpc(deps);
    expect(handlers.size).toBe(8);
    for (const [channel, handler] of handlers) {
      await expect(handler({ sender: otherSender }), channel).rejects.toThrow(NOT_DESK_MESSAGE);
    }
    expect(pollsStart).not.toHaveBeenCalled();
    const start = handlers.get("app:polls-start");
    if (!start) throw new Error("handler missing");
    await expect(start({ sender: deskSender }, { question: "Tea?" })).resolves.toEqual({});
    expect(pollsStart).toHaveBeenCalledTimes(1);
  });
});

describe("settings flush at close", () => {
  function flushHarness(updateSettings: (patch: unknown) => Promise<unknown>) {
    const { ipc, listeners } = fakeIpc();
    const errors: { message: string; extra?: unknown }[] = [];
    const deps = {
      ipc,
      dialog: {},
      shell: {},
      runtime: {
        snapshot: () => ({}),
        updateSettings,
        setAlwaysOnTop: () => undefined,
        log: {
          error: (message: string, extra?: unknown) => {
            errors.push({ message, extra });
          },
        },
      },
      requireUpdates: () => {
        throw new Error("no updates in this harness");
      },
    } as unknown as WindowIpc;
    registerDeskIpc(deps);
    const listener = listeners.get("app:flush-settings");
    if (!listener) throw new Error("listener missing");
    return { listener, errors };
  }

  it("logs a flush whose save fails after the window has moved on", async () => {
    const { listener, errors } = flushHarness(() => Promise.reject(new Error("disk is full")));
    const event = { sender: deskSender, returnValue: undefined as unknown };
    listener(event, {});
    expect(event.returnValue).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toBe("settings flush at close failed");
  });

  it("keeps the synchronous failure answer the window already reads", () => {
    const { listener } = flushHarness(() => {
      throw new Error("That setting is not valid.");
    });
    const event = { sender: deskSender, returnValue: undefined as unknown };
    listener(event, {});
    expect(event.returnValue).toBe("That setting is not valid.");
  });

  it("does not save at all for a sender that is not the desk window", async () => {
    installDeskSender((event) => event.sender === deskSender);
    const save = vi.fn(async () => ({}));
    const { listener } = flushHarness(save);
    const event = { sender: otherSender, returnValue: undefined as unknown };
    listener(event, {});
    expect(event.returnValue).toBe(NOT_DESK_MESSAGE);
    expect(save).not.toHaveBeenCalled();
  });
});
