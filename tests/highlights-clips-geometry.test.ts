import { describe, expect, it } from "vitest";
import {
  CLIP_MAX_SEC,
  clipPickStates,
  clipTitle,
  durationWithinTolerance,
  formatClipClock,
  planTiles,
  segmentIdFor,
  type ClipTile,
  type SegmentMap,
} from "../src/main/highlights/clips";
import { formatYmd } from "../src/main/highlights/source";
import type { HighlightPick } from "../src/shared/highlights-selection";

const NAME = "Past Broadcast";
const DATE = "2026-12-25";
const DURATION = 3600;

function tiles(picks: readonly HighlightPick[], vodDurationSec = DURATION): ClipTile[] {
  return planTiles(picks, vodDurationSec, NAME, DATE);
}

describe("clip segmentation geometry", () => {
  it("tiles a single short pick with one clip padded on both sides", () => {
    const result = tiles([{ startSec: 10, endSec: 30 }]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      startSec: 5,
      endSec: 35,
      vodOffsetSec: 40,
      durationSec: 40,
      picks: [0],
    });
    expect(result[0]?.title).toBe("Past Broadcast highlight · 2026-12-25 · 0:00–0:40");
    // By construction the pick [10, 30] is inside the clip [0, 40].
    expect(result[0]?.vodOffsetSec - (result[0]?.durationSec ?? 0)).toBeLessThanOrEqual(10);
    expect(result[0]?.vodOffsetSec).toBeGreaterThanOrEqual(30);
  });

  it("clamps a pick at the VOD start to zero, clipping the leading pad", () => {
    const result = tiles([{ startSec: 0, endSec: 20 }]);
    // The span is [0, 25]; the request's leading pad is clipped at 0, so the
    // clip covers exactly [0, 30], never [-5, 30] (#834).
    expect(result[0]).toMatchObject({ startSec: 0, endSec: 25, vodOffsetSec: 30, durationSec: 30 });
    expect(result[0]!.vodOffsetSec - result[0]!.durationSec).toBe(0);
  });

  it("clamps a pick at the VOD end to the duration, clipping the trailing pad", () => {
    const result = tiles([{ startSec: 3580, endSec: 3600 }]);
    // The span is [3575, 3600]; the request's trailing pad is clipped at the
    // VOD duration, so the clip ends at 3600, never 3605 (#834).
    expect(result[0]).toMatchObject({ startSec: 3575, endSec: 3600, vodOffsetSec: 3600, durationSec: 30 });
    expect(result[0]!.vodOffsetSec).toBeLessThanOrEqual(DURATION);
  });

  it("merges two adjacent padded spans into one clip covering both picks", () => {
    const result = tiles([
      { startSec: 10, endSec: 30 },
      { startSec: 30, endSec: 50 },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ startSec: 5, endSec: 55, vodOffsetSec: 60, durationSec: 60, picks: [0, 1] });
  });

  it("tiles a long pick into two overlapping clips", () => {
    const result = tiles([{ startSec: 100, endSec: 190 }]);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ startSec: 95, endSec: 153, vodOffsetSec: 158, durationSec: 60 });
    expect(result[1]).toMatchObject({ startSec: 151, endSec: 195, vodOffsetSec: 200, durationSec: 54 });
    // Adjacent tiles overlap by 2s.
    expect(result[1]?.startSec).toBe((result[0]?.endSec ?? 0) - 2);
    // Both tiles cover the pick.
    expect(result.map((tile) => tile.picks)).toEqual([[0], [0]]);
  });

  it("caps the clip duration at the Twitch maximum for full-size tiles", () => {
    const result = tiles([{ startSec: 100, endSec: 190 }]);
    for (const tile of result) {
      expect(tile.durationSec).toBeLessThanOrEqual(CLIP_MAX_SEC);
    }
  });

  it("holds the coverage invariant for a mixed set of picks", () => {
    const picks: HighlightPick[] = [
      { startSec: 5, endSec: 25 },
      { startSec: 200, endSec: 260 },
      { startSec: 250, endSec: 320 },
    ];
    const result = tiles(picks);
    // Every pick is fully covered by the union of its covering tiles' clips.
    for (const pick of picks) {
      const covering = result.filter((tile) => {
        const clipStart = tile.vodOffsetSec - tile.durationSec;
        return pick.endSec > clipStart && pick.startSec < tile.vodOffsetSec;
      });
      expect(covering.length).toBeGreaterThan(0);
      const coveredStart = Math.min(...covering.map((tile) => tile.vodOffsetSec - tile.durationSec));
      const coveredEnd = Math.max(...covering.map((tile) => tile.vodOffsetSec));
      expect(coveredStart).toBeLessThanOrEqual(pick.startSec);
      expect(coveredEnd).toBeGreaterThanOrEqual(pick.endSec);
    }
  });

  it("derives deterministic segment ids from the tile geometry", () => {
    const a = tiles([{ startSec: 10, endSec: 30 }]);
    const b = tiles([{ startSec: 10, endSec: 30 }]);
    expect(a[0]?.id).toBe(b[0]?.id);
    expect(segmentIdFor(5, 35)).toBe("t5000-35000");
  });
});

