/**
 * Chat polls. Viewers vote with !a, !b, and so on.
 * Twitch, YouTube, and Kick share one tally. One person, one vote, and a
 * later option replaces the earlier one. The overlay and the desk both read
 * the same result. Voter ids stay in memory and are not written down.
 *
 * Show real-time graph and the graph style are saved with the announce
 * switch. A file from before those fields still loads: the graph stays on
 * and the style stays horizontal bars, which is how the overlay already drew.
 */

import { parsePollGraphStyle, type PollGraphStyle } from "./poll-graph";

export type { PollGraphStyle };

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 8;
export const POLL_QUESTION_LIMIT = 140;
export const POLL_OPTION_LIMIT = 80;
export const POLL_DURATION_MIN_SEC = 5;
export const POLL_DURATION_MAX_SEC = 60 * 60;
export const POLL_RESULT_HOLD_MS = 12_000;
export const POLL_HISTORY_LIMIT = 20;
/** YouTube chat rejects anything longer. Twitch and Kick allow more. */
export const POLL_ANNOUNCE_LIMIT = 200;
export const POLL_PRESETS = [30, 60, 120, 300] as const;

const LETTERS = "ABCDEFGH";

export interface PollDraft {
  question: string;
  options: string[];
  durationSec: number;
}

export interface PollOptionView {
  letter: string;
  text: string;
  votes: number;
  percent: number;
  leading: boolean;
}

export interface PollView {
  id: string;
  question: string;
  status: "running" | "ended" | "cancelled";
  startedAt: number;
  endsAt: number;
  endedAt: number | null;
  options: PollOptionView[];
  total: number;
  winnerLetters: string[];
  tie: boolean;
}

export interface PollHistoryEntry {
  id: string;
  question: string;
  options: string[];
  durationSec: number;
  startedAt: number;
  endedAt: number;
  status: "ended" | "cancelled";
  counts: number[];
  total: number;
  winnerLetters: string[];
}

export interface PollScreen {
  announce: boolean;
  announceNote: string;
  /** When false, /overlay draws nothing for this poll. Starts on. */
  showGraph: boolean;
  graphStyle: PollGraphStyle;
  active: PollView | null;
  history: PollHistoryEntry[];
}

/** What /overlay draws. No voter ids. */
export interface PollCard {
  question: string;
  status: "running" | "ended";
  endsAt: number;
  holdUntil: number;
  options: PollOptionView[];
  headline: string;
  total: number;
  /** Missing means horizontal bars, so an older payload still draws. */
  style?: PollGraphStyle;
}

interface ActivePoll {
  id: string;
  question: string;
  options: string[];
  durationSec: number;
  startedAt: number;
  endsAt: number;
  endedAt: number | null;
  holdUntil: number;
  status: "running" | "ended" | "cancelled";
  votes: Record<string, number>;
}

export type VoteOutcome = "counted" | "changed" | "same" | "ignored";

export function letterOf(index: number): string {
  return LETTERS[index] ?? "";
}

export function durationLabel(seconds: number): string {
  const sec = Math.round(seconds);
  if (sec > 0 && sec % 60 === 0) {
    const minutes = sec / 60;
    return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  }
  return sec === 1 ? "1 second" : `${sec} seconds`;
}

