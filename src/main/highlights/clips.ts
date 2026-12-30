/**
 * The clips step's geometry and durable segment map (#443 CP-5).
 *
 * Pure geometry lives here so the segmentation invariant and the title
 * formats are table-testable without Electron, ffmpeg, or a Twitch round
 * trip. The durable `clips.json` map (segment → clip state) is read and
 * written here too, through the same durable-write pattern the other run
 * artifacts use.
 *
 * Security note: a segment's `clipId` is the ONLY clip identity ever
 * persisted. The clip's public page URL is persisted beside it (#443 GAP 2),
 * never a signed download URL: download URLs are consumed once, in memory, by
 * the download helper and are never written to `clips.json` or the manifest.
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { enqueueDurableTransform } from "../../shared/durable-write";
import { redactText } from "../../shared/redact";
import type { HighlightPick } from "../../shared/highlights-selection";
import { canonicalSourceKey } from "../../shared/highlights-source-key";
import type { ClipDownload, HelixClip } from "../twitch/helix";

/** Seconds of pad added to each side of a pick to form its fetch span. */
export const CLIP_PAD_SEC = 5;
/** At most this many seconds of unique coverage per tile. */
export const CLIP_TILE_MAX_SEC = 58;
/** Overlap between adjacent tiles, in seconds. */
export const CLIP_TILE_OVERLAP_SEC = 2;
/** Twitch's clip duration ceiling, in seconds. */
export const CLIP_MAX_SEC = 60;
/** How long `getClipsById` may keep reporting a clip still processing. */
export const CLIPS_CONFIRM_BUDGET_MS = 120_000;
/** How long a segment's download may take from its first download request. */
export const CLIPS_DOWNLOAD_WINDOW_MS = 180_000;
/** The pause between confirm/download polls while Twitch reports not-ready. */
export const CLIPS_POLL_INTERVAL_MS = 2_000;

/**
 * The minimum spacing between successive create calls in one ensure (#443
 * GAP 1). The Dec 29, 2026 live spike drew a 429 from two creates about a
 * second apart, while creates about a minute apart succeeded. Twitch's
 * published rate-limit bucket does not explain a clip-create 429 that fast, so
 * this paces to the observed successful spacing rather than the documented
 * per-minute allowance. A later ensure creates only segments that still have
 * no clip id, so this is a within-pass rule and never delays a resumed create.
 */
export const CLIPS_CREATE_INTERVAL_MS = 60_000;

/** The first wait after a create 429 rejection; doubles for each bounded retry (#443 GAP 1). */
export const CLIPS_CREATE_429_BACKOFF_MS = 5_000;

/** How many times one create is retried in-step after a 429 rejection (#443 GAP 1). */
export const CLIPS_CREATE_429_MAX_RETRIES = 3;

export const CLIPS_MAP_FILE = "clips.json";

/** The clips-provider surface the service wires to the broadcaster Helix session. */
export interface ClipsProvider {
  /** The signed-in Twitch account's user id, or null when no session is signed in. Never throws. */
  tokenUserId(): Promise<string | null>;
  /**
   * Every network method takes an optional `signal` so a timed-out or cancelled
   * step can abort the underlying request (#773). The runner forwards its step
   * signal and rechecks `signal.aborted` after each await before mutating or
   * writing the segment map.
   */
  createClipFromVod(
    input: {
      broadcasterId: string;
      editorId: string;
      vodId: string;
      vodOffsetSec: number;
      durationSec: number;
      title: string;
    },
    signal?: AbortSignal,
  ): Promise<{ id: string; editUrl: string }>;
  getClipsById(ids: string[], signal?: AbortSignal): Promise<HelixClip[]>;
  getClipDownloads(input: { editorId: string; broadcasterId: string; clipIds: string[] }, signal?: AbortSignal): Promise<ClipDownload[]>;
  /**
   * The broadcaster's clips since a start time, for orphan reconciliation
   * (#772). Backed by Helix `GET /clips?broadcaster_id=…&started_at=…`.
   */
  listClipsByBroadcaster(input: { broadcasterId: string; startedAt: string }, signal?: AbortSignal): Promise<HelixClip[]>;
}

/** One tile: a slice of a merged span that becomes one clip. */
export interface ClipTile {
  /** Deterministic from the tile geometry: the same picks yield the same id. */
  id: string;
  /** The tile's start on the VOD timeline, in seconds. */
  startSec: number;
  /** The tile's end on the VOD timeline, in seconds. */
  endSec: number;
  /** The clip's end on the VOD, in whole seconds. */
  vodOffsetSec: number;
  /** The clip duration requested of Twitch. */
  durationSec: number;
  /** The clip title (Jay's ruling). */
  title: string;
  /** Indices into the picks whose range this tile's clip covers. */
  picks: number[];
}

/** One segment's progress through create → confirm → download → ready. */
export type SegmentState = "pending" | "created" | "confirmed" | "ready" | "failed";

