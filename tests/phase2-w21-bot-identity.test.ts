import http from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TwitchChatPlatform } from "../packages/bot/src/platform/twitch-adapter";
import { TwitchSession, type TwitchSessionDeps } from "../packages/bot/src/platform/twitch-session";
import { YOUTUBE_READER_FAILURES_BEFORE_API } from "../src/shared/platform/youtubei";
import { YoutubeChatPlatform } from "../packages/bot/src/platform/youtube-adapter";
import type { BotTokens, YoutubeBotTokens } from "../packages/bot/src/store";
import { BROADCASTER_ID, BOT_LOGIN, BOT_USER_ID, CHANNEL, CLIENT_ID, YT_CHANNEL, createBot, readJson, startHttp, type BotFixture } from "./helpers/bot";
import { FakeSocket, welcomeFrame } from "./helpers/fake-socket";
import { json, settle, until, type FetchHandler } from "./helpers/fetch-router";

const tokens: BotTokens = {
  clientId: CLIENT_ID,
  accessToken: "bot-access-TESTTOKEN",
  refreshToken: "bot-refresh-TESTTOKEN",
  expiresAt: Date.now() + 3_600_000,
  scopes: ["user:read:chat", "user:write:chat", "user:bot"],
  userId: BOT_USER_ID,
  login: BOT_LOGIN,
};

// ---------------------------------------------------------------------------
// A3a — POST /api/identity
// ---------------------------------------------------------------------------

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: any;
}

function call(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: unknown; host?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body);
    const headers: Record<string, string> = { Host: options.host ?? `localhost:${port}` };
    Object.assign(headers, options.headers);
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: unknown = undefined;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = undefined;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: parsed });
        });
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const portalUser = { id: "8", login: "coolmod", display_name: "CoolMod" };

/** Only what a portal login needs: the code exchange, the identity, and the mod-channels check. */
const portalApis: FetchHandler = (request) => {
  if (request.where === "id.twitch.tv/oauth2/token" && new URLSearchParams(request.body).get("grant_type") === "authorization_code") {
    return json({ access_token: "portal-access-TESTTOKEN" });
  }
  if (request.where === "api.twitch.tv/helix/users" && !request.query.get("login")) return json({ data: [portalUser] });
  if (request.where === "api.twitch.tv/helix/moderation/channels") {
    return json({ data: request.query.get("user_id") === "8" ? [{ broadcaster_id: BROADCASTER_ID, broadcaster_login: CHANNEL }] : [] });
  }
  return undefined;
};

const servers: { close: () => Promise<void> }[] = [];
const fixtures: BotFixture[] = [];

async function serve() {
  const fixture = createBot({ twitch: false, extra: portalApis });
  fixtures.push(fixture);
  const server = await startHttp(fixture.service, { host: "127.0.0.1", port: 0, clientId: () => CLIENT_ID, fetchImpl: fixture.fetchImpl });
  servers.push(server);
  const auth = { Authorization: `Bearer ${fixture.service.apiKey()}` };
  return { ...fixture, port: server.port, auth };
}

