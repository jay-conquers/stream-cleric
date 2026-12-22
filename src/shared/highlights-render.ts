/**
 * Pure render recipe builders for the highlights render phase (#431).
 *
 * These produce ffmpeg argument arrays (never a shell) and the small parsers
 * that go with them, so the recipes are testable without ffmpeg — the same
 * shape as HL1's scan arg builders. The loudness and pool numbers here are the
 * product defaults; the channel-branding asset set from STYLE.md is not
 * shipped, so the thumbnail title is generic text over the frame.
 */

/** The reel's two-pass loudnorm target: ≈ −14 LUFS integrated, TP −1. */
export const REEL_LOUDNORM_I = -14;
export const REEL_LOUDNORM_TP = -1;
export const REEL_LOUDNORM_LRA = 11;

/** Pool-clip spec: 800×450 at 60 fps, loudnorm I = −29, TP = −9. */
export const POOL_WIDTH = 800;
export const POOL_HEIGHT = 450;
export const POOL_FPS = 60;
export const POOL_LOUDNORM_I = -29;
export const POOL_LOUDNORM_TP = -9;
export const POOL_LOUDNORM_LRA = 11;

export const THUMBNAIL_WIDTH = 1280;
export const THUMBNAIL_HEIGHT = 720;

function sec(value: number): string {
  return Math.max(0, value).toFixed(3);
}

function duration(startSec: number, endSec: number): string {
  return Math.max(0, endSec - startSec).toFixed(3);
}

/** Scale that keeps the source resolution and only caps it at 1080p. */
const CAP_1080P = "scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";

/**
 * Cut one pick to the uniform intermediate spec: H.264 + AAC, source
 * resolution up to 1080p, `faststart`. Used for both the review previews and
 * the reel's concat inputs, so the two always match.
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
    CAP_1080P,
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

/** Cut one pick to the pool spec: 800×450, 60 fps, H.264/yuv420p, AAC 48 kHz, loudnorm I = −29. */
export function poolArgs(source: string, startSec: number, endSec: number, out: string): string[] {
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
    `scale=${POOL_WIDTH}:${POOL_HEIGHT}:force_original_aspect_ratio=decrease,pad=${POOL_WIDTH}:${POOL_HEIGHT}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
    "-r",
    String(POOL_FPS),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-pix_fmt",
    "yuv420p",
    "-af",
    `loudnorm=I=${POOL_LOUDNORM_I}:TP=${POOL_LOUDNORM_TP}:LRA=${POOL_LOUDNORM_LRA}`,
    "-c:a",
    "aac",
    "-ar",
    "48000",
    "-b:a",
    "128k",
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
