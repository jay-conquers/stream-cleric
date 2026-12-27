import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore, manifestPath, parseManifest, runsRoot } from "../src/main/highlights/job-store";
import { HighlightsService, type VideosProvider } from "../src/main/highlights/service";
import { VOD_MISSING_REASON } from "../src/main/highlights/sessions";
import { updateReview } from "../src/main/highlights/review";
import { defaultHighlights } from "../src/shared/highlights";
import { defaultReview } from "../src/shared/highlights-review";
import type { HighlightSignals } from "../src/shared/highlights-signals";
import type { ArchivedVideo } from "../src/main/twitch/helix";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-clip-session-"));
  dirs.push(dir);
  return dir;
}

const BASE = Date.parse("2026-12-25T12:00:00.000Z");
const MIN = 60_000;

function signals(startedAtMs: number, buckets: number[] = [], events: HighlightSignals["events"] = []): HighlightSignals {
  return { version: 1, startedAtMs, buckets, events };
}

function vod(patch: Partial<ArchivedVideo> = {}): ArchivedVideo {
  return {
    id: "vod-1",
    streamId: null,
    title: "Past Broadcast",
    createdAt: new Date(BASE).toISOString(),
    publishedAt: new Date(BASE + 3600_000).toISOString(),
    durationSec: 3600,
    mutedSegments: null,
    ...patch,
  };
}

function fakeMedia(): MediaRunner {
  return {} as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {} as unknown as WhisperHelper;
}

function makeService(dir: string, videos?: VideosProvider): HighlightsService {
  return new HighlightsService({
    configDir: dir,
    settings: () => defaultHighlights(),
    media: fakeMedia(),
    whisper: fakeWhisper(),
    videos,
  });
}

function fakeVideos(sequence: ArchivedVideo[][]): { provider: VideosProvider; calls: () => number } {
  let index = 0;
  let calls = 0;
  return {
    calls: () => calls,
    provider: {
      broadcasterId: async () => "broadcaster-123",
      getArchivedVideos: async () => {
        calls += 1;
        return sequence[Math.min(index++, sequence.length - 1)];
      },
    },
  };
}

/** The signals and window a bound session uses: one follow event 5 minutes in. */
const SESSION_START = BASE + 5 * MIN;
const SESSION_END = BASE + 50 * MIN;
const SESSION_ID = String(SESSION_START);

async function archiveBoundSession(dir: string): Promise<{ service: HighlightsService; videos: ReturnType<typeof fakeVideos> }> {
  const videos = fakeVideos([[vod({ id: "v1" })]]);
  const service = makeService(dir, videos.provider);
  await service.archiveSession(signals(SESSION_START, [], [{ atMs: BASE + 10 * MIN, kind: "follow" }]), SESSION_END);
  return { service, videos };
}

