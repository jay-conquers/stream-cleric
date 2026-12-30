/**
 * The worker's client view of the job service (design §1.2 / §3).
 *
 * A claim hands the worker one unit's lease. The lease carries presigned URLs
 * and identifiers only: the media download URL, the result upload URL, and the
 * unit/job/account/tenant keys plus the server-stamped scheduling fields. It
 * carries no credentials, no bucket-wide access, no platform credentials, and
 * no LLM key. A worker never lists or deletes objects; it fetches exactly the
 * media it was given and puts exactly one result.
 *
 * `freshOrKept` is server-stamped on the lease and copied into metering
 * unchanged. The worker never decides whether a unit is fresh or a retry.
 *
 * `StubWorkerJobService` is the in-memory proof surface for this wave.
 * `HttpWorkerJobService` is the production shape Waves 4.3/4.4 serve: three
 * thin POSTs to `JOB_SERVICE_URL` with a bearer `WORKER_API_KEY`.
 *
 * This module imports no Electron and names no hosting provider.
 */

export type WorkUnitStage = "transcribe" | "render";
export type FreshOrKept = "fresh" | "kept";

/** One approved pick for a render unit, in recording seconds. */
export interface WorkUnitPick {
  startSec: number;
  endSec: number;
}

/** The client's view of one claimed unit. */
export interface WorkUnitLease {
  unitId: string;
  jobId: string;
  accountId: string;
  tenantId: string;
  sourceKey: string;
  stage: WorkUnitStage;
  attempt: number;
  /** Epoch milliseconds. The runner heartbeats at ⅓ of this remaining window. */
  leaseExpiresAt: number;
  freshOrKept: FreshOrKept;
  mediaDownloadUrl: string;
  resultUploadUrl: string;
  whisperModel: string;
  /** Render units only: the approved pick list for the source. */
  picks?: WorkUnitPick[];
  /** Render units: the source's duration. Transcribe units may also carry it. */
  mediaSeconds?: number;
}

/** The §4.1 metering fields a worker can know. */
export interface UnitMetering {
  jobId: string;
  accountId: string;
  tenantId: string;
  sourceKey: string;
  freshOrKept: FreshOrKept;
  stage: WorkUnitStage;
  attempt: number;
  workerId: string;
  workerClass: string;
  wallSeconds: number;
  /** Time inside the accelerator calls (whisper + the ffmpeg render path). */
  gpuSeconds: number;
  mediaSeconds: number;
  whisperModel: string;
  toolchainHash: string;
  /** Bytes of source media pulled into scratch. */
  bytesStaged: number;
  /** Bytes of the result uploaded from scratch. */
  bytesReturned: number;
  outcome: "completed" | "failed";
}

export interface UnitCheckpoint {
  status: "completed" | "failed";
  errorName?: string;
  metering: UnitMetering;
}

/** The client view of the worker endpoints. */
export interface WorkerJobService {
  claim(workerId: string, workerClass: string): Promise<WorkUnitLease | null>;
  heartbeat(unitId: string): Promise<{ leaseAlive: boolean }>;
  checkpoint(unitId: string, record: UnitCheckpoint): Promise<void>;
}

/** A non-2xx (or unreachable) job-service answer, named with its status. */
export class WorkerJobServiceError extends Error {
  readonly status: number;
  readonly operation: string;

  constructor(status: number, operation: string, message?: string) {
    super(message ?? `The job service refused ${operation} (status ${status}).`);
    this.name = "WorkerJobServiceError";
    this.status = status;
    this.operation = operation;
  }
}

/**
 * A checkpoint/claim refusal that means the lease is gone (expired, revoked,
 * or already reconciled). The runner stops the unit and records nothing more.
 */
export function isLeaseLostError(err: unknown): boolean {
  return err instanceof WorkerJobServiceError && (err.status === 409 || err.status === 410);
}

export interface StubWorkerJobServiceOptions {
  now?: () => number;
  /** Unit ids whose lease the stub should report dead at its first heartbeat. */
  expireOnClaim?: Iterable<string>;
}

