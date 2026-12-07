import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const CHROME = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((file) => fs.existsSync(file));
const PUPPETEER = "/tmp/chrome-check/node_modules/puppeteer-core/lib/cjs/puppeteer/puppeteer-core.js";
const require = createRequire(import.meta.url);

describe("overlay docs", () => {
  const readme = fs.readFileSync(path.join("README.md"), "utf8");
  const speech = fs.readFileSync(path.join("docs", "tts.md"), "utf8");
  const widgets = fs.readFileSync(path.join("docs", "widgets.md"), "utf8");

  it("describes the editor, the one source, the pin, and that live OBS is still pending", () => {
    for (const text of [readme, speech, widgets]) {
      expect(text).toMatch(/layout editor/i);
      expect(text).toMatch(/\?layout=/);
      expect(text).toMatch(/127\.0\.0\.1:4777\/overlay/);
      expect(text).toMatch(/Live OBS testing is still pending/);
    }
    expect(readme).toContain("Use the layout editor");
    expect(readme).toContain("program scene");
    expect(readme).toContain("Event list");
    expect(readme).toContain("Preview test");
    expect(readme).toContain("sandbox");
    expect(readme).toContain("registries.json");
    expect(readme).toContain("docs/widgets.md");
    expect(speech).toContain("docs/widgets.md");
    expect(speech).toContain("not a converter");
    expect(widgets).toMatch(/not a converter/i);
    expect(widgets).toContain("colorpicker");
    expect(widgets).toContain("store-set");
    expect(widgets).not.toMatch(/rewrites four things/);
    expect(readme).toContain("{twitch.game|Offline}");
    expect(readme).toContain("Primary platform");
    expect(readme).toContain("Read Twitch subscriber count");
    expect(readme).toContain("Read YouTube member count");
    expect(readme).toContain("Include fonts");
    expect(readme).toContain("Missing font: ");
    expect(readme).toContain("Upload font");
    expect(readme).toContain("Smooth edges");
    expect(widgets).toContain("live:twitch.game");
    expect(widgets).toContain('"type": "live"');
    expect(widgets).toContain("Uses the installed font Example Face.");
    expect(widgets).toContain("Example Face is unavailable.");
    expect(widgets).toContain("connect-src 'none'");
    expect(widgets).toContain("primaryPlatform");
    expect(widgets).toContain("Reads the subscriber count");
    expect(widgets).toContain("Reads the member count. The count stays unknown until you allow it in Settings.");
    expect(speech).toContain("Smooth edges");
    expect(readme + widgets + speech).not.toMatch(/Comic Sans|decapi\.me/i);
  });

  it("keeps resize handles at 24px and does not animate the editor when motion is reduced", () => {
    const css = fs.readFileSync(path.join("src", "renderer", "styles.css"), "utf8");
    expect(css).toMatch(/\.layout-handle\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;/s);
    expect(css).toMatch(/@media \(prefers-reduced-motion:\s*reduce\)/);
  });

  it.skipIf(!CHROME || !fs.existsSync(PUPPETEER))("draws a 24px handle in the browser", async () => {
    const css = fs.readFileSync(path.join("src", "renderer", "styles.css"));
    const server = http.createServer((req, res) => {
      if (req.url === "/styles.css") {
        res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
        res.end(css);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!doctype html><link rel=\"stylesheet\" href=\"/styles.css\"><button class=\"layout-handle\" data-testid=\"resize-se\"></button>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;
    const browser = await launchBrowser(CHROME ?? "");
    try {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
      const box = await page.$eval("[data-testid='resize-se']", (node) => {
        const rect = node.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      });
      expect(box).toEqual({ width: 24, height: 24 });
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });
});

interface BrowserLike {
  newPage(): Promise<{
    goto(url: string, options: { waitUntil: string }): Promise<unknown>;
    $eval<T>(selector: string, fn: (node: Element) => T): Promise<T>;
  }>;
  close(): Promise<void>;
}

function launchBrowser(executablePath: string): Promise<BrowserLike> {
  const loaded = require(PUPPETEER) as { launch?: (options: object) => Promise<BrowserLike>; default?: { launch: (options: object) => Promise<BrowserLike> } };
  const launch = loaded.launch ?? loaded.default?.launch;
  if (!launch) throw new Error("puppeteer did not load");
  return launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
}
