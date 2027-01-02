import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PORTAL_SESSION_MS } from "../packages/bot/src/portal-sessions";
import { flushDurableWrites } from "../src/shared/durable-write";
import { expectPrivateMode } from "./expect-mode";
import { FakeSocket } from "./helpers/fake-socket";
import { json, settle, until } from "./helpers/fetch-router";
import { BOT_LOGIN, BOT_USER_ID, BROADCASTER_ID, CHANNEL, CLIENT_ID, YT_BOT_CHANNEL, createBot, readJson, startHttp, type BotFixture } from "./helpers/bot";
import type { FetchHandler } from "./helpers/fetch-router";

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  buffer: Buffer;
  json: any;
}

function call(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: unknown; host?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path,
        headers: { Host: options.host ?? `localhost:${port}`, ...(payload === undefined ? {} : { "Content-Type": "application/json" }), ...(options.headers ?? {}) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString("utf8");
          let parsed: unknown = undefined;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = undefined;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, buffer, json: parsed });
        });
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const portalUser = { id: "8", login: "coolmod", display_name: "CoolMod" };

const portalApis: FetchHandler = (request) => {
  if (request.where === "id.twitch.tv/oauth2/token" && new URLSearchParams(request.body).get("grant_type") === "authorization_code") {
    return json({ access_token: "portal-access-TESTTOKEN" });
  }
  if (request.where === "api.twitch.tv/helix/users" && !request.query.get("login")) return json({ data: [portalUser] });
  if (request.where === "api.twitch.tv/helix/moderation/channels") {
    return json({ data: request.query.get("user_id") === "8" ? [{ broadcaster_id: BROADCASTER_ID, broadcaster_login: CHANNEL }] : [] });
  }
  if (request.where === "id.twitch.tv/oauth2/device") {
    return json({ device_code: "device-TEST", user_code: "ABCD1234", verification_uri: "https://www.twitch.tv/activate", expires_in: 1800, interval: 0 });
  }
  if (request.where === "id.twitch.tv/oauth2/token" && new URLSearchParams(request.body).get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code") {
    return json({ access_token: "bot-access-NEW", refresh_token: "bot-refresh-NEW", expires_in: 14_000 });
  }
  if (request.where === "id.twitch.tv/oauth2/validate") return json({ login: BOT_LOGIN, user_id: BOT_USER_ID, scopes: ["user:bot"] });
  if (request.where === "api.streamelements.com/kappa/v2/bot/commands/" + "a".repeat(24)) return json([{ command: "se", response: "from SE" }]);
  if (request.where === "api.streamelements.com/kappa/v2/bot/timers/" + "a".repeat(24)) return json([]);
  return undefined;
};

const servers: { close: () => Promise<void> }[] = [];
const fixtures: BotFixture[] = [];

async function serve(options: Parameters<typeof createBot>[0] & { sessionFile?: string; now?: () => number } = {}, clientId = CLIENT_ID) {
  const { sessionFile, now, ...botOptions } = options;
  const fixture = createBot({ twitch: false, extra: portalApis, ...botOptions });
  fixtures.push(fixture);
  const server = await startHttp(fixture.service, { host: "127.0.0.1", port: 0, clientId: () => clientId, fetchImpl: fixture.fetchImpl, sessionFile, now });
  servers.push(server);
  const auth = { Authorization: `Bearer ${fixture.service.apiKey()}` };
  return { ...fixture, port: server.port, auth };
}

