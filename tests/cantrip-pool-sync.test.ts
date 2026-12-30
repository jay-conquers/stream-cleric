import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CantripApiError, CantripNetworkError } from "../src/main/cantrip/client";
import {
  CantripPoolSync,
  keepRefusalMessage,
  type PoolSyncClient,
  type PoolSyncLocalEntry,
  type PoolSyncMedia,
} from "../src/main/cantrip/pool-sync";
import {
  poolEntryMetadata,
  poolQuotaLine,
  poolShelf,
  type CantripPoolEntryView,
  type CantripPoolKeepTarget,
  type CantripPoolMetadata,
  type CantripPoolQuota,
  type CantripPoolSyncEntry,
  type CantripPoolView,
} from "../src/shared/cantrip-pool";
import type { JobSource } from "../src/shared/highlights";
import { tempDir } from "./helpers/tmp";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});
function makeDir(): string {
  const dir = tempDir("cleric-pool-sync-");
  dirs.push(dir);
  return dir;
}

const VOD: JobSource = {
  kind: "twitch-vod",
  vodId: "vod-9",
  broadcasterId: "broadcaster-1",
  sessionStartedAtMs: 1,
  vodCreatedAtMs: 2,
  vodDurationSec: 3600,
  mutedSegments: null,
};

function entry(poolId: string, source: JobSource = VOD, createdAt = 1_700_000_000_000): PoolSyncLocalEntry {
  return {
    poolId,
    createdAt,
    origin: { runLabel: "Monday stream", source, startSec: 12, endSec: 42, reason: "A big moment", transcript: "hello there" },
    collectionIds: ["c1"],
    ...(source.kind === "twitch-vod" ? { tiles: [{ poolFile: "tile-1.mp4" }] } : {}),
  };
}

class FakePoolClient implements PoolSyncClient {
  entries = new Map<string, CantripPoolEntryView>();
  quota: CantripPoolQuota = { usedBytes: 0, limitBytes: 5 * 1024 ** 3, tier: "basic" };
  syncCalls: { entries: CantripPoolSyncEntry[]; deletedEntryRefs: string[] }[] = [];
  keepCalls: { entryRef: string; sha256: string }[] = [];
  uploads: { url: string; filePath: string; sizeBytes: number }[] = [];
  deletes: string[] = [];
  completeCalls: string[] = [];
  offline = false;
  adoptable = new Set<string>();
  keepRefusal: Error | null = null;
  private nextId = 1;

  async getPool(): Promise<CantripPoolView> {
    return { entries: [...this.entries.values()], quota: this.quota };
  }

  async syncPool(input: { entries: CantripPoolSyncEntry[]; deletedEntryRefs: string[] }): Promise<CantripPoolView> {
    if (this.offline) throw new CantripNetworkError("/pool/sync", new Error("down"));
    this.syncCalls.push(input);
    for (const deleted of input.deletedEntryRefs) this.entries.delete(deleted);
    for (const sent of input.entries) {
      const existing = this.entries.get(sent.entryRef);
      const adopt = sent.shelf === "cantrip" && sent.jobId !== undefined && this.adoptable.has(sent.jobId);
      const shelf = adopt ? "cantrip" : existing?.shelf ?? "local";
      this.entries.set(sent.entryRef, {
        id: existing?.id ?? `server-${this.nextId++}`,
        entryRef: sent.entryRef,
        metadata: sent.metadata as unknown as Record<string, unknown>,
        shelf,
        sizeBytes: adopt ? 900 : existing?.sizeBytes ?? 0,
        fingerprint: adopt ? { sizeBytes: 900, probeHash: "media-hash", durationSec: 30 } : existing?.fingerprint ?? null,
        claimedShelf: shelf,
        createdAt: existing?.createdAt ?? "2026-12-30T12:00:00.000Z",
        updatedAt: "2026-12-30T12:00:00.000Z",
      });
    }
    return this.getPool();
  }

