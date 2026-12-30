import { createHash, createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  InMemoryObjectStoreClient,
  MeteringObjectStoreClient,
  ObjectStoreError,
  S3ObjectStoreClient,
  type ObjectStoreMeterRecord,
} from "../src/main/highlights/object-store";

const ACCESS_KEY = "AKIAIOSFODNN7EXAMPLE";
const SECRET_KEY = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";
const REGION = "us-test-1";
const BUCKET = "cleric-test";

function sha256Hex(body: Buffer | string): string {
  return createHash("sha256").update(body).digest("hex");
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

function hmacHex(key: Buffer | string, value: string): string {
  return createHmac("sha256", key).update(value).digest("hex");
}

/** RFC-3986, matching what SigV4 canonicalizes. */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalQuery(url: URL): string {
  return [...url.searchParams.entries()]
    .map(([name, value]) => [encodeRfc3986(name), encodeRfc3986(value)] as const)
    .sort(([aName, aValue], [bName, bValue]) => (aName === bName ? compare(aValue, bValue) : compare(aName, bName)))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

function headerValue(req: http.IncomingMessage, name: string): string {
  const value = req.headers[name];
  if (Array.isArray(value)) return value.join(",").trim().replace(/\s+/g, " ");
  return (value ?? "").trim().replace(/\s+/g, " ");
}

/**
 * Verify a request the way S3 does: rebuild the canonical request from what
 * arrived, sign it with the test secret, and compare the signature. This is a
 * real check of the client's signing, not a header-presence check.
 */
function signatureValid(req: http.IncomingMessage, rawUrl: string, payloadHash: string): string | null {
  const authorization = req.headers.authorization;
  if (!authorization) return "missing authorization";
  const match = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]+)$/.exec(authorization);
  if (!match) return "malformed authorization";
  const [, accessKey, dateStamp, region, signedHeaderList, signature] = match;
  if (accessKey !== ACCESS_KEY) return "wrong access key";
  if (region !== REGION) return "wrong region";
  const amzDate = headerValue(req, "x-amz-date");
  if (!amzDate.startsWith(dateStamp)) return "x-amz-date does not match the credential date";
  const headerHash = headerValue(req, "x-amz-content-sha256");
  if (headerHash !== payloadHash) return "payload hash mismatch";

  const url = new URL(rawUrl, "http://localhost");
  const signedHeaders = signedHeaderList.split(";");
  const canonicalHeaders = signedHeaders.map((name) => `${name}:${headerValue(req, name)}\n`).join("");
  const canonicalRequest = [req.method, url.pathname, canonicalQuery(url), canonicalHeaders, signedHeaderList, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${SECRET_KEY}`, dateStamp), region), "s3"), "aws4_request");
  const expected = hmacHex(signingKey, stringToSign);
  return expected === signature ? null : "signature mismatch";
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

interface FakeS3 {
  endpoint: string;
  close: () => Promise<void>;
  objects: Map<string, Buffer>;
  rejections: string[];
}

/** A local HTTP S3 fake: verifies SigV4, then serves put/get/head/list/delete from a Map. */
async function startFakeS3(): Promise<FakeS3> {
  const objects = new Map<string, Buffer>();
  const rejections: string[] = [];
  const server = http.createServer((req, res) => {
    void (async () => {
      const rawUrl = req.url ?? "/";
      const body = await readBody(req);
      const failure = signatureValid(req, rawUrl, sha256Hex(body));
      if (failure) {
        rejections.push(`${req.method} ${rawUrl}: ${failure}`);
        res.writeHead(403, { "content-type": "text/plain" });
        res.end(failure);
        return;
      }
      const url = new URL(rawUrl, "http://localhost");
      const segments = url.pathname.split("/");
      const bucket = decodeURIComponent(segments[1] ?? "");
      if (bucket !== BUCKET) {
        res.writeHead(404);
        res.end();
        return;
      }
      const key = segments.slice(2).map(decodeURIComponent).join("/");
      if (key === "explode") {
        res.writeHead(500);
        res.end("boom");
        return;
      }
      if (url.searchParams.get("list-type") === "2") {
        const prefix = url.searchParams.get("prefix") ?? "";
        const contents = [...objects.keys()]
          .filter((name) => name.startsWith(prefix))
          .sort()
          .map((name) => `<Contents><Key>${escapeXml(name)}</Key></Contents>`)
          .join("");
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
        return;
      }
      if (req.method === "PUT") {
        objects.set(key, body);
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === "GET") {
        const stored = objects.get(key);
        if (!stored) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "content-length": String(stored.length) });
        res.end(stored);
        return;
      }
      if (req.method === "HEAD") {
        const stored = objects.get(key);
        if (!stored) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "content-length": String(stored.length) });
        res.end();
        return;
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(405);
      res.end();
    })().catch((error: unknown) => {
      res.writeHead(500);
      res.end(error instanceof Error ? error.message : String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    rejections,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("in-memory object store", () => {
  it("round-trips put/get/head/list/delete and answers null for a missing key", async () => {
    const client = new InMemoryObjectStoreClient();
    const body = Buffer.from("manifest bytes");
    await client.putObject("tenants/t1/jobs/run-1/job.json", body);
    await client.putObject("tenants/t2/jobs/run-2/job.json", Buffer.from("other"));

    expect((await client.getObject("tenants/t1/jobs/run-1/job.json"))?.toString()).toBe("manifest bytes");
    expect(await client.headObject("tenants/t1/jobs/run-1/job.json")).toEqual({ sizeBytes: body.length });
    expect(await client.listObjects("tenants/t1/jobs/")).toEqual(["tenants/t1/jobs/run-1/job.json"]);
    expect(await client.getObject("tenants/t1/missing.json")).toBeNull();
    expect(await client.headObject("tenants/t1/missing.json")).toBeNull();

    await client.deleteObject("tenants/t1/jobs/run-1/job.json");
    expect(await client.getObject("tenants/t1/jobs/run-1/job.json")).toBeNull();
    expect(await client.listObjects("tenants/t1/jobs/")).toEqual([]);
  });
});

describe("S3 object store client", () => {
  it("round-trips through a local fake S3 server that verifies the SigV4 signature", async () => {
    const fake = await startFakeS3();
    try {
      const client = new S3ObjectStoreClient({
        endpoint: fake.endpoint,
        bucket: BUCKET,
        region: REGION,
        accessKeyId: ACCESS_KEY,
        secretAccessKey: SECRET_KEY,
      });
      const key = "tenants/t1/jobs/run-1/job.json";
      const spaced = "tenants/t1/jobs/run with space/job.json";
      const body = Buffer.from("manifest bytes");

      await client.putObject(key, body);
      await client.putObject(spaced, Buffer.from("spaced"));

      expect((await client.getObject(key))?.toString()).toBe("manifest bytes");
      expect(await client.headObject(key)).toEqual({ sizeBytes: body.length });
      expect(await client.getObject("tenants/t1/jobs/missing/job.json")).toBeNull();
      expect(await client.headObject("tenants/t1/jobs/missing/job.json")).toBeNull();
      expect(await client.listObjects("tenants/t1/jobs/")).toEqual([spaced, key]);

      await client.deleteObject(key);
      expect(await client.getObject(key)).toBeNull();
      expect(fake.rejections).toEqual([]);
    } finally {
      await fake.close();
    }
  });

  it("throws ObjectStoreError carrying the status on a non-2xx answer", async () => {
    const fake = await startFakeS3();
    try {
      const client = new S3ObjectStoreClient({
        endpoint: fake.endpoint,
        bucket: BUCKET,
        region: REGION,
        accessKeyId: ACCESS_KEY,
        secretAccessKey: SECRET_KEY,
      });
      await expect(client.getObject("explode")).rejects.toBeInstanceOf(ObjectStoreError);
      await expect(client.getObject("explode")).rejects.toMatchObject({ name: "ObjectStoreError", status: 500, operation: "get" });
    } finally {
      await fake.close();
    }
  });
});

describe("metering object store client", () => {
  it("emits one record per call with the right op class and byte counts", async () => {
    const records: ObjectStoreMeterRecord[] = [];
    const client = new MeteringObjectStoreClient(new InMemoryObjectStoreClient(), (record) => records.push(record), () => 1_234);

    await client.putObject("a/b", Buffer.from("hello"));
    expect((await client.getObject("a/b"))?.toString()).toBe("hello");
    expect(await client.headObject("a/b")).toEqual({ sizeBytes: 5 });
    expect(await client.listObjects("a/")).toEqual(["a/b"]);
    await client.deleteObject("a/b");

    expect(records.map(({ op, r2Class, key, bytesIn, bytesOut }) => ({ op, r2Class, key, bytesIn, bytesOut }))).toEqual([
      // bytesIn is what the call sent, bytesOut is what came back in the body.
      { op: "put", r2Class: "A", key: "a/b", bytesIn: 5, bytesOut: 0 },
      { op: "get", r2Class: "B", key: "a/b", bytesIn: 0, bytesOut: 5 },
      { op: "head", r2Class: "B", key: "a/b", bytesIn: 0, bytesOut: 0 },
      { op: "list", r2Class: "A", key: "a/", bytesIn: 0, bytesOut: Buffer.byteLength("a/b") },
      { op: "delete", r2Class: "A", key: "a/b", bytesIn: 0, bytesOut: 0 },
    ]);
    expect(records.every((record) => record.at === 1_234)).toBe(true);
  });
});
