import { describe, expect, it } from "vitest";
import { defaultHighlights, highlightsFromPatch, type HighlightsSettings } from "../src/shared/highlights";
import type { ShortlistCandidate, ShortlistSegment } from "../src/shared/highlights-shortlist";
import {
  buildSelectionPrompt,
  buildTitlingPrompt,
  completionText,
  emptyProposal,
  MAX_TITLE_OPTIONS,
  parseProposal,
  parseSelectionReply,
  parseTitlingReply,
} from "../src/shared/highlights-proposal";

function candidate(startSec: number, endSec: number, score = 0.6): ShortlistCandidate {
  return {
    startSec,
    endSec,
    score,
    reasons: { loudness: 0.7, chat: 0.2, events: 0, keywords: 0 },
    seeds: ["loudness"],
  };
}

function segment(start: number, end: number, text: string): ShortlistSegment {
  return { start, end, text, words: [] };
}

const CANDIDATES = [candidate(10, 40), candidate(60, 100, 0.9)];
const TRANSCRIPT = [
  segment(0, 8, "before"),
  segment(12, 30, "that joke landed"),
  segment(62, 95, "and then the payoff"),
];

describe("highlights model settings", () => {
  it("defaults both model links to the shared connection and its own model", () => {
    expect(defaultHighlights().selectionModel).toEqual({ connectionId: "", model: "" });
    expect(defaultHighlights().titlingModel).toEqual({ connectionId: "", model: "" });
  });

  it("parses the two slots defensively and trims what it keeps", () => {
    const saved = highlightsFromPatch(defaultHighlights(), {
      selectionModel: { connectionId: "  meta  ", model: "  Ember 1.1  " },
      titlingModel: { connectionId: "meta", model: "Ember 1.1" },
    });
    expect(saved.selectionModel).toEqual({ connectionId: "meta", model: "Ember 1.1" });
    expect(saved.titlingModel).toEqual({ connectionId: "meta", model: "Ember 1.1" });
  });

  it("keeps a field the patch does not set and ignores a malformed slot", () => {
    const current: HighlightsSettings = {
      ...defaultHighlights(),
      selectionModel: { connectionId: "meta", model: "Ember 1.1" },
    };
    expect(highlightsFromPatch(current, { selectionModel: { model: "Other" } }).selectionModel).toEqual({
      connectionId: "meta",
      model: "Other",
    });
    expect(highlightsFromPatch(current, { selectionModel: "nope" }).selectionModel).toEqual({
      connectionId: "meta",
      model: "Ember 1.1",
    });
    expect(highlightsFromPatch(current, { selectionModel: { connectionId: 7, model: false } }).selectionModel).toEqual({
      connectionId: "meta",
      model: "Ember 1.1",
    });
  });

  it("fills both links in from the defaults when an older settings object has no slots", () => {
    const legacy = { sourceFolder: "/recordings", whisperModel: "small" } as unknown as HighlightsSettings;
    const merged = highlightsFromPatch(legacy, { sourceFolder: "/new" });
    expect(merged.selectionModel).toEqual({ connectionId: "", model: "" });
    expect(merged.titlingModel).toEqual({ connectionId: "", model: "" });
  });
});

describe("proposal file", () => {
  it("round-trips a versioned proposal with both sections", () => {
    const saved = {
      version: 1,
      selection: {
        connectionLabel: "meta",
        model: "Ember 1.1",
        createdAt: 10,
        picks: [{ startSec: 10, endSec: 40, reason: "the joke" }],
      },
      titling: {
        connectionLabel: "meta",
        model: "Ember 1.1",
        createdAt: 11,
        titles: ["One"],
        reelThumbnailLines: ["Reel"],
        vodThumbnailLines: ["VOD"],
      },
    };
    expect(parseProposal(saved)).toEqual(saved);
  });

  it("treats a wrong version or a broken section as absent, not as a crash", () => {
    expect(parseProposal(null)).toBeNull();
    expect(parseProposal({ version: 2 })).toBeNull();
    expect(parseProposal({ version: 1, selection: { picks: "nope" } })).toEqual(emptyProposal());
    expect(parseProposal({
      version: 1,
      selection: {
        connectionLabel: "meta",
        model: "Ember 1.1",
        createdAt: 10,
        picks: [{ startSec: 40, endSec: 10, reason: "" }],
      },
    })).toEqual(emptyProposal());
  });
});

