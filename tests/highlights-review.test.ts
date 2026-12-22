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
    expect(review.vodTitleLine).toBe("");
    expect(parseReview(JSON.parse(JSON.stringify(review)))?.state).toBe("draft");
    expect(parseReview({ version: 2 })).toBeNull();
    expect(parseReview("nope")).toBeNull();
    expect(parseReview({ version: 1, state: "bogus", updatedAt: 1 })).toBeNull();
  });

  it("folds title lines for the no-repeat rule", () => {
    expect(foldTitleLine("  Big  Moment ")).toBe("big moment");
    expect(foldTitleLine("BIG MOMENT")).toBe(foldTitleLine("big   moment"));
    expect(foldTitleLine("")).toBe("");
  });
});
