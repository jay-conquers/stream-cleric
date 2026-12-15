/**
 * Turns facts the desk already has into a live snapshot.
 * Nothing here fetches, and nothing here starts a login.
 * docs/design/live-data-and-fonts.md
 */

import { eventSubNotificationEvent } from "./eventsub";
import {
  applyLiveTemplate,
  buildLiveSnapshot,
  emptyLiveSnapshot,
  LIVE_STALE_MS,
  type LivePlatform,
  type LiveSnapshot,
  type LiveSnapshotDraft,
  type LiveValueKey,
  type PlatformReading,
  type RumbleReading,
} from "./live-snapshot";
import { formatTimer } from "./overlay-widgets";
import type { StreamEvent } from "./stream-event";

export interface LiveFeed {
  draft: LiveSnapshotDraft;
  snapshot: LiveSnapshot;
  /** Largest cheer this Twitch stream, in bits. Not sent to widgets. */
  topBits: number;
}

export function emptyLiveFeed(primary: LivePlatform = "twitch"): LiveFeed {
  return { draft: { primaryPlatform: primary }, snapshot: emptyLiveSnapshot(primary), topBits: 0 };
}

/** A follow may refresh the follower total once. Further follows inside this window wait. */
export const FOLLOWER_REFRESH_MS = 15_000;

/** Channel subscriber count. Not the three-minute viewer clock. */
export const SUBSCRIBER_POLL_MS = 60 * 60 * 1000;

export function followerRefreshDue(lastAt: number | null, now: number): boolean {
  if (lastAt === null || !Number.isFinite(lastAt) || !Number.isFinite(now)) return true;
  return now - lastAt >= FOLLOWER_REFRESH_MS;
}

/** Null means a 403 already happened, so the hourly timer is not armed again. */
export function nextSubscriberWait(refused: boolean): number | null {
  return refused ? null : SUBSCRIBER_POLL_MS;
}

export type LiveFact =
  | {
      type: "twitch-poll";
      ok: true;
      now: number;
      title: string;
      game: string;
      live: boolean;
      viewers: number | null;
      startedAt: string | null;
      /** Omitted or null keeps the previous total. A number, including 0, replaces it. */
      followers?: number | null;
    }
  | { type: "twitch-poll"; ok: false; now: number }
  | { type: "twitch-followers"; count: number }
  | { type: "twitch-subs"; count: number }
  | { type: "twitch-subs"; clear: true }
  | { type: "twitch-logout" }
  | { type: "channel-update"; title: string; category: string }
  | {
      type: "kick-poll";
      ok: true;
      now: number;
      liveKnown: boolean;
      live: boolean;
      title: string;
      category: string;
      viewers: number | null;
      startedAt: string;
    }
  | { type: "kick-poll"; ok: false; now: number }
  | { type: "kick-logout" }
  | {
      type: "rumble-poll";
      ok: true;
      now: number;
      liveKnown: boolean;
      live: boolean;
      title: string;
      category: string;
      viewers: number | null;
      startedAt: string;
      /** Omitted or null keeps the previous total. A number, including 0, replaces it. */
      followers?: number | null;
    }
  | { type: "rumble-poll"; ok: false; now: number }
  | { type: "rumble-logout" }
  | { type: "youtube"; known: boolean; live: boolean; title: string; viewers: number | null; now: number }
  | {
      type: "youtube-viewers";
      ok: true;
      now: number;
      count: number | null;
      startedAt: string | null;
      ended: boolean;
    }
  | { type: "youtube-viewers"; ok: false; now: number }
  | { type: "youtube-subscribers"; count: number }
  | { type: "youtube-subscribers"; refused: true }
  | { type: "youtube-members"; count: number }
  | { type: "youtube-members"; clear: true }
  | { type: "youtube-logout" }
  | { type: "obs-scene"; scene: string }
  | { type: "obs-output"; streaming: boolean; recording: boolean }
  | { type: "obs-clear" }
  | { type: "track"; reported: boolean; name: string }
  | {
      type: "event";
      kind: string;
      platform: string;
      displayName: string;
      amountDisplay: string;
      amountMinor: number;
      count: number;
    }
  | { type: "primary"; platform: LivePlatform };

