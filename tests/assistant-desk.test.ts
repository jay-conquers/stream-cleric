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
import { SessionSignalsRecorder } from "../src/main/highlights/recorder";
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
    saveSoundTimer: async (input) => input,
    deleteSoundTimer: async () => undefined,
    eventAlerts: () => ({ alerts: [] }),
    saveEventAlerts: async (file) => file,
    testEventAlert: async () => undefined,
    alertVolume: () => 1,
    shoutoutVolume: () => 1,
    saveAlertVolume: async (volume) => ({ alertVolume: volume }),
    saveShoutoutVolume: async (volume) => volume,
    testShoutoutClip: (login) => ({ ok: true, message: `Queued a clip for ${login}.` }),
    ttsPanel: async () => ({ mode: "builtin", paused: true, queueLength: 2 }),
    saveTtsSettings: async (patch) => patch,
    saveSettings: async (patch) => patch,
    setUpdateAutoCheck: async (on) => ({ autoCheck: on }),
    connectionStatus: () => ({}),
    obsConnection: () => ({}),
    updateStatus: () => ({}),
    blockedWords: async () => ({ words: [], bot: false, speech: false, ask: false }),
    saveBlockedWords: async (input) => input,
    askScreen: () => ({ profiles: [] }),
    saveAskProfile: async (profile) => profile,
    deleteAskProfile: async (id) => id,
    clearAskMemory: async (id) => id,
    testAskText: async (_id, _question, _personaId) => "The dragon is east.",
    botState: async () => ({ connected: false }),
    botLink: () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    saveCommand: async (input) => input,
    saveTimer: async (input) => input,
    saveHook: async (input) => input,
    startEmbeddedBot: async () => undefined,
    stopEmbeddedBot: async () => undefined,
    deleteHook: async () => undefined,
    testHook: async () => ({ ok: true, status: 200, ms: 1, detail: "ok" }),
    invokeBotCommand: async () => null,
    polls: () => ({ announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] }),
    pollsStart: async (draft) => draft,
    pollsEnd: async () => ({ ok: true }),
    pollsCancel: async () => ({ ok: true }),
    pollsRerun: async (id) => id,
    pollsAnnounce: async (on) => on,
    pollsShowGraph: async (on) => on,
    pollsGraphStyle: async (style) => style,
    searchCategories: async () => [],
    streamTags: () => null,
    soundTimerTest: async () => undefined,
    ttsInject: async () => ({ error: "" }),
    ttsCommand: async () => undefined,
    alertSkip: () => "skipped",
    alertClear: () => "cleared",
    postBotChat: async (_text, platforms) => platforms,
    sendChatAsSelf: async (_text, platforms) => platforms,
    unbanRequests: () => [],
    resolveUnbanRequest: async () => undefined,
    pinTwitchMessage: async () => ({ pin: null, canRead: true, canManage: true, reconnect: "" }),
    unpinTwitchMessage: async () => ({ pin: null, canRead: true, canManage: true, reconnect: "" }),
    showOverlayLayout: async (layoutId) => layoutId,
    saveOverlayScenes: async (patch) => patch,
    duplicateOverlayLayout: async (layoutId) => layoutId,
    createOverlayLayout: async (sourceLayoutId, name) => ({ sourceLayoutId, name }),
    renameOverlayLayout: async (layoutId, name) => ({ layoutId, name }),
    deleteOverlayLayout: async (layoutId) => layoutId,
    resetOverlayGoal: async (widgetId) => widgetId,
    commandOverlayTimer: () => undefined,
    pressOverlayWidgetButton: () => undefined,
    widgetPackages: () => [],
    widgetRegistryUpdates: async () => [],
    obsScenes: () => [],
    testRedeem: async () => undefined,
    triggerAction: async (ruleId) => ruleId,
    moderate: async () => undefined,
    shieldMode: () => null,
    setShieldMode: async () => undefined,
    updateStreams: async () => ({ ok: true }),
    deleteReward: async () => undefined,
    createReward: async (title, cost) => ({ rewards: [{ id: "reward-new", title, cost }] }),
    updateReward: async (rewardId, patch) => ({ rewards: [{ id: rewardId, ...patch }] }),
    redeemCapability: () => ({ canManage: true, scopeMissing: false }),
    deleteCommand: async () => undefined,
    deleteTimer: async () => undefined,
    actionsSave: async (rules) => rules,
    actionsSetEnabled: async (enabled) => enabled,
    actionsPanic: async () => ({ enabled: false }),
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

