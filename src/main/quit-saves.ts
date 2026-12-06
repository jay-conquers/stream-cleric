/** Lets a quit wait for disk saves without importing Electron. */

export interface QuitApp {
  on(event: "before-quit", listener: (event: { preventDefault(): void }) => void): void;
  quit(): void;
}

/**
 * Hold the process on the first quit until `drain` finishes, then quit for real.
 * A second quit while the drain is running does not start another drain.
 * The quit that follows the drain is allowed through.
 */
export function bindQuitFlush(app: QuitApp, drain: () => Promise<void>): void {
  let allowing = false;
  let draining = false;
  app.on("before-quit", (event) => {
    if (allowing) return;
    event.preventDefault();
    if (draining) return;
    draining = true;
    void drain().finally(() => {
      allowing = true;
      app.quit();
    });
  });
}
