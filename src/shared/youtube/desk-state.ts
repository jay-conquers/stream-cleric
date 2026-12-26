/** Google login progress for the chat box. The desk owns the session; this is only the shape. */
export interface YoutubeDeskState {
  connected: boolean;
  account: string | null;
  channelId: string | null;
  /** Scopes recorded for this login. Empty means the login did not store them. */
  scopes: string[];
  status: string;
  login: { verificationUri: string; expiresAt: number } | null;
  /** Which connect button is waiting on the Google redirect. */
  purpose: "desk" | "bot" | "members" | "upload" | null;
  /** Set only when this saved login cannot be used until the streamer reconnects. */
  reconnect: { message: string } | null;
}
