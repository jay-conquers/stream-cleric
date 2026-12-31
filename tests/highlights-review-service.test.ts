import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import { HIGHLIGHTS_PROPOSAL_FILE } from "../src/shared/highlights-proposal";
import { HIGHLIGHTS_REVIEW_FILE } from "../src/shared/highlights-review";
import { CLIPS_MAP_FILE } from "../src/main/highlights/clips";
import { defaultHighlights, type JobManifest } from "../src/shared/highlights";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-review-"));
  dirs.push(dir);
  return dir;
}

function fakeMedia(): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs: 60_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async (_binary: string, args: string[]) => {
      const out = args[args.length - 1];
      if (typeof out === "string" && (out.endsWith(".mp4") || out.endsWith(".jpg"))) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, "fake");
      }
      if (args.join(" ").includes("print_format=json")) {
        return { ok: true as const, code: 0, stdout: "", stderr: '{ "input_i":"-14.0","input_tp":"-1.0","input_lra":"11.0","input_thresh":"-24.0","target_offset":"0.0" }' };
      }
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return { transcribe: async () => ({ ok: true as const, segments: [] }) } as unknown as WhisperHelper;
}

/** A finished run with one pick, laid down on disk so the service can read it. */
function makeRun(): { configDir: string; runId: string } {
  const configDir = tempDir();
  const runId = "run-1";
  const runDir = path.join(configDir, "highlights", "runs", runId);
  fs.mkdirSync(runDir, { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources: [{ key: "s1", source: { kind: "file", path: "/recordings/stream.mp4", startMs: 0 } }],
    createdAt: 1_000,
    updatedAt: 2_000,
    step: "shortlist",
    steps: { ...emptySteps(), source: { status: "done" }, transcribe: { status: "done" }, scan: { status: "done" }, shortlist: { status: "done" } },
    heartbeat: 2_000,
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: 2_000 },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  fs.writeFileSync(
    path.join(runDir, HIGHLIGHTS_SELECTION_FILE),
    JSON.stringify({ version: 1, picks: [{ startSec: 10, endSec: 30 }], updatedAt: 2_000 }),
  );
  fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({ candidates: [{ startSec: 10, endSec: 30, score: 0.8, reasons: { loudness: 0.8, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] }] }));
  return { configDir, runId };
}

function makeService(configDir: string, media: MediaRunner = fakeMedia()): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => defaultHighlights(),
    media,
    whisper: fakeWhisper(),
  });
}

describe("highlights approval gating", () => {
  it("starts in draft and refuses a final render from draft", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    expect(service.getReview(runId).state).toBe("draft");
    await expect(service.renderFinal(runId)).rejects.toThrow(/approve/i);
  });

  it("moves draft → in-review on startReview, and refuses render from in-review", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    const reviewed = await service.startReview(runId);
    expect(reviewed.state).toBe("in-review");
    expect(reviewed.previews).toEqual(["preview-0.mp4"]);
    await expect(service.renderFinal(runId)).rejects.toThrow(/approve/i);
  });

  it("refuses an approve before review", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    await expect(service.approve(runId)).rejects.toThrow();
  });

  it("renders exactly once: approve → rendered, then approve and render both refuse", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    await service.startReview(runId);
    const rendered = await service.approve(runId);
    expect(rendered.state).toBe("rendered");
    expect(rendered.outputs?.reel).toContain("reel.mp4");
    // Double approve cannot double-render.
    await expect(service.approve(runId)).rejects.toThrow();
    await expect(service.renderFinal(runId)).rejects.toThrow(/already rendered/i);
  });

  it("reject returns in-review to draft", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    await service.startReview(runId);
    const rejected = await service.reject(runId);
    expect(rejected.state).toBe("draft");
  });

  it("refuses review with no picks", async () => {
    const { configDir, runId } = makeRun();
    fs.writeFileSync(path.join(configDir, "highlights", "runs", runId, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks: [], updatedAt: 1 }));
    const service = makeService(configDir);
    await expect(service.startReview(runId)).rejects.toThrow(/pick/i);
  });
});

