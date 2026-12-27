import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { buildChatOverlayPage } from "../src/main/chat/page";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { buildCombinedOverlay, buildLayoutShell, layoutShellScript } from "../src/main/redeems/combined-overlay";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { OverlayServer } from "../src/main/server";
import { SettingsStore } from "../src/main/settings";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import type { AppContext } from "../src/main/stages/types";
import { LIVE_DRAG_DEFAULT } from "../src/shared/overlay-editor";
import { layoutFrame, normalizeOverlayLayout } from "../src/shared/overlay-layout";
import {
  previewAudience,
  previewChatLine,
  previewSpeech,
  previewStreamFrame,
  previewTestLabel,
} from "../src/shared/overlay-preview";
import { OverlayCanvas } from "../src/renderer/components/OverlayCanvas";
import { tempDir } from "./helpers/tmp";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

const VERSION = "0.18.0";

describe("preview test fixtures", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");

  it("scrubs a test event and leaves the stream checkbox off", () => {
    expect(previewAudience(false)).toBe("editors");
    expect(previewAudience(true)).toBe("all");
    expect(previewTestLabel("sub")).toBe("Subscription");
    expect(previewStreamFrame("chat", now)).toBeNull();
    expect(previewStreamFrame("speech", now)).toBeNull();
    const follow = previewStreamFrame("follow", now);
    const cheer = previewStreamFrame("cheer", now);
    const tip = previewStreamFrame("tip", now);
    const raid = previewStreamFrame("raid", now);
    const redeem = previewStreamFrame("redeem", now);
    const sub = previewStreamFrame("sub", now);
    for (const frame of [follow, cheer, tip, raid, redeem, sub]) {
      expect(frame?.event.test).toBe(true);
      const text = JSON.stringify(frame);
      expect(text).not.toContain("secret.example");
      expect(text).not.toContain("fan@example.com");
      expect(text).not.toContain("/tmp/secret.txt");
      expect(text).not.toContain("http");
    }
    expect(cheer?.event.amount?.display).toBe("100 bits");
    expect(cheer?.event.text).toBe("hype");
    expect(tip?.event.amount?.display).toBe("$5.00");
    expect(tip?.event.text).toBe("thanks");
    expect(raid?.event.count).toBe(12);
    expect(redeem?.event.title).toBe("Hydrate");
    expect(follow?.event.actor.displayName).toBe("Preview");
    expect(previewChatLine(now)).toMatchObject({ platform: "test", name: "Preview", parts: [{ type: "text", text: "This is a test message." }] });
    expect(JSON.stringify(previewChatLine(now))).not.toContain("http");
    expect(previewSpeech()).toEqual({
      type: "preview-speech",
      user: "Preview",
      text: "This is a preview of the speech card.",
      platform: "test",
    });
  });
});

