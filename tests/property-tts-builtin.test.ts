/**
 * Property tests for the built-in speech normalizer. The ranges below are read
 * from the clamps in `normalizeBuiltinTts` (src/shared/tts-builtin.ts); if a
 * clamp changes there, this table must change with it.
 */

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  LENGTH_SCALE_MAX,
  LENGTH_SCALE_MIN,
  normalizeBuiltinTts,
  ttsSavePatch,
  type BuiltinTtsSettings,
} from "../src/shared/tts-builtin";

/** Numbers at and beyond both edges of a range, plus the values that break naive coercion. */
function boundaryNumber(min: number, max: number): fc.Arbitrary<number> {
  const span = Math.max(1, Math.abs(max - min));
  const lowest = Math.ceil(min - span * 10) - 1;
  const highest = Math.floor(max + span * 10) + 1;
  return fc.oneof(
    fc.integer({ min: lowest, max: Math.floor(min) - 1 }),
    fc.integer({ min: Math.ceil(max) + 1, max: highest }),
    fc.double({ min: min - span, max: min, noNaN: true }),
    fc.double({ min: max, max: max + span, noNaN: true }),
    fc.constantFrom(
      min,
      max,
      min - 1,
      max + 1,
      min - span * 10,
      max + span * 10,
      0,
      -1,
      Number.MAX_SAFE_INTEGER,
      -Number.MAX_SAFE_INTEGER,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ),
  );
}

const wildNumber = fc.oneof(
  fc.integer({ min: -250_000, max: 250_000 }),
  fc.double({ min: -10_000, max: 10_000, noNaN: true }),
  fc.constantFrom(
    0,
    -1,
    1,
    0.5,
    2,
    42,
    100,
    -20,
    1e9,
    -1e9,
    Number.MAX_SAFE_INTEGER,
    -Number.MAX_SAFE_INTEGER,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ),
);

const wildString = fc.oneof(
  fc.string({ maxLength: 30 }),
  fc.constantFrom(
    "",
    " ",
    "   ",
    "#fff",
    "#FFFFFF",
    "not a color",
    "/tmp/piper",
    "\0bad",
    "x".repeat(600),
    "voice.pth",
    "a/b.pth",
    "a/b/c.pth",
  ),
);

const pronunciation = fc.record({ from: wildString, to: wildString }, { requiredKeys: [] });
const platformFlags = fc.record({ twitch: fc.boolean(), youtube: fc.boolean(), kick: fc.boolean() }, { requiredKeys: [] });

