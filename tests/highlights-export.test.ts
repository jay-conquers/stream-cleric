import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HighlightsService } from "../src/main/highlights/service";
import { emptySteps } from "../src/main/highlights/job-store";
import { exportBasename } from "../src/main/highlights/export";
import { defaultHighlights, type JobManifest, type JobSource } from "../src/shared/highlights";
import { HIGHLIGHTS_REVIEW_FILE, vodThumbnailOptionFileName } from "../src/shared/highlights-review";
import { HIGHLIGHTS_PROPOSAL_FILE } from "../src/shared/highlights-proposal";
import type { MediaRunner } from "../src/main/highlights/media";
import type { WhisperHelper } from "../src/main/highlights/whisper-helper";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-export-"));
  dirs.push(dir);
  return dir;
}

function fakeMedia(): MediaRunner {
  return {} as unknown as MediaRunner;
}

function fakeWhisper(): WhisperHelper {
  return {} as unknown as WhisperHelper;
}

interface RunOptions {
  /** The review state, rendered by default. */
  state?: "draft" | "in-review" | "approved" | "rendered";
  /** Which thumbnail options exist on disk. Both by default. */
  thumbnails?: Array<"option-a" | "option-b">;
  /** The titling proposal, or null for a run titled only in the review. */
  proposal?: boolean;
  reviewLines?: { reelTitleLine: string; vodTitleLine: string };
}

/** A finished run laid down on disk, ready to export. */
function makeRun(configDir: string, options: RunOptions = {}): { runId: string; runDir: string } {
  const runId = "run-1";
  const runDir = path.join(configDir, "highlights", "runs", runId);
  fs.mkdirSync(path.join(runDir, "thumbnails"), { recursive: true });
  const manifest: JobManifest = {
    version: 3,
    runId,
    sources: [{ key: "s1", source: { kind: "file", path: "/recordings/My Stream.mp4", startMs: 0 } }],
    createdAt: Date.UTC(2026, 11, 22, 12),
    updatedAt: Date.UTC(2026, 11, 22, 13),
    step: "render",
    steps: { ...emptySteps(), source: { status: "done" }, transcribe: { status: "done" }, scan: { status: "done" }, shortlist: { status: "done" }, review: { status: "done" }, render: { status: "done" } },
    heartbeat: Date.UTC(2026, 11, 22, 13),
    report: { status: "success", summary: "Done.", artifacts: {}, finishedAt: Date.UTC(2026, 11, 22, 13) },
  };
  fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
  fs.writeFileSync(path.join(runDir, "reel.mp4"), "the rendered reel");
  for (const option of options.thumbnails ?? ["option-a", "option-b"]) {
    fs.writeFileSync(path.join(runDir, "thumbnails", `${option}.jpg`), `${option} bytes`);
  }
  const lines = options.reviewLines ?? { reelTitleLine: "", vodTitleLine: "" };
  fs.writeFileSync(
    path.join(runDir, HIGHLIGHTS_REVIEW_FILE),
    JSON.stringify({ version: 1, state: options.state ?? "rendered", ...lines, updatedAt: Date.UTC(2026, 11, 22, 13) }),
  );
  if (options.proposal !== false) {
    fs.writeFileSync(
      path.join(runDir, HIGHLIGHTS_PROPOSAL_FILE),
      JSON.stringify({
        version: 1,
        titling: {
          connectionLabel: "meta",
          model: "Ember 1.1",
          createdAt: Date.UTC(2026, 11, 22, 12),
          titles: ["The Run", "Big Finish"],
          reelThumbnailLines: ["A huge finish"],
          vodThumbnailLines: ["The whole stream"],
        },
      }),
    );
  }
  return { runId, runDir };
}

function makeService(configDir: string, exportFolder: string): HighlightsService {
  return new HighlightsService({
    configDir,
    settings: () => ({ ...defaultHighlights(), exportFolder }),
    media: fakeMedia(),
    whisper: fakeWhisper(),
  });
}

