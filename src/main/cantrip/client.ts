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

import fs from "node:fs";
import type {
  CantripCandidatesListing,
  CantripCancelResult,
  CantripJobResult,
  CantripJobView,
  CantripPick,
  CantripPreflightQuote,
  CantripSubscription,
  CantripUploadDeclaration,
  CantripUploadTarget,
} from "../../shared/cantrip";
import type {
  CantripPoolEntryView,
  CantripPoolFingerprint,
  CantripPoolKeepInput,
  CantripPoolKeepTarget,
  CantripPoolQuota,
  CantripPoolSyncInput,
  CantripPoolView,
} from "../../shared/cantrip-pool";
import type { WireManifest } from "../../shared/highlights-wire";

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
  /** The server's JSON error body, minus `error`, carried verbatim. */
  readonly extras: Record<string, unknown>;

  constructor(status: number, code: string, route: string, extras: Record<string, unknown> = {}) {
    super(`Cantrip refused ${route} (${status} ${code}).`);
    this.name = "CantripApiError";
    this.status = status;
    this.code = code;
    this.route = route;
    this.extras = extras;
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
  /**
   * Supplies the current access token, normally through `CantripTokenManager`.
   * Job routes call it per request; the client itself never stores the grant.
   */
  accessToken?: () => Promise<string>;
}

export class CantripClient {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly accessToken: (() => Promise<string>) | undefined;

