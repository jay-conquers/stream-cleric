import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { FontLibrary } from "../src/main/font-library";
import { saveOverlayLayout } from "../src/main/overlay-layout";
import { OverlayLayouts } from "../src/main/overlay-layout";
import { layoutShellScript } from "../src/main/redeems/combined-overlay";
import { buildWidgetDocument } from "../src/main/widget-document";
import { WidgetHost } from "../src/main/widget-host";
import { PackageDesk } from "../src/main/widget-packages";
import { readZip, writeZip } from "../src/main/zip-package";
import { LayoutFontExport } from "../src/renderer/components/LayoutFontExport";
import { OverlayWidgetSettings } from "../src/renderer/components/OverlayWidgetSettings";
import { defaultConfigGuard } from "../src/shared/config-guard";
import { normalizeOverlayLayout, type ResolvedWidget } from "../src/shared/overlay-layout";
import { testAuth } from "./helpers/overlay-auth";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import { WIDGET_CSP } from "../src/shared/widget-sandbox";

const VERSION = "0.18.0";
const LIMITS = { compressed: 32 * 1024 * 1024, unpacked: 64 * 1024 * 1024, files: 200 };
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("layout font export", () => {
  it("leaves the bytes out until Include fonts is checked, then imports a missing family as the system font", async () => {
    const source = temp();
    const library = new FontLibrary(source);
    const face = await library.install(ttf("Test Face"), "face.ttf");
    const desk = new PackageDesk(source, VERSION);
    const widget = label(face.id);
    const withheld = await desk.exportLayout("Show", 1920, 1080, [widget], false);
    const withheldZip = readZip(withheld, LIMITS);
    const withheldManifest = json(withheldZip, "manifest.json");
    expect(withheldManifest.fonts).toEqual([{ id: face.id, family: "Test Face" }]);
    expect(withheldZip.some((entry) => entry.name.startsWith("fonts/"))).toBe(false);
    expect(JSON.stringify(withheldManifest)).not.toContain("sha256");
    expect(JSON.stringify(withheldManifest)).not.toContain(source);

    const empty = temp();
    const missing = new PackageDesk(empty, VERSION);
    const missingView = missing.inspectBytes(withheld, "layout");
    expect(missingView.fontNotes).toEqual([]);
    const missingInstall = await missing.accept(missingView.token, true, ["default"]);
    const missingLabel = missingInstall.layout?.widgets.find((item) => item.type === "builtin.label");
    expect(missingLabel?.settings.fontId).toBe("");
    expect(missingLabel?.settings.missingFont).toBe("Test Face");
    expect(fs.existsSync(path.join(empty, "fonts"))).toBe(false);
    expect(fs.existsSync(path.join(empty, "fonts.json"))).toBe(false);

    const present = temp();
    const presentLibrary = new FontLibrary(present);
    const local = await presentLibrary.install(ttf("Test Face"), "face.ttf");
    const rebound = new PackageDesk(present, VERSION);
    const reboundView = rebound.inspectBytes(withheld, "layout");
    const reboundInstall = await rebound.accept(reboundView.token, true, ["default"]);
    const reboundLabel = reboundInstall.layout?.widgets.find((item) => item.type === "builtin.label");
    expect(reboundLabel?.settings.fontId).toBe(local.id);
    expect(reboundLabel?.settings.missingFont).toBeUndefined();
    expect(presentLibrary.list()).toHaveLength(1);
  });

  it("bundles the used font when Include fonts is checked and refuses a tampered byte", async () => {
    const source = temp();
    const library = new FontLibrary(source);
    const face = await library.install(ttf("Test Face"), "face.ttf");
    const bytes = library.read(face.id)?.bytes;
    if (!bytes) throw new Error("missing font");
    const desk = new PackageDesk(source, VERSION);
    const packed = await desk.exportLayout("Show", 1920, 1080, [label(face.id)], true);
    const entries = readZip(packed, LIMITS);
    const manifest = json(entries, "manifest.json") as {
      fonts: { id: string; family: string; format: string; sha256: string; path?: string }[];
    };
    expect(manifest.fonts).toEqual([{
      id: face.id,
      family: "Test Face",
      format: "ttf",
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }]);
    const file = entries.find((entry) => entry.name === `fonts/${face.id}.ttf`);
    expect(file?.bytes.equals(bytes)).toBe(true);

    const dest = temp();
    const importer = new PackageDesk(dest, VERSION);
    const view = importer.inspectBytes(packed, "layout");
    expect(view.fontNotes).toEqual(["The exporter said this font can be shared: Test Face."]);
    const installed = await importer.accept(view.token, true, ["default"]);
    const imported = installed.layout?.widgets.find((item) => item.type === "builtin.label");
    const stored = new FontLibrary(dest).list();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.family).toBe("Test Face");
    expect(stored[0]?.id).not.toBe(face.id);
    expect(imported?.settings.fontId).toBe(stored[0]?.id);
    expect(imported?.settings.missingFont).toBeUndefined();
    expect(new FontLibrary(dest).read(String(stored[0]?.id))?.bytes.equals(bytes)).toBe(true);

    const tampered = entries.map((entry) => {
      if (entry.name !== `fonts/${face.id}.ttf`) return entry;
      const next = Buffer.from(entry.bytes);
      next[next.length - 1] ^= 0xff;
      return { name: entry.name, bytes: next };
    });
    const bad = new PackageDesk(temp(), VERSION);
    expect(() => bad.inspectBytes(writeZip(tampered), "layout")).toThrow(/sha256/);
  });

  it("ignores a path written into the font record", async () => {
    const source = temp();
    const library = new FontLibrary(source);
    const face = await library.install(ttf("Test Face"), "face.ttf");
    const bytes = library.read(face.id)?.bytes;
    if (!bytes) throw new Error("missing font");
    const canary = path.join(source, "canary.txt");
    fs.writeFileSync(canary, "CANARY");
    const desk = new PackageDesk(source, VERSION);
    const packed = await desk.exportLayout("Show", 1920, 1080, [label(face.id)], true);
    const entries = readZip(packed, LIMITS).map((entry) => {
      if (entry.name !== "manifest.json") return entry;
      const row = JSON.parse(entry.bytes.toString("utf8")) as { fonts: Record<string, unknown>[] };
      row.fonts[0] = { ...row.fonts[0], path: canary, url: "https://example.invalid/font.ttf" };
      return { name: entry.name, bytes: Buffer.from(`${JSON.stringify(row)}\n`) };
    });
    const dest = temp();
    const importer = new PackageDesk(dest, VERSION);
    const view = importer.inspectBytes(writeZip(entries), "layout");
    await importer.accept(view.token, true, ["default"]);
    expect(fs.readFileSync(canary, "utf8")).toBe("CANARY");
    expect(JSON.stringify(new FontLibrary(dest).list())).not.toContain(canary);
  });
});

