import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Fragment, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeskTabs } from "../src/renderer/components/DeskTabs";
import { GearIcon, PinIcon } from "../src/renderer/components/icons";
import { RedeemsView } from "../src/renderer/components/RedeemsView";
import { StatusPill } from "../src/renderer/components/StatusPill";
import { defaultTabs } from "../src/shared/desk-tabs";
import type { RedeemSnapshot } from "../src/shared/redeems";
import type { PlatformSelection } from "../src/shared/platform/selection";
import { launchBrowser, prepareBrowserTest, skipBrowserTest } from "./helpers/browser";

const found = prepareBrowserTest();
const cssPath = path.join("src", "renderer", "styles.css");
const iconPath = path.join("build", "icons", "128x128.png");
const BOTH: PlatformSelection = { confirmed: true, enabled: ["twitch", "youtube"] };

const QUIET: RedeemSnapshot = {
  status: "Log in with Twitch to hear channel points.",
  scopeMissing: false,
  canManage: false,
  overlayUrl: "http://127.0.0.1:4777/overlay",
  overlayCount: 0,
  overlayVersion: "",
  overlayHash: "",
  staleOverlay: false,
  soundFolder: "",
  rewards: [],
  hidden: [],
  queue: { current: null, pending: [] },
  alertVolume: 1,
};

function deskHtml(): string {
  const tabs = renderToStaticMarkup(createElement(DeskTabs, {
    view: "events",
    tabs: defaultTabs(),
    platforms: BOTH,
    onOpen: () => undefined,
    onHide: () => undefined,
    leading: createElement(Fragment, null,
      createElement("div", { className: "brand" },
        createElement("img", { src: "/icon.png", alt: "" }),
        createElement("div", { className: "brand-copy" },
          createElement("strong", { className: "brand-name" },
            createElement("span", { className: "brand-stream" }, "Stream"),
            " ",
            createElement("span", { className: "brand-cleric" }, "Cleric"),
          ),
          createElement("span", { title: "#examplechannel" }, "#examplechannel"),
        ),
      ),
      createElement("div", { className: "pills" },
        createElement(StatusPill, { label: "Twitch", state: "connected", detail: "Joined #examplechannel", viewers: 1234 }),
        createElement(StatusPill, { label: "YouTube", state: "live", detail: "Live", viewers: 8 }),
      ),
    ),
    before: createElement("button", { type: "button", className: "icon-button", title: "Keep Stream Cleric above other windows" },
      createElement(PinIcon, null),
      createElement("span", { className: "sr" }, "Always on top"),
    ),
    after: createElement("button", { type: "button", className: "icon-button", title: "Settings", "aria-pressed": false },
      createElement(GearIcon, null),
      createElement("span", { className: "sr" }, "Settings"),
    ),
  }));
  const panel = renderToStaticMarkup(createElement(RedeemsView, {
    state: QUIET,
    onLogin: () => undefined,
  }));
  return `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"></head><body><div class="shell"><header class="topbar">${tabs}</header><div class="workspace">${panel}</div></div></body></html>`;
}

