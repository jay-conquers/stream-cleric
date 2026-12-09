import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Fragment, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeskTabs } from "../src/renderer/components/DeskTabs";
import { GearIcon, PinIcon } from "../src/renderer/components/icons";
import { StatusPill } from "../src/renderer/components/StatusPill";
import { defaultTabs } from "../src/shared/desk-tabs";
import type { PlatformSelection } from "../src/shared/platform/selection";
import { launchBrowser, prepareBrowserTest, skipBrowserTest } from "./helpers/browser";

const found = prepareBrowserTest();
const cssPath = path.join("src", "renderer", "styles.css");
const iconPath = path.join("build", "icons", "128x128.png");
const BOTH: PlatformSelection = { confirmed: true, enabled: ["twitch", "youtube"] };

const WIDTHS = [760, 900, 1000, 1280] as const;

function brand(): ReactNode {
  return createElement("div", { className: "brand" },
    createElement("img", { src: "/icon.png", alt: "" }),
    createElement("div", { className: "brand-copy" },
      createElement("strong", { className: "brand-name" },
        createElement("span", { className: "brand-stream" }, "Stream"),
        " ",
        createElement("span", { className: "brand-cleric" }, "Cleric"),
      ),
      createElement("span", { title: "Not signed in" }, "Not signed in"),
    ),
  );
}

function header(...pills: ReactNode[]): string {
  return renderToStaticMarkup(createElement(DeskTabs, {
    view: "desk",
    tabs: defaultTabs(),
    platforms: BOTH,
    onOpen: () => undefined,
    onHide: () => undefined,
    leading: createElement(Fragment, null, brand(), createElement("div", { className: "pills" }, ...pills)),
    before: createElement("button", { type: "button", className: "icon-button", title: "Keep Stream Cleric above other windows" },
      createElement(PinIcon, null),
      createElement("span", { className: "sr" }, "Always on top"),
    ),
    after: createElement("button", { type: "button", className: "icon-button", title: "Settings" },
      createElement(GearIcon, null),
      createElement("span", { className: "sr" }, "Settings"),
    ),
  }));
}