/** Title and category from a channel.update notification. Ids in the body are ignored. */
export function readChannelUpdate(body: unknown): { title: string; category: string } | null {
  const event = eventSubNotificationEvent(body);
  if (!event) return null;
  const title = typeof event.title === "string" ? event.title : null;
  const category = typeof event.category_name === "string" ? event.category_name : null;
  if (title === null && category === null) return null;
  return { title: title ?? "", category: category ?? "" };
}

/**
 * A stream event the overlay already scrubbed.
 * Only the display name, the amount text, and the count are kept.
 * The actor id and login are not copied.
 */
export function liveEventFact(event: Pick<StreamEvent, "kind" | "platform" | "actor" | "amount" | "count">): LiveFact {
  return {
    type: "event",
    kind: event.kind,
    platform: event.platform,
    displayName: event.actor.displayName,
    amountDisplay: event.amount?.display ?? "",
    amountMinor: event.amount?.minor ?? 0,
    count: event.count,
  };
}

export function applyLiveFact(feed: LiveFeed, fact: LiveFact): LiveFeed {
  switch (fact.type) {
    case "twitch-poll":
      return fact.ok ? twitchPoll(feed, fact) : failedPoll(feed, "twitch", fact.now);
    case "twitch-followers":
      return twitchFollowers(feed, fact.count);
    case "twitch-subs":
      return "clear" in fact
        ? optionalPlatformCount(feed, "twitch", "subs", { clear: true })
        : optionalPlatformCount(feed, "twitch", "subs", { count: fact.count });
    case "twitch-logout":
      return forget(feed, "twitch");
    case "channel-update":
      return channelUpdate(feed, fact);
    case "kick-poll":
      return fact.ok ? kickPoll(feed, fact) : failedPoll(feed, "kick", fact.now);
    case "kick-logout":
      return forget(feed, "kick");
    case "rumble-poll":
      return fact.ok ? rumblePoll(feed, fact) : failedPoll(feed, "rumble", fact.now);
    case "rumble-logout":
      return forget(feed, "rumble");
    case "youtube":
      return youtube(feed, fact);
    case "youtube-viewers":
      return fact.ok ? youtubeViewers(feed, fact) : failedYoutubeViewers(feed, fact.now);
    case "youtube-subscribers":
      return youtubeSubscribers(feed, fact);
    case "youtube-members":
      return "clear" in fact
        ? optionalPlatformCount(feed, "youtube", "members", { clear: true })
        : optionalPlatformCount(feed, "youtube", "members", { count: fact.count });
    case "youtube-logout":
      return forget(feed, "youtube");
    case "obs-scene":
      return obsScene(feed, fact.scene);
    case "obs-output":
      return obsOutput(feed, fact);
    case "obs-clear":
      return clearObs(feed);
    case "track":
      return track(feed, fact);
    case "event":
      return streamEvent(feed, fact);
    case "primary":
      return publish(feed, { ...cloneDraft(feed.draft), primaryPlatform: fact.platform }, feed.topBits);
    default:
      return feed;
  }
}

/** Substituted label and goal-label text, keyed by widget id. Other widgets are skipped. */
export function liveTextForWidgets(
  widgets: readonly { id: string; type: string; settings: Record<string, unknown> }[],
  snapshot: LiveSnapshot,
): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const widget of widgets) {
    if (widget.type === "builtin.label") {
      const text = typeof widget.settings.text === "string" ? widget.settings.text : "Label";
      labels[widget.id] = applyLiveTemplate(text, snapshot);
    } else if (widget.type === "builtin.goal") {
      const text = typeof widget.settings.label === "string" ? widget.settings.label : "";
      labels[widget.id] = applyLiveTemplate(text, snapshot);
    }
  }
  return labels;
}

