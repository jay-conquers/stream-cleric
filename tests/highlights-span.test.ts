import { describe, expect, it } from "vitest";
import type { ShortlistSegment } from "../src/shared/highlights-shortlist";
import { snapSpanToSentences } from "../src/shared/highlights-shortlist";
import {
  buildActSummaryPrompt,
  buildRefinementPrompt,
  buildSpanPrompt,
  parseRefinementReply,
  parseSpanReply,
  validateProposedSpans,
  validateRefinedSpan,
} from "../src/shared/highlights-proposal";

const WORDS = [
  { start: 0, end: 0.4, word: "before" },
  { start: 20, end: 20.4, word: "the" },
  { start: 20.4, end: 20.8, word: "joke" },
  { start: 39, end: 39.4, word: "lands" },
  { start: 500, end: 500.4, word: "far" },
];

function segment(start: number, end: number, text: string): ShortlistSegment {
  return { start, end, text, words: [] };
}

describe("span validation (#903B)", () => {
  it("accepts an event-length span with no 90-second ceiling", () => {
    const checked = validateProposedSpans([{ startSec: 100, endSec: 700, reason: " the whole fight " }], 1_000);
    expect(checked).toEqual({
      picks: [{ startSec: 100, endSec: 700, reason: "the whole fight" }],
      issues: [],
    });
  });

  it("refuses a span shorter than ten seconds", () => {
    const checked = validateProposedSpans([{ startSec: 10, endSec: 15, reason: "tiny" }], 1_000);
    expect(checked.picks).toEqual([]);
    expect(checked.issues).toEqual([{ at: 0, fault: "length" }]);
  });

  it("refuses a range outside the recording", () => {
    const checked = validateProposedSpans([
      { startSec: -1, endSec: 30, reason: "" },
      { startSec: 950, endSec: 1_010, reason: "" },
      { startSec: 50, endSec: 50, reason: "" },
    ], 1_000);
    expect(checked.picks).toEqual([]);
    expect(checked.issues).toEqual([
      { at: 0, fault: "range" },
      { at: 1, fault: "range" },
      { at: 2, fault: "range" },
    ]);
  });

  it("refuses a span overlapping an accepted span by more than half the shorter one", () => {
    const checked = validateProposedSpans([
      { startSec: 0, endSec: 100, reason: "first" },
      { startSec: 70, endSec: 120, reason: "most of the short one" },
      { startSec: 90, endSec: 200, reason: "a sliver, allowed" },
    ], 1_000);
    expect(checked.picks).toEqual([
      { startSec: 0, endSec: 100, reason: "first" },
      { startSec: 90, endSec: 200, reason: "a sliver, allowed" },
    ]);
    expect(checked.issues).toEqual([{ at: 1, fault: "overlap" }]);
  });

  it("refuses spans past the caller's cap and names every refused row", () => {
    const checked = validateProposedSpans([
      { startSec: 0, endSec: 20, reason: "1" },
      { startSec: 30, endSec: 50, reason: "2" },
      { startSec: 60, endSec: 80, reason: "3" },
    ], 1_000, 2);
    expect(checked.picks).toHaveLength(2);
    expect(checked.issues).toEqual([{ at: 2, fault: "too-many-picks" }]);
  });

  it("parses a fenced span reply and keeps the good rows", () => {
    const reply = [
      "```json",
      JSON.stringify({
        spans: [
          { startSec: 10, endSec: 130, reason: "kept" },
          { startSec: 200, endSec: 205, reason: "short" },
          { startSec: 140, endSec: 140, reason: "empty" },
        ],
      }),
      "```",
    ].join("\n");
    const checked = parseSpanReply(reply, 1_000);
    expect(checked.picks).toEqual([{ startSec: 10, endSec: 130, reason: "kept" }]);
    expect(checked.issues.map((issue) => issue.at)).toEqual([1, 2]);
  });

  it("returns no picks for a reply with no span list", () => {
    expect(parseSpanReply("not json", 1_000)).toEqual({ picks: [], issues: [] });
    expect(parseSpanReply(JSON.stringify({ picks: [] }), 1_000)).toEqual({ picks: [], issues: [] });
  });
});

