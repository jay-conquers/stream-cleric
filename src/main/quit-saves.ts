/** Lets a quit wait for disk saves without importing Electron. */

export interface QuitApp {
  on(event: "before-quit", listener: (event: { preventDefault(): void }) => void): void;
  quit(): void;
  exit(code: number): void;
}

export interface QuitFlushOptions {
  /** How long the drain gets before the quit stops waiting for it. */
  timeoutMs?: number;
  /**
   * Runs when the drain outlives the timeout, just before the forced exit.
   * The caller logs what was still pending; step names only, never contents.
   */
  onTimeout?: () => void;
  /**
   * Asked before the drain. False leaves the app open, and a later quit asks again.
   * The window close path and this quit share one prompt so the user is asked once.
   */
  confirm?: () => Promise<boolean>;
}

/** A save that never settles must not hold the app open past this. */
export const QUIT_DRAIN_TIMEOUT_MS = 3_000;

/**
 * Hold the process on the first quit until `drain` finishes, then quit for real.
 * A second quit while the drain is running does not start another drain.
 * The quit that follows the drain is allowed through.
 * A drain that never finishes is given up on: after the timeout the quit is
 * forced with `exit(0)`, because a hung quit leaves the user with a process
 * they can only kill.
 */
export function bindQuitFlush(app: QuitApp, drain: () => Promise<void>, options: QuitFlushOptions = {}): void {
  const timeoutMs = options.timeoutMs ?? QUIT_DRAIN_TIMEOUT_MS;
  let allowing = false;
  let draining = false;
  const begin = () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gaveUp = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });
    const drained = drain().then(
      () => "drained" as const,
      () => "drained" as const,
    );
    void Promise.race([drained, gaveUp]).then((result) => {
      if (timer) clearTimeout(timer);
      if (result === "timeout") {
        options.onTimeout?.();
        app.exit(0);
        return;
      }
      allowing = true;
      app.quit();
    });
  };

  app.on("before-quit", (event) => {
    if (allowing) return;
    event.preventDefault();
    if (draining) return;
    draining = true;
    if (!options.confirm) {
      begin();
      return;
    }
    void options.confirm().then(
      (ok) => {
        if (!ok) {
          draining = false;
          return;
        }
        begin();
      },
      () => {
        // A prompt that throws must not trap the quit. Drain and leave.
        begin();
      },
    );
  });
}
