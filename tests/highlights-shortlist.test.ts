import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  buildShortlist,
  EVENT_MAX_SEC,
  MAX_CANDIDATES,
  MAX_CLIP_SEC,
  MIN_CLIP_SEC,
  MIN_GAP_SEC,
  type ShortlistInput,
  type ShortlistSegment,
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
          // Event candidates are deliberately not clamped to MAX_CLIP_SEC (#903),
          // but the hard event cap applies to every one of them (#903 cap); every
          // moment window keeps the clip cap.
          if (candidate.parts === undefined) expect(duration).toBeLessThanOrEqual(MAX_CLIP_SEC + 1e-6);
          else expect(duration).toBeLessThanOrEqual(EVENT_MAX_SEC + 1e-6);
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

describe("event activity percentile (#903 Part A tuning)", () => {
  /*
   * The activity threshold is the run's own 85th-percentile dB, so only the
   * loudest ~15% of a run can cluster into an event. These two 300s runs pin
   * that boundary from both sides, on behaviour alone:
   *
   *   A — 45s loud (15% of the run, three 15s runs 15s apart): one event, 0–75s.
   *   B — 60s loud (20% of the run, one run): no event at all.
   *
   * The old above-median rule (median -50 dB in both) made B a 60s event, so B
   * fails if the threshold reverts toward the middle of the distribution. A
   * fails if the threshold climbs to the 90th percentile or higher, where the
   * 15% tier no longer clears it. Between them the pair brackets the setting to
   * the 80–85% band on behaviour alone, which is what makes this a pin on
   * EVENT_ACTIVITY_PERCENTILE rather than a snapshot of its value.
   */
  it("clusters a run whose loud tier is 15% of the total into one event", () => {
    const loudness = Array.from({ length: 300 }, (_, index) => loud(index, -50));
    for (const from of [0, 30, 60]) {
      for (let start = from; start < from + 15; start += 1) loudness[start] = loud(start, -10);
    }

    const candidates = buildShortlist({ loudness, silence: [], scenes: [], transcript: [] });
    const events = candidates.filter((candidate) => candidate.parts !== undefined);
    expect(events).toHaveLength(1);
    expect(events[0]?.startSec).toBe(0);
    expect(events[0]?.endSec).toBe(75);
  });

  it("forms no event when the loud tier is 20% of the run, though the median rule did", () => {
    const loudness = Array.from({ length: 300 }, (_, index) => loud(index, -50));
    for (let start = 0; start < 60; start += 1) loudness[start] = loud(start, -10);

    const candidates = buildShortlist({ loudness, silence: [], scenes: [], transcript: [] });

    // 60s of unbroken loud gameplay is no longer event activity: the 85th
    // percentile sits at the loud tier, and activity must be above it.
    expect(candidates.filter((candidate) => candidate.parts !== undefined)).toHaveLength(0);
    // The loud seconds are still above the median, so the #902 seed path keeps
    // proposing moment candidates there — that path is unchanged by the tuning.
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((candidate) => candidate.seeds.includes("loudness"))).toBe(true);
  });
});

describe("natural-length expansion (#902)", () => {
  function segment(start: number, end: number, text = ""): { start: number; end: number; text: string; words: [] } {
    return { start, end, text, words: [] };
  }

  it("expands too-short snapped windows to varied natural lengths on continuous speech", () => {
    // 3–7s segments separated by 0.5–2s gaps: a run of continuous speech.
    const lengths = [3.4, 5.2, 4.6, 6.4, 3.1, 5.8, 4.2, 6.1, 3.6, 5.4, 4.9, 6.2];
    const gaps = [0.7, 1.3, 0.5, 1.8, 0.9, 1.1, 0.6, 1.6, 0.8, 1.2, 1.0, 0.5];
    const transcript: ShortlistSegment[] = [];
    let cursor = 0;
    for (let index = 0; index < lengths.length; index += 1) {
      transcript.push(segment(cursor, cursor + lengths[index]));
      cursor += lengths[index] + gaps[index];
    }

    // One loud second inside segments 1, 4, 7, and 10, far enough apart to stay
    // distinct after merging.
    const loudness = Array.from({ length: Math.ceil(cursor) + 1 }, (_, index) => loud(index, -40));
    for (const start of [5, 24, 41, 59]) loudness[start] = loud(start, -5);

    const candidates = buildShortlist({ loudness, silence: [], scenes: [], transcript });
    const durations = candidates.map((candidate) => candidate.endSec - candidate.startSec);

    expect(candidates.length).toBeGreaterThanOrEqual(2);
    for (const duration of durations) {
      expect(duration).toBeGreaterThanOrEqual(MIN_CLIP_SEC - 1e-9);
      expect(duration).toBeLessThanOrEqual(MAX_CLIP_SEC + 1e-9);
      // Padding forces exactly MIN_CLIP_SEC; these windows must not be padded.
      expect(duration).not.toBeCloseTo(MIN_CLIP_SEC, 9);
    }
    expect(new Set(durations.map((duration) => duration.toFixed(3))).size).toBeGreaterThan(1);

    // Expanded edges land on transcript segment boundaries, never mid-segment.
    for (const candidate of candidates) {
      expect(transcript.some((entry) => Math.abs(entry.start - candidate.startSec) < 1e-9)).toBe(true);
      expect(transcript.some((entry) => Math.abs(entry.end - candidate.endSec) < 1e-9)).toBe(true);
    }
  });

  it("pads to the floor when the segment is isolated or the transcript is empty", () => {
    const isolatedLoudness = Array.from({ length: 40 }, (_, index) => loud(index, -30));
    isolatedLoudness[20] = loud(20, -4);
    const isolated = buildShortlist({
      loudness: isolatedLoudness,
      silence: [],
      scenes: [],
      transcript: [segment(18, 22)],
    });
    expect(isolated).toHaveLength(1);
    expect(isolated[0].endSec - isolated[0].startSec).toBeCloseTo(MIN_CLIP_SEC, 9);
    expect(isolated[0].startSec).toBeCloseTo(15, 9);

    const silentLoudness = Array.from({ length: 40 }, (_, index) => loud(index, -30));
    silentLoudness[30] = loud(30, -4);
    const noTranscript = buildShortlist({ loudness: silentLoudness, silence: [], scenes: [], transcript: [] });
    expect(noTranscript).toHaveLength(1);
    expect(noTranscript[0].endSec - noTranscript[0].startSec).toBeCloseTo(MIN_CLIP_SEC, 9);
    expect(noTranscript[0].startSec).toBeCloseTo(25.5, 9);
  });

  it("stops at MAX_CLIP_SEC on a dense run, keeping the start", () => {
    const transcript = [segment(0, 3), segment(3.5, 95), segment(95.5, 140)];
    const loudness = Array.from({ length: 145 }, (_, index) => loud(index, -40));
    loudness[1] = loud(1, -4); // seed at 1.5s, inside the first 3s segment

    const candidates = buildShortlist({ loudness, silence: [], scenes: [], transcript });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].startSec).toBe(0);
    expect(candidates[0].endSec).toBe(MAX_CLIP_SEC);
    expect(candidates[0].endSec - candidates[0].startSec).toBe(MAX_CLIP_SEC);
  });
});
