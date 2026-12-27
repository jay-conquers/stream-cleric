import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import { CLIPS_MAP_FILE, readSegmentMap, writeSegmentMap } from "../src/main/highlights/clips";
import { setDurablePerformer, flushDurableWrites, writeAtomically, enqueueDurableWrite } from "../src/shared/durable-write";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import { defaultHighlights, type JobManifest, type JobSource } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import type { ClipsProvider } from "../src/main/highlights/clips";
import { Helix } from "../src/main/twitch/helix";
import type { HelixClip, ClipDownload } from "../src/main/twitch/helix";
import type { HighlightSignals } from "../src/shared/highlights-signals";

const dirs: string[] = [];

afterEach(() => {
  setDurablePerformer(null);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ap2-clips-"));
  dirs.push(dir);
  return dir;
}

const BASE = Date.parse("2026-12-25T12:00:00Z");
const MIN = 60_000;

const VOD_SOURCE: JobSource = {
  kind: "twitch-vod",
  vodId: "vod-1",
  broadcasterId: "broadcaster-123",
  sessionStartedAtMs: BASE,
  vodCreatedAtMs: BASE,
  vodDurationSec: 3600,
  mutedSegments: null,
  title: "Past Broadcast",
};

const PICKS = [{ startSec: 10, endSec: 30 }];

/** The single tile `planTiles` produces for PICKS: id, offset, and duration. */
const TILE = { id: "t5000-35000", vodOffsetSec: 40, durationSec: 40 };

function signals(startedAtMs: number, buckets: number[] = [], events: HighlightSignals["events"] = []): HighlightSignals {
  return { version: 1, startedAtMs, buckets, events };
}

function fakeMedia(): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs: 40_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
  } as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {
    transcribe: async () => ({
      ok: true as const,
      segments: [{ start: 0, end: 1, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] }],
    }),
  } as unknown as WhisperHelper;
}

function fakeFetch(): typeof fetch {
  return (async () => new Response("fake-clip-bytes", { status: 200 })) as typeof fetch;
}

/** A HelixClip matching one tile's clip (for reconciliation fixtures). */
function clip(overrides: Partial<HelixClip> & { id: string }): HelixClip {
  return {
    vodId: "vod-1",
    vodOffsetSec: TILE.vodOffsetSec,
    durationSec: TILE.durationSec,
    url: null,
    createdAt: new Date(BASE).toISOString(),
    title: null,
    viewCount: null,
    language: null,
    state: "ready",
    ...overrides,
  };
}

function downloadRow(clipId: string): ClipDownload {
  return { clipId, landscapeUrl: "https://downloads.twitch.tv/clip.mp4", portraitUrl: null };
}

/** A provider whose every method succeeds; override per-test. */
function provider(overrides: Partial<ClipsProvider> = {}): ClipsProvider {
  return {
    tokenUserId: async () => "broadcaster-123",
    createClipFromVod: async () => ({ id: "clip-new", editUrl: "https://clips.twitch.tv/edit/clip-new" }),
    getClipsById: async (ids) => ids.map((id) => ({ ...clip({ id }), state: "ready" })),
    getClipDownloads: async ({ clipIds }) => clipIds.map((clipId) => downloadRow(clipId)),
    listClipsByBroadcaster: async () => [],
    ...overrides,
  };
}

/** Lay a finished twitch-vod run down on disk, ready for `startReview`. */
async function writeTwitchRun(root: string, source: JobSource = VOD_SOURCE): Promise<{ store: HighlightsJobStore; manifest: JobManifest }> {
  const store = new HighlightsJobStore({ root, now: () => BASE });
  const manifest = await store.createRun(source);
  await store.write({ ...manifest, noTranscript: true, report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: BASE } });
  fs.writeFileSync(path.join(store.dirOf(manifest.runId), HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks: PICKS, updatedAt: BASE }));
  return { store, manifest };
}

