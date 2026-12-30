/**
 * The path-free wire form of a run manifest (Phase 4, Wave 4.1; finding F5).
 *
 * The desktop's manifests embed absolute local paths (`JobSource.file.path`) and
 * platform snapshots (broadcaster ids, VOD titles, session times). They are
 * never forwarded verbatim to the hosted worker. This module is the one
 * translation: a pure function, no I/O, that turns a desktop manifest into the
 * shape the worker may receive.
 *
 * The invariant, by construction: the wire form contains no filesystem path, no
 * platform credential, and no LLM key. `WireSource` has no slot for one, so a
 * path is never substituted, truncated, string-hashed, or otherwise smuggled
 * through. A file source is identified only by a fingerprint the caller
 * registered for its source key; a missing fingerprint refuses rather than
 * guesses.
 */

import type { JobManifest, RunSource } from "./highlights";

/** What the worker may know about a local recording: size, probe hash, and duration. */
export interface SourceFingerprint {
  sizeBytes: number;
  probeHash: string;
  durationSec: number;
}

/**
 * One source as the worker sees it. A twitch-vod source carries only the id and
 * duration the worker needs to fetch it; a file source carries only its
 * fingerprint. `keptClaim` is the client's claim that Cantrip already holds
 * this source's artifacts (a kept pool moment); the server verifies the
 * claim by storage lookup at preflight and quotes full when it finds none.
 */
export type WireSource =
  | { kind: "twitch-vod"; vodId: string; durationSec: number; keptClaim: boolean }
  | { kind: "file"; fingerprint: SourceFingerprint; keptClaim: boolean };

/** The wire manifest: source order and keys are preserved from the desktop manifest. */
export interface WireManifest {
  sources: { key: string; source: WireSource }[];
}

/** Raised when a file source has no registered fingerprint; names the offending key. */
export class WireTranslationError extends Error {
  /** The `RunSource.key` that could not be translated. */
  readonly sourceKey: string;

  constructor(sourceKey: string) {
    super(`No source fingerprint is registered for source ${sourceKey}; refusing to translate a file source.`);
    this.name = "WireTranslationError";
    this.sourceKey = sourceKey;
  }
}

export interface WireTranslationInput {
  /** Fingerprints registered per source key (`s1`, `s2`, …). */
  fingerprints: ReadonlyMap<string, SourceFingerprint>;
  /** Source keys the run's review kept. */
  keptKeys: ReadonlySet<string>;
}

/**
 * Translate a desktop manifest into its path-free wire form.
 *
 * A twitch-vod source maps to its vodId and `vodDurationSec`; no broadcaster id,
 * title, or session time crosses. A file source maps to the fingerprint
 * registered under its key. `keptClaim` follows `keptKeys` for every kind.
 */
export function toWireManifest(manifest: JobManifest, input: WireTranslationInput): WireManifest {
  return {
    sources: manifest.sources.map((runSource) => ({
      key: runSource.key,
      source: translateSource(runSource, input),
    })),
  };
}

function translateSource(runSource: RunSource, input: WireTranslationInput): WireSource {
  const keptClaim = input.keptKeys.has(runSource.key);
  const source = runSource.source;
  if (source.kind === "twitch-vod") {
    return { kind: "twitch-vod", vodId: source.vodId, durationSec: source.vodDurationSec, keptClaim };
  }
  const fingerprint = input.fingerprints.get(runSource.key);
  if (!fingerprint) throw new WireTranslationError(runSource.key);
  return { kind: "file", fingerprint: { ...fingerprint }, keptClaim };
}
