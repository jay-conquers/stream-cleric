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
 * persisted. Download URLs are consumed once, in memory, by the download
 * helper and are never written to `clips.json` or the manifest.
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { enqueueDurableWrite } from "../../shared/durable-write";
import { redactText } from "../../shared/redact";
import type { HighlightPick } from "../../shared/highlights-selection";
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

export const CLIPS_MAP_FILE = "clips.json";

/** The clips-provider surface the service wires to the broadcaster Helix session. */
export interface ClipsProvider {
  /** The signed-in Twitch account's user id, or null when no session is signed in. Never throws. */
  tokenUserId(): Promise<string | null>;
  createClipFromVod(input: {
    broadcasterId: string;
    editorId: string;
    vodId: string;
    vodOffsetSec: number;
    durationSec: number;
    title: string;
  }): Promise<{ id: string; editUrl: string }>;
  getClipsById(ids: string[]): Promise<HelixClip[]>;
  getClipDownloads(input: { editorId: string; broadcasterId: string; clipIds: string[] }): Promise<ClipDownload[]>;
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
  state: SegmentState;
  /** The downloaded clip's path in the run dir, set once the clip is `ready`. */
  localFile?: string;
  /** The clip's ffprobe-measured duration in seconds, set when `ready`. */
  durationSec?: number;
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

/** `YYYY-MM-DD` from a millisecond timestamp (UTC, matching the VOD's createdAt). */
export function formatYmd(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** `M:SS` on the VOD timeline, for a clip's padded fetch range. */
export function formatClipClock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The clip title (Jay's ruling): `<name> highlight · <date> · <range>`. */
export function clipTitle(name: string, dateYmd: string, rangeStartSec: number, rangeEndSec: number): string {
  return `${name} highlight · ${dateYmd} · ${formatClipClock(rangeStartSec)}–${formatClipClock(rangeEndSec)}`;
}

/**
 * Segment the picks into tiles and clips.
 *
 * - Each pick's fetch span is `[start - PAD, end + PAD]` clamped to the VOD.
 * - Overlapping or adjacent padded spans merge.
 * - Each merged span tiles into tiles of at most `CLIP_TILE_MAX_SEC` of unique
 *   coverage, with `CLIP_TILE_OVERLAP_SEC` of overlap between adjacent tiles.
 * - One clip per tile: `vod_offset` is the tile's end plus the pad, and the
 *   requested duration is `min(CLIP_MAX_SEC, tile length + 2·PAD)`.
 *
 * INVARIANT: every pick is fully covered by the union of its tiles' clips;
 * slop lands only in the pads at the span extremes, never inside a pick. A
 * full-size tile's clip caps at 60s and so drops its leading pad; that pad is
 * always covered by the previous tile's trailing pad (the 2s overlap plus 5s
 * of pad), and the first tile's dropped leading pad is exactly the span's
 * leading pad. The last (partial) tile is always fully covered by its own
 * clip because a short tile's duration is `length + 2·PAD ≤ 60`.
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
      const durationSec = Math.min(CLIP_MAX_SEC, end - cursor + 2 * CLIP_PAD_SEC);
      const vodOffsetSec = Math.round(end + CLIP_PAD_SEC);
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
        title: clipTitle(name, dateYmd, cursor - CLIP_PAD_SEC, end + CLIP_PAD_SEC),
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

/** Per-pick clip-media state: ready when every covering clip is `ready`, muted when it overlaps a muted segment. */
export interface ClipPickState {
  startSec: number;
  endSec: number;
  ready: boolean;
  muted: boolean;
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
    const ready = covering.length > 0 && covering.every((tile) => map.segments[tile.id]?.state === "ready");
    const muted = (mutedSegments ?? []).some((segment) => segment.offsetSec < pick.endSec && segment.offsetSec + segment.durationSec > pick.startSec);
    return { startSec: pick.startSec, endSec: pick.endSec, ready, muted };
  });
}

/** Read the segment map. A missing or broken file is an empty map, never a crash. */
export function readSegmentMap(runDir: string): SegmentMap {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(runDir, CLIPS_MAP_FILE), "utf8")) as {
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

/**
 * Write the segment map through the durable-write pattern. Every `reason`
 * string is passed through the URL-in-text scrubber before it is serialized,
 * so a provider error echoing a signed download URL never persists it into
 * `clips.json` (defense in depth on top of the Helix layer's token redaction).
 */
export function writeSegmentMap(runDir: string, map: SegmentMap): Promise<void> {
  const sanitized: SegmentMap = {
    version: 1,
    segments: Object.fromEntries(
      Object.entries(map.segments).map(([id, record]) => [
        id,
        record.reason === undefined ? record : { ...record, reason: redactText(record.reason) },
      ]),
    ),
  };
  return enqueueDurableWrite(path.join(runDir, CLIPS_MAP_FILE), Buffer.from(JSON.stringify(sanitized)));
}

function parseSegment(value: unknown): SegmentRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const state = row.state;
  if (state !== "pending" && state !== "created" && state !== "confirmed" && state !== "ready" && state !== "failed") return null;
  const record: SegmentRecord = { state };
  if (typeof row.clipId === "string") record.clipId = row.clipId;
  if (typeof row.localFile === "string") record.localFile = row.localFile;
  if (typeof row.durationSec === "number" && Number.isFinite(row.durationSec)) record.durationSec = row.durationSec;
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
 * followed manually (at most {@link MAX_DOWNLOAD_REDIRECTS} hops) with every
 * hop validated as an absolute https URL to a host that is not loopback,
 * link-local, or a private IP literal. Writes to a `.partial` then renames, so
 * a crash never leaves a half-written clip that looks valid.
 *
 * The transfer enforces the segment's window deadline and the step's abort
 * signal between every chunk: a transfer that overruns the deadline, or is
 * aborted, deletes its partial file and returns a named failure. A segment can
 * only be marked ready by a transfer that completed inside its window while
 * not aborted.
 */
export async function downloadClipUrl(
  fetchImpl: typeof fetch,
  url: string,
  destFile: string,
  controls: ClipDownloadControls,
): Promise<ClipDownloadResult> {
  if (!url.toLowerCase().startsWith("https://")) {
    return { ok: false, reason: "The clip download URL is not https.", permanent: true };
  }
  const now = controls.now ?? Date.now;
  const partial = `${destFile}.partial`;
  let currentUrl = url;
  try {
    for (let redirects = 0; ; redirects += 1) {
      if (redirects > MAX_DOWNLOAD_REDIRECTS) {
        return { ok: false, reason: "The clip download redirected too many times.", permanent: true };
      }
      if (controls.signal.aborted) {
        return { ok: false, reason: "The clip download was cancelled.", permanent: false };
      }
      if (now() >= controls.deadlineMs) {
        return { ok: false, reason: "The clip download did not finish in time.", permanent: true };
      }
      const response = await fetchImpl(currentUrl, { redirect: "manual" });
      if (response.status >= 300 && response.status < 400) {
        const next = validateDownloadRedirect(response.headers.get("location"));
        if (!next.ok) return { ok: false, reason: next.reason, permanent: true };
        currentUrl = next.url;
        continue;
      }
      if (!response.ok || !response.body) {
        return { ok: false, reason: `The clip download returned HTTP ${response.status}.`, permanent: false };
      }
      fs.mkdirSync(path.dirname(destFile), { recursive: true });
      await fs.promises.rm(partial, { force: true });
      const handle = await fs.promises.open(partial, "w");
      try {
        const reader = response.body.getReader();
        for (;;) {
          if (controls.signal.aborted) {
            await reader.cancel().catch(() => undefined);
            throw new ClipTransferAborted();
          }
          if (now() >= controls.deadlineMs) {
            await reader.cancel().catch(() => undefined);
            throw new ClipTransferTimedOut();
          }
          const step = await reader.read();
          if (step.done) break;
          await handle.write(step.value);
        }
      } finally {
        await handle.close();
      }
      await fs.promises.rename(partial, destFile);
      return { ok: true };
    }
  } catch (err) {
    await fs.promises.rm(partial, { force: true }).catch(() => undefined);
    if (err instanceof ClipTransferAborted) {
      return { ok: false, reason: "The clip download was cancelled.", permanent: false };
    }
    if (err instanceof ClipTransferTimedOut) {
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
}

class ClipTransferAborted extends Error {}
class ClipTransferTimedOut extends Error {}

/** Validate one redirect hop's `Location`: absolute https, to a non-local/non-private host. */
function validateDownloadRedirect(location: string | null): { ok: true; url: string } | { ok: false; reason: string } {
  if (!location) return { ok: false, reason: "The clip download redirected without a destination." };
  let parsed: URL;
  try {
    parsed = new URL(location);
  } catch {
    return { ok: false, reason: "The clip download redirected to an invalid URL." };
  }
  if (parsed.protocol !== "https:") return { ok: false, reason: "The clip download redirected to a non-https URL." };
  if (isRestrictedDownloadHost(parsed.hostname)) {
    return { ok: false, reason: "The clip download redirected to a private or local address." };
  }
  return { ok: true, url: parsed.href };
}

/** Loopback, link-local, or private-IP-literal hosts a clip download must not be redirected to. */
function isRestrictedDownloadHost(hostname: string): boolean {
  let host = hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  host = host.replace(/\.$/, "");
  if (host === "localhost") return true;
  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split(".").map((part) => Number(part));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b] = parts;
    if (a === 127) return true; // loopback 127.0.0.0/8
    if (a === 10) return true; // private 10/8
    if (a === 172 && b >= 16 && b <= 31) return true; // private 172.16/12
    if (a === 192 && b === 168) return true; // private 192.168/16
    if (a === 169 && b === 254) return true; // link-local 169.254/16
    return false;
  }
  if (ipVersion === 6) {
    if (host === "::1") return true; // loopback
    // link-local fe80::/10 (first hextet fe80–febf)
    return host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb");
  }
  return false;
}
