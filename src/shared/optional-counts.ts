/**
 * Optional subscriber and member counts.
 * The every-login scopes stay in REQUIRED_SCOPES and YOUTUBE_OAUTH_SCOPE.
 * Allow is the only path that asks for the extra scope, and only after a click.
 * docs/design/live-data-and-fonts.md
 */

import { REQUIRED_SCOPES } from "./scopes";
import { YOUTUBE_OAUTH_SCOPE } from "./platform/youtube-scope";
import { asRecord } from "./record";
import { LIVE_COUNT_MAX } from "./live-snapshot";

export const TWITCH_SUBS_SCOPE = "channel:read:subscriptions";
export const YOUTUBE_MEMBERS_SCOPE = "https://www.googleapis.com/auth/youtube.channel-memberships.creator";

export const TWITCH_SUBS_ALLOW =
  "Subscriber count needs permission to read your subscriber list. Everything else keeps working until you allow it.";
export const YOUTUBE_MEMBERS_ALLOW =
  "Member count needs permission to read your channel members. Everything else keeps working until you allow it.";
export const TWITCH_SUBS_ERROR = "Twitch did not return a subscriber count.";
export const YOUTUBE_MEMBERS_ERROR =
  "YouTube did not return a member count. Turning memberships on in Studio is not enough unless YouTube has allowed this app to read the member list.";
export const OPTIONAL_COUNT_STALE = "The last count is still showing. The latest read did not succeed.";

export const OPTIONAL_COUNT_MS = 60 * 60 * 1000;
export const OPTIONAL_FAILURES = 3;

export type OptionalCountKey = "twitch.subs" | "youtube.members";
export type OptionalCountNotice = "none" | "error" | "stale";

export interface OptionalCountSettings {
  twitchSubs: boolean;
  youtubeMembers: boolean;
}

export interface OptionalCountNotices {
  twitch: OptionalCountNotice;
  youtube: OptionalCountNotice;
}

export function defaultOptionalCounts(): OptionalCountSettings {
  return { twitchSubs: false, youtubeMembers: false };
}

export function defaultOptionalNotices(): OptionalCountNotices {
  return { twitch: "none", youtube: "none" };
}

export function optionalCountsFrom(patch: unknown, current: OptionalCountSettings = defaultOptionalCounts()): OptionalCountSettings {
  const row = asRecord(patch);
  return {
    twitchSubs: typeof row?.twitchSubs === "boolean" ? row.twitchSubs : current.twitchSubs,
    youtubeMembers: typeof row?.youtubeMembers === "boolean" ? row.youtubeMembers : current.youtubeMembers,
  };
}

/** The device-code login. Allow adds the subscriber scope. A normal login does not. */
export function twitchDeviceScopes(allowSubs: boolean): string {
  const scopes = allowSubs ? [...REQUIRED_SCOPES, TWITCH_SUBS_SCOPE] : [...REQUIRED_SCOPES];
  return scopes.join(" ");
}

/** The Google consent screen. Allow adds the members scope. Connect does not. */
export function youtubeAuthScopes(allowMembers: boolean): string {
  return allowMembers ? `${YOUTUBE_OAUTH_SCOPE} ${YOUTUBE_MEMBERS_SCOPE}` : YOUTUBE_OAUTH_SCOPE;
}

/**
 * A new token replaces the saved one only when it still has every scope the saved token had.
 * An empty saved list has nothing to drop.
 */
export function tokenSuperset(saved: readonly string[], next: readonly string[]): boolean {
  return saved.every((scope) => next.includes(scope));
}

/** YouTube Allow also has to keep youtube.force-ssl. A response that drops it is discarded. */
export function youtubeTokenAcceptable(saved: readonly string[], next: readonly string[]): boolean {
  return next.includes(YOUTUBE_OAUTH_SCOPE) && tokenSuperset(saved, next);
}

/** Nothing starts Allow except the button. A layout or a package listing the key is not a click. */
export function optionalLoginAllowed(input: { clicked: boolean }): boolean {
  return input.clicked === true;
}

export function scopeGranted(scopes: readonly string[], scope: string): boolean {
  return scopes.includes(scope);
}

export function settingsUseOptionalCount(value: unknown, key: OptionalCountKey): boolean {
  const needle = `{${key}`;
  if (typeof value === "string") return value.includes(needle);
  if (Array.isArray(value)) return value.some((item) => settingsUseOptionalCount(item, key));
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some((item) => settingsUseOptionalCount(item, key));
  }
  return false;
}

export function widgetsUseOptionalCount(widgets: readonly { settings?: unknown }[], key: OptionalCountKey): boolean {
  return widgets.some((widget) => settingsUseOptionalCount(widget.settings, key));
}

export function packageListsOptionalCount(permissions: readonly string[], key: OptionalCountKey): boolean {
  return permissions.some((item) => item === key || item === `live:${key}`);
}

/**
 * The poll runs when the Settings control is on, or a layout or installed package lists the key.
 * That does not start a login.
 */
export function optionalCountWanted(input: {
  settingsOn: boolean;
  widgets: readonly { settings?: unknown }[];
  packagePermissions?: readonly (readonly string[])[];
  key: OptionalCountKey;
}): boolean {
  if (input.settingsOn) return true;
  if (widgetsUseOptionalCount(input.widgets, input.key)) return true;
  return (input.packagePermissions ?? []).some((list) => packageListsOptionalCount(list, input.key));
}

/** Null means do not arm the hourly timer. A YouTube 403 uses that. */
export function nextOptionalWait(refused: boolean): number | null {
  return refused ? null : OPTIONAL_COUNT_MS;
}

export function optionalFailuresClear(failures: number): boolean {
  return failures >= OPTIONAL_FAILURES;
}

/**
 * Get Broadcaster Subscriptions. Only `total` is kept.
 * Subscriber rows (`user_id`, login, display name) are dropped. A missing total is not zero.
 */
export function subscriptionTotal(body: unknown): number | null {
  return wholeCount(asRecord(body)?.total);
}

/**
 * members.list. Only `pageInfo.totalResults` is kept.
 * Member rows are dropped. A missing totalResults is not the length of `items`.
 */
export function memberTotal(body: unknown): number | null {
  const page = asRecord(asRecord(body)?.pageInfo);
  if (!page || !Object.prototype.hasOwnProperty.call(page, "totalResults")) return null;
  return wholeCount(page.totalResults);
}

/** What a log line may contain after a successful read. Never the response body. */
export function optionalCountLog(count: number): { count: number } {
  return { count };
}

function wholeCount(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= LIVE_COUNT_MAX) return value;
  if (typeof value === "string" && /^\d{1,12}$/.test(value)) {
    const parsed = Number(value);
    if (parsed <= LIVE_COUNT_MAX) return parsed;
  }
  return null;
}
