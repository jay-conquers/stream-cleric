import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CantripPoolSync } from "../src/main/cantrip/pool-sync";
import { toWireManifest } from "../src/shared/highlights-wire";
import { computeKeptKeys } from "../src/shared/cantrip-pool";
import type { JobManifest, JobSource, RunSource } from "../src/shared/highlights";
import { tempDir } from "./helpers/tmp";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

const FILE_FINGERPRINT = { sizeBytes: 900, probeHash: "file-hash", durationSec: 30 };
const OTHER_FINGERPRINT = { sizeBytes: 901, probeHash: "other-hash", durationSec: 30 };
const VOD: JobSource = {
  kind: "twitch-vod",
  vodId: "vod-9",
  broadcasterId: "b",
  sessionStartedAtMs: 1,
  vodCreatedAtMs: 2,
  vodDurationSec: 3600,
  mutedSegments: null,
};
const FILE_SOURCE: JobSource = { kind: "file", path: "/Users/alice/secret recording.mkv", startMs: 0 };

function manifest(sources: RunSource[]): JobManifest {
  return { sources } as JobManifest;
}

function records(shelf: "local" | "cantrip") {
  return [
    { entryRef: "pool-file", shelf, fingerprint: FILE_FINGERPRINT, vodId: null },
    { entryRef: "pool-vod", shelf, fingerprint: null, vodId: "vod-9" },
  ] as const;
}

describe("kept claims in hosted prepare", () => {
  const sources: RunSource[] = [
    { key: "s1", source: FILE_SOURCE },
    { key: "s2", source: VOD },
  ];
  const fingerprints = new Map([["s1", FILE_FINGERPRINT]]);

  it("claims a file source whose prep fingerprint is verified-kept and a VOD whose vodId is kept", () => {
    const keptKeys = computeKeptKeys(sources, fingerprints, [...records("cantrip")]);
    expect([...keptKeys].sort()).toEqual(["s1", "s2"]);
    const wire = toWireManifest(manifest(sources), { fingerprints, keptKeys });
    expect(wire.sources.map((source) => source.source.keptClaim)).toEqual([true, true]);
  });

  it("claims nothing when the ledger has no verified match", () => {
    const keptKeys = computeKeptKeys(sources, new Map([["s1", OTHER_FINGERPRINT]]), [...records("cantrip")]);
    // The VOD still matches its own kept record; only the file source falls out.
    expect([...keptKeys]).toEqual(["s2"]);
    const wire = toWireManifest(manifest(sources), { fingerprints: new Map([["s1", OTHER_FINGERPRINT]]), keptKeys });
    expect(wire.sources.map((source) => source.source.keptClaim)).toEqual([false, true]);
  });

  it("never claims from a local-shelf record", () => {
    const keptKeys = computeKeptKeys(sources, fingerprints, [...records("local")]);
    expect(keptKeys.size).toBe(0);
  });

  it("claims nothing at all when the ledger is empty", () => {
    const keptKeys = computeKeptKeys(sources, fingerprints, []);
    expect(keptKeys.size).toBe(0);
  });
});

describe("the sync ledger drives the claim", () => {
  it("keptKeysForRun reads only verified server shelves, from a persisted ledger", () => {
    const dir = tempDir("cleric-pool-claims-");
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, "pool"), { recursive: true });
    fs.writeFileSync(path.join(dir, "pool", "pool-sync.json"), JSON.stringify({
      version: 1,
      accountId: "grant-1",
      entries: {
        "pool-file": { serverId: "server-1", shelf: "cantrip", fingerprint: FILE_FINGERPRINT, vodId: null, metadata: null, sizeBytes: 900, sha256: "file-hash", lastSyncedAt: 1, dirty: false },
        "pool-vod": { serverId: "server-2", shelf: "cantrip", fingerprint: null, vodId: "vod-9", metadata: null, sizeBytes: 0, sha256: null, lastSyncedAt: 1, dirty: false },
      },
      deletedEntryRefs: [],
      adoptions: {},
      quota: null,
      pending: false,
      lastError: null,
      lastSyncedAt: 1,
    }));
    const reloaded = new CantripPoolSync({
      ledgerFile: path.join(dir, "pool", "pool-sync.json"),
      accountId: "grant-1",
      client: () => null,
      listEntries: () => [],
      localMediaPresent: () => false,
      buildMedia: async () => ({ file: "", fingerprint: FILE_FINGERPRINT, sha256: FILE_FINGERPRINT.probeHash }),
    });
    const keys = reloaded.keptKeysForRun(
      [{ key: "s1", source: FILE_SOURCE }, { key: "s2", source: VOD }],
      new Map([["s1", FILE_FINGERPRINT]]),
    );
    expect([...keys].sort()).toEqual(["s1", "s2"]);
  });
});
