/**
 * Loudness for one shoutout clip.
 * The whole clip is measured once. Playback uses that one gain for the entire clip.
 * A later play of the same clip reuses the measurement.
 * This is an integrated meter (ITU-R BS.1770), not a running level ride.
 */

/** Dialogue-level target. The shoutout slider scales this afterward. */
export const CLIP_TARGET_LUFS = -16;
/** At or below this, the clip is silence. Do not turn it up. */
export const CLIP_LOUDNESS_GATE_LUFS = -70;
/** A whisper can come up, but not without a limit. */
export const CLIP_MAX_BOOST_DB = 18;
export const CLIP_MAX_CUT_DB = 24;
/**
 * Safety ceiling on sample peaks, in dB.
 * The limiter only catches peaks that would clip. It does not ride the clip.
 */
export const CLIP_LIMITER_CEILING_DB = -1.5;

/** Blocks are 400 ms, stepped by 100 ms, the same gating blocks BS.1770 uses. */
const BLOCK_SEC = 0.4;
const HOP_SEC = 0.1;
/** Blocks more than 10 LU below the ungated average are left out. */
const RELATIVE_GATE_DB = 10;
const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 192000;

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface ClipPcm {
  sampleRate: number;
  channels: readonly ArrayLike<number>[];
}

const gains = new Map<string, number>();
const pending = new Map<string, Promise<number>>();

/** ITU-R BS.1770's offset on a mean square. The signal is K-weighted. */
export function lufsFromMeanSquare(mean: number): number {
  if (!(mean > 0) || !Number.isFinite(mean)) return Number.NEGATIVE_INFINITY;
  return -0.691 + 10 * Math.log10(mean);
}

function energyAtLufs(lufs: number): number {
  return 10 ** ((lufs + 0.691) / 10);
}

/**
 * Linear gain that would land `measuredLufs` on the target.
 * Null means hold unity: the signal is silence or not a number.
 */
export function loudnessGain(measuredLufs: number, targetLufs = CLIP_TARGET_LUFS): number | null {
  if (!Number.isFinite(measuredLufs) || measuredLufs <= CLIP_LOUDNESS_GATE_LUFS) return null;
  const db = Math.min(CLIP_MAX_BOOST_DB, Math.max(-CLIP_MAX_CUT_DB, targetLufs - measuredLufs));
  return 10 ** (db / 20);
}

/** The gain to apply. Silence, a failed read, and a bad number stay at 1. */
export function gainForLoudness(measuredLufs: number, targetLufs = CLIP_TARGET_LUFS): number {
  const gain = loudnessGain(measuredLufs, targetLufs);
  return gain === null ? 1 : gain;
}

/**
 * K-weighting stages from BS.1770.
 * The shelf and the high-pass are the coefficients libebur128 derives for `sampleRate`.
 * At 48 kHz they match the coefficients published in the standard.
 */
export function kWeightStages(sampleRate: number): { shelf: BiquadCoeffs; highpass: BiquadCoeffs } {
  const rate = sampleRate > 0 ? sampleRate : 48000;
  let f0 = 1681.974450955533;
  const gainDb = 3.999843853973347;
  let q = 0.7071752369554196;
  let k = Math.tan(Math.PI * f0 / rate);
  const vh = 10 ** (gainDb / 20);
  const vb = vh ** 0.4996667741545416;
  let a0 = 1 + k / q + k * k;
  const shelf: BiquadCoeffs = {
    b0: (vh + (vb * k) / q + k * k) / a0,
    b1: (2 * (k * k - vh)) / a0,
    b2: (vh - (vb * k) / q + k * k) / a0,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / q + k * k) / a0,
  };
  f0 = 38.13547087602444;
  q = 0.5003270373238773;
  k = Math.tan(Math.PI * f0 / rate);
  a0 = 1 + k / q + k * k;
  const highpass: BiquadCoeffs = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / q + k * k) / a0,
  };
  return { shelf, highpass };
}

function applyBiquad(input: ArrayLike<number>, coeffs: BiquadCoeffs): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let index = 0; index < input.length; index += 1) {
    const x0 = input[index] ?? 0;
    const sample = Number.isFinite(x0) ? x0 : 0;
    const y0 = coeffs.b0 * sample + coeffs.b1 * x1 + coeffs.b2 * x2 - coeffs.a1 * y1 - coeffs.a2 * y2;
    out[index] = Math.abs(y0) < 1e-20 ? 0 : y0;
    x2 = x1;
    x1 = sample;
    y2 = y1;
    y1 = out[index];
  }
  return out;
}

function kWeight(samples: ArrayLike<number>, sampleRate: number): Float32Array {
  const { shelf, highpass } = kWeightStages(sampleRate);
  return applyBiquad(applyBiquad(samples, shelf), highpass);
}

/**
 * Gated integrated loudness from block energies.
 * Each energy is the K-weighted mean square of one 400 ms block.
 * A block at or below -70 LUFS is dropped. Blocks more than 10 LU under the
 * average of what remains are dropped too. The result is one level for the clip.
 */