async function portalCookie(port: number): Promise<string> {
  const login = await call(port, { path: "/portal/login" });
  const state = new URL(String(login.headers.location)).searchParams.get("state") ?? "";
  const oauth = String(login.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
  const ok = await call(port, { path: `/portal/callback?code=c&state=${state}`, headers: { Cookie: oauth } });
  return String(ok.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
}

/** The sealed session value a portal cookie carries, which is what a Bearer token holds. */
function sealed(cookie: string): string {
  return cookie.slice(cookie.indexOf("=") + 1);
}

/** The same portal session credential on the token transport. */
function bearer(cookie: string): Record<string, string> {
  return { Authorization: `Bearer ${sealed(cookie)}` };
}

/** The portal login the fake Twitch answers as the channel owner. */
const ownerApis: FetchHandler = (request) => {
  if (request.where === "api.twitch.tv/helix/users" && !request.query.get("login")) return json({ data: [{ id: BROADCASTER_ID, login: CHANNEL }] });
  return portalApis(request);
};

afterEach(async () => {
  for (const server of servers) await server.close();
  servers.length = 0;
  for (const fixture of fixtures) fixture.stop();
  fixtures.length = 0;
  vi.unstubAllGlobals();
  FakeSocket.reset();
});

describe("bot http api", () => {
  it("answers health checks without a key", async () => {
    const { port } = await serve();
    for (const pathname of ["/healthz", "/health"]) {
      const reply = await call(port, { path: pathname });
      expect(reply.status).toBe(200);
      expect(reply.json).toEqual({ ok: true, service: "stream-cleric-bot" });
      expect(reply.headers["cache-control"]).toBe("no-store");
    }
  });

  it("requires the admin key for /api and returns the snapshot with it", async () => {
    const { port, auth } = await serve();
    expect(await call(port, { path: "/api/state" })).toMatchObject({ status: 401, json: { error: "Missing bot API key." } });
    expect((await call(port, { path: "/api/state", headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
    const state = await call(port, { path: "/api/state", headers: auth });
    expect(state.status).toBe(200);
    expect(state.json).toMatchObject({ connected: false, channelLogin: CHANNEL, broadcasterId: BROADCASTER_ID, portalUrl: `http://localhost:${port}/portal` });
    expect((await call(port, { path: "/api/nope", headers: auth })).json).toEqual({ error: "Not found" });
    expect(await call(port, { path: "/nope" })).toMatchObject({ status: 404, json: { error: "Not found" } });
  });

  it("edits commands, timers, filters, extras, hooks, and accounts and returns the new snapshot", async () => {
    const { port, auth, dir } = await serve();
    const post = (pathname: string, body: unknown) => call(port, { method: "POST", path: pathname, headers: auth, body });
    expect((await post("/api/commands", { name: "hi", response: "hello" })).json.commands.map((item: { name: string }) => item.name)).toEqual(["hi"]);
    expect((await post("/api/commands/delete", { id: "hi" })).json.commands).toEqual([]);
    expect((await post("/api/timers", { name: "plug", message: "follow" })).json.timers[0]).toMatchObject({ name: "plug", messages: ["follow"] });
    expect((await post("/api/timers/delete", { id: "plug" })).json.timers).toEqual([]);
    expect((await post("/api/filters", { permitSec: 120 })).json.filters.permitSec).toBe(120);
    expect((await post("/api/extras", { shoutout: { template: "SO {target}" } })).json.shoutout).toEqual({ template: "SO {target}", helix: true, audience: { mods: true, vips: false, subscribers: false, followers: false, everyone: false } });
    const hooked = await post("/api/hooks", { name: "reader", trigger: "ask", url: "https://hooks.example/in", secret: "hook-SECRET", reply: "chat" });
    expect(hooked.json.hooks[0]).toMatchObject({ id: "reader", secret: "", secretSet: true });
    expect(hooked.text).not.toContain("hook-SECRET");
    const tested = await post("/api/hooks/test", { id: "reader" });
    expect(tested.json).toMatchObject({ ok: true, status: 200, detail: "it is noon" });
    expect((await post("/api/hooks/delete", { id: "reader" })).json.hooks).toEqual([]);
    expect((await post("/api/accounts", { twitch: "channel" })).json.platforms[0].accountMode).toBe("channel");
    expect((await post("/api/google-client", { clientId: "id.apps.googleusercontent.com", clientSecret: "google-SECRET" })).json).toMatchObject({
      googleClientId: "id.apps.googleusercontent.com",
      googleClientSecretSet: true,
    });
    expect(readJson(dir, "google-client.json").clientSecret).toBe("google-SECRET");
    expect(await post("/api/commands", {})).toMatchObject({ status: 400, json: { error: "That command needs a name and a response." } });
    expect(await call(port, { method: "POST", path: "/api/commands", headers: auth, body: "not json" })).toMatchObject({
      status: 400,
      json: { error: "invalid JSON" },
    });
    // The regulars route normalizes the list and returns it on the snapshot.
    expect((await post("/api/regulars", { regulars: ["Ace", "ACE", "", "bob"] })).json.regulars).toEqual(["ace", "bob"]);
    expect(readJson(dir, "bot.json").regulars).toEqual(["ace", "bob"]);
  });

  it("rejects malformed and wrong-shape JSON with 400 before any handler runs", async () => {
    const { port, auth } = await serve();
    const post = (pathname: string, body: unknown) => call(port, { method: "POST", path: pathname, headers: auth, body });
    expect((await post("/api/import/config", { commands: [{ name: "one", response: "1" }] })).status).toBe(200);
    const truncated = await post("/api/import/config", "{\"commands\": [{\"name\": \"two\"");
    expect(truncated).toMatchObject({ status: 400, json: { error: "invalid JSON" } });
    // The failed import changed nothing.
    const state = await call(port, { path: "/api/state", headers: auth });
    expect(state.json.commands.map((item: { name: string }) => item.name)).toEqual(["one"]);
    for (const body of ["[1, 2]", "42", "\"hello\"", "null", "true"]) {
      expect(await post("/api/commands", body)).toMatchObject({ status: 400, json: { error: "invalid JSON" } });
    }
    expect((await call(port, { path: "/api/state", headers: auth })).json.commands).toHaveLength(1);
  });

  it("still treats an empty body as an empty object", async () => {
    const { port, auth } = await serve();
    expect((await call(port, { method: "POST", path: "/api/logout", headers: auth })).status).toBe(200);
    // The command handler still runs and reports its own problem, as before.
    expect(await call(port, { method: "POST", path: "/api/commands", headers: auth })).toMatchObject({
      status: 400,
      json: { error: "That command needs a name and a response." },
    });
  });

  it("answers an unexpected failure generically and logs the redacted detail", async () => {
    const logged: string[] = [];
    const fixture = createBot({
      twitch: false,
      extra: (request) => {
        if (request.where === "id.twitch.tv/oauth2/device") {
          throw new Error("connect ECONNREFUSED 10.0.0.8:443 while opening /data/bot.json with Bearer abcSECRET");
        }
        return portalApis(request);
      },
    });
    fixtures.push(fixture);
    const server = await startHttp(fixture.service, {
      host: "127.0.0.1",
      port: 0,
      clientId: () => CLIENT_ID,
      fetchImpl: fixture.fetchImpl,
      logError: (message) => logged.push(message),
    });
    servers.push(server);
    const auth = { Authorization: `Bearer ${fixture.service.apiKey()}` };
    const reply = await call(server.port, { method: "POST", path: "/api/login", headers: auth, body: {} });
    expect(reply.status).toBe(500);
    expect(reply.json).toEqual({ error: "Bot request failed." });
    expect(reply.text).not.toContain("10.0.0.8");
    expect(reply.text).not.toContain("/data/bot.json");
    expect(reply.text).not.toContain("abcSECRET");
    // The operator's log keeps the detail, with the credential redacted.
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("bot request failed:");
    expect(logged[0]).toContain("ECONNREFUSED");
    expect(logged[0]).toContain("Bearer [redacted]");
    expect(logged[0]).not.toContain("abcSECRET");
  });

  it("exports and imports config, JSON, StreamElements, and sessions", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const { port, auth, dir, service } = await serve();
    const post = (pathname: string, body: unknown) => call(port, { method: "POST", path: pathname, headers: auth, body });
    await post("/api/import/config", { commands: [{ name: "one", response: "1" }], channelLogin: "imported" });
    const exported = await call(port, { path: "/api/export", headers: auth });
    expect(exported.json).toMatchObject({ channelLogin: "imported", commands: [expect.objectContaining({ name: "one" })] });
    const canonical = await call(port, { path: "/api/export/canonical", headers: auth });
    expect(JSON.parse(canonical.json.json)).toMatchObject({
      format: "stream-cleric-bot",
      version: 1,
      commands: [expect.objectContaining({ name: "one", response: "1" })],
    });
    expect(canonical.json.summary).toContain("`!one` — 1");
    // The legacy replace-by-name routes refuse and name the supported flow (#814).
    const legacyJson = await post("/api/import/json", { commands: [{ command: "two", response: "2" }] });
    expect(legacyJson.status).toBe(410);
    expect(legacyJson.json.error).toMatch(/preview.*confirm/i);
    const jwt = `header.${Buffer.from(JSON.stringify({ channel: "a".repeat(24) })).toString("base64url")}.sig-SECRET`;
    const legacySe = await post("/api/import/streamelements", { jwt });
    expect(legacySe.status).toBe(410);
    expect(legacySe.text).not.toContain("sig-SECRET");
    // The supported flow applies through /api/import/add; the bot itself still
    // owns the one-time StreamElements read.
    expect((await post("/api/import/add", { commands: [{ name: "two", response: "2" }] })).json.commandsAdded).toBe(1);
    await service.importSe(jwt);
    const state = await call(port, { path: "/api/state", headers: auth });
    expect(state.json.commands.map((item: { name: string }) => item.name)).toEqual(["one", "two", "se"]);
    expect(state.json.seJwtSet).toBe(false);
    expect(state.text).not.toContain("sig-SECRET");
    await flushDurableWrites();
    expect(readJson(dir, "bot-secrets.json").seJwt).toBeUndefined();
    expect((await post("/api/import/tokens", { accessToken: "a", refreshToken: "r", userId: BOT_USER_ID, login: BOT_LOGIN })).json.botLogin).toBe(BOT_LOGIN);
    expect((await post("/api/import/youtube-tokens", { accessToken: "ya29.a", refreshToken: "r", channelId: YT_BOT_CHANNEL, title: "Bot" })).json.platforms[1].separateAccount).toBe("Bot");
    expect(readJson(dir, "bot-youtube-tokens.json").channelId).toBe(YT_BOT_CHANNEL);
  });

  it("runs the Twitch device login for the bot account and logs it out", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const { port, auth, dir, sent } = await serve();
    const started = await call(port, { method: "POST", path: "/api/login", headers: auth });
    expect(started.json.login).toMatchObject({ userCode: "ABCD1234", verificationUri: "https://www.twitch.tv/activate", expiresAt: expect.any(Number) });
    expect(new URLSearchParams(sent("id.twitch.tv/oauth2/device")[0]?.body).get("scopes")).toBe(
      "user:read:chat user:write:chat user:bot moderator:manage:chat_messages moderator:manage:banned_users moderator:read:followers moderation:read",
    );
    await until(() => fs.existsSync(path.join(dir, "bot-tokens.json")), "bot tokens");
    let state = await call(port, { path: "/api/state", headers: auth });
    const deadline = Date.now() + 3_000;
    while (state.json.login !== null || state.json.status !== "Connecting to Twitch chat…") {
      if (Date.now() > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
      state = await call(port, { path: "/api/state", headers: auth });
    }
    expect(state.json).toMatchObject({ botLogin: BOT_LOGIN, login: null, status: "Connecting to Twitch chat…" });
    const out = await call(port, { method: "POST", path: "/api/logout", headers: auth });
    expect(out.json).toMatchObject({ botLogin: null, status: "Bot logged out." });
    expect(fs.existsSync(path.join(dir, "bot-tokens.json"))).toBe(false);
  });

  it("finishes a YouTube bot login on the public callback and checks the host", async () => {
    const { port, auth, dir, service } = await serve({ youtube: false, files: { "google-client.json": { clientId: "web.apps.googleusercontent.com", clientSecret: "google-SECRET" } } });
    await service.setIdentity({ publicUrl: "https://bot.example.com" });
    const started = await call(port, { method: "POST", path: "/api/youtube/login", headers: auth });
    const authorize = new URL(started.json.youtubeLogin.verificationUri);
    expect(authorize.origin + authorize.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(authorize.searchParams.get("redirect_uri")).toBe("https://bot.example.com/youtube/callback");
    const state = authorize.searchParams.get("state") ?? "";
    expect(await call(port, { path: `/youtube/callback?code=c&state=${state}`, host: "evil.example" })).toMatchObject({ status: 400, text: "Open the YouTube login from its public address." });
    const wrong = await call(port, { path: "/youtube/callback?code=c&state=unknown", host: "bot.example.com" });
    expect(wrong.status).toBe(400);
    expect(wrong.text).toContain("That YouTube login was not waiting. Start it again from Stream Cleric.");
    const done = await call(port, { path: `/youtube/callback?code=c&state=${state}`, host: "bot.example.com" });
    expect(done.status).toBe(200);
    expect(done.text).toContain("Approval received");
    expect(done.text).not.toContain("is connected");
    await until(() => fs.existsSync(path.join(dir, "bot-youtube-tokens.json")), "youtube tokens");
    expect(readJson(dir, "bot-youtube-tokens.json")).toMatchObject({ channelId: YT_BOT_CHANNEL, title: "Cleric Bot", refreshToken: "yt-refresh-NEW", clientId: "web.apps.googleusercontent.com" });
    // The callback answers as soon as it accepts the code; the token exchange
    // then clears the pending prompt on its own chain. The tokens file lands
    // before that happens, so wait on the state the completed login leaves
    // behind rather than assuming the clearing already ran.
    let after = await call(port, { path: "/api/state", headers: auth });
    const deadline = Date.now() + 3_000;
    while (after.json.youtubeLogin !== null) {
      if (Date.now() > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
      after = await call(port, { path: "/api/state", headers: auth });
    }
    expect(after.json).toMatchObject({ youtubeLogin: null });
    expect(after.json.platforms[1]).toMatchObject({ separateAccount: "Cleric Bot" });
    expect((await call(port, { method: "POST", path: "/api/youtube/logout", headers: auth })).json.platforms[1].separateAccount).toBeNull();
    const again = await call(port, { method: "POST", path: "/api/youtube/login", headers: auth });
    expect(again.json.youtubeLogin).not.toBeNull();
    expect((await call(port, { method: "POST", path: "/api/youtube/cancel", headers: auth })).json.youtubeLogin).toBeNull();
  });
});

describe("mod portal", () => {
  it("serves the page on localhost and redirects 127.0.0.1 there", async () => {
    const { port } = await serve();
    const page = await call(port, { path: "/portal" });
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.text).toContain("Stream Cleric mods");
    const redirected = await call(port, { path: "/portal/login?x=1", host: `127.0.0.1:${port}` });
    expect(redirected.status).toBe(302);
    expect(redirected.headers.location).toBe(`http://localhost:${port}/portal/login?x=1`);
  });

  it("serves the public web app manifest and embedded icons without a session or bot key", async () => {
    const { port } = await serve();
    const manifest = await call(port, { path: "/portal/manifest.webmanifest" });
    expect(manifest.status).toBe(200);
    expect(manifest.headers["content-type"]).toBe("application/manifest+json");
    expect(manifest.headers["cache-control"]).toBe("no-store");
    expect(manifest.json).toMatchObject({
      name: "Stream Cleric Bot",
      short_name: "Stream Cleric Bot",
      start_url: "/portal",
      scope: "/portal",
      display: "standalone",
    });
    expect(manifest.json.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ src: "/portal/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }),
        expect.objectContaining({ src: "/portal/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }),
        expect.objectContaining({ src: "/portal/icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" }),
      ]),
    );
    // The same public answer arrives with a cookie that is not a session.
    const withBadCookie = await call(port, { path: "/portal/manifest.webmanifest", headers: { Cookie: "stream_cleric_portal=garbage" } });
    expect(withBadCookie.status).toBe(200);
    expect(withBadCookie.json).toEqual(manifest.json);

    for (const pathname of ["/portal/icon-192.png", "/portal/icon-512.png", "/portal/icon-512-maskable.png"]) {
      const icon = await call(port, { path: pathname });
      expect(icon.status, pathname).toBe(200);
      expect(icon.headers["content-type"], pathname).toBe("image/png");
      expect(icon.buffer.subarray(0, 8), pathname).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      expect(icon.buffer.length, pathname).toBeGreaterThan(1000);
    }
    expect((await call(port, { path: "/portal/icon-96.png" })).status).toBe(404);
  });

  it("links the manifest and mobile-web-app metas from the portal page", async () => {
    const { port } = await serve();
    const page = await call(port, { path: "/portal" });
    expect(page.status).toBe(200);
    expect(page.text).toContain('<link rel="manifest" href="/portal/manifest.webmanifest" />');
    expect(page.text).toContain('<link rel="apple-touch-icon" href="/portal/icon-192.png" />');
    expect(page.text).toMatch(/<meta name="theme-color" content="#[0-9A-Fa-f]{6}" \/>/);
    expect(page.text).toContain('<meta name="mobile-web-app-capable" content="yes" />');
    expect(page.text).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(page.text).toContain('<meta name="apple-mobile-web-app-title" content="Stream Cleric Bot" />');
    expect(page.headers["content-security-policy"]).toContain("manifest-src 'self'");
    expect(page.headers["content-security-policy"]).toContain("img-src 'self'");
  });

  it("keeps a chat hook's webhook URL off the portal snapshot but on the desk's", async () => {
    const hooks = [
      {
        name: "reader",
        trigger: "ask",
        url: "https://hooks.example/in",
        secret: "hook-SECRET",
        enabled: true,
        reply: "chat",
        cooldownSec: 0,
        userCooldownSec: 0,
      },
    ];
    const { port, auth } = await serve({ config: { hooks } });
    const session = { Cookie: await portalCookie(port) };
    const portal = await call(port, { path: "/portal/api/state", headers: session });
    expect(portal.status).toBe(200);
    expect(portal.text).not.toContain("hooks.example/in");
    expect(portal.json.hooks[0]).toMatchObject({ name: "reader", url: "", urlSet: true, secret: "", secretSet: true });
    // The desk still receives the real URL so the owner can edit the hook.
    const desk = await call(port, { path: "/api/state", headers: auth });
    expect(desk.json.hooks[0]).toMatchObject({ name: "reader", url: "https://hooks.example/in", secret: "", secretSet: true });
    expect(desk.json.hooks[0].urlSet).toBeUndefined();
    expect(desk.text).not.toContain("hook-SECRET");
  });

  it("logs a moderator in with PKCE, sets a session cookie, and limits the portal to its own routes", async () => {
    const { port, sent } = await serve();
    const login = await call(port, { path: "/portal/login" });
    expect(login.status).toBe(302);
    const authorize = new URL(String(login.headers.location));
    expect(authorize.origin + authorize.pathname).toBe("https://id.twitch.tv/oauth2/authorize");
    expect(Object.fromEntries([...authorize.searchParams.entries()].filter(([key]) => key !== "state" && key !== "code_challenge"))).toEqual({
      client_id: CLIENT_ID,
      redirect_uri: `http://localhost:${port}/portal/callback`,
      response_type: "code",
      scope: "user:read:moderated_channels",
      code_challenge_method: "S256",
    });
    const state = authorize.searchParams.get("state") ?? "";
    const oauth = String(login.headers["set-cookie"]?.[0] ?? "");
    expect(oauth.startsWith(`stream_cleric_portal_oauth=${state}`)).toBe(true);
    expect(oauth).toContain("HttpOnly");
    expect(await call(port, { path: `/portal/callback?code=c&state=${state}`, host: "evil.example" })).toMatchObject({
      status: 400,
      json: { error: "Open the portal on its public address and log in again." },
    });
    expect(await call(port, { path: `/portal/callback?code=c&state=${state}` })).toMatchObject({
      status: 400,
      json: { error: "That login expired. Start again." },
    });
    const ok = await call(port, { path: `/portal/callback?code=c&state=${state}`, headers: { Cookie: oauth.split(";")[0] ?? "" } });
    expect(ok.status).toBe(302);
    expect(await call(port, { path: `/portal/callback?code=c&state=${state}` })).toMatchObject({ status: 400, json: { error: "That login expired. Start again." } });
    expect(ok.headers.location).toBe("/portal");
    const cookie = String(ok.headers["set-cookie"]?.[0] ?? "");
    expect(cookie).toMatch(/^stream_cleric_portal=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=43200$/);
    const exchange = sent("id.twitch.tv/oauth2/token").at(-1);
    expect(new URLSearchParams(exchange?.body).get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new URLSearchParams(exchange?.body).has("client_secret")).toBe(false);

    const session = { Cookie: cookie.split(";")[0] ?? "" };
    expect(await call(port, { path: "/portal/api/state" })).toMatchObject({ status: 401, json: { error: "Log in with Twitch." } });
    expect((await call(port, { path: "/portal/api/state", headers: session })).json).toMatchObject({ channelLogin: CHANNEL });
    // A moderator reads state, but authoring what the bot says in chat is the
    // owner's call until the owner allows portal writes (next test).
    const ownerError = { status: 403, json: { error: "Only the channel owner can do that." } };
    expect(await call(port, { method: "POST", path: "/portal/api/commands", headers: session, body: { name: "modcmd", response: "x" } })).toMatchObject(ownerError);
    expect(await call(port, { method: "POST", path: "/portal/api/commands/delete", headers: session, body: { id: "modcmd" } })).toMatchObject(ownerError);
    expect(await call(port, { method: "POST", path: "/portal/api/timers", headers: session, body: { name: "plug", message: "follow" } })).toMatchObject(ownerError);
    expect(await call(port, { method: "POST", path: "/portal/api/timers/delete", headers: session, body: { id: "plug" } })).toMatchObject(ownerError);
    expect(await call(port, { method: "POST", path: "/portal/api/filters", headers: session, body: { permitSec: 90 } })).toMatchObject(ownerError);
    expect(await call(port, { path: "/portal/api/export", headers: session })).toMatchObject({ status: 403, json: { error: "Only the channel owner can do that." } });
    expect((await call(port, { method: "POST", path: "/portal/api/login", headers: session })).status).toBe(403);
    expect((await call(port, { method: "POST", path: "/portal/api/hooks", headers: session, body: { name: "reader", trigger: "ask", url: "https://hooks.example/in" } })).status).toBe(403);
    expect((await call(port, { method: "POST", path: "/portal/api/hooks/delete", headers: session, body: { id: "reader" } })).status).toBe(403);
    expect((await call(port, { method: "POST", path: "/portal/api/hooks/test", headers: session, body: { id: "reader" } })).status).toBe(403);
    expect((await call(port, { method: "POST", path: "/portal/api/extras", headers: session, body: { shoutout: { template: "SO {target}" } } })).status).toBe(403);
    // The gated writes changed nothing.
    const after = await call(port, { path: "/portal/api/state", headers: session });
    expect(after.json.commands).toEqual([]);
    expect(after.json.timers).toEqual([]);
    expect(after.json.filters.permitSec).toBe(60);
    expect(after.json.shoutout.template).toBe("Go follow {target} at twitch.tv/{target}! They were last playing {game}.");
    expect((await call(port, { method: "POST", path: "/portal/api/import/config", headers: session, body: {} })).status).toBe(404);
    expect((await call(port, { method: "POST", path: "/portal/api/action-say", headers: session, body: { text: "hi", platforms: ["twitch"] } })).status).toBe(404);
    expect((await call(port, { path: "/api/state", headers: session })).status).toBe(401);
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: `${session.Cookie}x` } })).status).toBe(401);
    const out = await call(port, { method: "POST", path: "/portal/logout", headers: session });
    expect(out.status).toBe(302);
    expect(String(out.headers["set-cookie"]?.[0])).toBe("stream_cleric_portal=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
  });

  it("lets a moderator author commands, timers, and filters when the owner allows portal writes", async () => {
    const { port } = await serve({ config: { portalModeratorWrites: true } });
    const session = { Cookie: await portalCookie(port) };
    expect((await call(port, { path: "/portal/api/state", headers: session })).json.portalModeratorWrites).toBe(true);
    expect((await call(port, { method: "POST", path: "/portal/api/commands", headers: session, body: { name: "modcmd", response: "x" } })).json.commands[0].name).toBe("modcmd");
    expect((await call(port, { method: "POST", path: "/portal/api/timers", headers: session, body: { name: "plug", message: "follow" } })).json.timers[0]).toMatchObject({ name: "plug" });
    expect((await call(port, { method: "POST", path: "/portal/api/filters", headers: session, body: { permitSec: 90 } })).json.filters.permitSec).toBe(90);
    expect((await call(port, { method: "POST", path: "/portal/api/extras", headers: session, body: { shoutout: { template: "SO {target}" } } })).json.shoutout.template).toBe("SO {target}");
    expect((await call(port, { method: "POST", path: "/portal/api/commands/delete", headers: session, body: { id: "modcmd" } })).json.commands).toEqual([]);
    expect((await call(port, { method: "POST", path: "/portal/api/timers/delete", headers: session, body: { id: "plug" } })).json.timers).toEqual([]);
    // Owner-only routes stay owner-only even with portal writes on.
    expect((await call(port, { path: "/portal/api/export", headers: session })).status).toBe(403);
    expect((await call(port, { method: "POST", path: "/portal/api/hooks", headers: session, body: { name: "reader", trigger: "ask", url: "https://hooks.example/in" } })).status).toBe(403);
  });

  it("checks Origin and content type on portal writes (#861)", async () => {
    const { port, auth } = await serve({ config: { portalModeratorWrites: true } });
    const session = { Cookie: await portalCookie(port) };
    const origin = `http://localhost:${port}`;

    // A valid session cookie does not let another site write.
    const crossed = await call(port, {
      method: "POST",
      path: "/portal/api/commands",
      headers: { ...session, Origin: "https://evil.example" },
      body: { name: "crossed", response: "should not land" },
    });
    expect(crossed.status).toBe(403);
    expect((await call(port, { path: "/portal/api/state", headers: session })).json.commands).toEqual([]);

    // The portal's own origin works, and a Referer is enough when Origin is absent.
    expect(
      (await call(port, { method: "POST", path: "/portal/api/commands", headers: { ...session, Origin: origin }, body: { name: "same", response: "ok" } })).json.commands[0].name,
    ).toBe("same");
    expect(
      (await call(port, {
        method: "POST",
        path: "/portal/api/timers",
        headers: { ...session, Referer: `${origin}/portal` },
        body: { name: "plug", message: "follow" },
      })).json.timers[0].name,
    ).toBe("plug");

    // A text/plain body is a cross-origin simple request, so it is refused
    // before the route parses it.
    const plain = await call(port, {
      method: "POST",
      path: "/portal/api/filters",
      headers: { ...session, Origin: origin, "Content-Type": "text/plain" },
      body: JSON.stringify({ permitSec: 90 }),
    });
    expect(plain.status).toBe(415);
    expect((await call(port, { path: "/portal/api/state", headers: session })).json.filters.permitSec).toBe(60);

    // A non-browser desk call with no Origin and the API key still works.
    expect((await call(port, { method: "POST", path: "/api/commands", headers: auth, body: { name: "desk", response: "ok" } })).status).toBe(200);
  });

  it("lets the channel owner and the admin token use owner routes", async () => {
    const { port, auth } = await serve({
      extra: (request) => {
        if (request.where === "api.twitch.tv/helix/users" && !request.query.get("login")) return json({ data: [{ id: BROADCASTER_ID, login: CHANNEL }] });
        return portalApis(request);
      },
    });
    const session = { Cookie: await portalCookie(port) };
    expect((await call(port, { path: "/portal/api/export", headers: session })).status).toBe(200);
    expect((await call(port, { method: "POST", path: "/portal/api/commands", headers: session, body: { name: "owner", response: "ok" } })).json.commands[0].name).toBe("owner");
    expect((await call(port, { path: "/api/export", headers: auth })).status).toBe(200);
    expect((await call(port, { method: "POST", path: "/api/hooks", headers: auth, body: { name: "reader", trigger: "ask", url: "https://hooks.example/in", secret: "hook-SECRET", reply: "chat" } })).status).toBe(200);
  });

  it("reloads a portal login from a hash of the session id", async () => {
    const fixture = createBot({ twitch: false, extra: portalApis });
    fixtures.push(fixture);
    const sessionFile = path.join(fixture.dir, "portal-sessions.json");
    const first = await startHttp(fixture.service, { host: "127.0.0.1", port: 0, clientId: () => CLIENT_ID, fetchImpl: fixture.fetchImpl, sessionFile });
    servers.push(first);
    const cookie = await portalCookie(first.port);
    const saved = fs.readFileSync(sessionFile, "utf8");
    const id = cookie.slice("stream_cleric_portal=".length).split(".")[0] ?? "";
    expect(id.length).toBeGreaterThan(20);
    expect(saved).not.toContain(id);
    expect(saved).toContain('"role": "moderator"');
    await first.close();
    servers.splice(servers.indexOf(first), 1);
    const second = await startHttp(fixture.service, { host: "127.0.0.1", port: 0, clientId: () => CLIENT_ID, fetchImpl: fixture.fetchImpl, sessionFile });
    servers.push(second);
    expect((await call(second.port, { path: "/portal/api/state", headers: { Cookie: cookie } })).status).toBe(200);
    expect((await call(second.port, { path: "/portal/api/export", headers: { Cookie: cookie } })).status).toBe(403);
  });

  it("lets the owner sign out everywhere, and nobody else", async () => {
    const fixture = createBot({ twitch: false, extra: portalApis });
    fixtures.push(fixture);
    const sessionFile = path.join(fixture.dir, "portal-sessions.json");
    const first = await startHttp(fixture.service, { host: "127.0.0.1", port: 0, clientId: () => CLIENT_ID, fetchImpl: fixture.fetchImpl, sessionFile });
    servers.push(first);
    const mod = { Cookie: await portalCookie(first.port) };
    expect((await call(first.port, { path: "/portal/api/state", headers: mod })).status).toBe(200);
    // A moderator cannot drop everyone's logins, and the attempt drops none.
    expect((await call(first.port, { method: "POST", path: "/portal/api/sessions/revoke-all", headers: mod, body: {} })).status).toBe(403);
    expect((await call(first.port, { path: "/portal/api/state", headers: mod })).status).toBe(200);
    // The admin token can, and the moderator's login dies with the rest.
    const auth = { Authorization: `Bearer ${fixture.service.apiKey()}` };
    expect((await call(first.port, { method: "POST", path: "/api/sessions/revoke-all", headers: auth, body: {} })).status).toBe(200);
    expect((await call(first.port, { path: "/portal/api/state", headers: mod })).status).toBe(401);
    await first.close();
    servers.splice(servers.indexOf(first), 1);
    // The empty list is what a restart reloads: the login stays dropped.
    const second = await startHttp(fixture.service, { host: "127.0.0.1", port: 0, clientId: () => CLIENT_ID, fetchImpl: fixture.fetchImpl, sessionFile });
    servers.push(second);
    expect((await call(second.port, { path: "/portal/api/state", headers: mod })).status).toBe(401);
  });

  it("lets an owner portal session sign out everywhere, itself included", async () => {
    const { port } = await serve({
      extra: (request) => {
        if (request.where === "api.twitch.tv/helix/users" && !request.query.get("login")) return json({ data: [{ id: BROADCASTER_ID, login: CHANNEL }] });
        return portalApis(request);
      },
    });
    const session = { Cookie: await portalCookie(port) };
    expect((await call(port, { method: "POST", path: "/portal/api/sessions/revoke-all", headers: session, body: {} })).status).toBe(200);
    expect((await call(port, { path: "/portal/api/state", headers: session })).status).toBe(401);
  });

  it("refuses a Twitch account that does not moderate the channel and a missing client id", async () => {
    const { port } = await serve({
      extra: (request) => {
        if (request.where === "api.twitch.tv/helix/users" && !request.query.get("login")) return json({ data: [{ id: "77", login: "stranger" }] });
        return portalApis(request);
      },
    });
    const login = await call(port, { path: "/portal/login" });
    const state = new URL(String(login.headers.location)).searchParams.get("state") ?? "";
    const oauth = String(login.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
    expect(await call(port, { path: `/portal/callback?code=c&state=${state}`, headers: { Cookie: oauth } })).toMatchObject({ status: 403, json: { error: "That Twitch account is not a moderator of this channel." } });
    const noClient = await serve({}, "");
    expect(await call(noClient.port, { path: "/portal/login" })).toMatchObject({ status: 400, json: { error: "Set the Twitch client ID before using the portal." } });
  });
});

describe("portal bearer token transport", () => {
  it("authenticates the portal with the same sealed credential the cookie carries", async () => {
    const { port } = await serve();
    const cookie = await portalCookie(port);
    const viaCookie = await call(port, { path: "/portal/api/state", headers: { Cookie: cookie } });
    expect(viaCookie.status).toBe(200);
    const viaBearer = await call(port, { path: "/portal/api/state", headers: bearer(cookie) });
    expect(viaBearer.status).toBe(200);
    // One session, one store: both transports read the same login.
    expect(viaBearer.json).toEqual(viaCookie.json);
    // Same role too — a moderator stays a moderator on either transport.
    expect((await call(port, { path: "/portal/api/export", headers: bearer(cookie) })).status).toBe(403);
    expect((await call(port, { path: "/portal/api/export", headers: { Cookie: cookie } })).status).toBe(403);
  });

  it("keeps an owner session's owner routes open on either transport", async () => {
    const { port } = await serve({ extra: ownerApis });
    const cookie = await portalCookie(port);
    for (const headers of [{ Cookie: cookie }, bearer(cookie)]) {
      expect((await call(port, { path: "/portal/api/export", headers })).status).toBe(200);
      expect((await call(port, { method: "POST", path: "/portal/api/commands", headers, body: { name: "owner", response: "ok" } })).status).toBe(200);
    }
  });

  it("commits a caller to a present Bearer token instead of falling back to the cookie", async () => {
    const { port } = await serve();
    const cookie = await portalCookie(port);
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: cookie } })).status).toBe(200);
    // A tampered signature, a well-formed value sealed with another secret, a
    // value that is not sealed at all, and a bare id the store could hold:
    // none of them may ride the good cookie beside them.
    const good = sealed(cookie);
    const forged = `${"a".repeat(43)}.${"b".repeat(43)}`;
    const bareId = good.slice(0, good.lastIndexOf("."));
    const tampered = `${good[0] === "A" ? "B" : "A"}${good.slice(1)}`;
    for (const token of [tampered, forged, bareId, "not-a-session-credential", "a".repeat(64)]) {
      const reply = await call(port, { path: "/portal/api/state", headers: { Cookie: cookie, Authorization: `Bearer ${token}` } });
      expect(reply.status, token).toBe(401);
      expect(reply.json, token).toEqual({ error: "Log in with Twitch." });
    }
    // The cookie itself is untouched by the refused attempts.
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: cookie } })).status).toBe(200);
  });

  it("refuses a request with no credential or a malformed Bearer header", async () => {
    const { port } = await serve();
    const cookie = await portalCookie(port);
    expect(await call(port, { path: "/portal/api/state" })).toMatchObject({ status: 401, json: { error: "Log in with Twitch." } });
    for (const authorization of ["Bearer", "Bearer ", "Bearer not-sealed", "Basic dXNlcjpwYXNz"]) {
      expect((await call(port, { path: "/portal/api/state", headers: { Authorization: authorization } })).status, authorization).toBe(401);
    }
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: "stream_cleric_portal=garbage" } })).status).toBe(401);
    // A header that names another scheme is not the token transport, so the
    // cookie resolves exactly as it does today.
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: cookie, Authorization: "Basic dXNlcjpwYXNz" } })).status).toBe(200);
  });

  it("ends Bearer access the moment the session ends", async () => {
    // Logout revokes whichever credential the caller presented.
    const out = await serve();
    const cookie = await portalCookie(out.port);
    expect((await call(out.port, { path: "/portal/api/state", headers: bearer(cookie) })).status).toBe(200);
    expect((await call(out.port, { method: "POST", path: "/portal/logout", headers: bearer(cookie) })).status).toBe(302);
    expect((await call(out.port, { path: "/portal/api/state", headers: bearer(cookie) })).status).toBe(401);
    expect((await call(out.port, { path: "/portal/api/state", headers: { Cookie: cookie } })).status).toBe(401);

    // Revoke-all from the desk key.
    const all = await serve();
    const mod = await portalCookie(all.port);
    expect((await call(all.port, { path: "/portal/api/state", headers: bearer(mod) })).status).toBe(200);
    expect((await call(all.port, { method: "POST", path: "/api/sessions/revoke-all", headers: all.auth, body: {} })).status).toBe(200);
    expect((await call(all.port, { path: "/portal/api/state", headers: bearer(mod) })).status).toBe(401);

    // Revoke-all from an owner portal session presenting the token.
    const owner = await serve({ extra: ownerApis });
    const ownerCookie = await portalCookie(owner.port);
    expect((await call(owner.port, { method: "POST", path: "/portal/api/sessions/revoke-all", headers: bearer(ownerCookie), body: {} })).status).toBe(200);
    expect((await call(owner.port, { path: "/portal/api/state", headers: bearer(ownerCookie) })).status).toBe(401);

    // Revoke-one from the desk key drops the person's logins on both transports.
    const one = await serve();
    const person = await portalCookie(one.port);
    expect((await call(one.port, { path: "/portal/api/state", headers: bearer(person) })).status).toBe(200);
    expect((await call(one.port, { method: "POST", path: "/api/sessions/revoke", headers: one.auth, body: { userId: portalUser.id } })).status).toBe(200);
    expect((await call(one.port, { path: "/portal/api/state", headers: bearer(person) })).status).toBe(401);
  });

  it("ends Bearer access at expiry on the same clock as the cookie", async () => {
    let clock = Date.parse("2027-01-02T12:00:00.000Z");
    const { port } = await serve({ now: () => clock });
    const cookie = await portalCookie(port);
    expect((await call(port, { path: "/portal/api/state", headers: bearer(cookie) })).status).toBe(200);
    clock += PORTAL_SESSION_MS;
    expect((await call(port, { path: "/portal/api/state", headers: bearer(cookie) })).status).toBe(401);
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: cookie } })).status).toBe(401);
  });

  it("exempts a Bearer write from the Origin check and keeps it for the cookie", async () => {
    const { port } = await serve({ config: { portalModeratorWrites: true } });
    const cookie = await portalCookie(port);
    const session = { Cookie: cookie };
    const origin = `http://localhost:${port}`;
    const write = (headers: Record<string, string>, body: unknown = { name: "modcmd", response: "x" }) => call(port, { method: "POST", path: "/portal/api/commands", headers, body });

    // A cookie-authenticated write keeps the #861 check exactly.
    expect((await write({ ...session, Origin: "https://evil.example" })).status).toBe(403);
    expect((await write({ ...session, Referer: "https://evil.example/portal" })).status).toBe(403);
    expect((await call(port, { path: "/portal/api/state", headers: session })).json.commands).toEqual([]);
    expect((await write({ ...session, Origin: origin })).json.commands[0].name).toBe("modcmd");
    expect((await call(port, { method: "POST", path: "/portal/api/commands/delete", headers: { ...session, Origin: origin }, body: { id: "modcmd" } })).status).toBe(200);

    // A Bearer token is not an ambient credential, so the check does not
    // apply: no Origin at all, and a foreign Origin the browser could never
    // have attached the token to, both write.
    expect((await write(bearer(cookie))).json.commands.map((item: { name: string }) => item.name)).toEqual(["modcmd"]);
    expect((await write({ ...bearer(cookie), Origin: "https://evil.example" }, { name: "token", response: "y" })).json.commands.map((item: { name: string }) => item.name)).toEqual([
      "modcmd",
      "token",
    ]);

    // The JSON content-type rule still applies on the token transport.
    const plain = await call(port, {
      method: "POST",
      path: "/portal/api/filters",
      headers: { ...bearer(cookie), "Content-Type": "text/plain" },
      body: JSON.stringify({ permitSec: 90 }),
    });
    expect(plain.status).toBe(415);
    expect((await call(port, { path: "/portal/api/state", headers: bearer(cookie) })).json.filters.permitSec).toBe(60);
  });

  it("keeps the two credentials on their own surfaces", async () => {
    const { port, auth } = await serve();
    const cookie = await portalCookie(port);
    // The bot API key never resolves as a portal session, and never falls
    // back to a cookie beside it.
    expect(await call(port, { path: "/portal/api/state", headers: auth })).toMatchObject({ status: 401, json: { error: "Log in with Twitch." } });
    expect((await call(port, { path: "/portal/api/state", headers: { ...auth, Cookie: cookie } })).status).toBe(401);
    // The portal session never authenticates the bot-key surface, on any path.
    for (const pathname of ["/api/state", "/api/export", "/api/events", "/api/sessions"]) {
      expect((await call(port, { path: pathname, headers: bearer(cookie) })).status, pathname).toBe(401);
    }
    // The desk key still works as before.
    expect((await call(port, { path: "/api/state", headers: auth })).status).toBe(200);
  });

  it("binds a moderator Bearer session to authorOnly exactly like the cookie", async () => {
    const off = await serve();
    const cookie = await portalCookie(off.port);
    expect(await call(off.port, { method: "POST", path: "/portal/api/timers", headers: bearer(cookie), body: { name: "plug", message: "follow" } })).toMatchObject({
      status: 403,
      json: { error: "Only the channel owner can do that." },
    });
    const on = await serve({ config: { portalModeratorWrites: true } });
    const mod = await portalCookie(on.port);
    expect((await call(on.port, { method: "POST", path: "/portal/api/timers", headers: bearer(mod), body: { name: "plug", message: "follow" } })).json.timers[0].name).toBe("plug");
    // Owner-only routes stay owner-only on the token transport.
    expect((await call(on.port, { method: "POST", path: "/portal/api/hooks", headers: bearer(mod), body: { name: "reader", trigger: "ask", url: "https://hooks.example/in" } })).status).toBe(403);
  });
});

