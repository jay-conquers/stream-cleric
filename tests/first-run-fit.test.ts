import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KickRelayDialog } from "../src/renderer/components/KickRelayNotice";
import { FirstRunPlatforms } from "../src/renderer/components/PlatformPicker";
import { launchBrowser, prepareBrowserTest, skipBrowserTest } from "./helpers/browser";

const found = prepareBrowserTest();
const cssPath = path.join("src", "renderer", "styles.css");
const both = { confirmed: false, enabled: ["twitch", "youtube"], kickAcknowledged: false };

describe("first-run cards at the minimum window", () => {
  it.skipIf(skipBrowserTest(found))("keeps Continue, Skip, and the Kick confirmation on screen at 760×560", async () => {
    const css = fs.readFileSync(cssPath);
    const card = (step: "platforms" | "twitch") => renderToStaticMarkup(createElement(FirstRunPlatforms, {
      initial: both,
      initialStep: step,
      busy: false,
      error: null,
      onContinue: () => undefined,
    }));
    const kick = renderToStaticMarkup(createElement(KickRelayDialog, {
      confirmLabel: "Continue",
      onCancel: () => undefined,
      onConfirm: () => undefined,
    }));
    const frame = (id: string, html: string) => `<div id="${id}" class="frame">${html}</div>`;
    const pageHtml = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;height:560px} .frame{width:760px;height:560px;position:relative;overflow:hidden}</style></head><body>${frame("platforms", card("platforms"))}${frame("twitch", card("twitch"))}${kick}</body></html>`;
    const server = http.createServer((req, res) => {
      if (req.url === "/styles.css") {
        res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
        res.end(css);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(pageHtml);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;
    const browser = await launchBrowser(found);
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 760, height: 560 });
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
      const measured = await page.evaluate(() => {
        function inside(frameId: string, selector: string) {
          const frame = document.getElementById(frameId);
          const button = frame?.querySelector(selector);
          if (!(frame instanceof HTMLElement) || !(button instanceof HTMLElement)) return null;
          const frameBox = frame.getBoundingClientRect();
          const buttonBox = button.getBoundingClientRect();
          return {
            top: buttonBox.top,
            bottom: buttonBox.bottom,
            height: buttonBox.height,
            frameBottom: frameBox.bottom,
            fits: buttonBox.top >= frameBox.top - 1 && buttonBox.bottom <= frameBox.bottom + 1 && buttonBox.height > 20,
          };
        }
        const confirm = document.querySelector("[data-testid='kick-relay-confirm']");
        const confirmBox = confirm instanceof HTMLElement ? confirm.getBoundingClientRect() : null;
        const box = document.querySelector("#platforms .check-row input[type='checkbox']");
        const boxStyle = box instanceof HTMLElement ? getComputedStyle(box) : null;
        const boxRect = box instanceof HTMLElement ? box.getBoundingClientRect() : null;
        return {
          continue: inside("platforms", "[data-testid='first-run-continue']"),
          save: inside("twitch", "button.primary"),
          skip: inside("twitch", "button.ghost"),
          confirm: confirmBox
            ? { top: confirmBox.top, bottom: confirmBox.bottom, height: confirmBox.height, window: window.innerHeight }
            : null,
          twitchCheck: boxRect && boxStyle && box instanceof HTMLInputElement
            ? {
                width: boxRect.width,
                height: boxRect.height,
                padTop: boxStyle.paddingTop,
                padBottom: boxStyle.paddingBottom,
                checked: box.checked,
              }
            : null,
        };
      });
      expect(measured.continue?.fits).toBe(true);
      expect(measured.save?.fits).toBe(true);
      expect(measured.skip?.fits).toBe(true);
      expect(measured.confirm).not.toBeNull();
      expect(measured.confirm!.height).toBeGreaterThan(20);
      expect(measured.confirm!.top).toBeGreaterThanOrEqual(0);
      expect(measured.confirm!.bottom).toBeLessThanOrEqual(measured.confirm!.window + 1);
      expect(measured.twitchCheck).not.toBeNull();
      expect(measured.twitchCheck!.checked).toBe(true);
      expect(measured.twitchCheck!.width).toBeGreaterThanOrEqual(14);
      expect(measured.twitchCheck!.width).toBeLessThanOrEqual(20);
      expect(measured.twitchCheck!.height).toBeGreaterThanOrEqual(14);
      expect(measured.twitchCheck!.padTop).toBe("0px");
      expect(measured.twitchCheck!.padBottom).toBe("0px");
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  }, 60_000);
});
