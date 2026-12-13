// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const happy = (globalThis as { happyDOM?: { settings: { disableIframePageLoading: boolean } } }).happyDOM;
if (happy) happy.settings.disableIframePageLoading = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionsView } from "../src/renderer/components/ActionsView";
import { BotView } from "../src/renderer/components/BotView";
import { ChatOverlayView } from "../src/renderer/components/ChatOverlayView";
import type { ActionsScreen, BotSnapshot, StreamClericApi } from "../src/shared/api";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import type { ObsConnectionPublic } from "../src/shared/obs-connection";
import type { OverlayLayoutScreen, ResolvedLayout } from "../src/shared/overlay-layout";
import type { AppEvent, WithoutSeq } from "../src/shared/types";
import type { YoutubeDeskState } from "../src/shared/youtube/desk-state";
import { defaultBotFile, defaultShoutout } from "../packages/bot/src/model";
import { defaultThanks } from "../packages/bot/src/thanks";

const FONTS: { id: string; family: string }[] = [];

describe("renderer screens follow pushed updates", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    listeners.clear();
    delete window.streamCleric;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    vi.useRealTimers();
  });

  it("updates the actions log from an event and does not poll", async () => {
    const intervals = vi.spyOn(window, "setInterval");
    let pulls = 0;
    const seen: ActionsScreen[] = [];
    const bridge = fakeApi({
      actionsState: async () => {
        pulls += 1;
        return actions();
      },
      botState: async () => botSnapshot(),
    });
    window.streamCleric = bridge;
    const page = await render(createElement(ActionsView, {
      state: actions(),
      overlayCount: 0,
      overlayUrl: "http://127.0.0.1:4777/overlay/alerts",
      onChange: (next) => seen.push(next),
    }));
    expect(page.textContent).toContain("Actions are on.");
    expect(page.textContent).not.toContain("follow · say · posted");
    act(() => {
      emit({ type: "actions", screen: actions({ log: [{ at: 1, ruleId: "thanks", kind: "follow", step: "say", result: "posted" }] }) });
    });
    expect(page.textContent).toContain("follow · say · posted");
    expect(seen).toEqual([]);
    act(() => {
      emit({ type: "actions", screen: actions({ enabled: false, paused: true, log: [{ at: 2, ruleId: "", kind: "follow", step: "", result: "paused" }] }) });
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.enabled).toBe(false);
    expect(seen[0]?.paused).toBe(true);
    expect(pulls).toBe(0);
    expect(intervals).not.toHaveBeenCalled();
    intervals.mockRestore();
  });

  it("updates bot connection, command counts, and the YouTube login from events", async () => {
    let releaseState: (snapshot: BotSnapshot) => void = () => undefined;
    let stateCalls = 0;
    const bridge = fakeApi({
      botState: () => {
        stateCalls += 1;
        return new Promise((resolve) => {
          releaseState = resolve;
        });
      },
      youtubeDeskState: async () => desk(),
      botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    });
    window.streamCleric = bridge;
    const page = await render(createElement(BotView));
    expect(stateCalls).toBe(1);
    const live = botSnapshot({
      connected: true,
      status: "Listening as modbot.",
      botLogin: "modbot",
      commands: [{
        id: "hi",
        name: "hi",
        response: "hello",
        enabled: true,
        cooldownSec: 5,
        userCooldownSec: 15,
        level: "everyone",
        aliases: [],
        count: 4,
        platforms: "twitch",
      }],
    });
    act(() => {
      emit({ type: "bot", snapshot: live });
      emit({
        type: "youtube-desk",
        desk: desk({
          login: { verificationUri: "https://example.com/device", expiresAt: 1 },
          purpose: "desk",
          status: "Waiting for Google to approve YouTube.",
        }),
      });
    });
    expect(page.textContent).toContain("Connected as modbot");
    expect(page.textContent).toContain("4 uses");
    expect(page.textContent).toContain("Listening as modbot.");
    expect(page.textContent).not.toContain("Waiting for Google to approve YouTube.");
    expect(page.textContent).not.toContain("Connect channel account");
    expect(page.textContent).not.toContain("Open Accounts & connections");
    await act(async () => {
      releaseState(botSnapshot({ status: "stale", botLogin: null, connected: false }));
    });
    expect(page.textContent).toContain("Connected as modbot");
    expect(page.textContent).not.toContain("stale");
    expect(stateCalls).toBe(1);
  });

  it("keeps asking a server bot while the page is visible", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let stateCalls = 0;
    const bridge = fakeApi({
      botState: async () => {
        stateCalls += 1;
        return botSnapshot({ status: `read ${stateCalls}` });
      },
      youtubeDeskState: async () => desk(),
      botLink: async () => ({ mode: "server", serverUrl: "https://bot.example.com", tokenSet: true }),
    });
    window.streamCleric = bridge;
    const page = await render(createElement(BotView));
    expect(page.textContent).toContain("The bot is on your server.");
    expect(stateCalls).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(stateCalls).toBe(2);
    expect(page.textContent).toContain("read 2");
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(stateCalls).toBe(2);
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  });

  it("updates the overlay editor from layout, live, OBS, and log events", async () => {
    const intervals = vi.spyOn(window, "setInterval");
    let screenCalls = 0;
    let obsCalls = 0;
    let logCalls = 0;
    const bridge = fakeApi({
      overlayLayoutState: async () => ({ active: true }),
      overlayLayoutScreen: async () => {
        screenCalls += 1;
        return screen({ liveValues: { "twitch.viewers": "1" } });
      },
      obsConnection: async () => {
        obsCalls += 1;
        return obs({ connected: false, notice: "" });
      },
      overlayWidgetLogs: async () => {
        logCalls += 1;
        return [];
      },
      listFonts: async () => [],
      ttsState: async () => ({ builtin: { volume: 100 } }) as Awaited<ReturnType<StreamClericApi["ttsState"]>>,
      soundTimersState: async () => ({ volume: 1 }) as Awaited<ReturnType<StreamClericApi["soundTimersState"]>>,
    });
    window.streamCleric = bridge;
    const page = await render(createElement(ChatOverlayView, {
      file: defaultChatOverlayFile(),
      messages: [],
      overlayUrl: "http://127.0.0.1:4777/overlay/chat",
      onFile: () => undefined,
      fonts: FONTS,
    }));
    expect(page.textContent).toContain("OBS is not connected");
    expect(screenCalls).toBe(1);
    expect(obsCalls).toBe(1);
    expect(logCalls).toBe(1);
    act(() => {
      page.querySelectorAll("button").forEach((button) => {
        if (button.textContent === "Label") button.click();
      });
    });
    expect(page.textContent).toContain("Preview: 1");
    act(() => {
      emit({ type: "overlay-live", liveValues: { "twitch.viewers": "9" } });
      emit({ type: "obs-connection", obs: obs({ connected: true, notice: "Studio is ready." }) });
      emit({ type: "widget-logs", logs: [{ id: "pack-1", level: "info", message: "widget woke" }] });
      emit({
        type: "overlay-screen",
        screen: screen({
          layout: layout("After the scene"),
          liveValues: { "twitch.viewers": "9" },
        }),
      });
    });
    expect(page.textContent).toContain("Connected to OBS.");
    expect(page.textContent).toContain("Studio is ready.");
    expect(page.textContent).toContain("After the scene");
    expect(page.textContent).toContain("Preview: 9");
    act(() => {
      page.querySelectorAll("button").forEach((button) => {
        if (button.textContent === "Pack") button.click();
      });
    });
    expect(page.textContent).toContain("info: widget woke");
    expect(screenCalls).toBe(1);
    expect(obsCalls).toBe(1);
    expect(logCalls).toBe(1);
    expect(intervals).not.toHaveBeenCalled();
    intervals.mockRestore();
  });

  function emit(event: WithoutSeq<AppEvent>): void {
    const payload = { ...event, seq: 1 } as AppEvent;
    for (const listener of listeners) listener(payload);
  }

  async function render(node: ReturnType<typeof createElement>): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(node);
    });
    return host;
  }
});

