import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { buildLayoutShell, layoutShellScript } from "../src/main/redeems/combined-overlay";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { OverlayServer } from "../src/main/server";
import { SettingsStore } from "../src/main/settings";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import type { AppContext } from "../src/main/stages/types";
import { PackageDesk, downloadPackage } from "../src/main/widget-packages";
import { readZip, writeZip } from "../src/main/zip-package";
import type { LayoutMessage } from "../src/shared/overlay-layout";
import { SPDX_LICENSE_IDS } from "../src/shared/spdx-licenses";
import { WIDGET_UNPACKED_BYTES, WIDGET_ZIP_BYTES, checkPackageFiles } from "../src/shared/widget-package";
import { OverlayPackageConfirm } from "../src/renderer/components/OverlayPackageConfirm";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

const VERSION = "0.18.0";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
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

describe("package confirmation", () => {
  it("shows the sha256, the file list, and keeps the package from running", () => {
    const html = renderToStaticMarkup(createElement(OverlayPackageConfirm, {
      view: {
        token: "token",
        kind: "widget",
        name: "Goal bar",
        id: "example.goal-bar",
        version: "1.2.0",
        author: "Ada",
        license: "",
        licenseLabel: "No license declared",
        attribution: "Ada",
        homepage: "",
        permissions: [],
        files: ["manifest.json", "widget.js"],
        sha256: "ab".repeat(32),
        note: "This package runs in a sandbox on the overlay. It cannot reach the network, other widgets, or files on this computer.",
        needsLicenseAck: true,
      },
      onAccept: async () => undefined,
      onCancel: () => undefined,
    }));
    expect(html).toContain("No license declared");
    expect(html).toContain("This package runs in a sandbox on the overlay.");
    expect(html).toContain("manifest.json");
    expect(html).toContain("ab".repeat(32));
    expect(html).toContain("disabled");
    expect(SPDX_LICENSE_IDS.has("MIT")).toBe(true);
    expect(SPDX_LICENSE_IDS.has("AGPL-3.0-only")).toBe(true);
    expect(SPDX_LICENSE_IDS.has("")).toBe(false);
  });
});

