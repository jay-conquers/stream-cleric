/**
 * File-source prep for a hosted highlights job (Phase 5, Wave 5.3).
 *
 * The hosted worker transcribes and finds moments; the desktop's job is to send
 * it only the segments worth hearing. For one file source this module mirrors
 * the local pipeline's inputs:
 *
 *   probe -> scan -> signals-only shortlist (empty transcript, the recording's
 *   own saved signals, and the same content-start exclusion the local shortlist
 *   applies) -> candidate ranges padded by `CLIP_PAD_SEC`, overlaps merged ->
 *   tiles cut with the shared ffmpeg builders -> one concatenated bundle.
 *
 * The result is a segment map (object time -> source time) and a fingerprint
 * whose `probeHash` is the hex sha256 of the bundle bytes. The bundle is the
 * only media that leaves the machine, and prep is idempotent: a bundle whose
 * bytes still match its recorded fingerprint is reused, never re-cut.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildShortlist } from "../../shared/highlights-shortlist";
import type { ShortlistCandidate } from "../../shared/highlights-shortlist";
import {
  clipShortlistInputAtContentStart,
  contentStartAt,
  excludeCandidatesBeforeContentStart,
  type ContentStartRecord,
} from "../../shared/highlights-content-start";
import { contentStartForSource } from "../highlights/content-start";
import type { RunSource } from "../../shared/highlights";
import type { SourceFingerprint } from "../../shared/highlights-wire";
import { intermediateArgs } from "../../shared/highlights-render";
import { CLIP_PAD_SEC } from "../highlights/clips";
import type { MediaRunner } from "../highlights/media";
import { concatReel } from "../highlights/render";
import { scanSignals } from "../highlights/scan";
import { readScan, readSignals } from "../highlights/runner";
import { sourceArtifactDir } from "../highlights/source-artifacts";
import { sourceDisplayName, sourceStartMsOf } from "../highlights/source";
import { readHostedPrepRecord, writeHostedPrepRecord, HOSTED_BUNDLE_FILE } from "./hosted-prep-record";
import type { HostedSegmentMapEntry } from "./hosted-sidecar";

/** The server's media-object cap. Prep refuses a larger bundle before preflight. */
export const HOSTED_BUNDLE_MAX_BYTES = 1024 * 1024 * 1024;

/** One merged, padded range of the source recording. */
export interface BundleRange {
  startSec: number;
  endSec: number;
}

/** Raised when prep cannot produce a bundle; the message names the source. */
export class HostedPrepError extends Error {
  readonly code: "media_too_large" | "media" | "not-file" | "not-vod" | "clips";

  constructor(code: "media_too_large" | "media" | "not-file" | "not-vod" | "clips", message: string) {
    super(message);
    this.name = "HostedPrepError";
    this.code = code;
  }
}

/**
 * The common prep result both file and VOD sources produce (Phase 5 Wave 5.5).
 * A quiet source has no bundle; an excluded VOD source carries the reason the
 * quote names. `contentStart` is the VOD/file boundary the shortlist respected.
 */
export interface PrepSourceResult {
  key: string;
  quiet: boolean;
  segmentMap: HostedSegmentMapEntry[];
  fingerprint: SourceFingerprint | null;
  /** Absolute local path; null when quiet. */
  bundleFile: string | null;
  bytes: number;
  contentStart?: ContentStartRecord;
  /** Why a VOD source was excluded from the job, when it was. */
  excludedReason?: string;
}

export interface PrepFileSourceInput {
  runDir: string;
  sources: readonly RunSource[];
  runSource: RunSource;
  media: MediaRunner;
  /** The saved #934 lead-in skip, in seconds. */
  leadInSkipSec: number;
  /** The run's recorded boundary, when it has one (the primary source keeps it). */
  contentStart?: ContentStartRecord;
  signal?: AbortSignal;
  log?: (message: string) => void;
}

export interface PrepFileSourceResult extends PrepSourceResult {
  contentStart: ContentStartRecord;
}

/**
 * Pad each candidate range by `CLIP_PAD_SEC`, clamp it to the recording, drop
 * empty ranges, sort, and merge every range that overlaps or touches the one
 * before it. The result is the bundle's tile plan, in source time.
 */
