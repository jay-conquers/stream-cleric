import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsJobStore } from "../src/main/highlights/job-store";
import { HighlightsRunner } from "../src/main/highlights/runner";
import { HighlightsRunIndex } from "../src/main/highlights/run-index";
import { readActiveJob } from "../src/main/highlights/job-state";
import { HighlightsService, type ClipsProvider } from "../src/main/highlights/service";
import {
  CLIPS_CREATE_429_MAX_RETRIES,
  CLIPS_CREATE_INTERVAL_MS,
  CLIPS_DOWNLOAD_WINDOW_MS,
  CLIPS_MAP_FILE,
  CLIPS_POLL_INTERVAL_MS,
  downloadClipUrl,
  readSegmentMap,
  planTiles,
} from "../src/main/highlights/clips";
import { readReview } from "../src/main/highlights/review";
import type { MediaRunner } from "../src/main/highlights/media";
import { intermediateArgs } from "../src/shared/highlights-render";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";
import { defaultHighlights, type JobManifest, type JobSource } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import type { HelixClip, ClipDownload } from "../src/main/twitch/helix";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-clips-"));
  dirs.push(dir);
  return dir;
}

const BASE = Date.parse("2026-12-25T12:00:00Z");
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

type ProbeOverride = { durationMs?: number; width?: number; height?: number };

/** A media fake whose ffmpeg `run` always succeeds (used for the runner-level state machine). */
function fakeMedia(probe?: ProbeOverride): MediaRunner {
  return mediaWithRun(probe, async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }));
}

/** A media fake whose ffmpeg `run` always fails, so a twitch-vod render/preview is honestly not implemented. */
function serviceMedia(probe?: ProbeOverride): MediaRunner {
  return mediaWithRun(probe, async () => ({ ok: false as const, code: "missing", message: "no source" }));
}

function mediaWithRun(probe: ProbeOverride | undefined, run: () => Promise<{ ok: true; code: number | null; stdout: string; stderr: string } | { ok: false; code: string; message: string }>): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: {
        durationMs: probe?.durationMs ?? 40_000,
        width: probe?.width ?? 1920,
        height: probe?.height ?? 1080,
        fps: 30,
        hasAudio: true,
        hasVideo: true,
      },
    }),
    run,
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

interface FakeClipsOptions {
  tokenUserId?: string | null;
  clipState?: (id: string) => string;
  landscapeUrl?: (id: string) => string | null;
  /** The public page URL the clip row returns at confirm (#443 GAP 2). */
  clipUrl?: (id: string) => string | null;
}

/** A configurable clips provider that records its create calls. */
function fakeClips(options: FakeClipsOptions = {}): { provider: ClipsProvider; createCount: () => number; createdTitles: () => string[] } {
  let count = 0;
  const titles: string[] = [];
  return {
    createCount: () => count,
    createdTitles: () => titles,
    provider: {
      tokenUserId: async () => options.tokenUserId ?? "broadcaster-123",
      createClipFromVod: async (input) => {
        count += 1;
        titles.push(input.title);
        return { id: `clip-${count}`, editUrl: `https://clips.twitch.tv/edit/clip-${count}` };
      },
      getClipsById: async (ids) => ids.map((id) => clipRow(id, (options.clipState ?? (() => "ready"))(id), (options.clipUrl ?? (() => null))(id))),
      getClipDownloads: async ({ clipIds }) => clipIds.map((clipId) => downloadRow(clipId, (options.landscapeUrl ?? (() => "https://downloads.twitch.tv/clip.mp4"))(clipId))),
      listClipsByBroadcaster: async () => [],
    },
  };
}

function clipRow(id: string, state: string, url: string | null = null): HelixClip {
  return { id, vodId: null, durationSec: null, url, createdAt: null, viewCount: null, language: null, state };
}

function downloadRow(clipId: string, landscapeUrl: string | null): ClipDownload {
  return { clipId, landscapeUrl, portraitUrl: null };
}

/** A twitch-vod run laid down on disk, ready for `startReview`. */
async function writeTwitchRun(root: string, source: JobSource = VOD_SOURCE, picks = PICKS): Promise<{ store: HighlightsJobStore; manifest: JobManifest }> {
  const store = new HighlightsJobStore({ root, now: () => BASE });
  const manifest = await store.createRun(source);
  await store.write({ ...manifest, noTranscript: true, report: { status: "success", summary: "Prep done.", artifacts: {}, finishedAt: BASE } });
  fs.writeFileSync(path.join(store.dirOf(manifest.runId), HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks, updatedAt: BASE }));
  return { store, manifest };
}

