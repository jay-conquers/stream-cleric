/**
 * `<runDir>/awaiting.json` storage: the awaiting-agent park (#539).
 *
 * The park is one small file in the run's own folder and nothing else, so
 * `job.json` and `review.json` keep the shapes they had and the runner, which
 * rewrites the manifest on its heartbeats, never touches the park. Every
 * change to the file goes through the durable-write lane, which writes one
 * file at a time, so a park and an un-park cannot interleave.
 *
 * A park is written in exactly three situations: running a step whose brain
 * is the agent parks that step; an agent's submission for a step clears that
 * step; and a step whose brain leaves the agent loses its parks. A discarded
 * run takes its folder, and its park, away. The file is never deleted, only
 * emptied of steps, so "no park" is one shape whether or not the file exists.
 */

import fs from "node:fs";
import path from "node:path";
import { enqueueDurableWrite } from "../../shared/durable-write";
import {
  awaitingSteps,
  emptyAwaiting,
  HIGHLIGHTS_AWAITING_FILE,
  HIGHLIGHTS_AWAITING_VERSION,
  parseAwaiting,
  type HighlightsAwaiting,
  type HighlightsAwaitingRecord,
} from "../../shared/highlights-awaiting";
import type { HighlightsAgentStep } from "../../shared/highlights";

export function awaitingPath(runDir: string): string {
  return path.join(runDir, HIGHLIGHTS_AWAITING_FILE);
}

/** The run's park. A missing or unreadable file is no park, never an error. */
export function readAwaiting(runDir: string): HighlightsAwaitingRecord {
  try {
    return parseAwaiting(JSON.parse(fs.readFileSync(awaitingPath(runDir), "utf8"))) ?? emptyAwaiting();
  } catch {
    return emptyAwaiting();
  }
}

export async function writeAwaiting(runDir: string, record: HighlightsAwaitingRecord): Promise<HighlightsAwaitingRecord> {
  const next: HighlightsAwaitingRecord = { version: HIGHLIGHTS_AWAITING_VERSION, steps: { ...record.steps } };
  await enqueueDurableWrite(awaitingPath(runDir), Buffer.from(JSON.stringify(next)));
  return next;
}

/**
 * Park one step of one run. A step that is already waiting keeps the time it
 * started waiting, so re-running the step does not make an old wait look new.
 */
export async function parkStep(runDir: string, step: HighlightsAgentStep, since: number): Promise<HighlightsAwaiting> {
  const current = readAwaiting(runDir);
  const kept = current.steps[step];
  const record = await writeAwaiting(runDir, { ...current, steps: { ...current.steps, [step]: kept ?? since } });
  return { step, since: record.steps[step] ?? since };
}

/**
 * Clear one step of one run. The run's other step, if it is waiting, keeps
 * waiting. A run that was not waiting for this step is left untouched: no
 * file is written and nothing is created.
 */
export async function unparkStep(runDir: string, step: HighlightsAgentStep): Promise<HighlightsAwaiting[]> {
  const current = readAwaiting(runDir);
  if (current.steps[step] === undefined) return awaitingSteps(current);
  const steps = { ...current.steps };
  delete steps[step];
  const record = await writeAwaiting(runDir, { ...current, steps });
  return awaitingSteps(record);
}

/** Clear every step of one run. Answers whether the run was waiting on anything. */
export async function unparkRun(runDir: string): Promise<boolean> {
  const current = readAwaiting(runDir);
  if (awaitingSteps(current).length === 0) return false;
  await writeAwaiting(runDir, { ...current, steps: {} });
  return true;
}

/** Clear one step of every run under the runs folder. Answers how many parks it cleared. */
export async function unparkStepEverywhere(runsRoot: string, step: HighlightsAgentStep): Promise<number> {
  let names: fs.Dirent[] = [];
  try {
    names = fs.readdirSync(runsRoot, { withFileTypes: true });
  } catch {
    return 0;
  }
  let cleared = 0;
  for (const name of names) {
    if (!name.isDirectory()) continue;
    const runDir = path.join(runsRoot, name.name);
    if (readAwaiting(runDir).steps[step] === undefined) continue;
    await unparkStep(runDir, step);
    cleared += 1;
  }
  return cleared;
}
