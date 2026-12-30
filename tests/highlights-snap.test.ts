import { describe, expect, it } from "vitest";
import {
  SENTENCE_SNAP_LIMIT_SEC,
  SENTENCE_SNAP_PAD_SEC,
  sentenceSpans,
  snapPickRange,
  snapPicksForRender,
} from "../src/shared/highlights-snap";
import type { ShortlistSegment } from "../src/shared/highlights-shortlist";

function segment(start: number, end: number, text = ""): ShortlistSegment {
  return { start, end, text, words: [] };
}

const THREE_SENTENCES: ShortlistSegment[] = [
  segment(0, 5, "First."),
  segment(5, 12, "Second."),
  segment(20, 30, "Third."),
];

describe("sentence snap", () => {
  it("moves IN back to its sentence start and OUT to its sentence end, then pads", () => {
    const snapped = snapPickRange({ startSec: 3, endSec: 27 }, THREE_SENTENCES, [], 60);
    expect(snapped.startSec).toBe(0);
    expect(snapped.endSec).toBe(30 + SENTENCE_SNAP_PAD_SEC);
  });

  it("uses word timestamps and terminal punctuation inside a long whisper segment", () => {
    const transcript: ShortlistSegment[] = [{
      start: 0,
      end: 20,
      text: "One. Two. Three. Four.",
      words: [
        { start: 0, end: 2, word: "One." },
        { start: 2.5, end: 5, word: "Two." },
        { start: 5.5, end: 10, word: "Three." },
        { start: 10.5, end: 20, word: "Four." },
      ],
    }];
    // The IN point is inside "Two" (2.5–5), the OUT point inside "Four" (10.5–20).
    const snapped = snapPickRange({ startSec: 3, endSec: 18 }, transcript, [], 60);
    expect(snapped.startSec).toBe(2.5 - SENTENCE_SNAP_PAD_SEC);
    expect(snapped.endSec).toBe(20 + SENTENCE_SNAP_PAD_SEC);
  });

  it("falls back to the nearest silence edge when the sentence is past the bound", () => {
    const transcript: ShortlistSegment[] = [segment(0, 20, "One long thought.")];
    const silence = [{ start: 6, end: 7 }, { start: 19, end: 20 }];
    const snapped = snapPickRange({ startSec: 8, endSec: 19 }, transcript, silence, 60);
    // 0 is 8 s away, so IN falls back to the silence edge at 7; OUT snaps to 20.
    expect(snapped.startSec).toBe(7 - SENTENCE_SNAP_PAD_SEC);
    expect(snapped.endSec).toBe(20 + SENTENCE_SNAP_PAD_SEC);
    expect(SENTENCE_SNAP_LIMIT_SEC).toBeGreaterThanOrEqual(3);
    expect(SENTENCE_SNAP_LIMIT_SEC).toBeLessThanOrEqual(5);
  });

  it("keeps the proposed point when there is no boundary at all", () => {
    const snapped = snapPickRange({ startSec: 20, endSec: 40 }, [], [], 60);
    expect(snapped.startSec).toBe(20 - SENTENCE_SNAP_PAD_SEC);
    expect(snapped.endSec).toBe(40 + SENTENCE_SNAP_PAD_SEC);
  });

  it("pads at both ends and clamps to the recording duration", () => {
    const snapped = snapPickRange({ startSec: 1, endSec: 59 }, [segment(0, 60)], [], 60);
    expect(snapped.startSec).toBe(0);
    expect(snapped.endSec).toBe(60);
  });

  it("moves OUT to its sentence end past 90 seconds instead of truncating the pick", () => {
    const transcript = [segment(0, 50), segment(50, 80), segment(90, 97)];
    const snapped = snapPickRange({ startSec: 0, endSec: 95 }, transcript, [], 120);
    expect(snapped.startSec).toBe(0);
    expect(snapped.endSec).toBe(97 + SENTENCE_SNAP_PAD_SEC);
    expect(snapped.endSec - snapped.startSec).toBeGreaterThan(90);
  });

  it("keeps an unsnapped range past 90 seconds when no sentence boundary exists", () => {
    const snapped = snapPickRange({ startSec: 0, endSec: 95 }, [], [], 120);
    expect(snapped.startSec).toBe(0);
    expect(snapped.endSec).toBe(95 + SENTENCE_SNAP_PAD_SEC);
  });

  it("extends a too-short clip at the next sentence boundary", () => {
    const transcript = [segment(0, 3), segment(4, 6), segment(20, 30)];
    const snapped = snapPickRange({ startSec: 5, endSec: 5.5 }, transcript, [], 60);
    expect(snapped.startSec).toBe(4 - SENTENCE_SNAP_PAD_SEC);
    expect(snapped.endSec).toBe(30);
  });

  it("renders run 6ab8783d's four spans untruncated at about the review total (15m 29s)", () => {
    // Same four picks as the live Dec 29 failure: 19 s + 119 s + 326 s + 465 s.
    // Each sentence is the pick itself, so the only change is the 0.25 s pad.
    const picks = [
      { startSec: 5, endSec: 24 },
      { startSec: 40, endSec: 159 },
      { startSec: 200, endSec: 526 },
      { startSec: 600, endSec: 1065 },
    ];
    const transcript = picks.map((pick) => segment(pick.startSec, pick.endSec));
    const ranges = snapPicksForRender(picks, transcript, [], 1200);
    const reviewTotal = picks.reduce((total, pick) => total + (pick.endSec - pick.startSec), 0);
    expect(reviewTotal).toBe(929);
    expect(ranges).toEqual([
      { startSec: 5 - SENTENCE_SNAP_PAD_SEC, endSec: 24 + SENTENCE_SNAP_PAD_SEC },
      { startSec: 40 - SENTENCE_SNAP_PAD_SEC, endSec: 159 + SENTENCE_SNAP_PAD_SEC },
      { startSec: 200 - SENTENCE_SNAP_PAD_SEC, endSec: 526 + SENTENCE_SNAP_PAD_SEC },
      { startSec: 600 - SENTENCE_SNAP_PAD_SEC, endSec: 1065 + SENTENCE_SNAP_PAD_SEC },
    ]);
    const renderTotal = ranges.reduce((total, range) => total + (range.endSec - range.startSec), 0);
    // 929 s review + one 0.25 s pad at each end: 15m 31s, within a few seconds of the review total.
    expect(renderTotal).toBe(931);
    expect(Math.abs(renderTotal - reviewTotal)).toBeLessThanOrEqual(5);
    // Longer picks are not silently capped at 90 s.
    expect(ranges[2]!.endSec - ranges[2]!.startSec).toBeGreaterThan(300);
    expect(ranges[3]!.endSec - ranges[3]!.startSec).toBeGreaterThan(400);
    for (let index = 0; index < picks.length; index += 1) {
      expect(ranges[index]!.startSec).toBeLessThanOrEqual(picks[index]!.startSec);
      expect(ranges[index]!.endSec).toBeGreaterThanOrEqual(picks[index]!.endSec);
    }
  });

  it("maps every pick through the same render-input snap", () => {
    const ranges = snapPicksForRender(
      [{ startSec: 3, endSec: 27 }, { startSec: 21, endSec: 28 }],
      THREE_SENTENCES,
      [],
      60,
    );
    expect(ranges).toEqual([
      { startSec: 0, endSec: 30.25 },
      { startSec: 20 - SENTENCE_SNAP_PAD_SEC, endSec: 30 + SENTENCE_SNAP_PAD_SEC },
    ]);
  });

  it("renders picks over an empty transcript without throwing, falling back to unsnapped ranges", () => {
    const ranges = snapPicksForRender(
      [{ startSec: 20, endSec: 40 }],
      [],
      [],
      60,
    );
    expect(ranges).toEqual([
      { startSec: 20 - SENTENCE_SNAP_PAD_SEC, endSec: 40 + SENTENCE_SNAP_PAD_SEC },
    ]);
  });

  it("splits a segment at terminal punctuation and keeps segment-only spans whole", () => {
    const spans = sentenceSpans([
      { start: 0, end: 10, text: "A. B.", words: [{ start: 0, end: 2, word: "A." }, { start: 3, end: 10, word: "B." }] },
      segment(12, 14),
    ]);
    expect(spans).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 10 },
      { start: 12, end: 14 },
    ]);
  });
});