describe("highlights export bundle (#451)", () => {
  it("appends +<N-1> to a multi-source bundle's basename, after the first source's stem", () => {
    const file = (name: string): JobSource => ({ kind: "file", path: `/recordings/${name}`, startMs: 0 });
    expect(exportBasename({
      createdAt: Date.UTC(2026, 11, 20, 12),
      sources: [
        { key: "s1", source: file("stream.mp4") },
        ...Array.from({ length: 6 }, (_, i) => ({ key: `s${i + 2}`, source: file(`other-${i}.mp4`) })),
      ],
    })).toBe("2026-12-20-stream +6");

    // A single-source run is unchanged.
    expect(exportBasename({
      createdAt: Date.UTC(2026, 11, 22, 12),
      sources: [{ key: "s1", source: file("My Stream.mp4") }],
    })).toBe("2026-12-22-my-stream");
  });

  it("copies the reel, both thumbnails, and the title options into one run-named bundle", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId, runDir } = makeRun(configDir);
    const service = makeService(configDir, destination);

    const result = await service.exportRun(runId);

    expect(result.bundleName).toBe("2026-12-22-my-stream");
    expect(path.basename(result.folder)).toBe(result.bundleName);
    expect(fs.readFileSync(path.join(result.folder, "reel.mp4"), "utf8")).toBe("the rendered reel");
    expect(fs.readFileSync(path.join(result.folder, "thumbnail-a.jpg"), "utf8")).toBe("option-a bytes");
    expect(fs.readFileSync(path.join(result.folder, "thumbnail-b.jpg"), "utf8")).toBe("option-b bytes");
    expect(fs.readFileSync(path.join(result.folder, "title-options.txt"), "utf8")).toBe("The Run\nBig Finish\n");

    // Copy, never move: every source artifact is still in the run directory.
    expect(fs.readFileSync(path.join(runDir, "reel.mp4"), "utf8")).toBe("the rendered reel");
    expect(fs.readFileSync(path.join(runDir, "thumbnails", "option-a.jpg"), "utf8")).toBe("option-a bytes");
    expect(fs.readFileSync(path.join(runDir, "thumbnails", "option-b.jpg"), "utf8")).toBe("option-b bytes");
    expect(fs.existsSync(path.join(runDir, HIGHLIGHTS_PROPOSAL_FILE))).toBe(true);
  });

  it("names every artifact under the bundle's one basename", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId } = makeRun(configDir);
    const service = makeService(configDir, destination);

    const result = await service.exportRun(runId);

    for (const name of ["reel.mp4", "thumbnail-a.jpg", "thumbnail-b.jpg", "title-options.txt"]) {
      const target = path.join(result.folder, name);
      expect(fs.existsSync(target), name).toBe(true);
      expect(path.basename(path.dirname(target))).toBe(result.bundleName);
    }
  });

  it("includes every source's chosen VOD thumbnail pick in a multi-source bundle (#833)", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId, runDir } = makeRun(configDir);
    // Turn the run into a two-source compilation with per-source VOD picks.
    const manifest = JSON.parse(fs.readFileSync(path.join(runDir, "job.json"), "utf8")) as Record<string, unknown>;
    manifest.sources = [
      { key: "s1", source: { kind: "file", path: "/recordings/My Stream.mp4", startMs: 0 } },
      { key: "s2", source: { kind: "file", path: "/recordings/Second.mp4", startMs: 0 } },
    ];
    fs.writeFileSync(path.join(runDir, "job.json"), JSON.stringify(manifest));
    fs.writeFileSync(
      path.join(runDir, HIGHLIGHTS_REVIEW_FILE),
      JSON.stringify({
        version: 1,
        state: "rendered",
        reelTitleLine: "",
        vodTitleLine: "",
        updatedAt: Date.UTC(2026, 11, 22, 13),
        chosenVodThumbnails: { s1: "option-a", s2: "option-b" },
      }),
    );
    fs.writeFileSync(path.join(runDir, "thumbnails", vodThumbnailOptionFileName("s1", "option-a")), "s1 picked");
    fs.writeFileSync(path.join(runDir, "thumbnails", vodThumbnailOptionFileName("s2", "option-b")), "s2 picked");
    // An unchosen option must not be bundled.
    fs.writeFileSync(path.join(runDir, "thumbnails", vodThumbnailOptionFileName("s1", "option-b")), "s1 unpicked");
    const service = makeService(configDir, destination);

    const result = await service.exportRun(runId);

    expect(fs.readFileSync(path.join(result.folder, vodThumbnailOptionFileName("s1", "option-a")), "utf8")).toBe("s1 picked");
    expect(fs.readFileSync(path.join(result.folder, vodThumbnailOptionFileName("s2", "option-b")), "utf8")).toBe("s2 picked");
    expect(fs.existsSync(path.join(result.folder, vodThumbnailOptionFileName("s1", "option-b")))).toBe(false);
  });

  it("refuses with a clear reason when no export folder is saved", async () => {
    const configDir = tempDir();
    const { runId } = makeRun(configDir);
    const service = makeService(configDir, "");

    await expect(service.exportRun(runId)).rejects.toThrow(/export folder/i);
  });

  it("refuses when the saved export folder is gone", async () => {
    const configDir = tempDir();
    const destination = path.join(tempDir(), "missing");
    const { runId } = makeRun(configDir);
    const service = makeService(configDir, destination);

    await expect(service.exportRun(runId)).rejects.toThrow(/export folder is not there/i);
  });

  it("refuses before the final reel is rendered", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId } = makeRun(configDir, { state: "approved" });
    const service = makeService(configDir, destination);

    await expect(service.exportRun(runId)).rejects.toThrow(/render the reel before exporting/i);
  });

  it("never overwrites an existing bundle: the next export takes a suffix", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId } = makeRun(configDir);
    const service = makeService(configDir, destination);

    const first = await service.exportRun(runId);
    fs.writeFileSync(path.join(first.folder, "reel.mp4"), "a newer render");
    const second = await service.exportRun(runId);

    expect(second.bundleName).toBe("2026-12-22-my-stream-2");
    expect(fs.readFileSync(path.join(first.folder, "reel.mp4"), "utf8")).toBe("a newer render");
    expect(fs.readFileSync(path.join(second.folder, "reel.mp4"), "utf8")).toBe("the rendered reel");
  });

  it("writes the titling step's title options, not the review's chosen lines", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId } = makeRun(configDir, { reviewLines: { reelTitleLine: "A chosen line", vodTitleLine: "Another chosen line" } });
    const service = makeService(configDir, destination);

    const result = await service.exportRun(runId);

    expect(fs.readFileSync(path.join(result.folder, "title-options.txt"), "utf8")).toBe("The Run\nBig Finish\n");
  });

  it("leaves no half bundle behind when a copy fails, and the run directory intact", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId, runDir } = makeRun(configDir);
    // A reel that cannot be copied as a file: the export fails after staging exists.
    fs.rmSync(path.join(runDir, "reel.mp4"));
    fs.mkdirSync(path.join(runDir, "reel.mp4"));
    const service = makeService(configDir, destination);

    await expect(service.exportRun(runId)).rejects.toThrow(/could not be written/i);
    expect(fs.readdirSync(destination).filter((name) => name.startsWith(".streamcleric-export-"))).toEqual([]);
    expect(fs.statSync(path.join(runDir, "reel.mp4")).isDirectory()).toBe(true);
  });

  it("copies only the thumbnails the run actually has", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId } = makeRun(configDir, { thumbnails: ["option-b"] });
    const service = makeService(configDir, destination);

    const result = await service.exportRun(runId);

    expect(fs.existsSync(path.join(result.folder, "thumbnail-a.jpg"))).toBe(false);
    expect(fs.readFileSync(path.join(result.folder, "thumbnail-b.jpg"), "utf8")).toBe("option-b bytes");
  });

  it("falls back to the review's chosen title lines when the run has no titling draft", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId } = makeRun(configDir, {
      proposal: false,
      reviewLines: { reelTitleLine: "Reel line", vodTitleLine: "VOD line" },
    });
    const service = makeService(configDir, destination);

    const result = await service.exportRun(runId);

    expect(fs.readFileSync(path.join(result.folder, "title-options.txt"), "utf8")).toBe("Reel line\nVOD line\n");
  });

  it("reveals the bundled reel, and refuses a name outside the export folder", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId } = makeRun(configDir);
    const service = makeService(configDir, destination);
    const result = await service.exportRun(runId);

    expect(service.exportRevealTarget(runId, result.bundleName)).toBe(path.join(result.folder, "reel.mp4"));
    expect(() => service.exportRevealTarget(runId, "../outside")).toThrow(/could not be found/i);
    expect(() => service.exportRevealTarget(runId, "not-an-export")).toThrow(/could not be found/i);
  });
});

