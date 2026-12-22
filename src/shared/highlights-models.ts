/**
 * The model IDs a Highlights connection's provider offers, for the Model
 * field's suggestions (#456). The list is one OpenAI-compatible GET that the
 * main process makes with the saved key; the window receives ID strings.
 */

import { asRecord } from "./record";

/** A models list is a small, quick GET, not a completion. */
export const HIGHLIGHTS_MODELS_TIMEOUT_MS = 10_000;

/**
 * Where an OpenAI-compatible provider lists its models: the base the
 * chat-completions URL is built from, with `models` as its last path segment
 * (`/v1/chat/completions` becomes `/v1/models`). A custom endpoint Ask posts
 * to as it is gets `models` beside its last segment. Whatever the URL carries
 * beside the path stays. An empty string when there is no URL to build from.
 */
export function modelsListUrl(chatCompletionsUrl: string): string {
  let url: URL;
  try {
    url = new URL(chatCompletionsUrl.trim());
  } catch {
    return "";
  }
  url.hash = "";
  let base = url.pathname.replace(/\/+$/, "");
  if (base.endsWith("/chat/completions")) base = base.slice(0, -"/chat/completions".length);
  else base = base.replace(/\/[^/]*$/, "");
  url.pathname = `${base}/models`;
  return url.toString();
}

/**
 * The model IDs in a models reply: the `id` of each row of an OpenAI-style
 * list, trimmed, in the order given, each once. A reply that is not such a
 * list is an empty list.
 */
export function modelIdsFrom(reply: unknown): string[] {
  const rows = Array.isArray(reply) ? reply : asRecord(asRecord(reply)?.data);
  if (!Array.isArray(rows)) return [];
  const ids: string[] = [];
  for (const row of rows) {
    const id = asRecord(row)?.id;
    if (typeof id !== "string") continue;
    const trimmed = id.trim();
    if (trimmed && !ids.includes(trimmed)) ids.push(trimmed);
  }
  return ids;
}
