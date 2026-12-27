// #753 Batch MS-3 — the compilation pool: save (file + vod), replace, remove,
// collections, session pin, availability, and the discard tombstone.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { HighlightsPoolStore } from "../src/main/highlights/pool";
import { sweepAutoDelete } from "../src/main/highlights/auto-delete";
import { SessionStore } from "../src/main/highlights/sessions";
import { planTiles } from "../src/main/highlights/clips";
import { defaultHighlights, type JobManifest, type JobSource, type RunSource } from "../src/shared/highlights";
import { HIGHLIGHTS_REVIEW_FILE } from "../src/shared/highlights-review";
import type { PoolEntry } from "../src/shared/highlights-pool";
import type { HighlightSignals } from "../src/shared/highlights-signals";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-pool-"));
  dirs.push(dir);
  return dir;
}

function fakeMedia(): MediaRunner {
  return {} as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {} as unknown as WhisperHelper;
}

function runsRoot(configDir: string): string {
  return path.join(configDir, "highlights", "runs");
}

function poolIndex(configDir: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(configDir, "highlights", "pool", "pool.json"), "utf8")) as Record<string, unknown>;
}

const DONE_STEPS = {
  source: { status: "done" },
  transcribe: { status: "done" },
  scan: { status: "done" },
  shortlist: { status: "done" },
  clips: { status: "done" },
  render: { status: "done" },
  review: { status: "done" },
  upload: { status: "done" },
} as JobManifest["steps"];

function fileSource(filePath: string): Extract<JobSource, { kind: "file" }> {
  return { kind: "file", path: filePath, startMs: 1_000 };
}

function vodSource(overrides: Partial<Extract<JobSource, { kind: "twitch-vod" }>> = {}): Extract<JobSource, { kind: "twitch-vod" }> {
  return {
    kind: "twitch-vod",
    vodId: "vod-1",
    broadcasterId: "1234",
    sessionStartedAtMs: 111_222_333,
    vodCreatedAtMs: 1_000,
    vodDurationSec: 3600,
    mutedSegments: null,
    ...overrides,
  };
}

interface WriteRunOptions {
  report?: boolean;
}

/** Lay a run down on disk and return its run directory. */
function writeRun(configDir: string, runId: string, sources: RunSource[], options: WriteRunOptions = {}): string {
  const runDir = path.join(runsRoot(configDir), runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources,
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "render",
    steps: DONE_STEPS,
    heartbeat: 2_000,
    ...(options.report === false ? {} : { report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 } }),
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  return runDir;
}

/** Lay down an already-exported run whose only file source is `recording`. */
function writeExportedRun(configDir: string, runId: string, recording: string): string {
  const runDir = writeRun(configDir, runId, [{ key: "s1", source: fileSource(recording) }]);
  fs.writeFileSync(
    path.join(runDir, HIGHLIGHTS_REVIEW_FILE),
    JSON.stringify({ version: 1, state: "rendered", reelTitleLine: "", vodTitleLine: "", updatedAt: 2_000, exportedAt: 1_000 }),
  );
  return runDir;
}

/** Write a pool index file with the given raw text, returning its path. */
function writePoolIndexText(configDir: string, text: string): string {
  const poolDir = path.join(configDir, "highlights", "pool");
  fs.mkdirSync(poolDir, { recursive: true });
  const indexFile = path.join(poolDir, "pool.json");
  fs.writeFileSync(indexFile, text);
  return indexFile;
}

/** A pool index (v1) with one file-source entry referencing `recording`. */
function poolIndexReferencing(recording: string, version = 1, entries?: unknown[]): string {
  return JSON.stringify({
    version,
    entries: entries ?? [{
      poolId: "p1",
      createdAt: 1,
      origin: { runId: "origin-run", runLabel: path.basename(recording), source: { kind: "file", path: recording, startMs: 0 }, startSec: 10, endSec: 20 },
      collectionIds: [],
    }],
    collections: [],
    sessionPins: {},
  });
}

