import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../src/shared/logger";
import { youtubeDesk } from "../src/main/youtube/desk";
import { readYoutubeTokens } from "../packages/bot/src/store";
import { YoutubeApiError } from "../src/shared/platform/youtube-api";
import {
  YOUTUBE_LIVE_POLL_MS,
  YoutubeLiveWatch,
} from "../src/shared/platform/youtube-live";
import {
  YOUTUBE_AUTH_CLIENT,
  YOUTUBE_AUTH_REVOKED,
  YOUTUBE_AUTH_SCOPE,
  YOUTUBE_OAUTH_SCOPE,
  YoutubeAuthError,
  refreshYoutubeAccessToken,
  youtubeRefreshClient,
} from "../src/shared/platform/youtube-oauth";
import { youtubeScopesCanQuery } from "../src/shared/platform/youtube-scope";
import { sharedQuotaMeter } from "../src/shared/platform/youtube-quota";
import { createRepeatGate } from "../src/shared/repeat-gate";
import type { AuthState } from "../src/shared/types";
import { YOUTUBE_NOT_LIVE, YoutubeLive } from "../src/shared/youtube/page-reader";
import { StatusPill } from "../src/renderer/components/StatusPill";
import { StreamInfoView } from "../src/renderer/components/StreamInfoView";

const CLIENT = "stored.apps.googleusercontent.com";
const CHANNEL = "UCbroadcaster000000000001";
const VIDEO = "livevideoli";

describe("youtube refresh client", () => {
  it("refreshes with the client that issued the saved token, not a different environment client", () => {
    expect(youtubeRefreshClient({
      tokenClientId: CLIENT,
      envClientId: "other.apps.googleusercontent.com",
      envClientSecret: "other-secret",
      storedClientId: CLIENT,
      storedClientSecret: "stored-secret",
    })).toEqual({ clientId: CLIENT, clientSecret: "stored-secret" });
    expect(youtubeRefreshClient({
      tokenClientId: "",
      envClientId: "env.apps.googleusercontent.com",
      envClientSecret: "env-secret",
      storedClientId: CLIENT,
      storedClientSecret: "stored-secret",
    })).toEqual({ clientId: "env.apps.googleusercontent.com", clientSecret: "env-secret" });
    expect(youtubeRefreshClient({
      tokenClientId: CLIENT,
      envClientId: CLIENT,
      envClientSecret: "",
      storedClientId: CLIENT,
      storedClientSecret: "stored-secret",
    }).clientSecret).toBe("stored-secret");
  });

  it("names an expired refresh token, a missing scope, and a rejected client", async () => {
    const client = { clientId: CLIENT, clientSecret: "stored-secret" };
    await expect(refreshYoutubeAccessToken(client, "refresh-old", async () => json({
      error: "invalid_grant",
      error_description: "Token has been expired or revoked.",
    }, 400))).rejects.toMatchObject({ kind: "revoked", message: YOUTUBE_AUTH_REVOKED });
    await expect(refreshYoutubeAccessToken(client, "refresh-old", async () => json({ error: "invalid_scope" }, 400))).rejects.toMatchObject({
      kind: "scope",
      message: YOUTUBE_AUTH_SCOPE,
    });
    await expect(refreshYoutubeAccessToken(client, "refresh-old", async () => json({ error: "invalid_client" }, 401))).rejects.toMatchObject({
      kind: "client",
      message: YOUTUBE_AUTH_CLIENT,
    });
    await expect(refreshYoutubeAccessToken(client, "refresh-old", async () => json({ error: "invalid_grant" }, 400))).rejects.toThrow(YoutubeAuthError);
    await expect(refreshYoutubeAccessToken(client, "refresh-old", async () => json({ error: "invalid_grant" }, 400))).rejects.not.toThrow(/did not finish the YouTube login/);
  });
});

