import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  CANTRIP_CODE_EXPIRED_NOTICE,
  CANTRIP_CODE_USED_NOTICE,
  CANTRIP_REVOKED_NOTICE,
  CantripService,
  verificationUrlProblem,
  type CantripServiceOptions,
} from "../src/main/cantrip/service";
import { CantripGrantStore, type CantripGrant } from "../src/main/cantrip/grant-store";
import type { CantripStatus } from "../src/shared/cantrip";
import { flushDurableWrites } from "../src/shared/durable-write";
import { fetchRouter, json } from "./helpers/fetch-router";
import { tempDir } from "./helpers/tmp";

const BASE = "https://api.cantriplabs.com";
const DEVICE_CODE = {
  device_code: "dev-1",
  user_code: "ABCD-1234",
  expires_in: 600,
  verification_url: `${BASE}/activate`,
};
const GRANT: CantripGrant = {
  refreshToken: "refresh-TESTTOKEN",
  grantId: "grant-1",
  installName: "Studio PC",
  scopes: ["jobs:submit", "pool:sync", "subscription:read", "jobs:results"],
  linkedAt: "2026-12-30T12:00:00.000Z",
};

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function makeDir(): string {
  const dir = tempDir("cleric-cantrip-service-");
  dirs.push(dir);
  return dir;
}