describe("package fonts", () => {
  it("names an installed family, refuses a long list, and does not write the shared library", async () => {
    const dir = temp();
    const desk = new PackageDesk(dir, VERSION);
    const view = desk.inspectBytes(widgetZip({ fonts: ["Test Face"] }), "widget");
    expect(view.fontNotes).toEqual(["Uses the installed font Test Face."]);
    await desk.accept(view.token, true, []);
    expect(fs.existsSync(path.join(dir, "fonts"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "fonts.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "widgets", "example.goal-bar", "1.2.0", "widget.js"))).toBe(true);

    expect(() => desk.inspectBytes(widgetZip({ fonts: Array.from({ length: 9 }, (_item, index) => `Face ${index}`) }), "widget")).toThrow(/limit is 8/);
    expect(() => desk.inspectBytes(widgetZip({ fonts: ["a".repeat(81)] }), "widget")).toThrow(/80/);
    const fontId = "b".repeat(32);
    expect(() => desk.inspectBytes(writeZip([
      ...widgetEntries(),
      { name: `fonts/${fontId}.ttf`, bytes: ttf("Sneaky") },
    ]), "widget")).toThrow(/unexpected file/);
    expect(fs.existsSync(path.join(dir, "fonts"))).toBe(false);
  });

  it("keeps a package woff2 inside the package", async () => {
    const dir = temp();
    const desk = new PackageDesk(dir, VERSION);
    const woff = Buffer.from("wOF2not-a-library-font");
    const view = desk.inspectBytes(writeZip([
      ...widgetEntries({ assets: ["assets/face.woff2"] }),
      { name: "assets/face.woff2", bytes: woff },
    ]), "widget");
    await desk.accept(view.token, true, []);
    expect(fs.readFileSync(path.join(dir, "widgets", "example.goal-bar", "1.2.0", "assets", "face.woff2")).equals(woff)).toBe(true);
    expect(fs.existsSync(path.join(dir, "fonts"))).toBe(false);
  });

  it("logs an unavailable family and serves an installed one by id without putting the url in the widget message", async () => {
    const dir = temp();
    const widgetId = "00000000-0000-4000-8000-0000000000aa";
    writePackage(dir, ["Missing Face"]);
    await saveOverlayLayout(dir, layoutFile(widgetId));
    const missingHost = host(dir);
    missingHost.handleText("client", JSON.stringify({ type: "widget-up", id: widgetId, message: { v: 1, type: "ready" } }));
    expect(missingHost.logs().map((line) => line.message)).toEqual(["Missing Face is unavailable."]);
    expect(JSON.stringify(missingHost.logs())).not.toContain("/overlay/font");
    expect(JSON.stringify(missingHost.logs())).not.toContain("blob:");

    const ready = temp();
    const face = await new FontLibrary(ready).install(ttf("Test Face"), "face.ttf");
    writePackage(ready, ["Test Face"]);
    await saveOverlayLayout(ready, layoutFile(widgetId));
    const sent: unknown[] = [];
    const granted = new WidgetHost({
      dir: ready,
      guard: defaultConfigGuard,
      send: (_client, event) => { sent.push(event); },
      client: () => ({ editor: false, layoutId: "" }),
      recents: () => [],
      lines: () => [],
      live: () => ({}),
      auth: testAuth(),
    });
    granted.handleText("client", JSON.stringify({ type: "widget-up", id: widgetId, message: { v: 1, type: "ready" } }));
    const frame = sent.find((item) => {
      const row = item as { type?: string; message?: { type?: string } };
      return row.type === "widget-down" && row.message?.type === "widget-load";
    }) as { message: Record<string, unknown>; fonts?: { family: string; url: string }[] };
    expect(JSON.stringify(frame.message)).not.toContain("/overlay/font");
    expect(JSON.stringify(frame.message)).not.toContain("blob:");
    expect(frame.fonts).toEqual([{ family: "Test Face", url: `/overlay/font/${face.id}`, mime: "font/ttf" }]);
    expect(frame.fonts?.[0]?.url).not.toContain(ready);

    const document = buildWidgetDocument({ html: "<p>Goal</p>", css: "p{}", js: "console.log('goal');\n" });
    expect(document).toContain('data.type !== "font-faces"');
    expect(document).toContain("@font-face");
    expect(document).toContain("stopImmediatePropagation");
    expect(document).not.toContain("/overlay/font");
    const script = document.slice(document.indexOf("<script>") + 8, document.indexOf("</script>"));
    expect(() => new Function(script)).not.toThrow();
    const bridge = layoutShellScript("/ws/layout", {
      type: "layout",
      transition: "cut",
      layout: {
        id: "00000000-0000-4000-8000-000000000001",
        name: "Main",
        width: 1920,
        height: 1080,
        grid: 8,
        snap: true,
        guides: true,
        primaryPlatform: "twitch",
        widgets: [],
      },
    });
    expect(bridge).toContain('type: "font-faces"');
    expect(bridge).toContain('url.indexOf("/overlay/font/") !== 0');
    expect(WIDGET_CSP).toContain("connect-src 'none'");
    expect(WIDGET_CSP).toContain("font-src data: blob:");
    expect(WIDGET_CSP).not.toContain("/overlay/font");
  });
});

describe("font export screen", () => {
  it("starts with Include fonts unchecked and shows the missing-font notice", () => {
    const html = renderToStaticMarkup(createElement(LayoutFontExport, {
      families: ["Test Face"],
      onExport: () => undefined,
      onCancel: () => undefined,
    }));
    const input = html.slice(html.indexOf("<input"), html.indexOf(">", html.indexOf("<input")) + 1);
    expect(input).toContain('aria-label="Include fonts"');
    expect(input).not.toContain("checked");
    expect(html).toContain("Test Face");
    expect(html).toContain("Include this font file. Only check this if you have the right to give the file to other people. Stream Cleric does not check the license.");
    const notice = renderToStaticMarkup(createElement(OverlayWidgetSettings, {
      widget: widget("builtin.label", { fontId: "", missingFont: "Test Face", text: "Hi", smoothing: true }),
      fonts: [],
      onSettings: async () => undefined,
      onGoalReset: async () => undefined,
      onTimer: async () => undefined,
      onPickMedia: async () => null,
    }));
    expect(notice).toContain("Missing font: Test Face. Using the system font.");
    expect(notice).toContain(">System font</option>");
  });

  it("clears the notice when the streamer picks a font", async () => {
    const dir = temp();
    const id = "00000000-0000-4000-8000-0000000000bb";
    await saveOverlayLayout(dir, {
      version: 1,
      layouts: [{
        id: "main",
        name: "Main",
        widgets: [{
          id,
          type: "builtin.label",
          name: "Label",
          settings: { text: "Hi", fontId: "", missingFont: "Test Face", smoothing: true },
        }],
      }],
    });
    const layouts = new OverlayLayouts({
      dir,
      guard: defaultConfigGuard,
      broadcast: () => undefined,
      preview: () => undefined,
      sendTo: () => undefined,
      chatFile: () => defaultChatOverlayFile(),
      writeChat: async (file) => file,
      speech: () => DEFAULT_BUILTIN_TTS,
      writeSpeech: async () => undefined,
      pushSpeechStyle: () => undefined,
    });
    const cleared = await layouts.saveSettings(id, { fontId: "" });
    expect(cleared.layout?.widgets[0]?.settings.missingFont).toBeUndefined();
    expect(cleared.layout?.widgets[0]?.settings.fontId).toBe("");
    const normalized = normalizeOverlayLayout({
      version: 1,
      layouts: [{
        id: "main",
        name: "Main",
        widgets: [{
          id,
          type: "builtin.label",
          settings: { fontId: "c".repeat(32), missingFont: "Test Face" },
        }],
      }],
    });
    expect(normalized.ok).toBe(true);
    if (!normalized.ok) return;
    expect(normalized.file.layouts[0]?.widgets[0]?.settings.missingFont).toBeUndefined();
    expect(normalized.file.layouts[0]?.widgets[0]?.settings.fontId).toBe("c".repeat(32));
  });
});

function temp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-layout-font-"));
  dirs.push(dir);
  return dir;
}

function label(fontId: string): Record<string, unknown> {
  return {
    id: randomUUID(),
    type: "builtin.label",
    name: "Label",
    z: 1,
    locked: false,
    hidden: false,
    opacity: 1,
    transform: { x: 0, y: 0, width: 480, height: 80, rotation: 0 },
    settings: { text: "Hi", fontId, smoothing: true },
    packageId: null,
  };
}

function json(entries: { name: string; bytes: Buffer }[], name: string): Record<string, unknown> {
  const entry = entries.find((item) => item.name === name);
  if (!entry) throw new Error(`missing ${name}`);
  return JSON.parse(entry.bytes.toString("utf8")) as Record<string, unknown>;
}

function widgetZip(patch: Record<string, unknown>): Buffer {
  return writeZip(widgetEntries(patch));
}

function widgetEntries(patch: Record<string, unknown> = {}): { name: string; bytes: Buffer }[] {
  return [
    { name: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest(patch))) },
    { name: "widget.html", bytes: Buffer.from("<p>Goal</p>") },
    { name: "widget.css", bytes: Buffer.from("p{}") },
    { name: "widget.js", bytes: Buffer.from("console.log('goal');\n") },
  ];
}

