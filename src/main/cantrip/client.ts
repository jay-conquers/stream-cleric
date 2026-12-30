/**
 * The typed HTTP client for Cantrip hosting.
 *
 * Base URL: `CANTRIP_API_URL` when set, otherwise the shipped production
 * constant below. Only this module names the deployment host.
 *
 * Custody by construction: this file imports nothing from the platform token
 * stores, the Ask/LLM key stores, or settings. It only ever sends the device
 * code, the refresh token the caller supplies, and a bearer access token. It
 * never reads a platform credential or the user's model key.
 *
 * Every non-2xx answer is a `CantripApiError` carrying the HTTP status and the
 * server's `{ error }` code verbatim. Network failures stay distinct, so the
 * service can tell "cannot reach Cantrip" from "the grant is gone".
 */

import type { CantripSubscription } from "../../shared/cantrip";

/** The shipped control-plane host. Deployment owns this one constant. */
export const CANTRIP_API_URL = "https://api.cantriplabs.com";

/** `CANTRIP_API_URL` when set, otherwise the shipped constant. No trailing slash. */
export function cantripBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CANTRIP_API_URL?.trim();
  return trimTrailingSlash(override || CANTRIP_API_URL);
}

export class CantripApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly route: string;

  constructor(status: number, code: string, route: string) {
    super(`Cantrip refused ${route} (${status} ${code}).`);
    this.name = "CantripApiError";
    this.status = status;
    this.code = code;
    this.route = route;
  }
}

export class CantripNetworkError extends Error {
  readonly route: string;

  constructor(route: string, cause: unknown) {
    super(`Cantrip could not be reached at ${route}.`);
    this.name = "CantripNetworkError";
    this.route = route;
    this.cause = cause;
  }
}

export interface CantripDeviceCode {
  deviceCode: string;
  userCode: string;
  expiresIn: number;
  verificationUrl: string;
}

export type CantripDeviceToken =
  | { status: "pending" }
  | { status: "expired" }
  | { status: "delivered" }
  | { status: "approved"; refreshToken: string; grantId: string; scopes: string[] };

export interface CantripAccessTokenResponse {
  accessToken: string;
  expiresIn: number;
  scopes: string[];
}

export interface CantripClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class CantripClient {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: CantripClientOptions = {}) {
    this.baseUrl = trimTrailingSlash(options.baseUrl?.trim() || cantripBaseUrl());
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** `POST /device/code`. */
  async requestDeviceCode(input: { installLabel?: string } = {}): Promise<CantripDeviceCode> {
    const body: Record<string, string> = {};
    const label = input.installLabel?.trim();
    if (label) body.install_label = label;
    const row = await this.requestJson("/device/code", { method: "POST", body });
    return {
      deviceCode: stringField(row, "device_code", "Cantrip did not send a device code."),
      userCode: stringField(row, "user_code", "Cantrip did not send a user code."),
      expiresIn: numberField(row, "expires_in", 600),
      verificationUrl: stringField(row, "verification_url", "Cantrip did not send a verification page."),
    };
  }

  /** `POST /device/token`. */
  async pollDeviceToken(deviceCode: string): Promise<CantripDeviceToken> {
    const row = await this.requestJson("/device/token", { method: "POST", body: { device_code: deviceCode } });
    const status = stringField(row, "status", "Cantrip did not answer the device code.");
    switch (status) {
      case "pending":
      case "expired":
      case "delivered":
        return { status };
      case "approved":
        return {
          status,
          refreshToken: stringField(row, "refresh_token", "Cantrip approved the code without a grant."),
          grantId: stringField(row, "grant_id", "Cantrip approved the code without a grant id."),
          scopes: stringList(row.scopes),
        };
      default:
        throw new Error("Cantrip sent an answer this app could not read.");
    }
  }

  /** `POST /grants/token`. A 401 here is the definitive "grant is gone" answer. */
  async exchangeRefreshToken(refreshToken: string): Promise<CantripAccessTokenResponse> {
    const row = await this.requestJson("/grants/token", { method: "POST", body: { refresh_token: refreshToken } });
    return {
      accessToken: stringField(row, "access_token", "Cantrip did not send an access token."),
      expiresIn: numberField(row, "expires_in", 900),
      scopes: stringList(row.scopes),
    };
  }

