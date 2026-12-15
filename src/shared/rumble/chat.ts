/**
 * Rumble poll items as unified-feed chat lines. Rumble messages carry no id
 * of their own, so a line's id is a hash of who said what, and when — stable
 * across polls, which is what lets the poller (and the chat bus) drop the
 * repeats a most-recent-50 window would otherwise resend every cycle.
 */

import { colorForName } from "../emote-url";
import type { ChatBadge, ChatMessage } from "../types";
import type { RumbleChatItem, RumbleRantItem } from "./api";

/** Small stable hash for message identity. Not cryptographic — it only has to be steady. */
export function rumbleLineId(key: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `rumble-${hash.toString(16).padStart(8, "0")}`;
}

export function rumbleChatKey(item: Pick<RumbleChatItem, "username" | "createdOn" | "text">): string {
  return `${item.username.toLowerCase()}|${item.createdOn}|${item.text}`;
}

export function rumbleRantKey(item: RumbleRantItem): string {
  return `${item.username.toLowerCase()}|${item.createdOn}|${item.amountCents}|${item.text}`;
}

function badgesFor(item: RumbleChatItem): ChatBadge[] {
  return item.badges.map((badge) => ({ kind: "other" as const, label: badge }));
}

export function rumbleChatMessage(item: RumbleChatItem, channel: string): ChatMessage {
  return {
    id: rumbleLineId(rumbleChatKey(item)),
    platform: "rumble",
    channel,
    username: item.username,
    displayName: item.username,
    color: colorForName(item.username),
    badges: badgesFor(item),
    segments: [{ type: "text", text: item.text }],
    plainText: item.text,
    timestamp: item.at,
    kind: "chat",
  };
}

/** A rant is a paid message: it renders like a Super Chat and carries its dollar amount. */
export function rumbleRantMessage(item: RumbleRantItem, channel: string): ChatMessage {
  return {
    ...rumbleChatMessage(item, channel),
    id: rumbleLineId(rumbleRantKey(item)),
    kind: "superchat",
    amount: `$${(item.amountCents / 100).toFixed(2)}`,
  };
}
