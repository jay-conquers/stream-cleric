/**
 * Property tests for the Ask file normalizer and answer limiter. The ranges
 * below are read from the clamps in `normalizeProfile` / `normalizePersona`
 * (src/shared/ask-ai.ts); if a clamp changes there, this table must change
 * with it.
 */

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ASK_FILE_VERSION,
  limitAnswerWords,
  newAskProfile,
  normalizeAskFile,
  planFallbackChat,
  type AskPersona,
  type AskProfile,
} from "../src/shared/ask-ai";
import { scrubPublicText } from "../src/shared/event-frame";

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

/** The same edges, plus the non-number shapes a hand-edited file can hold. */
function outOfRangeValue(min: number, max: number): fc.Arbitrary<unknown> {
  return fc.oneof(
    boundaryNumber(min, max),
    fc.constantFrom(`${min - 1}`, `${max + 1}`, "0", "-1", "1e9", "", "abc", null, undefined, true, [], {}),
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
  fc.constantFrom("", " ", "   ", "ask", "!ask", "/etc/", "x".repeat(400), "\0bad", "Jeeves", "a/b"),
);

const nullableNumber = fc.oneof(wildNumber, fc.constant(null));

const askNameRow = fc.record({ from: wildString, to: wildString }, { requiredKeys: [] });

const askRegular = fc.record(
  { name: wildString, aliases: fc.array(wildString, { maxLength: 2 }) },
  { requiredKeys: [] },
);

const askVariable = fc.record(
  { key: wildString, weight: wildNumber, hint: wildString },
  { requiredKeys: [] },
);

const askPersonaRecord = fc.record(
  {
    // Names stay under commandName's 40-character cap so distinct personas
    // cannot collide into the dedupe loop in `dedupePersonas`.
    id: fc.constantFrom("jeeves", "Jeeves", "!jeeves", "", "a b", "snake"),
    name: fc.oneof(fc.string({ maxLength: 39 }), fc.constantFrom("Jeeves", "Snake", "a b")),
    aliases: fc.array(wildString, { maxLength: 2 }),
    prompt: fc.oneof(fc.string({ maxLength: 60 }), fc.constantFrom("", "x".repeat(20_100))),
    voice: wildString,
    voiceModel: wildString,
    characterVoice: fc.oneof(wildString, fc.constantFrom("-", "voice.pth", "/abs/voice.pth", "a/b/c.pth")),
    characterPitch: nullableNumber,
    characterLengthScale: nullableNumber,
    model: wildString,
    temperature: nullableNumber,
    avoidPhrases: fc.oneof(fc.array(wildString, { maxLength: 2 }), fc.constant(null)),
    cannedLines: fc.oneof(fc.array(wildString, { maxLength: 2 }), fc.constant(null)),
    blockedAnswer: fc.oneof(wildString, fc.constant(null)),
    answerWords: nullableNumber,
    varietyCount: nullableNumber,
    jokeChance: wildNumber,
    jokeHint: wildString,
    cranky: fc.boolean(),
    walkbackStyles: fc.array(wildString, { maxLength: 2 }),
    variables: fc.array(askVariable, { maxLength: 3 }),
  },
  { requiredKeys: [] },
);

const askProfileRecord = fc.record(
  {
    id: fc.constantFrom("ask", "Ask", "!ask", "", "a b", "ask_2"),
    enabled: fc.boolean(),
    command: fc.constantFrom("ask", "askjeeves", "", "!AS K"),
    platforms: fc.array(fc.constantFrom("twitch", "youtube", "kick", "rumble", 1), { maxLength: 4 }),
    audience: fc.constantFrom("everyone", "subs", "mods", "vip", 7),
    cooldownMs: wildNumber,
    userCooldownMs: wildNumber,
    pendingCap: wildNumber,
    maxQuestionChars: wildNumber,
    output: fc.constantFrom("audio", "chat", "both", "video"),
    introTemplate: wildString,
    chatTemplate: wildString,
    cardShowAnswer: fc.boolean(),
    cardX: wildNumber,
    cardY: wildNumber,
    volume: nullableNumber,
    gainDb: nullableNumber,
    piperVoice: wildString,
    temperature: nullableNumber,
    preset: fc.constantFrom("xai", "custom", "other"),
    baseUrl: wildString,
    model: wildString,
    reasoningEffort: wildString,
    maxOutputTokens: wildNumber,
    useMaxCompletionTokens: fc.boolean(),
    answerWords: wildNumber,
    timeoutMs: wildNumber,
    retries: wildNumber,
    errorAnswer: wildString,
    blockedAnswer: wildString,
    personas: fc.array(askPersonaRecord, { maxLength: 3 }),
    defaultPersonaId: fc.constantFrom("jeeves", "", "Ask", "nope"),
    gameFallback: wildString,
    gameNames: fc.array(askNameRow, { maxLength: 3 }),
    liveContext: fc.array(fc.constantFrom("twitch.game", "twitch.title", "bogus"), { maxLength: 3 }),
    regulars: fc.array(askRegular, { maxLength: 3 }),
    varietyCount: wildNumber,
    avoidPhrases: fc.array(wildString, { maxLength: 3 }),
    memoryEnabled: fc.boolean(),
    memoryExchanges: wildNumber,
    memoryFacts: wildNumber,
    memoryChars: wildNumber,
    prefilter: fc.array(wildString, { maxLength: 3 }),
    cannedLines: fc.array(wildString, { maxLength: 3 }),
    blockedWords: fc.array(wildString, { maxLength: 3 }),
    credit: nullableNumber,
    warnAt: nullableNumber,
    prices: fc.record(
      { promptPerMillion: wildNumber, completionPerMillion: wildNumber, reasoningPerMillion: wildNumber },
      { requiredKeys: [] },
    ),
    logEnabled: fc.boolean(),
    captureEnabled: fc.boolean(),
    captureSec: wildNumber,
    stopAtWarn: fc.boolean(),
    answerer: fc.constantFrom("builtin", "agent", "mcp", "webhook", "other"),
    webhookUrl: wildString,
    webhookWait: fc.boolean(),
  },
  { requiredKeys: [] },
);

const askFileInput = fc.oneof(
  {
    arbitrary: fc.record(
      { v: fc.constant(ASK_FILE_VERSION), profiles: fc.array(askProfileRecord, { maxLength: 3 }) },
      { requiredKeys: [] },
    ),
    weight: 4,
  },
  {
    arbitrary: fc.oneof(
      fc.anything(),
      fc.constantFrom(null, undefined, "", {}, [], { v: ASK_FILE_VERSION, profiles: [] }),
    ),
    weight: 1,
  },
);

type NumericClamp = {
  readonly field: string;
  readonly min: number;
  readonly max: number;
  /** A saved null means "follow the profile / Speech page". */
  readonly nullable?: boolean;
};

/** Every clamped numeric field `normalizeProfile` writes, with the clamp in the source. */
const PROFILE_CLAMPS: readonly NumericClamp[] = [
  { field: "pendingCap", min: 1, max: 20 },
  { field: "maxQuestionChars", min: 1, max: 2_000 },
  { field: "cardX", min: 0, max: 100 },
  { field: "cardY", min: 0, max: 100 },
  { field: "volume", min: 0, max: 1, nullable: true },
  { field: "temperature", min: 0, max: 2, nullable: true },
  { field: "maxOutputTokens", min: 1, max: 8_000 },
  { field: "answerWords", min: 1, max: 400 },
  { field: "timeoutMs", min: 1_000, max: 120_000 },
  { field: "retries", min: 0, max: 3 },
  { field: "varietyCount", min: 0, max: 20 },
  { field: "memoryExchanges", min: 0, max: 10 },
  { field: "memoryFacts", min: 0, max: 5 },
  { field: "memoryChars", min: 0, max: 800 },
  { field: "captureSec", min: 0, max: 600 },
];

/** Every clamped numeric field `normalizePersona` writes, with the clamp in the source. */
const PERSONA_CLAMPS: readonly NumericClamp[] = [
  { field: "temperature", min: 0, max: 2, nullable: true },
  { field: "answerWords", min: 1, max: 400, nullable: true },
  { field: "varietyCount", min: 0, max: 20, nullable: true },
  { field: "jokeChance", min: 0, max: 1 },
  { field: "characterPitch", min: -12, max: 12, nullable: true },
  { field: "characterLengthScale", min: 0.5, max: 2, nullable: true },
];

function readProfile(overrides: Record<string, unknown>): AskProfile {
  const result = normalizeAskFile({ v: ASK_FILE_VERSION, profiles: [{ id: "ask", ...overrides }] });
  if (result.status !== "ready" || result.file.profiles.length !== 1) {
    throw new Error("expected exactly one normalized profile");
  }
  return result.file.profiles[0]!;
}

function readPersona(overrides: Record<string, unknown>): AskPersona {
  const profile = readProfile({ personas: [{ id: "jeeves", ...overrides }] });
  const persona = profile.personas[0];
  if (!persona) throw new Error("expected exactly one normalized persona");
  return persona;
}

function expectWithinRange(actual: unknown, min: number, max: number, label: string, nullable = false): void {
  if (nullable && actual === null) return;
  expect(typeof actual, `${label} should be a number, got ${String(actual)}`).toBe("number");
  const value = actual as number;
  expect(Number.isFinite(value), `${label} should be finite, got ${String(actual)}`).toBe(true);
  expect(value, label).toBeGreaterThanOrEqual(min);
  expect(value, label).toBeLessThanOrEqual(max);
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

const answerText = fc.oneof(
  fc.string({ maxLength: 200 }),
  fc.constantFrom(
    "",
    " ",
    "   ",
    "\n\t",
    "one",
    "one two three four five",
    "Hello. World. More words here.",
    "a\nb\tc  d",
    "Wait... what? Yes!",
    "x".repeat(200),
    "word\u00a0word\u00a0word",
  ),
);

describe("normalizeAskFile property tests", () => {
  it("normalizeAskFile output re-normalizes to itself (idempotent)", async () => {
    await fc.assert(
      fc.property(askFileInput, (raw) => {
        const first = normalizeAskFile(raw);
        if (first.status !== "ready") return;
        expect(normalizeAskFile(first.file)).toEqual(first);
      }),
    );
  });

  it("ask profile/persona clamped fields stay in range after normalization", async () => {
    for (const { field, min, max, nullable } of PROFILE_CLAMPS) {
      await fc.assert(
        fc.property(outOfRangeValue(min, max), (value) => {
          const profile = readProfile({ [field]: value });
          expectWithinRange(profile[field as keyof AskProfile], min, max, `profile ${field} for input ${String(value)}`, nullable);
        }),
      );
    }

    for (const { field, min, max, nullable } of PERSONA_CLAMPS) {
      await fc.assert(
        fc.property(outOfRangeValue(min, max), (value) => {
          const persona = readPersona({ [field]: value });
          expectWithinRange(persona[field as keyof AskPersona], min, max, `persona ${field} for input ${String(value)}`, nullable);
        }),
      );
    }

    await fc.assert(
      fc.property(outOfRangeValue(0, 1), (weight) => {
        const persona = readPersona({ variables: [{ key: "mood", weight, hint: "hint" }] });
        const variable = persona.variables[0];
        if (!variable) throw new Error("expected one normalized variable");
        expectWithinRange(variable.weight, 0, 1, `persona variable weight for input ${String(weight)}`);
      }),
    );

    // `nonNegative` has no upper clamp: only the floor and finiteness are promised.
    for (const field of ["cooldownMs", "userCooldownMs"] as const) {
      await fc.assert(
        fc.property(outOfRangeValue(0, 120_000), (value) => {
          const profile = readProfile({ [field]: value });
          const actual = profile[field];
          expect(Number.isFinite(actual), `${field} should be finite, got ${String(actual)}`).toBe(true);
          expect(actual, `${field} for input ${String(value)}`).toBeGreaterThanOrEqual(0);
        }),
      );
    }
  });

  it("limitAnswerWords never returns more words than the limit", async () => {
    await fc.assert(
      fc.property(answerText, fc.integer({ min: 1, max: 200 }), (text, limit) => {
        const output = limitAnswerWords(text, limit);
        expect(wordCount(output), `limit ${limit}, text ${JSON.stringify(text)}, output ${JSON.stringify(output)}`).toBeLessThanOrEqual(limit);
      }),
    );
  });

  it("limitAnswerWords floors a zero or negative limit at one word", async () => {
    await fc.assert(
      fc.property(answerText, fc.integer({ min: -20, max: 0 }), (text, limit) => {
        const output = limitAnswerWords(text, limit);
        expect(wordCount(output), `limit ${limit}, text ${JSON.stringify(text)}, output ${JSON.stringify(output)}`).toBeLessThanOrEqual(1);
      }),
    );
  });
});

describe("planFallbackChat attribution property tests", () => {
  const boundaryText = fc.oneof(
    fc.string({ maxLength: 120 }),
    fc.constantFrom(
      "",
      " ",
      "\n\t",
      '"quoted"',
      "a\nb\tc",
      "Jeeves",
      "x".repeat(120),
      "https://example.com/secret",
      "C:\\Users\\someone\\voice.pth",
      "/home/someone/voice.pth",
    ),
  );

  it("composes the persona attribution before the existing scrub and chat limit", async () => {
    await fc.assert(
      fc.property(boundaryText, boundaryText, (rawName, rawAnswer) => {
        const profile: AskProfile = newAskProfile("ask");
        const result = planFallbackChat(profile, {
          displayName: "Ada",
          question: "what is this",
          answer: rawAnswer,
          personaName: rawName,
          platform: "twitch",
        });
        const name = scrubPublicText(rawName, 40);
        const answer = scrubPublicText(rawAnswer, 2_000);
        const composed = name && answer ? `${name}: "${answer}"` : answer;
        const expected = scrubPublicText(composed, 450);
        expect(result?.text ?? null, `name ${JSON.stringify(rawName)}, answer ${JSON.stringify(rawAnswer)}`).toBe(expected || null);
      }),
    );
  });

  it("keeps a streamer template ahead of the attribution default", async () => {
    await fc.assert(
      fc.property(boundaryText, boundaryText, (rawName, rawAnswer) => {
        const profile: AskProfile = { ...newAskProfile("ask"), chatTemplate: "{persona}: {answer}" };
        const result = planFallbackChat(profile, {
          displayName: "Ada",
          question: "what is this",
          answer: rawAnswer,
          personaName: rawName,
          platform: "twitch",
        });
        const name = scrubPublicText(rawName, 40);
        const answer = scrubPublicText(rawAnswer, 2_000);
        const filled = "{persona}: {answer}"
          .replaceAll("{persona}", name)
          .replaceAll("{answer}", answer)
          .replace(/\s+/g, " ")
          .trim();
        const expected = scrubPublicText(filled, 450);
        expect(result?.text ?? null).toBe(expected || null);
      }),
    );
  });
});
