import { describe, expect, it } from "vitest";
import { translateCandidates, translateRange, translateScan, translateTranscriptSegments } from "../src/main/cantrip/hosted";
import type { HostedSegmentMapEntry } from "../src/main/cantrip/hosted-sidecar";
import type { EnvelopeTranscriptSegment } from "../src/shared/cantrip";

const MAP: HostedSegmentMapEntry[] = [
  { objectStartSec: 0, objectEndSec: 50, sourceStartSec: 100, sourceEndSec: 150 },
  { objectStartSec: 50, objectEndSec: 90, sourceStartSec: 200, sourceEndSec: 240 },
];

function segment(start: number, end: number, words: { start: number; end: number; word: string }[] = []): EnvelopeTranscriptSegment {
  return { start, end, text: "words", words };
}

describe("hosted object-time translation", () => {
  it("maps a range inside one tile exactly", () => {
    expect(translateRange({ startSec: 10, endSec: 20 }, MAP)).toEqual({ startSec: 110, endSec: 120 });
    expect(translateRange({ startSec: 60, endSec: 70 }, MAP)).toEqual({ startSec: 210, endSec: 220 });
  });

  it("maps a range crossing a seam to the union of its source ranges", () => {
    expect(translateRange({ startSec: 40, endSec: 70 }, MAP)).toEqual({ startSec: 140, endSec: 220 });
  });

  it("drops a range wholly outside the bundle", () => {
    expect(translateRange({ startSec: 95, endSec: 110 }, MAP)).toBeNull();
  });

  it("translates candidates and their parts, sorted in source time", () => {
    const mapped = translateCandidates([
      { startSec: 60, endSec: 70, score: 0.5, reasons: { loudness: 0.4, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
      {
        startSec: 40,
        endSec: 70,
        score: 0.9,
        reasons: { loudness: 0.8, chat: 0, events: 0, keywords: 0 },
        seeds: ["loudness"],
        parts: [{ startSec: 42, endSec: 48 }, { startSec: 52, endSec: 60 }],
      },
    ], MAP);
    expect(mapped.map((candidate) => [candidate.startSec, candidate.endSec])).toEqual([[140, 220], [210, 220]]);
    expect(mapped[0]?.parts).toEqual([
      { startSec: 142, endSec: 148 },
      { startSec: 202, endSec: 210 },
    ]);
  });

  it("clamps a transcript segment crossing a seam to the seam", () => {
    const mapped = translateTranscriptSegments([
      segment(45, 55, [
        { start: 46, end: 48, word: "before" },
        { start: 49, end: 55, word: "across" },
        { start: 56, end: 58, word: "after" },
      ]),
    ], MAP);
    expect(mapped).toHaveLength(1);
    expect(mapped[0]?.start).toBe(145);
    expect(mapped[0]?.end).toBe(150);
    expect(mapped[0]?.words).toEqual([
      { start: 146, end: 148, word: "before" },
      { start: 149, end: 150, word: "across" },
    ]);
  });

  it("translates a segment starting on the far side of the seam into the second tile", () => {
    const mapped = translateTranscriptSegments([segment(50, 60, [])], MAP);
    expect(mapped[0]).toMatchObject({ start: 200, end: 210 });
  });

  it("translates the scan's peaks, silence, and scene points", () => {
    const scan = translateScan({
      peaks: [{ start: 0, end: 1, db: -10 }, { start: 60, end: 61, db: -20 }],
      silence: [{ start: 20, end: 30 }],
      scenes: [5, 50, 80],
    }, MAP);
    expect(scan.peaks).toEqual([
      { start: 100, end: 101, db: -10 },
      { start: 210, end: 211, db: -20 },
    ]);
    expect(scan.silence).toEqual([{ start: 120, end: 130 }]);
    expect(scan.scenes).toEqual([105, 200, 230]);
  });

  it("returns empty shapes when the segment map is empty", () => {
    expect(translateTranscriptSegments([segment(0, 5)], [])).toEqual([]);
    expect(translateCandidates([
      { startSec: 0, endSec: 5, score: 1, reasons: { loudness: 1, chat: 0, events: 0, keywords: 0 }, seeds: ["loudness"] },
    ], [])).toEqual([]);
  });
});