function sweepWithPool(configDir: string, poolIndexPath: string, now = 5_000, log?: (message: string) => void): Promise<void> {
  const root = runsRoot(configDir);
  return sweepAutoDelete({
    runsRoot: root,
    store: new HighlightsJobStore({ root }),
    settings: { ...defaultHighlights(), autoDeleteSource: true, autoDeleteSourceRetentionDays: 0 },
    now: () => now,
    poolIndexPath,
    ...(log ? { log } : {}),
  });
}

function writeSelection(runDir: string, picks: { startSec: number; endSec: number; sourceKey?: string }[]): void {
  fs.writeFileSync(path.join(runDir, "selection.json"), JSON.stringify({ version: 1, picks, updatedAt: 1 }));
}

function writeProposal(runDir: string, picks: { startSec: number; endSec: number; reason: string; sourceKey?: string }[]): void {
  fs.writeFileSync(
    path.join(runDir, "proposal.json"),
    JSON.stringify({ version: 1, selection: { connectionLabel: "x", model: "m", createdAt: 1, picks } }),
  );
}

function writeTranscript(runDir: string, segments: { start: number; end: number; text: string }[]): void {
  fs.writeFileSync(path.join(runDir, "transcript.json"), JSON.stringify({ segments: segments.map((s) => ({ ...s, words: [] })) }));
}

function makeService(configDir: string, now = 10_000): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => defaultHighlights(),
    media: fakeMedia(),
    whisper: fakeWhisper(),
    now: () => now,
  });
}

/** Write a ready segment map + clip files for one vod pick, returning the tile ids. */
function writeReadyVodMedia(runDir: string, pick: { startSec: number; endSec: number }, vodDurationSec: number, clipIdPrefix: string): string[] {
  const tiles = planTiles([pick], vodDurationSec, "", "");
  const clipsDir = path.join(runDir, "clips");
  fs.mkdirSync(clipsDir, { recursive: true });
  const segments: Record<string, unknown> = {};
  for (const tile of tiles) {
    const localFile = path.join(clipsDir, `${tile.id}.mp4`);
    fs.writeFileSync(localFile, "clip-bytes");
    segments[tile.id] = { state: "ready", clipId: `${clipIdPrefix}-${tile.id}`, localFile, durationSec: tile.durationSec };
  }
  fs.writeFileSync(path.join(runDir, "clips.json"), JSON.stringify({ version: 1, segments }));
  return tiles.map((tile) => tile.id);
}

describe("pool save — file pick (reference entry)", () => {
  it("snapshots the pick with reason + transcript, copies no media, and derives checkbox state", async () => {
    const configDir = tempDir();
    const sourcePath = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(sourcePath, "x".repeat(10));
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: fileSource(sourcePath) }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 40 }]);
    writeProposal(runDir, [{ startSec: 10, endSec: 40, reason: "the payoff" }]);
    writeTranscript(runDir, [{ start: 10, end: 15, text: "hello world" }]);
    const service = makeService(configDir);

    const result = await service.saveRunToPool("run-1");
    expect(result.saved).toBe(1);

    const material = await service.listPoolMaterial();
    expect(material.entries).toHaveLength(1);
    const { entry, availability } = material.entries[0];
    expect(entry.origin.runId).toBe("run-1");
    expect(entry.origin.runLabel).toBe("rec.mp4");
    expect(entry.origin.source).toEqual(fileSource(sourcePath));
    expect(entry.origin.startSec).toBe(10);
    expect(entry.origin.endSec).toBe(40);
    expect(entry.origin.reason).toBe("the payoff");
    expect(entry.origin.transcript).toBe("hello world");
    expect(entry.collectionIds).toEqual([]);
    expect(entry.tiles).toBeUndefined();
    expect(availability).toBe("ready");

    const state = service.poolStateForRun("run-1");
    expect(state.saved).toBe(true);
    expect(state.entryCount).toBe(1);
    expect(state.picksChanged).toBe(false);
    expect(state.hasCopiedMedia).toBe(false);
  });
});

