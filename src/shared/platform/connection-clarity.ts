import { brand } from "../brand";

/**
 * The loopback page is served when the code arrives, before the token exchange
 * and the identity check. It must not claim the connection is finished.
 */
export const LOOPBACK_APPROVAL_MESSAGE = `Approval received — you can close this window; ${brand.displayName} is finishing the connection.`;

/** The channel slot verified and the bot slot is still empty. */
export const CHANNEL_SLOT_NOTE = "Channel connected. Bot account is still not connected — use Connect bot account.";

/** The bot slot verified and the channel slot is still empty. */
export const BOT_SLOT_NOTE = "Bot account connected. Channel account is still not connected — use Connect channel account.";

/**
 * The note shown when exactly one slot of a platform is connected.
 * Null when both are connected (nothing to nag about) or neither is.
 */
export function connectionSlotNote(channelConnected: boolean, botConnected: boolean): string | null {
  if (channelConnected === botConnected) return null;
  return channelConnected ? CHANNEL_SLOT_NOTE : BOT_SLOT_NOTE;
}

/** The in-app confirmation uses the name the identity check returned, never a bare "connected". */
export function connectedAsLabel(slot: "channel" | "bot", name: string | null): string {
  const label = slot === "channel" ? "Channel" : "Bot account";
  return `${label} connected as ${name?.trim() || "this account"}.`;
}
