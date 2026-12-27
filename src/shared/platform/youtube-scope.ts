/** The scope a normal YouTube login asks for. Allow may add a second scope. This file stays free of Node. */
export const YOUTUBE_OAUTH_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";

/**
 * The scope a Highlights upload needs. It is requested only by the explicit
 * "allow uploads" connect flow, never by a normal login (no silent widening).
 */
export const YOUTUBE_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";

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

/**
 * Whether the saved scopes can upload. This deliberately does NOT mirror
 * `youtubeScopesCanQuery`'s leniency: the upload scope is granted only by the
 * explicit Settings → Accounts allow-uploads action (#433), so a token record
 * with no recorded upload scope — including the empty list an older file
 * records before it knew about scopes — cannot upload. A list that has no
 * upload scope refuses until the streamer runs that action.
 */
export function youtubeScopesCanUpload(scopes: readonly string[]): boolean {
  return scopes.some((scope) => {
    const value = scope.trim();
    if (!value) return false;
    if (value === YOUTUBE_UPLOAD_SCOPE || value === "youtube.upload") return true;
    return value.includes("youtube.upload");
  });
}
