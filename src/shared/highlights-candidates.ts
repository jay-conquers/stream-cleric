/**
 * The shortlist the desk reads for a finished highlights run.
 *
 * The main process joins the persisted candidate list with a transcript
 * excerpt and one cached frame. This module keeps the pure parts — the
 * excerpt, the signal badges, and the small time labels — testable without
 * Electron, ffmpeg, or a renderer.
 */

import type { ShortlistCandidate, ShortlistSegment } from "./highlights-shortlist";
import { normalizeSourceKey } from "./highlights-source-key";

/** One candidate card. `thumbnail` is null when extraction failed; decoration, never a blocker. */
export interface HighlightsCandidateView extends ShortlistCandidate {
  /** Transcript segments overlapping the candidate range, joined into one line. */
  transcript: string;
  /** A ~320 px wide JPEG frame at the range midpoint, or null when it could not be extracted. */
  thumbnail: { mime: string; bytes: Uint8Array } | null;
  /**
   * The cached frame's basename inside the run's `frames/` folder, when one
   * was read (#913 PR 2). The designer's preview names this file back to main;
   * it is never a path and never escapes the run.
   */
  frameFile?: string | null;
}

export interface HighlightsCandidatesView {
  runId: string;
  /** Recording length in seconds. Zero means the probe did not record one. Multi-source runs read each group's own duration. */
  durationSec: number;
  /** The flat merged list, in manifest order (single-source runs keep exactly this shape). */
  candidates: HighlightsCandidateView[];
  /** Per-source groups, in manifest order (multi-source runs only; #753 MS-6, design §6.1). */
  groups?: HighlightsCandidateGroup[];
}

/** One source's group of candidate cards (#753 MS-6, design §6.1). */
export interface HighlightsCandidateGroup {
  /** The source key, normalized (`s1`, `s2`, …). */
  key: string;
  /** The source's display name. */
  name: string;
  kind: "file" | "twitch-vod";
  /** This source's OWN length in seconds (the MS-2 deferred per-source duration). */
  durationSec: number;
  /** This source's transcription degraded, so its list came from activity signals. */
  degraded: boolean;
  candidates: HighlightsCandidateView[];
  /** How many of this source's candidates are currently picked. */
  pickedCount: number;
  /** The picked time belonging to this source, in seconds. */
  pickedDurationSec: number;
}

/**
 * The identity a rejected candidate card is remembered by (#842). A
 * multi-source run includes the source key, so rejecting one source's card
 * never hides the identical range on another. A single-source run keeps the
 * historical range-only identity (its candidates carry no distinguishing key).
 */
export function candidateRejectionKey(
  candidate: Pick<ShortlistCandidate, "startSec" | "endSec" | "sourceKey">,
  multiSource: boolean,
): string {
  const range = `${candidate.startSec}-${candidate.endSec}`;
  return multiSource ? `${normalizeSourceKey(candidate.sourceKey)}:${range}` : range;
}

export type CandidateBadgeId = "loudness" | "chat" | "events" | "keywords";

export interface CandidateBadge {
  id: CandidateBadgeId;
  label: string;
}

const BADGE_LABELS: Record<CandidateBadgeId, string> = {
  loudness: "Loud peak",
  chat: "Chat spike",
  events: "Event",
  keywords: "Keyword",
};

/**
 * The badges a candidate's own reasons support. Only a reason above zero gets
 * a badge, so a signal-seeded window never claims a loud peak it did not have.
 */
export function candidateBadges(reasons: ShortlistCandidate["reasons"]): CandidateBadge[] {
  const badges: CandidateBadge[] = [];
  for (const id of ["loudness", "chat", "events", "keywords"] as const) {
    if (reasons[id] > 0) badges.push({ id, label: BADGE_LABELS[id] });
  }
  return badges;
}

/** The transcript text overlapping a candidate range, in reading order. */
export function transcriptExcerptFor(segments: readonly ShortlistSegment[], startSec: number, endSec: number): string {
  return segments
    .filter((segment) => segment.end >= startSec && segment.start <= endSec)
    .map((segment) => segment.text.trim())
    .filter((text) => text.length > 0)
    .join(" ");
}

/** `m:ss`, or `h:mm:ss` for a recording longer than an hour. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

/** A recording length: `12s`, `1m 05s`, or `1h 02m`. */
export function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole}s`;
  if (whole < 3600) return `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
  return `${Math.floor(whole / 3600)}h ${String(Math.floor((whole % 3600) / 60)).padStart(2, "0")}m`;
}

/** `0:12 – 0:44 · 32s` */
export function formatCandidateRange(startSec: number, endSec: number): string {
  return `${formatClock(startSec)} – ${formatClock(endSec)} · ${formatDuration(endSec - startSec)}`;
}
