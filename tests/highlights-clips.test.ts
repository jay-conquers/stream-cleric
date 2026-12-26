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
  CLIPS_MAP_FILE,
  readSegmentMap,
} from "../src/main/highlights/clips";
import { readReview } from "../src/main/highlights/review";
import type { MediaRunner } from "../src/main/highlights/media";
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
      getClipsById: async (ids) => ids.map((id) => clipRow(id, (options.clipState ?? (() => "ready"))(id))),
      getClipDownloads: async ({ clipIds }) => clipIds.map((clipId) => downloadRow(clipId, (options.landscapeUrl ?? (() => "https://downloads.twitch.tv/clip.mp4"))(clipId))),
    },
  };
}

function clipRow(id: string, state: string): HelixClip {
  return { id, vodId: null, durationSec: null, url: null, createdAt: null, viewCount: null, language: null, state };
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
    await expect(service.approve(manifest.runId)).rejects.toThrow(/no clip media/i);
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
});
