import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { OverlayLayouts } from "../src/main/overlay-layout";
import { importLayoutMedia, layoutMediaDir, readLayoutMedia } from "../src/main/overlay-media";
import { buildCombinedOverlay, buildLayoutShell, layoutShellScript } from "../src/main/redeems/combined-overlay";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { OverlayServer } from "../src/main/server";
import { SettingsStore } from "../src/main/settings";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import type { AppContext } from "../src/main/stages/types";
import { normalizeChatOverlayFile } from "../src/shared/chat-overlay";
import { ConfigGuard } from "../src/shared/config-guard";
import { streamEventFrame } from "../src/shared/event-frame";
import { layoutFrame, normalizeOverlayLayout, resolveLayout, type WidgetTransform } from "../src/shared/overlay-layout";
import { LIVE_DRAG_DEFAULT } from "../src/shared/overlay-editor";
import {
  addWidgetProblem,
  applyGoalEvent,
  eventListLine,
  formatTimer,
  nextGoalCurrent,
  nowPlayingName,
  parsedAmount,
  placePollWidget,
  placeWidgetBox,
  timerDisplayMs,
} from "../src/shared/overlay-widgets";
import { POLL_GRAPH_HEIGHT, POLL_GRAPH_MARGIN, POLL_GRAPH_WIDTH } from "../src/shared/poll-graph";
import { OverlayCanvas } from "../src/renderer/components/OverlayCanvas";
import type { StreamEvent } from "../src/shared/stream-event";
import { normalizeBuiltinTts } from "../src/shared/tts-builtin";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

const VERSION = "0.18.0";
const box: WidgetTransform = { x: 940, y: 520, width: 40, height: 40, rotation: 0 };
const heldDirs: string[] = [];
const heldServers: OverlayServer[] = [];
const heldEngines: ChatOverlayEngine[] = [];

