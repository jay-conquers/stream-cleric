import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatusPill } from "../src/renderer/components/StatusPill";
import { launchBrowser, prepareBrowserTest, skipBrowserTest } from "./helpers/browser";

const found = prepareBrowserTest();
const cssPath = path.join("src", "renderer", "styles.css");

describe("desk layout", () => {
  it("lets the chat feed take the free space and lets the channel shrink before the viewer count", () => {
    const css = fs.readFileSync(cssPath, "utf8");
    expect(css).toMatch(/\.chat-column \{[^}]*display:\s*flex/s);
    expect(css).toMatch(/\.chat-column \{[^}]*flex-direction:\s*column/s);
    expect(css).toMatch(/\.chat-column > \.feed-wrap \{[^}]*flex:\s*1 1 auto/s);
    expect(css).toMatch(/\.chat-column\.with-mod > \.mod-log \{[^}]*flex:\s*0 0 190px/s);
    expect(css).not.toMatch(/\.chat-title/);
    expect(css).not.toMatch(/grid-template-rows:\s*minmax\(0,\s*1fr\)/);
  });

  it("scopes the shell banner layout rule to direct-child banners", () => {
    const css = fs.readFileSync(cssPath, "utf8");
    // The three-row shell layout is only for shell-level banners, so the
    // exception must be scoped with a child combinator: in-view `.banner`
    // elements must not demote the active view into the `auto` row.
    expect(css).toMatch(/\.shell:not\(:has\(> \.banner\)\)\s*\{[^}]*grid-template-rows:\s*auto\s+minmax\(0,\s*1fr\)/s);
    expect(css).not.toMatch(/:has\(\s*\.banner\s*\)/);
  });

  it.skipIf(skipBrowserTest(found))("keeps chat in place with the mod log open and shows the Twitch viewer count", async () => {
    const css = fs.readFileSync(cssPath);
    const twitch = renderToStaticMarkup(createElement(StatusPill, {
      label: "Twitch",
      state: "connected",
      detail: "Joined #examplechannel",
      viewers: 1234,
    }));
    const long = renderToStaticMarkup(createElement(StatusPill, {
      label: "Twitch",
      state: "connected",
      detail: "Joined #abcdefghijklmnopqrstuvwxy",
      viewers: 12345,
    }));
    const youtube = renderToStaticMarkup(createElement(StatusPill, {
      label: "YouTube",
      state: "live",
      detail: "Live",
      viewers: 8,
    }));
    const messages = [0, 1, 2, 3].map((index) => (
      `<article class="msg"><span class="platform twitch">T</span><div class="msg-main"><div class="msg-line"><span class="who">Ada</span><span class="body">Message ${index} stays in the main feed.</span></div></div><time>1:0${index} PM</time></article>`
    )).join("");
    const feed = `<div class="feed-wrap"><div class="feed">${messages}</div></div>`;
    const modlog = `<aside class="mod-log" data-testid="mod-log"><header><h2>Mod log</h2><span class="private-tag">Private</span></header><p class="count">No moderation actions yet.</p></aside>`;
    const toggle = `<div class="mod-toggle"><button type="button" class="text-button on">Hide mod log</button><span>Private to Stream Cleric.</span></div>`;
    const composer = `<form class="composer"><div class="composer-row"><textarea rows="2">Say something</textarea><button class="primary" type="button">Send</button></div></form>`;
    const column = (mod: boolean) => (
      `<section class="stage"><div class="shell"><header class="topbar"><div class="topbar-main"><strong>Chat</strong></div></header><div class="workspace"><section class="${mod ? "chat-column with-mod" : "chat-column"}">${feed}${mod ? modlog : ""}${toggle}${composer}</section></div></div></section>`
    );
    const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>.stage{height:640px}.stage .shell{height:100%}</style></head><body>
<header class="topbar" id="bar"><div class="topbar-main"><div class="brand"><div class="brand-copy"><strong class="brand-name">Stream Cleric</strong><span>examplechannel</span></div></div><div class="pills"><div id="twitch">${twitch}</div><div id="youtube">${youtube}</div></div><div class="top-actions"><button class="text-button on" type="button">Chat</button><button class="text-button" type="button">On stream</button><button class="text-button" type="button">Bot</button><button class="text-button" type="button">Stream info</button></div></div></header>
<div id="long-row" class="pills">${long}</div>
<div id="with-mod">${column(true)}</div>
<div id="no-mod">${column(false)}</div>
</body></html>`;

    const server = http.createServer((req, res) => {
      if (req.url === "/styles.css") {
        res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
        res.end(css);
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
      await page.setViewport({ width: 1280, height: 800 });
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
      await page.waitForFunction(() => {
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
            if (rule instanceof CSSStyleRule && rule.selectorText === ".chat-column") return rule.style.display === "flex";
          }
        }
        return false;
      });
      const measured = await page.evaluate(() => {
        function region(root: ParentNode) {
          function box(selector: string) {
            const node = root.querySelector(selector);
            if (!(node instanceof HTMLElement)) return null;
            const rect = node.getBoundingClientRect();
            return {
              top: rect.top,
              bottom: rect.bottom,
              height: rect.height,
              width: rect.width,
              left: rect.left,
              right: rect.right,
            };
          }
          const wrap = root.querySelector(".feed-wrap");
          const feed = root.querySelector(".feed");
          return {
            column: box(".chat-column"),
            title: box(".chat-title"),
            feed: box(".feed-wrap"),
            modlog: box(".mod-log"),
            feedFillsWrap: wrap instanceof HTMLElement && feed instanceof HTMLElement
              ? Math.abs(feed.clientHeight - wrap.clientHeight) < 2
              : false,
          };
        }
        function viewers(id: string) {
          const pill = document.querySelector(`#${id} .pill`);
          const count = pill?.querySelector(".viewers");
          if (!(pill instanceof HTMLElement) || !(count instanceof HTMLElement)) return null;
          const pillBox = pill.getBoundingClientRect();
          const countBox = count.getBoundingClientRect();
          const channel = pill.querySelector(".pill-channel");
          const word = pill.querySelector(".viewer-word");
          return {
            width: pillBox.width,
            inside: countBox.left >= pillBox.left - 0.5 && countBox.right <= pillBox.right + 0.5 && countBox.width > 24,
            word: word instanceof HTMLElement ? getComputedStyle(word).display : "",
            channelEllipsis: channel instanceof HTMLElement ? channel.scrollWidth > channel.clientWidth + 1 : false,
          };
        }
        return {
          withMod: region(document.querySelector("#with-mod")!),
          noMod: region(document.querySelector("#no-mod")!),
          twitch: viewers("twitch"),
          youtube: viewers("youtube"),
          long: viewers("long-row"),
        };
      });

      const withMod = measured.withMod;
      expect(withMod.title).toBeNull();
      expect(withMod.feed).not.toBeNull();
      expect(withMod.modlog).not.toBeNull();
      expect(withMod.column).not.toBeNull();
      expect(withMod.feed!.top).toBeLessThanOrEqual(withMod.column!.top + 2);
      expect(withMod.feed!.height).toBeGreaterThan(220);
      expect(withMod.feed!.bottom).toBeLessThanOrEqual(withMod.modlog!.top + 1);
      expect(withMod.modlog!.height).toBeGreaterThanOrEqual(180);
      expect(withMod.modlog!.height).toBeLessThanOrEqual(200);
      expect(withMod.feedFillsWrap).toBe(true);

      const noMod = measured.noMod;
      expect(noMod.title).toBeNull();
      expect(noMod.feed!.height).toBeGreaterThan(300);
      expect(noMod.feed!.top).toBeLessThanOrEqual(noMod.column!.top + 2);
      expect(noMod.feedFillsWrap).toBe(true);
      expect(noMod.modlog).toBeNull();

      expect(measured.twitch).toMatchObject({ inside: true, word: "inline", channelEllipsis: false });
      expect(measured.twitch!.width).toBeGreaterThan(160);
      expect(measured.twitch!.width).toBeLessThanOrEqual(316);
      expect(measured.youtube).toMatchObject({ inside: true, word: "inline", channelEllipsis: false });
      expect(measured.youtube!.width).toBeGreaterThan(120);
      expect(measured.youtube!.width).toBeLessThan(measured.twitch!.width);
      expect(measured.long).toMatchObject({ inside: true, word: "inline", channelEllipsis: true });
      expect(measured.long!.width).toBeLessThanOrEqual(316);
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  }, 60_000);
});
