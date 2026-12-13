import { afterEach, describe, expect, it, vi } from "vitest";
import type { KickTokens } from "../src/shared/kick/account";
import { KickConnection } from "../src/shared/kick/connection";
import { until } from "./helpers/fetch-router";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const staleTokens: KickTokens = {
  clientId: "client12345",
  accessToken: "kick-access-1",
  refreshToken: "kick-refresh-1",
  expiresAt: Date.now() - 1000,
  scopes: ["user:read", "channel:read", "chat:write"],
  userId: "7",
  login: "Cleric",
  slug: "cleric",
};

function harness(fetchImpl: typeof fetch) {
  let stored: KickTokens | null = { ...staleTokens };
  const saves: KickTokens[] = [];
  const connection = new KickConnection({
    fetchImpl,
    client: () => ({ clientId: "client12345", clientSecret: "secret-value" }),
    tokens: () => stored,
    saveTokens: (tokens) => {
      saves.push(tokens);
      stored = tokens;
    },
    clearTokens: () => {
      stored = null;
    },
    relayUrl: () => "",
    relaySecret: () => "",
  });
  return { connection, saves, stored: () => stored };
}

function identityFetch(tokenFetch: (call: number) => Promise<Response>): { fetchImpl: typeof fetch; tokenCalls: () => number } {
  let calls = 0;
  const fetchImpl: typeof fetch = async (input) => {
    const where = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (where === "https://id.kick.com/oauth/token") {
      calls += 1;
      return tokenFetch(calls);
    }
    if (where.includes("/public/v1/users")) return json({ data: [{ user_id: 7, name: "Cleric" }] });
    if (where.includes("/public/v1/channels")) {
      return json({
        data: [
          {
            broadcaster_user_id: 7,
            slug: "cleric",
            stream_title: "Live",
            category: { id: 1, name: "Games" },
            stream: { is_live: true, viewer_count: 3, start_time: "2026-01-01T00:00:00Z" },
          },
        ],
      });
    }
    return json({}, 500);
  };
  return { fetchImpl, tokenCalls: () => calls };
}

describe("Kick token refresh", () => {
  it("shares one refresh across concurrent callers and stores the rotated token", async () => {
    let releaseRefresh: () => void = () => undefined;
    const { fetchImpl, tokenCalls } = identityFetch(async () => {
      await new Promise<void>((resolve) => {
        releaseRefresh = resolve;
      });
      return json({ access_token: "kick-access-2", refresh_token: "kick-refresh-2", expires_in: 3600, scope: "user:read channel:read chat:write" });
    });
    const h = harness(fetchImpl);
    const pending = Array.from({ length: 5 }, () => h.connection.readChannel());
    await until(() => tokenCalls() === 1);
    // Every caller is parked on the same in-flight refresh.
    expect(tokenCalls()).toBe(1);
    releaseRefresh();
    const identities = await Promise.all(pending);
    expect(identities).toHaveLength(5);
    for (const who of identities) expect(who.userId).toBe("7");
    expect(tokenCalls()).toBe(1);
    expect(h.saves).toHaveLength(1);
    expect(h.stored()).toMatchObject({ accessToken: "kick-access-2", refreshToken: "kick-refresh-2" });
  });

  it("rejects every waiter with the same error and lets the next call retry", async () => {
    let fail = true;
    const { fetchImpl, tokenCalls } = identityFetch(async () => {
      if (fail) return json({ error: "temporarily_unavailable" }, 500);
      return json({ access_token: "kick-access-2", refresh_token: "kick-refresh-2", expires_in: 3600, scope: "user:read channel:read chat:write" });
    });
    const h = harness(fetchImpl);
    const pending = Array.from({ length: 5 }, () => h.connection.readChannel());
    const settled = await Promise.allSettled(pending);
    expect(tokenCalls()).toBe(1);
    for (const outcome of settled) {
      expect(outcome.status).toBe("rejected");
      if (outcome.status === "rejected") expect(outcome.reason).toBeInstanceOf(Error);
    }
    const reasons = settled.map((outcome) => (outcome.status === "rejected" ? (outcome.reason as Error).message : ""));
    expect(new Set(reasons).size).toBe(1);
    expect(h.saves).toEqual([]);
    expect(h.stored()?.refreshToken).toBe("kick-refresh-1");

    fail = false;
    const who = await h.connection.readChannel();
    expect(who.userId).toBe("7");
    expect(tokenCalls()).toBe(2);
    expect(h.stored()?.refreshToken).toBe("kick-refresh-2");
  });
});

/** Minimal stand-in for the relay WebSocket: tests fire open and frames. */
class FakeRelaySocket {
  static instances: FakeRelaySocket[] = [];

  closed = false;
  private readonly listeners = new Map<string, Set<(event: { data?: unknown }) => void>>();

