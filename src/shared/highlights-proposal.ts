/**
 * Model and agent proposals for a highlights run.
 *
 * A proposal is a starting selection and a set of title drafts. It is written
 * to `<runDir>/proposal.json` beside the selection and review files, but it
 * never carries a key or an endpoint: a connection label and a model name are
 * enough to say where a draft came from.
 *
 * Two front doors write one proposal: the model door (a model reply) and the
 * agent door (#539, the user's agent submitting over MCP). Both hand their
 * picks and lines to the same validators in this file — `validateSelectionPicks`
 * and `validateTitlingLines` — and neither door keeps a rule of its own. A door
 * only shapes its own input: the model door reads a reply's JSON into pick
 * rows and line lists, and the agent door resolves candidate ids and reads
 * submitted lists. What lands is what a validator accepted, whoever authored it.
 *
 * The parsing rules are deliberately split: the persisted file is strict (a
 * malformed file reads as absent), while a model reply is parsed tolerantly
 * (code fences are stripped, invalid picks are dropped). Nothing here writes
 * or labels a pick the author did not actually return.
 */

import { MAX_CLIP_SEC, MIN_CLIP_SEC, type ShortlistCandidate, type ShortlistSegment } from "./highlights-shortlist";
import type { HighlightsSelection } from "./highlights-selection";
import { canonicalSourceKey } from "./highlights-source-key";
import type { HighlightsAgentStep } from "./highlights";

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

/**
 * The most picks a selection may land, shared by the proposal doors and the
 * manual save (#753 MS-8, Q9; #807). A compilation with a soft duration target
 * is driven by its whole candidate list; every other run keeps the single-reel
 * cap.
 */
export function proposalPickCap(sourceCount: number, targetMinutes: number, candidateCount: number): number {
  return sourceCount > 1 && targetMinutes > 0 ? candidateCount : MAX_PROPOSED_PICKS;
}
/**
 * The longest title or thumbnail line the artifact keeps. A longer line is cut
 * to this length. 100 is YouTube's real title limit (#829), not 120.
 */
export const TITLE_LINE_MAX = 100;
/** The timeout for one model call. Generous because titles can be long. */
export const HIGHLIGHTS_LLM_TIMEOUT_MS = 180_000;

/**
 * What the `model` field says on a half of the proposal an agent authored.
 * The app cannot honestly name the model behind an agent's token, so it
 * names none; the token's label sits in `connectionLabel`, where a model's
 * connection label sits.
 */
export const HIGHLIGHTS_AGENT_MODEL = "agent";

/**
 * Who authored one step's proposal. A model call names its connection label
 * and model; an agent submission names only the label of the token that
 * submitted, which is the one identity the app can honestly give it.
 */
export type ProposalAuthor =
  | { kind: "model"; connectionLabel: string; model: string }
  | { kind: "agent"; label: string };

/** The author of an agent submission: its token's label, kept to the length a connection label keeps. */
export function agentAuthor(label: string): ProposalAuthor {
  return { kind: "agent", label: label.trim().slice(0, 80) };
}

export interface ProposedPick {
  startSec: number;
  endSec: number;
  reason: string;
  /** The source the pick names. Omitted for the primary source `s1`. */
  sourceKey?: string;
}

export interface SelectionProposal {
  /** The Ask command label the proposal came from. Never an endpoint or key. For an agent, the submitting token's label. */
  connectionLabel: string;
  /** The model that proposed. For an agent, `HIGHLIGHTS_AGENT_MODEL`. */
  model: string;
  createdAt: number;
  picks: ProposedPick[];
  /** Present on exactly the halves an agent submission wrote. */
  agent?: true;
}

export interface TitlingProposal {
  /** The Ask command label the proposal came from. Never an endpoint or key. For an agent, the submitting token's label. */
  connectionLabel: string;
  /** The model that drafted. For an agent, `HIGHLIGHTS_AGENT_MODEL`. */
  model: string;
  createdAt: number;
  titles: string[];
  reelThumbnailLines: string[];
  vodThumbnailLines: string[];
  /** Present on exactly the halves an agent submission wrote. */
  agent?: true;
}

/**
 * True only for a step's half of the proposal that an agent submission wrote.
 * This is the one test of agent authorship. The `model` field's marker alone
 * would not do: a person can name a model "agent", and a proposal that reads
 * as agent-authored when a model wrote it would let the agent revise the
 * model's work.
 */