/** A chat stage that is up, for the speech tests that only exercise the desk seam. */
function readyChat(): AssistantChat {
  return {
    liveValues: () => ({}),
    obsConnection: () => ({ connected: false }),
    command: async () => undefined,
    markHighlight: () => ({ recording: false, startedAt: null }),
  };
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

  it("reads the stream form from the live map plus tags, and searches categories through the same entry", async () => {
    const search = vi.fn(async (_query: string, _platform: "twitch" | "kick") => []);
    const live = { "twitch.title": "Cozy night", "twitch.game": "Art", "kick.title": "Cozy on Kick" };
    const chat: AssistantChat = {
      liveValues: () => live,
      obsConnection: () => ({ connected: false }),
      command: async () => undefined,
      markHighlight: () => ({ recording: false, startedAt: null }),
    };
    const desk = harness({
      chat: () => chat,
      streamTags: () => ["cozy", "art"],
      searchCategories: search,
    });
    expect(await desk.streamInfo!()).toEqual({ values: live, tags: ["cozy", "art"] });
    await desk.searchCategories!("Cozy", "kick");
    expect(search).toHaveBeenCalledWith("Cozy", "kick");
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
      markHighlight: () => ({ recording: false, startedAt: null }),
    };
    const ready = harness({ chat: () => chat });
    await expect(ready.tts()).resolves.toEqual({ mode: "builtin", paused: true, queueLength: 2 });
    await ready.ttsSkip!();
    expect(command).toHaveBeenCalledWith("skip");
    expect((ready.status() as McpStatus).obs).toEqual({ connected: true });
    expect(ready.liveValues()).toEqual({ title: "Live" });
  });

  it("speaks through the inject entry with the resolved saved voice and the exact line", async () => {
    const injected: unknown[] = [];
    const desk = harness({
      chat: () => readyChat(),
      ttsPanel: async () => ({
        characters: {
          voices: [
            { id: "aria", label: "Aria", status: "ready" },
            { id: "gone", label: "Gone", status: "missing" },
          ],
        },
      }),
      ttsInject: async (payload) => {
        injected.push(payload);
        return { error: "" };
      },
    });

    await desk.ttsSpeak!("Welcome back, everyone.", "ARIA");
    await desk.ttsSpeak!("No saved voice for this one.");
    expect(injected).toEqual([
      { platform: "twitch", user: "Aria", text: "Welcome back, everyone.", voice: "aria" },
      { platform: "twitch", user: "", text: "No saved voice for this one." },
    ]);
  });

  it("refuses an unknown saved voice before injecting anything, and names the valid names", async () => {
    const injected = vi.fn(async () => ({ error: "" }));
    const desk = harness({
      chat: () => readyChat(),
      ttsPanel: async () => ({ characters: { voices: [{ id: "aria", label: "Aria", status: "ready" }] } }),
      ttsInject: injected,
    });
    await expect(desk.ttsSpeak!("Hello.", "Nobody"))
      .rejects.toThrow("There is no saved voice named \"Nobody\". Saved voices: \"Aria\".");
    expect(injected).not.toHaveBeenCalled();

    const empty = harness({ chat: () => readyChat(), ttsPanel: async () => ({}), ttsInject: injected });
    await expect(empty.ttsSpeak!("Hello.", "Nobody"))
      .rejects.toThrow("There is no saved voice named \"Nobody\". No saved voices are set up yet.");
    expect(injected).not.toHaveBeenCalled();
  });

  it("surfaces the speech path's own refusal instead of reporting a line it did not speak", async () => {
    const desk = harness({ chat: () => readyChat(), ttsInject: async () => ({ error: "too long" }) });
    await expect(desk.ttsSpeak!("A line the queue refused.")).rejects.toThrow("too long");
  });

  it("pauses and resumes through the same queue command entry the UI uses", async () => {
    const ttsCommand = vi.fn(async () => undefined);
    const desk = harness({ chat: () => readyChat(), ttsCommand });
    await desk.ttsPause!();
    await desk.ttsResume!();
    expect(ttsCommand.mock.calls).toEqual([["pause"], ["resume"]]);

    const idle = harness();
    await expect(idle.ttsPause!()).rejects.toThrow("Speech is still starting.");
    await expect(idle.ttsResume!()).rejects.toThrow("Speech is still starting.");
    await expect(idle.ttsSpeak!("Hello.")).rejects.toThrow("Speech is still starting.");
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

  it("reads and writes Shield Mode through the runtime entry the app's own switch uses", async () => {
    const shield = { active: false, moderatorName: "", lastActivatedAt: null as number | null };
    const setShieldMode = vi.fn(async (active: boolean) => {
      shield.active = active;
      shield.moderatorName = active ? "Cool Mod" : shield.moderatorName;
      shield.lastActivatedAt = active ? 1_000 : shield.lastActivatedAt;
    });
    const desk = harness({ shieldMode: () => ({ ...shield }), setShieldMode });

    expect(desk.shieldMode!()).toEqual({ active: false, moderatorName: "", lastActivatedAt: null });
    await expect(desk.shieldSet!(true)).resolves.toEqual({ active: true, moderatorName: "Cool Mod", lastActivatedAt: 1_000 });
    expect(setShieldMode).toHaveBeenCalledWith(true);
    expect(desk.shieldMode!()).toEqual({ active: true, moderatorName: "Cool Mod", lastActivatedAt: 1_000 });
  });

  it("wires every poll tool to the same service entries the Polls page uses", async () => {
    const state = { announce: true, announceNote: "", showGraph: true, graphStyle: "horizontal", active: null, history: [] };
    const polls = vi.fn(() => state);
    const pollsStart = vi.fn(async (draft: unknown) => draft);
    const pollsEnd = vi.fn(async () => "ended");
    const pollsCancel = vi.fn(async () => "cancelled");
    const pollsRerun = vi.fn(async (id: string) => id);
    const pollsAnnounce = vi.fn(async (on: boolean) => on);
    const pollsShowGraph = vi.fn(async (on: boolean) => on);
    const pollsGraphStyle = vi.fn(async (style: string) => style);
    const desk = harness({ polls, pollsStart, pollsEnd, pollsCancel, pollsRerun, pollsAnnounce, pollsShowGraph, pollsGraphStyle });

    expect(desk.polls()).toBe(state);
    expect(polls).toHaveBeenCalledTimes(1);
    const draft = { question: "Best snack?", options: ["Pizza", "Tacos"], durationSec: 60 };
    await expect(desk.pollsStart!(draft)).resolves.toBe(draft);
    await expect(desk.pollsEnd!()).resolves.toBe("ended");
    await expect(desk.pollsCancel!()).resolves.toBe("cancelled");
    await expect(desk.pollsRerun!("poll-1")).resolves.toBe("poll-1");
    await expect(desk.pollsAnnounce!(false)).resolves.toBe(false);
    await expect(desk.pollsShowGraph!(false)).resolves.toBe(false);
    await expect(desk.pollsGraphStyle!("pie")).resolves.toBe("pie");
    expect(pollsStart).toHaveBeenCalledWith(draft);
    expect(pollsRerun).toHaveBeenCalledWith("poll-1");
    expect(pollsAnnounce).toHaveBeenCalledWith(false);
    expect(pollsShowGraph).toHaveBeenCalledWith(false);
    expect(pollsGraphStyle).toHaveBeenCalledWith("pie");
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

  it("creates a reward through the create entry and names the row the snapshot added", async () => {
    const createReward = vi.fn(async (title: string, cost: number) => ({
      rewards: [
        { id: "r1", title: "Cheer", cost: 10 },
        { id: "r9", title, cost },
      ],
    }));
    const desk = harness({
      rewards: () => [{ id: "r1", title: "Cheer" } as RewardRow],
      createReward,
      redeemCapability: () => ({ canManage: true, scopeMissing: false }),
    });
    // The Redeems page's own flags, and nothing else from its snapshot.
    expect(desk.redeemCapability!()).toEqual({ canManage: true, scopeMissing: false });
    await expect(desk.redeemCreate!("Horn blast", 500, {})).resolves.toEqual({ id: "r9", title: "Horn blast", cost: 500 });
    expect(createReward).toHaveBeenCalledWith("Horn blast", 500, {});

    // A snapshot that adds no row leaves nothing to name, instead of reusing an old one.
    const unchanged = harness({
      rewards: () => [{ id: "r1", title: "Cheer" } as RewardRow],
      createReward: async () => ({ rewards: [{ id: "r1", title: "Cheer" }] }),
    });
    await expect(unchanged.redeemCreate!("Horn blast", 500, {})).resolves.toBeNull();
  });

  it("updates a reward through the update entry with only the patch it was given", async () => {
    const updateReward = vi.fn(async (rewardId: string, patch: unknown) => ({ rewardId, patch }));
    const desk = harness({ updateReward });
    await desk.redeemUpdate!("r1", { cost: 500 });
    await desk.redeemUpdate!("r1", { enabled: false });
    expect(updateReward.mock.calls).toEqual([["r1", { cost: 500 }], ["r1", { enabled: false }]]);
  });

  it("forwards the redeem queue skip through the same seam alert_skip dispatches to", async () => {
    const alertSkip = vi.fn(() => ({ queue: [] }));
    const desk = harness({ alertSkip });
    await expect(desk.alertSkip!()).resolves.toEqual({ queue: [] });
    expect(alertSkip).toHaveBeenCalledTimes(1);
  });

  it("turns a sync alert skip into a rejected call", async () => {    const desk = harness({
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

  it("marks the open recording session at the recorder's clock and names its start", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-assistant-marker-"));
    let now = 1_000;
    const recorder = new SessionSignalsRecorder({ configDir: dir, now: () => now, schedule: () => () => undefined });
    recorder.startSession(now);
    const chat: AssistantChat = {
      liveValues: () => ({}),
      obsConnection: () => ({ connected: false }),
      command: async () => undefined,
      markHighlight: () => {
        if (!recorder.isRecording()) return { recording: false, startedAt: null };
        recorder.noteEvent(recorder.now(), "marker");
        return { recording: true, startedAt: recorder.startedAt() };
      },
    };
    const desk = harness({ chat: () => chat });
    now = 7_500;

    await expect(desk.highlightsMarker!()).resolves.toEqual({ recording: true, startedAt: 1_000 });
    await recorder.stopSession(null);
    const live = JSON.parse(fs.readFileSync(path.join(dir, "highlights", "live-signals.json"), "utf8")) as {
      startedAtMs: number;
      events: { atMs: number; kind: string }[];
    };
    expect(live.startedAtMs).toBe(1_000);
    expect(live.events).toEqual([{ atMs: 7_500, kind: "marker" }]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reports no recording session instead of writing a dropped marker", async () => {
    const recorder = new SessionSignalsRecorder({
      configDir: fs.mkdtempSync(path.join(os.tmpdir(), "cleric-assistant-marker-")),
      now: () => 9_000,
      schedule: () => () => undefined,
    });
    const chat: AssistantChat = {
      liveValues: () => ({}),
      obsConnection: () => ({ connected: false }),
      command: async () => undefined,
      markHighlight: () => {
        if (!recorder.isRecording()) return { recording: false, startedAt: null };
        recorder.noteEvent(recorder.now(), "marker");
        return { recording: true, startedAt: recorder.startedAt() };
      },
    };
    const desk = harness({ chat: () => chat });
    await expect(desk.highlightsMarker!()).resolves.toEqual({ recording: false, startedAt: null });
    expect(recorder.isRecording()).toBe(false);
  });

  it("forwards the bot config writes and the bot link read through the desk", async () => {
    const saveCommand = vi.fn(async (input: unknown) => input);
    const saveTimer = vi.fn(async (input: unknown) => input);
    const saveHook = vi.fn(async (input: unknown) => input);
    const deleteHook = vi.fn(async (id: string) => id);
    const testHook = vi.fn(async (id: string) => ({ ok: true, status: 200, ms: 3, detail: id }));
    const desk = harness({
      botLink: () => ({ mode: "server", serverUrl: "https://bots.example", tokenSet: true }),
      saveCommand,
      saveTimer,
      saveHook,
      deleteHook,
      testHook,
    });
    expect(desk.botLink!()).toEqual({ mode: "server", serverUrl: "https://bots.example", tokenSet: true });
    await desk.saveCommand!({ name: "hi" });
    await desk.saveTimer!({ name: "Soon" });
    await desk.saveHook!({ name: "reader" });
    await desk.deleteHook!("hook-1");
    await desk.testHook!("hook-1");
    expect(saveCommand).toHaveBeenCalledWith({ name: "hi" });
    expect(saveTimer).toHaveBeenCalledWith({ name: "Soon" });
    expect(saveHook).toHaveBeenCalledWith({ name: "reader" });
    expect(deleteHook).toHaveBeenCalledWith("hook-1");
    expect(testHook).toHaveBeenCalledWith("hook-1");
  });

  it("starts and stops the embedded bot through the same runtime entries and reports the state after", async () => {
    const order: string[] = [];
    const startEmbeddedBot = vi.fn(async () => {
      order.push("start");
    });
    const stopEmbeddedBot = vi.fn(async () => {
      order.push("stop");
    });
    const botState = vi.fn(async () => ({ commands: [{ name: "hi", enabled: true }], timers: [] }));
    const desk = harness({ startEmbeddedBot, stopEmbeddedBot, botState });

    await expect(desk.startEmbeddedBot!()).resolves.toEqual({ commands: [{ name: "hi", enabled: true }], timers: [] });
    await expect(desk.stopEmbeddedBot!()).resolves.toEqual({ commands: [{ name: "hi", enabled: true }], timers: [] });
    expect(order).toEqual(["start", "stop"]);
    expect(botState).toHaveBeenCalledTimes(2);
  });

  it("forwards a bot command invocation through the desk with the label the server signed it with", async () => {
    const invokeBotCommand = vi.fn(async (input: { platform: string; command: string; args: string; by: string }) => ({ ok: true, outcome: { outcome: "fired", platform: input.platform, command: input.command } }));
    const desk = harness({ invokeBotCommand });
    const input = { platform: "twitch", command: "hello", args: "there", by: "Cursor" };
    expect(await desk.invokeBotCommand!(input)).toMatchObject({ ok: true, outcome: { outcome: "fired" } });
    expect(invokeBotCommand).toHaveBeenCalledWith(input);
    expect(invokeBotCommand).toHaveBeenCalledTimes(1);
  });

  it("forwards the overlay layout, scene, and widget entries through the desk, and answers a failed registry check with no updates", async () => {
    const saveOverlayScenes = vi.fn(async (patch: unknown) => patch);
    const duplicateOverlayLayout = vi.fn(async (layoutId: string) => layoutId);
    const renameOverlayLayout = vi.fn(async (layoutId: string, name: string) => ({ layoutId, name }));
    const deleteOverlayLayout = vi.fn(async (layoutId: string) => layoutId);
    const resetOverlayGoal = vi.fn(async (widgetId: string) => widgetId);
    const commandOverlayTimer = vi.fn((_widgetId: string, _command: string) => undefined);
    const pressOverlayWidgetButton = vi.fn((_widgetId: string, _fieldId: string) => undefined);
    const widgetPackages = vi.fn(() => [{ id: "com.example.horn" }]);
    const desk = harness({
      saveOverlayScenes,
      duplicateOverlayLayout,
      renameOverlayLayout,
      deleteOverlayLayout,
      resetOverlayGoal,
      commandOverlayTimer,
      pressOverlayWidgetButton,
      widgetPackages,
      widgetRegistryUpdates: async () => {
        throw new Error("No registries are configured.");
      },
      obsScenes: () => [{ sceneUuid: "b6c1e2a0-0000-4000-8000-000000000001", sceneName: "Live" }],
    });
    const map = [{ sceneUuid: "b6c1e2a0-0000-4000-8000-000000000001", sceneName: "Live", layoutId: "main" }];
    await desk.saveOverlayScenes!({ map });
    await desk.duplicateOverlayLayout!("main");
    await desk.renameOverlayLayout!("main", "Main camera");
    await desk.deleteOverlayLayout!("brb");
    await desk.resetOverlayGoal!("goal-1");
    await desk.commandOverlayTimer!("timer-1", "pause");
    await desk.pressOverlayWidgetButton!("widget-1", "honk");
    expect(saveOverlayScenes).toHaveBeenCalledWith({ map });
    expect(duplicateOverlayLayout).toHaveBeenCalledWith("main");
    expect(renameOverlayLayout).toHaveBeenCalledWith("main", "Main camera");
    expect(deleteOverlayLayout).toHaveBeenCalledWith("brb");
    expect(resetOverlayGoal).toHaveBeenCalledWith("goal-1");
    expect(commandOverlayTimer).toHaveBeenCalledWith("timer-1", "pause");
    expect(pressOverlayWidgetButton).toHaveBeenCalledWith("widget-1", "honk");
    expect(desk.widgetPackages!()).toEqual([{ id: "com.example.horn" }]);
    // A registry check that cannot run leaves the update state unknown, not the read failed.
    await expect(desk.widgetRegistryUpdates!()).resolves.toEqual([]);
    expect(desk.obsScenes!()).toEqual([{ sceneUuid: "b6c1e2a0-0000-4000-8000-000000000001", sceneName: "Live" }]);
  });
});
