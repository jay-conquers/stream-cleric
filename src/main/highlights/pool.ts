/**
 * The compilation pool store (#753 Batch MS-3, design §4.1).
 *
 * The pool is the persistent shelf a streamer saves picks into. The index is
 * one private file at `<highlightsRoot>/pool/pool.json` — the service is its
 * only writer — and copied clip media lives under
 * `<highlightsRoot>/pool/media/<poolId>/`. A missing or corrupt index reads as
 * an empty pool, never as a crash.
 *
 * Session pins are kept in the index (§4.1/§8.3): an entry whose origin source
 * is a Twitch VOD pins the session `String(source.sessionStartedAtMs)` for as
 * long as the entry lives, so the session prune never removes a session a pool
 * entry still needs.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { JobSource } from "../../shared/highlights";
import type { PoolCollection, PoolEntry } from "../../shared/highlights-pool";
import { readJson, tightenFile, writePrivateJson } from "../../shared/private-file";
import { jsonObject } from "../../shared/record";
import { highlightsRoot } from "./job-store";
import { canonicalRecordingPath } from "./source";

const INDEX_VERSION = 1;

export interface HighlightsPoolStoreOptions {
  configDir: string;
  now?: () => number;
}

interface PoolIndex {
  version: 1;
  entries: PoolEntry[];
  collections: PoolCollection[];
  sessionPins: Record<string, number>;
}

export class HighlightsPoolStore {
  /** The pool index file, read fresh by the auto-delete sweep. */
  readonly indexPath: string;
  /** The copied-media root: `<highlightsRoot>/pool/media`. */
  readonly mediaRoot: string;
  private readonly clock: () => number;
  private entries: PoolEntry[] = [];
  private collections: PoolCollection[] = [];
  private sessionPins: Record<string, number> = {};

  constructor(options: HighlightsPoolStoreOptions) {
    this.indexPath = path.join(highlightsRoot(options.configDir), "pool", "pool.json");
    this.mediaRoot = path.join(highlightsRoot(options.configDir), "pool", "media");
    this.clock = options.now ?? Date.now;
    const loaded = readIndex(readJson(this.indexPath));
    this.entries = loaded.entries;
    this.collections = loaded.collections;
    this.sessionPins = loaded.sessionPins;
    tightenFile(this.indexPath);
  }

  /** Every entry and collection, each a copy. */
  list(): { entries: PoolEntry[]; collections: PoolCollection[] } {
    return {
      entries: this.entries.map(cloneEntry),
      collections: this.collections.map((collection) => ({ ...collection })),
    };
  }

  /** The live entries saved from one run, in order. */
  entriesForRun(runId: string): PoolEntry[] {
    return this.entries.filter((entry) => entry.origin.runId === runId).map(cloneEntry);
  }

  /** Add entries (their poolIds already set), pinning any Twitch VOD session. */
  async addEntries(entries: PoolEntry[]): Promise<void> {
    for (const entry of entries) {
      this.entries.push(cloneEntry(entry));
      if (entry.origin.source.kind === "twitch-vod") {
        this.bumpPin(String(entry.origin.source.sessionStartedAtMs), 1);
      }
    }
    await this.save();
  }

  /** Remove one entry: unpin its session and delete its copied media. */
  async removeEntry(poolId: string): Promise<void> {
    const removed = this.entries.find((entry) => entry.poolId === poolId);
    this.entries = this.entries.filter((entry) => entry.poolId !== poolId);
    if (removed?.origin.source.kind === "twitch-vod") {
      this.bumpPin(String(removed.origin.source.sessionStartedAtMs), -1);
    }
    this.removeMediaDir(poolId);
    await this.save();
  }

  /** Remove every entry saved from a run (re-save replacement or a discard's pool removal). */
  async removeEntriesForRun(runId: string): Promise<void> {
    const removed = this.entries.filter((entry) => entry.origin.runId === runId);
    this.entries = this.entries.filter((entry) => entry.origin.runId !== runId);
    for (const entry of removed) {
      if (entry.origin.source.kind === "twitch-vod") {
        this.bumpPin(String(entry.origin.source.sessionStartedAtMs), -1);
      }
      this.removeMediaDir(entry.poolId);
    }
    await this.save();
  }

  /**
   * Remove exactly the entries with these pool ids (#T4-S3 rollback). A save
   * that was overtaken by a discard rolls back the entries it just added
   * without touching entries saved before the discard.
   */
  async removeEntriesByIds(poolIds: readonly string[]): Promise<void> {
    const ids = new Set(poolIds);
    const removed = this.entries.filter((entry) => ids.has(entry.poolId));
    if (removed.length === 0) return;
    this.entries = this.entries.filter((entry) => !ids.has(entry.poolId));
    for (const entry of removed) {
      if (entry.origin.source.kind === "twitch-vod") {
        this.bumpPin(String(entry.origin.source.sessionStartedAtMs), -1);
      }
      this.removeMediaDir(entry.poolId);
    }
    await this.save();
  }

  /** Delete copied media for pool ids whose entries never landed (a save rolled back before the index write). */
  discardCopiedMedia(poolIds: readonly string[]): void {
    for (const poolId of poolIds) this.removeMediaDir(poolId);
  }

  /**
   * Atomically replace a run's entries (#788): swap the run's entries in
   * memory, write the index ONCE, and delete the replaced entries' media only
   * AFTER the new index has landed. A crash before the write leaves the old
   * index and old media intact (the new entries' already-copied media under
   * fresh pool ids is harmless orphans); a crash after leaves the new save
   * durable.
   */
  async replaceEntriesForRun(runId: string, entries: PoolEntry[]): Promise<void> {
    const replaced = this.entries.filter((entry) => entry.origin.runId === runId);
    this.entries = this.entries.filter((entry) => entry.origin.runId !== runId);
    for (const entry of replaced) {
      if (entry.origin.source.kind === "twitch-vod") {
        this.bumpPin(String(entry.origin.source.sessionStartedAtMs), -1);
      }
    }
    for (const entry of entries) {
      this.entries.push(cloneEntry(entry));
      if (entry.origin.source.kind === "twitch-vod") {
        this.bumpPin(String(entry.origin.source.sessionStartedAtMs), 1);
      }
    }
    await this.save();
    for (const entry of replaced) {
      this.removeMediaDir(entry.poolId);
    }
  }

  /** Create a named collection. */
  async createCollection(name: string): Promise<PoolCollection> {
    const collection: PoolCollection = { collectionId: randomUUID(), name, createdAt: this.clock() };
    this.collections.push(collection);
    await this.save();
    return { ...collection };
  }

  /** Rename a collection. A missing id is a no-op. */
  async renameCollection(collectionId: string, name: string): Promise<void> {
    const collection = this.collections.find((item) => item.collectionId === collectionId);
    if (!collection) return;
    collection.name = name;
    await this.save();
  }

  /** Delete a collection, untagging its entries. Media is untouched. */
  async deleteCollection(collectionId: string): Promise<void> {
    this.collections = this.collections.filter((item) => item.collectionId !== collectionId);
    for (const entry of this.entries) {
      entry.collectionIds = entry.collectionIds.filter((id) => id !== collectionId);
    }
    await this.save();
  }

  /** Set one entry's collection tags. A missing id is a no-op. */
  async setEntryCollections(poolId: string, collectionIds: string[]): Promise<void> {
    const entry = this.entries.find((item) => item.poolId === poolId);
    if (!entry) return;
    entry.collectionIds = [...collectionIds];
    await this.save();
  }

  /** Land the copied tiles for a batch of awaiting entries, in one index write (§4.2). */
  async updateEntryTiles(updates: { poolId: string; tiles: NonNullable<PoolEntry["tiles"]> }[]): Promise<void> {
    let changed = false;
    for (const update of updates) {
      const entry = this.entries.find((item) => item.poolId === update.poolId);
      if (entry) {
        entry.tiles = update.tiles;
        changed = true;
      }
    }
    if (changed) await this.save();
  }

  /** Record a file entry's self-contained copy (§4.2). A missing id is a no-op. */
  async setEntryMediaFile(poolId: string, mediaFile: string): Promise<void> {
    const entry = this.entries.find((item) => item.poolId === poolId);
    if (!entry) return;
    entry.mediaFile = mediaFile;
    await this.save();
  }

  /** Whether a session is pinned by any live pool entry. */
  isSessionPinned(sessionId: string): boolean {
    return (this.sessionPins[sessionId] ?? 0) > 0;
  }

  /** The recording paths referenced by live reference-style file entries (used by §4's sweep protection). */
  protectedRecordingPaths(): Set<string> {
    const paths = new Set<string>();
    for (const entry of this.entries) {
      // A self-contained entry's media was copied into the pool, so its origin
      // recording is free to be deleted (#821). Only an entry that still points
      // at the recording protects it.
      if (entry.mediaFile) continue;
      if (entry.origin.source.kind === "file" && entry.origin.source.path) {
        paths.add(canonicalRecordingPath(entry.origin.source.path));
      }
    }
    return paths;
  }

  /**
   * Copy a ready plan's tile files into `pool/media/<poolId>/`, crash-atomically:
   * copy into a staging directory, then swap it into place with renames. The
   * live media dir is never touched until the staging copy has fully succeeded,
   * so a failed or crashed re-copy leaves the pre-existing media intact (#786).
   */
  async copyTileFiles(poolId: string, files: { from: string; to: string }[]): Promise<void> {
    const mediaDir = path.join(this.mediaRoot, poolId);
    const staging = path.join(this.mediaRoot, `.staging-${poolId}`);
    const movedAside = path.join(this.mediaRoot, `.old-${poolId}`);
    // Clear any leftover staging/old dirs from a prior crash, then stage the
    // replacement fully. A failure here leaves the live media dir untouched.
    await fs.promises.rm(staging, { recursive: true, force: true });
    await fs.promises.rm(movedAside, { recursive: true, force: true });
    await fs.promises.mkdir(staging, { recursive: true });
    for (const file of files) {
      await fs.promises.copyFile(file.from, path.join(staging, file.to));
    }
    // Swap with renames: move the live dir aside, bring staging in, then delete
    // the moved-aside copy. A crash before the first rename leaves the old media
    // in place (staging is orphaned); a crash after the second leaves the new
    // media in place (the moved-aside copy is orphaned). Nothing lands half-copied.
    let hadOld = false;
    try {
      await fs.promises.rename(mediaDir, movedAside);
      hadOld = true;
    } catch (err) {
      // No existing media dir is the normal first-copy case, not a failure.
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    }
    await fs.promises.rename(staging, mediaDir);
    if (hadOld) await fs.promises.rm(movedAside, { recursive: true, force: true });
  }

  private bumpPin(sessionId: string, delta: number): void {
    const next = (this.sessionPins[sessionId] ?? 0) + delta;
    if (next <= 0) delete this.sessionPins[sessionId];
    else this.sessionPins[sessionId] = next;
  }

  private removeMediaDir(poolId: string): void {
    try {
      fs.rmSync(path.join(this.mediaRoot, poolId), { recursive: true, force: true });
    } catch {
      // Best-effort: a failed delete leaves an orphan media dir, never a crash.
    }
  }

  private save(): Promise<void> {
    const index: PoolIndex = { version: INDEX_VERSION, entries: this.entries, collections: this.collections, sessionPins: this.sessionPins };
    // A failed write rejects, so the caller surfaces it as a failed operation
    // instead of a false success (#790). In-memory state is left ahead of disk
    // on a failed save: the store's disk index is authoritative on next launch,
    // and this failure is reported rather than silently pretending it saved.
    return writePrivateJson(this.indexPath, index);
  }
}

