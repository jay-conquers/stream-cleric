import { describe, expect, it, vi } from "vitest";
import type { ImportedMapping, RedeemSnapshot, TwitchRewardRef } from "../src/shared/redeems";
import type { AuthState } from "../src/shared/types";
import type { RedeemEngine } from "../src/main/redeems/engine";
import { RedeemImportService, type RedeemImportDeps } from "../src/main/redeem-import-service";

const SNAP = { status: "ready" } as RedeemSnapshot;

type Desk = Pick<
  RedeemEngine,
  | "refresh"
  | "saveMapping"
  | "createReward"
  | "updateTwitchReward"
  | "deleteReward"
  | "restoreHiddenReward"
  | "applyImported"
  | "test"
  | "skip"
  | "clearQueue"
  | "setAlertVolume"
  | "setShoutoutVolume"
>;

function signedOut(): AuthState {
  return { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false };
}

function desk(patch: Partial<Desk> = {}): Desk {
  return {
    refresh: async () => SNAP,
    saveMapping: async () => SNAP,
    createReward: async () => SNAP,
    updateTwitchReward: async () => SNAP,
    deleteReward: async () => SNAP,
    restoreHiddenReward: async () => SNAP,
    applyImported: async () => ({ added: 0, filled: 0, left: 0 }),
    test: async () => undefined,
    skip: () => SNAP,
    clearQueue: () => SNAP,
    setAlertVolume: async () => SNAP,
    setShoutoutVolume: async () => 1,
    ...patch,
  };
}

function harness(engine: RedeemImportDeps["engine"] = () => null) {
  const addImported = vi.fn<RedeemImportDeps["addImported"]>(async () => ({
    commandsAdded: 1,
    timersAdded: 1,
    commandsReplaced: 0,
    timersReplaced: 0,
    regularsAdded: 0,
    quotesAdded: 0,
    filtersApplied: false,
    skipped: [],
  }));
  const listRewards = vi.fn<RedeemImportDeps["listRewards"]>(async () => []);
  const botNames = vi.fn<RedeemImportDeps["botNames"]>(async () => ({ commands: [], timers: [], regulars: [] }));
  const service = new RedeemImportService({
    engine,
    auth: signedOut,
    listRewards,
    addImported,
    botNames,
  });
  return { service, addImported, listRewards, botNames };
}

