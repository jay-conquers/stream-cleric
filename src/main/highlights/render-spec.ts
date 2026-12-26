/**
 * The run-level render spec for multi-source runs (#753 MS-5, design §7.2).
 *
 * A multi-source run renders every pick through a normalized intermediate
 * recipe, so the run needs one shared canvas and frame rate. This module
 * derives that spec from the per-source originals — a file source's
 * `probe.json`, a vod source's ready segment records — and persists it as
 * `render-spec.json` in the run directory. Once written it is sticky: previews
 * and the final reel read the same spec, and a re-render after a pick change
 * never changes the canvas mid-run.
 *
 * Single-source runs never call this module; their recipe is unchanged.
 */

import fs from "node:fs";
import path from "node:path";
import type { JobManifest } from "../../shared/highlights";
import { computeRenderSpec, type RenderSpec, type RenderSpecSource } from "../../shared/highlights-render";
import { readSegmentMap } from "./clips";
import { sourceArtifactDir } from "./source-artifacts";

export const RENDER_SPEC_FILE = "render-spec.json";

/**
 * What an incomplete source falls back to. A source should normally resolve
 * fully (a file probe at the source step, a vod segment by the clips phase);
 * this keeps the resolver total when media is missing or an old map predates
 * persisted dimensions.
 */
export const DEFAULT_RENDER_SOURCE: RenderSpecSource = { width: 1920, height: 1080, fps: 30 };

function finitePositive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** Parse a persisted spec. A missing, malformed, or partial file is null. */
export function parseRenderSpec(value: unknown): RenderSpec | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const canvas = row.canvas && typeof row.canvas === "object" && !Array.isArray(row.canvas) ? (row.canvas as Record<string, unknown>) : null;
  if (!canvas) return null;
  const width = finitePositive(canvas.width);
  const height = finitePositive(canvas.height);
  const fps = finitePositive(row.fps);
  if (width === null || height === null || fps === null) return null;
  const rawSources = row.sources && typeof row.sources === "object" && !Array.isArray(row.sources) ? (row.sources as Record<string, unknown>) : null;
  if (!rawSources) return null;
  const sources: Record<string, RenderSpecSource> = {};
  for (const [key, raw] of Object.entries(rawSources)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const source = raw as Record<string, unknown>;
    const sourceWidth = finitePositive(source.width);
    const sourceHeight = finitePositive(source.height);
    const sourceFps = finitePositive(source.fps);
    if (sourceWidth === null || sourceHeight === null || sourceFps === null) return null;
    sources[key] = { width: sourceWidth, height: sourceHeight, fps: sourceFps };
  }
  return { canvas: { width, height }, fps, sources };
}

/** Read the persisted spec, or null when absent or unparseable. */
export function readRenderSpec(runDir: string): RenderSpec | null {
  try {
    return parseRenderSpec(JSON.parse(fs.readFileSync(path.join(runDir, RENDER_SPEC_FILE), "utf8")));
  } catch {
    return null;
  }
}

/** Write the spec at a temporary path in the run dir, then rename it into place. */
export function writeRenderSpec(runDir: string, spec: RenderSpec): void {
  fs.mkdirSync(runDir, { recursive: true });
  const target = path.join(runDir, RENDER_SPEC_FILE);
  const temp = path.join(runDir, `.${RENDER_SPEC_FILE}.tmp-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(temp, JSON.stringify(spec));
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function readProbeSpec(file: string): RenderSpecSource | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const width = finitePositive(parsed.width);
    const height = finitePositive(parsed.height);
    if (width === null || height === null) return null;
    return { width, height, fps: finitePositive(parsed.fps) ?? DEFAULT_RENDER_SOURCE.fps };
  } catch {
    return null;
  }
}

/** The spec of a vod source's ready media: every tile of one VOD shares it. */
function readSegmentSpec(sourceDir: string): RenderSpecSource | null {
  const map = readSegmentMap(sourceDir);
  for (const record of Object.values(map.segments)) {
    if (record.state !== "ready") continue;
    const width = finitePositive(record.width);
    const height = finitePositive(record.height);
    if (width === null || height === null) continue;
    return { width, height, fps: finitePositive(record.fps) ?? DEFAULT_RENDER_SOURCE.fps };
  }
  return null;
}

/** Each source's original media spec, keyed by the manifest's source key. */
export function sourceSpecsForRun(manifest: JobManifest, runDir: string): Record<string, RenderSpecSource> {
  const specs: Record<string, RenderSpecSource> = {};
  for (const runSource of manifest.sources) {
    const sourceDir = sourceArtifactDir(runDir, manifest.sources, runSource.key);
    const spec =
      runSource.source.kind === "twitch-vod"
        ? readSegmentSpec(sourceDir)
        : readProbeSpec(path.join(sourceDir, "probe.json"));
    specs[runSource.key] = spec ?? { ...DEFAULT_RENDER_SOURCE };
  }
  return specs;
}

/**
 * The review/render resolver: return the persisted spec when present, else
 * compute it from the per-source inputs and persist it. The write is
 * best-effort — a read-only run directory must not stop a render that can
 * still use the computed spec in memory.
 */
export function ensureRenderSpec(manifest: JobManifest, runDir: string): RenderSpec {
  const existing = readRenderSpec(runDir);
  if (existing) return existing;
  const spec = computeRenderSpec(sourceSpecsForRun(manifest, runDir));
  try {
    writeRenderSpec(runDir, spec);
  } catch {
    // The in-memory spec is still usable for this render; a later attempt can persist.
  }
  return spec;
}
