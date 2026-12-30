/**
 * Which picker a run uses (#938).
 *
 * The heuristic script picker (scan → shortlist → candidates) runs only when no
 * model is connected. When the selection brain is a model — in-app or an
 * external agent over MCP — the model pulls spans straight from the transcript
 * and the script picker stands down. The user may deliberately choose the
 * script picker after a model failure; that choice is recorded on the run and
 * overrides the brain until the run is replaced.
 *
 * This module is the one place that decision is made. The runner calls it to
 * decide which prep steps run, and the renderer calls it to decide which pick
 * surface to show, so the two can never disagree.
 */

import type { HighlightsBrain } from "./highlights";

export type HighlightsPickingMode = "llm" | "script";

/**
 * Why the run uses the picker it does. The three ruled reasons are
 * `model-connected`, `no-model-connected`, and `user-chose-script-after-failure`.
 * A compilation (more than one stream) keeps the script picker in this arm:
 * grouped transcript-direct picking is not built, and the grouped candidate
 * door is the compilation's own behavior. That case names itself rather than
 * pretending no model is connected.
 */
export type HighlightsPickingReason =
  | "model-connected"
  | "no-model-connected"
  | "user-chose-script-after-failure"
  | "compilation-keeps-script-picker";

export interface HighlightsPickingDecision {
  mode: HighlightsPickingMode;
  reason: HighlightsPickingReason;
}

export interface HighlightsPickingInput {
  /** The selection step's brain, resolved against the live connections. */
  selectionBrain: HighlightsBrain;
  /** How many streams the run analyzes. A compilation keeps the script picker. */
  sourceCount: number;
  /** The user deliberately chose the script picker after a model failure. */
  scriptFallback?: boolean;
}

/** Decide the picker for one run. Pure, so the runner and the renderer share it. */
export function decideHighlightsPicking(input: HighlightsPickingInput): HighlightsPickingDecision {
  if (input.scriptFallback === true) return { mode: "script", reason: "user-chose-script-after-failure" };
  if (input.sourceCount > 1) return { mode: "script", reason: "compilation-keeps-script-picker" };
  if (input.selectionBrain === "model" || input.selectionBrain === "agent") {
    return { mode: "llm", reason: "model-connected" };
  }
  return { mode: "script", reason: "no-model-connected" };
}

/** The one-line diagnostic the runner logs, and the page may show, for a decision. */
export function pickingDecisionLine(decision: HighlightsPickingDecision): string {
  return `highlights picking mode: ${decision.mode} (${decision.reason})`;
}
