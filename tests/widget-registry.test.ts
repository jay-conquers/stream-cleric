import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import * as esbuild from "esbuild";
import { ChatBus } from "../src/main/chat-bus";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { OverlayServer } from "../src/main/server";
import { SettingsStore } from "../src/main/settings";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import type { AppContext } from "../src/main/stages/types";
import { downloadHttps, loadRegistryFile, registryPath } from "../src/main/widget-registry";
import type { PackageFetcher } from "../src/main/widget-packages";
import { writeZip } from "../src/main/zip-package";
import type { ResolvedLayout, ResolvedWidget } from "../src/shared/overlay-layout";
import { chooseRegistryUpdates, readRegistryList, registryEntry } from "../src/shared/widget-registry";
import type { RegistryEntry } from "../src/shared/widget-registry";
import { creditLine, OverlayCanvas } from "../src/renderer/components/OverlayCanvas";
import { launchBrowser, prepareBrowserTest, skipBrowserTest } from "./helpers/browser";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

const VERSION = "0.18.0";
const INDEX = "https://example.com/widgets.json";
const ZIP_URL = "https://example.com/goal.sc-widget";
const found = prepareBrowserTest();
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

describe("widget registries", () => {
  it("treats a missing registries.json as an empty list and does not fetch", async () => {
    const started = await start(true);
    const net = scripted({});
    const file = registryPath(started.dir);
    const result = await started.engine.checkOverlayRegistries(net);
    expect(result).toEqual({ updates: [], notice: "No registries are configured." });
    expect(net.calls).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
    expect(() => started.engine.reviewOverlayRegistryPackage("example.goal-bar", net)).toThrow(/Check for updates/);
    expect(net.calls).toEqual([]);
  });

  it("leaves a bad registries.json unchanged and does not fetch", async () => {
    const started = await start(true);
    const file = registryPath(started.dir);
    const original = '{ "registries": [] }\n';
    fs.writeFileSync(file, original);
    const net = scripted({});
    const result = await started.engine.checkOverlayRegistries(net);
    expect(result.updates).toEqual([]);
    expect(result.notice).toMatch(/must be a list/);
    expect(net.calls).toEqual([]);
    expect(fs.readFileSync(file, "utf8")).toBe(original);
  });

  it("refuses an http index and a username before any request", () => {
    const httpList = readRegistryList([{ id: "example", indexUrl: "http://example.com/widgets.json" }]);
    expect(httpList.sources).toEqual([]);
    expect(httpList.problems.join(" ")).toMatch(/not https/);
    const named = readRegistryList([{ id: "example", indexUrl: "https://user:secret@example.com/widgets.json" }]);
    expect(named.sources).toEqual([]);
    expect(named.problems.join(" ")).toMatch(/username/);
  });

  it("follows one https redirect and refuses the next, including a redirect off https", async () => {
    const once = scripted({
      [INDEX]: { status: 302, location: "https://example.com/next.json" },
      "https://example.com/next.json": { body: textBody("[]") },
    });
    expect(JSON.parse(Buffer.from(await downloadHttps(INDEX, 256 * 1024, once)).toString("utf8"))).toEqual([]);
    expect(once.calls).toEqual([INDEX, "https://example.com/next.json"]);
    const off = scripted({
      [INDEX]: { status: 302, location: "http://example.com/widgets.json" },
    });
    await expect(downloadHttps(INDEX, 256 * 1024, off)).rejects.toThrow(/not https/);
    expect(off.calls).toEqual([INDEX]);
    const twice = scripted({
      [INDEX]: { status: 302, location: "https://example.com/a.json" },
      "https://example.com/a.json": { status: 302, location: "https://example.com/b.json" },
    });
    await expect(downloadHttps(INDEX, 256 * 1024, twice)).rejects.toThrow(/more than once/);
    expect(twice.calls).not.toContain("https://example.com/b.json");
  });

  it("shows an update without downloading the zip, and ignores packages that are not installed", async () => {
    const started = await start(true);
    await installPackage(started.engine, "1.2.0");
    const zip = widgetZip("1.3.0");
    const listed = entry({ sha256: sha(zip) });
    const net = scripted({
      [INDEX]: { body: textBody(JSON.stringify([listed, entry({ id: "other.clock", version: "9.0.0", sha256: sha(zip) })])) },
      [ZIP_URL]: { body: zip },
    });
    fs.writeFileSync(registryPath(started.dir), JSON.stringify([{ id: "example", indexUrl: INDEX }]));
    const result = await started.engine.checkOverlayRegistries(net);
    expect(result.updates).toEqual([{
      id: "example.goal-bar",
      installed: "1.2.0",
      version: "1.3.0",
      author: "Ada",
      license: "MIT",
      attribution: "Art by Ada",
    }]);
    expect(result.notice).toBe("");
    expect(net.calls).toEqual([INDEX]);
    expect(fs.existsSync(path.join(started.dir, "widgets", "example.goal-bar", "1.3.0"))).toBe(false);
  });

  it("reports a failed check and leaves installed widgets unchanged", async () => {
    const started = await start(true);
    await installPackage(started.engine, "1.2.0");
    const before = walk(path.join(started.dir, "widgets"));
    fs.writeFileSync(registryPath(started.dir), JSON.stringify([{ id: "example", indexUrl: INDEX }]));
    const net = scripted({ [INDEX]: { status: 404 } });
    const result = await started.engine.checkOverlayRegistries(net);
    expect(result.updates).toEqual([]);
    expect(result.notice).toMatch(/Could not check example/);
    expect(result.notice).toMatch(/404/);
    expect(walk(path.join(started.dir, "widgets"))).toEqual(before);
    expect(() => started.engine.reviewOverlayRegistryPackage("example.goal-bar", net)).toThrow(/Check for updates/);
    expect(net.calls).toEqual([INDEX]);
  });

  it("refuses a bad sha256 from a registry fetch and leaves widgets unchanged", async () => {
    const started = await start(true);
    await installPackage(started.engine, "1.2.0");
    const before = walk(path.join(started.dir, "widgets"));
    const zip = widgetZip("1.3.0");
    const listed = entry({ sha256: "ab".repeat(32) });
    fs.writeFileSync(registryPath(started.dir), JSON.stringify([{ id: "example", indexUrl: INDEX }]));
    const net = scripted({
      [INDEX]: { body: textBody(JSON.stringify([listed])) },
      [ZIP_URL]: { body: zip },
    });
    await started.engine.checkOverlayRegistries(net);
    await expect(started.engine.reviewOverlayRegistryPackage("example.goal-bar", net)).rejects.toThrow(/sha256 does not match/);
    expect(walk(path.join(started.dir, "widgets"))).toEqual(before);
    expect(net.calls).toEqual([INDEX, ZIP_URL]);
  });

  it("opens the confirm screen for a matching download and installs only after accept", async () => {
    const started = await start(true);
    await installPackage(started.engine, "1.2.0");
    const zip = widgetZip("1.3.0");
    fs.writeFileSync(registryPath(started.dir), JSON.stringify([{ id: "example", indexUrl: INDEX }]));
    const net = scripted({
      [INDEX]: { body: textBody(JSON.stringify([entry({ sha256: sha(zip) })])) },
      [ZIP_URL]: { body: zip },
    });
    await started.engine.checkOverlayRegistries(net);
    const view = await started.engine.reviewOverlayRegistryPackage("example.goal-bar", net);
    expect(view.kind).toBe("widget");
    expect(view.id).toBe("example.goal-bar");
    expect(view.version).toBe("1.3.0");
    expect(view.author).toBe("Ada");
    expect(view.license).toBe("MIT");
    expect(view.attribution).toBe("Art by Ada");
    expect(view.sha256).toBe(sha(zip));
    expect(view.note).toMatch(/sandbox/);
    expect(fs.existsSync(path.join(started.dir, "widgets", "example.goal-bar", "1.3.0"))).toBe(false);
    await started.engine.acceptOverlayPackage(view.token, false);
    expect(fs.existsSync(path.join(started.dir, "widgets", "example.goal-bar", "1.2.0", "widget.js"))).toBe(true);
    expect(fs.existsSync(path.join(started.dir, "widgets", "example.goal-bar", "1.3.0", "widget.js"))).toBe(true);
  });

  it("does not fetch when the layout editor is off", async () => {
    const started = await start(false);
    fs.writeFileSync(registryPath(started.dir), JSON.stringify([{ id: "example", indexUrl: INDEX }]));
    const net = scripted({ [INDEX]: { body: textBody("[]") } });
    expect(() => started.engine.checkOverlayRegistries(net)).toThrow(/layout editor is off/);
    expect(net.calls).toEqual([]);
    expect(fs.readFileSync(registryPath(started.dir), "utf8")).toContain(INDEX);
  });

  it("says when the installed package is already current", async () => {
    const started = await start(true);
    await installPackage(started.engine, "1.2.0");
    const zip = widgetZip("1.2.0");
    fs.writeFileSync(registryPath(started.dir), JSON.stringify([{ id: "example", indexUrl: INDEX }]));
    const net = scripted({
      [INDEX]: { body: textBody(JSON.stringify([entry({ version: "1.2.0", sha256: sha(zip) })])) },
      [ZIP_URL]: { body: zip },
    });
    const result = await started.engine.checkOverlayRegistries(net);
    expect(result.updates).toEqual([]);
    expect(result.notice).toMatch(/match the registries/);
    expect(net.calls).toEqual([INDEX]);
  });

  it("picks the newer version and rejects an unknown API", () => {
    const older = entry({ version: "1.3.0" });
    const newer = entry({ version: "1.4.0", attribution: "Art by Ada, 1.4" });
    const chosen = chooseRegistryUpdates([{ id: "example.goal-bar", version: "1.2.0" }], [older, newer]);
    expect(chosen.map((item) => item.update.version)).toEqual(["1.4.0"]);
    expect(chosen[0]?.update.attribution).toBe("Art by Ada, 1.4");
    expect(() => registryEntry({ ...entry(), api: 2 })).toThrow(/API/);
  });

  it("does not ship a registry URL or a populated registries file", () => {
    expect(fs.existsSync(path.join("registries.json"))).toBe(false);
    const rooted = path.resolve("src");
    for (const file of sourceFiles(rooted)) {
      const text = fs.readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/indexUrl"\s*:\s*"https?:/);
    }
    const doc = fs.readFileSync(path.join("docs", "widgets.md"), "utf8");
    expect(doc).toMatch(/not a converter/i);
    expect(doc).toContain("colorpicker");
    expect(doc).toContain("store-set");
    const missing = tempDir("cleric-registry-missing-");
    try {
      expect(loadRegistryFile(path.join(missing, "registries.json")).sources).toEqual([]);
      expect(fs.existsSync(path.join(missing, "registries.json"))).toBe(false);
    } finally {
      fs.rmSync(missing, { recursive: true, force: true });
    }
  });

  it("shows the credit and the update line in the library and the settings panel", () => {
    expect(creditLine({ name: "Goal bar", author: "Ada", license: "MIT", attribution: "Art by Ada" })).toBe(
      "Goal bar. Ada. MIT. Art by Ada",
    );
    const html = renderToStaticMarkup(createElement(OverlayCanvas, {
      ...canvasProps(),
      registryUpdates: [{
        id: "example.goal-bar",
        installed: "1.2.0",
        version: "1.3.0",
        author: "Ada",
        license: "MIT",
        attribution: "Art by Ada",
      }],
      registryNotice: "Could not check example. That download returned 404.",
      onCheckRegistries: async () => undefined,
      onReviewUpdate: async () => undefined,
    }));
    expect(html).toContain('data-testid="package-credit-example.goal-bar"');
    expect(html).toContain("Goal bar. Ada. MIT. Art by Ada");
    expect(html).toContain('data-testid="package-credit"');
    expect(html).toContain('data-testid="update-example.goal-bar"');
    expect(html).toContain("Update available: 1.3.0");
    expect(html).toContain('data-testid="review-update-example.goal-bar"');
    expect(html).toContain('data-testid="check-registries"');
    expect(html).toContain('data-testid="registry-notice"');
    expect(html).toContain("Could not check example");
    expect(html).not.toContain(INDEX);
    expect(html).not.toContain(ZIP_URL);
  });

  it("keeps the registry update notice open while framing Packages as the Advanced sandbox surface", () => {
    const html = renderToStaticMarkup(createElement(OverlayCanvas, {
      ...canvasProps(),
      registryUpdates: [{
        id: "example.goal-bar",
        installed: "1.2.0",
        version: "1.3.0",
        author: "Ada",
        license: "MIT",
        attribution: "Art by Ada",
      }],
      onCheckRegistries: async () => undefined,
      onReviewUpdate: async () => undefined,
    }));
    const disclosureAt = html.indexOf('data-testid="packages-advanced"');
    const updateAt = html.indexOf('data-testid="update-example.goal-bar"');
    const reviewAt = html.indexOf('data-testid="review-update-example.goal-bar"');
    const importAt = html.indexOf('data-testid="import-package"');
    expect(disclosureAt).toBeGreaterThanOrEqual(0);
    expect(html).toContain(">Advanced — Packages<");
    expect(html).toContain('data-testid="packages-sandbox-note"');
    expect(html).toContain("run sandboxed in the overlay");
    // The update notice and its Review update sit openly above the disclosure.
    expect(updateAt).toBeGreaterThanOrEqual(0);
    expect(reviewAt).toBeGreaterThanOrEqual(0);
    expect(updateAt).toBeLessThan(disclosureAt);
    expect(reviewAt).toBeLessThan(disclosureAt);
    // The import controls stay inside the disclosure.
    expect(importAt).toBeGreaterThan(disclosureAt);
  });

  it.skipIf(skipBrowserTest(found))("checks, reviews, and confirms from the library in a browser", async () => {
    const root = path.resolve(".");
    const built = await esbuild.build({
      absWorkingDir: root,
      stdin: {
        contents: harness(),
        sourcefile: "registry-harness.tsx",
        resolveDir: root,
        loader: "tsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      jsx: "automatic",
      write: false,
      define: { "process.env.NODE_ENV": '"development"' },
    });
    const js = built.outputFiles?.[0]?.text ?? "";
    expect(js.length).toBeGreaterThan(1000);
    const server = http.createServer((req, res) => {
      if (req.url === "/harness.js") {
        res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
        res.end(js);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><body style=\"background:#efeae2\"><div id=\"root\"></div><script src=\"/harness.js\"></script></body></html>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;
    const browser = await launchBrowser(found);
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 900 });
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("[data-testid='check-registries']");
      const before = await page.evaluate(() => ({
        credit: document.querySelector("[data-testid='package-credit-example.goal-bar']")?.textContent ?? "",
        settings: document.querySelector("[data-testid='package-credit']")?.textContent ?? "",
        update: document.querySelector("[data-testid='update-example.goal-bar']")?.textContent ?? "",
        network: document.querySelector("#network")?.textContent ?? "",
        installed: document.querySelector("#installed")?.textContent ?? "",
      }));
      expect(before.credit).toContain("Goal bar. Ada. MIT. Art by Ada");
      expect(before.settings).toContain("Goal bar. Ada. MIT. Art by Ada");
      expect(before.update).toBe("");
      expect(before.network).toBe("0");
      expect(before.installed).toBe("no");
      // Check for updates is inside the Packages disclosure, which starts closed.
      await page.evaluate(() => {
        const button = document.querySelector("[data-testid='check-registries']");
        const details = button?.closest("details");
        if (details instanceof HTMLDetailsElement) details.open = true;
      });
      await page.click("[data-testid='check-registries']");
      await page.waitForSelector("[data-testid='registry-notice']");
      expect(await page.$("[data-testid='update-example.goal-bar']")).toBeNull();
      expect(await page.$eval("#network", (node) => node.textContent)).toBe("0");
      await page.evaluate(() => { (window as unknown as { __offer?: boolean }).__offer = true; });
      await page.click("[data-testid='check-registries']");
      await page.waitForSelector("[data-testid='update-example.goal-bar']");
      expect(await page.$eval("[data-testid='update-example.goal-bar']", (node) => node.textContent ?? "")).toContain("Update available: 1.3.0");
      expect(await page.$eval("#network", (node) => node.textContent)).toBe("0");
      try {
        await fs.promises.mkdir("/opt/cursor/artifacts", { recursive: true });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: "/opt/cursor/artifacts/overlay-registry-library.png" });
      } catch {
        // The checks above are the test. The picture is only for a local review.
      }
      await page.click("[data-testid='review-update-example.goal-bar']");
      await page.waitForSelector("[data-testid='package-confirm']");
      const confirm = await page.evaluate(() => ({
        attribution: document.querySelector("[data-testid='package-confirm']")?.textContent ?? "",
        sha: document.querySelector("[data-testid='package-sha256']")?.textContent ?? "",
        network: document.querySelector("#network")?.textContent ?? "",
        installed: document.querySelector("#installed")?.textContent ?? "",
      }));
      expect(confirm.attribution).toContain("Art by Ada");
      expect(confirm.attribution).toContain("MIT");
      expect(confirm.sha).toBe("ab".repeat(32));
      expect(confirm.network).toBe("1");
      expect(confirm.installed).toBe("no");
      await page.click("[data-testid='package-accept']");
      await page.waitForFunction(() => document.querySelector("#installed")?.textContent === "yes");
      try {
        await fs.promises.mkdir("/opt/cursor/artifacts", { recursive: true });
        await page.evaluate(() => document.querySelector("[data-testid='package-confirm']")?.scrollIntoView());
        await page.screenshot({ path: "/opt/cursor/artifacts/overlay-registry-confirm.png" });
      } catch {
        // The checks above are the test. The picture is only for a local review.
      }
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  }, 60_000);
});