export function isAgentProposal(half: { agent?: true } | null | undefined): boolean {
  return half?.agent === true;
}

/** The author fields both halves of the proposal record, in the shape the file has always kept. */
export function proposalStamp(author: ProposalAuthor): { connectionLabel: string; model: string; agent?: true } {
  if (author.kind === "agent") return { connectionLabel: author.label, model: HIGHLIGHTS_AGENT_MODEL, agent: true };
  return { connectionLabel: author.connectionLabel, model: author.model };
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

/**
 * A step parked for the user's agent (#539): the step's brain is the agent,
 * so running it landed nothing and the run now waits for the agent's
 * submission. `since` is when the run started waiting.
 */
export interface HighlightsParked {
  parked: { step: HighlightsAgentStep; since: number };
}

/** What running the selection step returns: the model's proposal, or the park when the agent's turn it is. */
export type ProposeSelectionOutcome = ProposeSelectionResult | HighlightsParked;
/** What running the titling step returns: the model's draft, or the park when the agent's turn it is. */
export type DraftTitlesOutcome = HighlightsProposal | HighlightsParked;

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
    ...(row.agent === true ? { agent: true as const } : {}),
  };
}

function parseProposedPick(value: unknown): ProposedPick | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!finite(row.startSec) || !finite(row.endSec) || row.endSec <= row.startSec) return null;
  if (typeof row.reason !== "string") return null;
  const sourceKey = canonicalSourceKey(typeof row.sourceKey === "string" && row.sourceKey ? row.sourceKey : undefined);
  return { startSec: round(row.startSec), endSec: round(row.endSec), reason: row.reason, ...(sourceKey ? { sourceKey } : {}) };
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
  return {
    connectionLabel: row.connectionLabel,
    model: row.model,
    createdAt: row.createdAt,
    titles,
    reelThumbnailLines,
    vodThumbnailLines,
    ...(row.agent === true ? { agent: true as const } : {}),
  };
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
 * One proposed pick as a front door has shaped it, before the shared
 * validator judges it. The door judges nothing: it only fills the four
 * fields, using the sentinels below when its input had none.
 */
export interface SelectionPickInput {
  /** The shortlist candidate the pick names, by its position in the shortlist. -1 when the door found no index. */
  candidateIndex: number;
  /** Seconds from the start of the recording. NaN when the door found no number. */
  startSec: number;
  endSec: number;
  /** One short line in plain language. Empty when the author gave none. */
  reason: string;
}

/** Why the shared validator refused one proposed pick. */
export type SelectionPickFault =
  /** No candidate sits at that position in the shortlist. */
  | "unknown-candidate"
  /** A pick already accepted names that candidate. A candidate is never proposed twice. */
  | "duplicate-candidate"
  /** No usable start or end, an end at or before the start, or a range outside the candidate's window plus the pad. */
  | "range"
  /** Shorter than the minimum or longer than the maximum clip length. */
  | "length"
  /** A valid pick past the pick limit. Only the first `MAX_PROPOSED_PICKS` valid picks are kept. */
  | "too-many-picks";

export interface SelectionPickIssue {
  /** Where the refused pick sat in the submitted order. */
  at: number;
  fault: SelectionPickFault;
}

export interface SelectionValidation {
  /** The picks that passed, in submitted order: at most the limit the door chose. */
  picks: ProposedPick[];
  /** Every pick that did not pass, in submitted order. */
  issues: SelectionPickIssue[];
}

/**
 * The selection validator. One function judges every proposed pick for both
 * front doors, so the same proposal gets the same verdict whoever submits it.
 *
 * A pick passes when it names a shortlist candidate no earlier pick named,
 * has a usable start and end inside the candidate's window plus the pad, and
 * is at least the minimum and at most the maximum clip length. At most
 * `maxPicks` pass, which defaults to `MAX_PROPOSED_PICKS`. A compilation with
 * a soft duration target passes the candidate count instead, so its picks are
 * driven by the target rather than the single-reel cap (#753 MS-8, Q9). Each
 * pick the author gave is either kept or named in `issues`; nothing is dropped
 * silently and nothing is rewritten.
 *
 * What each door does with `issues` is the door's one policy, and it is never
 * a second rule: the model door keeps the picks that passed (a model reply
 * is a one-shot and a bad row in it says nothing about the good ones), and
 * the agent door refuses the whole submission when there is any issue, so an
 * agent's deliberate choices are never quietly cut down. Neither door can
 * land a pick that is not in `picks`.
 */
