import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { buildChatOverlayPage } from "../src/main/chat/page";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { OverlayLayouts, readOverlayLayout } from "../src/main/overlay-layout";
import { buildCombinedOverlay, buildLayoutShell, buildTtsOverlayPage, layoutShellScript } from "../src/main/redeems/combined-overlay";
import { buildAlertsPage, overlayShouldReload } from "../src/main/redeems/overlay-page";
import { applyPageTickets } from "../src/main/overlay-documents";
import { OverlayServer } from "../src/main/server";
import { SettingsStore } from "../src/main/settings";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import type { AppContext } from "../src/main/stages/types";
import { chatBoxRect, customChatBox, defaultPreset, legacyChatBox, normalizeChatOverlayFile } from "../src/shared/chat-overlay";
import { ConfigGuard } from "../src/shared/config-guard";
import {
  buildAdoptedLayout,
  cardPercentsFromSpeech,
  layoutFrame,
  layoutMessage,
  resolveLayout,
  speechTransformFromCard,
} from "../src/shared/overlay-layout";
import { normalizeBuiltinTts } from "../src/shared/tts-builtin";
import { tempDir } from "./helpers/tmp";
import { testAuth, testSigner, TEST_ROOT_SECRET, stripPageTickets } from "./helpers/overlay-auth";

const authSigner = testSigner();

const VERSION = "0.18.0";
const servedPage = (html: string): string => applyPageTickets(html, {});