  async keepPool(input: { entryRef: string; metadata: CantripPoolMetadata; fingerprint: { sizeBytes: number; probeHash: string; durationSec: number }; sizeBytes: number; sha256: string }): Promise<CantripPoolKeepTarget> {
    if (this.keepRefusal) throw this.keepRefusal;
    this.keepCalls.push({ entryRef: input.entryRef, sha256: input.sha256 });
    return { uploadUrl: `https://objects.example/put/${input.entryRef}`, objectKey: `objects/${input.entryRef}` };
  }

  async completePoolKeep(entryRef: string): Promise<CantripPoolView> {
    this.completeCalls.push(entryRef);
    const existing = this.entries.get(entryRef);
    const keptFingerprint = { sizeBytes: 900, probeHash: "media-hash", durationSec: 30 };
    this.entries.set(entryRef, {
      id: existing?.id ?? `server-${this.nextId++}`,
      entryRef,
      metadata: existing?.metadata ?? {},
      shelf: "cantrip",
      sizeBytes: 900,
      fingerprint: keptFingerprint,
      claimedShelf: "cantrip",
      createdAt: existing?.createdAt ?? "",
      updatedAt: "",
    });
    this.quota = { ...this.quota, usedBytes: 900 };
    return this.getPool();
  }

  async deletePoolEntry(serverId: string): Promise<void> {
    this.deletes.push(serverId);
    for (const [entryRef, value] of this.entries) {
      if (value.id === serverId) this.entries.delete(entryRef);
    }
  }

  async uploadFile(url: string, filePath: string, sizeBytes: number): Promise<void> {
    this.uploads.push({ url, filePath, sizeBytes });
  }
}

function makeSync(
  client: FakePoolClient | null,
  entries: PoolSyncLocalEntry[],
  dir: string,
  overrides: Partial<ConstructorParameters<typeof CantripPoolSync>[0]> = {},
): { sync: CantripPoolSync; media: PoolSyncMedia } {
  const mediaFile = path.join(dir, "media.mp4");
  fs.writeFileSync(mediaFile, Buffer.alloc(900, 7));
  const media: PoolSyncMedia = { file: mediaFile, fingerprint: { sizeBytes: 900, probeHash: "media-hash", durationSec: 30 }, sha256: "media-hash" };
  const sync = new CantripPoolSync({
    ledgerFile: path.join(dir, "pool", "pool-sync.json"),
    accountId: "grant-1",
    client: () => client,
    listEntries: () => entries,
    localMediaPresent: () => true,
    buildMedia: async () => media,
    now: () => 1_700_000_100_000,
    debounceMs: 1_000,
    ...overrides,
  });
  return { sync, media };
}

describe("pool metadata is path-free", () => {
  it("never carries a file path anywhere for a file entry, and carries the ledger fingerprint", () => {
    const secret = "/Users/alice/Recordings/secret stream.mkv";
    const fileEntry = entry("pool-file", { kind: "file", path: secret, startMs: 10 });
    const metadata = poolEntryMetadata(fileEntry, { sizeBytes: 10, probeHash: "abc", durationSec: 1 });
    const text = JSON.stringify(metadata);
    expect(text).not.toContain("/Users/alice");
    expect(text).not.toContain("Recordings");
    expect(text).not.toContain("secret stream");
    expect(metadata.source).toEqual({ kind: "file", fingerprint: { sizeBytes: 10, probeHash: "abc", durationSec: 1 } });
  });

  it("carries a VOD's vodId and duration, never its broadcaster or a path", () => {
    const metadata = poolEntryMetadata(entry("pool-vod"), null);
    const text = JSON.stringify(metadata);
    expect(metadata.source).toEqual({ kind: "twitch-vod", vodId: "vod-9", durationSec: 3600 });
    expect(text).not.toContain("broadcaster-1");
    expect(text).not.toContain("sessionStartedAtMs");
  });
});

