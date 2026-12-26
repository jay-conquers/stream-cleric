/**
 * Requested on every login. A token from an older install is missing any scope
 * added after that login until the account logs in again.
 * channel.moderate v2 rejects the subscription unless every moderator read
 * scope below is present. Deletes need moderator:manage:chat_messages.
 * Timeouts, bans, and unbans need moderator:manage:banned_users.
 * Warnings need moderator:manage:warnings.
 * Deciding unban requests needs moderator:manage:unban_requests.
 * Changing chat settings needs moderator:manage:chat_settings, and turning
 * Shield Mode on or off needs moderator:manage:shield_mode (which also
 * covers reading its status and its EventSub topics).
 * Adding and removing blocked terms needs moderator:manage:blocked_terms.
 * The @ mention list for Twitch needs moderator:read:chatters.
 */
export const MODERATE_READ_SCOPES = [
  "moderator:read:blocked_terms",
  "moderator:read:chat_settings",
  "moderator:read:unban_requests",
  "moderator:read:banned_users",
  "moderator:read:chat_messages",
  "moderator:read:warnings",
  "moderator:read:moderators",
  "moderator:read:vips",
] as const;

/** channel.warning.send / channel.warning.acknowledge need only this one read scope. */
export const WARNINGS_READ_SCOPE = MODERATE_READ_SCOPES[5];

/** The channel.unban_request topics are satisfied by this read scope or the manage one below. */
export const UNBAN_REQUESTS_READ_SCOPE = MODERATE_READ_SCOPES[2];

/** Taking action from the desk, not only reading channel.moderate. */
export const MODERATE_MANAGE_SCOPES = [
  "moderator:manage:chat_messages",
  "moderator:manage:banned_users",
  "moderator:manage:warnings",
  "moderator:manage:unban_requests",
  "moderator:manage:chat_settings",
  "moderator:manage:shield_mode",
  "moderator:manage:blocked_terms",
] as const;

/** Helix Get Chatters. YouTube has no equivalent viewer-list scope. */
export const CHATTER_SCOPE = "moderator:read:chatters";

/**
 * EventSub channel.cheer version 1. A saved token without it keeps working.
 * The next device login asks for it. Refresh does not add it.
 */
export const BITS_READ_SCOPE = "bits:read";

/**
 * Create Clip From VOD and Get Clips Download for Highlights. A saved token
 * without it keeps working. The next device login asks for it. Refresh does
 * not add it. Broadcaster account only: both endpoints require editor_id to
 * match the token's user, so the bot account never gets this scope.
 */
export const CLIPS_SCOPE = "channel:manage:clips";

/** EventSub channel.hype_train.begin and channel.hype_train.progress, version 2. */
export const HYPE_TRAIN_SCOPE = "channel:read:hype_train";

/** EventSub channel.goal.begin and channel.goal.end, version 1. */
export const GOALS_SCOPE = "channel:read:goals";

/** EventSub channel.charity_campaign.donate, version 1. */
export const CHARITY_SCOPE = "channel:read:charity";

export const REQUIRED_SCOPES = [
  "chat:read",
  "chat:edit",
  "user:write:chat",
  "user:read:chat",
  "channel:manage:broadcast",
  "channel:read:redemptions",
  "channel:manage:redemptions",
  "moderator:read:followers",
  BITS_READ_SCOPE,
  CLIPS_SCOPE,
  HYPE_TRAIN_SCOPE,
  GOALS_SCOPE,
  CHARITY_SCOPE,
  CHATTER_SCOPE,
  ...MODERATE_MANAGE_SCOPES,
  ...MODERATE_READ_SCOPES,
] as const;

export type RequiredScope = (typeof REQUIRED_SCOPES)[number];

export function missingScopes(granted: readonly string[]): RequiredScope[] {
  const have = new Set(granted);
  return REQUIRED_SCOPES.filter((scope) => !have.has(scope));
}

/** The private mod log's EventSub subscription needs these, not the manage scopes. */
export function twitchLoginMissesReadScopes(auth: { loggedIn: boolean; missingScopes: readonly string[] }): boolean {
  if (!auth.loggedIn) return false;
  return MODERATE_READ_SCOPES.some((scope) => auth.missingScopes.includes(scope));
}
