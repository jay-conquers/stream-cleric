import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeskHost } from "../src/main/desk-host";
import { RedeemEngine } from "../src/main/redeems/engine";
import type { AppContext } from "../src/main/stages/types";
import { buildRewardBody, buildRewardPatch, Helix, type RewardWrite, type TwitchReward } from "../src/main/twitch/helix";
import { RedeemsView } from "../src/renderer/components/RedeemsView";
import {
  REDEEM_PROMPT_CLEAR_REFUSAL,
  type RedeemSnapshot,
  type RewardRow,
} from "../src/shared/redeems";

const REWARD: TwitchReward = {
  id: "reward-1",
  title: "Hydrate",
  cost: 50,
  enabled: true,
  prompt: "Say the line",
  cooldownSec: 0,
};

function helix(fetchImpl: typeof fetch): Helix {
  return new Helix({
    clientId: () => "client1234567890",
    getToken: async () => "access-TESTTOKEN",
    refresh: async () => undefined,
    fetchImpl,
  });
}

describe("Helix reward cooldown and prompt", () => {
  it("reads the cooldown pair and the prompt from a reward row", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              id: "reward-1",
              title: "Hydrate",
              cost: 50,
              is_enabled: true,
              prompt: "Say the line",
              global_cooldown_setting: { is_enabled: true, global_cooldown_seconds: 90 },
            },
            {
              id: "reward-2",
              title: "No cooldown",
              cost: 10,
              is_enabled: false,
              prompt: "",
              global_cooldown_setting: { is_enabled: false, global_cooldown_seconds: 600 },
            },
          ],
        }),
        { status: 200 },
      );
    await expect(helix(fetchImpl).listCustomRewards("42", false)).resolves.toEqual([
      { id: "reward-1", title: "Hydrate", cost: 50, enabled: true, prompt: "Say the line", cooldownSec: 90 },
      { id: "reward-2", title: "No cooldown", cost: 10, enabled: false, prompt: "", cooldownSec: 0 },
    ]);
  });

  it("sends a prompt and the cooldown pair on create", async () => {
    const bodies: unknown[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      bodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
      return new Response(
        JSON.stringify({
          data: [{ id: "reward-9", title: "Horn", cost: 500, is_enabled: true, prompt: "Say hi", global_cooldown_setting: { is_enabled: true, global_cooldown_seconds: 60 } }],
        }),
        { status: 200 },
      );
    };
    await expect(helix(fetchImpl).createCustomReward("42", "Horn", 500, { prompt: "  Say hi  ", cooldownSec: 60 })).resolves.toMatchObject({
      id: "reward-9",
      prompt: "Say hi",
      cooldownSec: 60,
    });
    expect(bodies[0]).toEqual({
      title: "Horn",
      cost: 500,
      is_enabled: true,
      prompt: "Say hi",
      is_global_cooldown_enabled: true,
      global_cooldown_seconds: 60,
    });
  });

  it("omits an empty prompt and a zero cooldown on create, leaving Twitch's defaults", async () => {
    const bodies: unknown[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      bodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
      return new Response(JSON.stringify({ data: [{ id: "reward-9", title: "Horn", cost: 500 }] }), { status: 200 });
    };
    await helix(fetchImpl).createCustomReward("42", "Horn", 500, { prompt: "   ", cooldownSec: 0 });
    expect(bodies[0]).toEqual({
      title: "Horn",
      cost: 500,
      is_enabled: true,
      is_global_cooldown_enabled: false,
      global_cooldown_seconds: 0,
    });
  });

  it("sends a prompt and a paired cooldown on update, and both fields when turning one off", async () => {
    const bodies: unknown[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      bodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };
    const api = helix(fetchImpl);
    await api.updateCustomReward("42", "reward-1", { prompt: "New line", cooldownSec: 120 });
    await api.updateCustomReward("42", "reward-1", { cooldownSec: 0 });
    expect(bodies).toEqual([
      { prompt: "New line", is_global_cooldown_enabled: true, global_cooldown_seconds: 120 },
      { is_global_cooldown_enabled: false, global_cooldown_seconds: 0 },
    ]);
  });

  it("refuses an empty prompt on update, because Twitch ignores it instead of clearing one", async () => {
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ data: [] }), { status: 200 });
    await expect(helix(fetchImpl).updateCustomReward("42", "reward-1", { prompt: "" })).rejects.toThrow(REDEEM_PROMPT_CLEAR_REFUSAL);
    await expect(helix(fetchImpl).updateCustomReward("42", "reward-1", { prompt: "   " })).rejects.toThrow(REDEEM_PROMPT_CLEAR_REFUSAL);
  });

  it("refuses a prompt with a URL or a path, a prompt over the cap, and a bad cooldown before sending", () => {
    for (const prompt of ["https://evil.example/a", "see https://evil.example/a", "/tmp/a", "~/a", "../a", "C:\\a", "see a\\b here"]) {
      expect(() => buildRewardPatch({ prompt }), prompt).toThrow(/web address or a file path/);
      expect(() => buildRewardBody("Horn", 500, true, { prompt }), prompt).toThrow(/web address or a file path/);
    }
    expect(() => buildRewardPatch({ prompt: "a".repeat(201) })).toThrow("Keep the prompt to 200 characters.");
    expect(() => buildRewardPatch({ cooldownSec: -1 })).toThrow(/whole number of seconds/);
    expect(() => buildRewardPatch({ cooldownSec: 1.5 })).toThrow(/whole number of seconds/);
    expect(() => buildRewardBody("Horn", 500, true, { cooldownSec: 604_801 })).toThrow(/whole number of seconds/);
  });
});

