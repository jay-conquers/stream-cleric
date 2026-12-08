import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { launchBrowser, prepareBrowserTest, skipBrowserTest } from "./helpers/browser";

const found = prepareBrowserTest();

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
    expect(readme).toContain("Move things around");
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
    expect(readme).toContain("Show subscriber count");
    expect(readme).toContain("Show member count");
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

  it.skipIf(skipBrowserTest(found))("draws a 24px handle in the browser", async () => {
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
    const browser = await launchBrowser(found);
    try {
      const page = await browser.newPage();
      // Nothing follows the link, so DOMContentLoaded can run before the sheet.
      // An unstyled button is 16 by 6. Wait until .layout-handle is actually loaded.
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
      await page.waitForFunction(() => {
        const node = document.querySelector("[data-testid='resize-se']");
        if (!(node instanceof Element)) return false;
        for (let i = 0; i < document.styleSheets.length; i += 1) {
          const sheet = document.styleSheets[i];
          if (!sheet) continue;
          let rules: CSSRuleList;
          try {
            rules = sheet.cssRules;
          } catch {
            continue;
          }
          for (let j = 0; j < rules.length; j += 1) {
            const rule = rules[j];
            if (rule instanceof CSSStyleRule && rule.selectorText === ".layout-handle") return true;
          }
        }
        return false;
      });
      const box = await page.$eval("[data-testid='resize-se']", (node) => {
        const rect = node.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      });
      expect(box).toEqual({ width: 24, height: 24 });
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  }, 60_000);
});
