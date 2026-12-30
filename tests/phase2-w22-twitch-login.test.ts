import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BROADCASTER_ID, CHANNEL, CLIENT_ID, createBot, startHttp, type BotFixture } from "./helpers/bot";
import { json, type FetchHandler } from "./helpers/fetch-router";

// ---------------------------------------------------------------------------
// W2.2 — the Twitch login HTTP trio: /api/twitch/login|logout|cancel
// ---------------------------------------------------------------------------

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: any;
}

function call(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: unknown }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body);
    const headers: Record<string, string> = { Host: `localhost:${port}` };
    Object.assign(headers, options.headers);
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: unknown = undefined;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = undefined;
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: parsed });
        });
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const DEVICE_CODE = "device-TEST";
const USER_CODE = "ABCD1234";
const VERIFICATION_URI = "https://www.twitch.tv/activate";

/**
 * The device-code grant, stubbed the way the platform HTTP tests stub Twitch:
 * the device endpoint issues a code and the token endpoint keeps answering
 * `authorization_pending`, so the prompt stays in the snapshot for the whole
 * test instead of completing a login behind the assertion. `interval: 0`
 * keeps that poll loop off a real five-second timer; the fixture cancels it
 * after each test.
 */
const deviceApis: FetchHandler = (request) => {
  if (request.where === "id.twitch.tv/oauth2/device" && request.method === "POST") {
    return json({ device_code: DEVICE_CODE, user_code: USER_CODE, verification_uri: VERIFICATION_URI, expires_in: 1800, interval: 0 });
  }
  if (request.where === "id.twitch.tv/oauth2/token" && new URLSearchParams(request.body).get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code") {
    return json({ message: "authorization_pending" }, 400);
  }
  return undefined;
};

const portalUser = { id: "8", login: "coolmod", display_name: "CoolMod" };

/** Only what a portal login needs: the code exchange, the identity, and the mod-channels check. */
const portalApis: FetchHandler = (request) => {
  if (request.where === "id.twitch.tv/oauth2/token" && new URLSearchParams(request.body).get("grant_type") === "authorization_code") {
    return json({ access_token: "portal-access-TESTTOKEN" });
  }
  if (request.where === "api.twitch.tv/helix/users" && !request.query.get("login")) return json({ data: [portalUser] });
  if (request.where === "api.twitch.tv/helix/moderation/channels") {
    return json({ data: request.query.get("user_id") === "8" ? [{ broadcaster_id: BROADCASTER_ID, broadcaster_login: CHANNEL }] : [] });
  }
  return undefined;
};

/** The first handler that answers wins, so a test can add its own stubs on top of the portal's. */
function compose(...handlers: FetchHandler[]): FetchHandler {
  return async (request) => {
    for (const handler of handlers) {
      const reply = await handler(request);
      if (reply) return reply;
    }
    return undefined;
  };
}

const servers: { close: () => Promise<void> }[] = [];
const fixtures: BotFixture[] = [];

async function serve(options: Parameters<typeof createBot>[0] = {}, extra?: FetchHandler) {
  const fixture = createBot({ twitch: false, extra: compose(extra ?? (() => undefined), portalApis), ...options });
  fixtures.push(fixture);
  const server = await startHttp(fixture.service, { host: "127.0.0.1", port: 0, clientId: () => CLIENT_ID, fetchImpl: fixture.fetchImpl });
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

afterEach(async () => {
  // A started device login holds a poll loop; cancel it before the fixture goes.
  for (const fixture of fixtures) fixture.service.cancelLogin();
  for (const server of servers) await server.close();
  servers.length = 0;
  for (const fixture of fixtures) fixture.stop();
  fixtures.length = 0;
});

describe("Twitch login HTTP routes", () => {
  it("starts the device login and answers with the snapshot carrying the code", async () => {
    const { port, auth, sent } = await serve({}, deviceApis);
    const reply = await call(port, { method: "POST", path: "/api/twitch/login", headers: auth });
    expect(reply.status).toBe(200);
    expect(reply.json.login).toMatchObject({ userCode: USER_CODE, verificationUri: VERIFICATION_URI, expiresAt: expect.any(Number) });
    // The same snapshot shape every other /api write answers with.
    expect(reply.json).toMatchObject({ channelLogin: CHANNEL, broadcasterId: BROADCASTER_ID });
    // The route drove the real service: one device-code request, with the configured client id.
    const device = sent("id.twitch.tv/oauth2/device", "POST");
    expect(device).toHaveLength(1);
    expect(new URLSearchParams(device[0]?.body).get("client_id")).toBe(CLIENT_ID);
  });

  it("cancels a started login and the snapshot's login is null again", async () => {
    const { port, auth } = await serve({}, deviceApis);
    const started = await call(port, { method: "POST", path: "/api/twitch/login", headers: auth });
    expect(started.status).toBe(200);
    expect(started.json.login).not.toBeNull();

    const cancelled = await call(port, { method: "POST", path: "/api/twitch/cancel", headers: auth });
    expect(cancelled.status).toBe(200);
    expect(cancelled.json.login).toBeNull();

    // A later keyed read agrees: nothing is waiting.
    const state = await call(port, { path: "/api/state", headers: auth });
    expect(state.json.login).toBeNull();
  });

  it("logs the bot account out and answers with the snapshot", async () => {
    const { port, auth, dir, sent } = await serve({ twitch: true }, deviceApis);
    expect((await call(port, { path: "/api/state", headers: auth })).json.botLogin).toBe("clericbot");
    const reply = await call(port, { method: "POST", path: "/api/twitch/logout", headers: auth });
    expect(reply.status).toBe(200);
    expect(reply.json).toMatchObject({ botLogin: null, login: null });
    expect(fs.existsSync(path.join(dir, "bot-tokens.json"))).toBe(false);
    expect(sent("id.twitch.tv/oauth2/device")).toHaveLength(0);
  });

  it("rejects a request without the bot API key the way every /api route does, and starts nothing", async () => {
    const { port, auth, sent } = await serve({}, deviceApis);
    for (const headers of [undefined, { Authorization: "Bearer wrong" }]) {
      const reply = await call(port, { method: "POST", path: "/api/twitch/login", headers });
      expect(reply).toMatchObject({ status: 401, json: { error: "Missing bot API key." } });
    }
    // No login was started: a keyed read still shows `login: null`, and the
    // device endpoint was never asked for a code.
    expect((await call(port, { path: "/api/state", headers: auth })).json.login).toBeNull();
    expect(sent("id.twitch.tv/oauth2/device")).toHaveLength(0);
  });

  it("is unreachable from a real portal session cookie", async () => {
    const { port, auth, sent } = await serve({}, deviceApis);
    const cookie = await portalCookie(port);
    expect(cookie).not.toBe("");
    // The session cookie rides the request; the exact /api path still has no
    // portal branch, so the bot key gate refuses it.
    const reply = await call(port, { method: "POST", path: "/api/twitch/login", headers: { Cookie: cookie } });
    expect(reply).toMatchObject({ status: 401, json: { error: "Missing bot API key." } });
    expect((await call(port, { path: "/api/state", headers: auth })).json.login).toBeNull();
    expect(sent("id.twitch.tv/oauth2/device")).toHaveLength(0);
  });
});
