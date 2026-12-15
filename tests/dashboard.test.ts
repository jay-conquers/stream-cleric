import { describe, expect, it } from "vitest";
import { dashboardReadiness, readinessSummary } from "../src/shared/dashboard";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { AuthState, ConnectionStatus } from "../src/shared/types";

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
