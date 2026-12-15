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
