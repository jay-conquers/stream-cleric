import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatFeed } from "../src/renderer/components/ChatFeed";
import { assertPublicHttpUrl, chatLinksOpenable, publicHttpUrl, splitChatLinks } from "../src/shared/chat-link";
import type { ChatMessage } from "../src/shared/types";

function line(patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m1",
    platform: "twitch",
    channel: "example",
    username: "ace",
    displayName: "Ace",
    color: "#ffffff",
    badges: [{ kind: "mod", label: "MOD" }],
    segments: [{ type: "text", text: "see https://example.com/clip." }],
    plainText: "see https://example.com/clip.",
    timestamp: Date.parse("2026-12-10T00:00:00Z"),
    kind: "chat",
    ...patch,
  };
}

describe("chat links", () => {
  it("opens http and https from the broadcaster or a moderator only", () => {
    expect(chatLinksOpenable(line())).toBe(true);
    expect(chatLinksOpenable(line({ badges: [{ kind: "broadcaster", label: "Broadcaster" }] }))).toBe(true);
    expect(chatLinksOpenable(line({ badges: [{ kind: "owner", label: "Owner" }] }))).toBe(true);
    expect(chatLinksOpenable(line({ badges: [{ kind: "vip", label: "VIP" }] }))).toBe(false);
    expect(chatLinksOpenable(line({ badges: [{ kind: "sub", label: "Sub" }] }))).toBe(false);
    expect(chatLinksOpenable(line({ badges: [] }))).toBe(false);
    expect(chatLinksOpenable(line({ platform: "youtube", badges: [{ kind: "broadcaster", label: "Broadcaster" }] }))).toBe(false);
    expect(chatLinksOpenable(line({ platform: "kick", badges: [{ kind: "mod", label: "MOD" }] }))).toBe(false);
  });

  it("keeps the scheme check to http and https and drops trailing punctuation", () => {
    expect(splitChatLinks("see https://example.com/clip.")).toEqual([
      { type: "text", text: "see " },
      { type: "link", text: "https://example.com/clip", href: "https://example.com/clip" },
      { type: "text", text: "." },
    ]);
    expect(splitChatLinks("https://en.wikipedia.org/wiki/Foo_(bar) next")).toEqual([
      { type: "link", text: "https://en.wikipedia.org/wiki/Foo_(bar)", href: "https://en.wikipedia.org/wiki/Foo_(bar)" },
      { type: "text", text: " next" },
    ]);
    expect(splitChatLinks("javascript:alert(1) and http://user:pass@example.com/a")).toEqual([
      { type: "text", text: "javascript:alert(1) and http://user:pass@example.com/a" },
    ]);
    expect(publicHttpUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(publicHttpUrl("file:///tmp/a")).toBeNull();
    expect(publicHttpUrl("javascript:alert(1)")).toBeNull();
    expect(() => assertPublicHttpUrl("data:text/html,hi")).toThrow(/cannot be opened/);
    expect(assertPublicHttpUrl("http://example.com/b")).toBe("http://example.com/b");
  });

  it("renders a moderator link in the desk and leaves a viewer link as text", () => {
    const mod = renderToStaticMarkup(createElement(ChatFeed, { messages: [line()] }));
    expect(mod).toContain('data-testid="chat-link"');
    expect(mod).toContain('href="https://example.com/clip"');
    expect(mod).not.toContain("https://example.com/clip.");

    const viewer = renderToStaticMarkup(createElement(ChatFeed, { messages: [line({ id: "m2", badges: [{ kind: "vip", label: "VIP" }] })] }));
    expect(viewer).not.toContain('data-testid="chat-link"');
    expect(viewer).toContain("https://example.com/clip.");
  });

  it("does not link the OBS chat overlay", () => {
    const chat = readFileSync("src/overlay/chat.ts", "utf8");
    expect(chat).not.toContain("openChatLink");
    expect(chat).not.toContain("chat-link");
    expect(chat).not.toContain("<a");
    expect(chat).toContain("createTextNode");
  });
});