describe("overlay widget math", () => {
  it("places a new widget in the center and steps away from a covered center", () => {
    const canvas = { width: 1920, height: 1080 };
    expect(placeWidgetBox(canvas, { width: 320, height: 180 }, [])).toEqual({
      x: 800, y: 450, width: 320, height: 180, rotation: 0,
    });
    expect(placeWidgetBox(canvas, { width: 480, height: 80 }, [])).toMatchObject({ x: 720, y: 500, width: 480, height: 80 });
    const stepped = placeWidgetBox(canvas, { width: 40, height: 40 }, [box]);
    expect(stepped).toMatchObject({ x: 964, y: 544 });
    const crowded = placeWidgetBox(canvas, { width: 200, height: 200 }, [{ x: 860, y: 440, width: 200, height: 200, rotation: 0 }]);
    expect(crowded.x).toBe(860 + 48);
    expect(crowded.y).toBe(440 + 48);
    expect(addWidgetProblem("builtin.chat", 1)).toMatch(/library/);
    expect(addWidgetProblem("builtin.label", 32)).toMatch(/32/);
    expect(addWidgetProblem("builtin.label", 31)).toBeNull();
    expect(placePollWidget({ width: 1920, height: 1080 }, [])).toEqual({
      x: POLL_GRAPH_MARGIN,
      y: 1080 - POLL_GRAPH_HEIGHT - POLL_GRAPH_MARGIN,
      width: POLL_GRAPH_WIDTH,
      height: POLL_GRAPH_HEIGHT,
      rotation: 0,
    });
  });

  it("counts goals from scrubbed amounts and resets only when the stream starts", () => {
    const follow = { kind: "follow", current: 2, resetOnStreamStart: false };
    expect(nextGoalCurrent(follow, { kind: "follow", amount: null })).toBe(3);
    expect(nextGoalCurrent(follow, { kind: "sub", amount: null })).toBe(2);
    expect(nextGoalCurrent({ kind: "sub", current: 0, resetOnStreamStart: false }, { kind: "resub", amount: null })).toBe(1);
    expect(nextGoalCurrent({ kind: "sub", current: 0, resetOnStreamStart: false }, { kind: "gift", amount: null })).toBe(1);
    expect(nextGoalCurrent({ kind: "custom", current: 4, resetOnStreamStart: false }, { kind: "follow", amount: null })).toBe(4);
    expect(parsedAmount({ display: "100 bits" })).toBe(100);
    expect(parsedAmount({ display: "$12.40" })).toBe(12);
    expect(parsedAmount({ display: "lots" })).toBe(1);
    expect(parsedAmount({ display: "-5" })).toBe(1);
    expect(parsedAmount(null)).toBe(1);
    const cheer = { kind: "cheer", current: 1, resetOnStreamStart: false };
    expect(nextGoalCurrent(cheer, { kind: "cheer", amount: { display: "100 bits", minor: 100 } })).toBe(101);
    expect(nextGoalCurrent(cheer, { kind: "cheer", amount: { display: "nope", minor: 5 } })).toBe(2);
    expect(nextGoalCurrent({ ...cheer, current: 1_000_000_000 }, { kind: "cheer", amount: { display: "5", minor: 5 } })).toBe(1_000_000_000);
    const armed = { kind: "follow", current: 8, resetOnStreamStart: true };
    expect(nextGoalCurrent(armed, { kind: "stream.online", amount: null })).toBe(0);
    expect(nextGoalCurrent(armed, { kind: "stream.offline", amount: null })).toBe(8);
    expect(nextGoalCurrent({ ...armed, resetOnStreamStart: false }, { kind: "stream.online", amount: null })).toBe(8);
  });

  it("renders an event row from scrubbed fields and keeps a timer and now-playing name", () => {
    const line = eventListLine({
      kind: "cheer",
      actor: { displayName: "Ace" },
      title: "",
      text: "<b>hi</b>",
      amount: { display: "100 bits" },
      count: 1,
    });
    expect(line).toBe("Cheer Ace 100 bits <b>hi</b>");
    expect(line).not.toContain("http");
    expect(formatTimer(0)).toBe("0:00");
    expect(formatTimer(90_000)).toBe("1:30");
    expect(formatTimer(3_661_000)).toBe("1:01:01");
    expect(timerDisplayMs({
      mode: "countdown", durationSec: 60, elapsedMs: 15_000, running: false, at: 0, now: 50_000, streamOnlineAt: 0,
    })).toBe(45_000);
    expect(timerDisplayMs({
      mode: "uptime", durationSec: 60, elapsedMs: 0, running: false, at: 0, now: 90_000, streamOnlineAt: 0,
    })).toBe(0);
    expect(timerDisplayMs({
      mode: "uptime", durationSec: 60, elapsedMs: 0, running: false, at: 0, now: 90_000, streamOnlineAt: 30_000,
    })).toBe(60_000);
    expect(nowPlayingName("", { timerId: "t1", name: "Farts" })).toBe("Farts");
    expect(nowPlayingName("other", { timerId: "t1", name: "Farts" })).toBe("");
    expect(nowPlayingName("", null)).toBe("");
    const normalized = normalizeOverlayLayout({
      version: 1,
      layouts: [{
        id: "main",
        name: "Main",
        widgets: [{
          id: "00000000-0000-4000-8000-000000000099",
          type: "builtin.timer",
          settings: { mode: "countup", durationSec: 999999, leftover: true },
        }],
      }],
    });
    expect(normalized.ok).toBe(true);
    if (!normalized.ok) return;
    expect(resolveLayout(normalized.file, "main")?.widgets[0]?.settings).toEqual({
      mode: "countup", durationSec: 86400, fontId: "", smoothing: true,
    });
  });
});

