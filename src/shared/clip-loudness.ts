/**
 * Live loudness for a shoutout clip.
 * The overlay measures while the clip plays, so playback does not wait.
 * This is a short-term estimate, not a full BS.1770 file meter.
 */

/** Dialogue-level target. The shoutout slider scales this afterward. */
export const CLIP_TARGET_LUFS = -16;
/** Below this, hold the current gain so silence is not turned up. */
export const CLIP_LOUDNESS_GATE_LUFS = -70;
/** A whisper can come up, but not without a limit. */
export const CLIP_MAX_BOOST_DB = 18;
export const CLIP_MAX_CUT_DB = 24;
/** How quickly the meter follows the clip. */
export const CLIP_LOUDNESS_WINDOW_SEC = 0.25;

export interface LoudnessState {
  energy: number;
  gain: number;
}

export function initialLoudness(): LoudnessState {
  return { energy: 0, gain: 1 };
}

export function meanSquare(samples: ArrayLike<number>): number {
  const count = samples.length;
  if (count === 0) return 0;
  let sum = 0;
  for (let index = 0; index < count; index += 1) {
    const sample = samples[index] ?? 0;
    sum += sample * sample;
  }
  return sum / count;
}

/** ITU-R BS.1770's offset on a mean square. The caller supplies a weighted signal. */
export function lufsFromMeanSquare(mean: number): number {
  if (!(mean > 0)) return Number.NEGATIVE_INFINITY;
  return -0.691 + 10 * Math.log10(mean);
}

export function leakyMeanSquare(previous: number, sample: number, dtSec: number, windowSec = CLIP_LOUDNESS_WINDOW_SEC): number {
  const base = previous > 0 && Number.isFinite(previous) ? previous : 0;
  if (!(sample >= 0) || !Number.isFinite(sample)) return base;
  const tau = windowSec > 0 ? windowSec : CLIP_LOUDNESS_WINDOW_SEC;
  const dt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
  const alpha = 1 - Math.exp(-dt / tau);
  return base + (sample - base) * alpha;
}

/**
 * Linear gain that would land `measuredLufs` on the target.
 * Null means hold: the signal is silence or not a number.
 */
export function loudnessGain(measuredLufs: number, targetLufs = CLIP_TARGET_LUFS): number | null {
  if (!Number.isFinite(measuredLufs) || measuredLufs <= CLIP_LOUDNESS_GATE_LUFS) return null;
  const db = Math.min(CLIP_MAX_BOOST_DB, Math.max(-CLIP_MAX_CUT_DB, targetLufs - measuredLufs));
  return 10 ** (db / 20);
}

/** Cuts move faster than boosts, so a loud clip ducks before a quiet one creeps up. */
export function smoothGain(current: number, desired: number, dtSec: number): number {
  const from = Number.isFinite(current) && current > 0 ? current : 1;
  const to = Number.isFinite(desired) && desired > 0 ? desired : from;
  const tau = to < from ? 0.05 : 0.35;
  const dt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
  const alpha = 1 - Math.exp(-dt / tau);
  return from + (to - from) * alpha;
}

export function stepLoudness(state: LoudnessState, samples: ArrayLike<number>, dtSec: number): LoudnessState {
  const energy = leakyMeanSquare(state.energy, meanSquare(samples), dtSec);
  const desired = loudnessGain(lufsFromMeanSquare(energy));
  const gain = desired === null ? (Number.isFinite(state.gain) && state.gain > 0 ? state.gain : 1) : smoothGain(state.gain, desired, dtSec);
  return { energy, gain };
}
