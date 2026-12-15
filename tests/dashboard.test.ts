import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { dashboardReadiness, readinessSummary } from "../src/shared/dashboard";
import { overlayEndpoint } from "../src/shared/overlay-address";
import { StreamInfoCards } from "../src/renderer/components/StreamInfoCards";
import type { AuthState, ConnectionStatus, StreamInfo } from "../src/shared/types";

const AUTH_OUT: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: true };
const AUTH_IN: AuthState = { loggedIn: true, login: "examplechannel", userId: "123", scopes: [], missingScopes: [], clientIdSet: true };

function status(patch: Partial<Record<"twitch" | "youtube" | "kick", { state: string; detail: string }>> = {}, listening = true): ConnectionStatus {
  return {
    twitch: { state: "idle", detail: "", ...patch.twitch } as ConnectionStatus["twitch"],
    youtube: { state: "idle", detail: "", ...patch.youtube } as ConnectionStatus["youtube"],
    kick: { state: "idle", detail: "", ...patch.kick } as ConnectionStatus["kick"],
    overlay: overlayEndpoint(listening, "127.0.0.1", 4777),
  };
}

describe("dashboard readiness", () => {
  it("passes every check when the desk is connected, the bot is in, the overlay listens, and an alert is on", () => {
    const ready = dashboardReadiness({
      status: status({ twitch: { state: "connected", detail: "Joined #examplechannel" } }),
      auth: AUTH_IN,
      enabledIds: ["twitch"],
      bot: { connected: true, status: "Bot is connected." },
      enabledAlertCount: 3,
    });
    expect(ready.allOk).toBe(true);
    expect(ready.passed).toBe(ready.total);
    expect(ready.anyLive).toBe(false);
    expect(readinessSummary(ready)).toContain("ready to go live");
  });

  it("fails the Twitch check when signed out even if the socket looks connected", () => {
    const ready = dashboardReadiness({
      status: status({ twitch: { state: "connected", detail: "Joined #examplechannel" } }),
      auth: AUTH_OUT,
      enabledIds: ["twitch"],
      bot: { connected: true, status: "Bot is connected." },
      enabledAlertCount: 1,
    });
    const twitch = ready.items.find((item) => item.id === "twitch");
    expect(twitch?.ok).toBe(false);
    expect(twitch?.detail).toContain("Not signed in");
    expect(ready.allOk).toBe(false);
  });

  it("only lists enabled platforms, and flags live when any of them is broadcasting", () => {
    const ready = dashboardReadiness({
      status: status({ youtube: { state: "live", detail: "Live on YouTube" }, kick: { state: "live", detail: "" } }),
      auth: AUTH_OUT,
      enabledIds: ["youtube"],
      bot: null,
      enabledAlertCount: 0,
    });
    expect(ready.items.map((item) => item.id)).toEqual(["youtube", "bot", "overlay", "alerts"]);
    expect(ready.anyLive).toBe(true);
    expect(readinessSummary(ready)).toContain("You're live");
  });

  it("marks the bot check as not ready until the first snapshot lands, and alerts off as not ready", () => {
    const ready = dashboardReadiness({
      status: status({}, false),
      auth: AUTH_IN,
      enabledIds: [],
      bot: null,
      enabledAlertCount: 0,
    });
    expect(ready.items.find((item) => item.id === "bot")?.ok).toBe(false);
    expect(ready.items.find((item) => item.id === "overlay")?.ok).toBe(false);
    expect(ready.items.find((item) => item.id === "alerts")?.ok).toBe(false);
    expect(ready.passed).toBe(0);
  });
});

const STREAM: StreamInfo = {
  title: "The run continues",
  gameId: "509658",
  gameName: "King's Field II",
  tags: ["retro"],
  language: "en",
  live: true,
  viewerCount: 12,
  startedAt: "2026-12-14T02:00:00.000Z",
};

describe("dashboard stream info cards", () => {
  it("shows each enabled platform's current title and category with an edit button when editing is allowed", () => {
    const html = renderToStaticMarkup(
      createElement(StreamInfoCards, {
        enabledIds: ["twitch", "youtube", "kick"],
        auth: AUTH_IN,
        stream: STREAM,
        youtube: { loggedIn: true, scopes: [], title: "SaGa prep stream" },
        kick: { loggedIn: true, scopes: ["channel:write"], title: "Kick hangout", categoryId: "1", categoryName: "Just Chatting" },
        onSave: () => Promise.resolve({ results: [], stream: null }),
        onSearch: () => Promise.resolve([]),
      }),
    );
    expect(html).toContain("The run continues");
    expect(html).toContain("King&#x27;s Field II");
    expect(html).toContain("SaGa prep stream");
    expect(html).toContain("YouTube Studio");
    expect(html).toContain("Kick hangout");
    expect(html).toContain("Just Chatting");
    expect(html.match(/>Edit</g)?.length).toBe(3);
  });

  it("shows the sign-in note instead of an edit button when a platform cannot be edited", () => {
    const html = renderToStaticMarkup(
      createElement(StreamInfoCards, {
        enabledIds: ["twitch"],
        auth: AUTH_OUT,
        stream: null,
        youtube: { loggedIn: false, scopes: [], title: "" },
        kick: { loggedIn: false, scopes: [], title: "", categoryId: "", categoryName: "" },
        onSave: () => Promise.resolve({ results: [], stream: null }),
        onSearch: () => Promise.resolve([]),
      }),
    );
    expect(html).toContain("No title set.");
    expect(html).toContain("Sign in on Twitch");
    expect(html).not.toContain(">Edit<");
  });
});
