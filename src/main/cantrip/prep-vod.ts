/**
 * Twitch VOD prep for a hosted highlights job (Phase 5, Wave 5.5).
 *
 * For one twitch-vod source this module mirrors the local clip pipeline's
 * inputs without touching Twitch itself:
 *
 *   recorded session signals → mapped onto the VOD timeline → signals-only
 *   shortlist (empty transcript, the same content-start exclusion the local
 *   shortlist applies) → `planTiles` → the shipped clip driver creates and
 *   downloads the tiles → the downloaded tile files are stitched, in coverage
 *   order, into one bundle.
 *
 * The segment map is derived from the tile geometry the local render resolves:
 * each ready tile's file starts at `vodOffsetSec − durationSec` on the VOD, so
 * the bundle's cumulative object offsets map back to that tile's VOD span.
 *
 * Prep is idempotent twice over: the durable `clips.json` map means the driver
 * never re-creates a held clip, and an unchanged bundle whose recorded tile set
 * still matches the current plan is reused without re-fetching or re-cutting.
 *
 * No Twitch call happens here; the driver carries the user's own login through
 * the shipped machinery. Only the bundle's bytes leave the machine.
 */

import fs from "node:fs";
import path from "node:path";
import { buildShortlist } from "../../shared/highlights-shortlist";
import {
  clipShortlistInputAtContentStart,
  contentStartAt,
  contentStartLine,
  excludeCandidatesBeforeContentStart,
  type ContentStartRecord,
} from "../../shared/highlights-content-start";
import { concatList } from "../../shared/highlights-render";
import type { HighlightPick } from "../../shared/highlights-selection";
import type { JobSource, RunSource } from "../../shared/highlights";
import type { HighlightSignals } from "../../shared/highlights-signals";
import type { SourceFingerprint } from "../../shared/highlights-wire";
import type { ClipTile, SegmentMap } from "../highlights/clips";
import { planTiles } from "../highlights/clips";
import { contentStartForSource } from "../highlights/content-start";
import type { MediaRunner } from "../highlights/media";
import { concatReel } from "../highlights/render";
import { formatYmd, sourceDisplayName, sourceTitleOf } from "../highlights/source";
import { sourceArtifactDir } from "../highlights/source-artifacts";
import { mappedSessionSignals } from "../highlights/vod-signals";
import {
  HOSTED_BUNDLE_FILE,
  readHostedPrepRecord,
  writeHostedPrepRecord,
} from "./hosted-prep-record";
import {
  bundleMatches,
  formatBytes,
  HostedPrepError,
  HOSTED_BUNDLE_MAX_BYTES,
  sha256File,
  type PrepSourceResult,
} from "./prep";
import type { HostedSegmentMapEntry } from "./hosted-sidecar";

/**
 * The shipped clip machinery, injected. `HighlightsRunner.pullClipTiles`
 * satisfies it; tests stub it. The orchestrator never reimplements Twitch.
 */
export interface HostedClipDriver {
  pullClipTiles(input: {
    source: Extract<JobSource, { kind: "twitch-vod" }>;
    tiles: ClipTile[];
    sourceDir: string;
    runId: string;
    signal?: AbortSignal;
  }): Promise<SegmentMap>;
}

export interface PrepVodSourceInput {
  runDir: string;
  sources: readonly RunSource[];
  runSource: RunSource;
  runId: string;
  media: MediaRunner;
  clips: HostedClipDriver | undefined;
  /** The saved #934 lead-in skip, in seconds. */
  leadInSkipSec: number;
  /** The run's recorded boundary, when it has one (the primary source keeps it). */
  contentStart?: ContentStartRecord;
  /** One archived session's signals. */
  sessionSignals?: (sessionId: string) => HighlightSignals | null;
  signal?: AbortSignal;
  log?: (message: string) => void;
}