/** A structured record with every field the normalizer reads, in and out of range. */
const ttsRecord = fc.record(
  {
    mode: fc.constantFrom("builtin", "external", "other", 0, null, true),
    piperBin: wildString,
    modelPath: wildString,
    speakerName: wildString,
    lengthScale: wildNumber,
    noiseScale: wildNumber,
    noiseW: wildNumber,
    sentenceSilence: wildNumber,
    cardFontId: fc.constantFrom("", "abc", "0123456789abcdef0123456789abcdef", 42),
    cardSmoothing: fc.boolean(),
    cardImagePath: wildString,
    cardX: wildNumber,
    cardY: wildNumber,
    cardWidth: wildNumber,
    cardFontSize: wildNumber,
    cardColor: wildString,
    cardAlign: fc.constantFrom("left", "center", "right", "justify", 1, null),
    cardTextX: wildNumber,
    cardTextY: wildNumber,
    cardTextWidth: wildNumber,
    cardShow: fc.boolean(),
    cardNameLayout: fc.constantFrom("name-above", "name-message", "message", "bogus", 0),
    cardNameColor: wildString,
    cardNameSize: wildNumber,
    cardPlate: fc.boolean(),
    cardPlateFill: wildString,
    cardPlateBorder: wildString,
    cardPlateBorderWidth: wildNumber,
    cardPlatePadding: wildNumber,
    cardPlateMaxWidth: wildNumber,
    cardPlateOpacity: wildNumber,
    cardPlateRadius: wildNumber,
    cardWidthMode: fc.constantFrom("fixed", "fit", "bogus", 0),
    cardOutline: fc.boolean(),
    cardOutlineColor: wildString,
    cardOutlineWidth: wildNumber,
    cardInset: fc.boolean(),
    cardInsetColor: wildString,
    cardInsetWidth: wildNumber,
    cardShadow: fc.constantFrom("soft", "hard", "none", "bogus", 0),
    cardShadowColor: wildString,
    cardShadowOffset: wildNumber,
    cardBadge: fc.boolean(),
    cardBadgeTwitch: wildString,
    cardBadgeYoutube: wildString,
    cardBadgeKick: wildString,
    cardBadgeTest: wildString,
    cardBadgeSize: wildNumber,
    cardBadgeColor: wildString,
    cardProgress: fc.boolean(),
    cardProgressFill: wildString,
    cardProgressTrack: wildString,
    cardProgressHeight: wildNumber,
    cardLineHeight: wildNumber,
    cardMotion: fc.boolean(),
    cardMotionStyle: fc.constantFrom("smooth", "stepped", "bogus", 0),
    outputDeviceId: wildString,
    pronunciations: fc.array(pronunciation, { maxLength: 3 }),
    maxChars: wildNumber,
    alertMaxChars: wildNumber,
    maxQueue: wildNumber,
    cooldownMs: wildNumber,
    userCooldownMs: wildNumber,
    maxAgeSec: wildNumber,
    maxPlaySec: wildNumber,
    broadcasterExempt: fc.boolean(),
    volume: wildNumber,
    gainDb: wildNumber,
    commandAudience: fc.constantFrom("everyone", "subs", "vips", "mods", "owner", 0),
    bitsMin: wildNumber,
    superChatMin: wildNumber,
    giftWindowSec: wildNumber,
    raidDelaySec: wildNumber,
    alertPerMinute: wildNumber,
    blockedWords: fc.array(wildString, { maxLength: 3 }),
    blockedUsers: fc.array(wildString, { maxLength: 3 }),
    eventKinds: fc.array(fc.constantFrom("follow", "sub", "subgift", "bogus", ""), { maxLength: 4 }),
    events: fc.boolean(),
    readSubMessage: fc.boolean(),
    dismissedBuiltinBanner: fc.boolean(),
    engine: fc.constantFrom("piper", "system", "espeak", "other", 0),
    scalesCustom: fc.boolean(),
    templates: fc.record({ follow: wildString, raid: wildString, cheer: wildString }, { requiredKeys: [] }),
    triggerPlatforms: fc.record({ command: platformFlags, raid: platformFlags }, { requiredKeys: [] }),
    characterVoice: wildString,
    characterPitch: wildNumber,
    characterLengthScale: wildNumber,
    characterIndexRate: wildNumber,
    characterDevice: fc.constantFrom("auto", "cpu", "cuda", "rocm", "mps", "gpu", 0),
    characterVoicesDir: wildString,
    characterVoicePrecision: fc.constantFrom("fp32", "fp16", "FP16", " fp16", "", 0, null, true),
  },
  { requiredKeys: [] },
);

type NumericField = {
  readonly field: keyof BuiltinTtsSettings;
  readonly min: number;
  readonly max: number;
  /** `characterLengthScale` keeps null as "follow the base voice". */
  readonly nullable?: boolean;
};

