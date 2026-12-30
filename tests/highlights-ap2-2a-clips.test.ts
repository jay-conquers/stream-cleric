// Adversarial Pass 2 Wave 2, Batch 2A — clip-pull & multi-source correctness.
// #796 (bound re-resolution), #797 (streamId capture + matcher refusal),
// #798 (record-before-live), #799 (re-archive preservation), #800 (confirm poll
// in-flight deadline), #801 (proposal sourceKey), #802 (render-spec defaulted
// recompute), #803 (transcription cache + no-clobber), #872 (clip-title cap).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLIPS_CONFIRM_BUDGET_MS, CLIPS_DOWNLOAD_WINDOW_MS, CLIPS_MAP_FILE, clipTitle, CLIP_TITLE_MAX, readSegmentMap } from "../src/main/highlights/clips";
import { matchVod, SessionStore } from "../src/main/highlights/sessions";
import { HighlightsService, type VideosProvider } from "../src/main/highlights/service";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import { DEFAULT_RENDER_SOURCE, ensureRenderSpec, readRenderSpec, RENDER_SPEC_FILE } from "../src/main/highlights/render-spec";
import { readProposal, writeSelectionProposal, savePicksWithProposalWithdrawal } from "../src/main/highlights/proposal";
import { Helix } from "../src/main/twitch/helix";
import { defaultHighlights, type JobManifest, type JobSource, type RunSource } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import type { ClipsProvider } from "../src/main/highlights/clips";
import type { ArchivedVideo, ClipDownload, HelixClip } from "../src/main/twitch/helix";
import type { HighlightSignals } from "../src/shared/highlights-signals";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ap2-2a-"));
  dirs.push(dir);
  return dir;
}

const BASE = Date.parse("2026-12-25T12:00:00Z");
const MIN = 60_000;
const HOUR = 3600_000;

function signals(startedAtMs: number, buckets: number[] = [], events: HighlightSignals["events"] = []): HighlightSignals {
  return { version: 1, startedAtMs, buckets, events };
}

function vod(patch: Partial<ArchivedVideo> = {}): ArchivedVideo {
  return {
    id: "vod-1",
    streamId: null,
    title: "Past Broadcast",
    createdAt: new Date(BASE).toISOString(),
    publishedAt: new Date(BASE + HOUR).toISOString(),
    durationSec: 3600,
    mutedSegments: null,
    ...patch,
  };
}

function fakeVideos(sequence: ArchivedVideo[][]): { provider: VideosProvider; calls: () => number } {
  let index = 0;
  let calls = 0;
  return {
    calls: () => calls,
    provider: {
      broadcasterId: async () => "123",
      getArchivedVideos: async () => {
        calls += 1;
        return sequence[Math.min(index++, sequence.length - 1)];
      },
    },
  };
}

function makeService(dir: string, videos?: VideosProvider): HighlightsService {
  return new HighlightsService({
    configDir: dir,
    settings: () => defaultHighlights(),
    media: {} as unknown as MediaRunner,
    whisper: {} as unknown as WhisperHelper,
    videos,
  });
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
const TILE = { id: "t5000-35000", vodOffsetSec: 40, durationSec: 40 };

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

function provider(overrides: Partial<ClipsProvider> = {}): ClipsProvider {
  return {
    tokenUserId: async () => "broadcaster-123",
    createClipFromVod: async () => ({ id: "clip-new", editUrl: "https://clips.twitch.tv/edit/clip-new" }),
    getClipsById: async (ids) => ids.map((id) => ({ ...clip({ id }), state: "ready" })),
    getClipDownloads: async ({ clipIds }) => clipIds.map((clipId) => ({ clipId, landscapeUrl: "https://downloads.twitch.tv/clip.mp4", portraitUrl: null } as ClipDownload)),
    listClipsByBroadcaster: async () => [],
    ...overrides,
  };
}

async function writeTwitchRun(root: string): Promise<{ store: HighlightsJobStore; manifest: JobManifest }> {
  const store = new HighlightsJobStore({ root, now: () => BASE });
  const manifest = await store.createRun(VOD_SOURCE);
  await store.write({ ...manifest, noTranscript: true, report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: BASE } });
  fs.writeFileSync(path.join(store.dirOf(manifest.runId), HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks: PICKS, updatedAt: BASE }));
  return { store, manifest };
}