export function planBundleRanges(
  candidates: readonly Pick<ShortlistCandidate, "startSec" | "endSec">[],
  durationSec: number,
  padSec: number = CLIP_PAD_SEC,
): BundleRange[] {
  const limit = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const padded = candidates
    .map((candidate) => ({
      startSec: Math.max(0, candidate.startSec - padSec),
      endSec: Math.min(limit, candidate.endSec + padSec),
    }))
    .filter((range) => range.endSec > range.startSec)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const merged: BundleRange[] = [];
  for (const range of padded) {
    const last = merged[merged.length - 1];
    if (last && range.startSec <= last.endSec) {
      last.endSec = Math.max(last.endSec, range.endSec);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/** Hex sha256 of a file's bytes, streamed so a large bundle never sits in memory. */
export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Prepare one file source. A source with no candidate moments is `quiet` and
 * produces no bundle. An existing bundle whose bytes still hash to its stored
 * fingerprint and whose size still matches is reused untouched.
 */
export async function prepFileSource(input: PrepFileSourceInput): Promise<PrepFileSourceResult> {
  const { runSource, sources, runDir, media } = input;
  const source = runSource.source;
  if (source.kind !== "file") {
    throw new HostedPrepError("not-file", `${sourceDisplayName(source)}: hosted processing is only available for recording files in this version.`);
  }
  const sourceDir = sourceArtifactDir(runDir, sources, runSource.key);
  fs.mkdirSync(sourceDir, { recursive: true });

  const probe = await readOrProbe(media, source.path, sourceDir, input.signal);
  const durationMs = probe.durationMs;
  const durationSec = durationMs / 1000;
  const record = input.contentStart ?? contentStartForSource(source, durationSec, input.leadInSkipSec);

  const scan = await readOrScan(media, source.path, sourceDir, input.signal);
  const signals = readSignals(source.path, sourceStartMsOf(source), durationMs);
  const contentStartSec = contentStartAt(record, durationSec);
  const candidates = excludeCandidatesBeforeContentStart(
    buildShortlist(clipShortlistInputAtContentStart({
      loudness: scan.peaks,
      silence: scan.silence,
      scenes: scan.scenes,
      transcript: [],
      ...(signals ? { signals } : {}),
    }, contentStartSec)),
    contentStartSec,
  );

  if (candidates.length === 0) {
    input.log?.(`hosted prep: ${sourceDisplayName(source)} was quiet; no bundle`);
    return {
      key: runSource.key,
      quiet: true,
      segmentMap: [],
      fingerprint: null,
      bundleFile: null,
      bytes: 0,
      contentStart: record,
    };
  }

  const ranges = planBundleRanges(candidates, durationSec);
  const bundlePath = path.join(sourceDir, HOSTED_BUNDLE_FILE);
  const stored = readHostedPrepRecord(sourceDir);
  if (stored && stored.bundleFile === HOSTED_BUNDLE_FILE && await bundleMatches(bundlePath, stored.fingerprint, stored.segmentMap.length)) {
    input.log?.(`hosted prep: reused ${path.basename(bundlePath)} for ${sourceDisplayName(source)}`);
    return {
      key: runSource.key,
      quiet: false,
      segmentMap: stored.segmentMap,
      fingerprint: stored.fingerprint,
      bundleFile: bundlePath,
      bytes: stored.fingerprint.sizeBytes,
      contentStart: record,
    };
  }

  const segmentMap: HostedSegmentMapEntry[] = [];
  const tiles: string[] = [];
  let objectCursor = 0;
  try {
    for (let index = 0; index < ranges.length; index += 1) {
      const range = ranges[index]!;
      const tile = path.join(sourceDir, `hosted-tile-${index}.mp4`);
      const cut = await media.run("ffmpeg", intermediateArgs(source.path, range.startSec, range.endSec, tile), { signal: input.signal });
      if (!cut.ok) throw new HostedPrepError("media", `${sourceDisplayName(source)}: ${cut.message}`);
      if (cut.code !== 0) throw new HostedPrepError("media", `${sourceDisplayName(source)}: a segment could not be cut for the hosted bundle.`);
      tiles.push(tile);
      const length = Math.max(0, range.endSec - range.startSec);
      segmentMap.push({
        objectStartSec: objectCursor,
        objectEndSec: objectCursor + length,
        sourceStartSec: range.startSec,
        sourceEndSec: range.endSec,
      });
      objectCursor += length;
    }

    const listPath = path.join(sourceDir, "hosted-bundle.txt");
    fs.writeFileSync(listPath, tiles.map((tile) => `file '${tile.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
    const joined = await concatReel(media, listPath, bundlePath, input.signal);
    if (!joined.ok) throw new HostedPrepError("media", `${sourceDisplayName(source)}: ${joined.message}`);
    fs.rmSync(listPath, { force: true });

    const sizeBytes = fs.statSync(bundlePath).size;
    if (sizeBytes > HOSTED_BUNDLE_MAX_BYTES) {
      fs.rmSync(bundlePath, { force: true });
      throw new HostedPrepError(
        "media_too_large",
        `${sourceDisplayName(source)}: the segment bundle is ${formatBytes(sizeBytes)} — over the 1 GB (${formatBytes(HOSTED_BUNDLE_MAX_BYTES)}) hosted media limit.`,
      );
    }
    const probeHash = await sha256File(bundlePath);
    const bundleProbe = await media.probe(bundlePath, { signal: input.signal });
    const bundleDurationSec = bundleProbe.ok && bundleProbe.info.durationMs > 0
      ? bundleProbe.info.durationMs / 1000
      : objectCursor;
    const fingerprint: SourceFingerprint = { sizeBytes, probeHash, durationSec: bundleDurationSec };
    const recordValue = { fingerprint, segmentMap };
    await writeHostedPrepRecord(sourceDir, recordValue);
    input.log?.(`hosted prep: cut ${path.basename(bundlePath)} for ${sourceDisplayName(source)} (${formatBytes(sizeBytes)})`);
    return {
      key: runSource.key,
      quiet: false,
      segmentMap,
      fingerprint,
      bundleFile: bundlePath,
      bytes: sizeBytes,
      contentStart: record,
    };
  } finally {
    for (const tile of tiles) fs.rmSync(tile, { force: true });
  }
}

async function readOrProbe(
  media: MediaRunner,
  sourcePath: string,
  sourceDir: string,
  signal?: AbortSignal,
): Promise<{ durationMs: number; width: number | null; height: number | null; fps: number | null; hasAudio: boolean; hasVideo: boolean }> {
  const existing = readProbe(path.join(sourceDir, "probe.json"));
  if (existing.durationMs > 0) return existing;
  const probe = await media.probe(sourcePath, { signal });
  if (!probe.ok) throw new HostedPrepError("media", probe.message);
  if (probe.info.durationMs <= 0) throw new HostedPrepError("media", "The recording has no duration.");
  if (!probe.info.hasAudio) throw new HostedPrepError("media", "The recording has no audio track.");
  fs.writeFileSync(path.join(sourceDir, "probe.json"), JSON.stringify(probe.info));
  return probe.info;
}

async function readOrScan(
  media: MediaRunner,
  sourcePath: string,
  sourceDir: string,
  signal?: AbortSignal,
): Promise<{ peaks: { start: number; end: number; db: number }[]; silence: { start: number; end: number }[]; scenes: number[] }> {
  const existing = readScan(path.join(sourceDir, "scan.json"));
  if (existing) return { peaks: existing.peaks, silence: existing.silence, scenes: existing.scenes };
  const scanned = await scanSignals(media, sourcePath, path.join(sourceDir, "audio.wav"), signal);
  if (!scanned.ok) throw new HostedPrepError("media", scanned.message);
  fs.writeFileSync(path.join(sourceDir, "scan.json"), JSON.stringify(scanned.result));
  fs.rmSync(path.join(sourceDir, "audio.wav"), { force: true });
  return scanned.result;
}

function readProbe(file: string): { durationMs: number; width: number | null; height: number | null; fps: number | null; hasAudio: boolean; hasVideo: boolean } {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
      durationMs?: unknown;
      width?: unknown;
      height?: unknown;
      fps?: unknown;
      hasAudio?: unknown;
      hasVideo?: unknown;
    };
    return {
      durationMs: typeof parsed.durationMs === "number" && Number.isFinite(parsed.durationMs) ? parsed.durationMs : 0,
      width: typeof parsed.width === "number" ? parsed.width : null,
      height: typeof parsed.height === "number" ? parsed.height : null,
      fps: typeof parsed.fps === "number" ? parsed.fps : null,
      hasAudio: parsed.hasAudio !== false,
      hasVideo: parsed.hasVideo !== false,
    };
  } catch {
    return { durationMs: 0, width: null, height: null, fps: null, hasAudio: true, hasVideo: true };
  }
}

export async function bundleMatches(bundlePath: string, fingerprint: SourceFingerprint, segmentCount: number): Promise<boolean> {
  try {
    const stat = fs.statSync(bundlePath);
    if (!stat.isFile() || stat.size !== fingerprint.sizeBytes) return false;
    if (segmentCount <= 0) return false;
    return (await sha256File(bundlePath)) === fingerprint.probeHash;
  } catch {
    return false;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
