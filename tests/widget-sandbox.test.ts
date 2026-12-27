import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { importLayoutMedia, readLayoutMedia } from "../src/main/overlay-media";
import { OverlayServer } from "../src/main/server";
import { OverlayAuthStore } from "../src/main/overlay-auth";
import { SettingsStore } from "../src/main/settings";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import type { AppContext } from "../src/main/stages/types";
import { buildWidgetDocument, readPackageBytes } from "../src/main/widget-document";
import { writeZip } from "../src/main/zip-package";
import { streamEventFrame } from "../src/shared/event-frame";
import type { LiveFact } from "../src/shared/live-feed";
import type { StreamEvent } from "../src/shared/stream-event";
import type { ChatMessage } from "../src/shared/types";
import {
  STORE_BYTES_MAX,
  STORE_KEYS_MAX,
  WIDGET_CSP,
  applyWidgetStore,
  parseWidgetCommand,
  publicWidgetText,
  sameFrameSource,
  stripWidgetCss,
  stripWidgetHtml,
  widgetNavigationAllowed,
  widgetSoundAllowed,
} from "../src/shared/widget-sandbox";
import { OverlayPackageSettings } from "../src/renderer/components/OverlayPackageSettings";
import { expectPrivateMode } from "./expect-mode";
import { launchBrowser, prepareBrowserTest, skipBrowserTest } from "./helpers/browser";
import { tempDir } from "./helpers/tmp";
import { testAuth, testSigner, TEST_ROOT_SECRET } from "./helpers/overlay-auth";

const authSigner = testSigner();
import { flushDurableWrites } from "../src/shared/durable-write";

const VERSION = "0.18.0";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const found = prepareBrowserTest();
const dirs: string[] = [];
const servers: OverlayServer[] = [];
const engines: ChatOverlayEngine[] = [];