async function installPackage(engine: ChatOverlayEngine, version: string): Promise<void> {
  const view = engine.inspectOverlayPackageBytes(widgetZip(version), "widget");
  await engine.acceptOverlayPackage(view.token, false);
}

function widgetZip(version: string): Buffer {
  return writeZip([
    { name: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest(version))) },
    { name: "widget.html", bytes: Buffer.from("<p>Goal</p>") },
    { name: "widget.css", bytes: Buffer.from("p{color:#fff}") },
    { name: "widget.js", bytes: Buffer.from("console.log('goal');\n") },
  ]);
}

function manifest(version: string): Record<string, unknown> {
  return {
    format: "stream-cleric.widget",
    formatVersion: 1,
    id: "example.goal-bar",
    name: "Goal bar",
    version,
    minApp: "0.18.0",
    api: 1,
    license: "MIT",
    author: "Ada",
    attribution: "Art by Ada",
    homepage: "",
    entry: { html: "widget.html", css: "widget.css", js: "widget.js" },
    fields: [],
    permissions: [],
    assets: [],
  };
}

function entry(patch: Partial<RegistryEntry> = {}): RegistryEntry {
  return {
    id: "example.goal-bar",
    version: "1.3.0",
    url: ZIP_URL,
    sha256: "ab".repeat(32),
    license: "MIT",
    author: "Ada",
    attribution: "Art by Ada",
    minApp: "0.18.0",
    api: 1,
    ...patch,
  };
}

