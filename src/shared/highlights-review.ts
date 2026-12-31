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

export type ReviewState = "draft" | "in-review" | "approved" | "rendered" | "published";

/** Per-pick clip-media state (#443 CP-5): readiness for the approve gate, and the muted flag. */
export interface ClipPickState {
  startSec: number;
  endSec: number;
  /** Every clip covering this pick is downloaded and verified. */
  ready: boolean;
  /** The pick overlaps a muted segment of the source VOD. */
  muted: boolean;
  /** The pick's source, canonical form (omitted for the primary `s1`). */
  sourceKey?: string;
}

/** A VOD thumbnail outcome, shared by the singular field and the per-source rows (#433, #753 MS-7). */
export type VodThumbnailOutcome = "set" | "skipped-no-pick" | "skipped-not-identified" | "failed";

/**
 * The outcome of applying the review's `vodTitle` to the identified source VOD
 * (#914 follow-up). A title that is empty or already correct makes no write;
 * an unidentified VOD cannot receive one; a failed write never aborts the
 * publish, it is surfaced with its reason.
 */
export type VodTitleOutcome = "set" | "skipped-no-title" | "skipped-not-identified" | "skipped-unchanged" | "failed";

/** One source's VOD thumbnail outcome (#753 MS-7, design §8.2). */
export interface VodThumbnailResult {
  /** The run source this outcome belongs to. */
  sourceKey: string;
  outcome: VodThumbnailOutcome;
  /** The surfaced reason when the outcome was skipped or failed. */
  note?: string;
  /**
   * The identified YouTube video this outcome was for (#753 MS-7 fix round).
   * A `set` row records the video it set, so a later re-entry can honor it only
   * when that is still the source's identified video. Absent on rows written
   * before this field existed, which are never honored as set.
   */
  videoId?: string;
  /**
   * The chosen option a successful `set` sent (#795). A `set` row records the
   * pick whose file it sent, so a later re-entry honors it only when that is
   * still the source's CURRENT pick. Absent on rows written before this field
   * existed, which are never honored as set.
   */
  pick?: "option-a" | "option-b";
}

/** The per-source VOD option filename, beside today's shared reel options (#753 MS-7). */
export function vodThumbnailOptionFileName(sourceKey: string, option: "option-a" | "option-b"): string {
  return `vod-${sourceKey}-${option}.jpg`;
}

/** The two thumbnail title lines the review screen edits. Recorded from milestone 1. */
export interface HighlightsReview {
  version: 1;
  state: ReviewState;
  /** The reel thumbnail's title line (milestone 2). */
  reelTitleLine: string;
  /**
   * The VOD's published title, which becomes the uploaded video's title (#914).
   * Distinct from `vodTitleLine`, which is the text rendered on the VOD
   * thumbnail. A pre-#914 record has no `vodTitle`; `parseReview` upconverts
   * its single `vodTitleLine` into both fields so it keeps its line.
   */
  vodTitle: string;
  /**
   * The VOD thumbnail's line (milestone 2, #914): the text rendered on the VOD
   * thumbnail. Never the published title.
   */
  vodTitleLine: string;
  updatedAt: number;
  /** The thumbnail option the streamer chose, when thumbnails were generated. */
  chosenThumbnail?: "option-a" | "option-b";
  /** When the run was last exported, if ever (#444). Absent on a never-exported run. */
  exportedAt?: number;
  /**
   * When the run was FIRST exported, if ever (#444 / #753 MS-3). Set only when
   * absent at export time, so a re-export never moves it; the source retention
   * window runs from `firstExportedAt ?? exportedAt`.
   */
  firstExportedAt?: number;
  /** The export bundle's folder name, set when `exportedAt` is set (#444). */
  exportBundle?: string;
  /** The clip media state per pick, persisted when a twitch-vod run enters review (#443 CP-5). */
  clips?: { picks: ClipPickState[] };
  /** The distinct VOD-thumbnail pick (Jay's amendment, #433). Absent until chosen. */
  chosenVodThumbnail?: "option-a" | "option-b";
  /**
   * Each source's own VOD-thumbnail pick (#753 MS-7, design §8.2). The pick
   * names an option within that source's own pair; absent means the source's
   * VOD keeps YouTube's thumbnail. This is the multi-source record; a
   * single-source run keeps `chosenVodThumbnail`.
   */
  chosenVodThumbnails?: Record<string, "option-a" | "option-b">;
  /** When the run was published, if ever (#433). Absent on a never-published run. */
  publishedAt?: number;
  /** The uploaded video id, set when `publishedAt` is set (#433). */
  publishedVideoId?: string;
  /** The VOD thumbnail outcome: set, skipped with the honest reason, or a failed set (#433). */
  vodThumbnail?: VodThumbnailOutcome;
  /** The surfaced reason when the VOD thumbnail was skipped or failed (#433). */
  vodThumbnailNote?: string;
  /** The outcome of applying `vodTitle` to the identified VOD (#914 follow-up). */
  vodTitleOutcome?: VodTitleOutcome;
  /** The surfaced reason when the VOD title was skipped or could not be applied (#914 follow-up). */
  vodTitleNote?: string;
  /** Per-source VOD thumbnail outcomes (#753 MS-7). Multi-source runs only. */
  vodThumbnails?: VodThumbnailResult[];
  /** The reel thumbnail outcome (#433). */
  reelThumbnail?: "set" | "skipped-no-pick" | "failed";
  /** The surfaced reason when the reel thumbnail failed (#917). */
  reelThumbnailNote?: string;
  /**
   * The honest shortfall when a single-source run could not offer two distinct
   * frames for the VOD's own thumbnail pair (#912). Absent when it could.
   */
  thumbnailOptionsNote?: string;
  /**
   * This run's soft target length override, in minutes (#753 MS-6, design
   * §6.3). Absent means "use the user's Highlights setting"; zero means "no
   * target for this run".
   */
  targetDurationMinutes?: number;
}

