import { describe, expect, it } from "vitest";
import type { ShortlistCandidate } from "../src/shared/highlights-shortlist";
import {
  clampPick,
  emptySelection,
  nudgePick,
  parsePicks,
  parseSelection,
  pickIndexForCandidate,
  reorderPick,
  toggleCandidate,
  type HighlightPick,
} from "../src/shared/highlights-selection";
import { candidateBadges, transcriptExcerptFor } from "../src/shared/highlights-candidates";

function candidate(startSec: number, endSec: number, score = 0.5): ShortlistCandidate {
  return {
    startSec,
    endSec,
    score,
    reasons: { loudness: 0.8, chat: 0, events: 0, keywords: 0 },
    seeds: ["loudness"],
  };
}

function pick(startSec: number, endSec: number): HighlightPick {
  return { startSec, endSec };
}

describe("highlights selection", () => {
  it("parses the versioned file and refuses a malformed one", () => {
    const saved = { version: 1, picks: [pick(10, 40)], updatedAt: 123 };
    expect(parseSelection(saved)).toEqual(saved);
    expect(parseSelection({ ...saved, version: 2 })).toBeNull();
    expect(parseSelection({ ...saved, picks: [{ startSec: 40, endSec: 10 }] })).toBeNull();
    expect(parseSelection({ ...saved, updatedAt: "now" })).toBeNull();
    expect(parseSelection(null)).toBeNull();
  });

  it("validates IPC picks and keeps three-decimal ranges", () => {
    expect(parsePicks([{ startSec: 1.23456, endSec: 12.34567 }])).toEqual([pick(1.235, 12.346)]);
    expect(() => parsePicks([{ startSec: 20, endSec: 20 }])).toThrow(/valid start and end/);
    expect(() => parsePicks("nope")).toThrow(/could not be saved/);
  });

  it("adds a candidate pick, finds it, and unpicks it, preserving order", () => {
    const first = candidate(10, 40);
    const second = candidate(60, 95);
    let picks = toggleCandidate(first, [], 200);
    expect(picks).toEqual([pick(10, 40)]);
    picks = toggleCandidate(second, picks, 200);
    expect(picks).toEqual([pick(10, 40), pick(60, 95)]);
    expect(pickIndexForCandidate(second, picks)).toBe(1);
    picks = toggleCandidate(first, picks, 200);
    expect(picks).toEqual([pick(60, 95)]);
    expect(pickIndexForCandidate(first, picks)).toBe(-1);
  });

  it("keeps matching a pick after its own range is nudged", () => {
    const range = candidate(30, 60);
    const picks = [pick(25, 60)];
    expect(pickIndexForCandidate(range, picks)).toBe(0);
  });

  it("does not let a nudged pick claim a neighbouring candidate", () => {
    const before = candidate(0, 60);
    const after = candidate(65, 95);
    // The first pick grew into the gap by a few seconds, not into the neighbour.
    const picks = [pick(0, 69.9)];
    expect(pickIndexForCandidate(before, picks)).toBe(0);
    expect(pickIndexForCandidate(after, picks)).toBe(-1);
  });

  it("reorders picks and leaves the ends alone", () => {
    const picks = [pick(0, 20), pick(30, 50), pick(60, 80)];
    expect(reorderPick(picks, 0, 1)).toEqual([pick(30, 50), pick(0, 20), pick(60, 80)]);
    expect(reorderPick(picks, 1, -1)).toEqual([pick(30, 50), pick(0, 20), pick(60, 80)]);
    expect(reorderPick(picks, 0, -1)).toEqual(picks);
    expect(reorderPick(picks, 2, 1)).toEqual(picks);
  });

  it("nudges one edge by five seconds and never moves the other edge", () => {
    const original = pick(20, 50);
    expect(nudgePick(original, "start", -5, 200)).toEqual(pick(15, 50));
    expect(nudgePick(original, "start", 5, 200)).toEqual(pick(25, 50));
    expect(nudgePick(original, "end", -5, 200)).toEqual(pick(20, 45));
    expect(nudgePick(original, "end", 5, 200)).toEqual(pick(20, 55));
  });

  it("clamps nudges to the 10 s minimum and the recording length, with no 90 s ceiling", () => {
    // Push the in point past the minimum length: it stops at end - 10.
    expect(nudgePick(pick(20, 30), "start", 5, 200)).toEqual(pick(20, 30));
    // Push the out point before the minimum length: it stops at start + 10.
    expect(nudgePick(pick(20, 30), "end", -5, 200)).toEqual(pick(20, 30));
    // The out point cannot pass the recording's end.
    expect(nudgePick(pick(20, 80), "end", 5, 82)).toEqual(pick(20, 82));
    // A pick past 90 s keeps growing; only the recording bounds the edge.
    expect(nudgePick(pick(20, 300), "end", 50, 500)).toEqual(pick(20, 350));
    expect(nudgePick(pick(200, 500), "start", -100, 600)).toEqual(pick(100, 500));
  });

  it("clamps a new pick into the recording and the minimum length only", () => {
    expect(clampPick(0, 5, 200)).toEqual(pick(0, 10));
    expect(clampPick(0, 200, 200)).toEqual(pick(0, 200));
    expect(clampPick(0, 326, 500)).toEqual(pick(0, 326));
    expect(clampPick(-10, 30, 200)).toEqual(pick(0, 30));
    expect(clampPick(30, 60, 40)).toEqual(pick(30, 40));
  });

  it("keeps an event-length candidate whole when it is picked", () => {
    const event = candidate(0, 326);
    expect(toggleCandidate(event, [], 500)).toEqual([pick(0, 326)]);
  });

  it("starts a run with no picks", () => {
    expect(emptySelection()).toEqual({ version: 1, picks: [], updatedAt: 0 });
  });
});

describe("candidate card data", () => {
  it("badges only the reasons the candidate actually has", () => {
    expect(candidateBadges({ loudness: 0.8, chat: 0, events: 0.4, keywords: 0 })).toEqual([
      { id: "loudness", label: "Loud peak" },
      { id: "events", label: "Event" },
    ]);
    expect(candidateBadges({ loudness: 0, chat: 0, events: 0, keywords: 0 })).toEqual([]);
    expect(candidateBadges({ loudness: 0, chat: 0.7, events: 0, keywords: 0.3 })).toEqual([
      { id: "chat", label: "Chat spike" },
      { id: "keywords", label: "Keyword" },
    ]);
  });

  it("joins only the transcript segments that overlap the candidate", () => {
    const segments = [
      { start: 0, end: 8, text: "before the moment", words: [] },
      { start: 10, end: 20, text: "  that was huge ", words: [] },
      { start: 25, end: 40, text: "after the moment", words: [] },
    ];
    expect(transcriptExcerptFor(segments, 9, 24)).toBe("that was huge");
    expect(transcriptExcerptFor([], 0, 30)).toBe("");
  });
});
