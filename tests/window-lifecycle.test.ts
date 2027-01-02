import { describe, expect, it } from "vitest";
import { createMainWindowLifecycle, type ManagedWindow } from "../src/main/window-lifecycle";

interface FakeBrowserWindow extends ManagedWindow {
  destroyed: boolean;
  minimized: boolean;
  calls: string[];
}

/**
 * A BrowserWindow stand-in with the real failure mode: once destroyed, every
 * method throws `Object has been destroyed` — the #980 stack.
 */
function fakeWindow(init: { destroyed?: boolean; minimized?: boolean } = {}): FakeBrowserWindow {
  const calls: string[] = [];
  const gone = (): never => {
    throw new TypeError("Object has been destroyed");
  };
  const win: FakeBrowserWindow = {
    destroyed: init.destroyed ?? false,
    minimized: init.minimized ?? false,
    calls,
    isDestroyed: () => win.destroyed,
    isMinimized() {
      if (win.destroyed) return gone();
      return win.minimized;
    },
    restore() {
      if (win.destroyed) return gone();
      win.minimized = false;
      calls.push("restore");
    },
    show() {
      if (win.destroyed) return gone();
      calls.push("show");
    },
    focus() {
      if (win.destroyed) return gone();
      calls.push("focus");
    },
    close() {
      calls.push("close");
      win.destroyed = true;
    },
  };
  return win;
}

interface LogLine {
  level: "info" | "error";
  message: string;
  extra?: Record<string, unknown>;
}

function rig(initial: FakeBrowserWindow | null) {
  const state = {
    held: initial,
    created: [] as FakeBrowserWindow[],
    logs: [] as LogLine[],
  };
  const lifecycle = createMainWindowLifecycle<FakeBrowserWindow>({
    current: () => state.held,
    set: (next) => {
      state.held = next;
    },
    create: () => {
      const next = fakeWindow();
      state.created.push(next);
      return next;
    },
    log: {
      info: (message, extra) => {
        state.logs.push({ level: "info", message, extra });
      },
      error: (message, extra) => {
        state.logs.push({ level: "error", message, extra });
      },
    },
  });
  return { lifecycle, state };
}

describe("main window reveal (second launch and dock activation)", () => {
  it("recreates through the boot path when the held window is destroyed, and never throws", () => {
    const dead = fakeWindow({ destroyed: true });
    const { lifecycle, state } = rig(dead);

    let result: ReturnType<typeof lifecycle.reveal> | null = null;
    expect(() => {
      result = lifecycle.reveal();
    }).not.toThrow();

    expect(result).toBe("recreated");
    expect(state.created).toHaveLength(1);
    expect(state.held).toBe(state.created[0]);
    // The destroyed window is never touched, so no "Object has been destroyed" surfaces.
    expect(dead.calls).toEqual([]);
    expect(state.logs).toEqual([{ level: "info", message: "main window created", extra: { reason: "destroyed" } }]);
  });

  it("recreates when no window is held at all", () => {
    const { lifecycle, state } = rig(null);

    expect(lifecycle.reveal()).toBe("recreated");
    expect(state.created).toHaveLength(1);
    expect(state.held).toBe(state.created[0]);
    expect(state.logs).toEqual([{ level: "info", message: "main window created", extra: { reason: "missing" } }]);
  });

  it("restores, shows, and focuses a live minimized window instead of replacing it", () => {
    const live = fakeWindow({ minimized: true });
    const { lifecycle, state } = rig(live);

    expect(lifecycle.reveal()).toBe("focused");
    expect(live.calls).toEqual(["restore", "show", "focus"]);
    expect(live.minimized).toBe(false);
    expect(state.created).toEqual([]);
    expect(state.held).toBe(live);
  });

  it("still shows and focuses a live window that is not minimized", () => {
    const live = fakeWindow();
    const { lifecycle } = rig(live);

    expect(lifecycle.reveal()).toBe("focused");
    expect(live.calls).toEqual(["show", "focus"]);
  });

  it("replaces a window that throws mid-reveal, as a destroyed object does", () => {
    const flaky = fakeWindow();
    flaky.isMinimized = () => {
      throw new TypeError("Object has been destroyed");
    };
    const { lifecycle, state } = rig(flaky);

    expect(() => lifecycle.reveal()).not.toThrow();
    expect(state.created).toHaveLength(1);
    expect(state.held).toBe(state.created[0]);
    expect(state.logs.map((line) => line.message)).toEqual([
      "could not focus the main window; replacing it",
      "main window created",
    ]);
  });

  it("reports a failed creation instead of throwing a second error dialog", () => {
    const lifecycle = createMainWindowLifecycle<FakeBrowserWindow>({
      current: () => null,
      set: () => undefined,
      create: () => {
        throw new Error("no display");
      },
      log: { info: () => undefined, error: () => undefined },
    });

    expect(lifecycle.reveal()).toBe("failed");
  });
});

describe("main window close", () => {
  it("clears the reference and closes the auxiliary windows, which is what lets window-all-closed quit", () => {
    const main = fakeWindow();
    const overlayPage = fakeWindow();
    const confirmDialog = fakeWindow();
    const { lifecycle, state } = rig(null);
    lifecycle.attach(main);
    lifecycle.trackAuxiliary(overlayPage);
    lifecycle.trackAuxiliary(confirmDialog);

    main.destroyed = true;
    expect(lifecycle.handleClosed(main)).toEqual({ released: true, auxiliaryClosed: 2 });

    expect(state.held).toBeNull();
    expect(lifecycle.current()).toBeNull();
    expect(overlayPage.calls).toEqual(["close"]);
    expect(confirmDialog.calls).toEqual(["close"]);
    expect(overlayPage.destroyed).toBe(true);
    expect(confirmDialog.destroyed).toBe(true);
  });

  it("does not clear a newer window's reference when a replaced window closes late", () => {
    const older = fakeWindow();
    const newer = fakeWindow();
    const overlayPage = fakeWindow();
    const { lifecycle, state } = rig(null);
    lifecycle.attach(newer);
    lifecycle.trackAuxiliary(overlayPage);

    older.destroyed = true;
    expect(lifecycle.handleClosed(older)).toEqual({ released: false, auxiliaryClosed: 0 });
    expect(state.held).toBe(newer);
    // The live desk keeps its auxiliary windows.
    expect(overlayPage.calls).toEqual([]);
    expect(overlayPage.destroyed).toBe(false);
  });

  it("forgets an auxiliary window that closed on its own, and skips a dead one", () => {
    const main = fakeWindow();
    const gonePage = fakeWindow({ destroyed: true });
    const closedByItself = fakeWindow();
    const { lifecycle } = rig(null);
    lifecycle.attach(main);
    lifecycle.trackAuxiliary(gonePage);
    lifecycle.trackAuxiliary(closedByItself);
    lifecycle.forgetAuxiliary(closedByItself);

    main.destroyed = true;
    expect(lifecycle.handleClosed(main)).toEqual({ released: true, auxiliaryClosed: 0 });
    expect(gonePage.calls).toEqual([]);
    expect(closedByItself.calls).toEqual([]);
  });

  it("closes each auxiliary window once, even when closeAuxiliaries runs twice", () => {
    const page = fakeWindow();
    const { lifecycle } = rig(null);
    lifecycle.trackAuxiliary(page);

    expect(lifecycle.closeAuxiliaries()).toBe(1);
    expect(lifecycle.closeAuxiliaries()).toBe(0);
    expect(page.calls).toEqual(["close"]);
  });
});
