import { describe, expect, it } from "vitest";
import {
  CANTRIP_API_URL,
  CantripApiError,
  CantripClient,
  CantripTokenManager,
  cantripBaseUrl,
} from "../src/main/cantrip/client";
import { bodyOf, fetchRouter, json } from "./helpers/fetch-router";

const BASE = "https://api.cantriplabs.com";

describe("cantrip api client", () => {
  it("reads the shipped base URL and the CANTRIP_API_URL override", () => {
    expect(cantripBaseUrl({} as NodeJS.ProcessEnv)).toBe(CANTRIP_API_URL);
    expect(cantripBaseUrl({ CANTRIP_API_URL: "http://127.0.0.1:8787/" } as NodeJS.ProcessEnv)).toBe("http://127.0.0.1:8787");
    expect(cantripBaseUrl({ CANTRIP_API_URL: "  " } as NodeJS.ProcessEnv)).toBe(CANTRIP_API_URL);
  });

  it("posts /device/code with only the install label", async () => {
    const { fetchImpl, calls } = fetchRouter(() =>
      json({ device_code: "dev-1", user_code: "ABCD-1234", expires_in: 600, verification_url: `${BASE}/activate` }),
    );
    const client = new CantripClient({ baseUrl: BASE, fetchImpl });
    const code = await client.requestDeviceCode({ installLabel: "Studio PC" });
    expect(code).toEqual({ deviceCode: "dev-1", userCode: "ABCD-1234", expiresIn: 600, verificationUrl: `${BASE}/activate` });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toBe(`${BASE}/device/code`);
    expect(calls[0]?.headers["content-type"]).toBe("application/json");
    expect(bodyOf(calls[0])).toEqual({ install_label: "Studio PC" });
    expect(Object.keys(bodyOf(calls[0]) as Record<string, unknown>)).toEqual(["install_label"]);
  });

  it("posts an empty body when no install label is given", async () => {
    const { fetchImpl, calls } = fetchRouter(() =>
      json({ device_code: "dev-1", user_code: "ABCD-1234", expires_in: 600, verification_url: `${BASE}/activate` }),
    );
    await new CantripClient({ baseUrl: BASE, fetchImpl }).requestDeviceCode();
    expect(bodyOf(calls[0])).toEqual({});
  });

  it("posts /device/token and maps every status", async () => {
    const answers = [
      { status: "pending" },
      { status: "expired" },
      { status: "delivered" },
      { status: "approved", refresh_token: "refresh-1", grant_id: "grant-1", scopes: ["jobs:submit", "pool:sync"] },
    ];
    let index = 0;
    const { fetchImpl, calls } = fetchRouter(() => json(answers[index++]));
    const client = new CantripClient({ baseUrl: BASE, fetchImpl });
    expect(await client.pollDeviceToken("dev-1")).toEqual({ status: "pending" });
    expect(await client.pollDeviceToken("dev-1")).toEqual({ status: "expired" });
    expect(await client.pollDeviceToken("dev-1")).toEqual({ status: "delivered" });
    expect(await client.pollDeviceToken("dev-1")).toEqual({
      status: "approved",
      refreshToken: "refresh-1",
      grantId: "grant-1",
      scopes: ["jobs:submit", "pool:sync"],
    });
    for (const call of calls) {
      expect(call.method).toBe("POST");
      expect(call.url).toBe(`${BASE}/device/token`);
      expect(bodyOf(call)).toEqual({ device_code: "dev-1" });
      expect(Object.keys(bodyOf(call) as Record<string, unknown>)).toEqual(["device_code"]);
    }
  });

  it("posts /grants/token with only the refresh token", async () => {
    const { fetchImpl, calls } = fetchRouter(() =>
      json({ access_token: "access-1", expires_in: 900, scopes: ["jobs:submit"] }),
    );
    const token = await new CantripClient({ baseUrl: BASE, fetchImpl }).exchangeRefreshToken("refresh-1");
    expect(token).toEqual({ accessToken: "access-1", expiresIn: 900, scopes: ["jobs:submit"] });
    expect(calls[0]?.url).toBe(`${BASE}/grants/token`);
    expect(bodyOf(calls[0])).toEqual({ refresh_token: "refresh-1" });
    expect(Object.keys(bodyOf(calls[0]) as Record<string, unknown>)).toEqual(["refresh_token"]);
  });

  it("reads /grants/me/subscription with a bearer token and keeps counts optional", async () => {
    const { fetchImpl, calls } = fetchRouter(() =>
      json({ tier: "basic", status: "active", counts: { jobs: 3, pool: 1 } }),
    );
    const client = new CantripClient({ baseUrl: BASE, fetchImpl });
    expect(await client.readSubscription("access-1")).toEqual({
      tier: "basic",
      status: "active",
      counts: { jobs: 3, pool: 1 },
    });
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toBe(`${BASE}/grants/me/subscription`);
    expect(calls[0]?.headers.authorization).toBe("Bearer access-1");
    expect(calls[0]?.body).toBe("");

    const withoutCounts = fetchRouter(() => json({ tier: "basic", status: "active" }));
    expect(await new CantripClient({ baseUrl: BASE, fetchImpl: withoutCounts.fetchImpl }).readSubscription("access-1")).toEqual({
      tier: "basic",
      status: "active",
      counts: null,
    });
  });

  it("maps a non-2xx answer to a typed error carrying the server code", async () => {
    const { fetchImpl } = fetchRouter(() => json({ error: "invalid_refresh_token" }, 401));
    const error = await new CantripClient({ baseUrl: BASE, fetchImpl })
      .exchangeRefreshToken("refresh-1")
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CantripApiError);
    const api = error as CantripApiError;
    expect(api.status).toBe(401);
    expect(api.code).toBe("invalid_refresh_token");
    expect(api.route).toBe("/grants/token");
    expect(api.message).toContain("invalid_refresh_token");
  });
});

