/**
 * Cantrip pool sync: the shared vocabulary (Phase 5, Wave 5.6).
 *
 * The pool is a local shelf of saved moments. Pool sync mirrors each entry's
 * path-free metadata to Cantrip, lets the streamer explicitly keep an entry's
 * media on the Cantrip shelf, and reports each entry's shelf and the account's
 * quota back to the pool view.
 *
 * Everything in this module is pure. It holds the wire shapes the desktop and
 * the sync ledger share, the path-free metadata builder, the shelf vocabulary,
 * the quota line, and the kept-claim matching rule. No local path, platform
 * credential, or model key has a slot here.
 */

import type { JobSource } from "./highlights";

/** The media fingerprint, the same discipline as job bundles. */
export interface CantripPoolFingerprint {
  sizeBytes: number;
  /** Hex sha256 of the media bytes. */
  probeHash: string;
  durationSec: number;
}

/**
 * The wire form of a pool entry's source. A file recording is identified only
 * by its fingerprint (when one has been taken); a Twitch VOD by its id and
 * duration. A local path is never representable.
 */
export type CantripPoolSourceMetadata =
  | { kind: "file"; fingerprint: CantripPoolFingerprint | null }
  | { kind: "twitch-vod"; vodId: string; durationSec: number };

/** One entry's path-free sync metadata. */
export interface CantripPoolMetadata {
  label: string;
  source: CantripPoolSourceMetadata;
  startSec: number;
  endSec: number;
  /** The proposal's one-line reason, when one was saved. */
  reason?: string;
  /** A short excerpt of the pick's transcript, when one was saved. */
  transcriptExcerpt?: string;
  collectionIds: string[];
  /** ISO 8601, stamped from the entry's createdAt. */
  createdAt: string;
}

/** A pool entry as Cantrip's `/pool` view reports it. */
export interface CantripPoolEntryView {
  id: string;
  entryRef: string;
  metadata: Record<string, unknown>;
  shelf: "local" | "cantrip";
  sizeBytes: number;
  fingerprint: CantripPoolFingerprint | null;
  /** What the server actually granted: `cantrip` only for verified media. */
  claimedShelf: "local" | "cantrip";
  createdAt: string;
  updatedAt: string;
}

/** The account's Cantrip-shelf quota. Quota counts Cantrip-shelf bytes only. */
export interface CantripPoolQuota {
  usedBytes: number;
  limitBytes: number;
  tier: string | null;
}

/** `GET /pool` and the sync/keep responses: the full resulting pool view. */
export interface CantripPoolView {
  entries: CantripPoolEntryView[];
  quota: CantripPoolQuota;
}

/** One entry pushed by `POST /pool/sync`. */
export interface CantripPoolSyncEntry {
  entryRef: string;
  metadata: CantripPoolMetadata;
  shelf?: "local" | "cantrip";
  /** The completed hosted job whose artifacts may be adopted in place. */
  jobId?: string;
}

/** The exact body `POST /pool/sync` accepts. */
export interface CantripPoolSyncInput {
  entries: CantripPoolSyncEntry[];
  deletedEntryRefs: string[];
}

/** The exact body `POST /pool/keep` accepts. */
export interface CantripPoolKeepInput {
  entryRef: string;
  metadata: CantripPoolMetadata;
  fingerprint: CantripPoolFingerprint;
  sizeBytes: number;
  sha256: string;
}

/** `POST /pool/keep` → the presigned PUT. Quota is pre-checked server-side. */
export interface CantripPoolKeepTarget {
  uploadUrl: string;
  objectKey: string;
}

/** The desktop's result of one explicit keep. */
export interface CantripPoolKeepResult {
  entryRef: string;
  shelf: PoolShelf;
  fingerprint: CantripPoolFingerprint;
  alreadyKept: boolean;
}

/** The desktop shelf vocabulary the pool view shows. */
export type PoolShelf = "pc" | "cantrip" | "both";

export const POOL_SHELF_LABELS: Record<PoolShelf, string> = {
  pc: "This PC",
  cantrip: "Cantrip",
  both: "Both",
};

/**
 * The shelf an entry shows from local presence plus the ledger's server truth.
 * A Cantrip copy with no local media still shows Cantrip — that is the point
 * of the shelf. A server `local` shelf (metadata only / claimed) is not a
 * Cantrip copy.
 */
export function poolShelf(localMediaPresent: boolean, serverShelf: "local" | "cantrip" | null): PoolShelf {
  const onCantrip = serverShelf === "cantrip";
  if (onCantrip && localMediaPresent) return "both";
  if (onCantrip) return "cantrip";
  return "pc";
}

