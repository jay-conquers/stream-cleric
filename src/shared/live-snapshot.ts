/**
 * Live values a widget can show.
 * The desk fills a snapshot from data it already has. See src/shared/live-feed.ts.
 * docs/design/live-data-and-fonts.md
 */

import { scrubPublicText } from "./event-frame";

export const LIVE_STALE_MS = 3 * 60 * 1000;
export const LIVE_FALLBACK_MAX = 80;
export const LIVE_COUNT_MAX = 1_000_000_000;

const PLATFORMS = ["twitch", "youtube", "kick", "rumble"] as const;
export type LivePlatform = (typeof PLATFORMS)[number];

/**
 * Keys a placeholder may name. `youtube.game` and `kick.followers`
 * stay absent. `twitch.subs` and `youtube.members` are written only
 * after an allowed hourly read.
 */
export const LIVE_VALUE_KEYS = [
  "twitch.live",
  "twitch.title",
  "twitch.game",
  "twitch.viewers",
  "twitch.uptime",
  "twitch.followers",
  "twitch.latestFollower",
  "twitch.latestSub",
  "twitch.subs",
  "twitch.latestCheer",
  "twitch.latestCheerAmount",
  "twitch.topCheerer",
  "twitch.topCheerAmount",
  "twitch.latestRaid",
  "twitch.latestRaidViewers",
  "youtube.live",
  "youtube.title",
  "youtube.game",
  "youtube.viewers",
  "youtube.uptime",
  "youtube.subscribers",
  "youtube.members",
  "youtube.latestMember",
  "youtube.latestSuperChat",
  "youtube.latestSuperChatAmount",
  "kick.live",
  "kick.title",
  "kick.game",
  "kick.viewers",
  "kick.uptime",
  "kick.followers",
  "kick.latestSub",
  "rumble.live",
  "rumble.title",
  "rumble.game",
  "rumble.viewers",
  "rumble.uptime",
  "rumble.followers",
  "rumble.latestFollower",
  "rumble.latestSub",
  "rumble.latestRant",
  "rumble.latestRantAmount",
  "obs.scene",
  "obs.streaming",
  "obs.recording",
  "soundtimers.track",
  "latestTip",
  "latestTipAmount",
  "live",
  "title",
  "game",
  "viewers",
  "uptime",
] as const;

export type LiveValueKey = (typeof LIVE_VALUE_KEYS)[number];

/** English labels for the Ask page. The stored key stays the same. */
export const LIVE_VALUE_LABELS: Record<LiveValueKey, string> = {
  "twitch.live": "Twitch is live",
  "twitch.title": "Twitch stream title",
  "twitch.game": "What you're playing on Twitch",
  "twitch.viewers": "Twitch viewers",
  "twitch.uptime": "How long you've been live on Twitch",
  "twitch.followers": "Twitch followers",
  "twitch.latestFollower": "Who just followed on Twitch",
  "twitch.latestSub": "Who just subscribed on Twitch",
  "twitch.subs": "Twitch subscribers",
  "twitch.latestCheer": "Latest cheer on Twitch",
  "twitch.latestCheerAmount": "Latest cheer amount on Twitch",
  "twitch.topCheerer": "Top cheerer on Twitch",
  "twitch.topCheerAmount": "Top cheer amount on Twitch",
  "twitch.latestRaid": "Latest raid on Twitch",
  "twitch.latestRaidViewers": "Latest raid viewers on Twitch",
  "youtube.live": "YouTube is live",
  "youtube.title": "YouTube stream title",
  "youtube.game": "What you're playing on YouTube",
  "youtube.viewers": "YouTube viewers",
  "youtube.uptime": "How long you've been live on YouTube",
  "youtube.subscribers": "YouTube subscribers",
  "youtube.members": "YouTube members",
  "youtube.latestMember": "Who just became a member",
  "youtube.latestSuperChat": "Latest Super Chat",
  "youtube.latestSuperChatAmount": "Latest Super Chat amount",
  "kick.live": "Kick is live",
  "kick.title": "Kick stream title",
  "kick.game": "What you're playing on Kick",
  "kick.viewers": "Kick viewers",
  "kick.uptime": "How long you've been live on Kick",
  "kick.followers": "Kick followers",
  "kick.latestSub": "Who just subscribed on Kick",
  "rumble.live": "Rumble is live",
  "rumble.title": "Rumble stream title",
  "rumble.game": "What you're playing on Rumble",
  "rumble.viewers": "Rumble viewers",
  "rumble.uptime": "How long you've been live on Rumble",
  "rumble.followers": "Rumble followers",
  "rumble.latestFollower": "Who just followed on Rumble",
  "rumble.latestSub": "Who just subscribed on Rumble",
  "rumble.latestRant": "Latest Rant",
  "rumble.latestRantAmount": "Latest Rant amount",
  "obs.scene": "OBS scene",
  "obs.streaming": "OBS is streaming",
  "obs.recording": "OBS is recording",
  "soundtimers.track": "Sound timer track",
  "latestTip": "Latest tip",
  "latestTipAmount": "Latest tip amount",
  "live": "You're live",
  "title": "Stream title",
  "game": "What you're playing",
  "viewers": "Viewers",
  "uptime": "How long you've been live",
};

