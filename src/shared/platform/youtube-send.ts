import { YOUTUBE_OAUTH_SCOPE } from "./youtube-oauth.ts";

/** The Google client ID and secret live on Accounts, in the YouTube block. */
export const YOUTUBE_GOOGLE_CLIENT_WHERE = "Settings → Accounts, under YouTube";

export const YOUTUBE_CLIENT_MISSING = `Add a Google client ID in ${YOUTUBE_GOOGLE_CLIENT_WHERE}.`;

/** Why the chat box cannot post yet. The Bot page is only the connect step. */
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
        hint: `YouTube can’t send chat yet. The check stays as you left it, and messages skip YouTube until then. Reading chat still works: put the channel ID in Settings → Accounts. To send, add a Google client in ${YOUTUBE_GOOGLE_CLIENT_WHERE}, then connect the account on the Bot page.`,
      };
    }
    return {
      canSend: false,
      gap: "account",
      hint: "YouTube can’t send chat yet. The check stays as you left it. Connect the account on the Bot page. Reading chat does not need that login. The channel ID is in Settings → Accounts.",
    };
  }
  if (!scopeOk) {
    return {
      canSend: false,
      gap: "permission",
      hint: "This YouTube login can’t post yet. The check stays as you left it, and messages skip YouTube until you connect the account again on the Bot page. Reading chat keeps working. The channel ID is in Settings → Accounts.",
    };
  }
  return { canSend: true, hint: "", gap: null };
}
