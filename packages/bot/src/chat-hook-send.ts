import { createHmac } from "node:crypto";
import { readBrandEnvFlag } from "../../../src/shared/brand.ts";
import {
  HOOK_BODY_LIMIT,
  HOOK_SIGNATURE_HEADER,
  checkHookUrl,
  parseHookReply,
  type ChatHook,
  type HookPayload,
} from "./chat-hook.ts";
import { chooseHookAddress, resolveHookHost, type ResolvedAddress } from "./hook-guard.ts";
import { DomainError } from "./errors.ts";
import { pinnedRequest, readResponseText } from "./pinned-request.ts";

export interface HookCallResult {
  status: number;
  ms: number;
  reply: string;
}

export function signHookBody(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export interface HookCallOptions {
  /** Test seam. Production resolves through DNS and connects to that address. */
  resolve?: (hostname: string) => Promise<ResolvedAddress[]>;
}

export async function callChatHook(
  hook: ChatHook,
  payload: HookPayload,
  fetchImpl: typeof fetch = fetch,
  options?: HookCallOptions,
): Promise<HookCallResult> {
  const url = checkHookUrl(hook.url);
  if (!url) throw new DomainError("That address is not allowed.");
  const target = new URL(url);
  const allowPrivateHttp = readBrandEnvFlag("HOOK_PRIVATE_HTTP");
  // Real fetches resolve DNS and connect to that address. A test double is used as-is
  // after the URL check, unless the test supplies its own resolver.
  const pinNetwork = fetchImpl === fetch || Boolean(options?.resolve);
  let pin: ResolvedAddress | null = null;
  if (pinNetwork) {
    let records: ResolvedAddress[];
    try {
      records = await resolveHookHost(target.hostname, options?.resolve);
    } catch {
      throw new DomainError("The hook address could not be resolved.", 502);
    }
    pin = chooseHookAddress(target.hostname, target.protocol, records, allowPrivateHttp);
    if (!pin) throw new DomainError("That address is not allowed.");
  }
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json, text/plain" };
  if (hook.secret) {
    const signature = signHookBody(hook.secret, body);
    headers[HOOK_SIGNATURE_HEADER] = signature;
  }
  const started = Date.now();
  const signal = AbortSignal.timeout(hook.timeoutMs);
  let response: Response;
  try {
    // A fake fetch is the test seam. The real client connects to the address we already approved.
    response =
      fetchImpl === fetch && pin
        ? await pinnedRequest(target, pin, {
            method: "POST",
            headers,
            body,
            signal,
            timeoutMs: hook.timeoutMs,
            limit: HOOK_BODY_LIMIT,
            contentLength: "always",
            tooLargeMessage: "The hook response was too large.",
            readError: (err) => err,
          })
        : await fetchImpl(url, { method: "POST", headers, body, redirect: "manual", signal });
  } catch (err) {
    if (signal.aborted || (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError"))) {
      throw new DomainError("The hook timed out.", 502);
    }
    throw new DomainError("The hook did not answer.", 502);
  }
  if (response.status >= 300 && response.status < 400) throw new DomainError("The hook refused a redirect.", 502);
  const text = await readResponseText(response, HOOK_BODY_LIMIT, "The hook response was too large.");
  const ms = Date.now() - started;
  if (!response.ok) throw new DomainError(`The hook returned HTTP ${response.status}.`, 502);
  const reply = hook.reply === "chat" ? parseHookReply(text, response.headers.get("content-type") ?? "") : "";
  return { status: response.status, ms, reply };
}

