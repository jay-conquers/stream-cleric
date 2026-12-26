/**
 * The one question a window close and an app quit share while a Highlights run
 * is still going (#640). It follows the quit-saves / close-prompt shape: the
 * caller injects the read of the running run, the dialog, and the marking, so
 * this module holds no Electron and can be tested on its own.
 *
 * The marking is the store's existing interrupted record — the same one the
 * startup watchdog writes for a crash-orphaned run — so next-launch messaging
 * and retry behave exactly as they already do. Nothing here writes a new kind
 * of report, and nothing here keeps the app running after the window closes.
 */

import type { ActiveJob } from "./job-state";

export interface CloseGuardDeps {
  /** The newest run with no report, or null when nothing is running. Read-only. */
  activeJob(): ActiveJob | null;
  /** Ask whether to close anyway. True is the user's "Close anyway". */
  ask(job: ActiveJob): Promise<boolean>;
  /** Mark the in-flight run interrupted. Best effort: a failure never traps the quit. */
  markInterrupted(): Promise<void>;
}

export interface CloseGuard {
  /**
   * The close prompt's ask. Falls through to `fallback` (the existing
   * unsaved-draft question) when no run is in flight.
   */
  ask(fallback: () => Promise<boolean>): Promise<boolean>;
  /** The OS is shutting down: latch it, and start the marking now. Idempotent. */
  noteOsShutdown(): void;
  /** Called from the quit drain. Marks the run settled on a yes; never throws. */
  settleOnQuit(): Promise<void>;
}

export function createCloseGuard(deps: CloseGuardDeps): CloseGuard {
  let shuttingDown = false;
  let marking: Promise<void> | null = null;
  let approvedRunId: string | null = null;

  /**
   * One marking per guard. A shutdown and a settle can both ask for it, and the
   * store must not be told twice; every caller still waits for the same result.
   * A synchronous throw from the dependency is caught the same way a rejection
   * is, because a failed marking must never reach the quit.
   */
  const beginMarking = (): Promise<void> => {
    if (!marking) {
      marking = new Promise<void>((resolve) => resolve(deps.markInterrupted())).catch(() => undefined);
    }
    return marking;
  };

  return {
    async ask(fallback) {
      if (shuttingDown) {
        // The system is already going down: no dialog can be answered, so the
        // run is marked and the close is allowed without asking anyone.
        void beginMarking();
        return true;
      }
      let job: ActiveJob | null;
      try {
        job = deps.activeJob();
      } catch {
        job = null;
      }
      if (!job) return fallback();
      let closeAnyway: boolean;
      try {
        closeAnyway = await deps.ask(job);
      } catch {
        // A prompt that throws must not trap the quit. Treat it as permission
        // to close, the same rule close-prompt.ts applies to its own ask.
        closeAnyway = true;
      }
      if (!closeAnyway) return false;
      // The draft prompt is a different question and still applies. The run is
      // only marked once the quit actually drains, and only if it is still the
      // same run then: a "stay" answer here leaves the run alone.
      approvedRunId = job.runId;
      return fallback();
    },

    noteOsShutdown() {
      shuttingDown = true;
      void beginMarking();
    },

    async settleOnQuit() {
      const approved = approvedRunId;
      approvedRunId = null;
      try {
        if (shuttingDown) {
          await beginMarking();
          return;
        }
        if (approved && deps.activeJob()?.runId === approved) {
          await beginMarking();
        }
      } catch {
        // Settling must never throw into the quit drain.
      }
    },
  };
}