async function statusUntil(service: CantripService, predicate: (status: CantripStatus) => boolean): Promise<CantripStatus> {
  const started = Date.now();
  for (;;) {
    const status = await service.status();
    if (predicate(status)) return status;
    if (Date.now() - started > 3_000) throw new Error("Timed out waiting for the Cantrip state.");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function serviceFor(dir: string, fetchImpl: typeof fetch, overrides: Partial<CantripServiceOptions> = {}): CantripService {
  return new CantripService({
    configDir: dir,
    baseUrl: BASE,
    fetchImpl,
    pollIntervalMs: 1,
    hostname: () => "Studio PC",
    ...overrides,
  });
}

async function seedGrant(dir: string): Promise<CantripGrantStore> {
  const store = new CantripGrantStore(dir);
  await store.save(GRANT);
  await flushDurableWrites();
  return store;
}

function linkedRoutes(request: { where: string }): Response | undefined {
  if (request.where === "api.cantriplabs.com/grants/token") {
    return json({ access_token: "access-1", expires_in: 900, scopes: GRANT.scopes });
  }
  if (request.where === "api.cantriplabs.com/grants/me/subscription") {
    return json({ tier: "basic", status: "active", counts: { jobs: 3 } });
  }
  return undefined;
}

describe("cantrip connect service", () => {
  it("goes pending -> approved, opens the page, saves the grant, and links", async () => {
    const dir = makeDir();
    const opened: string[] = [];
    let polls = 0;
    const { fetchImpl, calls } = fetchRouter((request) => {
      if (request.where === "api.cantriplabs.com/device/code") return json(DEVICE_CODE);
      if (request.where === "api.cantriplabs.com/device/token") {
        polls += 1;
        if (polls === 1) return json({ status: "pending" });
        return json({ status: "approved", refresh_token: "refresh-TESTTOKEN", grant_id: "grant-1", scopes: GRANT.scopes });
      }
      return linkedRoutes(request);
    });
    const service = serviceFor(dir, fetchImpl, { openExternal: async (url) => { opened.push(url); } });
    const awaiting = await service.beginConnect();
    expect(awaiting.state).toBe("awaiting-approval");
    if (awaiting.state !== "awaiting-approval") return;
    expect(awaiting.userCode).toBe("ABCD-1234");
    expect(opened).toEqual([`${BASE}/activate`]);
    const codeCall = calls.find((call) => call.where === "api.cantriplabs.com/device/code");
    expect(JSON.parse(codeCall?.body ?? "{}")).toEqual({ install_label: "Studio PC" });

    const linked = await statusUntil(service, (status) => status.state === "linked");
    if (linked.state !== "linked") return;
    expect(linked.installName).toBe("Studio PC");
    expect(linked.scopes).toEqual(GRANT.scopes);
    expect(linked.reachable).toBe(true);
    expect(linked.subscription).toEqual({ tier: "basic", status: "active", counts: { jobs: 3 } });
    expect(new CantripGrantStore(dir).load()).toMatchObject({
      refreshToken: "refresh-TESTTOKEN",
      grantId: "grant-1",
      installName: "Studio PC",
      scopes: GRANT.scopes,
    });
  });

  it("stops with the expired notice", async () => {
    const dir = makeDir();
    const { fetchImpl } = fetchRouter((request) => {
      if (request.where === "api.cantriplabs.com/device/code") return json(DEVICE_CODE);
      if (request.where === "api.cantriplabs.com/device/token") return json({ status: "expired" });
      return undefined;
    });
    const service = serviceFor(dir, fetchImpl, { openExternal: async () => undefined });
    await service.beginConnect();
    const ended = await statusUntil(service, (status) => status.state === "unlinked" && status.notice === CANTRIP_CODE_EXPIRED_NOTICE);
    expect(ended.state).toBe("unlinked");
    expect(new CantripGrantStore(dir).load()).toBeNull();
  });

  it("reports a delivered code as already used", async () => {
    const dir = makeDir();
    const { fetchImpl } = fetchRouter((request) => {
      if (request.where === "api.cantriplabs.com/device/code") return json(DEVICE_CODE);
      if (request.where === "api.cantriplabs.com/device/token") return json({ status: "delivered" });
      return undefined;
    });
    const service = serviceFor(dir, fetchImpl, { openExternal: async () => undefined });
    await service.beginConnect();
    const ended = await statusUntil(service, (status) => status.state === "unlinked" && status.notice === CANTRIP_CODE_USED_NOTICE);
    expect(ended.state).toBe("unlinked");
    expect(new CantripGrantStore(dir).load()).toBeNull();
  });

  it("cancels a poll without saving anything", async () => {
    const dir = makeDir();
    const { fetchImpl, calls } = fetchRouter((request) => {
      if (request.where === "api.cantriplabs.com/device/code") return json(DEVICE_CODE);
      if (request.where === "api.cantriplabs.com/device/token") return json({ status: "pending" });
      return undefined;
    });
    const service = serviceFor(dir, fetchImpl, { openExternal: async () => undefined });
    await service.beginConnect();
    const cancelled = await service.cancelConnect();
    expect(cancelled.state).toBe("unlinked");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(new CantripGrantStore(dir).load()).toBeNull();
    expect(calls.filter((call) => call.where === "api.cantriplabs.com/device/token").length).toBeLessThanOrEqual(1);
  });

  it("refuses an off-origin verification page and never opens it", async () => {
    const dir = makeDir();
    const opened: string[] = [];
    const { fetchImpl, calls } = fetchRouter((request) => {
      if (request.where === "api.cantriplabs.com/device/code") {
        return json({ ...DEVICE_CODE, verification_url: "https://evil.example/activate" });
      }
      return undefined;
    });
    const service = serviceFor(dir, fetchImpl, { openExternal: async (url) => { opened.push(url); } });
    await expect(service.beginConnect()).rejects.toThrow(/another site/);
    expect(opened).toEqual([]);
    expect(calls.some((call) => call.where === "api.cantriplabs.com/device/token")).toBe(false);
    expect((await service.status()).state).toBe("unlinked");
  });

  it("refuses an insecure verification page when the API origin is not loopback", async () => {
    const dir = makeDir();
    const opened: string[] = [];
    const { fetchImpl } = fetchRouter((request) => {
      if (request.where === "api.cantriplabs.com/device/code") {
        return json({ ...DEVICE_CODE, verification_url: `http://api.cantriplabs.com/activate` });
      }
      return undefined;
    });
    const service = serviceFor(dir, fetchImpl, { openExternal: async (url) => { opened.push(url); } });
    await expect(service.beginConnect()).rejects.toThrow(/insecure/);
    expect(opened).toEqual([]);
  });

  it("allows http only when the configured base URL is loopback", async () => {
    const dir = makeDir();
    const opened: string[] = [];
    const base = "http://127.0.0.1:8787";
    const { fetchImpl } = fetchRouter((request) => {
      if (request.where === "127.0.0.1:8787/device/code") {
        return json({ ...DEVICE_CODE, verification_url: `${base}/activate` });
      }
      if (request.where === "127.0.0.1:8787/device/token") return json({ status: "pending" });
      return undefined;
    });
    const service = serviceFor(dir, fetchImpl, { baseUrl: base, openExternal: async (url) => { opened.push(url); } });
    const awaiting = await service.beginConnect();
    expect(awaiting.state).toBe("awaiting-approval");
    expect(opened).toEqual([`${base}/activate`]);
    await service.cancelConnect();
  });

  it("turns a definitive 401 from /grants/token into a local disconnect and notice", async () => {
    const dir = makeDir();
    const store = await seedGrant(dir);
    const { fetchImpl } = fetchRouter((request) => {
      if (request.where === "api.cantriplabs.com/grants/token") return json({ error: "invalid_refresh_token" }, 401);
      return undefined;
    });
    const service = serviceFor(dir, fetchImpl);
    const status = await service.status();
    expect(status.state).toBe("unlinked");
    if (status.state === "unlinked") expect(status.notice).toBe(CANTRIP_REVOKED_NOTICE);
    expect(store.load()).toBeNull();
  });

  it("keeps the grant and reports unreachable on a network failure", async () => {
    const dir = makeDir();
    const store = await seedGrant(dir);
    const service = serviceFor(dir, (async () => {
      throw new TypeError("connect ECONNREFUSED");
    }) as typeof fetch);
    const status = await service.status();
    expect(status.state).toBe("linked");
    if (status.state === "linked") {
      expect(status.reachable).toBe(false);
      expect(status.subscription).toBeNull();
    }
    expect(store.load()).not.toBeNull();
  });

  it("disconnects locally without a server call", async () => {
    const dir = makeDir();
    const store = await seedGrant(dir);
    const { fetchImpl, calls } = fetchRouter(() => undefined);
    const service = serviceFor(dir, fetchImpl);
    const status = await service.disconnect();
    expect(status.state).toBe("unlinked");
    expect(store.load()).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("verification url validation", () => {
  it("accepts https on the configured origin", () => {
    expect(verificationUrlProblem(`${BASE}/activate`, BASE)).toBeNull();
    expect(verificationUrlProblem(`${BASE}/activate?code=1`, BASE)).toBeNull();
  });

  it("refuses other origins, other schemes, and malformed URLs", () => {
    expect(verificationUrlProblem("https://api.cantriplabs.com.evil/activate", BASE)).toMatch(/another site/);
    expect(verificationUrlProblem("http://api.cantriplabs.com/activate", BASE)).toMatch(/insecure/);
    expect(verificationUrlProblem("javascript:alert(1)", BASE)).toMatch(/will not open/);
    expect(verificationUrlProblem("not a url", BASE)).toMatch(/will not open/);
  });

  it("allows http on a loopback origin only", () => {
    const loopback = "http://127.0.0.1:8787";
    expect(verificationUrlProblem(`${loopback}/activate`, loopback)).toBeNull();
    expect(verificationUrlProblem("http://localhost:8787/activate", "http://localhost:8787")).toBeNull();
    expect(verificationUrlProblem("http://192.168.1.10:8787/activate", "http://192.168.1.10:8787")).toMatch(/insecure/);
  });
});