describe("overlay library widgets", () => {
  const dirs: string[] = [];
  const servers: OverlayServer[] = [];
  const engines: ChatOverlayEngine[] = [];

  afterEach(async () => {
    for (const engine of engines) await engine.stop();
    engines.length = 0;
    for (const engine of heldEngines) await engine.stop();
    heldEngines.length = 0;
    for (const server of servers) await server.stop();
    servers.length = 0;
    for (const server of heldServers) await server.stop();
    heldServers.length = 0;
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
    for (const dir of heldDirs) fs.rmSync(dir, { recursive: true, force: true });
    heldDirs.length = 0;
  });

  it("adds, moves, duplicates, and deletes a label without touching chat", async () => {
    const { layouts, chat, previews } = harness();
    await layouts.adopt("default");
    const chatBefore = layouts.screen().layout?.widgets.find((widget) => widget.type === "builtin.chat")?.transform;
    const added = await layouts.addWidget("builtin.label");
    const label = added.layout?.widgets.find((widget) => widget.type === "builtin.label");
    expect(label?.settings).toMatchObject({ text: "Label", color: "#ffffff", size: 48, align: "left" });
    expect(label?.transform).toMatchObject({ width: 480, height: 80 });
    await expect(layouts.addWidget("builtin.chat")).rejects.toThrow(/library/);
    const moved = { x: 12, y: 20, width: 400, height: 80, rotation: 0 };
    layouts.previewWidget(label!.id, moved, false);
    expect(JSON.stringify(previews[0])).toContain(`"dragging":"${label?.id}"`);
    const saved = await layouts.commitWidget(label!.id, moved);
    expect(saved.layout?.widgets.find((widget) => widget.id === label?.id)?.transform).toMatchObject(moved);
    expect(saved.layout?.widgets.find((widget) => widget.type === "builtin.chat")?.transform).toEqual(chatBefore);
    expect(chat.presets[0]?.box.preset).not.toBe("custom");
    const copied = await layouts.duplicate(label!.id);
    expect(copied.layout?.widgets.filter((widget) => widget.type === "builtin.label")).toHaveLength(2);
    const copy = copied.layout?.widgets.filter((widget) => widget.type === "builtin.label" && widget.id !== label?.id)[0];
    const removed = await layouts.removeWidget(copy!.id);
    expect(removed.layout?.widgets.some((widget) => widget.id === copy?.id)).toBe(false);
    const restored = await layouts.restoreWidget(copy!);
    expect(restored.layout?.widgets.some((widget) => widget.id === copy?.id)).toBe(true);
    await expect(layouts.removeWidget(saved.layout!.widgets.find((widget) => widget.type === "builtin.chat")!.id)).rejects.toThrow(/stay on the layout/);
    const video = await layouts.addWidget("builtin.video");
    expect(video.layout?.widgets.find((widget) => widget.type === "builtin.video")?.settings).toEqual({
      mediaId: "", loop: true, muted: true, volume: 1,
    });
    const poll = await layouts.addWidget("builtin.poll");
    expect(poll.layout?.widgets.find((widget) => widget.type === "builtin.poll")?.transform).toEqual({
      x: POLL_GRAPH_MARGIN,
      y: 1080 - POLL_GRAPH_HEIGHT - POLL_GRAPH_MARGIN,
      width: POLL_GRAPH_WIDTH,
      height: POLL_GRAPH_HEIGHT,
      rotation: 0,
    });
    const list = await layouts.addWidget("builtin.event-list");
    expect(list.layout?.widgets.find((widget) => widget.type === "builtin.event-list")?.settings.kinds).toEqual([
      "follow", "sub", "cheer", "raid", "tip",
    ]);
  });

  it("keeps goal progress in the layout and leaves the event text out of the file", async () => {
    const { layouts, dir } = harness();
    await layouts.adopt("default");
    const added = await layouts.addWidget("builtin.goal");
    const goal = added.layout?.widgets.find((widget) => widget.type === "builtin.goal");
    if (!goal) throw new Error("missing goal");
    await layouts.noteGoal({ kind: "follow", amount: null });
    expect(layouts.screen().layout?.widgets.find((widget) => widget.id === goal.id)?.settings.current).toBe(1);
    await layouts.saveSettings(goal.id, { kind: "cheer", current: 0 });
    await layouts.noteGoal({ kind: "cheer", amount: { display: "100 bits", minor: 100 } });
    expect(layouts.screen().layout?.widgets.find((widget) => widget.id === goal.id)?.settings.current).toBe(100);
    await layouts.saveSettings(goal.id, { resetOnStreamStart: true, current: 4 });
    await layouts.noteGoal({ kind: "stream.offline", amount: null });
    expect(layouts.screen().layout?.widgets.find((widget) => widget.id === goal.id)?.settings.current).toBe(4);
    await layouts.noteGoal({ kind: "stream.online", amount: null });
    expect(layouts.screen().layout?.widgets.find((widget) => widget.id === goal.id)?.settings.current).toBe(0);
    const reset = await layouts.resetGoal(goal.id);
    expect(reset.layout?.widgets.find((widget) => widget.id === goal.id)?.settings.current).toBe(0);
    const raw = fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8");
    expect(raw).not.toContain("secret.example");
    expect(raw).not.toContain("Ace");
    const file = normalizeOverlayLayout(JSON.parse(raw));
    expect(file.ok).toBe(true);
    if (!file.ok) return;
    const changed = applyGoalEvent(file.file, { kind: "follow", amount: null });
    expect(changed).toBeNull();
  });

  it("stops at 32 widgets", async () => {
    const { layouts } = harness();
    await layouts.adopt("default");
    let guard = 0;
    while (guard < 40) {
      guard += 1;
      try {
        await layouts.addWidget("builtin.label");
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(/32/);
        break;
      }
    }
    expect(layouts.screen().layout?.widgets).toHaveLength(32);
  });

  it("copies media by id, refuses an oversized file, and serves it with nosniff", async () => {
    const started = await start();
    const png = path.join(started.dir, "pic.png");
    fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
    const id = await importLayoutMedia(started.dir, png, "image");
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    expectPrivateMode(path.join(layoutMediaDir(started.dir), id), 0o600);
    const read = await readLayoutMedia(started.dir, id);
    expect(read?.mime).toBe("image/png");
    expect(await readLayoutMedia(started.dir, "../overlay-layout.json")).toBeNull();
    expect(await readLayoutMedia(started.dir, "zzzz")).toBeNull();
    const huge = path.join(started.dir, "big.png");
    fs.writeFileSync(huge, Buffer.alloc(4 * 1024 * 1024 + 1, 0x89));
    await expect(importLayoutMedia(started.dir, huge, "image")).rejects.toThrow(/4194305 bytes/);
    // A sparse file is refused from its stat size alone, and a folder is not media.
    const sparse = path.join(started.dir, "sparse.mp4");
    const sparseHandle = fs.openSync(sparse, "w");
    fs.ftruncateSync(sparseHandle, 12 * 1024 * 1024 + 1);
    fs.closeSync(sparseHandle);
    await expect(importLayoutMedia(started.dir, sparse, "video")).rejects.toThrow(/12582913 bytes/);
    await expect(importLayoutMedia(started.dir, started.dir, "image")).rejects.toThrow(/Choose a PNG/);
    const res = await fetch(`http://127.0.0.1:${started.port}/overlay/layout-media/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await fetch(`http://127.0.0.1:${started.port}/overlay/layout-media/not-an-id`).then((item) => item.status)).toBe(404);
    await started.engine.adoptOverlayLayout("default");
    const screen = await started.engine.addOverlayWidget("builtin.image");
    const image = screen.layout?.widgets.find((widget) => widget.type === "builtin.image");
    if (!image) throw new Error("missing image");
    await started.engine.saveOverlayWidgetSettings(image.id, { mediaId: id });
    const saved = fs.readFileSync(path.join(started.dir, "overlay-layout.json"), "utf8");
    expect(saved).toContain(id);
    expect(saved).not.toContain(png);
  });

  it("feeds scrubbed events to the layout page and keeps them off disk and out of chat", async () => {
    const started = await start();
    await started.engine.adoptOverlayLayout("default");
    const screen = await started.engine.addOverlayWidget("builtin.goal");
    const goal = screen.layout?.widgets.find((widget) => widget.type === "builtin.goal");
    if (!goal) throw new Error("missing goal");
    const chatBefore = fs.readFileSync(path.join(started.dir, "chat-overlay.json"), "utf8");
    const socket = new WebSocket(`ws://127.0.0.1:${started.port}/ws/layout?ticket=${authSigner.mintSocketTicket("layout")}`);
    const frames: { type?: string; event?: { text?: string }; rows?: { id: string; current: number }[] }[] = [];
    socket.addEventListener("message", (event) => {
      frames.push(JSON.parse(String(event.data)) as { type?: string });
    });
    await opened(socket);
    await waitFor(() => frames.some((frame) => frame.type === "layout"));
    const event = streamEventFrame(sample("follow", "see https://secret.example/path"));
    started.engine.ingestStreamEvent(event);
    await waitFor(() => frames.some((frame) => frame.type === "goals"));
    const streamed = frames.find((frame) => frame.type === "stream-event");
    expect(JSON.stringify(streamed)).not.toContain("secret.example");
    expect(JSON.stringify(streamed)).toContain("Ace");
    expect(frames.find((frame) => frame.type === "goals")?.rows).toEqual([{ id: goal.id, current: 1 }]);
    expect(fs.readFileSync(path.join(started.dir, "chat-overlay.json"), "utf8")).toBe(chatBefore);
    expect(fs.readFileSync(path.join(started.dir, "overlay-layout.json"), "utf8")).not.toContain("secret.example");
    const again = new WebSocket(`ws://127.0.0.1:${started.port}/ws/layout?ticket=${authSigner.mintSocketTicket("layout")}`);
    const recent: { type?: string; events?: unknown[] }[] = [];
    again.addEventListener("message", (message) => {
      recent.push(JSON.parse(String(message.data)) as { type?: string; events?: unknown[] });
    });
    await opened(again);
    await waitFor(() => recent.some((frame) => frame.type === "event-recent"));
    expect(recent.find((frame) => frame.type === "event-recent")?.events).toHaveLength(1);
    const timer = await started.engine.addOverlayWidget("builtin.timer");
    const timerId = timer.layout?.widgets.find((widget) => widget.type === "builtin.timer")?.id;
    if (!timerId) throw new Error("missing timer");
    started.engine.commandOverlayTimer(timerId, "start");
    await waitFor(() => frames.some((frame) => frame.type === "timers"));
    socket.close();
    again.close();
  });

  it("paints library widgets as text and keeps video audio inside the shell owner", () => {
    const adopted = normalizeOverlayLayout({
      version: 1,
      layouts: [{ id: "main", name: "Main", widgets: [] }],
    });
    if (!adopted.ok) throw new Error(adopted.message);
    const message = layoutFrame(adopted.file);
    const script = layoutShellScript("/ws/layout", message);
    new Function(script);
    expect(script).not.toContain(".play(");
    expect(script).not.toContain("innerHTML");
    expect(script).toContain("refuseLayoutSocket");
    expect(script).toContain("textContent");
    expect(script).toContain("stream.online");
    expect(script).toContain("stream.offline");
    expect(script).toContain("data-playing");
    expect(script).toContain("videoSlot < 2");
    expect(script).toContain('editorQuery = "?editor=1"');
    expect(script).toContain("volume.set.call(this, 0)");
    const page = buildLayoutShell({ alertsHtml: buildAlertsPage(VERSION).html, message });
    expect(page).toContain('id="layout-widgets"');
    expect(page.match(/<iframe/g)).toHaveLength(1);
    expect(buildCombinedOverlay({ alertsHtml: "", chatHtml: "<p>chat</p>", layer: "both", preset: "" })).toBe("<p>chat</p>");
  });

  it("shows the library and a label's text field on the canvas", async () => {
    const { layouts } = harness();
    await layouts.adopt("default");
    const added = await layouts.addWidget("builtin.label");
    const layout = added.layout;
    const label = layout?.widgets.find((widget) => widget.type === "builtin.label");
    if (!layout || !label) throw new Error("missing label");
    const html = renderToStaticMarkup(createElement(OverlayCanvas, {
      layout,
      previewUrl: "http://127.0.0.1:4777/overlay?editor=1",
      liveDrag: LIVE_DRAG_DEFAULT,
      onLiveDrag: () => undefined,
      initialSelectedId: label.id,
      onCommit: async () => undefined,
      onPreview: () => undefined,
      onSettle: () => undefined,
      onPresence: async () => undefined,
      onStack: async () => undefined,
      onCanvas: async () => undefined,
      onDuplicate: async () => undefined,
      onUseEverywhere: async () => undefined,
      onAdd: async () => null,
      onRemove: async () => undefined,
      onRestore: async () => undefined,
      onSettings: async () => undefined,
      onGoalReset: async () => undefined,
      onTimer: async () => undefined,
      onPickMedia: async () => null,
    }));
    expect(html).toContain('data-testid="add-builtin.goal"');
    expect(html).toContain('data-testid="add-builtin.event-list"');
    expect(html).toContain('data-testid="add-builtin.video"');
    expect(html).toContain('data-testid="add-builtin.now-playing"');
    expect(html).toContain(">Text<");
    expect(html).toContain('data-testid="remove-builtin.label"');
    expect(html).not.toContain('data-testid="remove-builtin.chat"');
    expect(html).not.toContain('data-testid="remove-builtin.alerts"');
    expect(html).toContain('data-testid="live-drag"');
    expect(html).not.toMatch(/data-testid="live-drag"[^>]*checked/);
  });

  function harness(): { dir: string; layouts: OverlayLayouts; chat: ReturnType<typeof normalizeChatOverlayFile>; previews: unknown[] } {
    const dir = tempDir("cleric-widgets-");
    dirs.push(dir);
    let chat = normalizeChatOverlayFile(undefined);
    const speech = normalizeBuiltinTts(null);
    const previews: unknown[] = [];
    const layouts = new OverlayLayouts({
      dir,
      guard: new ConfigGuard(),
      broadcast: () => undefined,
      preview: (frame) => previews.push(frame),
      sendTo: () => undefined,
      chatFile: () => chat,
      writeChat: async (file) => {
        chat = file;
        return file;
      },
      speech: () => speech,
      writeSpeech: async () => undefined,
      pushSpeechStyle: () => undefined,
    });
    return { dir, layouts, chat, previews };
  }
});

function sample(kind: StreamEvent["kind"], text: string): StreamEvent {
  return {
    v: 1,
    id: `${kind}-1`,
    sourceId: `${kind}-1`,
    kind,
    platform: "twitch",
    provider: "",
    channel: "example",
    at: 1_700_000_000_000,
    actor: { id: "user-1", login: "ace", displayName: "Ace" },
    amount: null,
    text,
    title: "",
    count: 1,
    test: false,
    origin: "live",
  };
}

async function start(): Promise<{ dir: string; port: number; engine: ChatOverlayEngine }> {
  const dir = tempDir("cleric-widget-engine-");
  heldDirs.push(dir);
  const bus = new ChatBus();
  const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: testAuth() });
  heldServers.push(server);
  const port = await server.start(0);
  const ctx = fakeContext(dir, bus, server);
  const engine = new ChatOverlayEngine(ctx);
  heldEngines.push(engine);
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
        reject(new Error("timed out waiting for a widget frame"));
      }
    }, 15);
  });
}
