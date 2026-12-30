/**
 * `hosted.json`: the sidecar that parks a hosted run's progress beside its
 * manifest (Phase 5, Wave 5.3).
 *
 * The v3 manifest stays exactly what the local runner writes; nothing hosted
 * is added to it. The sidecar carries the job id, the client reference, the
 * stage, the preflight quote, and per-source bundle/segment-map/upload state.
 * It never carries a token: the grant stays in the vault and the access token
 * stays in memory.
 *
 * The `bundleFile` is a local absolute path. It is read by the orchestrator and
 * never placed in a request body: only the wire manifest's fingerprint leaves
 * the machine.
 */

import fs from "node:fs";
import path from "node:path";
import { enqueueDurableWrite } from "../../shared/durable-write";
import { HOSTED_STAGES, type HostedStage, type CantripPreflightQuote } from "../../shared/cantrip";
import type { SourceFingerprint } from "../../shared/highlights-wire";

export const HOSTED_SIDECAR_FILE = "hosted.json";

/** One contiguous piece of the bundle: where it sits in the object and its source. */
export interface HostedSegmentMapEntry {
  objectStartSec: number;
  objectEndSec: number;
  sourceStartSec: number;
  sourceEndSec: number;
}

/** One source's prepared and uploaded state. */
export interface HostedSidecarSource {
  /** Empty when prep found the source quiet (no bundle). */
  segmentMap: HostedSegmentMapEntry[];
  fingerprint: SourceFingerprint | null;
  /** Absolute local path to the bundle; null when quiet. Never sent anywhere. */
  bundleFile: string | null;
  /** The PUT and completion both landed. */
  uploaded: boolean;
  /** Prep found no candidate moments; the source is reported, not uploaded. */
  quiet: boolean;
}

export interface HostedSidecar {
  version: 1;
  jobId: string | null;
  clientReference: string;
  stage: HostedStage;
  quote: CantripPreflightQuote | null;
  sources: Record<string, HostedSidecarSource>;
  /** The line the run card shows for the current stage. */
  detail: string;
}

export function hostedSidecarPath(runDir: string): string {
  return path.join(runDir, HOSTED_SIDECAR_FILE);
}

/** Read a run's sidecar. A missing, unreadable, or malformed file reads as null. */
export function readHostedSidecar(runDir: string): HostedSidecar | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(hostedSidecarPath(runDir), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const row = parsed as Record<string, unknown>;
    if (row.version !== 1 || typeof row.clientReference !== "string" || typeof row.stage !== "string") return null;
    if (!(HOSTED_STAGES as readonly string[]).includes(row.stage)) return null;
    const sources: Record<string, HostedSidecarSource> = {};
    if (row.sources && typeof row.sources === "object" && !Array.isArray(row.sources)) {
      for (const [key, value] of Object.entries(row.sources as Record<string, unknown>)) {
        const source = sidecarSourceFrom(value);
        if (source) sources[key] = source;
      }
    }
    return {
      version: 1,
      jobId: typeof row.jobId === "string" && row.jobId ? row.jobId : null,
      clientReference: row.clientReference,
      stage: row.stage as HostedStage,
      quote: quoteFrom(row.quote),
      sources,
      detail: typeof row.detail === "string" ? row.detail : "",
    };
  } catch {
    return null;
  }
}

/** Write a run's sidecar through the durable lane. */
export function writeHostedSidecar(runDir: string, sidecar: HostedSidecar): Promise<void> {
  return enqueueDurableWrite(hostedSidecarPath(runDir), Buffer.from(JSON.stringify(sidecar)), { missingDirectoryIsBenign: true });
}

/** Terminal stages stop polling and never re-attach. */
export function isHostedStageTerminal(stage: HostedStage): boolean {
  return stage === "completed" || stage === "failed" || stage === "cancelled" || stage === "expired";
}

/**
 * Whether a run has a hosted sidecar still in flight. The startup reconcile
 * consults this so a parked hosted run is not marked interrupted before the
 * orchestrator can re-attach.
 */
export function hostedRunIsResumable(runDir: string): boolean {
  const sidecar = readHostedSidecar(runDir);
  return sidecar !== null && !isHostedStageTerminal(sidecar.stage);
}

function sidecarSourceFrom(value: unknown): HostedSidecarSource | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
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
    segmentMap,
    fingerprint: fingerprintFrom(row.fingerprint),
    bundleFile: typeof row.bundleFile === "string" && row.bundleFile ? row.bundleFile : null,
    uploaded: row.uploaded === true,
    quiet: row.quiet === true,
  };
}

function fingerprintFrom(value: unknown): SourceFingerprint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.sizeBytes !== "number" || typeof row.probeHash !== "string" || typeof row.durationSec !== "number") return null;
  return { sizeBytes: row.sizeBytes, probeHash: row.probeHash, durationSec: row.durationSec };
}

function quoteFrom(value: unknown): CantripPreflightQuote | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.quoteId !== "string" || typeof row.countsNeeded !== "number") return null;
  const sources = Array.isArray(row.sources)
    ? row.sources.flatMap((source) => {
        if (!source || typeof source !== "object" || Array.isArray(source)) return [];
        const item = source as Record<string, unknown>;
        if (typeof item.key !== "string" || typeof item.freshOrKept !== "string" || typeof item.mediaSeconds !== "number") return [];
        return [{
          key: item.key,
          freshOrKept: item.freshOrKept,
          mediaSeconds: item.mediaSeconds,
          ...(item.keptClaimRejected === true ? { keptClaimRejected: true } : {}),
        }];
      })
    : [];
  return {
    quoteId: row.quoteId,
    countsNeeded: row.countsNeeded,
    sources,
    expiresAt: typeof row.expiresAt === "string" ? row.expiresAt : null,
  };
}
