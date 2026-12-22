/**
 * Model proposals for a highlights run.
 *
 * A proposal is a starting selection and a set of title drafts. It is written
 * to `<runDir>/proposal.json` beside the selection and review files, but it
 * never carries a key or an endpoint: a connection label and a model name are
 * enough to say where a draft came from.
 *
 * The parsing rules are deliberately split: the persisted file is strict (a
 * malformed file reads as absent), while a model reply is parsed tolerantly
 * (code fences are stripped, invalid picks are dropped). Nothing here writes
 * or labels a pick the model did not actually return.
 */

import { MAX_CLIP_SEC, MIN_CLIP_SEC, type ShortlistCandidate, type ShortlistSegment } from "./highlights-shortlist";
import type { HighlightsSelection } from "./highlights-selection";

export const HIGHLIGHTS_PROPOSAL_VERSION = 1;
export const HIGHLIGHTS_PROPOSAL_FILE = "proposal.json";

/** How far a model may move a candidate's in/out points, in seconds. */
export const SELECTION_PAD_SEC = 5;
/** The most transcript text sent for one candidate. */
export const SELECTION_EXCERPT_MAX = 900;
/** The most transcript text sent for one picked range. */
export const TITLING_EXCERPT_MAX = 900;
/** The most title or thumbnail options kept from one reply. */
export const MAX_TITLE_OPTIONS = 3;
/** The most picks kept from one selection reply. A reel is a handful. */
export const MAX_PROPOSED_PICKS = 10;
/** The timeout for one model call. Generous because titles can be long. */
export const HIGHLIGHTS_LLM_TIMEOUT_MS = 180_000;

export interface ProposedPick {
  startSec: number;
  endSec: number;
  reason: string;
}

export interface SelectionProposal {
  /** The Ask command label the proposal came from. Never an endpoint or key. */
  connectionLabel: string;
  model: string;
  createdAt: number;
  picks: ProposedPick[];
}

export interface TitlingProposal {
  connectionLabel: string;
  model: string;
  createdAt: number;
  titles: string[];
  reelThumbnailLines: string[];
  vodThumbnailLines: string[];
}

/** The persisted `<runDir>/proposal.json`. */
export interface HighlightsProposal {
  version: 1;
  selection?: SelectionProposal;
  titling?: TitlingProposal;
}

export function emptyProposal(): HighlightsProposal {
  return { version: HIGHLIGHTS_PROPOSAL_VERSION };
}

/** What a successful selection call returns: the saved selection and the proposal that produced it. */
export interface ProposeSelectionResult {
  selection: HighlightsSelection;
  proposal: HighlightsProposal;
}

/** Parse a persisted proposal. A malformed file reads as absent, never as a crash. */
export function parseProposal(value: unknown): HighlightsProposal | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.version !== HIGHLIGHTS_PROPOSAL_VERSION) return null;
  const proposal: HighlightsProposal = { version: 1 };
  const selection = parseSelectionProposal(row.selection);
  if (selection) proposal.selection = selection;
  const titling = parseTitlingProposal(row.titling);
  if (titling) proposal.titling = titling;
  return proposal;
}

function parseSelectionProposal(value: unknown): SelectionProposal | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.connectionLabel !== "string" || typeof row.model !== "string") return null;
  if (!finite(row.createdAt)) return null;
  if (!Array.isArray(row.picks)) return null;
  const picks: ProposedPick[] = [];
  for (const item of row.picks) {
    const pick = parseProposedPick(item);
    if (!pick) return null;
    picks.push(pick);
  }
  return {
    connectionLabel: row.connectionLabel,
    model: row.model,
    createdAt: row.createdAt,
    picks,
  };
}

function parseProposedPick(value: unknown): ProposedPick | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!finite(row.startSec) || !finite(row.endSec) || row.endSec <= row.startSec) return null;
  if (typeof row.reason !== "string") return null;
  return { startSec: round(row.startSec), endSec: round(row.endSec), reason: row.reason };
}

function parseTitlingProposal(value: unknown): TitlingProposal | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.connectionLabel !== "string" || typeof row.model !== "string") return null;
  if (!finite(row.createdAt)) return null;
  const titles = stringList(row.titles);
  const reelThumbnailLines = stringList(row.reelThumbnailLines);
  const vodThumbnailLines = stringList(row.vodThumbnailLines);
  if (!titles || !reelThumbnailLines || !vodThumbnailLines) return null;
  return { connectionLabel: row.connectionLabel, model: row.model, createdAt: row.createdAt, titles, reelThumbnailLines, vodThumbnailLines };
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.some((item) => typeof item !== "string")) return null;
  return value as string[];
}

