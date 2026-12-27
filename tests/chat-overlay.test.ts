import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { DeskHost } from "../src/main/desk-host";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import { Logger } from "../src/shared/logger";
import { buildChatOverlayPage } from "../src/main/chat/page";
import { overlayHelloMessage, overlayShouldReload } from "../src/main/redeems/overlay-page";
import { OverlayServer } from "../src/main/server";
import { SettingsStore } from "../src/main/settings";
import { flushDurableWrites } from "../src/shared/durable-write";
import {
  chatBoxRect,
  chatFlow,
  defaultChatOverlayFile,
  legacyChatBox,
  normalizeChatOverlayFile,
  normalizePreset,
  overlayAuthorIdentity,
  projectChatOverlay,
  resolvePreset,
  type ChatOverlayStyle,
} from "../src/shared/chat-overlay";
import type { ChatMessage } from "../src/shared/types";
import type { AppContext } from "../src/main/stages/types";
import { testAuth, testSigner, TEST_ROOT_SECRET } from "./helpers/overlay-auth";

const authSigner = testSigner();

const now = 1_700_000_000_000;

function message(patch: Partial<ChatMessage> & Pick<ChatMessage, "id" | "plainText">): ChatMessage {
  return {
    platform: "twitch",
    channel: "examplechannel",
    username: patch.username ?? "ace",
    displayName: patch.displayName ?? "Ace",
    color: "#bf94ff",
    badges: [{ kind: "sub", label: "SUB", detail: "3" }],
    segments: patch.segments ?? [{ type: "text", text: patch.plainText }],
    timestamp: now,
    kind: "chat",
    ...patch,
  };
}