/** The durable record for one segment. `clipId` is the only Twitch identity kept. */
export interface SegmentRecord {
  clipId?: string;
  /**
   * The clip's PUBLIC page URL on Twitch (#443 GAP 2), persisted with the clip
   * id. Never a signed download URL: download URLs are consumed in memory only.
   */
  url?: string;
  state: SegmentState;
  /**
   * A persisted marker that a creation was attempted for this segment (#772).
   * A record carrying it but no `clipId` is UNKNOWN: the clip may or may not
   * exist on Twitch, and the next ensure must reconcile (adopt the orphan)
   * before ever creating again.
   */
  createAttemptedAtMs?: number;
  /** The downloaded clip's path in the run dir, set once the clip is `ready`. */
  localFile?: string;
  /** The clip's ffprobe-measured duration in seconds, set when `ready`. */
  durationSec?: number;
  /** The clip's ffprobe-measured width in pixels, set when `ready` (MS-4; feeds the render spec). */
  width?: number | null;
  /** The clip's ffprobe-measured height in pixels, set when `ready` (MS-4; feeds the render spec). */
  height?: number | null;
  /** The clip's ffprobe-measured frame rate, set when `ready` (MS-5; feeds the render spec). */
  fps?: number | null;
  /** Whether the downloaded clip has an audio stream (MS-6/#844; a VOD tile may not). */
  hasAudio?: boolean;
  /** Why a `failed` segment failed. */
  reason?: string;
}

export interface SegmentMap {
  version: 1;
  segments: Record<string, SegmentRecord>;
}

/** A deterministic segment id from a tile's start and end (millisecond precision). */
export function segmentIdFor(startSec: number, endSec: number): string {
  return `t${Math.round(startSec * 1000)}-${Math.round(endSec * 1000)}`;
}

/** Whether an error is Twitch's 429 rejection of a create (#443 GAP 1). */
export function isClipRateLimitError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { status?: unknown }).status === 429;
}

/**
 * The clip's public page URL (#443 GAP 2). Trusts a row URL only when it is an
 * https `clips.twitch.tv` page; anything else (including anything that looks
 * like a signed download URL) falls back to the canonical page, so a download
 * URL can never be persisted through this helper.
 */
export function clipPublicUrl(clipId: string, rowUrl?: string | null): string {
  if (rowUrl) {
    try {
      const parsed = new URL(rowUrl);
      if (parsed.protocol === "https:" && parsed.hostname === "clips.twitch.tv") return parsed.href;
    } catch {
      // Fall through to the canonical page.
    }
  }
  return `https://clips.twitch.tv/${encodeURIComponent(clipId.trim())}`;
}

/** `M:SS` on the VOD timeline, for a clip's padded fetch range. */
export function formatClipClock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * Twitch's only documented clip-title cap (the web clip editor) is 100
 * characters (#872). A VOD title can run to 140, so a composed title could
 * reach ~179 and be rejected by Twitch. The cap is applied here by truncating
 * only the `name` segment; the ` highlight · <date> · <range>` suffix is
 * preserved whole, and a truncated name never collapses to an empty title.
 */
export const CLIP_TITLE_MAX = 100;

/** The clip title (Jay's ruling): `<name> highlight · <date> · <range>`. */
export function clipTitle(name: string, dateYmd: string, rangeStartSec: number, rangeEndSec: number): string {
  const suffix = ` highlight · ${dateYmd} · ${formatClipClock(rangeStartSec)}–${formatClipClock(rangeEndSec)}`;
  const full = `${name}${suffix}`;
  if (full.length <= CLIP_TITLE_MAX) return full;
  const budget = Math.max(0, CLIP_TITLE_MAX - suffix.length);
  return `${name.slice(0, budget).trimEnd()}${suffix}`;
}

/**
 * Segment the picks into tiles and clips.
 *
 * - Each pick's fetch span is `[start - PAD, end + PAD]` clamped to the VOD.
 * - Overlapping or adjacent padded spans merge.
 * - Each merged span tiles into tiles of at most `CLIP_TILE_MAX_SEC` of unique
 *   coverage, with `CLIP_TILE_OVERLAP_SEC` of overlap between adjacent tiles.
 * - One clip per tile: `vod_offset` is the requested end inside the VOD, and
 *   the requested duration is `min(CLIP_MAX_SEC, tile length + 2·PAD)`, with
 *   both ends clipped to `[0, vodDurationSec]` (#834).
 *
 * INVARIANT: every pick is fully covered by the union of its tiles' clips;
 * slop lands only in the pads at the span extremes, never inside a pick. A
 * full-size tile's clip caps at 60s and so drops its leading pad; that pad is
 * always covered by the previous tile's trailing pad (the 2s overlap plus 5s
 * of pad), and the first tile's dropped leading pad is exactly the span's
 * leading pad. The last (partial) tile is always fully covered by its own
 * clip because a short tile's duration is `length + 2·PAD ≤ 60`. A pick at a
 * VOD boundary gets its pad clipped rather than a request outside the VOD.
 */
export function planTiles(picks: readonly HighlightPick[], vodDurationSec: number, name: string, dateYmd: string): ClipTile[] {
  const spans: { start: number; end: number; pick: number }[] = [];
  picks.forEach((pick, index) => {
    const start = Math.max(0, pick.startSec - CLIP_PAD_SEC);
    const end = Math.min(vodDurationSec, pick.endSec + CLIP_PAD_SEC);
    if (end > start) spans.push({ start, end, pick: index });
  });
  spans.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: { start: number; end: number; picks: number[] }[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end) {
      last.end = Math.max(last.end, span.end);
      last.picks.push(span.pick);
    } else {
      merged.push({ start: span.start, end: span.end, picks: [span.pick] });
    }
  }

  const tiles: ClipTile[] = [];
  for (const span of merged) {
    let cursor = span.start;
    while (cursor < span.end) {
      const end = Math.min(cursor + CLIP_TILE_MAX_SEC, span.end);
      // The padded request is clipped to the VOD, never before 0 or past its
      // duration (#834). The tile's own coverage (startSec/endSec) is the
      // already-clamped span the pick geometry uses.
      const requestStart = Math.max(0, Math.round(cursor - CLIP_PAD_SEC));
      const vodOffsetSec = Math.min(vodDurationSec, Math.round(end + CLIP_PAD_SEC));
      const durationSec = Math.min(CLIP_MAX_SEC, Math.max(0, vodOffsetSec - requestStart));
      // The clip's actual VOD extent, for deciding which picks it covers.
      const clipStart = vodOffsetSec - durationSec;
      const tilePicks = span.picks.filter((pickIndex) => {
        const pick = picks[pickIndex];
        return pick !== undefined && pick.endSec > clipStart && pick.startSec < vodOffsetSec;
      });
      tiles.push({
        id: segmentIdFor(cursor, end),
        startSec: cursor,
        endSec: end,
        vodOffsetSec,
        durationSec,
        title: clipTitle(name, dateYmd, requestStart, vodOffsetSec),
        picks: tilePicks,
      });
      if (end >= span.end) break;
      cursor = end - CLIP_TILE_OVERLAP_SEC;
    }
  }
  return tiles;
}

