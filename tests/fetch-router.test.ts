import { describe, expect, it } from "vitest";
import { until } from "./helpers/fetch-router";

describe("until", () => {
  it("lets a microtask that is already queued satisfy the predicate before the deadline fails", async () => {
    let ready = false;
    queueMicrotask(() => {
      ready = true;
    });
    await until(() => ready, "queued update", -1);
    expect(ready).toBe(true);
  });
});