describe("stored youtube login", () => {
  it("reads a pre-migration token file, including a blank camelCase field over a real refresh token", () => {
    expect(readYoutubeTokens({
      accessToken: "",
      access_token: "ya29.LEGACY",
      refreshToken: "",
      refresh_token: "refresh-legacy",
      client_id: CLIENT,
      expiry_date: 1,
      scope: `${YOUTUBE_OAUTH_SCOPE} openid`,
      channel_id: CHANNEL,
      title: "Example",
    })).toEqual({
      clientId: CLIENT,
      accessToken: "ya29.LEGACY",
      refreshToken: "refresh-legacy",
      expiresAt: 1,
      scopes: [YOUTUBE_OAUTH_SCOPE, "openid"],
      channelId: CHANNEL,
      title: "Example",
    });
    expect(readYoutubeTokens({ accessToken: "ya29.ONLY" })).toBeNull();
    expect(youtubeScopesCanQuery([])).toBe(true);
    expect(youtubeScopesCanQuery([YOUTUBE_OAUTH_SCOPE])).toBe(true);
    expect(youtubeScopesCanQuery(["openid"])).toBe(false);
  });

  it("refreshes the saved login and reads viewers and subscribers while a broadcast list can be empty", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-yt-auth-"));
    fs.writeFileSync(path.join(dir, "google-client.json"), JSON.stringify({ clientId: CLIENT, clientSecret: "stored-secret" }));
    fs.writeFileSync(path.join(dir, "youtube-tokens.json"), JSON.stringify({
      access_token: "ya29.OLD",
      refresh_token: "refresh-legacy",
      client_id: CLIENT,
      expiry_date: 1,
      scope: YOUTUBE_OAUTH_SCOPE,
      channel_id: CHANNEL,
      title: "Example",
    }));
    const bodies: string[] = [];
    let tokenCalls = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) {
        tokenCalls += 1;
        bodies.push(bodyText(init));
        return json({ access_token: "ya29.NEW", expires_in: 3600, scope: YOUTUBE_OAUTH_SCOPE });
      }
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer ya29.NEW");
      if (url.includes("/videos")) return json({ items: [{ liveStreamingDetails: { concurrentViewers: "9" } }] });
      if (url.includes("/channels")) return json({ items: [{ statistics: { subscriberCount: "40" } }] });
      if (url.includes("/liveBroadcasts")) return json({ items: [] });
      return json({});
    };
    const meter = sharedQuotaMeter();
    meter.usedUnits = 0;
    meter.consecutiveErrors = 0;
    meter.quotaExceeded = false;
    const log = new Logger(null);
    const desk = youtubeDesk(dir, { log, fetchImpl });
    await expect(desk.concurrentViewers(VIDEO)).resolves.toMatchObject({ count: 9, ended: false });
    await expect(desk.channelSubscribers()).resolves.toEqual({ status: "ok", count: 40 });
    await expect(desk.listOwnLiveBroadcasts()).resolves.toEqual([]);
    await expect(desk.concurrentViewers(VIDEO)).resolves.toMatchObject({ count: 9 });
    expect(tokenCalls).toBe(1);
    expect(bodies[0]).toContain(`client_id=${encodeURIComponent(CLIENT)}`);
    expect(bodies[0]).toContain("client_secret=stored-secret");
    expect(bodies[0]).toContain("refresh_token=refresh-legacy");
    expect(desk.state().connected).toBe(true);
    expect(desk.state().reconnect).toBeNull();
    expect(log.lines.join("\n")).not.toContain("failed");
    expect(log.lines.join("\n")).not.toContain("did not finish the YouTube login");
  });

  it("says when the refresh token is dead, logs that once, and does not call Google again", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-yt-revoked-"));
    fs.writeFileSync(path.join(dir, "google-client.json"), JSON.stringify({ clientId: CLIENT, clientSecret: "stored-secret" }));
    const log = new Logger(null);
    let tokenCalls = 0;
    const desk = youtubeDesk(dir, {
      log,
      fetchImpl: async () => {
        tokenCalls += 1;
        return json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
      },
    });
    desk.replace({
      clientId: CLIENT,
      accessToken: "ya29.OLD",
      refreshToken: "refresh-dead",
      expiresAt: 1,
      scopes: [YOUTUBE_OAUTH_SCOPE],
      channelId: CHANNEL,
      title: "Example",
    });
    await expect(desk.concurrentViewers(VIDEO)).resolves.toBeNull();
    await expect(desk.channelSubscribers()).resolves.toBeNull();
    await expect(desk.concurrentViewers(VIDEO)).resolves.toBeNull();
    expect(tokenCalls).toBe(1);
    expect(desk.state().connected).toBe(false);
    expect(desk.state().reconnect?.message).toBe(YOUTUBE_AUTH_REVOKED);
    const failed = log.lines.filter((line) => line.includes("youtube viewer count failed") || line.includes("youtube subscriber count failed"));
    expect(failed).toHaveLength(2);
    expect(failed.join("\n")).toContain(YOUTUBE_AUTH_REVOKED);
    expect(failed.join("\n")).not.toContain("did not finish the YouTube login");
    expect(log.lines.filter((line) => line.includes("youtube viewer count failed"))).toHaveLength(1);
  });

  it("does not keep asking Google when the saved login has no YouTube scope", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-yt-scope-"));
    const log = new Logger(null);
    let calls = 0;
    const desk = youtubeDesk(dir, {
      log,
      fetchImpl: async () => {
        calls += 1;
        return json({});
      },
    });
    desk.replace({
      clientId: CLIENT,
      accessToken: "ya29.OLD",
      refreshToken: "refresh-live",
      expiresAt: Date.now() + 60 * 60_000,
      scopes: ["openid"],
      channelId: CHANNEL,
      title: "Example",
    });
    await expect(desk.concurrentViewers(VIDEO)).resolves.toBeNull();
    await expect(desk.concurrentViewers(VIDEO)).resolves.toBeNull();
    expect(calls).toBe(0);
    expect(desk.state().reconnect?.message).toBe(YOUTUBE_AUTH_SCOPE);
    expect(log.lines.filter((line) => line.includes("youtube viewer count failed"))).toHaveLength(1);
  });
});

