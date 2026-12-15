import { describe, expect, it } from "vitest";
import { bindQuitFlush, type QuitApp } from "../src/main/quit-saves";
import { settle, until } from "./helpers/fetch-router";

function fakeApp() {
  const listeners: Array<(event: { preventDefault(): void }) => void> = [];
  const state = { quitCalls: 0, exits: [] as number[], finished: false };
  const app: QuitApp = {
    on(_event, listener) {
      listeners.push(listener);
    },
    quit() {
      state.quitCalls += 1;
      let prevented = false;
      const event = {
        preventDefault() {
          prevented = true;
        },
      };
      for (const listener of listeners) listener(event);
      if (!prevented) state.finished = true;
    },
    exit(code) {
      state.exits.push(code);
    },
  };
  return { app, state };
}

describe("quit flush", () => {
  it("lets the quit through once the drain finishes, without a forced exit", async () => {
    const { app, state } = fakeApp();
    let timeouts = 0;
    bindQuitFlush(
      app,
      async () => {
        await settle(10);
      },
      {
        timeoutMs: 1_000,
        onTimeout: () => {
          timeouts += 1;
        },
      },
    );
    app.quit();
    await until(() => state.finished, "quit finished");
    expect(state.quitCalls).toBe(2);
    expect(state.exits).toEqual([]);
    expect(timeouts).toBe(0);
  });

  it("forces the exit when a save never settles, and reports the timeout once", async () => {
    const { app, state } = fakeApp();
    let timeouts = 0;
    bindQuitFlush(app, () => new Promise<void>(() => undefined), {
      timeoutMs: 40,
      onTimeout: () => {
        timeouts += 1;
      },
    });
    const started = Date.now();
    app.quit();
    await until(() => state.exits.length > 0, "forced exit");
    expect(state.exits).toEqual([0]);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(timeouts).toBe(1);
    // The drain never finished, so the follow-up quit never happened.
    expect(state.quitCalls).toBe(1);
    expect(state.finished).toBe(false);
  });

  it("still quits when the drain itself fails", async () => {
    const { app, state } = fakeApp();
    bindQuitFlush(
      app,
      async () => {
        throw new Error("disk gone");
      },
      { timeoutMs: 1_000 },
    );
    app.quit();
    await until(() => state.finished, "quit finished");
    expect(state.exits).toEqual([]);
  });

  it("stays open when the close prompt says to stay, then quits on a later yes", async () => {
    const { app, state } = fakeApp();
    let allow = false;
    bindQuitFlush(app, async () => undefined, {
      timeoutMs: 1_000,
      confirm: async () => allow,
    });
    app.quit();
    await settle(20);
    expect(state.finished).toBe(false);
    expect(state.quitCalls).toBe(1);
    allow = true;
    app.quit();
    await until(() => state.finished, "quit finished");
    expect(state.exits).toEqual([]);
    expect(state.quitCalls).toBe(3);
  });
});
