import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildChatOverlayPage } from "../src/main/chat/page";
import { PAGE_CSP, pageCspResponse } from "../src/main/page-csp";
import { buildCombinedOverlay, buildLayoutShell } from "../src/main/redeems/combined-overlay";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { buildWidgetDocument } from "../src/main/widget-document";
import { brand } from "../src/shared/brand";
import type { LayoutMessage } from "../src/shared/overlay-layout";
import { WIDGET_CSP } from "../src/shared/widget-sandbox";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function scriptSrc(policy: string): string | undefined {
  return policy.split("; ").find((part) => part.startsWith("script-src "));
}

function inlineScriptCount(html: string): number {
  const blocks = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? [];
  return blocks.filter((block) => !/\ssrc\s*=/i.test(block) && block.replace(/<\/?script\b[^>]*>/gi, "").trim().length > 0).length;
}

describe("packaged renderer content security policy", () => {
  it("keeps script-src limited to the app origin", () => {
    expect(scriptSrc(PAGE_CSP)).toBe("script-src 'self'");
    const applied = pageCspResponse(`${brand.protocol}://app/index.html`, {
      "Content-Type": ["text/html; charset=utf-8"],
      "content-security-policy": ["script-src 'unsafe-inline'"],
    });
    expect(applied.responseHeaders?.["Content-Type"]).toEqual(["text/html; charset=utf-8"]);
    expect(applied.responseHeaders?.["Content-Security-Policy"]).toEqual([PAGE_CSP]);
    expect(applied.responseHeaders?.["content-security-policy"]).toBeUndefined();
    expect(scriptSrc(String(applied.responseHeaders?.["Content-Security-Policy"]))).toBe("script-src 'self'");
  });

  it("sets the policy on the desk pages and leaves other responses untouched", () => {
    const pages = [
      `${brand.protocol}://app/index.html`,
      `${brand.protocol}://app/confirm.html`,
      `${brand.protocol}://APP/assets/index.js`,
    ];
    for (const url of pages) {
      expect(pageCspResponse(url, undefined)).toEqual({
        responseHeaders: { "Content-Security-Policy": [PAGE_CSP] },
      });
    }

    const overlayHeaders = {
      "Content-Type": ["text/html; charset=utf-8"],
      "Cache-Control": ["no-store"],
    };
    const widgetHeaders = {
      ...overlayHeaders,
      "Content-Security-Policy": [WIDGET_CSP],
    };
    const untouched = [
      "http://127.0.0.1:4777/overlay?editor=1",
      "http://localhost:4777/overlay/chat",
      "http://[::1]:4777/overlay/alerts",
      "http://127.0.0.1:4777/overlay/widget/01234567-89ab-cdef-0123-456789abcdef",
      "https://clips.twitch.tv/embed?clip=Slug&parent=127.0.0.1",
      "http://127.0.0.1:5273/",
      "file:///tmp/index.html",
      `${brand.protocol}://app.evil/index.html`,
      `${brand.protocol}://app@evil/index.html`,
      `${brand.protocol}:app/index.html`,
      "not a url",
      "",
    ];
    for (const url of untouched) {
      expect(pageCspResponse(url, overlayHeaders).responseHeaders, url).toBe(overlayHeaders);
      expect(pageCspResponse(url, widgetHeaders).responseHeaders, url).toBe(widgetHeaders);
      expect(pageCspResponse(url, undefined)).toEqual({});
    }
    expect(widgetHeaders["Content-Security-Policy"]).toEqual([WIDGET_CSP]);
    expect(scriptSrc(WIDGET_CSP)).toBe("script-src 'unsafe-inline'");
    expect(WIDGET_CSP).toContain("connect-src 'none'");
  });

  it("does not replace headers on an app response it copies", () => {
    const original = {
      "Content-Security-Policy": ["default-src 'none'"],
      "X-Frame-Options": ["DENY"],
    };
    const applied = pageCspResponse(`${brand.protocol}://app/index.html`, original);
    expect(original["Content-Security-Policy"]).toEqual(["default-src 'none'"]);
    expect(applied.responseHeaders).not.toBe(original);
    expect(applied.responseHeaders?.["X-Frame-Options"]).toEqual(["DENY"]);
  });

  it("leaves the overlay preview's inline scripts out of the renderer policy", () => {
    const alerts = buildAlertsPage("0.28.0").html;
    const chat = buildChatOverlayPage("0.28.0").html;
    const combined = buildCombinedOverlay({ alertsHtml: alerts, chatHtml: chat, layer: "both", preset: "" });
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
        widgets: [],
      },
    };
    const editor = buildLayoutShell({ alertsHtml: alerts, message, editor: true });
    const widget = buildWidgetDocument({ html: "<p>Goal</p>", css: "", js: "postMessage({v:1,type:'ready'})" });
    expect(inlineScriptCount(alerts)).toBeGreaterThan(0);
    expect(inlineScriptCount(chat)).toBeGreaterThan(0);
    expect(inlineScriptCount(combined)).toBeGreaterThan(1);
    expect(inlineScriptCount(editor)).toBeGreaterThan(1);
    expect(inlineScriptCount(widget)).toBeGreaterThan(1);
    expect(widget).not.toContain("<script src");

    const previewHeaders = { "Content-Type": ["text/html; charset=utf-8"], "Cache-Control": ["no-store"] };
    expect(pageCspResponse("http://127.0.0.1:4777/overlay?editor=1", previewHeaders).responseHeaders).toBe(previewHeaders);
    const servedWidget = {
      ...previewHeaders,
      "Content-Security-Policy": [WIDGET_CSP],
    };
    expect(pageCspResponse("http://127.0.0.1:4777/overlay/widget/01234567-89ab-cdef-0123-456789abcdef", servedWidget).responseHeaders).toBe(servedWidget);
  });

  it("loads the desk through external scripts", () => {
    for (const file of ["src/renderer/index.html", "src/renderer/confirm.html"]) {
      const html = readFileSync(path.join(root, file), "utf8");
      const blocks = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? [];
      expect(blocks.length, file).toBeGreaterThan(0);
      for (const block of blocks) {
        expect(block, file).toMatch(/^<script\b[^>]*\ssrc="/);
        expect(block.replace(/^<script\b[^>]*>|<\/script>$/g, "").trim(), file).toBe("");
      }
      expect(html, file).not.toMatch(/\s(?:on\w+|href)\s*=\s*["']javascript:/i);
    }
  });
});
