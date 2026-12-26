import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import { HIGHLIGHTS_REVIEW_FILE } from "../src/shared/highlights-review";
import { defaultHighlights, type JobManifest } from "../src/shared/highlights";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];

const APPROVED_REEL = "Approved Reel";
const APPROVED_VOD = "Approved VOD";
const HOSTILE_REEL = "HOSTILE REPLACEMENT";
const HOSTILE_VOD = "UNAPPROVED LINE";

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-thumbnail-gate-"));
  dirs.push(dir);
  return dir;
}

/**
 * The fake media writes each artifact's own recipe into it, so a second
 * generation with different title lines is visibly different on disk. That is
 * what makes the "untouched" assertion meaningful: a rewrite cannot hide
 * behind identical fixture bytes.
 */
function fakeMedia(): MediaRunner {
  return {
    probe: async () => ({
      ok: true as const,
      info: { durationMs: 60_000, width: 1920, height: 1080, fps: 30, hasAudio: true, hasVideo: true },
    }),
    run: async (_binary: string, args: string[]) => {
      const out = args[args.length - 1];
      if (typeof out === "string" && out.endsWith(".jpg")) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, `thumbnail:${args.join(" ")}`);
      } else if (typeof out === "string" && out.endsWith(".mp4")) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, "video-bytes");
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

/** A run with one pick, ready for review or thumbnail generation. */
function makeRun(): { configDir: string; runId: string; runDir: string } {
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
  return { configDir, runId, runDir };
}

function makeService(configDir: string): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => defaultHighlights(),
    media: fakeMedia(),
    whisper: fakeWhisper(),
  });
}

/**
 * Drive the run the way the streamer does: choose the approved lines and
 * thumbnail in draft, start the review, then approve. `approve` writes the
 * `approved` state before the final render; for the `approved` fixture the
 * render is left incomplete by writing that state back, which is exactly the
 * durable state a failed render leaves behind.
 */
async function driveTo(service: HighlightsService, runDir: string, state: "rendered" | "approved"): Promise<void> {
  const runId = "run-1";
  await service.generateThumbnails(runId, { reelTitleLine: APPROVED_REEL, vodTitleLine: APPROVED_VOD });
  await service.chooseThumbnail(runId, "option-a");
  await service.startReview(runId);
  if (state === "rendered") {
    expect((await service.approve(runId)).state).toBe("rendered");
    return;
  }
  const reviewPath = path.join(runDir, HIGHLIGHTS_REVIEW_FILE);
  const review = JSON.parse(fs.readFileSync(reviewPath, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(reviewPath, JSON.stringify({ ...review, state: "approved" }));
}

function snapshot(runDir: string): { review: Buffer; optionA: Buffer; optionB: Buffer } {
  return {
    review: fs.readFileSync(path.join(runDir, HIGHLIGHTS_REVIEW_FILE)),
    optionA: fs.readFileSync(path.join(runDir, "thumbnails", "option-a.jpg")),
    optionB: fs.readFileSync(path.join(runDir, "thumbnails", "option-b.jpg")),
  };
}

function expectApprovedArtifactUntouched(service: HighlightsService, runId: string, state: "rendered" | "approved"): void {
  const review = service.getReview(runId);
  expect(review.state).toBe(state);
  expect(review.reelTitleLine).toBe(APPROVED_REEL);
  expect(review.vodTitleLine).toBe(APPROVED_VOD);
  expect(review.chosenThumbnail).toBe("option-a");
}

describe("highlights thumbnail generation freezes at approval (#611)", () => {
  it("refuses a second generate once the run is rendered, leaving the approved artifact untouched", async () => {
    const { configDir, runId, runDir } = makeRun();
    const service = makeService(configDir);
    await driveTo(service, runDir, "rendered");
    const before = snapshot(runDir);

    await expect(service.generateThumbnails(runId, { reelTitleLine: HOSTILE_REEL, vodTitleLine: HOSTILE_VOD })).rejects.toThrow(/approved/i);

    expectApprovedArtifactUntouched(service, runId, "rendered");
    expect(snapshot(runDir)).toEqual(before);
  });

  it("refuses a second generate once the run is approved, leaving the approved artifact untouched", async () => {
    const { configDir, runId, runDir } = makeRun();
    const service = makeService(configDir);
    await driveTo(service, runDir, "approved");
    const before = snapshot(runDir);

    await expect(service.generateThumbnails(runId, { reelTitleLine: HOSTILE_REEL, vodTitleLine: HOSTILE_VOD })).rejects.toThrow(/approved/i);

    expectApprovedArtifactUntouched(service, runId, "approved");
    expect(snapshot(runDir)).toEqual(before);
  });

  it("still generates thumbnails in draft", async () => {
    const { configDir, runId, runDir } = makeRun();
    const service = makeService(configDir);

    const view = await service.generateThumbnails(runId, { reelTitleLine: "Draft Reel", vodTitleLine: "Draft VOD" });

    expect(view.state).toBe("draft");
    expect(view.reelTitleLine).toBe("Draft Reel");
    expect(view.vodTitleLine).toBe("Draft VOD");
    expect(fs.existsSync(path.join(runDir, "thumbnails", "option-a.jpg"))).toBe(true);
    expect(fs.existsSync(path.join(runDir, "thumbnails", "option-b.jpg"))).toBe(true);
  });

  it("still generates thumbnails in review", async () => {
    const { configDir, runId, runDir } = makeRun();
    const service = makeService(configDir);
    await service.startReview(runId);

    const view = await service.generateThumbnails(runId, { reelTitleLine: "Review Reel", vodTitleLine: "Review VOD" });

    expect(view.state).toBe("in-review");
    expect(view.reelTitleLine).toBe("Review Reel");
    expect(view.vodTitleLine).toBe("Review VOD");
    expect(fs.existsSync(path.join(runDir, "thumbnails", "option-a.jpg"))).toBe(true);
    expect(fs.existsSync(path.join(runDir, "thumbnails", "option-b.jpg"))).toBe(true);
  });
});