describe("pool save — vod pick", () => {
  it("copies ready tile files with correct manifest fields and leaves no staging dir", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: vodSource() }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 20 }]);
    const tileIds = writeReadyVodMedia(runDir, { startSec: 10, endSec: 20 }, 3600, "clip");
    const service = makeService(configDir);

    await service.saveRunToPool("run-1");

    const material = await service.listPoolMaterial();
    expect(material.entries).toHaveLength(1);
    const { entry, availability } = material.entries[0];
    expect(availability).toBe("ready-copied");
    expect(entry.tiles).toHaveLength(1);
    const tile = entry.tiles![0];
    expect(tile.poolFile).toBe(`${tileIds[0]}.mp4`);
    expect(tile.clipId).toBe(`clip-${tileIds[0]}`);
    expect(tile.coverageStartSec).toBe(5);
    expect(tile.coverageEndSec).toBe(25);
    expect(tile.clipStartSec).toBe(0);
    expect(tile.durationSec).toBe(30);

    // The copied file exists under pool/media/<poolId>/ and no staging dir remains.
    const mediaDir = path.join(configDir, "highlights", "pool", "media", entry.poolId);
    expect(fs.existsSync(path.join(mediaDir, tile.poolFile))).toBe(true);
    const mediaRoot = path.join(configDir, "highlights", "pool", "media");
    expect(fs.readdirSync(mediaRoot).some((name) => name.startsWith(".staging-"))).toBe(false);
  });

  it("records an awaiting entry with clipRefs when clips have not landed, then completes it", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: vodSource() }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 20 }]);
    // Clips created but not ready: a clip id exists, no downloaded file.
    const tiles = planTiles([{ startSec: 10, endSec: 20 }], 3600, "", "");
    const segments: Record<string, unknown> = {};
    for (const tile of tiles) segments[tile.id] = { state: "created", clipId: `clip-${tile.id}` };
    fs.writeFileSync(path.join(runDir, "clips.json"), JSON.stringify({ version: 1, segments }));
    const service = makeService(configDir);

    await service.saveRunToPool("run-1");

    let material = await service.listPoolMaterial();
    expect(material.entries).toHaveLength(1);
    expect(material.entries[0].availability).toBe("awaiting-media");
    expect(material.entries[0].entry.tiles).toBeUndefined();
    expect(material.entries[0].entry.origin.clipRefs).toHaveLength(1);

    // Clips land: mark ready and complete via the hook.
    writeReadyVodMedia(runDir, { startSec: 10, endSec: 20 }, 3600, "clip");
    await service.completePoolMedia("run-1");

    material = await service.listPoolMaterial();
    expect(material.entries[0].availability).toBe("ready-copied");
    expect(material.entries[0].entry.tiles).toHaveLength(1);
  });
});

describe("pool save — re-save replacement and removal", () => {
  it("re-save replaces: entry count stable, old media deleted, pin count stable", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: vodSource() }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 20 }]);
    writeReadyVodMedia(runDir, { startSec: 10, endSec: 20 }, 3600, "clip");
    const service = makeService(configDir);

    await service.saveRunToPool("run-1");
    const first = await service.listPoolMaterial();
    const firstEntry = first.entries[0].entry;

    await service.saveRunToPool("run-1");
    const second = await service.listPoolMaterial();
    expect(second.entries).toHaveLength(1);
    const secondEntry = second.entries[0].entry;
    expect(secondEntry.poolId).not.toBe(firstEntry.poolId);

    // The old copied media directory is gone; the new one is present.
    const mediaRoot = path.join(configDir, "highlights", "pool", "media");
    expect(fs.existsSync(path.join(mediaRoot, firstEntry.poolId))).toBe(false);
    expect(fs.existsSync(path.join(mediaRoot, secondEntry.poolId))).toBe(true);

    // The session pin count is stable at 1 across the replace.
    const index = poolIndex(configDir);
    expect(index.sessionPins).toEqual({ "111222333": 1 });
  });

  it("removing an entry deletes its media and decrements the pin", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: vodSource() }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 20 }]);
    writeReadyVodMedia(runDir, { startSec: 10, endSec: 20 }, 3600, "clip");
    const service = makeService(configDir);

    await service.saveRunToPool("run-1");
    const entry = (await service.listPoolMaterial()).entries[0].entry;
    expect(poolIndex(configDir).sessionPins).toEqual({ "111222333": 1 });

    await service.removePoolEntry(entry.poolId);

    const material = await service.listPoolMaterial();
    expect(material.entries).toHaveLength(0);
    expect(fs.existsSync(path.join(configDir, "highlights", "pool", "media", entry.poolId))).toBe(false);
    expect(poolIndex(configDir).sessionPins).toEqual({});
  });
});

