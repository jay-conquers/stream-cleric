/**
 * Ask history: the questions offered to Ask and how each ended, kept after
 * the dashboard feed (AskService's ten in-memory rows) has let them go.
 *
 * One private file beside ask.json: at most ASK_HISTORY_CAP entries, oldest
 * first. When the ring is over the cap, a skipped question goes before any
 * other entry does, since a skip never reached a provider. Only when no skip
 * is left does the oldest entry go.
 *
 * An entry is redacted and clipped before it is stored, and a save never
 * reaches the ask that caused it. The list takes the entry at once; the file
 * is written on this store's own queue, after the caller's path has moved
 * on. A failed save stays here: the list is whole in memory, and the next
 * entry tries the file again.
 */

import fs from "node:fs";
import path from "node:path";
import {
  ASK_HISTORY_CAP,
  ASK_HISTORY_TEXT_MAX,
  askPersona,
  askProviderLabel,
  resolveAskPersona,
  type AskHistoryEntry,
  type AskHistoryOutcome,
  type AskProfile,
} from "../shared/ask-ai";
import { readJson, tightenFile, writePrivateJson } from "../shared/private-file";
import { redactDeep } from "../shared/redact";
import { jsonObject } from "../shared/record";

export const ASK_HISTORY_FILE = "ask-history.json";

const OUTCOMES: readonly AskHistoryOutcome[] = ["answered", "agent", "error", "timeout", "skipped"];
/** The same bound the Ask log keeps a name to. */
const NAME_MAX = 40;

/** Who asked what, as the gate already names it: an AskPending once a question is accepted, or the same fields for one the gate skipped. */
export interface AskHistoryAsk {
  question: string;
  displayName: string;
  platform: string;
  personaName: string;
  personaId?: string;
}

/**
 * The history entry for one question and the profile it was offered to. The
 * asker, the platform, and the persona are the gate's own record of the
 * question. `connectionLabel` and `model` are what a call from this profile
 * uses: the provider or host, and the persona's model or else the profile's.
 * The MCP and webhook answerers call no provider, so theirs is the answerer's
 * name and an empty model. `answer` is set only when one was delivered.
 * The text is not scrubbed here.
 */
export function askHistoryRecord(input: {
  profile: AskProfile;
  ask: AskHistoryAsk;
  outcome: AskHistoryOutcome;
  answer?: string;
  /** When the question ended. */
  at: number;
  /** When it was accepted. A skip is accepted and ended in the same breath. */
  started: number;
}): AskHistoryEntry {
  const provider = input.profile.answerer === "builtin";
  const entry: AskHistoryEntry = {
    at: input.at,
    question: input.ask.question,
    displayName: input.ask.displayName,
    platform: input.ask.platform,
    persona: input.ask.personaName,
    connectionLabel: provider
      ? askProviderLabel(input.profile) || input.profile.command || input.profile.id
      : input.profile.answerer,
    model: provider ? resolveAskPersona(input.profile, askPersona(input.profile, input.ask.personaId)).model : "",
    outcome: input.outcome,
    durationMs: Math.max(0, input.at - input.started),
  };
  if (input.answer !== undefined) entry.answer = input.answer;
  return entry;
}

export class AskHistory {
  readonly file: string;
  private readonly dir: string;
  private entries: AskHistoryEntry[] = [];
  /** A save under way. Null once it has written everything it was given. */
  private flushing: Promise<void> | null = null;
  /** True while an entry is in the list and not yet in the file. */
  private unsaved = false;

  constructor(dir: string) {
    this.dir = dir;
    this.file = path.join(dir, ASK_HISTORY_FILE);
    this.entries = readEntries(readJson(this.file));
    tightenFile(this.file);
  }

  /** Newest first, at most `limit` entries, or every entry when no limit is given. Each one is a copy. */
  recent(limit?: number): AskHistoryEntry[] {
    const count = limit === undefined ? this.entries.length : Math.max(0, Math.min(this.entries.length, Math.floor(limit)));
    const out: AskHistoryEntry[] = [];
    for (let index = this.entries.length - 1; index >= 0 && out.length < count; index -= 1) {
      const entry = this.entries[index];
      if (entry) out.push({ ...entry });
    }
    return out;
  }

  /**
   * Add one entry. The list takes it at once. The file is written off this
   * call's stack, and while a save is under way every entry that arrives
   * rides on it. The promise settles when the entry is in the file, or when
   * a save failed. It never rejects, and nothing here throws: the ask that
   * caused the entry is never held up, and never told.
   */
  record(entry: AskHistoryEntry): Promise<void> {
    try {
      const next = storedEntry(entry);
      if (next) {
        this.entries = trimRing([...this.entries, next]);
        this.unsaved = true;
        // The first save of a burst waits a tick, so a large ring is not stringified on the caller's stack.
        this.flushing ??= Promise.resolve().then(() => this.flush());
      }
    } catch {
      // Nothing that records may throw into the path it records.
    }
    return this.flushing ?? Promise.resolve();
  }

