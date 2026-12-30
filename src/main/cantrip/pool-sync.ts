/**
 * The Cantrip pool sync engine (Phase 5, Wave 5.6).
 *
 * One per-account ledger beside the pool store mirrors the local pool's
 * path-free metadata to Cantrip, adopts Cantrip's view as the shelf truth,
 * keeps an entry's media on explicit request, and records the tombstone when a
 * locally deleted entry was shelved.
 *
 * The ledger is NOT settings and NOT the vault: it holds no token and no
 * secret. It persists server ids, shelves, fingerprints, and dirty/tombstone
 * state. The refresh token stays in the grant's vault file; the access token
 * stays in memory in the token manager.
 *
 * Triggers call `requestSync`; an offline or unreachable answer leaves the
 * ledger `pending` so the next trigger retries. `syncNow` never throws for a
 * network failure — the pool view reads the pending flag and says so.
 */

import fs from "node:fs";
import path from "node:path";
import type { JobSource } from "../../shared/highlights";
import {
  computeKeptKeys,
  poolEntryMetadata,
  sameFingerprint,
  type CantripKeptRecord,
  type CantripPoolFingerprint,
  type CantripPoolKeepResult,
  type CantripPoolKeepTarget,
  type CantripPoolMetadata,
  type CantripPoolQuota,
  type CantripPoolSyncEntry,
  type CantripPoolView,
  type PoolShelf,
  poolShelf,
} from "../../shared/cantrip-pool";
import { readJson, writePrivateJson } from "../../shared/private-file";
import { jsonObject } from "../../shared/record";
import { CantripApiError, CantripNetworkError } from "./client";

export const POOL_SYNC_LEDGER_FILE = "pool-sync.json";
const LEDGER_VERSION = 1;

/** One entry's persisted sync state. */
export interface PoolSyncLedgerRecord {
  serverId: string | null;
  shelf: "local" | "cantrip";
  fingerprint: CantripPoolFingerprint | null;
  /** The VOD id for a Twitch entry, for the kept-claim rule. */
  vodId: string | null;
  metadata: CantripPoolMetadata | null;
  sizeBytes: number;
  sha256: string | null;
  lastSyncedAt: number | null;
  dirty: boolean;
  /** A keep was attempted and refused; the named reason stays visible. */
  keepError?: string;
}

export interface PoolSyncLedger {
  version: 1;
  accountId: string;
  entries: Record<string, PoolSyncLedgerRecord>;
  /** Entry refs deleted locally since the last successful sync. */
  deletedEntryRefs: string[];
  /** Entry ref → the completed hosted job whose artifacts should be adopted. */
  adoptions: Record<string, string>;
  quota: CantripPoolQuota | null;
  pending: boolean;
  lastError: string | null;
  lastSyncedAt: number | null;
}

/** The local entry shape the engine reads (a structural subset of PoolEntry). */
export interface PoolSyncLocalEntry {
  poolId: string;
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
  mediaFile?: string;
  tiles?: { poolFile: string }[];
}

/** The media object a keep uploads, with its fingerprint. */
export interface PoolSyncMedia {
  file: string;
  fingerprint: CantripPoolFingerprint;
  sha256: string;
}

/** The typed client surface the engine drives. `CantripClient` satisfies it. */
export interface PoolSyncClient {
  getPool(): Promise<CantripPoolView>;
  syncPool(input: { entries: CantripPoolSyncEntry[]; deletedEntryRefs: string[] }): Promise<CantripPoolView>;
  keepPool(input: {
    entryRef: string;
    metadata: CantripPoolMetadata;
    fingerprint: CantripPoolFingerprint;
    sizeBytes: number;
    sha256: string;
  }): Promise<CantripPoolKeepTarget>;
  completePoolKeep(entryRef: string): Promise<CantripPoolView>;
  deletePoolEntry(serverId: string): Promise<void>;
  uploadFile(url: string, filePath: string, sizeBytes: number): Promise<void>;
}

