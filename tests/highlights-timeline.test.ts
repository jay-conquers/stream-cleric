import { describe, expect, it } from "vitest";
import {
  buildActSummaries,
  buildTimelineView,
  TIMELINE_ACT_SEC,
  TIMELINE_BLOCK_SEC,
  TIMELINE_TOKEN_BUDGET,
} from "../src/shared/highlights-timeline";
import type { ShortlistInput, ShortlistSegment } from "../src/shared/highlights-shortlist";

function segment(start: number, end: number, text: string): ShortlistSegment {
  return { start, end, text, words: [] };
}

function input(patch: Partial<ShortlistInput> = {}): ShortlistInput {
  return {
    loudness: [],
    silence: [],
    scenes: [],
    transcript: [],
    ...patch,
  };
}

describe("highlights timeline (#903B)", () => {
  it("writes one 30-second block summary and puts that block's transcript under it", () => {
    const view = buildTimelineView(input({
      loudness: [
        { start: 0, end: 1, db: -20 },
        { start: 1, end: 2, db: -10 },
        { start: 30, end: 31, db: -40 },
        { start: 31, end: 32, db: -30 },
      ],
      scenes: [5, 35],
      transcript: [
        segment(0, 5, "  hello   there "),
        segment(30, 35, "second block"),
      ],
      signals: {
        buckets: [0, 0, 5, 0, 0, 0],
        events: [{ atSec: 10, kind: "sub" }],
      },
    }), 60);

    expect(view.text).toContain("[0:00] loud avg -15.0 dB peak -10.0 dB scenes 1 chat 5 events sub");
    expect(view.text).toContain("  0:00 hello there");
    expect(view.text).toContain("[0:30] loud avg -35.0 dB peak -30.0 dB scenes 1 chat 0");
    expect(view.text).toContain("  0:30 second block");
    expect(view.text.indexOf("[0:00]")).toBeLessThan(view.text.indexOf("[0:30]"));
    expect(view.overBudget).toBe(false);
  });

  it("estimates tokens as ceil(chars / 4) of the whole text", () => {
    const view = buildTimelineView(input({
      transcript: [segment(0, 5, "a".repeat(41))],
    }), 60);
    expect(view.estTokens).toBe(Math.ceil(view.text.length / 4));
  });

  it("flips overBudget only past the soft cap", () => {
    const segments = Array.from({ length: 4_000 }, (_, index) =>
      segment(index, index + 1, `${index} ${"word ".repeat(80)}`));
    const view = buildTimelineView(input({ transcript: segments }), 4_000);
    expect(view.estTokens).toBeGreaterThan(TIMELINE_TOKEN_BUDGET);
    expect(view.overBudget).toBe(true);
  });

  it("splits the same blocks into acts that cover the recording with no gaps or overlaps", () => {
    const acts = buildActSummaries(input({
      transcript: [
        segment(0, 5, "act one"),
        segment(TIMELINE_ACT_SEC + 10, TIMELINE_ACT_SEC + 15, "act two"),
        segment(3_700, 3_705, "act three"),
      ],
    }), 4_000);

    expect(acts).toHaveLength(3);
    expect(acts.map((act) => [act.startSec, act.endSec])).toEqual([
      [0, TIMELINE_ACT_SEC],
      [TIMELINE_ACT_SEC, TIMELINE_ACT_SEC * 2],
      [TIMELINE_ACT_SEC * 2, 4_000],
    ]);
    expect(acts[0]?.text).toContain("act one");
    expect(acts[0]?.text).not.toContain("act two");
    expect(acts[1]?.text).toContain("act two");
    expect(acts[1]?.text).not.toContain("act three");
    expect(acts[2]?.text).toContain("act three");
    for (let index = 1; index < acts.length; index += 1) {
      expect(acts[index - 1]!.endSec).toBe(acts[index]!.startSec);
    }
    expect(acts[0]?.statsLine).toContain("Act 1/3");
    expect(acts[0]?.statsLine).toContain("0:00–30:00");
  });

  it("leaves a short recording on one act", () => {
    const acts = buildActSummaries(input(), 120);
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ index: 0, count: 1, startSec: 0, endSec: 120 });
  });

  it("keeps the block width fixed at 30 seconds", () => {
    expect(TIMELINE_BLOCK_SEC).toBe(30);
  });
});
