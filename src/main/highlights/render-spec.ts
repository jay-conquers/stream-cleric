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
 * A source whose real spec is unresolvable at compute time falls back to the
 * documented default and is recorded in the persisted spec's `defaultedSources`
 * (#802). A defaulted source is recomputed once its real spec becomes
 * resolvable (its clips step later persisted dimensions, or its ready tile can
 * now be probed); a source with a resolved real spec stays sticky exactly as
 * before.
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

/**
 * A seam for probing a ready tile's real dimensions when its segment record
 * carries none (#802). Returns a source spec, or null when the file cannot be
 * probed. The runner wires its `MediaRunner.probe` here; tests inject a fake.
 */
export type RenderSpecProbe = (file: string) => Promise<RenderSpecSource | null>;

function finitePositive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.some((item) => typeof item !== "string" || item === "")) return null;
  return value as string[];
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
  const defaultedSources = stringList(row.defaultedSources) ?? [];
  return { canvas: { width, height }, fps, sources, ...(defaultedSources.length > 0 ? { defaultedSources } : {}) };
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

/**
 * The spec of a vod source's ready media: every tile of one VOD shares it. A
 * ready record that persists dimensions answers directly; a ready record with
 * none (a pool-seeded segment, or an old map) is probed from its local file
 * when a probe is available (#802). When neither the record nor its probe
 * yields dimensions, the scan continues to later ready records, since a later
 * one may persist dimensions or probe successfully.
 */
async function readSegmentSpec(sourceDir: string, probe?: RenderSpecProbe): Promise<RenderSpecSource | null> {
  const map = readSegmentMap(sourceDir);
  for (const record of Object.values(map.segments)) {
    if (record.state !== "ready") continue;
    const width = finitePositive(record.width);
    const height = finitePositive(record.height);
    if (width !== null && height !== null) {
      return { width, height, fps: finitePositive(record.fps) ?? DEFAULT_RENDER_SOURCE.fps };
    }
    if (record.localFile && probe) {
      const probed = await probe(record.localFile).catch(() => null);
      if (probed) return probed;
    }
    // No dimensions here and the probe found nothing: keep scanning, a later
    // ready record may still resolve the source's spec.
  }
  return null;
}

/** The per-source resolution for a run: the real specs plus which keys were defaulted. */
export interface SourceSpecsResult {
  specs: Record<string, RenderSpecSource>;
  /** Source keys whose real spec was unresolvable and fell back to the default. */
  defaulted: string[];
}

/** Each source's original media spec, keyed by the manifest's source key, and the defaulted set. */
export async function sourceSpecsForRun(manifest: JobManifest, runDir: string, probe?: RenderSpecProbe): Promise<SourceSpecsResult> {
  const specs: Record<string, RenderSpecSource> = {};
  const defaulted: string[] = [];
  for (const runSource of manifest.sources) {
    const sourceDir = sourceArtifactDir(runDir, manifest.sources, runSource.key);
    const spec =
      runSource.source.kind === "twitch-vod"
        ? await readSegmentSpec(sourceDir, probe)
        : readProbeSpec(path.join(sourceDir, "probe.json"));
    if (spec) {
      specs[runSource.key] = spec;
    } else {
      specs[runSource.key] = { ...DEFAULT_RENDER_SOURCE };
      defaulted.push(runSource.key);
    }
  }
  return { specs, defaulted };
}

function withDefaulted(spec: RenderSpec, defaulted: readonly string[]): RenderSpec {
  return defaulted.length > 0 ? { ...spec, defaultedSources: [...defaulted] } : spec;
}

/**
 * The review/render resolver: return the persisted spec when present, else
 * compute it from the per-source inputs and persist it. The write is
 * best-effort — a read-only run directory must not stop a render that can
 * still use the computed spec in memory.
 *
 * A persisted spec is sticky for every source whose real spec was resolved,
 * but a source that was defaulted is recomputed once its real spec becomes
 * resolvable (#802): its fresh spec replaces the fallback and the shared
 * canvas/fps are recomputed from the merged set. A source whose media is
 * genuinely still missing keeps the fallback for that render.
 */
export async function ensureRenderSpec(manifest: JobManifest, runDir: string, probe?: RenderSpecProbe): Promise<RenderSpec> {
  const existing = readRenderSpec(runDir);
  // A fully resolved persisted spec is sticky with no further I/O: only a spec
  // carrying defaulted sources needs the per-source resolution below.
  if (existing && (existing.defaultedSources ?? []).length === 0) return existing;
  const resolved = await sourceSpecsForRun(manifest, runDir, probe);
  if (!existing) {
    const spec = withDefaulted(computeRenderSpec(resolved.specs), resolved.defaulted);
    try {
      writeRenderSpec(runDir, spec);
    } catch {
      // The in-memory spec is still usable for this render; a later attempt can persist.
    }
    return spec;
  }
  const defaulted = (existing.defaultedSources ?? []).filter((key) => manifest.sources.some((runSource) => runSource.key === key));
  const nowResolvable = defaulted.filter((key) => !resolved.defaulted.includes(key));
  if (nowResolvable.length === 0) return existing;
  const merged = { ...existing.sources };
  for (const key of nowResolvable) {
    merged[key] = resolved.specs[key] as RenderSpecSource;
  }
  const remainingDefaulted = defaulted.filter((key) => resolved.defaulted.includes(key));
  const spec = withDefaulted(computeRenderSpec(merged), remainingDefaulted);
  try {
    writeRenderSpec(runDir, spec);
  } catch {
    // Best-effort persist; the recomputed spec is still usable in memory.
  }
  return spec;
}