/** The tile's VOD span, derived exactly as the local render derives it. */
export function tileVodSpan(tile: ClipTile, map: SegmentMap): { startSec: number; endSec: number; durationSec: number } | null {
  const record = map.segments[tile.id];
  if (!record || record.state !== "ready" || !record.localFile) return null;
  const durationSec = record.durationSec ?? tile.durationSec;
  if (!Number.isFinite(durationSec) || durationSec <= 0) return null;
  const endSec = tile.vodOffsetSec;
  const startSec = endSec - durationSec;
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) return null;
  return { startSec, endSec, durationSec };
}

/**
 * Build the bundle's segment map from canned tile geometry: each tile file is
 * the bytes for `[startSec, endSec]` on the VOD, and the bundle lays those files
 * end to end in coverage order.
 */
export function bundleMapFromTiles(
  tiles: readonly ClipTile[],
  map: SegmentMap,
): { segmentMap: HostedSegmentMapEntry[]; files: string[] } | { missing: string } {
  const segmentMap: HostedSegmentMapEntry[] = [];
  const files: string[] = [];
  let cursor = 0;
  for (const tile of tiles) {
    const span = tileVodSpan(tile, map);
    const file = map.segments[tile.id]?.localFile;
    if (!span || !file) {
      return { missing: map.segments[tile.id]?.reason || "The clip media for this moment is not ready." };
    }
    segmentMap.push({
      objectStartSec: cursor,
      objectEndSec: cursor + span.durationSec,
      sourceStartSec: span.startSec,
      sourceEndSec: span.endSec,
    });
    files.push(file);
    cursor += span.durationSec;
  }
  return { segmentMap, files };
}

/**
 * The signals-only candidate ranges for one VOD source, with the same
 * content-start exclusion the local shortlist applies. There is no transcript
 * and no local scan: the worker scans the uploaded bundle.
 */
export function prepVodCandidates(input: {
  durationSec: number;
  contentStartSec: number;
  signals?: { buckets: number[]; events: { atSec: number; kind: string; magnitude?: number }[] };
}): ReturnType<typeof buildShortlist> {
  return excludeCandidatesBeforeContentStart(
    buildShortlist(clipShortlistInputAtContentStart({
      loudness: [],
      silence: [],
      scenes: [],
      transcript: [],
      ...(input.signals ? { signals: input.signals } : {}),
    }, input.contentStartSec)),
    input.contentStartSec,
  );
}

/**
 * Prepare one twitch-vod source. A source with no candidate moments is quiet.
 * A source whose tiles cannot all be fetched is excluded with a reason the
 * quote can name. An unchanged bundle from a prior prep is reused untouched.
 */
