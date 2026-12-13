// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const happy = (globalThis as { happyDOM?: { settings: { disableIframePageLoading: boolean } } }).happyDOM;
if (happy) happy.settings.disableIframePageLoading = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ChatFeed } from "../src/renderer/components/ChatFeed";
import { ChatOverlayView } from "../src/renderer/components/ChatOverlayView";
import type { StreamClericApi } from "../src/shared/api";
import { defaultChatOverlayFile, type ChatOverlayStyle } from "../src/shared/chat-overlay";
import type { ChatMessage } from "../src/shared/types";

const channelId = "UC1234567890123456789012";

function line(patch: Partial<ChatMessage> & Pick<ChatMessage, "id" | "plainText">): ChatMessage {
  return {
    platform: "twitch",
    channel: "examplechannel",
    username: "ada",
    displayName: "Ada",
    color: "#bf94ff",
    badges: [],
    segments: [{ type: "text", text: patch.plainText }],
    timestamp: Date.now(),
    kind: "chat",
    ...patch,
  };
}

const messages: ChatMessage[] = [
  line({ id: "viewer", plainText: "viewer-line" }),
  line({
    id: "handle",
    platform: "youtube",
    username: "@JayConquers250",
    displayName: "@JayConquers250",
    plainText: "handle-line",
  }),
  line({
    id: "host",
    username: "brandnew",
    displayName: "Brand New",
    authorId: "9999",
    plainText: "host-line",
    badges: [{ kind: "broadcaster", label: "HOST", set: "broadcaster", version: "1" }],
  }),
  line({
    id: "bot",
    username: "brandnew",
    displayName: "Brand New",
    authorId: "4242",
    plainText: "bot-line",
    badges: [],
  }),
  line({
    id: "owner",
    platform: "youtube",
    username: "New Handle",
    displayName: "New Handle",
    authorId: "UCsomeoneelse000000000000",
    plainText: "owner-line",
    badges: [{ kind: "owner", label: "OWNER" }],
  }),
  line({
    id: "channel",
    platform: "youtube",
    username: "New Handle",
    displayName: "New Handle",
    authorId: channelId,
    plainText: "channel-line",
    badges: [],
  }),
];

describe("chat overlay hide controls", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  it("hides @ handles and own messages in the overlay preview and keeps them in the chat feed", async () => {
    const base = defaultChatOverlayFile();
    const preset: ChatOverlayStyle = {
      ...base.presets[0]!,
      hiddenUsers: ["@JayConquers250"],
      hideCommands: false,
      hideOwnMessages: false,
    };
    const file = { ...base, presets: [preset, ...base.presets.slice(1)] };
    const recorded: { preset: ChatOverlayStyle | null } = { preset: null };
    window.streamCleric = {
      onEvent: () => () => undefined,
      overlayLayoutState: async () => ({ active: false }),
      ttsState: async () => ({ builtin: { volume: 100 } }),
      soundTimersState: async () => ({ volume: 1 }),
      shoutoutClipState: async () => ({ volume: 1, normalizeLoudness: true }),
      saveChatPreset: async (next: ChatOverlayStyle) => {
        recorded.preset = next;
        return { ...file, presets: file.presets.map((item) => (item.id === next.id ? next : item)) };
      },
    } as unknown as StreamClericApi;

    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        createElement(
          "div",
          null,
          createElement(ChatFeed, { messages }),
          createElement(ChatOverlayView, {
            file,
            messages,
            enabledIds: ["twitch", "youtube"],
            overlayUrl: "http://127.0.0.1:4777/overlay/chat",
            onFile: () => undefined,
            fonts: [],
            authorIdentity: { ids: ["4242", channelId] },
          }),
        ),
      );
    });

    const feed = () => host?.querySelector("[data-testid=chat-feed]")?.textContent ?? "";
    const preview = () => host?.querySelector(".overlay-log")?.textContent ?? "";
    expect(feed()).toContain("handle-line");
    expect(feed()).toContain("host-line");
    expect(feed()).toContain("bot-line");
    expect(feed()).toContain("owner-line");
    expect(feed()).toContain("channel-line");
    expect(feed()).toContain("viewer-line");

    const box = host.querySelector<HTMLInputElement>("#overlay-hide-own");
    expect(box?.checked).toBe(false);
    expect(preview()).toContain("viewer-line");
    expect(preview()).toContain("host-line");
    expect(preview()).toContain("bot-line");
    expect(preview()).toContain("owner-line");
    expect(preview()).toContain("channel-line");
    expect(preview()).not.toContain("handle-line");

    await act(async () => {
      box?.click();
      // Poll for the re-render instead of sleeping a fixed span: the click
      // saves the preset and re-renders the preview without the hidden lines.
      const start = Date.now();
      while (preview().includes("host-line") || recorded.preset?.hideOwnMessages !== true) {
        if (Date.now() - start > 4_000) throw new Error("timed out waiting for the preview to hide the own lines");
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    });

    expect(box?.checked).toBe(true);
    expect(preview()).toContain("viewer-line");
    expect(preview()).not.toContain("host-line");
    expect(preview()).not.toContain("bot-line");
    expect(preview()).not.toContain("owner-line");
    expect(preview()).not.toContain("channel-line");
    expect(preview()).not.toContain("handle-line");
    expect(feed()).toContain("handle-line");
    expect(feed()).toContain("host-line");
    expect(feed()).toContain("bot-line");
    expect(feed()).toContain("owner-line");
    expect(feed()).toContain("channel-line");
    expect(recorded.preset?.hideOwnMessages).toBe(true);
  });
});
