/** The scope a normal YouTube login asks for. Allow may add a second scope. This file stays free of Node. */
export const YOUTUBE_OAUTH_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

/**
 * Viewer count, subscriber count, and the live list can run with the saved login.
 * An empty list is an older file that did not record scopes, so the call is still attempted.
 * A list that has no YouTube scope at all cannot succeed until the streamer reconnects.
 */
export function youtubeScopesCanQuery(scopes: readonly string[]): boolean {
  if (scopes.length === 0) return true;
  return scopes.some((scope) => {
    const value = scope.trim();
    if (!value) return false;
    if (value === "youtube" || value === "youtube.readonly" || value === "youtube.force-ssl") return true;
    if (value.includes("youtube.force-ssl") || value.includes("youtube.readonly")) return true;
    return /\/auth\/youtube$/.test(value);
  });
}
