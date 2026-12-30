/**
 * The per-source prep record (`hosted-prep.json`) that makes prep idempotent.
 *
 * It records the produced bundle's fingerprint and its segment map beside the
 * source's other artifacts. A later prep reuses the bundle only when its bytes
 * still hash to `fingerprint.probeHash` and its size still matches — the bytes
 * on disk are the authority, never the file's name or timestamp.
 */

import fs from "node:fs";
import path from "node:path";
import { enqueueDurableWrite } from "../../shared/durable-write";
import type { SourceFingerprint } from "../../shared/highlights-wire";
import type { HostedSegmentMapEntry } from "./hosted-sidecar";

export const HOSTED_PREP_FILE = "hosted-prep.json";
export const HOSTED_BUNDLE_FILE = "hosted-bundle.mp4";

export interface HostedPrepRecord {
  fingerprint: SourceFingerprint;
  segmentMap: HostedSegmentMapEntry[];
  /** The bundle's file name inside the source's artifact dir. */
  bundleFile: string;
  /**
   * The tile ids the bundle was stitched from (VOD prep). A bundle whose
   * recorded tile set still matches the current plan is reused untouched;
   * absent for file prep, whose ranges are derived fresh each time.
   */
  tileIds?: string[];
}

export function hostedPrepPath(sourceDir: string): string {
  return path.join(sourceDir, HOSTED_PREP_FILE);
}

/** Read a source's prep record. Missing or malformed reads as null. */
export function readHostedPrepRecord(sourceDir: string): HostedPrepRecord | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(hostedPrepPath(sourceDir), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const row = parsed as Record<string, unknown>;
    if (!row.fingerprint || typeof row.fingerprint !== "object" || Array.isArray(row.fingerprint)) return null;
    const fingerprint = row.fingerprint as Record<string, unknown>;
    if (typeof fingerprint.sizeBytes !== "number" || typeof fingerprint.probeHash !== "string" || typeof fingerprint.durationSec !== "number") return null;
    const segmentMap: HostedSegmentMapEntry[] = [];
    if (Array.isArray(row.segmentMap)) {
      for (const entry of row.segmentMap) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const item = entry as Record<string, unknown>;
        if (
          typeof item.objectStartSec !== "number" ||
          typeof item.objectEndSec !== "number" ||
          typeof item.sourceStartSec !== "number" ||
          typeof item.sourceEndSec !== "number"
        ) continue;
        segmentMap.push({
          objectStartSec: item.objectStartSec,
          objectEndSec: item.objectEndSec,
          sourceStartSec: item.sourceStartSec,
          sourceEndSec: item.sourceEndSec,
        });
      }
    }
    return {
      fingerprint: {
        sizeBytes: fingerprint.sizeBytes,
        probeHash: fingerprint.probeHash,
        durationSec: fingerprint.durationSec,
      },
      segmentMap,
      bundleFile: typeof row.bundleFile === "string" && row.bundleFile ? row.bundleFile : HOSTED_BUNDLE_FILE,
      ...(Array.isArray(row.tileIds)
        ? { tileIds: row.tileIds.filter((item): item is string => typeof item === "string") }
        : {}),
    };
  } catch {
    return null;
  }
}

export function writeHostedPrepRecord(sourceDir: string, record: Omit<HostedPrepRecord, "bundleFile">): Promise<void> {
  const value: HostedPrepRecord = { ...record, bundleFile: HOSTED_BUNDLE_FILE };
  return enqueueDurableWrite(hostedPrepPath(sourceDir), Buffer.from(JSON.stringify(value)), { missingDirectoryIsBenign: true });
}