describe("selection reply", () => {
  it("strips code fences and keeps a valid ordered pick", () => {
    const reply = ["```json", JSON.stringify({ picks: [{ candidateIndex: 1, startSec: 62, endSec: 95, reason: "  the payoff  " }] }), "```"].join("\n");
    expect(parseSelectionReply(reply, CANDIDATES)).toEqual([
      { startSec: 62, endSec: 95, reason: "the payoff" },
    ]);
  });

  it("allows the five-second pad and drops an unknown index, a duplicate, and a bad range", () => {
    const reply = JSON.stringify({
      picks: [
        { candidateIndex: 0, startSec: 6, endSec: 43, reason: "padded" },
        { candidateIndex: 9, startSec: 20, endSec: 30, reason: "no such candidate" },
        { candidateIndex: 0, startSec: 15, endSec: 35, reason: "duplicate" },
        { candidateIndex: 1, startSec: 90, endSec: 90, reason: "empty" },
        { candidateIndex: 1, startSec: 80, endSec: 70, reason: "backwards" },
        { candidateIndex: 1, startSec: 60, endSec: 180, reason: "too long" },
        { candidateIndex: 1, startSec: 60, endSec: 65, reason: "too short" },
      ],
    });
    expect(parseSelectionReply(reply, CANDIDATES)).toEqual([
      { startSec: 6, endSec: 43, reason: "padded" },
    ]);
  });

  it("drops a range that reaches more than the pad outside its candidate", () => {
    const reply = JSON.stringify({ picks: [{ candidateIndex: 1, startSec: 40, endSec: 90, reason: "wrong window" }] });
    expect(parseSelectionReply(reply, CANDIDATES)).toEqual([]);
  });

  it("returns no picks for bad JSON or a reply with no list", () => {
    expect(parseSelectionReply("not json", CANDIDATES)).toEqual([]);
    expect(parseSelectionReply(JSON.stringify({ titles: [] }), CANDIDATES)).toEqual([]);
  });
});

describe("titling reply", () => {
  it("parses the three lists, trims them, and drops a thumbnail line that repeats a title", () => {
    const reply = [
      "```",
      JSON.stringify({
        titles: ["  The Run  ", "The Run", "One More"],
        reelThumbnailLines: ["The Run", "Big finish"],
        vodThumbnailLines: ["Full VOD", "the run"],
      }),
      "```",
    ].join("\n");
    expect(parseTitlingReply(reply)).toEqual({
      titles: ["The Run", "One More"],
      reelThumbnailLines: ["Big finish"],
      vodThumbnailLines: ["Full VOD"],
    });
  });

  it("caps each list and refuses a reply with no title", () => {
    const reply = JSON.stringify({
      titles: ["a", "b", "c", "d"],
      reelThumbnailLines: ["1", "2", "3", "4"],
      vodThumbnailLines: ["1", "2", "3", "4"],
    });
    const parsed = parseTitlingReply(reply);
    expect(parsed?.titles).toHaveLength(MAX_TITLE_OPTIONS);
    expect(parsed?.reelThumbnailLines).toHaveLength(MAX_TITLE_OPTIONS);
    expect(parseTitlingReply(JSON.stringify({ titles: [], reelThumbnailLines: [], vodThumbnailLines: [] }))).toBeNull();
    expect(parseTitlingReply("not json")).toBeNull();
  });
});

