import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildChimeWav } from "../src/shared/chat-alert";
import { Runtime } from "../src/main/runtime";
import { installSecretCipher } from "../src/shared/secret-vault";
import type { AppEvent, ChatMessage, ModAction } from "../src/shared/types";
import { bodyOf, fetchRouter, json, until, type FetchHandler } from "./helpers/fetch-router";
import { tempDir, writeJson } from "./helpers/bot";

/** The desk runtime without starting its servers or sockets. */
function desk(options: { settings?: Record<string, unknown>; loggedIn?: boolean; handler?: FetchHandler } = {}) {
  const dir = tempDir("cleric-desk-");
  if (options.settings) writeJson(dir, "settings.json", options.settings);
  if (options.loggedIn) {
    writeJson(dir, "tokens.json", {
      clientId: "client1234567890",
      accessToken: "desk-access-TESTTOKEN",
      refreshToken: "desk-refresh-TESTTOKEN",
      expiresAt: Date.now() + 24 * 3600_000,
      scopes: ["chat:read", "user:write:chat"],
      userId: "42",
      login: "examplechannel",
    });
  }
  const { fetchImpl, calls } = fetchRouter(async (request) => {
    const handled = options.handler ? await options.handler(request) : undefined;
    if (handled) return handled;
    if (request.where === "api.twitch.tv/helix/chat/messages") return json({ data: [{ message_id: "m", is_sent: true }] });
    if (request.where === "api.twitch.tv/helix/users") return json({ data: [{ id: "77", login: request.query.get("login") }] });
    return undefined;
  });
  const runtime = new Runtime({ dir, version: "0.8.1", fetchImpl });
  const events: AppEvent[] = [];
  runtime.attachSender((event) => events.push(event));
  const internals = runtime as unknown as {
    acceptChat(message: ChatMessage): void;
    pushMod(action: ModAction): void;
    noteScope(text: string): void;
  };
  return { dir, runtime, events, calls, internals, types: () => events.map((event) => event.type) };
}

function chat(patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: patch.id ?? `m-${Math.random()}`,
    platform: "twitch",
    channel: "examplechannel",
    username: "viewer",
    displayName: "Viewer",
    color: "#ffffff",
    badges: [],
    segments: [{ type: "text", text: patch.plainText ?? "hello" }],
    plainText: "hello",
    timestamp: Date.now(),
    kind: "chat",
    ...patch,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("desk runtime snapshot", () => {
  it("starts with idle platforms, default settings, and an empty feed", () => {
    const { runtime } = desk();
    const snap = runtime.snapshot();
    expect(Object.keys(snap).sort()).toEqual(["auth", "blockedTerms", "chatOverlay", "chatSettings", "cipherAvailable", "fileNotices", "hypeTrain", "login", "messages", "modLog", "obsHealth", "optionalCountNotices", "redeems", "seq", "settings", "shieldMode", "status", "stream", "twitchPin", "unbanRequests", "version"]);
    expect(snap).toMatchObject({
      seq: 0,
      messages: [],
      modLog: [],
      stream: null,
      login: null,
      version: "0.8.1",
      auth: { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false },
      status: {
        twitch: { state: "idle", detail: "Set a Twitch channel in Settings." },
        youtube: { state: "idle", detail: "YouTube is off." },
        overlay: { listening: false, host: "127.0.0.1", port: 4777 },
      },
      redeems: { status: "Starting…", overlayUrl: "http://127.0.0.1:4777/overlay/alerts", rewards: [], queue: { current: null, pending: [] } },
    });
    expect(snap.status.overlay.urls).toEqual({
      combined: "http://127.0.0.1:4777/overlay",
      alerts: "http://127.0.0.1:4777/overlay/alerts",
      chat: "http://127.0.0.1:4777/overlay/chat",
    });
    expect(snap.settings).toMatchObject({ twitchClientId: "", twitchChannel: "", overlayPort: 4777, sendTargets: { twitch: true, youtube: false } });
    expect(snap.chatOverlay.presets.map((preset) => preset.id)).toEqual(["default", "vertical"]);
  });

  it("names a configured channel as connecting before the reader starts", () => {
    const { runtime } = desk({ settings: { twitchChannel: "examplechannel" } });
    expect(runtime.snapshot().status.twitch).toEqual({ state: "connecting", detail: "Connecting to chat…" });
  });

  it("asks for a YouTube channel ID when YouTube is turned on with none saved", async () => {
    const on = { confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false };
    const { runtime } = desk({ settings: { platforms: on, youtubeChannelId: "" } });
    expect(runtime.snapshot().status.youtube.detail).toBe("Set a YouTube channel ID in Settings.");
    await runtime.updateSettings({ platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false } });
    expect(runtime.snapshot().status.youtube.detail).toBe("YouTube is off.");
    await runtime.updateSettings({ platforms: on });
    expect(runtime.snapshot().status.youtube.detail).toBe("Set a YouTube channel ID in Settings.");
    expect(runtime.snapshot().status.youtube.detail).not.toBe("Waiting to check YouTube");
  });
});