  /** `GET /grants/me/subscription`. Counts are optional by contract. */
  async readSubscription(accessToken: string): Promise<CantripSubscription> {
    const row = await this.requestJson("/grants/me/subscription", {
      method: "GET",
      bearer: accessToken,
    });
    return {
      tier: optionalString(row.tier),
      status: optionalString(row.status),
      counts: countsFrom(row.counts),
    };
  }

  private async requestJson(
    route: string,
    options: { method: "GET" | "POST"; body?: Record<string, unknown>; bearer?: string },
  ): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (options.body) headers["Content-Type"] = "application/json";
    if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${route}`, {
        method: options.method,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
    } catch (err) {
      throw new CantripNetworkError(route, err);
    }
    if (!response.ok) throw new CantripApiError(response.status, await errorCode(response), route);
    try {
      return asRow(await response.json());
    } catch {
      throw new Error("Cantrip sent an answer this app could not read.");
    }
  }
}

/**
 * In-memory access tokens only. A token is reused until 30 seconds before its
 * stated expiry, and concurrent callers share one exchange.
 */
export class CantripTokenManager {
  private cached: { refreshToken: string; token: { accessToken: string; expiresAt: number; scopes: string[] } } | null = null;
  private inflight: { refreshToken: string; promise: Promise<{ accessToken: string; expiresAt: number; scopes: string[] }> } | null = null;

  constructor(
    private readonly client: Pick<CantripClient, "exchangeRefreshToken">,
    private readonly now: () => number = Date.now,
    private readonly skewMs = 30_000,
  ) {}

  async get(refreshToken: string): Promise<{ accessToken: string; expiresAt: number; scopes: string[] }> {
    const cached = this.cached;
    if (cached && cached.refreshToken === refreshToken && this.now() < cached.token.expiresAt - this.skewMs) {
      return cached.token;
    }
    if (this.inflight && this.inflight.refreshToken === refreshToken) return this.inflight.promise;
    const entry: { refreshToken: string; promise: Promise<{ accessToken: string; expiresAt: number; scopes: string[] }> } = {
      refreshToken,
      promise: Promise.resolve({ accessToken: "", expiresAt: 0, scopes: [] }),
    };
    entry.promise = this.exchange(refreshToken).finally(() => {
      if (this.inflight === entry) this.inflight = null;
    });
    this.inflight = entry;
    return entry.promise;
  }

  clear(): void {
    this.cached = null;
    this.inflight = null;
  }

  private async exchange(refreshToken: string): Promise<{ accessToken: string; expiresAt: number; scopes: string[] }> {
    try {
      const response = await this.client.exchangeRefreshToken(refreshToken);
      const token = {
        accessToken: response.accessToken,
        expiresAt: this.now() + Math.max(0, response.expiresIn) * 1000,
        scopes: response.scopes,
      };
      this.cached = { refreshToken, token };
      return token;
    } catch (err) {
      if (err instanceof CantripApiError && err.status === 401) this.cached = null;
      throw err;
    }
  }
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

async function errorCode(response: Response): Promise<string> {
  try {
    const row = asRow(await response.json());
    if (typeof row.error === "string" && row.error.trim()) return row.error.trim();
  } catch {
    // The server answers JSON errors; a non-JSON body still maps by status.
  }
  return `http_${response.status}`;
}

function asRow(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Cantrip sent an answer this app could not read.");
  }
  return value as Record<string, unknown>;
}

function stringField(row: Record<string, unknown>, key: string, message: string): string {
  const value = row[key];
  if (typeof value !== "string" || !value) throw new Error(message);
  return value;
}

function numberField(row: Record<string, unknown>, key: string, fallback: number): number {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function countsFrom(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const counts: Record<string, number> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "number" && Number.isFinite(item)) counts[key] = item;
  }
  return Object.keys(counts).length > 0 ? counts : null;
}
