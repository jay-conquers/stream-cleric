import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TwitchChatPlatform } from "../packages/bot/src/platform/twitch-adapter";
import { YoutubeChatPlatform } from "../packages/bot/src/platform/youtube-adapter";
import type { BotTokens } from "../packages/bot/src/store";
import { FakeSocket, notificationFrame, welcomeFrame } from "./helpers/fake-socket";

const tokens: BotTokens = {
  clientId: "client",
  accessToken: "access",
  refreshToken: "refresh",
  expiresAt: Date.now() + 3_600_000,
  scopes: [],
  userId: "7",
  login: "clericbot",
};

describe("chat platform adapters", () => {
  it("lets Twitch timers run only when a posting account exists", () => {
    let session: BotTokens | null = null;
    const platform = new TwitchChatPlatform({
      helix: {} as never,
      clientId: () => "",
      accessToken: async () => "",
      broadcasterId: () => "42",
      botUserId: () => session?.userId ?? "",
      botLogin: () => session?.login ?? "",
      fetchImpl: fetch,
      log: () => undefined,
      onBroadcasterId: () => undefined,
      session: () => session,
      channelLogin: () => "examplechannel",
      accountMode: () => "bot",
    });
    expect(platform.acceptsTimers()).toBe(false);
    expect(platform.postingIdentity()).toBeNull();
    session = tokens;
    expect(platform.acceptsTimers()).toBe(true);
    expect(platform.hookSubject()).toMatchObject({ channel: "examplechannel", botLogin: "clericbot", broadcasterId: "42" });
    expect(platform.echoIds().botUserId).toBe("7");
  });

  it("lets YouTube timers run only while the broadcast is live", async () => {
    const platform = new YoutubeChatPlatform({
      ownReader: false,
      hasToken: () => false,
      optIn: () => false,
      accessToken: async () => "token",
      channelId: () => "UCexamplechannel00000001",
      fetchImpl: async () => new Response("{}", { status: 500 }),
      discoverVideo: async () => null,
      log: () => undefined,
      session: () => null,
    });
    expect(platform.acceptsTimers()).toBe(false);
    expect(await platform.builtinLookup("shoutout", "ace", "Mod")).toBe("");
    platform.setLive({ live: true, title: "Ranked" });
    expect(platform.acceptsTimers()).toBe(true);
    expect(platform.currentFacts()).toMatchObject({ title: "Ranked", uptime: "live", game: "" });
    expect(platform.hookSubject().channel).toBe("UCexamplechannel00000001");
    expect(platform.echoIds().channel).toBe("");
  });
});

describe("Twitch adapter socket lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function platform(overrides: {
    fetchImpl?: typeof fetch;
    log?: (level: "info" | "error", message: string, extra?: Record<string, string>) => void;
  } = {}): TwitchChatPlatform {
    return new TwitchChatPlatform({
      helix: {} as never,
      clientId: () => "client",
      accessToken: async () => "access",
      broadcasterId: () => "42",
      botUserId: () => "7",
      botLogin: () => "clericbot",
      fetchImpl: overrides.fetchImpl ?? (async () => new Response("{}", { status: 201 })),
      log: overrides.log ?? (() => undefined),
      onBroadcasterId: () => undefined,
      session: () => tokens,
      channelLogin: () => "examplechannel",
      accountMode: () => "bot",
    });
  }

  it("reconnects three seconds after a drop while running", async () => {
    const bot = platform();
    await bot.open();
    expect(FakeSocket.instances).toHaveLength(1);
    FakeSocket.latest().drop();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.instances).toHaveLength(2);
    await bot.disconnect();
  });

  it("stays stopped when the user disconnects before the reconnect fires", async () => {
    const bot = platform();
    await bot.open();
    FakeSocket.latest().drop();
    await bot.disconnect();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(bot.liveStatus().connected).toBe(false);
  });

  it("drops a socket whose keepalive frames stop and reconnects", async () => {
    const bot = platform();
    await bot.open();
    const first = FakeSocket.latest();
    first.receive(welcomeFrame("sess-1", 10));
    await vi.advanceTimersByTimeAsync(1);
    expect(bot.liveStatus().connected).toBe(true);
    // The watchdog allows the 10s keepalive plus 5s of grace.
    await vi.advanceTimersByTimeAsync(14_000);
    expect(first.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(first.closed).toBe(true);
    expect(bot.liveStatus().connected).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(FakeSocket.instances).toHaveLength(2);
    await bot.disconnect();
  });

  it("closes the socket and shows the failure when subscribing throws", async () => {
    const logs: { level: string; message: string }[] = [];
    const bot = platform({
      fetchImpl: async () => {
        throw new Error("network down");
      },
      log: (level, message) => logs.push({ level, message }),
    });
    await bot.open();
    const socket = FakeSocket.latest();
    socket.receive(welcomeFrame("sess-1", 10));
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.closed).toBe(true);
    expect(bot.liveStatus().detail).toBe("Twitch did not subscribe the bot to chat.");
    expect(logs).toContainEqual({ level: "error", message: "bot chat subscription failed" });
    await bot.disconnect();
  });

  it("logs a throwing chat listener and keeps the socket alive", async () => {
    const logs: { level: string; message: string }[] = [];
    const bot = platform({ log: (level, message) => logs.push({ level, message }) });
    const seen: string[] = [];
    const removeBad = bot.onMessage(() => {
      throw new Error("listener boom");
    });
    bot.onMessage((message) => seen.push(message.text));
    await bot.open();
    const socket = FakeSocket.latest();
    socket.receive(welcomeFrame("sess-1", 10));
    await vi.advanceTimersByTimeAsync(1);
    const chat = notificationFrame("channel.chat.message", {
      broadcaster_user_id: "42",
      chatter_user_id: "9",
      chatter_user_login: "ada",
      chatter_user_name: "Ada",
      message_id: "m1",
      message: { text: "hello" },
      badges: [],
    });
    socket.receive(chat);
    await vi.advanceTimersByTimeAsync(1);
    expect(logs).toContainEqual({ level: "error", message: "bot chat frame failed" });
    expect(socket.closed).toBe(false);
    expect(bot.liveStatus().connected).toBe(true);
    removeBad();
    socket.receive(chat);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual(["hello"]);
    await bot.disconnect();
  });

  it("keeps the socket while keepalive frames keep arriving", async () => {
    const bot = platform();
    await bot.open();
    const socket = FakeSocket.latest();
    socket.receive(welcomeFrame("sess-1", 10));
    await vi.advanceTimersByTimeAsync(1);
    for (let i = 0; i < 6; i += 1) {
      await vi.advanceTimersByTimeAsync(10_000);
      socket.receive({ metadata: { message_type: "session_keepalive" }, payload: {} });
    }
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.closed).toBe(false);
    expect(bot.liveStatus().connected).toBe(true);
    expect(FakeSocket.instances).toHaveLength(1);
    await bot.disconnect();
  });
});
