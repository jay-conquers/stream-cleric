/**
 * Auto-prepare on stream end (#438). The OBS stop edge has already written the
 * recording and its signals file; when the setting is on and the path is known,
 * this starts a normal prep run through the highlights service.
 *
 * The guard is deliberately small: a duplicate stop edge for the same recording
 * must never enqueue a second run, and a run already in flight for that source
 * wins. Render and approval never run from here — the pipeline's prep steps are
 * the whole job.
 */

import type { HighlightsRunView, HighlightsSettings } from "../../shared/highlights";

/** The slice of the highlights service the trigger needs. The real service satisfies it. */
export interface AutoPrepareService {
  listRuns(): HighlightsRunView[];
  startRun(sourcePath: string): Promise<HighlightsRunView>;
}

export interface HighlightsAutoPrepareOptions {
  settings: () => HighlightsSettings;
  service: AutoPrepareService;
  log?: (message: string) => void;
}

export class HighlightsAutoPrepare {
  private readonly pending = new Set<string>();
  private readonly settings: () => HighlightsSettings;
  private readonly service: AutoPrepareService;
  private readonly log: (message: string) => void;

  constructor(options: HighlightsAutoPrepareOptions) {
    this.settings = options.settings;
    this.service = options.service;
    this.log = options.log ?? (() => undefined);
  }

  /**
   * Handle one observed recording-stop edge. A stop with no path is logged and
   * ignored; the setting off, an in-flight start, or a non-terminal run for the
   * same recording also does nothing.
   */
  onRecordStopped(outputPath: string | null): void {
    if (!this.settings().autoPrepare) return;
    const sourcePath = outputPath?.trim() ?? "";
    if (!sourcePath) {
      this.log("OBS stopped recording without a file path; auto-prepare skipped.");
      return;
    }
    if (this.pending.has(sourcePath)) {
      this.log(`auto-prepare skipped: a run is already starting for ${sourcePath}`);
      return;
    }
    if (this.service.listRuns().some((run) => run.sourcePath === sourcePath && run.status === "running")) {
      this.log(`auto-prepare skipped: a run is already active for ${sourcePath}`);
      return;
    }
    this.pending.add(sourcePath);
    void this.service.startRun(sourcePath).then(
      () => undefined,
      (err: unknown) => {
        const reason = err instanceof Error ? err.message : "unknown error";
        this.log(`auto-prepare could not start for ${sourcePath}: ${reason}`);
      },
    ).finally(() => {
      this.pending.delete(sourcePath);
    });
  }
}
