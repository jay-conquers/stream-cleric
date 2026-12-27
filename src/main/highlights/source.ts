/**
 * The derived views of a run's `JobSource` (#443 CP-3), and the plural seam
 * over a manifest's `sources[]` (issue #753 Batch MS-1). One place computes
 * the things the pipeline reads from a source — its display name, the media
 * path, and the recording-relative zero — so the many consumers of the
 * manifest never hand-derive them from a `sourcePath` field again.
 *
 * For a file source these are exactly the values the pre-v2 manifest stored
 * directly: the recording's file name, its path, and its start time. A
 * twitch-vod source (arriving in CP-5) has no local media path, so its path
 * is empty.
 */

import fs from "node:fs";
import path from "node:path";
import type { JobManifest, JobSource, RunSource } from "../../shared/highlights";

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

/**
 * One recording's canonical identity (#864). Two spellings of the same file —
 * a symlinked folder, a different separator or `.`/`..` segment, or a case
 * variant on a case-insensitive filesystem — must compare equal wherever the
 * sweep or the pool decides whether two references are the same recording.
 *
 * The path is resolved absolutely, then `realpath`d when it exists so a
 * symlinked folder spelling collapses to the file it names. On macOS and
 * Windows the filesystem is case-insensitive, so the canonical form is
 * case-folded there; on a case-sensitive platform case is part of the name and
 * is kept. A path that does not exist still resolves structurally (its parent
 * segments are not realpath'd), which is the honest best effort for a recording
 * that was already deleted.
 */
export function canonicalRecordingPath(file: string): string {
  let resolved = path.resolve(file);
  try {
    resolved = fs.realpathSync(resolved);
  } catch {
    // Missing or unreadable: the resolved spelling is the best identity we have.
  }
  return process.platform === "darwin" || process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** The recording-relative zero for signals: the file's start, else the session start. */
export function sourceStartMsOf(source: JobSource): number {
  return source.kind === "file" ? source.startMs : source.sessionStartedAtMs;
}

/** `YYYY-MM-DD` from a millisecond timestamp (UTC, matching the VOD's createdAt). */
export function formatYmd(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * The name run-level naming uses: for a file source, the recording's file
 * name; for a twitch-vod source, the bound snapshot's `title` when present,
 * otherwise the VOD's date (YYYY-MM-DD) — never the raw vodId.
 */
export function sourceDisplayName(source: JobSource): string {
  if (source.kind === "file") return path.basename(source.path);
  return source.title ?? formatYmd(source.vodCreatedAtMs);
}

/** The one derivation of a manifest's sources, in order. */
export function sourcesOf(manifest: JobManifest): RunSource[] {
  return manifest.sources;
}

/** The first source's `JobSource`, for consumers that only see single-source runs. */
export function primarySourceOf(manifest: JobManifest): JobSource {
  return manifest.sources[0].source;
}

/** Every source's display name, in order. */
export function sourceNamesOf(manifest: JobManifest): string[] {
  return manifest.sources.map((runSource) => sourceDisplayName(runSource.source));
}

/** The run-level label: one source → its display name; more → "<first> + <N-1> more streams". */
export function runSourceLabel(manifest: JobManifest): string {
  const names = sourceNamesOf(manifest);
  if (names.length <= 1) return names[0] ?? "";
  return `${names[0]} + ${names.length - 1} more streams`;
}