export function integratedLufsFromEnergies(energies: readonly number[]): number {
  const floor = energyAtLufs(CLIP_LOUDNESS_GATE_LUFS);
  let open = 0;
  let openSum = 0;
  for (const energy of energies) {
    if (!(energy >= floor)) continue;
    openSum += energy;
    open += 1;
  }
  if (open === 0) return Number.NEGATIVE_INFINITY;
  const relative = (openSum / open) * 10 ** (-RELATIVE_GATE_DB / 10);
  let kept = 0;
  let keptSum = 0;
  for (const energy of energies) {
    if (!(energy >= floor) || energy < relative) continue;
    keptSum += energy;
    kept += 1;
  }
  if (kept === 0) return Number.NEGATIVE_INFINITY;
  return lufsFromMeanSquare(keptSum / kept);
}

function prefixEnergy(samples: ArrayLike<number>): Float64Array {
  const out = new Float64Array(samples.length + 1);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index] ?? 0;
    const value = Number.isFinite(sample) ? sample : 0;
    out[index + 1] = out[index] + value * value;
  }
  return out;
}

/**
 * Channels the overlay actually plays.
 * One channel is counted twice, because a mono clip is heard on both speakers.
 * A stereo clip uses the left and the right. Extra channels are not part of a shoutout clip.
 */
function meterChannels(channels: readonly ArrayLike<number>[]): { samples: ArrayLike<number>; weight: number }[] {
  const present = channels.filter((channel) => channel && channel.length > 0);
  const first = present[0];
  if (!first) return [];
  if (present.length === 1) return [{ samples: first, weight: 2 }];
  const second = present[1];
  if (!second) return [{ samples: first, weight: 2 }];
  return [
    { samples: first, weight: 1 },
    { samples: second, weight: 1 },
  ];
}

/** Integrated loudness of decoded PCM, in LUFS. Silence and a bad rate come back as -Infinity. */
export function integratedLufs(channels: readonly ArrayLike<number>[] | null | undefined, sampleRate: number): number {
  if (!channels || !Number.isFinite(sampleRate) || sampleRate < MIN_SAMPLE_RATE || sampleRate > MAX_SAMPLE_RATE) {
    return Number.NEGATIVE_INFINITY;
  }
  const selected = meterChannels(channels);
  if (selected.length === 0) return Number.NEGATIVE_INFINITY;
  const weighted = selected.map((channel) => ({
    energy: prefixEnergy(kWeight(channel.samples, sampleRate)),
    weight: channel.weight,
  }));
  const length = weighted.reduce((shortest, channel) => Math.min(shortest, channel.energy.length - 1), weighted[0].energy.length - 1);
  if (length <= 0) return Number.NEGATIVE_INFINITY;
  const block = Math.max(1, Math.round(sampleRate * BLOCK_SEC));
  const hop = Math.max(1, Math.round(sampleRate * HOP_SEC));
  const width = Math.min(block, length);
  const energies: number[] = [];
  for (let start = 0; start + width <= length; start += hop) {
    const end = start + width;
    let energy = 0;
    for (const channel of weighted) {
      energy += channel.weight * ((channel.energy[end] - channel.energy[start]) / width);
    }
    energies.push(energy);
    if (width === length) break;
  }
  return integratedLufsFromEnergies(energies);
}

/** One gain for a decoded clip. Silence stays at 1, and a boost or a cut stays inside the caps. */
export function integratedClipGain(channels: readonly ArrayLike<number>[], sampleRate: number): number {
  return gainForLoudness(integratedLufs(channels, sampleRate));
}

export function cachedClipGain(keys: readonly string[]): number | undefined {
  for (const key of keys) {
    if (!key) continue;
    const found = gains.get(key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function rememberClipGain(keys: readonly string[], gain: number): void {
  if (!(gain > 0) || !Number.isFinite(gain)) return;
  for (const key of keys) {
    if (key) gains.set(key, gain);
  }
}

export function forgetClipGains(): void {
  gains.clear();
  pending.clear();
}

async function readGain(keys: readonly string[], read: () => Promise<ClipPcm>): Promise<number> {
  const pcm = await read();
  const gain = gainForLoudness(integratedLufs(pcm.channels, pcm.sampleRate));
  rememberClipGain(keys, gain);
  return gain;
}

/**
 * Measure `read` once and remember the gain under every key.
 * A cache hit does not call `read`. A thrown read (CORS, a bad file) returns 1 and is not remembered.
 */
export async function loadClipGain(keys: readonly string[], read: () => Promise<ClipPcm>): Promise<number> {
  const found = cachedClipGain(keys);
  if (found !== undefined) return found;
  const id = keys.find((key) => key.length > 0) ?? "";
  const existing = id ? pending.get(id) : undefined;
  if (existing) return existing;
  const promise = readGain(keys, read).catch(() => 1);
  if (id) pending.set(id, promise);
  try {
    return await promise;
  } finally {
    if (id && pending.get(id) === promise) pending.delete(id);
  }
}