/** A model reply's assistant text. `choices[0].message.content`, or a plain array of parts. */
export function completionText(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const row = value as Record<string, unknown>;
  const choices = Array.isArray(row.choices) ? row.choices : [];
  const choice = choices[0] && typeof choices[0] === "object" && !Array.isArray(choices[0])
    ? (choices[0] as Record<string, unknown>)
    : null;
  const message = choice?.message && typeof choice.message === "object" && !Array.isArray(choice.message)
    ? (choice.message as Record<string, unknown>)
    : null;
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (!part || typeof part !== "object" || Array.isArray(part)) return "";
        const text = (part as Record<string, unknown>).text;
        return typeof text === "string" ? text : "";
      })
      .join("");
  }
  if (typeof row.output_text === "string") return row.output_text;
  return "";
}

/**
 * Parse the model's selection reply. Tolerant about the envelope, strict about
 * the picks: an unknown index, a non-finite time, an end at or before the
 * start, a clip outside the shortlist's 10–90 s bounds, or a range outside the
 * candidate's window plus the pad is dropped. A candidate is never proposed
 * twice.
 */
export function parseSelectionReply(text: string, candidates: readonly ShortlistCandidate[], padSec = SELECTION_PAD_SEC): ProposedPick[] {
  const root = parseJson(text);
  const rows = Array.isArray(root)
    ? root
    : root && typeof root === "object" && Array.isArray((root as Record<string, unknown>).picks)
      ? ((root as Record<string, unknown>).picks as unknown[])
      : null;
  if (!rows) return [];
  const seen = new Set<number>();
  const picks: ProposedPick[] = [];
  for (const item of rows) {
    if (picks.length >= MAX_PROPOSED_PICKS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const index = candidateIndex(row);
    if (index === null || !Number.isInteger(index) || index < 0 || index >= candidates.length || seen.has(index)) continue;
    const candidate = candidates[index];
    if (!candidate) continue;
    const startSec = numberField(row, "startSec", "start");
    const endSec = numberField(row, "endSec", "end");
    if (startSec === null || endSec === null) continue;
    if (endSec <= startSec) continue;
    const length = endSec - startSec;
    if (length < MIN_CLIP_SEC || length > MAX_CLIP_SEC) continue;
    if (startSec < candidate.startSec - padSec || endSec > candidate.endSec + padSec) continue;
    seen.add(index);
    picks.push({ startSec: round(startSec), endSec: round(endSec), reason: cleanReason(row.reason) });
  }
  return picks;
}

/**
 * Parse the model's titling reply. The three lists are trimmed, de-duplicated,
 * and capped at three each; a thumbnail line that repeats a title verbatim is
 * dropped so the no-repeat rule is not left only to the prompt. A reply with
 * no title at all is unusable.
 */
export function parseTitlingReply(text: string): Omit<TitlingProposal, "connectionLabel" | "model" | "createdAt"> | null {
  const root = parseJson(text);
  if (!root || typeof root !== "object" || Array.isArray(root)) return null;
  const row = root as Record<string, unknown>;
  const titles = cleanList(row.titles);
  if (titles.length === 0) return null;
  const foldedTitles = new Set(titles.map(foldLine));
  const reelThumbnailLines = cleanList(row.reelThumbnailLines ?? row.reelThumbnailLine).filter((line) => !foldedTitles.has(foldLine(line)));
  const vodThumbnailLines = cleanList(row.vodThumbnailLines ?? row.vodThumbnailLine).filter((line) => !foldedTitles.has(foldLine(line)));
  return { titles, reelThumbnailLines, vodThumbnailLines };
}

export interface SelectionPrompt {
  system: string;
  user: string;
}

/** The selection prompt. Pure, so its rules are testable without a provider. */
export function buildSelectionPrompt(input: {
  candidates: readonly ShortlistCandidate[];
  transcript: readonly ShortlistSegment[];
  sourceName?: string;
}): SelectionPrompt {
  const lines = [
    "Choose the moments worth cutting from a stream recording.",
    input.sourceName ? `The recording is ${input.sourceName}.` : "",
    "Every moment below is a candidate the app already found. Pick only from these candidates.",
    "",
    "Rules:",
    "- Prefer meaning over loudness. A joke, a story beat, a reaction, or a payoff beats a loud noise.",
    "- Build a story order: the hook first, the payoff last.",
    "- Keep the set modest: a reel is a handful of clips. Usually 3 to 7, never more than 10.",
    "- For each pick, use the candidate's number exactly as shown.",
    "- Start and end on a sentence boundary when one is close, so the clip opens and closes cleanly.",
    "- Start and end may move by at most 5 seconds inside or outside the candidate's own window.",
    "- A clip must be at least 10 seconds and at most 90 seconds long.",
    "- The reason is one short line, in plain language, without quotes.",
    "",
    "Reply with one JSON object and nothing else:",
    '{"picks":[{"candidateIndex":0,"startSec":12,"endSec":45,"reason":"the payoff of the story"}]}',
    "",
    "Candidates:",
  ].filter(Boolean);
  for (let index = 0; index < input.candidates.length; index += 1) {
    const candidate = input.candidates[index];
    if (!candidate) continue;
    const reasonText = signalText(candidate);
    const excerpt = excerptFor(input.transcript, candidate.startSec, candidate.endSec, SELECTION_EXCERPT_MAX);
    lines.push(
      `Candidate ${index}: ${clock(candidate.startSec)}–${clock(candidate.endSec)} (${Math.round(candidate.endSec - candidate.startSec)}s), score ${candidate.score.toFixed(2)}${reasonText ? `, signals: ${reasonText}` : ""}`,
      excerpt ? `Transcript: ${excerpt}` : "Transcript: (no speech detected here)",
      "",
    );
  }
  return {
    system: "You choose highlight moments for a streamer. Reply with one JSON object and nothing else. You have no tools.",
    user: lines.join("\n").trim(),
  };
}

/** The titling prompt. Pure, so its rules are testable without a provider. */
export function buildTitlingPrompt(input: {
  sourceName: string;
  picks: readonly { startSec: number; endSec: number }[];
  transcript: readonly ShortlistSegment[];
}): SelectionPrompt {
  const lines = [
    `Draft titles for the highlight reel cut from ${input.sourceName}.`,
    "The picks, in the order they will play:",
  ];
  for (let index = 0; index < input.picks.length; index += 1) {
    const pick = input.picks[index];
    if (!pick) continue;
    const excerpt = excerptFor(input.transcript, pick.startSec, pick.endSec, TITLING_EXCERPT_MAX);
    lines.push(`${index + 1}. ${clock(pick.startSec)}–${clock(pick.endSec)}: ${excerpt || "(no speech detected here)"}`);
  }
  lines.push(
    "",
    "Rules:",
    "- Give 2 or 3 title options. A series-style title is welcome; do not number episodes.",
    "- Give 2 or 3 lines for the reel thumbnail and 2 or 3 lines for the VOD thumbnail.",
    "- A thumbnail line must not repeat a title verbatim.",
    "- Keep thumbnail lines short enough to fit a thumbnail. The review screen folds long lines.",
    "- Do not invent events that the transcript does not support.",
    "",
    "Reply with one JSON object and nothing else:",
    '{"titles":["..."],"reelThumbnailLines":["..."],"vodThumbnailLines":["..."]}',
  );
  return {
    system: "You write titles and short thumbnail lines for a stream highlight reel. Reply with one JSON object and nothing else. You have no tools.",
    user: lines.join("\n").trim(),
  };
}

function parseJson(text: string): unknown {
  const cleaned = stripFences(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    // A reply may wrap the object in a sentence. Take the outermost braces.
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function stripFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```[A-Za-z0-9_-]*\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

function candidateIndex(row: Record<string, unknown>): number | null {
  for (const key of ["candidateIndex", "candidate", "index"]) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

function numberField(row: Record<string, unknown>, primary: string, fallback: string): number | null {
  for (const key of [primary, fallback]) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

function cleanReason(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 200);
}

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const key = foldLine(text);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text.slice(0, 120));
    if (out.length >= MAX_TITLE_OPTIONS) break;
  }
  return out;
}

function foldLine(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function excerptFor(segments: readonly ShortlistSegment[], startSec: number, endSec: number, maxChars: number): string {
  let text = "";
  for (const segment of segments) {
    if (segment.end < startSec || segment.start > endSec) continue;
    const clean = segment.text.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    text = text ? `${text} ${clean}` : clean;
    if (text.length >= maxChars) break;
  }
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars).trim()}…`;
}

function signalText(candidate: ShortlistCandidate): string {
  const parts: string[] = [];
  if (candidate.reasons.loudness > 0) parts.push("loud peak");
  if (candidate.reasons.chat > 0) parts.push("chat spike");
  if (candidate.reasons.events > 0) parts.push("event");
  if (candidate.reasons.keywords > 0) parts.push("keyword");
  return parts.join(", ");
}

function clock(seconds: number): string {
  return `${Math.max(0, Math.round(seconds))}s`;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