describe("widget package import", () => {
  it("installs a package and a second version without running its code", async () => {
    const dir = freshDir();
    const desk = new PackageDesk(dir, VERSION);
    const source = 'throw new Error("package code ran");\n';
    const view = desk.inspectBytes(widgetZip({ license: "MIT" }, { js: source }), "widget");
    expect(view.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(view.files).toContain("widget.js");
    expect(view.note).toMatch(/sandbox/);
    expect(JSON.stringify(view)).not.toContain(dir);
    const installed = await desk.accept(view.token, false, []);
    expect(installed.packages).toEqual([{ id: "example.goal-bar", version: "1.2.0" }]);
    const js = path.join(dir, "widgets", "example.goal-bar", "1.2.0", "widget.js");
    expect(fs.readFileSync(js, "utf8")).toBe(source);
    expectPrivateMode(js, 0o600);
    const again = desk.inspectBytes(widgetZip({ version: "1.3.0" }, { js: source }), "widget");
    await desk.accept(again.token, false, []);
    expect(fs.existsSync(path.join(dir, "widgets", "example.goal-bar", "1.2.0", "widget.js"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "widgets", "example.goal-bar", "1.3.0", "widget.js"))).toBe(true);
  });

  it("keeps Accept blocked until an empty license is acknowledged", async () => {
    const dir = freshDir();
    const desk = new PackageDesk(dir, VERSION);
    const view = desk.inspectBytes(widgetZip({ license: "" }), "widget");
    expect(view.licenseLabel).toBe("No license declared");
    expect(view.needsLicenseAck).toBe(true);
    expect(() => desk.accept(view.token, false, [])).toThrow(/Acknowledge the missing license/);
    expect(fs.existsSync(path.join(dir, "widgets"))).toBe(false);
    await desk.accept(view.token, true, []);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "widgets", "example.goal-bar", "1.2.0", "manifest.json"), "utf8")) as { license: string };
    expect(saved.license).toBe("");
  });

  it("refuses malicious zips and leaves the widgets directory unchanged", async () => {
    const dir = freshDir();
    const desk = new PackageDesk(dir, VERSION);
    const kept = desk.inspectBytes(widgetZip(), "widget");
    await desk.accept(kept.token, true, []);
    const before = walk(path.join(dir, "widgets"));
    const cases: { name: string; bytes: Buffer; pattern: RegExp }[] = [
      { name: "traversal", bytes: unsafeZip([{ name: "../evil.json", data: Buffer.from("{}") }]), pattern: /\.\./ },
      { name: "absolute", bytes: unsafeZip([{ name: "/etc/passwd", data: Buffer.from("x") }]), pattern: /absolute/ },
      { name: "backslash", bytes: unsafeZip([{ name: "foo\\bar.js", data: Buffer.from("x") }]), pattern: /backslash/ },
      { name: "symlink", bytes: unsafeZip([{ name: "link.js", data: Buffer.from("x"), external: 0o120777 * 65536 }]), pattern: /symlink/ },
      { name: "extra extension", bytes: unsafeZip([{ name: "assets/bar.png.exe", data: Buffer.from("x") }]), pattern: /extra extension/ },
      { name: "svg", bytes: unsafeZip([{ name: "icon.svg", data: Buffer.from("<svg>") }]), pattern: /SVG/ },
      { name: "over cap", bytes: Buffer.alloc(WIDGET_ZIP_BYTES + 1), pattern: new RegExp(String(WIDGET_ZIP_BYTES + 1)) },
      { name: "unpacked bomb", bytes: unsafeZip([{ name: "widget.js", data: Buffer.from("x"), uncompressedSize: WIDGET_UNPACKED_BYTES + 1 }]), pattern: /unpacks past/ },
      { name: "formatVersion", bytes: widgetZip({ formatVersion: 2 }), pattern: /formatVersion 2/ },
      { name: "network", bytes: widgetZip({ permissions: ["network"] }), pattern: /network/ },
      { name: "bare live key", bytes: widgetZip({ permissions: ["twitch.game"] }), pattern: /twitch\.game/ },
      { name: "unknown live key", bytes: widgetZip({ permissions: ["live:twitch.nope"] }), pattern: /twitch\.nope/ },
      { name: "empty live token", bytes: widgetZip({ permissions: ["live:"] }), pattern: /live:/ },
      { name: "minApp", bytes: widgetZip({ minApp: "9.0.0" }), pattern: /0\.18\.0.*9\.0\.0/ },
      { name: "remote js", bytes: widgetZip({}, { js: 'const u = "https://example.test";\n' }), pattern: /remote address/ },
      { name: "encrypted", bytes: unsafeZip([{ name: "widget.js", data: Buffer.from("x"), flags: 1 }]), pattern: /encrypted/ },
    ];
    for (const item of cases) {
      expect(() => desk.inspectBytes(item.bytes, "widget"), item.name).toThrow(item.pattern);
      expect(walk(path.join(dir, "widgets")), item.name).toEqual(before);
    }
    const good = widgetZip({}, { js: "/* https://example.test */\nconsole.log('goal');\n" });
    expect(desk.inspectBytes(good, "widget").files).toContain("widget.js");
    expect(() => desk.inspectBytes(widgetZip({}, { css: "p{background:url(https://example.test/a.png)}" }), "widget")).toThrow(/remote address/);
    expect(() => desk.inspectBytes(widgetZip({}, { html: "<!-- https://example.test --><p>Goal</p>" }), "widget")).not.toThrow();
  });

  it("refuses a sha256 mismatch and a URL with a username before writing", async () => {
    const dir = freshDir();
    const desk = new PackageDesk(dir, VERSION);
    const bytes = widgetZip();
    const got = createHash("sha256").update(bytes).digest("hex");
    const expected = "a".repeat(64);
    expect(() => desk.inspectBytes(bytes, "widget", expected)).toThrow(new RegExp(`${expected}.*${got}`));
    expect(fs.existsSync(path.join(dir, "widgets"))).toBe(false);
    let called = false;
    await expect(downloadPackage("https://user:pass@example.com/a.sc-widget", got, WIDGET_ZIP_BYTES, async () => {
      called = true;
      return { status: 200, location: null, body: bytes };
    })).rejects.toThrow(/username/);
    expect(called).toBe(false);
    await expect(desk.inspectUrl("https://example.com/a.sc-widget", expected, async () => ({
      status: 200,
      location: null,
      body: bytes,
    }))).rejects.toThrow(/does not match/);
    await expect(desk.inspectUrl("https://example.com/first", got, async (url) => (
      url.endsWith("/first")
        ? { status: 302, location: "http://example.com/second", body: new Uint8Array() }
        : { status: 200, location: null, body: bytes }
    ))).rejects.toThrow(/not https/);
    const view = await desk.inspectUrl("https://example.com/first", got, async (url) => (
      url.endsWith("/first")
        ? { status: 302, location: "https://example.com/second", body: new Uint8Array() }
        : { status: 200, location: null, body: bytes }
    ));
    expect(view.sha256).toBe(got);
    expect(fs.existsSync(path.join(dir, "widgets"))).toBe(false);
  });

  it("refuses a symlinked folder entry and a layout that is already at the cap", async () => {
    const dir = freshDir();
    const folder = path.join(dir, "folder");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify(manifest()));
    fs.writeFileSync(path.join(folder, "widget.html"), "<p>Goal</p>");
    fs.writeFileSync(path.join(folder, "widget.css"), "p{}");
    fs.writeFileSync(path.join(dir, "outside.js"), "outside");
    fs.symlinkSync(path.join(dir, "outside.js"), path.join(folder, "widget.js"));
    const desk = new PackageDesk(dir, VERSION);
    await expect(desk.inspectDirectory(folder)).rejects.toThrow(/symlink/);
    expect(fs.existsSync(path.join(dir, "widgets"))).toBe(false);
    fs.writeFileSync(path.join(dir, "overlay-layout.json"), JSON.stringify({ layouts: Array.from({ length: 32 }, () => ({})) }));
    const packed = layoutZip();
    const view = desk.inspectBytes(packed.bytes, "layout");
    await expect(desk.accept(view.token, true, ["default"])).rejects.toThrow(/32 layouts/);
    expect(fs.existsSync(path.join(dir, "widgets", "example.goal-bar"))).toBe(false);
  });
});