afterEach(async () => {
  for (const engine of engines) await engine.stop();
  engines.length = 0;
  for (const server of servers) await server.stop();
  servers.length = 0;
  await flushDurableWrites();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("widget sandbox rules", () => {
  it("keeps the content security policy exact", () => {
    expect(WIDGET_CSP).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
    expect(widgetNavigationAllowed("GET", "/overlay/widget/11111111-1111-4111-8111-111111111111", "null")).toBe(true);
    expect(widgetNavigationAllowed("GET", "/overlay/widget/11111111-1111-4111-8111-111111111111/asset/a.png", "null")).toBe(false);
    expect(widgetNavigationAllowed("POST", "/overlay/widget/11111111-1111-4111-8111-111111111111", "null")).toBe(false);
    expect(widgetNavigationAllowed("GET", "/api/chat/recent", "null")).toBe(false);
    expect(widgetNavigationAllowed("GET", "/overlay/widget/11111111-1111-4111-8111-111111111111", "http://127.0.0.1:4777")).toBe(false);
  });

  it("strips external markup and remote css, and inlines script text without running it", () => {
    const html = '<script src="/evil.js"></script><iframe src="/x"></iframe><object data="/x"></object><embed src="/x"><link rel="stylesheet" href="/x.css"><meta http-equiv="refresh" content="0;url=/x"><p>Goal</p>';
    expect(stripWidgetHtml(html)).not.toContain("<script");
    expect(stripWidgetHtml(html)).not.toContain("<iframe");
    expect(stripWidgetCss('p{background:url(https://evil.example/a.png)} h{background:url(assets/logo.png)} i{background:url("data:image/gif;base64,qq")}'))
      .toBe('p{background:none} h{background:url("sc-asset:assets/logo.png")} i{background:url("data:image/gif;base64,qq")}');
    const js = 'throw new Error("package code ran");</script><script>throw 1';
    const document = buildWidgetDocument({
      html,
      css: "p{background:url(https://evil.example/a.png)} h{background:url(assets/logo.png)}",
      js,
    });
    expect(document).not.toContain("evil.example");
    expect(document).not.toContain("<script src");
    expect(document).not.toContain("<iframe");
    expect(document).toContain('url("sc-asset:assets/logo.png")');
    expect(document).toContain("package code ran");
    expect(document).toContain("<\\/script>");
    expect(document.split("</script>")).toHaveLength(3);
    const bootstrap = document.slice(document.indexOf("<script>") + 8, document.indexOf("</script>"));
    expect(() => new Function(bootstrap)).not.toThrow();
    expect(document).not.toContain("127.0.0.1");
  });

  it("caps the store and ignores a message that is not from that frame", () => {
    let store: Record<string, unknown> = Object.create(null);
    for (let i = 0; i < STORE_KEYS_MAX; i += 1) {
      const next = applyWidgetStore(store, `k${i}`, i);
      expect(next.ok).toBe(true);
      if (next.ok) store = next.store;
    }
    expect(applyWidgetStore(store, "extra", 1)).toEqual({ ok: false, error: "full" });
    const removed = applyWidgetStore(store, "k0", null);
    expect(removed.ok && removed.store.k0).toBeUndefined();
    expect(applyWidgetStore(Object.create(null), "__proto__", { admin: true }).ok).toBe(false);
    expect(applyWidgetStore(Object.create(null), "note", "x".repeat(STORE_BYTES_MAX)).ok).toBe(false);
    const left = applyWidgetStore(Object.create(null), "mine", "a");
    const right = applyWidgetStore(Object.create(null), "mine", "b");
    expect(left.ok && left.store.mine).toBe("a");
    expect(right.ok && right.store.mine).toBe("b");
    expect(parseWidgetCommand({ v: 2, type: "ready" })).toBeNull();
    expect(parseWidgetCommand({ v: 1, type: "store-set", key: "mine" })).toBeNull();
    expect(parseWidgetCommand({ v: 1, type: "nope" })).toBeNull();
    expect(parseWidgetCommand({ v: 1, type: "live-get", key: "twitch.game" })).toBeNull();
    expect(parseWidgetCommand({ v: 1, type: "log", level: "warn", message: "x".repeat(400) })?.type).toBe("log");
    const frame = { id: "frame" };
    const other = { id: "page" };
    expect(sameFrameSource(frame, frame)).toBe(true);
    expect(sameFrameSource(other, frame)).toBe(false);
    expect(sameFrameSource(null, frame)).toBe(false);
    expect(widgetSoundAllowed({ editor: true, previewSounds: false, audioOwner: true })).toBe(false);
    expect(widgetSoundAllowed({ editor: true, previewSounds: true, audioOwner: false })).toBe(true);
    expect(widgetSoundAllowed({ editor: false, previewSounds: true, audioOwner: false })).toBe(false);
    expect(widgetSoundAllowed({ editor: false, previewSounds: false, audioOwner: true })).toBe(true);
    expect(publicWidgetText("see http://127.0.0.1/secret")).toBe("");
  });

  it("refuses a package path that leaves the directory", () => {
    const dir = freshDir();
    fs.mkdirSync(path.join(dir, "widgets", "example.goal-bar", "1.2.0", "assets"), { recursive: true });
    fs.writeFileSync(path.join(dir, "widgets", "example.goal-bar", "1.2.0", "widget.js"), "kept");
    fs.writeFileSync(path.join(dir, "secret.txt"), "secret");
    fs.symlinkSync(path.join(dir, "secret.txt"), path.join(dir, "widgets", "example.goal-bar", "1.2.0", "assets", "link.txt"));
    expect(readPackageBytes(dir, "example.goal-bar", "1.2.0", "widget.js")?.toString()).toBe("kept");
    expect(readPackageBytes(dir, "example.goal-bar", "1.2.0", "../secret.txt")).toBeNull();
    expect(readPackageBytes(dir, "example.goal-bar", "1.2.0", "assets/link.txt")).toBeNull();
    expect(readPackageBytes(dir, "../example.goal-bar", "1.2.0", "widget.js")).toBeNull();
  });
});

describe("sandboxed widget host", () => {
  it("serves one opaque document and answers only that widget", async () => {
    const started = await start();
    const before = await raw(started.port, `/overlay?key=${TEST_ROOT_SECRET}`);
    expect(before.status).toBe(200);
    expect(before.body).not.toContain("/overlay/widget/");
    expect(before.body).not.toContain("allow-scripts");
    await started.engine.adoptOverlayLayout("default");
    await install(started.engine, 'throw new Error("package code ran");\n');
    expect(fs.readFileSync(path.join(started.dir, "widgets", "example.goal-bar", "1.2.0", "widget.js"), "utf8")).toContain("package code ran");
    const first = await started.engine.addOverlayPackage("example.goal-bar", "1.2.0");
    const second = await started.engine.addOverlayPackage("example.goal-bar", "1.2.0");
    const ids = (second.layout?.widgets ?? []).filter((widget) => widget.packageId).map((widget) => widget.id);
    expect(ids).toHaveLength(2);
    const left = ids[0] ?? "";
    const right = ids[1] ?? "";
    await started.engine.saveOverlayWidgetSettings(left, { title: "see http://127.0.0.1/secret" });
    const page = await raw(started.port, `/overlay?key=${TEST_ROOT_SECRET}`);
    expect(page.body).toContain('setAttribute("sandbox", "allow-scripts")');
    expect(page.body).not.toContain("allow-same-origin");
    expect(page.body.match(/<iframe/g)).toHaveLength(1);
    const legacy = await raw(started.port, `/overlay?layer=chat&key=${TEST_ROOT_SECRET}`);
    expect(legacy.body).not.toContain("/overlay/widget/");

    const document = await raw(started.port, `/overlay/widget/${left}?doc=${authSigner.mintWidgetDocTicket(left)}`, { Origin: "null" });
    expect(document.status).toBe(200);
    expect(document.headers["content-security-policy"]).toBe(WIDGET_CSP);
    expect(document.headers["x-content-type-options"]).toBe("nosniff");
    expect(document.headers["cache-control"]).toBe("no-store");
    expect(document.headers["referrer-policy"]).toBe("no-referrer");
    expect(document.body).toContain("package code ran");
    expect(document.body).not.toContain("<script src");
    expect(document.body).not.toContain("127.0.0.1");
    const top = await raw(started.port, `/overlay/widget/${left}?doc=${authSigner.mintWidgetDocTicket(left)}`, { Origin: "null", "Sec-Fetch-Dest": "document" });
    expect(top.status).toBe(404);
    const recent = await raw(started.port, "/api/chat/recent", { Origin: "null" });
    expect(recent.status).toBe(403);
    const assetBlocked = await raw(started.port, `/overlay/widget/${left}/asset/${encodeURIComponent("assets/beep.wav")}`, { Origin: "null" });
    expect(assetBlocked.status).toBe(403);
    const asset = await raw(started.port, `/overlay/widget/${left}/asset/${encodeURIComponent("assets/beep.wav")}`);
    expect(asset.status).toBe(200);
    expect(asset.headers["x-content-type-options"]).toBe("nosniff");
    const escaped = await raw(started.port, `/overlay/widget/${left}/asset/${encodeURIComponent("../secret.txt")}`);
    expect(escaped.status).toBe(404);
    expect(escaped.body).not.toContain("secret");
    const socketUpgrade = await raw(started.port, "/ws/layout", {
      Origin: "null",
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      "Sec-WebSocket-Version": "13",
    });
    expect(socketUpgrade.status).toBe(403);

    const wav = path.join(started.dir, "beep.wav");
    fs.writeFileSync(wav, wavBytes());
    const mediaId = await importLayoutMedia(started.dir, wav, "sound");
    expect((await readLayoutMedia(started.dir, mediaId))?.mime).toBe("audio/wav");

    started.bus.push(chatLine("history-line", "old"));
    started.engine.ingestStreamEvent(streamEventFrame(sample("follow", "follow-before", "before")));
    const live = openSocket(started.port, "");
    const editor = openSocket(started.port, "?editor=1");
    await Promise.all([live.opened, editor.opened]);
    send(live, left, { v: 1, type: "ready" });
    send(editor, left, { v: 1, type: "ready" });
    send(live, right, { v: 1, type: "ready" });
    await waitFor(() => messages(live.frames, left, "widget-load").length === 1 && messages(editor.frames, left, "widget-load").length === 1, "widget-load");
    const load = messages(live.frames, left, "widget-load")[0] ?? {};
    expect(JSON.stringify(load)).not.toContain("http");
    expect(JSON.stringify(load)).not.toContain("127.0.0.1");
    expect(JSON.stringify(load)).not.toContain("apiToken");
    expect(JSON.stringify(load)).not.toContain("settings.json");
    expect(load.fieldData).toMatchObject({ title: "", volume: 40 });
    expect(load.editor).toBe(false);
    const editorLoad = messages(editor.frames, left, "widget-load")[0] ?? {};
    expect(editorLoad.editor).toBe(true);
    expect(JSON.stringify(messages(live.frames, left, "chat"))).not.toContain("history-line");
    expect(JSON.stringify(messages(live.frames, left, "stream-event"))).not.toContain("follow-before");

    started.bus.push(chatLine("live-line", "now", "https://cdn.example/emote.png"));
    await waitFor(() => JSON.stringify(messages(live.frames, left, "chat")).includes("live-line"), "chat line");
    const chat = JSON.stringify(messages(live.frames, left, "chat"));
    expect(chat).not.toContain("cdn.example");
    expect(chat).not.toContain("history-line");
    const otherChat = JSON.stringify(messages(live.frames, right, "chat"));
    expect(otherChat).toContain("live-line");
    expect(otherChat).not.toContain("history-line");
    expect(otherChat).not.toContain("cdn.example");

    started.engine.ingestStreamEvent(streamEventFrame(sample("follow", "follow-live", "live")));
    started.engine.ingestStreamEvent(streamEventFrame(sample("follow", "follow-live", "live")));
    await waitFor(() => messages(live.frames, left, "stream-event").length === 1, "one event");
    expect(messages(editor.frames, left, "stream-event")).toHaveLength(1);
    expect(JSON.stringify(messages(live.frames, left, "stream-event"))).not.toContain("http");

    send(live, left, { v: 1, type: "store-set", key: "real", value: "kept" });
    await waitFor(() => fs.existsSync(path.join(started.dir, "widget-store.json")), "store file");
    await waitFor(() => messages(editor.frames, left, "store").some((row) => row.key === "real"), "store echo");
    const saved = JSON.parse(fs.readFileSync(path.join(started.dir, "widget-store.json"), "utf8")) as { widgets: Record<string, { real?: string; spoof?: string }> };
    expect(saved.widgets[left]?.real).toBe("kept");
    expect(saved.widgets[right]).toBeUndefined();
    expectPrivateMode(path.join(started.dir, "widget-store.json"), 0o600);
    expect(messages(live.frames, right, "store")).toHaveLength(0);
    send(live, randomUUID(), { v: 1, type: "store-set", key: "spoof", value: "nope" });
    send(live, left, { v: 2, type: "store-set", key: "spoof", value: "nope" });
    send(live, left, { v: 1, type: "store-set", key: "__proto__", value: { admin: true } });
    send(live, left, { v: 1, type: "mystery" });
    await delay(80);
    const afterSpoof = JSON.parse(fs.readFileSync(path.join(started.dir, "widget-store.json"), "utf8")) as { widgets: Record<string, Record<string, unknown>> };
    expect(afterSpoof.widgets[left]).toEqual({ real: "kept" });
    expect(JSON.stringify(afterSpoof)).not.toContain("spoof");

    send(live, left, { v: 1, type: "play-sound", asset: "assets/beep.wav" });
    send(live, left, { v: 1, type: "play-sound", asset: "https://evil.example/a.mp3" });
    await waitFor(() => live.frames.some((frame) => (frame as { type?: string }).type === "widget-play"), "play");
    const play = live.frames.find((frame) => (frame as { type?: string }).type === "widget-play") as { url?: string; volume?: number };
    expect(play.url?.startsWith("/overlay/")).toBe(true);
    expect(play.url).not.toContain("http");
    expect(play.volume).toBeCloseTo(0.4);
    expect(editor.frames.some((frame) => (frame as { type?: string }).type === "widget-play")).toBe(false);

    started.engine.previewOverlayAudio(true);
    await waitFor(() => editor.frames.some((frame) => (frame as { type?: string }).type === "preview-audio"), "preview audio");
    expect(live.frames.some((frame) => (frame as { type?: string }).type === "preview-audio")).toBe(false);

    started.engine.pressOverlayWidgetButton(left, "ping");
    await waitFor(() => messages(live.frames, left, "widget-button").length === 1, "button");
    expect(messages(editor.frames, left, "widget-button")[0]).toMatchObject({ id: "ping" });
    expect(messages(live.frames, right, "widget-button")).toHaveLength(0);

    for (let i = 0; i < 25; i += 1) send(live, left, { v: 1, type: "log", level: "info", message: `n${i}${"x".repeat(250)}` });
    await waitFor(() => started.engine.overlayWidgetLogs().length === 20, "log cap");
    const log = started.engine.overlayWidgetLogs()[0];
    expect(log?.message.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(live.frames)).not.toContain("\"type\":\"log\"");
    const loggedPage = await raw(started.port, `/overlay?key=${TEST_ROOT_SECRET}`);
    // The needle is the evicted line's distinctive long form, not the bare
    // "n0": the page embeds signed tickets whose base64url signatures can
    // contain any short substring by chance (that collision made this
    // assertion flaky), while a 60-x run cannot appear in ticket material.
    expect(loggedPage.body).not.toContain(`n0${"x".repeat(60)}`);

    fs.rmSync(path.join(started.dir, "overlay-layout.json"));
    const gone = await raw(started.port, `/overlay?key=${TEST_ROOT_SECRET}`);
    expect(gone.body).not.toContain("/overlay/widget/");
    const missing = await raw(started.port, `/overlay/widget/${left}?doc=${authSigner.mintWidgetDocTicket(left)}`, { Origin: "null" });
    expect(missing.status).toBe(404);
    live.socket.close();
    editor.socket.close();
    expect(first.layout?.widgets.some((widget) => widget.packageId)).toBe(true);
  });

  it("sends one listed live key and keeps connect-src none", async () => {
    const box: { sink: ((fact: LiveFact) => void) | null } = { sink: null };
    const started = await start({
      setLiveSink: (next) => { box.sink = next; },
      noteLive: (fact) => { box.sink?.(fact); },
    });
    await started.engine.adoptOverlayLayout("default");
    await install(started.engine, "/* package */\n", ["live:twitch.game"]);
    const screen = await started.engine.addOverlayPackage("example.goal-bar", "1.2.0");
    const id = screen.layout?.widgets.find((widget) => widget.packageId)?.id ?? "";
    expect(id).not.toBe("");
    box.sink?.({
      type: "twitch-poll",
      ok: true,
      now: 1_700_000_000_000,
      title: "Secret Title",
      game: "Science & Technology https://evil.test/secret",
      live: true,
      viewers: 12,
      startedAt: "2026-01-01T00:00:00.000Z",
      followers: 3,
    });
    const document = await raw(started.port, `/overlay/widget/${id}?doc=${authSigner.mintWidgetDocTicket(id)}`, { Origin: "null" });
    expect(document.status).toBe(200);
    expect(document.headers["content-security-policy"]).toBe(WIDGET_CSP);
    expect(document.headers["content-security-policy"]).toContain("connect-src 'none'");
    const live = openSocket(started.port, "");
    await live.opened;
    send(live, id, { v: 1, type: "ready" });
    await waitFor(() => messages(live.frames, id, "live").length === 1, "live");
    const first = messages(live.frames, id, "live")[0];
    expect(first).toEqual({ v: 1, type: "live", data: { "twitch.game": "Science & Technology" } });
    expect(JSON.stringify(first)).not.toContain("http");
    expect(JSON.stringify(first)).not.toContain("evil.test");
    expect(JSON.stringify(first)).not.toContain("Secret Title");
    expect(JSON.stringify(first)).not.toContain("12");
    expect(messages(live.frames, id, "widget-load")).toHaveLength(1);
    expect(messages(live.frames, id, "widget-load")[0]?.type).toBe("widget-load");
    send(live, id, { v: 1, type: "live-get", key: "twitch.viewers" });
    started.engine.ingestStreamEvent(streamEventFrame(sample("follow", "follow-live", "hello")));
    box.sink?.({
      type: "twitch-poll",
      ok: true,
      now: 1_700_000_060_000,
      title: "Secret Title",
      game: "Science & Technology",
      live: true,
      viewers: 12,
      startedAt: "2026-01-01T00:00:00.000Z",
      followers: 3,
    });
    await delay(80);
    expect(messages(live.frames, id, "live")).toHaveLength(1);
    expect(messages(live.frames, id, "stream-event")).toHaveLength(0);
    expect(JSON.stringify(messages(live.frames, id, "live"))).not.toContain("user-1");
    box.sink?.({ type: "channel-update", title: "Secret Title", category: "Just Chatting" });
    await waitFor(() => messages(live.frames, id, "live").length === 2, "category");
    expect(messages(live.frames, id, "live")[1]).toEqual({ v: 1, type: "live", data: { "twitch.game": "Just Chatting" } });
    box.sink?.({ type: "twitch-logout" });
    await waitFor(() => messages(live.frames, id, "live").length === 3, "logout");
    expect(messages(live.frames, id, "live")[2]).toEqual({ v: 1, type: "live", data: {} });
    live.socket.close();
  });

  it("shows a subscriber count only after a successful read and does not start Allow", async () => {
    let allowStarts = 0;
    const box: { sink: ((fact: LiveFact) => void) | null } = { sink: null };
    const started = await start({
      setLiveSink: (next) => { box.sink = next; },
      auth: {
        login: () => {
          allowStarts += 1;
          return Promise.reject(new Error("package started Allow"));
        },
      } as AppContext["auth"],
    });
    await started.engine.adoptOverlayLayout("default");
    await install(started.engine, "/* package */\n", ["live:twitch.subs"]);
    const screen = await started.engine.addOverlayPackage("example.goal-bar", "1.2.0");
    const id = screen.layout?.widgets.find((widget) => widget.packageId)?.id ?? "";
    const live = openSocket(started.port, "");
    await live.opened;
    send(live, id, { v: 1, type: "ready" });
    await waitFor(() => messages(live.frames, id, "live").length === 1, "empty live");
    expect(messages(live.frames, id, "live")[0]).toEqual({ v: 1, type: "live", data: {} });
    box.sink?.({ type: "twitch-subs", count: 4 });
    await waitFor(() => messages(live.frames, id, "live").length === 2, "subs");
    expect(messages(live.frames, id, "live")[1]).toEqual({ v: 1, type: "live", data: { "twitch.subs": "4" } });
    box.sink?.({ type: "twitch-subs", count: 0 });
    await waitFor(() => JSON.stringify(messages(live.frames, id, "live")).includes('"0"'), "zero");
    expect(messages(live.frames, id, "live").at(-1)).toEqual({ v: 1, type: "live", data: { "twitch.subs": "0" } });
    box.sink?.({ type: "twitch-subs", clear: true });
    await waitFor(() => {
      const data = messages(live.frames, id, "live").at(-1)?.data;
      return !!data && typeof data === "object" && Object.keys(data).length === 0;
    }, "cleared");
    const before = messages(live.frames, id, "live").length;
    box.sink?.({
      type: "twitch-poll",
      ok: true,
      now: 1_700_000_000_000,
      title: "Secret Title",
      game: "Science & Technology",
      live: true,
      viewers: 9,
      startedAt: null,
      followers: 3,
    });
    await delay(80);
    expect(messages(live.frames, id, "live")).toHaveLength(before);
    expect(JSON.stringify(messages(live.frames, id, "live"))).not.toContain("twitch.game");
    expect(JSON.stringify(messages(live.frames, id, "live"))).not.toContain("user");
    expect(allowStarts).toBe(0);
    live.socket.close();
  });
});

describe("hostile widget frame", () => {
  it.skipIf(skipBrowserTest(found))("blocks network, parent access, and a spoofed message", async () => {
    const started = await start({}, { keyed: true });
    await started.engine.adoptOverlayLayout("default");
    const source = [
      'parent.postMessage({ v: 1, type: "ready" }, "*");',
      'window.addEventListener("message", function (event) {',
      '  var data = event.data;',
      '  if (!data || data.type !== "widget-load") return;',
      '  var parentState = "open";',
      '  try { void parent.document.title; } catch (err) { parentState = "blocked"; }',
      '  fetch("/api/chat/recent").then(function () {',
      '    parent.postMessage({ v: 1, type: "log", level: "info", message: "network-open parent-" + parentState }, "*");',
      '  }, function () {',
      '    parent.postMessage({ v: 1, type: "log", level: "info", message: "network-blocked parent-" + parentState }, "*");',
      '  });',
      '  try { var ws = new WebSocket("ws://127.0.0.1/ws"); ws.addEventListener("error", function () {}); } catch (err) {}',
      '  parent.postMessage({ v: 1, type: "store-set", key: "real", value: "kept" }, "*");',
      "});",
    ].join("\n");
    await install(started.engine, source);
    const screen = await started.engine.addOverlayPackage("example.goal-bar", "1.2.0");
    const hidden = await started.engine.addOverlayPackage("example.goal-bar", "1.2.0");
    const widgets = (hidden.layout?.widgets ?? []).filter((widget) => widget.packageId);
    const shown = widgets[0];
    const quiet = widgets[1];
    if (!shown || !quiet) throw new Error("missing widgets");
    await started.engine.patchOverlayWidget(quiet.id, { hidden: true });
    const browser = await launchBrowser(found);
    try {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${started.port}/overlay?key=${encodeURIComponent(started.root)}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#layout-widgets iframe");
      await page.waitForFunction(() => {
        const frame = document.querySelector<HTMLIFrameElement>("#layout-widgets iframe");
        return !!frame && (frame.getAttribute("src") ?? "").includes("/overlay/widget/");
      });
      const sandboxed = await page.evaluate(() => {
        const frames = [...document.querySelectorAll("iframe")].filter((item): item is HTMLIFrameElement => item instanceof HTMLIFrameElement && item.parentElement?.id !== "speech-frame");
        const widgetFrames = frames.filter((item) => (item.getAttribute("src") ?? "").includes("/overlay/widget/"));
        const frame = widgetFrames[0];
        return {
          count: widgetFrames.length,
          sandbox: frame?.getAttribute("sandbox") ?? "",
          referrer: frame?.getAttribute("referrerpolicy") ?? "",
          closed: frame?.contentDocument == null,
        };
      });
      expect(sandboxed).toEqual({ count: 1, sandbox: "allow-scripts", referrer: "no-referrer", closed: true });
      const frame = page.frames().find((item) => item.url().includes("/overlay/widget/"));
      if (!frame) throw new Error("missing widget frame");
      const inside = await frame.evaluate(async () => {
        let parentBlocked = false;
        try {
          void window.parent.document.title;
        } catch {
          parentBlocked = true;
        }
        let networkBlocked = false;
        try {
          await fetch("/api/chat/recent");
        } catch {
          networkBlocked = true;
        }
        return { parentBlocked, networkBlocked, origin: window.origin };
      });
      expect(inside).toEqual({ parentBlocked: true, networkBlocked: true, origin: "null" });
      await frame.evaluate(() => { (window as unknown as { __kept?: number }).__kept = 1; });
      await page.evaluate(() => {
        window.postMessage({ v: 1, type: "store-set", key: "spoof", value: "nope" }, "*");
      });
      await waitFor(() => {
        const file = path.join(started.dir, "widget-store.json");
        if (!fs.existsSync(file)) return false;
        const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { widgets?: Record<string, { real?: string }> };
        return saved.widgets?.[shown.id]?.real === "kept";
      }, "real store");
      await delay(150);
      const saved = JSON.parse(fs.readFileSync(path.join(started.dir, "widget-store.json"), "utf8")) as { widgets: Record<string, Record<string, unknown>> };
      expect(saved.widgets[shown.id]).toEqual({ real: "kept" });
      expect(JSON.stringify(saved)).not.toContain("spoof");
      await waitFor(() => started.engine.overlayWidgetLogs().some((line) => line.message.includes("network-blocked parent-blocked")), "hostile log");
      await started.engine.saveOverlayWidgetSettings(shown.id, { title: "still here" });
      await delay(300);
      const kept = await frame.evaluate(() => (window as unknown as { __kept?: number }).__kept ?? 0);
      expect(kept).toBe(1);
      expect(screen.layout?.id).toBeTruthy();
      try {
        await page.evaluate(() => { document.body.style.background = "#efeae2"; });
        await fs.promises.mkdir("/opt/cursor/artifacts", { recursive: true });
        const shot = await page.$("#layout-widgets iframe");
        if (shot) await shot.screenshot({ path: "/opt/cursor/artifacts/overlay-widget-sandbox.png" });
        const panel = renderToStaticMarkup(createElement("main", { style: { fontFamily: "sans-serif", padding: "16px", background: "#efeae2" } },
          createElement(OverlayPackageSettings, {
            widget: shown,
            packages: hidden.packages ?? [],
            onSettings: async () => undefined,
            onPickMedia: async () => null,
            onButton: () => undefined,
            logs: [{ level: "info", message: "network-blocked parent-blocked" }],
          }),
          createElement("label", null, createElement("input", { type: "checkbox" }), " Play sounds in the preview"),
        ));
        await page.setContent(`<!doctype html><html><body>${panel}</body></html>`);
        await page.screenshot({ path: "/opt/cursor/artifacts/overlay-widget-settings.png" });
      } catch {
        // The checks above are the test. The picture is only for a local review.
      }
    } finally {
      await browser.close();
    }
  }, 60_000);
});

function freshDir(): string {
  const dir = tempDir("cleric-sandbox-");
  dirs.push(dir);
  return dir;
}

async function start(
  extra: Partial<AppContext> = {},
  options: { keyed?: boolean } = {},
): Promise<{ dir: string; port: number; engine: ChatOverlayEngine; bus: ChatBus; root: string }> {
  const dir = freshDir();
  const bus = new ChatBus();
  const store = options.keyed ? new OverlayAuthStore(dir) : null;
  const server = new OverlayServer(() => bus.messages, new Logger(null), {
    auth: store ? {
      signer: () => store.signer(),
      verifyRootKey: (key) => store.verifyRootKey(key),
    } : testAuth(),
  });
  servers.push(server);
  const port = await server.start(0);
  const ctx: AppContext = {
    host: new DeskHost(),
    log: new Logger(null),
    settings: new SettingsStore(dir),
    tokens: {} as AppContext["tokens"],
    chat: bus,
    server,
    helix: {} as AppContext["helix"],
    auth: {} as AppContext["auth"],
    emit: () => {},
    version: VERSION,
    badgeImage: () => null,
    ...extra,
  };
  ctx.host.redeems = { alertsPage: () => "<html><body>alerts</body></html>" } as AppContext["host"]["redeems"];
  const engine = new ChatOverlayEngine(ctx);
  engines.push(engine);
  await engine.start();
  return { dir, port, engine, bus, root: store?.rootSecret() ?? "" };
}

async function install(engine: ChatOverlayEngine, js: string, permissions?: string[]): Promise<{ js: string }> {
  const view = engine.inspectOverlayPackageBytes(widgetZip(js, permissions), "widget");
  await engine.acceptOverlayPackage(view.token, false);
  return { js };
}

function widgetZip(js: string, permissions?: string[]): Buffer {
  return writeZip([
    { name: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest(permissions))) },
    { name: "widget.html", bytes: Buffer.from('<script src="/evil.js"></script><iframe src="/x"></iframe><p>Goal</p>') },
    { name: "widget.css", bytes: Buffer.from("p{background:url(assets/logo.png)}") },
    { name: "widget.js", bytes: Buffer.from(js) },
    { name: "assets/logo.png", bytes: PNG },
    { name: "assets/beep.wav", bytes: wavBytes() },
  ]);
}