/** Whether a measured clip duration is close enough to the requested one. */
export function durationWithinTolerance(actualSec: number, expectedSec: number): boolean {
  return Math.abs(actualSec - expectedSec) <= Math.max(2, 0.1 * expectedSec);
}

/**
 * The clock slack (ms) allowed when judging a clip's creation time against the
 * attempt marker. Widened from 60 s to 300 s (matching the HL6 reconciliation
 * slack): a local clock up to 5 min ahead of Twitch's must not make the true
 * orphan fail the `created_at` predicate (or the `started_at` bound).
 */
export const RECONCILE_CLOCK_SLACK_MS = 300_000;

/**
 * Whether a broadcaster's clip is the orphan a tile's creation attempt left
 * behind (#772). A match needs the same VOD, the same `vod_offset`, a duration
 * within the existing tolerance, and a creation time at or after the attempt
 * marker (allowing a small clock slack).
 */
export function clipMatchesTile(clip: HelixClip, vodId: string, tile: ClipTile, attemptedAtMs: number): boolean {
  if (clip.vodId !== vodId) return false;
  if (clip.vodOffsetSec === undefined || clip.vodOffsetSec === null || clip.vodOffsetSec !== tile.vodOffsetSec) return false;
  if (clip.durationSec === null || !durationWithinTolerance(clip.durationSec, tile.durationSec)) return false;
  if (!clip.createdAt) return false;
  const createdMs = Date.parse(clip.createdAt);
  if (!Number.isFinite(createdMs)) return false;
  return createdMs >= attemptedAtMs - RECONCILE_CLOCK_SLACK_MS;
}

/** Per-pick clip-media state: ready when every covering clip is `ready`, muted when it overlaps a muted segment. */
export interface ClipPickState {
  startSec: number;
  endSec: number;
  ready: boolean;
  muted: boolean;
  /** The pick's source, canonical form (omitted for the primary `s1`). */
  sourceKey?: string;
}

/** Whether a pick's range overlaps any of the source VOD's muted segments. */
export function pickOverlapsMuted(
  pick: { startSec: number; endSec: number },
  mutedSegments: { offsetSec: number; durationSec: number }[] | null,
): boolean {
  return (mutedSegments ?? []).some((segment) => segment.offsetSec < pick.endSec && segment.offsetSec + segment.durationSec > pick.startSec);
}