describe("highlights run lifecycle", () => {
  it("discards a terminal run and removes its directory", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    const runDir = path.join(configDir, "highlights", "runs", runId);

    await service.discardRun(runId);

    expect(fs.existsSync(runDir)).toBe(false);
    expect(service.listRuns()).toEqual([]);
  });

  it("refuses to discard a running run", async () => {
    const { configDir, runId } = makeRun();
    const runDir = path.join(configDir, "highlights", "runs", runId);
    const manifest = JSON.parse(fs.readFileSync(path.join(runDir, "job.json"), "utf8")) as Record<string, unknown>;
    delete manifest.report;
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    const service = makeService(configDir);

    await expect(service.discardRun(runId)).rejects.toThrow(/cancel/i);
    expect(fs.existsSync(runDir)).toBe(true);
  });

  it("refuses to discard an unknown run", async () => {
    const { configDir } = makeRun();
    const service = makeService(configDir);
    await expect(service.discardRun("missing")).rejects.toThrow("That run could not be found.");
  });
});

describe("highlights thumbnail line rule", () => {
  it("refuses generation when the reel and VOD lines are equal after folding", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    await expect(service.generateThumbnails(runId, { reelTitleLine: " Big  Moment ", vodTitleLine: "big moment" })).rejects.toThrow(/must be different/i);
  });

  it("generates both options for distinct lines and persists the lines", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    const view = await service.generateThumbnails(runId, { reelTitleLine: "Big moment", vodTitleLine: "Full VOD" });
    expect(view.thumbnails["option-a"]).toContain("option-a.jpg");
    expect(view.thumbnails["option-b"]).toContain("option-b.jpg");
    const again = service.getReview(runId);
    expect(again.reelTitleLine).toBe("Big moment");
    expect(again.vodTitleLine).toBe("Full VOD");
  });

  it("persists the VOD title and thumbnail line independently (#914)", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    const view = await service.generateThumbnails(runId, {
      reelTitleLine: "Reel line",
      vodTitleLine: "Thumbnail line",
      vodTitle: "Published title",
    });
    expect(view.reelTitleLine).toBe("Reel line");
    expect(view.vodTitleLine).toBe("Thumbnail line");
    expect(view.vodTitle).toBe("Published title");
    const again = service.getReview(runId);
    expect(again.vodTitleLine).toBe("Thumbnail line");
    expect(again.vodTitle).toBe("Published title");
  });

  it("renders the thumbnail line on the generated thumbnails, never the VOD title (#914)", async () => {
    const { configDir, runId } = makeRun();
    const base = fakeMedia();
    const runs: string[][] = [];
    const media = {
      probe: base.probe,
      run: async (binary: "ffmpeg" | "ffprobe", args: string[]) => {
        runs.push(args);
        return base.run(binary, args);
      },
    } as MediaRunner;
    const service = makeService(configDir, media);

    await service.generateThumbnails(runId, {
      reelTitleLine: "Reel line",
      vodTitleLine: "Thumbnail line",
      vodTitle: "Published title",
    });

    const drawtext = runs
      .filter((args) => args.some((arg) => arg.includes("drawtext")))
      .map((args) => args.join(" "))
      .join("\n");
    expect(drawtext).toContain("Thumbnail line");
    expect(drawtext).not.toContain("Published title");
  });

  it("renders each VOD option from vodTitleLine even when the VOD title differs (#914)", async () => {
    const { configDir, runId } = makeRun();
    const runDir = path.join(configDir, "highlights", "runs", runId);
    const picks = [
      { startSec: 10, endSec: 30 },
      { startSec: 50, endSec: 70 },
      { startSec: 90, endSec: 110 },
      { startSec: 130, endSec: 150 },
    ];
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks, updatedAt: 2 }));
    fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({
      candidates: picks.map((pick, index) => ({ ...pick, score: 0.9 - index * 0.2 })),
    }));
    const base = fakeMedia();
    const runs: string[][] = [];
    const media = {
      probe: base.probe,
      run: async (binary: "ffmpeg" | "ffprobe", args: string[]) => {
        runs.push(args);
        return base.run(binary, args);
      },
    } as MediaRunner;
    const service = makeService(configDir, media);

    await service.generateThumbnails(runId, {
      reelTitleLine: "Reel line",
      vodTitleLine: "Thumbnail line",
      vodTitle: "Published title",
    });

    const vodRuns = runs.filter((args) => {
      const output = args[args.length - 1];
      return typeof output === "string" && /vod-option-[ab]\.jpg$/.test(output);
    });
    expect(vodRuns).toHaveLength(2);
    const vodDrawtext = vodRuns.map((args) => args.join(" ")).join("\n");
    expect(vodDrawtext).toContain("Thumbnail line");
    expect(vodDrawtext).not.toContain("Published title");
  });

  it("persists the chosen option", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    await service.generateThumbnails(runId, { reelTitleLine: "A", vodTitleLine: "B" });
    const chosen = await service.chooseThumbnail(runId, "option-a");
    expect(chosen.chosenThumbnail).toBe("option-a");
    expect(service.getReview(runId).chosenThumbnail).toBe("option-a");
  });

  it("renders a distinct VOD pair from four frames, with no shortfall note (#912)", async () => {
    const { configDir, runId } = makeRun();
    const runDir = path.join(configDir, "highlights", "runs", runId);
    const picks = [
      { startSec: 10, endSec: 30 },
      { startSec: 50, endSec: 70 },
      { startSec: 90, endSec: 110 },
      { startSec: 130, endSec: 150 },
    ];
    fs.writeFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), JSON.stringify({ version: 1, picks, updatedAt: 2 }));
    fs.writeFileSync(path.join(runDir, "candidates.json"), JSON.stringify({
      candidates: [
        { startSec: 10, endSec: 30, score: 0.3 },
        { startSec: 50, endSec: 70, score: 0.9 },
        { startSec: 90, endSec: 110, score: 0.5 },
        { startSec: 130, endSec: 150, score: 0.1 },
      ],
    }));
    const seek: Record<string, string> = {};
    const media = {
      probe: async () => ({ ok: true as const, info: { durationMs: 60_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true } }),
      run: async (_binary: string, args: string[]) => {
        const out = args[args.length - 1];
        if (typeof out === "string" && out.endsWith(".jpg")) {
          const at = args.indexOf("-ss");
          seek[path.basename(out)] = at >= 0 ? args[at + 1] ?? "" : "";
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, "fake");
        }
        return { ok: true as const, code: 0, stdout: "", stderr: "" };
      },
    } as unknown as MediaRunner;
    const service = new HighlightsService({ configDir, settings: () => defaultHighlights(), media });

    const view = await service.generateThumbnails(runId, { reelTitleLine: "Reel", vodTitleLine: "VOD" });

    for (const name of ["option-a.jpg", "option-b.jpg", "vod-option-a.jpg", "vod-option-b.jpg"]) {
      expect(fs.existsSync(path.join(runDir, "thumbnails", name)), name).toBe(true);
    }
    // Reel: a = first midpoint 20, b = best score 60. VOD: c = 100, d = 140.
    expect(seek["option-a.jpg"]).toBe("20.000");
    expect(seek["option-b.jpg"]).toBe("60.000");
    expect(seek["vod-option-a.jpg"]).toBe("100.000");
    expect(seek["vod-option-b.jpg"]).toBe("140.000");
    expect(view.vodThumbnailOptions?.["option-a"]).toContain("vod-option-a.jpg");
    expect(view.vodThumbnailOptions?.["option-b"]).toContain("vod-option-b.jpg");
    expect(view.thumbnailOptionsNote).toBeNull();
  });

  it("records an honest shortfall when a run cannot offer two VOD options (#912)", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);

    const view = await service.generateThumbnails(runId, { reelTitleLine: "Reel", vodTitleLine: "VOD" });

    expect(view.thumbnailOptionsNote).toContain("did not have enough distinct frames");
    expect(view.vodThumbnailOptions).toEqual({ "option-a": null, "option-b": null });
    expect(fs.existsSync(path.join(configDir, "highlights", "runs", runId, "thumbnails", "vod-option-a.jpg"))).toBe(false);
  });

  it("accepts a VOD pick on a pre-change run whose options are only the shared pair (#912 send-back)", async () => {
    const { configDir, runId } = makeRun();
    const thumbnails = path.join(configDir, "highlights", "runs", runId, "thumbnails");
    fs.mkdirSync(thumbnails, { recursive: true });
    for (const name of ["option-a.jpg", "option-b.jpg"]) fs.writeFileSync(path.join(thumbnails, name), "fake");
    const service = makeService(configDir);

    expect(fs.existsSync(path.join(thumbnails, "vod-option-a.jpg"))).toBe(false);
    const view = await service.chooseVodThumbnail(runId, "option-a");

    expect(view.chosenVodThumbnail).toBe("option-a");
    expect(service.getReview(runId).chosenVodThumbnail).toBe("option-a");
  });

  it("still refuses a VOD pick when a post-change shortfall run has no vod files (#912 send-back)", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    const generated = await service.generateThumbnails(runId, { reelTitleLine: "Reel", vodTitleLine: "VOD" });
    expect(generated.thumbnailOptionsNote).toContain("did not have enough distinct frames");

    await expect(service.chooseVodThumbnail(runId, "option-a")).rejects.toThrow("The VOD thumbnail options have not been generated");
  });
});