export function defaultReview(updatedAt = 0): HighlightsReview {
  return { version: HIGHLIGHTS_REVIEW_VERSION, state: "draft", reelTitleLine: "", vodTitle: "", vodTitleLine: "", updatedAt };
}

/** One guarded transition. `render` stands for the final-render phase completing. */
export type ReviewTransition = "start" | "approve" | "reject" | "render" | "publish";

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
 *   rendered   --publish--> published
 *
 * Everything else (approve before review, approve twice, render before
 * approval, render twice, reject a rendered or published run, publish
 * before render or twice) refuses.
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
    case "publish":
      if (state === "published") throw new ReviewTransitionError(state, action, "This run is already published.");
      if (state !== "rendered") throw new ReviewTransitionError(state, action, "Render the reel before publishing.");
      return "published";
  }
}

/** Parse a persisted review. A malformed file reads as a fresh draft, never as a crash. */
export function parseReview(value: unknown): HighlightsReview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.version !== HIGHLIGHTS_REVIEW_VERSION) return null;
  if (row.state !== "draft" && row.state !== "in-review" && row.state !== "approved" && row.state !== "rendered" && row.state !== "published") return null;
  if (typeof row.updatedAt !== "number" || !Number.isFinite(row.updatedAt)) return null;
  const review: HighlightsReview = {
    version: 1,
    state: row.state,
    reelTitleLine: typeof row.reelTitleLine === "string" ? row.reelTitleLine : "",
    // #914 compat: a pre-split record carried one `vodTitleLine` that served
    // both the title and the thumbnail text, so it loads into both fields. A
    // record written after the split keeps them independent.
    vodTitle: typeof row.vodTitle === "string"
      ? row.vodTitle
      : typeof row.vodTitleLine === "string"
        ? row.vodTitleLine
        : "",
    vodTitleLine: typeof row.vodTitleLine === "string" ? row.vodTitleLine : "",
    updatedAt: row.updatedAt,
  };
  if (row.chosenThumbnail === "option-a" || row.chosenThumbnail === "option-b") review.chosenThumbnail = row.chosenThumbnail;
  // The export record is optional and additive: an older file without it parses
  // unchanged, and a run exported since keeps its stamp on the next read.
  if (typeof row.exportedAt === "number" && Number.isFinite(row.exportedAt)) review.exportedAt = row.exportedAt;
  if (typeof row.firstExportedAt === "number" && Number.isFinite(row.firstExportedAt)) {
    review.firstExportedAt = row.firstExportedAt;
  } else if (review.exportedAt !== undefined) {
    // A pre-MS-3 record kept only `exportedAt`. Carry it through upconversion as
    // the first export (#825), so the #444 retention window anchors to the true
    // first export instead of re-anchoring to the next v3 re-export.
    review.firstExportedAt = review.exportedAt;
  }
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
          ...(typeof pick.sourceKey === "string" && pick.sourceKey ? { sourceKey: pick.sourceKey } : {}),
        });
      }
      review.clips = { picks: parsed };
    }
  }
  // The publish record and the thumbnail outcomes are optional and additive
  // (#433), following the `exportedAt` precedent; an older file parses unchanged.
  if (row.chosenVodThumbnail === "option-a" || row.chosenVodThumbnail === "option-b") review.chosenVodThumbnail = row.chosenVodThumbnail;
  // The per-source VOD picks and outcomes are optional and additive (#753
  // MS-7), rebuilt field by field so a malformed row never drops the good
  // ones and an older file parses unchanged.
  if (row.chosenVodThumbnails && typeof row.chosenVodThumbnails === "object" && !Array.isArray(row.chosenVodThumbnails)) {
    const picks: Record<string, "option-a" | "option-b"> = {};
    for (const [key, value] of Object.entries(row.chosenVodThumbnails as Record<string, unknown>)) {
      if (!key) continue;
      if (value === "option-a" || value === "option-b") picks[key] = value;
    }
    if (Object.keys(picks).length > 0) review.chosenVodThumbnails = picks;
  }
  if (Array.isArray(row.vodThumbnails)) {
    const outcomes: VodThumbnailResult[] = [];
    for (const item of row.vodThumbnails) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const outcome = item as Record<string, unknown>;
      if (typeof outcome.sourceKey !== "string" || !outcome.sourceKey) continue;
      if (outcome.outcome !== "set" && outcome.outcome !== "skipped-no-pick" && outcome.outcome !== "skipped-not-identified" && outcome.outcome !== "failed") continue;
      outcomes.push({
        sourceKey: outcome.sourceKey,
        outcome: outcome.outcome,
        ...(typeof outcome.note === "string" ? { note: outcome.note } : {}),
        ...(outcome.outcome === "set" && typeof outcome.videoId === "string" && outcome.videoId ? { videoId: outcome.videoId } : {}),
        ...(outcome.outcome === "set" && (outcome.pick === "option-a" || outcome.pick === "option-b") ? { pick: outcome.pick } : {}),
      });
    }
    if (outcomes.length > 0) review.vodThumbnails = outcomes;
  }
  if (typeof row.publishedAt === "number" && Number.isFinite(row.publishedAt)) review.publishedAt = row.publishedAt;
  if (typeof row.publishedVideoId === "string") review.publishedVideoId = row.publishedVideoId;
  if (row.vodThumbnail === "set" || row.vodThumbnail === "skipped-no-pick" || row.vodThumbnail === "skipped-not-identified" || row.vodThumbnail === "failed") review.vodThumbnail = row.vodThumbnail;
  if (typeof row.vodThumbnailNote === "string") review.vodThumbnailNote = row.vodThumbnailNote;
  if (row.vodTitleOutcome === "set" || row.vodTitleOutcome === "skipped-no-title" || row.vodTitleOutcome === "skipped-not-identified" || row.vodTitleOutcome === "skipped-unchanged" || row.vodTitleOutcome === "failed") review.vodTitleOutcome = row.vodTitleOutcome;
  if (typeof row.vodTitleNote === "string") review.vodTitleNote = row.vodTitleNote;
  if (row.reelThumbnail === "set" || row.reelThumbnail === "skipped-no-pick" || row.reelThumbnail === "failed") review.reelThumbnail = row.reelThumbnail;
  if (typeof row.reelThumbnailNote === "string") review.reelThumbnailNote = row.reelThumbnailNote;
  if (typeof row.thumbnailOptionsNote === "string") review.thumbnailOptionsNote = row.thumbnailOptionsNote;
  // The per-run soft target is optional and additive (#753 MS-6); a malformed
  // value reads as absent, which follows the user's own setting.
  if (typeof row.targetDurationMinutes === "number" && Number.isFinite(row.targetDurationMinutes)) {
    review.targetDurationMinutes = Math.max(0, Math.trunc(row.targetDurationMinutes));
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
  /** The VOD's published title (#914), distinct from its thumbnail line. */
  vodTitle: string;
  vodTitleLine: string;
  /** Preview filenames in `<runDir>/previews/`, in pick order. */
  previews: string[];
  /** Final output once rendered, with its location. */
  outputs: { reel: string } | null;
  chosenThumbnail: "option-a" | "option-b" | null;
  thumbnails: { "option-a": string | null; "option-b": string | null };
  /** The distinct VOD-thumbnail pick (#433). Absent (undefined) or null until chosen. */
  chosenVodThumbnail?: "option-a" | "option-b" | null;
  /** Each source's own VOD-thumbnail pick (#753 MS-7), keyed by source key. */
  chosenVodThumbnails?: Record<string, "option-a" | "option-b"> | null;
  /** The per-source VOD thumbnail option files, by source key (#753 MS-7). Multi-source runs only. */
  vodThumbnailFiles?: Record<string, { "option-a": string | null; "option-b": string | null }> | null;
  /**
   * The single-source VOD pair's own files (#912). Absent on runs generated
   * before the pair existed, so a caller may fall back to the shared reel pair.
   */
  vodThumbnailOptions?: { "option-a": string | null; "option-b": string | null } | null;
  /** The honest shortfall when the VOD pair had fewer than two distinct frames (#912). */
  thumbnailOptionsNote?: string | null;
  /** When the run was published, if ever (#433). */
  publishedAt?: number | null;
  /** The uploaded video id, when published (#433). */
  publishedVideoId?: string | null;
  /** The VOD thumbnail outcome (#433). */
  vodThumbnail?: VodThumbnailOutcome | null;
  /** The surfaced reason when the VOD thumbnail was skipped or failed (#433). */
  vodThumbnailNote?: string | null;
  /** The outcome of applying `vodTitle` to the identified VOD (#914 follow-up). */
  vodTitleOutcome?: VodTitleOutcome | null;
  /** The surfaced reason when the VOD title was skipped or could not be applied (#914 follow-up). */
  vodTitleNote?: string | null;
  /** Per-source VOD thumbnail outcomes (#753 MS-7). Multi-source runs only. */
  vodThumbnails?: VodThumbnailResult[] | null;
  /** The reel thumbnail outcome (#433). */
  reelThumbnail?: "set" | "skipped-no-pick" | "failed" | null;
  /** The surfaced reason when the reel thumbnail failed (#917). */
  reelThumbnailNote?: string | null;
  /** The review step's failure reason, when previews failed. */
  reviewError?: string;
  /** The render step's failure reason, when the final render failed. */
  renderError?: string;
  /** The steps parked for the user's agent (#539). Absent when no step is waiting. A park never changes `state`. */
  awaitingAgent?: HighlightsAwaiting[];
  /**
   * Per-pick review rows for a twitch-vod (clip) run (#443 CP-6) and for every
   * pick of a multi-source run (#753 MS-6). Absent for a single-source file
   * run, whose previews stay a flat list.
   */
  picks?: HighlightsReviewPick[];
  /** The effective soft target in minutes (#753 MS-6): the run's override, else the user's setting. Zero = none. */
  targetDurationMinutes?: number;
  /** The whole selection's length in seconds (#753 MS-6). */
  pickedDurationSec?: number;
  /** Per-source picked subtotals, in manifest order (#753 MS-6). */
  sourceSummaries?: HighlightsReviewSourceSummary[];
  /** Whether more than ~80% of the picked time comes from one source (#753 MS-6, design §6.3). */
  oneStreamDominant?: boolean;
  /**
   * The public Twitch clips this run created (#443 GAP 2), derived from the
   * durable segment maps. Absent for a file run and for a VOD run whose clips
   * step has not created any clip yet.
   */
  createdClips?: HighlightsCreatedClip[];
}