describe("clips step state machine", () => {
  it("runs create → confirm → download → ready and clears noTranscript", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    expect(final.noTranscript).toBeUndefined();

    const map = readSegmentMap(store.dirOf(manifest.runId));
    const records = Object.values(map.segments);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ clipId: "clip-1", state: "ready", durationSec: 40 });
    expect(clips.createCount()).toBe(1);
    expect(clips.createdTitles()).toEqual(["Past Broadcast highlight · 2026-12-25 · 0:00–0:40"]);
    const transcript = JSON.parse(fs.readFileSync(path.join(store.dirOf(manifest.runId), "transcript.json"), "utf8")) as { segments: { start: number; text: string }[] };
    expect(transcript.segments).toEqual([{ start: 0, end: 1, text: "hello", words: [{ start: 0, end: 1, word: "hello" }] }]);
  });

  it("fails a segment still processing after the confirm budget", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips({ clipState: () => "pending" });
    let clock = BASE;
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => clock,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
      delayMs: async (ms) => {
        clock += ms;
      },
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]).toMatchObject({ clipId: "clip-1", state: "failed", reason: "The clip is still processing." });
    expect(clips.createCount()).toBe(1);
  });

  it("persists each created clip's public page URL on its segment (#443 GAP 2)", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips({ clipUrl: (id) => `https://clips.twitch.tv/${id}` });
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]).toMatchObject({
      clipId: "clip-1",
      state: "ready",
      url: "https://clips.twitch.tv/clip-1",
    });
  });

  it("falls back to the canonical public page when the clip row carries no URL (#443 GAP 2)", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]?.url).toBe("https://clips.twitch.tv/clip-1");
  });

  it("paces successive creates at least the create interval apart (#443 GAP 1)", async () => {
    const root = tempDir();
    const picks = [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 120 }];
    const { store, manifest } = await writeTwitchRun(root, VOD_SOURCE, picks);
    const clips = fakeClips();
    let clock = BASE;
    const createTimes: number[] = [];
    clips.provider.createClipFromVod = async () => {
      createTimes.push(clock);
      return { id: `clip-${createTimes.length}`, editUrl: `https://clips.twitch.tv/edit/clip-${createTimes.length}` };
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => clock,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
      delayMs: async (ms) => {
        clock += ms;
      },
    });
    await runner.startReview(manifest.runId);
    expect(createTimes).toHaveLength(2);
    expect((createTimes[1] as number) - (createTimes[0] as number)).toBeGreaterThanOrEqual(CLIPS_CREATE_INTERVAL_MS);
  });

  it("retries a create after a 429 and ends created (#443 GAP 1)", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    let clock = BASE;
    let createCalls = 0;
    clips.provider.createClipFromVod = async () => {
      createCalls += 1;
      if (createCalls === 1) throw Object.assign(new Error("Too Many Requests"), { status: 429 });
      return { id: "clip-after-429", editUrl: "https://clips.twitch.tv/edit/clip-after-429" };
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => clock,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
      delayMs: async (ms) => {
        clock += ms;
      },
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    expect(createCalls).toBe(2);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    const record = Object.values(map.segments)[0];
    expect(record).toMatchObject({ clipId: "clip-after-429", state: "ready" });
    expect(record?.createAttemptedAtMs).toBeUndefined();
  });

  it("fails plainly and keeps the attempt marker when 429s outlast the bounded retries (#443 GAP 1)", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    let clock = BASE;
    let createCalls = 0;
    clips.provider.createClipFromVod = async () => {
      createCalls += 1;
      throw Object.assign(new Error("Too Many Requests"), { status: 429 });
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => clock,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
      delayMs: async (ms) => {
        clock += ms;
      },
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    expect(createCalls).toBe(1 + CLIPS_CREATE_429_MAX_RETRIES);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    const record = Object.values(map.segments)[0];
    expect(record).toMatchObject({
      state: "failed",
      reason: "Twitch is rate limiting clip creation. Try again in a few minutes.",
    });
    expect(record?.clipId).toBeUndefined();
    expect(record?.createAttemptedAtMs).toBe(BASE);
  });

  it("retries null download URLs inside the window, then downloads", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    let calls = 0;
    const clips = fakeClips({ landscapeUrl: () => {
      calls += 1;
      return calls < 3 ? null : "https://downloads.twitch.tv/clip.mp4";
    } });
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]?.state).toBe("ready");
    expect(calls).toBe(3);
  });

  it("fails a segment whose download window expires with no URL", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips({ landscapeUrl: () => null });
    let clock = BASE;
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => clock,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
      delayMs: async (ms) => {
        clock += ms;
      },
    });
    await runner.startReview(manifest.runId);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]).toMatchObject({ clipId: "clip-1", state: "failed", reason: "The clip download did not finish in time." });
  });

  it("fails a portrait clip, naming that portrait is not supported", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia({ width: 1080, height: 1920 }),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]).toMatchObject({ state: "failed", reason: "Portrait clips are not supported yet." });
  });

  it("fails a clip whose duration is outside the tolerance", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia({ durationMs: 10_000 }),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]).toMatchObject({ state: "failed", reason: "The clip's length did not match the requested range." });
  });

  it("resumes a pre-written segment map and never re-creates a segment with an id", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { "t5000-35000": { clipId: "clip-1", state: "created" } },
    }));
    const clips = fakeClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]).toMatchObject({ clipId: "clip-1", state: "ready" });
    expect(clips.createCount()).toBe(0);
  });
});

describe("clips phase machinery (report-gated long step)", () => {
  it("counts a run in its clips phase as active and cancels it", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const index = new HighlightsRunIndex({ dir: path.dirname(root) });
    const clips = fakeClips();
    const heldProvider: ClipsProvider = {
      ...clips.provider,
      createClipFromVod: () => new Promise(() => undefined),
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: heldProvider,
      fetchImpl: fakeFetch(),
      index,
    });
    const pending = runner.startReview(manifest.runId);
    for (let i = 0; i < 50; i += 1) {
      if (store.read(manifest.runId)?.steps.clips.status === "running") break;
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(readActiveJob(root, index)).toMatchObject({ runId: manifest.runId, step: "clips" });

    const cancelled = await runner.cancel(manifest.runId);
    expect(cancelled.report?.status).toBe("cancelled");
    await pending;
  });

  it("refreshes the heartbeat during the clips phase even though the run already reported", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const heldProvider: ClipsProvider = {
      ...clips.provider,
      createClipFromVod: () => new Promise(() => undefined),
    };
    let clock = BASE;
    const ticks: Array<() => void> = [];
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => clock,
      clips: heldProvider,
      fetchImpl: fakeFetch(),
      schedule: (_ms, fn) => {
        ticks.push(fn);
        return () => undefined;
      },
    });
    void runner.startReview(manifest.runId);
    // Condition-based waits with a generous deadline: under full-suite
    // parallel load the async chain into the clips step plus the durable
    // heartbeat write can take well over a few hundred milliseconds of wall
    // clock, so a short fixed polling budget flakes. The assertions below
    // are unchanged.
    const waitFor = async (condition: () => boolean): Promise<void> => {
      const deadline = Date.now() + 10_000;
      while (!condition() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    // The heartbeat tick is scheduled once the clips step is running.
    await waitFor(() => ticks.length > 0);
    expect(ticks.length).toBeGreaterThan(0);
    clock = BASE + 10_000;
    ticks[0]?.();
    await waitFor(() => store.read(manifest.runId)?.heartbeat === BASE + 10_000);
    expect(store.read(manifest.runId)?.heartbeat).toBe(BASE + 10_000);
  });
});

