import { createHash, randomBytes } from "node:crypto";
import { YOUTUBE_OAUTH_SCOPE } from "./youtube-scope";

export { YOUTUBE_OAUTH_SCOPE };

export type YoutubeAuthKind = "revoked" | "scope" | "client" | "missing" | "identity";

export const YOUTUBE_AUTH_REVOKED =
  "This YouTube refresh token expired or was revoked. Reconnect YouTube. Reading chat keeps working.";
export const YOUTUBE_AUTH_SCOPE =
  "This YouTube login is missing a required scope. Reconnect to grant it. Reading chat keeps working.";
export const YOUTUBE_AUTH_CLIENT = "Google rejected the client ID or secret for this YouTube login.";
export const YOUTUBE_AUTH_MISSING =
  "This YouTube login has no refresh token. Reconnect once. Reading chat keeps working.";
/** A refresh tried to write a different channel over a saved login. The binding was kept. */
export const YOUTUBE_AUTH_IDENTITY =
  "This YouTube login now belongs to a different channel than the one saved. Reconnect YouTube on that account.";

export class YoutubeAuthError extends Error {
  readonly kind: YoutubeAuthKind;

  constructor(kind: YoutubeAuthKind, message = youtubeAuthMessage(kind)) {
    super(message);
    this.name = "YoutubeAuthError";
    this.kind = kind;
  }
}

export function youtubeAuthMessage(kind: YoutubeAuthKind): string {
  if (kind === "scope") return YOUTUBE_AUTH_SCOPE;
  if (kind === "client") return YOUTUBE_AUTH_CLIENT;
  if (kind === "missing") return YOUTUBE_AUTH_MISSING;
  if (kind === "identity") return YOUTUBE_AUTH_IDENTITY;
  return YOUTUBE_AUTH_REVOKED;
}

/**
 * Refresh with the client that issued the saved token.
 * An environment client id is used only when it is that same id, or when the token did not record one.
 * A different id must not be paired with this refresh token: Google answers invalid_grant, which is not a finished login.
 */
export function youtubeRefreshClient(input: {
  tokenClientId: string;
  envClientId: string;
  envClientSecret: string;
  storedClientId: string;
  storedClientSecret: string;
}): YoutubeOAuthClient {
  const tokenId = input.tokenClientId.trim();
  const envId = input.envClientId.trim();
  const storedId = input.storedClientId.trim();
  const clientId = tokenId || envId || storedId;
  let clientSecret = "";
  if (clientId && storedId === clientId) clientSecret = input.storedClientSecret;
  if (!clientSecret && clientId && envId === clientId) clientSecret = input.envClientSecret;
  if (!clientSecret && !tokenId && envId) clientSecret = input.envClientSecret;
  if (!clientSecret && !tokenId) clientSecret = input.storedClientSecret;
  return { clientId, clientSecret };
}

/** Loopback port for Google's redirect. Not the overlay (4777) or the mod portal (4788). */
export const YOUTUBE_OAUTH_PORT = 4799;
export const YOUTUBE_OAUTH_PATH = "/youtube/callback";

export interface YoutubeOAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface YoutubeAuthRequest {
  url: string;
  state: string;
  verifier: string;
  redirectUri: string;
  expiresAt: number;
}

export interface YoutubeRefreshResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scope: string;
}

export function youtubeRedirectUri(port = YOUTUBE_OAUTH_PORT): string {
  return `http://127.0.0.1:${port}${YOUTUBE_OAUTH_PATH}`;
}

export function createYoutubeAuthRequest(
  client: YoutubeOAuthClient,
  port = YOUTUBE_OAUTH_PORT,
  redirectUri = youtubeRedirectUri(port),
  scopes = YOUTUBE_OAUTH_SCOPE,
): YoutubeAuthRequest {
  const clientId = client.clientId.trim();
  if (!clientId) throw new Error("Add a Google client ID before connecting YouTube.");
  const state = randomBytes(16).toString("hex");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", scopes);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  return { url: url.toString(), state, verifier, redirectUri, expiresAt: Date.now() + 5 * 60_000 };
}

export async function exchangeYoutubeCode(
  client: YoutubeOAuthClient,
  request: Pick<YoutubeAuthRequest, "verifier" | "redirectUri">,
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<YoutubeRefreshResult> {
  return tokenRequest(
    client,
    {
      code,
      grant_type: "authorization_code",
      redirect_uri: request.redirectUri,
      code_verifier: request.verifier,
    },
    fetchImpl,
    "exchange",
  );
}

export async function refreshYoutubeAccessToken(
  client: YoutubeOAuthClient,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<YoutubeRefreshResult> {
  const next = await tokenRequest(client, { grant_type: "refresh_token", refresh_token: refreshToken }, fetchImpl, "refresh");
  return { ...next, refreshToken: next.refreshToken || refreshToken };
}

async function tokenRequest(
  client: YoutubeOAuthClient,
  fields: Record<string, string>,
  fetchImpl: typeof fetch,
  purpose: "exchange" | "refresh",
): Promise<YoutubeRefreshResult> {
  const body = new URLSearchParams({ client_id: client.clientId.trim(), ...fields });
  const secret = client.clientSecret.trim();
  if (secret) body.set("client_secret", secret);
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
  });
  const json = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !json.access_token) {
    if (purpose === "refresh") throw refreshFailure(json);
    throw new Error(json.error === "invalid_client" ? "Google rejected the client ID or secret." : "Google did not finish the YouTube login.");
  }
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? "",
    expiresIn: json.expires_in ?? 3600,
    scope: json.scope ?? (purpose === "exchange" ? YOUTUBE_OAUTH_SCOPE : ""),
  };
}

function refreshFailure(json: { error?: string; error_description?: string }): YoutubeAuthError {
  const error = json.error ?? "";
  const description = json.error_description ?? "";
  if (error === "invalid_client" || error === "unauthorized_client" || error === "deleted_client") {
    return new YoutubeAuthError("client");
  }
  if (error === "invalid_scope" || /insufficient authentication scopes/i.test(description)) {
    return new YoutubeAuthError("scope");
  }
  return new YoutubeAuthError("revoked");
}