export function liveValueLabel(key: LiveValueKey): string {
  return LIVE_VALUE_LABELS[key];
}

const KEY_SET = new Set<string>(LIVE_VALUE_KEYS);

/** Present in the inventory, and left absent until a later phase fills them. */
const UNFILLED_KEYS = new Set<LiveValueKey>(["youtube.game", "kick.followers"]);

const COMBINED_KEYS = ["live", "title", "game", "viewers", "uptime"] as const;

const NAME_MAX = 40;
const TITLE_MAX = 80;
const CLOCK_MAX = 40;

export interface PlatformReading {
  live: boolean;
  /**
   * False means this reading does not know whether the channel is live.
   * The live flag, viewers, and uptime stay absent. Title, category, and names still apply.
   * Omitted means the live flag is known.
   */
  liveKnown?: boolean;
  title?: string;
  game?: string;
  viewers?: number;
  uptime?: string;
  followers?: number;
  /** Paid subscriber total. Absent until an allowed read. Zero is a real zero. */
  subs?: number;
  latestFollower?: string;
  latestSub?: string;
  latestCheer?: string;
  latestCheerAmount?: string;
  topCheerer?: string;
  topCheerAmount?: string;
  latestRaid?: string;
  latestRaidViewers?: number;
}

export interface YoutubeReading {
  live: boolean;
  /**
   * False keeps the live flag, viewers, and uptime absent.
   * Title still applies when `retainTitle` is set. Omitted means the flag is known.
   */
  liveKnown?: boolean;
  /** Keep the title after a viewers poll goes stale. An offline read clears this. */
  retainTitle?: boolean;
  title?: string;
  viewers?: number;
  uptime?: string;
  subscribers?: number;
  /** Channel member total. Absent until an allowed read. Zero is a real zero. */
  members?: number;
  latestMember?: string;
  latestSuperChat?: string;
  latestSuperChatAmount?: string;
}

export interface KickReading {
  live: boolean;
  /** False keeps the live flag, viewers, and uptime absent. Title and category still apply. */
  liveKnown?: boolean;
  title?: string;
  game?: string;
  viewers?: number;
  uptime?: string;
  latestSub?: string;
}

export interface RumbleReading {
  live: boolean;
  /** False keeps the live flag, viewers, and uptime absent. Title and category still apply. */
  liveKnown?: boolean;
  title?: string;
  game?: string;
  viewers?: number;
  uptime?: string;
  followers?: number;
  latestFollower?: string;
  latestSub?: string;
  latestRant?: string;
  latestRantAmount?: string;
}

export interface ObsReading {
  scene?: string;
  streaming?: boolean;
  recording?: boolean;
}

export interface LiveSnapshotDraft {
  twitch?: PlatformReading;
  youtube?: YoutubeReading;
  kick?: KickReading;
  rumble?: RumbleReading;
  obs?: ObsReading;
  /**
   * Omitted means Sound Timers has not reported.
   * "" means a report arrived and nothing is playing.
   */
  soundtimersTrack?: string;
  latestTip?: string;
  latestTipAmount?: string;
  primaryPlatform?: LivePlatform;
  polledAt?: Partial<Record<LivePlatform, number>>;
}