describe("on stream sub row", () => {
  it("packs the second row to the end, on the same inset as the main tabs", () => {
    const css = fs.readFileSync(cssPath, "utf8");
    expect(css).toMatch(/\.desk-sub \{[^}]*justify-content:\s*flex-end/s);
    expect(css).toMatch(/\.desk-sub \{[^}]*flex-wrap:\s*wrap/s);
    expect(css).toMatch(/\.desk-sub \{[^}]*padding:\s*0 14px 10px/s);
    expect(css).toMatch(/\.topbar-main \{[^}]*padding:\s*10px 14px/s);
  });

  it.skipIf(skipBrowserTest(found))("lines up with the main tabs and wraps inside a narrow window", async () => {
    const css = fs.readFileSync(cssPath);
    const icon = fs.readFileSync(iconPath);
    const html = deskHtml();
    expect(html).toContain('data-testid="desk-sub"');
    // The Events tab is the merged Alerts & sounds page; Sound timers has no tab of its own.
    expect(html).toContain(">Alerts &amp; sounds<");
    expect(html).not.toContain('data-testid="desk-tab-sound-timers"');
    const server = http.createServer((req, res) => {
      if (req.url === "/styles.css") {
        res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
        res.end(css);
        return;
      }
      if (req.url === "/icon.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(icon);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;
    const browser = await launchBrowser(found);
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1180, height: 780, deviceScaleFactor: 1 });
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
      await page.waitForFunction(() => {
        const rule = [...document.styleSheets].flatMap((sheet) => {
          try {
            return [...sheet.cssRules];
          } catch {
            return [];
          }
        }).find((item) => item instanceof CSSStyleRule && item.selectorText === ".desk-sub");
        return rule instanceof CSSStyleRule && rule.style.justifyContent === "flex-end";
      });

      const measure = () => page.evaluate(() => {
        function box(node: Element) {
          const rect = node.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width };
        }
        const settings = document.querySelector("[title='Settings']");
        const main = document.querySelector(".topbar-main");
        const actions = document.querySelector(".top-actions");
        const brand = document.querySelector(".brand");
        const sub = [...document.querySelectorAll("[data-testid='desk-sub'] button")];
        if (!(settings instanceof HTMLElement) || !(main instanceof HTMLElement) || !(actions instanceof HTMLElement) || !(brand instanceof HTMLElement)) {
          return null;
        }
        const lines = new Map<number, HTMLElement[]>();
        for (const button of sub) {
          if (!(button instanceof HTMLElement)) continue;
          const top = Math.round(button.getBoundingClientRect().top);
          const row = lines.get(top) ?? [];
          row.push(button);
          lines.set(top, row);
        }
        const subBoxes = sub.map((button) => box(button));
        const clientWidth = document.documentElement.clientWidth;
        return {
          settings: box(settings),
          actions: box(actions),
          brand: box(brand),
          sub: subBoxes,
          lineCount: lines.size,
          lineRights: [...lines.values()].map((row) => Math.max(...row.map((button) => button.getBoundingClientRect().right))),
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth,
          overlapsMain: subBoxes.some((item) => item.top < main.getBoundingClientRect().bottom - 1),
          outside: subBoxes.some((item) => item.left < -0.5 || item.right > clientWidth + 0.5),
        };
      });

      const assertRow = (row: NonNullable<Awaited<ReturnType<typeof measure>>>, lines: number) => {
        expect(row.lineCount).toBe(lines);
        expect(row.overlapsMain).toBe(false);
        expect(row.outside).toBe(false);
        expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
        expect(row.actions.left).toBeGreaterThan(row.brand.right);
        expect(Math.abs(row.settings.right - (row.clientWidth - 14))).toBeLessThan(1);
        expect(row.actions.right).toBeCloseTo(row.settings.right, 0);
        for (const right of row.lineRights) expect(Math.abs(right - row.settings.right)).toBeLessThan(1);
        for (let i = 0; i < row.sub.length; i += 1) {
          for (let j = i + 1; j < row.sub.length; j += 1) {
            const a = row.sub[i]!;
            const b = row.sub[j]!;
            const separated = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
            expect(separated).toBe(true);
          }
        }
      };

      const normal = await measure();
      expect(normal).not.toBeNull();
      assertRow(normal!, 1);

      await page.setViewport({ width: 760, height: 560, deviceScaleFactor: 1 });
      const minWindow = await measure();
      expect(minWindow).not.toBeNull();
      assertRow(minWindow!, 1);

      const first = normal!.sub[0]!;
      const last = normal!.sub[normal!.sub.length - 1]!;
      const wrapWidth = Math.floor(last.right - first.left + 28) - 24;
      // The row holds four pages now that Sound timers joined Alerts & sounds, so it
      // measures about 310px. The floor only rules out a broken measurement.
      expect(wrapWidth).toBeGreaterThan(240);
      expect(wrapWidth).toBeLessThan(760);
      await page.setViewport({ width: wrapWidth, height: 560, deviceScaleFactor: 1 });
      const wrapped = await measure();
      expect(wrapped).not.toBeNull();
      expect(wrapped!.lineCount).toBeGreaterThan(1);
      expect(wrapped!.overlapsMain).toBe(false);
      expect(wrapped!.outside).toBe(false);
      for (const right of wrapped!.lineRights) expect(Math.abs(right - (wrapped!.clientWidth - 14))).toBeLessThan(1);
      if (wrapped!.settings.right <= wrapped!.clientWidth + 0.5) {
        for (const right of wrapped!.lineRights) expect(Math.abs(right - wrapped!.settings.right)).toBeLessThan(1);
      }
      for (let i = 0; i < wrapped!.sub.length; i += 1) {
        for (let j = i + 1; j < wrapped!.sub.length; j += 1) {
          const a = wrapped!.sub[i]!;
          const b = wrapped!.sub[j]!;
          const separated = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
          expect(separated).toBe(true);
        }
      }

      try {
        await fs.promises.mkdir("/opt/cursor/artifacts", { recursive: true });
        await page.setViewport({ width: 1180, height: 780, deviceScaleFactor: 2 });
        await page.screenshot({ path: "/opt/cursor/artifacts/on-stream-tabs-normal.png" });
        await page.setViewport({ width: 760, height: 560, deviceScaleFactor: 2 });
        await page.screenshot({ path: "/opt/cursor/artifacts/on-stream-tabs-min.png" });
        await page.setViewport({ width: wrapWidth, height: 560, deviceScaleFactor: 2 });
        await page.screenshot({ path: "/opt/cursor/artifacts/on-stream-tabs-narrow.png" });
      } catch {
        // The measurements above are the check. The pictures are for review.
      }
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  }, 60_000);
});
