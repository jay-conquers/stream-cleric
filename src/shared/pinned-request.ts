import http from "node:http";
import https from "node:https";
import { normalizeHost, type ResolvedAddress } from "./hook-host.ts";

/**
 * One DNS-pinned HTTP client for chat hooks and action webhooks.
 * The socket connects to the address that was already approved, not to whatever the name resolves to later.
 */
export interface PinnedRequestInit {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
  timeoutMs: number;
  limit: number;
  /** Chat hooks always send a length, including zero. Webhooks send one only when there is a body. */
  contentLength: "always" | "if-body";
  tooLargeMessage: string;
  readError: (err: unknown) => unknown;
}

export async function pinnedRequest(target: URL, pin: ResolvedAddress, init: PinnedRequestInit): Promise<Response> {
  const lib = target.protocol === "https:" ? https : http;
  const headers: http.OutgoingHttpHeaders = { ...init.headers, Host: target.host };
  if (init.contentLength === "always") headers["Content-Length"] = Buffer.byteLength(init.body);
  else if (init.body) headers["Content-Length"] = String(Buffer.byteLength(init.body));
  const request = lib.request({
    host: pin.address,
    port: target.port || undefined,
    path: `${target.pathname}${target.search}`,
    method: init.method,
    headers,
    servername: normalizeHost(target.hostname),
    lookup: (_hostname, options, callback) => {
      const done = typeof options === "function" ? options : callback;
      done(null, pin.address, pin.family);
    },
  });
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const fail = (err: Error) => reject(err);
    if (init.signal.aborted) {
      fail(abortError());
      return;
    }
    init.signal.addEventListener("abort", () => request.destroy(abortError()), { once: true });
    request.setTimeout(init.timeoutMs, () => {
      const error = new Error("timeout");
      error.name = "TimeoutError";
      request.destroy(error);
    });
    request.once("error", fail);
    request.once("response", (message) => {
      request.off("error", fail);
      resolve(message);
    });
    request.end(init.body);
  });
  const payload = await readIncoming(response, init.limit, init.tooLargeMessage, init.readError);
  const responseHeaders = new Headers();
  for (const [key, value] of Object.entries(response.headers)) {
    if (typeof value === "string") responseHeaders.set(key, value);
    else if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item);
  }
  return new Response(new Uint8Array(payload), { status: response.statusCode ?? 502, headers: responseHeaders });
}

/** Read a fetch body up to the cap. Chat hooks post the text; webhooks only need the cap. */
export async function readResponseText(response: Response, limit: number, tooLargeMessage: string): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (text.length > limit) throw new Error(tooLargeMessage);
    return text;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    size += step.value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error(tooLargeMessage);
    }
    chunks.push(step.value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(out);
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

function readIncoming(
  response: http.IncomingMessage,
  limit: number,
  tooLargeMessage: string,
  readError: (err: unknown) => unknown,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    response.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        response.destroy();
        reject(new Error(tooLargeMessage));
        return;
      }
      chunks.push(chunk);
    });
    response.on("end", () => resolve(Buffer.concat(chunks)));
    response.on("error", (err) => reject(readError(err)));
  });
}