const listeners = new Set<(event: AppEvent) => void>();

function fakeApi(partial: Partial<StreamClericApi>): StreamClericApi {
  return {
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ...partial,
  } as StreamClericApi;
}

function actions(patch: Partial<ActionsScreen> = {}): ActionsScreen {
  return { enabled: true, refused: false, message: "", paused: false, rules: [], log: [], ...patch };
}

function botSnapshot(patch: Partial<BotSnapshot> = {}): BotSnapshot {
  const file = defaultBotFile();
  return {
    connected: false,
    status: "Bot is idle.",
    botLogin: null,
    channelLogin: "",
    broadcasterId: "",
    portalUrl: "",
    redirectUri: "",
    login: null,
    commands: [],
    timers: [],
    filters: file.filters,
    log: [],
    seJwtSet: false,
    platforms: [],
    youtubeLogin: null,
    youtubeRedirectUri: "http://127.0.0.1:4799/youtube/callback",
    googleClientId: "",
    googleClientSecretSet: false,
    googleClientFromEnv: false,
    youtubeApiPoll: false,
    portalModeratorWrites: false,
    quotes: [],
    hooks: [],
    thanks: defaultThanks(),
    shoutout: defaultShoutout(),
    ...patch,
  };
}

function desk(patch: Partial<YoutubeDeskState> = {}): YoutubeDeskState {
  return {
    connected: false,
    account: null,
    channelId: null,
    scopes: [],
    status: "",
    login: null,
    purpose: null,
    reconnect: null,
    ...patch,
  };
}

