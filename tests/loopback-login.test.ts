import http from "node:http";
import net from "node:net";
import { describe, expect, it } from "vitest";
import type { KickTokens } from "../src/shared/kick/account";
import { KickConnection } from "../src/shared/kick/connection";
import { KICK_OAUTH_PATH, KICK_OAUTH_PORT } from "../src/shared/kick/oauth";
import { LOOPBACK_APPROVAL_MESSAGE } from "../src/shared/platform/connection-clarity";
import { waitForLoopbackCode } from "../src/shared/loopback-login";

const copy = {
  title: "Kick",
  granted: LOOPBACK_APPROVAL_MESSAGE,
  denied: "Kick did not grant access. You can close this window.",
  cancelled: "The Kick login was cancelled.",
  timedOut: "The Kick login timed out. Start it again.",
  busy: "Kick login is already waiting. Finish that one or cancel it.",
};

describe("loopback login", () => {
  it("ignores a callback with the wrong state and accepts it on both loopback addresses", async () => {
    const port = await freePort();
    const state = "a".repeat(32);
    let listening = false;
    const pending = waitForLoopbackCode({
      ...copy,
      port,
      path: "/kick/callback",
      expectedState: state,
      onListening: () => {
        listening = true;
      },
    });
    await waitFor(() => listening);
    const wrong = await fetch(`http://127.0.0.1:${port}/kick/callback?error=access_denied`);
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).not.toContain("access_denied");
    const v6 = await fetch(`http://[::1]:${port}/kick/callback?code=from-v6&state=${state}`, {
      signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    if (v6) {
      expect(v6.status).toBe(200);
      expect(await v6.text()).toContain("Approval received");
      await expect(pending).resolves.toEqual({ code: "from-v6", state });
      return;
    }
    const v4 = await fetch(`http://127.0.0.1:${port}/kick/callback?code=from-v4&state=${state}`);
    expect(v4.status).toBe(200);
    await expect(pending).resolves.toEqual({ code: "from-v4", state });
  });

  it("stops listening when the login times out or is cancelled", async () => {
    const timedPort = await freePort();
    await expect(
      waitForLoopbackCode({ ...copy, port: timedPort, path: "/kick/callback", expectedState: "state", timeoutMs: 30 }),
    ).rejects.toThrow(/timed out/);
    const again = await freePortProbe(timedPort);
    expect(again).toBe(true);

    const port = await freePort();
    const signal = new AbortController();
    const pending = waitForLoopbackCode({ ...copy, port, path: "/youtube/callback", expectedState: "state", signal: signal.signal });
    signal.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(await freePortProbe(port)).toBe(true);
  });

  it("opens the Kick browser after the callback port is accepting connections", async () => {
    let status = 0;
    const connection = new KickConnection({
      client: () => ({ clientId: "client12345", clientSecret: "secret-value" }),
      tokens: () => null,
      saveTokens: () => undefined,
      clearTokens: () => undefined,
      relayUrl: () => "",
      relaySecret: () => "",
      fetchImpl: async () => new Response("{}", { status: 500 }),
      onLoginUrl: () => {
        void fetch(`http://127.0.0.1:${KICK_OAUTH_PORT}/kick/callback?state=wrong`)
          .then((res) => {
            status = res.status;
          })
          .catch(() => {
            status = -1;
          });
      },
    });
    const pending = connection.beginLogin();
    try {
      await waitFor(() => status !== 0);
      expect(status).toBe(400);
    } finally {
      connection.cancelLogin();
      await pending;
    }
  });
});

describe("Kick login cancellation", () => {
  interface Gate {
    promise: Promise<void>;
    release: () => void;
  }

  function gate(): Gate {
    let release: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  }

  function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }

  function harness(
    hooks: {
      onToken?: () => Promise<void>;
      onSave?: (call: number) => Promise<void>;
      onIdentity?: () => Promise<void>;
    } = {},
  ) {
    let stored: KickTokens | null = null;
    let clears = 0;
    let identityCalls = 0;
    let loginUrl = "";
    const saves: KickTokens[] = [];
    const statuses: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const where = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (where === "https://id.kick.com/oauth/token") {
        await hooks.onToken?.();
        return json({ access_token: "kick-access", refresh_token: "kick-refresh", expires_in: 3600, scope: "user:read channel:read chat:write" });
      }
      if (where.includes("/public/v1/users")) {
        identityCalls += 1;
        await hooks.onIdentity?.();
        return json({ data: [{ user_id: 7, name: "Cleric" }] });
      }
      if (where.includes("/public/v1/channels")) {
        return json({
          data: [
            {
              broadcaster_user_id: 7,
              slug: "cleric",
              stream_title: "Live",
              category: { id: 1, name: "Games" },
              stream: { is_live: false, viewer_count: 0, start_time: "" },
            },
          ],
        });
      }
      return json({}, 500);
    };
    const connection = new KickConnection({
      fetchImpl,
      client: () => ({ clientId: "client12345", clientSecret: "secret-value" }),
      tokens: () => stored,
      saveTokens: async (tokens) => {
        saves.push(tokens);
        await hooks.onSave?.(saves.length);
        stored = tokens;
      },
      clearTokens: () => {
        clears += 1;
        stored = null;
      },
      relayUrl: () => "",
      relaySecret: () => "",
      onLoginUrl: (url) => {
        loginUrl = url;
      },
      onStatus: (_state, detail) => {
        statuses.push(detail);
      },
    });
    return {
      connection,
      saves,
      statuses,
      stored: () => stored,
      clears: () => clears,
      identityCalls: () => identityCalls,
      loginUrl: () => loginUrl,
    };
  }

  async function deliverCallback(h: ReturnType<typeof harness>): Promise<void> {
    await waitFor(() => h.loginUrl() !== "");
    const state = new URL(h.loginUrl()).searchParams.get("state") ?? "";
    // agent: false keeps this request off the shared fetch pool: every test
    // binds the same callback port, and a pooled keep-alive socket would
    // deliver the next test's callback to the previous test's listener.
    const status = await new Promise<number>((resolve, reject) => {
      const request = http.get(
        { host: "127.0.0.1", port: KICK_OAUTH_PORT, path: `${KICK_OAUTH_PATH}?code=the-code&state=${state}`, agent: false },
        (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode ?? 0));
        },
      );
      request.on("error", reject);
    });
    expect(status).toBe(200);
  }

  it("clears the pending login so a second begin can start fresh", async () => {
    const h = harness();
    const first = h.connection.beginLogin();
    await waitFor(() => h.loginUrl() !== "");
    expect(h.connection.loginWaiting()).toBe(true);

    h.connection.cancelLogin();
    await first;
    expect(h.connection.loginWaiting()).toBe(false);

    // The callback listener closes asynchronously; let the port free before
    // the same connection starts its next login.
    await untilPortFree(KICK_OAUTH_PORT);
    const second = h.connection.beginLogin();
    expect(h.connection.loginWaiting()).toBe(true);
    h.connection.cancelLogin();
    await second;
    expect(h.connection.loginWaiting()).toBe(false);
  });

  it("completes the login when nothing is cancelled", async () => {
    const h = harness();
    const pending = h.connection.beginLogin();
    await deliverCallback(h);
    await pending;
    expect(h.saves).toHaveLength(2);
    expect(h.stored()).toMatchObject({ userId: "7", login: "Cleric", slug: "cleric" });
    expect(h.connection.snapshot().account).toBe("Cleric");
    // open() ran: with no relay configured the connection says so.
    expect(h.statuses).toContain("No relay configured");
  });

  it("saves nothing when the login is cancelled during the code exchange", async () => {
    const tokenGate = gate();
    let tokenStarted = false;
    const h = harness({
      onToken: async () => {
        tokenStarted = true;
        await tokenGate.promise;
      },
    });
    const pending = h.connection.beginLogin();
    await deliverCallback(h);
    await waitFor(() => tokenStarted);
    h.connection.cancelLogin();
    tokenGate.release();
    await pending;
    expect(h.saves).toEqual([]);
    expect(h.stored()).toBeNull();
    expect(h.identityCalls()).toBe(0);
    expect(h.statuses).not.toContain("No relay configured");
  });

  it("clears the saved tokens when the login is cancelled during the first save", async () => {
    const saveGate = gate();
    let saveStarted = false;
    const h = harness({
      onSave: async (call) => {
        if (call === 1) {
          saveStarted = true;
          await saveGate.promise;
        }
      },
    });
    const pending = h.connection.beginLogin();
    await deliverCallback(h);
    await waitFor(() => saveStarted);
    h.connection.cancelLogin();
    saveGate.release();
    await pending;
    expect(h.stored()).toBeNull();
    expect(h.clears()).toBeGreaterThan(0);
    expect(h.identityCalls()).toBe(0);
    expect(h.statuses).not.toContain("No relay configured");
  });

  it("clears the saved tokens and never reconnects when the login is cancelled during the identity read", async () => {
    const identityGate = gate();
    let identityStarted = false;
    const h = harness({
      onIdentity: async () => {
        identityStarted = true;
        await identityGate.promise;
      },
    });
    const pending = h.connection.beginLogin();
    await deliverCallback(h);
    await waitFor(() => identityStarted);
    h.connection.cancelLogin();
    identityGate.release();
    await pending;
    expect(h.saves).toHaveLength(1);
    expect(h.stored()).toBeNull();
    expect(h.clears()).toBeGreaterThan(0);
    expect(h.connection.snapshot().account).toBeNull();
    expect(h.statuses).not.toContain("No relay configured");
  });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function freePortProbe(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

async function waitFor(check: () => boolean): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 3000) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function untilPortFree(port: number): Promise<void> {
  const start = Date.now();
  while (!(await freePortProbe(port))) {
    if (Date.now() - start > 3000) throw new Error("The Kick callback port did not free.");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