function runnerFor(store: HighlightsJobStore, clips: ClipsProvider, extra: { whisper?: WhisperHelper; now?: () => number; schedule?: (ms: number, fn: () => void) => () => void; delayMs?: (ms: number, signal: AbortSignal) => Promise<void>; stepTimeoutMs?: number } = {}): HighlightsRunner {
  return new HighlightsRunner({
    store,
    media: fakeMedia(),
    whisper: extra.whisper ?? fakeWhisper(),
    settings: () => defaultHighlights(),
    now: extra.now ?? (() => BASE),
    clips,
    fetchImpl: fakeFetch(),
    ...(extra.schedule ? { schedule: extra.schedule } : {}),
    ...(extra.delayMs ? { delayMs: extra.delayMs } : {}),
    ...(extra.stepTimeoutMs !== undefined ? { stepTimeoutMs: extra.stepTimeoutMs } : {}),
  });
}

const waitFor = async (condition: () => boolean, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5));
  }
};

// ---------------------------------------------------------------------------
// #796 — bound session rows are re-resolved
// ---------------------------------------------------------------------------

describe("#796 bound session rows are re-resolved", () => {
  it("rebinds a session to a later-published VOD that exact-matches by streamId", async () => {
    const dir = tempDir();
    // First listing: only the early (wrong) VOD exists, and it interval-matches.
    const early = vod({ id: "early" });
    const correct = vod({ id: "correct", streamId: "stream-correct", createdAt: new Date(BASE + 2 * MIN).toISOString() });
    const v = fakeVideos([[early], [early, correct]]);
    const service = makeService(dir, v.provider);
    await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 50 * MIN, { streamId: "stream-correct" });

    const first = await service.listSessions();
    expect(first[0]?.binding).toMatchObject({ kind: "bound", vodId: "early" });

    const second = await service.listSessions();
    expect(second[0]?.binding).toMatchObject({ kind: "bound", vodId: "correct" });
  });

  it("rebinds when the stored VOD stops interval-matching once its finalized duration lands", async () => {
    const dir = tempDir();
    // First listing: the stored VOD has an over-generous duration and matches.
    const stored = vod({ id: "stored", durationSec: 7200 });
    // Second listing: the same VOD's finalized duration no longer interval-matches,
    // and a new sole match exists.
    const finalized = vod({ id: "stored", durationSec: 120 });
    const replacement = vod({ id: "replacement", createdAt: new Date(BASE + 2 * MIN).toISOString() });
    const v = fakeVideos([[stored], [finalized, replacement]]);
    const service = makeService(dir, v.provider);
    await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 50 * MIN);

    const first = await service.listSessions();
    expect(first[0]?.binding).toMatchObject({ kind: "bound", vodId: "stored" });

    const second = await service.listSessions();
    expect(second[0]?.binding).toMatchObject({ kind: "bound", vodId: "replacement" });
  });

  it("keeps the stored binding when the fresh list is unchanged", async () => {
    const dir = tempDir();
    const only = vod({ id: "only" });
    const v = fakeVideos([[only], [only]]);
    const service = makeService(dir, v.provider);
    await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 50 * MIN);

    const first = await service.listSessions();
    expect(first[0]?.binding).toMatchObject({ kind: "bound", vodId: "only" });
    const second = await service.listSessions();
    expect(second[0]?.binding).toMatchObject({ kind: "bound", vodId: "only" });
    expect(v.calls()).toBe(2);
  });

  it("keeps the stored binding when the fresh match is vod-missing", async () => {
    const dir = tempDir();
    const only = vod({ id: "only" });
    const v = fakeVideos([[only], []]);
    const service = makeService(dir, v.provider);
    await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 50 * MIN);

    const first = await service.listSessions();
    expect(first[0]?.binding).toMatchObject({ kind: "bound", vodId: "only" });
    const second = await service.listSessions();
    expect(second[0]?.binding).toMatchObject({ kind: "bound", vodId: "only" });
  });

  it("clears a stored binding that is not an exact streamId match when the fresh match is ambiguous", async () => {
    const dir = tempDir();
    // First listing: a single VOD interval-matches and is bound (no streamId).
    const stored = vod({ id: "stored" });
    // Second listing: two VODs interval-match → ambiguous.
    const a = vod({ id: "a" });
    const b = vod({ id: "b", createdAt: new Date(BASE + 5 * MIN).toISOString() });
    const v = fakeVideos([[stored], [a, b]]);
    const service = makeService(dir, v.provider);
    await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 50 * MIN);

    const first = await service.listSessions();
    expect(first[0]?.binding).toMatchObject({ kind: "bound", vodId: "stored" });

    const second = await service.listSessions();
    // The row surfaces the ambiguous result and the index is rewritten unbound.
    expect(second[0]?.binding.kind).toBe("ambiguous");
    const index = new SessionStore({ configDir: dir, now: () => BASE });
    expect(index.list()[0]?.binding).toMatchObject({ kind: "unbound" });
  });

  it("keeps a stored binding that is an exact streamId match under a fresh ambiguous", async () => {
    const dir = tempDir();
    // First listing: the VOD exact-matches by streamId and is bound.
    const stored = vod({ id: "stored", streamId: "stream-a" });
    // Second listing: the stored VOD moves out of the window (no longer overlaps)
    // while two other VODs interval-match → ambiguous; the stored binding is
    // still an exact streamId match, so it is kept.
    const movedStored = vod({ id: "stored", streamId: "stream-a", createdAt: new Date(BASE - 24 * HOUR).toISOString() });
    const a = vod({ id: "a" });
    const b = vod({ id: "b", createdAt: new Date(BASE + 5 * MIN).toISOString() });
    const v = fakeVideos([[stored], [movedStored, a, b]]);
    const service = makeService(dir, v.provider);
    await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 50 * MIN, { streamId: "stream-a" });

    const first = await service.listSessions();
    expect(first[0]?.binding).toMatchObject({ kind: "bound", vodId: "stored" });

    const second = await service.listSessions();
    expect(second[0]?.binding).toMatchObject({ kind: "bound", vodId: "stored" });
  });
});

