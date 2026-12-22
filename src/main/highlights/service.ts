/**
 * The highlights service: owns the job store, media runner, whisper helper,
 * and runner, and exposes the IPC-shaped surface. No Electron imports, so a
 * later headless seam can reuse it.
 */

import fs from "node:fs";
import path from "node:path";
import type { HighlightsRunView, HighlightsSettings, HighlightsSourceListing } from "../../shared/highlights";
import type { HighlightsCandidatesView } from "../../shared/highlights-candidates";
import { parsePicks, type HighlightsSelection } from "../../shared/highlights-selection";
import { foldTitleLine, transitionReview, type HighlightsReviewView } from "../../shared/highlights-review";
import { thumbnailOptionMidpoints } from "../../shared/highlights-render";
import type { ShortlistCandidate } from "../../shared/highlights-shortlist";
import { HighlightsJobStore, runsRoot, viewFromManifest } from "./job-store";
import { HighlightsRunner } from "./runner";
import { MediaRunner } from "./media";
import { readCandidates } from "./candidates";
import { readSelection, writeSelection } from "./selection";
import { buildReviewView, readReview, readRunMedia, writeReview } from "./review";
import { renderThumbnail } from "./render";
import { thumbnailFontPath } from "./thumbnail-font";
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

  /**
   * Remove a terminal run's directory and manifest. A running run must be
   * cancelled first, so an in-flight runner never writes into a deleted dir.
   */
  discardRun(runId: string): void {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    if (!manifest.report) throw new Error("Cancel this run before discarding it.");
    this.store.discardRun(runId);
  }

  /** Step-level retry for a failed or interrupted run. Completed steps are skipped. */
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

  private requirePicks(runId: string): void {
    this.requireRun(runId);
    if (readSelection(this.store.dirOf(runId)).picks.length === 0) throw new Error("Pick the moments to cut before reviewing.");
  }

  /** The review screen's view: state, previews, outputs, and thumbnail options. */
  getReview(runId: string): HighlightsReviewView {
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const dir = this.store.dirOf(runId);
    return this.reviewView(runId, dir, manifest.steps.review.detail, manifest.steps.render.detail);
  }

  /**
   * Move `draft → in-review` and render each pick to a playable preview. The
   * transition is guarded in one place; a run already in review, approved, or
   * rendered refuses.
   */
  async startReview(runId: string, lines?: { reelTitleLine?: unknown; vodTitleLine?: unknown }): Promise<HighlightsReviewView> {
    this.requirePicks(runId);
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    const state = transitionReview(review.state, "start");
    const reelTitleLine = typeof lines?.reelTitleLine === "string" ? lines.reelTitleLine : review.reelTitleLine;
    const vodTitleLine = typeof lines?.vodTitleLine === "string" ? lines.vodTitleLine : review.vodTitleLine;
    await writeReview(dir, { ...review, state, reelTitleLine, vodTitleLine });
    const manifest = await this.runner.startReview(runId);
    return this.reviewView(runId, dir, manifest.steps.review.detail, manifest.steps.render.detail);
  }

  /**
   * Approve the cut (`in-review → approved`) and run the final render. The
   * render only proceeds from `approved`, so a second approve or a double
   * click refuses rather than rendering twice.
   */
  async approve(runId: string): Promise<HighlightsReviewView> {
    this.requirePicks(runId);
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    const approved = transitionReview(review.state, "approve");
    await writeReview(dir, { ...review, state: approved });
    return this.renderFinal(runId);
  }

  /**
   * Run the final render (`approved → rendered`). The transition to `rendered`
   * happens only on success; a failed render leaves the run in `approved` so
   * it can be retried.
   */
  async renderFinal(runId: string): Promise<HighlightsReviewView> {
    this.requirePicks(runId);
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    const next = transitionReview(review.state, "render");
    const manifest = await this.runner.renderFinal(runId);
    if (manifest.steps.render.status === "done") {
      await writeReview(dir, { ...review, state: next });
    }
    return this.reviewView(runId, dir, manifest.steps.review.detail, manifest.steps.render.detail);
  }

  /** Reject the cut, returning the run to `draft` so picking can start over. */
  async reject(runId: string): Promise<HighlightsReviewView> {
    this.requireRun(runId);
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    const state = transitionReview(review.state, "reject");
    await writeReview(dir, { ...review, state });
    return this.reviewView(runId, dir);
  }

  /** Read a preview or reel file's bytes for playback. */
  readMedia(runId: string, fileName: unknown): { mime: string; bytes: Uint8Array } | null {
    this.requireRun(runId);
    if (typeof fileName !== "string") return null;
    return readRunMedia(this.store.dirOf(runId), fileName);
  }

  /**
   * Generate the two thumbnail options from the title lines and an optional
   * logo. Equal lines (after trim/case folding) refuse; the chosen option and
   * lines persist in `review.json`.
   */
  async generateThumbnails(runId: string, input: unknown): Promise<HighlightsReviewView> {
    this.requirePicks(runId);
    const dir = this.store.dirOf(runId);
    const row = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
    const reelTitleLine = typeof row.reelTitleLine === "string" ? row.reelTitleLine.trim() : "";
    const vodTitleLine = typeof row.vodTitleLine === "string" ? row.vodTitleLine.trim() : "";
    if (foldTitleLine(reelTitleLine) === foldTitleLine(vodTitleLine)) {
      throw new Error("The reel and VOD titles must be different.");
    }
    const logoPath = typeof row.logoPath === "string" ? row.logoPath.trim() : "";

    const manifest = this.store.read(runId);
    const sourcePath = manifest?.sourcePath ?? "";
    const picks = readSelection(dir).picks;
    const candidates = readCandidateList(dir);

    const { a, b } = thumbnailOptionMidpoints(picks, candidates);
    const fontPath = thumbnailFontPath();
    const thumbnailsDir = path.join(dir, "thumbnails");
    fs.mkdirSync(thumbnailsDir, { recursive: true });
    const optionAPath = path.join(thumbnailsDir, "option-a.jpg");
    const optionBPath = path.join(thumbnailsDir, "option-b.jpg");
    const recipe = (line1: string, line2: string) => ({ line1, line2, fontPath, logoPath: logoPath || null });
    const optionA = await renderThumbnail(this.media, sourcePath, a, optionAPath, recipe(reelTitleLine, vodTitleLine));
    if (!optionA.ok) throw new Error(optionA.message);
    const optionB = await renderThumbnail(this.media, sourcePath, b, optionBPath, recipe(vodTitleLine, reelTitleLine));
    if (!optionB.ok) throw new Error(optionB.message);

    const review = readReview(dir);
    await writeReview(dir, { ...review, reelTitleLine, vodTitleLine });
    return this.reviewView(runId, dir, manifest?.steps.review.detail, manifest?.steps.render.detail);
  }

  /** Persist the chosen thumbnail option. */
  async chooseThumbnail(runId: string, option: unknown): Promise<HighlightsReviewView> {
    this.requireRun(runId);
    if (option !== "option-a" && option !== "option-b") throw new Error("Choose one of the thumbnail options.");
    const dir = this.store.dirOf(runId);
    const review = readReview(dir);
    await writeReview(dir, { ...review, chosenThumbnail: option });
    return this.reviewView(runId, dir);
  }

  private reviewView(runId: string, dir: string, reviewError?: string, renderError?: string): HighlightsReviewView {
    const view = buildReviewView(runId, dir, readReview(dir));
    if (reviewError) view.reviewError = reviewError;
    if (renderError) view.renderError = renderError;
    return view;
  }

  /** Watchdog: mark any non-terminal run as interrupted at app start (forced). */
  reconcileInterruptedRuns(): Promise<number> {
    return this.store.reconcileInterruptedRuns({ force: true });
  }
}

function readCandidateList(dir: string): ShortlistCandidate[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, "candidates.json"), "utf8")) as { candidates?: ShortlistCandidate[] };
    return Array.isArray(parsed.candidates) ? parsed.candidates : [];
  } catch {
    return [];
  }
}
