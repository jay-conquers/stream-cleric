import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { frameExtractionArgs, readCandidates } from "../src/main/highlights/candidates";
import type { MediaRunner } from "../src/main/highlights/media";
import type { RunSource } from "../src/shared/highlights";

const dirs: string[] = [];

const FILE_SOURCES: RunSource[] = [{ key: "s1", source: { kind: "file", path: "/rec/stream.mp4", startMs: 0 } }];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-highlights-candidates-"));
  dirs.push(dir);
  return dir;
}

function runDir(): string {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "candidates.json"), JSON.stringify({
    quiet: false,
    candidates: [
      { startSec: 10, endSec: 40, score: 0.8, reasons: { loudness: 0.9, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
      { startSec: 100, endSec: 130, score: 0.4, reasons: { loudness: 0, chat: 0.7, events: 0.5, keywords: 0 }, seeds: ["signal"] },
    ],
  }));
  fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify({
    segments: [
      { start: 0, end: 8, text: "before", words: [] },
      { start: 12, end: 20, text: "that was huge", words: [] },
      { start: 100, end: 130, text: "raid incoming", words: [] },
    ],
  }));
  fs.writeFileSync(path.join(dir, "probe.json"), JSON.stringify({ durationMs: 300_000 }));
  return dir;
}

function fakeMedia(onFrame?: (outPath: string) => void): { media: MediaRunner; calls: string[] } {
  const calls: string[] = [];
  const media = {
    run: async (_binary: string, args: string[]) => {
      const outPath = args[args.length - 1] ?? "";
      calls.push(outPath);
      onFrame?.(outPath);
      return { ok: true as const, code: 0, stdout: "", stderr: "" };
    },
  } as unknown as MediaRunner;
  return { media, calls };
}

describe("highlights candidates", () => {
  it("builds the ffmpeg args for one midpoint JPEG scaled to 320 px wide", () => {
    expect(frameExtractionArgs("/rec/stream.mp4", 12.5, "/run/frames/frame-12500.jpg")).toEqual([
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-ss",
      "12.500",
      "-i",
      "/rec/stream.mp4",
      "-frames:v",
      "1",
      "-vf",
      "scale=320:-2",
      "-q:v",
      "4",
      "/run/frames/frame-12500.jpg",
    ]);
  });

  it("joins transcript excerpts and caches a frame per candidate midpoint", async () => {
    const dir = runDir();
    const { media, calls } = fakeMedia((outPath) => fs.writeFileSync(outPath, Buffer.from([1, 2, 3])));
    const view = await readCandidates({ runId: "run-1", runDir: dir, sources: FILE_SOURCES, media });
    expect(view.durationSec).toBe(300);
    expect(view.candidates.map((candidate) => candidate.transcript)).toEqual(["that was huge", "raid incoming"]);
    expect(view.candidates[0]?.thumbnail).toEqual({ mime: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe(path.join(dir, "frames", "frame-25000.jpg"));
    expect(calls[1]).toBe(path.join(dir, "frames", "frame-115000.jpg"));

    // The second read uses the cached files and spawns no ffmpeg.
    const again = await readCandidates({ runId: "run-1", runDir: dir, sources: FILE_SOURCES, media });
    expect(again.candidates[0]?.thumbnail?.bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(calls).toHaveLength(2);
  });

  it("renders a candidate without an image when extraction fails", async () => {
    const dir = runDir();
    const media = {
      run: async () => ({ ok: false as const, code: "missing" as const, message: "no ffmpeg" }),
    } as unknown as MediaRunner;
    const view = await readCandidates({ runId: "run-1", runDir: dir, sources: FILE_SOURCES, media });
    expect(view.candidates).toHaveLength(2);
    expect(view.candidates.every((candidate) => candidate.thumbnail === null)).toBe(true);
  });

  it("reads a broken candidate file as an empty shortlist instead of throwing", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "candidates.json"), "{ corrupted");
    const { media } = fakeMedia();
    const view = await readCandidates({ runId: "run-1", runDir: dir, sources: FILE_SOURCES, media });
    expect(view).toEqual({ runId: "run-1", durationSec: 0, candidates: [] });
  });
});
