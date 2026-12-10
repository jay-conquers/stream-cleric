// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { paintPollCard, pollCardVisible, type PollCard } from "../src/overlay/poll-card";

function card(patch: Partial<PollCard> = {}): PollCard {
  return {
    question: "Which map?",
    status: "running",
    endsAt: 30_000,
    holdUntil: 0,
    total: 3,
    headline: "",
    options: [
      { letter: "A", text: "Dust", votes: 1, percent: 33, leading: false },
      { letter: "B", text: "Mirage", votes: 2, percent: 67, leading: true },
    ],
    ...patch,
  };
}

describe("poll card", () => {
  it("draws counts as text and hides after the hold", () => {
    const root = document.createElement("div");
    document.body.append(root);
    paintPollCard(root, card(), 10_000);
    expect(root.textContent).toContain("Which map?");
    expect(root.textContent).toContain("Dust");
    expect(root.textContent).toContain("2 · 67%");
    expect(root.textContent).toContain("0:20 left");
    const bars = root.querySelectorAll(".poll-bar");
    const bar = bars[1];
    if (!(bar instanceof HTMLElement)) throw new Error("missing bar");
    expect(bar.style.width).toBe("67%");
    expect(root.querySelector(".poll-question")?.innerHTML).toBe("Which map?");

    const ended = card({ status: "ended", holdUntil: 20_000, headline: "B Mirage wins with 2 of 3 (67%)." });
    paintPollCard(root, ended, 15_000);
    expect(root.textContent).toContain("B Mirage wins");
    expect(pollCardVisible(ended, 20_000)).toBe(false);
    paintPollCard(root, ended, 20_000);
    expect(root.textContent).toBe("");
    paintPollCard(root, null, 0);
    expect(root.childElementCount).toBe(0);
  });
});
