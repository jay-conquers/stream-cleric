import { chooseHookAddress, type ResolvedAddress } from "../../shared/hook-host.ts";
import { resolveHookHost } from "../../shared/hook-guard.ts";
import { pinnedRequest, readResponseText } from "../../shared/pinned-request.ts";
import type { ActionWebhookMethod } from "../../shared/actions.ts";
import { brand } from "../../shared/brand.ts";
import { checkHookUrl, webhookUrlProblem } from "../../shared/hook-url.ts";

export const WEBHOOK_TIMEOUT_MS = 5_000;
export const WEBHOOK_RESPONSE_LIMIT = 8_192;

export interface WebhookCall {
  url: string;
  method: ActionWebhookMethod;
  body: string;
}

export interface WebhookCallResult {
  ok: boolean;
  code: string;
  message: string;
}

export interface WebhookCallOptions {
  resolve?: (hostname: string) => Promise<ResolvedAddress[]>;
  allowPrivateHttp?: boolean;
}

/** Send one webhook. The answer is read only to enforce the size cap, then dropped. */
export async function sendActionWebhook(
  call: WebhookCall,
  fetchImpl: typeof fetch = fetch,
  options?: WebhookCallOptions,
): Promise<WebhookCallResult> {
  const allowPrivateHttp = options?.allowPrivateHttp === true;
  const problem = webhookUrlProblem(call.url, allowPrivateHttp);
  if (problem) return { ok: false, code: "not-allowed", message: problem };
  const url = checkHookUrl(call.url, allowPrivateHttp);
  if (!url) return { ok: false, code: "not-allowed", message: "That address is not allowed." };
  const target = new URL(url);
  const pinNetwork = fetchImpl === fetch || Boolean(options?.resolve);
  let pin: ResolvedAddress | null = null;
  if (pinNetwork) {
    let records: ResolvedAddress[];
    try {
      records = await resolveHookHost(target.hostname, options?.resolve);
    } catch {
      return { ok: false, code: "unresolved", message: "The address could not be resolved." };
    }
    pin = chooseHookAddress(target.hostname, target.protocol, records, allowPrivateHttp);
    if (!pin) return { ok: false, code: "not-allowed", message: "That address is not allowed." };
  }
  const method = call.method;
  const body = method === "GET" ? "" : call.body;
  const headers: Record<string, string> = { Accept: "application/json, text/plain" };
  if (body) headers["Content-Type"] = "application/json";
  const signal = AbortSignal.timeout(WEBHOOK_TIMEOUT_MS);
  let response: Response;
  try {
    response =
      fetchImpl === fetch && pin
        ? await pinnedRequest(target, pin, {
            method,
            headers,
            body,
            signal,
            timeoutMs: WEBHOOK_TIMEOUT_MS,
            limit: WEBHOOK_RESPONSE_LIMIT,
            contentLength: "if-body",
            tooLargeMessage: "too-large",
            readError: () => new Error("unread"),
          })
        : await fetchImpl(url, { method, headers, body: body || undefined, redirect: "manual", signal });
  } catch (err) {
    if (signal.aborted || (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError"))) {
      return { ok: false, code: "timeout", message: "The address timed out after 5 seconds. The next step still runs." };
    }
    return { ok: false, code: "unreachable", message: "The address did not answer. The next step still runs." };
  }
  if (response.status >= 300 && response.status < 400) {
    await discard(response);
    return { ok: false, code: "redirect", message: `The address tried to redirect, so ${brand.displayName} stopped.` };
  }
  try {
    await readResponseText(response, WEBHOOK_RESPONSE_LIMIT, "too-large");
  } catch {
    return { ok: false, code: "too-large", message: `The answer was too large, so ${brand.displayName} stopped reading it.` };
  }
  if (!response.ok) {
    return { ok: false, code: `http-${response.status}`, message: `The address returned HTTP ${response.status}.` };
  }
  return { ok: true, code: "sent", message: `The address answered HTTP ${response.status}. ${brand.displayName} did not post the answer.` };
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body is unused.
  }
}
