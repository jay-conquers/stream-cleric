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

  it("draws vertical bars and a pie with a legend, and keeps option text as text", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const marked = card({
      question: "<img src=x onerror=alert(1)>",
      options: [
        { letter: "A", text: "<b>Dust</b>", votes: 1, percent: 33, leading: false },
        { letter: "B", text: "Mirage", votes: 2, percent: 67, leading: true },
      ],
    });
    paintPollCard(root, { ...marked, style: "vertical" }, 10_000);
    const column = root.querySelectorAll(".poll-bar")[1];
    if (!(column instanceof HTMLElement)) throw new Error("missing column");
    expect(column.style.height).toBe("67%");
    expect(column.style.transition).toContain("height");
    expect(root.textContent).toContain("<b>Dust</b>");
    expect(root.querySelector("b")).toBeNull();
    expect(root.querySelector("img")).toBeNull();

    paintPollCard(root, { ...marked, style: "pie" }, 10_000);
    const slices = root.querySelectorAll(".poll-slice");
    expect(slices).toHaveLength(2);
    expect(slices[1]?.getAttribute("stroke-dasharray")?.startsWith("66.7")).toBe(true);
    expect(slices[0]?.getAttribute("stroke")).toBe("#7eb6ff");
    expect(slices[1]?.getAttribute("stroke")).toBe("#e2b15a");
    expect(root.querySelector(".poll-legend")?.textContent).toContain("Mirage");
    expect(root.querySelector(".poll-legend")?.textContent).toContain("2 · 67%");
    expect(root.querySelector("b")).toBeNull();
    expect(root.querySelector("img")).toBeNull();

    paintPollCard(root, { ...marked, style: "horizontal" }, 10_000);
    const bar = root.querySelectorAll(".poll-bar")[1];
    if (!(bar instanceof HTMLElement)) throw new Error("missing bar");
    expect(bar.style.width).toBe("67%");
    expect(bar.style.transition).toContain("width");
    expect(root.querySelector(".poll-slice")).toBeNull();
  });
});