// ---------------------------------------------------------------------------
// #797 — streamId capture + matcher refusal
// ---------------------------------------------------------------------------

describe("#797 matcher refusal and exact-match sanity", () => {
  it("excludes a sole interval match whose streamId differs, returning vod-missing", () => {
    const match = matchVod(
      { startedAtMs: BASE + 5 * MIN, endedAtMs: BASE + 50 * MIN, streamId: "stream-a" },
      [vod({ id: "wrong", streamId: "stream-b" })],
    );
    expect(match.kind).toBe("vod-missing");
  });

  it("does not bind a streamId-equal VOD with zero overlap", () => {
    const match = matchVod(
      { startedAtMs: BASE + 5 * MIN, endedAtMs: BASE + 50 * MIN, streamId: "stream-a" },
      [vod({ id: "exact", streamId: "stream-a", createdAt: new Date(BASE + 24 * HOUR).toISOString() })],
    );
    expect(match.kind).toBe("vod-missing");
  });

  it("binds a streamId-equal VOD that overlaps the session", () => {
    const match = matchVod(
      { startedAtMs: BASE + 5 * MIN, endedAtMs: BASE + 50 * MIN, streamId: "stream-a" },
      [vod({ id: "exact", streamId: "stream-a", createdAt: new Date(BASE + 30 * MIN).toISOString() })],
    );
    expect(match).toMatchObject({ kind: "bound", vodId: "exact" });
  });
});

describe("#797 stream-id capture", () => {
  it("surfaces the live stream id from Helix getStreamInfo", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/channels")) {
        return new Response(JSON.stringify({ data: [{ title: "Boss", game_id: "1", game_name: "Just Chatting", tags: ["English"], broadcaster_language: "en" }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [{ id: "stream-123", viewer_count: 12, started_at: "2026-11-21T03:00:00Z" }] }), { status: 200 });
    };
    const helix = new Helix({ clientId: () => "client1234567890", getToken: async () => "access-TESTTOKEN", refresh: async () => undefined, fetchImpl });
    const info = await helix.getStreamInfo("42");
    expect(info.streamId).toBe("stream-123");
  });

  it("lands a session row with streamId when the archive supplies one", async () => {
    const dir = tempDir();
    const service = makeService(dir);
    const row = await service.archiveSession(signals(BASE + 5 * MIN, [1]), BASE + 50 * MIN, { streamId: "stream-123" });
    expect(row.streamId).toBe("stream-123");
    expect((await service.listSessions())[0]?.streamId).toBe("stream-123");
  });
});

// ---------------------------------------------------------------------------
// #798 — record-before-live sessions bind
// ---------------------------------------------------------------------------

describe("#798 record-before-live", () => {
  it("binds a session that starts several minutes before the VOD and is 83% contained", () => {
    // Session is 60 minutes, starts 10 minutes before the VOD, ends 50 minutes
    // after the VOD start: 50 of 60 minutes (83%) are inside the VOD. The old
    // 2-minute-before gate rejected a start this early, so this fails on base.
    const sessionStart = BASE - 10 * MIN;
    const sessionEnd = BASE + 50 * MIN;
    const match = matchVod({ startedAtMs: sessionStart, endedAtMs: sessionEnd }, [vod({ id: "v1" })]);
    expect(match).toMatchObject({ kind: "bound", vodId: "v1" });
  });

  it("still refuses a session that is less than 80% contained", () => {
    const sessionStart = BASE - 30 * MIN;
    const sessionEnd = BASE + 50 * MIN; // 80-minute session, 50 minutes in the VOD = 62.5%
    const match = matchVod({ startedAtMs: sessionStart, endedAtMs: sessionEnd }, [vod({ id: "v1" })]);
    expect(match.kind).toBe("vod-missing");
  });
});

// ---------------------------------------------------------------------------
// #799 — re-archiving a session preserves binding, run link, streamId
// ---------------------------------------------------------------------------