/** The settings preview. Absent values use the fallback. No sample data is invented. */
export function previewLiveLine(template: string, values: Partial<Record<LiveValueKey, string>>): string {
  return applyLiveTemplate(template, { values, polledAt: {}, primaryPlatform: "twitch" });
}

export interface LiveInsertRow {
  key: LiveValueKey;
  label: string;
  /** False for the YouTube category row, which is listed and not inserted. */
  insert: boolean;
}

export const LIVE_INSERT_GROUPS: { label: string; rows: LiveInsertRow[] }[] = [
  {
    label: "Twitch",
    rows: [
      { key: "twitch.game", label: "Twitch category", insert: true },
      { key: "twitch.title", label: "Twitch title", insert: true },
      { key: "twitch.live", label: "Twitch is live", insert: true },
      { key: "twitch.viewers", label: "Twitch viewers", insert: true },
      { key: "twitch.uptime", label: "Twitch uptime", insert: true },
      { key: "twitch.followers", label: "Twitch followers", insert: true },
      { key: "twitch.latestFollower", label: "Latest Twitch follower", insert: true },
      { key: "twitch.latestSub", label: "Latest Twitch sub", insert: true },
      { key: "twitch.subs", label: "Twitch subscriber count", insert: true },
      { key: "twitch.latestCheer", label: "Latest cheer", insert: true },
      { key: "twitch.latestCheerAmount", label: "Latest cheer amount", insert: true },
      { key: "twitch.topCheerer", label: "Top cheerer", insert: true },
      { key: "twitch.topCheerAmount", label: "Top cheer amount", insert: true },
      { key: "twitch.latestRaid", label: "Latest raid", insert: true },
      { key: "twitch.latestRaidViewers", label: "Latest raid viewers", insert: true },
    ],
  },
  {
    label: "YouTube",
    rows: [
      { key: "youtube.title", label: "YouTube title", insert: true },
      { key: "youtube.live", label: "YouTube is live", insert: true },
      { key: "youtube.game", label: "YouTube has no category", insert: false },
      { key: "youtube.viewers", label: "YouTube viewers", insert: true },
      { key: "youtube.uptime", label: "YouTube uptime", insert: true },
      { key: "youtube.subscribers", label: "YouTube subscribers", insert: true },
      { key: "youtube.latestMember", label: "Latest YouTube member", insert: true },
      { key: "youtube.latestSuperChat", label: "Latest Super Chat", insert: true },
      { key: "youtube.latestSuperChatAmount", label: "Latest Super Chat amount", insert: true },
      { key: "youtube.members", label: "YouTube member count", insert: true },
    ],
  },
  {
    label: "Kick",
    rows: [
      { key: "kick.game", label: "Kick category", insert: true },
      { key: "kick.title", label: "Kick title", insert: true },
      { key: "kick.live", label: "Kick is live", insert: true },
      { key: "kick.viewers", label: "Kick viewers", insert: true },
      { key: "kick.uptime", label: "Kick uptime", insert: true },
      { key: "kick.latestSub", label: "Latest Kick sub", insert: true },
    ],
  },
  {
    label: "Rumble",
    rows: [
      { key: "rumble.game", label: "Rumble category", insert: true },
      { key: "rumble.title", label: "Rumble title", insert: true },
      { key: "rumble.live", label: "Rumble is live", insert: true },
      { key: "rumble.viewers", label: "Rumble viewers", insert: true },
      { key: "rumble.uptime", label: "Rumble uptime", insert: true },
      { key: "rumble.followers", label: "Rumble followers", insert: true },
      { key: "rumble.latestFollower", label: "Latest Rumble follower", insert: true },
      { key: "rumble.latestSub", label: "Latest Rumble sub", insert: true },
      { key: "rumble.latestRant", label: "Latest Rumble rant", insert: true },
      { key: "rumble.latestRantAmount", label: "Latest Rumble rant amount", insert: true },
    ],
  },
  {
    label: "OBS",
    rows: [
      { key: "obs.scene", label: "OBS scene", insert: true },
      { key: "obs.streaming", label: "OBS streaming", insert: true },
      { key: "obs.recording", label: "OBS recording", insert: true },
    ],
  },
  {
    label: "Sound timers",
    rows: [{ key: "soundtimers.track", label: "Sound timer", insert: true }],
  },
  {
    label: "Combined",
    rows: [
      { key: "game", label: "Combined category", insert: true },
      { key: "title", label: "Combined title", insert: true },
      { key: "live", label: "Combined live", insert: true },
      { key: "viewers", label: "Combined viewers", insert: true },
      { key: "uptime", label: "Combined uptime", insert: true },
      { key: "latestTip", label: "Latest tip", insert: true },
      { key: "latestTipAmount", label: "Latest tip amount", insert: true },
    ],
  },
];

