/**
 * Render-phase orchestration for the highlights pipeline (#431): the reel's
 * two-pass loudnorm, the copy concat, and the thumbnail template renderer. The
 * argument recipes live in `shared/highlights-render.ts`; this module runs them
 * through the media runner and resolves the bundled font. No shell spawns.
 */

import { concatArgs, loudnormApplyArgs, loudnormMeasureArgs, parseLoudnormJson, thumbnailArgs, type ThumbnailRecipe } from "../../shared/highlights-render";
import type { MediaFailure, MediaRunner } from "./media";

/**
 * Run the reel's two-pass loudnorm. Pass 1 measures with
 * `loudnorm=print_format=json`; pass 2 applies the measured values. A missing
 * or unparseable measurement is a structured failure, never a silent fallback.
 */
export async function loudnormTwoPass(media: MediaRunner, input: string, out: string, signal?: AbortSignal): Promise<{ ok: true } | MediaFailure> {
  const measure = await media.run("ffmpeg", loudnormMeasureArgs(input), { signal });
  if (!measure.ok) return measure;
  if (measure.code !== 0) return { ok: false, code: "exit", message: "The reel could not be measured for loudness." };
  const measured = parseLoudnormJson(measure.stderr);
  if (!measured) return { ok: false, code: "exit", message: "The reel could not be measured for loudness." };
  const apply = await media.run("ffmpeg", loudnormApplyArgs(input, measured, out), { signal });
  if (!apply.ok) return apply;
  if (apply.code !== 0) return { ok: false, code: "exit", message: "The reel could not be normalized." };
  return { ok: true };
}

/** Concatenate intermediates in order and return the result of the copy concat. */
export async function concatReel(media: MediaRunner, listPath: string, out: string, signal?: AbortSignal): Promise<{ ok: true } | MediaFailure> {
  const result = await media.run("ffmpeg", concatArgs(listPath, out), { signal });
  if (!result.ok) return result;
  if (result.code !== 0) return { ok: false, code: "exit", message: "The reel could not be assembled." };
  return { ok: true };
}

/** Render one 1280×720 thumbnail JPEG from a frame at `midSec`. */
export async function renderThumbnail(media: MediaRunner, source: string, midSec: number, out: string, recipe: ThumbnailRecipe, signal?: AbortSignal): Promise<{ ok: true } | MediaFailure> {
  const result = await media.run("ffmpeg", thumbnailArgs(source, midSec, out, recipe), { signal });
  if (!result.ok) return result;
  if (result.code !== 0) return { ok: false, code: "exit", message: "The thumbnail could not be rendered." };
  return { ok: true };
}
