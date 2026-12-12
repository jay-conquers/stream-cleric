import { describe, expect, it } from "vitest";
import {
  CLIP_LIMITER_CEILING_DB,
  CLIP_MAX_BOOST_DB,
  CLIP_MAX_CUT_DB,
  CLIP_TARGET_LUFS,
  cachedClipGain,
  forgetClipGains,
  gainForLoudness,
  integratedClipGain,
  integratedLufs,
  integratedLufsFromEnergies,
  kWeightStages,
  loadClipGain,
  loudnessGain,
  lufsFromMeanSquare,
  type ClipPcm,
} from "../src/shared/clip-loudness";

function energyAt(lufs: number): number {
  return 10 ** ((lufs + 0.691) / 10);
}

function sine(frequency: number, amplitude: number, sampleRate: number, seconds: number): Float32Array {
  const length = Math.round(sampleRate * seconds);
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    out[index] = amplitude * Math.sin((2 * Math.PI * frequency * index) / sampleRate);
  }
  return out;
}

describe("clip loudness", () => {
  it("holds gain on silence and caps a boost or a cut", () => {
    expect(loudnessGain(CLIP_TARGET_LUFS)).toBeCloseTo(1, 5);
    expect(loudnessGain(Number.NEGATIVE_INFINITY)).toBeNull();
    expect(loudnessGain(Number.POSITIVE_INFINITY)).toBeNull();
    expect(loudnessGain(Number.NaN)).toBeNull();
    expect(loudnessGain(-80)).toBeNull();
    expect(loudnessGain(-70)).toBeNull();
    const boost = loudnessGain(-50);
    expect(boost).toBeCloseTo(10 ** (CLIP_MAX_BOOST_DB / 20), 5);
    expect(loudnessGain(0)).toBeCloseTo(10 ** ((CLIP_TARGET_LUFS - 0) / 20), 5);
    expect(loudnessGain(CLIP_TARGET_LUFS + CLIP_MAX_CUT_DB + 6)).toBeCloseTo(10 ** (-CLIP_MAX_CUT_DB / 20), 5);
    expect(gainForLoudness(-80)).toBe(1);
    expect(gainForLoudness(Number.NaN)).toBe(1);
    expect(gainForLoudness(-50)).toBeCloseTo(10 ** (CLIP_MAX_BOOST_DB / 20), 5);
  });

  it("uses the published K-weighting coefficients at 48 kHz", () => {
    const { shelf, highpass } = kWeightStages(48000);
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 12);
    expect(shelf.b1).toBeCloseTo(-2.69169618940638, 12);
    expect(shelf.b2).toBeCloseTo(1.19839281085285, 12);
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 12);
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 12);
    expect(highpass.b0).toBe(1);
    expect(highpass.b1).toBe(-2);
    expect(highpass.b2).toBe(1);
    expect(highpass.a1).toBeCloseTo(-1.99004745483398, 12);
    expect(highpass.a2).toBeCloseTo(0.99007225036621, 12);
    expect(CLIP_LIMITER_CEILING_DB).toBe(-1.5);
  });

  it("gates silence out of the average and keeps one level for the rest", () => {
    const target = energyAt(CLIP_TARGET_LUFS);
    const near = energyAt(CLIP_TARGET_LUFS - 4);
    const quiet = energyAt(-50);
    const silent = energyAt(-80);
    expect(integratedLufsFromEnergies([target, target, target])).toBeCloseTo(CLIP_TARGET_LUFS, 6);
    expect(integratedLufsFromEnergies([target, 0, silent, Number.NaN])).toBeCloseTo(CLIP_TARGET_LUFS, 6);
    expect(integratedLufsFromEnergies([silent, 0])).toBe(Number.NEGATIVE_INFINITY);
    expect(integratedLufsFromEnergies([])).toBe(Number.NEGATIVE_INFINITY);
    const expected = lufsFromMeanSquare((target + near) / 2);
    expect(integratedLufsFromEnergies([target, near, quiet])).toBeCloseTo(expected, 6);
    expect(gainForLoudness(integratedLufsFromEnergies([target]))).toBeCloseTo(1, 5);
    expect(gainForLoudness(Number.NEGATIVE_INFINITY)).toBe(1);
  });

  it("measures a dynamic clip once, between its quiet part and its loud part", () => {
    const sampleRate = 48000;
    const quiet = sine(1000, 0.05, sampleRate, 1);
    const loud = sine(1000, 0.2, sampleRate, 1);
    const whole = new Float32Array(quiet.length + loud.length);
    whole.set(quiet, 0);
    whole.set(loud, quiet.length);
    const gain = integratedClipGain([whole], sampleRate);
    const quietGain = integratedClipGain([quiet], sampleRate);
    const loudGain = integratedClipGain([loud], sampleRate);
    expect(gain).toBeGreaterThan(loudGain);
    expect(gain).toBeLessThan(quietGain);
    expect(integratedClipGain([whole], sampleRate)).toBe(gain);
    expect(integratedLufs([whole, whole], sampleRate)).toBeCloseTo(integratedLufs([whole], sampleRate), 6);
    expect(integratedLufs([], sampleRate)).toBe(Number.NEGATIVE_INFINITY);
    expect(integratedLufs([new Float32Array(0)], sampleRate)).toBe(Number.NEGATIVE_INFINITY);
    expect(integratedLufs([quiet], 0)).toBe(Number.NEGATIVE_INFINITY);
    expect(integratedClipGain([new Float32Array(sampleRate)], sampleRate)).toBe(1);
  });

  it("remembers a clip and falls back to unity when the read fails", async () => {
    forgetClipGains();
    const pcm: ClipPcm = { sampleRate: 48000, channels: [sine(1000, 0.2, 48000, 1)] };
    let reads = 0;
    const load = () => {
      reads += 1;
      return Promise.resolve(pcm);
    };
    const first = await loadClipGain(["slug:clip", "url:/overlay/shoutout-clip/abc"], load);
    const replay = await loadClipGain(["slug:clip", "url:/overlay/shoutout-clip/def"], async () => {
      reads += 1;
      throw new Error("should reuse the slug");
    });
    expect(replay).toBe(first);
    expect(replay).toBeLessThan(1);
    expect(reads).toBe(1);
    expect(cachedClipGain(["url:/overlay/shoutout-clip/abc"])).toBe(first);

    const missed = await loadClipGain(["slug:broken"], async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(missed).toBe(1);
    expect(cachedClipGain(["slug:broken"])).toBeUndefined();
    let recovered = 0;
    const again = await loadClipGain(["slug:broken"], async () => {
      recovered += 1;
      return { sampleRate: 48000, channels: [new Float32Array(48000)] };
    });
    expect(recovered).toBe(1);
    expect(again).toBe(1);
    const cachedSilence = await loadClipGain(["slug:broken"], async () => {
      recovered += 1;
      throw new Error("silence was already measured");
    });
    expect(cachedSilence).toBe(1);
    expect(recovered).toBe(1);

    let shared = 0;
    const pendingRead = () => {
      shared += 1;
      return new Promise<ClipPcm>((resolve) => {
        setTimeout(() => resolve(pcm), 0);
      });
    };
    const [left, right] = await Promise.all([
      loadClipGain(["slug:together"], pendingRead),
      loadClipGain(["slug:together"], pendingRead),
    ]);
    expect(shared).toBe(1);
    expect(left).toBe(right);
    expect(left).toBe(first);
    forgetClipGains();
  });
});
