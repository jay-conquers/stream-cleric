import { YOUTUBE_OAUTH_SCOPE } from "./youtube-oauth.ts";

/** The Google client ID and secret live on Accounts & connections, in the YouTube card. */
export const YOUTUBE_GOOGLE_CLIENT_WHERE = "Settings → Accounts & connections, under YouTube";

export const YOUTUBE_CLIENT_MISSING = `Add a Google client ID in ${YOUTUBE_GOOGLE_CLIENT_WHERE}.`;

/** Why the chat box cannot post yet. The YouTube card is where the account connects. */
export type YoutubeSendGap = "client" | "account" | "permission";

export interface YoutubeSendStatus {
  canSend: boolean;
  hint: string;
  gap: YoutubeSendGap | null;
}

/**
 * The chat box can post only after a Google client exists and an account has
 * accepted the YouTube permission this app requests. Reading chat through the
 * page does not need either.
 */
export function youtubeSendStatus(input: { clientId: string; account: string | null; scopes: readonly string[] }): YoutubeSendStatus {
  const scopeOk = input.scopes.length === 0 || input.scopes.some((scope) => scope === YOUTUBE_OAUTH_SCOPE || scope.includes("youtube.force-ssl"));
  if (!input.account) {
    if (!input.clientId.trim()) {
      return {
        canSend: false,
        gap: "client",
        hint: `YouTube can’t send chat yet. The check stays as you left it, and messages skip YouTube until then. Reading chat still works: put the channel ID in Settings → Accounts & connections. To send, add a Google client in ${YOUTUBE_GOOGLE_CLIENT_WHERE}, then choose Connect channel account on that YouTube card.`,
      };
    }
    return {
      canSend: false,
      gap: "account",
      hint: "YouTube can’t send chat yet. The check stays as you left it. Connect the channel account under Settings → Accounts & connections, on the YouTube card. Reading chat does not need that login. The channel ID is in Settings → Accounts & connections.",
    };
  }
  if (!scopeOk) {
    return {
      canSend: false,
      gap: "permission",
      hint: "This YouTube login can’t post yet. The check stays as you left it, and messages skip YouTube until you connect the channel account again under Settings → Accounts & connections, on the YouTube card. Reading chat keeps working. The channel ID is in Settings → Accounts & connections.",
    };
  }
  return { canSend: true, hint: "", gap: null };
}