/** Compute per-pick readiness and mutedness from the current picks and segment map. */
export function clipPickStates(
  picks: readonly HighlightPick[],
  vodDurationSec: number,
  mutedSegments: { offsetSec: number; durationSec: number }[] | null,
  map: SegmentMap,
): ClipPickState[] {
  const tiles = planTiles(picks, vodDurationSec, "", "");
  return picks.map((pick, index) => {
    const covering = tiles.filter((tile) => tile.picks.includes(index));
    const ready = covering.length > 0 && covering.every((tile) => {
      const record = map.segments[tile.id];
      // A persisted `ready` is only trusted with both identities it needs to
      // be usable media: a clip id and the downloaded local file.
      return record?.state === "ready" && Boolean(record.clipId) && Boolean(record.localFile);
    });
    const muted = pickOverlapsMuted(pick, mutedSegments);
    const sourceKey = canonicalSourceKey(pick.sourceKey);
    return { startSec: pick.startSec, endSec: pick.endSec, ready, muted, ...(sourceKey ? { sourceKey } : {}) };
  });
}

/**
 * One slice of a pick's media, read from one downloaded tile file. `inSec`
 * and `outSec` are offsets into `file`, whose zero on the VOD timeline is the
 * tile clip's actual start (`vodOffsetSec − durationSec`).
 */
export interface MediaRange {
  segmentId: string;
  /** The segment's downloaded file, or null when the segment is not ready. */
  file: string | null;
  /** Start offset inside the file, in seconds. */
  inSec: number;
  /** End offset inside the file, in seconds. */
  outSec: number;
  /** Whether the segment's file has audio. Absent means the pre-#844 shape (audio assumed). */
  hasAudio?: boolean;
}

/** The media plan for one pick: the disjoint slices of tile files that cover it. */
export interface PickMediaPlan {
  /** The pick's index in the selection. */
  index: number;
  startSec: number;
  endSec: number;
  /** The pick's source, canonical form (omitted for the primary `s1`). */
  sourceKey?: string;
  ranges: MediaRange[];
  /** True when every range is backed by a ready segment and its file is present. */
  ready: boolean;
  /** Why the pick cannot be rendered, when it cannot. */
  reason?: string;
}

/**
 * Derive each pick's media plan from the current picks and the durable
 * segment map (#443 CP-6). A pick can span the 2s overlap between adjacent
 * tiles, and its ranges are taken from each tile's UNIQUE coverage: the
 * slices are disjoint and run in VOD order, so no frame is used twice and no
 * part of the pick is missing. A pick is renderable exactly when every range
 * in its plan is backed by a `ready` segment whose downloaded file is present.
 *
 * `filePresent` is injectable so the derivation stays pure in tests; the
 * default checks the real filesystem.
 */
export function planPickMedia(
  picks: readonly HighlightPick[],
  vodDurationSec: number,
  map: SegmentMap,
  filePresent: (file: string) => boolean = (file) => fs.existsSync(file),
): PickMediaPlan[] {
  const tiles = planTiles(picks, vodDurationSec, "", "");
  const epsilon = 1e-6;
  return picks.map((pick, index) => {
    const ranges: MediaRange[] = [];
    let reason = "";
    let next = pick.startSec;
    for (const tile of tiles) {
      const record = map.segments[tile.id];
      // The file's real zero is the clip's actual start. The persisted
      // ffprobe duration wins when the segment recorded one.
      const clipDuration = record?.durationSec ?? tile.durationSec;
      const clipStart = tile.vodOffsetSec - clipDuration;
      const clipEnd = tile.vodOffsetSec;
      if (clipEnd <= pick.startSec || clipStart >= pick.endSec) continue;
      const start = Math.max(pick.startSec, clipStart, next);
      const end = Math.min(pick.endSec, clipEnd);
      if (end <= start + epsilon) continue;
      const file = record?.localFile ?? null;
      ranges.push({
        segmentId: tile.id,
        file,
        inSec: start - clipStart,
        outSec: end - clipStart,
        ...(record?.hasAudio === false ? { hasAudio: false } : {}),
      });
      if (start > next + epsilon && !reason) reason = "The clip media does not cover this moment.";
      next = end;
      const rangeReason = segmentMediaReason(record, file, filePresent);
      if (rangeReason && !reason) reason = rangeReason;
      if (next >= pick.endSec - epsilon) break;
    }
    if (ranges.length === 0 && !reason) reason = "The clip media for this moment is missing.";
    else if (next < pick.endSec - epsilon && !reason) reason = "The clip media does not cover this moment.";
    const ready = ranges.length > 0 && !reason;
    const sourceKey = canonicalSourceKey(pick.sourceKey);
    return {
      index,
      startSec: pick.startSec,
      endSec: pick.endSec,
      ...(sourceKey ? { sourceKey } : {}),
      ranges,
      ready,
      ...(ready ? {} : { reason: reason || "The clip media is not ready yet." }),
    };
  });
}

/** Why one range is not usable media, or "" when it is. */
function segmentMediaReason(
  record: SegmentRecord | undefined,
  file: string | null,
  filePresent: (file: string) => boolean,
): string {
  if (!record) return "The clip media is still being fetched.";
  if (record.state === "failed") return record.reason || "The clip could not be fetched.";
  if (record.state !== "ready") return "The clip media is still being fetched.";
  if (!record.clipId || file === null) return "The clip record is missing its clip reference or downloaded file.";
  if (!filePresent(file)) return "The downloaded clip is missing from this run.";
  return "";
}