describe("#799 re-archive preservation", () => {
  it("preserves binding, run link, and streamId across a re-archive, updating endedAtMs", async () => {
    const dir = tempDir();
    const store = new SessionStore({ configDir: dir, now: () => BASE });
    await store.writeSession(signals(BASE, [1]), BASE + 100, { streamId: "stream-a" });
    await store.updateBinding(String(BASE), { kind: "bound", vodId: "v1", vodCreatedAtMs: BASE, vodDurationSec: 3600, mutedSegments: null, title: "T" });
    await store.updateRunId(String(BASE), "run-1");

    const rearchived = await store.writeSession(signals(BASE, [2]), BASE + 200);
    expect(rearchived).toMatchObject({ sessionId: String(BASE), endedAtMs: BASE + 200, streamId: "stream-a", runId: "run-1", runIds: ["run-1"] });
    expect(rearchived.binding).toMatchObject({ kind: "bound", vodId: "v1" });
    expect(store.readSignals(String(BASE))?.buckets).toEqual([2]);
  });

  it("re-archive supplying a streamId updates it", async () => {
    const dir = tempDir();
    const store = new SessionStore({ configDir: dir, now: () => BASE });
    await store.writeSession(signals(BASE, [1]), BASE + 100, { streamId: "stream-a" });
    const rearchived = await store.writeSession(signals(BASE, [2]), BASE + 200, { streamId: "stream-b" });
    expect(rearchived.streamId).toBe("stream-b");
  });

  it("re-archive with a null streamId keeps the stored id", async () => {
    const dir = tempDir();
    const store = new SessionStore({ configDir: dir, now: () => BASE });
    await store.writeSession(signals(BASE, [1]), BASE + 100, { streamId: "stream-a" });
    const rearchived = await store.writeSession(signals(BASE, [2]), BASE + 200, { streamId: null });
    expect(rearchived.streamId).toBe("stream-a");
  });
});

// ---------------------------------------------------------------------------
// #800 — confirm polls have an in-flight deadline
// ---------------------------------------------------------------------------

describe("#800 confirm poll in-flight deadline", () => {
  it("cuts a hung confirm poll at the budget and stamps still-processing, not an error", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);

    let polled = 0;
    let observedSignal: AbortSignal | undefined;
    const clips = provider({
      getClipsById: (_ids, signal) =>
        new Promise<HelixClip[]>((_resolve, reject) => {
          polled += 1;
          observedSignal = signal;
          if (signal?.aborted) reject(new Error("aborted"));
          else signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    });

    let clock = BASE;
    const timers: { at: number; fn: () => void }[] = [];
    const fireDue = () => {
      const due = timers.filter((t) => t.at <= clock);
      const future = timers.filter((t) => t.at > clock);
      timers.length = 0;
      timers.push(...future);
      for (const t of due) t.fn();
    };
    const runner = runnerFor(store, clips, {
      now: () => clock,
      schedule: (ms, fn) => {
        timers.push({ at: clock + ms, fn });
        return () => undefined;
      },
      delayMs: async (ms) => {
        clock += ms;
        fireDue();
      },
    });

    const pending = runner.startReview(manifest.runId);
    await waitFor(() => polled === 1);
    expect(observedSignal?.aborted).toBe(false);

    // Advance past the budget: the per-call deadline timer fires and cuts the poll.
    clock = BASE + CLIPS_CONFIRM_BUDGET_MS + 1000;
    fireDue();

    const final = await pending;
    expect(final.steps.clips.status).toBe("done");
    expect(observedSignal?.aborted).toBe(true);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments[TILE.id]).toMatchObject({ clipId: "clip-new", state: "failed", reason: "The clip is still processing." });
  });

  it("cuts a hung download poll at the window deadline and stamps window-expired, not a Twitch error", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);

    let downloadCalls = 0;
    let observedSignal: AbortSignal | undefined;
    const clips = provider({
      getClipDownloads: (_input, signal) => {
        downloadCalls += 1;
        observedSignal = signal;
        if (downloadCalls === 1) {
          // First poll reports no URL: the tile survives and its window opens.
          return Promise.resolve([]);
        }
        // The second poll hangs until the window deadline cuts it in flight.
        return new Promise<ClipDownload[]>((_resolve, reject) => {
          if (signal?.aborted) reject(new Error("aborted"));
          else signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      },
    });

    let clock = BASE;
    const timers: { at: number; fn: () => void }[] = [];
    const fireDue = () => {
      const due = timers.filter((t) => t.at <= clock);
      const future = timers.filter((t) => t.at > clock);
      timers.length = 0;
      timers.push(...future);
      for (const t of due) t.fn();
    };
    const runner = runnerFor(store, clips, {
      now: () => clock,
      schedule: (ms, fn) => {
        timers.push({ at: clock + ms, fn });
        return () => undefined;
      },
      delayMs: async (ms) => {
        clock += ms;
        fireDue();
      },
    });

    const pending = runner.startReview(manifest.runId);
    await waitFor(() => downloadCalls === 2);
    expect(observedSignal?.aborted).toBe(false);

    // Advance past the download window: the deadline timer cuts the hung poll,
    // and the refreshed loop clock must stamp the entry window-expired here —
    // not survive another paced cycle, and not be stamped a Twitch error.
    clock += CLIPS_DOWNLOAD_WINDOW_MS + 1000;
    fireDue();

    const final = await pending;
    expect(final.steps.clips.status).toBe("done");
    expect(observedSignal?.aborted).toBe(true);
    // The refreshed loop clock stamps the entry on the very cycle that was cut;
    // no extra paced cycle (a third poll) runs before the entry is failed.
    expect(downloadCalls).toBe(2);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments[TILE.id]).toMatchObject({ clipId: "clip-new", state: "failed", reason: "The clip download did not finish in time." });
  });
});