function textBody(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value));
}

function sha(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function scripted(routes: Record<string, { status?: number; location?: string | null; body?: Uint8Array }>): PackageFetcher & { calls: string[] } {
  const calls: string[] = [];
  const fetcher: PackageFetcher = async (url) => {
    calls.push(url);
    const route = routes[url];
    if (!route) throw new Error(`unexpected fetch ${url}`);
    return { status: route.status ?? 200, location: route.location ?? null, body: route.body ?? new Uint8Array() };
  };
  return Object.assign(fetcher, { calls });
}

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...walk(full).map((item) => path.join(name, item)));
    else out.push(name);
  }
  return out.sort();
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

function canvasProps(): {
  layout: ResolvedLayout;
  previewUrl: string;
  liveDrag: boolean;
  onLiveDrag: () => void;
  initialSelectedId: string;
  onCommit: () => Promise<void>;
  onPreview: () => void;
  onSettle: () => void;
  onPresence: () => Promise<void>;
  onStack: () => Promise<void>;
  onCanvas: () => Promise<void>;
  onDuplicate: () => Promise<void>;
  onUseEverywhere: () => Promise<void>;
  packages: {
    id: string;
    version: string;
    name: string;
    license: string;
    author: string;
    attribution: string;
    homepage: string;
    permissions: string[];
    fields: [];
  }[];
} {
  const widget: ResolvedWidget = {
    id: "11111111-1111-4111-8111-111111111111",
    type: "example.goal-bar",
    name: "Goal bar",
    z: 1,
    locked: false,
    hidden: false,
    opacity: 1,
    transform: { x: 16, y: 16, width: 320, height: 180, rotation: 0 },
    settings: { packageVersion: "1.2.0" },
    packageId: "example.goal-bar",
    placeholder: false,
    shared: false,
  };
  return {
    layout: {
      id: "main",
      name: "Main",
      width: 1920,
      height: 1080,
      grid: 8,
      snap: true,
      guides: true,
      primaryPlatform: "twitch",
      widgets: [widget],
    },
    previewUrl: "http://127.0.0.1:4777/overlay?editor=1",
    liveDrag: false,
    onLiveDrag: () => undefined,
    initialSelectedId: widget.id,
    onCommit: async () => undefined,
    onPreview: () => undefined,
    onSettle: () => undefined,
    onPresence: async () => undefined,
    onStack: async () => undefined,
    onCanvas: async () => undefined,
    onDuplicate: async () => undefined,
    onUseEverywhere: async () => undefined,
    packages: [{
      id: "example.goal-bar",
      version: "1.2.0",
      name: "Goal bar",
      license: "MIT",
      author: "Ada",
      attribution: "Art by Ada",
      homepage: "",
      permissions: [],
      fields: [],
    }],
  };
}

