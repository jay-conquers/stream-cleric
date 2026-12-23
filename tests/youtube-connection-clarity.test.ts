import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { YoutubeDesk } from "../src/main/youtube/desk";
import { YoutubeAccountLogin } from "../packages/bot/src/platform/youtube-account";
import { OpenExternalFallback, openExternalOrFallback } from "../src/renderer/external-open";
import { YoutubeAccounts, TwitchBotAccount } from "../src/renderer/components/settings/AccountsSection";
import { YOUTUBE_NO_CHANNEL_MESSAGE, YoutubeApiError, YoutubeDataApi } from "../src/shared/platform/youtube-api";
import { YOUTUBE_OAUTH_PATH, YOUTUBE_OAUTH_PORT, YOUTUBE_OAUTH_SCOPE } from "../src/shared/platform/youtube-oauth";
import { YoutubeQuotaMeter } from "../src/shared/platform/youtube-quota";
import { BOT_SLOT_NOTE, CHANNEL_SLOT_NOTE } from "../src/shared/platform/connection-clarity";
import type { YoutubeDeskState } from "../src/shared/youtube/desk-state";

const CLIENT = "stored.apps.googleusercontent.com";

describe("YouTube identity lookup", () => {
  it("maps only the empty-items channelNotFound case to the Brand Account message", async () => {
    const empty = new YoutubeDataApi({ token: async () => "token", fetchImpl: async () => json({ items: [] }) });
    const emptyError = await empty.myChannel().catch((err: unknown) => err);
    expect(emptyError).toBeInstanceOf(YoutubeApiError);
    expect((emptyError as YoutubeApiError).status).toBe(404);
    expect((emptyError as YoutubeApiError).reason).toBe("channelNotFound");
    expect((emptyError as Error).message).toBe(YOUTUBE_NO_CHANNEL_MESSAGE);

    const forbidden = new YoutubeDataApi({
      token: async () => "token",
      fetchImpl: async () => json({ error: { errors: [{ reason: "forbidden" }] } }, 403),
    });
    const forbiddenError = await forbidden.myChannel().catch((err: unknown) => err);
    expect(forbiddenError).toBeInstanceOf(YoutubeApiError);
    expect((forbiddenError as Error).message).not.toBe(YOUTUBE_NO_CHANNEL_MESSAGE);
    expect((forbiddenError as Error).message).toMatch(/refused/i);

    const other404 = new YoutubeDataApi({
      token: async () => "token",
      fetchImpl: async () => json({ error: { errors: [{ reason: "notFound" }] } }, 404),
    });
    const other404Error = await other404.myChannel().catch((err: unknown) => err);
    expect(other404Error).toBeInstanceOf(YoutubeApiError);
    expect((other404Error as Error).message).toBe("YouTube returned HTTP 404.");
  });

  it("fails a bot login with the Brand Account message when the identity has no channel", async () => {
    const result = await botLogin(async () => json({ items: [] }));
    expect(result.notes.at(-1)).toBe(YOUTUBE_NO_CHANNEL_MESSAGE);
    expect(result.saved).toBe(false);
  });

  it("leaves other bot login failures alone", async () => {
    const result = await botLogin(async () => json({ error: { errors: [{ reason: "forbidden" }] } }, 403));
    expect(result.notes.at(-1)).not.toBe(YOUTUBE_NO_CHANNEL_MESSAGE);
    expect(result.notes.at(-1)).toMatch(/refused/i);
  });

  it("fails a channel login with the Brand Account message and does not claim connected on the loopback page", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-yt-clarity-"));
    fs.writeFileSync(path.join(dir, "google-client.json"), JSON.stringify({ clientId: CLIENT, clientSecret: "secret" }));
    const desk = new YoutubeDesk(dir, undefined, async (input) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) {
        return json({ access_token: "ya29.NEW", refresh_token: "refresh-new", expires_in: 3600, scope: YOUTUBE_OAUTH_SCOPE });
      }
      if (url.includes("/channels")) return json({ items: [] });
      return json({}, 404);
    });

    await desk.connectDesk();
    const login = desk.state().login;
    expect(login).not.toBeNull();
    const state = new URL(login!.verificationUri).searchParams.get("state") ?? "";
    const page = await deliverYoutubeCallback(state);
    expect(page).toContain("Approval received");
    expect(page).not.toContain("is connected");

    await until(() => desk.state().status === YOUTUBE_NO_CHANNEL_MESSAGE);
    expect(desk.state().connected).toBe(false);
    expect(desk.state().status).toBe(YOUTUBE_NO_CHANNEL_MESSAGE);
  });
});

