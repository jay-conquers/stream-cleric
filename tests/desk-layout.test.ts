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
  it("lets the chat feed take the free space and gives the Safety rail a column of its own", () => {
    const css = fs.readFileSync(cssPath, "utf8");
    expect(css).toMatch(/\.chat-column \{[^}]*display:\s*flex/s);
    expect(css).toMatch(/\.chat-column \{[^}]*flex-direction:\s*column/s);
    expect(css).toMatch(/\.chat-column > \.feed-wrap \{[^}]*flex:\s*1 1 auto/s);
    // The Chat view with the Safety rail open is two columns, the way the dashboard is: the feed column, then a rail 300–360px wide.
    expect(css).toMatch(/\.workspace\.with-safety \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(300px, 3[0-5]\dpx\)/);
    // The rail keeps its title and Shield mode in place; the rest scrolls inside the rail, not the page.
    expect(css).toMatch(/\.safety-rail \{[^}]*display:\s*flex;[^}]*flex-direction:\s*column/s);
    expect(css).toMatch(/\.safety-head, \.safety-pinned \{ flex: 0 0 auto; \}/);
    expect(css).toMatch(/\.safety-body \{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/s);
    // The rail is never closed or hidden by a window width. It is not named in any media query, and nothing sets it off.
    const mediaQueries = [...css.matchAll(/@media[^{]*\{([\s\S]*?)\n\}/g)].map((match) => match[1]).join("\n");
    expect(mediaQueries).not.toMatch(/safety-rail|with-safety|safety-body/);
    expect(css).not.toMatch(/\.safety-rail[^{]*\{[^}]*display:\s*none/);
    expect(css).not.toMatch(/\.workspace\.with-safety[^{]*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)\s*\}/);
    // The old mod-log strip under the feed is gone, with its class.
    expect(css).not.toMatch(/\.with-mod/);
    expect(css).not.toMatch(/\.mod-toggle/);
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

  it.skipIf(skipBrowserTest(found))("keeps chat in place beside the Safety rail, with Shield mode pinned, and shows the Twitch viewer count", async () => {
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
    const toggle = (open: boolean) => `<div class="safety-toggle"><button type="button" class="${open ? "text-button on" : "text-button"}">${open ? "Hide Safety" : "Safety"}</button><span>Private to Stream Cleric.</span></div>`;
    const composer = `<form class="composer"><div class="composer-row"><textarea rows="2">Say something</textarea><button class="primary" type="button">Send</button></div></form>`;
    // The real rail, with a queue and a log long enough to scroll inside it. It is loaded here, inside
    // the browser case, so the CSS checks above run on their own.
    const { SafetyRail } = await import("../src/renderer/components/SafetyRail");
    const rows = Array.from({ length: 12 }, (_, index) => index);
    const rail = renderToStaticMarkup(createElement(SafetyRail, {
      enabledIds: ["twitch"],
      modLog: {
        actions: rows.map((index) => ({ id: `log-${index}`, platform: "twitch" as const, channel: "examplechannel", timestamp: 1, action: "timeout" as const, actor: "modbot", target: `viewer${index}`, durationSeconds: 10, reason: "", summary: `Timed out viewer${index} for 10 minutes` })),
        enabled: true,
        twitchMissingReadScopes: false,
        youtubeConnected: false,
      },
      unbanQueue: {
        requests: rows.map((index) => ({ id: `req-${index}`, userId: String(index), userLogin: `viewer${index}`, userName: `viewer${index}`, text: `Please unban me ${index}`, createdAt: 1 })),
        canResolve: true,
      },
      modSettings: { settings: null, shield: { active: false, moderatorName: "", lastActivatedAt: null }, canManageSettings: true, canManageShield: true },
      blockedTerms: { terms: [], canManage: true },
    }));
    const column = (open: boolean) => (
      `<section class="stage"><div class="shell"><header class="topbar"><div class="topbar-main"><strong>Chat</strong></div></header><div class="${open ? "workspace with-safety" : "workspace"}"><section class="chat-column">${feed}${toggle(open)}${composer}</section>${open ? rail : ""}</div></div></section>`
    );
    const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>.stage{height:640px}.stage .shell{height:100%}</style></head><body>
<header class="topbar" id="bar"><div class="topbar-main"><div class="brand"><div class="brand-copy"><strong class="brand-name">Stream Cleric</strong><span>examplechannel</span></div></div><div class="pills"><div id="twitch">${twitch}</div><div id="youtube">${youtube}</div></div><div class="top-actions"><button class="text-button on" type="button">Chat</button><button class="text-button" type="button">On stream</button><button class="text-button" type="button">Bot</button><button class="text-button" type="button">Stream info</button></div></div></header>
<div id="long-row" class="pills">${long}</div>
<div id="with-rail">${column(true)}</div>
<div id="no-rail">${column(false)}</div>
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
      const layout = (): unknown => page.evaluate(() => {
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
          const body = root.querySelector<HTMLElement>(".safety-body");
          const rail = root.querySelector<HTMLElement>(".safety-rail");
          const shield = root.querySelector<HTMLElement>('[data-testid="shield-mode"]');
          const log = root.querySelector<HTMLElement>("#safety-mod-log");
          const shieldTop = shield?.getBoundingClientRect().top ?? null;
          const logTop = log?.getBoundingClientRect().top ?? null;
          // Scroll the rail's own body to its end, then read where the pinned block and a scrolled section ended up.
          if (body) body.scrollTop = 1_000_000;
          return {
            workspace: box(".workspace"),
            column: box(".chat-column"),
            title: box(".chat-title"),
            feed: box(".feed-wrap"),
            feedFillsWrap: wrap instanceof HTMLElement && feed instanceof HTMLElement
              ? Math.abs(feed.clientHeight - wrap.clientHeight) < 2
              : false,
            rail: box(".safety-rail"),
            body: box(".safety-body"),
            bodyOverflowY: body ? getComputedStyle(body).overflowY : "",
            bodyScrolls: body ? body.scrollTop > 100 : false,
            railItselfScrolls: rail ? rail.scrollHeight > rail.clientHeight + 1 : false,
            shield: box('[data-testid="shield-mode"]'),
            // Shield mode sits outside the part that scrolls, so it keeps its place while that part moves.
            shieldPinned: Boolean(body && shield) && !body!.contains(shield!) && shieldTop !== null && Math.abs(shield!.getBoundingClientRect().top - shieldTop) < 1,
            logScrolledAway: logTop !== null && log !== null && logTop - log.getBoundingClientRect().top > 100,
            modLogInRail: Boolean(rail?.querySelector('[data-testid="mod-log"]')),
            modLogUnderFeed: Boolean(root.querySelector(".chat-column > .mod-log")),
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
          withRail: region(document.querySelector("#with-rail")!),
          noRail: region(document.querySelector("#no-rail")!),
          twitch: viewers("twitch"),
          youtube: viewers("youtube"),
          long: viewers("long-row"),
        };
      });
      const measured = await layout() as {
        withRail: Record<string, unknown>;
        noRail: Record<string, unknown>;
        twitch: { width: number } | null;
        youtube: { width: number } | null;
        long: { width: number } | null;
      };

      const withRail = measured.withRail;
      const rail = withRail.rail as { top: number; height: number; width: number; left: number; right: number };
      const column = withRail.column as { top: number; height: number; width: number; right: number };
      const workspace = withRail.workspace as { top: number; height: number; width: number; right: number };
      const feed = withRail.feed as { top: number; height: number };
      expect(withRail.title).toBeNull();
      // The feed keeps its column and its height: the rail takes nothing from under it.
      expect(feed).not.toBeNull();
      expect(feed.top).toBeLessThanOrEqual(column.top + 2);
      expect(feed.height).toBeGreaterThan(220);
      expect(withRail.feedFillsWrap).toBe(true);
      expect(withRail.modLogUnderFeed).toBe(false);
      // The rail is a second column beside the chat column, 300–360px wide and as tall as the workspace.
      expect(rail).not.toBeNull();
      expect(rail.left).toBeGreaterThanOrEqual(column.right - 1);
      expect(Math.abs(rail.right - workspace.right)).toBeLessThanOrEqual(1);
      expect(rail.width).toBeGreaterThanOrEqual(300);
      expect(rail.width).toBeLessThanOrEqual(360);
      expect(rail.top).toBeLessThanOrEqual(workspace.top + 2);
      expect(Math.abs(rail.height - workspace.height)).toBeLessThanOrEqual(2);
      expect(column.width).toBeGreaterThan(rail.width);
      // The rail scrolls inside itself, under a title and Shield control that stay put.
      expect(withRail.bodyOverflowY).toBe("auto");
      expect(withRail.bodyScrolls).toBe(true);
      expect(withRail.railItselfScrolls).toBe(false);
      expect(withRail.modLogInRail).toBe(true);
      expect(withRail.shield).not.toBeNull();
      expect(withRail.shieldPinned).toBe(true);
      expect(withRail.logScrolledAway).toBe(true);

      const noRail = measured.noRail;
      const fullColumn = noRail.column as { top: number; width: number; right: number };
      const fullWorkspace = noRail.workspace as { width: number; right: number };
      const fullFeed = noRail.feed as { top: number; height: number };
      // Closed, the chat column is the whole workspace, exactly as it was without the rail.
      expect(noRail.title).toBeNull();
      expect(noRail.rail).toBeNull();
      expect(noRail.modLogInRail).toBe(false);
      expect(fullFeed.height).toBeGreaterThan(300);
      expect(fullFeed.top).toBeLessThanOrEqual(fullColumn.top + 2);
      expect(noRail.feedFillsWrap).toBe(true);
      expect(Math.abs(fullColumn.right - fullWorkspace.right)).toBeLessThanOrEqual(1);
      expect(Math.abs(fullColumn.width - fullWorkspace.width)).toBeLessThanOrEqual(1);

      expect(measured.twitch).toMatchObject({ inside: true, word: "inline", channelEllipsis: false });
      expect(measured.twitch!.width).toBeGreaterThan(160);
      expect(measured.twitch!.width).toBeLessThanOrEqual(316);
      expect(measured.youtube).toMatchObject({ inside: true, word: "inline", channelEllipsis: false });
      expect(measured.youtube!.width).toBeGreaterThan(120);
      expect(measured.youtube!.width).toBeLessThan(measured.twitch!.width);
      expect(measured.long).toMatchObject({ inside: true, word: "inline", channelEllipsis: true });
      expect(measured.long!.width).toBeLessThanOrEqual(316);

      // The narrowest window the desk allows (760px): the rail is still open beside the feed, and Shield mode is still in view.
      await page.setViewport({ width: 760, height: 560 });
      const narrow = (await layout() as { withRail: Record<string, unknown> }).withRail;
      const narrowRail = narrow.rail as { top: number; height: number; width: number; left: number };
      const narrowColumn = narrow.column as { width: number; right: number };
      const narrowShield = narrow.shield as { top: number; bottom: number } | null;
      expect(narrowRail.width).toBeGreaterThanOrEqual(300);
      expect(narrowRail.left).toBeGreaterThanOrEqual(narrowColumn.right - 1);
      expect(narrowRail.height).toBeGreaterThan(200);
      expect(narrowColumn.width).toBeGreaterThan(300);
      expect(narrowShield).not.toBeNull();
      expect(narrowShield!.bottom).toBeLessThanOrEqual(narrowRail.top + narrowRail.height + 1);
      expect(narrow.shieldPinned).toBe(true);
      expect(narrow.feedFillsWrap).toBe(true);
    } finally {
      await browser.close();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  }, 60_000);
});