describe("pool save — unknown source key refusal (SB1)", () => {
  it("rejects when a pick names an unknown source and saves nothing", async () => {
    const configDir = tempDir();
    const sourcePath = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(sourcePath, "x".repeat(10));
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: fileSource(sourcePath) }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 40, sourceKey: "s9" }]);
    const service = makeService(configDir);

    await expect(service.saveRunToPool("run-1")).rejects.toThrow(
      "One of the picks names a source that is not part of this run, so nothing was saved.",
    );

    const material = await service.listPoolMaterial();
    expect(material.entries).toHaveLength(0);
    expect(service.poolStateForRun("run-1").saved).toBe(false);
  });

  it("leaves pre-existing entries for the run unchanged when a later save refuses", async () => {
    const configDir = tempDir();
    const sourcePath = path.join(tempDir(), "rec.mp4");
    fs.writeFileSync(sourcePath, "x".repeat(10));
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: fileSource(sourcePath) }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 40 }]);
    writeProposal(runDir, [{ startSec: 10, endSec: 40, reason: "first" }]);
    writeTranscript(runDir, [{ start: 10, end: 15, text: "hello" }]);
    const service = makeService(configDir);
    await service.saveRunToPool("run-1");
    const before = (await service.listPoolMaterial()).entries[0].entry;

    // A pick with a bogus source key joins the selection; the re-save refuses.
    writeSelection(runDir, [{ startSec: 10, endSec: 40 }, { startSec: 50, endSec: 60, sourceKey: "s9" }]);
    await expect(service.saveRunToPool("run-1")).rejects.toThrow(
      "One of the picks names a source that is not part of this run, so nothing was saved.",
    );

    const material = await service.listPoolMaterial();
    expect(material.entries).toHaveLength(1);
    expect(material.entries[0].entry.poolId).toBe(before.poolId);
  });
});

describe("pool save — vod clip-transcript excerpt (SB1)", () => {
  it("reads a vod source's clip-transcript.json for a multi-source run", async () => {
    const configDir = tempDir();
    const filePath = path.join(tempDir(), "a.mp4");
    fs.writeFileSync(filePath, "x");
    const runDir = writeRun(configDir, "run-1", [
      { key: "s1", source: fileSource(filePath) },
      { key: "s2", source: vodSource() },
    ]);
    writeSelection(runDir, [{ startSec: 10, endSec: 30, sourceKey: "s2" }]);
    const s2Dir = path.join(runDir, "sources", "s2");
    fs.mkdirSync(s2Dir, { recursive: true });
    // The prep step's honest-empty transcript, and the real clip transcript.
    fs.writeFileSync(path.join(s2Dir, "transcript.json"), JSON.stringify({ segments: [] }));
    fs.writeFileSync(path.join(s2Dir, "clip-transcript.json"), JSON.stringify({
      segments: [{ start: 12, end: 14, text: "the payoff", words: [] }],
    }));
    const service = makeService(configDir);

    await service.saveRunToPool("run-1");

    const material = await service.listPoolMaterial();
    expect(material.entries).toHaveLength(1);
    expect(material.entries[0].entry.origin.transcript).toBe("the payoff");
  });
});

describe("pool collections", () => {
  it("create / rename / delete-untags-only, and multi-tags one entry", async () => {
    const configDir = tempDir();
    const store = new HighlightsPoolStore({ configDir });
    const a = await store.createCollection("Favorites");
    const b = await store.createCollection("Laughs");

    const entry: PoolEntry = {
      poolId: "p1",
      createdAt: 1,
      origin: { runId: "r1", runLabel: "rec.mp4", source: { kind: "file", path: "/tmp/rec.mp4", startMs: 0 }, startSec: 10, endSec: 40 },
      collectionIds: [a.collectionId, b.collectionId],
    };
    await store.addEntries([entry]);
    expect(store.entriesForRun("r1")[0].collectionIds).toEqual([a.collectionId, b.collectionId]);

    await store.renameCollection(a.collectionId, "Best");
    await store.deleteCollection(b.collectionId);
    // Deleting a collection untags the entry but leaves it (and its media) intact.
    expect(store.entriesForRun("r1")[0].collectionIds).toEqual([a.collectionId]);
    expect(store.list().collections.map((collection) => collection.collectionId)).toEqual([a.collectionId]);
    expect(store.list().collections[0].name).toBe("Best");
    expect(store.list().entries).toHaveLength(1);
  });
});

