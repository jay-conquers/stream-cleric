/**
 * Pure render recipe builders for the highlights render phase (#431).
 *
 * These produce ffmpeg argument arrays (never a shell) and the small parsers
 * that go with them, so the recipes are testable without ffmpeg — the same
 * shape as HL1's scan arg builders. The loudness numbers here are the product
 * defaults; the channel-branding asset set from STYLE.md is not shipped, so
 * the thumbnail title is generic text over the frame.
 */

import { normalizeSourceKey } from "./highlights-source-key";

/** The reel's two-pass loudnorm target: ≈ −14 LUFS integrated, TP −1. */
export const REEL_LOUDNORM_I = -14;
export const REEL_LOUDNORM_TP = -1;
export const REEL_LOUDNORM_LRA = 11;

export const THUMBNAIL_WIDTH = 1280;
export const THUMBNAIL_HEIGHT = 720;

function sec(value: number): string {
  return Math.max(0, value).toFixed(3);
}

function duration(startSec: number, endSec: number): string {
  return Math.max(0, endSec - startSec).toFixed(3);
}

/**
 * Keep the source resolution; round odd width/height down by at most one pixel
 * because H.264/yuv420p requires even dimensions. No scaling cap and no frame
 * rate conversion — the reel preserves the recording's resolution and fps.
 */
const EVEN_DIMENSIONS = "scale=w='trunc(iw/2)*2':h='trunc(ih/2)*2'";

/**
 * Cut one pick to the uniform intermediate spec: H.264 + AAC at the source
 * resolution (even dimensions only), `faststart`. Used for both the review
 * previews and the reel's concat inputs, so the two always match.
 */
export function intermediateArgs(source: string, startSec: number, endSec: number, out: string): string[] {
  return [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    sec(startSec),
    "-t",
    duration(startSec, endSec),
    "-i",
    source,
    "-vf",
    EVEN_DIMENSIONS,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "48000",
    "-movflags",
    "+faststart",
    out,
  ];
}

/**
 * One source's original media spec, as the normalized multi-source render
 * (design §7.2) needs it.
 */
export interface RenderSpecSource {
  width: number;
  height: number;
  fps: number;
}

/**
 * The run-level render spec (design §7.2): one shared canvas and frame rate for
 * every intermediate, plus each source's original dimensions. Persisted as
 * `render-spec.json` on a multi-source run and never recomputed once written,
 * so previews and the final reel always agree.
 */
export interface RenderSpec {
  canvas: { width: number; height: number };
  fps: number;
  sources: Record<string, RenderSpecSource>;
  /**
   * The source keys whose per-source spec fell back to the default because
   * their real media spec was unresolvable at compute time (#802). A source in
   * this list is recomputed once its real spec becomes resolvable; sources
   * with resolved real specs stay sticky exactly as before.
   */
  defaultedSources?: string[];
}

/** The canvas cap: full HD. A larger source is scaled to fit inside this. */
export const RENDER_CANVAS_MAX_WIDTH = 1920;
export const RENDER_CANVAS_MAX_HEIGHT = 1080;
/** The frame-rate cap. */
export const RENDER_FPS_MAX = 60;

