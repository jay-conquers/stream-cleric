import { describe, expect, it } from "vitest";
import {
  CLIP_MAX_BOOST_DB,
  CLIP_TARGET_LUFS,
  initialLoudness,
  loudnessGain,
  lufsFromMeanSquare,
  meanSquare,
  stepLoudness,
} from "../src/shared/clip-loudness";

describe("clip loudness", () => {
  it("holds gain on silence and caps a boost or a cut", () => {
    expect(loudnessGain(CLIP_TARGET_LUFS)).toBeCloseTo(1, 5);
    expect(loudnessGain(Number.NEGATIVE_INFINITY)).toBeNull();
    expect(loudnessGain(-80)).toBeNull();
    const boost = loudnessGain(-50);
    expect(boost).toBeCloseTo(10 ** (CLIP_MAX_BOOST_DB / 20), 5);
    expect(loudnessGain(0)).toBeLessThan(0.2);
  });

  it("turns a loud buffer down and a quiet buffer up without waiting to start", () => {
    const loud = new Float32Array(128).fill(0.5);
    let state = initialLoudness();
    for (let step = 0; step < 30; step += 1) state = stepLoudness(state, loud, 0.05);
    expect(state.gain).toBeLessThan(0.6);
    expect(lufsFromMeanSquare(meanSquare(loud))).toBeGreaterThan(CLIP_TARGET_LUFS);

    const quiet = new Float32Array(128).fill(0.02);
    state = initialLoudness();
    for (let step = 0; step < 40; step += 1) state = stepLoudness(state, quiet, 0.05);
    expect(state.gain).toBeGreaterThan(1);

    state = initialLoudness();
    const silent = new Float32Array(128);
    for (let step = 0; step < 10; step += 1) state = stepLoudness(state, silent, 0.05);
    expect(state.gain).toBe(1);
  });
});