/** Every numeric field `normalizeBuiltinTts` clamps, with the clamp in the source. */
const CLAMPED_NUMERIC_FIELDS: readonly NumericField[] = [
  { field: "lengthScale", min: LENGTH_SCALE_MIN, max: LENGTH_SCALE_MAX },
  { field: "noiseScale", min: 0, max: 1 },
  { field: "noiseW", min: 0, max: 1 },
  { field: "sentenceSilence", min: 0, max: 2 },
  { field: "cardX", min: 0, max: 100 },
  { field: "cardY", min: 0, max: 90 },
  { field: "cardWidth", min: 10, max: 100 },
  { field: "cardFontSize", min: 12, max: 160 },
  { field: "cardTextX", min: 0, max: 100 },
  { field: "cardTextY", min: 0, max: 100 },
  { field: "cardTextWidth", min: 10, max: 100 },
  { field: "cardNameSize", min: 12, max: 160 },
  { field: "cardPlateBorderWidth", min: 0, max: 24 },
  { field: "cardPlatePadding", min: 0, max: 80 },
  { field: "cardPlateMaxWidth", min: 160, max: 1600 },
  { field: "cardPlateOpacity", min: 0, max: 1 },
  { field: "cardPlateRadius", min: 0, max: 64 },
  { field: "cardOutlineWidth", min: 0, max: 24 },
  { field: "cardInsetWidth", min: 0, max: 24 },
  { field: "cardShadowOffset", min: 0, max: 48 },
  { field: "cardBadgeSize", min: 10, max: 28 },
  { field: "cardProgressHeight", min: 2, max: 24 },
  { field: "cardLineHeight", min: 1, max: 2 },
  { field: "maxChars", min: 20, max: 1000 },
  { field: "alertMaxChars", min: 20, max: 1000 },
  { field: "maxQueue", min: 1, max: 100 },
  { field: "cooldownMs", min: 0, max: 120_000 },
  { field: "userCooldownMs", min: 0, max: 120_000 },
  { field: "maxAgeSec", min: 5, max: 3600 },
  { field: "maxPlaySec", min: 1, max: 120 },
  { field: "volume", min: 0, max: 100 },
  { field: "gainDb", min: -20, max: 20 },
  { field: "bitsMin", min: 0, max: 100_000 },
  { field: "superChatMin", min: 0, max: 1000 },
  { field: "giftWindowSec", min: 1, max: 60 },
  { field: "raidDelaySec", min: 0, max: 120 },
  { field: "alertPerMinute", min: 1, max: 60 },
  { field: "characterPitch", min: -12, max: 12 },
  { field: "characterLengthScale", min: LENGTH_SCALE_MIN, max: LENGTH_SCALE_MAX, nullable: true },
  { field: "characterIndexRate", min: 0, max: 1 },
];

function expectWithinRange(actual: unknown, min: number, max: number, label: string, nullable = false): void {
  if (nullable && actual === null) return;
  expect(typeof actual, `${label} should be a number, got ${String(actual)}`).toBe("number");
  const value = actual as number;
  expect(Number.isFinite(value), `${label} should be finite, got ${String(actual)}`).toBe(true);
  expect(value, label).toBeGreaterThanOrEqual(min);
  expect(value, label).toBeLessThanOrEqual(max);
}

describe("normalizeBuiltinTts property tests", () => {
  it("normalizeBuiltinTts is idempotent", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.anything(),
          ttsRecord,
          fc.constantFrom(null, undefined, [], [null, {}, "x"], { nested: { deeply: [1, "2", false] } }, NaN, Infinity, "string", 42, false),
        ),
        (input) => {
          const once = normalizeBuiltinTts(input);
          expect(normalizeBuiltinTts(once)).toEqual(once);
        },
      ),
    );
  });

  it("normalizeBuiltinTts never throws on arbitrary input", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.anything(),
          fc.constantFrom(
            null,
            undefined,
            [],
            [null, {}, "x"],
            { nested: { deeply: [1, "2", false] } },
            NaN,
            Infinity,
            -Infinity,
            "string",
            42,
            true,
          ),
        ),
        (input) => {
          expect(() => normalizeBuiltinTts(input)).not.toThrow();
        },
      ),
    );
  });

  it("round-trips characterVoicePrecision without disturbing other fields", async () => {
    await fc.assert(
      fc.property(ttsRecord, fc.constantFrom("fp16" as const, "fp32" as const), (record, chosen) => {
        const loaded = normalizeBuiltinTts(record);
        const patch = ttsSavePatch({ ...loaded, characterVoicePrecision: chosen }, ["characterVoicePrecision"]);
        expect(patch.characterVoicePrecision).toBe(chosen);
        const saved = normalizeBuiltinTts({ ...loaded, ...patch });
        expect(saved.characterVoicePrecision).toBe(chosen);
        expect({ ...saved, characterVoicePrecision: loaded.characterVoicePrecision }).toEqual(loaded);
      }),
    );
  });

  it("normalizeBuiltinTts clamps numeric fields into their documented ranges", async () => {
    for (const { field, min, max, nullable } of CLAMPED_NUMERIC_FIELDS) {
      await fc.assert(
        fc.property(boundaryNumber(min, max), (value) => {
          const settings = normalizeBuiltinTts({ [field]: value });
          expectWithinRange(settings[field], min, max, `${field} for input ${String(value)}`, nullable);
        }),
      );
    }
  });
});
