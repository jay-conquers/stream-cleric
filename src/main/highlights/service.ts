/**
 * The highlights service: owns the job store, media runner, whisper helper,
 * and runner, and exposes the IPC-shaped surface. No Electron imports, so a
 * later headless seam can reuse it.
 */

import fs from "node:fs";
import path from "node:path";
import type { HighlightsConnectionSummary, HighlightsModelLink, HighlightsRunIndexRow, HighlightsRunView, HighlightsSettings, HighlightsSourceListing, RunReport } from "../../shared/highlights";
import type { HighlightsCandidatesView } from "../../shared/highlights-candidates";
import { parsePicks, type HighlightsSelection } from "../../shared/highlights-selection";
import { foldTitleLine, transitionReview, type HighlightsReviewView } from "../../shared/highlights-review";
import { thumbnailOptionMidpoints } from "../../shared/highlights-render";
import type { ShortlistCandidate, ShortlistSegment } from "../../shared/highlights-shortlist";
import {
  buildSelectionPrompt,
  buildTitlingPrompt,
  completionText,
  HIGHLIGHTS_LLM_TIMEOUT_MS,
  parseSelectionReply,
  parseTitlingReply,
  type HighlightsProposal,
  type ProposeSelectionResult,
} from "../../shared/highlights-proposal";
import { fetchChatCompletion } from "../ask-service";
import { HighlightsJobStore, highlightsRoot, runsRoot, viewFromManifest } from "./job-store";
import { fetchModelList } from "./models";
import { HighlightsRunIndex } from "./run-index";
import { HighlightsRunner } from "./runner";
import { MediaRunner } from "./media";
import { readCandidates } from "./candidates";
import type { HighlightsConnection, HighlightsConnections } from "./connections";
import { readSelection, writeSelection } from "./selection";
import { readProposal as readRunProposal, writeSelectionProposal, writeTitlingProposal } from "./proposal";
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
  /** The shared Ask connections. The wiring layer supplies the live resolver. */
  connections?: HighlightsConnections;
  /** One chat-completions POST. Ask's client is the default; tests inject a fake. */
  fetchCompletion?: typeof fetchChatCompletion;
  /** One GET, for a connection's models list (#456). Tests inject a fake. */
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (message: string) => void;
}

/** A service with no Ask connections refuses both model calls with a plain reason. */
const NO_CONNECTIONS: HighlightsConnections = {
  list: () => [],
  resolve: () => null,
};

export class HighlightsService {
  private readonly store: HighlightsJobStore;
  private readonly runner: HighlightsRunner;
  private readonly index: HighlightsRunIndex;
  private readonly media: MediaRunner;
  private readonly settings: () => HighlightsSettings;
  private readonly connections: HighlightsConnections;
  private readonly fetchCompletion: typeof fetchChatCompletion;
  private readonly fetchImpl: typeof fetch;
  /** Each connection's model IDs, read once a session (#456). */
  private readonly modelLists = new Map<string, Promise<string[]>>();
  private readonly now: () => number;