describe("YouTube login recovery", () => {
  it("cancels a waiting login so the next connect starts fresh", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-yt-recovery-"));
    fs.writeFileSync(path.join(dir, "google-client.json"), JSON.stringify({ clientId: CLIENT, clientSecret: "secret" }));
    const desk = new YoutubeDesk(dir);
    try {
      await desk.connectDesk();
      expect(desk.state().login).not.toBeNull();
      expect(desk.state().purpose).toBe("desk");

      desk.cancel();
      expect(desk.state().login).toBeNull();
      expect(desk.state().purpose).toBeNull();

      // The first loopback listener closes asynchronously; let the port free
      // before the same desk starts its next login.
      await untilPortFree(YOUTUBE_OAUTH_PORT);
      await expect(desk.connectDesk()).resolves.toBeUndefined();
      expect(desk.state().login).not.toBeNull();
      expect(desk.state().purpose).toBe("desk");
    } finally {
      desk.cancel();
      await untilPortFree(YOUTUBE_OAUTH_PORT);
    }
  });
});

describe("account connection clarity", () => {
  it("confirms each slot with the verified name and notes the empty other slot", () => {
    const channelOnly = youtubeHtml(desk("Example Channel"), null);
    expect(channelOnly).toContain("Channel connected as Example Channel.");
    expect(channelOnly).toContain(CHANNEL_SLOT_NOTE);
    expect(channelOnly).not.toContain(BOT_SLOT_NOTE);

    const botOnly = youtubeHtml(null, "Cleric Bot");
    expect(botOnly).toContain("Bot account connected as Cleric Bot.");
    expect(botOnly).toContain(BOT_SLOT_NOTE);
    expect(botOnly).not.toContain(CHANNEL_SLOT_NOTE);

    const both = youtubeHtml(desk("Example Channel"), "Cleric Bot");
    expect(both).toContain("Channel connected as Example Channel.");
    expect(both).toContain("Bot account connected as Cleric Bot.");
    expect(both).not.toContain(CHANNEL_SLOT_NOTE);
    expect(both).not.toContain(BOT_SLOT_NOTE);
  });

  it("uses the same cross-slot note for the Twitch bot card", () => {
    const channelOnly = renderToStaticMarkup(
      createElement(TwitchBotAccount, {
        channelConnected: true,
        login: null,
        botLogin: null,
        busy: false,
        canConnect: true,
        error: null,
        onConnect: () => undefined,
        onLogout: () => undefined,
      }),
    );
    expect(channelOnly).toContain(CHANNEL_SLOT_NOTE);
    expect(channelOnly).toContain("Bot account: not connected.");

    const both = renderToStaticMarkup(
      createElement(TwitchBotAccount, {
        channelConnected: true,
        login: null,
        botLogin: "ClericBot",
        busy: false,
        canConnect: true,
        error: null,
        onConnect: () => undefined,
        onLogout: () => undefined,
      }),
    );
    expect(both).toContain("Bot account connected as ClericBot.");
    expect(both).not.toContain(CHANNEL_SLOT_NOTE);
  });

  it("keeps the channel and bot actions in separate, labelled slots", () => {
    const html = youtubeHtml(null, null);
    expect(html).toContain('data-testid="youtube-channel-slot"');
    expect(html).toContain('data-testid="youtube-bot-slot"');
    expect(html).toContain("Connects the Google account for the YouTube channel you stream on.");
    expect(html).toContain("Connects a separate Google account for chat posts and moderation.");
    expect(html).toContain('aria-label="Connect YouTube channel account"');
    expect(html).toContain('aria-label="Connect YouTube bot account"');
  });

  it("shows the address to copy when the host cannot open a browser", async () => {
    const url = "https://accounts.google.com/o/oauth2/v2/auth?client_id=example";
    const failed = await openExternalOrFallback(async () => {
      throw new Error("no default browser");
    }, url);
    expect(failed).toBe(url);
    const html = renderToStaticMarkup(createElement(OpenExternalFallback, { url: failed }));
    expect(html).toContain('data-testid="open-external-fallback"');
    expect(html).toContain("Copy this address");
    expect(html).toContain(url);
    expect(await openExternalOrFallback(async () => undefined, url)).toBeNull();
  });
});