/**
 * The readiness refusal every render path uses, so review and render speak
 * with one voice. Each moment names its source (#839): a multi-source
 * compilation must say which stream's media is missing. The optional resolver
 * returns the source's display name from its key; without one the sentence
 * keeps the pre-#839 range-only shape for compatibility.
 */
export function clipReadinessRefusal(
  notReady: readonly { startSec: number; endSec: number; sourceKey?: string }[],
  sourceNameFor?: (sourceKey: string | undefined) => string | undefined,
): string {
  const named = notReady.map((pick) => {
    const range = `${formatClipClock(pick.startSec)}–${formatClipClock(pick.endSec)}`;
    const source = sourceNameFor?.(pick.sourceKey);
    return source ? `${source} · ${range}` : range;
  }).join(", ");
  return `These moments have no clip media yet: ${named}. Review the run again so its clips finish.`;
}

/** Read the segment map. A missing or broken file is an empty map, never a crash. */
export function readSegmentMap(runDir: string): SegmentMap {
  try {
    return parseSegmentMapFromText(fs.readFileSync(path.join(runDir, CLIPS_MAP_FILE), "utf8"));
  } catch {
    return { version: 1, segments: {} };
  }
}

/** Parse a segment map from its serialized text. A missing or broken file is an empty map, never a crash. */
function parseSegmentMapFromText(text: string): SegmentMap {
  try {
    const parsed = JSON.parse(text) as {
      version?: number;
      segments?: unknown;
    };
    if (!parsed || parsed.version !== 1 || !parsed.segments || typeof parsed.segments !== "object" || Array.isArray(parsed.segments)) {
      return { version: 1, segments: {} };
    }
    const segments: Record<string, SegmentRecord> = {};
    for (const [id, value] of Object.entries(parsed.segments as Record<string, unknown>)) {
      const record = parseSegment(value);
      if (record) segments[id] = record;
    }
    return { version: 1, segments };
  } catch {
    return { version: 1, segments: {} };
  }
}

/** Parse a segment map from its on-disk bytes (null = the file does not exist). */
function parseSegmentMapFromBuffer(buffer: Buffer | null): SegmentMap {
  if (buffer === null) return { version: 1, segments: {} };
  return parseSegmentMapFromText(buffer.toString("utf8"));
}

/**
 * Write the segment map through the durable-write pattern, as a lane transform
 * (#773 Minor 3). Every `reason` string is passed through the URL-in-text
 * scrubber before it is serialized, so a provider error echoing a signed
 * download URL never persists it into `clips.json` (defense in depth on top of
 * the Helix layer's token redaction).
 *
 * Merge-on-write: the merge runs INSIDE the lane, at execution time, so it
 * reads the lane-current bytes (every earlier job for the file has landed) —
 * not the file as it stood when `writeSegmentMap` was called. A detached
 * (late-completing) write from an aborted pass can therefore never regress a
 * clip id that a fresher, still-queued write has already persisted.
 *
 * `guard` (optional) is a tombstone check consulted inside the transform: when
 * it returns true the write no-ops entirely, so a discarded run is never
 * recreated by the clips path (#785).
 */
export function writeSegmentMap(runDir: string, map: SegmentMap, guard?: () => boolean): Promise<void> {
  return enqueueDurableTransform(
    path.join(runDir, CLIPS_MAP_FILE),
    (current) => {
      // A discarded run must never be written back into existence (#785): the
      // guard (the job store's tombstone set) is consulted at transform
      // execution time, so a write that resumes after a discard no-ops instead
      // of recreating the run directory tree.
      if (guard?.()) return null;
      const persisted = parseSegmentMapFromBuffer(current);
      const merged = mergePersistedClipIds(persisted, map);
      const sanitized: SegmentMap = {
        version: 1,
        segments: Object.fromEntries(
          Object.entries(merged.segments).map(([id, record]) => [
            id,
            record.reason === undefined ? record : { ...record, reason: redactText(record.reason) },
          ]),
        ),
      };
      return Buffer.from(JSON.stringify(sanitized));
    },
    { missingDirectoryIsBenign: true },
  );
}

/**
 * Fold the lane-current map into an outgoing snapshot, preserving any persisted
 * `clipId` the snapshot lacks. Pure over the two maps, so a stale snapshot
 * cannot drop a durable clip id:
 *
 * - A segment present in both maps keeps the current record when the current
 *   record has a `clipId` the outgoing snapshot lacks (the existing rule).
 * - A segment present only in the current map is preserved when it carries a
 *   `clipId` (a stale snapshot must not drop a durable clip id by omission);
 *   a current-map segment without a `clipId` keeps today's whole-snapshot
 *   semantics (the outgoing snapshot is the whole map, so it is dropped).
 */
