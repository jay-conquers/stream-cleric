/**
 * The awaiting-agent park for a highlights run (#539).
 *
 * When a judgment step's brain is the user's agent, running that step parks
 * the run instead of calling a model: nothing blocks, the run is visible
 * as waiting, and the agent finds it through the `highlights_pending`
 * resource and submits through the proposal tools.
 *
 * The park is its own small record in the run's folder, `<runDir>/
 * awaiting.json`. It is not a field of `job.json`, `review.json`,
 * `selection.json`, or `proposal.json`, so none of those files gains a key
 * and no state they already record changes meaning for a run written before
 * agent mode: such a run simply has no park file. The runner never writes
 * this file, so its progress heartbeats cannot race a park away.
 *
 * This file is pure: no I/O, no Electron. The persisted shape lives beside
 * its parser so the store (`src/main/highlights/awaiting.ts`) and the tests
 * share one source, the way the selection, review, and proposal files do.
 */

import { HIGHLIGHTS_AGENT_STEPS, type HighlightsAgentStep } from "./highlights";

export const HIGHLIGHTS_AWAITING_FILE = "awaiting.json";
export const HIGHLIGHTS_AWAITING_VERSION = 1;

/**
 * The persisted `<runDir>/awaiting.json`. `steps` names each step that is
 * waiting and holds when the run started waiting for it. A step that is not
 * waiting has no key.
 */
export interface HighlightsAwaitingRecord {
  version: 1;
  steps: Partial<Record<HighlightsAgentStep, number>>;
}

/** One step the run waits on, and when it started waiting (ms since the epoch). */
export interface HighlightsAwaiting {
  step: HighlightsAgentStep;
  since: number;
}

export function emptyAwaiting(): HighlightsAwaitingRecord {
  return { version: HIGHLIGHTS_AWAITING_VERSION, steps: {} };
}

function isStep(value: unknown): value is HighlightsAgentStep {
  return value === "selection" || value === "titling";
}

/**
 * Parse a persisted park. Strict, like the other run files: anything that is
 * not this record reads as "no park", never as a crash and never as a park
 * with a step or a time the file did not hold.
 */
export function parseAwaiting(value: unknown): HighlightsAwaitingRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.version !== HIGHLIGHTS_AWAITING_VERSION) return null;
  if (!row.steps || typeof row.steps !== "object" || Array.isArray(row.steps)) return null;
  const steps: Partial<Record<HighlightsAgentStep, number>> = {};
  for (const step of Object.keys(row.steps)) {
    if (!isStep(step)) return null;
    const since = (row.steps as Record<string, unknown>)[step];
    if (typeof since !== "number" || !Number.isFinite(since) || since < 0) return null;
    steps[step] = Math.round(since);
  }
  return { version: HIGHLIGHTS_AWAITING_VERSION, steps };
}

/** The record's steps in a fixed order (selection, then titling). */
export function awaitingSteps(record: HighlightsAwaitingRecord): HighlightsAwaiting[] {
  const out: HighlightsAwaiting[] = [];
  for (const step of HIGHLIGHTS_AGENT_STEPS) {
    const since = record.steps[step];
    if (typeof since === "number") out.push({ step, since });
  }
  return out;
}