function desk(account: string): YoutubeDeskState {
  return {
    connected: true,
    account,
    channelId: "UCexamplechannel00000001",
    scopes: [YOUTUBE_OAUTH_SCOPE],
    status: `Signed in as ${account}.`,
    login: null,
    purpose: null,
    reconnect: null,
  };
}

function youtubeHtml(deskState: YoutubeDeskState | null, botAccount: string | null): string {
  return renderToStaticMarkup(
    createElement(YoutubeAccounts, {
      desk: deskState,
      botAccount,
      botLogin: null,
      busy: false,
      error: null,
      onConnect: () => undefined,
      onLogout: () => undefined,
      onConnectBot: () => undefined,
      onLogoutBot: () => undefined,
    }),
  );
}

async function botLogin(channels: () => Promise<Response>): Promise<{ notes: string[]; saved: boolean }> {
  const notes: string[] = [];
  let saved = false;
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) {
      return json({ access_token: "ya29.NEW", refresh_token: "refresh-new", expires_in: 3600, scope: YOUTUBE_OAUTH_SCOPE });
    }
    if (url.includes("/channels")) return channels();
    return json({}, 404);
  };
  const login = new YoutubeAccountLogin({
    google: () => ({ clientId: "web.apps.googleusercontent.com", clientSecret: "secret" }),
    redirect: () => "https://bot.example.com/youtube/callback",
    fetchImpl: () => fetchImpl,
    meter: () => new YoutubeQuotaMeter(),
    setNote: (note) => notes.push(note),
    save: () => {
      saved = true;
    },
    clear: () => undefined,
    log: () => undefined,
    onChanged: () => undefined,
    onSnapshot: () => undefined,
    reconnect: async () => undefined,
  });
  await login.start();
  const prompt = login.promptView();
  expect(prompt).not.toBeNull();
  const state = new URL(prompt!.verificationUri).searchParams.get("state") ?? "";
  await until(() => login.accept({ code: "code", state, error: "" }));
  await until(() => notes.length > 1);
  return { notes, saved };
}

async function deliverYoutubeCallback(state: string): Promise<string> {
  const deadline = Date.now() + 3_000;
  let last: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${YOUTUBE_OAUTH_PORT}${YOUTUBE_OAUTH_PATH}?code=code&state=${state}`);
      return await response.text();
    } catch (err) {
      last = err;
      await delay(15);
    }
  }
  throw last instanceof Error ? last : new Error("The YouTube callback listener did not answer.");
}

async function until(check: () => boolean): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 3_000) throw new Error("timed out");
    await delay(10);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function untilPortFree(port: number): Promise<void> {
  const start = Date.now();
  while (!(await portFree(port))) {
    if (Date.now() - start > 3_000) throw new Error("The YouTube callback port did not free.");
    await delay(15);
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