async function portalCookie(port: number): Promise<string> {
  const login = await call(port, { path: "/portal/login" });
  const state = new URL(String(login.headers.location)).searchParams.get("state") ?? "";
  const oauth = String(login.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
  const ok = await call(port, { path: `/portal/callback?code=c&state=${state}`, headers: { Cookie: oauth } });
  return String(ok.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
}

afterEach(async () => {
  for (const server of servers) await server.close();
  servers.length = 0;
  for (const fixture of fixtures) fixture.stop();
  fixtures.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  FakeSocket.reset();
});

describe("bot identity endpoint", () => {
  it("sets the channel login and YouTube channel id and answers with the snapshot", async () => {
    const { port, auth, dir } = await serve();
    const reply = await call(port, {
      method: "POST",
      path: "/api/identity",
      headers: auth,
      body: { channelLogin: " #NewChannel ", youtubeChannelId: "UCnewchannel000000000001" },
    });
    expect(reply.status).toBe(200);
    // The snapshot carries the channel login and the broadcaster id; the bot
    // snapshot has no YouTube channel field, so that half of the patch shows
    // up in the saved config (asserted below) and in the adapter's channel.
    expect(reply.json).toMatchObject({ channelLogin: "newchannel", broadcasterId: BROADCASTER_ID });
    // The service sanitizes; the route passes the body through untouched.
    expect(readJson(dir, "bot.json")).toMatchObject({ channelLogin: "newchannel", youtubeChannelId: "UCnewchannel000000000001" });

    const invalid = await call(port, {
      method: "POST",
      path: "/api/identity",
      headers: auth,
      body: { broadcasterId: "not-digits", youtubeChannelId: "nope" },
    });
    expect(invalid.status).toBe(200);
    expect(invalid.json).toMatchObject({ broadcasterId: BROADCASTER_ID });
    expect(readJson(dir, "bot.json")).toMatchObject({ youtubeChannelId: "UCnewchannel000000000001" });

    expect((await call(port, { path: "/api/identity", headers: auth })).status).toBe(404);
  });

  it("rejects a request without the bot API key the way every /api route does", async () => {
    const { port, service } = await serve();
    const before = service.snapshot(port).channelLogin;
    for (const headers of [undefined, { Authorization: "Bearer wrong" }]) {
      const reply = await call(port, { method: "POST", path: "/api/identity", headers, body: { channelLogin: "hijacked" } });
      expect(reply).toMatchObject({ status: 401, json: { error: "Missing bot API key." } });
    }
    expect(service.snapshot(port).channelLogin).toBe(before);
  });

  it("is unreachable from a portal session, owner or moderator", async () => {
    const { port, service } = await serve();
    const cookie = await portalCookie(port);
    expect(cookie).not.toBe("");
    const before = service.snapshot(port).channelLogin;
    // The session cookie rides the request; the exact /api path still has no
    // portal branch, so the bot key gate refuses it.
    expect((await call(port, { method: "POST", path: "/api/identity", headers: { Cookie: cookie }, body: { channelLogin: "hijacked" } })).status).toBe(401);
    expect(service.snapshot(port).channelLogin).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// A3b — broadcasterId auto-resolution on subscribe
// ---------------------------------------------------------------------------

describe("Twitch adapter broadcaster id resolution", () => {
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
    broadcasterId?: () => string;
    botUserId?: () => string;
    channelLogin?: () => string;
    userByLogin?: (login: string) => Promise<{ id: string; login: string; name: string; createdAt: string } | null>;
    fetchImpl?: typeof fetch;
    log?: (level: "info" | "error", message: string, extra?: Record<string, string>) => void;
  } = {}) {
    const onBroadcasterId: string[] = [];
    const lookups: string[] = [];
    const bot = new TwitchChatPlatform({
      helix: {
        userByLogin: async (login: string) => {
          lookups.push(login);
          return overrides.userByLogin ? overrides.userByLogin(login) : null;
        },
      } as never,
      clientId: () => "client",
      accessToken: async () => "access",
      broadcasterId: overrides.broadcasterId ?? (() => ""),
      botUserId: overrides.botUserId ?? (() => "7"),
      botLogin: () => "clericbot",
      fetchImpl: overrides.fetchImpl ?? (async () => new Response("{}", { status: 202 })),
      log: overrides.log ?? (() => undefined),
      onBroadcasterId: (id) => onBroadcasterId.push(id),
      session: () => tokens,
      channelLogin: overrides.channelLogin ?? (() => "examplechannel"),
      accountMode: () => "bot",
    });
    return { bot, onBroadcasterId, lookups };
  }

  async function welcome(bot: TwitchChatPlatform): Promise<FakeSocket> {
    await bot.open();
    const socket = FakeSocket.latest();
    socket.receive(welcomeFrame("sess-1"));
    await vi.advanceTimersByTimeAsync(1);
    return socket;
  }

  it("resolves the channel id once from the login and subscribes with it", async () => {
    const posts: unknown[] = [];
    const logs: { level: string; message: string; extra?: Record<string, string> }[] = [];
    const { bot, onBroadcasterId, lookups } = platform({
      userByLogin: async (login) => ({ id: "4242", login, name: "Example Channel", createdAt: "2020-01-01T00:00:00Z" }),
      fetchImpl: async (_input, init) => {
        posts.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status: 202 });
      },
      log: (level, message, extra) => logs.push({ level, message, extra }),
    });
    await welcome(bot);
    expect(lookups).toEqual(["examplechannel"]);
    expect(onBroadcasterId).toEqual(["4242"]);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ condition: { broadcaster_user_id: "4242", user_id: "7" } });
    expect(bot.liveStatus()).toMatchObject({ connected: true, detail: "Listening as clericbot." });
    expect(logs).toContainEqual({ level: "info", message: "bot chat broadcaster id resolved", extra: { login: "examplechannel", id: "4242" } });
    await bot.disconnect();
  });

  it("keeps today's status and makes no subscription when the login resolves to nobody", async () => {
    const posts: unknown[] = [];
    const logs: { level: string; message: string }[] = [];
    const { bot, onBroadcasterId, lookups } = platform({
      userByLogin: async () => null,
      fetchImpl: async (_input, init) => {
        posts.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status: 202 });
      },
      log: (level, message) => logs.push({ level, message }),
    });
    const socket = await welcome(bot);
    expect(lookups).toEqual(["examplechannel"]);
    expect(onBroadcasterId).toEqual([]);
    expect(posts).toEqual([]);
    expect(socket.closed).toBe(false);
    expect(bot.liveStatus().detail).toBe("Set the channel, then connect the bot.");
    expect(logs).toContainEqual({ level: "error", message: "bot chat broadcaster lookup failed" });
    await bot.disconnect();
  });

  it("treats a throwing lookup the same way and logs it at error level", async () => {
    const posts: unknown[] = [];
    const logs: { level: string; message: string; extra?: Record<string, string> }[] = [];
    const { bot, onBroadcasterId } = platform({
      userByLogin: async () => {
        throw new Error("helix is down");
      },
      fetchImpl: async (_input, init) => {
        posts.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status: 202 });
      },
      log: (level, message, extra) => logs.push({ level, message, extra }),
    });
    const socket = await welcome(bot);
    expect(onBroadcasterId).toEqual([]);
    expect(posts).toEqual([]);
    expect(socket.closed).toBe(false);
    expect(bot.liveStatus().detail).toBe("Set the channel, then connect the bot.");
    expect(logs).toContainEqual({ level: "error", message: "bot chat broadcaster lookup failed", extra: { login: "examplechannel", detail: "helix is down" } });
    await bot.disconnect();
  });

  it("never calls the lookup when the channel id is already set", async () => {
    const posts: unknown[] = [];
    const { bot, lookups } = platform({
      broadcasterId: () => "42",
      userByLogin: async (login) => ({ id: "4242", login, name: "Example Channel", createdAt: "2020-01-01T00:00:00Z" }),
      fetchImpl: async (_input, init) => {
        posts.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status: 202 });
      },
    });
    await welcome(bot);
    expect(lookups).toEqual([]);
    expect(posts[0]).toMatchObject({ condition: { broadcaster_user_id: "42", user_id: "7" } });
    await bot.disconnect();
  });
});