describe("span prompts (#903B)", () => {
  const guide = "Name every episode 'Game — Moment'.";

  it("targets 30–90 seconds as a weighted guide, not a hard limit", () => {
    const prompt = buildSpanPrompt({ timelineText: "[0:00] loud avg -20.0 dB peak -10.0 dB scenes 0 chat 0", sourceName: "stream.mp4" });
    expect(prompt.user).toContain("Pull clips straight from the transcript");
    expect(prompt.user).toContain("Aim for 30 to 90 seconds");
    expect(prompt.user).toContain("weighted guide, not a hard limit");
    expect(prompt.user).toContain("Go under 30 seconds or over 90");
    expect(prompt.user).toContain("stream.mp4");
    expect(prompt.user).toContain('{"spans"');
  });

  it("includes the preferences block exactly as the existing prompts do", () => {
    const prompt = buildSpanPrompt({ timelineText: "timeline", aiPreferences: guide });
    expect(prompt.user).toContain("The channel's own conventions — follow these as well:");
    expect(prompt.user).toContain(guide);
    const rules = prompt.user.indexOf("Rules:");
    const conventions = prompt.user.indexOf("The channel's own conventions");
    const reply = prompt.user.indexOf("Reply with one JSON object and nothing else:");
    expect(conventions).toBeGreaterThan(rules);
    expect(reply).toBeGreaterThan(conventions);
  });

  it("includes taste examples only when they are given", () => {
    const example = "Kept: 0:30–1:10 — the whole boss fight";
    expect(buildSpanPrompt({ timelineText: "timeline" }).user).not.toContain("Kept:");
    expect(buildSpanPrompt({ timelineText: "timeline", tasteExamples: [example] }).user).toContain(example);
  });

  it("proposes from act summaries in summary mode", () => {
    const prompt = buildSpanPrompt({
      sourceName: "stream.mp4",
      actSummaries: [
        { index: 0, count: 2, startSec: 0, endSec: 1_800, statsLine: "Act 1/2 0:00–0:30 · scenes 2", summary: "A long story about the first raid." },
      ],
    });
    expect(prompt.user).toContain("summaries of its half-hour acts");
    expect(prompt.user).toContain("Act 1/2 0:00–0:30 · scenes 2");
    expect(prompt.user).toContain("A long story about the first raid.");
    expect(prompt.user).toContain("Aim for 30 to 90 seconds");
  });

  it("carries the standing brief into the act summary and refinement prompts", () => {
    const summary = buildActSummaryPrompt({ actText: "0:10 a thing happened", actIndex: 0, actCount: 3, aiPreferences: guide });
    expect(summary.user).toContain("The channel's own conventions — follow these as well:");
    expect(summary.user).toContain(guide);
    const refinement = buildRefinementPrompt({ span: { startSec: 20, endSec: 40 }, words: WORDS, aiPreferences: guide });
    expect(refinement.user).toContain("The channel's own conventions — follow these as well:");
    expect(refinement.user).toContain(guide);
  });

  it("summarises one act with its text and position", () => {
    const prompt = buildActSummaryPrompt({ actText: "0:10 a thing happened", actIndex: 0, actCount: 3 });
    expect(prompt.user).toContain("act 1 of 3");
    expect(prompt.user).toContain("0:10 a thing happened");
  });
});

describe("span refinement (#903B)", () => {
  it("shows only words around the span, with timestamps, and frame evidence as text", () => {
    const prompt = buildRefinementPrompt({
      span: { startSec: 20, endSec: 40 },
      words: WORDS,
      frameTimes: [10, 45],
    });
    expect(prompt.user).toContain("[0:20.0] the");
    expect(prompt.user).toContain("[0:20.3] joke");
    expect(prompt.user).toContain("[0:39.0] lands");
    expect(prompt.user).not.toContain("far");
    expect(prompt.user).toContain("0:10.0 near the proposed start");
    expect(prompt.user).toContain("0:45.0 near the proposed end");
    expect(prompt.user).toContain("No image is attached to this request");
    expect(prompt.user).not.toMatch(/you can see|attached image/i);
  });

  it("accepts a refined range that overlaps the original and is inside the recording", () => {
    expect(validateRefinedSpan({ startSec: 90, endSec: 210 }, { startSec: 100, endSec: 200 }, 1_000))
      .toEqual({ startSec: 90, endSec: 210 });
  });

  it("rejects a refined range that misses the original, leaves the recording, or is too short", () => {
    expect(validateRefinedSpan({ startSec: 300, endSec: 400 }, { startSec: 100, endSec: 200 }, 1_000)).toBeNull();
    expect(validateRefinedSpan({ startSec: 100, endSec: 1_100 }, { startSec: 100, endSec: 200 }, 1_000)).toBeNull();
    expect(validateRefinedSpan({ startSec: 100, endSec: 105 }, { startSec: 100, endSec: 200 }, 1_000)).toBeNull();
    expect(validateRefinedSpan({ startSec: Number.NaN, endSec: 150 }, { startSec: 100, endSec: 200 }, 1_000)).toBeNull();
  });

  it("keeps the original when the reply is garbage", () => {
    expect(parseRefinementReply("I couldn't decide.", { startSec: 100, endSec: 200 }, 1_000)).toBeNull();
    expect(parseRefinementReply(JSON.stringify({ startSec: 300, endSec: 400 }), { startSec: 100, endSec: 200 }, 1_000)).toBeNull();
    expect(parseRefinementReply(JSON.stringify({ startSec: 90, endSec: 210 }), { startSec: 100, endSec: 200 }, 1_000))
      .toEqual({ startSec: 90, endSec: 210 });
  });

  it("snaps a rejected span to complete sentences using the shortlist's helpers", () => {
    const segments = [segment(10, 20, "first"), segment(22, 30, "second")];
    expect(snapSpanToSentences(12, 28, segments, 100)).toEqual({ startSec: 10, endSec: 30 });
  });
});