function runnerFor(store: HighlightsJobStore, clips: ClipsProvider): HighlightsRunner {
  return new HighlightsRunner({
    store,
    media: fakeMedia(),
    whisper: fakeWhisper(),
    settings: () => defaultHighlights(),
    now: () => BASE,
    clips,
    fetchImpl: fakeFetch(),
  });
}

const waitFor = async (condition: () => boolean, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5));
  }
};

// ---------------------------------------------------------------------------
// #771 — session signals mapped onto the VOD timeline
// ---------------------------------------------------------------------------

describe("#771 session signals map onto the VOD timeline", () => {
  function vodRunner(root: string, sig: HighlightSignals): { runner: HighlightsRunner; store: HighlightsJobStore } {
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      sessionSignals: () => sig,
    });
    return { runner, store };
  }

  async function candidatesFor(source: JobSource, sig: HighlightSignals): Promise<{ startSec: number; endSec: number }[]> {
    const root = tempDir();
    const { runner, store } = vodRunner(root, sig);
    const manifest = await runner.startRunFromSource(source);
    const parsed = JSON.parse(fs.readFileSync(path.join(store.dirOf(manifest.runId), "candidates.json"), "utf8")) as {
      candidates: { startSec: number; endSec: number }[];
    };
    return parsed.candidates;
  }

  it("maps a record-before-live session (starts ~10 min before the VOD) onto the VOD timeline", async () => {
    // Session starts 10 minutes BEFORE the VOD. A follow at VOD+5 min is the
    // true 300 s offset; the buggy session-relative zero would place it at ~900 s.
    const source: JobSource = { ...VOD_SOURCE, sessionStartedAtMs: BASE - 10 * MIN };
    const sig = signals(BASE - 10 * MIN, [], [{ atMs: BASE + 5 * MIN, kind: "follow" }]);
    const candidates = await candidatesFor(source, sig);
    expect(candidates.length).toBeGreaterThan(0);
    // A single follow seed snaps to [295, 305] around the 300 s VOD offset.
    expect(candidates[0].startSec).toBe(295);
    expect(candidates[0].endSec).toBe(305);
  });

  it("maps a restart session (starts ~20 min after the VOD) onto the VOD timeline", async () => {
    // Session starts 20 minutes AFTER the VOD. A follow at VOD+25 min is the
    // true 1500 s offset; the buggy session-relative zero would place it at ~300 s.
    const source: JobSource = { ...VOD_SOURCE, sessionStartedAtMs: BASE + 20 * MIN };
    const sig = signals(BASE + 20 * MIN, [], [{ atMs: BASE + 25 * MIN, kind: "follow" }]);
    const candidates = await candidatesFor(source, sig);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0].startSec).toBe(1495);
    expect(candidates[0].endSec).toBe(1505);
  });

  it("drops signals outside the VOD window instead of clamping them to the edge", async () => {
    // A pre-VOD event (negative offset) must not seed a spurious [0, 10]
    // candidate at the VOD's edge; the in-VOD event still seeds its candidate.
    const source: JobSource = { ...VOD_SOURCE, sessionStartedAtMs: BASE - 10 * MIN };
    const sig = signals(BASE - 10 * MIN, [], [
      { atMs: BASE - 5 * MIN, kind: "follow" }, // before the VOD
      { atMs: BASE + 5 * MIN, kind: "follow" }, // VOD offset 300 s
    ]);
    const candidates = await candidatesFor(source, sig);
    expect(candidates.some((candidate) => candidate.startSec === 295)).toBe(true);
    expect(candidates.some((candidate) => candidate.startSec === 0)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// #772 — durable create intent + reconciliation
// ---------------------------------------------------------------------------

describe("#772 durable create intent + reconciliation", () => {
  it("adopts an existing clip via reconciliation and never creates a duplicate", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    // The crashed state: an attempt was marked (marker) but the id write was lost.
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { [TILE.id]: { state: "failed", createAttemptedAtMs: BASE, reason: "The clip could not be created." } },
    }));
    let creates = 0;
    const clips = provider({
      createClipFromVod: async () => {
        creates += 1;
        return { id: "clip-duplicate", editUrl: "https://clips.twitch.tv/edit" };
      },
      listClipsByBroadcaster: async () => [clip({ id: "orphan-1" })],
    });
    const runner = runnerFor(store, clips);
    await runner.startReview(manifest.runId);

    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments[TILE.id]).toMatchObject({ clipId: "orphan-1", state: "ready" });
    expect(creates).toBe(0);
  });

  it("adopts an orphan that arrives on the second page of the broadcaster listing, without creating", async () => {
    const root = tempDir();
    const source: JobSource = { ...VOD_SOURCE, broadcasterId: "123456" };
    const { store, manifest } = await writeTwitchRun(root, source);
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { [TILE.id]: { state: "failed", createAttemptedAtMs: BASE, reason: "The clip could not be created." } },
    }));

    // A real Helix whose listing fetch serves two pages: page one has an
    // unrelated clip and a cursor; page two carries the matching orphan.
    const afters: (string | null)[] = [];
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        const after = url.searchParams.get("after");
        afters.push(after);
        if (after !== "cursor-1") {
          return new Response(
            JSON.stringify({
              data: [
                { id: "unrelated-1", video_id: "vod-1", vod_offset: 999, duration: 40, created_at: new Date(BASE).toISOString(), url: "", view_count: 0, language: "en" },
              ],
              pagination: { cursor: "cursor-1" },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              { id: "orphan-1", video_id: "vod-1", vod_offset: TILE.vodOffsetSec, duration: TILE.durationSec, created_at: new Date(BASE).toISOString(), url: "", view_count: 0, language: "en" },
            ],
          }),
          { status: 200 },
        );
      },
    });

    let creates = 0;
    const clips = provider({
      tokenUserId: async () => "123456",
      createClipFromVod: async () => {
        creates += 1;
        return { id: "clip-duplicate", editUrl: "https://clips.twitch.tv/edit" };
      },
      listClipsByBroadcaster: (input, signal) => helix.listClipsByBroadcaster(input, signal),
    });
    const runner = runnerFor(store, clips);
    await runner.startReview(manifest.runId);

    // The listing followed the cursor onto the second page.
    expect(afters).toEqual([null, "cursor-1"]);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments[TILE.id]).toMatchObject({ clipId: "orphan-1", state: "ready" });
    expect(creates).toBe(0);
  });

  it("adopts an orphan created up to 5 minutes before the marker (clock slack)", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { [TILE.id]: { state: "failed", createAttemptedAtMs: BASE, reason: "The clip could not be created." } },
    }));
    let creates = 0;
    // A local clock ~2 min ahead of Twitch's: the orphan's `created_at` reads
    // 2 min before the marker, past the old 60 s slack but within 300 s.
    const clips = provider({
      createClipFromVod: async () => {
        creates += 1;
        return { id: "clip-duplicate", editUrl: "https://clips.twitch.tv/edit" };
      },
      listClipsByBroadcaster: async () => [clip({ id: "orphan-1", createdAt: new Date(BASE - 2 * MIN).toISOString() })],
    });
    const runner = runnerFor(store, clips);
    await runner.startReview(manifest.runId);

    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments[TILE.id]).toMatchObject({ clipId: "orphan-1", state: "ready" });
    expect(creates).toBe(0);
  });

  it("creates fresh when reconciliation finds zero matches", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { [TILE.id]: { state: "failed", createAttemptedAtMs: BASE, reason: "The clip could not be created." } },
    }));
    let creates = 0;
    const clips = provider({
      createClipFromVod: async () => {
        creates += 1;
        return { id: "clip-fresh", editUrl: "https://clips.twitch.tv/edit" };
      },
      listClipsByBroadcaster: async () => [],
    });
    const runner = runnerFor(store, clips);
    await runner.startReview(manifest.runId);

    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments[TILE.id]).toMatchObject({ clipId: "clip-fresh", state: "ready" });
    expect(creates).toBe(1);
  });

  it("fails the segment on ambiguity and never creates", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { [TILE.id]: { state: "failed", createAttemptedAtMs: BASE, reason: "The clip could not be created." } },
    }));
    let creates = 0;
    const clips = provider({
      createClipFromVod: async () => {
        creates += 1;
        return { id: "clip-guess", editUrl: "https://clips.twitch.tv/edit" };
      },
      listClipsByBroadcaster: async () => [clip({ id: "orphan-a" }), clip({ id: "orphan-b" })],
    });
    const runner = runnerFor(store, clips);
    await runner.startReview(manifest.runId);

    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments[TILE.id]).toMatchObject({ state: "failed" });
    expect(map.segments[TILE.id].clipId).toBeUndefined();
    expect(map.segments[TILE.id].reason).toMatch(/could not be told apart/);
    expect(creates).toBe(0);
  });

  it("does not create when the intent marker cannot be persisted", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    // Fail only the clips.json write (the intent marker), not the manifest writes.
    setDurablePerformer(async (request) => {
      if (request.file.endsWith(CLIPS_MAP_FILE)) throw new Error("disk full");
      await writeAtomically(request.file, request.data);
    });
    let creates = 0;
    const clips = provider({
      createClipFromVod: async () => {
        creates += 1;
        return { id: "clip-never", editUrl: "https://clips.twitch.tv/edit" };
      },
    });
    const runner = runnerFor(store, clips);
    await runner.startReview(manifest.runId);
    await flushDurableWrites();

    expect(creates).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// #773 — AbortSignal threading + stale-snapshot guard
// ---------------------------------------------------------------------------

describe("#773 abort signal threading + stale-snapshot guard", () => {
  it("forwards the abort to a hanging create and does not create a second clip on retry", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);

    let createCount = 0;
    let observedSignal: AbortSignal | undefined;
    const orphaned: HelixClip[] = [];
    const clips = provider({
      createClipFromVod: async (input, signal) => {
        createCount += 1;
        observedSignal = signal;
        // Hang until the step's signal fires, then land the clip (as a stalled
        // Twitch response would, after the step already gave up).
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          else signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        const created = clip({ id: "clip-1", vodId: input.vodId, vodOffsetSec: input.vodOffsetSec, durationSec: input.durationSec });
        orphaned.push(created);
        return { id: created.id, editUrl: "https://clips.twitch.tv/edit/clip-1" };
      },
      listClipsByBroadcaster: async () => orphaned,
    });
    const runner = runnerFor(store, clips);

    const pending = runner.startReview(manifest.runId);
    await waitFor(() => createCount === 1);
    const cancelled = await runner.cancel(manifest.runId);
    expect(cancelled.report?.status).toBe("cancelled");
    await pending;

    // The provider observed the abort.
    expect(observedSignal?.aborted).toBe(true);

    // The retry reconciles the orphan and never creates a second clip.
    await runner.startReview(manifest.runId);
    await waitFor(() => readSegmentMap(store.dirOf(manifest.runId)).segments[TILE.id]?.state === "ready");
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments[TILE.id]).toMatchObject({ clipId: "clip-1", state: "ready" });
    expect(createCount).toBe(1);
  });

  it("does not regress the on-disk map when a detached create from an aborted pass completes late", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let createCount = 0;
    const clips = provider({
      // First create ignores the signal and hangs until a manual release, so it
      // completes only AFTER the retry has already persisted its own clip.
      createClipFromVod: async (_input, _signal) => {
        createCount += 1;
        if (createCount === 1) {
          await gate;
          return { id: "clip-1", editUrl: "https://clips.twitch.tv/edit/clip-1" };
        }
        return { id: "clip-2", editUrl: "https://clips.twitch.tv/edit/clip-2" };
      },
      listClipsByBroadcaster: async () => [],
    });
    const runner = runnerFor(store, clips);

    const pending = runner.startReview(manifest.runId);
    await waitFor(() => createCount === 1);
    await runner.cancel(manifest.runId);
    await pending;

    // The retry creates a fresh clip (no orphan to adopt).
    await runner.startReview(manifest.runId);
    await waitFor(() => readSegmentMap(store.dirOf(manifest.runId)).segments[TILE.id]?.clipId === "clip-2");
    expect(readSegmentMap(store.dirOf(manifest.runId)).segments[TILE.id]).toMatchObject({ clipId: "clip-2", state: "ready" });

    // The detached first create now completes; it must not regress the map.
    release();
    await flushDurableWrites();
    await new Promise((r) => setTimeout(r, 30));

    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments[TILE.id]).toMatchObject({ clipId: "clip-2", state: "ready" });
  });

  it("merge-on-write preserves a persisted clipId that a stale snapshot lacks", async () => {
    const dir = tempDir();
    await writeSegmentMap(dir, { version: 1, segments: { [TILE.id]: { state: "created", clipId: "clip-retry" } } });
    // A stale snapshot (a detached write) that lacks the persisted clipId.
    await writeSegmentMap(dir, { version: 1, segments: { [TILE.id]: { state: "pending" } } });
    expect(readSegmentMap(dir).segments[TILE.id]).toMatchObject({ clipId: "clip-retry" });
  });

  it("does not regress a fresh clipId that is still in the write lane (merge moved into the lane)", async () => {
    const dir = tempDir();
    const file = path.join(dir, CLIPS_MAP_FILE);

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    setDurablePerformer(async (request) => {
      started += 1;
      if (started === 1) {
        // Park the fresh clipId write in flight, before its rename lands.
        await gate;
      }
      await writeAtomically(request.file, request.data);
    });

    // The fresher write persists the clipId as a normal durable write.
    const fresh = enqueueDurableWrite(
      file,
      Buffer.from(JSON.stringify({ version: 1, segments: { [TILE.id]: { state: "created", clipId: "clip-fresh" } } })),
    );

    // Wait until the fresh write is in flight (its bytes have not landed yet).
    await waitFor(() => started === 1);

    // A stale snapshot lacking the clipId calls writeSegmentMap while the
    // fresh write is still queued behind it in the lane. Pre-SB2 the merge
    // reads the file synchronously here — before the fresh bytes land — and
    // enqueues a stale payload that regresses the clipId after it lands.
    const stale = writeSegmentMap(dir, { version: 1, segments: { [TILE.id]: { state: "pending" } } });

    release();
    await fresh;
    await stale;
    await flushDurableWrites();

    expect(readSegmentMap(dir).segments[TILE.id]).toMatchObject({ clipId: "clip-fresh" });
  });

  it("does not adopt or write when a reconcile resolves after the step aborted", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { [TILE.id]: { state: "failed", createAttemptedAtMs: BASE, reason: "The clip could not be created." } },
    }));

    // The listing hangs until the step signal aborts, then returns a matching
    // orphan — the provider resolving despite the abort (#773).
    let observedSignal: AbortSignal | undefined;
    const clips = provider({
      listClipsByBroadcaster: async (_input, signal) => {
        observedSignal = signal;
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          else signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return [clip({ id: "orphan-1" })];
      },
    });
    const runner = runnerFor(store, clips);

    const pending = runner.startReview(manifest.runId);
    await waitFor(() => observedSignal !== undefined);
    await runner.cancel(manifest.runId);
    await pending;

    expect(observedSignal?.aborted).toBe(true);
    // The orphan was surfaced but the step had already aborted: no adoption,
    // no write. The marker on disk still carries the unknown state.
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments[TILE.id].clipId).toBeUndefined();
    expect(map.segments[TILE.id].state).toBe("failed");
    expect(map.segments[TILE.id].createAttemptedAtMs).toBe(BASE);
  });
});