describe("prompts", () => {
  it("sends the candidate numbers, their excerpts, and the honesty rules", () => {
    const prompt = buildSelectionPrompt({ candidates: CANDIDATES, transcript: TRANSCRIPT, sourceName: "stream.mp4" });
    expect(prompt.user).toContain("Candidate 0:");
    expect(prompt.user).toContain("Candidate 1:");
    expect(prompt.user).toContain("that joke landed");
    expect(prompt.user).toContain("Prefer meaning over loudness.");
    expect(prompt.user).toContain("hook first, the payoff last");
    expect(prompt.user).toContain("at least 10 seconds and at most 90 seconds");
    expect(prompt.user).toContain("stream.mp4");
  });

  it("caps one candidate's excerpt so a long transcript cannot fill the prompt", () => {
    const long = Array.from({ length: 200 }, () => segment(10, 40, "a very long transcript line"));
    const prompt = buildSelectionPrompt({ candidates: [candidate(10, 40)], transcript: long });
    const excerpt = prompt.user.split("Transcript: ")[1] ?? "";
    expect(excerpt.length).toBeLessThan(1_000);
  });

  it("asks the titling call for titles, both thumbnail line sets, and the no-repeat rule", () => {
    const prompt = buildTitlingPrompt({
      sourceName: "stream.mp4",
      picks: [{ startSec: 10, endSec: 40 }],
      transcript: TRANSCRIPT,
    });
    expect(prompt.user).toContain("title options");
    expect(prompt.user).toContain("reel thumbnail");
    expect(prompt.user).toContain("VOD thumbnail");
    expect(prompt.user).toContain("must not repeat a title verbatim");
    expect(prompt.user).toContain("that joke landed");
  });
});

describe("AI preferences in prompts (#633)", () => {
  const guide = "Title every episode as 'Game — Moment'. Keep thumbnail lines under 50 characters.";
  const heading = "The channel's own conventions — follow these as well:";

  it("adds the conventions to both prompts after the built-in rules", () => {
    const selection = buildSelectionPrompt({ candidates: CANDIDATES, transcript: TRANSCRIPT, sourceName: "stream.mp4", aiPreferences: guide });
    const titling = buildTitlingPrompt({
      sourceName: "stream.mp4",
      picks: [{ startSec: 10, endSec: 40 }],
      transcript: TRANSCRIPT,
      aiPreferences: guide,
    });
    for (const [name, prompt] of [["selection", selection], ["titling", titling]] as const) {
      expect(prompt.user, name).toContain(heading);
      expect(prompt.user, name).toContain(guide);
      const rules = prompt.user.indexOf("Rules:");
      const conventions = prompt.user.indexOf(heading);
      const reply = prompt.user.indexOf("Reply with one JSON object and nothing else:");
      expect(rules, name).toBeGreaterThanOrEqual(0);
      expect(conventions, name).toBeGreaterThan(rules);
      expect(reply, name).toBeGreaterThan(conventions);
    }
  });

  it("leaves both prompts byte-identical when the preferences are absent, empty, or whitespace-only", () => {
    const selection = { candidates: CANDIDATES, transcript: TRANSCRIPT, sourceName: "stream.mp4" };
    const titling = { sourceName: "stream.mp4", picks: [{ startSec: 10, endSec: 40 }], transcript: TRANSCRIPT };
    for (const blank of [undefined, "", "   \n\t  "]) {
      expect(buildSelectionPrompt({ ...selection, aiPreferences: blank })).toEqual(buildSelectionPrompt(selection));
      expect(buildTitlingPrompt({ ...titling, aiPreferences: blank })).toEqual(buildTitlingPrompt(titling));
    }
  });
});

describe("completion text", () => {
  it("reads a plain string and a parts array, and returns empty for anything else", () => {
    expect(completionText({ choices: [{ message: { content: "hello" } }] })).toBe("hello");
    expect(completionText({ choices: [{ message: { content: [{ text: "a" }, { text: "b" }] } }] })).toBe("ab");
    expect(completionText({ choices: [] })).toBe("");
    expect(completionText(null)).toBe("");
  });
});