describe("export racing a publish (export/publish race)", () => {
  it("stamps the export onto a fresh read, never clobbering a publish that landed mid-export", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId, runDir } = makeRun(configDir);
    const service = makeService(configDir, destination);
    const reviewFile = path.join(runDir, HIGHLIGHTS_REVIEW_FILE);

    // Start the export. exportRun reads the review synchronously, then parks
    // on the bundle copy — the window in which a publish can land.
    const exporting = service.exportRun(runId);
    // The publish lands mid-export: its own final write persists the
    // published state and the video id while the bundle is still copying.
    fs.writeFileSync(
      reviewFile,
      JSON.stringify({ version: 1, state: "published", reelTitleLine: "", vodTitleLine: "", updatedAt: 5_000, publishedAt: 4_000, publishedVideoId: "video-123" }),
    );

    const result = await exporting;
    expect(fs.existsSync(result.folder)).toBe(true);
    const saved = JSON.parse(fs.readFileSync(reviewFile, "utf8")) as Record<string, unknown>;
    // The export stamp landed, but the publish was not regressed: the state
    // stays published and the video id survives, so a later publish attempt
    // reads `published` and refuses instead of uploading a duplicate.
    expect(saved.state).toBe("published");
    expect(saved.publishedVideoId).toBe("video-123");
    expect(saved.publishedAt).toBe(4_000);
    expect(typeof saved.exportedAt).toBe("number");
    expect(saved.exportBundle).toBe(result.bundleName);
  });
});

