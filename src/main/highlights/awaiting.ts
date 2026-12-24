/**
 * `<runDir>/awaiting.json` storage: the awaiting-agent park (#539).
 *
 * The park is one small file in the run's own folder and nothing else, so
 * `job.json` and `review.json` keep the shapes they had and the runner, which
 * rewrites the manifest on its heartbeats, never touches the park.
 *
 * Every change to one run's park is one serialized read-modify-write. The
 * durable-write lane orders the writes to a file, but not the read that
 * decides what to write: two changes that both read the file before either
 * write lands would each write a whole record worked out from the same
 * stale file, and the later write would silently undo the earlier one (a
 * park lost, or a cleared step written back). So each run has its own lane
 * here. A change reads the file, works out the next record, and lands it
 * before the next change to that run reads the file. Changes to different
 * runs do not wait on each other. `readAwaiting` takes no lane: it answers
 * the file as it is right now.
 *
 * A park is written in exactly three situations: running a step whose brain
 * is the agent parks that step; an agent's submission or revision for a step
 * clears that step; and a step whose saved brain changes loses its parks. A
 * cancelled run's park is cleared, and a discarded run takes its folder, and
 * its park, away. The file is never deleted, only emptied of steps, so "no
 * park" is one shape whether or not the file exists.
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

/** One lane per park file: the last change queued for it, settled whether it succeeded or failed. */
const lanes = new Map<string, Promise<undefined>>();

/**
 * Run one change to a run's park to completion before the next change to the
 * same run reads the file. A change that fails rejects for its caller and
 * still lets the change behind it run. The lane is dropped once it is empty.
 */
function inParkLane<T>(runDir: string, change: () => Promise<T>): Promise<T> {
  const key = path.resolve(awaitingPath(runDir));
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

/**
 * Park one step of one run. A step that is already waiting keeps the time it
 * started waiting, so re-running the step does not make an old wait look new.
 */
export function parkStep(runDir: string, step: HighlightsAgentStep, since: number): Promise<HighlightsAwaiting> {
  return inParkLane(runDir, async () => {
    const current = readAwaiting(runDir);
    const kept = current.steps[step];
    const record = await writeAwaiting(runDir, { ...current, steps: { ...current.steps, [step]: kept ?? since } });
    return { step, since: record.steps[step] ?? since };
  });
}

/**
 * Clear one step of one run. The run's other step, if it is waiting, keeps
 * waiting. A run that was not waiting for this step is left untouched: no
 * file is written and nothing is created.
 */
export function unparkStep(runDir: string, step: HighlightsAgentStep): Promise<HighlightsAwaiting[]> {
  return inParkLane(runDir, async () => {
    const current = readAwaiting(runDir);
    if (current.steps[step] === undefined) return awaitingSteps(current);
    const steps = { ...current.steps };
    delete steps[step];
    const record = await writeAwaiting(runDir, { ...current, steps });
    return awaitingSteps(record);
  });
}

/** Clear every step of one run. Answers whether the run was waiting on anything. */
export function unparkRun(runDir: string): Promise<boolean> {
  return inParkLane(runDir, async () => {
    const current = readAwaiting(runDir);
    if (awaitingSteps(current).length === 0) return false;
    await writeAwaiting(runDir, { ...current, steps: {} });
    return true;
  });
}

/**
 * Clear one step of every run under the runs folder. Answers how many parks it
 * cleared.
 *
 * One run's failed clear stops nothing: the caller is a settings save that has
 * already succeeded and is told nothing, so this loop is the only place the
 * other runs' clears happen. A park a failed write leaves behind stays in its
 * file; it is not listed and cannot be submitted to while the step's brain is
 * not the agent, and the next save that changes the step's brain clears it.
 */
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
    try {
      await unparkStep(runDir, step);
      cleared += 1;
    } catch {
      // That run keeps its park file; the runs after it still get their clear.
    }
  }
  return cleared;
}
