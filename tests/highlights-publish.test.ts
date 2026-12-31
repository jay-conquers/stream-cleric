import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildTags,
  buildUploadMetadata,
  findUploadedReel,
  identifyVod,
  readUploadSession,
  twitchVodUrl,
  uploadsProvider,
  UploadRefusalError,
  VOD_DURATION_TOLERANCE_SEC,
  VOD_WINDOW_AFTER_MS,
  VOD_WINDOW_BEFORE_MS,
  YOUTUBE_DESCRIPTION_MAX,
  youtubeWatchUrl,
  type UploadedReelMatch,
  type UploadsProvider,
  type VodIdentification,
} from "../src/main/highlights/upload";
import { YoutubeDataApi, type YoutubeOwnVideo } from "../src/shared/platform/youtube-api";
import { HighlightsService } from "../src/main/highlights/service";
import type { MediaRunner } from "../src/main/highlights/media";
import { emptySteps } from "../src/main/highlights/job-store";
import type { YoutubeUploadClient, YoutubeUploadResult } from "../src/shared/platform/youtube-upload";
import { defaultHighlights, type JobManifest } from "../src/shared/highlights";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import type { HighlightsProposal } from "../src/shared/highlights-proposal";
import type { HighlightsReview } from "../src/shared/highlights-review";
import { HIGHLIGHTS_EXPORT_REEL } from "../src/main/highlights/export";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-publish-"));
  dirs.push(dir);
  return dir;
}

function review(state: HighlightsReview["state"], extra: Partial<HighlightsReview> = {}): HighlightsReview {
  return { version: 1, state, reelTitleLine: "Reel title", vodTitle: "", vodTitleLine: "VOD title", updatedAt: 1, ...extra };
}

function proposal(titles?: string[], picks?: { startSec: number; endSec: number; reason: string }[]): HighlightsProposal {
  return {
    version: 1,
    ...(titles
      ? { titling: { connectionLabel: "Ask", model: "m", createdAt: 1, titles, reelThumbnailLines: ["R"], vodThumbnailLines: ["V"] } }
      : {}),
    ...(picks
      ? { selection: { connectionLabel: "Ask", model: "m", createdAt: 1, picks } }
      : {}),
  };
}

describe("upload metadata assembly", () => {
  it("prefers the chosen VOD title, then falls back from the titling draft to reelTitleLine to source name", () => {
    const sourceName = "stream.mp4";
    const picks = [{ startSec: 10, endSec: 30 }];
    // #914: a chosen VOD title is what the uploaded video is called, and it
    // beats both the draft's first title and the reel thumbnail line.
    const withVodTitle = buildUploadMetadata({
      sourceName,
      review: review("rendered", { vodTitle: "The chosen VOD title" }),
      proposal: proposal(["Drafted title"]),
      picks,
    });
    expect(withVodTitle.title).toBe("The chosen VOD title");
    expect(withVodTitle.title).not.toBe("Reel title");
    const withDraft = buildUploadMetadata({ sourceName, review: review("rendered"), proposal: proposal(["Drafted title"]), picks });
    expect(withDraft.title).toBe("Drafted title");
    const withLine = buildUploadMetadata({ sourceName, review: review("rendered"), proposal: proposal(), picks });
    expect(withLine.title).toBe("Reel title");
    const noTitle = buildUploadMetadata({ sourceName, review: review("rendered", { reelTitleLine: "" }), proposal: proposal(), picks });
    expect(noTitle.title).toBe(sourceName);
  });

  it("writes one description line per pick with its reason, plus the VOD link when known", () => {
    const picks = [
      { startSec: 10, endSec: 30 },
      { startSec: 45, endSec: 70 },
    ];
    const meta = buildUploadMetadata({
      sourceName: "stream.mp4",
      review: review("rendered"),
      proposal: proposal(undefined, [
        { startSec: 10, endSec: 30, reason: "the payoff" },
        { startSec: 45, endSec: 70, reason: "the hype" },
      ]),
      picks,
      vodUrl: "https://www.twitch.tv/videos/123",
    });
    expect(meta.description).toContain("0:10–0:30 — the payoff");
    expect(meta.description).toContain("0:45–1:10 — the hype");
    expect(meta.description).toContain("Full VOD: https://www.twitch.tv/videos/123");
  });

  it("omits the VOD link when unknown", () => {
    const meta = buildUploadMetadata({
      sourceName: "stream.mp4",
      review: review("rendered"),
      proposal: proposal(),
      picks: [{ startSec: 10, endSec: 30 }],
    });
    expect(meta.description).not.toContain("Full VOD");
    expect(meta.categoryId).toBe("20");
  });

  it("caps tags to 100 chars each and 500 chars total, and dedupes title words", () => {
    const long = "word".repeat(30);
    const tags = buildTags(`${long} ${long} word`, "Elden Ring");
    expect(tags[0]?.length).toBeLessThanOrEqual(100);
    expect(tags.join("").length).toBeLessThanOrEqual(500);
    // Deduped: the repeated long word appears once.
    expect(tags.filter((tag) => tag === long.slice(0, 100))).toHaveLength(1);
    expect(tags).toContain("word");
    expect(tags).toContain("Elden Ring");
  });

  it("refuses a title over YouTube's 100-character limit, naming the limit (#829)", () => {
    const title = "x".repeat(101);
    expect(() => buildUploadMetadata({
      sourceName: "stream.mp4",
      review: review("rendered", { reelTitleLine: title }),
      proposal: proposal(),
      picks: [{ startSec: 10, endSec: 30 }],
    })).toThrow(/YouTube titles stop at 100 characters/);
    // Exactly 100 is still publishable.
    const atLimit = buildUploadMetadata({
      sourceName: "stream.mp4",
      review: review("rendered", { reelTitleLine: "y".repeat(100) }),
      proposal: proposal(),
      picks: [{ startSec: 10, endSec: 30 }],
    });
    expect(atLimit.title).toHaveLength(100);
  });

  it("caps a single-source description at the same 5,000 limit as the grouped path (#829)", () => {
    const picks = Array.from({ length: 600 }, (_, index) => ({ startSec: index * 60, endSec: index * 60 + 30 }));
    const meta = buildUploadMetadata({
      sourceName: "stream.mp4",
      review: review("rendered"),
      proposal: proposal(undefined, picks.map((pick) => ({ ...pick, reason: "r".repeat(200) }))),
      picks,
      vodUrl: "https://www.twitch.tv/videos/123",
    });
    expect(meta.description.length).toBeLessThanOrEqual(YOUTUBE_DESCRIPTION_MAX);
    // The link is never dropped by truncation.
    expect(meta.description).toContain("Full VOD: https://www.twitch.tv/videos/123");
  });
});

