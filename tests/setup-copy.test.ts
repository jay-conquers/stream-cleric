import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StreamInfoView } from "../src/renderer/components/StreamInfoView";
import { chatSetupBanner, channelTitleLock } from "../src/shared/setup-copy";
import type { AuthState } from "../src/shared/types";

const loggedOut: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false };
const loggedIn: AuthState = {
  loggedIn: true,
  login: "examplechannel",
  userId: "1",
  scopes: ["channel:manage:broadcast"],
  missingScopes: [],
  clientIdSet: true,
};

describe("twitch setup copy", () => {
  it("does not claim chat is being read when no channel is set", () => {
    expect(chatSetupBanner("")).toBe("Set a Twitch channel in Settings to read chat. Finish Twitch setup to edit the title and send chat.");
    expect(chatSetupBanner("")).not.toMatch(/already works/);
    expect(channelTitleLock("")).toBe("Set a Twitch channel in Settings to read chat. Log in to edit the title.");
    expect(chatSetupBanner("examplechannel")).toMatch(/Reading chat already works/);
    expect(channelTitleLock("examplechannel")).toBe("Log in to edit the title. Reading chat already works.");

    const empty = renderToStaticMarkup(createElement(StreamInfoView, {
      auth: loggedOut,
      stream: null,
      chatChannel: "",
      enabledIds: ["twitch"],
      onSave: async () => ({ results: [], stream: null }),
      onSearch: async () => [],
      onLogin: () => undefined,
      onOpenSettings: () => undefined,
    }));
    expect(empty).toContain("Set a Twitch channel in Settings to read chat.");
    expect(empty).not.toContain("Reading chat already works.");

    const reading = renderToStaticMarkup(createElement(StreamInfoView, {
      auth: loggedOut,
      stream: null,
      chatChannel: "examplechannel",
      enabledIds: ["twitch"],
      onSave: async () => ({ results: [], stream: null }),
      onSearch: async () => [],
      onLogin: () => undefined,
      onOpenSettings: () => undefined,
    }));
    expect(reading).toContain("Log in to edit the title. Reading chat already works.");

    const signedIn = renderToStaticMarkup(createElement(StreamInfoView, {
      auth: loggedIn,
      stream: { title: "Hello", gameId: "1", gameName: "Just Chatting", tags: [], language: "en", live: false, viewerCount: null, startedAt: null },
      chatChannel: "examplechannel",
      enabledIds: ["twitch"],
      onSave: async () => ({ results: [], stream: null }),
      onSearch: async () => [],
      onLogin: () => undefined,
      onOpenSettings: () => undefined,
    }));
    expect(signedIn).toContain("Hello");
    expect(signedIn).not.toContain("Reading chat already works.");
    expect(signedIn).not.toContain("Set a Twitch channel in Settings to read chat.");
  });
});