export function validateSelectionPicks(
  input: readonly SelectionPickInput[],
  candidates: readonly ShortlistCandidate[],
  padSec = SELECTION_PAD_SEC,
  maxPicks = MAX_PROPOSED_PICKS,
): SelectionValidation {
  const picks: ProposedPick[] = [];
  const issues: SelectionPickIssue[] = [];
  const seen = new Set<number>();
  for (let at = 0; at < input.length; at += 1) {
    const proposed = input[at];
    if (!proposed) continue;
    const index = proposed.candidateIndex;
    const candidate = Number.isInteger(index) ? candidates[index] : undefined;
    if (!candidate) {
      issues.push({ at, fault: "unknown-candidate" });
      continue;
    }
    if (seen.has(index)) {
      issues.push({ at, fault: "duplicate-candidate" });
      continue;
    }
    const startSec = proposed.startSec;
    const endSec = proposed.endSec;
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) {
      issues.push({ at, fault: "range" });
      continue;
    }
    if (startSec < candidate.startSec - padSec || endSec > candidate.endSec + padSec) {
      issues.push({ at, fault: "range" });
      continue;
    }
    const length = endSec - startSec;
    if (length < MIN_CLIP_SEC || length > MAX_CLIP_SEC) {
      issues.push({ at, fault: "length" });
      continue;
    }
    if (picks.length >= maxPicks) {
      issues.push({ at, fault: "too-many-picks" });
      continue;
    }
    seen.add(index);
    const sourceKey = canonicalSourceKey(candidate.sourceKey);
    picks.push({ startSec: round(startSec), endSec: round(endSec), reason: cleanReason(proposed.reason), ...(sourceKey ? { sourceKey } : {}) });
  }
  return { picks, issues };
}

/**
 * One source's slice of a compilation prompt (#753 MS-8, Q9): the source's
 * label, its candidates in their own order, and its own transcript. The
 * selection prompt numbers each group from zero and the parser resolves a
 * reply row's `source` label back to that group, so a compilation's picks are
 * source-qualified instead of one flat positional list.
 */
export interface SelectionPromptSource {
  key: string;
  label: string;
  candidates: readonly ShortlistCandidate[];
  transcript: readonly ShortlistSegment[];
}

/** Options a multi-source selection reply needs; absent means the single-source behavior. */
export interface SelectionReplyOptions {
  sources?: readonly SelectionPromptSource[];
  /** The most picks that may land. Defaults to `MAX_PROPOSED_PICKS`. */
  maxPicks?: number;
}

/**
 * Parse the model's selection reply. Tolerant about the envelope and about
 * the reply as a whole, which is the model door's policy: a row the shared
 * validator refuses is dropped and the reply's other picks stand. A reply
 * that is not JSON, or that holds no list, proposes nothing.
 *
 * On a compilation the reply's `candidateIndex` is the position within the
 * row's named source, and the source label (or key) names the group. The
 * group's offset in the flat candidate list turns that into the one index the
 * shared validator checks, so the same validator still stamps each pick with
 * its candidate's own source key.
 */
export function parseSelectionReply(
  text: string,
  candidates: readonly ShortlistCandidate[],
  padSec = SELECTION_PAD_SEC,
  options: SelectionReplyOptions = {},
): ProposedPick[] {
  const rows = selectionReplyRows(text);
  if (!rows) return [];
  return validateSelectionPicks(
    rows.flatMap((item) => selectionPickInput(item, options.sources)),
    candidates,
    padSec,
    options.maxPicks ?? MAX_PROPOSED_PICKS,
  ).picks;
}

/** The pick rows a model reply holds: a bare array, or the `picks` list of one object. null when it holds neither. */
function selectionReplyRows(text: string): unknown[] | null {
  const root = parseJson(text);
  if (Array.isArray(root)) return root;
  if (root && typeof root === "object" && Array.isArray((root as Record<string, unknown>).picks)) {
    return (root as Record<string, unknown>).picks as unknown[];
  }
  return null;
}