describe("Twitch broadcaster id resolution end to end", () => {
  it("closes the loop: an empty stored id is filled from the login and saved", async () => {
    // The frame path (onBroadcasterId) can only learn the id from a chat frame,
    // and a chat frame only arrives after a subscription. This is the case the
    // brief calls out: nothing else could ever fill the id.
    vi.stubGlobal("WebSocket", FakeSocket);
    const fixture = createBot({
      config: { broadcasterId: "" },
      apis: { users: { [CHANNEL]: { id: BROADCASTER_ID, login: CHANNEL, display_name: "Example Channel", created_at: "2020-01-01T00:00:00Z" } } },
    });
    fixtures.push(fixture);
    expect(readJson(fixture.dir, "bot.json").broadcasterId).toBe("");
    await fixture.service.connect();
    const socket = FakeSocket.latest();
    socket.receive(welcomeFrame("session-1"));
    await until(() => fixture.sent("api.twitch.tv/helix/eventsub/subscriptions", "POST").length > 0, "the subscription");
    const post = JSON.parse(String(fixture.sent("api.twitch.tv/helix/eventsub/subscriptions", "POST")[0]?.body));
    expect(post).toMatchObject({ condition: { broadcaster_user_id: BROADCASTER_ID, user_id: BOT_USER_ID } });
    await until(() => readJson(fixture.dir, "bot.json").broadcasterId === BROADCASTER_ID, "the saved channel id");
    // The lookup ran exactly once: the id is stored, so a reconnect does not
    // ask Helix again.
    const lookups = fixture.sent("api.twitch.tv/helix/users").filter((request) => request.query.get("login") === CHANNEL);
    expect(lookups).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// E2 — YouTube liveStatus().connected honesty
// ---------------------------------------------------------------------------

const youtubeSession: YoutubeBotTokens = {
  clientId: "google-client.apps.googleusercontent.com",
  accessToken: "ya29.YTBOTTOKEN",
  refreshToken: "yt-refresh-TESTTOKEN",
  expiresAt: Date.now() + 24 * 3600_000,
  scopes: ["https://www.googleapis.com/auth/youtube.force-ssl"],
  channelId: "UCclericbotchannel000001",
  title: "Cleric Bot",
};

function youtubePlatform(options: {
  channelId?: string;
  hasToken?: boolean;
  ownReader?: boolean;
  optIn?: boolean;
  session?: YoutubeBotTokens | null;
  accountMode?: () => "bot" | "channel";
  fetchImpl?: typeof fetch;
  log?: (level: "info" | "error", message: string, extra?: Record<string, string>) => void;
} = {}) {
  return new YoutubeChatPlatform({
    ownReader: options.ownReader ?? false,
    hasToken: () => options.hasToken ?? true,
    optIn: () => options.optIn ?? false,
    accessToken: async () => "token",
    channelId: () => options.channelId ?? YT_CHANNEL,
    fetchImpl: options.fetchImpl ?? (async () => json({}, 500)),
    discoverVideo: async () => null,
    log: options.log ?? (() => undefined),
    session: () => options.session ?? null,
    accountMode: options.accountMode ?? (() => "bot"),
  });
}

describe("YouTube connection honesty", () => {
  it("is not connected with no channel configured and no API session", () => {
    expect(youtubePlatform({ channelId: "" }).liveStatus().connected).toBe(false);
    expect(youtubePlatform({ channelId: "   " }).liveStatus().connected).toBe(false);
    expect(youtubePlatform({ channelId: "", hasToken: false }).liveStatus().connected).toBe(false);
    // The desk note and the account card cannot dress up a channel that is not
    // configured: the bot has nothing to read.
    const withTokens = youtubePlatform({ channelId: "", session: youtubeSession });
    expect(withTokens.accountCard().connected).toBe(false);
  });

  it("counts a healthy page reader reading the configured channel as a connection", () => {
    // An account alone is not a reader: with no reader report and no API
    // session the bot holds nothing yet.
    expect(youtubePlatform({ session: youtubeSession }).accountCard().connected).toBe(false);
    const desk = youtubePlatform();
    // The desk's reader reported a status for this channel: it is attached.
    desk.setLive({ live: false, known: true });
    expect(desk.liveStatus()).toMatchObject({ connected: true, live: false, liveKnown: true });
    desk.setLive({ live: true, known: true, title: "Ranked" });
    expect(desk.liveStatus()).toMatchObject({ connected: true, live: true });
  });

  it("counts a standalone bot's own running reader as a connection", async () => {
    let release: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const platform = youtubePlatform({ ownReader: true, channelId: YT_CHANNEL, fetchImpl: () => held });
    await platform.connect();
    expect(platform.liveStatus().connected).toBe(true);
    await platform.disconnect();
    expect(platform.liveStatus().connected).toBe(false);
    release(json({}, 500));
    await settle(30);
  });

  it("stays connected below the reader-failure threshold and drops at it", () => {
    const platform = youtubePlatform({ hasToken: false });
    platform.setLive({ live: true, known: true });
    expect(platform.liveStatus().connected).toBe(true);
    // A failed poll below the adapter's fallback threshold is a transient the
    // reader retries; it does not flip the desk to "not connected".
    for (let i = 0; i < YOUTUBE_READER_FAILURES_BEFORE_API - 1; i += 1) platform.noteReader(false);
    expect(platform.liveStatus()).toMatchObject({ connected: true, live: true, liveKnown: true });
    // Reaching the threshold is where the adapter itself concludes the reader
    // has failed (and would spend quota on the API fallback).
    platform.noteReader(false);
    expect(platform.liveStatus()).toMatchObject({ connected: false, live: true, liveKnown: true });
    platform.noteReader(true);
    expect(platform.liveStatus().connected).toBe(true);
  });

  it("is connected while a Data API session is polling", async () => {
    const platform = youtubePlatform({ optIn: true, hasToken: true });
    expect(platform.liveStatus().connected).toBe(false);
    await platform.connect();
    expect(platform.liveStatus().connected).toBe(true);
    await platform.disconnect();
    expect(platform.liveStatus().connected).toBe(false);
  });

  it("prefers the API fallback session when the reader has failed and chat is still being read", async () => {
    // The overlap between "reader failed" and "an API session is present": the
    // fallback only starts because the reader failed, and it is genuinely
    // reading chat, so the adapter reports the connection it holds.
    const platform = youtubePlatform({ hasToken: true, optIn: false });
    for (let i = 0; i < 3; i += 1) platform.noteReader(false);
    await settle(30);
    expect(platform.liveStatus().connected).toBe(true);
    await platform.disconnect();
  });

  it("keeps the desk account card honest for both account modes", () => {
    const botMode = youtubePlatform({ session: youtubeSession, accountMode: () => "bot" });
    botMode.setLive({ live: false, known: true });
    expect(botMode.accountCard()).toMatchObject({ connected: true, account: "Cleric Bot", accountMode: "bot" });

    const channelMode = youtubePlatform({ session: youtubeSession, accountMode: () => "channel" });
    channelMode.setLive({ live: false, known: true });
    expect(channelMode.accountCard()).toMatchObject({ connected: true, account: "Cleric Bot", accountMode: "channel" });

    // No session: the same connected reader cannot make an account card say
    // connected, because there is no account to post as.
    const noTokens = youtubePlatform({ session: null });
    noTokens.setLive({ live: false, known: true });
    expect(noTokens.accountCard().connected).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// E4 — followCache eviction
// ---------------------------------------------------------------------------

function followHarness() {
  const tokens: BotTokens = {
    clientId: "client",
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: Date.now() + 3_600_000,
    scopes: [],
    userId: BOT_USER_ID,
    login: BOT_LOGIN,
  };
  const lookups: string[] = [];
  const deps: TwitchSessionDeps = {
    helix: {
      followage: async (_broadcasterId: string, userId: string) => {
        lookups.push(userId);
        return `following ${userId}`;
      },
      channel: async () => ({ title: "Ranked", game: "Valorant", startedAt: "" }),
    } as never,
    clientId: () => "client",
    fetchImpl: () => fetch,
    session: () => tokens,
    botAccount: () => null,
    accountMode: () => "bot",
    broadcasterId: () => "42",
    channelLogin: () => CHANNEL,
    statusOverride: () => null,
    setStatus: () => undefined,
    saveBotTokens: () => undefined,
    clearBotTokens: () => undefined,
    validate: async () => ({ login: BOT_LOGIN, userId: BOT_USER_ID, scopes: [] }),
    shoutout: () => ({ template: "", helix: false, audience: { mods: true, vips: false, subscribers: false, followers: false, everyone: false } }),
    log: () => undefined,
    pushLog: () => undefined,
    productName: () => "Stream Cleric",
    stopped: () => false,
    open: async () => undefined,
    disconnect: async () => undefined,
    setStreamLive: () => undefined,
    liveKnown: () => false,
  };
  return { session: new TwitchSession(deps), lookups };
}

function cachedFollows(session: TwitchSession): Map<string, { at: number; text: string }> {
  return (session as unknown as { followCache: Map<string, { at: number; text: string }> }).followCache;
}

describe("twitch follow cache eviction", () => {
  it("drops entries past the freshness window on the next insert and keeps the fresh ones", async () => {
    vi.useFakeTimers();
    const start = new Date("2026-12-30T12:00:00Z");
    vi.setSystemTime(start);
    const { session, lookups } = followHarness();

    await session.factsFor("1");
    vi.setSystemTime(start.getTime() + 5 * 60_000);
    await session.factsFor("2");
    expect([...cachedFollows(session).keys()].sort()).toEqual(["1", "2"]);
    expect(cachedFollows(session).get("2")).toEqual({ at: start.getTime() + 5 * 60_000, text: "following 2" });

    // Eleven minutes in: "1" is stale, "2" is still inside the window.
    vi.setSystemTime(start.getTime() + 11 * 60_000);
    expect(await session.factsFor("2")).toMatchObject({ followage: "following 2" });
    expect(lookups).toEqual(["1", "2"]);

    await session.factsFor("3");
    expect([...cachedFollows(session).keys()].sort()).toEqual(["2", "3"]);

    // A live entry still answers from the cache, exactly as before.
    expect(await session.factsFor("2")).toMatchObject({ followage: "following 2" });
    expect(lookups).toEqual(["1", "2", "3"]);
    // The evicted chatter is a miss again, which is what the old map grew on.
    vi.setSystemTime(start.getTime() + 12 * 60_000);
    expect(await session.factsFor("1")).toMatchObject({ followage: "following 1" });
    expect(lookups).toEqual(["1", "2", "3", "1"]);
    expect([...cachedFollows(session).keys()].sort()).toEqual(["1", "2", "3"]);
  });

  it("evicts only what the read path would already refuse to serve", async () => {
    vi.useFakeTimers();
    const start = new Date("2026-12-30T12:00:00Z");
    vi.setSystemTime(start);
    const { session, lookups } = followHarness();
    await session.factsFor("1");

    // Nine minutes and fifty-nine seconds: still fresh on read, so still here
    // after the next insert sweeps.
    vi.setSystemTime(start.getTime() + 9 * 60_000 + 59_000);
    await session.factsFor("2");
    expect([...cachedFollows(session).keys()].sort()).toEqual(["1", "2"]);
    expect(await session.factsFor("1")).toMatchObject({ followage: "following 1" });
    expect(lookups).toEqual(["1", "2"]);

    // Exactly ten minutes: the read path treats it as stale, so the sweep
    // does too.
    vi.setSystemTime(start.getTime() + 10 * 60_000);
    await session.factsFor("3");
    expect([...cachedFollows(session).keys()].sort()).toEqual(["2", "3"]);
  });
});
