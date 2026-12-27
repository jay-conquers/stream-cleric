import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import { HIGHLIGHTS_SELECTION_FILE } from "../src/shared/highlights-selection";
import { HIGHLIGHTS_PROPOSAL_FILE } from "../src/shared/highlights-proposal";
import { HIGHLIGHTS_REVIEW_FILE } from "../src/shared/highlights-review";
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

function makeService(configDir: string): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => defaultHighlights(),
    media: fakeMedia(),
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

  it("persists the chosen option", async () => {
    const { configDir, runId } = makeRun();
    const service = makeService(configDir);
    await service.generateThumbnails(runId, { reelTitleLine: "A", vodTitleLine: "B" });
    const chosen = await service.chooseThumbnail(runId, "option-a");
    expect(chosen.chosenThumbnail).toBe("option-a");
    expect(service.getReview(runId).chosenThumbnail).toBe("option-a");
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