/** Insert `{key|}` at the selection. The caret sits between the pipe and the closing brace. */
export function insertLivePlaceholder(
  text: string,
  key: string,
  start: number,
  end: number,
  max: number,
): { text: string; caret: number } | null {
  const row = LIVE_INSERT_GROUPS.flatMap((group) => group.rows).find((item) => item.key === key);
  if (!row?.insert) return null;
  const from = clampIndex(start, text.length);
  const to = Math.max(from, clampIndex(end, text.length));
  const token = `{${key}|}`;
  const next = text.slice(0, from) + token + text.slice(to);
  if ([...next].length > max) return null;
  return { text: next, caret: from + key.length + 2 };
}

function twitchPoll(feed: LiveFeed, fact: Extract<LiveFact, { type: "twitch-poll"; ok: true }>): LiveFeed {
  const draft = cloneDraft(feed.draft);
  const prev = draft.twitch;
  draft.twitch = {
    ...prev,
    live: fact.live,
    liveKnown: true,
    title: fact.title,
    game: fact.game,
    viewers: fact.live ? countOrUndefined(fact.viewers) : undefined,
    uptime: fact.live ? uptimeFrom(fact.startedAt, fact.now) : undefined,
    followers: typeof fact.followers === "number" ? countOrUndefined(fact.followers) : prev?.followers,
  };
  draft.polledAt = { ...draft.polledAt, twitch: fact.now };
  return publish(feed, draft, feed.topBits);
}

function kickPoll(feed: LiveFeed, fact: Extract<LiveFact, { type: "kick-poll"; ok: true }>): LiveFeed {
  if (!fact.liveKnown) return feed;
  const draft = cloneDraft(feed.draft);
  const prev = draft.kick;
  draft.kick = {
    ...prev,
    live: fact.live,
    liveKnown: true,
    title: fact.title,
    game: fact.category,
    viewers: fact.live ? countOrUndefined(fact.viewers) : undefined,
    uptime: fact.live ? uptimeFrom(fact.startedAt, fact.now) : undefined,
  };
  draft.polledAt = { ...draft.polledAt, kick: fact.now };
  return publish(feed, draft, feed.topBits);
}

function rumblePoll(feed: LiveFeed, fact: Extract<LiveFact, { type: "rumble-poll"; ok: true }>): LiveFeed {
  if (!fact.liveKnown) return feed;
  const draft = cloneDraft(feed.draft);
  const prev = draft.rumble;
  draft.rumble = {
    ...prev,
    live: fact.live,
    liveKnown: true,
    title: fact.title,
    game: fact.category,
    viewers: fact.live ? countOrUndefined(fact.viewers) : undefined,
    uptime: fact.live ? uptimeFrom(fact.startedAt, fact.now) : undefined,
    followers: typeof fact.followers === "number" ? countOrUndefined(fact.followers) : prev?.followers,
  };
  draft.polledAt = { ...draft.polledAt, rumble: fact.now };
  return publish(feed, draft, feed.topBits);
}