describe("bot change record over HTTP", () => {
  /** Obviously fake strings. A test asserts the fake does not reach bot-changes.json. */
  const FAKE = {
    discordId: "000000000000000000",
    discordToken: "FAKEDISCORDDTOKEN000000000000",
    hookSecret: "hook-SECRET-FAKE-000",
    accessToken: "bot-access-FAKE-TOKEN-STRING-0000",
    refreshToken: "bot-refresh-FAKE-TOKEN-STRING-0000",
  };

  /** What bot-changes.json holds once every save has landed. */
  async function record(dir: string): Promise<string> {
    await settle(30);
    await flushDurableWrites();
    return fs.readFileSync(path.join(dir, "bot-changes.json"), "utf8");
  }

  it("records an API edit, a portal edit, and an import with the layer each came through", async () => {
    const { port, auth, dir, service } = await serve({ config: { portalModeratorWrites: true } });
    const post = (pathname: string, body: unknown, headers: Record<string, string>) => call(port, { method: "POST", path: pathname, headers, body });
    expect((await post("/api/commands", { name: "hi", response: "hello" }, auth)).status).toBe(200);
    const mod = { Cookie: await portalCookie(port) };
    expect((await post("/portal/api/filters", { permitSec: 120 }, mod)).status).toBe(200);
    expect((await post("/api/import/config", { commands: [{ name: "one", response: "1" }, { name: "two", response: "2" }] }, auth)).status).toBe(200);
    expect((await post("/api/platforms", { enabled: ["twitch"] }, auth)).status).toBe(200);
    expect((await post("/api/accounts", { twitch: "channel" }, auth)).status).toBe(200);

    expect(service.changeLog().map((row) => [row.area, row.op, row.name, row.via])).toEqual([
      ["commands", "add", "hi", "api"],
      ["filters", "update", "filters", "portal"],
      ["commands", "replace", "config", "api"],
      ["platforms", "update", "enabled", "api"],
      ["accounts", "update", "posting accounts", "api"],
    ]);
    expect(service.changeLog()[0]).toMatchObject({ after: { name: "hi", response: "hello" } });
    expect(service.changeLog()[1]).toMatchObject({ before: { permitSec: 60 }, after: { permitSec: 120 } });
    // An import is one entry with counts, never the rows.
    expect(service.changeLog()[2]).toMatchObject({ before: { count: 1 }, after: { count: 2 } });
    await record(dir);
    const saved = readJson(dir, "bot-changes.json");
    expect(saved.version).toBe(1);
    expect(saved.entries).toEqual(service.changeLog());
    expectPrivateMode(path.join(dir, "bot-changes.json"), 0o600);
  });

  it("records nothing for a write a gate refused", async () => {
    const { port, service } = await serve();
    const mod = { Cookie: await portalCookie(port) };
    // Portal writes are off, and a call without the key is not the owner.
    expect((await call(port, { method: "POST", path: "/portal/api/commands", headers: mod, body: { name: "x", response: "y" } })).status).toBe(403);
    expect((await call(port, { method: "POST", path: "/api/commands", body: { name: "x", response: "y" } })).status).toBe(401);
    await settle(30);
    expect(service.changeLog()).toEqual([]);
  });

  it("records a hook saved through the API with the shape of its URL and no query, credential, or token path segment", async () => {
    const { port, auth, dir } = await serve();
    const url = `https://name:${FAKE.hookSecret}@discord.example/api/webhooks/${FAKE.discordId}/${FAKE.discordToken}?wait=true`;
    // The address a hook may use has no name or password in it; one that does is refused.
    expect((await call(port, { method: "POST", path: "/api/hooks", headers: auth, body: { name: "reader", trigger: "ask", url } })).status).toBe(400);

    const saved = await call(port, {
      method: "POST",
      path: "/api/hooks",
      headers: auth,
      body: { name: "reader", trigger: "ask", url: `https://discord.example/api/webhooks/${FAKE.discordId}/${FAKE.discordToken}?wait=true`, secret: FAKE.hookSecret, reply: "chat" },
    });
    expect(saved.status).toBe(200);
    const text = await record(dir);
    expect(readJson(dir, "bot-changes.json").entries).toEqual([
      expect.objectContaining({
        area: "hooks",
        op: "add",
        name: "reader",
        via: "api",
        after: expect.objectContaining({ url: "discord.example/api/webhooks/[redacted]/[redacted]", secret: "[redacted]" }),
      }),
    ]);
    for (const value of [FAKE.discordId, FAKE.discordToken, FAKE.hookSecret, "wait=true", "?"]) expect(text).not.toContain(value);
    // The hook itself was saved whole.
    expect(readJson(dir, "bot.json").hooks[0]).toMatchObject({ url: `https://discord.example/api/webhooks/${FAKE.discordId}/${FAKE.discordToken}?wait=true`, secret: FAKE.hookSecret });
  });

  it("records a token import through the API as a session that is set, and the file holds no token", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const { port, auth, dir } = await serve();
    const reply = await call(port, {
      method: "POST",
      path: "/api/import/tokens",
      headers: auth,
      body: { accessToken: FAKE.accessToken, refreshToken: FAKE.refreshToken, userId: BOT_USER_ID, login: BOT_LOGIN },
    });
    expect(reply.status).toBe(200);
    const text = await record(dir);
    for (const value of [FAKE.accessToken, FAKE.refreshToken]) expect(text).not.toContain(value);
    expect(readJson(dir, "bot-changes.json").entries).toEqual([
      expect.objectContaining({
        area: "import",
        op: "replace",
        name: "twitch session",
        via: "api",
        before: null,
        after: expect.objectContaining({ accessToken: "[redacted]", refreshToken: "[redacted]", login: BOT_LOGIN, userId: BOT_USER_ID }),
      }),
    ]);
    // The token file holds the session. The record is what leaves it out.
    expect(readJson(dir, "bot-tokens.json").accessToken).toBe(FAKE.accessToken);
  });
});

