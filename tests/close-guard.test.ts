import { describe, expect, it } from "vitest";
import { createCloseGuard } from "../src/main/highlights/close-guard";
import type { ActiveJob } from "../src/main/highlights/job-state";

function job(runId: string): ActiveJob {
  return { runId, sourceName: "Friday night.mp4", step: "render", detail: "Clip 3 of 12" };
}

function rig(startingJob: ActiveJob | null = null) {
  const state = {
    job: startingJob,
    asks: [] as ActiveJob[],
    marks: 0,
    answer: async (_asked: ActiveJob): Promise<boolean> => true,
    failMark: false,
  };
  const guard = createCloseGuard({
    activeJob: () => state.job,
    ask: (asked) => {
      state.asks.push(asked);
      return state.answer(asked);
    },
    markInterrupted: async () => {
      state.marks += 1;
      if (state.failMark) throw new Error("the disk is gone");
    },
  });
  return { guard, state };
}

describe("close guard", () => {
  it("passes the fallback answer through when no run is going, and never asks", async () => {
    const { guard, state } = rig();
    let fallbackCalls = 0;
    await expect(guard.ask(async () => {
      fallbackCalls += 1;
      return false;
    })).resolves.toBe(false);
    expect(fallbackCalls).toBe(1);
    expect(state.asks).toHaveLength(0);
    await guard.settleOnQuit();
    expect(state.marks).toBe(0);
  });

  it("keeps working on Keep working, and marks nothing when the quit never drains", async () => {
    const { guard, state } = rig(job("run-1"));
    state.answer = async () => false;
    let fallbackCalls = 0;
    await expect(guard.ask(async () => {
      fallbackCalls += 1;
      return true;
    })).resolves.toBe(false);
    expect(state.asks.map((asked) => asked.runId)).toEqual(["run-1"]);
    expect(fallbackCalls).toBe(0);
    await guard.settleOnQuit();
    expect(state.marks).toBe(0);
  });

  it("still consults the draft prompt on Close anyway, and marks the same run at settle", async () => {
    const { guard, state } = rig(job("run-1"));
    let fallbackCalls = 0;
    await expect(guard.ask(async () => {
      fallbackCalls += 1;
      return true;
    })).resolves.toBe(true);
    expect(state.asks.map((asked) => asked.sourceName)).toEqual(["Friday night.mp4"]);
    expect(fallbackCalls).toBe(1);
    await guard.settleOnQuit();
    expect(state.marks).toBe(1);
  });

  it("marks nothing when the approved run finished before the quit drained", async () => {
    const { guard, state } = rig(job("run-1"));
    await guard.ask(async () => true);
    state.job = null;
    await guard.settleOnQuit();
    expect(state.marks).toBe(0);
  });

  it("marks nothing when a different run is the one still going at settle", async () => {
    const { guard, state } = rig(job("run-1"));
    await guard.ask(async () => true);
    state.job = job("run-2");
    await guard.settleOnQuit();
    expect(state.marks).toBe(0);
  });

  it("clears the approval at settle, so a second settle marks nothing", async () => {
    const { guard, state } = rig(job("run-1"));
    await guard.ask(async () => true);
    await guard.settleOnQuit();
    expect(state.marks).toBe(1);
    await guard.settleOnQuit();
    expect(state.marks).toBe(1);
  });

  it("allows the close without asking or consulting the draft prompt once the OS is shutting down", async () => {
    const { guard, state } = rig(job("run-1"));
    guard.noteOsShutdown();
    let fallbackCalls = 0;
    await expect(guard.ask(async () => {
      fallbackCalls += 1;
      return false;
    })).resolves.toBe(true);
    expect(state.asks).toHaveLength(0);
    expect(fallbackCalls).toBe(0);
    await guard.settleOnQuit();
    expect(state.marks).toBe(1);
  });

  it("treats a prompt that throws as Close anyway, the way the close prompt does", async () => {
    const { guard, state } = rig(job("run-1"));
    state.answer = async () => {
      throw new Error("the dialog is already gone");
    };
    let fallbackCalls = 0;
    await expect(guard.ask(async () => {
      fallbackCalls += 1;
      return true;
    })).resolves.toBe(true);
    expect(fallbackCalls).toBe(1);
    await guard.settleOnQuit();
    expect(state.marks).toBe(1);
  });

  it("marks once for a repeated shutdown notice and swallows a failed marking", async () => {
    const { guard, state } = rig(job("run-1"));
    state.failMark = true;
    guard.noteOsShutdown();
    guard.noteOsShutdown();
    await expect(guard.settleOnQuit()).resolves.toBeUndefined();
    expect(state.marks).toBe(1);
  });

  it("never throws from settle, even when the run read or the marking does", async () => {
    const guard = createCloseGuard({
      activeJob: () => {
        throw new Error("the runs folder is gone");
      },
      ask: async () => true,
      markInterrupted: async () => {
        throw new Error("the disk is gone");
      },
    });
    await expect(guard.settleOnQuit()).resolves.toBeUndefined();
    guard.noteOsShutdown();
    await expect(guard.settleOnQuit()).resolves.toBeUndefined();
  });
});