/** Fetch a document route keyed, and normalize its inline ticket set for structural comparison. */
async function page(port: number, path: string): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}${path}${path.includes("?") ? "&" : "?"}key=${TEST_ROOT_SECRET}`);
  return stripPageTickets(await res.text());
}

describe("adopted layout geometry", () => {
  it("places chat from the preset box, locks alerts to the canvas, and matches the speech card percents", () => {
    const rect = chatBoxRect(defaultPreset().box);
    expect(rect).toEqual({ left: 1632, top: 0, width: 288, height: 1080 });
    expect(chatBoxRect(customChatBox(rect))).toEqual(rect);
    const speech = speechTransformFromCard({ cardX: 50, cardY: 8, cardWidth: 70 });
    expect(speech).toEqual({ x: 288, y: 86, width: 1344, height: 160, rotation: 0 });
    expect(cardPercentsFromSpeech(speech)).toEqual({ cardX: 50, cardY: 8, cardWidth: 70 });

    const file = buildAdoptedLayout({
      presetId: "default",
      chatRect: rect,
      cardX: 50,
      cardY: 8,
      cardWidth: 70,
      ids: {
        chat: "11111111-1111-4111-8111-111111111111",
        alerts: "22222222-2222-4222-8222-222222222222",
        speech: "33333333-3333-4333-8333-333333333333",
      },
    });
    expect(file.layouts).toHaveLength(1);
    expect(file.layouts[0]?.widgets).toEqual([]);
    expect(file.sharedWidgets.map((widget) => widget.type).sort()).toEqual([
      "builtin.alerts",
      "builtin.chat",
      "builtin.speech",
    ]);
    const resolved = resolveLayout(file, file.activeId);
    const chat = resolved?.widgets.find((widget) => widget.type === "builtin.chat");
    const alerts = resolved?.widgets.find((widget) => widget.type === "builtin.alerts");
    const spoken = resolved?.widgets.find((widget) => widget.type === "builtin.speech");
    expect(chat?.transform).toEqual({ x: 1632, y: 0, width: 288, height: 1080, rotation: 0 });
    expect(chat?.settings.presetId).toBe("default");
    expect(chat?.shared).toBe(true);
    expect(alerts?.transform).toEqual({ x: 0, y: 0, width: 1920, height: 1080, rotation: 0 });
    expect(alerts?.locked).toBe(true);
    expect(spoken?.hidden).toBe(false);
    expect(spoken?.transform).toEqual(speech);
    const frame = layoutFrame(file);
    expect(new TextEncoder().encode(JSON.stringify(frame)).length).toBeLessThan(256 * 1024);
    expect(JSON.stringify(frame)).not.toContain("password");
    expect(JSON.stringify(frame)).not.toContain("alert-play");
    expect(JSON.stringify(frame)).not.toContain("tts-show");
    expect(overlayShouldReload("abc", frame)).toBe(false);
    const script = layoutShellScript("/ws/layout", frame);
    expect(script).not.toContain("alert-play");
    expect(script).not.toContain("tts-show");
    expect(script).not.toContain(".play(");
    expect(script).toContain("refuseLayoutSocket");
    expect(script).not.toContain("overlayHash");
  });
});

describe("layout shell", () => {
  const dirs: string[] = [];
  const servers: OverlayServer[] = [];
  const engines: ChatOverlayEngine[] = [];

  afterEach(async () => {
    for (const engine of engines) await engine.stop();
    engines.length = 0;
    for (const server of servers) await server.stop();
    servers.length = 0;
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("keeps the old combined page when overlay-layout.json is absent", async () => {
    const started = await start();
    const vertical = await page(started.port, "/overlay?preset=vertical");
    const legacy = servedPage(buildCombinedOverlay({
      alertsHtml: servedPage(buildAlertsPage(VERSION).html),
      chatHtml: servedPage(buildChatOverlayPage(VERSION).html),
      layer: "both",
      preset: "vertical",
    }));
    expect(vertical).toBe(legacy);
    expect(vertical).not.toContain("/ws/layout");
    expect(await page(started.port, "/overlay/chat")).toBe(servedPage(buildChatOverlayPage(VERSION).html));
    expect(await page(started.port, "/overlay?layer=chat")).toBe(servedPage(buildChatOverlayPage(VERSION).html));
    expect(await page(started.port, "/overlay?layer=alerts")).toBe(servedPage(buildAlertsPage(VERSION).html));
    expect(fs.existsSync(path.join(started.dir, "overlay-layout.json"))).toBe(false);
  });

  it("serves the shell only for the combined page, moves widgets without a second copy of the audio, and writes the legacy files", async () => {
    const started = await start();
    const { engine, port, dir } = started;
    const adopted = await engine.adoptOverlayLayout("default");
    const resolved = resolveLayout(adopted, adopted.activeId);
    expect(resolved?.widgets.find((widget) => widget.type === "builtin.chat")?.transform).toEqual({
      x: 1632, y: 0, width: 288, height: 1080, rotation: 0,
    });

    const shell = await page(port, "/overlay?preset=vertical");
    const legacy = buildCombinedOverlay({
      alertsHtml: servedPage(buildAlertsPage(VERSION).html),
      chatHtml: servedPage(buildChatOverlayPage(VERSION).html),
      layer: "both",
      preset: "vertical",
    });
    expect(shell).not.toBe(legacy);
    expect(shell).toContain('src="/overlay/chat?fit=widget&preset=default"');
    expect(shell).not.toContain("preset=vertical");
    expect(shell).toContain("translate3d(1632px,0px,0)");
    expect(shell).toContain("/ws/layout");
    const shellCounts = counts(shell);
    const legacyCounts = counts(legacy);
    expect(shellCounts.audio).toBe(legacyCounts.audio + 1);
    expect(shell).toContain('el.id = "widget-sound"');
    expect({ ...shellCounts, audio: legacyCounts.audio }).toEqual(legacyCounts);
    expect(shell.match(/\/ws\/layout/g)).toHaveLength(1);
    expect(shell.match(/<iframe/g)).toHaveLength(1);
    expect(shell).not.toContain('src="/overlay/alerts"');
    expect(shell).not.toContain('src="/overlay?');
    expect(shell).toContain("window.__layoutSpeechFrame = true");
    const message = layoutMessage(adopted, adopted.activeId);
    expect(message).not.toBeNull();
    if (message) {
      const hosted = buildLayoutShell({ alertsHtml: servedPage(buildAlertsPage(VERSION).html), message });
      expect(hosted).toContain('id="speech-frame"');
      expect(hosted).toContain('getElementById("sc-alert-faces")');
      expect(hosted).toContain('getElementById("sc-layout-faces")');
      expect(hosted).toContain('getElementById("sc-tts-faces")');
    }

    expect(await page(port, "/overlay/chat")).toBe(servedPage(buildChatOverlayPage(VERSION).html));
    expect(await page(port, "/overlay?layer=chat")).toBe(servedPage(buildChatOverlayPage(VERSION).html));
    expect(await page(port, "/overlay?layer=alerts")).toBe(servedPage(buildAlertsPage(VERSION).html));
    expect(await page(port, "/overlay?layer=tts")).toBe(servedPage(buildTtsOverlayPage("")));
    expect(servedPage(buildChatOverlayPage(VERSION).html)).toContain('get("fit") === "widget"');
    expect(servedPage(buildChatOverlayPage(VERSION).html)).toContain('log.style.left = rect.left + "px"');

    expect(await rawUpgrade(port, "/ws/nope")).toBe(404);
    const layoutSocket = new WebSocket(`ws://127.0.0.1:${port}/ws/layout?ticket=${authSigner.mintSocketTicket("layout")}`);
    const layoutFrames: { type?: string; layout?: { widgets?: { type?: string; transform?: { x?: number } }[] } }[] = [];
    const ttsSocket = new WebSocket(`ws://127.0.0.1:${port}/ws/tts?ticket=${authSigner.mintSocketTicket("tts")}`);
    const ttsFrames: { type?: string }[] = [];
    layoutSocket.addEventListener("message", (event) => {
      layoutFrames.push(JSON.parse(String(event.data)) as { type?: string });
    });
    ttsSocket.addEventListener("message", (event) => {
      ttsFrames.push(JSON.parse(String(event.data)) as { type?: string });
    });
    await opened(layoutSocket);
    await opened(ttsSocket);
    await waitFor(() => layoutFrames.length >= 1 && ttsFrames.some((frame) => frame.type === "tts-card"));
    expect(layoutFrames.every((frame) => frame.type === "layout" || frame.type === "audio-owner" || frame.type === "live-text")).toBe(true);
    expect(layoutFrames.some((frame) => frame.type === "live-text")).toBe(true);
    expect(JSON.stringify(layoutFrames)).not.toContain("alert-play");
    expect(JSON.stringify(layoutFrames)).not.toContain("tts-show");
    expect(JSON.stringify(layoutFrames)).not.toContain("overlayHash");
    expect(JSON.stringify(ttsFrames)).not.toContain("tts-show");

    const preset = engine.file().presets[0];
    expect(preset).toBeTruthy();
    if (preset) {
      await engine.savePreset({
        ...preset,
        box: { preset: "left-column", sizePercent: 30, marginPercent: 0, x: 0, y: 0, width: 30, height: 100, unit: "percent" },
      });
    }
    const afterForm = readOverlayLayout(dir, started.guard);
    expect(afterForm.status).toBe("ready");
    if (afterForm.status === "ready") {
      const chat = resolveLayout(afterForm.file, afterForm.file.activeId)?.widgets.find((widget) => widget.type === "builtin.chat");
      expect(chat?.transform).toMatchObject({ x: 0, y: 0, width: 576, height: 1080, rotation: 0 });
    }
    expect(JSON.parse(fs.readFileSync(path.join(dir, "chat-overlay.json"), "utf8")).presets[0].box.preset).toBe("left-column");

    await engine.saveTts({ cardX: 30 });
    const afterSpeech = readOverlayLayout(dir, started.guard);
    if (afterSpeech.status === "ready") {
      const spoken = resolveLayout(afterSpeech.file, afterSpeech.file.activeId)?.widgets.find((widget) => widget.type === "builtin.speech");
      expect(spoken?.transform).toEqual(speechTransformFromCard({
        cardX: 30,
        cardY: 8,
        cardWidth: 70,
        height: spoken?.transform.height,
      }));
    }
    expect(ttsFrames.some((frame) => frame.type === "tts-show")).toBe(false);

    const layoutsBeforeMove = layoutFrames.length;
    await engine.moveChatWidget({ x: 40, y: 20, width: 500, height: 700, rotation: 0 });
    await waitFor(() => layoutFrames.length > layoutsBeforeMove);
    const chatFile = JSON.parse(fs.readFileSync(path.join(dir, "chat-overlay.json"), "utf8")) as {
      presets: { id: string; box: { preset: string; unit: string; x: number; y: number; width: number; height: number } }[];
    };
    const box = chatFile.presets.find((item) => item.id === "default")?.box;
    expect(box).toMatchObject({ preset: "custom", unit: "px", x: 40, y: 20, width: 500, height: 700 });
    const onDisk = readOverlayLayout(dir, started.guard);
    expect(onDisk.status).toBe("ready");
    if (onDisk.status === "ready") {
      const shared = onDisk.file.sharedWidgets.find((widget) => widget.type === "builtin.chat");
      expect(shared?.transform).toMatchObject({ x: 1632, y: 0, width: 288, height: 1080 });
      const override = onDisk.file.layouts[0]?.overrides.find((item) => item.id === shared?.id);
      expect(override?.transform).toMatchObject({ x: 40, y: 20, width: 500, height: 700 });
      const moved = resolveLayout(onDisk.file, onDisk.file.activeId);
      expect(moved?.widgets.find((widget) => widget.type === "builtin.chat")?.transform).toMatchObject({
        x: 40, y: 20, width: 500, height: 700,
      });
    }

    const cardsBeforeMove = ttsFrames.filter((frame) => frame.type === "tts-card").length;
    await engine.moveSpeechWidget({ x: 100, y: 108, width: 960, height: 200, rotation: 0 });
    const tts = JSON.parse(fs.readFileSync(path.join(dir, "tts.json"), "utf8")) as { cardX: number; cardY: number; cardWidth: number };
    expect(tts).toMatchObject(cardPercentsFromSpeech({ x: 100, y: 108, width: 960, height: 200, rotation: 0 }));
    await waitFor(() => ttsFrames.filter((frame) => frame.type === "tts-card").length > cardsBeforeMove);
    expect(ttsFrames.some((frame) => frame.type === "tts-show")).toBe(false);
    expect(layoutFrames.every((frame) => frame.type === "layout" || frame.type === "audio-owner" || frame.type === "live-text")).toBe(true);

    const beforeSecond = fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8");
    await expect(engine.adoptOverlayLayout("default")).rejects.toThrow(/already on/);
    expect(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).toBe(beforeSecond);

    started.ctx.host.redeems = null;
    const withoutAlerts = await page(port, "/overlay");
    expect(withoutAlerts).toBe(servedPage(buildChatOverlayPage(VERSION).html));
    expect(withoutAlerts).not.toContain("/ws/layout");
    layoutSocket.close();
    ttsSocket.close();
  });

  it("leaves a newer layout file untouched and keeps the old page", async () => {
    const started = await start();
    fs.writeFileSync(path.join(started.dir, "overlay-layout.json"), `${JSON.stringify({ version: 2, secret: "keep" }, null, 2)}\n`);
    const pageHtml = await page(started.port, "/overlay?preset=vertical");
    expect(pageHtml).toBe(servedPage(buildCombinedOverlay({
      alertsHtml: servedPage(buildAlertsPage(VERSION).html),
      chatHtml: servedPage(buildChatOverlayPage(VERSION).html),
      layer: "both",
      preset: "vertical",
    })));
    expect(pageHtml).not.toContain("/ws/layout");
    await expect(started.engine.adoptOverlayLayout("default")).rejects.toThrow(/version 2/);
    expect(JSON.parse(fs.readFileSync(path.join(started.dir, "overlay-layout.json"), "utf8")).version).toBe(2);
  });

  it("adopts a legacy chat box and still includes speech when the card is hidden", async () => {
    const dir = tempDir("cleric-layout-legacy-");
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, "chat-overlay.json"), `${JSON.stringify({
      presets: [{ id: "default", name: "Main", widthPercent: 25, alignment: "left" }],
    }, null, 2)}\n`);
    fs.writeFileSync(path.join(dir, "tts.json"), `${JSON.stringify({ cardShow: false, cardX: 40, cardY: 12, cardWidth: 55 }, null, 2)}\n`);
    const started = await start(dir);
    const adopted = await started.engine.adoptOverlayLayout("default");
    const resolved = resolveLayout(adopted, adopted.activeId);
    const chat = resolved?.widgets.find((widget) => widget.type === "builtin.chat");
    const spoken = resolved?.widgets.find((widget) => widget.type === "builtin.speech");
    expect(chat?.transform).toEqual({
      ...legacyBox(25, "left"),
      rotation: 0,
    });
    expect(chatBoxRect(legacyChatBox(25, "left"))).toEqual({ left: chat?.transform.x, top: chat?.transform.y, width: chat?.transform.width, height: chat?.transform.height });
    expect(spoken?.hidden).toBe(false);
    expect(spoken?.transform).toEqual(speechTransformFromCard({ cardX: 40, cardY: 12, cardWidth: 55 }));
  });

  it("rolls the layout file back when the chat write fails and does not broadcast", async () => {
    const dir = tempDir("cleric-layout-rollback-");
    dirs.push(dir);
    const guard = new ConfigGuard();
    const chat = normalizeChatOverlayFile(undefined);
    let speech = normalizeBuiltinTts(null);
    const broadcasts: unknown[] = [];
    const layouts = new OverlayLayouts({
      dir,
      guard,
      broadcast: (frame) => broadcasts.push(frame),
      preview: () => undefined,
      sendTo: () => undefined,
      chatFile: () => chat,
      writeChat: async () => {
        throw new Error("disk full");
      },
      speech: () => speech,
      writeSpeech: async (patch) => {
        speech = { ...speech, ...patch };
      },
      pushSpeechStyle: () => undefined,
    });
    await layouts.adopt("default");
    const before = fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8");
    broadcasts.length = 0;
    await expect(layouts.moveChat({ x: 12, y: 24, width: 400, height: 500, rotation: 0 })).rejects.toThrow(/disk full/);
    expect(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).toBe(before);
    expect(broadcasts).toEqual([]);
    expect(chat.presets[0]?.box.preset).not.toBe("custom");

    const speechLayouts = new OverlayLayouts({
      dir,
      guard,
      broadcast: (frame) => broadcasts.push(frame),
      preview: () => undefined,
      sendTo: () => undefined,
      chatFile: () => chat,
      writeChat: async (file) => file,
      speech: () => speech,
      writeSpeech: async () => {
        throw new Error("speech disk");
      },
      pushSpeechStyle: () => undefined,
    });
    await expect(speechLayouts.moveSpeech({ x: 10, y: 10, width: 400, height: 160, rotation: 0 })).rejects.toThrow(/speech disk/);
    expect(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).toBe(before);
    expect(broadcasts).toEqual([]);
  });

  async function start(existing?: string): Promise<{
    dir: string;
    port: number;
    engine: ChatOverlayEngine;
    guard: ConfigGuard;
    ctx: AppContext;
  }> {
    const dir = existing ?? tempDir("cleric-layout-shell-");
    if (!existing) dirs.push(dir);
    const bus = new ChatBus();
    const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const ctx = fakeContext(dir, bus, server);
    const engine = new ChatOverlayEngine(ctx);
    engines.push(engine);
    await engine.start();
    return { dir, port, engine, guard: ctx.host.files, ctx };
  }
});