describe("redeem engine cooldown and prompt authoring", () => {
  function harness(rewards: TwitchReward[] = [REWARD]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-redeem-authoring-"));
    const state = { all: rewards.map((reward) => ({ ...reward })) };
    const calls = {
      create: [] as { title: string; cost: number; extras: { prompt?: string; cooldownSec?: number } }[],
      update: [] as { rewardId: string; patch: RewardWrite }[],
    };
    const ctx = {
      host: new DeskHost(),
      version: "0.39.0",
      log: { info() {}, error() {} },
      settings: {
        file: path.join(dir, "settings.json"),
        load: () => ({
          platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false },
          twitchChannel: "examplechannel",
        }),
      },
      auth: {
        state: () => ({ loggedIn: true, userId: "42", login: "examplechannel", scopes: [], missingScopes: [] }),
        addListener: () => () => {},
      },
      helix: {
        listCustomRewards: async () => state.all.map((reward) => ({ ...reward })),
        createCustomReward: async (_user: string, title: string, cost: number, extras: { prompt?: string; cooldownSec?: number }) => {
          calls.create.push({ title, cost, extras });
          const reward: TwitchReward = {
            id: "reward-9",
            title,
            cost,
            enabled: true,
            prompt: extras.prompt ?? "",
            cooldownSec: extras.cooldownSec ?? 0,
          };
          state.all.push(reward);
          return { ...reward };
        },
        updateCustomReward: async (_user: string, rewardId: string, patch: RewardWrite) => {
          calls.update.push({ rewardId, patch });
          const row = state.all.find((reward) => reward.id === rewardId);
          if (!row) return;
          if (patch.title !== undefined) row.title = patch.title;
          if (patch.cost !== undefined) row.cost = patch.cost;
          if (patch.enabled !== undefined) row.enabled = patch.enabled;
          if (patch.prompt !== undefined) row.prompt = patch.prompt;
          if (patch.cooldownSec !== undefined) row.cooldownSec = patch.cooldownSec;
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
          { rewardId: REWARD.id, title: REWARD.title, action: "none", filePath: "", volume: 100, maxDurationMs: null, enabled: true },
        ],
      }),
    );
    return { engine: new RedeemEngine(ctx), calls };
  }

  it("creates a reward with a prompt and cooldown and shows both in the snapshot", async () => {
    const { engine, calls } = harness();
    await engine.refresh();
    const snap = await engine.createReward("Horn blast", 500, { prompt: "Say hi", cooldownSec: 60 });
    expect(calls.create).toEqual([{ title: "Horn blast", cost: 500, extras: { prompt: "Say hi", cooldownSec: 60 } }]);
    expect(snap.rewards.find((row) => row.id === "reward-9")).toMatchObject({ prompt: "Say hi", cooldownSec: 60 });
  });

  it("updates a prompt and a cooldown and leaves the other fields alone", async () => {
    const { engine, calls } = harness();
    await engine.refresh();
    const snap = await engine.updateTwitchReward("reward-1", { prompt: "New line", cooldownSec: 120 });
    expect(calls.update).toEqual([{ rewardId: "reward-1", patch: { prompt: "New line", cooldownSec: 120 } }]);
    expect(snap.rewards.find((row) => row.id === "reward-1")).toMatchObject({
      title: "Hydrate",
      cost: 50,
      enabledOnTwitch: true,
      prompt: "New line",
      cooldownSec: 120,
    });
  });

  it("turns a cooldown off with 0 and reports it", async () => {
    const { engine, calls } = harness([{ ...REWARD, cooldownSec: 300 }]);
    await engine.refresh();
    const snap = await engine.updateTwitchReward("reward-1", { cooldownSec: 0 });
    expect(calls.update).toEqual([{ rewardId: "reward-1", patch: { cooldownSec: 0 } }]);
    expect(snap.rewards.find((row) => row.id === "reward-1")?.cooldownSec).toBe(0);
  });

  it("refuses to clear a prompt on update instead of reporting a change Twitch did not make", async () => {
    const { engine, calls } = harness();
    await engine.refresh();
    await expect(engine.updateTwitchReward("reward-1", { prompt: "" })).rejects.toThrow(REDEEM_PROMPT_CLEAR_REFUSAL);
    await expect(engine.updateTwitchReward("reward-1", { prompt: "   " })).rejects.toThrow(REDEEM_PROMPT_CLEAR_REFUSAL);
    expect(calls.update).toEqual([]);
    expect(engine.snapshot().rewards.find((row) => row.id === "reward-1")?.prompt).toBe("Say the line");
  });

  it("refuses an unusable prompt or cooldown before it reaches Twitch", async () => {
    const { engine, calls } = harness();
    await engine.refresh();
    await expect(engine.updateTwitchReward("reward-1", { prompt: "see https://evil.example/a" })).rejects.toThrow(
      "A prompt cannot contain a web address or a file path.",
    );
    await expect(engine.updateTwitchReward("reward-1", { cooldownSec: -1 })).rejects.toThrow(/whole number of seconds/);
    await expect(engine.createReward("Horn", 500, { prompt: "a".repeat(201) })).rejects.toThrow(
      "Keep the prompt to 200 characters.",
    );
    expect(calls.update).toEqual([]);
    expect(calls.create).toEqual([]);
  });
});