export interface LiveSnapshot {
  /** Missing key means absent. "" is a known empty string, used for the track. */
  values: Partial<Record<LiveValueKey, string>>;
  polledAt: Partial<Record<LivePlatform, number>>;
  primaryPlatform: LivePlatform;
}

export function isLiveValueKey(value: string): value is LiveValueKey {
  return KEY_SET.has(value);
}

export function emptyLiveSnapshot(primaryPlatform: LivePlatform = "twitch"): LiveSnapshot {
  return { values: {}, polledAt: {}, primaryPlatform };
}

/** A copy of the strings a widget is allowed to see. No poll time and no platform choice. */
export function readLiveValues(snapshot: LiveSnapshot): Partial<Record<LiveValueKey, string>> {
  return { ...snapshot.values };
}

export function buildLiveSnapshot(draft: LiveSnapshotDraft): LiveSnapshot {
  const snapshot = emptyLiveSnapshot(primaryOf(draft.primaryPlatform));
  if (draft.twitch) fillTwitch(snapshot.values, draft.twitch);
  if (draft.youtube) fillYoutube(snapshot.values, draft.youtube);
  if (draft.kick) fillKick(snapshot.values, draft.kick);
  if (draft.rumble) fillRumble(snapshot.values, draft.rumble);
  if (draft.obs) fillObs(snapshot.values, draft.obs);
  if (draft.soundtimersTrack !== undefined) {
    const track = draft.soundtimersTrack === "" ? "" : textValue(draft.soundtimersTrack, NAME_MAX);
    if (track !== undefined) snapshot.values["soundtimers.track"] = track;
  }
  putText(snapshot.values, "latestTip", draft.latestTip, NAME_MAX);
  putText(snapshot.values, "latestTipAmount", draft.latestTipAmount, NAME_MAX);
  if (draft.polledAt) {
    for (const platform of PLATFORMS) {
      const at = draft.polledAt[platform];
      if (typeof at === "number" && Number.isFinite(at)) snapshot.polledAt[platform] = at;
    }
  }
  return recompute(snapshot);
}

/** Drop every key for one platform. Combined values are computed again. */
export function forgetPlatform(snapshot: LiveSnapshot, platform: LivePlatform): LiveSnapshot {
  const next = clone(snapshot);
  const prefix = `${platform}.`;
  for (const key of LIVE_VALUE_KEYS) {
    if (key.startsWith(prefix)) delete next.values[key];
  }
  delete next.polledAt[platform];
  return recompute(next);
}

/**
 * A failed poll keeps title and category.
 * Viewers, uptime, live, and the Twitch follower total become absent once
 * the last success is three minutes old. Subscriber and member counts are
 * not part of this clock.
 */
export function noteFailedPoll(snapshot: LiveSnapshot, platform: LivePlatform, now: number): LiveSnapshot {
  const at = snapshot.polledAt[platform];
  if (at === undefined || !Number.isFinite(now) || now - at < LIVE_STALE_MS) return snapshot;
  const next = clone(snapshot);
  delete next.values[`${platform}.live`];
  delete next.values[`${platform}.viewers`];
  delete next.values[`${platform}.uptime`];
  if (platform === "twitch") delete next.values["twitch.followers"];
  if (platform === "rumble") delete next.values["rumble.followers"];
  return recompute(next);
}

/**
 * Replace placeholders in a streamer's template. The layout stores the
 * template. The label setter still caps that template at 200 characters,
 * and the goal label at 80, before this runs.
 */
export function applyLiveTemplate(template: string, snapshot: LiveSnapshot): string {
  let out = "";
  let i = 0;
  while (i < template.length) {
    const ch = template[i];
    if (ch === "\\" && (template[i + 1] === "{" || template[i + 1] === "}")) {
      out += template[i + 1];
      i += 2;
      continue;
    }
    if (ch !== "{") {
      out += ch;
      i += 1;
      continue;
    }
    const end = template.indexOf("}", i + 1);
    if (end < 0) {
      out += template.slice(i);
      break;
    }
    const raw = template.slice(i, end + 1);
    const inner = template.slice(i + 1, end);
    out += resolvePlaceholder(inner, snapshot) ?? raw;
    i = end + 1;
  }
  return out;
}