export async function prepVodSource(input: PrepVodSourceInput): Promise<PrepSourceResult> {
  const { runSource, sources, runDir, media } = input;
  const source = runSource.source;
  if (source.kind !== "twitch-vod") {
    throw new HostedPrepError("not-vod", `${sourceDisplayName(source)}: hosted VOD prep needs a Twitch VOD source.`);
  }
  const sourceDir = sourceArtifactDir(runDir, sources, runSource.key);
  fs.mkdirSync(sourceDir, { recursive: true });
  const name = sourceDisplayName(source);
  const durationSec = source.vodDurationSec;

  // The same probe artifact a local VOD run writes, so the ingest-translated
  // run resolves its timeline unmodified.
  if (!fs.existsSync(path.join(sourceDir, "probe.json"))) {
    fs.writeFileSync(path.join(sourceDir, "probe.json"), JSON.stringify({
      durationMs: durationSec * 1000,
      width: null,
      height: null,
      fps: null,
      hasAudio: false,
      hasVideo: true,
    }));
  }

  const record = input.contentStart ?? contentStartForSource(source, durationSec, input.leadInSkipSec);
  input.log?.(contentStartLine(record));
  const contentStartSec = contentStartAt(record, durationSec);
  const signals = mappedSessionSignals(source, durationSec, input.sessionSignals);
  const candidates = prepVodCandidates({
    durationSec,
    contentStartSec,
    ...(signals ? { signals } : {}),
  });

  if (candidates.length === 0) {
    input.log?.(`hosted prep: ${name} was quiet; no bundle`);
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

  const picks: HighlightPick[] = candidates.map((candidate) => ({
    startSec: candidate.startSec,
    endSec: candidate.endSec,
  }));
  const tiles = planTiles(picks, durationSec, sourceTitleOf(source), formatYmd(source.vodCreatedAtMs));
  const bundlePath = path.join(sourceDir, HOSTED_BUNDLE_FILE);
  const stored = readHostedPrepRecord(sourceDir);
  if (
    stored
    && stored.bundleFile === HOSTED_BUNDLE_FILE
    && stored.tileIds
    && sameIds(stored.tileIds, tiles.map((tile) => tile.id))
    && await bundleMatches(bundlePath, stored.fingerprint, stored.segmentMap.length)
  ) {
    input.log?.(`hosted prep: reused ${path.basename(bundlePath)} for ${name}`);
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

  if (!input.clips) {
    return excluded(runSource.key, `Clip fetching is not available, so ${name} was left out.`, record);
  }

  let map: SegmentMap;
  try {
    map = await input.clips.pullClipTiles({ source, tiles, sourceDir, runId: input.runId, signal: input.signal });
  } catch (err) {
    const reason = err instanceof Error ? err.message : "The clips could not be fetched.";
    input.log?.(`hosted prep: ${name} excluded: ${reason}`);
    return excluded(runSource.key, named(reason, name), record);
  }

  const geometry = bundleMapFromTiles(tiles, map);
  if ("missing" in geometry) {
    input.log?.(`hosted prep: ${name} excluded: ${geometry.missing}`);
    return excluded(runSource.key, named(geometry.missing, name), record);
  }

  const listPath = path.join(sourceDir, "hosted-bundle.txt");
  fs.writeFileSync(listPath, concatList(geometry.files));
  try {
    const joined = await concatReel(media, listPath, bundlePath, input.signal);
    if (!joined.ok) throw new HostedPrepError("media", `${name}: ${joined.message}`);
  } finally {
    fs.rmSync(listPath, { force: true });
  }

  const sizeBytes = fs.statSync(bundlePath).size;
  if (sizeBytes > HOSTED_BUNDLE_MAX_BYTES) {
    fs.rmSync(bundlePath, { force: true });
    throw new HostedPrepError(
      "media_too_large",
      `${name}: the segment bundle is ${formatBytes(sizeBytes)} — over the 1 GB (${formatBytes(HOSTED_BUNDLE_MAX_BYTES)}) hosted media limit.`,
    );
  }
  const probeHash = await sha256File(bundlePath);
  const bundleProbe = await media.probe(bundlePath, { signal: input.signal });
  const objectCursor = geometry.segmentMap[geometry.segmentMap.length - 1]?.objectEndSec ?? 0;
  const bundleDurationSec = bundleProbe.ok && bundleProbe.info.durationMs > 0
    ? bundleProbe.info.durationMs / 1000
    : objectCursor;
  const fingerprint: SourceFingerprint = { sizeBytes, probeHash, durationSec: bundleDurationSec };
  await writeHostedPrepRecord(sourceDir, {
    fingerprint,
    segmentMap: geometry.segmentMap,
    tileIds: tiles.map((tile) => tile.id),
  });
  input.log?.(`hosted prep: stitched ${path.basename(bundlePath)} for ${name} (${formatBytes(sizeBytes)})`);
  return {
    key: runSource.key,
    quiet: false,
    segmentMap: geometry.segmentMap,
    fingerprint,
    bundleFile: bundlePath,
    bytes: sizeBytes,
    contentStart: record,
  };
}

function excluded(key: string, reason: string, record: ContentStartRecord): PrepSourceResult {
  return {
    key,
    quiet: true,
    segmentMap: [],
    fingerprint: null,
    bundleFile: null,
    bytes: 0,
    contentStart: record,
    excludedReason: reason,
  };
}

function named(reason: string, name: string): string {
  return reason.startsWith(`${name}:`) ? reason : `${name}: ${reason}`;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