describe("pool sync engine", () => {
  it("pushes local entries and adopts the server ids on the initial sync", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    const { sync } = makeSync(client, [entry("pool-1"), entry("pool-2")], dir);
    await sync.syncNow("initial");
    expect(client.syncCalls).toHaveLength(1);
    expect(client.syncCalls[0]?.entries.map((item) => item.entryRef)).toEqual(["pool-1", "pool-2"]);
    expect(sync.serverIdFor("pool-1")).toMatch(/^server-/);
    expect(sync.serverIdFor("pool-1")).not.toBe(sync.serverIdFor("pool-2"));
    expect(sync.isPending()).toBe(false);
  });

  it("sends no local path anywhere in a synced file entry's metadata", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    const secret = "/Users/alice/Recordings/secret stream.mkv";
    const fileEntry = entry("pool-file", { kind: "file", path: secret, startMs: 10 });
    const { sync } = makeSync(client, [fileEntry], dir);
    await sync.syncNow("initial");
    const text = JSON.stringify(client.syncCalls[0]);
    expect(text).not.toContain("/Users/alice");
    expect(text).not.toContain("Recordings");
    expect(text).not.toContain("secret stream");
    expect(text).toContain("\"kind\":\"file\"");
  });

  it("carries a VOD entry's vodId and never its broadcaster id in the sync body", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    const { sync } = makeSync(client, [entry("pool-vod")], dir);
    await sync.syncNow("initial");
    const text = JSON.stringify(client.syncCalls[0]);
    expect(text).toContain("\"vodId\":\"vod-9\"");
    expect(text).not.toContain("broadcaster-1");
  });

  it("adopts the response shelves and quota as truth", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    client.quota = { usedBytes: 900, limitBytes: 5 * 1024 ** 3, tier: "basic" };
    const kept = client.entries;
    kept.set("pool-1", {
      id: "server-x", entryRef: "pool-1", metadata: {}, shelf: "cantrip", sizeBytes: 900,
      fingerprint: { sizeBytes: 900, probeHash: "media-hash", durationSec: 30 }, claimedShelf: "cantrip", createdAt: "", updatedAt: "",
    });
    const { sync } = makeSync(client, [entry("pool-1")], dir);
    await sync.syncNow("initial");
    expect(sync.shelfFor("pool-1")).toBe("both");
    expect(sync.quota()).toEqual({ usedBytes: 900, limitBytes: 5 * 1024 ** 3, tier: "basic" });
  });

  it("records a tombstone and DELETEs by server id for a shelved entry", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    const local = [entry("pool-1")];
    const { sync } = makeSync(client, local, dir);
    await sync.syncNow("initial");
    const serverId = sync.serverIdFor("pool-1");
    expect(serverId).toBeTruthy();
    // Make the server shelf cantrip by completing a keep.
    await sync.keep("pool-1");
    expect(client.deletes).toEqual([]);

    await sync.beforeLocalDelete("pool-1");
    expect(client.deletes).toEqual([serverId]);
    expect(sync.snapshot().deletedEntryRefs).toContain("pool-1");
    local.length = 0;
    await sync.syncNow("after-delete");
    expect(client.syncCalls.at(-1)?.deletedEntryRefs).toContain("pool-1");
  });

  it("stays pending when offline and lands on the next trigger", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    client.offline = true;
    const { sync } = makeSync(client, [entry("pool-1")], dir);
    await sync.syncNow("startup");
    expect(sync.isPending()).toBe(true);
    expect(sync.serverIdFor("pool-1")).toBeNull();

    client.offline = false;
    await sync.syncNow("retry");
    expect(sync.isPending()).toBe(false);
    expect(sync.serverIdFor("pool-1")).toBeTruthy();
  });

  it("keeps the full flow: fingerprint is sha256 of the built media, complete records the shelf", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    const { sync, media } = makeSync(client, [entry("pool-1")], dir);
    const result = await sync.keep("pool-1");
    expect(client.keepCalls).toEqual([{ entryRef: "pool-1", sha256: media.sha256 }]);
    expect(client.uploads).toEqual([{ url: "https://objects.example/put/pool-1", filePath: media.file, sizeBytes: 900 }]);
    expect(client.completeCalls).toEqual(["pool-1"]);
    expect(result.shelf).toBe("both");
    expect(sync.snapshot().entries["pool-1"]?.shelf).toBe("cantrip");
    expect(sync.snapshot().entries["pool-1"]?.sha256).toBe(media.sha256);
  });

  it("does not upload when the keep is refused 413, and names used/limit/declared", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    client.keepRefusal = new CantripApiError(413, "quota_exceeded", "/pool/keep", { used: 5 * 1024 ** 3, limit: 5 * 1024 ** 3, declared: 900 });
    const { sync } = makeSync(client, [entry("pool-1")], dir);
    await expect(sync.keep("pool-1")).rejects.toMatchObject({ status: 413, code: "quota_exceeded" });
    expect(client.uploads).toEqual([]);
    expect(client.keepCalls).toEqual([]);
    const message = keepRefusalMessage(client.keepRefusal);
    expect(message).toContain("quota");
    expect(message).toContain("used 5.00 GB");
    expect(message).toContain("limit 5.00 GB");
    expect(message).toContain("this keep is 900 B");
    expect(sync.keepError("pool-1")).toContain("quota");
  });

  it("does not re-upload an entry already verified with the same fingerprint", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    const { sync } = makeSync(client, [entry("pool-1")], dir);
    await sync.keep("pool-1");
    const before = { keep: client.keepCalls.length, upload: client.uploads.length, complete: client.completeCalls.length };
    const again = await sync.keep("pool-1");
    expect(again.alreadyKept).toBe(true);
    expect(client.keepCalls.length).toBe(before.keep);
    expect(client.uploads.length).toBe(before.upload);
    expect(client.completeCalls.length).toBe(before.complete);
  });

  it("sync-on-use pushes { shelf: cantrip, jobId } and adopts the job's artifacts", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    client.adoptable.add("job-1");
    const { sync } = makeSync(client, [entry("pool-1")], dir, {
      schedule: () => 1,
      cancelScheduled: () => undefined,
    });
    await sync.syncNow("initial");
    client.syncCalls.length = 0;
    sync.markJobCompleted(["pool-1"], "job-1");
    await sync.syncNow("job-complete");
    expect(client.syncCalls[0]?.entries).toEqual([
      expect.objectContaining({ entryRef: "pool-1", shelf: "cantrip", jobId: "job-1" }),
    ]);
    expect(sync.snapshot().entries["pool-1"]?.shelf).toBe("cantrip");
  });

  it("leaves an unverified adoption local without an error", async () => {
    const dir = makeDir();
    const client = new FakePoolClient();
    const { sync } = makeSync(client, [entry("pool-1")], dir, {
      schedule: () => 1,
      cancelScheduled: () => undefined,
    });
    await sync.syncNow("initial");
    client.syncCalls.length = 0;
    sync.markJobCompleted(["pool-1"], "job-2");
    await sync.syncNow("job-complete");
    expect(client.syncCalls[0]?.entries[0]).toMatchObject({ shelf: "cantrip", jobId: "job-2" });
    expect(sync.snapshot().entries["pool-1"]?.shelf).toBe("local");
    expect(sync.isPending()).toBe(false);
    expect(sync.lastError()).toBeNull();
  });
});

describe("pool shelf view model and quota line", () => {
  it("maps local presence and the server shelf to This PC / Cantrip / Both", () => {
    expect(poolShelf(true, "local")).toBe("pc");
    expect(poolShelf(false, "cantrip")).toBe("cantrip");
    expect(poolShelf(true, "cantrip")).toBe("both");
    expect(poolShelf(true, null)).toBe("pc");
  });

  it("formats the quota line and hides it when unlinked or unread", () => {
    expect(poolQuotaLine({ usedBytes: 1.25 * 1024 ** 3, limitBytes: 5 * 1024 ** 3, tier: "basic" }, true)).toBe("Pool on Cantrip: 1.3 of 5 GB");
    expect(poolQuotaLine({ usedBytes: 0, limitBytes: 15 * 1024 ** 3, tier: "max" }, true)).toBe("Pool on Cantrip: 0.0 of 15 GB");
    expect(poolQuotaLine({ usedBytes: 1, limitBytes: 5, tier: "basic" }, false)).toBeNull();
    expect(poolQuotaLine(null, true)).toBeNull();
  });
});