/**
 * One created public clip, surfaced after the clips phase (#443 GAP 2). The URL
 * is the clip's public page, never a signed download URL.
 */
export interface HighlightsCreatedClip {
  /** The public page URL, e.g. `https://clips.twitch.tv/<id>`. */
  url: string;
  /** The clip's own title, which already carries the VOD range. */
  title: string;
  /** The clip's VOD range, in seconds. */
  startSec: number;
  endSec: number;
  /** The clip's source key for a multi-source run. */
  sourceKey?: string;
}

/** One source's picked subtotal in the review header (#753 MS-6). */
export interface HighlightsReviewSourceSummary {
  key: string;
  name: string;
  kind: "file" | "twitch-vod";
  pickedCount: number;
  pickedDurationSec: number;
}

/** One pick's row in a clip run's review (#443 CP-6). */
export interface HighlightsReviewPick {
  /** The pick's index in the selection, which names its preview file on a single-source run. */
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
  /** The pick's source key, carried for multi-source runs so the desk can group rows (#753 MS-6). */
  sourceKey?: string;
}

/** What a publish attempt returns (#433): the review view plus any thumbnail failure the video upload did not roll back. */
export interface HighlightsPublishResult {
  review: HighlightsReviewView;
  /** A thumbnails.set failure surfaced after the video was already published. */
  thumbnailError?: string;
  /**
   * Surfaced when a resumed upload could not apply rebuilt metadata and keeps
   * the details it was created with (#827). Never a silent drop.
   */
  metadataNote?: string;
  /** The outcome of applying the review's VOD title to the identified VOD (#914 follow-up). */
  vodTitle?: VodTitleOutcome;
  /** The surfaced reason when the VOD title was skipped or could not be applied. */
  vodTitleNote?: string;
}