/** The model door's whole part in validation: one reply row becomes one pick input, or nothing when the row is not an object. */
function selectionPickInput(item: unknown, sources?: readonly SelectionPromptSource[]): SelectionPickInput[] {
  if (!item || typeof item !== "object" || Array.isArray(item)) return [];
  const row = item as Record<string, unknown>;
  const local = candidateIndex(row);
  const offset = sourceOffset(row, sources);
  return [{
    candidateIndex: local === null || offset === null ? -1 : offset + local,
    startSec: numberField(row, "startSec", "start") ?? NaN,
    endSec: numberField(row, "endSec", "end") ?? NaN,
    reason: typeof row.reason === "string" ? row.reason : "",
  }];
}

/**
 * The flat candidate index a reply row's source starts at, or null when the
 * row names no source a compilation has. A single-source reply has no
 * `source`, and it resolves to offset zero exactly as it always did.
 */
function sourceOffset(row: Record<string, unknown>, sources?: readonly SelectionPromptSource[]): number | null {
  if (!sources || sources.length === 0) return 0;
  const named = typeof row.source === "string" ? foldLine(row.source) : "";
  let offset = 0;
  if (named) {
    for (const source of sources) {
      if (foldLine(source.label) === named || foldLine(source.key) === named) return offset;
      offset += source.candidates.length;
    }
    return null;
  }
  return sources.length === 1 ? 0 : null;
}

/** The three line lists as a front door has shaped them. */
export interface TitlingLinesInput {
  titles: readonly string[];
  reelThumbnailLines: readonly string[];
  vodThumbnailLines: readonly string[];
}

/**
 * The titling validator. One function judges every title and thumbnail line
 * for both front doors, and it caps rather than refuses: each list is
 * trimmed, emptied of repeats, and kept to `MAX_TITLE_OPTIONS` lines, each cut
 * to `TITLE_LINE_MAX`; a thumbnail line that repeats a title is dropped so
 * the no-repeat rule is not left only to the prompt. The one thing it
 * refuses is a submission with no title at all, which is the one reply the
 * artifact has never held. It returns the lines to keep, or null when there
 * is no title.
 */
export function validateTitlingLines(input: TitlingLinesInput): Omit<TitlingProposal, "connectionLabel" | "model" | "createdAt"> | null {
  const titles = cleanList(input.titles);
  if (titles.length === 0) return null;
  const foldedTitles = new Set(titles.map(foldLine));
  return {
    titles,
    reelThumbnailLines: cleanList(input.reelThumbnailLines).filter((line) => !foldedTitles.has(foldLine(line))),
    vodThumbnailLines: cleanList(input.vodThumbnailLines).filter((line) => !foldedTitles.has(foldLine(line))),
  };
}

/** Parse the model's titling reply. The lists default to empty when the reply leaves one out. */
export function parseTitlingReply(text: string): Omit<TitlingProposal, "connectionLabel" | "model" | "createdAt"> | null {
  const root = parseJson(text);
  if (!root || typeof root !== "object" || Array.isArray(root)) return null;
  const row = root as Record<string, unknown>;
  return validateTitlingLines({
    titles: stringItems(row.titles),
    reelThumbnailLines: stringItems(row.reelThumbnailLines ?? row.reelThumbnailLine),
    vodThumbnailLines: stringItems(row.vodThumbnailLines ?? row.vodThumbnailLine),
  });
}