describe("desk chat send", () => {
  it("checks the message, then sends to the signed-in channel with Helix", async () => {
    const { runtime, calls } = desk({ loggedIn: true });
    await expect(runtime.sendChat("   ")).rejects.toThrow("Message is empty.");
    await expect(runtime.sendChat("hi", { twitch: false, youtube: false })).rejects.toThrow("Pick a platform.");
    await expect(runtime.sendChat("x".repeat(501))).rejects.toThrow("Twitch messages stop at 500 characters.");
    await runtime.sendChat("  hello\r\nchat  ");
    const sent = calls.filter((call) => call.where === "api.twitch.tv/helix/chat/messages");
    expect(sent).toHaveLength(1);
    expect(bodyOf(sent[0])).toEqual({ broadcaster_id: "42", sender_id: "42", message: "hello\nchat" });
    expect(sent[0]?.headers.authorization).toBe("Bearer desk-access-TESTTOKEN");
    await expect(runtime.sendChat("again")).rejects.toThrow("Wait a moment before sending another message.");
  });

  it("looks up another configured channel and reports a dropped message", async () => {
    const { runtime, calls } = desk({
      loggedIn: true,
      settings: { twitchChannel: "otherchannel" },
      handler: (request) =>
        request.where === "api.twitch.tv/helix/chat/messages" ? json({ data: [{ is_sent: false, drop_reason: { message: "Your message was blocked." } }] }) : undefined,
    });
    await expect(runtime.sendChat("hi")).rejects.toThrow("Your message was blocked.");
    expect(bodyOf(calls.find((call) => call.where === "api.twitch.tv/helix/chat/messages"))).toMatchObject({ broadcaster_id: "77", sender_id: "42" });
  });

  it("skips quietly when nothing can take the message", async () => {
    const { runtime, calls } = desk();
    await expect(runtime.sendChat("hi")).resolves.toBeUndefined();
    await expect(runtime.sendChat("hi", { twitch: false, youtube: true })).resolves.toBeUndefined();
    expect(calls).toEqual([]);
  });
});