describe("published is terminal for picks and thumbnails (#793)", () => {
  function reviewPath(configDir: string, runId: string): string {
    return path.join(configDir, "highlights", "runs", runId, HIGHLIGHTS_REVIEW_FILE);
  }

  function writeState(configDir: string, runId: string, state: "approved" | "rendered" | "published"): void {
    fs.writeFileSync(
      reviewPath(configDir, runId),
      JSON.stringify({ version: 1, state, reelTitleLine: "Reel", vodTitleLine: "VOD", updatedAt: 1, chosenThumbnail: "option-a" }),
    );
  }

  it("refuses to change the reel thumbnail pick on a published run, leaving the pick untouched", async () => {
    const { configDir, runId } = makeRun();
    writeState(configDir, runId, "published");
    const service = makeService(configDir);

    await expect(service.chooseThumbnail(runId, "option-b")).rejects.toThrow(/already published/);
    expect(service.getReview(runId).chosenThumbnail).toBe("option-a");
  });

  it("refuses a selection on a published run, naming the state", async () => {
    const { configDir, runId } = makeRun();
    writeState(configDir, runId, "published");
    const service = makeService(configDir);

    expect(() => service.saveSelection(runId, [{ startSec: 20, endSec: 40 }])).toThrow(/published/);
  });

  it("still changes the reel thumbnail pick on a rendered run", async () => {
    const { configDir, runId } = makeRun();
    writeState(configDir, runId, "rendered");
    const service = makeService(configDir);

    const view = await service.chooseThumbnail(runId, "option-b");
    expect(view.chosenThumbnail).toBe("option-b");
    expect(service.getReview(runId).chosenThumbnail).toBe("option-b");
  });

  it("refuses a selection proposal on a published run, leaving selection.json untouched", async () => {
    const { configDir, runId } = makeRun();
    writeState(configDir, runId, "published");
    const service = makeService(configDir);
    const runDir = path.join(configDir, "highlights", "runs", runId);
    const before = fs.readFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), "utf8");

    await expect(service.proposeSelection(runId)).rejects.toThrow(/picks can no longer be changed/);
    expect(fs.readFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), "utf8")).toBe(before);
    expect(fs.existsSync(path.join(runDir, HIGHLIGHTS_PROPOSAL_FILE))).toBe(false);
  });

  it("refuses a selection proposal on a rendered run", async () => {
    const { configDir, runId } = makeRun();
    writeState(configDir, runId, "rendered");
    const service = makeService(configDir);
    const runDir = path.join(configDir, "highlights", "runs", runId);
    const before = fs.readFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), "utf8");

    await expect(service.proposeSelection(runId)).rejects.toThrow(/picks can no longer be changed/);
    expect(fs.readFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), "utf8")).toBe(before);
  });

  it("refuses a selection proposal on an approved run", async () => {
    const { configDir, runId } = makeRun();
    writeState(configDir, runId, "approved");
    const service = makeService(configDir);
    const runDir = path.join(configDir, "highlights", "runs", runId);
    const before = fs.readFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), "utf8");

    await expect(service.proposeSelection(runId)).rejects.toThrow(/picks can no longer be changed/);
    expect(fs.readFileSync(path.join(runDir, HIGHLIGHTS_SELECTION_FILE), "utf8")).toBe(before);
  });

  it("refuses a titling draft on an approved run", async () => {
    const { configDir, runId } = makeRun();
    writeState(configDir, runId, "approved");
    const service = makeService(configDir);
    const runDir = path.join(configDir, "highlights", "runs", runId);

    await expect(service.draftTitles(runId)).rejects.toThrow(/Titles can no longer be drafted/);
    expect(fs.existsSync(path.join(runDir, HIGHLIGHTS_PROPOSAL_FILE))).toBe(false);
  });

  it("refuses a titling draft on a published run, leaving the proposal file unchanged", async () => {
    const { configDir, runId } = makeRun();
    writeState(configDir, runId, "published");
    const service = makeService(configDir);
    const runDir = path.join(configDir, "highlights", "runs", runId);

    await expect(service.draftTitles(runId)).rejects.toThrow(/Titles can no longer be drafted/);
    expect(fs.existsSync(path.join(runDir, HIGHLIGHTS_PROPOSAL_FILE))).toBe(false);
  });

  it("refuses a titling draft on a rendered run", async () => {
    const { configDir, runId } = makeRun();
    writeState(configDir, runId, "rendered");
    const service = makeService(configDir);
    const runDir = path.join(configDir, "highlights", "runs", runId);

    await expect(service.draftTitles(runId)).rejects.toThrow(/Titles can no longer be drafted/);
    expect(fs.existsSync(path.join(runDir, HIGHLIGHTS_PROPOSAL_FILE))).toBe(false);
  });
});