describe("chat overlay renderer", () => {
  const style = defaultChatOverlayFile().presets[0] as ChatOverlayStyle;

  it("keeps emotes and badge images, and drops text badges, deleted, hidden, and command lines", () => {
    const lines = projectChatOverlay(
      [
        message({
          id: "emote",
          plainText: "hello Pog",
          badges: [{ kind: "sub", label: "SUB", detail: "41", set: "subscriber", version: "12" }],
          segments: [
            { type: "text", text: "hello " },
            { type: "emote", text: "Pog", url: "https://cdn.betterttv.net/emote/pog/2x", source: "bttv" },
            { type: "emote", text: "nope", url: "http://evil.example/x", source: "twitch" },
          ],
        }),
        message({ id: "gone", plainText: "deleted", deleted: true }),
        message({ id: "bot", username: "Nightbot", displayName: "Nightbot", plainText: "bot" }),
        message({ id: "cmd", plainText: "!play" }),
        message({
          id: "yt",
          platform: "youtube",
          username: "owner",
          displayName: "Owner",
          plainText: "hi",
          badges: [
            { kind: "owner", label: "OWNER" },
            { kind: "member", label: "MEMBER", imageUrl: "https://yt3.ggpht.com/member-badge" },
            { kind: "other", label: "X", imageUrl: "https://evil.example/badge.png" },
          ],
          color: "#ff8a4a",
        }),
      ],
      style,
      now,
      (badge) => (badge.set === "subscriber" && badge.version === "12" ? "https://static-cdn.jtvnw.net/badges/v1/sub/2" : badge.imageUrl ?? null),
    );
    expect(lines.map((line) => line.id)).toEqual(["emote", "yt"]);
    expect(lines[0]?.parts).toEqual([
      { type: "text", text: "hello " },
      { type: "emote", text: "Pog", url: "https://cdn.betterttv.net/emote/pog/2x", source: "bttv" },
      { type: "text", text: "nope" },
    ]);
    expect(lines[0]?.badges).toEqual([{ url: "https://static-cdn.jtvnw.net/badges/v1/sub/2" }]);
    expect(JSON.stringify(lines[0])).not.toContain("SUB");
    expect(lines[0]?.nameColor).toBe("#bf94ff");
    expect(lines[1]?.badges).toEqual([{ url: "https://yt3.ggpht.com/member-badge" }]);
  });

  it("honours presets, direction, lifetime, and a custom hidden name", () => {
    const file = defaultChatOverlayFile();
    expect(resolvePreset(file, "vertical").widthPercent).toBe(78);
    expect(resolvePreset(file, "vertical").box.preset).toBe("left-column");
    expect(chatBoxRect(resolvePreset(file, "default").box)).toEqual({ left: 1632, top: 0, width: 288, height: 1080 });
    expect(chatBoxRect(resolvePreset(file, "default").box, { width: 3840, height: 2160 })).toEqual({
      left: 3264, top: 0, width: 576, height: 2160,
    });
    expect(chatBoxRect(resolvePreset(file, "default").box, { width: 854, height: 480 })).toEqual({
      left: 726, top: 0, width: 128, height: 480,
    });
    expect(legacyChatBox(32, "left").preset).toBe("left-column");
    expect(chatBoxRect(legacyChatBox(32, "right")).left).toBeGreaterThan(1000);
    expect(chatBoxRect({ preset: "custom", sizePercent: 15, marginPercent: 0, x: 85, y: 0, width: 15, height: 100, unit: "percent" })).toEqual({
      left: 1632,
      top: 0,
      width: 288,
      height: 1080,
    });
    expect(resolvePreset(file, "missing").id).toBe("default");
    expect(resolvePreset(file, "../vertical").id).toBe("vertical");

    const bottom = projectChatOverlay(
      [message({ id: "a", plainText: "a" }), message({ id: "b", plainText: "b" })],
      { ...style, maxMessages: 1 },
      now,
    );
    expect(bottom.map((line) => line.id)).toEqual(["b"]);

    const top = projectChatOverlay(
      [message({ id: "a", plainText: "a" }), message({ id: "b", plainText: "b" })],
      { ...style, direction: "top", hideCommands: false, hiddenUsers: [] },
      now,
    );
    expect(top.map((line) => line.id)).toEqual(["b", "a"]);

    const fillDown = projectChatOverlay(
      [message({ id: "a", plainText: "a" }), message({ id: "b", plainText: "b" }), message({ id: "c", plainText: "c" })],
      { ...style, direction: "down", maxMessages: 2, hideCommands: false, hiddenUsers: [] },
      now,
    );
    expect(fillDown.map((line) => line.id)).toEqual(["b", "c"]);
    expect(chatFlow("bottom")).toEqual({ reverse: false, anchor: "end", scrollToEnd: false });
    expect(chatFlow("down")).toEqual({ reverse: false, anchor: "start", scrollToEnd: true });
    expect(chatFlow("top")).toEqual({ reverse: true, anchor: "start", scrollToEnd: false });

    const fading = projectChatOverlay(
      [message({ id: "old", plainText: "old", timestamp: now - 19_500 })],
      { ...style, lifetimeSeconds: 20, hiddenUsers: [] },
      now,
    );
    expect(fading[0]?.opacity).toBeLessThan(1);
    expect(fading[0]?.opacity).toBeGreaterThan(0);
    const expired = projectChatOverlay(
      [message({ id: "old", plainText: "old", timestamp: now - 20_000 })],
      { ...style, lifetimeSeconds: 20, hiddenUsers: [] },
      now,
    );
    expect(expired).toEqual([]);

    const named = projectChatOverlay(
      [message({ id: "tts", username: "exampletts", displayName: "ExampleTTS", plainText: "spoken" })],
      { ...style, hiddenUsers: ["exampletts"] },
      now,
    );
    expect(named).toEqual([]);

    const customName = projectChatOverlay([message({ id: "n", plainText: "hi" })], { ...style, useAuthorColor: false, nameColor: "#112233" }, now);
    expect(customName[0]?.nameColor).toBe("#112233");
    const noBadges = projectChatOverlay([message({ id: "n", plainText: "hi" })], { ...style, showBadges: false }, now);
    expect(noBadges[0]?.badges).toEqual([]);
  });

  it("matches hidden users with or without a leading @, in any case", () => {
    const hidden = { ...style, hideCommands: false, hiddenUsers: ["@JayConquers250"] };
    const lines = [
      message({ id: "at-name", platform: "youtube", username: "@JayConquers250", displayName: "@JayConquers250", plainText: "from the handle" }),
      message({ id: "bare-name", platform: "youtube", username: "jayconquers250", displayName: "Jay Conquers", plainText: "stored without the sign" }),
      message({ id: "display-at", platform: "youtube", username: "channel", displayName: "@@JayConquers250", plainText: "display handle" }),
      message({ id: "viewer", platform: "youtube", username: "ada", displayName: "Ada", plainText: "still here" }),
    ];
    const projected = projectChatOverlay(lines, hidden, now);
    expect(projected.map((line) => line.id)).toEqual(["viewer"]);
    expect(lines.map((line) => line.id)).toEqual(["at-name", "bare-name", "display-at", "viewer"]);

    const saved = normalizePreset({ id: "default", hiddenUsers: ["@JayConquers250", "jayconquers250", "  @NightBot  "] });
    expect(saved?.hiddenUsers).toEqual(["jayconquers250", "nightbot"]);
  });

  it("hides the broadcaster on the overlay and leaves older presets off", () => {
    const channelId = "UC1234567890123456789012";
    const identity = overlayAuthorIdentity({
      twitchUserId: "4242",
      youtubeChannelId: channelId,
      youtubeAccountChannelId: ` ${channelId} `,
      extraIds: ["4242"],
    });
    expect(identity.ids).toEqual(["4242", channelId]);
    expect(normalizeChatOverlayFile({ presets: [{ id: "default", name: "Main" }] }).presets[0]?.hideOwnMessages).toBe(false);
    expect(defaultChatOverlayFile().presets.every((preset) => preset.hideOwnMessages === false)).toBe(true);

    const own = [
      message({
        id: "twitch-badge",
        username: "brandnew",
        displayName: "Brand New",
        authorId: "9999",
        plainText: "renamed host",
        badges: [{ kind: "broadcaster", label: "HOST", set: "broadcaster", version: "1" }],
      }),
      message({
        id: "twitch-account",
        username: "brandnew",
        displayName: "Brand New",
        authorId: "4242",
        plainText: "bot post as the channel",
        badges: [],
      }),
      message({
        id: "youtube-badge",
        platform: "youtube",
        username: "New Handle",
        displayName: "New Handle",
        authorId: "UCsomeoneelse000000000000",
        plainText: "owner after a rename",
        badges: [{ kind: "owner", label: "OWNER" }],
      }),
      message({
        id: "youtube-account",
        platform: "youtube",
        username: "New Handle",
        displayName: "New Handle",
        authorId: channelId,
        plainText: "posted as the channel",
        badges: [],
      }),
      message({
        id: "old-name",
        username: "oldhandle",
        displayName: "Old Handle",
        authorId: "77",
        plainText: "someone else took the old name",
        badges: [],
      }),
    ];
    const open = projectChatOverlay(own, { ...style, hideCommands: false, hiddenUsers: [] }, now, undefined, undefined, identity);
    expect(open.map((line) => line.id)).toEqual(["twitch-badge", "twitch-account", "youtube-badge", "youtube-account", "old-name"]);

    const hidden = projectChatOverlay(own, { ...style, hideCommands: false, hiddenUsers: [], hideOwnMessages: true }, now, undefined, undefined, identity);
    expect(hidden.map((line) => line.id)).toEqual(["old-name"]);
    expect(own.map((line) => line.plainText)).toEqual([
      "renamed host",
      "bot post as the channel",
      "owner after a rename",
      "posted as the channel",
      "someone else took the old name",
    ]);
  });
});

