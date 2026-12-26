/**
 * `selection.json` storage. The file is the handoff between the desk and the
 * render wave (#431), so it is written with the durable-write pattern and a
 * bad file is read as "no picks" rather than breaking the run page.
 */

import fs from "node:fs";
import path from "node:path";
import { enqueueDurableWrite } from "../../shared/durable-write";
import {
  emptySelection,
  HIGHLIGHTS_SELECTION_FILE,
  HIGHLIGHTS_SELECTION_VERSION,
  parseSelection,
  type HighlightPick,
  type HighlightsSelection,
} from "../../shared/highlights-selection";

export function selectionPath(runDir: string): string {
  return path.join(runDir, HIGHLIGHTS_SELECTION_FILE);
}

export function readSelection(runDir: string): HighlightsSelection {
  try {
    const parsed = parseSelection(JSON.parse(fs.readFileSync(selectionPath(runDir), "utf8")));
    return parsed ?? emptySelection();
  } catch {
    return emptySelection();
  }
}

export async function writeSelection(runDir: string, picks: readonly HighlightPick[], now = Date.now()): Promise<HighlightsSelection> {
  const selection: HighlightsSelection = {
    version: HIGHLIGHTS_SELECTION_VERSION,
    picks: picks.map((pick) => ({ startSec: pick.startSec, endSec: pick.endSec, ...(pick.sourceKey ? { sourceKey: pick.sourceKey } : {}) })),
    updatedAt: now,
  };
  await enqueueDurableWrite(selectionPath(runDir), Buffer.from(JSON.stringify(selection)));
  return selection;
}
