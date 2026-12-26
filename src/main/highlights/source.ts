/**
 * The derived views of a run's `JobSource` (#443 CP-3). One place computes the
 * three things the pipeline reads from a source — its display name, the media
 * path, and the recording-relative zero — so the many consumers of the
 * manifest never hand-derive them from a `sourcePath` field again.
 *
 * For a file source these are exactly the values the pre-v2 manifest stored
 * directly: the recording's file name, its path, and its start time. A
 * twitch-vod source (arriving in CP-5) has no local media path, so its path
 * is empty and its name is the VOD id until clip runs define their own label.
 */

import path from "node:path";
import type { JobSource } from "../../shared/highlights";

/** The source's display name: the recording's file name, or the VOD id for a clip run. */
export function sourceNameOf(source: JobSource): string {
  return source.kind === "file" ? path.basename(source.path) : source.vodId;
}

/** The human title for a clip run's source: the VOD's title, falling back to its id. */
export function sourceTitleOf(source: JobSource): string {
  return source.kind === "file" ? path.basename(source.path) : source.title ?? source.vodId;
}

/** The path a job reads its media from: the file's path, empty for a clip run. */
export function sourcePathOf(source: JobSource): string {
  return source.kind === "file" ? source.path : "";
}

/** The recording-relative zero for signals: the file's start, else the session start. */
export function sourceStartMsOf(source: JobSource): number {
  return source.kind === "file" ? source.startMs : source.sessionStartedAtMs;
}