describe("layout package round trip", () => {
  it("imports a layout, keeps the position, and leaves package code in its sandbox", async () => {
    const started = await start();
    const bytes = widgetZip({}, { js: 'throw new Error("package code ran");\n' });
    expect(() => started.engine.inspectOverlayPackageBytes(bytes, "widget")).toThrow(/layout editor is off/);
    expect(fs.existsSync(path.join(started.dir, "widgets"))).toBe(false);
    await started.engine.adoptOverlayLayout("default");
    const packed = layoutZip();
    const view = started.engine.inspectOverlayPackageBytes(packed.bytes, "layout");
    expect(view.note).toMatch(/sandbox/);
    expect(view.note).toMatch(/default/);
    expect(view.files.some((file) => file.endsWith("tts.json") || file.endsWith("chat-overlay.json"))).toBe(false);
    const screen = await started.engine.acceptOverlayPackage(view.token, true);
    expect(screen.layout?.name).toBe("Imported");
    const chat = screen.layout?.widgets.find((widget) => widget.type === "builtin.chat");
    expect(chat?.settings.presetId).toBe("default");
    expect(chat?.transform).toMatchObject({ x: 12, y: 24, width: 400, height: 300 });
    const pkg = screen.layout?.widgets.find((widget) => widget.packageId === "example.goal-bar");
    expect(pkg?.placeholder).toBe(false);
    const js = fs.readFileSync(path.join(started.dir, "widgets", "example.goal-bar", "1.2.0", "widget.js"), "utf8");
    expect(js).toContain("package code ran");
    const exported = await started.engine.exportOverlayLayoutPackage();
    const names = readZip(exported.bytes, { compressed: 32 * 1024 * 1024, unpacked: 64 * 1024 * 1024, files: 200 }).map((entry) => entry.name);
    expect(names).toContain("manifest.json");
    expect(names.some((name) => name.startsWith("packages/example.goal-bar/1.2.0/"))).toBe(true);
    expect(names.some((name) => /chat-overlay\.json|tts\.json|redeems\.json|actions\.json/.test(name))).toBe(false);
  });

  it("rewrites a colliding media id and keeps the old file", async () => {
    const dir = freshDir();
    const id = "a".repeat(16);
    fs.mkdirSync(path.join(dir, "overlay-media"));
    fs.writeFileSync(path.join(dir, "overlay-media", id), Buffer.from("different"));
    const desk = new PackageDesk(dir, VERSION);
    const packed = layoutZip({
      widgets: [imageWidget(id)],
      media: [{ name: `media/${id}.png`, bytes: PNG }],
    });
    const view = desk.inspectBytes(packed.bytes, "layout");
    const installed = await desk.accept(view.token, true, ["default"]);
    const mediaId = installed.layout?.widgets.find((widget) => widget.type === "builtin.image")?.settings.mediaId;
    expect(mediaId).not.toBe(id);
    expect(fs.readFileSync(path.join(dir, "overlay-media", id)).equals(Buffer.from("different"))).toBe(true);
    expect(fs.readFileSync(path.join(dir, "overlay-media", String(mediaId))).equals(PNG)).toBe(true);
  });
});