export interface PoolSyncOptions {
  /** Absolute path to this account's ledger file. */
  ledgerFile: string;
  accountId: string;
  /** The linked client, or null when the install is not linked. */
  client: () => PoolSyncClient | null;
  listEntries: () => PoolSyncLocalEntry[];
  /** Whether the entry's media is present locally right now. */
  localMediaPresent: (entry: PoolSyncLocalEntry) => boolean;
  /** Build the media object and fingerprint for an explicit keep. */
  buildMedia: (entry: PoolSyncLocalEntry) => Promise<PoolSyncMedia>;
  now?: () => number;
  /** Debounce for the service-door trigger; 0 syncs on the next tick. */
  debounceMs?: number;
  log?: (message: string) => void;
  /** Test seam: run the debounced sync without waiting on wall-clock time. */
  schedule?: (run: () => void, ms: number) => unknown;
  cancelScheduled?: (handle: unknown) => void;
}

/** The result of one explicit keep. */
export type PoolKeepResult = CantripPoolKeepResult;

/**
 * The named reason for a refused keep. A 413 `quota_exceeded` names the used,
 * limit, and declared bytes, exactly as the server sent them.
 */
export function keepRefusalMessage(err: unknown): string {
  if (err instanceof CantripApiError) {
    if (err.code === "quota_exceeded") {
      const used = byteExtra(err.extras.usedBytes ?? err.extras.used);
      const limit = byteExtra(err.extras.limitBytes ?? err.extras.limit);
      const declared = byteExtra(err.extras.declaredBytes ?? err.extras.declared);
      const numbers = [used ? `used ${used}` : "", limit ? `limit ${limit}` : "", declared ? `this keep is ${declared}` : ""]
        .filter(Boolean)
        .join(", ");
      return `The Cantrip pool quota is full${numbers ? ` (${numbers})` : ""}, so this moment was not uploaded.`;
    }
    if (err.code === "not_entitled") return "This Cantrip account has no pool quota, so the moment was not uploaded.";
    return `Cantrip refused the keep (${err.code}).`;
  }
  return err instanceof Error ? err.message : "The moment could not be kept on Cantrip.";
}

