import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { frameExtractionArgs, readCandidates } from "../src/main/highlights/candidates";
import type { MediaRunner } from "../src/main/highlights/media";
import type { RunSource } from "../src/shared/highlights";
import {
  buildShortlist,
  EVENT_GAP_BRIDGE_SEC,
  EVENT_MIN_SUBSTANCE_SEC,
  MAX_CANDIDATES,
  MAX_CLIP_SEC,
  SCENE_PEAK_WINDOW_SEC,
  type ShortlistInput,
  type ShortlistSegment,
} from "../src/shared/highlights-shortlist";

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

/* #903 Part A: the script path's event candidates. */

function loudAt(start: number, db: number): { start: number; end: number; db: number } {
  return { start, end: start + 1, db };
}

function quietTrack(total: number, baseDb = -50): { start: number; end: number; db: number }[] {
  return Array.from({ length: total }, (_, index) => loudAt(index, baseDb));
}

function span(track: { start: number; end: number; db: number }[], fromSec: number, toSec: number, db: number): void {
  for (let start = fromSec; start < toSec; start += 1) track[start] = loudAt(start, db);
}

function segment(start: number, end: number, text = ""): ShortlistSegment {
  return { start, end, text, words: [] };
}

function eventCandidates(input: ShortlistInput) {
  return buildShortlist(input).filter((candidate) => candidate.parts !== undefined);
}