describe("package shell", () => {
  it("paints a label and does not load package code", () => {
    const message: LayoutMessage = {
      type: "layout",
      transition: "cut",
      layout: {
        id: "main",
        name: "Main",
        width: 1920,
        height: 1080,
        grid: 8,
        snap: false,
        guides: false,
        primaryPlatform: "twitch",
        widgets: [{
          id: randomUUID(),
          type: "example.goal-bar",
          name: "Goal bar",
          z: 2,
          locked: false,
          hidden: false,
          opacity: 1,
          transform: { x: 10, y: 10, width: 320, height: 180, rotation: 0 },
          settings: { packageVersion: "1.2.0" },
          packageId: "example.goal-bar",
          placeholder: false,
          shared: false,
        }],
      },
    };
    const script = layoutShellScript("/ws/layout", message);
    expect(script).toContain("This package does not run.");
    expect(script).toContain("Package not installed.");
    expect(script).toContain('setAttribute("sandbox", "allow-scripts")');
    expect(script).toContain("/overlay/widget/");
    expect(script).not.toContain("allow-same-origin");
    expect(script).not.toContain("widget.js");
    expect(script).not.toContain(".play(");
    expect(script).not.toContain("innerHTML");
    expect(() => new Function(script)).not.toThrow();
    const html = buildLayoutShell({ alertsHtml: buildAlertsPage(VERSION).html, message });
    expect(html.match(/<iframe/g)).toHaveLength(1);
    for (const file of [
      "src/main/widget-packages.ts",
      "src/main/zip-package.ts",
      "src/shared/widget-package.ts",
    ]) {
      const text = fs.readFileSync(file, "utf8");
      expect(text, file).not.toContain("eval(");
      expect(text, file).not.toContain("new Function");
      expect(text, file).not.toContain('from "node:vm"');
    }
    expect(() => writeZip([{ name: "../x.json", bytes: Buffer.from("{}") }])).toThrow(/\.\./);
  });
});

function freshDir(): string {
  const dir = tempDir("cleric-package-");
  dirs.push(dir);
  return dir;
}

function manifest(patch: Record<string, unknown> = {}): Record<string, unknown> {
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

function widgetZip(patch: Record<string, unknown> = {}, files: { html?: string; css?: string; js?: string } = {}): Buffer {
  return writeZip([
    { name: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest(patch))) },
    { name: "widget.html", bytes: Buffer.from(files.html ?? "<p>Goal</p>") },
    { name: "widget.css", bytes: Buffer.from(files.css ?? "p{color:#fff}") },
    { name: "widget.js", bytes: Buffer.from(files.js ?? "console.log('goal');\n") },
  ]);
}

function layoutZip(extra: { widgets?: Record<string, unknown>[]; media?: { name: string; bytes: Buffer }[] } = {}): { bytes: Buffer } {
  const chatId = randomUUID();
  const packageId = randomUUID();
  const widgets = extra.widgets ?? [
    widgetRecord(chatId, "builtin.chat", "Chat", null, { presetId: "missing-preset" }, { x: 12, y: 24, width: 400, height: 300, rotation: 0 }),
    widgetRecord(packageId, "example.goal-bar", "Goal bar", "example.goal-bar", { packageVersion: "1.2.0" }, { x: 30, y: 40, width: 320, height: 180, rotation: 0 }),
  ];
  const entries = [
    { name: "manifest.json", bytes: Buffer.from(JSON.stringify({
      format: "stream-cleric.layout",
      formatVersion: 1,
      name: "Imported",
      license: "MIT",
      author: "Ada",
      attribution: "Ada",
      homepage: "",
      width: 1920,
      height: 1080,
      widgets,
    })) },
    ...widgetEntries("packages/example.goal-bar/1.2.0"),
    ...(extra.media ?? []).map((file) => ({ name: file.name, bytes: file.bytes })),
  ];
  return { bytes: writeZip(entries) };
}

