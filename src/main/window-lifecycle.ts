/**
 * The main window's lifecycle (#980). Three decisions live here, and
 * `src/main/index.ts` supplies the window objects and the log:
 *
 * - a second launch or a dock activation restores the live window, or builds a
 *   new one through the same path boot used when there is no live window;
 * - closing the main window clears the module-level reference, but only when
 *   the window that closed is still the one being held (a stale handler must
 *   not clear a newer window's reference);
 * - closing the main window closes the auxiliary windows too (the hidden
 *   thumbnail-overlay page and the MCP confirm dialog). Otherwise one of them
 *   keeps the process alive with no visible window, because
 *   `window-all-closed` never fires.
 *
 * Electron-free by design, the same shape `close-prompt.ts` and
 * `close-guard.ts` follow: the caller passes a `BrowserWindow`-shaped object,
 * so the decisions are testable without a display. Every window call here is
 * guarded, because a `BrowserWindow` throws `Object has been destroyed` for
 * any method once it is gone — that was the #980 stack.
 */

/** The window surface these decisions use. Electron's BrowserWindow fits. */
export interface ManagedWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  close(): void;
}

/** `recreated` means a fresh main window went through the boot path. */
export type RevealResult = "focused" | "recreated" | "failed";

/** The log surface the caller wires to the app log. Optional so tests stay quiet. */
export interface WindowLifecycleLog {
  info(message: string, extra?: Record<string, unknown>): void;
  error(message: string, extra?: Record<string, unknown>): void;
}

export interface MainWindowLifecycle<W extends ManagedWindow> {
  /** The window currently held, live or not. Callers check `isDestroyed` themselves. */
  current(): W | null;
  /** Hold a newly built window as the main one. */
  attach(win: W): void;
  /**
   * The one answer a `second-instance` or `activate` event gets: focus the live
   * window, or build a new one. Never throws.
   */
  reveal(): RevealResult;
  /**
   * The main window reported `closed`. Clears the reference when this is the
   * window being held, and closes the auxiliary windows only then.
   */
  handleClosed(win: W): { released: boolean; auxiliaryClosed: number };
  /** Remember an auxiliary window (hidden page, confirm dialog) for close-time cleanup. */
  trackAuxiliary(win: W): void;
  /** Forget an auxiliary window that closed on its own. */
  forgetAuxiliary(win: W): void;
  /** Close every tracked auxiliary window. Returns how many were asked to close. */
  closeAuxiliaries(): number;
}

export interface MainWindowLifecycleDeps<W extends ManagedWindow> {
  /** Read the held window. */
  current(): W | null;
  /** Replace the held window, or clear it with null. */
  set(win: W | null): void;
  /** Build a new main window through the same path boot uses. */
  create(): W;
  log?: WindowLifecycleLog;
}

function destroyed(win: ManagedWindow | null): boolean {
  if (!win) return true;
  try {
    return win.isDestroyed();
  } catch {
    // A window that cannot answer is treated as gone.
    return true;
  }
}

function describe(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function createMainWindowLifecycle<W extends ManagedWindow>(deps: MainWindowLifecycleDeps<W>): MainWindowLifecycle<W> {
  const auxiliary = new Set<W>();

  const closeAuxiliaries = (): number => {
    let closed = 0;
    // Take a snapshot first: a close can run its own `closed` handler, which
    // calls back into `forgetAuxiliary` and would mutate the set mid-loop.
    const pending = [...auxiliary];
    auxiliary.clear();
    for (const win of pending) {
      if (destroyed(win)) continue;
      try {
        win.close();
        closed += 1;
      } catch (err) {
        deps.log?.error("could not close an auxiliary window", { message: describe(err) });
      }
    }
    return closed;
  };

  return {
    current() {
      return deps.current();
    },

    attach(win) {
      deps.set(win);
    },

    reveal() {
      const held = deps.current();
      if (held && !destroyed(held)) {
        try {
          if (held.isMinimized()) held.restore();
          held.show();
          held.focus();
          deps.log?.info("main window focused");
          return "focused";
        } catch (err) {
          // The window was destroyed between the check and a call. Drop the
          // stale reference and build a fresh window instead of throwing.
          deps.log?.error("could not focus the main window; replacing it", { message: describe(err) });
          if (deps.current() === held) deps.set(null);
        }
      }
      try {
        const created = deps.create();
        deps.set(created);
        deps.log?.info("main window created", { reason: held ? "destroyed" : "missing" });
        return "recreated";
      } catch (err) {
        // A second launch must not surface a new error dialog of its own.
        deps.log?.error("could not create the main window", { message: describe(err) });
        return "failed";
      }
    },

    handleClosed(win) {
      const released = deps.current() === win;
      if (released) deps.set(null);
      // A replaced window closing late must not tear down the windows the live
      // desk is using: only the held window's close means the desk is done.
      const auxiliaryClosed = released ? closeAuxiliaries() : 0;
      return { released, auxiliaryClosed };
    },

    trackAuxiliary(win) {
      auxiliary.add(win);
    },

    forgetAuxiliary(win) {
      auxiliary.delete(win);
    },

    closeAuxiliaries,
  };
}
