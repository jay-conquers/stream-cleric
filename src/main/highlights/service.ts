/**
 * The highlights service: owns the job store, media runner, whisper helper,
 * and runner, and exposes the IPC-shaped surface. No Electron imports, so a
 * later headless seam can reuse it.
 */

import type { HighlightsRunView, HighlightsSettings, HighlightsSourceListing } from "../../shared/highlights";
import type { HighlightsCandidatesView } from "../../shared/highlights-candidates";
import { parsePicks, type HighlightsSelection } from "../../shared/highlights-selection";
import { HighlightsJobStore, runsRoot, viewFromManifest } from "./job-store";
import { HighlightsRunner } from "./runner";
import { MediaRunner } from "./media";
import { readCandidates } from "./candidates";
import { readSelection, writeSelection } from "./selection";
import { listSourceFiles } from "./sources";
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
  private readonly media: MediaRunner;
  private readonly settings: () => HighlightsSettings;

  constructor(options: HighlightsServiceOptions) {
    this.store = new HighlightsJobStore({ root: runsRoot(options.configDir), log: options.log });
    const media = options.media ?? new MediaRunner();
    const whisper = options.whisper ?? new WhisperHelper();
    const runtime = options.runtime ?? new WhisperRuntime();
    this.runner = new HighlightsRunner({ store: this.store, media, whisper, runtime, settings: options.settings });
    this.media = media;
    this.settings = options.settings;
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

  /** Step-level retry for a failed run. The Highlights screen drives this for `failed` runs. */
  retryStep(runId: string): Promise<HighlightsRunView> {
    return this.runner.retryStep(runId).then(viewFromManifest);
  }

  /** The video files in the remembered source folder, newest first. */
  listSources(): HighlightsSourceListing {
    return listSourceFiles(this.settings().sourceFolder);
  }

  /** A finished run's candidates, with transcript excerpts and cached midpoint frames. */
  candidates(runId: string): Promise<HighlightsCandidatesView> {
    const manifest = this.store.read(runId);
    if (!manifest) return Promise.reject(new Error("That run could not be found."));
    return readCandidates({
      runId,
      runDir: this.store.dirOf(runId),
      sourcePath: manifest.sourcePath,
      media: this.media,
    });
  }

  /** Read the picks the desk saved for this run. A missing or broken file is an empty selection. */
  readSelection(runId: string): HighlightsSelection {
    this.requireRun(runId);
    return readSelection(this.store.dirOf(runId));
  }

  /** Save the ordered picks. The main process stamps `updatedAt` and the file's version. */
  saveSelection(runId: string, picks: unknown): Promise<HighlightsSelection> {
    this.requireRun(runId);
    return writeSelection(this.store.dirOf(runId), parsePicks(picks));
  }

  private requireRun(runId: string): void {
    if (!this.store.read(runId)) throw new Error("That run could not be found.");
  }

  /** Watchdog: mark any non-terminal run as interrupted at app start (forced). */
  reconcileInterruptedRuns(): Promise<number> {
    return this.store.reconcileInterruptedRuns({ force: true });
  }
}