function mergePersistedClipIds(persisted: SegmentMap, map: SegmentMap): SegmentMap {
  const segments = { ...map.segments };
  let changed = false;
  for (const [id, outgoing] of Object.entries(segments)) {
    const persistedRecord = persisted.segments[id];
    if (persistedRecord?.clipId !== undefined && outgoing.clipId === undefined) {
      segments[id] = persistedRecord;
      changed = true;
    }
  }
  for (const [id, persistedRecord] of Object.entries(persisted.segments)) {
    if (segments[id] === undefined && persistedRecord.clipId !== undefined) {
      segments[id] = persistedRecord;
      changed = true;
    }
  }
  return changed ? { version: 1, segments } : map;
}

function parseSegment(value: unknown): SegmentRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const state = row.state;
  if (state !== "pending" && state !== "created" && state !== "confirmed" && state !== "ready" && state !== "failed") return null;
  const record: SegmentRecord = { state };
  if (typeof row.clipId === "string") record.clipId = row.clipId;
  if (typeof row.url === "string") record.url = row.url;
  if (typeof row.createAttemptedAtMs === "number" && Number.isFinite(row.createAttemptedAtMs)) record.createAttemptedAtMs = row.createAttemptedAtMs;
  if (typeof row.localFile === "string") record.localFile = row.localFile;
  if (typeof row.durationSec === "number" && Number.isFinite(row.durationSec)) record.durationSec = row.durationSec;
  if (typeof row.width === "number" && Number.isFinite(row.width)) record.width = row.width;
  if (typeof row.height === "number" && Number.isFinite(row.height)) record.height = row.height;
  if (typeof row.fps === "number" && Number.isFinite(row.fps)) record.fps = row.fps;
  if (typeof row.hasAudio === "boolean") record.hasAudio = row.hasAudio;
  if (typeof row.reason === "string") record.reason = row.reason;
  return record;
}

/** Refuse to create clips when the account cannot act as this channel. Returns the editor id. */
export async function resolveClipEditor(provider: ClipsProvider | undefined, broadcasterId: string): Promise<string> {
  if (!provider) throw new Error("The Twitch connection is not available, so clips cannot be created.");
  const tokenUser = await provider.tokenUserId().catch(() => null);
  if (!tokenUser) throw new Error("Log in to Twitch before reviewing, so clips can be created.");
  if (tokenUser !== broadcasterId) throw new Error("The signed-in Twitch account is not this channel, so clips cannot be created.");
  return tokenUser;
}

/**
 * Download one clip's signed URL to a file in the run dir. The URL is used
 * once, in memory, and never persisted. Only https is accepted; redirects are
 * followed manually (at most {@link MAX_DOWNLOAD_REDIRECTS} hops) with the
 * INITIAL url and every hop validated by the same rule: an absolute https URL
 * to a host that is not loopback, link-local, private, or `*.localhost`.
 * Writes to a `.partial` then renames, so a crash never leaves a half-written
 * clip that looks valid.
 *
 * The transfer enforces the segment's window deadline and the step's abort
 * signal at every point: the signal is passed into the fetch itself, a pending
 * `reader.read()` is raced against the signal and a deadline timer (either
 * cancels the reader), and the abort/deadline state is rechecked after the
 * final read before the partial is renamed into place. An aborted or expired
 * transfer deletes its partial file and returns a named failure. A segment can
 * only be marked ready by a transfer that completed inside its window while
 * not aborted.
 */