describe("startClipSession", () => {
  it("builds a draft twitch-vod run, links the session, and finishes prep signals-only", async () => {
    const dir = tempDir();
    const { service } = await archiveBoundSession(dir);

    const run = await service.startClipSession(SESSION_ID);

    expect(run.sourceKind).toBe("twitch-vod");
    expect(run.sourceName).toBe("Past Broadcast");
    expect(run.status).toBe("success");
    expect(run.noTranscript).toBe(true);

    // The session row now carries the run id (what exempts it from pruning).
    const sessions = await service.listSessions();
    const row = sessions.find((candidate) => candidate.sessionId === SESSION_ID);
    expect(row?.runId).toBe(run.runId);

    // The manifest source is the twitch-vod variant built from the binding snapshot.
    const manifest = parseManifest(fs.readFileSync(manifestPath(runsRoot(dir), run.runId), "utf8"));
    expect(manifest?.sources).toEqual([{
      key: "s1",
      source: {
        kind: "twitch-vod",
        vodId: "v1",
        broadcasterId: "broadcaster-123",
        sessionStartedAtMs: SESSION_START,
        vodCreatedAtMs: BASE,
        vodDurationSec: 3600,
        mutedSegments: null,
        title: "Past Broadcast",
      },
    }]);
    // Prep finished signals-only: candidates present, the clips step left open.
    expect(manifest?.noTranscript).toBe(true);
    expect(manifest?.report?.status).toBe("success");
    expect(manifest?.steps.clips.status).toBe("pending");
    const candidates = JSON.parse(fs.readFileSync(path.join(runsRoot(dir), run.runId, "candidates.json"), "utf8")) as { candidates: unknown[] };
    expect(candidates.candidates.length).toBeGreaterThan(0);
  });

  it("refuses an unknown session id", async () => {
    const dir = tempDir();
    const { service } = await archiveBoundSession(dir);
    await expect(service.startClipSession("999999")).rejects.toThrow("That session could not be found.");
  });

  it("refuses an unbound session, naming the missing VOD binding", async () => {
    const dir = tempDir();
    const service = makeService(dir); // no videos provider → sessions stay unbound
    await service.archiveSession(signals(SESSION_START, [], [{ atMs: BASE + 10 * MIN, kind: "follow" }]), SESSION_END);
    await expect(service.startClipSession(SESSION_ID)).rejects.toThrow("no VOD binding");
  });

  it("refuses a vod-missing session with the store's honest reason", async () => {
    const dir = tempDir();
    const videos = fakeVideos([[]]);
    const service = makeService(dir, videos.provider);
    await service.archiveSession(signals(SESSION_START, [], [{ atMs: BASE + 10 * MIN, kind: "follow" }]), SESSION_END);
    await expect(service.startClipSession(SESSION_ID)).rejects.toThrow(VOD_MISSING_REASON);
  });

  it("refuses an ambiguous session, naming that a choice is needed", async () => {
    const dir = tempDir();
    const videos = fakeVideos([
      [vod({ id: "v1", createdAt: new Date(BASE).toISOString() }), vod({ id: "v2", createdAt: new Date(BASE + 2 * MIN).toISOString(), durationSec: 3660 })],
    ]);
    const service = makeService(dir, videos.provider);
    await service.archiveSession(signals(SESSION_START, [], [{ atMs: BASE + 10 * MIN, kind: "follow" }]), SESSION_END);
    await expect(service.startClipSession(SESSION_ID)).rejects.toThrow("Several VODs match");
  });

  it("is idempotent: a second start returns the same run", async () => {
    const dir = tempDir();
    const { service, videos } = await archiveBoundSession(dir);

    const first = await service.startClipSession(SESSION_ID);
    const second = await service.startClipSession(SESSION_ID);
    expect(second.runId).toBe(first.runId);
    // The second start re-resolves the binding against a fresh VOD list (#796),
    // but the unchanged binding keeps the start idempotent.
    expect(videos.calls()).toBe(2);
  });

  it("releases the session retention link when its run is discarded (#836c)", async () => {
    const dir = tempDir();
    const { service } = await archiveBoundSession(dir);

    const run = await service.startClipSession(SESSION_ID);
    expect((await service.listSessions()).find((row) => row.sessionId === SESSION_ID)?.runId).toBe(run.runId);

    await service.discardRun(run.runId);
    const released = (await service.listSessions()).find((row) => row.sessionId === SESSION_ID);
    expect(released?.runId).toBeUndefined();
    expect(released?.runIds).toBeUndefined();

    // The released row now obeys the normal retention count: enough newer
    // sessions push it (and its signals file) out.
    for (let i = 0; i < 60; i += 1) {
      await service.archiveSession(signals(SESSION_START + (i + 1) * 1_000, [1]), SESSION_START + (i + 1) * 1_000 + 500);
    }
    expect((await service.listSessions()).some((row) => row.sessionId === SESSION_ID)).toBe(false);
    await expect(service.readSessionSignals(SESSION_ID)).resolves.toBeNull();
  });

  it("starts fresh and overwrites the link when the recorded run is gone", async () => {
    const dir = tempDir();
    const { service } = await archiveBoundSession(dir);

    const first = await service.startClipSession(SESSION_ID);
    await service.discardRun(first.runId);

    const second = await service.startClipSession(SESSION_ID);
    expect(second.runId).not.toBe(first.runId);
    const row = (await service.listSessions()).find((candidate) => candidate.sessionId === SESSION_ID);
    expect(row?.runId).toBe(second.runId);
  });
});