describe("desk chat intake", () => {
  it("adds chat, hides switched-off notices, and keeps the emote copy of a duplicate notice", () => {
    const { runtime, internals, types } = desk({ settings: { feed: { notices: { cheer: false } } } });
    internals.acceptChat(chat({ id: "a" }));
    internals.acceptChat(chat({ id: "cheer", kind: "system", noticeKind: "cheer", plainText: "100 bits" }));
    const plain = chat({ id: "resub-irc", kind: "system", noticeKind: "resub", username: "fan", notice: "fan resubscribed", plainText: "fan resubscribed" });
    internals.acceptChat(plain);
    internals.acceptChat({
      ...plain,
      id: "resub-eventsub",
      segments: [{ type: "emote", text: "Kappa", url: "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0", source: "twitch" }],
    });
    internals.acceptChat({ ...plain, id: "resub-third" });
    expect(types()).toEqual(["chat", "chat", "chat-replace"]);
    const messages = runtime.snapshot().messages;
    expect(messages.map((message) => message.id)).toEqual(["a", "resub-irc"]);
    expect(messages[1]?.segments[0]).toMatchObject({ type: "emote", text: "Kappa" });
  });

  it("chimes for a viewer, but not for the signed-in channel, an old line, or inside the cooldown", () => {
    const { internals, types } = desk({ loggedIn: true, settings: { chatAlert: { enabled: true, cooldownMs: 60_000 } } });
    internals.acceptChat(chat({ id: "own", username: "examplechannel", displayName: "examplechannel", authorId: "42" }));
    internals.acceptChat(chat({ id: "history", timestamp: Date.now() - 60_000 }));
    internals.acceptChat(chat({ id: "viewer" }));
    internals.acceptChat(chat({ id: "viewer-2" }));
    expect(types()).toEqual(["chat", "chat", "chat-alert", "chat", "chat"]);
  });

  it("offers a hidden notice to actions and leaves the desk chat path alone", async () => {
    const { dir, runtime, internals, calls } = desk({ settings: { feed: { notices: { cheer: false } } } });
    writeJson(dir, "actions.json", {
      version: 1,
      enabled: true,
      rules: [{
        id: "thanks",
        name: "Thanks",
        enabled: true,
        kinds: ["cheer", "follow", "chat.command"],
        command: "ask",
        steps: [{ id: "say", type: "chat", text: "Thanks {user}", platforms: ["twitch"] }],
      }],
    });
    internals.acceptChat(chat({
      id: "cheer",
      kind: "system",
      noticeKind: "cheer",
      plainText: "hype",
      amount: "100 bits",
      username: "ada",
      displayName: "Ada",
    }));
    internals.acceptChat(chat({ id: "follow", kind: "system", noticeKind: "follow", username: "bea", displayName: "Bea" }));
    internals.acceptChat(chat({ id: "ask", kind: "chat", plainText: "!ask water", username: "cara", displayName: "Cara" }));
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(runtime.snapshot().messages.map((message) => message.id)).toEqual(["follow", "ask"]);
    const log = (runtime as unknown as { log: { lines: string[] } }).log.lines.join("\n");
    expect(log).toContain("action chat skipped");
    expect(log).toContain("bot-stopped");
    expect(log).not.toContain("Thanks Ada");
    expect(calls.filter((call) => call.where.includes("chat/messages"))).toEqual([]);
  });

  it("acts on one cheer when IRC and EventSub describe the same bits", async () => {
    const { dir, runtime, internals } = desk();
    writeJson(dir, "actions.json", {
      version: 1,
      enabled: true,
      rules: [{
        id: "thanks",
        name: "Thanks",
        enabled: true,
        kinds: ["cheer"],
        steps: [{ id: "say", type: "chat", text: "Thanks {user}", platforms: ["twitch"] }],
      }],
    });
    const core = runtime as unknown as { cheerEvents: boolean; log: { lines: string[] } };
    core.cheerEvents = true;
    const bits = {
      kind: "system" as const,
      noticeKind: "cheer" as const,
      plainText: "hype",
      amount: "100 bits",
      username: "ada",
      displayName: "Ada",
      authorId: "7",
    };
    internals.acceptChat(chat({ id: "irc", ...bits, cheerVia: "irc" }));
    internals.acceptChat(chat({ id: "es", ...bits, cheerVia: "eventsub" }));
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(runtime.snapshot().messages.map((message) => message.id)).toEqual(["irc"]);
    expect(core.log.lines.filter((line) => line.includes("action chat skipped"))).toHaveLength(1);
    expect(core.log.lines.join("\n")).not.toContain("Thanks Ada");
  });

  it("sends an action sound to the alert overlay and refuses a file that is not audio", async () => {
    const { dir, runtime, internals, calls, types } = desk({ settings: { chatAlert: { outputDeviceId: "desk-speakers" } } });
    const server = (runtime as unknown as { server: { broadcast: (event: unknown, path?: string) => void } }).server;
    const frames: { event: unknown; path?: string }[] = [];
    const original = server.broadcast.bind(server);
    server.broadcast = (event, path) => {
      frames.push({ event, path });
      original(event, path);
    };
    const sound = path.join(dir, "hello.wav");
    fs.writeFileSync(sound, buildChimeWav());
    fs.writeFileSync(path.join(dir, "notes.wav"), "not audio");
    writeJson(dir, "actions.json", {
      version: 1,
      enabled: true,
      sound: { outputDeviceId: "headphones" },
      rules: [{
        id: "beep",
        name: "Beep",
        enabled: true,
        kinds: ["follow"],
        cooldownMs: 0,
        userCooldownMs: 0,
        steps: [{ id: "beep", type: "sound", path: sound }],
      }],
    });
    internals.acceptChat(chat({ id: "follow", kind: "system", noticeKind: "follow", username: "ada", displayName: "Ada" }));
    await until(() => frames.some((frame) => (frame.event as { type?: string }).type === "action-sound"), "action sound");
    const sounds = frames.filter((frame) => (frame.event as { type?: string }).type === "action-sound");
    expect(sounds).toHaveLength(1);
    expect(sounds[0]?.path).toBe("/ws/alerts");
    expect(sounds[0]?.event).toMatchObject({ type: "action-sound", volume: 0.7 });
    expect(JSON.stringify(sounds[0]?.event)).not.toContain(sound);
    expect(JSON.stringify(sounds[0]?.event)).not.toContain("headphones");
    expect(JSON.stringify(sounds[0]?.event)).not.toContain("desk-speakers");
    expect(runtime.snapshot().messages.map((message) => message.id)).toEqual(["follow"]);
    expect(runtime.snapshot().redeems.queue).toEqual({ current: null, pending: [] });
    expect(types()).not.toContain("chat-alert");
    expect(types()).not.toContain("action-sound");
    expect(calls.filter((call) => call.where.includes("chat/messages"))).toEqual([]);

    writeJson(dir, "actions.json", {
      version: 1,
      enabled: true,
      sound: { outputDeviceId: "headphones" },
      rules: [{
        id: "beep",
        name: "Beep",
        enabled: true,
        kinds: ["follow"],
        cooldownMs: 0,
        userCooldownMs: 0,
        steps: [{ id: "beep", type: "sound", path: path.join(dir, "notes.wav"), volume: 0.4 }],
      }],
    });
    internals.acceptChat(chat({ id: "follow-2", kind: "system", noticeKind: "follow", username: "bea", displayName: "Bea", authorId: "8" }));
    const deskLog = () => (runtime as unknown as { log: { lines: string[] } }).log.lines.join("\n");
    await until(() => deskLog().includes("not-audio"), "rejected sound");
    expect(frames.filter((frame) => (frame.event as { type?: string }).type === "action-sound")).toHaveLength(1);
    const log = deskLog();
    expect(log).toContain("not-audio");
    expect(log).not.toContain("notes.wav");
    expect(runtime.snapshot().redeems.queue).toEqual({ current: null, pending: [] });
  });

  it("shows an alert clip on the overlay without a file path and still publishes the text", async () => {
    const { dir, runtime, internals } = desk();
    const server = (runtime as unknown as { server: { broadcast: (event: unknown, path?: string) => void } }).server;
    const frames: { event: { type?: string; clip?: string; title?: string }; path?: string }[] = [];
    const original = server.broadcast.bind(server);
    server.broadcast = (event, path) => {
      frames.push({ event: event as { type?: string; clip?: string; title?: string }, path });
      original(event, path);
    };
    const image = path.join(dir, "hello.png");
    fs.writeFileSync(image, Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
    writeJson(dir, "actions.json", {
      version: 1,
      enabled: true,
      rules: [{
        id: "banner",
        name: "Banner",
        enabled: true,
        kinds: ["follow"],
        cooldownMs: 0,
        userCooldownMs: 0,
        steps: [{ id: "show", type: "alert", title: "Hello {user}", durationMs: 4000, path: image }],
      }],
    });
    internals.acceptChat(chat({ id: "follow", kind: "system", noticeKind: "follow", username: "ada", displayName: "Ada" }));
    await until(
      () => frames.some((frame) => frame.event.type === "overlay-alert") && frames.some((frame) => frame.event.type === "alert"),
      "alert clip",
    );
    const shown = frames.filter((frame) => frame.event.type === "overlay-alert");
    const text = frames.filter((frame) => frame.event.type === "alert");
    expect(shown).toHaveLength(1);
    expect(shown[0]?.path).toBe("/ws/alerts");
    expect(shown[0]?.event).toMatchObject({ media: "image", title: "Hello Ada", durationMs: 4000 });
    expect(shown[0]?.event.clip).toMatch(/^[a-f0-9]{32}$/);
    expect(JSON.stringify(shown[0]?.event)).not.toContain(image);
    expect(text).toHaveLength(1);
    expect(text[0]?.path).toBe("/ws/events");
    expect(JSON.stringify(text[0]?.event)).toContain("Hello Ada");
    expect(frames.filter((frame) => frame.event.type === "alert-play")).toEqual([]);
    expect(runtime.snapshot().redeems.queue).toEqual({ current: null, pending: [] });

    writeJson(dir, "actions.json", {
      version: 1,
      enabled: true,
      rules: [{
        id: "banner",
        name: "Banner",
        enabled: true,
        kinds: ["follow"],
        cooldownMs: 0,
        userCooldownMs: 0,
        steps: [{ id: "show", type: "alert", title: "Still here", durationMs: 4000, path: path.join(dir, "notes.png") }],
      }],
    });
    fs.writeFileSync(path.join(dir, "notes.png"), "not an image");
    internals.acceptChat(chat({ id: "follow-2", kind: "system", noticeKind: "follow", username: "bea", displayName: "Bea", authorId: "8" }));
    const deskLog = () => (runtime as unknown as { log: { lines: string[] } }).log.lines.join("\n");
    await until(() => deskLog().includes("not-media") && frames.filter((frame) => frame.event.type === "alert").length === 2, "rejected clip");
    expect(frames.filter((frame) => frame.event.type === "overlay-alert")).toHaveLength(1);
    expect(frames.filter((frame) => frame.event.type === "alert")).toHaveLength(2);
    const log = deskLog();
    expect(log).toContain("not-media");
    expect(log).not.toContain("notes.png");
  });

  it("publishes a sanitized stream event only while actions are enabled", async () => {
    const { dir, runtime, internals } = desk();
    const server = (runtime as unknown as { server: { broadcast: (event: unknown, path?: string) => void } }).server;
    const frames: { event: { type?: string }; path?: string }[] = [];
    const original = server.broadcast.bind(server);
    server.broadcast = (event, path) => {
      frames.push({ event: event as { type?: string }, path });
      original(event, path);
    };
    writeJson(dir, "actions.json", { version: 1, enabled: true, rules: [] });
    internals.acceptChat(chat({
      id: "follow",
      kind: "system",
      noticeKind: "follow",
      username: "ada",
      displayName: "Ada",
      plainText: "https://secret.example/a ada@example.com",
    }));
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    const published = frames.filter((frame) => frame.event.type === "stream-event");
    expect(published).toHaveLength(1);
    expect(published[0]?.path).toBe("/ws/events");
    const body = JSON.stringify(published[0]?.event);
    expect(body).not.toContain("secret.example");
    expect(body).not.toContain("ada@example.com");
    expect(frames.filter((frame) => frame.path === "/ws/alerts" && frame.event.type === "stream-event")).toEqual([]);
    expect(runtime.snapshot().redeems.queue).toEqual({ current: null, pending: [] });

    writeJson(dir, "actions.json", { version: 1, enabled: false, rules: [] });
    internals.acceptChat(chat({ id: "follow-2", kind: "system", noticeKind: "follow", username: "bea", displayName: "Bea", authorId: "8" }));
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    expect(frames.filter((frame) => frame.event.type === "stream-event")).toHaveLength(1);
  });

  it("keeps a private mod log, ignores repeats, and clears it when the log is switched off", async () => {
    const { runtime, internals, types } = desk();
    const action: ModAction = { id: "mod-1", platform: "twitch", channel: "examplechannel", timestamp: 1, action: "timeout", actor: "Mod", target: "Troll", durationSeconds: 60, reason: "", summary: "Mod timed out Troll." };
    internals.pushMod(action);
    internals.pushMod(action);
    expect(runtime.snapshot().modLog).toEqual([action]);
    const settings = runtime.snapshot().settings;
    await runtime.updateSettings({ feed: { ...settings.feed, modLog: false } });
    internals.pushMod({ ...action, id: "mod-2" });
    expect(runtime.snapshot().modLog).toEqual([]);
    expect(types()).toEqual(["mod-log", "mod-log-clear", "auth"]);
  });

  it("folds repeat warning reports, but logs a new warning after an acknowledgement", () => {
    const { runtime, internals } = desk();
    const warn: ModAction = {
      id: "mod-env-1",
      platform: "twitch",
      channel: "examplechannel",
      timestamp: 100_000,
      action: "warn",
      actor: "Mod",
      target: "Troll",
      durationSeconds: null,
      reason: "spam",
      summary: "Mod warned Troll. Reason: spam",
    };
    internals.pushMod(warn);
    // The same warning reported again, reason recased, folds into one entry.
    internals.pushMod({ ...warn, id: "mod-env-2", timestamp: 110_000, reason: " SPAM " });
    expect(runtime.snapshot().modLog).toEqual([warn]);
    // The viewer acknowledges; a fresh warning after that is a new entry.
    internals.pushMod({ ...warn, id: "mod-env-ack", timestamp: 115_000, reason: "", summary: "Troll acknowledged the warning from Mod." });
    internals.pushMod({ ...warn, id: "mod-env-3", timestamp: 120_000 });
    expect(runtime.snapshot().modLog.map((entry) => entry.id)).toEqual(["mod-env-1", "mod-env-ack", "mod-env-3"]);
  });

  it("toasts each distinct scope problem once, not just the first problem of the session", () => {
    const { events, internals } = desk();
    internals.noteScope("Log in again to grant the moderator read scopes.");
    internals.noteScope("Log in again to grant the moderator read scopes.");
    internals.noteScope("Log in again to grant the moderator read scopes.");
    internals.noteScope("Log in again to grant channel:read:goals.");
    const toasts = events.filter((event) => event.type === "toast");
    expect(toasts).toEqual([
      { seq: expect.any(Number), type: "toast", tone: "error", text: "Log in again to grant the moderator read scopes." },
      { seq: expect.any(Number), type: "toast", tone: "error", text: "Log in again to grant channel:read:goals." },
    ]);
  });
});

describe("desk actions push", () => {
  it("pushes the actions screen when a step runs and when the rate limit turns actions off", async () => {
    const { dir, events, internals } = desk();
    writeJson(dir, "actions.json", {
      version: 1,
      enabled: true,
      limits: { stepsPerMinute: 60, chatPerMinute: 1, queueCap: 20 },
      rules: [{
        id: "thanks",
        name: "Thanks",
        enabled: true,
        kinds: ["chat.command"],
        command: "thanks",
        cooldownMs: 0,
        userCooldownMs: 0,
        steps: [{ id: "say", type: "chat", text: "Hi {user}", platforms: ["twitch"] }],
      }],
    });
    internals.acceptChat(chat({ id: "c1", plainText: "!thanks", displayName: "Ada" }));
    await vi.waitFor(() => {
      expect(events.some((event) => event.type === "actions" && event.screen.log.some((line) => line.result === "bot-stopped"))).toBe(true);
    });
    const ran = events.filter((event) => event.type === "actions").at(-1);
    expect(ran?.screen.enabled).toBe(true);
    expect(ran?.screen.paused).toBe(false);
    internals.acceptChat(chat({ id: "c2", plainText: "!thanks", username: "bob", displayName: "Bob", authorId: "8" }));
    await vi.waitFor(() => {
      const last = events.filter((event) => event.type === "actions").at(-1);
      expect(last?.screen.paused).toBe(true);
      expect(last?.screen.enabled).toBe(false);
    });
  });
});

describe("desk snapshot secret storage", () => {
  it("says whether logins get the system key store", () => {
    const { runtime } = desk();
    // No cipher is installed under test, so the snapshot says so plainly.
    expect(runtime.snapshot().cipherAvailable).toBe(false);
    installSecretCipher({
      available: () => true,
      encrypt: (plain) => new TextEncoder().encode(plain),
      decrypt: (blob) => new TextDecoder().decode(blob),
    });
    try {
      expect(runtime.snapshot().cipherAvailable).toBe(true);
    } finally {
      installSecretCipher(null);
    }
    expect(runtime.snapshot().cipherAvailable).toBe(false);
  });
});

describe("desk settings and bot link", () => {
  it("rejects a bad setting and logs out when the Twitch client id changes", async () => {
    const { runtime, dir } = desk({ loggedIn: true, settings: { twitchClientId: "client1234567890" } });
    await expect(runtime.updateSettings({ twitchClientId: "bad id" })).rejects.toThrow("That client ID does not look like a Twitch client ID.");
    expect(runtime.snapshot().auth.loggedIn).toBe(true);
    await runtime.updateSettings({ twitchClientId: "other1234567890" });
    expect(runtime.snapshot().auth.loggedIn).toBe(false);
    expect(fs.existsSync(path.join(dir, "tokens.json"))).toBe(false);
  });

  it("validates the server link and talks to a server bot with the admin token", async () => {
    const { runtime } = desk();
    expect(runtime.botLink()).toEqual({ mode: "embedded", serverUrl: "", tokenSet: false });
    await expect(Promise.resolve().then(() => runtime.botState())).rejects.toThrow("The local bot is not running. Switch back to embedded mode.");
    await expect(runtime.saveBotLink({ mode: "server", serverUrl: "http://bot.example.com", adminToken: "t".repeat(20) })).rejects.toThrow(
      "The bot server URL must be https, except on localhost.",
    );
    await expect(runtime.saveBotLink({ mode: "server", serverUrl: "https://bot.example.com", adminToken: "short" })).rejects.toThrow(
      "The admin token needs at least 16 characters.",
    );
    const saved = await runtime.saveBotLink({ mode: "server", serverUrl: "https://bot.example.com/portal", adminToken: "t".repeat(20) });
    expect(saved).toEqual({ mode: "server", serverUrl: "https://bot.example.com", tokenSet: true });
    const remote = fetchRouter((request) => {
      if (request.headers.authorization !== `Bearer ${"t".repeat(20)}`) return json({ error: "Missing bot API key." }, 401);
      if (request.where === "bot.example.com/api/state")
        return json({
          connected: true,
          status: "Connecting to Twitch chat…",
          botLogin: "clericbot",
          channelLogin: "examplechannel",
          broadcasterId: "42",
          portalUrl: "https://bot.example.com/portal",
          redirectUri: "https://bot.example.com/portal/callback",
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
          youtubeRedirectUri: "https://bot.example.com/youtube/callback",
          googleClientId: "",
          googleClientSecretSet: false,
          googleClientFromEnv: false,
          youtubeApiPoll: false,
        });
      if (request.where === "bot.example.com/api/commands") return json({ error: "That command needs a name and a response." }, 500);
      return undefined;
    });
    vi.stubGlobal("fetch", remote.fetchImpl);
    await expect(runtime.botState()).resolves.toMatchObject({ connected: true, botLogin: "clericbot" });
    await expect(runtime.botSaveCommand({})).rejects.toThrow("That command needs a name and a response.");
    expect(bodyOf(remote.calls.find((call) => call.where === "bot.example.com/api/commands"))).toEqual({});
    vi.stubGlobal("fetch", (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch);
    await expect(runtime.botState()).rejects.toThrow("Can't reach the bot server at https://bot.example.com.");
    vi.stubGlobal("fetch", (async () => json({}, 401)) as typeof fetch);
    await expect(runtime.botState()).rejects.toThrow("The bot server rejected the admin token.");
    vi.stubGlobal("fetch", (async () => json({}, 502)) as typeof fetch);
    await expect(runtime.botState()).rejects.toThrow("The bot server returned HTTP 502.");
  });
});
