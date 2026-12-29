import { describe, expect, it } from "vitest";
import {
  defaultReview,
  foldTitleLine,
  parseReview,
  transitionReview,
  type ReviewState,
} from "../src/shared/highlights-review";

describe("highlights review state machine", () => {
  it("moves draft → in-review on start", () => {
    expect(transitionReview("draft", "start")).toBe("in-review");
  });

  it("moves in-review → approved on approve, and approved → rendered on render", () => {
    expect(transitionReview("in-review", "approve")).toBe("approved");
    expect(transitionReview("approved", "render")).toBe("rendered");
  });

  it("returns to draft on reject from in-review and approved", () => {
    expect(transitionReview("in-review", "reject")).toBe("draft");
    expect(transitionReview("approved", "reject")).toBe("draft");
  });

  it("refuses every illegal transition with a typed error", () => {
    const illegal: [ReviewState, "start" | "approve" | "reject" | "render"][] = [
      ["in-review", "start"],
      ["approved", "start"],
      ["rendered", "start"],
      ["draft", "approve"],
      ["approved", "approve"],
      ["rendered", "approve"],
      ["draft", "reject"],
      ["rendered", "reject"],
      ["draft", "render"],
      ["in-review", "render"],
      ["rendered", "render"],
    ];
    for (const [state, action] of illegal) {
      expect(() => transitionReview(state, action), `${state} --${action}-->`).toThrow();
    }
  });

  it("cannot double-render: render twice from approved refuses", () => {
    expect(transitionReview("approved", "render")).toBe("rendered");
    expect(() => transitionReview("rendered", "render")).toThrow(/already rendered/i);
  });

  it("cannot double-approve: approve twice refuses", () => {
    expect(transitionReview("in-review", "approve")).toBe("approved");
    expect(() => transitionReview("approved", "approve")).toThrow();
  });

  it("guards render before approval", () => {
    expect(() => transitionReview("draft", "render")).toThrow(/approve/i);
    expect(() => transitionReview("in-review", "render")).toThrow(/approve/i);
  });

  it("defaults to draft and round-trips through parseReview", () => {
    const review = defaultReview(7);
    expect(review.state).toBe("draft");
    expect(review.reelTitleLine).toBe("");
    expect(review.vodTitle).toBe("");
    expect(review.vodTitleLine).toBe("");
    expect(parseReview(JSON.parse(JSON.stringify(review)))?.state).toBe("draft");
    expect(parseReview({ version: 2 })).toBeNull();
    expect(parseReview("nope")).toBeNull();
    expect(parseReview({ version: 1, state: "bogus", updatedAt: 1 })).toBeNull();
  });

  it("keeps a pre-split record's single vodTitleLine as both the title and the thumbnail line (#914)", () => {
    const parsed = parseReview({
      version: 1,
      state: "rendered",
      reelTitleLine: "Reel line",
      vodTitleLine: "The old single line",
      updatedAt: 4,
    });
    expect(parsed?.vodTitle).toBe("The old single line");
    expect(parsed?.vodTitleLine).toBe("The old single line");
  });

  it("keeps a post-split record's title and thumbnail line independent (#914)", () => {
    const parsed = parseReview({
      version: 1,
      state: "rendered",
      reelTitleLine: "Reel line",
      vodTitle: "The published title",
      vodTitleLine: "The thumbnail line",
      updatedAt: 5,
    });
    expect(parsed?.vodTitle).toBe("The published title");
    expect(parsed?.vodTitleLine).toBe("The thumbnail line");
  });

  it("folds title lines for the no-repeat rule", () => {
    expect(foldTitleLine("  Big  Moment ")).toBe("big moment");
    expect(foldTitleLine("BIG MOMENT")).toBe(foldTitleLine("big   moment"));
    expect(foldTitleLine("")).toBe("");
  });
});

describe("highlights review publish transition (#433)", () => {
  it("publishes from rendered only", () => {
    expect(transitionReview("rendered", "publish")).toBe("published");
  });

  it("refuses to publish before render with a desk-ready sentence", () => {
    for (const state of ["draft", "in-review", "approved"] as const) {
      expect(() => transitionReview(state, "publish"), `${state} --publish-->`).toThrow(/Render the reel before publishing\./);
    }
  });

  it("refuses to publish a published run", () => {
    expect(() => transitionReview("published", "publish")).toThrow(/already published\./);
  });

  it("refuses to reject a published run", () => {
    expect(() => transitionReview("published", "reject")).toThrow(/cannot be rejected\./);
  });

  it("round-trips the new publish record through parseReview", () => {
    const published = {
      version: 1,
      state: "published",
      reelTitleLine: "Best moment",
      vodTitleLine: "Full VOD",
      updatedAt: 9,
      chosenThumbnail: "option-a",
      chosenVodThumbnail: "option-b",
      publishedAt: 10,
      publishedVideoId: "vid-1",
      reelThumbnail: "set",
      vodThumbnail: "skipped-not-identified",
      vodThumbnailNote: "No upload matches this stream.",
    };
    const parsed = parseReview(JSON.parse(JSON.stringify(published)));
    expect(parsed?.state).toBe("published");
    expect(parsed?.chosenVodThumbnail).toBe("option-b");
    expect(parsed?.publishedAt).toBe(10);
    expect(parsed?.publishedVideoId).toBe("vid-1");
    expect(parsed?.reelThumbnail).toBe("set");
    expect(parsed?.vodThumbnail).toBe("skipped-not-identified");
    expect(parsed?.vodThumbnailNote).toBe("No upload matches this stream.");
  });

  it("rejects a bogus thumbnail outcome on parse", () => {
    const parsed = parseReview({ version: 1, state: "published", updatedAt: 1, reelThumbnail: "bogus" });
    expect(parsed?.reelThumbnail).toBeUndefined();
  });
});
