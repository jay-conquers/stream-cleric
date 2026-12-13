import { describe, expect, it } from "vitest";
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
