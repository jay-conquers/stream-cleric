/**
 * The highlights service: owns the job store, media runner, whisper helper,
 * and runner, and exposes the IPC-shaped surface. No Electron imports, so a
 * later headless seam can reuse it.
 */

import type { HighlightsSettings, HighlightsRunView } from "../../shared/highlights";
import { HighlightsJobStore, runsRoot, viewFromManifest } from "./job-store";
import { HighlightsRunner } from "./runner";
import { MediaRunner } from "./media";
import { WhisperHelper } from "./whisper-helper";
import { WhisperRuntime } from "./whisper-runtime";

export interface HighlightsServiceOptions {
  configDir: string;
  settings: () => HighlightsSettings;
  media?: MediaRunner;
  whisper?: WhisperHelper;
  runtime?: WhisperRuntime;
  log?: (message: string) => void;
}

export class HighlightsService {
  private readonly store: HighlightsJobStore;
  private readonly runner: HighlightsRunner;

  constructor(options: HighlightsServiceOptions) {
    this.store = new HighlightsJobStore({ root: runsRoot(options.configDir), log: options.log });
    const media = options.media ?? new MediaRunner();
    const whisper = options.whisper ?? new WhisperHelper();
    const runtime = options.runtime ?? new WhisperRuntime();
    this.runner = new HighlightsRunner({ store: this.store, media, whisper, runtime, settings: options.settings });
  }

  startRun(sourcePath: string): Promise<HighlightsRunView> {
    return this.runner.startRun(sourcePath).then(viewFromManifest);
  }

  listRuns(): HighlightsRunView[] {
    return this.store.listRuns().runs;
  }

  getRun(runId: string): HighlightsRunView {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    return viewFromManifest(manifest);
  }

  cancelRun(runId: string): Promise<HighlightsRunView> {
    return this.runner.cancel(runId).then(viewFromManifest);
  }

  /** Step-level retry for a failed run. No UI drives this yet, but the seam exists. */
  retryStep(runId: string): Promise<HighlightsRunView> {
    return this.runner.retryStep(runId).then(viewFromManifest);
  }

  /** Watchdog: mark any non-terminal run as interrupted at app start (forced). */
  reconcileInterruptedRuns(): Promise<number> {
    return this.store.reconcileInterruptedRuns({ force: true });
  }
}
