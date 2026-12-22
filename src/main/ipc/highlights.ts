import path from "node:path";
import { HighlightsService } from "../highlights/service";
import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Automatic-highlights runs: start, list, read, cancel. No renderer UI yet. */
export function registerHighlightsIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const configDir = path.dirname(runtime.settings.file);
  const service = new HighlightsService({
    configDir,
    settings: () => runtime.settings.load().highlights,
    log: (message) => runtime.log.warn(message),
  });
  // Watchdog: any run left running by a crash is reconciled to `interrupted` at app start.
  void service.reconcileInterruptedRuns();

  const on = handled(ipc);
  on("app:highlights-start", (sourcePath) => {
    if (typeof sourcePath !== "string" || !sourcePath.trim()) throw new Error("Choose a recording to analyze.");
    return service.startRun(sourcePath.trim());
  });
  on("app:highlights-list", () => service.listRuns());
  on("app:highlights-get", (runId) => {
    if (typeof runId !== "string" || !runId) throw new Error("That run could not be found.");
    return service.getRun(runId);
  });
  on("app:highlights-cancel", (runId) => {
    if (typeof runId !== "string" || !runId) throw new Error("That run could not be found.");
    return service.cancelRun(runId);
  });
}
