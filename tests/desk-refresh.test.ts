// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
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
import type { YoutubeBotTokens } from "../packages/bot/src/store";
import { defaultThanks } from "../packages/bot/src/thanks";
import { youtubeDesk, YOUTUBE_SAME_CHANNEL_WARNING } from "../src/main/youtube/desk";
import { YOUTUBE_AUTH_IDENTITY, YOUTUBE_OAUTH_SCOPE } from "../src/shared/platform/youtube-oauth";
import { sharedQuotaMeter } from "../src/shared/platform/youtube-quota";
import { tempDir, writeJson } from "./helpers/tmp";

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

const DESK_CHANNEL = "UCdeskchannel00000000001";
const BOT_CHANNEL = "UCbotchannel000000000001";

describe("youtube desk token refresh", () => {
  it("shares one refresh between overlapping calls and never writes the bot token file", async () => {
    const dir = tempDir("cleric-yt-refresh-race-");
    writeJson(dir, "google-client.json", { clientId: "client.apps.googleusercontent.com", clientSecret: "secret" });
    writeJson(dir, "youtube-tokens.json", tokens({ channelId: DESK_CHANNEL, accessToken: "ya29.DESK-OLD", expiresAt: 1 }));
    writeJson(dir, "bot-youtube-tokens.json", tokens({ channelId: BOT_CHANNEL, accessToken: "ya29.BOT", refreshToken: "refresh-bot", expiresAt: Date.now() + 3_600_000 }));
    const botFile = path.join(dir, "bot-youtube-tokens.json");
    let tokenCalls = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) {
        tokenCalls += 1;
        return json({ access_token: "ya29.DESK-NEW", expires_in: 3600, scope: YOUTUBE_OAUTH_SCOPE });
      }
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer ya29.DESK-NEW");
      if (url.includes("/videos")) return json({ items: [{ liveStreamingDetails: { concurrentViewers: "9" } }] });
      if (url.includes("/channels")) return json({ items: [{ statistics: { subscriberCount: "40" } }] });
      return json({});
    };
    resetQuota();
    const desk = youtubeDesk(dir, { fetchImpl });
    const botBefore = fs.readFileSync(botFile, "utf8");
    await Promise.all([desk.concurrentViewers("livevideoli"), desk.channelSubscribers()]);
    expect(tokenCalls).toBe(1);
    expect(fs.readFileSync(botFile, "utf8")).toBe(botBefore);
    const deskFile = path.join(dir, "youtube-tokens.json");
    await expect.poll(() => (JSON.parse(fs.readFileSync(deskFile, "utf8")) as { accessToken: string }).accessToken).toBe("ya29.DESK-NEW");
    const saved = JSON.parse(fs.readFileSync(deskFile, "utf8")) as { accessToken: string; channelId: string };
    expect(saved).toMatchObject({ accessToken: "ya29.DESK-NEW", channelId: DESK_CHANNEL });
    expect(desk.current()).toMatchObject({ accessToken: "ya29.DESK-NEW", channelId: DESK_CHANNEL });
    expect(desk.state().reconnect).toBeNull();
  });

  it("refreshes the bot fallback in the bot token file without changing its identity", async () => {
    const dir = tempDir("cleric-yt-refresh-fallback-");
    writeJson(dir, "google-client.json", { clientId: "client.apps.googleusercontent.com", clientSecret: "secret" });
    writeJson(dir, "bot-youtube-tokens.json", tokens({ channelId: BOT_CHANNEL, title: "Bot", accessToken: "ya29.BOT-OLD", refreshToken: "refresh-bot", expiresAt: 1 }));
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) return json({ access_token: "ya29.BOT-NEW", expires_in: 3600, scope: YOUTUBE_OAUTH_SCOPE });
      if (url.includes("/channels")) return json({ items: [{ statistics: { subscriberCount: "40" } }] });
      return json({});
    };
    resetQuota();
    const desk = youtubeDesk(dir, { fetchImpl });
    await expect(desk.channelSubscribers()).resolves.toEqual({ status: "ok", count: 40 });
    const botFile = path.join(dir, "bot-youtube-tokens.json");
    await expect.poll(() => (JSON.parse(fs.readFileSync(botFile, "utf8")) as { accessToken: string }).accessToken).toBe("ya29.BOT-NEW");
    expect(JSON.parse(fs.readFileSync(botFile, "utf8"))).toMatchObject({
      accessToken: "ya29.BOT-NEW",
      channelId: BOT_CHANNEL,
      title: "Bot",
    });
    expect(fs.existsSync(path.join(dir, "youtube-tokens.json"))).toBe(false);
    expect(desk.state().reconnect).toBeNull();
  });

  it("refuses a refresh save when the bot file was rebound while Google answered", async () => {
    const dir = tempDir("cleric-yt-refresh-rebind-");
    writeJson(dir, "google-client.json", { clientId: "client.apps.googleusercontent.com", clientSecret: "secret" });
    writeJson(dir, "bot-youtube-tokens.json", tokens({ channelId: BOT_CHANNEL, accessToken: "ya29.BOT-OLD", refreshToken: "refresh-bot", expiresAt: 1 }));
    const botFile = path.join(dir, "bot-youtube-tokens.json");
    const rebound = tokens({ channelId: "UCotherchannel0000000001", accessToken: "ya29.REBOUND", refreshToken: "refresh-rebound", expiresAt: Date.now() + 3_600_000 });
    const reboundBytes = `${JSON.stringify(rebound, null, 2)}\n`;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (!url.includes("oauth2.googleapis.com/token")) return json({});
      // A bot login on another channel lands while this refresh is in flight.
      fs.writeFileSync(botFile, reboundBytes);
      return json({ access_token: "ya29.RACE", expires_in: 3600, scope: YOUTUBE_OAUTH_SCOPE });
    };
    resetQuota();
    const desk = youtubeDesk(dir, { fetchImpl });
    await expect(desk.channelSubscribers()).resolves.toBeNull();
    expect(fs.readFileSync(botFile, "utf8")).toBe(reboundBytes);
    expect(desk.state().channelId).toBe("UCotherchannel0000000001");
    expect(desk.state().reconnect?.message).toBe(YOUTUBE_AUTH_IDENTITY);
  });

  it("refuses a refresh save when the desk slot was rebound while Google answered", async () => {
    const dir = tempDir("cleric-yt-refresh-desk-rebind-");
    writeJson(dir, "google-client.json", { clientId: "client.apps.googleusercontent.com", clientSecret: "secret" });
    writeJson(dir, "youtube-tokens.json", tokens({ channelId: DESK_CHANNEL, accessToken: "ya29.DESK-OLD", expiresAt: 1 }));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchImpl: typeof fetch = async (input) => {
      if (!String(input).includes("oauth2.googleapis.com/token")) return json({});
      await gate;
      return json({ access_token: "ya29.RACE", expires_in: 3600, scope: YOUTUBE_OAUTH_SCOPE });
    };
    resetQuota();
    const desk = youtubeDesk(dir, { fetchImpl });
    const call = desk.concurrentViewers("livevideoli");
    desk.replace(tokens({ channelId: "UCotherchannel0000000001", accessToken: "ya29.REBOUND", refreshToken: "refresh-rebound" }));
    release();
    await expect(call).resolves.toBeNull();
    expect(desk.current()).toMatchObject({ channelId: "UCotherchannel0000000001", accessToken: "ya29.REBOUND" });
    expect(desk.state().reconnect?.message).toBe(YOUTUBE_AUTH_IDENTITY);
  });

  it("warns when the channel account and the bot account are the same YouTube channel", () => {
    const dir = tempDir("cleric-yt-same-channel-");
    writeJson(dir, "youtube-tokens.json", tokens({ channelId: DESK_CHANNEL }));
    writeJson(dir, "bot-youtube-tokens.json", tokens({ channelId: DESK_CHANNEL, accessToken: "ya29.BOT" }));
    const desk = youtubeDesk(dir);
    expect(desk.state().status).toBe(YOUTUBE_SAME_CHANNEL_WARNING);
  });
});

function tokens(patch: Partial<YoutubeBotTokens> = {}): YoutubeBotTokens {
  return {
    clientId: "client.apps.googleusercontent.com",
    accessToken: "ya29.DESK",
    refreshToken: "refresh-desk",
    expiresAt: Date.now() + 3_600_000,
    scopes: [YOUTUBE_OAUTH_SCOPE],
    channelId: DESK_CHANNEL,
    title: "Example",
    ...patch,
  };
}

function resetQuota(): void {
  const meter = sharedQuotaMeter();
  meter.usedUnits = 0;
  meter.consecutiveErrors = 0;
  meter.quotaExceeded = false;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}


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
    changes: [],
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
    regulars: [],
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