describe("VOD identification pagination (#826)", () => {
  function ownVideo(index: number, publishedAtMs: number, durationSec = 600): YoutubeOwnVideo {
    return { videoId: `video-${index}`, publishedAtMs, durationSec, title: `Video ${index}` };
  }

  function isoDuration(seconds: number): string {
    return `PT${Math.floor(seconds / 60)}M${seconds % 60}S`;
  }

  /** A channel/playlist/videos fetch that refuses any `/videos?mine=` call, as YouTube does. */
  function uploadsFetch(input: {
    uploadsId: string;
    pages: Record<string, YoutubeOwnVideo[]>;
    seen: { path: string; params: URLSearchParams }[];
  }): typeof fetch {
    const all = Object.values(input.pages).flat();
    return (async (request: RequestInfo | URL) => {
      const url = new URL(String(request));
      input.seen.push({ path: url.pathname, params: url.searchParams });
      if (url.pathname.endsWith("/channels")) {
        return new Response(JSON.stringify({ items: [{ contentDetails: { relatedPlaylists: { uploads: input.uploadsId } } }] }), { status: 200 });
      }
      if (url.pathname.endsWith("/playlistItems")) {
        const token = url.searchParams.get("pageToken") ?? "";
        const items = (input.pages[token] ?? []).map((video) => ({
          snippet: { title: video.title, publishedAt: new Date(video.publishedAtMs).toISOString(), resourceId: { videoId: video.videoId } },
          contentDetails: { videoId: video.videoId, videoPublishedAt: new Date(video.publishedAtMs).toISOString() },
        }));
        return new Response(JSON.stringify({ items, ...(token === "" ? { nextPageToken: "page2" } : {}) }), { status: 200 });
      }
      if (url.pathname.endsWith("/videos")) {
        if (url.searchParams.get("mine") !== null) {
          return new Response(JSON.stringify({ error: { message: "No filter selected. Expected one of: chart, myRating, id" } }), { status: 400 });
        }
        const ids = (url.searchParams.get("id") ?? "").split(",").filter(Boolean);
        const items = ids.map((id) => {
          const video = all.find((row) => row.videoId === id);
          if (!video) return { id };
          return { id, snippet: { publishedAt: new Date(video.publishedAtMs).toISOString(), title: video.title }, contentDetails: { duration: isoDuration(video.durationSec) } };
        });
        return new Response(JSON.stringify({ items }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;
  }

  it("reads the uploads playlist and resolves durations with an explicit id filter", async () => {
    // Newer than the target and well outside its identification window.
    const firstPage = Array.from({ length: 50 }, (_, index) => ownVideo(index, 100_000_000 + index * 1_000));
    const target = ownVideo(60, 1_000_000, 601);
    const seen: { path: string; params: URLSearchParams }[] = [];
    const fetchImpl = uploadsFetch({ uploadsId: "UUdesk", pages: { "": firstPage, page2: [target] }, seen });
    const api = new YoutubeDataApi({ token: async () => "token", fetchImpl });

    const scan = await api.listMyVideos();

    expect(scan.complete).toBe(true);
    expect(scan.videos).toHaveLength(51);
    // Playlist order is preserved (newest first); titles and durations come
    // from the videos call, the publish time from its snippet.
    expect(scan.videos[0]).toEqual({ videoId: "video-0", publishedAtMs: 100_000_000, durationSec: 600, title: "Video 0" });
    expect(scan.videos[50]).toEqual(target);
    const listingCalls = seen.filter((call) => call.path.endsWith("/playlistItems"));
    expect(listingCalls.map((call) => call.params.get("pageToken"))).toEqual([null, "page2"]);
    const videoCalls = seen.filter((call) => call.path.endsWith("/videos"));
    expect(videoCalls.length).toBe(2);
    for (const call of videoCalls) {
      expect(call.params.get("mine")).toBeNull();
      expect(call.params.get("id")).toBeTruthy();
    }
    // The target is older than the whole first page but identification finds it.
    const found = identifyVod({ videos: scan.videos, startMs: target.publishedAtMs, durationSec: target.durationSec });
    expect(found).toEqual({ kind: "identified", videoId: "video-60" });
  });

  it("reports incomplete at the listing page bound when a further page exists", async () => {
    const firstPage = [ownVideo(0, 100_000_000)];
    const seen: { path: string; params: URLSearchParams }[] = [];
    const fetchImpl = uploadsFetch({ uploadsId: "UUdesk", pages: { "": firstPage, page2: [ownVideo(1, 99_000_000)] }, seen });
    const api = new YoutubeDataApi({ token: async () => "token", fetchImpl });

    const scan = await api.listMyVideos({ maxPages: 1 });

    expect(scan.complete).toBe(false);
    expect(scan.videos.map((video) => video.videoId)).toEqual(["video-0"]);
    for (const call of seen.filter((row) => row.path.endsWith("/videos"))) {
      expect(call.params.get("mine")).toBeNull();
    }
  });

  it("distinguishes 'no match in the uploads scanned' from 'beyond the scan limit'", () => {
    const complete = identifyVod({ videos: [], startMs: 1_000, durationSec: 600, scanComplete: true });
    const bounded = identifyVod({ videos: [], startMs: 1_000, durationSec: 600, scanComplete: false });
    expect(complete.kind).toBe("not-identified");
    expect(bounded.kind).toBe("not-identified");
    if (complete.kind !== "not-identified" || bounded.kind !== "not-identified") throw new Error("expected not-identified");
    expect(complete.reason).not.toBe(bounded.reason);
    expect(bounded.reason).toMatch(/beyond the scan limit/);
    expect(bounded.reason).toMatch(/not checked/);
  });
});

describe("uploads provider thumbnail retry (#917)", () => {
  function imageFile(): string {
    const dir = tempDir();
    const file = path.join(dir, "thumb.jpg");
    fs.writeFileSync(file, "image bytes");
    return file;
  }

  function clientWith(setThumbnail: (input: { videoId: string; bytes: Uint8Array; contentType: string }) => Promise<void>): YoutubeUploadClient {
    return { setThumbnail } as unknown as YoutubeUploadClient;
  }

  function provider(setThumbnail: (input: { videoId: string; bytes: Uint8Array; contentType: string }) => Promise<void>, log: (message: string) => void, sleep: (ms: number) => Promise<void>, thumbnailRetryDelaysMs: readonly number[]) {
    return uploadsProvider({
      connected: () => true,
      canUpload: () => true,
      client: () => clientWith(setThumbnail),
      listVideos: async () => ({ videos: [], complete: true }),
      log,
      sleep,
      thumbnailRetryDelaysMs,
    });
  }

  it("retries a processing-race failure, succeeds, and logs every attempt", async () => {
    let calls = 0;
    const setThumbnail = vi.fn(async () => {
      calls += 1;
      if (calls < 3) throw new Error(`processing race ${calls}`);
    });
    const log = vi.fn();
    const sleep = vi.fn(async (_ms: number) => undefined);
    const uploads = provider(setThumbnail, log, sleep, [20, 45, 90]);

    await uploads.setThumbnail({ videoId: "video-1", imagePath: imageFile() });

    expect(setThumbnail).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([20, 45]);
    expect(log).toHaveBeenCalledWith("thumbnail set attempt 1 for video-1 failed: processing race 1");
    expect(log).toHaveBeenCalledWith("thumbnail set attempt 2 for video-1 failed: processing race 2");
    expect(log).toHaveBeenCalledWith("thumbnail set for video-1 succeeded after 3 attempts");
  });

  it("throws the last reason after one initial attempt plus three retries", async () => {
    let calls = 0;
    const setThumbnail = vi.fn(async () => {
      calls += 1;
      throw new Error(`refused ${calls}`);
    });
    const log = vi.fn();
    const sleep = vi.fn(async () => undefined);
    const uploads = provider(setThumbnail, log, sleep, [0, 0, 0]);

    await expect(uploads.setThumbnail({ videoId: "video-2", imagePath: imageFile() })).rejects.toThrow(/refused 4/);

    expect(setThumbnail).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledWith("thumbnail set for video-2 failed after 4 attempts: refused 4");
  });

  it("fails immediately on an unreadable image without calling the client or sleeping", async () => {
    const setThumbnail = vi.fn(async () => undefined);
    const sleep = vi.fn(async () => undefined);
    const uploads = provider(setThumbnail, vi.fn(), sleep, [0, 0, 0]);

    await expect(uploads.setThumbnail({ videoId: "video-3", imagePath: path.join(tempDir(), "missing.jpg") })).rejects.toThrow(/ENOENT|no such file/i);

    expect(setThumbnail).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("VOD identification", () => {
  it("identifies exactly one matching upload and never guesses", () => {
    const startMs = 10_000;
    const durationSec = 600;
    const match = { videoId: "vod-1", publishedAtMs: startMs + 5 * 60_000, durationSec: 605, title: "VOD 1" };
    expect(identifyVod({ videos: [match], startMs, durationSec })).toEqual({ kind: "identified", videoId: "vod-1" });
    // Outside the time window.
    const tooLate = { videoId: "late", publishedAtMs: startMs + durationSec * 1000 + VOD_WINDOW_AFTER_MS + 1, durationSec: 600, title: "Late" };
    expect(identifyVod({ videos: [tooLate], startMs, durationSec }).kind).toBe("not-identified");
    // Outside the duration tolerance.
    const tooLong = { videoId: "long", publishedAtMs: startMs, durationSec: durationSec + VOD_DURATION_TOLERANCE_SEC + 1, title: "Long" };
    expect(identifyVod({ videos: [tooLong], startMs, durationSec }).kind).toBe("not-identified");
    // Two matches → ambiguous.
    const second = { videoId: "vod-2", publishedAtMs: startMs + 5 * 60_000, durationSec: 600, title: "VOD 2" };
    expect(identifyVod({ videos: [match, second], startMs, durationSec }).kind).toBe("not-identified");
    expect(VOD_WINDOW_BEFORE_MS).toBe(15 * 60_000);
    expect(VOD_WINDOW_AFTER_MS).toBe(6 * 60 * 60_000);
  });

  it("excludes one video id from candidacy, so the run's own reel can never match (#791)", () => {
    const startMs = 10_000;
    const durationSec = 600;
    const reel = { videoId: "reel-1", publishedAtMs: startMs + 5 * 60_000, durationSec: 600, title: "The Reel" };
    const vod = { videoId: "vod-9", publishedAtMs: startMs + 6 * 60_000, durationSec: 605, title: "VOD 9" };
    // Both would match on window + duration; the reel is excluded, leaving the VOD.
    expect(identifyVod({ videos: [reel, vod], startMs, durationSec, excludeVideoId: "reel-1" }))
      .toEqual({ kind: "identified", videoId: "vod-9" });
    // The reel as the ONLY candidate is excluded → not-identified, never the reel.
    expect(identifyVod({ videos: [reel], startMs, durationSec, excludeVideoId: "reel-1" }).kind).toBe("not-identified");
    // Without an exclusion the two candidates are ambiguous, exactly as before.
    expect(identifyVod({ videos: [reel, vod], startMs, durationSec }).kind).toBe("not-identified");
  });

  it("builds the twitch and youtube VOD links", () => {
    expect(twitchVodUrl("123")).toBe("https://www.twitch.tv/videos/123");
    expect(youtubeWatchUrl("abc")).toBe("https://www.youtube.com/watch?v=abc");
  });
});

describe("HighlightsService.publishRun", () => {
  function makeRun(reviewJson: HighlightsReview, extra: { uploadSession?: unknown } = {}): { configDir: string; runId: string; runDir: string } {
    const configDir = tempDir();
    const runId = "run-1";
    const runDir = path.join(configDir, "highlights", "runs", runId);
    fs.mkdirSync(runDir, { recursive: true });
    const manifest: JobManifest = {
      version: 3,
      runId,
      sources: [{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 1000 } }],
      createdAt: 1_000,
      updatedAt: 2_000,
      step: "upload",
      steps: emptySteps(),
      heartbeat: 2_000,
      report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
    };
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks: [{ startSec: 10, endSec: 30 }], updatedAt: 1 }));
    fs.writeFileSync(path.join(runDir, "probe.json"), JSON.stringify({ durationMs: 60_000 }));
    fs.writeFileSync(path.join(runDir, "review.json"), JSON.stringify(reviewJson));
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_EXPORT_REEL), "reel");
    fs.mkdirSync(path.join(runDir, "thumbnails"), { recursive: true });
    fs.writeFileSync(path.join(runDir, "thumbnails", "option-a.jpg"), "a");
    fs.writeFileSync(path.join(runDir, "thumbnails", "option-b.jpg"), "b");
    if (extra.uploadSession) {
      fs.writeFileSync(path.join(runDir, "upload.json"), JSON.stringify(extra.uploadSession));
    }
    return { configDir, runId, runDir };
  }

  function provider(overrides: Partial<UploadsProvider> = {}): UploadsProvider {
    return {
      connected: () => true,
      canUpload: () => true,
      uploadFile: async () => ({ ok: true, videoId: "video-1" }),
      setThumbnail: async () => undefined,
      identifyVod: async (): Promise<VodIdentification> => ({ kind: "not-identified", reason: "No upload matches this stream." }),
      findUploadedReel: async (): Promise<UploadedReelMatch> => ({ kind: "none" }),
      ...overrides,
    };
  }

  // The session-expired branch probes the rendered reel through the media
  // runner (BF2-SB1); a test that does not pass a media fake gets an instantly
  // failing probe (duration 0, so reconciliation falls back to the pick-sum),
  // never the real runner, whose tool provisioning can take seconds on a
  // clean machine and blew the Windows CI test budget.
  const noProbeMedia = {
    probe: async () => ({ ok: false as const, error: "probe not available in tests" }),
  } as unknown as MediaRunner;

  function makeService(configDir: string, uploads: UploadsProvider, media?: MediaRunner): HighlightsService {
    return new HighlightsService({ configDir, settings: () => defaultHighlights(), uploads, media: media ?? noProbeMedia });
  }

  it("refuses from every non-rendered state", async () => {
    for (const state of ["draft", "in-review", "approved"] as const) {
      const { configDir, runId } = makeRun(review(state));
      const service = makeService(configDir, provider());
      await expect(service.publishRun(runId)).rejects.toThrow(/Render the reel before publishing\./);
    }
  });

  it("refuses a run that is already published", async () => {
    const { configDir, runId } = makeRun(review("published", { publishedAt: 1, publishedVideoId: "v" }));
    const service = makeService(configDir, provider());
    await expect(service.publishRun(runId)).rejects.toThrow(/already published\./);
  });

  it("refuses with no provider, not connected, and needs-allow", async () => {
    const { configDir, runId } = makeRun(review("rendered"));
    const none = new HighlightsService({ configDir, settings: () => defaultHighlights() });
    await expect(none.publishRun(runId)).rejects.toThrow(/not available in this build\./);

    const notConnected = makeService(configDir, provider({ connected: () => false }));
    await expect(notConnected.publishRun(runId)).rejects.toMatchObject({ kind: "not-connected" });

    const needsAllow = makeService(configDir, provider({ canUpload: () => false }));
    await expect(needsAllow.publishRun(runId)).rejects.toMatchObject({ kind: "needs-allow" });
  });

  it("resumes with the persisted session URI", async () => {
    const session = { version: 1, sessionUri: "https://upload.example/session", totalBytes: 4, updatedAt: 1 };
    const { configDir, runId } = makeRun(review("rendered"), { uploadSession: session });
    const uploadFile = vi.fn<UploadsProvider["uploadFile"]>(async () => ({ ok: true, videoId: "video-1" }));
    const service = makeService(configDir, provider({ uploadFile }));
    await service.publishRun(runId);
    expect(uploadFile).toHaveBeenCalledTimes(1);
    const arg = uploadFile.mock.calls[0][0];
    expect(arg.session).toEqual({ sessionUri: "https://upload.example/session", totalBytes: 4 });
  });

  it("applies rebuilt metadata to a resumed upload after identification succeeds (#827)", async () => {
    // The session was created before identification, so its fingerprint is the
    // metadata without the VOD link. The resumed attempt rebuilds one with it.
    const oldMetadata = buildUploadMetadata({
      sourceName: "stream.mp4",
      review: review("rendered"),
      proposal: proposal(),
      picks: [{ startSec: 10, endSec: 30 }],
    });
    const session = {
      version: 1,
      sessionUri: "https://upload.example/session",
      totalBytes: 4,
      updatedAt: 1,
      title: oldMetadata.title,
      // The pre-identification metadata: different from the rebuilt one.
      metadataFingerprint: "stale-session-fingerprint",
    };
    const { configDir, runId } = makeRun(review("rendered"), { uploadSession: session });
    const uploadFile = vi.fn<UploadsProvider["uploadFile"]>(async () => ({ ok: true, videoId: "video-1" }));
    const updateVideoMetadata = vi.fn(async () => undefined);
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
    const service = makeService(configDir, provider({ uploadFile, updateVideoMetadata, identifyVod }));

    const result = await service.publishRun(runId);

    expect(updateVideoMetadata).toHaveBeenCalledWith(expect.objectContaining({
      videoId: "video-1",
      metadata: expect.objectContaining({ description: expect.stringContaining("Full VOD: https://www.youtube.com/watch?v=vod-9") }),
    }));
    expect(result.metadataNote).toBeUndefined();
    expect(result.review.state).toBe("published");
  });

  it("patches rebuilt metadata when an earlier attempt already recorded the video id (#827)", async () => {
    const session = {
      version: 1,
      sessionUri: "https://upload.example/session",
      totalBytes: 4,
      updatedAt: 1,
      videoId: "video-1",
      title: "Reel title",
      metadataFingerprint: "stale-session-fingerprint",
    };
    const { configDir, runId } = makeRun(review("rendered"), { uploadSession: session });
    const uploadFile = vi.fn<UploadsProvider["uploadFile"]>();
    const updateVideoMetadata = vi.fn(async () => undefined);
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
    const service = makeService(configDir, provider({ uploadFile, updateVideoMetadata, identifyVod }));

    const result = await service.publishRun(runId);

    expect(uploadFile).not.toHaveBeenCalled();
    expect(updateVideoMetadata).toHaveBeenCalledWith(expect.objectContaining({
      videoId: "video-1",
      metadata: expect.objectContaining({ description: expect.stringContaining("Full VOD: https://www.youtube.com/watch?v=vod-9") }),
    }));
    expect(result.review.state).toBe("published");
  });

  it("surfaces a note instead of silently dropping rebuilt metadata when it cannot be applied (#827)", async () => {
    const oldMetadata = buildUploadMetadata({
      sourceName: "stream.mp4",
      review: review("rendered"),
      proposal: proposal(),
      picks: [{ startSec: 10, endSec: 30 }],
    });
    const session = {
      version: 1,
      sessionUri: "https://upload.example/session",
      totalBytes: 4,
      updatedAt: 1,
      title: oldMetadata.title,
      metadataFingerprint: "stale-session-fingerprint",
    };
    const { configDir, runId } = makeRun(review("rendered"), { uploadSession: session });
    const uploadFile = vi.fn<UploadsProvider["uploadFile"]>(async () => ({ ok: true, videoId: "video-1" }));
    // No updateVideoMetadata capability on this provider: the drop is surfaced.
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
    const service = makeService(configDir, provider({ uploadFile, identifyVod }));

    const result = await service.publishRun(runId);

    expect(result.metadataNote).toMatch(/newer title or description was not applied/);
  });

  it("clears an expired session and retries one fresh session", async () => {
    const session = { version: 1, sessionUri: "https://upload.example/expired", totalBytes: 4, updatedAt: 1 };
    const { configDir, runId, runDir } = makeRun(review("rendered"), { uploadSession: session });
    const uploadFile = vi.fn()
      .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" })
      .mockResolvedValueOnce({ ok: true as const, videoId: "video-1" });
    const service = makeService(configDir, provider({ uploadFile }));
    await service.publishRun(runId);
    expect(uploadFile).toHaveBeenCalledTimes(2);
    expect(uploadFile.mock.calls[1][0].session).toBeNull();
    expect(readUploadSession(runDir)).toBeNull();
  });

  it("skips the reel thumbnail when no pick was made", async () => {
    const { configDir, runId } = makeRun(review("rendered"));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ setThumbnail }));
    const result = await service.publishRun(runId);
    expect(setThumbnail).not.toHaveBeenCalled();
    expect(result.review.reelThumbnail).toBe("skipped-no-pick");
  });

  it("sets the VOD thumbnail from the distinct VOD pick, never the reel pick", async () => {
    const { configDir, runId } = makeRun(review("rendered", { chosenThumbnail: "option-a", chosenVodThumbnail: "option-b" }));
    const setThumbnail = vi.fn(async () => undefined);
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
    const service = makeService(configDir, provider({ setThumbnail, identifyVod }));
    const result = await service.publishRun(runId);
    expect(result.review.vodThumbnail).toBe("set");
    expect(result.review.reelThumbnail).toBe("set");
    // The VOD set uses the VOD's own pick file, on the identified VOD id.
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "vod-9", imagePath: expect.stringContaining("option-b.jpg") });
    // The reel set uses the reel pick on the uploaded video id.
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "video-1", imagePath: expect.stringContaining("option-a.jpg") });
  });

  it("sets the VOD thumbnail from the VOD's own pair, not the shared reel file (#912)", async () => {
    const { configDir, runId, runDir } = makeRun(review("rendered", { chosenThumbnail: "option-b", chosenVodThumbnail: "option-a" }));
    fs.writeFileSync(path.join(runDir, "thumbnails", "vod-option-a.jpg"), "vod option bytes");
    const setThumbnail = vi.fn(async () => undefined);
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
    const service = makeService(configDir, provider({ setThumbnail, identifyVod }));

    const result = await service.publishRun(runId);

    expect(result.review.vodThumbnail).toBe("set");
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "vod-9", imagePath: expect.stringContaining("vod-option-a.jpg") });
    expect(setThumbnail).not.toHaveBeenCalledWith({ videoId: "vod-9", imagePath: expect.stringMatching(/[\\/]option-a\.jpg$/) });
  });

  it("records the reel thumbnail failure reason as a note (#917)", async () => {
    const { configDir, runId } = makeRun(review("rendered", { chosenThumbnail: "option-a" }));
    const setThumbnail = vi.fn(async () => {
      throw new Error("reel boom");
    });
    const service = makeService(configDir, provider({ setThumbnail }));

    const result = await service.publishRun(runId);

    expect(result.review.reelThumbnail).toBe("failed");
    expect(result.review.reelThumbnailNote).toContain("reel boom");
  });

  it("skips the VOD thumbnail without a pick, with no set call", async () => {
    const { configDir, runId } = makeRun(review("rendered", { chosenVodThumbnail: undefined }));
    const setThumbnail = vi.fn(async () => undefined);
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
    const service = makeService(configDir, provider({ setThumbnail, identifyVod }));
    const result = await service.publishRun(runId);
    expect(result.review.vodThumbnail).toBe("skipped-no-pick");
    expect(setThumbnail).not.toHaveBeenCalled();
  });

  it("skips the VOD thumbnail with the reason when a pick exists but the VOD is unidentified", async () => {
    const { configDir, runId } = makeRun(review("rendered", { chosenVodThumbnail: "option-a" }));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ setThumbnail }));
    const result = await service.publishRun(runId);
    expect(result.review.vodThumbnail).toBe("skipped-not-identified");
    expect(result.review.vodThumbnailNote).toBe("No upload matches this stream.");
    expect(setThumbnail).not.toHaveBeenCalled();
  });

  it("persists the publish state and ids", async () => {
    const { configDir, runId } = makeRun(review("rendered"));
    const service = makeService(configDir, provider());
    const result = await service.publishRun(runId);
    expect(result.review.state).toBe("published");
    expect(result.review.publishedVideoId).toBe("video-1");
    expect(result.review.publishedAt).toBeTypeOf("number");
  });

  it("surfaces a thumbnail failure after the upload without rolling back the publish", async () => {
    const { configDir, runId } = makeRun(review("rendered", { chosenThumbnail: "option-a" }));
    const setThumbnail = vi.fn(async () => {
      throw new Error("thumbnail boom");
    });
    const service = makeService(configDir, provider({ setThumbnail }));
    const result = await service.publishRun(runId);
    expect(result.review.state).toBe("published");
    expect(result.review.publishedVideoId).toBe("video-1");
    expect(result.thumbnailError).toContain("thumbnail boom");
  });

  it("is a typed refusal error", () => {
    expect(new UploadRefusalError("needs-allow", "msg")).toMatchObject({ kind: "needs-allow" });
  });

  it("refuses a second publish for the same run while one is in flight", async () => {
    const { configDir, runId } = makeRun(review("rendered"));
    let resolveUpload!: (value: YoutubeUploadResult) => void;
    const uploadFile = vi.fn<UploadsProvider["uploadFile"]>(
      () => new Promise<YoutubeUploadResult>((resolve) => { resolveUpload = resolve; }),
    );
    const service = makeService(configDir, provider({ uploadFile }));
    const first = service.publishRun(runId);
    await expect(service.publishRun(runId)).rejects.toThrow(/already publishing\./);
    resolveUpload({ ok: true, videoId: "video-1" });
    await first;
  });

  it("resumes from a recorded video id without uploading again", async () => {
    const record = { version: 1, sessionUri: "https://upload.example/session", totalBytes: 4, updatedAt: 1, videoId: "video-9" };
    const { configDir, runId } = makeRun(review("rendered"), { uploadSession: record });
    const uploadFile = vi.fn<UploadsProvider["uploadFile"]>();
    const service = makeService(configDir, provider({ uploadFile }));
    const result = await service.publishRun(runId);
    expect(uploadFile).not.toHaveBeenCalled();
    expect(result.review.state).toBe("published");
    expect(result.review.publishedVideoId).toBe("video-9");
  });

  it("excludes the recorded reel from VOD identification on resume, identifying the true VOD (#791)", async () => {
    const record = { version: 1, sessionUri: "https://upload.example/session", totalBytes: 4, updatedAt: 1, videoId: "video-1" };
    const { configDir, runId } = makeRun(review("rendered", { chosenVodThumbnail: "option-a" }), { uploadSession: record });
    // The channel's own uploads hold the just-uploaded reel (video-1) and the
    // true VOD (vod-9), both inside the window and duration tolerance.
    const videos = [
      { videoId: "video-1", publishedAtMs: 1_000, durationSec: 60, title: "The Reel" },
      { videoId: "vod-9", publishedAtMs: 61_000, durationSec: 60, title: "VOD 9" },
    ];
    const identifyVodProvider = vi.fn(async (input: { startMs: number; durationSec: number; excludeVideoId?: string }) =>
      identifyVod({ videos, ...input }));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ identifyVod: identifyVodProvider, setThumbnail }));
    const result = await service.publishRun(runId);
    // The reel id is threaded as the exclusion.
    expect(identifyVodProvider).toHaveBeenCalledWith(expect.objectContaining({ excludeVideoId: "video-1" }));
    // The true VOD is identified and its thumbnail set, never the reel.
    expect(result.review.vodThumbnail).toBe("set");
    expect(setThumbnail).toHaveBeenCalledWith({ videoId: "vod-9", imagePath: expect.stringContaining("option-a.jpg") });
  });

  it("does not exclude anything when there is no recorded video id", async () => {
    const { configDir, runId } = makeRun(review("rendered"));
    const identifyVodProvider = vi.fn(async (): Promise<VodIdentification> => ({ kind: "not-identified", reason: "No upload matches this stream." }));
    const service = makeService(configDir, provider({ identifyVod: identifyVodProvider }));
    await service.publishRun(runId);
    expect(identifyVodProvider).toHaveBeenCalledWith({ startMs: 1_000, durationSec: 60 });
  });

  it("persists the publish from a fresh read, preserving a concurrent exportedAt stamp", async () => {
    const { configDir, runId, runDir } = makeRun(review("rendered"));
    let resolveUpload!: (value: YoutubeUploadResult) => void;
    const uploadFile = vi.fn<UploadsProvider["uploadFile"]>(
      () => new Promise<YoutubeUploadResult>((resolve) => { resolveUpload = resolve; }),
    );
    const service = makeService(configDir, provider({ uploadFile }));
    const publishing = service.publishRun(runId);
    await vi.waitFor(() => expect(uploadFile).toHaveBeenCalled());
    // A concurrent export lands while the upload is in flight.
    const reviewPath = path.join(runDir, "review.json");
    fs.writeFileSync(reviewPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(reviewPath, "utf8")), exportedAt: 12345 }));
    resolveUpload({ ok: true, videoId: "video-1" });
    await publishing;
    const saved = JSON.parse(fs.readFileSync(reviewPath, "utf8")) as { state?: string; exportedAt?: number };
    expect(saved.state).toBe("published");
    expect(saved.exportedAt).toBe(12345);
  });

  it("records a reel thumbnail failure as failed, without touching the VOD field", async () => {
    const { configDir, runId } = makeRun(review("rendered", { chosenThumbnail: "option-a" }));
    const setThumbnail = vi.fn(async ({ videoId }: { videoId: string; imagePath: string }) => {
      if (videoId === "video-1") throw new Error("reel boom");
      return undefined;
    });
    const service = makeService(configDir, provider({ setThumbnail }));
    const result = await service.publishRun(runId);
    expect(result.review.reelThumbnail).toBe("failed");
    expect(result.review.vodThumbnail).toBe("skipped-no-pick");
    expect(result.thumbnailError).toContain("reel boom");
  });

  it("records a VOD thumbnail failure as failed with a note, without touching the reel field", async () => {
    const { configDir, runId } = makeRun(review("rendered", { chosenThumbnail: "option-a", chosenVodThumbnail: "option-b" }));
    const setThumbnail = vi.fn(async ({ videoId }: { videoId: string; imagePath: string }) => {
      if (videoId === "vod-9") throw new Error("vod boom");
      return undefined;
    });
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
    const service = makeService(configDir, provider({ setThumbnail, identifyVod }));
    const result = await service.publishRun(runId);
    expect(result.review.reelThumbnail).toBe("set");
    expect(result.review.vodThumbnail).toBe("failed");
    expect(result.review.vodThumbnailNote).toContain("vod boom");
    expect(result.thumbnailError).toContain("vod boom");
  });

  it("records a missing reel thumbnail file as failed, never skipped-no-pick", async () => {
    const { configDir, runId, runDir } = makeRun(review("rendered", { chosenThumbnail: "option-a" }));
    fs.rmSync(path.join(runDir, "thumbnails", "option-a.jpg"));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ setThumbnail }));
    const result = await service.publishRun(runId);
    expect(result.review.reelThumbnail).toBe("failed");
    expect(result.thumbnailError).toContain("missing");
    expect(setThumbnail).not.toHaveBeenCalled();
  });

  it("records a missing VOD thumbnail file as failed with a note, never omitted", async () => {
    const { configDir, runId, runDir } = makeRun(review("rendered", { chosenVodThumbnail: "option-b" }));
    fs.rmSync(path.join(runDir, "thumbnails", "option-b.jpg"));
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
    const setThumbnail = vi.fn(async () => undefined);
    const service = makeService(configDir, provider({ setThumbnail, identifyVod }));
    const result = await service.publishRun(runId);
    expect(result.review.vodThumbnail).toBe("failed");
    expect(result.review.vodThumbnailNote).toContain("missing");
    expect(setThumbnail).not.toHaveBeenCalled();
  });

  it("treats a thrown identifyVod as not-identified and continues the publish", async () => {
    const { configDir, runId } = makeRun(review("rendered", { chosenVodThumbnail: "option-a" }));
    const identifyVod = vi.fn(async (): Promise<VodIdentification> => { throw new Error("list boom"); });
    const service = makeService(configDir, provider({ identifyVod }));
    const result = await service.publishRun(runId);
    expect(result.review.state).toBe("published");
    expect(result.review.vodThumbnail).toBe("skipped-not-identified");
    expect(result.review.vodThumbnailNote).toContain("list boom");
  });

  it("refuses to change the VOD thumbnail pick after the run is published", async () => {
    const { configDir, runId } = makeRun(review("published", { publishedAt: 1, publishedVideoId: "v" }));
    const service = makeService(configDir, provider());
    await expect(service.chooseVodThumbnail(runId, "option-a")).rejects.toThrow(/already published/);
  });

  describe("publish retry reconciliation (#774)", () => {
    const expiredSession = { version: 1, sessionUri: "https://upload.example/expired", totalBytes: 4, updatedAt: 1 };

    it("adopts a matching own upload after session-expired instead of re-uploading", async () => {
      const { configDir, runId } = makeRun(review("rendered"), { uploadSession: expiredSession });
      const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
        .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
      const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "found", videoId: "video-9" }));
      const service = makeService(configDir, provider({ uploadFile, findUploadedReel }));

      const result = await service.publishRun(runId);

      // No fresh upload: the resumed upload was reconciled to the adopted id.
      expect(uploadFile).toHaveBeenCalledTimes(1);
      expect(result.review.state).toBe("published");
      expect(result.review.publishedVideoId).toBe("video-9");
    });

    it("starts a fresh upload when no own upload matches after session-expired", async () => {
      const { configDir, runId } = makeRun(review("rendered"), { uploadSession: expiredSession });
      const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
        .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" })
        .mockResolvedValueOnce({ ok: true as const, videoId: "video-1" });
      const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "none" }));
      const service = makeService(configDir, provider({ uploadFile, findUploadedReel }));

      await service.publishRun(runId);

      expect(uploadFile).toHaveBeenCalledTimes(2);
      expect(uploadFile.mock.calls[1][0].session).toBeNull();
    });

    it("refuses an ambiguous reconciliation without a fresh upload", async () => {
      const { configDir, runId } = makeRun(review("rendered"), { uploadSession: expiredSession });
      const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
        .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
      const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "ambiguous" }));
      const service = makeService(configDir, provider({ uploadFile, findUploadedReel }));

      await expect(service.publishRun(runId)).rejects.toThrow(/previous upload/);
      expect(uploadFile).toHaveBeenCalledTimes(1);
    });

    it("refuses when the reconciliation lookup throws, without a fresh upload", async () => {
      const { configDir, runId } = makeRun(review("rendered"), { uploadSession: expiredSession });
      const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
        .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
      const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => {
        throw new Error("list boom");
      });
      const service = makeService(configDir, provider({ uploadFile, findUploadedReel }));

      await expect(service.publishRun(runId)).rejects.toThrow(/previous upload/);
      expect(uploadFile).toHaveBeenCalledTimes(1);
    });

    describe("send-back SB1 (#774 follow-up)", () => {
      it("probes the rendered reel and reconciles on its true duration when the pick-sum is far off", async () => {
        const { configDir, runId } = makeRun(review("rendered"), { uploadSession: expiredSession });
        const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
          .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
        // The pick-sum is 20 s (one 10–30 pick); the fake probe reports 600 s —
        // more than the 300 s tolerance away. Reconciliation must use the probe.
        const media = {
          probe: async () => ({ ok: true as const, info: { durationMs: 600_000, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true } }),
        } as unknown as MediaRunner;
        const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "found", videoId: "video-9" }));
        const service = makeService(configDir, provider({ uploadFile, findUploadedReel }), media);

        const result = await service.publishRun(runId);

        expect(uploadFile).toHaveBeenCalledTimes(1);
        expect(findUploadedReel).toHaveBeenCalledWith({ title: "Reel title", durationSec: 600, notBeforeMs: 1 });
        expect(result.review.publishedVideoId).toBe("video-9");
      });

      it("falls back to the pick-sum when the reel probe returns 0", async () => {
        const { configDir, runId } = makeRun(review("rendered"), { uploadSession: expiredSession });
        const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
          .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
        const media = {
          probe: async () => ({ ok: true as const, info: { durationMs: 0, width: 1280, height: 720, fps: 30, hasAudio: true, hasVideo: true } }),
        } as unknown as MediaRunner;
        const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "found", videoId: "video-9" }));
        const service = makeService(configDir, provider({ uploadFile, findUploadedReel }), media);

        await service.publishRun(runId);

        // Pick-sum (20 s) survives when the probe yields 0.
        expect(findUploadedReel).toHaveBeenCalledWith({ title: "Reel title", durationSec: 20, notBeforeMs: 1 });
      });

      it("anchors reconciliation on initiation time, not last progress", async () => {
        const session = { version: 1, sessionUri: "https://upload.example/expired", totalBytes: 4, createdAtMs: 1, updatedAt: 1 + 10 * 60_000 };
        const { configDir, runId } = makeRun(review("rendered"), { uploadSession: session });
        const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
          .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
        const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "found", videoId: "video-9" }));
        const service = makeService(configDir, provider({ uploadFile, findUploadedReel }));

        const result = await service.publishRun(runId);

        expect(uploadFile).toHaveBeenCalledTimes(1);
        // The anchor is the initiation time, not the last-progress updatedAt.
        expect(findUploadedReel).toHaveBeenCalledWith(expect.objectContaining({ notBeforeMs: 1 }));
        expect(result.review.publishedVideoId).toBe("video-9");
      });

      it("refuses reconciliation when the record has no usable timestamp, without a fresh upload", async () => {
        const session = { version: 1, sessionUri: "https://upload.example/expired", totalBytes: 4 };
        const { configDir, runId } = makeRun(review("rendered"), { uploadSession: session });
        const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
          .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
        const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "found", videoId: "video-9" }));
        const service = makeService(configDir, provider({ uploadFile, findUploadedReel }));

        await expect(service.publishRun(runId)).rejects.toThrow(/previous upload/);
        expect(uploadFile).toHaveBeenCalledTimes(1);
        expect(findUploadedReel).not.toHaveBeenCalled();
      });

      it("reconciles against the persisted title when the title was re-drafted between attempts", async () => {
        const session = { version: 1, sessionUri: "https://upload.example/expired", totalBytes: 4, updatedAt: 1, title: "Original title" };
        const { configDir, runId } = makeRun(review("rendered", { reelTitleLine: "New title" }), { uploadSession: session });
        const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
          .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
        const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "found", videoId: "video-9" }));
        const service = makeService(configDir, provider({ uploadFile, findUploadedReel }));

        const result = await service.publishRun(runId);

        expect(uploadFile).toHaveBeenCalledTimes(1);
        // The persisted title is preferred over the rebuilt metadata title.
        expect(findUploadedReel).toHaveBeenCalledWith(expect.objectContaining({ title: "Original title" }));
        expect(result.review.publishedVideoId).toBe("video-9");
      });
    });

    describe("send-back: adoption re-identifies the VOD (#791 M1)", () => {
      // The adoption path (session-expired → reconcile → adopt the found reel)
      // produces a video id that was never in the record at publish start, so
      // the pre-upload identification was not excluded. The thumbnail step must
      // re-identify with that id excluded, so the reel is never mistaken for the
      // VOD it was cut from.
      it("sets the VOD thumbnail on the true VOD, never the adopted reel", async () => {
        const { configDir, runId } = makeRun(review("rendered", { chosenVodThumbnail: "option-a" }), { uploadSession: expiredSession });
        const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
          .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
        const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "found", videoId: "video-1" }));
        // The channel list holds the just-adopted reel AND the true VOD, both in
        // window and duration tolerance: without the exclusion the reel alone
        // would "identify" as the VOD.
        const videos = [
          { videoId: "video-1", publishedAtMs: 1_000, durationSec: 60, title: "The Reel" },
          { videoId: "vod-9", publishedAtMs: 61_000, durationSec: 60, title: "VOD 9" },
        ];
        const identifyVodProvider = vi.fn(async (input: { startMs: number; durationSec: number; excludeVideoId?: string }) =>
          identifyVod({ videos, ...input }));
        const setThumbnail = vi.fn(async () => undefined);
        const service = makeService(configDir, provider({ uploadFile, findUploadedReel, identifyVod: identifyVodProvider, setThumbnail }));

        const result = await service.publishRun(runId);

        // The pre-upload identification is unexcluded; the thumbnail
        // identification re-runs excluding the adopted id.
        expect(identifyVodProvider).toHaveBeenCalledWith({ startMs: 1_000, durationSec: 60 });
        expect(identifyVodProvider).toHaveBeenCalledWith({ startMs: 1_000, durationSec: 60, excludeVideoId: "video-1" });
        expect(result.review.vodThumbnail).toBe("set");
        expect(setThumbnail).toHaveBeenCalledWith({ videoId: "vod-9", imagePath: expect.stringContaining("option-a.jpg") });
        expect(setThumbnail).not.toHaveBeenCalledWith(expect.objectContaining({ videoId: "video-1" }));
      });

      it("skips the VOD thumbnail as not-identified when the adopted reel is the only candidate", async () => {
        const { configDir, runId } = makeRun(review("rendered", { chosenVodThumbnail: "option-a" }), { uploadSession: expiredSession });
        const uploadFile = vi.fn<UploadsProvider["uploadFile"]>()
          .mockResolvedValueOnce({ ok: false as const, kind: "session-expired" as const, message: "expired" });
        const findUploadedReel = vi.fn<UploadsProvider["findUploadedReel"]>(async () => ({ kind: "found", videoId: "video-1" }));
        // Only the reel is a candidate: after exclusion, nothing identifies, and
        // the VOD thumbnail is skipped — never set on the reel.
        const videos = [{ videoId: "video-1", publishedAtMs: 1_000, durationSec: 60, title: "The Reel" }];
        const identifyVodProvider = vi.fn(async (input: { startMs: number; durationSec: number; excludeVideoId?: string }) =>
          identifyVod({ videos, ...input }));
        const setThumbnail = vi.fn(async () => undefined);
        const service = makeService(configDir, provider({ uploadFile, findUploadedReel, identifyVod: identifyVodProvider, setThumbnail }));

        const result = await service.publishRun(runId);

        expect(result.review.vodThumbnail).toBe("skipped-not-identified");
        expect(setThumbnail).not.toHaveBeenCalled();
      });
    });

    describe("VOD title applied to the source VOD (#914 follow-up)", () => {
      const sourceSnippet = {
        title: "The stream's original title — Part 24",
        description: "Original description with links",
        tags: ["kingdom come", "part 24"],
        categoryId: "20",
      };

      it("writes only the title to the identified VOD, preserving description, tags, and category", async () => {
        const { configDir, runId } = makeRun(review("rendered", { vodTitle: "He Beat Me With Three Arrows in Him" }));
        const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
        const getVideoMetadata = vi.fn(async () => sourceSnippet);
        const updateVideoMetadata = vi.fn(async () => undefined);
        const service = makeService(configDir, provider({ identifyVod, getVideoMetadata, updateVideoMetadata }));

        const result = await service.publishRun(runId);

        expect(getVideoMetadata).toHaveBeenCalledWith({ videoId: "vod-9" });
        expect(updateVideoMetadata).toHaveBeenCalledTimes(1);
        expect(updateVideoMetadata).toHaveBeenCalledWith({
          videoId: "vod-9",
          metadata: {
            title: "He Beat Me With Three Arrows in Him",
            description: "Original description with links",
            tags: ["kingdom come", "part 24"],
            categoryId: "20",
          },
        });
        expect(result.vodTitle).toBe("set");
        expect(result.vodTitleNote).toBeUndefined();
        expect(result.review.state).toBe("published");
      });

      it("makes no title metadata call when no VOD title was chosen", async () => {
        const { configDir, runId } = makeRun(review("rendered"));
        const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
        const getVideoMetadata = vi.fn(async () => sourceSnippet);
        const updateVideoMetadata = vi.fn(async () => undefined);
        const service = makeService(configDir, provider({ identifyVod, getVideoMetadata, updateVideoMetadata }));

        const result = await service.publishRun(runId);

        expect(getVideoMetadata).not.toHaveBeenCalled();
        expect(updateVideoMetadata).not.toHaveBeenCalled();
        expect(result.vodTitle).toBe("skipped-no-title");
        expect(result.review.state).toBe("published");
      });

      it("skips with the identification reason when no VOD is identified, without aborting the publish", async () => {
        const { configDir, runId } = makeRun(review("rendered", { vodTitle: "A new VOD title" }));
        const getVideoMetadata = vi.fn(async () => sourceSnippet);
        const updateVideoMetadata = vi.fn(async () => undefined);
        const service = makeService(configDir, provider({ getVideoMetadata, updateVideoMetadata }));

        const result = await service.publishRun(runId);

        expect(getVideoMetadata).not.toHaveBeenCalled();
        expect(updateVideoMetadata).not.toHaveBeenCalled();
        expect(result.vodTitle).toBe("skipped-not-identified");
        expect(result.vodTitleNote).toBe("No upload matches this stream.");
        expect(result.review.state).toBe("published");
      });

      it("surfaces a failed title update without aborting the publish", async () => {
        const { configDir, runId } = makeRun(review("rendered", { vodTitle: "A new VOD title" }));
        const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
        const getVideoMetadata = vi.fn(async () => sourceSnippet);
        const updateVideoMetadata = vi.fn(async () => {
          throw new Error("quota exceeded");
        });
        const service = makeService(configDir, provider({ identifyVod, getVideoMetadata, updateVideoMetadata }));

        const result = await service.publishRun(runId);

        expect(result.vodTitle).toBe("failed");
        expect(result.vodTitleNote).toContain("quota exceeded");
        expect(result.review.state).toBe("published");
        expect(result.review.publishedVideoId).toBe("video-1");
      });

      it("does not write when the VOD already has the chosen title", async () => {
        const { configDir, runId } = makeRun(review("rendered", { vodTitle: "Same title" }));
        const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
        const getVideoMetadata = vi.fn(async () => ({ ...sourceSnippet, title: "Same title" }));
        const updateVideoMetadata = vi.fn(async () => undefined);
        const service = makeService(configDir, provider({ identifyVod, getVideoMetadata, updateVideoMetadata }));

        const result = await service.publishRun(runId);

        expect(getVideoMetadata).toHaveBeenCalledTimes(1);
        expect(updateVideoMetadata).not.toHaveBeenCalled();
        expect(result.vodTitle).toBe("skipped-unchanged");
        expect(result.review.vodTitleOutcome).toBe("skipped-unchanged");
      });

      it("binds the VOD title read and write to the publish identity guard (#866)", async () => {
        const { configDir, runId } = makeRun(review("rendered", { vodTitle: "A new VOD title" }));
        const guard = { channelId: "channel-1", canUpload: true };
        const identifyVod = vi.fn(async (): Promise<VodIdentification> => ({ kind: "identified", videoId: "vod-9" }));
        const getVideoMetadata = vi.fn(async () => sourceSnippet);
        const updateVideoMetadata = vi.fn(async () => undefined);
        const service = makeService(configDir, provider({ identifyVod, getVideoMetadata, updateVideoMetadata, publishGuard: () => guard }));

        await service.publishRun(runId);

        expect(getVideoMetadata).toHaveBeenCalledWith({ videoId: "vod-9", guard });
        expect(updateVideoMetadata).toHaveBeenCalledWith(expect.objectContaining({ videoId: "vod-9", guard }));
      });
    });
  });
});

