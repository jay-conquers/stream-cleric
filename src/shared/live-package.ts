/**
 * What a package may read from the live snapshot.
 * The allow-list is here. The widget CSP stays `connect-src 'none'`
 * in src/shared/widget-sandbox.ts. This module does not grant a network
 * permission, and it does not start Allow for a count.
 * docs/design/live-data-and-fonts.md
 */

import { scrubPublicText } from "./event-frame";
import { isLiveValueKey, type LiveValueKey } from "./live-snapshot";
import { publicWidgetText } from "./widget-sandbox";

const CLASSIC = new Set(["events", "chat", "store", "audio"]);
const NAME_MAX = 40;
const TITLE_MAX = 80;

const TITLE_KEYS = new Set<LiveValueKey>([
  "twitch.title",
  "twitch.game",
  "youtube.title",
  "youtube.game",
  "kick.title",
  "kick.game",
  "rumble.title",
  "rumble.game",
  "obs.scene",
  "title",
  "game",
]);

/** Exact sentences. They are not folded into the other "Reads …" line. */
const COUNT_SENTENCE: Partial<Record<LiveValueKey, string>> = {
  "twitch.subs": "Reads the subscriber count",
  "youtube.members": "Reads the member count. The count stays unknown until you allow it in Settings.",
};

const READS: Record<LiveValueKey, string> = {
  "twitch.live": "whether Twitch is live",
  "twitch.title": "the Twitch title",
  "twitch.game": "the Twitch category",
  "twitch.viewers": "the Twitch viewer count",
  "twitch.uptime": "the Twitch uptime",
  "twitch.followers": "the Twitch follower count",
  "twitch.latestFollower": "the latest Twitch follower",
  "twitch.latestSub": "the latest Twitch sub",
  "twitch.subs": "",
  "twitch.latestCheer": "the latest cheer",
  "twitch.latestCheerAmount": "the latest cheer amount",
  "twitch.topCheerer": "the top cheerer",
  "twitch.topCheerAmount": "the top cheer amount",
  "twitch.latestRaid": "the latest raid",
  "twitch.latestRaidViewers": "the latest raid's viewer count",
  "youtube.live": "whether YouTube is live",
  "youtube.title": "the YouTube title",
  "youtube.game": "that YouTube has no category",
  "youtube.viewers": "the YouTube viewer count",
  "youtube.uptime": "the YouTube uptime",
  "youtube.subscribers": "the YouTube subscriber count",
  "youtube.members": "",
  "youtube.latestMember": "the latest YouTube member",
  "youtube.latestSuperChat": "the latest Super Chat",
  "youtube.latestSuperChatAmount": "the latest Super Chat amount",
  "kick.live": "whether Kick is live",
  "kick.title": "the Kick title",
  "kick.game": "the Kick category",
  "kick.viewers": "the Kick viewer count",
  "kick.uptime": "the Kick uptime",
  "kick.followers": "the Kick follower count",
  "kick.latestSub": "the latest Kick sub",
  "rumble.live": "whether Rumble is live",
  "rumble.title": "the Rumble title",
  "rumble.game": "the Rumble category",
  "rumble.viewers": "the Rumble viewer count",
  "rumble.uptime": "the Rumble uptime",
  "rumble.followers": "the Rumble follower count",
  "rumble.latestFollower": "the latest Rumble follower",
  "rumble.latestSub": "the latest Rumble sub",
  "rumble.latestRant": "the latest Rumble rant",
  "rumble.latestRantAmount": "the latest Rumble rant amount",
  "obs.scene": "the OBS scene",
  "obs.streaming": "whether OBS is streaming",
  "obs.recording": "whether OBS is recording",
  "soundtimers.track": "the Sound Timers track",
  "latestTip": "the latest tip",
  "latestTipAmount": "the latest tip amount",
  "live": "whether any channel is live",
  "title": "the combined title",
  "game": "the combined category",
  "viewers": "the combined viewer count",
  "uptime": "the combined uptime",
};

export interface LivePackageMessage {
  v: 1;
  type: "live";
  data: Record<string, string>;
}

/** `events`, `chat`, `store`, `audio`, or `live:` plus one inventory key. */
export function packagePermissionAllowed(token: string): boolean {
  return CLASSIC.has(token) || livePermissionKey(token) !== null;
}

export function livePermissionKey(token: string): LiveValueKey | null {
  if (!token.startsWith("live:")) return null;
  const key = token.slice("live:".length);
  return isLiveValueKey(key) ? key : null;
}

/**
 * The confirm screen. Classic tokens stay on the line they already had.
 * `live:` tokens become sentences. The raw token is not in the result.
 */
export function packagePermissionLines(permissions: readonly string[]): string[] {
  const classic = permissions.filter((item) => CLASSIC.has(item));
  const sentences = liveSentences(permissions);
  if (classic.length === 0 && sentences.length === 0) return ["none"];
  return classic.length > 0 ? [classic.join(", "), ...sentences] : sentences;
}

/**
 * Keys the package listed, and only those, as display strings.
 * Absent values are omitted. A package with no `live:` permission gets no message.
 * An empty `data` object is how a later message drops keys that logged out.
 */
export function livePackageMessage(
  permissions: readonly string[],
  values: Partial<Record<LiveValueKey, string>>,
): LivePackageMessage | null {
  const keys = listedKeys(permissions);
  if (keys.length === 0) return null;
  const data: Record<string, string> = Object.create(null);
  for (const key of keys) {
    const raw = values[key];
    if (typeof raw !== "string") continue;
    const shown = liveDisplay(key, raw);
    if (shown === undefined) continue;
    data[key] = shown;
  }
  return { v: 1, type: "live", data };
}

function listedKeys(permissions: readonly string[]): LiveValueKey[] {
  const keys: LiveValueKey[] = [];
  const seen = new Set<string>();
  for (const token of permissions) {
    const key = livePermissionKey(token);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

function liveSentences(permissions: readonly string[]): string[] {
  const phrases: string[] = [];
  const counts: string[] = [];
  for (const key of listedKeys(permissions)) {
    const count = COUNT_SENTENCE[key];
    if (count) {
      counts.push(count);
      continue;
    }
    phrases.push(READS[key]);
  }
  const lines: string[] = [];
  if (phrases.length > 0) lines.push(readsSentence(phrases));
  lines.push(...counts);
  return lines;
}

function readsSentence(phrases: string[]): string {
  if (phrases.length === 1) return `Reads ${phrases[0]}.`;
  const last = phrases[phrases.length - 1] ?? "";
  if (phrases.length === 2) return `Reads ${phrases[0]} and ${last}.`;
  return `Reads ${phrases.slice(0, -1).join(", ")}, and ${last}.`;
}

function liveDisplay(key: LiveValueKey, raw: string): string | undefined {
  if (key === "soundtimers.track" && raw === "") return "";
  const scrubbed = scrubPublicText(raw, TITLE_KEYS.has(key) ? TITLE_MAX : NAME_MAX);
  if (!scrubbed || publicWidgetText(scrubbed) !== scrubbed) return undefined;
  return scrubbed;
}