function resolvePlaceholder(inner: string, snapshot: LiveSnapshot): string | undefined {
  const pipes = countChar(inner, "|");
  if (pipes > 1 || inner.includes("{") || inner.includes("\n") || inner.includes("\r")) return undefined;
  const splitAt = inner.indexOf("|");
  const key = splitAt < 0 ? inner : inner.slice(0, splitAt);
  const fallback = splitAt < 0 ? "" : inner.slice(splitAt + 1);
  if ([...fallback].length > LIVE_FALLBACK_MAX) return undefined;
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)?$/.test(key)) return undefined;
  if (!isLiveValueKey(key)) return fallback;
  const value = snapshot.values[key];
  if (value === undefined) return fallback;
  return value;
}

function fillTwitch(values: LiveSnapshot["values"], reading: PlatformReading): void {
  const known = reading.liveKnown !== false;
  if (known) putFlag(values, "twitch.live", reading.live);
  putText(values, "twitch.title", reading.title, TITLE_MAX);
  putText(values, "twitch.game", reading.game, TITLE_MAX);
  if (known && reading.live) {
    putCount(values, "twitch.viewers", reading.viewers);
    putText(values, "twitch.uptime", reading.uptime, CLOCK_MAX);
  }
  putCount(values, "twitch.followers", reading.followers);
  putCount(values, "twitch.subs", reading.subs);
  putText(values, "twitch.latestFollower", reading.latestFollower, NAME_MAX);
  putText(values, "twitch.latestSub", reading.latestSub, NAME_MAX);
  putText(values, "twitch.latestCheer", reading.latestCheer, NAME_MAX);
  putText(values, "twitch.latestCheerAmount", reading.latestCheerAmount, NAME_MAX);
  putText(values, "twitch.topCheerer", reading.topCheerer, NAME_MAX);
  putText(values, "twitch.topCheerAmount", reading.topCheerAmount, NAME_MAX);
  putText(values, "twitch.latestRaid", reading.latestRaid, NAME_MAX);
  putCount(values, "twitch.latestRaidViewers", reading.latestRaidViewers);
}

function fillYoutube(values: LiveSnapshot["values"], reading: YoutubeReading): void {
  const known = reading.liveKnown !== false;
  if (known) putFlag(values, "youtube.live", reading.live);
  if (reading.retainTitle || (known && reading.live)) putText(values, "youtube.title", reading.title, TITLE_MAX);
  if (known && reading.live) {
    putCount(values, "youtube.viewers", reading.viewers);
    putText(values, "youtube.uptime", reading.uptime, CLOCK_MAX);
  }
  putCount(values, "youtube.subscribers", reading.subscribers);
  putCount(values, "youtube.members", reading.members);
  putText(values, "youtube.latestMember", reading.latestMember, NAME_MAX);
  putText(values, "youtube.latestSuperChat", reading.latestSuperChat, NAME_MAX);
  putText(values, "youtube.latestSuperChatAmount", reading.latestSuperChatAmount, NAME_MAX);
}

function fillKick(values: LiveSnapshot["values"], reading: KickReading): void {
  const known = reading.liveKnown !== false;
  if (known) putFlag(values, "kick.live", reading.live);
  putText(values, "kick.title", reading.title, TITLE_MAX);
  putText(values, "kick.game", reading.game, TITLE_MAX);
  if (known && reading.live) {
    putCount(values, "kick.viewers", reading.viewers);
    putText(values, "kick.uptime", reading.uptime, CLOCK_MAX);
  }
  putText(values, "kick.latestSub", reading.latestSub, NAME_MAX);
}