export function countdownLabel(endsAt: number, now: number): string {
  const sec = Math.max(0, Math.ceil((endsAt - now) / 1000));
  const minutes = Math.floor(sec / 60);
  const seconds = sec % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function votePercent(votes: number, total: number): number {
  if (total <= 0 || votes <= 0) return 0;
  return Math.round((votes / total) * 100);
}

/**
 * The whole message must be the command. `!a` and `!A` count.
 * `!apple` and `!c` when there is no C do not.
 * `missing` means the letter is real but this poll has no such option.
 */
export function parseVoteIndex(text: string, optionCount: number): number | "none" | "missing" {
  const match = /^!([a-h])$/i.exec(text.trim());
  const letter = match?.[1];
  if (!letter) return "none";
  const index = letter.toLowerCase().charCodeAt(0) - 97;
  if (index < 0 || index >= optionCount) return "missing";
  return index;
}

export function readDraft(value: unknown): { ok: true; draft: PollDraft } | { ok: false; error: string } {
  const row = objectOf(value);
  if (!row) return { ok: false, error: "Enter a question and at least two options." };
  const question = cleanText(row.question, POLL_QUESTION_LIMIT);
  if (!question) return { ok: false, error: "Enter a question." };
  if (!Array.isArray(row.options)) return { ok: false, error: "Add at least two options." };
  if (row.options.length > POLL_MAX_OPTIONS) return { ok: false, error: "A poll can have up to 8 options." };
  if (row.options.length < POLL_MIN_OPTIONS) return { ok: false, error: "Add at least two options." };
  const options = row.options.map((item) => cleanText(item, POLL_OPTION_LIMIT));
  if (options.some((text) => !text)) return { ok: false, error: "Fill in every option." };
  const duration = finite(row.durationSec);
  if (duration === null || duration < POLL_DURATION_MIN_SEC || duration > POLL_DURATION_MAX_SEC) {
    return { ok: false, error: "Choose a time from 5 seconds to 60 minutes." };
  }
  return { ok: true, draft: { question, options, durationSec: Math.round(duration) } };
}

export function startAnnouncement(draft: PollDraft): string {
  const letters = draft.options.map((_, index) => letterOf(index));
  const votes = draft.options.map((text, index) => `!${letters[index]!.toLowerCase()} ${text}`).join(", ");
  const shortVotes = letters.map((letter) => `!${letter.toLowerCase()}`).join(", ");
  const prefix = `Poll for ${durationLabel(draft.durationSec)}. `;
  const full = `${prefix}${draft.question} Vote ${votes}.`;
  if (fits(full)) return full;
  const clipped = clip(draft.question, 60);
  const mid = `${prefix}${clipped} Vote ${votes}.`;
  if (fits(mid)) return mid;
  const shorter = `${prefix}${clipped} Vote ${shortVotes}.`;
  if (fits(shorter)) return shorter;
  const brief = `Poll for ${durationLabel(draft.durationSec)}. Vote ${shortVotes}.`;
  return fits(brief) ? brief : brief.slice(0, POLL_ANNOUNCE_LIMIT);
}

export function endAnnouncement(view: Pick<PollView, "options" | "winnerLetters" | "total">): string {
  if (view.winnerLetters.length === 0 || view.total === 0) return "Poll closed. No votes.";
  if (view.winnerLetters.length === 1) {
    const option = view.options.find((item) => item.letter === view.winnerLetters[0]);
    if (!option) return "Poll closed. No votes.";
    const full = `Poll closed. ${option.letter} ${option.text} wins with ${option.votes} of ${view.total} (${option.percent}%).`;
    if (fits(full)) return full;
    const short = `Poll closed. ${option.letter} wins with ${option.votes} of ${view.total}.`;
    return fits(short) ? short : "Poll closed.";
  }
  const names = view.winnerLetters.map((letter) => {
    const option = view.options.find((item) => item.letter === letter);
    return option?.text ? `${letter} ${option.text}` : letter;
  });
  const votes = view.options.find((item) => item.letter === view.winnerLetters[0])?.votes ?? 0;
  const full = `Poll closed. Tie between ${joinAnd(names)}, ${votes} each.`;
  if (fits(full)) return full;
  const short = `Poll closed. Tie between ${joinAnd([...view.winnerLetters])}, ${votes} each.`;
  return fits(short) ? short : "Poll closed. Tie.";
}

export function resultSentence(view: Pick<PollView, "status" | "options" | "winnerLetters" | "total">): string {
  if (view.status === "cancelled") return "Cancelled.";
  if (view.winnerLetters.length === 0 || view.total === 0) return "No votes.";
  if (view.winnerLetters.length === 1) {
    const option = view.options.find((item) => item.letter === view.winnerLetters[0]);
    if (!option) return "No votes.";
    return `${option.letter} ${option.text} wins with ${option.votes} of ${view.total} (${option.percent}%).`;
  }
  const names = view.winnerLetters.map((letter) => {
    const option = view.options.find((item) => item.letter === letter);
    return option ? `${option.letter} ${option.text}` : letter;
  });
  const votes = view.options.find((item) => item.letter === view.winnerLetters[0])?.votes ?? 0;
  return `Tie between ${joinAnd(names)}, ${votes} each.`;
}

export class PollSession {
  announce = true;
  announceNote = "";
  showGraph = true;
  graphStyle: PollGraphStyle = "horizontal";
  history: PollHistoryEntry[] = [];
  active: ActivePoll | null = null;
  lastEndText = "";
  private overlayOpen = false;

  start(draft: PollDraft, now: number, id: string): { ok: true; text: string } | { ok: false; error: string } {
    if (this.active?.status === "running") return { ok: false, error: "A poll is already running." };
    if (!id || id.length > 80) return { ok: false, error: "Could not start the poll." };
    this.active = {
      id,
      question: draft.question,
      options: [...draft.options],
      durationSec: draft.durationSec,
      startedAt: now,
      endsAt: now + draft.durationSec * 1000,
      endedAt: null,
      holdUntil: 0,
      status: "running",
      votes: {},
    };
    this.overlayOpen = true;
    this.announceNote = "";
    this.lastEndText = "";
    return { ok: true, text: startAnnouncement(draft) };
  }

  /**
   * Close a running poll because time ran out.
   * A vote that arrives at the same moment does not count.
   */
  tick(now: number): "ended" | "hidden" | "none" {
    if (this.active?.status === "running" && now >= this.active.endsAt) {
      this.lastEndText = this.finish(now, "ended");
      return "ended";
    }
    if (this.overlayOpen && this.active && this.active.status !== "running" && now >= this.active.holdUntil) {
      this.overlayOpen = false;
      return "hidden";
    }
    return "none";
  }

  cast(input: { platform: string; userId: string; text: string }): VoteOutcome {
    if (!this.active || this.active.status !== "running") return "ignored";
    if (input.platform !== "twitch" && input.platform !== "youtube" && input.platform !== "kick") return "ignored";
    const userId = input.userId.trim();
    if (!userId || userId.length > 80) return "ignored";
    const parsed = parseVoteIndex(input.text, this.active.options.length);
    if (parsed === "none" || parsed === "missing") return "ignored";
    const key = `${input.platform}:${userId}`;
    const previous = this.active.votes[key];
    if (previous === parsed) return "same";
    this.active.votes[key] = parsed;
    return previous === undefined ? "counted" : "changed";
  }

  end(now: number): { ok: true; text: string } | { ok: false; error: string } {
    if (!this.active || this.active.status !== "running") return { ok: false, error: "No poll is running." };
    const text = this.finish(now, "ended");
    this.lastEndText = text;
    return { ok: true, text };
  }

  cancel(now: number): { ok: true } | { ok: false; error: string } {
    if (!this.active || this.active.status !== "running") return { ok: false, error: "No poll is running." };
    this.finish(now, "cancelled");
    this.overlayOpen = false;
    this.lastEndText = "";
    return { ok: true };
  }

  rerun(id: string, now: number, newId: string): { ok: true; text: string } | { ok: false; error: string } {
    const found = this.history.find((item) => item.id === id);
    if (!found) return { ok: false, error: "That poll is not in the recent list." };
    return this.start({ question: found.question, options: [...found.options], durationSec: found.durationSec }, now, newId);
  }

  setAnnounce(on: boolean): void {
    this.announce = on;
  }

  setShowGraph(on: boolean): void {
    this.showGraph = on;
  }

  setGraphStyle(value: unknown): void {
    this.graphStyle = parsePollGraphStyle(value);
  }

  screen(): PollScreen {
    return {
      announce: this.announce,
      announceNote: this.announceNote,
      showGraph: this.showGraph,
      graphStyle: this.graphStyle,
      active: this.active ? this.viewOf(this.active) : null,
      history: this.history.map((item) => ({
        ...item,
        options: [...item.options],
        counts: [...item.counts],
        winnerLetters: [...item.winnerLetters],
      })),
    };
  }

  overlay(now: number): PollCard | null {
    if (!this.showGraph) return null;
    if (!this.overlayOpen || !this.active || this.active.status === "cancelled") return null;
    if (this.active.status === "ended" && now >= this.active.holdUntil) return null;
    const view = this.viewOf(this.active);
    return {
      question: view.question,
      status: this.active.status === "ended" ? "ended" : "running",
      endsAt: this.active.endsAt,
      holdUntil: this.active.status === "ended" ? this.active.holdUntil : 0,
      options: view.options.map((option) => ({ ...option })),
      headline: this.active.status === "ended" ? resultSentence(view) : "",
      total: view.total,
      style: this.graphStyle,
    };
  }

  load(value: unknown): void {
    const row = objectOf(value);
    if (!row) return;
    if (typeof row.announce === "boolean") this.announce = row.announce;
    if (typeof row.showGraph === "boolean") this.showGraph = row.showGraph;
    if ("graphStyle" in row) this.graphStyle = parsePollGraphStyle(row.graphStyle);
    this.history = readHistory(row.history);
  }

  file(): { version: 1; announce: boolean; showGraph: boolean; graphStyle: PollGraphStyle; history: PollHistoryEntry[] } {
    return {
      version: 1,
      announce: this.announce,
      showGraph: this.showGraph,
      graphStyle: this.graphStyle,
      history: this.history.slice(0, POLL_HISTORY_LIMIT),
    };
  }

  private finish(now: number, status: "ended" | "cancelled"): string {
    const active = this.active;
    if (!active) return "";
    active.status = status;
    active.endedAt = now;
    active.holdUntil = status === "ended" ? now + POLL_RESULT_HOLD_MS : now;
    this.overlayOpen = status === "ended";
    const view = this.viewOf(active);
    const text = status === "ended" ? endAnnouncement(view) : "";
    const entry = toHistory(active, view);
    this.history = [entry, ...this.history.filter((item) => item.id !== active.id)].slice(0, POLL_HISTORY_LIMIT);
    return text;
  }

  private viewOf(active: ActivePoll): PollView {
    const counts = active.options.map(() => 0);
    for (const index of Object.values(active.votes)) {
      if (index >= 0 && index < counts.length) counts[index] = (counts[index] ?? 0) + 1;
    }
    const total = counts.reduce((sum, count) => sum + count, 0);
    const max = counts.reduce((best, count) => Math.max(best, count), 0);
    const options = active.options.map((text, index) => {
      const votes = counts[index] ?? 0;
      return {
        letter: letterOf(index),
        text,
        votes,
        percent: votePercent(votes, total),
        leading: max > 0 && votes === max,
      };
    });
    const winnerLetters = active.status === "cancelled" ? [] : options.filter((option) => option.leading).map((option) => option.letter);
    return {
      id: active.id,
      question: active.question,
      status: active.status,
      startedAt: active.startedAt,
      endsAt: active.endsAt,
      endedAt: active.endedAt,
      options,
      total,
      winnerLetters,
      tie: winnerLetters.length > 1,
    };
  }
}

function toHistory(active: ActivePoll, view: PollView): PollHistoryEntry {
  return {
    id: active.id,
    question: active.question,
    options: [...active.options],
    durationSec: active.durationSec,
    startedAt: active.startedAt,
    endedAt: active.endedAt ?? active.startedAt,
    status: active.status === "cancelled" ? "cancelled" : "ended",
    counts: view.options.map((option) => option.votes),
    total: view.total,
    winnerLetters: [...view.winnerLetters],
  };
}

function readHistory(value: unknown): PollHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  const history: PollHistoryEntry[] = [];
  for (const item of value) {
    const entry = readHistoryEntry(item);
    if (!entry || history.some((saved) => saved.id === entry.id)) continue;
    history.push(entry);
    if (history.length >= POLL_HISTORY_LIMIT) break;
  }
  return history;
}