/**
 * The recording paths the pool index protects, read fresh from disk at sweep
 * start (§4).
 *
 * Fails CLOSED (#776): a missing index file is a known empty pool, but an
 * index that exists and cannot be read or parsed — or that has the wrong
 * version, a non-array `entries`, or any malformed entry row — is an UNKNOWN
 * pool state. The sweep must not treat that as "nothing is protected".
 */
export type ProtectedRecordingPathsResult =
  | { ok: true; paths: Set<string> }
  | { ok: false };

export function readProtectedRecordingPaths(indexPath: string): ProtectedRecordingPathsResult {
  let text: string;
  try {
    text = fs.readFileSync(indexPath, "utf8");
  } catch (error) {
    // A missing index means the pool was never used: a known empty pool.
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { ok: true, paths: new Set<string>() };
    return { ok: false };
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  const row = jsonObject(input);
  if (!row || row.version !== INDEX_VERSION || !Array.isArray(row.entries)) return { ok: false };
  const paths = new Set<string>();
  for (const item of row.entries) {
    const entry = storedEntry(item);
    if (!entry) return { ok: false };
    // A self-contained entry keeps its own copied media, so its origin
    // recording is not protected (#821). Only a reference-style file entry
    // points at the recording the sweep could delete.
    if (entry.mediaFile) continue;
    if (entry.origin.source.kind === "file" && entry.origin.source.path) {
      paths.add(canonicalRecordingPath(entry.origin.source.path));
    }
  }
  return { ok: true, paths };
}

function cloneEntry(entry: PoolEntry): PoolEntry {
  return JSON.parse(JSON.stringify(entry)) as PoolEntry;
}

function readIndex(input: unknown): PoolIndex {
  const row = jsonObject(input);
  if (!row || row.version !== INDEX_VERSION) return { version: 1, entries: [], collections: [], sessionPins: {} };
  const entries: PoolEntry[] = [];
  if (Array.isArray(row.entries)) {
    for (const item of row.entries) {
      const entry = storedEntry(item);
      if (entry) entries.push(entry);
    }
  }
  // Repair on load (#857): a poolId is the entry's identity and its media
  // folder's name, so a duplicate left by a corrupt index is given a fresh id
  // (the first occurrence keeps the one on disk).
  const seenIds = new Set<string>();
  for (const entry of entries) {
    if (seenIds.has(entry.poolId)) entry.poolId = randomUUID();
    seenIds.add(entry.poolId);
  }
  const collections: PoolCollection[] = [];
  if (Array.isArray(row.collections)) {
    for (const item of row.collections) {
      const collection = storedCollection(item);
      if (collection) collections.push(collection);
    }
  }
  // Repair on load (#857): pins are derived from the live entries, so a pin
  // whose entry is gone (or whose count drifted) is re-established here rather
  // than keeping a session alive forever.
  const sessionPins: Record<string, number> = {};
  for (const entry of entries) {
    if (entry.origin.source.kind !== "twitch-vod") continue;
    const sessionId = String(entry.origin.source.sessionStartedAtMs);
    sessionPins[sessionId] = (sessionPins[sessionId] ?? 0) + 1;
  }
  return { version: 1, entries, collections, sessionPins };
}

function storedCollection(input: unknown): PoolCollection | null {
  const row = jsonObject(input);
  if (!row) return null;
  if (typeof row.collectionId !== "string" || !row.collectionId) return null;
  if (typeof row.name !== "string") return null;
  const createdAt = finiteTime(row.createdAt);
  if (createdAt === null) return null;
  return { collectionId: row.collectionId, name: row.name, createdAt };
}

function storedEntry(input: unknown): PoolEntry | null {
  const row = jsonObject(input);
  if (!row) return null;
  if (typeof row.poolId !== "string" || !row.poolId) return null;
  const createdAt = finiteTime(row.createdAt);
  if (createdAt === null) return null;
  const origin = jsonObject(row.origin);
  if (!origin) return null;
  if (typeof origin.runId !== "string" || !origin.runId) return null;
  if (typeof origin.runLabel !== "string") return null;
  const source = storedSource(jsonObject(origin.source));
  if (!source) return null;
  const startSec = finiteNumber(origin.startSec);
  const endSec = finiteNumber(origin.endSec);
  if (startSec === null || endSec === null || endSec <= startSec) return null;
  const entry: PoolEntry = {
    poolId: row.poolId,
    createdAt,
    origin: {
      runId: origin.runId,
      runLabel: origin.runLabel,
      source,
      startSec,
      endSec,
    },
    collectionIds: stringList(row.collectionIds) ?? [],
  };
  if (typeof origin.reason === "string") entry.origin.reason = origin.reason;
  if (typeof origin.transcript === "string") entry.origin.transcript = origin.transcript;
  const clipRefs = storedClipRefs(origin.clipRefs);
  if (clipRefs && clipRefs.length > 0) entry.origin.clipRefs = clipRefs;
  if (typeof row.mediaFile === "string" && row.mediaFile) entry.mediaFile = row.mediaFile;
  const tiles = storedTiles(row.tiles);
  if (tiles && tiles.length > 0) entry.tiles = tiles;
  return entry;
}

function storedSource(input: Record<string, unknown> | null): JobSource | null {
  if (!input) return null;
  if (input.kind === "file") {
    if (typeof input.path !== "string") return null;
    const startMs = finiteNumber(input.startMs);
    if (startMs === null) return null;
    return { kind: "file", path: input.path, startMs };
  }
  if (input.kind === "twitch-vod") {
    if (typeof input.vodId !== "string" || !input.vodId) return null;
    if (typeof input.broadcasterId !== "string" || !input.broadcasterId) return null;
    const sessionStartedAtMs = finiteNumber(input.sessionStartedAtMs);
    const vodCreatedAtMs = finiteNumber(input.vodCreatedAtMs);
    const vodDurationSec = finiteNumber(input.vodDurationSec);
    if (sessionStartedAtMs === null || vodCreatedAtMs === null || vodDurationSec === null) return null;
    const mutedSegments = storedMutedSegments(input.mutedSegments);
    return {
      kind: "twitch-vod",
      vodId: input.vodId,
      broadcasterId: input.broadcasterId,
      sessionStartedAtMs,
      vodCreatedAtMs,
      vodDurationSec,
      mutedSegments,
      ...(typeof input.title === "string" && input.title ? { title: input.title } : {}),
    };
  }
  return null;
}

function storedMutedSegments(value: unknown): { offsetSec: number; durationSec: number }[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return null;
  const out: { offsetSec: number; durationSec: number }[] = [];
  for (const item of value) {
    const segment = jsonObject(item);
    const offsetSec = finiteNumber(segment?.offsetSec);
    const durationSec = finiteNumber(segment?.durationSec);
    if (offsetSec === null || durationSec === null) return null;
    out.push({ offsetSec, durationSec });
  }
  return out;
}

function storedClipRefs(value: unknown): { clipId: string; vodOffsetSec: number; durationSec: number }[] | null {
  if (!Array.isArray(value)) return null;
  const out: { clipId: string; vodOffsetSec: number; durationSec: number }[] = [];
  for (const item of value) {
    const row = jsonObject(item);
    if (!row || typeof row.clipId !== "string" || !row.clipId) return null;
    const vodOffsetSec = finiteNumber(row.vodOffsetSec);
    const durationSec = finiteNumber(row.durationSec);
    if (vodOffsetSec === null || durationSec === null) return null;
    out.push({ clipId: row.clipId, vodOffsetSec, durationSec });
  }
  return out;
}

function storedTiles(value: unknown): PoolEntry["tiles"] | null {
  if (!Array.isArray(value)) return null;
  const out: NonNullable<PoolEntry["tiles"]> = [];
  for (const item of value) {
    const row = jsonObject(item);
    if (!row || typeof row.poolFile !== "string" || !row.poolFile) return null;
    if (typeof row.clipId !== "string") return null;
    const coverageStartSec = finiteNumber(row.coverageStartSec);
    const coverageEndSec = finiteNumber(row.coverageEndSec);
    const clipStartSec = finiteNumber(row.clipStartSec);
    const durationSec = finiteNumber(row.durationSec);
    if (coverageStartSec === null || coverageEndSec === null || clipStartSec === null || durationSec === null) return null;
    out.push({ poolFile: row.poolFile, clipId: row.clipId, coverageStartSec, coverageEndSec, clipStartSec, durationSec });
  }
  return out;
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.some((item) => typeof item !== "string")) return null;
  return value as string[];
}

function finiteTime(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
