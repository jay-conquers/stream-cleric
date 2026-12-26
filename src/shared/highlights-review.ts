/**
 * The review/approval state machine for a finished highlights run.
 *
 * A run starts in `draft` once it has picks, moves to `in-review` when the
 * streamer asks for previews, to `approved` when they approve the cut, and to
 * `rendered` when the final reel has landed. Rejecting returns the run to
 * `draft` so picking can start over.
 *
 * Every transition is guarded in exactly one place — `transitionReview` below.
 * The render phase only runs from `approved`, and a second approve or render
 * refuses with a typed error, so a double-click can never double-render.
 *
 * This file is pure: no I/O, no Electron. The persisted shape lives beside the
 * transitions so the `<runDir>/review.json` file and the tests share one source.
 */

import type { HighlightsAwaiting } from "./highlights-awaiting";

export const HIGHLIGHTS_REVIEW_VERSION = 1;
export const HIGHLIGHTS_REVIEW_FILE = "review.json";

export type ReviewState = "draft" | "in-review" | "approved" | "rendered";

/** Per-pick clip-media state (#443 CP-5): readiness for the approve gate, and the muted flag. */
export interface ClipPickState {
  startSec: number;
  endSec: number;
  /** Every clip covering this pick is downloaded and verified. */
  ready: boolean;
  /** The pick overlaps a muted segment of the source VOD. */
  muted: boolean;
}

/** The two thumbnail title lines the review screen edits. Recorded from milestone 1. */
export interface HighlightsReview {
  version: 1;
  state: ReviewState;
  /** The reel thumbnail's title line (milestone 2). */
  reelTitleLine: string;
  /** The VOD thumbnail's title line (milestone 2). */
  vodTitleLine: string;
  updatedAt: number;
  /** The thumbnail option the streamer chose, when thumbnails were generated. */
  chosenThumbnail?: "option-a" | "option-b";
  /** When the run was last exported, if ever (#444). Absent on a never-exported run. */
  exportedAt?: number;
  /** The export bundle's folder name, set when `exportedAt` is set (#444). */
  exportBundle?: string;
  /** The clip media state per pick, persisted when a twitch-vod run enters review (#443 CP-5). */
  clips?: { picks: ClipPickState[] };
}

export function defaultReview(updatedAt = 0): HighlightsReview {
  return { version: HIGHLIGHTS_REVIEW_VERSION, state: "draft", reelTitleLine: "", vodTitleLine: "", updatedAt };
}

/** One guarded transition. `render` stands for the final-render phase completing. */
export type ReviewTransition = "start" | "approve" | "reject" | "render";

/** A refused transition. The message is the sentence the desk shows. */
export class ReviewTransitionError extends Error {
  readonly from: ReviewState;
  readonly action: ReviewTransition;

  constructor(from: ReviewState, action: ReviewTransition, message: string) {
    super(message);
    this.name = "ReviewTransitionError";
    this.from = from;
    this.action = action;
  }
}

/**
 * The single guard. Returns the next state or throws `ReviewTransitionError`.
 *
 * Legal transitions:
 *   draft      --start-->   in-review
 *   in-review  --approve--> approved
 *   in-review  --reject-->  draft
 *   approved   --reject-->  draft
 *   approved   --render-->  rendered
 *
 * Everything else (approve before review, approve twice, render before
 * approval, render twice, reject a rendered run) refuses.
 */
export function transitionReview(state: ReviewState, action: ReviewTransition): ReviewState {
  switch (action) {
    case "start":
      if (state !== "draft") throw new ReviewTransitionError(state, action, "This review has already started.");
      return "in-review";
    case "approve":
      if (state !== "in-review") throw new ReviewTransitionError(state, action, "Review it first, then approve.");
      return "approved";
    case "reject":
      if (state !== "in-review" && state !== "approved") throw new ReviewTransitionError(state, action, "This review cannot be rejected.");
      return "draft";
    case "render":
      if (state === "rendered") throw new ReviewTransitionError(state, action, "This run is already rendered.");
      if (state !== "approved") throw new ReviewTransitionError(state, action, "Approve the cut before rendering.");
      return "rendered";
  }
}

