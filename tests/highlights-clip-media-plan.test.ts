import { describe, expect, it } from "vitest";
import {
  planPickMedia,
  planTiles,
  segmentIdFor,
  type ClipTile,
  type SegmentMap,
} from "../src/main/highlights/clips";
import type { HighlightPick } from "../src/shared/highlights-selection";

const DURATION = 3600;

/** A ready segment map for every tile, with the downloaded file path a plan reads. */
function readyMap(tiles: readonly ClipTile[]): SegmentMap {
  const segments: SegmentMap["segments"] = {};
  for (const tile of tiles) {
    segments[tile.id] = {
      state: "ready",
      clipId: `clip-${tile.id}`,
      localFile: `/runs/x/clips/${tile.id}.mp4`,
      durationSec: tile.durationSec,
    };
  }
  return { version: 1, segments };
}

function plan(picks: readonly HighlightPick[], map: SegmentMap) {
  return planPickMedia(picks, DURATION, map, () => true);
}

describe("clip media plan (#443 CP-6)", () => {
  it("maps a single-tile pick to one range inside the tile file", () => {
    const picks = [{ startSec: 10, endSec: 30 }];
    const tiles = planTiles(picks, DURATION, "", "");
    const [result] = plan(picks, readyMap(tiles));
    expect(result).toMatchObject({
      index: 0,
      startSec: 10,
      endSec: 30,
      ready: true,
      ranges: [
        {
          segmentId: segmentIdFor(5, 35),
          file: `/runs/x/clips/${segmentIdFor(5, 35)}.mp4`,
          // The clip covers VOD [0, 40], so the pick is file [10, 30].
          inSec: 10,
          outSec: 30,
        },
      ],
    });
  });

  it("splits a pick spanning a tile boundary into disjoint, contiguous ranges", () => {
    const picks = [{ startSec: 100, endSec: 190 }];
    const tiles = planTiles(picks, DURATION, "", "");
    const [result] = plan(picks, readyMap(tiles));
    expect(result?.ready).toBe(true);
    // First tile covers VOD [98, 158]; the pick's first slice is [100, 158].
    expect(result?.ranges[0]).toMatchObject({ segmentId: segmentIdFor(95, 153), inSec: 2, outSec: 60 });
    // Second tile covers VOD [146, 200]; the remaining slice is [158, 190].
    expect(result?.ranges[1]).toMatchObject({ segmentId: segmentIdFor(151, 195), inSec: 12, outSec: 44 });
    // No frame is used twice and no part of the pick is missing.
    const covered = result?.ranges.reduce((sum, range) => sum + (range.outSec - range.inSec), 0) ?? 0;
    expect(covered).toBeCloseTo(90, 6);
  });

  it("maps a pick at the VOD start against the clip's actual zero, with no pre-VOD pad", () => {
    const picks = [{ startSec: 0, endSec: 20 }];
    const tiles = planTiles(picks, DURATION, "", "");
    // The leading pad is clipped at 0, so VOD 0 is file second 0 (#834).
    expect(tiles[0]?.vodOffsetSec - (tiles[0]?.durationSec ?? 0)).toBe(0);
    const [result] = plan(picks, readyMap(tiles));
    expect(result?.ready).toBe(true);
    expect(result?.ranges).toEqual([
      { segmentId: segmentIdFor(0, 25), file: `/runs/x/clips/${segmentIdFor(0, 25)}.mp4`, inSec: 0, outSec: 20 },
    ]);
  });

  it("carries a segment's measured hasAudio into its media range (#844)", () => {
    const picks = [{ startSec: 10, endSec: 30 }];
    const tiles = planTiles(picks, DURATION, "", "");
    const map = readyMap(tiles);
    map.segments[segmentIdFor(5, 35)]!.hasAudio = false;
    const [result] = plan(picks, map);
    expect(result?.ranges[0]?.hasAudio).toBe(false);

    const withAudio = readyMap(tiles);
    withAudio.segments[segmentIdFor(5, 35)]!.hasAudio = true;
    expect(plan(picks, withAudio)[0]?.ranges[0]?.hasAudio).toBeUndefined();
  });

  it("makes a pick unrenderable when one covering segment is not ready, naming the reason", () => {
    const picks = [{ startSec: 100, endSec: 190 }];
    const tiles = planTiles(picks, DURATION, "", "");
    const map = readyMap(tiles);
    const second = segmentIdFor(151, 195);
    map.segments[second] = { state: "failed", reason: "The clip is still processing." };
    const [result] = plan(picks, map);
    expect(result?.ready).toBe(false);
    expect(result?.reason).toBe("The clip is still processing.");
    // The plan still lists both slices; the unready one has no file.
    expect(result?.ranges).toHaveLength(2);
    expect(result?.ranges[1]).toMatchObject({ segmentId: second, file: null });
  });

  it("does not trust a ready record whose downloaded file is gone", () => {
    const picks = [{ startSec: 10, endSec: 30 }];
    const tiles = planTiles(picks, DURATION, "", "");
    const map = readyMap(tiles);
    const [result] = planPickMedia(picks, DURATION, map, () => false);
    expect(result?.ready).toBe(false);
    expect(result?.reason).toBe("The downloaded clip is missing from this run.");
  });

  it("reports still-fetching media as not ready", () => {
    const picks = [{ startSec: 10, endSec: 30 }];
    const tiles = planTiles(picks, DURATION, "", "");
    const map = readyMap(tiles);
    map.segments[segmentIdFor(5, 35)] = { state: "confirmed", clipId: "clip-1" };
    const [result] = plan(picks, map);
    expect(result?.ready).toBe(false);
    expect(result?.reason).toBe("The clip media is still being fetched.");
  });
});
