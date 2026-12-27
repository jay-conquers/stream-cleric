import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import { defaultHighlights, type JobManifest } from "../src/shared/highlights";
import { HIGHLIGHTS_REVIEW_FILE } from "../src/shared/highlights-review";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import { HIGHLIGHTS_EXPORT_REEL } from "../src/main/highlights/export";
import { setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import type { UploadsProvider, VodIdentification } from "../src/main/highlights/upload";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-publish-export-lane-"));
  dirs.push(dir);
  return dir;
}

function makeRun(configDir: string): { runId: string; runDir: string } {
  const runId = "run-1";
  const runDir = path.join(configDir, "highlights", "runs", runId);
  fs.mkdirSync(path.join(runDir, "thumbnails"), { recursive: true });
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
  fs.writeFileSync(path.join(runDir, HIGHLIGHTS_REVIEW_FILE), JSON.stringify({ version: 1, state: "rendered", reelTitleLine: "Reel title", vodTitleLine: "VOD title", updatedAt: 1 }));
  fs.writeFileSync(path.join(runDir, HIGHLIGHTS_EXPORT_REEL), "reel");
  fs.writeFileSync(path.join(runDir, "thumbnails", "option-a.jpg"), "a");
  fs.writeFileSync(path.join(runDir, "thumbnails", "option-b.jpg"), "b");
  return { runId, runDir };
}

function provider(): UploadsProvider {
  return {
    connected: () => true,
    canUpload: () => true,
    uploadFile: async () => ({ ok: true, videoId: "video-1" }),
    setThumbnail: async () => undefined,
    identifyVod: async (): Promise<VodIdentification> => ({ kind: "not-identified", reason: "No upload matches this stream." }),
    findUploadedReel: async () => ({ kind: "none" }),
  };
}

function makeService(configDir: string, exportFolder: string, uploads: UploadsProvider): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => ({ ...defaultHighlights(), exportFolder }),
    uploads,
  });
}

describe("publish and export interleaving through the durable-write lane (#775)", () => {
  it("keeps the publish and the export stamp when they race through the lane", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId, runDir } = makeRun(configDir);
    const reviewFile = path.join(runDir, HIGHLIGHTS_REVIEW_FILE);

    // Gate the lane so publish's final review write is held in flight, exactly
    // like a stalled disk. Only the FIRST review.json write is gated.
    let releaseReview!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseReview = resolve;
    });
    let gated = false;
    let signalInFlight!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      signalInFlight = resolve;
    });
    setDurablePerformer(async (request) => {
      if (request.file.endsWith(HIGHLIGHTS_REVIEW_FILE) && !gated) {
        gated = true;
        signalInFlight();
        await gate;
      }
      await writeAtomically(request.file, request.data);
    });

    const service = makeService(configDir, destination, provider());
    const publishing = service.publishRun(runId);
    // Publish's final review write is now parked in the lane; review.json still
    // reads `rendered` on disk.
    await inFlight;

    // Export runs against the still-rendered snapshot while publish's write is
    // held. Wait until exportRun has finished copying the bundle — its fresh
    // read of the stale `rendered` review and its stamp enqueue follow in the
    // same turn, before publish's write is released.
    const exporting = service.exportRun(runId);
    await vi.waitFor(() => {
      expect(fs.readdirSync(destination).some((name) => !name.startsWith(".streamcleric-export-"))).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    releaseReview();
    await Promise.all([publishing, exporting]);

    const saved = JSON.parse(fs.readFileSync(reviewFile, "utf8")) as Record<string, unknown>;
    // Neither write lost: publish's state and video id survive, AND the export
    // stamp landed on top of them (never reverting the run to `rendered`).
    expect(saved.state).toBe("published");
    expect(saved.publishedVideoId).toBe("video-1");
    expect(typeof saved.exportedAt).toBe("number");
    expect(typeof saved.exportBundle).toBe("string");
  });
});