function fillRumble(values: LiveSnapshot["values"], reading: RumbleReading): void {
  const known = reading.liveKnown !== false;
  if (known) putFlag(values, "rumble.live", reading.live);
  putText(values, "rumble.title", reading.title, TITLE_MAX);
  putText(values, "rumble.game", reading.game, TITLE_MAX);
  if (known && reading.live) {
    putCount(values, "rumble.viewers", reading.viewers);
    putText(values, "rumble.uptime", reading.uptime, CLOCK_MAX);
  }
  putCount(values, "rumble.followers", reading.followers);
  putText(values, "rumble.latestFollower", reading.latestFollower, NAME_MAX);
  putText(values, "rumble.latestSub", reading.latestSub, NAME_MAX);
  putText(values, "rumble.latestRant", reading.latestRant, NAME_MAX);
  putText(values, "rumble.latestRantAmount", reading.latestRantAmount, NAME_MAX);
}

function fillObs(values: LiveSnapshot["values"], reading: ObsReading): void {
  putText(values, "obs.scene", reading.scene, TITLE_MAX);
  if (reading.streaming !== undefined) putFlag(values, "obs.streaming", reading.streaming);
  if (reading.recording !== undefined) putFlag(values, "obs.recording", reading.recording);
}

function recompute(snapshot: LiveSnapshot): LiveSnapshot {
  for (const key of COMBINED_KEYS) delete snapshot.values[key];
  const answered = PLATFORMS.filter((platform) => {
    const flag = snapshot.values[`${platform}.live`];
    return flag === "true" || flag === "false";
  });
  if (answered.length > 0) {
    snapshot.values.live = answered.some((platform) => snapshot.values[`${platform}.live`] === "true") ? "true" : "false";
  }
  const source = combinedSource(snapshot);
  if (source) {
    copyCombined(snapshot.values, "title", snapshot.values[`${source}.title`]);
    copyCombined(snapshot.values, "game", source === "youtube" ? undefined : snapshot.values[`${source}.game`]);
    copyCombined(snapshot.values, "viewers", snapshot.values[`${source}.viewers`]);
    copyCombined(snapshot.values, "uptime", snapshot.values[`${source}.uptime`]);
  }
  for (const key of UNFILLED_KEYS) delete snapshot.values[key];
  return snapshot;
}

function combinedSource(snapshot: LiveSnapshot): LivePlatform | undefined {
  const live = PLATFORMS.filter((platform) => snapshot.values[`${platform}.live`] === "true");
  if (live.length === 0) return undefined;
  if (live.length === 1) return live[0];
  if (live.includes(snapshot.primaryPlatform)) return snapshot.primaryPlatform;
  return undefined;
}

function copyCombined(values: LiveSnapshot["values"], key: "title" | "game" | "viewers" | "uptime", value: string | undefined): void {
  if (value) values[key] = value;
}

function putFlag(values: LiveSnapshot["values"], key: LiveValueKey, live: boolean): void {
  if (UNFILLED_KEYS.has(key)) return;
  values[key] = live ? "true" : "false";
}

function putText(values: LiveSnapshot["values"], key: LiveValueKey, value: string | undefined, max: number): void {
  if (UNFILLED_KEYS.has(key)) return;
  const text = textValue(value, max);
  if (text !== undefined) values[key] = text;
}

function putCount(values: LiveSnapshot["values"], key: LiveValueKey, value: number | undefined): void {
  if (UNFILLED_KEYS.has(key) || value === undefined) return;
  if (!Number.isInteger(value) || value < 0 || value > LIVE_COUNT_MAX) return;
  values[key] = String(value);
}

function textValue(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined;
  const scrubbed = scrubPublicText(value, max);
  return scrubbed ? scrubbed : undefined;
}

function primaryOf(value: LivePlatform | undefined): LivePlatform {
  return value === "youtube" || value === "kick" || value === "rumble" ? value : "twitch";
}

function clone(snapshot: LiveSnapshot): LiveSnapshot {
  return {
    values: { ...snapshot.values },
    polledAt: { ...snapshot.polledAt },
    primaryPlatform: snapshot.primaryPlatform,
  };
}

function countChar(value: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < value.length; i += 1) if (value[i] === ch) n += 1;
  return n;
}