function obs(patch: Partial<ObsConnectionPublic>): ObsConnectionPublic {
  return {
    host: "127.0.0.1",
    port: 4455,
    connect: true,
    allowRemote: false,
    hasPassword: false,
    connected: false,
    studioMode: false,
    scenes: [],
    notice: "",
    ...patch,
  };
}

function layout(name: string): ResolvedLayout {
  return {
    id: "layout-1",
    name,
    width: 1920,
    height: 1080,
    grid: 8,
    snap: true,
    guides: true,
    primaryPlatform: "twitch",
    widgets: [
      {
        id: "label-1",
        type: "builtin.label",
        name: "Label",
        z: 2,
        locked: false,
        hidden: false,
        opacity: 1,
        transform: { x: 10, y: 20, width: 400, height: 80, rotation: 0 },
        settings: { text: "{twitch.viewers}" },
        packageId: null,
        placeholder: false,
        shared: false,
      },
      {
        id: "pack-1",
        type: "package",
        name: "Pack",
        z: 1,
        locked: false,
        hidden: false,
        opacity: 1,
        transform: { x: 10, y: 120, width: 200, height: 80, rotation: 0 },
        settings: { packageVersion: "1.0.0" },
        packageId: "pack.example",
        placeholder: false,
        shared: false,
      },
    ],
  };
}

function screen(patch: Partial<OverlayLayoutScreen> = {}): OverlayLayoutScreen {
  const shown = patch.layout ?? layout("Main");
  return {
    active: true,
    scenes: { defaultLayoutId: "layout-1", transition: "cut", fadeMs: 0, map: [] },
    packages: [{
      id: "pack.example",
      version: "1.0.0",
      name: "Pack",
      license: "MIT",
      author: "Test",
      attribution: "",
      homepage: "",
      permissions: [],
      fields: [],
    }],
    liveValues: {},
    ...patch,
    layout: shown,
    layouts: [{ id: shown.id, name: shown.name }],
  };
}
