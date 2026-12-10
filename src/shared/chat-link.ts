/**
 * Links in the desk chat. The overlay chat does not use this.
 * Broadcaster and moderator is the minimum: the app does not read Twitch's
 * "who can post links" setting, so VIP and subscriber links stay plain text.
 */

export interface ChatLinkBadge {
  kind: string;
}

const LINK_ROLES = new Set(["broadcaster", "owner", "mod"]);
const URL_RE = /https?:\/\/[^\s<>"']+/gi;
const MAX_URL = 2000;

export function chatLinksOpenable(message: { platform: string; badges: readonly ChatLinkBadge[] }): boolean {
  if (message.platform !== "twitch") return false;
  return message.badges.some((badge) => LINK_ROLES.has(badge.kind));
}

export type ChatTextPiece = { type: "text"; text: string } | { type: "link"; text: string; href: string };

/** Split one text run. A piece that is not http or https stays text, including its original characters. */
export function splitChatLinks(text: string): ChatTextPiece[] {
  const pieces: ChatTextPiece[] = [];
  let cursor = 0;
  for (const match of text.matchAll(URL_RE)) {
    const start = match.index ?? 0;
    if (start < cursor) continue;
    const raw = match[0] ?? "";
    const shown = trimUrlTail(raw);
    const href = publicHttpUrl(shown);
    if (!href) continue;
    if (start > cursor) pieces.push({ type: "text", text: text.slice(cursor, start) });
    pieces.push({ type: "link", text: shown, href });
    cursor = start + shown.length;
  }
  if (cursor < text.length) pieces.push({ type: "text", text: text.slice(cursor) });
  if (pieces.length === 0) pieces.push({ type: "text", text });
  return pieces;
}

/** http and https only. A username or password in the URL is refused. */
export function publicHttpUrl(value: string): string | null {
  if (!value || value.length > MAX_URL) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (!url.hostname) return null;
  return url.href;
}

export function assertPublicHttpUrl(value: string): string {
  const href = publicHttpUrl(value);
  if (!href) throw new Error("That link cannot be opened.");
  return href;
}

function trimUrlTail(raw: string): string {
  let text = raw;
  while (text.length > 0) {
    const last = text[text.length - 1] ?? "";
    if (last === ")" || last === "]") {
      const open = last === ")" ? "(" : "[";
      if (count(text, last) <= count(text, open)) break;
      text = text.slice(0, -1);
      continue;
    }
    if (!/[.,!?;:'"]/.test(last)) break;
    text = text.slice(0, -1);
  }
  return text;
}

function count(text: string, char: string): number {
  let total = 0;
  for (const item of text) if (item === char) total += 1;
  return total;
}
