import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DeskHost } from "../src/main/desk-host";
import { RedeemEngine } from "../src/main/redeems/engine";
import type { AppContext } from "../src/main/stages/types";
import type { TwitchReward } from "../src/main/twitch/helix";

const OWNED: TwitchReward = { id: "reward-owned", title: "Hydrate", cost: 50, enabled: true, prompt: "", cooldownSec: 0 };
const OTHER: TwitchReward = { id: "reward-other", title: "Clip", cost: 10, enabled: true, prompt: "", cooldownSec: 0 };

function harness(options: { missing?: string[]; failDelete?: boolean; owned?: TwitchReward[]; all?: TwitchReward[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-redeem-delete-"));
  const deleted: string[] = [];
  const all = options.all ?? [OWNED, OTHER];
  const owned = options.owned ?? [OWNED];
  const ctx = {
    host: new DeskHost(),
    version: "0.16.0",
    log: { info() {}, error() {} },
    settings: {
      file: path.join(dir, "settings.json"),
      load: () => ({
        platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false },
        twitchChannel: "examplechannel",
      }),
    },
    auth: {
      state: () => ({
        loggedIn: true,
        userId: "42",
        login: "examplechannel",
        scopes: [],
        missingScopes: options.missing ?? [],
      }),
      addListener: () => () => {},
    },
    helix: {
      listCustomRewards: async (_id: string, onlyManageable: boolean) => (onlyManageable ? owned : all),
      deleteCustomReward: async (_user: string, id: string) => {
        deleted.push(id);
        if (options.failDelete) throw new Error("Twitch refused that reward.");
      },
    },
    server: {
      host: "127.0.0.1",
      port: 4777,
      clientCount: () => 0,
      broadcast() {},
    },
    emit() {},
  } as unknown as AppContext;
  fs.writeFileSync(
    path.join(dir, "redeems.json"),
    JSON.stringify({
      soundFolder: "/sounds",
      mappings: [
        { rewardId: OWNED.id, title: OWNED.title, action: "sound", filePath: path.join(dir, "tone.wav"), volume: 100, maxDurationMs: null, enabled: true },
        { rewardId: OTHER.id, title: OTHER.title, action: "none", filePath: "", volume: 100, maxDurationMs: null, enabled: true },
        { rewardId: "", title: "Imported only", action: "none", filePath: "", volume: 100, maxDurationMs: null, enabled: true },
      ],
    }),
  );
  fs.writeFileSync(path.join(dir, "tone.wav"), "RIFF....WAVE");
  return { engine: new RedeemEngine(ctx), deleted, dir };
}

function saved(dir: string): { mappings: { rewardId: string; title: string }[]; hidden?: { id: string; title: string }[] } {
  return JSON.parse(fs.readFileSync(path.join(dir, "redeems.json"), "utf8")) as {
    mappings: { rewardId: string; title: string }[];
    hidden?: { id: string; title: string }[];
  };
}

describe("delete a redeem", () => {
  it("deletes a reward this app created on Twitch and drops the local mapping", async () => {
    const { engine, deleted, dir } = harness();
    await engine.refresh();
    await engine.test(OWNED.id);
    expect(engine.snapshot().queue.current?.rewardId).toBe(OWNED.id);
    const snap = await engine.deleteReward(OWNED.id, OWNED.title);
    expect(deleted).toEqual([OWNED.id]);
    expect(snap.rewards.map((row) => row.id)).not.toContain(OWNED.id);
    expect(snap.queue.current).toBeNull();
    expect(snap.hidden).toEqual([]);
    expect(saved(dir).mappings.map((item) => item.rewardId)).not.toContain(OWNED.id);
    expect(saved(dir).hidden).toBeUndefined();
  });

  it("removes any other row from the app only and keeps that Twitch id hidden", async () => {
    const { engine, deleted, dir } = harness();
    await engine.refresh();
    const snap = await engine.deleteReward(OTHER.id, OTHER.title);
    expect(deleted).toEqual([]);
    expect(snap.rewards.map((row) => row.id)).not.toContain(OTHER.id);
    expect(snap.hidden).toEqual([{ id: OTHER.id, title: OTHER.title }]);
    expect(saved(dir).hidden).toEqual([{ id: OTHER.id, title: OTHER.title }]);
    const again = await engine.refresh();
    expect(again.rewards.map((row) => row.id)).not.toContain(OTHER.id);
    const imported = await engine.applyImported([], [{ id: OTHER.id, title: OTHER.title }]);
    expect(imported.added).toBe(0);
    expect(engine.snapshot().rewards.map((row) => row.id)).not.toContain(OTHER.id);
    const restored = await engine.restoreHiddenReward(OTHER.id);
    expect(restored.hidden).toEqual([]);
    expect(restored.rewards.map((row) => row.id)).toContain(OTHER.id);
  });

  it("keeps the row when Twitch refuses, and when the login cannot manage rewards", async () => {
    const refused = harness({ failDelete: true });
    await refused.engine.refresh();
    await expect(refused.engine.deleteReward(OWNED.id, OWNED.title)).rejects.toThrow(/Twitch refused/);
    expect(refused.engine.snapshot().rewards.map((row) => row.id)).toContain(OWNED.id);
    expect(saved(refused.dir).mappings.map((item) => item.rewardId)).toContain(OWNED.id);
    expect(saved(refused.dir).hidden).toBeUndefined();

    const blocked = harness({ missing: ["channel:manage:redemptions"] });
    await blocked.engine.refresh();
    await expect(blocked.engine.deleteReward(OWNED.id, OWNED.title)).rejects.toThrow(/Log in again/);
    expect(blocked.deleted).toEqual([]);
    expect(blocked.engine.snapshot().rewards.map((row) => row.id)).toContain(OWNED.id);
  });

  it("removes a row that is not on Twitch without remembering a hidden id", async () => {
    const { engine, deleted, dir } = harness();
    await engine.refresh();
    const snap = await engine.deleteReward("", "Imported only");
    expect(deleted).toEqual([]);
    expect(snap.rewards.map((row) => row.title)).not.toContain("Imported only");
    expect(snap.hidden).toEqual([]);
    expect(saved(dir).mappings.map((item) => item.title)).not.toContain("Imported only");
    expect(saved(dir).hidden).toBeUndefined();
  });
});
