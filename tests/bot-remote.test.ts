import { describe, expect, it } from "vitest";
import { RemoteBot, isBotSnapshot } from "../src/main/bot-remote";

function snapshot(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    connected: false,
    status: "Bot is idle.",
    botLogin: null,
    channelLogin: "examplechannel",
    broadcasterId: "42",
    portalUrl: "http://localhost:4788/portal",
    redirectUri: "http://localhost:4788/portal/callback",
    login: null,
    commands: [],
    timers: [],
    filters: {
      blacklist: [],
      whitelist: [],
      links: { enabled: false, action: "delete", timeoutSec: 30 },
      caps: { enabled: false, minLength: 20, maxPercent: 80, action: "delete", timeoutSec: 30 },
      symbols: { enabled: false, minLength: 20, maxPercent: 70, action: "delete", timeoutSec: 30 },
      permitSec: 60,
      platforms: "twitch",
    },
    quotes: [],
    thanks: {},
    shoutout: {},
    hooks: [],
    log: [],
    seJwtSet: false,
    platforms: [],
    youtubeLogin: null,
    youtubeRedirectUri: "http://127.0.0.1:4799/youtube/callback",
    googleClientId: "",
    googleClientSecretSet: false,
    googleClientFromEnv: false,
    youtubeApiPoll: false,
    ...patch,
  };
}

function botResponding(response: Response | (() => Promise<Response>)): RemoteBot {
  const fetchImpl: typeof fetch = async () => (typeof response === "function" ? response() : response);
  return new RemoteBot("https://bot.example.com", "token", fetchImpl);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("remote bot boundary", () => {
  it("accepts a well-shaped snapshot, including fields a newer bot adds", async () => {
    const bot = botResponding(jsonResponse(snapshot({ futureField: { anything: true } })));
    const state = await bot.state();
    expect(state.channelLogin).toBe("examplechannel");
    expect(state.commands).toEqual([]);
  });

  it("rejects a 200 whose body is an HTML error page", async () => {
    const bot = botResponding(new Response("<html><title>Bad Gateway</title></html>", { status: 200, headers: { "Content-Type": "text/html" } }));
    await expect(bot.state()).rejects.toThrow("The bot sent back something this desk could not read.");
  });

  it("rejects a partial snapshot and a snapshot with a wrong-typed field", async () => {
    await expect(botResponding(jsonResponse({ connected: false, status: "Bot is idle." })).state()).rejects.toThrow(
      "The bot sent back something this desk could not read.",
    );
    await expect(botResponding(jsonResponse(snapshot({ commands: "not-a-list" }))).saveCommand({ name: "x" })).rejects.toThrow(
      "The bot sent back something this desk could not read.",
    );
    await expect(botResponding(jsonResponse(snapshot({ login: "not-a-prompt" }))).login()).rejects.toThrow(
      "The bot sent back something this desk could not read.",
    );
  });

  it("keeps the HTTP error answers it already gave", async () => {
    await expect(botResponding(jsonResponse({}, 401)).state()).rejects.toThrow("The bot server rejected the admin token.");
    await expect(botResponding(jsonResponse({ error: "That command needs a name and a response." }, 500)).saveCommand({})).rejects.toThrow(
      "That command needs a name and a response.",
    );
    await expect(botResponding(() => Promise.reject(new Error("offline"))).state()).rejects.toThrow("Can't reach the bot server at https://bot.example.com.");
  });

  it("does not hold the non-snapshot answers to the snapshot shape", async () => {
    const hookBot = botResponding(jsonResponse({ ok: true, status: 200, ms: 12, detail: "it is noon" }));
    await expect(hookBot.testHook("reader")).resolves.toEqual({ ok: true, status: 200, ms: 12, detail: "it is noon" });
    const sayBot = botResponding(jsonResponse({ results: [{ platform: "twitch", posted: true }] }));
    await expect(sayBot.postActionChat("hello", ["twitch"])).resolves.toEqual({ results: [{ platform: "twitch", posted: true }] });
    const exportBot = botResponding(jsonResponse({ channelLogin: "examplechannel", anything: [1, 2, 3] }));
    await expect(exportBot.exportConfig()).resolves.toEqual({ channelLogin: "examplechannel", anything: [1, 2, 3] });
  });

  it("pins the guard's shape decisions", () => {
    expect(isBotSnapshot(snapshot())).toBe(true);
    expect(isBotSnapshot(null)).toBe(false);
    expect(isBotSnapshot([])).toBe(false);
    expect(isBotSnapshot("snapshot")).toBe(false);
    expect(isBotSnapshot(snapshot({ filters: [] }))).toBe(false);
    expect(isBotSnapshot(snapshot({ youtubeLogin: { userCode: "ABCD", verificationUri: "https://www.twitch.tv/activate", expiresAt: 1 } }))).toBe(true);
    const missing = snapshot();
    delete missing.platforms;
    expect(isBotSnapshot(missing)).toBe(false);
    expect(isBotSnapshot(snapshot({ seJwtSet: "yes" }))).toBe(false);
  });
});