/**
 * The quota line "Pool on Cantrip: X of Y GB". Hidden when the install is not
 * linked (or no quota has been read yet). GB is binary (1024³), the same unit
 * the app's own byte formatting uses.
 */
export function poolQuotaLine(quota: CantripPoolQuota | null, linked: boolean): string | null {
  if (!linked || !quota) return null;
  const gib = 1024 * 1024 * 1024;
  const used = Math.max(0, quota.usedBytes) / gib;
  const limit = Math.max(0, quota.limitBytes) / gib;
  const usedText = used.toFixed(1);
  const limitText = Number.isInteger(limit) ? String(limit) : limit.toFixed(1);
  return `Pool on Cantrip: ${usedText} of ${limitText} GB`;
}

/**
 * Build one entry's path-free sync metadata from its local snapshot. The
 * caller supplies the fingerprint already recorded in the ledger (or null);
 * this function never reads the filesystem and never sees a path.
 */
export function poolEntryMetadata(
  entry: {
    createdAt: number;
    origin: {
      runLabel: string;
      source: JobSource;
      startSec: number;
      endSec: number;
      reason?: string;
      transcript?: string;
    };
    collectionIds: string[];
  },
  fingerprint: CantripPoolFingerprint | null,
): CantripPoolMetadata {
  const source = entry.origin.source;
  const metadata: CantripPoolMetadata = {
    label: entry.origin.runLabel,
    source: source.kind === "twitch-vod"
      ? { kind: "twitch-vod", vodId: source.vodId, durationSec: source.vodDurationSec }
      : { kind: "file", fingerprint: fingerprint ? { ...fingerprint } : null },
    startSec: entry.origin.startSec,
    endSec: entry.origin.endSec,
    collectionIds: [...entry.collectionIds],
    createdAt: new Date(entry.createdAt).toISOString(),
  };
  if (entry.origin.reason) metadata.reason = entry.origin.reason;
  const excerpt = transcriptExcerpt(entry.origin.transcript);
  if (excerpt) metadata.transcriptExcerpt = excerpt;
  return metadata;
}

/** A bounded, single-line excerpt: the transcript never crosses whole. */
export function transcriptExcerpt(transcript: string | undefined, maxLength = 280): string {
  if (!transcript) return "";
  const line = transcript.replace(/\s+/g, " ").trim();
  if (line.length <= maxLength) return line;
  return `${line.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

/** One ledger record's server truth, used for claims. */
export interface CantripKeptRecord {
  entryRef: string;
  shelf: "local" | "cantrip";
  fingerprint: CantripPoolFingerprint | null;
  vodId: string | null;
}

export interface KeptClaimSource {
  key: string;
  source: JobSource;
}

/**
 * The kept-claim matching rule (Wave 5.6):
 *
 *  - Only ledger records whose server shelf is `cantrip` (verified media at
 *    keep/complete or a verified adoption) may claim. A local shelf never does.
 *  - A file source claims when the prep fingerprint equals a verified kept
 *    record's fingerprint field for field (size, sha256, duration).
 *  - A twitch-vod source claims when its vodId equals a verified kept record's
 *    vodId.
 *
 * The server re-verifies every claim; a rejected claim is named by preflight as
 * `keptClaimRejected` and simply quotes full.
 */
export function computeKeptKeys(
  sources: readonly KeptClaimSource[],
  fingerprints: ReadonlyMap<string, CantripPoolFingerprint>,
  records: readonly CantripKeptRecord[],
): Set<string> {
  const verified = records.filter((record) => record.shelf === "cantrip");
  const keys = new Set<string>();
  for (const source of sources) {
    if (source.source.kind === "twitch-vod") {
      const vodId = source.source.vodId;
      if (verified.some((record) => record.vodId !== null && record.vodId === vodId)) keys.add(source.key);
      continue;
    }
    const fingerprint = fingerprints.get(source.key);
    if (!fingerprint) continue;
    if (verified.some((record) => record.fingerprint !== null && sameFingerprint(record.fingerprint, fingerprint))) keys.add(source.key);
  }
  return keys;
}

/** Exact fingerprint identity. */
export function sameFingerprint(a: CantripPoolFingerprint, b: CantripPoolFingerprint): boolean {
  return a.sizeBytes === b.sizeBytes && a.probeHash === b.probeHash && a.durationSec === b.durationSec;
}

/** The ledger record a source claims against, for a VOD entry's vodId. */
export function vodIdOf(source: JobSource): string | null {
  return source.kind === "twitch-vod" ? source.vodId : null;
}
