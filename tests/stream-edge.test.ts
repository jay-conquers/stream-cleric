import { describe, expect, it } from "vitest";
import { streamEdge } from "../src/main/stages/stream-edge";

describe("OBS stream-edge derivation (#443 CP-2)", () => {
  it("derives a live edge on false→true and on first sight", () => {
    expect(streamEdge(null, true)).toBe("live");
    expect(streamEdge(false, true)).toBe("live");
    expect(streamEdge(true, true)).toBeNull();
  });

  it("derives a stop edge on true→false only", () => {
    expect(streamEdge(true, false)).toBe("stopped");
    expect(streamEdge(false, false)).toBeNull();
    expect(streamEdge(null, false)).toBeNull();
  });
});