function byteExtra(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return formatBytes(value);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.max(0, Math.round(bytes))} B`;
}

export class CantripPoolSync {
  private readonly ledgerFile: string;
  private readonly accountId: string;
  private readonly client: () => PoolSyncClient | null;
  private readonly listEntries: () => PoolSyncLocalEntry[];
  private readonly localMediaPresent: (entry: PoolSyncLocalEntry) => boolean;
  private readonly buildMedia: (entry: PoolSyncLocalEntry) => Promise<PoolSyncMedia>;
  private readonly now: () => number;
  private readonly debounceMs: number;
  private readonly log: (message: string) => void;
  private readonly schedule: (run: () => void, ms: number) => unknown;
  private readonly cancelScheduled: (handle: unknown) => void;
  private ledger: PoolSyncLedger;
  private timer: unknown = null;
  private inflight: Promise<void> | null = null;
  private readonly keeping = new Set<string>();

  constructor(options: PoolSyncOptions) {
    this.ledgerFile = options.ledgerFile;
    this.accountId = options.accountId;
    this.client = options.client;
    this.listEntries = options.listEntries;
    this.localMediaPresent = options.localMediaPresent;
    this.buildMedia = options.buildMedia;
    this.now = options.now ?? Date.now;
    this.debounceMs = Math.max(0, options.debounceMs ?? 250);
    this.log = options.log ?? (() => undefined);
    this.schedule = options.schedule ?? ((run, ms) => setTimeout(run, ms));
    this.cancelScheduled = options.cancelScheduled ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.ledger = readLedger(this.ledgerFile, this.accountId);
  }

  /** The ledger, as a copy. */
  snapshot(): PoolSyncLedger {
    return cloneLedger(this.ledger);
  }

  /** The shelf the pool view shows for one entry. */
  shelfFor(entryRef: string): PoolShelf {
    const entry = this.findLocal(entryRef);
    const local = entry ? this.localMediaPresent(entry) : false;
    return poolShelf(local, this.ledger.entries[entryRef]?.shelf ?? null);
  }

  /** Whether the entry is in the middle of an explicit keep. */
  isKeeping(entryRef: string): boolean {
    return this.keeping.has(entryRef);
  }

  /** The last named keep refusal for an entry, when one was recorded. */
  keepError(entryRef: string): string | null {
    return this.ledger.entries[entryRef]?.keepError ?? null;
  }

  /** True when the last sync could not reach Cantrip and a retry is due. */
  isPending(): boolean {
    return this.ledger.pending;
  }

  /** The last sync/network sentence, for the pool view's own line. */
  lastError(): string | null {
    return this.ledger.lastError;
  }

  quota(): CantripPoolQuota | null {
    return this.ledger.quota ? { ...this.ledger.quota } : null;
  }

  serverIdFor(entryRef: string): string | null {
    return this.ledger.entries[entryRef]?.serverId ?? null;
  }

  /**
   * The verified kept records, for the hosted prepare's claim. Only a
   * `cantrip` shelf is verified; a local shelf never claims.
   */
  keptRecords(): CantripKeptRecord[] {
    return Object.entries(this.ledger.entries).map(([entryRef, record]) => ({
      entryRef,
      shelf: record.shelf,
      fingerprint: record.fingerprint ? { ...record.fingerprint } : null,
      vodId: record.vodId,
    }));
  }

  /** The source keys a hosted run may claim as kept, from the verified ledger. */
  keptKeysForRun(
    sources: readonly { key: string; source: JobSource }[],
    fingerprints: ReadonlyMap<string, CantripPoolFingerprint>,
  ): Set<string> {
    return computeKeptKeys(sources, fingerprints, this.keptRecords());
  }

  /**
   * Schedule a debounced metadata sync. Every trigger uses this; a failed or
   * offline sync leaves `pending` set and the next trigger retries.
   */
  requestSync(reason = "trigger"): void {
    if (this.timer !== null) this.cancelScheduled(this.timer);
    if (this.debounceMs <= 0) {
      this.timer = this.schedule(() => {
        this.timer = null;
        void this.syncNow(reason);
      }, 0);
      return;
    }
    this.timer = this.schedule(() => {
      this.timer = null;
      void this.syncNow(reason);
    }, this.debounceMs);
  }

  /** Alias for the service-door trigger. */
  markPoolMutated(reason = "pool-mutation"): void {
    this.requestSync(reason);
  }

  /**
   * Run one metadata sync now. A network failure is not thrown: the ledger
   * stays pending and the pool view reports it.
   */
  async syncNow(reason = "manual"): Promise<void> {
    if (this.inflight) return this.inflight;
    const client = this.client();
    if (!client) return;
    const run = this.syncOnce(client, reason);
    this.inflight = run.finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async syncOnce(client: PoolSyncClient, reason: string): Promise<void> {
    const local = this.listEntries();
    const localRefs = new Set(local.map((entry) => entry.poolId));
    // Any local entry the ledger has not seen is dirty; any metadata change is
    // caught by replacing the record when the response lands.
    const entries: CantripPoolSyncEntry[] = [];
    for (const entry of local) {
      const record = this.ledger.entries[entry.poolId];
      const fingerprint = record?.fingerprint ?? null;
      const metadata = poolEntryMetadata(entry, fingerprint);
      const vodId = entry.origin.source.kind === "twitch-vod" ? entry.origin.source.vodId : null;
      const jobId = this.ledger.adoptions[entry.poolId];
      const current = this.ledger.entries[entry.poolId];
      this.ledger.entries[entry.poolId] = {
        serverId: current?.serverId ?? null,
        shelf: current?.shelf ?? "local",
        fingerprint: current?.fingerprint ?? null,
        vodId,
        metadata,
        sizeBytes: current?.sizeBytes ?? 0,
        sha256: current?.sha256 ?? null,
        lastSyncedAt: current?.lastSyncedAt ?? null,
        dirty: current?.dirty ?? true,
        ...(current?.keepError ? { keepError: current.keepError } : {}),
      };
      entries.push({
        entryRef: entry.poolId,
        metadata,
        ...(jobId ? { shelf: "cantrip" as const, jobId } : {}),
      });
    }
    // A ledger entry whose local counterpart is gone but which was never
    // tombstoned is still a local deletion (e.g. an older build's remove).
    const deleted = [...new Set([
      ...this.ledger.deletedEntryRefs,
      ...Object.keys(this.ledger.entries).filter((entryRef) => !localRefs.has(entryRef)),
    ])];
    try {
      const view = await client.syncPool({ entries, deletedEntryRefs: deleted });
      this.adopt(view);
      // A tombstoned or otherwise vanished entry is gone from the server view;
      // drop its local record so the next sync does not re-send the tombstone.
      for (const entryRef of Object.keys(this.ledger.entries)) {
        if (!localRefs.has(entryRef)) delete this.ledger.entries[entryRef];
      }
      this.ledger.deletedEntryRefs = [];
      this.ledger.adoptions = {};
      this.ledger.pending = false;
      this.ledger.lastError = null;
      this.ledger.lastSyncedAt = this.now();
      this.log(`pool sync (${reason}): ${view.entries.length} entries`);
    } catch (err) {
      this.ledger.pending = true;
      this.ledger.lastError = err instanceof CantripNetworkError
        ? "Cantrip could not be reached, so the pool sync is waiting to retry."
        : err instanceof Error ? err.message : "The pool sync could not be completed.";
      this.log(`pool sync (${reason}) failed: ${this.ledger.lastError}`);
    }
    await this.save();
  }

  /** Adopt Cantrip's full view as the shelf truth. */
  private adopt(view: CantripPoolView): void {
    const next: Record<string, PoolSyncLedgerRecord> = {};
    for (const entry of view.entries) {
      const previous = this.ledger.entries[entry.entryRef];
      next[entry.entryRef] = {
        serverId: entry.id,
        shelf: entry.shelf === "cantrip" ? "cantrip" : "local",
        fingerprint: entry.fingerprint ? { ...entry.fingerprint } : previous?.fingerprint ?? null,
        vodId: previous?.vodId ?? vodIdFromMetadata(entry.metadata),
        metadata: previous?.metadata ?? null,
        sizeBytes: entry.sizeBytes,
        sha256: previous?.sha256 ?? null,
        lastSyncedAt: this.now(),
        dirty: false,
      };
    }
    // Keep records for local entries the server omitted (it should not omit
    // them, but dropping the server id would orphan a deletion); they stay
    // dirty so the next sync pushes them again.
    for (const [entryRef, record] of Object.entries(this.ledger.entries)) {
      if (next[entryRef]) continue;
      next[entryRef] = { ...record, dirty: true };
    }
    this.ledger.entries = next;
    this.ledger.quota = { ...view.quota };
  }

  /**
   * The desktop deletion flow is the orchestrator: deleting a Cantrip-shelved
   * entry removes the Cantrip copy first, then records the tombstone for the
   * next sync. Pooled media itself is never deleted by sync.
   */
  async beforeLocalDelete(entryRef: string): Promise<void> {
    const record = this.ledger.entries[entryRef];
    const client = this.client();
    if (record?.serverId && client && record.shelf === "cantrip") {
      try {
        await client.deletePoolEntry(record.serverId);
      } catch (err) {
        // A 404 means the server copy is already gone; anything else is a
        // refusal and the local delete must not silently orphan the shelf.
        if (!(err instanceof CantripApiError && err.status === 404)) throw err;
      }
    }
    delete this.ledger.entries[entryRef];
    delete this.ledger.adoptions[entryRef];
    if (!this.ledger.deletedEntryRefs.includes(entryRef)) this.ledger.deletedEntryRefs.push(entryRef);
    await this.save();
    this.requestSync("local-delete");
  }

  /**
   * Record a completed hosted job's pool entries for adoption. The next sync
   * pushes `{ shelf: "cantrip", jobId }`; if the server cannot verify the
   * adoption, the entry simply stays local-shelved.
   */
  markJobCompleted(entryRefs: readonly string[], jobId: string): void {
    if (!jobId) return;
    for (const entryRef of entryRefs) {
      if (!entryRef) continue;
      this.ledger.adoptions[entryRef] = jobId;
    }
    this.requestSync("job-complete");
  }

  /** Adopt the job's artifacts for every entry recorded in a sidecar's pool map. */
  markSidecarJobCompleted(poolEntries: Readonly<Record<string, string>>, jobId: string): void {
    this.markJobCompleted(Object.values(poolEntries), jobId);
  }

  /**
   * Keep one entry's media on Cantrip. Idempotent: a verified entry with the
   * same fingerprint does not re-upload. A 413 refuses before the upload.
   */
  async keep(entryRef: string): Promise<PoolKeepResult> {
    const entry = this.findLocal(entryRef);
    if (!entry) throw new Error("That saved moment could not be found.");
    const client = this.client();
    if (!client) throw new Error("Connect to Cantrip before keeping a moment there.");
    this.keeping.add(entryRef);
    try {
      const media = await this.buildMedia(entry);
      const record = this.ledger.entries[entryRef];
      if (record?.shelf === "cantrip" && record.fingerprint && sameFingerprint(record.fingerprint, media.fingerprint)) {
        return { entryRef, shelf: this.shelfFor(entryRef), fingerprint: media.fingerprint, alreadyKept: true };
      }
      const metadata = poolEntryMetadata(entry, media.fingerprint);
      const target = await client.keepPool({
        entryRef,
        metadata,
        fingerprint: media.fingerprint,
        sizeBytes: media.fingerprint.sizeBytes,
        sha256: media.sha256,
      });
      await client.uploadFile(target.uploadUrl, media.file, media.fingerprint.sizeBytes);
      const view = await client.completePoolKeep(entryRef);
      this.adopt(view);
      const completed = this.ledger.entries[entryRef];
      if (completed) {
        completed.fingerprint = { ...media.fingerprint };
        completed.sha256 = media.sha256;
        completed.vodId = entry.origin.source.kind === "twitch-vod" ? entry.origin.source.vodId : null;
        completed.dirty = false;
        delete completed.keepError;
      }
      this.ledger.pending = false;
      this.ledger.lastError = null;
      await this.save();
      return { entryRef, shelf: this.shelfFor(entryRef), fingerprint: media.fingerprint, alreadyKept: false };
    } catch (err) {
      const message = keepRefusalMessage(err);
      const existing = this.ledger.entries[entryRef];
      this.ledger.entries[entryRef] = existing
        ? { ...existing, keepError: message }
        : {
            serverId: null,
            shelf: "local",
            fingerprint: null,
            vodId: entry.origin.source.kind === "twitch-vod" ? entry.origin.source.vodId : null,
            metadata: poolEntryMetadata(entry, null),
            sizeBytes: 0,
            sha256: null,
            lastSyncedAt: null,
            dirty: true,
            keepError: message,
          };
      await this.save().catch(() => undefined);
      throw err;
    } finally {
      this.keeping.delete(entryRef);
    }
  }

  /** Persist the ledger now (the constructor's load is synchronous). */
  async save(): Promise<void> {
    fs.mkdirSync(path.dirname(this.ledgerFile), { recursive: true, mode: 0o700 });
    await writePrivateJson(this.ledgerFile, this.ledger);
  }

  private findLocal(entryRef: string): PoolSyncLocalEntry | undefined {
    return this.listEntries().find((entry) => entry.poolId === entryRef);
  }
}

function vodIdFromMetadata(metadata: Record<string, unknown>): string | null {
  const source = jsonObject(metadata.source);
  return source && source.kind === "twitch-vod" && typeof source.vodId === "string" && source.vodId ? source.vodId : null;
}

function readLedger(file: string, accountId: string): PoolSyncLedger {
  const row = jsonObject(readJson(file));
  if (!row || row.version !== LEDGER_VERSION) return emptyLedger(accountId);
  const entries: Record<string, PoolSyncLedgerRecord> = {};
  if (row.entries && typeof row.entries === "object" && !Array.isArray(row.entries)) {
    for (const [entryRef, value] of Object.entries(row.entries as Record<string, unknown>)) {
      const record = recordFrom(value);
      if (record) entries[entryRef] = record;
    }
  }
  return {
    version: 1,
    accountId: typeof row.accountId === "string" ? row.accountId : accountId,
    entries,
    deletedEntryRefs: stringList(row.deletedEntryRefs),
    adoptions: stringMap(row.adoptions),
    quota: quotaFrom(row.quota),
    pending: row.pending === true,
    lastError: typeof row.lastError === "string" ? row.lastError : null,
    lastSyncedAt: typeof row.lastSyncedAt === "number" && Number.isFinite(row.lastSyncedAt) ? row.lastSyncedAt : null,
  };
}

function emptyLedger(accountId: string): PoolSyncLedger {
  return {
    version: 1,
    accountId,
    entries: {},
    deletedEntryRefs: [],
    adoptions: {},
    quota: null,
    pending: false,
    lastError: null,
    lastSyncedAt: null,
  };
}

function recordFrom(value: unknown): PoolSyncLedgerRecord | null {
  const row = jsonObject(value);
  if (!row) return null;
  return {
    serverId: typeof row.serverId === "string" && row.serverId ? row.serverId : null,
    shelf: row.shelf === "cantrip" ? "cantrip" : "local",
    fingerprint: fingerprintFrom(row.fingerprint),
    vodId: typeof row.vodId === "string" && row.vodId ? row.vodId : null,
    metadata: metadataFrom(row.metadata),
    sizeBytes: typeof row.sizeBytes === "number" && Number.isFinite(row.sizeBytes) ? Math.max(0, row.sizeBytes) : 0,
    sha256: typeof row.sha256 === "string" && row.sha256 ? row.sha256 : null,
    lastSyncedAt: typeof row.lastSyncedAt === "number" && Number.isFinite(row.lastSyncedAt) ? row.lastSyncedAt : null,
    dirty: row.dirty === true,
    ...(typeof row.keepError === "string" && row.keepError ? { keepError: row.keepError } : {}),
  };
}

function fingerprintFrom(value: unknown): CantripPoolFingerprint | null {
  const row = jsonObject(value);
  if (!row) return null;
  if (typeof row.sizeBytes !== "number" || !Number.isFinite(row.sizeBytes)) return null;
  if (typeof row.probeHash !== "string" || !row.probeHash) return null;
  if (typeof row.durationSec !== "number" || !Number.isFinite(row.durationSec)) return null;
  return { sizeBytes: row.sizeBytes, probeHash: row.probeHash, durationSec: row.durationSec };
}

function metadataFrom(value: unknown): CantripPoolMetadata | null {
  const row = jsonObject(value);
  if (!row) return null;
  const source = jsonObject(row.source);
  if (!source) return null;
  if (!Array.isArray(row.collectionIds)) return null;
  if (typeof row.label !== "string" || typeof row.startSec !== "number" || typeof row.endSec !== "number" || typeof row.createdAt !== "string") return null;
  return row as unknown as CantripPoolMetadata;
}

function quotaFrom(value: unknown): CantripPoolQuota | null {
  const row = jsonObject(value);
  if (!row) return null;
  return {
    usedBytes: typeof row.usedBytes === "number" && Number.isFinite(row.usedBytes) ? Math.max(0, row.usedBytes) : 0,
    limitBytes: typeof row.limitBytes === "number" && Number.isFinite(row.limitBytes) ? Math.max(0, row.limitBytes) : 0,
    tier: typeof row.tier === "string" && row.tier ? row.tier : null,
  };
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : [];
}

function stringMap(value: unknown): Record<string, string> {
  const row = jsonObject(value);
  if (!row) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(row)) {
    if (typeof item === "string" && item) out[key] = item;
  }
  return out;
}

function cloneLedger(ledger: PoolSyncLedger): PoolSyncLedger {
  return JSON.parse(JSON.stringify(ledger)) as PoolSyncLedger;
}
