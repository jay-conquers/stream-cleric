/**
 * The object-store seam for the hosted highlights worker (Phase 4, Wave 4.1).
 *
 * The desktop writes run manifests to the local filesystem; the hosted worker
 * will persist them to an S3-compatible store under a per-tenant prefix. This
 * module is the only client surface the object-backed job store sees, plus a
 * metering decorator that turns calls into the §4.1 op-class/byte records Wave
 * 4.6 will aggregate into cost reports.
 *
 * There is deliberately no SDK dependency: the S3 client signs SigV4 requests
 * with `node:crypto`, matching the control plane's zero-SDK discipline. That
 * client is path-style (`<endpoint>/<bucket>/<key>`) so it works against R2 and
 * against a local HTTP fake unchanged.
 */

import { createHash, createHmac } from "node:crypto";

/** The five operations the highlights worker needs from an object store. */
export interface ObjectStoreClient {
  putObject(key: string, body: Buffer): Promise<void>;
  /** A missing key answers null; it is never a throw. */
  getObject(key: string): Promise<Buffer | null>;
  deleteObject(key: string): Promise<void>;
  /** Every full key under the prefix. */
  listObjects(prefix: string): Promise<string[]>;
  headObject(key: string): Promise<{ sizeBytes: number } | null>;
}

/** A non-2xx answer from an object store (404 on get/head is null, not an error). */
export class ObjectStoreError extends Error {
  /** The HTTP status the store answered with. */
  readonly status: number;
  readonly operation: "put" | "get" | "delete" | "list" | "head";
  readonly key: string;

  constructor(message: string, details: { status: number; operation: ObjectStoreError["operation"]; key: string }) {
    super(message);
    this.name = "ObjectStoreError";
    this.status = details.status;
    this.operation = details.operation;
    this.key = details.key;
  }
}

/** A Map-backed client for tests and local development. Bodies are copied on the way in and out. */
export class InMemoryObjectStoreClient implements ObjectStoreClient {
  private readonly objects = new Map<string, Buffer>();

  async putObject(key: string, body: Buffer): Promise<void> {
    this.objects.set(key, Buffer.from(body));
  }

  async getObject(key: string): Promise<Buffer | null> {
    const body = this.objects.get(key);
    return body ? Buffer.from(body) : null;
  }