describe("chat overlay page handshake", () => {
  it("bakes the build hash and reloads when the server hash differs", () => {
    const page = buildChatOverlayPage("0.3.0");
    expect(page.html).toContain(`const OVERLAY_HASH = "${page.hash}"`);
    expect(page.html).toContain('const OVERLAY_VERSION = "0.3.0"');
    expect(page.html).toContain("no-store");
    expect(page.html).toContain("/ws/overlay-chat");
    expect(page.html).toContain("location.reload");
    expect(overlayShouldReload(page.hash, overlayHelloMessage("0.3.0", page.hash))).toBe(false);
    expect(overlayShouldReload(page.hash, overlayHelloMessage("0.3.0", "stale-page"))).toBe(true);
  });
});

describe("chat overlay socket", () => {
  const dirs: string[] = [];
  const servers: OverlayServer[] = [];
  const engines: ChatOverlayEngine[] = [];

  afterEach(async () => {
    for (const engine of engines) await engine.stop();
    engines.length = 0;
    for (const server of servers) await server.stop();
    servers.length = 0;
    // Settings history writes are fire-and-forget by design; drain them
    // before removing the sandbox dirs, or a write still in flight loses
    // its temp file to the removal and fails (seen in a coverage run).
    await flushDurableWrites();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("serves the page with no-store and pushes a filtered frame", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-chat-"));
    dirs.push(dir);
    const bus = new ChatBus();
    const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const engine = new ChatOverlayEngine(fakeContext(dir, bus, server));
    engines.push(engine);
    await engine.start();

    const page = await fetch(`http://127.0.0.1:${port}/overlay/chat?key=${TEST_ROOT_SECRET}`);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain(engine.overlayHash);

    bus.push(message({ id: "live", plainText: "on stream", timestamp: Date.now() }));
    bus.push(message({ id: "bot", username: "nightbot", displayName: "Nightbot", plainText: "nope", timestamp: Date.now() }));
    bus.delete("live");

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/overlay-chat?preset=vertical&ticket=${authSigner.mintSocketTicket("chat", { preset: "vertical" })}`);
    const frames: { type?: string; overlayHash?: string; lines?: { id: string }[]; style?: { id: string } }[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("overlay socket timed out")), 4000);
      ws.addEventListener("message", (event) => {
        frames.push(JSON.parse(String(event.data)) as { type?: string; lines?: { id: string }[]; style?: { id: string } });
        const frame = frames.find((item) => item.type === "chat-frame" && item.style?.id === "vertical");
        if (frame && !frame.lines?.some((line) => line.id === "live" || line.id === "bot")) {
          clearTimeout(timer);
          resolve();
        }
      });
      ws.addEventListener("error", () => reject(new Error("overlay socket failed")));
    });
    expect(frames.some((frame) => frame.type === "hello" && frame.overlayHash === engine.overlayHash)).toBe(true);
    ws.close();
  });

  it("drops @ handles and the broadcaster from the overlay socket while the chat bus keeps them", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-hide-"));
    dirs.push(dir);
    const bus = new ChatBus();
    const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const ctx = fakeContext(dir, bus, server);
    const channelId = "UC1234567890123456789012";
    ctx.auth = {
      state: () => ({
        loggedIn: true,
        login: "brandnew",
        userId: "4242",
        scopes: [],
        missingScopes: [],
        clientIdSet: true,
      }),
    } as unknown as AppContext["auth"];
    await ctx.settings.update({
      youtubeChannelId: channelId,
      platforms: { confirmed: true, enabled: ["twitch", "youtube"], kickAcknowledged: false },
    });
    const engine = new ChatOverlayEngine(ctx);
    engines.push(engine);
    await engine.start();
    await engine.savePreset({ id: "default", hideCommands: false, hideOwnMessages: true, hiddenUsers: ["@JayConquers250"] });

    bus.push(message({ id: "viewer", plainText: "hello", timestamp: Date.now() }));
    bus.push(message({
      id: "handle",
      platform: "youtube",
      username: "@JayConquers250",
      displayName: "@JayConquers250",
      plainText: "hidden handle",
      timestamp: Date.now(),
    }));
    bus.push(message({
      id: "host",
      username: "brandnew",
      displayName: "Brand New",
      authorId: "9999",
      plainText: "renamed host",
      badges: [{ kind: "broadcaster", label: "HOST", set: "broadcaster", version: "1" }],
      timestamp: Date.now(),
    }));
    bus.push(message({
      id: "bot",
      username: "brandnew",
      displayName: "Brand New",
      authorId: "4242",
      plainText: "channel bot",
      badges: [],
      timestamp: Date.now(),
    }));
    bus.push(message({
      id: "owner",
      platform: "youtube",
      username: "New Handle",
      displayName: "New Handle",
      authorId: "UCsomeoneelse000000000000",
      plainText: "owner line",
      badges: [{ kind: "owner", label: "OWNER" }],
      timestamp: Date.now(),
    }));
    bus.push(message({
      id: "channel",
      platform: "youtube",
      username: "New Handle",
      displayName: "New Handle",
      authorId: channelId,
      plainText: "channel line",
      badges: [],
      timestamp: Date.now(),
    }));

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/overlay-chat?preset=default&ticket=${authSigner.mintSocketTicket("chat", { preset: "default" })}`);
    const frames: { type?: string; lines?: { id: string }[] }[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("overlay socket timed out")), 4000);
      ws.addEventListener("message", (event) => {
        frames.push(JSON.parse(String(event.data)) as { type?: string; lines?: { id: string }[] });
        const frame = frames.find((item) => item.type === "chat-frame" && item.lines?.some((line) => line.id === "viewer"));
        if (!frame) return;
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener("error", () => reject(new Error("overlay socket failed")));
    });
    const frame = frames.find((item) => item.type === "chat-frame" && item.lines?.some((line) => line.id === "viewer"));
    expect(frame?.lines?.map((line) => line.id)).toEqual(["viewer"]);
    expect(bus.messages.map((item) => item.id)).toEqual(["viewer", "handle", "host", "bot", "owner", "channel"]);
    ws.close();
  });

  it("serves a custom speech card and tells a new overlay the neutral plate is the default", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-card-"));
    dirs.push(dir);
    const png = path.join(dir, "card.png");
    fs.writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
    const bus = new ChatBus();
    const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const engine = new ChatOverlayEngine(fakeContext(dir, bus, server));
    engines.push(engine);
    await engine.start();

    const missing = await fetch(`http://127.0.0.1:${port}/overlay/tts-card`);
    expect(missing.status).toBe(404);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/tts?ticket=${authSigner.mintSocketTicket("tts")}`);
    const frames: { type?: string; legacy?: boolean; image?: boolean; volume?: number; plate?: boolean; show?: boolean; badge?: boolean; progress?: boolean; plateFill?: string; motion?: boolean }[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("speech socket timed out")), 4000);
      ws.addEventListener("message", (event) => {
        frames.push(JSON.parse(String(event.data)) as { type?: string; legacy?: boolean; plate?: boolean; show?: boolean; badge?: boolean; progress?: boolean });
        const card = frames.some((frame) => frame.type === "tts-card" && frame.legacy === false && frame.plate === true && frame.show === true && frame.badge === true && frame.progress === true && frame.motion === true);
        const level = frames.some((frame) => frame.type === "tts-volume" && frame.volume === 1);
        if (card && level) {
          clearTimeout(timer);
          resolve();
        }
      });
      ws.addEventListener("error", () => reject(new Error("speech socket failed")));
    });
    const pendingCard = engine.saveTts({ cardPlateFill: "#112233" });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("speech card update timed out")), 4000);
      const seen = () => frames.some((frame) => frame.type === "tts-card" && frame.plateFill === "#112233");
      const onMessage = (event: { data: unknown }) => {
        frames.push(JSON.parse(String(event.data)) as { type?: string; plateFill?: string });
        if (!seen()) return;
        clearTimeout(timer);
        ws.removeEventListener("message", onMessage);
        resolve();
      };
      ws.addEventListener("message", onMessage);
      if (seen()) {
        clearTimeout(timer);
        ws.removeEventListener("message", onMessage);
        resolve();
      }
    });
    await pendingCard;
    expect(frames.some((frame) => frame.type === "tts-volume" && frame.volume === 1)).toBe(true);
    ws.close();

    await engine.saveTts({ mode: "builtin", cardImagePath: png, cardX: 40, cardY: 12 });
    const image = await fetch(`http://127.0.0.1:${port}/overlay/tts-card`);
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("cache-control")).toBe("no-store");
    expect(Buffer.from(await image.arrayBuffer()).byteLength).toBeGreaterThan(8);
    await engine.saveTts({ cardImagePath: path.join(dir, "notes.txt") });
    expect((await fetch(`http://127.0.0.1:${port}/overlay/tts-card`)).status).toBe(404);
    expect(engine.readTts().piperBin).toBe("");
    const fontFile = path.join(dir, "card.ttf");
    fs.writeFileSync(fontFile, tinyFont("Card Face"));
    await engine.saveTts({ piperBin: "/opt/piper/piper", modelPath: "/voices/a.onnx", speakerName: "Calm", cardFontPath: fontFile });
    const fontId = engine.readTts().cardFontId;
    expect(fontId).toMatch(/^[a-f0-9]{32}$/);
    const served = await fetch(`http://127.0.0.1:${port}/overlay/font/${fontId}`);
    expect(served.status).toBe(200);
    expect(served.headers.get("cache-control")).toBe("no-store");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await served.arrayBuffer()).equals(fs.readFileSync(fontFile))).toBe(true);
    expect((await fetch(`http://127.0.0.1:${port}/overlay/font/../secrets`)).status).toBe(404);
    const catalog = await (await fetch(`http://127.0.0.1:${port}/overlay/fonts`)).json() as { fonts: { id: string; path?: string }[] };
    expect(catalog.fonts.map((font) => font.id)).toContain(fontId);
    expect(JSON.stringify(catalog)).not.toContain(fontFile);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "tts.json"), "utf8")).cardFontPath).toBeUndefined();
    await engine.saveTts({
      mode: "builtin",
      piperBin: undefined,
      modelPath: undefined,
      speakerName: undefined,
      cardFontId: undefined,
      cardImagePath: undefined,
    });
    expect(engine.readTts().piperBin).toBe("/opt/piper/piper");
    expect(engine.readTts().modelPath).toBe("/voices/a.onnx");
    expect(engine.readTts().speakerName).toBe("Calm");
    expect(engine.readTts().cardFontId).toBe(fontId);
    await engine.saveTts({ cardFontPath: path.join(dir, "missing.ttf") });
    expect(engine.readTts().cardFontId).toBe("");
    await engine.saveTts({ cardFontId: fontId });
    expect(engine.readTts().cardFontId).toBe(fontId);
    await engine.saveTts({ cardFontId: "" });
    expect(engine.readTts().cardFontId).toBe("");
    expect(engine.readTts().piperBin).toBe("/opt/piper/piper");
    expect(engine.readTts().cardX).toBe(40);
    expect(engine.readTts().cardPlateFill).toBe("#112233");
    expect(engine.readTts().piperBin).toBe("/opt/piper/piper");
    expect(engine.readTts().modelPath).toBe("/voices/a.onnx");
    expect(engine.readTts().speakerName).toBe("Calm");
  });
});

