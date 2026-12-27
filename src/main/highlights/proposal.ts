/**
 * `proposal.json` storage. The file holds drafts only: a starting selection
 * and a set of title/thumbnail options, each with who authored it (a model
 * call, or the user's agent, #539). It is written with the durable-write
 * pattern and a bad file reads as "no proposal" rather than breaking the run
 * page.
 *
 * Every change to one run's proposal is one serialized read-modify-write. The
 * durable-write lane orders the writes to a file, but not the read that
 * decides what to write: two changes that both read the file before either
 * write lands would each write a whole record worked out from the same stale
 * file, and the later write would silently drop the earlier half (#583). So
 * each run has its own lane here, the same discipline the awaiting-agent park
 * uses. A change reads the file, works out the next record, and lands it
 * before the next change to that run reads the file. Changes to different runs
 * do not wait on each other. `readProposal` takes no lane: it answers the file
 * as it is right now.
 *
 * A half records what its author proposed, never what the run holds now. When
 * the picks are changed by hand, the selection half is withdrawn
 * (`clearSelectionProposal`) instead of being left to stamp a model or the
 * agent as the author of picks they did not choose.
 */

import fs from "node:fs";
import path from "node:path";
import { enqueueDurableWrite } from "../../shared/durable-write";
import type { HighlightPick } from "../../shared/highlights-selection";
import { canonicalSourceKey, normalizeSourceKey } from "../../shared/highlights-source-key";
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

/** One lane per proposal file: the last change queued for it, settled whether it succeeded or failed. */
const lanes = new Map<string, Promise<undefined>>();

/**
 * Run one change to a run's proposal to completion before the next change to
 * the same run reads the file. A change that fails rejects for its caller and
 * still lets the change behind it run. The lane is dropped once it is empty.
 */
function inProposalLane<T>(runDir: string, change: () => Promise<T>): Promise<T> {
  const key = path.resolve(proposalPath(runDir));
  const turn = (lanes.get(key) ?? Promise.resolve(undefined)).then(change);
  const settled = turn.then(
    () => undefined,
    () => undefined,
  );
  lanes.set(key, settled);
  void settled.then(() => {
    if (lanes.get(key) === settled) lanes.delete(key);
  });
  return turn;
}

/** Replace the selection half. The other half, when there is one, is kept as it was. */
export function writeSelectionProposal(
  runDir: string,
  input: Omit<SelectionProposal, "createdAt">,
  now = Date.now(),
): Promise<HighlightsProposal> {
  return inProposalLane(runDir, () => {
    const current = readProposal(runDir);
    return writeProposalNow(runDir, { ...current, selection: { ...input, createdAt: now } });
  });
}

/** Replace the titling half. The other half, when there is one, is kept as it was. */
export function writeTitlingProposal(
  runDir: string,
  input: Omit<TitlingProposal, "createdAt">,
  now = Date.now(),
): Promise<HighlightsProposal> {
  return inProposalLane(runDir, () => {
    const current = readProposal(runDir);
    return writeProposalNow(runDir, { ...current, titling: { ...input, createdAt: now } });
  });
}

/**
 * Withdraw the selection half, leaving the run with no selection proposal —
 * the shape a run has whose picks were only ever chosen by hand. The titling
 * half, when there is one, is kept as it was. A run with no selection half is
 * left alone: nothing is written.
 */
export function clearSelectionProposal(runDir: string): Promise<HighlightsProposal> {
  return inProposalLane(runDir, () => clearSelectionProposalNow(runDir));
}

/**
 * The manual door's save: withdraw the selection half when the landed picks
 * are not the picks being saved, then run `save` (which writes selection.json).
 * The read, the decision, and the withdrawal are one turn in the proposal's
 * lane, so a proposal that lands after the read is not cleared by this save.
 * A save that keeps the proposal's picks writes no proposal.
 */
export function savePicksWithProposalWithdrawal<T>(
  runDir: string,
  picks: readonly HighlightPick[],
  save: () => Promise<T>,
): Promise<T> {
  return inProposalLane(runDir, async () => {
    const landed = readProposal(runDir).selection;
    if (landed && !samePicks(landed.picks, picks)) await clearSelectionProposalNow(runDir);
    return save();
  });
}

/** Kept for a future caller that has a whole proposal ready. */
export function writeProposal(runDir: string, proposal: HighlightsProposal): Promise<HighlightsProposal> {
  return inProposalLane(runDir, () => writeProposalNow(runDir, proposal));
}

async function clearSelectionProposalNow(runDir: string): Promise<HighlightsProposal> {
  const current = readProposal(runDir);
  if (!current.selection) return current;
  return writeProposalNow(runDir, current.titling ? { ...emptyProposal(), titling: current.titling } : emptyProposal());
}

async function writeProposalNow(runDir: string, proposal: HighlightsProposal): Promise<HighlightsProposal> {
  const next: HighlightsProposal = {
    version: HIGHLIGHTS_PROPOSAL_VERSION,
    ...(proposal.selection ? { selection: cleanSelection(proposal.selection) } : {}),
    ...(proposal.titling ? { titling: cleanTitling(proposal.titling) } : {}),
  };
  await enqueueDurableWrite(proposalPath(runDir), Buffer.from(JSON.stringify(next)));
  return next;
}

/** Whether the picks are exactly the picks a selection proposal proposed, in the same order. Compared by (sourceKey, range); the proposal's reasons play no part. */
function samePicks(proposed: readonly ProposedPick[], picks: readonly HighlightPick[]): boolean {
  return proposed.length === picks.length && proposed.every((pick, at) => {
    const other = picks[at];
    return other !== undefined
      && normalizeSourceKey(pick.sourceKey) === normalizeSourceKey(other.sourceKey)
      && pick.startSec === other.startSec
      && pick.endSec === other.endSec;
  });
}

function cleanSelection(selection: SelectionProposal): SelectionProposal {
  return {
    connectionLabel: selection.connectionLabel,
    model: selection.model,
    createdAt: selection.createdAt,
    picks: selection.picks.map((pick): ProposedPick => {
      const sourceKey = canonicalSourceKey(pick.sourceKey);
      return {
        startSec: pick.startSec,
        endSec: pick.endSec,
        reason: pick.reason,
        ...(sourceKey ? { sourceKey } : {}),
      };
    }),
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