function failedPoll(feed: LiveFeed, platform: "twitch" | "kick" | "rumble", now: number): LiveFeed {
  const at = feed.draft.polledAt?.[platform];
  if (at === undefined || !Number.isFinite(now) || now - at < LIVE_STALE_MS) return feed;
  const draft = cloneDraft(feed.draft);
  if (platform === "twitch") {
    const prev = draft.twitch;
    if (!prev) return feed;
    draft.twitch = { ...prev, liveKnown: false, viewers: undefined, uptime: undefined, followers: undefined };
  } else if (platform === "kick") {
    const prev = draft.kick;
    if (!prev) return feed;
    draft.kick = { ...prev, liveKnown: false, viewers: undefined, uptime: undefined };
  } else {
    const prev = draft.rumble;
    if (!prev) return feed;
    draft.rumble = { ...prev, liveKnown: false, viewers: undefined, uptime: undefined, followers: undefined };
  }
  return publish(feed, draft, feed.topBits);
}

function channelUpdate(feed: LiveFeed, fact: Extract<LiveFact, { type: "channel-update" }>): LiveFeed {
  const draft = cloneDraft(feed.draft);
  const prev = draft.twitch;
  draft.twitch = {
    live: prev?.live ?? false,
    ...prev,
    liveKnown: prev ? prev.liveKnown : false,
    title: fact.title,
    game: fact.category,
  };
  return publish(feed, draft, feed.topBits);
}

function twitchFollowers(feed: LiveFeed, count: number): LiveFeed {
  const followers = countOrUndefined(count);
  if (followers === undefined) return feed;
  const draft = cloneDraft(feed.draft);
  const prev = draft.twitch;
  draft.twitch = {
    live: prev?.live ?? false,
    ...prev,
    liveKnown: prev ? prev.liveKnown : false,
    followers,
  };
  return publish(feed, draft, feed.topBits);
}

function youtube(feed: LiveFeed, fact: Extract<LiveFact, { type: "youtube" }>): LiveFeed {
  if (!fact.known) return feed;
  const draft = cloneDraft(feed.draft);
  const prev = draft.youtube;
  draft.youtube = {
    ...prev,
    live: fact.live,
    liveKnown: true,
    retainTitle: false,
    title: fact.title,
    viewers: fact.live ? prev?.viewers : undefined,
    uptime: fact.live ? prev?.uptime : undefined,
  };
  return publish(feed, draft, feed.topBits);
}

function youtubeViewers(feed: LiveFeed, fact: Extract<LiveFact, { type: "youtube-viewers"; ok: true }>): LiveFeed {
  const draft = cloneDraft(feed.draft);
  const prev = draft.youtube ?? { live: false, liveKnown: false };
  draft.polledAt = { ...draft.polledAt, youtube: fact.now };
  if (fact.ended) {
    draft.youtube = { ...prev, viewers: undefined, uptime: undefined };
    return publish(feed, draft, feed.topBits);
  }
  const count = countOrUndefined(fact.count);
  draft.youtube = {
    ...prev,
    liveKnown: prev.live ? true : prev.liveKnown,
    retainTitle: prev.live ? false : prev.retainTitle,
    viewers: count === undefined ? prev.viewers : count,
    uptime: fact.startedAt ? uptimeFrom(fact.startedAt, fact.now) ?? prev.uptime : prev.uptime,
  };
  return publish(feed, draft, feed.topBits);
}

function failedYoutubeViewers(feed: LiveFeed, now: number): LiveFeed {
  const at = feed.draft.polledAt?.youtube;
  if (at === undefined || !Number.isFinite(now) || now - at < LIVE_STALE_MS) return feed;
  const prev = feed.draft.youtube;
  if (!prev) return feed;
  const draft = cloneDraft(feed.draft);
  draft.youtube = {
    ...prev,
    liveKnown: false,
    retainTitle: Boolean(prev.title),
    viewers: undefined,
    uptime: undefined,
  };
  return publish(feed, draft, feed.topBits);
}