/** Parse a persisted review. A malformed file reads as a fresh draft, never as a crash. */
export function parseReview(value: unknown): HighlightsReview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.version !== HIGHLIGHTS_REVIEW_VERSION) return null;
  if (row.state !== "draft" && row.state !== "in-review" && row.state !== "approved" && row.state !== "rendered") return null;
  if (typeof row.updatedAt !== "number" || !Number.isFinite(row.updatedAt)) return null;
  const review: HighlightsReview = {
    version: 1,
    state: row.state,
    reelTitleLine: typeof row.reelTitleLine === "string" ? row.reelTitleLine : "",
    vodTitleLine: typeof row.vodTitleLine === "string" ? row.vodTitleLine : "",
    updatedAt: row.updatedAt,
  };
  if (row.chosenThumbnail === "option-a" || row.chosenThumbnail === "option-b") review.chosenThumbnail = row.chosenThumbnail;
  // The export record is optional and additive: an older file without it parses
  // unchanged, and a run exported since keeps its stamp on the next read.
  if (typeof row.exportedAt === "number" && Number.isFinite(row.exportedAt)) review.exportedAt = row.exportedAt;
  if (typeof row.exportBundle === "string") review.exportBundle = row.exportBundle;
  // The clip-media state is optional and additive (CP-5); an older file reads
  // with no `clips` section.
  if (row.clips && typeof row.clips === "object" && !Array.isArray(row.clips)) {
    const picks = (row.clips as Record<string, unknown>).picks;
    if (Array.isArray(picks)) {
      const parsed: ClipPickState[] = [];
      for (const item of picks) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const pick = item as Record<string, unknown>;
        if (typeof pick.startSec !== "number" || !Number.isFinite(pick.startSec)) continue;
        if (typeof pick.endSec !== "number" || !Number.isFinite(pick.endSec)) continue;
        parsed.push({
          startSec: pick.startSec,
          endSec: pick.endSec,
          ready: pick.ready === true,
          muted: pick.muted === true,
        });
      }
      review.clips = { picks: parsed };
    }
  }
  return review;
}

/** Trim and case-fold a line, the equality the no-repeat rule compares. */
export function foldTitleLine(line: string): string {
  return line.trim().replace(/\s+/g, " ").toLowerCase();
}

/** The review screen's view: state, previews, final outputs, and thumbnails. */
export interface HighlightsReviewView {
  runId: string;
  state: ReviewState;
  reelTitleLine: string;
  vodTitleLine: string;
  /** Preview filenames in `<runDir>/previews/`, in pick order. */
  previews: string[];
  /** Final output once rendered, with its location. */
  outputs: { reel: string } | null;
  chosenThumbnail: "option-a" | "option-b" | null;
  thumbnails: { "option-a": string | null; "option-b": string | null };
  /** The review step's failure reason, when previews failed. */
  reviewError?: string;
  /** The render step's failure reason, when the final render failed. */
  renderError?: string;
  /** The steps parked for the user's agent (#539). Absent when no step is waiting. A park never changes `state`. */
  awaitingAgent?: HighlightsAwaiting[];
  /**
   * Per-pick review rows for a twitch-vod (clip) run (#443 CP-6). Absent for a
   * file run, whose previews stay a flat list.
   */
  picks?: HighlightsReviewPick[];
}

/** One pick's row in a clip run's review (#443 CP-6). */
export interface HighlightsReviewPick {
  /** The pick's index in the selection, which names its preview file. */
  index: number;
  startSec: number;
  endSec: number;
  /** Every slice of this pick has ready, present clip media. */
  ready: boolean;
  /** The pick overlaps a muted segment of the source VOD. */
  muted: boolean;
  /** Why the pick's media is not ready, when it is not. */
  reason?: string;
  /** The preview filename in `<runDir>/previews/`, when one was rendered. */
  preview: string | null;
  /** The clip transcript that overlaps this pick, when there is any. */
  transcript: string;
}
