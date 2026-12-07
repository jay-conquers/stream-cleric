export interface RecordedRequest {
  method: string;
  url: string;
  /** Host plus path, with no query string. */
  where: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: string;
  /** Set once the handler's response is in hand. Missing while that promise is still pending. */
  responseStatus?: number;
}

export type FetchHandler = (request: RecordedRequest) => Response | undefined | Promise<Response | undefined>;

/** A fetch that records every call and answers from `handler`. Unmatched calls get a JSON 404. */
export function fetchRouter(handler: FetchHandler): { fetchImpl: typeof fetch; calls: RecordedRequest[] } {
  const calls: RecordedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const raw = init?.body;
    const body = typeof raw === "string" ? raw : raw instanceof URLSearchParams ? raw.toString() : raw ? String(raw) : "";
    const request: RecordedRequest = {
      method: (init?.method ?? "GET").toUpperCase(),
      url: url.toString(),
      where: `${url.host}${url.pathname}`,
      query: url.searchParams,
      headers,
      body,
    };
    calls.push(request);
    const response = (await handler(request)) ?? json({ error: "not mocked" }, 404);
    request.responseStatus = response.status;
    return response;
  };
  return { fetchImpl, calls };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function noContent(): Response {
  return new Response(null, { status: 204 });
}

export function bodyOf(request: RecordedRequest | undefined): unknown {
  if (!request?.body) return undefined;
  try {
    return JSON.parse(request.body);
  } catch {
    return request.body;
  }
}

/**
 * Resolve once `predicate` holds. The bot handles chat on promise chains the test cannot await directly.
 * A stalled worker can cross the deadline inside the predicate, before this function yields.
 * Flush that queue before giving up so an update already scheduled still counts.
 */
export async function until(predicate: () => boolean, label = "condition", timeoutMs = 3_000, detail?: () => string): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      await Promise.resolve();
      if (predicate()) return;
      const extra = detail ? detail() : "";
      throw new Error(`Timed out waiting for ${label}.${extra ? ` ${extra}` : ""}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export function settle(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
