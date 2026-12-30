import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { BROADCASTER_ID, CHANNEL, CLIENT_ID, createBot, startHttp, type BotFixture } from "./helpers/bot";
import { json, type FetchHandler } from "./helpers/fetch-router";

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: any;
}

function call(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: unknown; host?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : typeof options.body === "string" ? options.body : JSON.stringify(options.body);
    const headers: Record<string, string> = { Host: options.host ?? `localhost:${port}` };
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

const modUser = { id: "8", login: "coolmod" };
const ownerUser = { id: BROADCASTER_ID, login: CHANNEL };

const servers: { close: () => Promise<void> }[] = [];
const fixtures: BotFixture[] = [];

/** A portal login walk that can act as either user, so the tests can seed two sessions. */
async function serve() {
  let currentUser = modUser;
  const portalApis: FetchHandler = (request) => {
    if (request.where === "id.twitch.tv/oauth2/token" && new URLSearchParams(request.body).get("grant_type") === "authorization_code") {
      return json({ access_token: "portal-access-TESTTOKEN" });
    }
    if (request.where === "api.twitch.tv/helix/users" && !request.query.get("login")) return json({ data: [currentUser] });
    if (request.where === "api.twitch.tv/helix/moderation/channels") {
      return json({ data: request.query.get("user_id") === modUser.id ? [{ broadcaster_id: BROADCASTER_ID, broadcaster_login: CHANNEL }] : [] });
    }
    return undefined;
  };
  const fixture = createBot({ twitch: false, extra: portalApis });
  fixtures.push(fixture);
  const server = await startHttp(fixture.service, { host: "127.0.0.1", port: 0, clientId: () => CLIENT_ID, fetchImpl: fixture.fetchImpl });
  servers.push(server);
  const auth = { Authorization: `Bearer ${fixture.service.apiKey()}` };
  async function login(user: { id: string; login: string }): Promise<string> {
    currentUser = user;
    const start = await call(server.port, { path: "/portal/login" });
    const state = new URL(String(start.headers.location)).searchParams.get("state") ?? "";
    const oauth = String(start.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
    const ok = await call(server.port, { path: `/portal/callback?code=c&state=${state}`, headers: { Cookie: oauth } });
    return String(ok.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
  }
  return { ...fixture, port: server.port, auth, login };
}

afterEach(async () => {
  for (const server of servers) await server.close();
  servers.length = 0;
  for (const fixture of fixtures) fixture.stop();
  fixtures.length = 0;
});

describe("portal session list", () => {
  it("lists every live portal session to the bot API key, with roles and no hash", async () => {
    const { port, auth, login } = await serve();
    const mod = await login(modUser);
    const owner = await login(ownerUser);
    expect(mod).not.toBe("");
    expect(owner).not.toBe("");

    const reply = await call(port, { path: "/api/sessions", headers: auth });
    expect(reply.status).toBe(200);
    expect(reply.json.sessions).toHaveLength(2);
    // Sorted by login, then userId.
    expect(reply.json.sessions).toEqual([
      { userId: "8", login: "coolmod", role: "moderator", expiresAt: expect.any(Number) },
      { userId: BROADCASTER_ID, login: CHANNEL, role: "owner", expiresAt: expect.any(Number) },
    ]);
    for (const row of reply.json.sessions) {
      expect(Object.keys(row).sort()).toEqual(["expiresAt", "login", "role", "userId"]);
      expect(row.expiresAt).toBeGreaterThan(Date.now());
    }
    expect(reply.text).not.toContain("idHash");
    // Both cookies are real sessions, so the list is the store, not a fixture.
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: mod } })).status).toBe(200);
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: owner } })).status).toBe(200);
  });

  it("revokes one person's sessions and leaves the other's", async () => {
    const { port, auth, login } = await serve();
    const mod = await login(modUser);
    const owner = await login(ownerUser);

    const revoked = await call(port, { method: "POST", path: "/api/sessions/revoke", headers: auth, body: { userId: "8" } });
    expect(revoked.status).toBe(200);
    expect(revoked.json.sessions).toEqual([{ userId: BROADCASTER_ID, login: CHANNEL, role: "owner", expiresAt: expect.any(Number) }]);
    // The response list is the fresh list, and a follow-up GET agrees.
    const listed = await call(port, { path: "/api/sessions", headers: auth });
    expect(listed.json.sessions).toEqual(revoked.json.sessions);
    // The moderator's cookie is genuinely dead; the owner's still works.
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: mod } })).status).toBe(401);
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: owner } })).status).toBe(200);
  });

  it("refuses a revoke without a usable userId and leaves the list alone", async () => {
    const { port, auth, login } = await serve();
    await login(modUser);

    for (const body of [{}, { userId: 8 }, { userId: null }, { userId: "" }]) {
      const refused = await call(port, { method: "POST", path: "/api/sessions/revoke", headers: auth, body });
      expect(refused.status, JSON.stringify(body)).toBe(400);
      expect(typeof refused.json.error).toBe("string");
    }
    // An unknown user is not an error: nothing was there to remove.
    const unknown = await call(port, { method: "POST", path: "/api/sessions/revoke", headers: auth, body: { userId: "404" } });
    expect(unknown.status).toBe(200);
    expect(unknown.json.sessions).toEqual([{ userId: "8", login: "coolmod", role: "moderator", expiresAt: expect.any(Number) }]);
    expect((await call(port, { path: "/api/sessions", headers: auth })).json.sessions).toEqual(unknown.json.sessions);
  });

  it("refuses both routes without the key and from a portal session, and never exposes them on /portal/api", async () => {
    const { port, login } = await serve();
    const mod = await login(modUser);

    const refusedCallers: (Record<string, string> | undefined)[] = [undefined, { Authorization: "Bearer wrong" }, { Cookie: mod }];
    for (const headers of refusedCallers) {
      const listed = await call(port, { path: "/api/sessions", headers });
      expect(listed).toMatchObject({ status: 401, json: { error: "Missing bot API key." } });
      const revoked = await call(port, { method: "POST", path: "/api/sessions/revoke", headers, body: { userId: "8" } });
      expect(revoked).toMatchObject({ status: 401, json: { error: "Missing bot API key." } });
    }

    // The exact paths are the posture: the portal surface has no such routes.
    for (const path of ["/portal/api/sessions", "/portal/api/sessions/revoke"]) {
      expect((await call(port, { path, headers: { Cookie: mod } })).status, path).toBe(404);
    }
    // None of the refused calls revoked the moderator's own session.
    expect((await call(port, { path: "/portal/api/state", headers: { Cookie: mod } })).status).toBe(200);
  });
});