describe("Redeems editor cooldown and prompt fields", () => {
  function row(over: Partial<RewardRow> = {}): RewardRow {
    return {
      id: "reward-1",
      title: "Hydrate",
      cost: 50,
      enabledOnTwitch: true,
      manageable: true,
      prompt: "Say the line",
      cooldownSec: 60,
      mapping: { rewardId: "reward-1", title: "Hydrate", action: "none", filePath: "", volume: 100, maxDurationMs: null, enabled: true },
      ...over,
    };
  }

  function render(reward: RewardRow, canManage = true): string {
    const state: RedeemSnapshot = {
      status: "Listening for redemptions",
      scopeMissing: false,
      canManage,
      overlayUrl: "http://127.0.0.1:4777/overlay/alerts",
      overlayCount: 1,
      overlayVersion: "0.39.0",
      overlayHash: "abc123",
      staleOverlay: false,
      soundFolder: "/sounds",
      rewards: [reward],
      hidden: [],
      queue: { current: null, pending: [] },
      alertVolume: 1,
    };
    return renderToStaticMarkup(createElement(RedeemsView, { state, onLogin: () => {} }));
  }

  it("shows the prompt, the cooldown, and the update-clear refusal on a manageable reward", () => {
    const markup = render(row());
    expect(markup).toContain("Prompt");
    expect(markup).toContain("Say the line");
    expect(markup).toContain("Cooldown seconds");
    expect(markup).toContain("60");
    expect(markup).toContain("Twitch keeps the current prompt when an edit leaves it empty.");
  });

  it("does not offer Twitch edits for a reward another app created", () => {
    const markup = render(row({ manageable: false }), false);
    expect(markup).not.toContain("Twitch keeps the current prompt when an edit leaves it empty.");
    expect(markup).not.toContain("Cooldown seconds");
  });

  it("offers prompt and cooldown on the create form when rewards can be managed", () => {
    const markup = render(row(), true);
    expect(markup).toContain("Create a channel point reward");
    expect(markup).toContain("Prompt");
    expect(markup).toContain("Cooldown seconds");
    expect(markup).toContain("A blank prompt is allowed on a new reward; an edit cannot clear one.");
  });

  it("hides the create form when rewards cannot be managed", () => {
    const markup = render(row(), false);
    expect(markup).not.toContain("Create a channel point reward");
  });
});
