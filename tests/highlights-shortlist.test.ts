import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  buildShortlist,
  MAX_CANDIDATES,
  MAX_CLIP_SEC,
  MIN_CLIP_SEC,
  MIN_GAP_SEC,
  type ShortlistInput,
} from "../src/shared/highlights-shortlist";

function loud(start: number, db: number): { start: number; end: number; db: number } {
  return { start, end: start + 1, db };
}

describe("shortlist builder", () => {
  it("returns nothing for empty input", () => {
    expect(buildShortlist({ loudness: [], silence: [], scenes: [], transcript: [] })).toEqual([]);
  });

  it("seeds from a loudness peak above the run median and expands to sentence boundaries", () => {
    const input: ShortlistInput = {
      loudness: Array.from({ length: 20 }, (_, i) => loud(i, -30)),
      silence: [],
      scenes: [],
      transcript: [{ start: 9.2, end: 11.8, text: "that was amazing", words: [] }],
    };
    input.loudness[10] = loud(10, -5);
    const candidates = buildShortlist(input);
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    const top = candidates[0];
    expect(top.startSec).toBeLessThanOrEqual(10);
    expect(top.endSec).toBeGreaterThanOrEqual(11);
  });

  it("clamps every candidate to the named duration bounds", () => {
    const input: ShortlistInput = {
      loudness: Array.from({ length: 120 }, (_, i) => loud(i, -40)),
      silence: [],
      scenes: [],
      transcript: [{ start: 50, end: 200, text: "a very long uninterrupted stretch", words: [] }],
    };
    input.loudness[60] = loud(60, -3);
    const candidates = buildShortlist(input);
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    for (const candidate of candidates) {
      const duration = candidate.endSec - candidate.startSec;
      expect(duration).toBeGreaterThanOrEqual(MIN_CLIP_SEC);
      expect(duration).toBeLessThanOrEqual(MAX_CLIP_SEC);
    }
  });

  it("merges overlapping candidates and enforces a minimum gap", () => {
    const input: ShortlistInput = {
      loudness: Array.from({ length: 40 }, (_, i) => loud(i, -30)),
      silence: [],
      scenes: [],
      transcript: [],
    };
    // Two adjacent loud peaks seed overlapping windows.
    input.loudness[10] = loud(10, -5);
    input.loudness[11] = loud(11, -4);
    const candidates = buildShortlist(input);
    for (let i = 0; i < candidates.length; i += 1) {
      for (let j = i + 1; j < candidates.length; j += 1) {
        const a = candidates[i];
        const b = candidates[j];
        const overlap = Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec);
        expect(overlap).toBeLessThanOrEqual(0);
        expect(Math.abs(a.startSec - b.startSec)).toBeGreaterThanOrEqual(MIN_GAP_SEC);
      }
    }
  });

  it("orders candidates by descending score", () => {
    const input: ShortlistInput = {
      loudness: Array.from({ length: 60 }, (_, i) => loud(i, -30)),
      silence: [],
      scenes: [],
      transcript: [],
    };
    input.loudness[5] = loud(5, -6);
    input.loudness[20] = loud(20, -3);
    input.loudness[40] = loud(40, -9);
    const candidates = buildShortlist(input);
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < candidates.length; i += 1) {
      expect(candidates[i - 1].score).toBeGreaterThanOrEqual(candidates[i].score);
    }
  });

  it("reflects a raid event and chat spike in a candidate's score inputs", () => {
    const input: ShortlistInput = {
      loudness: Array.from({ length: 40 }, (_, i) => loud(i, -30)),
      silence: [],
      scenes: [],
      transcript: [{ start: 18, end: 22, text: "holy moly", words: [] }],
      signals: {
        buckets: Array.from({ length: 8 }, (_, i) => (i === 4 ? 30 : 1)),
        events: [{ atSec: 20, kind: "raid", magnitude: 100 }],
      },
    };
    input.loudness[20] = loud(20, -4);
    const candidates = buildShortlist(input);
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    const covering = candidates.find((candidate) => candidate.startSec <= 20 && candidate.endSec >= 20);
    expect(covering).toBeDefined();
    expect(covering?.reasons.events).toBeGreaterThan(0);
    expect(covering?.reasons.chat).toBeGreaterThan(0);
  });

  it("builds candidates from activity signals when the transcript is empty", () => {
    const input: ShortlistInput = {
      loudness: [],
      silence: [],
      scenes: [],
      transcript: [],
      signals: {
        buckets: Array.from({ length: 8 }, (_, i) => (i === 4 ? 30 : 1)),
        events: [{ atSec: 20, kind: "raid", magnitude: 100 }],
      },
    };
    const candidates = buildShortlist(input);
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    expect(candidates.some((candidate) => candidate.seeds.includes("signal"))).toBe(true);
  });

  it("still produces candidates from audio alone when signals are absent", () => {
    const input: ShortlistInput = {
      loudness: Array.from({ length: 30 }, (_, i) => loud(i, -30)),
      silence: [],
      scenes: [],
      transcript: [],
    };
    input.loudness[15] = loud(15, -2);
    const candidates = buildShortlist(input);
    expect(candidates.length).toBeGreaterThanOrEqual(1);
  });

  it("caps the candidate count", () => {
    const input: ShortlistInput = {
      loudness: Array.from({ length: 500 }, (_, i) => loud(i, -10 - (i % 7))),
      silence: [],
      scenes: [],
      transcript: [],
    };
    const candidates = buildShortlist(input);
    expect(candidates.length).toBeLessThanOrEqual(MAX_CANDIDATES);
  });

  it("holds the shortlist invariants for arbitrary inputs (property test)", () => {
    const finite = (min: number, max: number) => fc.double({ min, max, noNaN: true, noDefaultInfinity: true });
    const inputArbitrary = fc.record({
      loudness: fc.array(fc.record({ start: finite(0, 1000), db: finite(-80, 0) }), { maxLength: 60 }),
      silence: fc.array(fc.record({ start: finite(0, 1000), end: finite(0, 1000) }), { maxLength: 10 }),
      scenes: fc.array(finite(0, 1000), { maxLength: 20 }),
      transcript: fc.array(fc.record({ start: finite(0, 1000), end: finite(0, 1000), text: fc.string(), words: fc.array(fc.record({ start: finite(0, 1000), end: finite(0, 1000), word: fc.string() }), { maxLength: 3 }) }), { maxLength: 20 }),
      signals: fc.option(fc.record({ buckets: fc.array(fc.integer({ min: 0, max: 50 }), { maxLength: 40 }), events: fc.array(fc.record({ atSec: finite(-500, 1500), kind: fc.constantFrom("follow", "raid", "cheer", "sub", "host", "marker") }), { maxLength: 20 }) }), { nil: undefined }),
    });

    fc.assert(
      fc.property(inputArbitrary, (raw) => {
        const input: ShortlistInput = {
          loudness: raw.loudness.map((window) => ({ ...window, end: window.start + 1 })),
          silence: raw.silence.map((span) => (span.start <= span.end ? span : { start: span.end, end: span.start })),
          scenes: raw.scenes,
          transcript: raw.transcript.map((segment) => (segment.start <= segment.end ? segment : { start: segment.end, end: segment.start, text: segment.text, words: segment.words })),
          signals: raw.signals === undefined ? undefined : raw.signals,
        };
        const candidates = buildShortlist(input);
        expect(candidates.length).toBeLessThanOrEqual(MAX_CANDIDATES);
        for (const candidate of candidates) {
          const duration = candidate.endSec - candidate.startSec;
          expect(duration).toBeGreaterThanOrEqual(MIN_CLIP_SEC - 1e-6);
          expect(duration).toBeLessThanOrEqual(MAX_CLIP_SEC + 1e-6);
        }
        for (let i = 0; i < candidates.length; i += 1) {
          for (let j = i + 1; j < candidates.length; j += 1) {
            const overlap = Math.min(candidates[i].endSec, candidates[j].endSec) - Math.max(candidates[i].startSec, candidates[j].startSec);
            expect(overlap).toBeLessThanOrEqual(1e-6);
          }
        }
        for (let i = 1; i < candidates.length; i += 1) {
          expect(candidates[i - 1].score).toBeGreaterThanOrEqual(candidates[i].score);
        }
      }),
      { numRuns: 500 },
    );
  });
});