describe("upload reconciliation matching (#774)", () => {
  it("matches exactly one own upload by title, duration, and publish time", () => {
    const title = "The Reel";
    const match = { videoId: "reel-1", publishedAtMs: 1_000_000, durationSec: 120, title };
    // Exact title + duration within tolerance + published at/after the anchor.
    expect(findUploadedReel({ videos: [match], title, durationSec: 120, notBeforeMs: 500_000 })).toEqual({ kind: "found", videoId: "reel-1" });
    // Wrong title.
    const wrongTitle = { ...match, videoId: "other", title: "Different" };
    expect(findUploadedReel({ videos: [wrongTitle], title, durationSec: 120, notBeforeMs: 0 }).kind).toBe("none");
    // Duration outside the tolerance.
    const wrongDuration = { ...match, videoId: "long", durationSec: 120 + VOD_DURATION_TOLERANCE_SEC + 1 };
    expect(findUploadedReel({ videos: [wrongDuration], title, durationSec: 120, notBeforeMs: 0 }).kind).toBe("none");
    // Published before the anchor minus the clock slack.
    const tooEarly = { ...match, videoId: "early", publishedAtMs: 100_000 };
    expect(findUploadedReel({ videos: [tooEarly], title, durationSec: 120, notBeforeMs: 500_000 }).kind).toBe("none");
    // Two matches → ambiguous.
    const second = { ...match, videoId: "reel-2" };
    expect(findUploadedReel({ videos: [match, second], title, durationSec: 120, notBeforeMs: 0 }).kind).toBe("ambiguous");
  });
});