describe("portal route gates", () => {
  // Every POST route a portal session can reach, and the gate it must
  // carry. "author": the owner, the API key, or a moderator when the owner
  // allows portal writes. "owner": the owner or the API key only. The scan
  // below fails when a route is added to http.ts without a row here, so a
  // new write route cannot ship ungated or under-gated by accident.
  const PORTAL_WRITE_GATES: Record<string, "author" | "owner"> = {
    login: "owner",
    commands: "author",
    "commands/delete": "author",
    timers: "author",
    "timers/delete": "author",
    filters: "author",
    regulars: "author",
    extras: "author",
    hooks: "owner",
    "hooks/delete": "owner",
    "hooks/test": "owner",
    "sessions/revoke-all": "owner",
  };

  it("finds every portal write route in the table above", () => {
    const source = fs.readFileSync(path.resolve("packages/bot/src/http.ts"), "utf8");
    const found = [...source.matchAll(/method === "POST" && apiPath\(url, "([^"]+)"\)/g)].map((match) => match[1] ?? "");
    expect(new Set(found).size, "a portal write route is registered twice").toBe(found.length);
    expect(Object.keys(PORTAL_WRITE_GATES).sort()).toEqual([...new Set(found)].sort());
  });

  it("enforces the table for moderator, anonymous, and API-key callers", async () => {
    const off = await serve();
    const modOff = { Cookie: await portalCookie(off.port) };
    for (const route of Object.keys(PORTAL_WRITE_GATES)) {
      // With portal writes off (the default), a moderator passes no write gate.
      expect((await call(off.port, { method: "POST", path: `/portal/api/${route}`, headers: modOff, body: {} })).status, `moderator, writes off: ${route}`).toBe(403);
      // No session at all is refused before any gate is consulted.
      expect((await call(off.port, { method: "POST", path: `/portal/api/${route}`, body: {} })).status, `no session: ${route}`).toBe(401);
      // The API key is the owner's own credential and passes every gate
      // (the handler may still reject the empty body, but never with 401/403).
      const keyed = await call(off.port, { method: "POST", path: `/api/${route}`, headers: off.auth, body: {} });
      expect(keyed.status, `api key: ${route}`).not.toBe(401);
      expect(keyed.status, `api key: ${route}`).not.toBe(403);
    }
    const on = await serve({ config: { portalModeratorWrites: true } });
    const modOn = { Cookie: await portalCookie(on.port) };
    for (const [route, gate] of Object.entries(PORTAL_WRITE_GATES)) {
      const reply = await call(on.port, { method: "POST", path: `/portal/api/${route}`, headers: modOn, body: {} });
      // With portal writes on, author routes open to moderators (an empty
      // body may still fail validation, but not the gate); owner routes
      // stay owner-only.
      if (gate === "owner") expect(reply.status, `moderator, writes on: ${route}`).toBe(403);
      else expect(reply.status, `moderator, writes on: ${route}`).not.toBe(403);
    }
  });
});
