// The worker's claim surface: the scripted stub and the bearer HTTP client.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  HttpWorkerJobService,
  StubWorkerJobService,
  WorkerJobServiceError,
  type UnitCheckpoint,
  type WorkUnitLease,
} from "../src/main/worker/job-service";

const servers: http.Server[] = [];

afterEach(async () => {
  for (const server of servers) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  servers.length = 0;
});

function lease(unitId: string, overrides: Partial<WorkUnitLease> = {}): WorkUnitLease {
  return {
    unitId,
    jobId: "job-1",
    accountId: "acct-1",
    tenantId: "tenant-1",
    sourceKey: "s1",
    stage: "transcribe",
    attempt: 1,
    leaseExpiresAt: Date.now() + 60_000,
    freshOrKept: "fresh",
    mediaDownloadUrl: `https://objects.example/${unitId}/media.mp4`,
    resultUploadUrl: `https://objects.example/${unitId}/result.json`,
    whisperModel: "small",
    ...overrides,
  };
}

const RECORD: UnitCheckpoint = {
  status: "completed",
  metering: {
    jobId: "job-1",
    accountId: "acct-1",
    tenantId: "tenant-1",
    sourceKey: "s1",
    freshOrKept: "fresh",
    stage: "transcribe",
    attempt: 1,
    workerId: "w-1",
    workerClass: "cpu",
    wallSeconds: 1,
    gpuSeconds: 0.5,
    mediaSeconds: 10,
    whisperModel: "small",
    toolchainHash: "a".repeat(64),
    bytesStaged: 100,
    bytesReturned: 50,
    outcome: "completed",
  },
};

describe("StubWorkerJobService", () => {
  it("hands out scripted leases in order and records every call", async () => {
    const stub = new StubWorkerJobService([lease("u1"), lease("u2")]);
    expect(await stub.claim("w-1", "cpu")).toMatchObject({ unitId: "u1" });
    expect(await stub.claim("w-1", "cpu")).toMatchObject({ unitId: "u2" });
    expect(await stub.claim("w-1", "cpu")).toBeNull();
    expect(stub.claims).toEqual([
      { workerId: "w-1", workerClass: "cpu" },
      { workerId: "w-1", workerClass: "cpu" },
      { workerId: "w-1", workerClass: "cpu" },
    ]);

    expect(await stub.heartbeat("u1")).toEqual({ leaseAlive: true });
    expect(stub.heartbeats).toEqual(["u1"]);

    await stub.checkpoint("u1", RECORD);
    expect(stub.checkpoints).toEqual([{ unitId: "u1", record: RECORD }]);
  });

  it("answers a dead lease and refuses its checkpoint", async () => {
    const stub = new StubWorkerJobService([lease("u1")]);
    await stub.claim("w-1", "cpu");
    stub.expire("u1");
    expect(await stub.heartbeat("u1")).toEqual({ leaseAlive: false });
    await expect(stub.checkpoint("u1", RECORD)).rejects.toBeInstanceOf(WorkerJobServiceError);
    expect(stub.checkpoints).toEqual([]);
  });

  it("expires a scripted lease at its first heartbeat", async () => {
    const stub = new StubWorkerJobService([lease("u1")], { expireOnClaim: ["u1"] });
    await stub.claim("w-1", "cpu");
    expect(await stub.heartbeat("u1")).toEqual({ leaseAlive: false });
  });

  it("treats an elapsed lease window as dead", async () => {
    let now = 1_000;
    const stub = new StubWorkerJobService([lease("u1", { leaseExpiresAt: 2_000 })], { now: () => now });
    await stub.claim("w-1", "cpu");
    expect(await stub.heartbeat("u1")).toEqual({ leaseAlive: true });
    now = 2_000;
    expect(await stub.heartbeat("u1")).toEqual({ leaseAlive: false });
  });
});

interface RecordedRequest {
  method: string;
  url: string;
  authorization: string | undefined;
  body: string;
}

function json(response: http.ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function startFake(handler: (request: RecordedRequest, response: http.ServerResponse) => void): Promise<{ baseUrl: string; requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    request.on("end", () => {
      const recorded: RecordedRequest = {
        method: request.method ?? "",
        url: request.url ?? "",
        authorization: request.headers.authorization,
        body,
      };
      requests.push(recorded);
      handler(recorded, response);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${address.port}`, requests };
}

describe("HttpWorkerJobService", () => {
  it("posts the three paths with the bearer key and parses their answers", async () => {
    const scripted = lease("u1");
    const { baseUrl, requests } = await startFake((request, response) => {
      if (request.url === "/worker/claim") {
        json(response, 200, { lease: scripted });
        return;
      }
      if (request.url === "/worker/units/u1/heartbeat") {
        json(response, 200, { leaseAlive: true });
        return;
      }
      if (request.url === "/worker/units/u1/checkpoint") {
        response.writeHead(204);
        response.end();
        return;
      }
      response.writeHead(404);
      response.end();
    });
    const service = new HttpWorkerJobService({ baseUrl: `${baseUrl}/`, apiKey: "test-key" });

    expect(await service.claim("w-1", "cpu")).toEqual(scripted);
    expect(await service.heartbeat("u1")).toEqual({ leaseAlive: true });
    await service.checkpoint("u1", RECORD);

    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      "POST /worker/claim",
      "POST /worker/units/u1/heartbeat",
      "POST /worker/units/u1/checkpoint",
    ]);
    expect(requests.every((request) => request.authorization === "Bearer test-key")).toBe(true);
    expect(JSON.parse(requests[0]!.body)).toEqual({ workerId: "w-1", workerClass: "cpu" });
    expect(JSON.parse(requests[2]!.body)).toEqual(RECORD);
  });

  it("answers null when the claim endpoint has no unit", async () => {
    const { baseUrl } = await startFake((_request, response) => json(response, 200, { lease: null }));
    const service = new HttpWorkerJobService({ baseUrl, apiKey: "test-key" });
    expect(await service.claim("w-1", "cpu")).toBeNull();
  });

  it("maps a 500 to WorkerJobServiceError with the status", async () => {
    const { baseUrl } = await startFake((_request, response) => json(response, 500, { error: "boom" }));
    const service = new HttpWorkerJobService({ baseUrl, apiKey: "test-key" });
    const error = await service.checkpoint("u1", RECORD).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(WorkerJobServiceError);
    expect(error).toMatchObject({ status: 500, operation: "checkpoint" });
  });
});