describe("clips step service surface", () => {
  function makeService(configDir: string, opts: { clips?: ClipsProvider | null; probe?: ProbeOverride } = {}): HighlightsService {
    // `clips: null` means no provider; otherwise default to a working fake.
    const clips = opts.clips === null ? undefined : opts.clips ?? fakeClips().provider;
    return new HighlightsService({
      configDir,
      settings: () => defaultHighlights(),
      media: serviceMedia(opts.probe),
      whisper: fakeWhisper(),
      clips,
      fetchImpl: fakeFetch(),
    });
  }

  it("refuses before any create when the signed-in account is not the channel", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const { manifest } = await writeTwitchRun(root);
    const clips = fakeClips({ tokenUserId: "someone-else" });
    const service = makeService(configDir, { clips: clips.provider });
    await expect(service.startReview(manifest.runId)).rejects.toThrow(/not this channel/i);
    expect(clips.createCount()).toBe(0);
  });

  it("refuses plainly when there is no provider", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const { manifest } = await writeTwitchRun(root);
    const service = makeService(configDir, { clips: null });
    await expect(service.startReview(manifest.runId)).rejects.toThrow(/Twitch connection/i);
  });

  it("enters review with readiness persisted and refuses approve while a pick is not ready", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const { manifest } = await writeTwitchRun(root);
    const service = makeService(configDir, { probe: { durationMs: 10_000 } });
    const reviewed = await service.startReview(manifest.runId);
    expect(reviewed.state).toBe("in-review");
    const review = readReview(path.join(root, manifest.runId));
    expect(review.clips?.picks).toEqual([{ startSec: 10, endSec: 30, ready: false, muted: false }]);
    // The refusal names the failing source, not just the range (#839).
    await expect(service.approve(manifest.runId)).rejects.toThrow(/no clip media yet: Past Broadcast/i);
  });

  it("approves once every pick has ready media", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const { manifest } = await writeTwitchRun(root);
    const service = makeService(configDir);
    await service.startReview(manifest.runId);
    const approved = await service.approve(manifest.runId);
    expect(approved.state).toBe("approved");
  });

  it("re-ensures only new segments after a pick change", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const { manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const service = makeService(configDir, { clips: clips.provider });
    await service.startReview(manifest.runId);
    expect(clips.createCount()).toBe(1);

    // Reject back to draft, change the picks, and re-enter review: only the new
    // pick's segment is created.
    await service.reject(manifest.runId);
    await service.saveSelection(manifest.runId, [{ startSec: 200, endSec: 230 }]);
    await service.startReview(manifest.runId);
    expect(clips.createCount()).toBe(2);
  });

  it("marks a pick overlapping a muted segment as muted in the review data", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const source: JobSource = { ...VOD_SOURCE, mutedSegments: [{ offsetSec: 15, durationSec: 5 }] };
    const { store, manifest } = await writeTwitchRun(root, source);

    const service = makeService(configDir);
    await service.startReview(manifest.runId);
    const review = readReview(store.dirOf(manifest.runId));
    expect(review.clips?.picks).toEqual([{ startSec: 10, endSec: 30, ready: true, muted: true }]);
  });

  it("builds per-pick review rows with readiness, the muted flag, and the transcript snippet", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const source: JobSource = { ...VOD_SOURCE, mutedSegments: [{ offsetSec: 15, durationSec: 5 }] };
    const { store, manifest } = await writeTwitchRun(root, source);
    const service = makeService(configDir);
    await service.startReview(manifest.runId);
    // Put a clip transcript segment inside the pick so the snippet has text.
    fs.writeFileSync(
      path.join(store.dirOf(manifest.runId), "transcript.json"),
      JSON.stringify({ segments: [{ start: 15, end: 18, text: "that was huge" }] }),
    );
    const review = service.getReview(manifest.runId);
    expect(review.picks).toEqual([
      { index: 0, startSec: 10, endSec: 30, ready: true, muted: true, preview: null, transcript: "that was huge" },
    ]);
  });

  it("shows a not-ready clip pick with the segment's reason", async () => {
    const configDir = tempDir();
    const root = path.join(configDir, "highlights", "runs");
    const { manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    clips.provider.createClipFromVod = async () => {
      throw new Error("The clip could not be created.");
    };
    const service = makeService(configDir, { clips: clips.provider });
    await service.startReview(manifest.runId);
    const review = service.getReview(manifest.runId);
    expect(review.picks?.[0]).toMatchObject({
      index: 0,
      startSec: 10,
      endSec: 30,
      ready: false,
      reason: "The clip could not be created.",
    });
  });
});

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

function downloadControls(): { signal: AbortSignal; deadlineMs: number; now: () => number } {
  return { signal: new AbortController().signal, deadlineMs: Number.POSITIVE_INFINITY, now: () => 0 };
}