function optionalPlatformCount(
  feed: LiveFeed,
  platform: "twitch" | "youtube",
  field: "subs" | "members",
  fact: { count?: number; clear?: true },
): LiveFeed {
  const draft = cloneDraft(feed.draft);
  const prev = draft[platform];
  if (fact.clear) {
    if (!prev) return feed;
    draft[platform] = { ...prev, [field]: undefined };
    return publish(feed, draft, feed.topBits);
  }
  const count = countOrUndefined(fact.count ?? null);
  if (count === undefined) return feed;
  draft[platform] = { ...(prev ?? { live: false, liveKnown: false }), [field]: count };
  return publish(feed, draft, feed.topBits);
}

function youtubeSubscribers(feed: LiveFeed, fact: Extract<LiveFact, { type: "youtube-subscribers" }>): LiveFeed {
  const draft = cloneDraft(feed.draft);
  const prev = draft.youtube ?? { live: false, liveKnown: false };
  if ("refused" in fact) {
    draft.youtube = { ...prev, subscribers: undefined };
    return publish(feed, draft, feed.topBits);
  }
  const count = countOrUndefined(fact.count);
  if (count === undefined) return feed;
  draft.youtube = { ...prev, subscribers: count };
  return publish(feed, draft, feed.topBits);
}

function obsScene(feed: LiveFeed, scene: string): LiveFeed {
  if (!scene.trim()) return feed;
  const draft = cloneDraft(feed.draft);
  draft.obs = { ...draft.obs, scene };
  return publish(feed, draft, feed.topBits);
}

function obsOutput(feed: LiveFeed, fact: Extract<LiveFact, { type: "obs-output" }>): LiveFeed {
  const draft = cloneDraft(feed.draft);
  draft.obs = { ...draft.obs, streaming: fact.streaming, recording: fact.recording };
  return publish(feed, draft, feed.topBits);
}

function clearObs(feed: LiveFeed): LiveFeed {
  const draft = cloneDraft(feed.draft);
  delete draft.obs;
  return publish(feed, draft, feed.topBits);
}

function track(feed: LiveFeed, fact: Extract<LiveFact, { type: "track" }>): LiveFeed {
  const draft = cloneDraft(feed.draft);
  if (!fact.reported) delete draft.soundtimersTrack;
  else draft.soundtimersTrack = fact.name;
  return publish(feed, draft, feed.topBits);
}

function forget(feed: LiveFeed, platform: LivePlatform): LiveFeed {
  const draft = cloneDraft(feed.draft);
  delete draft[platform];
  if (draft.polledAt) {
    const polledAt = { ...draft.polledAt };
    delete polledAt[platform];
    draft.polledAt = polledAt;
  }
  return publish(feed, draft, platform === "twitch" ? 0 : feed.topBits);
}

