import { nonEmptyString } from "./record";
import { MODERATE_MANAGE_SCOPES } from "./scopes";

/**
 * Twitch's blocked terms for the channel: words and phrases Twitch itself
 * keeps out of chat. Private to this window, like the mod log — the list
 * never reaches an overlay. Helix only returns the channel's non-private
 * terms; terms kept private in Twitch's dashboard stay invisible to apps.
 */
export interface BlockedTerm {
  id: string;
  text: string;
  /** When the term was blocked, epoch milliseconds. */
  createdAt: number;
  /** When the block ends, epoch milliseconds. Null for a permanent term. */
  expiresAt: number | null;
}

export const BLOCKED_TERMS_MANAGE_SCOPE = MODERATE_MANAGE_SCOPES[6];
export const BLOCKED_TERMS_READ_SCOPE = "moderator:read:blocked_terms";

/** Twitch's limits for one term. */
export const BLOCKED_TERM_MIN_LENGTH = 2;
export const BLOCKED_TERM_MAX_LENGTH = 500;

export function canManageBlockedTerms(scopes: readonly string[] | undefined): boolean {
  return (scopes ?? []).includes(BLOCKED_TERMS_MANAGE_SCOPE);
}

export function canReadBlockedTerms(scopes: readonly string[] | undefined): boolean {
  const granted = scopes ?? [];
  return granted.includes(BLOCKED_TERMS_READ_SCOPE) || granted.includes(BLOCKED_TERMS_MANAGE_SCOPE);
}

/** Why a term cannot be blocked, or null when it can. */
export function blockedTermProblem(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length < BLOCKED_TERM_MIN_LENGTH) return "A blocked term needs at least 2 characters.";
  if (trimmed.length > BLOCKED_TERM_MAX_LENGTH) return "Blocked terms stop at 500 characters.";
  return null;
}

/** One row of Helix Get Blocked Terms. */
export function blockedTermFromRecord(record: Record<string, unknown> | null, now: number): BlockedTerm | null {
  if (!record) return null;
  const id = nonEmptyString(record.id);
  const text = nonEmptyString(record.text);
  if (!id || !text) return null;
  const created = typeof record.created_at === "string" ? Date.parse(record.created_at) : Number.NaN;
  const expires = typeof record.expires_at === "string" ? Date.parse(record.expires_at) : Number.NaN;
  return {
    id,
    text,
    createdAt: Number.isFinite(created) ? created : now,
    expiresAt: Number.isFinite(expires) ? expires : null,
  };
}

/** Alphabetical, so a long list stays scannable. */
export function sortBlockedTerms(terms: readonly BlockedTerm[]): BlockedTerm[] {
  return [...terms].sort((a, b) => a.text.toLowerCase().localeCompare(b.text.toLowerCase()) || a.id.localeCompare(b.id));
}
