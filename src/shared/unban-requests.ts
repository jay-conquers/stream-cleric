import { clipPlain } from "./plain";
import { asRecord, nonEmptyString } from "./record";
import { MODERATE_MANAGE_SCOPES } from "./scopes";

/**
 * Twitch unban requests: a banned viewer asks to come back, and a moderator
 * approves or denies. The queue is private to this window, like the mod log —
 * the requester's message never reaches an overlay.
 */
export interface UnbanRequest {
  id: string;
  userId: string;
  userLogin: string;
  userName: string;
  /** The message the banned viewer sent with the request. */
  text: string;
  /** When the request was created, epoch milliseconds. */
  createdAt: number;
}

export type UnbanDecision = "approved" | "denied";

/** The scope that lets the signed-in moderator list and decide requests. */
export const UNBAN_REQUESTS_MANAGE_SCOPE = MODERATE_MANAGE_SCOPES[3];

/** Twitch caps the resolver's message at 500 characters. */
export const RESOLUTION_TEXT_MAX = 500;

/** True when the token can decide requests, not only read the queue. */
export function canManageUnbanRequests(scopes: readonly string[] | undefined): boolean {
  return (scopes ?? []).includes(UNBAN_REQUESTS_MANAGE_SCOPE);
}

/** A resolution note is optional; when present it must fit Twitch's cap. */
export function validResolutionText(text: string | undefined): boolean {
  return text === undefined || text.trim().length <= RESOLUTION_TEXT_MAX;
}

/** Oldest first: the queue is worked in the order requests arrived. */
export function sortUnbanRequests(requests: readonly UnbanRequest[]): UnbanRequest[] {
  return [...requests].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

/** Add a request, or replace the row with the same id (a fresher copy wins). */
export function upsertUnbanRequest(requests: readonly UnbanRequest[], request: UnbanRequest): UnbanRequest[] {
  return sortUnbanRequests([...requests.filter((entry) => entry.id !== request.id), request]);
}

/** Drop a request once it is resolved or withdrawn. */
export function withoutUnbanRequest(requests: readonly UnbanRequest[], id: string): UnbanRequest[] {
  return requests.filter((entry) => entry.id !== id);
}

/**
 * Merge a Helix seed into the live queue instead of replacing it (audit 02-M1).
 * `idsAtFetchStart` is the set of ids the queue held when the fetch began.
 * - A fetched row wins for ids still in the queue.
 * - A fetched row whose id was in the queue at fetch start but is gone now was
 *   resolved or withdrawn while the fetch was in flight — the stale snapshot
 *   must not resurrect it.
 * - A local row absent from the fetch is kept only when it arrived after the
 *   fetch started (not in `idsAtFetchStart`, or created at/after
 *   `fetchStartedAt`); a row that predates the fetch and is absent from
 *   Twitch's answer is genuinely gone and is dropped.
 *
 * Note on the timestamp check below: `row.createdAt >= fetchStartedAt`
 * compares Twitch's timestamp against the local clock, so clock skew could
 * make it misfire either way. That is harmless — the `idsAtFetchStart`
 * id-set check does the real work of deciding what arrived during the
 * fetch; the timestamp comparison is only a secondary signal.
 */
export function mergeUnbanRequests(
  current: readonly UnbanRequest[],
  fetched: readonly UnbanRequest[],
  idsAtFetchStart: ReadonlySet<string>,
  fetchStartedAt: number,
): UnbanRequest[] {
  const currentIds = new Set(current.map((entry) => entry.id));
  const fetchedIds = new Set(fetched.map((entry) => entry.id));
  const merged: UnbanRequest[] = [];
  for (const row of fetched) {
    if (idsAtFetchStart.has(row.id) && !currentIds.has(row.id)) continue;
    merged.push(row);
  }
  for (const row of current) {
    if (fetchedIds.has(row.id)) continue;
    // The id-set check does the real work; the createdAt comparison against
    // the local clock is only a secondary signal (see the note above).
    if (!idsAtFetchStart.has(row.id) || row.createdAt >= fetchStartedAt) merged.push(row);
  }
  return sortUnbanRequests(merged);
}

/**
 * One request from a record with the fields Helix Get Unban Requests and the
 * channel.unban_request.create event share. The record's id is the request id
 * the resolve call needs, kept verbatim.
 */
export function unbanRequestFromRecord(record: Record<string, unknown> | null, now: number): UnbanRequest | null {
  if (!record) return null;
  const id = nonEmptyString(record.id);
  const userId = nonEmptyString(record.user_id);
  if (!id || !userId) return null;
  const created = typeof record.created_at === "string" ? Date.parse(record.created_at) : Number.NaN;
  return {
    id,
    userId,
    userLogin: clipPlain(record.user_login, 25),
    userName: clipPlain(record.user_name, 40) || clipPlain(record.user_login, 25),
    text: clipPlain(record.text, 500),
    createdAt: Number.isFinite(created) ? created : now,
  };
}

/** The cursor of a Helix list page, or "" when the walk is done. Shared by the paged moderation lists. */
export function helixPageCursor(body: unknown): string {
  return nonEmptyString(asRecord(asRecord(body)?.pagination)?.cursor) ?? "";
}