describe("downloadClipUrl redirect and transfer enforcement", () => {
  it("follows a chain of https redirect hops and writes the body", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    const fetchImpl = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "https://start.example/clip") return redirect("https://cdn.example/a");
      if (u === "https://cdn.example/a") return redirect("https://cdn.example/b");
      if (u === "https://cdn.example/b") return new Response("clip-bytes", { status: 200 });
      throw new Error(`unexpected ${u}`);
    }) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, downloadControls());
    expect(result).toEqual({ ok: true });
    expect(fs.readFileSync(dest, "utf8")).toBe("clip-bytes");
  });

  it("refuses a redirect hop to a non-https URL", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    const fetchImpl = (async () => redirect("http://cdn.example/a")) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, downloadControls());
    expect(result).toEqual({ ok: false, reason: "The clip download redirected to a non-https URL.", permanent: true });
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("refuses a redirect hop to loopback 127.0.0.1", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    const fetchImpl = (async () => redirect("https://127.0.0.1/x")) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, downloadControls());
    expect(result).toEqual({ ok: false, reason: "The clip download redirected to a private or local address.", permanent: true });
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("refuses a redirect hop to a private IP literal", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    const fetchImpl = (async () => redirect("https://192.168.1.5/x")) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, downloadControls());
    expect(result).toEqual({ ok: false, reason: "The clip download redirected to a private or local address.", permanent: true });
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("refuses after too many redirect hops", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    const fetchImpl = (async () => redirect("https://hop.example/x")) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, downloadControls());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("The clip download redirected too many times.");
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("aborts a transfer that overruns its window deadline and deletes the partial", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    let t = 0;
    const chunks = [new Uint8Array([1]), new Uint8Array([2])];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks.shift();
        if (!chunk) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
        t += 1000; // each chunk read advances the clock past the deadline
      },
    });
    const fetchImpl = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, { signal: new AbortController().signal, deadlineMs: 500, now: () => t });
    expect(result).toEqual({ ok: false, reason: "The clip download did not finish in time.", permanent: true });
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(`${dest}.partial`)).toBe(false);
  });

  it("aborts a transfer on the step's abort signal and deletes the partial", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    const controller = new AbortController();
    const chunks = [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])];
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        const chunk = chunks.shift();
        if (!chunk) {
          ctrl.close();
          return;
        }
        ctrl.enqueue(chunk);
        controller.abort(); // abort after the first chunk is read
      },
    });
    const fetchImpl = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, { signal: controller.signal, deadlineMs: Number.POSITIVE_INFINITY, now: () => 0 });
    expect(result).toEqual({ ok: false, reason: "The clip download was cancelled.", permanent: false });
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(`${dest}.partial`)).toBe(false);
  });

  // SB2 Fix 1: the audit's probed redirect bypasses, refused without a fetch.
  it.each([
    "https://[::ffff:127.0.0.1]/x",
    "https://[::ffff:169.254.169.254]/x",
    "https://0.0.0.0/x",
    "https://[::]/x",
    "https://[fd00::1]/x",
    "https://sub.localhost/x",
    "https://127.0.0.1../x",
    "https://localhost/x",
    "https://[::1]/x",
    "https://[fe80::1]/x",
    "https://10.0.0.5/x",
    "https://172.16.0.1/x",
    "https://172.31.0.1/x",
    "https://169.254.169.254/x",
  ])("refuses a redirect hop to %s without fetching it", async (location) => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return redirect(location);
    }) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, downloadControls());
    expect(result).toEqual({ ok: false, reason: "The clip download redirected to a private or local address.", permanent: true });
    expect(calls).toBe(1); // only the initial fetch; the blocked hop is never fetched
    expect(fs.existsSync(dest)).toBe(false);
  });

  // SB2 Fix 1: the INITIAL url is held to the same host rule, before any fetch.
  it.each([
    "https://127.0.0.1/x",
    "https://[::ffff:127.0.0.1]/x",
    "https://[::ffff:169.254.169.254]/x",
    "https://0.0.0.0/x",
    "https://[::]/x",
    "https://[fd00::1]/x",
    "https://sub.localhost/x",
    "https://127.0.0.1../x",
    "https://localhost/x",
  ])("refuses an initial download URL at %s without fetching it", async (url) => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("clip-bytes", { status: 200 });
    }) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, url, dest, downloadControls());
    expect(result).toEqual({ ok: false, reason: "The clip download URL points to a private or local address.", permanent: true });
    expect(calls).toBe(0);
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("still follows hops to legitimate public hosts (public mapped IPv6, 172.32 out of range, trailing-dot name)", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    const fetchImpl = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "https://start.example/clip") return redirect("https://[::ffff:8.8.8.8]/a");
      if (u === "https://[::ffff:808:808]/a") return redirect("https://172.32.0.1/b");
      if (u === "https://172.32.0.1/b") return redirect("https://cdn.example./c");
      if (u === "https://cdn.example./c") return new Response("clip-bytes", { status: 200 });
      throw new Error(`unexpected ${u}`);
    }) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, downloadControls());
    expect(result).toEqual({ ok: true });
    expect(fs.readFileSync(dest, "utf8")).toBe("clip-bytes");
  });

  // SB2 Fix 3: an abort during a pending fetch rejects promptly, because the
  // signal is passed into the fetch call itself.
  it("rejects promptly when aborted during a pending fetch", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    const controller = new AbortController();
    let fetchSignal: AbortSignal | null | undefined;
    const fetchImpl = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        fetchSignal = init?.signal;
        init?.signal?.addEventListener("abort", () => reject(new Error("AbortError")), { once: true });
      })) as typeof fetch;
    const pending = downloadClipUrl(fetchImpl, "https://start.example/clip", dest, { signal: controller.signal, deadlineMs: Number.POSITIVE_INFINITY, now: () => 0 });
    controller.abort();
    const result = await pending;
    expect(fetchSignal).toBeDefined();
    expect(fetchSignal?.aborted).toBe(true);
    expect(result).toEqual({ ok: false, reason: "The clip download was cancelled.", permanent: false });
    expect(fs.existsSync(dest)).toBe(false);
  });

  // SB2 Fix 3: a stalled read must not outlive the abort signal.
  it("fails a stalled read on abort and deletes the partial", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    const controller = new AbortController();
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulls += 1;
        if (pulls === 1) ctrl.enqueue(new Uint8Array([1]));
        // Later pulls never enqueue or close: the second read stalls.
      },
    });
    const fetchImpl = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const pending = downloadClipUrl(fetchImpl, "https://start.example/clip", dest, { signal: controller.signal, deadlineMs: Number.POSITIVE_INFINITY, now: () => 0 });
    const partial = `${dest}.partial`;
    for (let i = 0; i < 200 && !(fs.existsSync(partial) && fs.statSync(partial).size === 1); i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    controller.abort();
    const result = await pending;
    expect(result).toEqual({ ok: false, reason: "The clip download was cancelled.", permanent: false });
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(partial)).toBe(false);
  });

  // SB2 Fix 3: a stalled read must not outlive the window deadline either.
  it("fails a stalled read at the window deadline and deletes the partial", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulls += 1;
        if (pulls === 1) ctrl.enqueue(new Uint8Array([1]));
      },
    });
    const fetchImpl = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, { signal: new AbortController().signal, deadlineMs: Date.now() + 40 });
    expect(result).toEqual({ ok: false, reason: "The clip download did not finish in time.", permanent: true });
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(`${dest}.partial`)).toBe(false);
  });

  // The interrupt must beat the cancelled read: the injected clock pinned at 0
  // never crosses the deadline, so only the real timer firing (and its
  // rejection landing ahead of the reader cancel's `{done:true}`) can fail the
  // transfer. On the unfixed ordering the cancelled read wins and renames the
  // partial into place.
  it("fails a stalled read when the deadline timer fires before the transfer clock crosses the deadline", async () => {
    for (let i = 0; i < 25; i += 1) {
      const dir = tempDir();
      const dest = path.join(dir, "clip.mp4");
      let pulls = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(ctrl) {
          pulls += 1;
          if (pulls === 1) ctrl.enqueue(new Uint8Array([1]));
        },
      });
      const fetchImpl = (async () => new Response(body, { status: 200 })) as typeof fetch;
      const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, { signal: new AbortController().signal, deadlineMs: 20, now: () => 0 });
      expect(result).toEqual({ ok: false, reason: "The clip download did not finish in time.", permanent: true });
      expect(fs.existsSync(dest)).toBe(false);
      expect(fs.existsSync(`${dest}.partial`)).toBe(false);
    }
  });

  // SB2 Fix 3: an abort landing as the final read completes still fails the
  // transfer instead of renaming the partial into place.
  it("does not rename the partial when the abort lands on the final read", async () => {
    const dir = tempDir();
    const dest = path.join(dir, "clip.mp4");
    const controller = new AbortController();
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulls += 1;
        if (pulls === 1) {
          ctrl.enqueue(new Uint8Array([1]));
          return;
        }
        ctrl.close();
        controller.abort();
      },
    });
    const fetchImpl = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const result = await downloadClipUrl(fetchImpl, "https://start.example/clip", dest, { signal: controller.signal, deadlineMs: Number.POSITIVE_INFINITY, now: () => 0 });
    expect(result).toEqual({ ok: false, reason: "The clip download was cancelled.", permanent: false });
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(`${dest}.partial`)).toBe(false);
  });
});