export async function downloadClipUrl(
  fetchImpl: typeof fetch,
  url: string,
  destFile: string,
  controls: ClipDownloadControls,
): Promise<ClipDownloadResult> {
  const now = controls.now ?? Date.now;
  const initial = validateDownloadUrl(url, "initial");
  if (!initial.ok) {
    return { ok: false, reason: initial.reason, permanent: true };
  }
  const partial = `${destFile}.partial`;
  let currentUrl = initial.url;
  const throwIfInterrupted = (): void => {
    if (controls.signal.aborted) throw new ClipTransferAborted();
    if (controls.isTombstoned?.()) throw new ClipTransferAborted();
    if (now() >= controls.deadlineMs) throw new ClipTransferTimedOut();
  };
  // Race one pending operation (a fetch, a body read) against the abort signal
  // and the window deadline, so neither a pending fetch nor a stalled read can
  // outlive either. Either interrupt also runs `onInterrupt` (abort the fetch
  // controller / cancel the reader). The deadline timer derives from the
  // controls' clock, so an injected fake clock's remaining window is honored.
  //
  // ORDERING REQUIREMENT: `fire` must reject the interrupt promise BEFORE it
  // invokes `onInterrupt`. Cancelling a reader resolves its pending read as
  // `{done:true}`; that resolution is queued ahead of the interrupt rejection,
  // so if the cancel ran first the cancelled operation could win the race and
  // be mistaken for a completed transfer. The post-loop clock recheck is a
  // backstop, not the enforcement.
  const raceWithInterrupt = async <T>(operation: Promise<T>, onInterrupt: () => void): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectInterrupt: (err: Error) => void = () => undefined;
    const interrupt = new Promise<never>((_resolve, reject) => {
      rejectInterrupt = reject;
    });
    interrupt.catch(() => undefined);
    const fire = (err: Error): void => {
      rejectInterrupt(err);
      onInterrupt();
    };
    const onAbort = (): void => fire(new ClipTransferAborted());
    if (controls.signal.aborted) {
      fire(new ClipTransferAborted());
    } else {
      controls.signal.addEventListener("abort", onAbort, { once: true });
    }
    const remainingMs = controls.deadlineMs - now();
    if (Number.isFinite(remainingMs)) {
      if (remainingMs <= 0) {
        fire(new ClipTransferTimedOut());
      } else {
        timer = setTimeout(() => fire(new ClipTransferTimedOut()), Math.min(remainingMs, 2_147_483_647));
      }
    }
    try {
      return await Promise.race([operation, interrupt]);
    } catch (err) {
      if (controls.signal.aborted) throw new ClipTransferAborted();
      if (now() >= controls.deadlineMs) throw new ClipTransferTimedOut();
      throw err;
    } finally {
      controls.signal.removeEventListener("abort", onAbort);
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  try {
    for (let redirects = 0; ; redirects += 1) {
      if (redirects > MAX_DOWNLOAD_REDIRECTS) {
        return { ok: false, reason: "The clip download redirected too many times.", permanent: true };
      }
      throwIfInterrupted();
      const fetchController = new AbortController();
      const forwardAbort = (): void => {
        fetchController.abort();
      };
      if (controls.signal.aborted) {
        fetchController.abort();
      } else {
        controls.signal.addEventListener("abort", forwardAbort, { once: true });
      }
      let response: Response;
      try {
        response = await raceWithInterrupt(
          fetchImpl(currentUrl, { redirect: "manual", signal: fetchController.signal }),
          () => fetchController.abort(),
        );
      } finally {
        controls.signal.removeEventListener("abort", forwardAbort);
      }
      if (response.status >= 300 && response.status < 400) {
        const next = validateDownloadRedirect(response.headers.get("location"));
        if (!next.ok) return { ok: false, reason: next.reason, permanent: true };
        currentUrl = next.url;
        continue;
      }
      if (!response.ok || !response.body) {
        return { ok: false, reason: `The clip download returned HTTP ${response.status}.`, permanent: false };
      }
      // Recheck before creating the destination directory: a discard during the
      // fetch must not let this transfer recreate the run directory tree (#785).
      throwIfInterrupted();
      fs.mkdirSync(path.dirname(destFile), { recursive: true });
      await fs.promises.rm(partial, { force: true });
      const handle = await fs.promises.open(partial, "w");
      try {
        const reader = response.body.getReader();
        for (;;) {
          throwIfInterrupted();
          const step = await raceWithInterrupt(reader.read(), () => {
            void reader.cancel().catch(() => undefined);
          });
          if (step.done) break;
          await handle.write(step.value);
        }
        // Rechecked after the final read, before the rename below: an abort
        // or expiry landing at the end of the stream still fails the transfer
        // and deletes the partial instead of renaming it into place.
        throwIfInterrupted();
      } finally {
        await handle.close();
      }
      throwIfInterrupted();
      await fs.promises.rename(partial, destFile);
      return { ok: true };
    }
  } catch (err) {
    await fs.promises.rm(partial, { force: true }).catch(() => undefined);
    if (err instanceof ClipTransferAborted || controls.signal.aborted) {
      return { ok: false, reason: "The clip download was cancelled.", permanent: false };
    }
    if (err instanceof ClipTransferTimedOut || now() >= controls.deadlineMs) {
      return { ok: false, reason: "The clip download did not finish in time.", permanent: true };
    }
    return { ok: false, reason: "The clip download failed.", permanent: false };
  }
}

/** The most redirect hops `downloadClipUrl` will follow before refusing. */
export const MAX_DOWNLOAD_REDIRECTS = 5;

/** A download attempt's outcome. `permanent` marks a refusal that must not be retried for the full window. */
export type ClipDownloadResult =
  | { ok: true }
  | { ok: false; reason: string; permanent: boolean };

/** The enforcement a download transfer obeys: the step's abort signal and the segment's window deadline. */
export interface ClipDownloadControls {
  /** The step's abort signal. An abort cancels the transfer and deletes the partial. */
  signal: AbortSignal;
  /** The segment's window deadline, as an absolute timestamp. */
  deadlineMs: number;
  /** Clock for deadline checks; defaults to `Date.now`. Tests inject a fake to match the runner's clock. */
  now?: () => number;
  /**
   * Tombstone guard (#785): when it returns true the transfer is cancelled and
   * deletes its partial, so a download completing after a discard never lands a
   * file (and recreates the run directory) inside a discarded run.
   */
  isTombstoned?: () => boolean;
}

class ClipTransferAborted extends Error {}
class ClipTransferTimedOut extends Error {}

/** Validate one redirect hop's `Location` with the same rule as the initial URL. */
function validateDownloadRedirect(location: string | null): { ok: true; url: string } | { ok: false; reason: string } {
  if (!location) return { ok: false, reason: "The clip download redirected without a destination." };
  return validateDownloadUrl(location, "redirect");
}

/**
 * The one download-URL rule, applied to the initial URL and to every redirect
 * hop alike: an absolute https URL whose host is not restricted (see
 * {@link isRestrictedDownloadHost}). The returned `url` is the URL parser's
 * canonical href, so what is validated is exactly what gets fetched.
 */
function validateDownloadUrl(rawUrl: string, kind: "initial" | "redirect"): { ok: true; url: string } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: kind === "initial" ? "The clip download URL is not https." : "The clip download redirected to an invalid URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: kind === "initial" ? "The clip download URL is not https." : "The clip download redirected to a non-https URL." };
  }
  if (isRestrictedDownloadHost(parsed.hostname)) {
    return { ok: false, reason: kind === "initial" ? "The clip download URL points to a private or local address." : "The clip download redirected to a private or local address." };
  }
  return { ok: true, url: parsed.href };
}