function tinyFont(family: string): Buffer {
  const text = Buffer.from(family, "utf16le");
  for (let index = 0; index + 1 < text.length; index += 2) text.writeUInt16BE(text.readUInt16LE(index), index);
  const name = Buffer.alloc(18 + text.length);
  name.writeUInt16BE(1, 2);
  name.writeUInt16BE(18, 4);
  name.writeUInt16BE(3, 6);
  name.writeUInt16BE(1, 8);
  name.writeUInt16BE(0x0409, 10);
  name.writeUInt16BE(1, 12);
  name.writeUInt16BE(text.length, 14);
  text.copy(name, 18);
  const file = Buffer.alloc(28 + name.length);
  file[1] = 1;
  file.writeUInt16BE(1, 4);
  file.writeUInt16BE(16, 6);
  file.write("name", 12, "ascii");
  file.writeUInt32BE(28, 20);
  file.writeUInt32BE(name.length, 24);
  name.copy(file, 28);
  return file;
}

function fakeContext(dir: string, chat: ChatBus, server: OverlayServer): AppContext {
  return {
    host: new DeskHost(),
    log: new Logger(null),
    settings: new SettingsStore(dir),
    tokens: {} as AppContext["tokens"],
    chat,
    server,
    helix: {} as AppContext["helix"],
    auth: {} as AppContext["auth"],
    emit: () => {},
    version: "0.3.2",
    badgeImage: () => null,
  };
}