function manifest(patch: Record<string, unknown>): Record<string, unknown> {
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
    fields: [],
    permissions: [],
    assets: [],
    ...patch,
  };
}

function writePackage(dir: string, fonts: string[]): void {
  const root = path.join(dir, "widgets", "example.goal-bar", "1.2.0");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "manifest.json"), JSON.stringify(manifest({ fonts })));
  fs.writeFileSync(path.join(root, "widget.html"), "<p>Goal</p>");
  fs.writeFileSync(path.join(root, "widget.css"), "p{}");
  fs.writeFileSync(path.join(root, "widget.js"), "console.log('goal');\n");
}

function layoutFile(widgetId: string): unknown {
  return {
    version: 1,
    layouts: [{
      id: "main",
      name: "Main",
      widgets: [{
        id: widgetId,
        type: "example.goal-bar",
        name: "Goal bar",
        packageId: "example.goal-bar",
        settings: { packageVersion: "1.2.0" },
        transform: { x: 0, y: 0, width: 320, height: 180, rotation: 0 },
      }],
    }],
  };
}

function host(dir: string): WidgetHost {
  return new WidgetHost({
    dir,
    guard: defaultConfigGuard,
    send: () => undefined,
    client: () => ({ editor: false, layoutId: "" }),
    recents: () => [],
    lines: () => [],
    live: () => ({}),
    auth: testAuth(),
  });
}

function widget(type: string, settings: Record<string, unknown>): ResolvedWidget {
  return {
    id: "widget-1",
    type,
    name: "Widget",
    z: 1,
    locked: false,
    hidden: false,
    opacity: 1,
    transform: { x: 0, y: 0, width: 320, height: 180, rotation: 0 },
    settings,
    packageId: null,
    placeholder: false,
    shared: false,
  };
}

function ttf(family: string): Buffer {
  const text = Buffer.from(family, "utf16le");
  for (let index = 0; index + 1 < text.length; index += 2) {
    const pair = text.readUInt16LE(index);
    text.writeUInt16BE(pair, index);
  }
  const name = Buffer.concat([
    u16(0), u16(1), u16(18),
    u16(3), u16(1), u16(0x0409), u16(1), u16(text.length), u16(0),
    text,
  ]);
  return Buffer.concat([
    Buffer.from([0x00, 0x01, 0x00, 0x00]),
    u16(1), u16(16), u16(0), u16(0),
    Buffer.from("name"),
    u32(0), u32(28), u32(name.length),
    name,
  ]);
}

function u16(value: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
}

function u32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}