function widgetEntries(prefix: string): { name: string; bytes: Buffer }[] {
  return [
    { name: `${prefix}/manifest.json`, bytes: Buffer.from(JSON.stringify(manifest())) },
    { name: `${prefix}/widget.html`, bytes: Buffer.from("<p>Goal</p>") },
    { name: `${prefix}/widget.css`, bytes: Buffer.from("p{}") },
    { name: `${prefix}/widget.js`, bytes: Buffer.from('throw new Error("package code ran");\n') },
  ];
}

function imageWidget(mediaId: string): Record<string, unknown> {
  return widgetRecord(randomUUID(), "builtin.image", "Image", null, { mediaId, fit: "contain" }, { x: 0, y: 0, width: 320, height: 180, rotation: 0 });
}

function widgetRecord(
  id: string,
  type: string,
  name: string,
  packageId: string | null,
  settings: Record<string, unknown>,
  transform: { x: number; y: number; width: number; height: number; rotation: number },
): Record<string, unknown> {
  return { id, type, name, z: 1, locked: false, hidden: false, opacity: 1, transform, settings, packageId };
}

function unsafeZip(entries: { name: string; data: Buffer; flags?: number; external?: number; uncompressedSize?: number }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const uncompressed = entry.uncompressedSize ?? entry.data.length;
    const stored = entry.uncompressedSize === undefined;
    const payload = stored ? entry.data : deflateRawSync(entry.data);
    const method = stored ? 0 : 8;
    const crc = crc32(stored ? entry.data : Buffer.alloc(uncompressed));
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.flags ?? (1 << 11), 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(stored ? crc32(entry.data) : 0, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(uncompressed, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    locals.push(local, payload);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.flags ?? (1 << 11), 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(stored ? crc32(entry.data) : crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(uncompressed, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(entry.external ?? 0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + payload.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i] ?? 0;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).map(String).sort();
}

describe("layout package canvas", () => {
  function files(width: number, height: number): Map<string, Buffer> {
    return new Map([["manifest.json", Buffer.from(JSON.stringify({
      format: "stream-cleric.layout",
      formatVersion: 1,
      name: "Show",
      license: "MIT",
      author: "Ada",
      attribution: "Ada",
      homepage: "",
      width,
      height,
      widgets: [{
        id: "6f1c0b3e-7a0d-4e1a-9c2b-1d5e8a0b7c11",
        type: "builtin.label",
        name: "Label",
        z: 1,
        locked: false,
        hidden: false,
        opacity: 1,
        transform: { x: 0, y: 0, width: 100, height: 40, rotation: 0 },
        settings: { text: "Label" },
        packageId: null,
      }],
    }))]]);
  }

  it("accepts 480p and 4K and refuses a canvas below 360", () => {
    const sd = checkPackageFiles(files(854, 480), "0.23.0", "layout");
    expect(sd.kind).toBe("layout");
    if (sd.kind === "layout") expect(sd).toMatchObject({ width: 854, height: 480 });
    const fourK = checkPackageFiles(files(3840, 2160), "0.23.0", "layout");
    if (fourK.kind === "layout") expect(fourK).toMatchObject({ width: 3840, height: 2160 });
    expect(() => checkPackageFiles(files(200, 200), "0.23.0", "layout")).toThrow(/outside 360\.\.3840/);
    expect(() => checkPackageFiles(files(1920, 1080), "0.23.0", "layout")).not.toThrow();
  });
});

async function start(): Promise<{ dir: string; engine: ChatOverlayEngine }> {
  const dir = freshDir();
  const bus = new ChatBus();
  const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: testAuth() });
  servers.push(server);
  await server.start(0);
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
  };
  ctx.host.redeems = { alertsPage: () => buildAlertsPage(VERSION).html } as AppContext["host"]["redeems"];
  const engine = new ChatOverlayEngine(ctx);
  engines.push(engine);
  await engine.start();
  return { dir, engine };
}