describe("script-only event candidates (#903 Part A)", () => {
  it(`bridges a ${EVENT_GAP_BRIDGE_SEC}s quiet gap into one event but not a 25s gap`, () => {
    // Activity is the -10 dB tier. The -20 dB tier sits exactly at the run's
    // 85th percentile, so it is deliberately not activity — event activity
    // starts *above* the percentile (#903 tuning). It exists to hold the
    // percentile above the quiet floor.
    const bridged = quietTrack(300);
    span(bridged, 0, 20, -10);
    span(bridged, 35, 55, -10);
    span(bridged, 230, 260, -20);
    const bridgedEvents = eventCandidates({ loudness: bridged, silence: [], scenes: [], transcript: [] });
    expect(bridgedEvents).toHaveLength(1);
    expect(bridgedEvents[0]?.startSec).toBe(0);
    expect(bridgedEvents[0]?.endSec).toBe(55);

    const split = quietTrack(300);
    span(split, 0, 15, -10);
    span(split, 40, 55, -10);
    span(split, 230, 260, -20);
    const splitCandidates = buildShortlist({ loudness: split, silence: [], scenes: [], transcript: [] });
    expect(splitCandidates.filter((candidate) => candidate.parts !== undefined)).toHaveLength(0);
    expect(splitCandidates.length).toBeGreaterThan(0);
  });

  it(`keeps a cluster with less than ${EVENT_MIN_SUBSTANCE_SEC}s of activity as moments`, () => {
    // Two 10s runs of -10 dB activity, 15s apart: one cluster, but only 20s of
    // substance. The -30 dB tier holds the 85th percentile so these runs are
    // real event activity rather than being filtered out up front.
    const track = quietTrack(140);
    span(track, 0, 10, -10);
    span(track, 25, 35, -10);
    span(track, 90, 120, -30);
    const candidates = buildShortlist({ loudness: track, silence: [], scenes: [], transcript: [] });
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((candidate) => candidate.parts === undefined)).toBe(true);
  });

  it("lands event bounds on sentence boundaries and emits an event longer than the clip cap whole", () => {
    // A long run whose activity stays inside the loudest 15%: the 85th
    // percentile falls on the quiet floor, so every -10 dB second is activity.
    const track = quietTrack(540);
    for (const from of [5, 25, 45, 65, 85]) span(track, from, from + 10, -10);
    const transcript = [segment(0, 20), segment(21, 50), segment(51, 90), segment(91, 120)];
    const events = eventCandidates({ loudness: track, silence: [], scenes: [], transcript });
    expect(events).toHaveLength(1);
    expect(events[0]?.startSec).toBe(0);
    expect(events[0]?.endSec).toBe(120);
    expect((events[0]?.endSec ?? 0) - (events[0]?.startSec ?? 0)).toBeGreaterThan(MAX_CLIP_SEC);
  });

  it("consumes seeds inside an event and keeps parts sorted, inside the bounds, and non-overlapping", () => {
    // The -20 dB filler holds the 85th percentile above the -10 dB activity, so
    // only the 30s run (and the lone second at 100s) is event activity.
    const track = quietTrack(220);
    span(track, 5, 35, -10);
    track[100] = loudAt(100, -10);
    span(track, 165, 189, -20);
    const transcript = [segment(0, 20), segment(21, 50)];
    const candidates = buildShortlist({ loudness: track, silence: [], scenes: [], transcript });
    const events = candidates.filter((candidate) => candidate.parts !== undefined);
    expect(events).toHaveLength(1);
    const event = events[0]!;

    const moments = candidates.filter((candidate) => candidate.parts === undefined);
    expect(moments.length).toBeGreaterThan(0);
    for (const moment of moments) {
      const overlaps = moment.startSec < event.endSec && moment.endSec > event.startSec;
      expect(overlaps).toBe(false);
    }

    const parts = event.parts ?? [];
    expect(parts.length).toBeGreaterThan(0);
    for (let index = 0; index < parts.length; index += 1) {
      expect(parts[index]!.startSec).toBeGreaterThanOrEqual(event.startSec);
      expect(parts[index]!.endSec).toBeLessThanOrEqual(event.endSec);
      if (index > 0) expect(parts[index]!.startSec).toBeGreaterThanOrEqual(parts[index - 1]!.endSec - 1e-9);
    }
  });

  it("scores a quiet-to-explosion span above a flat-loud span with the same peak", () => {
    // 540s keeps the quiet floor above 85% of the run, so the 85th percentile is
    // the floor and both loud regions are activity.
    const track = quietTrack(540);
    span(track, 100, 140, -30);
    span(track, 113, 127, -10);
    span(track, 300, 340, -10);

    const candidates = buildShortlist({ loudness: track, silence: [], scenes: [], transcript: [] });
    const withQuietThirds = candidates.find((candidate) => candidate.startSec <= 120 && candidate.endSec >= 120);
    const flat = candidates.find((candidate) => candidate.startSec <= 320 && candidate.endSec >= 320);
    expect(withQuietThirds?.parts).toBeDefined();
    expect(flat?.parts).toBeDefined();
    expect(withQuietThirds?.reasons.shape ?? 0).toBeGreaterThan(flat?.reasons.shape ?? 0);
  });

  it("rewards a scene cut at the peak and not one elsewhere", () => {
    // 540s as above: the 85th percentile is the quiet floor, so both loud
    // regions cluster into events.
    const track = quietTrack(540);
    span(track, 100, 140, -10);
    span(track, 300, 340, -10);

    const candidates = buildShortlist({ loudness: track, silence: [], scenes: [100.5], transcript: [] });
    const withScene = candidates.find((candidate) => candidate.startSec <= 120 && candidate.endSec >= 120);
    const withoutScene = candidates.find((candidate) => candidate.startSec <= 320 && candidate.endSec >= 320);
    expect(withScene?.reasons.scene).toBe(1);
    expect(withoutScene?.reasons.scene).toBe(0);
    expect(withScene?.score ?? 0).toBeGreaterThan(withoutScene?.score ?? 0);
    expect(SCENE_PEAK_WINDOW_SEC).toBe(2);
  });

  it("spreads the kept candidates across the stream's sixths", () => {
    const duration = 4200;
    const track = quietTrack(duration);
    // Thirty loud, well-separated moments inside the first sixth: gaps stay
    // above the event bridge, so these stay moment candidates rather than one
    // giant event.
    for (let index = 0; index < 30; index += 1) track[5 + index * 23] = loudAt(5 + index * 23, -5);
    // One quieter moment in each later sixth, all below the first sixth's score.
    for (const start of [900, 1600, 2300, 3000, 3700]) track[start] = loudAt(start, -20);

    const candidates = buildShortlist({ loudness: track, silence: [], scenes: [], transcript: [] });
    expect(candidates).toHaveLength(MAX_CANDIDATES);
    const counts = Array.from({ length: 6 }, () => 0);
    for (const candidate of candidates) {
      const slice = Math.max(0, Math.min(5, Math.floor(candidate.startSec / (duration / 6))));
      counts[slice] += 1;
    }
    expect(counts.every((count) => count > 0)).toBe(true);
  });
});