  constructor(options: HighlightsServiceOptions) {
    // One index for the runner and the job store: a run ends in the runner, or
    // is found interrupted at load by the store, and each puts it here.
    this.index = new HighlightsRunIndex({ dir: highlightsRoot(options.configDir) });
    this.store = new HighlightsJobStore({ root: runsRoot(options.configDir), log: options.log, index: this.index });
    const media = options.media ?? new MediaRunner();
    const whisper = options.whisper ?? new WhisperHelper({ log: options.log });
    const runtime = options.runtime ?? new WhisperRuntime({ log: options.log });
    this.runner = new HighlightsRunner({ store: this.store, media, whisper, runtime, settings: options.settings, index: this.index });
    this.media = media;
    this.settings = options.settings;
    this.connections = options.connections ?? NO_CONNECTIONS;
    this.fetchCompletion = options.fetchCompletion ?? fetchChatCompletion;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  startRun(sourcePath: string): Promise<HighlightsRunView> {
    return this.runner.startRun(sourcePath).then(viewFromManifest);
  }

  listRuns(): HighlightsRunView[] {
    return this.store.listRuns().runs;
  }

  /** Every run the index knows about, oldest first, for the diagnostics export (#489). */
  runIndex(): HighlightsRunIndexRow[] {
    return this.index.rows();
  }

  /**
   * A run's full report when its folder and manifest are still on disk, and
   * null when the folder is gone or unreadable. The run index is what
   * remembers a discarded run; its report is deliberately absent (#489).
   */
  runReport(runId: string): RunReport | null {
    try {
      return this.store.read(runId)?.report ?? null;
    } catch {
      return null;
    }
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

  /** The usable Ask connections. Summaries only: no key, no endpoint. */
  listConnections(): HighlightsConnectionSummary[] {
    return this.connections.list();
  }

  /**
   * The model IDs a connection's provider offers, for the Model field's
   * suggestions (#456). The connection is resolved the way every model call
   * resolves it, so an empty id follows the shared default. No connection, no
   * saved key, or a provider that does not answer is an empty list, never an
   * error. A connection's list is read once a session; an empty one is not
   * kept, so the next ask tries the provider again. The key and the endpoint
   * stay here: the caller gets model ID strings.
   */
  listModels(connectionId: string): Promise<string[]> {
    const connection = this.connections.resolve(connectionId);
    if (!connection || !connection.apiKey.trim()) return Promise.resolve([]);
    let list = this.modelLists.get(connection.id);
    if (!list) {
      list = fetchModelList({
        chatCompletionsUrl: connection.endpoint,
        apiKey: connection.apiKey,
        fetchImpl: this.fetchImpl,
      }).then((ids) => {
        if (ids.length === 0) this.modelLists.delete(connection.id);
        return ids;
      });
      this.modelLists.set(connection.id, list);
    }
    return list;
  }

  /**
   * The connection label and model one feature's model call would use. null
   * when no connection resolves. The key and endpoint stay here; the caller
   * gets only the two names a confirm sentence may show.
   */
  describeModel(feature: "selection" | "titling"): { connectionLabel: string; model: string } | null {
    const link = feature === "selection" ? this.settings().selectionModel : this.settings().titlingModel;
    const connection = this.connections.resolve(link.connectionId);
    if (!connection) return null;
    return { connectionLabel: connection.label, model: this.modelName(link, connection) };
  }

  /** The persisted shortlist without frames or transcript, for id resolution. */
  candidateList(runId: string): ShortlistCandidate[] {
    this.requireRun(runId);
    return readCandidateList(this.store.dirOf(runId));
  }

  /** The persisted model drafts for this run. A missing or broken file is an empty proposal. */
  readProposal(runId: string): HighlightsProposal {
    this.requireRun(runId);
    return readRunProposal(this.store.dirOf(runId));
  }

  /**
   * Ask the model to choose the starting picks from the run's shortlist. The
   * picks become selection.json only after the whole reply validates; a
   * provider error, a timeout, an unreadable reply, or zero valid picks leaves
   * both selection.json and proposal.json exactly as they were.
   */
  async proposeSelection(runId: string): Promise<ProposeSelectionResult> {
    this.requireRun(runId);
    const dir = this.store.dirOf(runId);
    const candidates = readCandidateList(dir);
    if (candidates.length === 0) throw new Error("This run has no shortlist to choose from.");
    const manifest = this.store.read(runId);
    const target = this.modelTarget(this.settings().selectionModel, "Selection");
    const transcript = readTranscript(dir);
    const prompt = buildSelectionPrompt({
      candidates,
      transcript,
      sourceName: manifest ? path.basename(manifest.sourcePath) : undefined,
    });
    const reply = await this.callModel(target.connection, target.model, prompt);
    const picks = parseSelectionReply(reply, candidates);
    if (picks.length === 0) {
      throw new Error("The model did not return a usable pick. The shortlist is unchanged.");
    }
    const now = this.now();
    const selection = await writeSelection(dir, picks.map((pick) => ({ startSec: pick.startSec, endSec: pick.endSec })), now);
    const proposal = await writeSelectionProposal(dir, {
      connectionLabel: target.connection.label,
      model: target.model,
      picks,
    }, now);
    return { selection, proposal };
  }

  /**
   * Ask the model for title and thumbnail-line drafts from the current picks.
   * A draft is written to proposal.json only after the reply validates.
   */
  async draftTitles(runId: string): Promise<HighlightsProposal> {
    this.requireRun(runId);
    const dir = this.store.dirOf(runId);
    const picks = readSelection(dir).picks;
    if (picks.length === 0) throw new Error("Pick the moments to cut before drafting titles.");
    const manifest = this.store.read(runId);
    if (!manifest) throw new Error("That run could not be found.");
    const target = this.modelTarget(this.settings().titlingModel, "Titling");
    const prompt = buildTitlingPrompt({
      sourceName: path.basename(manifest.sourcePath),
      picks,
      transcript: readTranscript(dir),
    });
    const reply = await this.callModel(target.connection, target.model, prompt);
    const draft = parseTitlingReply(reply);
    if (!draft) throw new Error("The model did not return usable titles. The run is unchanged.");
    return writeTitlingProposal(dir, {
      connectionLabel: target.connection.label,
      model: target.model,
      titles: draft.titles,
      reelThumbnailLines: draft.reelThumbnailLines,
      vodThumbnailLines: draft.vodThumbnailLines,
    }, this.now());
  }

  /** Resolve one feature's connection and model, or refuse with a plain reason before any network call. */
  private modelTarget(link: HighlightsModelLink, feature: string): { connection: HighlightsConnection; model: string } {
    const connection = this.connections.resolve(link.connectionId);
    if (!connection) {
      throw new Error("No model connection is set up yet. Add one under Voice → Ask, or keep using the shortlist without a model.");
    }
    if (!connection.apiKey.trim()) {
      throw new Error(`The Ask connection "${connection.label}" has no saved key. Add one under Voice → Ask.`);
    }
    const model = this.modelName(link, connection);
    if (!model) throw new Error(`Set a model name for ${feature} in the Highlights settings.`);
    return { connection, model };
  }

  /** The feature's own model, else the connection's own. Empty when neither names one. */
  private modelName(link: HighlightsModelLink, connection: HighlightsConnection): string {
    return link.model.trim() || connection.model.trim();
  }

  /** One POST through Ask's client. The reply text, or a plain reason. No key or endpoint in the message. */
  private async callModel(connection: HighlightsConnection, model: string, prompt: { system: string; user: string }): Promise<string> {
    const result = await this.fetchCompletion({
      url: connection.endpoint,
      apiKey: connection.apiKey,
      body: {
        model,
        messages: [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
        temperature: 0.4,
      },
      timeoutMs: HIGHLIGHTS_LLM_TIMEOUT_MS,
    });
    if (result.timedOut) throw new Error("The model did not answer in time. The heuristic shortlist is still here.");
    if (result.status === null || result.status === 0) {
      throw new Error("The model could not be reached. Check the connection under Voice → Ask.");
    }
    if (result.status < 200 || result.status >= 300) {
      if (result.status === 401) throw new Error("The connection refused the saved key. Update it under Voice → Ask.");
      throw new Error(`The model connection returned an error (HTTP ${result.status}).`);
    }
    const text = completionText(result.json).trim();
    if (!text) throw new Error("The model returned an empty reply. The run is unchanged.");
    return text;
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

function readTranscript(dir: string): ShortlistSegment[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, "transcript.json"), "utf8")) as { segments?: unknown };
    if (!Array.isArray(parsed.segments)) return [];
    const segments: ShortlistSegment[] = [];
    for (const item of parsed.segments) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      if (typeof row.start !== "number" || !Number.isFinite(row.start)) continue;
      if (typeof row.end !== "number" || !Number.isFinite(row.end)) continue;
      if (typeof row.text !== "string") continue;
      segments.push({ start: row.start, end: row.end, text: row.text, words: [] });
    }
    return segments;
  } catch {
    return [];
  }
}
