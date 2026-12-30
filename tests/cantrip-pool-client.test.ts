import { describe, expect, it } from "vitest";
import { CantripApiError, CantripClient } from "../src/main/cantrip/client";
import { bodyOf, fetchRouter, json } from "./helpers/fetch-router";

const BASE = "https://api.cantriplabs.com";

function clientFor(fetchImpl: typeof fetch): CantripClient {
  return new CantripClient({ baseUrl: BASE, fetchImpl, accessToken: async () => "access-1" });
}

const METADATA = {
  label: "Monday stream",
  source: { kind: "twitch-vod" as const, vodId: "vod-9", durationSec: 3600 },
  startSec: 12,
  endSec: 42,
  collectionIds: ["c1"],
  createdAt: "2026-12-30T12:00:00.000Z",
};

describe("cantrip pool client", () => {
  it("GETs /pool and reads the view, including a null fingerprint and claimed shelf", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({
      entries: [{
        id: "server-1",
        entryRef: "pool-1",
        metadata: METADATA,
        shelf: "local",
        sizeBytes: 0,
        fingerprint: null,
        claimedShelf: "local",
        createdAt: "2026-12-30T12:00:00.000Z",
        updatedAt: "2026-12-30T12:00:00.000Z",
      }],
      quota: { usedBytes: 1024, limitBytes: 5 * 1024 ** 3, tier: "basic" },
    }));
    const view = await clientFor(fetchImpl).getPool();
    expect(view.entries[0]).toMatchObject({ id: "server-1", entryRef: "pool-1", shelf: "local", claimedShelf: "local", fingerprint: null });
    expect(view.quota).toEqual({ usedBytes: 1024, limitBytes: 5 * 1024 ** 3, tier: "basic" });
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.where).toBe("api.cantriplabs.com/pool");
    expect(calls[0]?.headers.authorization).toBe("Bearer access-1");
  });

  it("POSTs /pool/sync with the exact path-free entries and tombstones", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({ entries: [], quota: { usedBytes: 0, limitBytes: 0, tier: null } }));
    await clientFor(fetchImpl).syncPool({
      entries: [{ entryRef: "pool-1", metadata: METADATA }, { entryRef: "pool-2", metadata: METADATA, shelf: "cantrip", jobId: "job-1" }],
      deletedEntryRefs: ["pool-3"],
    });
    expect(calls[0]?.where).toBe("api.cantriplabs.com/pool/sync");
    expect(bodyOf(calls[0])).toEqual({
      entries: [{ entryRef: "pool-1", metadata: METADATA }, { entryRef: "pool-2", metadata: METADATA, shelf: "cantrip", jobId: "job-1" }],
      deletedEntryRefs: ["pool-3"],
    });
  });

  it("POSTs /pool/keep with the exact body and reads the presigned target", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({ uploadUrl: "https://objects.example/put?signature=1", objectKey: "objects/kept" }));
    const target = await clientFor(fetchImpl).keepPool({
      entryRef: "pool-1",
      metadata: METADATA,
      fingerprint: { sizeBytes: 900, probeHash: "abc123", durationSec: 30 },
      sizeBytes: 900,
      sha256: "abc123",
    });
    expect(target).toEqual({ uploadUrl: "https://objects.example/put?signature=1", objectKey: "objects/kept" });
    expect(calls[0]?.where).toBe("api.cantriplabs.com/pool/keep");
    expect(bodyOf(calls[0])).toEqual({
      entryRef: "pool-1",
      metadata: METADATA,
      fingerprint: { sizeBytes: 900, probeHash: "abc123", durationSec: 30 },
      sizeBytes: 900,
      sha256: "abc123",
    });
  });

  it("POSTs /pool/keep/complete with only { entryRef } and reads the resulting view", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({
      entries: [{
        id: "server-1", entryRef: "pool-1", metadata: METADATA, shelf: "cantrip", sizeBytes: 900,
        fingerprint: { sizeBytes: 900, probeHash: "abc123", durationSec: 30 }, claimedShelf: "cantrip", createdAt: "", updatedAt: "",
      }],
      quota: { usedBytes: 900, limitBytes: 5 * 1024 ** 3, tier: "basic" },
    }));
    const view = await clientFor(fetchImpl).completePoolKeep("pool-1");
    expect(view.entries[0]?.shelf).toBe("cantrip");
    expect(calls[0]?.where).toBe("api.cantriplabs.com/pool/keep/complete");
    expect(bodyOf(calls[0])).toEqual({ entryRef: "pool-1" });
  });

  it("DELETEs /pool/:serverId, never the entryRef", async () => {
    const { fetchImpl, calls } = fetchRouter(() => new Response(null, { status: 204 }));
    await clientFor(fetchImpl).deletePoolEntry("server-uuid-1");
    expect(calls[0]?.method).toBe("DELETE");
    expect(calls[0]?.where).toBe("api.cantriplabs.com/pool/server-uuid-1");
    expect(calls[0]?.headers.authorization).toBe("Bearer access-1");
  });

  it("rides the 413 quota_exceeded extras through verbatim", async () => {
    const { fetchImpl } = fetchRouter(() => json({
      error: "quota_exceeded",
      usedBytes: 5 * 1024 ** 3,
      limitBytes: 5 * 1024 ** 3,
      declaredBytes: 12_345,
    }, 413));
    await expect(clientFor(fetchImpl).keepPool({
      entryRef: "pool-1",
      metadata: METADATA,
      fingerprint: { sizeBytes: 12_345, probeHash: "abc123", durationSec: 30 },
      sizeBytes: 12_345,
      sha256: "abc123",
    })).rejects.toMatchObject({
      status: 413,
      code: "quota_exceeded",
      extras: { usedBytes: 5 * 1024 ** 3, limitBytes: 5 * 1024 ** 3, declaredBytes: 12_345 },
    } satisfies Partial<CantripApiError>);
  });
});