function streamEvent(feed: LiveFeed, fact: Extract<LiveFact, { type: "event" }>): LiveFeed {
  if (fact.kind === "stream.online" && fact.platform === "twitch") {
    const draft = cloneDraft(feed.draft);
    const prev = draft.twitch;
    draft.twitch = {
      live: prev?.live ?? false,
      ...prev,
      liveKnown: prev ? prev.liveKnown : false,
      topCheerer: undefined,
      topCheerAmount: undefined,
    };
    return publish(feed, draft, 0);
  }
  const name = fact.displayName.trim();
  const draft = cloneDraft(feed.draft);
  let topBits = feed.topBits;
  if (fact.platform === "twitch" && (fact.kind === "follow" || fact.kind === "sub" || fact.kind === "resub" || fact.kind === "gift" || fact.kind === "cheer" || fact.kind === "raid")) {
    const prev = draft.twitch;
    const next: PlatformReading = {
      live: prev?.live ?? false,
      ...prev,
      liveKnown: prev ? prev.liveKnown : false,
    };
    if (fact.kind === "follow" && name) next.latestFollower = name;
    if ((fact.kind === "sub" || fact.kind === "resub" || fact.kind === "gift") && name) next.latestSub = name;
    if (fact.kind === "cheer") {
      if (name) next.latestCheer = name;
      if (fact.amountDisplay.trim()) next.latestCheerAmount = fact.amountDisplay;
      if (Number.isInteger(fact.amountMinor) && fact.amountMinor > topBits) {
        topBits = fact.amountMinor;
        if (name) next.topCheerer = name;
        if (fact.amountDisplay.trim()) next.topCheerAmount = fact.amountDisplay;
      }
    }
    if (fact.kind === "raid") {
      if (name) next.latestRaid = name;
      if (Number.isInteger(fact.count) && fact.count >= 0) next.latestRaidViewers = fact.count;
    }
    draft.twitch = next;
  } else if (fact.platform === "kick" && (fact.kind === "sub" || fact.kind === "resub" || fact.kind === "gift") && name) {
    const prev = draft.kick;
    draft.kick = {
      live: prev?.live ?? false,
      ...prev,
      liveKnown: prev ? prev.liveKnown : false,
      latestSub: name,
    };
  } else if (fact.platform === "rumble" && (fact.kind === "follow" || fact.kind === "sub" || fact.kind === "gift" || fact.kind === "rant")) {
    const prev = draft.rumble;
    const next: RumbleReading = {
      live: prev?.live ?? false,
      ...prev,
      liveKnown: prev ? prev.liveKnown : false,
    };
    if (fact.kind === "follow" && name) next.latestFollower = name;
    if ((fact.kind === "sub" || fact.kind === "gift") && name) next.latestSub = name;
    if (fact.kind === "rant") {
      if (name) next.latestRant = name;
      if (fact.amountDisplay.trim()) next.latestRantAmount = fact.amountDisplay;
    }
    draft.rumble = next;
  } else if (fact.platform === "youtube" && (fact.kind === "membership" || fact.kind === "gift-membership") && name) {
    const prev = draft.youtube;
    draft.youtube = {
      live: prev?.live ?? false,
      ...prev,
      liveKnown: prev ? prev.liveKnown : false,
      latestMember: name,
    };
  } else if (fact.platform === "youtube" && (fact.kind === "superchat" || fact.kind === "supersticker")) {
    const prev = draft.youtube;
    draft.youtube = {
      live: prev?.live ?? false,
      ...prev,
      liveKnown: prev ? prev.liveKnown : false,
      ...(name ? { latestSuperChat: name } : {}),
      ...(fact.amountDisplay.trim() ? { latestSuperChatAmount: fact.amountDisplay } : {}),
    };
  } else if (fact.kind === "tip") {
    if (name) draft.latestTip = name;
    if (fact.amountDisplay.trim()) draft.latestTipAmount = fact.amountDisplay;
  } else {
    return feed;
  }
  return publish(feed, draft, topBits);
}

function publish(feed: LiveFeed, draft: LiveSnapshotDraft, topBits: number): LiveFeed {
  return { ...feed, draft, snapshot: buildLiveSnapshot(draft), topBits };
}

function cloneDraft(draft: LiveSnapshotDraft): LiveSnapshotDraft {
  return structuredClone(draft);
}

function countOrUndefined(value: number | null): number | undefined {
  if (value === null || !Number.isInteger(value) || value < 0) return undefined;
  return value;
}

function uptimeFrom(startedAt: string | null, now: number): string | undefined {
  if (!startedAt) return undefined;
  const at = Date.parse(startedAt);
  if (!Number.isFinite(at) || !Number.isFinite(now)) return undefined;
  return formatTimer(Math.max(0, now - at));
}

function clampIndex(value: number, length: number): number {
  if (!Number.isFinite(value)) return length;
  return Math.max(0, Math.min(length, Math.floor(value)));
}
