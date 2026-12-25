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

  it("trims OUT back to the latest sentence end inside the 90-second limit", () => {
    const transcript = [segment(0, 50), segment(50, 80), segment(90, 110)];
    const snapped = snapPickRange({ startSec: 0, endSec: 95 }, transcript, [], 120);
    expect(snapped.startSec).toBe(0);
    expect(snapped.endSec).toBe(80);
  });

  it("hard-clamps OUT only when no sentence end exists inside the limit", () => {
    const snapped = snapPickRange({ startSec: 0, endSec: 95 }, [segment(0, 110)], [], 120);
    expect(snapped.startSec).toBe(0);
    expect(snapped.endSec).toBe(90);
  });

  it("extends a too-short clip at the next sentence boundary", () => {
    const transcript = [segment(0, 3), segment(4, 6), segment(20, 30)];
    const snapped = snapPickRange({ startSec: 5, endSec: 5.5 }, transcript, [], 60);
    expect(snapped.startSec).toBe(4 - SENTENCE_SNAP_PAD_SEC);
    expect(snapped.endSec).toBe(30);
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
