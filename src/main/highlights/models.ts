/**
 * One models-list request for the Highlights Model field (#456). The GET is
 * made here, in the main process, with the saved key as a header; the caller
 * gets model ID strings. A timeout, a non-200 answer, a failed request, or an
 * unreadable reply is an empty list. Nothing here throws or reports an error.
 */

import { HIGHLIGHTS_MODELS_TIMEOUT_MS, modelIdsFrom, modelsListUrl } from "../../shared/highlights-models";

export async function fetchModelList(input: {
  /** The chat-completions URL the connection already uses. */
  chatCompletionsUrl: string;
  apiKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<string[]> {
  const url = modelsListUrl(input.chatCompletionsUrl);
  if (!url || !input.apiKey.trim()) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, input.timeoutMs ?? HIGHLIGHTS_MODELS_TIMEOUT_MS));
  try {
    const response = await (input.fetchImpl ?? fetch)(url, {
      method: "GET",
      headers: { authorization: `Bearer ${input.apiKey}` },
      signal: controller.signal,
    });
    const json: unknown = await response.json().catch(() => null);
    if (response.status < 200 || response.status >= 300) return [];
    return modelIdsFrom(json);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