describe("no live youtube stream", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is offline in the pill and is not an error log from the page reader", async () => {
    const html = renderToStaticMarkup(
      createElement(StatusPill, { label: "YouTube", state: "offline", detail: YOUTUBE_NOT_LIVE, viewers: 4 }),
    );
    expect(html).toContain("state-offline");
    expect(html).not.toContain("state-error");
    expect(html).toContain(YOUTUBE_NOT_LIVE);
    expect(html).not.toContain("did not finish the YouTube login");

    const errors: string[] = [];
    const statuses: string[] = [];
    const live = new YoutubeLive({
      channelId: CHANNEL,
      onMessage: () => undefined,
      onDelete: () => undefined,
      onDeleteAuthor: () => undefined,
      onStatus: (status) => statuses.push(`${status.state}:${status.detail}`),
      log: { info() {}, error(message) { errors.push(message); } },
      fetchImpl: async () => new Response("<html>not live</html>", { status: 200 }),
      pollMs: 60_000,
    });
    live.start();
    await delay(50);
    live.stop();
    expect(statuses).toContain(`offline:${YOUTUBE_NOT_LIVE}`);
    expect(errors).toEqual([]);
  });

  it("does not log a live-watch error when YouTube says nothing is live, and logs a dead login once", async () => {
    vi.useFakeTimers();
    const errors: string[] = [];
    let mode: "offline" | "revoked" = "offline";
    const watch = new YoutubeLiveWatch({
      active: () => true,
      list: async () => {
        if (mode === "offline") throw new YoutubeApiError(403, "liveStreamingNotEnabled", "The user is not enabled for live streaming.");
        throw new YoutubeAuthError("revoked");
      },
      onMessages: () => undefined,
      remaining: () => 10_000,
      channelName: () => "Example",
      log: { info() {}, error(_message, fields) { errors.push(String(fields?.message ?? "")); } },
    });
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS);
    expect(errors).toEqual([]);
    mode = "revoked";
    watch.poke();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS * 4);
    expect(errors).toEqual([YOUTUBE_AUTH_REVOKED]);
    watch.stop();
  });
});

describe("youtube reconnect control", () => {
  it("offers Reconnect only when the saved login needs it", () => {
    const auth: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false };
    const props = {
      auth,
      stream: null,
      chatChannel: "",
      enabledIds: ["youtube"],
      onSave: async () => ({ results: [], stream: null }),
      onSearch: async () => [],
      onLogin: () => undefined,
      onOpenSettings: () => undefined,
      onYoutubeLogin: () => undefined,
    };
    const offline = renderToStaticMarkup(createElement(StreamInfoView, {
      ...props,
      youtube: { loggedIn: true, scopes: [YOUTUBE_OAUTH_SCOPE], title: "", reconnectMessage: null },
    }));
    expect(offline).not.toContain("Reconnect");
    expect(offline).not.toContain("did not finish the YouTube login");
    expect(offline).toContain("Update stream");

    const broken = renderToStaticMarkup(createElement(StreamInfoView, {
      ...props,
      youtube: { loggedIn: false, scopes: [YOUTUBE_OAUTH_SCOPE], title: "", reconnectMessage: YOUTUBE_AUTH_REVOKED },
    }));
    expect(broken).toContain('data-testid="youtube-reconnect"');
    expect(broken).toContain("Reconnect");
    expect(broken).toContain(YOUTUBE_AUTH_REVOKED);
    expect(broken).not.toContain("did not finish the YouTube login");
  });
});

describe("repeat gate", () => {
  it("lets the same failure through once per interval", () => {
    const gate = createRepeatGate(60_000);
    expect(gate.allow("viewer", 1_000)).toBe(true);
    expect(gate.allow("viewer", 30_000)).toBe(false);
    expect(gate.allow("subscriber", 30_000)).toBe(true);
    expect(gate.allow("viewer", 61_000)).toBe(true);
  });
});

describe("youtube upload surface (#433)", () => {
  it("reports upload readiness from the sender's scopes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-yt-upload-"));
    const desk = youtubeDesk(dir);
    expect(desk.uploadsConnected()).toBe(false);
    expect(desk.uploadsCanUpload()).toBe(false);
    desk.replace({
      clientId: CLIENT,
      accessToken: "ya29.OLD",
      refreshToken: "refresh-live",
      expiresAt: Date.now() + 60 * 60_000,
      scopes: [YOUTUBE_OAUTH_SCOPE],
      channelId: CHANNEL,
      title: "Example",
    });
    expect(desk.uploadsConnected()).toBe(true);
    expect(desk.uploadsCanUpload()).toBe(false);
    desk.replace({
      clientId: CLIENT,
      accessToken: "ya29.OLD",
      refreshToken: "refresh-live",
      expiresAt: Date.now() + 60 * 60_000,
      scopes: [YOUTUBE_OAUTH_SCOPE, "https://www.googleapis.com/auth/youtube.upload"],
      channelId: CHANNEL,
      title: "Example",
    });
    expect(desk.uploadsCanUpload()).toBe(true);
  });
});

function bodyText(init: RequestInit | undefined): string {
  const body = init?.body;
  if (typeof body === "string") return body;
  if (body instanceof URLSearchParams) return body.toString();
  return "";
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