function manifest(permissions?: string[]): Record<string, unknown> {
  return {
    format: "stream-cleric.widget",
    formatVersion: 1,
    id: "example.goal-bar",
    name: "Goal bar",
    version: "1.2.0",
    minApp: "0.18.0",
    api: 1,
    license: "MIT",
    author: "Ada",
    attribution: "Ada",
    homepage: "",
    entry: { html: "widget.html", css: "widget.css", js: "widget.js" },
    fields: [
      { id: "title", type: "text", label: "Title", default: "Hello" },
      { id: "volume", type: "slider", label: "Volume", min: 0, max: 100, default: 40 },
      { id: "ping", type: "button", label: "Ping" },
    ],
    permissions: permissions ?? ["events", "chat", "store", "audio"],
    assets: ["assets/logo.png", "assets/beep.wav"],
  };
}

function wavBytes(): Buffer {
  const bytes = Buffer.alloc(44);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36, 4);
  bytes.write("WAVE", 8);
  bytes.write("fmt ", 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(8000, 28);
  bytes.writeUInt16LE(1, 32);
  bytes.writeUInt16LE(8, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(0, 40);
  return bytes;
}

function sample(kind: StreamEvent["kind"], id: string, text: string): StreamEvent {
  return {
    v: 1,
    id,
    sourceId: id,
    kind,
    platform: "twitch",
    provider: "",
    channel: "example",
    at: Date.now(),
    actor: { id: "user-1", login: "ace", displayName: "Ace" },
    amount: null,
    text,
    title: "",
    count: 1,
    test: false,
    origin: "live",
  };
}

function chatLine(text: string, id: string, emote = ""): ChatMessage {
  return {
    id,
    platform: "twitch",
    channel: "example",
    username: "ace",
    displayName: "Ace",
    color: "#ffffff",
    badges: [{ kind: "mod", label: "Mod", imageUrl: "https://cdn.example/badge.png" }],
    segments: emote
      ? [{ type: "text", text }, { type: "emote", text: "wave", url: emote, source: "twitch" }]
      : [{ type: "text", text }],
    plainText: text,
    timestamp: Date.now(),
    kind: "chat",
  };
}

function raw(port: number, urlPath: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: urlPath, method: "GET", headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

function openSocket(port: number, query: string): { socket: WebSocket; frames: unknown[]; opened: Promise<void>; held: Map<string, string> } {
  const sep = query.includes("?") ? "&" : "?";
  const editor = query.includes("editor=1");
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/layout${query}${sep}ticket=${authSigner.mintSocketTicket("layout", editor ? { ed: 1 } : {})}`);
  const frames: unknown[] = [];
  const held = new Map<string, string>();
  socket.addEventListener("message", (event) => {
    let parsed: unknown;
    try { parsed = JSON.parse(String(event.data)); } catch { return; }
    frames.push(parsed);
    if (parsed && typeof parsed === "object") {
      const row = parsed as { type?: string; tickets?: { instanceId: string; ticket: string }[] };
      if (row.type === "widget-tickets" && Array.isArray(row.tickets)) {
        for (const ticket of row.tickets) held.set(ticket.instanceId, ticket.ticket);
      }
    }
  });
  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("socket failed")));
  });
  return { socket, frames, opened, held };
}

function send(conn: { socket: WebSocket; held: Map<string, string> }, id: string, message: unknown): void {
  const ticket = conn.held.get(id);
  const frame: Record<string, unknown> = { type: "widget-up", id, message };
  if (ticket) {
    frame.ticket = ticket;
    frame.inst = id;
  }
  conn.socket.send(JSON.stringify(frame));
}

function messages(frames: unknown[], id: string, type: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const frame of frames) {
    if (!frame || typeof frame !== "object") continue;
    const row = frame as { type?: string; id?: string; message?: Record<string, unknown> };
    if (row.type === "widget-down" && row.id === id && row.message?.type === type && row.message) rows.push(row.message);
  }
  return rows;
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < 4000) {
    if (check()) return;
    await delay(20);
  }
  throw new Error(label);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
