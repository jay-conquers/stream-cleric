/**
 * Wait for the answer on an Ask webhook.
 * The body is signed. The response must be JSON { answer } under the same 8 KiB cap
 * as an action webhook. Any other body is a transport failure for the caller to retry.
 * Ordinary action webhooks stay on their own path: five seconds, and the body is dropped.
 */

import { createHmac } from "node:crypto";
import { chooseHookAddress, type ResolvedAddress } from "../shared/hook-host.ts";
import { resolveHookHost } from "../shared/hook-guard.ts";
import { pinnedRequest, readResponseText } from "../shared/pinned-request.ts";
import { brand } from "../shared/brand";
import { checkHookUrl } from "../shared/hook-url";
import { WEBHOOK_RESPONSE_LIMIT } from "./actions/webhook";
import type { AskQuestionCard } from "./ask-board";

export interface AskWebhookCall {
  url: string;
  secret: string;
  card: AskQuestionCard;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  resolve?: (hostname: string) => Promise<ResolvedAddress[]>;
}

export interface AskWebhookResult {
  answer: string;
  status: number | null;
  timedOut: boolean;
}

const FAILED: AskWebhookResult = { answer: "", status: 502, timedOut: false };

export function signAskBody(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export async function callAskWebhook(call: AskWebhookCall): Promise<AskWebhookResult> {
  const fetchImpl = call.fetchImpl ?? fetch;
  const url = checkHookUrl(call.url);
  if (!url) return FAILED;
  const body = JSON.stringify({
    questionId: call.card.questionId,
    displayName: call.card.displayName,
    platform: call.card.platform,
    question: call.card.question,
    persona: call.card.persona?.trim() ?? "",
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/plain",
  };
  if (call.secret) {
    const signature = signAskBody(call.secret, body);
    headers[brand.signatureHeader] = signature;
  }
  const timeoutMs = Math.max(1, call.timeoutMs);
  const signal = AbortSignal.timeout(timeoutMs);
  const target = new URL(url);
  const pinNetwork = fetchImpl === fetch || Boolean(call.resolve);
  let pin: ResolvedAddress | null = null;
  if (pinNetwork) {
    let records: ResolvedAddress[];
    try {
      records = await resolveHookHost(target.hostname, call.resolve);
    } catch {
      return FAILED;
    }
    pin = chooseHookAddress(target.hostname, target.protocol, records, false);
    if (!pin) return FAILED;
  }
  let response: Response;
  try {
    response =
      fetchImpl === fetch && pin
        ? await pinnedRequest(target, pin, {
            method: "POST",
            headers,
            body,
            signal,
            timeoutMs,
            limit: WEBHOOK_RESPONSE_LIMIT,
            contentLength: "always",
            tooLargeMessage: "too-large",
            readError: () => new Error("unread"),
          })
        : await fetchImpl(url, { method: "POST", headers, body, redirect: "manual", signal });
  } catch {
    const timedOut = signal.aborted;
    return { answer: "", status: timedOut ? null : 502, timedOut };
  }
  if (response.status >= 300 && response.status < 400) {
    await discard(response);
    return FAILED;
  }
  let text = "";
  try {
    text = await readResponseText(response, WEBHOOK_RESPONSE_LIMIT, "too-large");
  } catch {
    return FAILED;
  }
  if (!response.ok) {
    const status = response.status === 429 || response.status >= 500 ? response.status : 502;
    return { answer: "", status, timedOut: false };
  }
  const answer = readAnswer(text);
  if (!answer) return FAILED;
  return { answer, status: response.status, timedOut: false };
}

function readAnswer(text: string): string {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
    const answer = (parsed as { answer?: unknown }).answer;
    return typeof answer === "string" ? answer.trim() : "";
  } catch {
    return "";
  }
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body is unused.
  }
}
