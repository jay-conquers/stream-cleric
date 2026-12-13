import { describe, expect, it } from "vitest";
import { RendererCrashBreaker } from "../src/main/renderer-crash-breaker";

const SECOND = 1_000;

function breakerOnClock() {
  let at = 0;
  const breaker = new RendererCrashBreaker({ now: () => at });
  return {
    breaker,
    advance: (ms: number) => {
      at += ms;
    },
  };
}

describe("renderer crash breaker", () => {
  it("allows three reloads, then stops on the fourth crash in the window", () => {
    const { breaker, advance } = breakerOnClock();
    expect(breaker.recordCrash()).toBe(true);
    advance(10 * SECOND);
    expect(breaker.recordCrash()).toBe(true);
    advance(10 * SECOND);
    expect(breaker.recordCrash()).toBe(true);
    expect(breaker.stopped).toBe(false);
    advance(10 * SECOND);
    expect(breaker.recordCrash()).toBe(false);
    expect(breaker.stopped).toBe(true);
    advance(10 * SECOND);
    expect(breaker.recordCrash()).toBe(false);
  });

  it("counts a rolling window: a crash after the oldest reload ages out is allowed", () => {
    const { breaker, advance } = breakerOnClock();
    expect(breaker.recordCrash()).toBe(true); // t = 0
    advance(60 * SECOND);
    expect(breaker.recordCrash()).toBe(true); // t = 60s
    advance(59 * SECOND);
    expect(breaker.recordCrash()).toBe(true); // t = 119s, three inside the window
    advance(2 * SECOND);
    // t = 121s: the first reload is now outside the two minutes, so only
    // two count and this crash may reload again.
    expect(breaker.recordCrash()).toBe(true);
    expect(breaker.stopped).toBe(false);
  });

  it("never trips when crashes are spread further apart than the window", () => {
    const { breaker, advance } = breakerOnClock();
    for (let i = 0; i < 6; i++) {
      expect(breaker.recordCrash()).toBe(true);
      advance(3 * 60 * SECOND);
    }
    expect(breaker.stopped).toBe(false);
  });

  it("resets after five quiet minutes, even once tripped", () => {
    const { breaker, advance } = breakerOnClock();
    expect(breaker.recordCrash()).toBe(true);
    expect(breaker.recordCrash()).toBe(true);
    expect(breaker.recordCrash()).toBe(true);
    expect(breaker.recordCrash()).toBe(false);
    expect(breaker.stopped).toBe(true);
    advance(5 * 60 * SECOND);
    expect(breaker.recordCrash()).toBe(true);
    expect(breaker.stopped).toBe(false);
  });

  it("stays tripped while crashes keep arriving inside the quiet period", () => {
    const { breaker, advance } = breakerOnClock();
    expect(breaker.recordCrash()).toBe(true);
    expect(breaker.recordCrash()).toBe(true);
    expect(breaker.recordCrash()).toBe(true);
    expect(breaker.recordCrash()).toBe(false);
    advance(4 * 60 * SECOND);
    // A crash four minutes later is not five quiet minutes, and it restarts
    // the quiet clock.
    expect(breaker.recordCrash()).toBe(false);
    advance(4 * 60 * SECOND);
    expect(breaker.recordCrash()).toBe(false);
    advance(5 * 60 * SECOND);
    expect(breaker.recordCrash()).toBe(true);
    expect(breaker.stopped).toBe(false);
  });
});