describe("cantrip access-token manager", () => {
  it("caches a token until 30 seconds before expiry", async () => {
    let now = 1_000_000;
    const { fetchImpl, calls } = fetchRouter(() => json({ access_token: "access-1", expires_in: 900, scopes: ["jobs:submit"] }));
    const manager = new CantripTokenManager(new CantripClient({ baseUrl: BASE, fetchImpl }), () => now);
    const first = await manager.get("refresh-1");
    expect(first.expiresAt).toBe(now + 900_000);
    await manager.get("refresh-1");
    expect(calls).toHaveLength(1);

    now = first.expiresAt - 31_000;
    await manager.get("refresh-1");
    expect(calls).toHaveLength(1);

    now = first.expiresAt - 30_000;
    await manager.get("refresh-1");
    expect(calls).toHaveLength(2);
  });

  it("shares one exchange between concurrent callers", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fetchImpl, calls } = fetchRouter(async () => {
      await gate;
      return json({ access_token: "access-1", expires_in: 900, scopes: ["jobs:submit"] });
    });
    const manager = new CantripTokenManager(new CantripClient({ baseUrl: BASE, fetchImpl }), () => 1_000_000);
    const first = manager.get("refresh-1");
    const second = manager.get("refresh-1");
    await Promise.resolve();
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(calls.filter((call) => call.url.endsWith("/grants/token"))).toHaveLength(1);
  });

  it("propagates a 401 and does not pin the failed exchange", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({ error: "invalid_refresh_token" }, 401));
    const manager = new CantripTokenManager(new CantripClient({ baseUrl: BASE, fetchImpl }), () => 1_000_000);
    await expect(manager.get("refresh-1")).rejects.toMatchObject({ status: 401, code: "invalid_refresh_token" });
    await expect(manager.get("refresh-1")).rejects.toMatchObject({ status: 401, code: "invalid_refresh_token" });
    expect(calls).toHaveLength(2);
  });

  it("forgets a cached token when cleared", async () => {
    const { fetchImpl, calls } = fetchRouter(() => json({ access_token: "access-1", expires_in: 900, scopes: ["jobs:submit"] }));
    const manager = new CantripTokenManager(new CantripClient({ baseUrl: BASE, fetchImpl }), () => 1_000_000);
    await manager.get("refresh-1");
    manager.clear();
    await manager.get("refresh-1");
    expect(calls).toHaveLength(2);
  });
});