function harness(): string {
  return [
    'import { createRoot } from "react-dom/client";',
    'import { useState } from "react";',
    'import { OverlayCanvas } from "./src/renderer/components/OverlayCanvas";',
    'import { OverlayPackageConfirm } from "./src/renderer/components/OverlayPackageConfirm";',
    "const widget = {",
    '  id: "11111111-1111-4111-8111-111111111111",',
    '  type: "example.goal-bar",',
    '  name: "Goal bar",',
    "  z: 1, locked: false, hidden: false, opacity: 1,",
    "  transform: { x: 16, y: 16, width: 320, height: 180, rotation: 0 },",
    '  settings: { packageVersion: "1.2.0" },',
    '  packageId: "example.goal-bar",',
    "  placeholder: false, shared: false,",
    "};",
    "const pack = {",
    '  id: "example.goal-bar", version: "1.2.0", name: "Goal bar", license: "MIT",',
    '  author: "Ada", attribution: "Art by Ada", homepage: "", permissions: [], fields: [],',
    "};",
    "function App() {",
    "  const [updates, setUpdates] = useState([]);",
    '  const [notice, setNotice] = useState("");',
    "  const [confirm, setConfirm] = useState(null);",
    "  const [network, setNetwork] = useState(0);",
    '  const [installed, setInstalled] = useState("no");',
    "  return (",
    "    <main>",
    '      <p id="network" style={{ position: "absolute", left: "-9999px" }}>{network}</p>',
    '      <p id="installed" style={{ position: "absolute", left: "-9999px" }}>{installed}</p>',
    "      <OverlayCanvas",
    "        layout={{ id: \"main\", name: \"Main\", width: 1920, height: 1080, grid: 8, snap: true, guides: true, widgets: [widget] }}",
    '        previewUrl="http://127.0.0.1:4777/overlay?editor=1"',
    "        liveDrag={false}",
    "        onLiveDrag={() => undefined}",
    "        initialSelectedId={widget.id}",
    "        onCommit={async () => undefined}",
    "        onPreview={() => undefined}",
    "        onSettle={() => undefined}",
    "        onPresence={async () => undefined}",
    "        onStack={async () => undefined}",
    "        onCanvas={async () => undefined}",
    "        onDuplicate={async () => undefined}",
    "        onUseEverywhere={async () => undefined}",
    "        packages={[pack]}",
    "        registryUpdates={updates}",
    "        registryNotice={notice}",
    "        onCheckRegistries={async () => {",
    "          const offer = (window as unknown as { __offer?: boolean }).__offer === true;",
    "          if (!offer) { setUpdates([]); setNotice(\"No registries are configured.\"); return; }",
    "          setNotice(\"\");",
    "          setUpdates([{ id: \"example.goal-bar\", installed: \"1.2.0\", version: \"1.3.0\", author: \"Ada\", license: \"MIT\", attribution: \"Art by Ada\" }]);",
    "        }}",
    "        onReviewUpdate={async () => {",
    "          setNetwork((count) => count + 1);",
    "          setConfirm({",
    '            token: "pending", kind: "widget", name: "Goal bar", id: "example.goal-bar", version: "1.3.0",',
    '            author: "Ada", license: "MIT", licenseLabel: "MIT", attribution: "Art by Ada", homepage: "",',
    "            permissions: [], files: [\"manifest.json\", \"widget.js\"],",
    `            sha256: "${"ab".repeat(32)}",`,
    '            note: "This package runs in a sandbox on the overlay.",',
    "            needsLicenseAck: false,",
    "          });",
    "        }}",
    "      />",
    "      {confirm ? (",
    "        <OverlayPackageConfirm",
    "          view={confirm}",
    "          onAccept={async () => setInstalled(\"yes\")}",
    "          onCancel={() => setConfirm(null)}",
    "        />",
    "      ) : null}",
    "    </main>",
    "  );",
    "}",
    'const root = document.getElementById("root");',
    "if (root) createRoot(root).render(<App />);",
  ].join("\n");
}

async function start(editor: boolean): Promise<{ dir: string; engine: ChatOverlayEngine }> {
  const dir = tempDir("cleric-registry-");
  dirs.push(dir);
  if (editor) {
    fs.writeFileSync(path.join(dir, "overlay-layout.json"), JSON.stringify({
      version: 1,
      layouts: [{ id: "main", name: "Main", width: 1920, height: 1080, widgets: [] }],
    }));
  }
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
  ctx.host.redeems = { alertsPage: () => "<html><body>alerts</body></html>" } as AppContext["host"]["redeems"];
  const engine = new ChatOverlayEngine(ctx);
  engines.push(engine);
  await engine.start();
  return { dir, engine };
}