describe("saveSelection for clip runs and the post-approval gate", () => {
  it("saves a selection on a clip-run draft and reads it back", async () => {
    const dir = tempDir();
    const { service } = await archiveBoundSession(dir);
    const run = await service.startClipSession(SESSION_ID);

    const saved = await service.saveSelection(run.runId, [{ startSec: 20, endSec: 40 }]);
    expect(saved.picks).toEqual([{ startSec: 20, endSec: 40 }]);
    expect(service.readSelection(run.runId).picks).toEqual([{ startSec: 20, endSec: 40 }]);
  });

  it("refuses a selection on an approved clip run, naming the state", async () => {
    const dir = tempDir();
    const { service } = await archiveBoundSession(dir);
    const run = await service.startClipSession(SESSION_ID);
    await updateReview(path.join(runsRoot(dir), run.runId), () => ({ ...defaultReview(), state: "approved" }));
    expect(() => service.saveSelection(run.runId, [{ startSec: 20, endSec: 40 }])).toThrow("approved");
  });

  it("refuses a selection on an approved file run, naming the state", async () => {
    const dir = tempDir();
    const service = makeService(dir);
    // A file run created through the same store the service reads, then approved.
    const store = new HighlightsJobStore({ root: runsRoot(dir) });
    const manifest = await store.createRun({ kind: "file", path: "/x/stream.mp4", startMs: 0 });
    await updateReview(store.dirOf(manifest.runId), () => ({ ...defaultReview(), state: "approved" }));
    expect(() => service.saveSelection(manifest.runId, [{ startSec: 20, endSec: 40 }])).toThrow("approved");
  });
});

describe("listSessionViews for the Past streams picker (#443 CP-6)", () => {
  function pickerService(dir: string, videos: VideosProvider | undefined, clipsReady = true): HighlightsService {
    return new HighlightsService({
      configDir: dir,
      settings: () => defaultHighlights(),
      media: fakeMedia(),
      whisper: fakeWhisper(),
      videos,
      clipsScope: () => clipsReady,
    });
  }

  it("projects a bound session, and only reports a runId whose run still exists", async () => {
    const dir = tempDir();
    const videos = fakeVideos([[vod({ id: "v1" })]]);
    const service = pickerService(dir, videos.provider);
    await service.archiveSession(signals(SESSION_START, [], [{ atMs: BASE + 10 * MIN, kind: "follow" }]), SESSION_END);

    const before = await service.listSessionViews();
    expect(before.clipsReady).toBe(true);
    expect(before.sessions[0]).toMatchObject({
      sessionId: SESSION_ID,
      state: "bound",
      title: "Past Broadcast",
      vodCreatedAtMs: BASE,
    });
    expect(before.sessions[0]?.runId).toBeUndefined();

    const run = await service.startClipSession(SESSION_ID);
    const after = await service.listSessionViews();
    expect(after.sessions[0]?.runId).toBe(run.runId);
  });

  it("reports vod-missing with the store's reason and an ambiguous row with its candidate count", async () => {
    const dir = tempDir();
    const missing = pickerService(dir, fakeVideos([[]]).provider);
    await missing.archiveSession(signals(SESSION_START), SESSION_END);
    const missingView = await missing.listSessionViews();
    expect(missingView.sessions[0]).toMatchObject({ state: "vod-missing", reason: VOD_MISSING_REASON });

    const dir2 = tempDir();
    const ambiguous = pickerService(dir2, fakeVideos([[
      vod({ id: "v1", createdAt: new Date(BASE).toISOString() }),
      vod({ id: "v2", createdAt: new Date(BASE + 2 * MIN).toISOString(), durationSec: 3660 }),
    ]]).provider);
    await ambiguous.archiveSession(signals(SESSION_START), SESSION_END);
    const ambiguousView = await ambiguous.listSessionViews();
    expect(ambiguousView.sessions[0]).toMatchObject({ state: "ambiguous", candidateCount: 2 });
  });

  it("reports clipsReady false when the clips scope is missing or no provider can resolve", async () => {
    const dir = tempDir();
    const noScope = pickerService(dir, fakeVideos([[vod({ id: "v1" })]]).provider, false);
    await noScope.archiveSession(signals(SESSION_START), SESSION_END);
    expect((await noScope.listSessionViews()).clipsReady).toBe(false);

    const dir2 = tempDir();
    const noVideos = pickerService(dir2, undefined, true);
    await noVideos.archiveSession(signals(SESSION_START), SESSION_END);
    expect((await noVideos.listSessionViews()).clipsReady).toBe(false);
  });
});