describe("clips step SB1 fixes", () => {
  const waitFor = async (condition: () => boolean): Promise<void> => {
    const deadline = Date.now() + 10_000;
    while (!condition() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  it("joins concurrent render invokes so a segment is created exactly once", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    const [a, b] = await Promise.all([runner.renderFinal(manifest.runId), runner.renderFinal(manifest.runId)]);
    expect(a).toBe(b);
    expect(clips.createCount()).toBe(1);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    const records = Object.values(map.segments);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ clipId: "clip-1", state: "ready" });
  });

  it("marks segments failed when the confirm poll errors, and the step still ends done", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const provider: ClipsProvider = {
      ...clips.provider,
      getClipsById: async () => {
        throw new Error("boom");
      },
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: provider,
      fetchImpl: fakeFetch(),
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]).toMatchObject({ clipId: "clip-1", state: "failed", reason: "The clip could not be confirmed — Twitch returned an error." });
  });

  // #835: pacing is time-based, even across a poll that showed progress.
  it("never polls the confirm endpoint closer than the interval, even when a poll shows progress", async () => {
    const root = tempDir();
    const twoPicks = [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 120 }];
    const { store, manifest } = await writeTwitchRun(root, VOD_SOURCE, twoPicks);
    const clips = fakeClips();
    let clock = BASE;
    let polls = 0;
    const pollTimes: number[] = [];
    const provider: ClipsProvider = {
      ...clips.provider,
      getClipsById: async (ids) => {
        polls += 1;
        pollTimes.push(clock);
        return ids.map((id) => clipRow(id, polls === 1 && id === "clip-2" ? "pending" : "ready"));
      },
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => clock,
      clips: provider,
      fetchImpl: fakeFetch(),
      delayMs: async (ms) => {
        clock += ms;
      },
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    expect(pollTimes.length).toBeGreaterThanOrEqual(2);
    // The first poll resolved one clip, yet the next still waits the interval.
    expect((pollTimes[1] ?? 0) - (pollTimes[0] ?? 0)).toBeGreaterThanOrEqual(CLIPS_POLL_INTERVAL_MS);
    const records = Object.values(readSegmentMap(store.dirOf(manifest.runId)).segments);
    expect(records.every((record) => record.state === "ready")).toBe(true);
  });

  // #835: one failing segment in a batch poll must not fail the others.
  it("retries a failed batch per segment, so one bad segment cannot fail another", async () => {
    const root = tempDir();
    const twoPicks = [{ startSec: 10, endSec: 30 }, { startSec: 100, endSec: 120 }];
    const { store, manifest } = await writeTwitchRun(root, VOD_SOURCE, twoPicks);
    const clips = fakeClips();
    const provider: ClipsProvider = {
      ...clips.provider,
      getClipsById: async (ids) => {
        if (ids.length > 1) throw new Error("batch poll failed");
        return ids.map((id) => {
          if (id === "clip-2") throw new Error("this one segment failed");
          return clipRow(id, "ready");
        });
      },
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: provider,
      fetchImpl: fakeFetch(),
      // Pacing (#443 GAP 1) is not this test's subject; keep it instant.
      delayMs: async () => undefined,
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    const records = Object.values(readSegmentMap(store.dirOf(manifest.runId)).segments);
    const good = records.find((record) => record.clipId === "clip-1");
    const bad = records.find((record) => record.clipId === "clip-2");
    expect(good).toMatchObject({ state: "ready" });
    expect(bad).toMatchObject({ state: "failed", reason: "The clip could not be confirmed — Twitch returned an error." });
  });

  it("marks segments failed when the download poll errors", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const provider: ClipsProvider = {
      ...clips.provider,
      getClipDownloads: async () => {
        throw new Error("boom");
      },
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: provider,
      fetchImpl: fakeFetch(),
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]).toMatchObject({ clipId: "clip-1", state: "failed", reason: "The clip could not be downloaded — Twitch returned an error." });
  });

  it("re-downloads a ready segment whose local file is gone, without re-creating", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const runDir = store.dirOf(manifest.runId);
    const destFile = path.join(runDir, "clips", "t5000-35000.mp4");
    fs.writeFileSync(path.join(runDir, CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { "t5000-35000": { clipId: "clip-1", state: "ready", localFile: destFile, durationSec: 40 } },
    }));
    // The local file is deliberately absent.
    const clips = fakeClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    expect(clips.createCount()).toBe(0);
    expect(fs.existsSync(destFile)).toBe(true);
    const map = readSegmentMap(runDir);
    expect(Object.values(map.segments)[0]).toMatchObject({ clipId: "clip-1", state: "ready" });
  });

  it("fails a segment immediately on a non-https download URL with its real reason", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips({ landscapeUrl: () => "http://insecure.example/clip.mp4" });
    let clock = BASE;
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => clock,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
      delayMs: async (ms) => {
        clock += ms;
      },
    });
    await runner.startReview(manifest.runId);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]).toMatchObject({ clipId: "clip-1", state: "failed", reason: "The clip download URL is not https." });
  });

  it("does not stamp still-processing when the confirm loop is aborted", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const provider: ClipsProvider = {
      ...clips.provider,
      getClipsById: async () => [],
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: provider,
      fetchImpl: fakeFetch(),
      delayMs: async (_ms, signal) => {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 5);
          signal.addEventListener("abort", () => {
            clearTimeout(t);
            resolve();
          }, { once: true });
        });
      },
    });
    const pending = runner.startReview(manifest.runId);
    await waitFor(() => readSegmentMap(store.dirOf(manifest.runId)).segments["t5000-35000"]?.clipId === "clip-1");
    const cancelled = await runner.cancel(manifest.runId);
    expect(cancelled.report?.status).toBe("cancelled");
    await pending;
    // Flush the abandoned confirm loop so any (incorrect) stamp would have landed.
    await new Promise((r) => setTimeout(r, 30));
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments["t5000-35000"]?.state).toBe("created");
    expect(map.segments["t5000-35000"]?.reason).toBeUndefined();
  });

  it("scrubs URL-shaped substrings from persisted failure reasons", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    const provider: ClipsProvider = {
      ...clips.provider,
      createClipFromVod: async () => {
        throw new Error("create failed: https://downloads.twitch.tv/signed.mp4?sig=abc123secret");
      },
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    const raw = fs.readFileSync(path.join(store.dirOf(manifest.runId), CLIPS_MAP_FILE), "utf8");
    expect(raw).not.toContain("https://");
    expect(raw).not.toContain("sig=");
    expect(raw).not.toContain("abc123secret");
  });

  it("clips step detail counts only the current picks' segments", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    fs.writeFileSync(path.join(store.dirOf(manifest.runId), CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { "stale-999": { state: "failed", reason: "stale segment from an earlier pick set" } },
    }));
    const clips = fakeClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.detail).toBeUndefined();
  });
});