  /** Resolves once every entry recorded so far is in the file, or its save has failed. Never rejects. */
  saved(): Promise<void> {
    return this.flushing ?? Promise.resolve();
  }

  /**
   * Writes until nothing newer has arrived. The pass ends when a write fails
   * or the folder is gone. The list stays whole in memory either way, and the
   * next entry starts another pass.
   */
  private async flush(): Promise<void> {
    try {
      while (this.unsaved) {
        // An entry recorded from here on is newer than this save, and asks for one more.
        this.unsaved = false;
        // One turn of the event loop goes by before the write, so the ask that
        // caused the entry finishes its own work first. The wait is disk work,
        // not a timer, so it is a real turn however the clock is set.
        await fs.promises.access(this.dir).catch(() => undefined);
        // The folder is looked for again, and this look is the one that
        // counts: it is synchronous and the write is queued on the next line,
        // so nothing can run between them. An asynchronous look is not enough
        // on its own, since its answer can arrive after the folder was removed.
        // A folder that is gone is not recreated; the list waits in memory.
        if (!fs.existsSync(this.dir)) break;
        await writePrivateJson(this.file, { version: 1, entries: this.entries });
      }
    } catch {
      // The list in memory is whole. The next entry tries the file again.
    } finally {
      this.flushing = null;
    }
  }
}

function readEntries(input: unknown): AskHistoryEntry[] {
  const row = jsonObject(input);
  if (!row || row.version !== 1 || !Array.isArray(row.entries)) return [];
  return trimRing(row.entries.flatMap((item) => {
    const entry = storedEntry(item);
    return entry ? [entry] : [];
  }));
}

/**
 * The ring's trim rule, on entries oldest first: at most ASK_HISTORY_CAP stay.
 * A skipped question goes first, the oldest of them, and only as many as it
 * takes. If the ring is still over the cap, every skip has gone, so the oldest
 * entries go now, and those are all questions a provider was asked. A new
 * entry and a stored file go through this one rule.
 */
function trimRing(entries: AskHistoryEntry[]): AskHistoryEntry[] {
  const over = entries.length - ASK_HISTORY_CAP;
  if (over <= 0) return entries;
  const skips = entries.filter((entry) => entry.outcome === "skipped");
  const skipsOut = Math.min(over, skips.length);
  const skipsKept = new Set(skips.slice(skipsOut));
  const kept = entries.filter((entry) => entry.outcome !== "skipped" || skipsKept.has(entry));
  return kept.slice(over - skipsOut);
}

/**
 * The entry as the file keeps it: a redacted copy with every field in shape,
 * question and answer clipped to ASK_HISTORY_TEXT_MAX. The whole entry goes
 * through redactDeep before anything is clipped, because a clip could cut a
 * secret in two and leave the front of it behind. A value with no outcome
 * this file knows is null, and is not stored.
 */
function storedEntry(input: unknown): AskHistoryEntry | null {
  const row = jsonObject(redactDeep(input));
  const outcome = row?.outcome;
  if (!row || typeof outcome !== "string" || !OUTCOMES.includes(outcome as AskHistoryOutcome)) return null;
  const text = (value: unknown, max: number): string => (typeof value === "string" ? value.slice(0, max) : "");
  const time = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);
  const entry: AskHistoryEntry = {
    at: time(row.at),
    question: text(row.question, ASK_HISTORY_TEXT_MAX),
    displayName: text(row.displayName, NAME_MAX),
    platform: text(row.platform, NAME_MAX),
    persona: text(row.persona, 80),
    connectionLabel: text(row.connectionLabel, 80),
    model: text(row.model, 120),
    outcome: outcome as AskHistoryOutcome,
    durationMs: time(row.durationMs),
  };
  // `answer` is present only when one was given. The redacted copy cannot
  // tell an answer that was never set from any other value it cannot keep
  // (both come back a marker), so this is read from what was handed in. A
  // descriptor is used for it, as redactDeep does, so a getter is never run.
  const given = jsonObject(input);
  const answer = given ? Object.getOwnPropertyDescriptor(given, "answer") : undefined;
  if (answer && "value" in answer && typeof answer.value === "string") entry.answer = text(row.answer, ASK_HISTORY_TEXT_MAX);
  return entry;
}