describe("preview test delivery", () => {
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

  it("reaches the editor only until the stream checkbox is on, and never saves a goal", async () => {
    const started = await start(dirs, servers, engines);
    expect(() => started.engine.previewOverlayTest("follow", false)).toThrow(/layout editor is off/);
    await started.engine.adoptOverlayLayout("default");
    const screen = await started.engine.addOverlayWidget("builtin.goal");
    const goal = screen.layout?.widgets.find((widget) => widget.type === "builtin.goal");
    if (!goal) throw new Error("missing goal");
    await started.engine.saveOverlayWidgetSettings(goal.id, { current: 4 });
    const before = fs.readFileSync(path.join(started.dir, "overlay-layout.json"), "utf8");

    const editor = collect(`ws://127.0.0.1:${started.port}/ws/layout?editor=1&ticket=${authSigner.mintSocketTicket("layout", { ed: 1 })}`);
    const stream = collect(`ws://127.0.0.1:${started.port}/ws/layout?ticket=${authSigner.mintSocketTicket("layout")}`);
    const alerts = collect(`ws://127.0.0.1:${started.port}/ws/alerts?ticket=${authSigner.mintSocketTicket("alerts")}`);
    const speech = collect(`ws://127.0.0.1:${started.port}/ws/tts?ticket=${authSigner.mintSocketTicket("tts")}`);
    const chatEditor = collect(`ws://127.0.0.1:${started.port}/ws/overlay-chat?preset=default&editor=1&ticket=${authSigner.mintSocketTicket("chat", { preset: "default", ed: 1 })}`);
    const chatLive = collect(`ws://127.0.0.1:${started.port}/ws/overlay-chat?preset=default&ticket=${authSigner.mintSocketTicket("chat", { preset: "default" })}`);
    await Promise.all([editor.open, stream.open, alerts.open, speech.open, chatEditor.open, chatLive.open]);
    await waitFor(() => editor.frames.some((frame) => frame.type === "layout") && stream.frames.some((frame) => frame.type === "layout"));

    started.engine.previewOverlayTest("follow", false);
    await waitFor(() => editor.frames.some((frame) => frame.type === "stream-event"));
    expect(stream.frames.some((frame) => frame.type === "stream-event")).toBe(false);
    expect(editor.frames.find((frame) => frame.type === "stream-event")?.event).toMatchObject({ test: true, kind: "follow" });
    expect(JSON.stringify(editor.frames)).not.toContain("fan@example.com");
    expect(alerts.frames.some((frame) => frame.type === "alert-play")).toBe(false);
    expect(fs.readFileSync(path.join(started.dir, "overlay-layout.json"), "utf8")).toBe(before);

    started.engine.previewOverlayTest("speech", false);
    await waitFor(() => editor.frames.some((frame) => frame.type === "preview-speech"));
    expect(stream.frames.some((frame) => frame.type === "preview-speech")).toBe(false);
    expect(speech.frames.some((frame) => frame.type === "tts-show")).toBe(false);

    started.engine.previewOverlayTest("chat", false);
    await waitFor(() => chatEditor.frames.some((frame) => frame.type === "preview-line"));
    expect(chatLive.frames.some((frame) => frame.type === "preview-line")).toBe(false);
    expect(chatEditor.frames.find((frame) => frame.type === "preview-line")?.line).toMatchObject({ platform: "test", name: "Preview" });

    const streamCount = stream.frames.filter((frame) => frame.type === "stream-event").length;
    started.engine.previewOverlayTest("cheer", true);
    await waitFor(() => stream.frames.filter((frame) => frame.type === "stream-event").length > streamCount);
    expect(editor.frames.filter((frame) => frame.type === "stream-event").length).toBeGreaterThan(1);
    expect(JSON.stringify(stream.frames)).not.toContain("secret.example");
    expect(alerts.frames.some((frame) => frame.type === "alert-play")).toBe(false);

    started.engine.previewOverlayTest("chat", true);
    await waitFor(() => chatLive.frames.some((frame) => frame.type === "preview-line"));

    expect(fs.readFileSync(path.join(started.dir, "overlay-layout.json"), "utf8")).toBe(before);
    expect(editor.frames.some((frame) => frame.type === "audio-owner" && frame.owner === true)).toBe(false);

    const late = collect(`ws://127.0.0.1:${started.port}/ws/layout?ticket=${authSigner.mintSocketTicket("layout")}`);
    await late.open;
    await waitFor(() => late.frames.some((frame) => frame.type === "layout"));
    expect(late.frames.some((frame) => frame.type === "stream-event" || frame.type === "event-recent" || frame.type === "preview-speech")).toBe(false);

    for (const socket of [editor, stream, alerts, speech, chatEditor, chatLive, late]) socket.socket.close();
  });

  it("marks only the editor chat frame and keeps the preview off the live page", () => {
    const adopted = normalizeOverlayLayout({ version: 1, layouts: [{ id: "main", name: "Main", widgets: [] }] });
    if (!adopted.ok) throw new Error(adopted.message);
    const message = layoutFrame(adopted.file);
    const alerts = buildAlertsPage(VERSION).html;
    const live = buildLayoutShell({ alertsHtml: alerts, message });
    const editor = buildLayoutShell({ alertsHtml: alerts, message, editor: true });
    expect(live).not.toContain("/overlay/chat?fit=widget&preset=default&editor=1");
    expect(editor).toContain("/overlay/chat?fit=widget&preset=default&editor=1");
    const script = layoutShellScript("/ws/layout", message);
    new Function(script);
    expect(script).toContain("bumpPreviewGoals");
    expect(script).toContain('payload.type === "preview-speech"');
    expect(script).toContain("ev.test !== true");
    expect(script).toContain("textContent");
    expect(script).not.toContain(".play(");
    expect(script).not.toContain("alert-play");
    expect(script).not.toContain("tts-show");
    expect(alerts).not.toContain("preview-line");
    const chat = buildChatOverlayPage(VERSION);
    expect(chat.html).toContain('message.type === "preview-line"');
    expect(chat.html).toContain('get("editor") === "1"');
    expect(chat.html).toContain(`const OVERLAY_HASH = "${chat.hash}"`);
    const combined = buildCombinedOverlay({ alertsHtml: alerts, chatHtml: chat.html, layer: "both", preset: "" });
    expect(combined).not.toContain("&editor=1");
    expect(combined).toContain('src="/overlay/chat"');
  });

  it("shows the preview menu with the stream checkbox off", () => {
    const adopted = normalizeOverlayLayout({
      version: 1,
      layouts: [{ id: "main", name: "Main", width: 1920, height: 1080, widgets: [] }],
    });
    if (!adopted.ok) throw new Error(adopted.message);
    const layout = adopted.file.layouts[0];
    if (!layout) throw new Error("missing layout");
    const html = renderToStaticMarkup(createElement(OverlayCanvas, {
      layout: { ...layout, widgets: [] },
      previewUrl: "http://127.0.0.1:4777/overlay?editor=1",
      liveDrag: LIVE_DRAG_DEFAULT,
      onLiveDrag: () => undefined,
      onCommit: async () => undefined,
      onPreview: () => undefined,
      onSettle: () => undefined,
      onPresence: async () => undefined,
      onStack: async () => undefined,
      onCanvas: async () => undefined,
      onDuplicate: async () => undefined,
      onUseEverywhere: async () => undefined,
    }));
    expect(html).toContain('data-testid="preview-test"');
    expect(html).toContain('aria-label="Preview test. Only this editor will see the chosen kind."');
    expect(html).toContain(">Follow<");
    expect(html).toContain(">Subscription<");
    expect(html).toContain(">Cheer<");
    expect(html).toContain(">Raid<");
    expect(html).toContain(">Tip<");
    expect(html).toContain(">Redeem<");
    expect(html).toContain(">Speech<");
    expect(html).toContain(">Chat line<");
    expect(html).toContain("Also show on the stream");
    expect(html).toContain("Play sounds in the preview");
    expect(html).not.toMatch(/data-testid="preview-on-stream"[^>]*checked/);
    expect(html).not.toMatch(/data-testid="preview-sounds"[^>]*checked/);
    expect(html).not.toMatch(/data-testid="live-drag"[^>]*checked/);
  });
});

async function start(
  dirs: string[],
  servers: OverlayServer[],
  engines: ChatOverlayEngine[],
): Promise<{ dir: string; port: number; engine: ChatOverlayEngine }> {
  const dir = tempDir("cleric-preview-");
  dirs.push(dir);
  const bus = new ChatBus();
  const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: testAuth() });
  servers.push(server);
  const port = await server.start(0);
  const ctx = fakeContext(dir, bus, server);
  const engine = new ChatOverlayEngine(ctx);
  engines.push(engine);
  await engine.start();
  return { dir, port, engine };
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

function collect(url: string): { socket: WebSocket; frames: { type?: string; event?: { test?: boolean; kind?: string }; owner?: boolean; line?: { platform?: string; name?: string } }[]; open: Promise<void> } {
  const socket = new WebSocket(url);
  const frames: { type?: string; event?: { test?: boolean; kind?: string }; owner?: boolean; line?: { platform?: string; name?: string } }[] = [];
  socket.addEventListener("message", (event) => {
    frames.push(JSON.parse(String(event.data)) as { type?: string });
  });
  const open = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("websocket failed")));
  });
  return { socket, frames, open };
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
        reject(new Error("timed out waiting for a preview frame"));
      }
    }, 15);
  });
}