function readHistoryEntry(value: unknown): PollHistoryEntry | null {
  const row = objectOf(value);
  if (!row) return null;
  const id = cleanText(row.id, 80);
  const question = cleanText(row.question, POLL_QUESTION_LIMIT);
  if (!id || !question || !Array.isArray(row.options)) return null;
  const options = row.options.map((item) => cleanText(item, POLL_OPTION_LIMIT)).filter(Boolean);
  if (options.length < POLL_MIN_OPTIONS || options.length > POLL_MAX_OPTIONS) return null;
  const durationSec = finite(row.durationSec);
  const startedAt = finite(row.startedAt);
  const endedAt = finite(row.endedAt);
  if (durationSec === null || startedAt === null || endedAt === null) return null;
  if (durationSec < POLL_DURATION_MIN_SEC || durationSec > POLL_DURATION_MAX_SEC) return null;
  const counts = Array.isArray(row.counts) ? row.counts.map((item) => finite(item) ?? -1) : [];
  if (counts.length !== options.length || counts.some((count) => count < 0 || count > 1_000_000)) return null;
  const total = counts.reduce((sum, count) => sum + count, 0);
  const status = row.status === "cancelled" ? "cancelled" : row.status === "ended" ? "ended" : "";
  if (!status) return null;
  const winnerLetters = status === "cancelled" || !Array.isArray(row.winnerLetters)
    ? []
    : row.winnerLetters.filter((item): item is string => typeof item === "string" && /^[A-H]$/.test(item));
  return {
    id,
    question,
    options,
    durationSec: Math.round(durationSec),
    startedAt,
    endedAt,
    status,
    counts,
    total,
    winnerLetters,
  };
}

function fits(line: string): boolean {
  const first = line.trim()[0];
  return line.length > 0 && line.length <= POLL_ANNOUNCE_LIMIT && first !== "!" && first !== "/" && first !== ".";
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  let text = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) continue;
    text += char;
  }
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}

function finite(value: unknown): number | null {
  const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(numeric) ? numeric : null;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
