import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { YoutubeDesk } from "../src/main/youtube/desk";
import { flushDurableWrites } from "../src/shared/durable-write";
import { BotStore, type YoutubeBotTokens } from "../packages/bot/src/store";
import { YOUTUBE_OAUTH_SCOPE, YOUTUBE_UPLOAD_SCOPE } from "../src/shared/platform/youtube-scope";
import type { YoutubeUploadSource } from "../src/shared/platform/youtube-upload";

// The OAuth loopback is not what these tests exercise; the desk's finish path
// is. Returning the request's own state makes the mock a successful callback.
vi.mock("../src/shared/platform/youtube-callback", () => ({
  waitForYoutubeCallback: async (input: { expectedState: string }) => ({ state: input.expectedState, code: "code" }),
}));

const CLIENT = "stored.apps.googleusercontent.com";
const DESK_CHANNEL = "UCdeskchannel0000000001";
const OTHER_CHANNEL = "UCotherchannel000000002";
const BOT_CHANNEL = "UCbotchannel00000000003";

const dirs: string[] = [];

afterEach(async () => {
  // Desk token saves are intentionally fire-and-forget; drain the durable
  // lane so they have actually landed before the temp directory is removed.
  // (A fixed sleep raced the fsync-heavy write on loaded CI runners: the
  // teardown deleted the directory mid-save and the write failed ENOENT.)
  await flushDurableWrites();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-yt-publish-"));
  dirs.push(dir);
  return dir;
}

function tokens(overrides: Partial<YoutubeBotTokens> = {}): YoutubeBotTokens {
  return {
    clientId: CLIENT,
    accessToken: "ya29.OLD",
    refreshToken: "refresh-old",
    expiresAt: Date.now() + 60 * 60_000,
    scopes: [YOUTUBE_OAUTH_SCOPE, YOUTUBE_UPLOAD_SCOPE],
    channelId: DESK_CHANNEL,
    title: "Desk Channel",
    ...overrides,
  };
}

function source(totalBytes = 10): YoutubeUploadSource {
  return {
    totalBytes,
    contentType: "video/mp4",
    readChunk: async (start, length) => new Uint8Array(Math.min(length, totalBytes - start)),
  };
}

async function until(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("desk re-login never narrows a granted upload scope (#832)", () => {
  it("refuses a desk-purpose login that drops the upload scope and keeps the wider grant", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "google-client.json"), JSON.stringify({ clientId: CLIENT, clientSecret: "secret" }));
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) {
        // A routine re-login that returns only the base scope.
        return json({ access_token: "ya29.NARROW", refresh_token: "refresh-new", expires_in: 3600, scope: YOUTUBE_OAUTH_SCOPE });
      }
      if (url.includes("/channels")) return json({ items: [{ id: DESK_CHANNEL, snippet: { title: "Desk Channel" } }] });
      return json({});
    };
    const desk = new YoutubeDesk(dir, undefined, fetchImpl);
    desk.replace(tokens());

    await desk.connectDesk();
    await until(() => desk.state().purpose === null);

    // The narrowing finish was refused, not stored over the wider grant.
    expect(desk.current()?.scopes).toContain(YOUTUBE_UPLOAD_SCOPE);
    expect(desk.uploadsCanUpload()).toBe(true);
    expect(desk.state().status).toMatch(/did not keep the permissions/);
  });
});

describe("publish resolves the desk slot only (#865)", () => {
  it("reports not connected and cannot-upload when only a bot-slot upload token exists", async () => {
    const dir = tempDir();
    const store = new BotStore(dir);
    await store.saveYoutubeTokens(tokens({ channelId: BOT_CHANNEL, scopes: [YOUTUBE_OAUTH_SCOPE, YOUTUBE_UPLOAD_SCOPE] }));
    // No live Google call is ever allowed from the suite.
    const desk = new YoutubeDesk(dir, undefined, async () => {
      throw new Error("unexpected network call");
    });

    // Even a bot token that passes the upload scope check is not a publisher.
    expect(desk.uploadsConnected()).toBe(false);
    expect(desk.uploadsCanUpload()).toBe(false);
    expect(await desk.listMyVideos()).toEqual({ videos: [], complete: true });
    const client = desk.uploadsClient();
    await expect(client.uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: source(),
    })).rejects.toThrow(/channel account/);
  });

  it("resolves the desk identity when the desk slot is connected", async () => {
    const dir = tempDir();
    const fetchImpl: typeof fetch = async () => json({ items: [] });
    const desk = new YoutubeDesk(dir, undefined, fetchImpl);
    desk.replace(tokens());

    expect(desk.uploadsConnected()).toBe(true);
    expect(desk.uploadsCanUpload()).toBe(true);
    expect(desk.state().channelId).toBe(DESK_CHANNEL);
  });
});

describe("a publish stays bound to the identity and grant it checked (#866)", () => {
  it("aborts when a token refresh mid-publish drops the upload scope", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "google-client.json"), JSON.stringify({ clientId: CLIENT, clientSecret: "secret" }));
    let uploadRequests = 0;
    const fetchImpl: typeof fetch = async (_input, init) => {
      if (String(_input).includes("oauth2.googleapis.com/token")) {
        // The refresh returns a narrower grant: upload was removed.
        return json({ access_token: "ya29.NARROW", expires_in: 3600, scope: YOUTUBE_OAUTH_SCOPE });
      }
      if (init?.method === "POST") return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      uploadRequests += 1;
      return json({ id: "video-866" });
    };
    const desk = new YoutubeDesk(dir, undefined, fetchImpl);
    // Expired so the first token fetch must refresh.
    desk.replace(tokens({ expiresAt: 1 }));
    const guard = { channelId: DESK_CHANNEL, canUpload: true };

    await expect(desk.uploadsClient(guard).uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: source(),
    })).rejects.toThrow(/connection changed/);
    // The narrowed grant never reached Google: no chunk was sent.
    expect(uploadRequests).toBe(0);
  });

  it("aborts rather than switching channels when a re-login lands mid-publish", async () => {
    const dir = tempDir();
    const fetchImpl: typeof fetch = async (_input, init) => {
      if (init?.method === "POST") return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      return json({ id: "video-866" });
    };
    const desk = new YoutubeDesk(dir, undefined, fetchImpl);
    desk.replace(tokens());
    const guard = { channelId: DESK_CHANNEL, canUpload: true };

    // A concurrent desk login as a different channel replaces the slot.
    desk.replace(tokens({ channelId: OTHER_CHANNEL, title: "Other Channel" }));

    await expect(desk.uploadsClient(guard).uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: source(),
    })).rejects.toThrow(/connection changed/);
  });

  it("publishes normally when the identity and grant are unchanged", async () => {
    const dir = tempDir();
    const fetchImpl: typeof fetch = async (_input, init) => {
      if (init?.method === "POST") return new Response("", { status: 200, headers: { Location: "https://upload.example/session" } });
      return json({ id: "video-866" });
    };
    const desk = new YoutubeDesk(dir, undefined, fetchImpl);
    desk.replace(tokens());
    // A literal snapshot, so the #866 guard check is the only new behavior this
    // assertion depends on.
    const guard = { channelId: DESK_CHANNEL, canUpload: true };

    const result = await desk.uploadsClient(guard).uploadVideo({
      metadata: { title: "T", description: "", tags: [], categoryId: "20" },
      source: source(),
    });
    expect(result).toEqual({ ok: true, videoId: "video-866" });
  });
});