function legacyBox(widthPercent: number, alignment: "left" | "center" | "right"): { x: number; y: number; width: number; height: number } {
  const rect = chatBoxRect(legacyChatBox(widthPercent, alignment));
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

function counts(html: string): Record<string, number> {
  return {
    audio: html.match(/createElement\("audio"\)/g)?.length ?? 0,
    play: html.match(/\.play\(/g)?.length ?? 0,
    alerts: html.match(/\/ws\/alerts/g)?.length ?? 0,
    tts: html.match(/\/ws\/tts/g)?.length ?? 0,
    iframes: html.match(/<iframe/g)?.length ?? 0,
    hashes: html.match(/const OVERLAY_HASH/g)?.length ?? 0,
    alertPlay: html.match(/alert-play/g)?.length ?? 0,
    ttsShow: html.match(/tts-show/g)?.length ?? 0,
  };
}

function fakeContext(dir: string, chat: ChatBus, server: OverlayServer): AppContext {
  const ctx: AppContext = {
    host: new DeskHost(),
    log: new Logger(null),
    settings: new SettingsStore(dir),
    tokens: {} as AppContext["tokens"],
    chat,
    server,
    helix: {} as AppContext["helix"],
    auth: {} as AppContext["auth"],
    emit: () => {},
    version: VERSION,
    badgeImage: () => null,
  };
  ctx.host.redeems = { alertsPage: () => buildAlertsPage(VERSION).html } as AppContext["host"]["redeems"];
  return ctx;
}

function opened(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("websocket failed")));
  });
}

function waitFor(ready: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (ready()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > 4000) {
        clearInterval(timer);
        reject(new Error("timed out waiting for a layout frame"));
      }
    }, 15);
  });
}

function rawUpgrade(port: number, requestPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: requestPath,
      headers: {
        Host: `127.0.0.1:${port}`,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version": "13",
      },
    }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end();
  });
}