describe("export after publish (#794)", () => {
  it("exports a published run, stamping the export without disturbing the publish record", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId, runDir } = makeRun(configDir);
    const reviewFile = path.join(runDir, HIGHLIGHTS_REVIEW_FILE);
    // A run that published first: rendered reel, then published.
    fs.writeFileSync(
      reviewFile,
      JSON.stringify({ version: 1, state: "published", reelTitleLine: "Reel", vodTitleLine: "VOD", updatedAt: 5_000, publishedAt: 4_000, publishedVideoId: "video-123" }),
    );
    const service = makeService(configDir, destination);

    const result = await service.exportRun(runId);

    // The bundle landed and the export stamp was recorded.
    expect(fs.existsSync(path.join(result.folder, "reel.mp4"))).toBe(true);
    const saved = JSON.parse(fs.readFileSync(reviewFile, "utf8")) as Record<string, unknown>;
    expect(typeof saved.exportedAt).toBe("number");
    expect(saved.exportBundle).toBe(result.bundleName);
    // The publish record is untouched: a publish-first run keeps its state and
    // its video id, so a later publish still reads `published` and refuses.
    expect(saved.state).toBe("published");
    expect(saved.publishedVideoId).toBe("video-123");
    expect(saved.publishedAt).toBe(4_000);
  });

  it("still refuses an approved (unrendered) run", async () => {
    const configDir = tempDir();
    const destination = tempDir();
    const { runId } = makeRun(configDir, { state: "approved" });
    const service = makeService(configDir, destination);

    await expect(service.exportRun(runId)).rejects.toThrow(/render the reel before exporting/i);
  });
});