describe("clips step SB2 fixes", () => {
  const waitFor = async (condition: () => boolean): Promise<void> => {
    const deadline = Date.now() + 10_000;
    while (!condition() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  // SB2 Fix 2: a different sequence issued during an in-flight one chains
  // after it instead of joining (and dropping) it.
  it("runs renderFinal chained after an in-flight startReview, creating each segment once", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    let releaseCreate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const provider: ClipsProvider = {
      ...clips.provider,
      createClipFromVod: async (input) => {
        await gate;
        return clips.provider.createClipFromVod(input);
      },
    };
    const runner = new HighlightsRunner({
      store,
      // The render step's loudnorm measure needs parseable JSON on stderr.
      media: mediaWithRun(undefined, async () => ({ ok: true as const, code: 0, stdout: "", stderr: '{ "input_i":"-14.0","input_tp":"-1.0","input_lra":"11.0","input_thresh":"-24.0","target_offset":"0.0" }' })),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: provider,
      fetchImpl: fakeFetch(),
    });
    const reviewPending = runner.startReview(manifest.runId);
    await waitFor(() => store.read(manifest.runId)?.steps.clips.status === "running");
    const renderPending = runner.renderFinal(manifest.runId);
    expect(renderPending).not.toBe(reviewPending);
    releaseCreate();
    const [reviewed, rendered] = await Promise.all([reviewPending, renderPending]);
    expect(reviewed.steps.review.status).toBe("done");
    expect(rendered.steps.clips.status).toBe("done");
    expect(rendered.steps.render.status).toBe("done");
    expect(clips.createCount()).toBe(1);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(Object.values(map.segments)[0]).toMatchObject({ clipId: "clip-1", state: "ready" });
  });

  // SB2 Fix 2: bookkeeping is cleaned up on the abort path too, so a later
  // sequence for the same run starts fresh instead of joining a dead one.
  it("leaves no in-flight entry after an abort, so a later sequence runs fresh", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    let confirmReady = false;
    const provider: ClipsProvider = {
      ...clips.provider,
      getClipsById: async (ids) => ids.map((id) => clipRow(id, confirmReady ? "ready" : "pending")),
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: provider,
      fetchImpl: fakeFetch(),
      delayMs: async (_ms, signal) => {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 5);
          signal.addEventListener("abort", () => {
            clearTimeout(t);
            resolve();
          }, { once: true });
        });
      },
    });
    const pending = runner.startReview(manifest.runId);
    await waitFor(() => readSegmentMap(store.dirOf(manifest.runId)).segments["t5000-35000"]?.clipId === "clip-1");
    const cancelled = await runner.cancel(manifest.runId);
    expect(cancelled.report?.status).toBe("cancelled");
    await pending;
    confirmReady = true;
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.clips.status).toBe("done");
    expect(clips.createCount()).toBe(1);
    const map = readSegmentMap(store.dirOf(manifest.runId));
    expect(map.segments["t5000-35000"]).toMatchObject({ clipId: "clip-1", state: "ready" });
  });

  // SB2 Fix 3: an abort landing during the probe leaves the segment not-ready.
  it("does not stamp ready when the step is aborted during the probe", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    let runnerRef: HighlightsRunner | undefined;
    const media = {
      probe: async () => {
        void runnerRef?.cancel(manifest.runId);
        return { ok: true as const, info: { durationMs: 40_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true } };
      },
      run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
    } as unknown as MediaRunner;
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    runnerRef = runner;
    await runner.startReview(manifest.runId);
    await new Promise((r) => setTimeout(r, 30));
    const segment = readSegmentMap(store.dirOf(manifest.runId)).segments["t5000-35000"];
    expect(segment?.state).toBe("confirmed");
    expect(segment?.localFile).toBeUndefined();
    expect(segment?.reason).toBeUndefined();
  });

  // SB2 Fix 3: a window expiry landing during the probe fails the segment
  // with the timeout reason instead of stamping it ready.
  it("fails the segment when the download window expires during the probe", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    let clock = BASE;
    const media = {
      probe: async () => {
        clock += CLIPS_DOWNLOAD_WINDOW_MS + 1_000;
        return { ok: true as const, info: { durationMs: 40_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true } };
      },
      run: async () => ({ ok: true as const, code: 0, stdout: "", stderr: "" }),
    } as unknown as MediaRunner;
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => clock,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    const segment = readSegmentMap(store.dirOf(manifest.runId)).segments["t5000-35000"];
    expect(segment).toMatchObject({ state: "failed", reason: "The clip download did not finish in time." });
    expect(segment?.localFile).toBeUndefined();
  });

  // SB2 Fix 4: a confirm poll error landing after the abort does not stamp
  // the segments failed.
  it("does not stamp segments failed when the confirm poll errors after an abort", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    let runnerRef: HighlightsRunner | undefined;
    const provider: ClipsProvider = {
      ...clips.provider,
      getClipsById: async () => {
        void runnerRef?.cancel(manifest.runId);
        throw new Error("boom");
      },
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: provider,
      fetchImpl: fakeFetch(),
    });
    runnerRef = runner;
    await runner.startReview(manifest.runId);
    await new Promise((r) => setTimeout(r, 30));
    const segment = readSegmentMap(store.dirOf(manifest.runId)).segments["t5000-35000"];
    expect(segment?.state).toBe("created");
    expect(segment?.reason).toBeUndefined();
  });

  // SB2 Fix 4: the same for the download poll.
  it("does not stamp segments failed when the download poll errors after an abort", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const clips = fakeClips();
    let runnerRef: HighlightsRunner | undefined;
    const provider: ClipsProvider = {
      ...clips.provider,
      getClipDownloads: async () => {
        void runnerRef?.cancel(manifest.runId);
        throw new Error("boom");
      },
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: provider,
      fetchImpl: fakeFetch(),
    });
    runnerRef = runner;
    await runner.startReview(manifest.runId);
    await new Promise((r) => setTimeout(r, 30));
    const segment = readSegmentMap(store.dirOf(manifest.runId)).segments["t5000-35000"];
    expect(segment?.state).toBe("confirmed");
    expect(segment?.reason).toBeUndefined();
  });

  // SB2 Fix 4: a persisted `ready` with a clip id but no local file resets
  // straight to `confirmed` (no confirm poll) and re-downloads.
  it("resets a ready record with a clip id but no local file to confirmed and re-downloads", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const runDir = store.dirOf(manifest.runId);
    fs.writeFileSync(path.join(runDir, CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { "t5000-35000": { clipId: "clip-1", state: "ready", durationSec: 40 } },
    }));
    const clips = fakeClips();
    let confirmPolls = 0;
    const provider: ClipsProvider = {
      ...clips.provider,
      getClipsById: async (ids) => {
        confirmPolls += 1;
        return ids.map((id) => clipRow(id, "ready"));
      },
    };
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    expect(clips.createCount()).toBe(0);
    expect(confirmPolls).toBe(0);
    const destFile = path.join(runDir, "clips", "t5000-35000.mp4");
    expect(fs.existsSync(destFile)).toBe(true);
    const map = readSegmentMap(runDir);
    expect(map.segments["t5000-35000"]).toMatchObject({ clipId: "clip-1", state: "ready", localFile: destFile, durationSec: 40 });
  });

  // SB2 Fix 4: a persisted `ready` with no clip id is not trusted — it resets
  // to `failed` with a named reason and this ensure does not re-create it.
  it("resets a ready record with no clip id to failed with a named reason", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const runDir = store.dirOf(manifest.runId);
    fs.writeFileSync(path.join(runDir, CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: { "t5000-35000": { state: "ready", durationSec: 40 } },
    }));
    const clips = fakeClips();
    const runner = new HighlightsRunner({
      store,
      media: fakeMedia(),
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    await runner.startReview(manifest.runId);
    const segment = readSegmentMap(runDir).segments["t5000-35000"];
    expect(segment?.state).toBe("failed");
    expect(segment?.reason).toBe("The clip record is missing its clip reference or downloaded file.");
    expect(segment?.clipId).toBeUndefined();
    expect(segment?.localFile).toBeUndefined();
    expect(clips.createCount()).toBe(0);
  });
});

