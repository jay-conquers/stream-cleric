import { describe, expect, it, vi } from "vitest";
import { defaultBotFile } from "../packages/bot/src/model";
import type { FilterWord } from "../src/shared/bot-model";
import type { ImportedMapping, RedeemSnapshot, TwitchRewardRef } from "../src/shared/redeems";
import type { AuthState } from "../src/shared/types";
import type { RedeemEngine } from "../src/main/redeems/engine";
import { RedeemImportService, type RedeemImportDeps } from "../src/main/redeem-import-service";
import firebot from "./fixtures/firebot-channel-rewards.json";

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
  const replaceBlockedWords = vi.fn(async (_before: readonly FilterWord[], _after: readonly FilterWord[]) => undefined);
  const service = new RedeemImportService({
    engine,
    auth: signedOut,
    listRewards,
    addImported,
    botNames,
    replaceBlockedWords,
  });
  return { service, addImported, listRewards, botNames, replaceBlockedWords };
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
    const preview = await service.previewPasted({
      commands: "nope",
      effects: [{ title: "Clip", action: "video", filePath: "https://example.com/a.mp4" }],
      twitchRewards: [{ id: "has space", title: "Nope" }],
    });
    const result = await service.apply(preview);
    expect(result.error).toBe("Nothing to import.");
    expect(addImported).not.toHaveBeenCalled();
    expect(applyImported).not.toHaveBeenCalled();
  });

  it("caps the command list at the source-derived rows", async () => {
    const { service, addImported } = harness();
    const commands = Array.from({ length: 201 }, (_, index) => ({ name: `c${index}`, response: "x" }));
    const preview = await service.previewPasted({ commands });
    const result = await service.apply(preview);
    expect(result.error).toBe("");
    const imported = addImported.mock.calls[0][0] as { commands: unknown[] };
    expect(imported.commands).toHaveLength(200);
  });

  it("keeps a local Firebot video and a Twitch reward id from the source", async () => {
    const applyImported = vi.fn(async (_effects: ImportedMapping[], _twitch: TwitchRewardRef[]) => ({ added: 1, filled: 0, left: 0 }));
    const { service } = harness(() => desk({ applyImported }));
    const preview = await service.previewPasted({
      rewards: firebot.rewards,
      data: [
        { id: "abc_1", broadcaster_id: "7", title: "Hydrate", cost: 100, is_enabled: true },
        { id: "bad id", title: "Skip", cost: 0, is_enabled: true },
      ],
    });
    const result = await service.apply(preview);
    expect(result.error).toBe("");
    expect(result.rewardsAdded).toBe(1);
    const [effects, twitch] = applyImported.mock.calls[0];
    expect(effects.map((effect) => effect.filePath)).toEqual(["/tmp/example/video.mp4", "/tmp/example/sound.mp3", "/tmp/new.mp4"]);
    expect(twitch).toEqual([{ id: "abc_1", title: "Hydrate" }]);
  });

  it("keeps going to rewards when the bot fails, and joins both errors", async () => {
    const applyImported = vi.fn(async () => {
      throw new Error("oauth:secretvalue");
    });
    const { service, addImported } = harness(() => desk({ applyImported }));
    addImported.mockRejectedValue(new Error("bot down"));
    const preview = await service.previewPasted({
      commands: [{ name: "hi", response: "x" }],
      rewards: firebot.rewards,
    });
    const result = await service.apply(preview);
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

  it("returns the full command fields and the filter consequences in the preview payload", async () => {
    const { service, botNames } = harness();
    const current = defaultBotFile().filters;
    current.blacklist = [{ word: "oldword", action: "delete", timeoutSec: 60 }];
    botNames.mockResolvedValue({ commands: [], timers: [], regulars: [], filters: current });
    const preview = await service.previewPasted({
      format: "stream-cleric-bot",
      version: 1,
      commands: [{ name: "so", response: "Go see {user}", level: "mod", cooldownSec: 12 }],
      filters: { blacklist: [{ word: "newword", action: "timeout", timeoutSec: 30 }], whitelist: ["ok"] },
    });
    expect(preview.commands[0]).toMatchObject({ response: "Go see {user}", level: "mod", cooldownSec: 12 });
    expect(preview.filtersChange).not.toBeNull();
    expect(preview.filtersChange?.replaces).toBe(true);
    expect(preview.filtersChange?.lines.join(" ")).toMatch(/spam protection/i);
    expect(preview.filtersChange?.blockedWordsChanged).toBe(true);
    expect(preview.filtersChange?.blockedWordsAdded).toEqual(["newword"]);
    expect(preview.filtersChange?.blockedWordsRemoved).toEqual(["oldword"]);
    expect(preview.filtersChange?.lines.join(" ")).toMatch(/Speech and Ask/);
  });

  it("re-derives from the source instead of trusting the renderer's preview object", async () => {
    const { service, addImported } = harness();
    const preview = await service.previewPasted({
      format: "stream-cleric-bot",
      version: 1,
      commands: [{ name: "so", response: "from source", level: "sub", cooldownSec: 9 }],
      regulars: ["sourceuser"],
      filters: { blacklist: [{ word: "sourceword", action: "delete", timeoutSec: 60 }], whitelist: [] },
    });
    // A renderer bug or attacker edits and adds fields on the echoed preview.
    preview.commands[0]!.response = "tampered";
    preview.commands.push({ ...preview.commands[0]!, id: "added", name: "added", response: "tampered too" });
    preview.regulars = ["tampereduser"];
    preview.filters = { ...preview.filters!, blacklist: [{ word: "tamperedword", action: "ban", timeoutSec: 1 }] };
    const result = await service.apply({ ...preview, overwrite: true });
    expect(result.error).toBe("");
    const payload = addImported.mock.calls[0][0] as {
      commands: { name: string; response: string }[];
      regulars: string[];
      filters: { blacklist: { word: string }[] };
      overwrite: boolean;
    };
    expect(payload.overwrite).toBe(true);
    expect(payload.commands.map((command) => command.name)).toEqual(["so"]);
    expect(payload.commands[0]?.response).toBe("from source");
    expect(payload.regulars).toEqual(["sourceuser"]);
    expect(payload.filters.blacklist.map((word) => word.word)).toEqual(["sourceword"]);
  });

  it("passes the overwrite flag and source-derived new sections to the bot apply", async () => {
    const { service, addImported } = harness();
    const preview = await service.previewPasted({
      format: "stream-cleric-bot",
      version: 1,
      commands: [{ name: "so", response: "hi" }],
      regulars: ["alice"],
      quotes: [{ text: "hi", by: "bob", at: new Date(0).toISOString() }],
      filters: { blacklist: [], whitelist: [] },
    });
    await service.apply({ ...preview, overwrite: true });
    const payload = addImported.mock.calls[0][0] as { overwrite: boolean; regulars: string[]; quotes: unknown[]; filters: unknown };
    expect(payload.overwrite).toBe(true);
    expect(payload.regulars).toEqual(["alice"]);
    expect(payload.quotes).toEqual([{ text: "hi", by: "bob", at: 0 }]);
    expect(payload.filters).toMatchObject({ blacklist: [], whitelist: [] });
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
    const preview = await service.previewPasted({ commands: [{ name: "so", response: "hi" }] });
    const result = await service.apply(preview);
    expect(result.commandsReplaced).toBe(2);
    expect(result.timersReplaced).toBe(1);
    expect(result.regularsAdded).toBe(3);
    expect(result.quotesAdded).toBe(4);
    expect(result.filtersApplied).toBe(true);
  });

  it("calls the blocked-word replace only with the source-derived filter set", async () => {
    const { service, addImported, botNames, replaceBlockedWords } = harness();
    const current = defaultBotFile().filters;
    current.blacklist = [{ word: "old", action: "delete", timeoutSec: 60 }];
    botNames.mockResolvedValue({ commands: [], timers: [], regulars: [], filters: current });
    addImported.mockResolvedValue({
      commandsAdded: 0,
      timersAdded: 0,
      commandsReplaced: 0,
      timersReplaced: 0,
      regularsAdded: 0,
      quotesAdded: 0,
      filtersApplied: true,
      skipped: [],
    });
    const preview = await service.previewPasted({
      format: "stream-cleric-bot",
      version: 1,
      filters: { blacklist: [{ word: "new", action: "ban", timeoutSec: 10 }], whitelist: ["ok"] },
    });
    preview.filters = { ...preview.filters!, blacklist: [{ word: "tampered", action: "delete", timeoutSec: 1 }] };
    await service.apply(preview);
    expect(replaceBlockedWords).toHaveBeenCalledOnce();
    expect(replaceBlockedWords.mock.calls[0][0].map((word) => word.word)).toEqual(["old"]);
    expect(replaceBlockedWords.mock.calls[0][1].map((word) => word.word)).toEqual(["new"]);
  });
});