describe("session pin", () => {
  function signals(startedAtMs: number): HighlightSignals {
    return { version: 1, startedAtMs, buckets: [], events: [] };
  }

  it("prune keeps a pinned session's row AND signals file, and still prunes an unpinned old session", async () => {
    const configDir = tempDir();
    const now = 1_700_000_000_000;
    const pinnedId = "100";
    const unpinnedId = "101";
    const store = new SessionStore({ configDir, now: () => now, isPinned: (id) => id === pinnedId });
    const old = now - 100 * 24 * 3600 * 1000;
    await store.writeSession(signals(Number(pinnedId)), old);
    await store.writeSession(signals(Number(unpinnedId)), old);

    const rows = store.list();
    expect(rows.map((row) => row.sessionId)).toContain(pinnedId);
    expect(rows.map((row) => row.sessionId)).not.toContain(unpinnedId);
    const signalsDir = path.join(configDir, "highlights", "sessions");
    expect(fs.existsSync(path.join(signalsDir, `${pinnedId}.signals.json`))).toBe(true);
    expect(fs.existsSync(path.join(signalsDir, `${unpinnedId}.signals.json`))).toBe(false);
  });

  // #836(a): the pin answer and the persisted count are derived from entries,
  // so a drifted in-memory counter cannot retain a session forever.
  it("ignores a drifted pin counter and persists only the derived count", async () => {
    const configDir = tempDir();
    const entry: PoolEntry = {
      poolId: "p1",
      createdAt: 1,
      origin: { runId: "r1", runLabel: "Past Broadcast", source: vodSource(), startSec: 10, endSec: 20 },
      collectionIds: [],
    };
    writePoolIndexText(configDir, JSON.stringify({
      version: 1,
      entries: [entry],
      collections: [],
      sessionPins: { "111222333": 99 },
    }));
    const store = new HighlightsPoolStore({ configDir });
    // Simulate drift in the trusted counter (the old shape trusted this).
    (store as unknown as { sessionPins: Record<string, number> }).sessionPins = { "999": 5, "111222333": 42 };
    expect(store.isSessionPinned("999")).toBe(false);
    expect(store.isSessionPinned("111222333")).toBe(true);

    await store.removeEntry("p1");
    expect(poolIndex(configDir).sessionPins).toEqual({});
  });

  it("the service wires the pool pin: a vod entry keeps its archived session through a prune", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: vodSource({ sessionStartedAtMs: 111_222_333 }) }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 20 }]);
    writeReadyVodMedia(runDir, { startSec: 10, endSec: 20 }, 3600, "clip");
    const service = makeService(configDir, 1_700_000_000_000);
    await service.saveRunToPool("run-1");

    // Write an old archived session for the same id; it is pool-pinned, so a
    // later prune (triggered by another writeSession) must keep it.
    await service.archiveSession(signals(111_222_333), 111_222_333 + 1000);
    // Force a prune by writing a newer session beyond the retention count.
    for (let i = 0; i < 60; i += 1) {
      await service.archiveSession(signals(1_700_000_000_000 - i * 1000), 1_700_000_000_000 - i * 1000 + 500);
    }
    const rows = await service.listSessions();
    expect(rows.map((row) => row.sessionId)).toContain("111222333");
    await expect(service.readSessionSignals("111222333")).resolves.not.toBeNull();
  });
});