  constructor(readonly url: string) {
    FakeRelaySocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(): void {}

  close(): void {
    this.closed = true;
  }

  open(): void {
    for (const listener of this.listeners.get("open") ?? []) listener({});
  }

  /** The relay or the network dropped the socket. */
  drop(): void {
    this.closed = true;
    for (const listener of this.listeners.get("close") ?? []) listener({});
  }

  receive(frame: unknown): void {
    const data = JSON.stringify(frame);
    for (const listener of this.listeners.get("message") ?? []) listener({ data });
  }
}

describe("Kick identity poll", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("drops an identity read that lands after close instead of marking the channel live", async () => {
    vi.useFakeTimers();
    FakeRelaySocket.instances = [];
    vi.stubGlobal("WebSocket", FakeRelaySocket);

    let releaseIdentity: () => void = () => undefined;
    let userCalls = 0;
    const fetchImpl: typeof fetch = async (input) => {
      const where = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (where.includes("/public/v1/users")) {
        userCalls += 1;
        if (userCalls === 2) {
          await new Promise<void>((resolve) => {
            releaseIdentity = resolve;
          });
        }
        return json({ data: [{ user_id: 7, name: "Cleric" }] });
      }
      if (where.includes("/public/v1/channels")) {
        const live = userCalls >= 2;
        return json({
          data: [
            {
              broadcaster_user_id: 7,
              slug: "cleric",
              stream_title: live ? "After" : "Before",
              category: { id: 1, name: "Games" },
              stream: { is_live: live, viewer_count: live ? 9 : 0, start_time: "" },
            },
          ],
        });
      }
      if (where.includes("/events/subscriptions")) {
        return json({
          data: [
            { id: "sub-chat", event: "chat.message.sent" },
            { id: "sub-live", event: "livestream.status.updated" },
            { id: "sub-mod", event: "moderation.banned" },
          ],
        });
      }
      return json({}, 500);
    };

    const liveLines: { live: boolean; title: string }[] = [];
    const connection = new KickConnection({
      fetchImpl,
      client: () => ({ clientId: "client12345", clientSecret: "secret-value" }),
      tokens: () => ({ ...staleTokens, accessToken: "kick-access-fresh", expiresAt: Date.now() + 3_600_000 }),
      saveTokens: () => undefined,
      clearTokens: () => undefined,
      relayUrl: () => "wss://relay.example.test",
      relaySecret: () => "relay-secret-123456",
      onLive: (line) => liveLines.push({ live: line.live, title: line.title }),
    });

    await connection.open();
    const socket = FakeRelaySocket.instances[0];
    expect(socket).toBeDefined();
    socket?.open();
    socket?.receive({ type: "ready" });
    expect(connection.snapshot()).toMatchObject({ state: "connected", live: false, title: "Before" });
    expect(liveLines).toEqual([{ live: false, title: "Before" }]);

    // The 60-second poll starts an identity read that stays in flight.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(userCalls).toBe(2);

    await connection.close();
    releaseIdentity();
    await vi.advanceTimersByTimeAsync(0);

    expect(liveLines).toEqual([{ live: false, title: "Before" }]);
    expect(connection.snapshot()).toMatchObject({ state: "idle", live: false, title: "Before" });
  });
});

describe("Kick reconnect backoff", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("retries a failing connect at 1s, 2s, 4s … capped at 30s, and restarts at 1s after a ready relay", async () => {
    vi.useFakeTimers();
    FakeRelaySocket.instances = [];
    vi.stubGlobal("WebSocket", FakeRelaySocket);

    let failIdentity = true;
    let userCalls = 0;
    const fetchImpl: typeof fetch = async (input) => {
      const where = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (where.includes("/public/v1/users")) {
        userCalls += 1;
        if (failIdentity) return json({ message: "down" }, 500);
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
      if (where.includes("/events/subscriptions")) {
        return json({
          data: [
            { id: "sub-chat", event: "chat.message.sent" },
            { id: "sub-live", event: "livestream.status.updated" },
            { id: "sub-mod", event: "moderation.banned" },
          ],
        });
      }
      return json({}, 500);
    };
    const connection = new KickConnection({
      fetchImpl,
      client: () => ({ clientId: "client12345", clientSecret: "secret-value" }),
      tokens: () => ({ ...staleTokens, accessToken: "kick-access-fresh", expiresAt: Date.now() + 3_600_000 }),
      saveTokens: () => undefined,
      clearTokens: () => undefined,
      relayUrl: () => "wss://relay.example.test",
      relaySecret: () => "relay-secret-123456",
    });

    await connection.open();
    expect(userCalls).toBe(1);

    // Each failed connect schedules the next at twice the previous wait.
    const waits = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
    for (const wait of waits) {
      const before = userCalls;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(userCalls).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(userCalls).toBe(before + 1);
    }

    // A connect that reaches a ready relay resets the backoff.
    failIdentity = false;
    await vi.advanceTimersByTimeAsync(30_000);
    const socket = FakeRelaySocket.instances[FakeRelaySocket.instances.length - 1];
    expect(socket).toBeDefined();
    socket?.open();
    socket?.receive({ type: "ready" });
    expect(connection.snapshot().state).toBe("connected");

    socket?.drop();
    const socketsBefore = FakeRelaySocket.instances.length;
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeRelaySocket.instances.length).toBe(socketsBefore);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeRelaySocket.instances.length).toBe(socketsBefore + 1);

    await connection.close();
  });
});
