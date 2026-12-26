import { describe, expect, it } from "vitest";
import {
  mapSignalsToRecording,
  signalsOverlapRecording,
  SIGNALS_BUCKET_MS,
  type HighlightSignals,
} from "../src/shared/highlights-signals";
import { buildShortlist } from "../src/shared/highlights-shortlist";

function signals(startedAtMs: number, buckets: number[], events: HighlightSignals["events"] = []): HighlightSignals {
  return { version: 1, startedAtMs, buckets, events };
}

describe("signal bucket slicing (B1)", () => {
  it("drops leading buckets when the session opened before the source zero", () => {
    const sourceStartMs = 1_030_000;
    const session = signals(1_000_000, [0, 1, 0, 0, 0, 0, 0, 0, 30, 0, 1]);
    // shift = floor((1_000_000 - 1_030_000) / 5000) = -6 → drop the first 6.
    expect(mapSignalsToRecording(session, sourceStartMs).buckets).toEqual([0, 0, 30, 0, 1]);
  });

  it("pads leading zeros when the session opened after the source zero", () => {
    const sourceStartMs = 1_000_000;
    const session = signals(1_015_000, [5, 6]);
    // shift = floor(15_000 / 5000) = 3 → prepend 3 zeros.
    expect(mapSignalsToRecording(session, sourceStartMs).buckets).toEqual([0, 0, 0, 5, 6]);
  });

  it("leaves buckets unchanged when aligned with the source zero", () => {
    const sourceStartMs = 1_000_000;
    const session = signals(1_000_000, [1, 2, 3]);
    expect(mapSignalsToRecording(session, sourceStartMs).buckets).toEqual([1, 2, 3]);
  });

  it("keeps events mapped to exact recording-relative seconds", () => {
    const sourceStartMs = 1_030_000;
    const session = signals(1_000_000, [], [
      { atMs: 1_000_000, kind: "follow" },
      { atMs: 1_045_000, kind: "raid", magnitude: 42 },
    ]);
    const mapped = mapSignalsToRecording(session, sourceStartMs);
    expect(mapped.events).toEqual([
      { atSec: -30, kind: "follow" },
      { atSec: 15, kind: "raid", magnitude: 42 },
    ]);
  });

  it("reports overlap from the sliced bucket span, not the raw session span", () => {
    const sourceStartMs = 1_030_000;
    // Session opened 30s before the source zero and ran 30s into it.
    const overlapping = signals(1_000_000, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    expect(signalsOverlapRecording(overlapping, sourceStartMs, 60)).toBe(true);

    // Session opened before the source zero and ended before it: every bucket is dropped.
    const before = signals(1_000_000, [1, 1, 1]);
    expect(signalsOverlapRecording(before, sourceStartMs, 60)).toBe(false);

    // Session opened after the recording ended: the padded span does not reach the window.
    const after = signals(1_100_000, [1, 1]);
    expect(signalsOverlapRecording(after, sourceStartMs, 60)).toBe(false);
  });
});

describe("candidate equivalence (design §9 exit criterion)", () => {
  it("builds identical shortlist candidates from a streamed session and a record-start session", () => {
    const recordingStartMs = 1_030_000;
    const recordingDurationSec = 60;

    // (a) A session that opened at stream-start, idled 30s, then the recording
    // started; the beside-file is mapped at the recording's zero.
    const streamed = signals(1_000_000, [0, 1, 0, 0, 0, 0, 0, 0, 30, 0, 1], [
      { atMs: 1_045_000, kind: "raid", magnitude: 42 },
    ]);

    // (b) The same activity in a session that opened at record-start.
    const recordStart = signals(1_030_000, [0, 0, 30, 0, 1], [
      { atMs: 1_045_000, kind: "raid", magnitude: 42 },
    ]);

    const mappedA = mapSignalsToRecording(streamed, recordingStartMs);
    const mappedB = mapSignalsToRecording(recordStart, recordingStartMs);

    expect(mappedA.buckets).toEqual(mappedB.buckets);
    expect(mappedA.events).toEqual(mappedB.events);

    const candidatesA = buildShortlist({
      loudness: [],
      silence: [],
      scenes: [],
      transcript: [],
      signals: mappedA,
    });
    const candidatesB = buildShortlist({
      loudness: [],
      silence: [],
      scenes: [],
      transcript: [],
      signals: mappedB,
    });

    expect(candidatesA.length).toBeGreaterThan(0);
    expect(candidatesA).toEqual(candidatesB);
  });
});

describe("bucket width", () => {
  it("is five seconds, the unit the slicer reasons in", () => {
    expect(SIGNALS_BUCKET_MS).toBe(5_000);
  });
});