describe("created clip links (#443 GAP 2)", () => {
  const BASE = Date.parse("2026-12-25T12:00:00Z");

  /** A twitch-vod run whose one pick has a created (ready) clip in its segment map. */
  function makeVodRun(clipUrl?: string): { configDir: string; runId: string } {
    const { configDir, runId } = makeRun();
    const runDir = path.join(configDir, "highlights", "runs", runId);
    const manifest = JSON.parse(fs.readFileSync(path.join(runDir, "job.json"), "utf8")) as JobManifest;
    const source = {
      kind: "twitch-vod" as const,
      vodId: "vod-1",
      broadcasterId: "broadcaster-123",
      sessionStartedAtMs: BASE,
      vodCreatedAtMs: BASE,
      vodDurationSec: 3600,
      mutedSegments: null,
      title: "Past Broadcast",
    };
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify({ ...manifest, sources: [{ key: "s1", source }] }));
    fs.writeFileSync(
      path.join(runDir, HIGHLIGHTS_SELECTION_FILE),
      JSON.stringify({ version: 1, picks: [{ startSec: 10, endSec: 30 }], updatedAt: 2_000 }),
    );
    fs.writeFileSync(path.join(runDir, CLIPS_MAP_FILE), JSON.stringify({
      version: 1,
      segments: {
        "t5000-35000": {
          state: "ready",
          clipId: "clip-1",
          localFile: path.join(runDir, "clips", "t5000-35000.mp4"),
          ...(clipUrl ? { url: clipUrl } : {}),
        },
      },
    }));
    return { configDir, runId };
  }

  it("shows a completed VOD run's created clips with their title, range, and public page", () => {
    const { configDir, runId } = makeVodRun("https://clips.twitch.tv/clip-1");
    const view = makeService(configDir).getReview(runId);
    expect(view.createdClips).toEqual([
      {
        url: "https://clips.twitch.tv/clip-1",
        title: expect.stringContaining("Past Broadcast highlight"),
        startSec: 5,
        endSec: 35,
      },
    ]);
  });

  it("falls back to the canonical page for a record written before the URL field existed", () => {
    const { configDir, runId } = makeVodRun();
    const view = makeService(configDir).getReview(runId);
    expect(view.createdClips?.[0]?.url).toBe("https://clips.twitch.tv/clip-1");
  });

  it("never surfaces a download URL persisted under the public URL field", () => {
    const { configDir, runId } = makeVodRun("https://downloads.twitch.tv/signed/clip.mp4?token=secret");
    const view = makeService(configDir).getReview(runId);
    expect(view.createdClips?.[0]?.url).toBe("https://clips.twitch.tv/clip-1");
  });
});
