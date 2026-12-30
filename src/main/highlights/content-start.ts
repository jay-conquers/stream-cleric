/**
 * The main-process side of the #934 content-start boundary: reads the session
 * signals beside a recording (or the session start carried by a clip source)
 * and resolves the boundary against the configured lead-in.
 */

import fs from "node:fs";
import type { JobSource } from "../../shared/highlights";
import { parseHighlightSignals } from "../../shared/highlights-signals";
import {
  NO_CONTENT_START,
  observedContentStart,
  resolveContentStart,
  type ContentStartRecord,
} from "../../shared/highlights-content-start";

/** The signals file beside a recording, matching `signalsPathFor` in the runner. */
function sidecarSignalsPath(sourcePath: string): string {
  return `${sourcePath}.signals.json`;
}

/**
 * The session start the app recorded for this source, if any. A file source
 * carries it in `<recording>.signals.json`; a clip source carries it on the
 * manifest. When the recorder saw OBS's stream-live edge, that is the real
 * content start and wins over the session's own opening time. A missing or
 * unreadable file is the normal case, never an error.
 */
export function observedSessionStartMs(source: JobSource): number | null {
  if (source.kind === "twitch-vod") {
    return Number.isFinite(source.sessionStartedAtMs) ? source.sessionStartedAtMs : null;
  }
  try {
    const signals = parseHighlightSignals(fs.readFileSync(sidecarSignalsPath(source.path), "utf8"));
    if (!signals) return null;
    return signals.streamStartedAtMs ?? signals.startedAtMs;
  } catch {
    return null;
  }
}

/** The boundary a source resolves to when no run record exists yet. */
export function contentStartForSource(source: JobSource, durationSec: number, configuredSec: number): ContentStartRecord {
  const recordingStartMs = source.kind === "file" ? source.startMs : source.vodCreatedAtMs;
  const observed = observedContentStart(observedSessionStartMs(source), recordingStartMs, durationSec);
  const record = resolveContentStart(observed, configuredSec, durationSec);
  return record.source === "none" ? NO_CONTENT_START : record;
}