/**
 * Whether a download host is restricted: `localhost` or any `*.localhost`
 * name, or an IP literal in 0.0.0.0/8, 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12,
 * 192.168.0.0/16, 169.254.0.0/16, or the IPv6 ranges `::`, `::1`, fe80::/10,
 * fc00::/7, and IPv4-mapped addresses whose embedded IPv4 is restricted. An
 * IPv6 literal that cannot be parsed into hextets is refused, never allowed.
 * Normalization (lowercase, all trailing dots stripped, IPv6 brackets
 * unwrapped) happens before every check, so `127.0.0.1..` and `sub.localhost`
 * are seen for what they are.
 */
function isRestrictedDownloadHost(hostname: string): boolean {
  let host = hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  host = host.replace(/\.+$/, "");
  if (host === "") return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split(".").map((part) => Number(part));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    return isRestrictedIpv4Parts(parts);
  }
  if (ipVersion === 6 || host.includes(":")) {
    const hextets = parseIpv6Hextets(host);
    if (!hextets) return true;
    return isRestrictedIpv6Hextets(hextets);
  }
  return false;
}

/** The restricted IPv4 ranges: 0/8, 127/8, 10/8, 172.16/12, 192.168/16, 169.254/16. */
function isRestrictedIpv4Parts(parts: readonly number[]): boolean {
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 ("this host")
  if (a === 127) return true; // loopback 127.0.0.0/8
  if (a === 10) return true; // private 10/8
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true; // private 172.16/12
  if (a === 192 && b === 168) return true; // private 192.168/16
  if (a === 169 && b === 254) return true; // link-local 169.254/16
  return false;
}

/**
 * Parse an IPv6 literal into its eight hextets, or null when it cannot be
 * parsed. Handles `::` compression and an embedded dotted IPv4 tail
 * (`::ffff:127.0.0.1`), as well as the URL parser's canonical mapped form
 * (`::ffff:7f00:1`).
 */
function parseIpv6Hextets(host: string): number[] | null {
  let text = host;
  if (host.includes(".")) {
    const lastColon = host.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4Parts = host.slice(lastColon + 1).split(".");
    if (v4Parts.length !== 4 || v4Parts.some((part) => !/^\d+$/.test(part))) return null;
    const v4 = v4Parts.map((part) => Number(part));
    if (v4.some((n) => n > 255)) return null;
    text = `${host.slice(0, lastColon + 1)}${((v4[0] as number) << 8) | (v4[1] as number)}:${((v4[2] as number) << 8) | (v4[3] as number)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const piece of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
      out.push(Number.parseInt(piece, 16));
    }
    return out;
  };
  if (halves.length === 1) {
    const groups = parsePart(halves[0] as string);
    return groups !== null && groups.length === 8 ? groups : null;
  }
  const left = parsePart(halves[0] as string);
  const right = parsePart(halves[1] as string);
  if (left === null || right === null) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

/** The restricted IPv6 ranges, judged on the parsed hextets. */
function isRestrictedIpv6Hextets(hextets: readonly number[]): boolean {
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets as [number, number, number, number, number, number, number, number];
  if (hextets.every((h) => h === 0)) return true; // :: unspecified
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 === 1) return true; // ::1 loopback
  if ((h0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local (fe80–febf)
  if ((h0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local (fc00–fdff)
  // IPv4-mapped ::ffff:<ipv4>: judge the embedded address by the IPv4 rules.
  // The URL parser canonicalizes the dotted form to hextets
  // (::ffff:127.0.0.1 → ::ffff:7f00:1), and parseIpv6Hextets folds a dotted
  // tail into the same two hextets, so this one check covers both forms.
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isRestrictedIpv4Parts([h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff]);
  }
  return false;
}
