/**
 * `proposal.json` storage. The file holds drafts only: a starting selection
 * and a set of title/thumbnail options, each with who authored it (a model
 * call, or the user's agent, #539). It is written with the durable-write
 * pattern and a bad file reads as "no proposal" rather than breaking the run
 * page.
 *
 * A half records what its author proposed, never what the run holds now. When
 * the picks are changed by hand, the selection half is withdrawn
 * (`clearSelectionProposal`) instead of being left to stamp a model or the
 * agent as the author of picks they did not choose.
 */

import fs from "node:fs";
import path from "node:path";
import { enqueueDurableWrite } from "../../shared/durable-write";
import {
  emptyProposal,
  HIGHLIGHTS_PROPOSAL_FILE,
  HIGHLIGHTS_PROPOSAL_VERSION,
  parseProposal,
  type HighlightsProposal,
  type ProposedPick,
  type SelectionProposal,
  type TitlingProposal,
} from "../../shared/highlights-proposal";

export function proposalPath(runDir: string): string {
  return path.join(runDir, HIGHLIGHTS_PROPOSAL_FILE);
}

export function readProposal(runDir: string): HighlightsProposal {
  try {
    const parsed = parseProposal(JSON.parse(fs.readFileSync(proposalPath(runDir), "utf8")));
    return parsed ?? emptyProposal();
  } catch {
    return emptyProposal();
  }
}

/** Replace the selection half. The other half, when there is one, is kept as it was. */
export async function writeSelectionProposal(
  runDir: string,
  input: Omit<SelectionProposal, "createdAt">,
  now = Date.now(),
): Promise<HighlightsProposal> {
  return writeProposal(runDir, { ...readProposal(runDir), selection: { ...input, createdAt: now } });
}

/** Replace the titling half. The other half, when there is one, is kept as it was. */
export async function writeTitlingProposal(
  runDir: string,
  input: Omit<TitlingProposal, "createdAt">,
  now = Date.now(),
): Promise<HighlightsProposal> {
  return writeProposal(runDir, { ...readProposal(runDir), titling: { ...input, createdAt: now } });
}

/**
 * Withdraw the selection half, leaving the run with no selection proposal —
 * the shape a run has whose picks were only ever chosen by hand. The titling
 * half, when there is one, is kept as it was. A run with no selection half is
 * left alone: nothing is written.
 */
export async function clearSelectionProposal(runDir: string): Promise<HighlightsProposal> {
  const current = readProposal(runDir);
  if (!current.selection) return current;
  return writeProposal(runDir, current.titling ? { ...emptyProposal(), titling: current.titling } : emptyProposal());
}

/** Kept for a future caller that has a whole proposal ready. */
export async function writeProposal(runDir: string, proposal: HighlightsProposal): Promise<HighlightsProposal> {
  const next: HighlightsProposal = {
    version: HIGHLIGHTS_PROPOSAL_VERSION,
    ...(proposal.selection ? { selection: cleanSelection(proposal.selection) } : {}),
    ...(proposal.titling ? { titling: cleanTitling(proposal.titling) } : {}),
  };
  await enqueueDurableWrite(proposalPath(runDir), Buffer.from(JSON.stringify(next)));
  return next;
}

function cleanSelection(selection: SelectionProposal): SelectionProposal {
  return {
    connectionLabel: selection.connectionLabel,
    model: selection.model,
    createdAt: selection.createdAt,
    picks: selection.picks.map((pick): ProposedPick => ({
      startSec: pick.startSec,
      endSec: pick.endSec,
      reason: pick.reason,
    })),
    ...(selection.agent === true ? { agent: true as const } : {}),
  };
}

function cleanTitling(titling: TitlingProposal): TitlingProposal {
  return {
    connectionLabel: titling.connectionLabel,
    model: titling.model,
    createdAt: titling.createdAt,
    titles: [...titling.titles],
    reelThumbnailLines: [...titling.reelThumbnailLines],
    vodThumbnailLines: [...titling.vodThumbnailLines],
    ...(titling.agent === true ? { agent: true as const } : {}),
  };
}