describe("clip title and range formatting", () => {
  it("formats the padded fetch range as MM:SS–MM:SS", () => {
    expect(formatClipClock(0)).toBe("0:00");
    expect(formatClipClock(40)).toBe("0:40");
    expect(formatClipClock(90)).toBe("1:30");
    expect(formatClipClock(158)).toBe("2:38");
  });

  it("formats the VOD creation date as YYYY-MM-DD", () => {
    expect(formatYmd(Date.parse("2026-12-25T12:00:00Z"))).toBe("2026-12-25");
  });

  it("builds the clip title per Jay's ruling", () => {
    expect(clipTitle("Stream", "2026-12-25", 0, 40)).toBe("Stream highlight · 2026-12-25 · 0:00–0:40");
  });
});

describe("clip duration tolerance and pick state", () => {
  it("accepts a duration within max(2s, 10%) of the expected", () => {
    expect(durationWithinTolerance(40, 40)).toBe(true);
    expect(durationWithinTolerance(43, 40)).toBe(true);
    expect(durationWithinTolerance(36, 40)).toBe(true);
    // 10% of 40 is 4s, so 5s off is outside.
    expect(durationWithinTolerance(45, 40)).toBe(false);
    // For a short clip the floor is 2s.
    expect(durationWithinTolerance(9, 10)).toBe(true);
    expect(durationWithinTolerance(7.5, 10)).toBe(false);
  });

  it("marks a pick ready only when every covering clip is ready, and muted on overlap", () => {
    const map: SegmentMap = {
      version: 1,
      segments: {
        "t5000-35000": { state: "ready", clipId: "clip-1", localFile: "/runs/x/clips/t5000-35000.mp4" },
      },
    };
    const ready = clipPickStates([{ startSec: 10, endSec: 30 }], DURATION, null, map);
    expect(ready).toEqual([{ startSec: 10, endSec: 30, ready: true, muted: false }]);

    // A persisted `ready` missing either identity is not ready (SB2 nit).
    const noFile = clipPickStates([{ startSec: 10, endSec: 30 }], DURATION, null, {
      version: 1,
      segments: { "t5000-35000": { state: "ready", clipId: "clip-1" } },
    });
    expect(noFile[0]?.ready).toBe(false);
    const noClip = clipPickStates([{ startSec: 10, endSec: 30 }], DURATION, null, {
      version: 1,
      segments: { "t5000-35000": { state: "ready", localFile: "/runs/x/clips/t5000-35000.mp4" } },
    });
    expect(noClip[0]?.ready).toBe(false);

    const failed = clipPickStates([{ startSec: 10, endSec: 30 }], DURATION, null, {
      version: 1,
      segments: { "t5000-35000": { state: "failed", reason: "x" } },
    });
    expect(failed[0]?.ready).toBe(false);

    const muted = clipPickStates([{ startSec: 10, endSec: 30 }], DURATION, [{ offsetSec: 15, durationSec: 5 }], map);
    expect(muted[0]?.muted).toBe(true);

    const notMuted = clipPickStates([{ startSec: 10, endSec: 30 }], DURATION, [{ offsetSec: 100, durationSec: 5 }], map);
    expect(notMuted[0]?.muted).toBe(false);
  });
});