  async deleteObject(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async listObjects(prefix: string): Promise<string[]> {
    return [...this.objects.keys()].filter((key) => key.startsWith(prefix)).sort();
  }

  async headObject(key: string): Promise<{ sizeBytes: number } | null> {
    const body = this.objects.get(key);
    return body ? { sizeBytes: body.length } : null;
  }
}

export interface S3ObjectStoreConfig {
  /** The base URL, e.g. `https://account.r2.cloudflarestorage.com` or a local `http://127.0.0.1:9000`. */
  endpoint: string;
  bucket: string;
  /** R2 accepts `auto`; AWS regions use their own name. */
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Tests inject one; production uses the platform fetch. */
  fetchImpl?: typeof fetch;
}

/** The SigV4 constants. Only S3's service name is fixed. */
const SERVICE = "s3";
const ALGORITHM = "AWS4-HMAC-SHA256";

/**
 * An S3-compatible client: path-style HTTPS, hand-rolled SigV4, no SDK.
 *
 * Only the three headers SigV4 needs are signed (`host`, `x-amz-content-sha256`,
 * `x-amz-date`). Every request carries a payload hash, which R2 requires and
 * AWS accepts.
 */
export class S3ObjectStoreClient implements ObjectStoreClient {
  private readonly endpoint: string;
  private readonly bucket: string;
  private readonly region: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: S3ObjectStoreConfig) {
    this.endpoint = config.endpoint.replace(/\/+$/, "");
    this.bucket = config.bucket;
    this.region = config.region;
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async putObject(key: string, body: Buffer): Promise<void> {
    await this.request("put", "PUT", key, { body });
  }

  async getObject(key: string): Promise<Buffer | null> {
    const response = await this.request("get", "GET", key, { allowMissing: true });
    if (!response) return null;
    return Buffer.from(await response.arrayBuffer());
  }

  async deleteObject(key: string): Promise<void> {
    await this.request("delete", "DELETE", key);
  }

  async headObject(key: string): Promise<{ sizeBytes: number } | null> {
    const response = await this.request("head", "HEAD", key, { allowMissing: true });
    if (!response) return null;
    const length = Number(response.headers.get("content-length") ?? "0");
    return { sizeBytes: Number.isFinite(length) ? length : 0 };
  }

  async listObjects(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | null = null;
    do {
      const query = new URLSearchParams({ "list-type": "2", prefix });
      if (token) query.set("continuation-token", token);
      const response = await this.request("list", "GET", "", { query });
      if (!response) return keys;
      const text = await response.text();
      for (const match of text.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) keys.push(decodeXml(match[1]));
      const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(text);
      const next = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(text);
      token = truncated && next ? decodeXml(next[1]) : null;
    } while (token);
    return keys;
  }

  /**
   * One signed request. Returns null for a missing object on get/head; every
   * other non-2xx answer throws `ObjectStoreError` carrying the status.
   */
  private async request(
    operation: ObjectStoreError["operation"],
    method: string,
    key: string,
    options: { body?: Buffer; query?: URLSearchParams; allowMissing?: boolean } = {},
  ): Promise<Response | null> {
    const query = options.query ?? new URLSearchParams();
    const canonicalQuery = canonicalQueryString(query);
    const canonicalUri = this.canonicalUri(key);
    const url = `${this.endpoint}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;
    const host = new URL(this.endpoint).host;
    const body = options.body ?? Buffer.alloc(0);
    const payloadHash = sha256Hex(body);
    const now = new Date();
    const dateStamp = now.toISOString().slice(0, 10).replace(/-/g, "");
    const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
    const canonicalHeaders = `host:${host}\n` + `x-amz-content-sha256:${payloadHash}\n` + `x-amz-date:${amzDate}\n`;
    const canonicalRequest = [method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const scope = `${dateStamp}/${this.region}/${SERVICE}/aws4_request`;
    const stringToSign = [ALGORITHM, amzDate, scope, sha256Hex(Buffer.from(canonicalRequest))].join("\n");
    const signingKey = hmacChain(this.secretAccessKey, dateStamp, this.region);
    const signature = hmacHex(signingKey, stringToSign);
    const authorization = `${ALGORITHM} Credential=${this.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const init: RequestInit = {
      method,
      headers: {
        authorization,
        host,
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
      },
    };
    if (options.body) init.body = new Uint8Array(options.body);
    const response = await this.fetchImpl(url, init);
    if (response.ok) return response;
    if (options.allowMissing && response.status === 404) return null;
    throw new ObjectStoreError(`Object store ${operation} failed with HTTP ${response.status}.`, {
      status: response.status,
      operation,
      key,
    });
  }

  /** The path SigV4 signs: `/bucket` plus the encoded key, with every segment RFC-3986 encoded. */
  private canonicalUri(key: string): string {
    const bucket = encodeRfc3986(this.bucket);
    if (!key) return `/${bucket}`;
    return `/${bucket}/${key.split("/").map(encodeRfc3986).join("/")}`;
  }
}

/** One metering record per client call. Wave 4.6 aggregates these; nothing here does. */
export interface ObjectStoreMeterRecord {
  op: "put" | "get" | "delete" | "list" | "head";
  /** Cloudflare R2 operation class: PUT/DELETE/LIST are A; GET/HEAD are B. */
  r2Class: "A" | "B";
  /** The object key, or the prefix for a list. */
  key: string;
  /**
   * Bytes sent to the store (request body): put's body length, zero for every
   * read or delete. `bytesOut` is bytes received in the response body: a get's
   * body length, the total UTF-8 key bytes a list returns, and zero for put,
   * delete, and head (head carries metadata, not a body).
   */
  bytesIn: number;
  bytesOut: number;
  at: number;
}

/** The R2 operation class for each call. */
const R2_CLASS: Record<ObjectStoreMeterRecord["op"], "A" | "B"> = {
  put: "A",
  delete: "A",
  list: "A",
  get: "B",
  head: "B",
};

/**
 * A decorator that emits one metering record per call, including a call that
 * throws (the bytes it managed to move are recorded). It never swallows the
 * client's error.
 */
export class MeteringObjectStoreClient implements ObjectStoreClient {
  private readonly client: ObjectStoreClient;
  private readonly sink: (record: ObjectStoreMeterRecord) => void;
  private readonly now: () => number;

  constructor(client: ObjectStoreClient, sink: (record: ObjectStoreMeterRecord) => void, now: () => number = Date.now) {
    this.client = client;
    this.sink = sink;
    this.now = now;
  }

  async putObject(key: string, body: Buffer): Promise<void> {
    try {
      await this.client.putObject(key, body);
    } finally {
      this.emit("put", key, body.length, 0);
    }
  }

  async getObject(key: string): Promise<Buffer | null> {
    let bytesOut = 0;
    try {
      const body = await this.client.getObject(key);
      bytesOut = body?.length ?? 0;
      return body;
    } finally {
      this.emit("get", key, 0, bytesOut);
    }
  }

  async deleteObject(key: string): Promise<void> {
    try {
      await this.client.deleteObject(key);
    } finally {
      this.emit("delete", key, 0, 0);
    }
  }

  async listObjects(prefix: string): Promise<string[]> {
    let bytesOut = 0;
    try {
      const keys = await this.client.listObjects(prefix);
      bytesOut = keys.reduce((total, key) => total + Buffer.byteLength(key), 0);
      return keys;
    } finally {
      this.emit("list", prefix, 0, bytesOut);
    }
  }

  async headObject(key: string): Promise<{ sizeBytes: number } | null> {
    try {
      return await this.client.headObject(key);
    } finally {
      this.emit("head", key, 0, 0);
    }
  }

  private emit(op: ObjectStoreMeterRecord["op"], key: string, bytesIn: number, bytesOut: number): void {
    this.sink({ op, r2Class: R2_CLASS[op], key, bytesIn, bytesOut, at: this.now() });
  }
}

/** RFC-3986 encoding: `encodeURIComponent` plus the five characters it leaves alone and AWS does not. */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Sorted `name=value` pairs, both sides RFC-3986 encoded. */
function canonicalQueryString(query: URLSearchParams): string {
  return [...query.entries()]
    .map(([name, value]) => [encodeRfc3986(name), encodeRfc3986(value)] as const)
    .sort(([aName, aValue], [bName, bValue]) => (aName === bName ? compare(aValue, bValue) : compare(aName, bName)))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(body: Buffer | string): string {
  return createHash("sha256").update(body).digest("hex");
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

function hmacHex(key: Buffer | string, value: string): string {
  return createHmac("sha256", key).update(value).digest("hex");
}

function hmacChain(secretAccessKey: string, dateStamp: string, region: string): Buffer {
  const dateKey = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, SERVICE);
  return hmac(serviceKey, "aws4_request");
}

/** The five XML entities a ListObjectsV2 key can carry, plus numeric references. */
function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)));
}