/** The strings in a reply's list. Anything else in it is left out. */
function stringItems(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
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
  /** The channel's own style conventions (#633). Absent, empty, or whitespace-only adds nothing. */
  aiPreferences?: string;
  /**
   * A compilation's per-source slices (#753 MS-8, Q9). When two or more
   * sources are present the prompt names each source, numbers candidates
   * within it, and reads that source's own transcript. Absent leaves the
   * single-source prompt byte-for-byte as it was.
   */
  sources?: readonly SelectionPromptSource[];
  /** The run's soft duration target in minutes, for a compilation prompt. Zero or absent = none. */
  targetMinutes?: number;
}): SelectionPrompt {
  const preferences = (input.aiPreferences ?? "").trim();
  const compilation = (input.sources ?? []).filter((source) => source.candidates.length > 0);
  if (compilation.length > 1) {
    return buildCompilationSelectionPrompt(input, compilation, preferences);
  }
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
    ...(preferences ? ["", "The channel's own conventions — follow these as well:", preferences] : []),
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

/**
 * The compilation selection prompt (#753 MS-8, Q9). It differs from the
 * single-source prompt only where a compilation must: sources are named,
 * candidates are numbered within their own source, the excerpt comes from
 * that source's transcript, and the pick count follows the soft duration
 * target rather than the one-reel cap. With no target the old cap rule is
 * kept, so the behavior stays defined.
 */
function buildCompilationSelectionPrompt(
  input: Parameters<typeof buildSelectionPrompt>[0],
  sources: readonly SelectionPromptSource[],
  preferences: string,
): SelectionPrompt {
  const target = input.targetMinutes !== undefined && input.targetMinutes > 0 ? input.targetMinutes : 0;
  const count = sources.length;
  const lines = [
    `Choose the moments worth cutting for a compilation from ${count} streams.`,
    "Every moment below is a candidate the app already found, grouped by the stream it came from. Pick only from these candidates.",
    target > 0
      ? `The compilation's soft length target is about ${target} minute${target === 1 ? "" : "s"}. Choose and order enough moments, across the streams, to approach that length; length alone never forces a weak moment in.`
      : "",
    "",
    "Rules:",
    "- Prefer meaning over loudness. A joke, a story beat, a reaction, or a payoff beats a loud noise.",
    "- Build a story order across the streams: the hook first, the payoff last.",
    target > 0
      ? "- Choose as many moments as the target calls for. A compilation may hold more than a single reel's handful."
      : "- Keep the set modest: a reel is a handful of clips. Usually 3 to 7, never more than 10.",
    "- Name the stream and the candidate's number exactly as shown: the number restarts at zero for each stream.",
    "- Start and end on a sentence boundary when one is close, so the clip opens and closes cleanly.",
    "- Start and end may move by at most 5 seconds inside or outside the candidate's own window.",
    "- A clip must be at least 10 seconds and at most 90 seconds long.",
    "- The reason is one short line, in plain language, without quotes.",
    ...(preferences ? ["", "The channel's own conventions — follow these as well:", preferences] : []),
    "",
    "Reply with one JSON object and nothing else:",
    '{"picks":[{"source":"the stream label as shown","candidateIndex":0,"startSec":12,"endSec":45,"reason":"the payoff of the story"}]}',
    "",
    "Streams and candidates:",
  ].filter(Boolean);
  for (const source of sources) {
    lines.push("", `Source: ${source.label}`);
    for (let index = 0; index < source.candidates.length; index += 1) {
      const candidate = source.candidates[index];
      if (!candidate) continue;
      const reasonText = signalText(candidate);
      const excerpt = excerptFor(source.transcript, candidate.startSec, candidate.endSec, SELECTION_EXCERPT_MAX);
      lines.push(
        `Candidate ${index}: ${clock(candidate.startSec)}–${clock(candidate.endSec)} (${Math.round(candidate.endSec - candidate.startSec)}s), score ${candidate.score.toFixed(2)}${reasonText ? `, signals: ${reasonText}` : ""}`,
        excerpt ? `Transcript: ${excerpt}` : "Transcript: (no speech detected here)",
      );
    }
  }
  return {
    system: "You choose highlight moments for a streamer's compilation. Reply with one JSON object and nothing else. You have no tools.",
    user: lines.join("\n").trim(),
  };
}

/** The titling prompt. Pure, so its rules are testable without a provider. */
export function buildTitlingPrompt(input: {
  sourceName: string;
  picks: readonly { startSec: number; endSec: number }[];
  transcript: readonly ShortlistSegment[];
  /** The channel's own style conventions (#633). Absent, empty, or whitespace-only adds nothing. */
  aiPreferences?: string;
}): SelectionPrompt {
  const preferences = (input.aiPreferences ?? "").trim();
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
    ...(preferences ? ["", "The channel's own conventions — follow these as well:", preferences] : []),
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

/** One line list after the shared rules: each line trimmed, repeats dropped, at most `MAX_TITLE_OPTIONS`, each cut to `TITLE_LINE_MAX`. */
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
    out.push(text.slice(0, TITLE_LINE_MAX));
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
