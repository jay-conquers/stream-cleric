// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  POLL_GRAPH_HEIGHT,
  POLL_GRAPH_MARGIN,
  POLL_GRAPH_WIDTH,
  applyPollFallbackBox,
  parsePollGraphStyle,
  pollPieSlices,
} from "../src/shared/poll-graph";
import { placePollWidget } from "../src/shared/overlay-widgets";

describe("poll graph geometry", () => {
  it("parses the three styles and treats anything else as horizontal bars", () => {
    expect(parsePollGraphStyle("horizontal")).toBe("horizontal");
    expect(parsePollGraphStyle("vertical")).toBe("vertical");
    expect(parsePollGraphStyle("pie")).toBe("pie");
    expect(parsePollGraphStyle(undefined)).toBe("horizontal");
    expect(parsePollGraphStyle("columns")).toBe("horizontal");
    expect(parsePollGraphStyle(1)).toBe("horizontal");
  });

  it("splits a pie from the vote counts, and splits an empty poll evenly", () => {
    const slices = pollPieSlices([1, 2]);
    expect(slices.map((slice) => slice.length)).toEqual([33.3, 66.7]);
    expect(slices.reduce((sum, slice) => sum + slice.length, 0)).toBeCloseTo(100, 5);
    expect(slices[0]?.offset).toBe(25);
    expect(slices[1]?.offset).toBeCloseTo(25 - 33.3, 5);
    expect(slices[0]?.color).not.toBe(slices[1]?.color);

    const empty = pollPieSlices([0, 0, 0]);
    expect(empty.map((slice) => slice.length).reduce((sum, length) => sum + length, 0)).toBeCloseTo(100, 5);
    expect(empty.every((slice) => slice.length > 30)).toBe(true);

    const whole = pollPieSlices([4, 0]);
    expect(whole.map((slice) => slice.length)).toEqual([100, 0]);
    expect(pollPieSlices([])).toEqual([]);
  });

  it("places a new poll in the bottom-left corner and steps off a covered corner", () => {
    const canvas = { width: 1920, height: 1080 };
    expect(placePollWidget(canvas, [])).toEqual({
      x: POLL_GRAPH_MARGIN,
      y: 1080 - POLL_GRAPH_HEIGHT - POLL_GRAPH_MARGIN,
      width: POLL_GRAPH_WIDTH,
      height: POLL_GRAPH_HEIGHT,
      rotation: 0,
    });
    const covered = placePollWidget(canvas, [{
      x: 20,
      y: 780,
      width: 40,
      height: 40,
      rotation: 0,
    }]);
    expect(covered.x).toBe(POLL_GRAPH_MARGIN + 24);
    expect(covered.y).toBe(1080 - POLL_GRAPH_HEIGHT - POLL_GRAPH_MARGIN - 24);

    const root = document.createElement("div");
    applyPollFallbackBox(root);
    expect(root.style.left).toBe(`${POLL_GRAPH_MARGIN}px`);
    expect(root.style.bottom).toBe(`${POLL_GRAPH_MARGIN}px`);
    expect(root.style.width).toBe(`${POLL_GRAPH_WIDTH}px`);
    expect(root.style.right).toBe("auto");
    expect(root.style.transform).toBe("none");
  });
});