function page(): string {
  const unset = header(
    createElement(StatusPill, { label: "Twitch", state: "idle", detail: "Set a Twitch channel in Settings." }),
    createElement(StatusPill, { label: "YouTube", state: "idle", detail: "Set a YouTube channel ID in Settings." }),
  );
  const dropped = header(
    createElement(StatusPill, {
      label: "Twitch",
      state: "reconnecting",
      detail: "Disconnected. Retrying in 2s.",
      channel: "#qalocal",
    }),
    createElement(StatusPill, { label: "YouTube", state: "idle", detail: "Set a YouTube channel ID in Settings." }),
  );
  const twitchOnly = header(createElement(StatusPill, {
    label: "Twitch",
    state: "reconnecting",
    detail: "Disconnected. Retrying in 12s.",
    channel: "#qalocal",
  }));
  const joined = header(
    createElement(StatusPill, { label: "Twitch", state: "connected", detail: "Joined #qalocal", channel: "#qalocal", viewers: 1234 }),
    createElement(StatusPill, { label: "YouTube", state: "idle", detail: "Set a YouTube channel ID in Settings." }),
  );
  const three = header(
    createElement(StatusPill, { label: "Twitch", state: "idle", detail: "Set a Twitch channel in Settings." }),
    createElement(StatusPill, { label: "YouTube", state: "idle", detail: "Set a YouTube channel ID in Settings." }),
    createElement(StatusPill, { label: "Kick", state: "idle", detail: "Set a Kick channel in Settings." }),
  );
  const counted = header(
    createElement(StatusPill, {
      label: "Twitch",
      state: "connected",
      detail: "Joined #abcdefghijklmnopqrstuvwxy",
      viewers: 12345,
    }),
    createElement(StatusPill, { label: "YouTube", state: "live", detail: "Live with a title that is longer than the pill", viewers: 8 }),
  );
  const sections = [
    ["unset", unset],
    ["dropped", dropped],
    ["twitch-only", twitchOnly],
    ["joined", joined],
    ["three", three],
    ["counted", counted],
  ] as const;
  const body = sections.map(([id, html]) => `<header class="topbar" id="${id}">${html}</header>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"></head><body>${body}</body></html>`;
}

interface PillBox {
  label: string;
  width: number;
  insideBar: boolean;
  nameInside: boolean;
  detailWidth: number;
  detailEllipsis: boolean;
  detailText: string;
  channelWidth: number;
  channelEllipsis: boolean;
  channelText: string;
  viewersInside: boolean;
  aria: string;
  sameRowAsBrand: boolean;
}

interface RowSnapshot {
  scrollWidth: number;
  clientWidth: number;
  settingsInside: boolean;
  actionsAfterBrand: boolean;
  pills: PillBox[];
}

describe("header status pills", () => {
  it.skipIf(skipBrowserTest(found))("keeps every platform pill readable from the minimum window through a normal width", async () => {
    const css = fs.readFileSync(cssPath);
    const icon = fs.readFileSync(iconPath);
    const html = page();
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
      const browserPage = await browser.newPage();
      await browserPage.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
      await browserPage.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
      await browserPage.waitForFunction(() => {
        const rule = [...document.styleSheets].flatMap((sheet) => {
          try {
            return [...sheet.cssRules];
          } catch {
            return [];
          }
        }).find((item) => item instanceof CSSStyleRule && item.selectorText === ".pills > .pill");
        return rule instanceof CSSStyleRule && rule.style.flexShrink === "1";
      });

      const measure = () => browserPage.evaluate(() => {
        function box(node: Element) {
          const rect = node.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
        }
        const clientWidth = document.documentElement.clientWidth;
        const rows: Record<string, RowSnapshot> = {};
        for (const bar of document.querySelectorAll<HTMLElement>("header.topbar")) {
          const brand = bar.querySelector(".brand");
          const settings = bar.querySelector("[title='Settings']");
          const actions = bar.querySelector(".top-actions");
          if (!(brand instanceof HTMLElement) || !(settings instanceof HTMLElement) || !(actions instanceof HTMLElement)) continue;
          const brandBox = box(brand);
          const settingsBox = box(settings);
          const barBox = box(bar);
          const pills = [...bar.querySelectorAll<HTMLElement>(".pill")].map((pill) => {
            const pillBox = box(pill);
            const name = pill.querySelector(".pill-name");
            const detail = pill.querySelector(".pill-detail");
            const channel = pill.querySelector(".pill-channel");
            const viewers = pill.querySelector(".viewers");
            const nameBox = name instanceof HTMLElement ? box(name) : null;
            const detailBox = detail instanceof HTMLElement ? box(detail) : null;
            const channelBox = channel instanceof HTMLElement ? box(channel) : null;
            const viewersBox = viewers instanceof HTMLElement ? box(viewers) : null;
            const detailStyle = detail instanceof HTMLElement ? getComputedStyle(detail) : null;
            return {
              label: name?.textContent ?? "",
              width: pillBox.width,
              insideBar: pillBox.left >= barBox.left - 0.5
                && pillBox.right <= barBox.right + 0.5
                && pillBox.top >= barBox.top - 0.5
                && pillBox.bottom <= barBox.bottom + 0.5
                && pillBox.right <= clientWidth + 0.5
                && pillBox.height > 16,
              nameInside: nameBox !== null && nameBox.width > 16 && nameBox.left >= pillBox.left + 8 && nameBox.right <= pillBox.right - 4,
              detailWidth: detailBox?.width ?? 0,
              detailEllipsis: detailStyle?.textOverflow === "ellipsis",
              detailText: detail?.textContent ?? "",
              channelWidth: channelBox?.width ?? 0,
              channelEllipsis: channel instanceof HTMLElement ? channel.scrollWidth > channel.clientWidth + 1 : false,
              channelText: channel?.textContent ?? "",
              viewersInside: viewersBox === null || (viewersBox.left >= pillBox.left - 0.5 && viewersBox.right <= pillBox.right + 0.5 && viewersBox.width > 20),
              aria: pill.getAttribute("aria-label") ?? "",
              sameRowAsBrand: Math.abs(pillBox.top - brandBox.top) < 8,
            };
          });
          rows[bar.id] = {
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth,
            settingsInside: settingsBox.right <= clientWidth + 0.5 && settingsBox.left >= 0 && settingsBox.width > 30,
            actionsAfterBrand: box(actions).left > brandBox.right,
            pills,
          };
        }
        return rows;
      });

      const shots: Record<string, Record<string, RowSnapshot>> = {};
      for (const width of WIDTHS) {
        await browserPage.setViewport({ width, height: 700, deviceScaleFactor: 1 });
        shots[String(width)] = await measure();
      }

      for (const width of WIDTHS) {
        const rows = shots[String(width)]!;
        for (const [id, row] of Object.entries(rows)) {
          expect(row.scrollWidth, `${id} @ ${width}`).toBeLessThanOrEqual(row.clientWidth + 1);
          expect(row.settingsInside, `${id} settings @ ${width}`).toBe(true);
          expect(row.actionsAfterBrand, `${id} actions @ ${width}`).toBe(true);
          expect(row.pills.length, `${id} count @ ${width}`).toBeGreaterThan(0);
          for (const pill of row.pills) {
            expect(pill.insideBar, `${id} ${pill.label} inside @ ${width} (${pill.width}px)`).toBe(true);
            expect(pill.nameInside, `${id} ${pill.label} name @ ${width}`).toBe(true);
            expect(pill.width, `${id} ${pill.label} width @ ${width}`).toBeGreaterThan(96);
            expect(pill.width, `${id} ${pill.label} cap @ ${width}`).toBeLessThanOrEqual(316);
          }
        }

        const unset = rows.unset!;
        expect(unset.pills.map((pill) => pill.label)).toEqual(["Twitch", "YouTube"]);
        expect(unset.pills[0]!.aria).toBe("Set a Twitch channel in Settings.");
        expect(unset.pills[1]!.aria).toBe("Set a YouTube channel ID in Settings.");
        expect(unset.pills[1]!.detailText).toContain("Set a YouTube channel ID in Settings.");
        expect(unset.pills[1]!.detailEllipsis).toBe(true);
        expect(unset.pills[1]!.detailWidth).toBeGreaterThan(48);

        const dropped = rows.dropped!;
        expect(dropped.pills[0]!.channelText).toBe("#qalocal");
        expect(dropped.pills[0]!.channelWidth).toBeGreaterThan(40);
        expect(dropped.pills[0]!.channelEllipsis, `channel stays whole @ ${width}`).toBe(false);
        expect(dropped.pills[0]!.detailText).toBe("Disconnected. Retrying in 2s.");
        expect(dropped.pills[0]!.aria).toBe("Disconnected. Retrying in 2s.");
        expect(dropped.pills[0]!.detailWidth).toBeGreaterThan(72);
        expect(dropped.pills[1]!.label).toBe("YouTube");

        const alone = rows["twitch-only"]!;
        expect(alone.pills).toHaveLength(1);
        expect(alone.pills[0]!.channelText).toBe("#qalocal");
        expect(alone.pills[0]!.detailText).toBe("Disconnected. Retrying in 12s.");
        expect(alone.pills[0]!.detailWidth).toBeGreaterThan(72);

        const three = rows.three!;
        expect(three.pills.map((pill) => pill.label)).toEqual(["Twitch", "YouTube", "Kick"]);

        const counted = rows.counted!;
        expect(counted.pills[0]!.viewersInside).toBe(true);
        expect(counted.pills[0]!.channelEllipsis).toBe(true);
        expect(counted.pills[1]!.viewersInside).toBe(true);
      }

      const wide = shots["1280"]!;
      for (const id of ["unset", "dropped", "joined", "three", "counted"]) {
        expect(wide[id]!.pills.every((pill) => pill.sameRowAsBrand), `${id} stays on the main row at 1280`).toBe(true);
      }
      expect(wide.joined!.pills[0]!.channelEllipsis).toBe(false);
      expect(wide.joined!.pills[0]!.width).toBeLessThan(wide.joined!.pills[1]!.width);
      expect(wide.dropped!.pills[0]!.channelEllipsis).toBe(false);

      for (const width of [760, 900, 1000]) {
        expect(shots[String(width)]!.unset!.pills[0]!.sameRowAsBrand, `unset wraps @ ${width}`).toBe(false);
        expect(shots[String(width)]!.dropped!.pills[0]!.sameRowAsBrand, `dropped wraps @ ${width}`).toBe(false);
        expect(shots[String(width)]!.three!.pills[0]!.sameRowAsBrand, `three wraps @ ${width}`).toBe(false);
      }
      expect(shots["900"]!["twitch-only"]!.pills[0]!.sameRowAsBrand).toBe(true);
      expect(shots["760"]!["twitch-only"]!.pills[0]!.sameRowAsBrand).toBe(false);
      expect(shots["1280"]!["twitch-only"]!.pills[0]!.sameRowAsBrand).toBe(true);
      expect(shots["1000"]!.three!.pills.every((pill) => !pill.sameRowAsBrand)).toBe(true);
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  }, 60_000);
});
