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
      links: { enabled: false, action: "delete", timeoutSec: 30, exemptRegulars: true },
      caps: { enabled: false, minLength: 20, maxPercent: 80, action: "delete", timeoutSec: 30, exemptRegulars: true },
      symbols: { enabled: false, minLength: 20, maxPercent: 70, action: "delete", timeoutSec: 30, exemptRegulars: true },
      permitSec: 60,
      platforms: "twitch",
      blacklistExemptRegulars: true,
      presetDecided: false,
    },
    quotes: [],
    thanks: {},
    shoutout: {},
    hooks: [],
    regulars: [],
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
    const canonicalBot = botResponding(jsonResponse({ json: '{"format":"stream-cleric-bot"}', summary: "# Stream Cleric bot export" }));
    await expect(canonicalBot.exportCanonical()).resolves.toEqual({ json: '{"format":"stream-cleric-bot"}', summary: "# Stream Cleric bot export" });
    await expect(botResponding(jsonResponse({ json: 1, summary: "x" })).exportCanonical()).rejects.toThrow("The bot did not send back an export.");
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

  it("accepts well-formed elements and rejects type-confused ones", async () => {
    const full = snapshot({
      commands: [{ id: "hi", name: "hi", response: "hello", enabled: true, count: 3 }],
      timers: [{ id: "plug", name: "plug", message: "follow", enabled: true, messages: ["follow", "again"] }],
      hooks: [{ id: "reader", name: "reader", trigger: "ask", url: "https://hooks.example/in", enabled: true }],
      log: [{ t: 1, action: "delete", user: "someone", text: "a line", by: "bot" }],
      changes: [{ t: 1, area: "commands", op: "add", name: "hi", via: "desk" }],
    });
    expect(isBotSnapshot(full)).toBe(true);
    await expect(botResponding(jsonResponse(full)).state()).resolves.toMatchObject({ channelLogin: "examplechannel" });
    const confused: Record<string, unknown>[] = [
      snapshot({ commands: [{ id: 7, name: "hi", response: "hello", enabled: true, count: 3 }] }),
      snapshot({ commands: ["hi"] }),
      snapshot({ commands: [{ id: "hi", name: "hi", response: "hello", enabled: "yes", count: 3 }] }),
      snapshot({ timers: [{ id: "plug", name: "plug", message: "follow", enabled: true, messages: "follow" }] }),
      snapshot({ timers: [{ id: "plug", name: "plug", message: "follow", enabled: true, messages: [42] }] }),
      snapshot({ hooks: [{ id: "reader", name: "reader", trigger: "ask", url: 42, enabled: true }] }),
      snapshot({ hooks: [null] }),
      snapshot({ log: [{ t: "now", action: "delete", user: "someone", text: "a line", by: "bot" }] }),
      snapshot({ log: [{ t: 1, action: "delete", user: "someone", text: "a line" }] }),
      // #854: these two collections reach BotLogView, so a type-confused
      // entry must fail before render.
      snapshot({ changes: [42] }),
      snapshot({ changes: [{ t: 1, area: "commands", op: "add", via: "desk" }] }),
      snapshot({ regulars: [42] }),
      snapshot({ regulars: "alice" }),
    ];
    for (const body of confused) {
      expect(isBotSnapshot(body)).toBe(false);
      await expect(botResponding(jsonResponse(body)).state()).rejects.toThrow("The bot sent back something this desk could not read.");
    }
  });

  it("refuses a response body past the read cap before parsing it", async () => {
    const overCap = " ".repeat(4 * 1024 * 1024 + 1);
    const declared = botResponding(new Response(overCap, { status: 200, headers: { "Content-Type": "application/json", "Content-Length": String(overCap.length) } }));
    await expect(declared.state()).rejects.toThrow("The bot sent back more than this desk will read.");
    // No declared length: two chunks that only pass the cap together.
    const chunk = new Uint8Array(3 * 1024 * 1024).fill(32);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const streamed = botResponding(new Response(stream, { status: 200, headers: { "Content-Type": "application/json" } }));
    await expect(streamed.state()).rejects.toThrow("The bot sent back more than this desk will read.");
    // Under the cap still parses, padding and all.
    const padded = botResponding(jsonResponse(snapshot({ status: `Bot is idle.${" ".repeat(1024)}` })));
    await expect(padded.state()).resolves.toMatchObject({ channelLogin: "examplechannel" });
  });
});