  constructor(options: CantripClientOptions = {}) {
    this.baseUrl = trimTrailingSlash(options.baseUrl?.trim() || cantripBaseUrl());
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.accessToken = options.accessToken;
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

  /** `POST /jobs/preflight` (jobs:submit). The body IS the wire manifest. */
  async preflight(manifest: WireManifest): Promise<CantripPreflightQuote> {
    const row = asRow(await this.requestValue("/jobs/preflight", {
      method: "POST",
      body: manifest as unknown as Record<string, unknown>,
      bearer: await this.bearer(),
    }));
    const sources = arrayOfRecords(row.sources).map((source) => ({
      key: stringField(source, "key", "Cantrip did not name a preflight source."),
      freshOrKept: stringField(source, "freshOrKept", "Cantrip did not say whether a source is fresh or kept."),
      mediaSeconds: numberField(source, "mediaSeconds", 0),
      ...(source.keptClaimRejected === true ? { keptClaimRejected: true } : {}),
    }));
    return {
      quoteId: stringField(row, "quoteId", "Cantrip did not send a quote id."),
      countsNeeded: numberField(row, "countsNeeded", 0),
      sources,
      expiresAt: optionalString(row.expiresAt),
    };
  }

  /** `POST /jobs` (jobs:submit). Idempotent on `clientReference`. */
  async submitJob(input: { quoteId: string; clientReference: string }): Promise<CantripJobView> {
    const row = asRow(await this.requestValue("/jobs", {
      method: "POST",
      body: { quoteId: input.quoteId, clientReference: input.clientReference },
      bearer: await this.bearer(),
    }));
    return jobViewFrom(row);
  }

  /**
   * `POST /jobs/:id/uploads` (jobs:submit). One presigned PUT per file source.
   * A VOD source's body carries its declaration so the server binds the PUT to
   * the bundle's sha256 + size; with no declarations the body stays `{}`.
   */
  async requestUploads(jobId: string, declarations?: Record<string, CantripUploadDeclaration>): Promise<CantripUploadTarget[]> {
    const body: Record<string, unknown> = declarations && Object.keys(declarations).length > 0
      ? { declarations }
      : {};
    const value = await this.requestValue(`/jobs/${encodeURIComponent(jobId)}/uploads`, {
      method: "POST",
      body,
      bearer: await this.bearer(),
    });
    return arrayOfRecords(value).map((row) => ({
      key: stringField(row, "key", "Cantrip did not name an upload source."),
      uploadUrl: stringField(row, "uploadUrl", "Cantrip did not send an upload URL."),
      objectKey: stringField(row, "objectKey", "Cantrip did not send an object key."),
    }));
  }

  /** `POST /jobs/:id/uploads/complete` (jobs:submit), one source key at a time. */
  async completeUpload(jobId: string, sourceKey: string): Promise<void> {
    await this.requestVoid(`/jobs/${encodeURIComponent(jobId)}/uploads/complete`, {
      method: "POST",
      body: { sourceKey },
      bearer: await this.bearer(),
    });
  }

  /**
   * `POST /jobs/:id/picks` (jobs:submit). Picks are ranges in media-object
   * time, named by the wire manifest's source keys. An identical re-send is a
   * no-op success; a different set after approval is the server's 409
   * `already_approved`, which the orchestrator treats as "already landed".
   */
  async submitPicks(jobId: string, picks: readonly CantripPick[]): Promise<CantripJobView> {
    const row = asRow(await this.requestValue(`/jobs/${encodeURIComponent(jobId)}/picks`, {
      method: "POST",
      body: {
        picks: picks.map((pick) => ({ sourceKey: pick.sourceKey, startSec: pick.startSec, endSec: pick.endSec })),
      },
      bearer: await this.bearer(),
    }));
    return jobViewFrom(row);
  }

  /** `POST /jobs/:id/cancel` (jobs:submit). */
  async cancelJob(jobId: string): Promise<CantripCancelResult> {
    const row = asRow(await this.requestValue(`/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
      body: {},
      bearer: await this.bearer(),
    }));
    return {
      job: jobViewFrom(asRow(row.job)),
      chargedSources: Array.isArray(row.chargedSources)
        ? row.chargedSources.flatMap((source) => {
            if (typeof source === "string") return source ? [{ sourceKey: source, counts: null }] : [];
            if (!source || typeof source !== "object" || Array.isArray(source)) return [];
            const item = source as Record<string, unknown>;
            const sourceKey = typeof item.sourceKey === "string" ? item.sourceKey : typeof item.key === "string" ? item.key : "";
            return sourceKey ? [{ sourceKey, counts: countsFrom(item.counts) }] : [];
          })
        : [],
      releasedCounts: numberField(row, "releasedCounts", 0),
    };
  }

  /** `GET /jobs/:id/result` (jobs:results). */
  async getResult(jobId: string): Promise<CantripJobResult> {
    const row = asRow(await this.requestValue(`/jobs/${encodeURIComponent(jobId)}/result`, {
      method: "GET",
      bearer: await this.bearer(),
    }));
    return {
      jobId: typeof row.jobId === "string" && row.jobId ? row.jobId : jobId,
      status: typeof row.status === "string" ? row.status : "",
      resultPrefix: optionalString(row.resultPrefix),
      releasedCounts: numberField(row, "releasedCounts", 0),
      sources: arrayOfRecords(row.sources).map((source) => ({
        sourceKey: stringField(source, "sourceKey", "Cantrip did not name a result source."),
        outcome: typeof source.outcome === "string" ? source.outcome : "",
        counts: countsFrom(source.counts),
        resultRef: optionalString(source.resultRef),
        downloadUrl: optionalString(source.downloadUrl),
      })),
      gaps: Array.isArray(row.gaps)
        ? row.gaps.flatMap((gap) => {
            if (typeof gap === "string") return [gap];
            if (!gap || typeof gap !== "object" || Array.isArray(gap)) return [];
            const item = gap as Record<string, unknown>;
            return typeof item.sourceKey === "string" ? [item.sourceKey] : [];
          })
        : [],
    };
  }

  /** `GET /jobs/:id` (jobs:results). */
  async getJob(jobId: string): Promise<CantripJobView> {
    const row = asRow(await this.requestValue(`/jobs/${encodeURIComponent(jobId)}`, {
      method: "GET",
      bearer: await this.bearer(),
    }));
    return jobViewFrom(row);
  }

  /** `GET /jobs/:id/candidates` (jobs:results, Wave 5.2). */
  async getCandidates(jobId: string): Promise<CantripCandidatesListing> {
    const row = asRow(await this.requestValue(`/jobs/${encodeURIComponent(jobId)}/candidates`, {
      method: "GET",
      bearer: await this.bearer(),
    }));
    return {
      jobId: stringField(row, "jobId", "Cantrip did not name the candidates job."),
      sources: arrayOfRecords(row.sources).map((source) => ({
        key: stringField(source, "key", "Cantrip did not name a candidates source."),
        downloadUrl: stringField(source, "downloadUrl", "Cantrip did not send a candidates download URL."),
        expiresAt: optionalString(source.expiresAt),
      })),
    };
  }

  /**
   * `GET /pool` (pool:sync). The full pool view: every entry's server id,
   * shelf, fingerprint, and the account's Cantrip-shelf quota.
   */
  async getPool(): Promise<CantripPoolView> {
    return poolViewFrom(asRow(await this.requestValue("/pool", {
      method: "GET",
      bearer: await this.bearer(),
    })));
  }

  /**
   * `POST /pool/sync` (pool:sync). The body carries each local entry's
   * path-free metadata, optional shelf/jobId adoption hints, and the entry
   * refs deleted locally since the last sync. The answer is the full view.
   */
  async syncPool(input: CantripPoolSyncInput): Promise<CantripPoolView> {
    const row = asRow(await this.requestValue("/pool/sync", {
      method: "POST",
      body: {
        entries: input.entries.map((entry) => ({
          entryRef: entry.entryRef,
          metadata: entry.metadata as unknown as Record<string, unknown>,
          ...(entry.shelf ? { shelf: entry.shelf } : {}),
          ...(entry.jobId ? { jobId: entry.jobId } : {}),
        })),
        deletedEntryRefs: [...input.deletedEntryRefs],
      },
      bearer: await this.bearer(),
    }));
    return poolViewFrom(row);
  }

  /**
   * `POST /pool/keep` (pool:sync). Quota is pre-checked: an over-quota keep is
   * refused 413 `quota_exceeded` (with used/limit/declared extras) before any
   * URL is issued.
   */
  async keepPool(input: CantripPoolKeepInput): Promise<CantripPoolKeepTarget> {
    const row = asRow(await this.requestValue("/pool/keep", {
      method: "POST",
      body: {
        entryRef: input.entryRef,
        metadata: input.metadata as unknown as Record<string, unknown>,
        fingerprint: { ...input.fingerprint },
        sizeBytes: input.sizeBytes,
        sha256: input.sha256,
      },
      bearer: await this.bearer(),
    }));
    return {
      uploadUrl: stringField(row, "uploadUrl", "Cantrip did not send a pool upload URL."),
      objectKey: stringField(row, "objectKey", "Cantrip did not send a pool object key."),
    };
  }

  /** `POST /pool/keep/complete` (pool:sync). The server verifies size + sha256. */
  async completePoolKeep(entryRef: string): Promise<CantripPoolView> {
    const row = asRow(await this.requestValue("/pool/keep/complete", {
      method: "POST",
      body: { entryRef },
      bearer: await this.bearer(),
    }));
    return poolViewFrom(row);
  }

  /** `DELETE /pool/:id` (pool:sync). `:id` is the server entry id, not the entryRef. */
  async deletePoolEntry(serverId: string): Promise<void> {
    await this.requestVoid(`/pool/${encodeURIComponent(serverId)}`, {
      method: "DELETE",
      bearer: await this.bearer(),
    });
  }

  /**
   * GET a presigned URL and parse JSON. Presigned URLs carry NO Authorization
   * header and never touch the Cantrip base URL.
   */
  async downloadJson<T>(url: string): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method: "GET", headers: { Accept: "application/json" } });
    } catch (err) {
      throw new CantripNetworkError("download", err);
    }
    if (!response.ok) {
      const answer = await errorAnswer(response);
      throw new CantripApiError(response.status, answer.code, "download", answer.extras);
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new Error("Cantrip sent a download this app could not read.");
    }
  }

  /**
   * GET a presigned URL and write the bytes to `filePath`. Like `downloadJson`,
   * a presigned URL carries NO Authorization header and never touches the
   * Cantrip base URL.
   */
  async downloadFile(url: string, filePath: string): Promise<void> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method: "GET" });
    } catch (err) {
      throw new CantripNetworkError("download", err);
    }
    if (!response.ok) {
      const answer = await errorAnswer(response);
      throw new CantripApiError(response.status, answer.code, "download", answer.extras);
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch (err) {
      throw new CantripNetworkError("download", err);
    }
    try {
      await fs.promises.writeFile(filePath, bytes);
    } catch (err) {
      throw new CantripNetworkError("download", err);
    }
  }

  /**
   * PUT a file to a presigned URL. No Authorization header, no Cantrip base
   * URL: the URL is the whole address. `sizeBytes` is the fingerprint size the
   * URL was bound to; a file that no longer matches is refused before sending.
   */
  async uploadFile(url: string, filePath: string, sizeBytes: number): Promise<void> {
    let bytes: Buffer;
    try {
      bytes = await fs.promises.readFile(filePath);
    } catch (err) {
      throw new CantripNetworkError("upload", err);
    }
    if (Number.isFinite(sizeBytes) && sizeBytes > 0 && bytes.byteLength !== sizeBytes) {
      throw new Error("The segment bundle changed after its fingerprint was taken, so it was not uploaded.");
    }
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes as unknown as BodyInit,
      });
    } catch (err) {
      throw new CantripNetworkError("upload", err);
    }
    if (!response.ok) {
      const answer = await errorAnswer(response);
      throw new CantripApiError(response.status, answer.code, "upload", answer.extras);
    }
  }

  private async bearer(): Promise<string> {
    if (!this.accessToken) throw new Error("Cantrip is not connected.");
    return this.accessToken();
  }

  private async requestJson(
    route: string,
    options: { method: "GET" | "POST"; body?: Record<string, unknown>; bearer?: string },
  ): Promise<Record<string, unknown>> {
    return asRow(await this.requestValue(route, options));
  }

  /** Fetch a control-plane route; JSON body on success, `undefined` for an empty 2xx. */
  private async requestValue(
    route: string,
    options: { method: "GET" | "POST" | "DELETE"; body?: Record<string, unknown>; bearer?: string },
  ): Promise<unknown> {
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
    if (!response.ok) {
      const answer = await errorAnswer(response);
      throw new CantripApiError(response.status, answer.code, route, answer.extras);
    }
    if (response.status === 204) return undefined;
    try {
      return await response.json();
    } catch {
      throw new Error("Cantrip sent an answer this app could not read.");
    }
  }

  private async requestVoid(
    route: string,
    options: { method: "GET" | "POST" | "DELETE"; body?: Record<string, unknown>; bearer?: string },
  ): Promise<void> {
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
    if (!response.ok) {
      const answer = await errorAnswer(response);
      throw new CantripApiError(response.status, answer.code, route, answer.extras);
    }
    // Consume any body so the connection can be reused; nothing in it is read.
    try {
      await response.text();
    } catch {
      // An unreadable empty body is still a successful completion.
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

async function errorAnswer(response: Response): Promise<{ code: string; extras: Record<string, unknown> }> {
  try {
    const row = asRow(await response.json());
    const code = typeof row.error === "string" && row.error.trim() ? row.error.trim() : `http_${response.status}`;
    const extras: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      if (key !== "error") extras[key] = value;
    }
    return { code, extras };
  } catch {
    // The server answers JSON errors; a non-JSON body still maps by status.
  }
  return { code: `http_${response.status}`, extras: {} };
}

function arrayOfRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)) : [];
}

function jobViewFrom(row: Record<string, unknown>): CantripJobView {
  return {
    id: stringField(row, "id", "Cantrip did not send a job id."),
    status: stringField(row, "status", "Cantrip did not send a job status."),
    sources: arrayOfRecords(row.sources).map((source) => ({
      key: typeof source.key === "string" ? source.key : "",
      state: typeof source.state === "string" ? source.state : "",
      counts: countsFrom(source.counts),
      chargedCounts: countsFrom(source.chargedCounts),
    })),
    countsCharged: numberField(row, "countsCharged", 0),
    releasedCounts: numberField(row, "releasedCounts", 0),
    resultPrefix: optionalString(row.resultPrefix),
    materialExpiresAt: optionalString(row.materialExpiresAt),
    reportLines: stringList(row.reportLines),
  };
}

function asRow(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Cantrip sent an answer this app could not read.");
  }
  return value as Record<string, unknown>;
}

function poolViewFrom(row: Record<string, unknown>): CantripPoolView {
  return {
    entries: arrayOfRecords(row.entries).map(poolEntryFrom),
    quota: poolQuotaFrom(row.quota),
  };
}

function poolEntryFrom(row: Record<string, unknown>): CantripPoolEntryView {
  const id = stringField(row, "id", "Cantrip did not send a pool entry id.");
  return {
    id,
    entryRef: stringField(row, "entryRef", "Cantrip did not send a pool entry reference."),
    metadata: row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
      ? { ...(row.metadata as Record<string, unknown>) }
      : {},
    shelf: row.shelf === "cantrip" ? "cantrip" : "local",
    sizeBytes: numberField(row, "sizeBytes", 0),
    fingerprint: poolFingerprintFrom(row.fingerprint),
    claimedShelf: row.claimedShelf === "cantrip" ? "cantrip" : "local",
    createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : "",
  };
}

function poolQuotaFrom(value: unknown): CantripPoolQuota {
  const row = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    usedBytes: typeof row.usedBytes === "number" && Number.isFinite(row.usedBytes) ? Math.max(0, row.usedBytes) : 0,
    limitBytes: typeof row.limitBytes === "number" && Number.isFinite(row.limitBytes) ? Math.max(0, row.limitBytes) : 0,
    tier: optionalString(row.tier),
  };
}

function poolFingerprintFrom(value: unknown): CantripPoolFingerprint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.sizeBytes !== "number" || !Number.isFinite(row.sizeBytes)) return null;
  if (typeof row.probeHash !== "string" || !row.probeHash) return null;
  if (typeof row.durationSec !== "number" || !Number.isFinite(row.durationSec)) return null;
  return { sizeBytes: row.sizeBytes, probeHash: row.probeHash, durationSec: row.durationSec };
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