// ---------------------------------------------------------------------------
// #801 — cleanSelection preserves sourceKey
// ---------------------------------------------------------------------------

describe("#801 proposal sourceKey", () => {
  const picks = [
    { startSec: 10, endSec: 40, reason: "the joke", sourceKey: "s2" },
    { startSec: 60, endSec: 100, reason: "the payoff" },
  ];

  it("round-trips sourceKey on every pick through write → read", async () => {
    const dir = tempDir();
    await writeSelectionProposal(dir, { connectionLabel: "meta", model: "Ember", picks });
    const proposal = readProposal(dir);
    expect(proposal.selection?.picks).toEqual([
      { startSec: 10, endSec: 40, reason: "the joke", sourceKey: "s2" },
      { startSec: 60, endSec: 100, reason: "the payoff" },
    ]);
  });

  it("treats identical ranges with swapped sourceKeys as a changed proposal", async () => {
    const dir = tempDir();
    await writeSelectionProposal(dir, { connectionLabel: "meta", model: "Ember", picks });
    let saved = false;
    // Same ranges but a different sourceKey for the first pick: the proposal must withdraw.
    await savePicksWithProposalWithdrawal(dir, [
      { startSec: 10, endSec: 40, sourceKey: "s3" },
      { startSec: 60, endSec: 100 },
    ], async () => {
      saved = true;
    });
    expect(saved).toBe(true);
    expect(readProposal(dir).selection).toBeUndefined();
  });

  it("keeps the proposal when (sourceKey, range) match exactly", async () => {
    const dir = tempDir();
    await writeSelectionProposal(dir, { connectionLabel: "meta", model: "Ember", picks });
    await savePicksWithProposalWithdrawal(dir, [
      { startSec: 10, endSec: 40, sourceKey: "s2" },
      { startSec: 60, endSec: 100 },
    ], async () => undefined);
    expect(readProposal(dir).selection?.picks).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// #802 — render spec recomputes defaulted sources
// ---------------------------------------------------------------------------

describe("#802 render-spec defaulted recompute", () => {
  function fileSource(name: string): Extract<JobSource, { kind: "file" }> {
    return { kind: "file", path: path.join(tempDir(), name), startMs: 1_000 };
  }
  function vodSource(vodId: string): Extract<JobSource, { kind: "twitch-vod" }> {
    return { kind: "twitch-vod", vodId, broadcasterId: "broadcaster-123", sessionStartedAtMs: BASE, vodCreatedAtMs: BASE, vodDurationSec: 3600, mutedSegments: null, title: "Past" };
  }

  function manifest(sources: RunSource[]): JobManifest {
    return { sources } as JobManifest;
  }

  it("records a defaulted source and recomputes it once its media resolves", async () => {
    const dir = tempDir();
    const m = manifest([
      { key: "s1", source: fileSource("a.mp4") },
      { key: "s2", source: vodSource("vod-2") },
    ]);
    // s1 resolves from its probe; s2 has no ready media → defaulted.
    const s1Dir = path.join(dir, "sources", "s1");
    fs.mkdirSync(s1Dir, { recursive: true });
    fs.writeFileSync(path.join(s1Dir, "probe.json"), JSON.stringify({ durationMs: 60_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true }));

    const first = await ensureRenderSpec(m, dir);
    expect(first.defaultedSources).toEqual(["s2"]);
    expect(first.sources.s2).toEqual(DEFAULT_RENDER_SOURCE);
    expect(first.canvas).toEqual({ width: 1920, height: 1080 });

    // s2's media becomes ready with real dimensions.
    const s2Dir = path.join(dir, "sources", "s2");
    fs.mkdirSync(s2Dir, { recursive: true });
    fs.writeFileSync(path.join(s2Dir, CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { "t5000-35000": { state: "ready", clipId: "c", localFile: "/x/clip.mp4", width: 640, height: 360, fps: 24 } },
    }));

    const second = await ensureRenderSpec(m, dir);
    expect(second.sources.s2).toEqual({ width: 640, height: 360, fps: 24 });
    expect(second.defaultedSources ?? []).toEqual([]);
    // s1 stays sticky (its real spec unchanged).
    expect(second.sources.s1).toEqual({ width: 1280, height: 720, fps: 30 });
    expect(readRenderSpec(dir)).toEqual(second);
  });

  it("keeps a fully resolved spec byte-stable across repeated ensures", async () => {
    const dir = tempDir();
    const m = manifest([{ key: "s1", source: fileSource("a.mp4") }]);
    fs.writeFileSync(path.join(dir, "probe.json"), JSON.stringify({ durationMs: 60_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true }));
    const first = await ensureRenderSpec(m, dir);
    const second = await ensureRenderSpec(m, dir);
    expect(second).toEqual(first);
    expect(readRenderSpec(dir)).toEqual(first);
    expect(fs.existsSync(path.join(dir, RENDER_SPEC_FILE))).toBe(true);
  });

  it("keeps scanning past a first ready record whose probe fails, resolving to a later record's dimensions", async () => {
    const dir = tempDir();
    const m = manifest([
      { key: "s1", source: fileSource("a.mp4") },
      { key: "s2", source: vodSource("vod-2") },
    ]);
    const s1Dir = path.join(dir, "sources", "s1");
    fs.mkdirSync(s1Dir, { recursive: true });
    fs.writeFileSync(path.join(s1Dir, "probe.json"), JSON.stringify({ durationMs: 60_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true }));

    // First ready record carries no dimensions and its file is unprobeable; a
    // later ready record persists real dimensions.
    const s2Dir = path.join(dir, "sources", "s2");
    fs.mkdirSync(s2Dir, { recursive: true });
    fs.writeFileSync(path.join(s2Dir, CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: {
        first: { state: "ready", clipId: "c1", localFile: "/x/first.mp4" },
        second: { state: "ready", clipId: "c2", localFile: "/x/second.mp4", width: 640, height: 360, fps: 24 },
      },
    }));

    const probe = async (): Promise<null> => null;
    const spec = await ensureRenderSpec(m, dir, probe);
    expect(spec.sources.s2).toEqual({ width: 640, height: 360, fps: 24 });
    expect(spec.defaultedSources ?? []).toEqual([]);
  });

  it("resolves via the probe when the only ready record has no dimensions", async () => {
    const dir = tempDir();
    const m = manifest([
      { key: "s1", source: fileSource("a.mp4") },
      { key: "s2", source: vodSource("vod-2") },
    ]);
    const s1Dir = path.join(dir, "sources", "s1");
    fs.mkdirSync(s1Dir, { recursive: true });
    fs.writeFileSync(path.join(s1Dir, "probe.json"), JSON.stringify({ durationMs: 60_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true }));

    const s2Dir = path.join(dir, "sources", "s2");
    fs.mkdirSync(s2Dir, { recursive: true });
    fs.writeFileSync(path.join(s2Dir, CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { only: { state: "ready", clipId: "c1", localFile: "/x/clip.mp4" } },
    }));

    const probe = async (): Promise<{ width: number; height: number; fps: number }> => ({ width: 1280, height: 720, fps: 30 });
    const spec = await ensureRenderSpec(m, dir, probe);
    expect(spec.sources.s2).toEqual({ width: 1280, height: 720, fps: 30 });
    expect(spec.defaultedSources ?? []).toEqual([]);
  });

  it("drops a persisted defaultedSources key that is not a manifest source instead of throwing", async () => {
    const dir = tempDir();
    const m = manifest([
      { key: "s1", source: fileSource("a.mp4") },
      { key: "s2", source: vodSource("vod-2") },
    ]);
    const s1Dir = path.join(dir, "sources", "s1");
    fs.mkdirSync(s1Dir, { recursive: true });
    fs.writeFileSync(path.join(s1Dir, "probe.json"), JSON.stringify({ durationMs: 60_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true }));

    // A hand-edited render-spec.json lists a defaultedSources key ("bogus") that
    // is not a manifest source. The recompute merge must drop it rather than
    // dereferencing an undefined source in computeRenderSpec.
    fs.writeFileSync(path.join(dir, RENDER_SPEC_FILE), JSON.stringify({
      canvas: { width: 1920, height: 1080 },
      fps: 30,
      sources: { s1: { width: 1280, height: 720, fps: 30 }, s2: { width: 1920, height: 1080, fps: 30 } },
      defaultedSources: ["s2", "bogus"],
    }));

    const spec = await ensureRenderSpec(m, dir);
    expect(spec.sources.s1).toEqual({ width: 1280, height: 720, fps: 30 });
    expect(spec.canvas).toEqual({ width: 1920, height: 1080 });
  });
});

// ---------------------------------------------------------------------------
// #803 — transcription cache + no-clobber
// ---------------------------------------------------------------------------

describe("#803 transcription cache + no-clobber", () => {
  it("does not re-transcribe unchanged tiles on a later ensure, and keeps the transcript", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    let whisperCalls = 0;
    const goodWhisper: WhisperHelper = {
      transcribe: async () => {
        whisperCalls += 1;
        return { ok: true as const, segments: [{ start: 0, end: 1, text: "hello", words: [] }] };
      },
    } as unknown as WhisperHelper;

    const r1 = runnerFor(store, provider(), { whisper: goodWhisper });
    await r1.startReview(manifest.runId);
    expect(whisperCalls).toBe(1);
    const transcriptFile = path.join(store.dirOf(manifest.runId), "transcript.json");
    const ensure1 = JSON.parse(fs.readFileSync(transcriptFile, "utf8")) as { segments: { text: string }[] };
    expect(ensure1.segments).toEqual([{ start: 0, end: 1, text: "hello", words: [] }]);

    // Ensure 2: whisper now throws, but the cache must prevent any re-invocation.
    const throwingWhisper: WhisperHelper = {
      transcribe: async () => {
        throw new Error("whisper boom");
      },
    } as unknown as WhisperHelper;
    const r2 = runnerFor(store, provider(), { whisper: throwingWhisper });
    await r2.startReview(manifest.runId);

    expect(whisperCalls).toBe(1);
    const ensure2 = JSON.parse(fs.readFileSync(transcriptFile, "utf8")) as { segments: { text: string }[] };
    expect(ensure2.segments).toEqual([{ start: 0, end: 1, text: "hello", words: [] }]);
  });

  it("keeps a prior transcript when a later ensure fails transcription (no clobber)", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const goodWhisper: WhisperHelper = {
      transcribe: async () => ({ ok: true as const, segments: [{ start: 0, end: 1, text: "hello", words: [] }] }),
    } as unknown as WhisperHelper;

    const r1 = runnerFor(store, provider(), { whisper: goodWhisper });
    await r1.startReview(manifest.runId);

    // Drop the cache so the second ensure must re-transcribe (and fails).
    const dir = store.dirOf(manifest.runId);
    fs.rmSync(path.join(dir, "clip-tiles-transcript.json"), { force: true });

    const throwingWhisper: WhisperHelper = {
      transcribe: async () => {
        throw new Error("whisper boom");
      },
    } as unknown as WhisperHelper;
    const r2 = runnerFor(store, provider(), { whisper: throwingWhisper });
    await r2.startReview(manifest.runId);

    const transcript = JSON.parse(fs.readFileSync(path.join(dir, "transcript.json"), "utf8")) as { segments: { text: string }[] };
    expect(transcript.segments).toEqual([{ start: 0, end: 1, text: "hello", words: [] }]);
  });

  it("degrades on a first-ensure transcription failure", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const throwingWhisper: WhisperHelper = {
      transcribe: async () => {
        throw new Error("whisper boom");
      },
    } as unknown as WhisperHelper;
    const runner = runnerFor(store, provider(), { whisper: throwingWhisper });
    const final = await runner.startReview(manifest.runId);
    expect(final.noTranscript).toBe(true);
    const transcript = JSON.parse(fs.readFileSync(path.join(store.dirOf(manifest.runId), "transcript.json"), "utf8")) as { segments: unknown[] };
    expect(transcript.segments).toEqual([]);
  });

  it("leaves the prior cache file untouched when a later ensure's transcription throws mid-pass", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const manifest = await store.createRun(VOD_SOURCE);
    await store.write({ ...manifest, noTranscript: true, report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: BASE } });
    // Two picks far enough apart to plan two distinct tiles.
    fs.writeFileSync(
      path.join(store.dirOf(manifest.runId), HIGHLIGHTS_SELECTION_FILE),
      JSON.stringify({ version: 1, picks: [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 120 }], updatedAt: BASE }),
    );

    let whisperCalls = 0;
    const goodWhisper: WhisperHelper = {
      transcribe: async () => {
        whisperCalls += 1;
        return { ok: true as const, segments: [{ start: 0, end: 1, text: "hello", words: [] }] };
      },
    } as unknown as WhisperHelper;

    const r1 = runnerFor(store, provider(), { whisper: goodWhisper, delayMs: async () => undefined });
    await r1.startReview(manifest.runId);
    expect(whisperCalls).toBe(2);
    const cacheFile = path.join(store.dirOf(manifest.runId), "clip-tiles-transcript.json");
    expect(fs.existsSync(cacheFile)).toBe(true);

    // Drop the cache so the second ensure must re-transcribe, then fail on the
    // second tile mid-pass.
    fs.rmSync(cacheFile, { force: true });
    let throwCalls = 0;
    const partialWhisper: WhisperHelper = {
      transcribe: async () => {
        throwCalls += 1;
        if (throwCalls === 2) throw new Error("whisper boom");
        return { ok: true as const, segments: [{ start: 0, end: 1, text: "hello", words: [] }] };
      },
    } as unknown as WhisperHelper;
    const r2 = runnerFor(store, provider(), { whisper: partialWhisper });
    await r2.startReview(manifest.runId);

    // The mid-pass throw must not write a partial cache with only the first tile.
    expect(fs.existsSync(cacheFile)).toBe(false);
  });

  it("keeps a timed-out source's prior transcript in the merged root transcript", async () => {
    const root = tempDir();
    const store = new HighlightsJobStore({ root, now: () => BASE });
    const s1 = { key: "s1", source: VOD_SOURCE };
    const s2 = { key: "s2", source: { ...VOD_SOURCE, vodId: "vod-2" } };
    const manifest = await store.createRun(VOD_SOURCE);
    await store.write({
      ...manifest,
      sources: [s1, s2],
      noTranscript: true,
      noTranscriptSources: ["s2"],
      report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: BASE },
    });
    // Only s2 has a pick; s1 completes trivially with no tiles.
    fs.writeFileSync(
      path.join(store.dirOf(manifest.runId), HIGHLIGHTS_SELECTION_FILE),
      JSON.stringify({ version: 1, picks: [{ startSec: 10, endSec: 30, sourceKey: "s2" }], updatedAt: BASE }),
    );
    // Pre-seed s2's persisted clip-transcript (a prior successful ensure).
    const s2Dir = path.join(store.dirOf(manifest.runId), "sources", "s2");
    fs.mkdirSync(s2Dir, { recursive: true });
    fs.writeFileSync(path.join(s2Dir, "clip-transcript.json"), JSON.stringify({ segments: [{ start: 5, end: 6, text: "s2 prior", words: [] }] }));

    let s2Hanging = false;
    const clips = provider({
      createClipFromVod: (input, signal) => {
        if (input.vodId === "vod-2") {
          s2Hanging = true;
          return new Promise<{ id: string; editUrl: string }>((_resolve, reject) => {
            if (signal?.aborted) reject(new Error("aborted"));
            else signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
        }
        return Promise.resolve({ id: "clip-s1", editUrl: "https://clips.twitch.tv/edit/clip-s1" });
      },
    });

    let clock = BASE;
    const timers: { at: number; fn: () => void }[] = [];
    const fireDue = () => {
      const due = timers.filter((t) => t.at <= clock);
      const future = timers.filter((t) => t.at > clock);
      timers.length = 0;
      timers.push(...future);
      for (const t of due) t.fn();
    };
    const runner = runnerFor(store, clips, {
      now: () => clock,
      schedule: (ms, fn) => {
        timers.push({ at: clock + ms, fn });
        return () => undefined;
      },
      delayMs: async (ms) => {
        clock += ms;
        fireDue();
      },
      stepTimeoutMs: 5000,
    });

    const pending = runner.startReview(manifest.runId);
    await waitFor(() => s2Hanging);

    // The per-source timeout fires and aborts s2's child work.
    clock += 10_000;
    fireDue();

    const final = await pending;
    expect(final.steps.clips.status).toBe("done");
    expect(final.noTranscriptSources ?? []).not.toContain("s2");

    const rootTranscript = JSON.parse(fs.readFileSync(path.join(store.dirOf(manifest.runId), "transcript.json"), "utf8")) as { segments: { text: string }[] };
    expect(rootTranscript.segments).toEqual([{ start: 5, end: 6, text: "s2 prior", words: [] }]);
  });
});

// ---------------------------------------------------------------------------
// #872 — clip title cap at 100 characters
// ---------------------------------------------------------------------------

describe("#872 clip title cap", () => {
  it("caps a 140-char name to a title of at most 100 chars with the suffix intact", () => {
    const name = "x".repeat(140);
    const title = clipTitle(name, "2026-12-25", 0, 40);
    expect(title.length).toBeLessThanOrEqual(CLIP_TITLE_MAX);
    expect(title.endsWith(" highlight · 2026-12-25 · 0:00–0:40")).toBe(true);
  });

  it("leaves a short title byte-identical to today", () => {
    expect(clipTitle("Stream", "2026-12-25", 0, 40)).toBe("Stream highlight · 2026-12-25 · 0:00–0:40");
  });
});
