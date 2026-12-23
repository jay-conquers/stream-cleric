import { describe, expect, it } from "vitest";
import { beginOrRecoverLogin, youtubeLoginPending } from "../src/shared/login-recovery";

describe("login recovery", () => {
  it("cancels a waiting login, then begins a fresh one", async () => {
    const calls: string[] = [];
    const started = await beginOrRecoverLogin({
      pending: true,
      cancel: () => {
        calls.push("cancel");
      },
      begin: async () => {
        calls.push("begin");
        return "started";
      },
    });
    expect(calls).toEqual(["cancel", "begin"]);
    expect(started).toBe("started");
  });

  it("begins without cancelling when nothing is waiting", async () => {
    const calls: string[] = [];
    await beginOrRecoverLogin({
      pending: false,
      cancel: () => {
        calls.push("cancel");
      },
      begin: async () => {
        calls.push("begin");
      },
    });
    expect(calls).toEqual(["begin"]);
  });

  it("waits for an async cancel before beginning", async () => {
    const calls: string[] = [];
    await beginOrRecoverLogin({
      pending: true,
      cancel: async () => {
        await Promise.resolve();
        calls.push("cancel");
      },
      begin: async () => {
        calls.push("begin");
      },
    });
    expect(calls).toEqual(["cancel", "begin"]);
  });
});

describe("YouTube login purpose", () => {
  it("treats only the matching purpose's waiting login as this button's", () => {
    const login = { verificationUri: "https://accounts.google.com/approve", expiresAt: 1 };
    expect(youtubeLoginPending({ login, purpose: "desk" }, "desk")).toBe(true);
    expect(youtubeLoginPending({ login, purpose: "bot" }, "desk")).toBe(false);
    expect(youtubeLoginPending({ login, purpose: "members" }, "desk")).toBe(false);
    expect(youtubeLoginPending({ login, purpose: "bot" }, "bot")).toBe(true);
    expect(youtubeLoginPending({ login, purpose: "desk" }, "bot")).toBe(false);
  });

  it("does not treat an absent or finished login as pending", () => {
    expect(youtubeLoginPending({ login: null, purpose: null }, "desk")).toBe(false);
    expect(youtubeLoginPending({ login: null, purpose: "desk" }, "desk")).toBe(false);
    expect(youtubeLoginPending(null, "desk")).toBe(false);
    expect(youtubeLoginPending(undefined, "desk")).toBe(false);
  });
});