describe("pool availability", () => {
  it("reports ready-copied for a copied vod entry, ready for a file entry, awaiting-media before clips land", async () => {
    const configDir = tempDir();
    const filePath = path.join(tempDir(), "a.mp4");
    fs.writeFileSync(filePath, "x");
    writeRun(configDir, "file-run", [{ key: "s1", source: fileSource(filePath) }]);
    fs.writeFileSync(path.join(runsRoot(configDir), "file-run", "selection.json"), JSON.stringify({ version: 1, picks: [{ startSec: 10, endSec: 40 }], updatedAt: 1 }));
    writeRun(configDir, "vod-ready", [{ key: "s1", source: vodSource({ vodId: "vod-ready" }) }]);
    writeSelection(path.join(runsRoot(configDir), "vod-ready"), [{ startSec: 10, endSec: 20 }]);
    writeReadyVodMedia(path.join(runsRoot(configDir), "vod-ready"), { startSec: 10, endSec: 20 }, 3600, "c");
    writeRun(configDir, "vod-awaiting", [{ key: "s1", source: vodSource({ vodId: "vod-awaiting" }) }]);
    writeSelection(path.join(runsRoot(configDir), "vod-awaiting"), [{ startSec: 10, endSec: 20 }]);
    const awaitingTiles = planTiles([{ startSec: 10, endSec: 20 }], 3600, "", "");
    const awaitingSegments: Record<string, unknown> = {};
    for (const tile of awaitingTiles) awaitingSegments[tile.id] = { state: "created", clipId: `c-${tile.id}` };
    fs.writeFileSync(path.join(runsRoot(configDir), "vod-awaiting", "clips.json"), JSON.stringify({ version: 1, segments: awaitingSegments }));

    const service = makeService(configDir);
    await service.saveRunToPool("file-run");
    await service.saveRunToPool("vod-ready");
    await service.saveRunToPool("vod-awaiting");

    const byRun = new Map((await service.listPoolMaterial()).entries.map((item) => [item.entry.origin.runId, item.availability]));
    expect(byRun.get("file-run")).toBe("ready");
    expect(byRun.get("vod-ready")).toBe("ready-copied");
    expect(byRun.get("vod-awaiting")).toBe("awaiting-media");
  });

  it("reports re-derivable for a discarded vod run with clipRefs", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "vod-run", [{ key: "s1", source: vodSource() }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 20 }]);
    const tiles = planTiles([{ startSec: 10, endSec: 20 }], 3600, "", "");
    const segments: Record<string, unknown> = {};
    for (const tile of tiles) segments[tile.id] = { state: "created", clipId: `c-${tile.id}` };
    fs.writeFileSync(path.join(runDir, "clips.json"), JSON.stringify({ version: 1, segments }));
    const service = makeService(configDir);

    await service.saveRunToPool("vod-run");
    await service.discardRun("vod-run");

    const material = await service.listPoolMaterial();
    expect(material.entries).toHaveLength(1);
    expect(material.entries[0].availability).toBe("re-derivable");
  });

  it("reports unavailable for a deleted recording even with its sidecar still present", async () => {
    const configDir = tempDir();
    const sourcePath = path.join(tempDir(), "gone.mp4");
    fs.writeFileSync(sourcePath, "x");
    const runDir = writeRun(configDir, "file-run", [{ key: "s1", source: fileSource(sourcePath) }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 40 }]);
    const service = makeService(configDir);
    await service.saveRunToPool("file-run");

    // Delete the recording but leave the sidecar: the check reads the recording
    // itself, never its `.signals.json`.
    fs.writeFileSync(`${sourcePath}.signals.json`, JSON.stringify({ version: 1, startedAtMs: 1, buckets: [], events: [] }));
    fs.rmSync(sourcePath);

    const material = await service.listPoolMaterial();
    expect(material.entries[0].availability).toBe("unavailable");
    expect(material.entries[0].reason).toBe("The recording is missing.");
  });
});

