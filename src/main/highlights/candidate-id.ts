/**
 * The one derivation of a candidate's id.
 *
 * An agent, a tool call, and the audit all name a shortlist candidate by this
 * id and never by a range of their own. The id is the first 16 hex characters
 * of the SHA-256 of the run id and the candidate's start and end, so it is
 * stable for one run and one range, reveals nothing about the recording, and
 * changes if the shortlist changes. The same derivation resolves an id back to
 * its candidate (the service does that for an agent's submission, the server
 * for every tool that takes ids), so an id can never name one candidate on the
 * way in and another on the way out.
 */

import { createHash } from "node:crypto";
import type { ShortlistCandidate } from "../../shared/highlights-shortlist";
import { normalizeSourceKey } from "../../shared/highlights-source-key";

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/** A candidate's id: derived in the main process from the run id, the source, and the candidate's range. */
export function candidateIdFor(runId: string, candidate: Pick<ShortlistCandidate, "startSec" | "endSec" | "sourceKey">): string {
  return shortHash(`${runId}\n${normalizeSourceKey(candidate.sourceKey)}\n${candidate.startSec}\n${candidate.endSec}`);
}