describe("redeem import service", () => {
  it("refuses a reward edit until channel points have started", () => {
    const { service } = harness();
    expect(() => service.refresh()).toThrow("Channel points are still starting.");
    expect(() => service.setAlertVolume(50)).toThrow("Channel points are still starting.");
  });

  it("sends reward edits to the redeem engine", async () => {
    const refresh = vi.fn(async () => SNAP);
    const setAlertVolume = vi.fn(async () => SNAP);
    const { service } = harness(() => desk({ refresh, setAlertVolume }));
    await expect(service.refresh()).resolves.toBe(SNAP);
    await expect(service.setAlertVolume(40)).resolves.toBe(SNAP);
    expect(refresh).toHaveBeenCalledOnce();
    expect(setAlertVolume).toHaveBeenCalledWith(40);
  });

  it("does not call the bot or the engine when the paste has nothing it can keep", async () => {
    const applyImported = vi.fn(async (_effects: ImportedMapping[], _twitch: TwitchRewardRef[]) => ({ added: 0, filled: 0, left: 0 }));
    const { service, addImported } = harness(() => desk({ applyImported }));
    const result = await service.apply({
      commands: "nope",
      effects: [{ title: "Clip", action: "video", filePath: "https://example.com/a.mp4" }],
      twitchRewards: [{ id: "has space", title: "Nope" }],
    });
    expect(result.error).toBe("Nothing to import.");
    expect(addImported).not.toHaveBeenCalled();
    expect(applyImported).not.toHaveBeenCalled();
  });

  it("caps the lists and keeps a local video and a Twitch reward id", async () => {
    const applyImported = vi.fn(async (_effects: ImportedMapping[], _twitch: TwitchRewardRef[]) => ({ added: 1, filled: 0, left: 0 }));
    const { service, addImported } = harness(() => desk({ applyImported }));
    const commands = Array.from({ length: 201 }, (_, index) => ({ name: `c${index}` }));
    const timers = Array.from({ length: 101 }, (_, index) => ({ name: `t${index}` }));
    const result = await service.apply({
      commands,
      timers,
      effects: [
        { title: "x".repeat(90), action: "video", filePath: "/clips/a.mp4", volume: 150, twitchId: " reward-1 " },
        { title: "Beep", action: "sound", filePath: "/clips/b.wav", volume: "nope" },
        { title: "Gone", action: "tts", filePath: "/clips/c.txt" },
      ],
      twitchRewards: [
        { id: "abc_1", title: "y".repeat(90) },
        { id: "bad id", title: "Skip" },
      ],
    });
    expect(result.error).toBe("");
    expect(result.commandsAdded).toBe(1);
    expect(result.rewardsAdded).toBe(1);
    const imported = addImported.mock.calls[0][0] as { commands: unknown[]; timers: unknown[] };
    expect(imported.commands).toHaveLength(200);
    expect(imported.timers).toHaveLength(100);
    const [effects, twitch] = applyImported.mock.calls[0];
    expect(effects).toHaveLength(2);
    expect(effects[0]).toMatchObject({
      title: "x".repeat(80),
      action: "video",
      filePath: "/clips/a.mp4",
      volume: 100,
      twitchId: "reward-1",
    });
    expect(effects[0]?.placement?.preset).toBe("center");
    expect(effects[1]).toMatchObject({ title: "Beep", action: "sound", volume: 100 });
    expect(effects[1]?.placement).toBeUndefined();
    expect(twitch).toEqual([{ id: "abc_1", title: "y".repeat(80) }]);
  });

  it("keeps going to rewards when the bot fails, and joins both errors", async () => {
    const applyImported = vi.fn(async () => {
      throw new Error("oauth:secretvalue");
    });
    const { service, addImported } = harness(() => desk({ applyImported }));
    addImported.mockRejectedValue(new Error("bot down"));
    const result = await service.apply({
      commands: [{ name: "hi" }],
      effects: [{ title: "Clip", action: "video", filePath: "/clips/a.mp4" }],
    });
    expect(applyImported).toHaveBeenCalledOnce();
    expect(result.commandsAdded).toBe(0);
    expect(result.rewardsAdded).toBe(0);
    expect(result.error).toBe("bot down oauth:[redacted]");
  });

  it("does not list Twitch rewards when nobody is signed in", async () => {
    const { service, listRewards } = harness();
    const preview = await service.importTwitch();
    expect(preview.notes[0]).toMatch(/Log in with Twitch/);
    expect(listRewards).not.toHaveBeenCalled();
  });

  it("annotates collisions from the current bot snapshot", async () => {
    const { service, botNames } = harness();
    botNames.mockResolvedValue({ commands: ["so"], timers: ["Plug"], regulars: ["alice"] });
    const preview = await service.previewPasted({
      format: "stream-cleric-bot",
      version: 1,
      commands: [{ name: "so", response: "hi" }, { name: "new", response: "x" }],
      timers: [{ name: "plug", messages: ["x"], intervalSec: 600 }],
      regulars: ["alice", "bob"],
    });
    expect(preview.collisions.commands).toEqual(["so"]);
    expect(preview.collisions.timers).toEqual(["plug"]);
    expect(preview.collisions.regulars).toEqual(["alice"]);
  });

  it("notes a filter replace when the preview carries filters", async () => {
    const { service } = harness();
    const preview = await service.previewPasted({
      format: "stream-cleric-bot",
      version: 1,
      commands: [],
      filters: { blacklist: [], whitelist: [] },
    });
    expect(preview.notes.some((line) => line.includes("spam protection"))).toBe(true);
  });

  it("passes the overwrite flag and new sections to the bot apply", async () => {
    const { service, addImported } = harness();
    await service.apply({
      commands: [{ name: "so", response: "hi" }],
      regulars: ["alice"],
      quotes: [{ text: "hi", by: "bob", at: 0 }],
      filters: { blacklist: [], whitelist: [] },
      overwrite: true,
    });
    const payload = addImported.mock.calls[0][0] as { overwrite: boolean; regulars: string[]; quotes: unknown[]; filters: unknown };
    expect(payload.overwrite).toBe(true);
    expect(payload.regulars).toEqual(["alice"]);
    expect(payload.quotes).toEqual([{ text: "hi", by: "bob", at: 0 }]);
    expect(payload.filters).toEqual({ blacklist: [], whitelist: [] });
  });

  it("reports the new-section counts from the bot apply", async () => {
    const { service, addImported } = harness();
    addImported.mockResolvedValue({
      commandsAdded: 1,
      timersAdded: 0,
      commandsReplaced: 2,
      timersReplaced: 1,
      regularsAdded: 3,
      quotesAdded: 4,
      filtersApplied: true,
      skipped: [],
    });
    const result = await service.apply({ commands: [{ name: "so", response: "hi" }] });
    expect(result.commandsReplaced).toBe(2);
    expect(result.timersReplaced).toBe(1);
    expect(result.regularsAdded).toBe(3);
    expect(result.quotesAdded).toBe(4);
    expect(result.filtersApplied).toBe(true);
  });
});