describe("discard tombstone", () => {
  it("discardRun tombstones: a late write no-ops, the directory does not reappear, read returns null", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root });
    const manifest = await store.createRun({ kind: "file", path: "/tmp/a.mp4", startMs: 0 });
    const finished: JobManifest = {
      ...manifest,
      report: { status: "success", summary: "done", artifacts: {}, finishedAt: 1_000 },
      steps: { ...manifest.steps, render: { status: "running" } },
    };
    await store.write(finished);

    await store.discardRun(manifest.runId);

    expect(store.read(manifest.runId)).toBeNull();
    await store.write(finished);
    expect(fs.existsSync(store.dirOf(manifest.runId))).toBe(false);
    expect(store.read(manifest.runId)).toBeNull();
  });

  it("discarding a run with a post-report step running quiesces it and removes the directory", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "run-1", [{ key: "s1", source: fileSource("/tmp/a.mp4") }]);
    // A report with a still-running post-report step.
    const manifest = JSON.parse(fs.readFileSync(path.join(runDir, "job.json"), "utf8")) as JobManifest;
    manifest.steps.render = { status: "running" };
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    const service = makeService(configDir);

    await service.discardRun("run-1");

    expect(fs.existsSync(runDir)).toBe(false);
    expect(service.listRuns()).toEqual([]);
  });

  it("discarding leaves pool entries intact (a copied entry stays ready-copied)", async () => {
    const configDir = tempDir();
    const runDir = writeRun(configDir, "vod-run", [{ key: "s1", source: vodSource() }]);
    writeSelection(runDir, [{ startSec: 10, endSec: 20 }]);
    writeReadyVodMedia(runDir, { startSec: 10, endSec: 20 }, 3600, "clip");
    const service = makeService(configDir);
    await service.saveRunToPool("vod-run");

    await service.discardRun("vod-run");

    const material = await service.listPoolMaterial();
    expect(material.entries).toHaveLength(1);
    expect(material.entries[0].availability).toBe("ready-copied");
  });
});

describe("sweep pool protection fails closed (#776)", () => {
  it("keeps a pool-referenced recording when the pool index is corrupt JSON", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "pooled.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeExportedRun(configDir, "run-a", recording);
    const poolIndexPath = writePoolIndexText(configDir, "{not json");
    const messages: string[] = [];

    await sweepWithPool(configDir, poolIndexPath, 5_000, (message) => messages.push(message));

    expect(fs.existsSync(recording)).toBe(true);
    expect(messages).toContain("The pool index could not be read, so no recordings were deleted.");
  });

  it("keeps a pool-referenced recording when the pool index has the wrong version", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "pooled.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeExportedRun(configDir, "run-a", recording);
    const poolIndexPath = writePoolIndexText(configDir, poolIndexReferencing(recording, 2));

    await sweepWithPool(configDir, poolIndexPath);

    expect(fs.existsSync(recording)).toBe(true);
  });

  it("keeps a pool-referenced recording when an entry row is malformed", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "pooled.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeExportedRun(configDir, "run-a", recording);
    const poolIndexPath = writePoolIndexText(configDir, poolIndexReferencing(recording, 1, [42]));

    await sweepWithPool(configDir, poolIndexPath);

    expect(fs.existsSync(recording)).toBe(true);
  });

  it("deletes an otherwise-eligible recording when no pool index exists", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "stream.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeExportedRun(configDir, "run-a", recording);
    const missingIndex = path.join(configDir, "highlights", "pool", "pool.json");

    await sweepWithPool(configDir, missingIndex);

    expect(fs.existsSync(recording)).toBe(false);
    const manifest = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), "run-a", "job.json"), "utf8")) as JobManifest;
    expect(manifest.cleanup?.flatMap((event) => event.deleted)).toContainEqual({ path: recording, sizeBytes: 30, rule: "source" });
  });

  it("keeps a pool-referenced recording with a valid index", async () => {
    const configDir = tempDir();
    const recording = path.join(tempDir(), "pooled.mp4");
    fs.writeFileSync(recording, "x".repeat(30));
    writeExportedRun(configDir, "run-a", recording);
    const poolIndexPath = writePoolIndexText(configDir, poolIndexReferencing(recording));

    await sweepWithPool(configDir, poolIndexPath);

    expect(fs.existsSync(recording)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(path.join(runsRoot(configDir), "run-a", "job.json"), "utf8")) as JobManifest;
    expect(manifest.cleanup?.flatMap((event) => event.skipped)).toContainEqual({ path: recording, reason: "Saved for a future compilation." });
  });
});