// #443 CP-6: the final render consumes the media plan, not a local recording.
describe("clip media render (#443 CP-6)", () => {
  /** A media fake that records every ffmpeg run and succeeds. */
  function recordingMedia(durationMs: number | ((file: string) => number) = 40_000): MediaRunner & { runs: string[][] } {
    const runs: string[][] = [];
    const media = {
      runs,
      probe: async (file: string) => ({
        ok: true as const,
        info: {
          durationMs: typeof durationMs === "function" ? durationMs(file) : durationMs,
          width: 1920,
          height: 1080,
          fps: 30,
          hasAudio: true,
          hasVideo: true,
        },
      }),
      run: async (binary: string, args: string[]) => {
        runs.push([binary, ...args]);
        const stderr = args.join(" ").includes("print_format=json")
          ? '{"input_i":"-14.0","input_tp":"-1.0","input_lra":"10.0","input_thresh":"-24.0","target_offset":"0.0"}'
          : "";
        return { ok: true as const, code: 0, stdout: "", stderr };
      },
    };
    return media as unknown as MediaRunner & { runs: string[][] };
  }

  it("cuts the reel from the plan for two picks that share one tile", async () => {
    const root = tempDir();
    const picks = [
      { startSec: 10, endSec: 20 },
      { startSec: 25, endSec: 35 },
    ];
    const { store, manifest } = await writeTwitchRun(root, VOD_SOURCE, picks);
    const media = recordingMedia(45_000);
    const clips = fakeClips();
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    const final = await runner.renderFinal(manifest.runId);
    expect(final.steps.render.status, final.steps.render.detail).toBe("done");

    const runDir = store.dirOf(manifest.runId);
    const tiles = planTiles(picks, 3600, "", "");
    expect(tiles).toHaveLength(1);
    const tileFile = path.join(runDir, "clips", `${tiles[0]?.id}.mp4`);
    // The clips step created the tile once; both picks read it.
    expect(clips.createCount()).toBe(1);

    const cuts = media.runs.filter((args) => args.includes("-ss") && args.includes(tileFile));
    expect(cuts).toHaveLength(2);
    expect(cuts[0]).toEqual(["ffmpeg", ...intermediateArgs(tileFile, 10, 20, path.join(runDir, "reel", "intermediate-0.mp4"))]);
    expect(cuts[1]).toEqual(["ffmpeg", ...intermediateArgs(tileFile, 25, 35, path.join(runDir, "reel", "intermediate-1.mp4"))]);
  });

  it("builds a clip run's previews from the plan instead of failing", async () => {
    const root = tempDir();
    const picks = [
      { startSec: 10, endSec: 20 },
      { startSec: 25, endSec: 35 },
    ];
    const { store, manifest } = await writeTwitchRun(root, VOD_SOURCE, picks);
    const media = recordingMedia(45_000);
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: fakeClips().provider,
      fetchImpl: fakeFetch(),
    });
    const final = await runner.startReview(manifest.runId);
    expect(final.steps.review.status, final.steps.review.detail).toBe("done");

    const runDir = store.dirOf(manifest.runId);
    const tileId = planTiles(picks, 3600, "", "")[0]?.id;
    const tileFile = path.join(runDir, "clips", `${tileId}.mp4`);
    const cuts = media.runs.filter((args) => args.includes("-ss") && args.includes(tileFile));
    expect(cuts).toEqual([
      ["ffmpeg", ...intermediateArgs(tileFile, 10, 20, path.join(runDir, "previews", "preview-0.mp4"))],
      ["ffmpeg", ...intermediateArgs(tileFile, 25, 35, path.join(runDir, "previews", "preview-1.mp4"))],
    ]);
  });

  it("splits a pick spanning a tile boundary into two cuts and concatenates them", async () => {
    const root = tempDir();
    const picks = [{ startSec: 100, endSec: 190 }];
    const { store, manifest } = await writeTwitchRun(root, VOD_SOURCE, picks);
    const tiles = planTiles(picks, 3600, "", "");
    expect(tiles).toHaveLength(2);
    const durationByFile = new Map(tiles.map((tile) => [`${tile.id}.mp4`, tile.durationSec * 1000]));
    const media = recordingMedia((file) => durationByFile.get(path.basename(file)) ?? 40_000);
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: fakeClips().provider,
      fetchImpl: fakeFetch(),
      // Pacing (#443 GAP 1) is not this test's subject; keep it instant.
      delayMs: async () => undefined,
    });
    const final = await runner.renderFinal(manifest.runId);
    expect(final.steps.render.status, final.steps.render.detail).toBe("done");

    const runDir = store.dirOf(manifest.runId);
    const firstFile = path.join(runDir, "clips", `${tiles[0]?.id}.mp4`);
    const secondFile = path.join(runDir, "clips", `${tiles[1]?.id}.mp4`);
    const cuts = media.runs.filter((args) => args.includes("-ss"));
    expect(cuts).toEqual([
      ["ffmpeg", ...intermediateArgs(firstFile, 2, 60, path.join(runDir, "reel", "parts", "pick-0-part-0.mp4"))],
      ["ffmpeg", ...intermediateArgs(secondFile, 12, 44, path.join(runDir, "reel", "parts", "pick-0-part-1.mp4"))],
    ]);
  });

  it("refuses the render with the readiness sentence when a pick's plan is not ready", async () => {
    const root = tempDir();
    const { store, manifest } = await writeTwitchRun(root);
    const media = recordingMedia();
    const clips = fakeClips();
    clips.provider.createClipFromVod = async () => {
      throw new Error("The clip could not be created.");
    };
    const runner = new HighlightsRunner({
      store,
      media,
      whisper: fakeWhisper(),
      settings: () => defaultHighlights(),
      now: () => BASE,
      clips: clips.provider,
      fetchImpl: fakeFetch(),
    });
    const final = await runner.renderFinal(manifest.runId);
    expect(final.steps.render.status).toBe("failed");
    expect(final.steps.render.detail).toMatch(/no clip media yet/i);
    // Nothing was cut for the reel.
    expect(media.runs.some((args) => args.includes("-ss"))).toBe(false);
  });
});