/**
 * In-memory service for tests and local runs. Scripted leases are handed out in
 * order; every claim, heartbeat, and checkpoint is recorded for assertion.
 * `expire(unitId)` makes the next heartbeat answer `leaseAlive: false` and a
 * checkpoint refuse with status 409.
 */
export class StubWorkerJobService implements WorkerJobService {
  readonly claims: Array<{ workerId: string; workerClass: string }> = [];
  readonly heartbeats: string[] = [];
  readonly checkpoints: Array<{ unitId: string; record: UnitCheckpoint }> = [];
  private readonly queue: WorkUnitLease[];
  private readonly leases = new Map<string, WorkUnitLease>();
  private readonly expired = new Set<string>();
  private readonly now: () => number;

  constructor(leases: readonly WorkUnitLease[], options: StubWorkerJobServiceOptions = {}) {
    this.queue = leases.map((lease) => ({ ...lease }));
    this.now = options.now ?? Date.now;
    for (const unitId of options.expireOnClaim ?? []) this.expired.add(unitId);
  }

  async claim(workerId: string, workerClass: string): Promise<WorkUnitLease | null> {
    this.claims.push({ workerId, workerClass });
    const lease = this.queue.shift();
    if (!lease) return null;
    this.leases.set(lease.unitId, lease);
    return { ...lease };
  }

  async heartbeat(unitId: string): Promise<{ leaseAlive: boolean }> {
    this.heartbeats.push(unitId);
    const lease = this.leases.get(unitId);
    const alive = !!lease && !this.expired.has(unitId) && this.now() < lease.leaseExpiresAt;
    return { leaseAlive: alive };
  }

  async checkpoint(unitId: string, record: UnitCheckpoint): Promise<void> {
    const lease = this.leases.get(unitId);
    if (!lease) throw new WorkerJobServiceError(404, "checkpoint", "That unit is not held by this worker.");
    if (this.expired.has(unitId) || this.now() >= lease.leaseExpiresAt) {
      throw new WorkerJobServiceError(409, "checkpoint", "The lease is no longer held.");
    }
    this.checkpoints.push({ unitId, record });
  }

  /** Tell the stub this lease is gone; the next heartbeat answers false. */
  expire(unitId: string): void {
    this.expired.add(unitId);
  }

  /** Expire every lease handed out so far. */
  expireAll(): void {
    for (const unitId of this.leases.keys()) this.expired.add(unitId);
  }
}

export interface HttpWorkerJobServiceOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

/** The production client: three bearer POSTs against `JOB_SERVICE_URL`. */
export class HttpWorkerJobService implements WorkerJobService {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpWorkerJobServiceOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async claim(workerId: string, workerClass: string): Promise<WorkUnitLease | null> {
    const response = await this.post("/worker/claim", { workerId, workerClass }, "claim");
    if (response.status === 204) return null;
    const body = await readJson(response);
    if (body == null) return null;
    if (typeof body === "object" && "lease" in body) {
      const lease = (body as { lease?: unknown }).lease;
      return lease == null ? null : (lease as WorkUnitLease);
    }
    return body as WorkUnitLease;
  }

  async heartbeat(unitId: string): Promise<{ leaseAlive: boolean }> {
    const response = await this.post(`/worker/units/${encodeURIComponent(unitId)}/heartbeat`, {}, "heartbeat");
    const body = await readJson(response);
    return { leaseAlive: body != null && typeof body === "object" && (body as { leaseAlive?: unknown }).leaseAlive === true };
  }

  async checkpoint(unitId: string, record: UnitCheckpoint): Promise<void> {
    await this.post(`/worker/units/${encodeURIComponent(unitId)}/checkpoint`, record, "checkpoint");
  }

  private async post(pathname: string, body: unknown, operation: string): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${pathname}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new WorkerJobServiceError(0, operation, `The job service could not be reached: ${detail}`);
    }
    if (!response.ok) {
      throw new WorkerJobServiceError(response.status, operation, `The job service refused ${operation} (status ${response.status}).`);
    }
    return response;
  }
}

async function readJson(response: Response): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return null;
  }
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
