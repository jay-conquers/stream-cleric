// #842 — a rejected candidate card is remembered by source + range on a
// multi-source run, so rejecting one source's card never hides another's.
import { describe, expect, it } from "vitest";
import { candidateRejectionKey } from "../src/shared/highlights-candidates";

describe("candidate rejection identity (#842)", () => {
  it("keeps the same range on two sources distinct on a multi-source run", () => {
    const s1 = candidateRejectionKey({ startSec: 10, endSec: 30 }, true);
    const s2 = candidateRejectionKey({ startSec: 10, endSec: 30, sourceKey: "s2" }, true);
    expect(s2).toBe("s2:10-30");
    expect(s1).toBe("s1:10-30");
    expect(s1).not.toBe(s2);
  });

  it("keeps the historical range-only identity for a single-source run", () => {
    expect(candidateRejectionKey({ startSec: 10, endSec: 30 }, false)).toBe("10-30");
    expect(candidateRejectionKey({ startSec: 10, endSec: 30, sourceKey: "s2" }, false)).toBe("10-30");
  });
});
