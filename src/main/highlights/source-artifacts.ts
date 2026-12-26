/**
 * The one place that resolves where a source's artifacts live (#753 MS-2,
 * design §4.1).
 *
 * A single-source run keeps today's flat layout: every per-source artifact
 * (`probe.json`, `transcript.json`, `scan.json`, `candidates.json`,
 * `audio.wav`, chunk files) sits directly in the run directory. A multi-source
 * run namespaces each source's artifacts under `<runDir>/sources/<key>/`.
 *
 * Every read or write of a per-source artifact goes through `sourceArtifactDir`
 * — no other code reconstructs the `sources/<key>/` path shape.
 */

import path from "node:path";
import type { RunSource } from "../../shared/highlights";

/** The directory a source's own artifacts live in, resolved from the source count. */
export function sourceArtifactDir(runDir: string, sources: readonly RunSource[], key: string): string {
  if (sources.length <= 1) return runDir;
  return path.join(runDir, "sources", key);
}

/** The `RunSource` with the given key, or undefined when no source has it. */
export function sourceForKey(sources: readonly RunSource[], key: string): RunSource | undefined {
  return sources.find((runSource) => runSource.key === key);
}