/** Round down to an even, positive dimension (H.264/yuv420p requires it). */
function evenDimension(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Compute the run-level render spec from per-source originals.
 *
 * The canvas is the largest source resolution (by area), scaled down
 * proportionally only when it exceeds 1920×1080. No source is ever downscaled
 * to match a worse one. Dimensions are rounded down to even so yuv420p can
 * encode. The frame rate is the highest source fps, capped at 60.
 *
 * An unknown or incomplete source falls back to the existing default source
 * spec at the call site; this pure function assumes positive numbers and keeps
 * a full-HD fallback for an empty/non-positive input.
 */
export function computeRenderSpec(sources: Record<string, RenderSpecSource>): RenderSpec {
  let largestWidth = 0;
  let largestHeight = 0;
  let largestArea = -1;
  let fps = 0;
  for (const spec of Object.values(sources)) {
    const width = positive(spec.width, 0);
    const height = positive(spec.height, 0);
    const area = width * height;
    if (area > largestArea) {
      largestArea = area;
      largestWidth = width;
      largestHeight = height;
    }
    fps = Math.max(fps, positive(spec.fps, 0));
  }
  let width = largestWidth > 0 ? largestWidth : RENDER_CANVAS_MAX_WIDTH;
  let height = largestHeight > 0 ? largestHeight : RENDER_CANVAS_MAX_HEIGHT;
  if (width > RENDER_CANVAS_MAX_WIDTH || height > RENDER_CANVAS_MAX_HEIGHT) {
    const scale = Math.min(RENDER_CANVAS_MAX_WIDTH / width, RENDER_CANVAS_MAX_HEIGHT / height);
    width *= scale;
    height *= scale;
  }
  return {
    canvas: { width: evenDimension(width), height: evenDimension(height) },
    fps: fps > 0 ? Math.min(RENDER_FPS_MAX, fps) : 30,
    sources,
  };
}

function fpsText(value: number): string {
  const fps = Math.min(RENDER_FPS_MAX, Math.max(1, value));
  return Number.isInteger(fps) ? String(fps) : fps.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

export interface NormalizedIntermediateOptions {
  /**
   * Whether the source segment has an audio stream. `false` adds a synthesized
   * silence track for the segment's full length, so every normalized
   * intermediate has the identical one-video + one-stereo-audio layout.
   */
  hasAudio?: boolean;
}

/**
 * The normalized multi-source intermediate recipe (design §7.2), beside — and
 * deliberately separate from — `intermediateArgs`, whose single-source output
 * stays byte-for-byte unchanged.
 *
 * One pick cut to one uniform intermediate: scale to FIT the canvas preserving
 * aspect, pad to fill (never crop, never stretch), force square pixels, conform
 * to the run fps, and encode H.264/yuv420p with today's preset and CRF. Audio is
 * AAC 48 kHz, stereo, 128k; an audio-less segment gets synthesized silence.
 */
export function normalizedIntermediateArgs(
  source: string,
  startSec: number,
  endSec: number,
  out: string,
  spec: RenderSpec,
  options: NormalizedIntermediateOptions = {},
): string[] {
  const { width, height } = spec.canvas;
  const vf =
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
    `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,` +
    `setsar=1,fps=${fpsText(spec.fps)},format=yuv420p`;
  const length = duration(startSec, endSec);
  const args = ["-y", "-hide_banner", "-loglevel", "error", "-ss", sec(startSec), "-t", length, "-i", source];
  const hasAudio = options.hasAudio !== false;
  if (!hasAudio) {
    // A full-length silent stereo source: same channel layout and sample rate
    // as the real-audio recipe, so the concat demuxer sees uniform streams.
    args.push("-f", "lavfi", "-t", length, "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
  }
  args.push(
    "-vf",
    vf,
    "-map",
    "0:v:0",
    "-map",
    hasAudio ? "0:a:0" : "1:a:0",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    out,
  );
  return args;
}

/** The concat demuxer list file contents: one `file '…'` line per intermediate. */
export function concatList(files: readonly string[]): string {
  return files.map((file) => `file '${file.replace(/'/g, "'\\''")}'`).join("\n") + "\n";
}

/** Concatenate the uniform intermediates into one reel in selection order. */
export function concatArgs(listPath: string, out: string): string[] {
  return ["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", "-movflags", "+faststart", out];
}

/** Pass 1 of the reel's two-pass loudnorm: measure and print the values as JSON. */
export function loudnormMeasureArgs(input: string): string[] {
  return ["-hide_banner", "-i", input, "-af", `loudnorm=I=${REEL_LOUDNORM_I}:TP=${REEL_LOUDNORM_TP}:LRA=${REEL_LOUDNORM_LRA}:print_format=json`, "-f", "null", "-"];
}

/** The measured values pass 1 printed, carried into pass 2. */
export interface LoudnormMeasured {
  i: number;
  tp: number;
  lra: number;
  thresh: number;
  offset: number;
}

/**
 * Parse the `loudnorm=print_format=json` block from stderr. loudnorm prints the
 * JSON at the end of the stream; the block is flat, so the first `{…}` pair
 * that carries `input_i` is the measurement.
 */
export function parseLoudnormJson(stderr: string): LoudnormMeasured | null {
  const start = stderr.indexOf("{");
  if (start < 0) return null;
  const end = stderr.indexOf("}", start);
  if (end < 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stderr.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const row = parsed as Record<string, unknown>;
  const num = (value: unknown): number => (typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN);
  const values = [num(row.input_i), num(row.input_tp), num(row.input_lra), num(row.input_thresh), num(row.target_offset)];
  if (!values.every(Number.isFinite)) return null;
  const [i, tp, lra, thresh, offset] = values as number[];
  return { i, tp, lra, thresh, offset };
}

/** Pass 2 of the reel's loudnorm: apply the measured values from pass 1. */
export function loudnormApplyArgs(input: string, measured: LoudnormMeasured, out: string): string[] {
  const af =
    `loudnorm=I=${REEL_LOUDNORM_I}:TP=${REEL_LOUDNORM_TP}:LRA=${REEL_LOUDNORM_LRA}` +
    `:measured_I=${measured.i}:measured_TP=${measured.tp}:measured_LRA=${measured.lra}` +
    `:measured_thresh=${measured.thresh}:offset=${measured.offset}:linear=true`;
  return [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    input,
    "-af",
    af,
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "48000",
    "-movflags",
    "+faststart",
    out,
  ];
}

/**
 * Escape one drawtext `text` value. drawtext splits on `:` and treats `%`,
 * `\`, and quotes specially, so user title text is neutralized before it is
 * dropped into the filter graph.
 */
export function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/:/g, "\\:")
    .replace(/,/g, "\\,")
    .replace(/'/g, "\\'")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/;/g, "\\;");
}

/** Escape a path for `fontfile='…'`. Single quotes are the one metacharacter. */
function escapeFontPath(path: string): string {
  return path.replace(/'/g, "'\\''");
}

export interface ThumbnailRecipe {
  line1: string;
  line2: string;
  fontPath: string;
  /** Optional user-supplied logo image overlaid top-right at a fixed relative size. */
  logoPath: string | null;
}

/**
 * The two thumbnail source frames: option A is the first pick's midpoint,
 * option B is the midpoint of the pick whose overlapping candidate scored
 * highest. With a single pick (or no scored candidates), both fall back to the
 * first/last pick so the two options still differ when they can.
 */
export function thumbnailOptionMidpoints(picks: readonly { startSec: number; endSec: number }[], candidates: readonly { startSec: number; endSec: number; score: number }[]): { a: number; b: number } {
  const midpoint = (start: number, end: number): number => (start + end) / 2;
  const first = picks[0];
  const a = first ? midpoint(first.startSec, first.endSec) : 0;
  let bestIndex = -1;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < picks.length; index += 1) {
    const pick = picks[index];
    if (!pick) continue;
    const overlap = candidates.filter((candidate) => candidate.endSec > pick.startSec && candidate.startSec < pick.endSec);
    const score = overlap.reduce((best, candidate) => Math.max(best, candidate.score), Number.NEGATIVE_INFINITY);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  }
  const chosen = bestIndex >= 0 ? picks[bestIndex] : picks[picks.length - 1] ?? first;
  const b = chosen ? midpoint(chosen.startSec, chosen.endSec) : a;
  return { a, b };
}

/**
 * Four distinct thumbnail midpoints for the single-source pair (#912). `a`
 * and `b` are exactly `thumbnailOptionMidpoints`' pair. `c` and `d` are the
 * next distinct pick midpoints in preference order: picks ranked by their best
 * overlapping candidate score (the same scoring option B uses), ties by pick
 * order, walking [first pick, ...ranked picks] and keeping only a value that
 * differs from every midpoint already collected. Null when the pool runs out;
 * a single pick always has c and d null.
 */
export function thumbnailOptionMidpointsQuad(
  picks: readonly { startSec: number; endSec: number }[],
  candidates: readonly { startSec: number; endSec: number; score: number }[],
): { a: number; b: number; c: number | null; d: number | null } {
  const midpoint = (start: number, end: number): number => (start + end) / 2;
  const { a, b } = thumbnailOptionMidpoints(picks, candidates);
  if (picks.length === 0) return { a, b, c: null, d: null };

  const ranked = picks
    .map((pick, index) => {
      const overlap = candidates.filter((candidate) => candidate.endSec > pick.startSec && candidate.startSec < pick.endSec);
      const score = overlap.reduce((best, candidate) => Math.max(best, candidate.score), Number.NEGATIVE_INFINITY);
      return { index, score };
    })
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((row) => picks[row.index])
    .filter((pick): pick is { startSec: number; endSec: number } => pick !== undefined);

  const first = picks[0];
  const collected = [a, b];
  let c: number | null = null;
  let d: number | null = null;
  for (const pick of [first, ...ranked]) {
    if (!pick) continue;
    const value = midpoint(pick.startSec, pick.endSec);
    if (collected.includes(value)) continue;
    collected.push(value);
    if (c === null) c = value;
    else if (d === null) d = value;
    if (c !== null && d !== null) break;
  }
  return { a, b, c, d };
}

/** A thumbnail midpoint together with the source key of the pick that produced it (#753 MS-7). */
export interface SourcedThumbnailMidpoint {
  midSec: number;
  sourceKey: string;
}

/**
 * The source-aware midpoint pair for a multi-source run's shared reel options
 * (#753 MS-7). Option A is the first pick's midpoint; option B is the midpoint
 * of the pick whose overlapping candidate scored highest. Each midpoint carries
 * the source key of the pick that won it, and a pick is scored only against
 * candidates from its OWN source, so one stream's strong candidate can never
 * select another stream's pick. Null means there was no pick to resolve.
 */
export function thumbnailOptionMidpointsBySource(
  picks: readonly { startSec: number; endSec: number; sourceKey?: string }[],
  candidates: readonly { startSec: number; endSec: number; score: number; sourceKey?: string }[],
): { a: SourcedThumbnailMidpoint | null; b: SourcedThumbnailMidpoint | null } {
  const midpoint = (start: number, end: number): number => (start + end) / 2;
  const first = picks[0];
  const a = first ? { midSec: midpoint(first.startSec, first.endSec), sourceKey: normalizeSourceKey(first.sourceKey) } : null;
  let bestIndex = -1;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < picks.length; index += 1) {
    const pick = picks[index];
    if (!pick) continue;
    const sourceKey = normalizeSourceKey(pick.sourceKey);
    const overlap = candidates.filter(
      (candidate) => normalizeSourceKey(candidate.sourceKey) === sourceKey
        && candidate.endSec > pick.startSec
        && candidate.startSec < pick.endSec,
    );
    const score = overlap.reduce((best, candidate) => Math.max(best, candidate.score), Number.NEGATIVE_INFINITY);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  }
  const chosen = bestIndex >= 0 ? picks[bestIndex] : picks[picks.length - 1] ?? first;
  const b = chosen ? { midSec: midpoint(chosen.startSec, chosen.endSec), sourceKey: normalizeSourceKey(chosen.sourceKey) } : null;
  return { a, b };
}

/**
 * Build the 1280×720 JPEG thumbnail: cover-crop the frame, darken the bottom
 * with a gradient, draw the two title lines in the bundled font, and overlay a
 * logo when one is supplied. All via `-filter_complex` and arg arrays.
 */
export function thumbnailArgs(source: string, midSec: number, out: string, recipe: ThumbnailRecipe): string[] {
  const args = ["-y", "-hide_banner", "-loglevel", "error", "-ss", sec(midSec), "-i", source];
  if (recipe.logoPath) args.push("-i", recipe.logoPath);

  const line1 = escapeDrawtext(recipe.line1);
  const line2 = escapeDrawtext(recipe.line2);
  const font = escapeFontPath(recipe.fontPath);

  const parts: string[] = [];
  parts.push(`[0:v]scale=${THUMBNAIL_WIDTH}:${THUMBNAIL_HEIGHT}:force_original_aspect_ratio=increase,crop=${THUMBNAIL_WIDTH}:${THUMBNAIL_HEIGHT},format=yuv420p[bg]`);
  parts.push(`gradients=s=${THUMBNAIL_WIDTH}x400:c0=black@0:c1=black@0.75:x0=0:y0=0:x1=0:y1=400:type=linear[grad]`);
  parts.push(`[bg][grad]overlay=0:320[base]`);
  parts.push(`[base]drawtext=fontfile='${font}':text='${line1}':fontcolor=white:fontsize=56:x=64:y=520:shadowcolor=black@0.8:shadowx=2:shadowy=2[one]`);
  parts.push(`[one]drawtext=fontfile='${font}':text='${line2}':fontcolor=white:fontsize=40:x=64:y=596:shadowcolor=black@0.8:shadowx=2:shadowy=2[two]`);
  if (recipe.logoPath) {
    parts.push(`[1:v]scale=w=256:h=-2[logo]`);
    parts.push(`[two][logo]overlay=W-w-32:32[out]`);
  } else {
    parts.push(`[two]null[out]`);
  }

  args.push("-filter_complex", parts.join(";"), "-map", "[out]", "-frames:v", "1", "-q:v", "4", out);
  return args;
}

/**
 * The styled thumbnail recipe (#913): extract the same frame as `thumbnailArgs`,
 * then composite a pre-rendered 1280×720 RGBA overlay PNG at 0:0. The legacy
 * `thumbnailArgs` above stays byte-for-byte untouched; a profile is the only
 * trigger for this recipe.
 */
export function styledThumbnailArgs(source: string, midSec: number, out: string, overlayPng: string): string[] {
  const args = ["-y", "-hide_banner", "-loglevel", "error", "-ss", sec(midSec), "-i", source, "-i", overlayPng];
  const parts: string[] = [];
  parts.push(`[0:v]scale=${THUMBNAIL_WIDTH}:${THUMBNAIL_HEIGHT}:force_original_aspect_ratio=increase,crop=${THUMBNAIL_WIDTH}:${THUMBNAIL_HEIGHT},format=rgba[bg]`);
  parts.push(`[bg][1:v]overlay=0:0,format=yuv420p[out]`);
  args.push("-filter_complex", parts.join(";"), "-map", "[out]", "-frames:v", "1", "-q:v", "4", out);
  return args;
}
