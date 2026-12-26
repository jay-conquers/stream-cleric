/**
 * Assembly seeding (design §6.4, built for MS-6): the duplicate-clip guard.
 *
 * MS-6's assembly copies a pool entry's saved moment into a target run's
 * source. Before it runs the clips step, it seeds that source's segment map
 * from the entry's pool provenance, so the clips step NEVER re-creates a clip
 * that already exists — a seeded segment carries a `clipId`, and the existing
 * ensure invariant never re-creates a segment with a `clipId`.
 *
 * Two provenance shapes seed differently:
 *   - `tiles` (copied media): one `ready` record per tile, its `localFile`
 *     rebased to the pool media file, so the plans read the pool media directly.
 *   - `clipRefs` (no media copied yet): one `confirmed` record per ref, so the
 *     clips step re-downloads the clip and never re-creates it.
 */

import fs from "node:fs";
import path from "node:path";
import type { JobManifest } from "../../shared/highlights";
import type { PoolEntry } from "../../shared/highlights-pool";
import { planTiles, readSegmentMap, segmentIdFor, writeSegmentMap, type SegmentMap, type SegmentRecord } from "./clips";
import { sourceArtifactDir, sourceForKey } from "./source-artifacts";

export interface SeedSourceInput {
  runDir: string;
  manifest: JobManifest;
  /** The target source's key. */
  sourceKey: string;
  /** The pick the entry covers (its range on the target source's timeline). */
  pick: { startSec: number; endSec: number };
  /**
   * The target source's current picks, when the target run has a selection.
   * The clipRefs path plans over this full pick set so a tile the origin run
   * merged with a neighbouring pick reproduces under the same id; when absent,
   * `seedRecords` falls back to the entry's own pick range as a one-pick list.
   */
  picks?: { startSec: number; endSec: number }[];
  /** The pool provenance to seed from. */
  entry: PoolEntry;
  /** The pool media directory for this entry: `<pool media root>/<poolId>`. */
  poolMediaDir: string;
}

/**
 * The segment records an entry seeds into a target source's map. Tile geometry
 * (segment ids) derives from the manifest's coverage fields, exactly as
 * `planTiles` would produce for the same ranges.
 */
export function seedRecords(input: SeedSourceInput): Record<string, SegmentRecord> {
  const source = sourceForKey(input.manifest.sources, input.sourceKey)?.source;
  if (!source || source.kind !== "twitch-vod") return {};

  // Identity guard: the pool entry's origin must be this target source's own
  // VOD — same kind, same vodId, same broadcaster. A mismatched entry would
  // seed records for the wrong VOD, and the clips step would then download the
  // origin's clips against the target source.
  const origin = input.entry.origin.source;
  if (origin.kind !== "twitch-vod" || origin.vodId !== source.vodId || origin.broadcasterId !== source.broadcasterId) {
    return {};
  }

  const records: Record<string, SegmentRecord> = {};
  const tiles = input.entry.tiles;
  if (tiles && tiles.length > 0) {
    for (const tile of tiles) {
      // A `ready` record must name a real pool file: skip any tile whose
      // `poolFile` is not a plain file name (a separator or `..` traversal), or
      // whose file is not on disk. Skipping is per tile — valid tiles still seed.
      if (!isPlainFileName(tile.poolFile)) continue;
      const localFile = path.join(input.poolMediaDir, tile.poolFile);
      if (!fs.existsSync(localFile)) continue;
      records[segmentIdFor(tile.coverageStartSec, tile.coverageEndSec)] = {
        state: "ready",
        clipId: tile.clipId,
        localFile,
        durationSec: tile.durationSec,
      };
    }
    return records;
  }

  // clipRefs carry no coverage fields, so the tile geometry is re-derived from
  // the target source's pick set (as `planTiles` would) and each ref is matched
  // to its tile by `vodOffsetSec`. Planning the full pick set reproduces the
  // origin's merged tiles, so a ref for a pick that shared a tile with a
  // neighbour still lands under that merged tile's id; a ref matching no tile
  // after planning the full set names a moment outside the target selection.
  const planned = planTiles(input.picks ?? [input.pick], source.vodDurationSec, "", "");
  for (const ref of input.entry.origin.clipRefs ?? []) {
    const tile = planned.find((candidate) => Math.abs(candidate.vodOffsetSec - ref.vodOffsetSec) < 0.5);
    if (!tile) continue;
    records[segmentIdFor(tile.startSec, tile.endSec)] = { state: "confirmed", clipId: ref.clipId };
  }
  return records;
}

/** Seed a target source's segment map from a pool entry (read → merge → write). */
export async function seedSourceFromPool(input: SeedSourceInput): Promise<SegmentMap> {
  const sourceDir = sourceArtifactDir(input.runDir, input.manifest.sources, input.sourceKey);
  const map = readSegmentMap(sourceDir);
  for (const [id, record] of Object.entries(seedRecords(input))) {
    map.segments[id] = record;
  }
  await writeSegmentMap(sourceDir, map);
  return map;
}

/**
 * Whether a pool tile's `poolFile` is a plain file name safe to `path.join`
 * under the pool media dir: not empty, not `.`/`..`, and containing no path
 * separator. Anything else could escape the media dir.
 */
function isPlainFileName(name: string): boolean {
  if (name === "" || name === "." || name === "..") return false;
  return !name.includes("/") && !name.includes("\\");
}
