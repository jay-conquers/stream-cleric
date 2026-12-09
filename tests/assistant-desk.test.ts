import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { McpStatus } from "../src/shared/mcp";
import type { AuthState, Settings } from "../src/shared/types";
import type { KickDeskState } from "../src/shared/kick/desk-state";
import type { RewardRow } from "../src/shared/redeems";
import type { YoutubeDeskState } from "../src/shared/youtube/desk-state";
import { AssistantDesk, type AssistantChat, type AssistantDeskDeps } from "../src/main/assistant-desk";
import { ConfigGuard } from "../src/shared/config-guard";

const AUTH: AuthState = { loggedIn: true, login: "caster", userId: "42", scopes: [], missingScopes: [], clientIdSet: true };

function harness(patch: Partial<AssistantDeskDeps> = {}) {
  const deps: AssistantDeskDeps = {
    configDir: () => fs.mkdtempSync(path.join(os.tmpdir(), "cleric-assistant-")),
    files: () => new ConfigGuard(),
    chat: () => null,
    events: () => [],
    messages: () => [],
    actions: () => ({ rules: [] }),
    rewards: () => [],
    soundTimers: () => [],
    ttsPanel: async () => ({ mode: "builtin", paused: true, queueLength: 2 }),
    botState: async () => ({ connected: false }),
    soundTimerTest: async () => undefined,
    alertSkip: () => "skipped",
    alertClear: () => "cleared",
    postBotChat: async (_text, platforms) => platforms,
    showOverlayLayout: async (layoutId) => layoutId,
    testRedeem: async () => undefined,
    triggerAction: async (ruleId) => ruleId,
    moderate: async () => undefined,
    updateStreams: async () => ({ ok: true }),
    deleteReward: async () => undefined,
    deleteCommand: async () => undefined,
    deleteTimer: async () => undefined,
    messageTarget: () => "@ace",
    settings: () => ({ platforms: { confirmed: true, enabled: ["twitch", "kick"], kickAcknowledged: true } } as Settings),
    auth: () => AUTH,
    youtubeDesk: () => ({ connected: false, account: null } as YoutubeDeskState),
    kickDesk: () => ({ loggedIn: true, account: "kicker" } as KickDeskState),
    kickLive: () => false,
    streamLive: () => true,
    youtubeState: () => "offline",
    botRemote: () => false,
    ...patch,
  };
  return new AssistantDesk(deps).desk();
}

describe("assistant desk", () => {
  it("reports who is signed in, who is live, and where the bot runs", () => {
    const desk = harness({ botRemote: () => true });
    expect(desk.status()).toEqual({
      platforms: {
        twitch: { enabled: true, loggedIn: true, login: "caster", live: true },
        youtube: { enabled: false, loggedIn: false, login: null, live: false },
        kick: { enabled: true, loggedIn: true, login: "kicker", live: false },
      },
      obs: { connected: false },
      bot: { placement: "remote" },
    });
  });

  it("keeps an idle speech card until the overlay exists, then skips through that overlay", async () => {
    const idle = harness();
    expect(idle.tts()).toEqual({ mode: "builtin", paused: false, queueLength: 0 });
    await expect(idle.ttsSkip!()).rejects.toThrow("Speech is still starting.");
    expect(idle.liveValues()).toEqual({});

    const command = vi.fn(async () => undefined);
    const chat: AssistantChat = {
      liveValues: () => ({ title: "Live" }),
      obsConnection: () => ({ connected: true }),
      command,
    };
    const ready = harness({ chat: () => chat });
    await expect(ready.tts()).resolves.toEqual({ mode: "builtin", paused: true, queueLength: 2 });
    await ready.ttsSkip!();
    expect(command).toHaveBeenCalledWith("skip");
    expect((ready.status() as McpStatus).obs).toEqual({ connected: true });
    expect(ready.liveValues()).toEqual({ title: "Live" });
  });

  it("sends chat only to Twitch, YouTube, and Kick", async () => {
    const sent: unknown[] = [];
    const desk = harness({
      postBotChat: async (text, platforms) => {
        sent.push({ text, platforms });
      },
    });
    await desk.chatSend!("hello", ["twitch", "rumble", "kick"]);
    expect(sent).toEqual([{ text: "hello", platforms: ["twitch", "kick"] }]);
  });

  it("deletes a reward by its saved title and leaves a blank title when the row is gone", async () => {
    const deleted: string[] = [];
    const desk = harness({
      rewards: () => [{ id: "r1", title: "Cheer" } as RewardRow],
      deleteReward: async (id, title) => {
        deleted.push(`${id}:${title}`);
      },
    });
    await desk.redeemDelete!("r1");
    await desk.redeemDelete!("missing");
    expect(deleted).toEqual(["r1:Cheer", "missing:"]);
    expect(desk.audit()).toEqual([]);
  });

  it("turns a sync alert skip into a rejected call", async () => {
    const desk = harness({
      alertSkip: () => {
        throw new Error("Channel points are still starting.");
      },
    });
    await expect(desk.alertSkip!()).rejects.toThrow("Channel points are still starting.");
  });

  it("reads the overlay layout from the config directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-assistant-"));
    const desk = harness({ configDir: () => dir });
    expect(desk.layouts()).toEqual({ status: "missing" });
  });
});
