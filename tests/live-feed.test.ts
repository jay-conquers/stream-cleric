import { describe, expect, it } from "vitest";
import { REQUIRED_SCOPES } from "../src/shared/scopes";
import { YOUTUBE_OAUTH_SCOPE } from "../src/shared/platform/youtube-oauth";
import {
  applyLiveFact,
  emptyLiveFeed,
  followerRefreshDue,
  FOLLOWER_REFRESH_MS,
  insertLivePlaceholder,
  LIVE_INSERT_GROUPS,
  liveEventFact,
  liveTextForWidgets,
  nextSubscriberWait,
  previewLiveLine,
  readChannelUpdate,
  SUBSCRIBER_POLL_MS,
} from "../src/shared/live-feed";
import { applyLiveTemplate, LIVE_STALE_MS } from "../src/shared/live-snapshot";
import type { StreamEvent } from "../src/shared/stream-event";

const NOW = Date.parse("2026-12-07T03:00:00.000Z");

function poll(patch: { live?: boolean; viewers?: number | null; game?: string; title?: string; startedAt?: string | null; now?: number } = {}) {
  return applyLiveFact(emptyLiveFeed(), {
    type: "twitch-poll",
    ok: true,
    now: patch.now ?? NOW,
    title: patch.title ?? "Night raid",
    game: patch.game ?? "Science & Technology",
    live: patch.live ?? true,
    viewers: patch.viewers === undefined ? 12 : patch.viewers,
    startedAt: patch.startedAt === undefined ? "2026-12-07T01:30:00.000Z" : patch.startedAt,
  });
}

describe("live feed", () => {
  it("shows a Helix category and viewer count, then keeps the category when the poll stops", () => {
    const live = poll();
    expect(applyLiveTemplate("{twitch.game|Offline}", live.snapshot)).toBe("Science & Technology");
    expect(applyLiveTemplate("{twitch.viewers|0}", live.snapshot)).toBe("12");
    expect(live.snapshot.values["twitch.uptime"]).toBe("1:30:00");
    expect(live.snapshot.values).not.toHaveProperty("twitch.followers");

    const early = applyLiveFact(live, { type: "twitch-poll", ok: false, now: NOW + 60_000 });
    expect(applyLiveTemplate("{twitch.viewers|0}", early.snapshot)).toBe("12");
    expect(applyLiveTemplate("{twitch.game|Offline}", early.snapshot)).toBe("Science & Technology");

    const stopped = applyLiveFact(live, { type: "twitch-poll", ok: false, now: NOW + LIVE_STALE_MS });
    expect(applyLiveTemplate("{twitch.viewers|0}", stopped.snapshot)).toBe("0");
    expect(applyLiveTemplate("{twitch.game|Offline}", stopped.snapshot)).toBe("Science & Technology");
    expect(stopped.snapshot.values).not.toHaveProperty("twitch.live");
    expect(stopped.snapshot.values).not.toHaveProperty("twitch.uptime");
    expect(stopped.snapshot.values).not.toHaveProperty("twitch.followers");
  });

  it("applies channel.update without waiting for the next poll and drops the user id", () => {
    const live = poll();
    const body = {
      metadata: { message_type: "notification", subscription_type: "channel.update" },
      payload: {
        event: {
          broadcaster_user_id: "42",
          broadcaster_user_login: "examplechannel",
          title: "Night",
          category_id: "509670",
          category_name: "Just Chatting",
        },
      },
    };
    const update = readChannelUpdate(body);
    expect(update).toEqual({ title: "Night", category: "Just Chatting" });
    const next = applyLiveFact(live, { type: "channel-update", title: update?.title ?? "", category: update?.category ?? "" });
    expect(next.snapshot.values["twitch.game"]).toBe("Just Chatting");
    expect(next.snapshot.values["twitch.title"]).toBe("Night");
    expect(next.snapshot.values["twitch.viewers"]).toBe("12");
    expect(next.snapshot.polledAt.twitch).toBe(NOW);
    expect(JSON.stringify(next.snapshot.values)).not.toContain("42");
    expect(JSON.stringify(next.snapshot.values)).not.toContain("509670");
    expect(JSON.stringify(next.snapshot.values)).not.toContain("examplechannel");
  });

  it("drops a platform on logout and leaves YouTube with no category", () => {
    const twitch = poll();
    const gone = applyLiveFact(twitch, { type: "twitch-logout" });
    expect(gone.snapshot.values).not.toHaveProperty("twitch.game");
    expect(applyLiveTemplate("{twitch.game|Offline}", gone.snapshot)).toBe("Offline");

    const youtube = applyLiveFact(emptyLiveFeed("youtube"), {
      type: "youtube",
      known: true,
      live: true,
      title: "Members only",
      viewers: 4,
      now: NOW,
    });
    expect(youtube.snapshot.values["youtube.title"]).toBe("Members only");
    expect(youtube.snapshot.values).not.toHaveProperty("youtube.viewers");
    const counted = applyLiveFact(youtube, {
      type: "youtube-viewers",
      ok: true,
      now: NOW,
      count: 4,
      startedAt: "2026-12-07T02:00:00.000Z",
      ended: false,
    });
    expect(counted.snapshot.values["youtube.viewers"]).toBe("4");
    expect(counted.snapshot.values["youtube.uptime"]).toBe("1:00:00");
    expect(youtube.snapshot.values).not.toHaveProperty("youtube.game");
    expect(youtube.snapshot.values).not.toHaveProperty("game");
    expect(youtube.snapshot.values).not.toHaveProperty("youtube.subscribers");
    expect(youtube.snapshot.values).not.toHaveProperty("youtube.members");
  });

  it("keeps a Kick category from the channel read and clears viewers after a failed read", () => {
    const kick = applyLiveFact(emptyLiveFeed(), {
      type: "kick-poll",
      ok: true,
      now: NOW,
      liveKnown: true,
      live: true,
      title: "Kick night",
      category: "Just Chatting",
      viewers: 8,
      startedAt: "2026-12-07T02:00:00.000Z",
    });
    expect(kick.snapshot.values["kick.game"]).toBe("Just Chatting");
    expect(kick.snapshot.values["kick.viewers"]).toBe("8");
    expect(kick.snapshot.values["kick.uptime"]).toBe("1:00:00");
    expect(kick.snapshot.values).not.toHaveProperty("kick.followers");
    const stale = applyLiveFact(kick, { type: "kick-poll", ok: false, now: NOW + LIVE_STALE_MS });
    expect(stale.snapshot.values["kick.game"]).toBe("Just Chatting");
    expect(stale.snapshot.values).not.toHaveProperty("kick.viewers");
    const offline = applyLiveFact(kick, {
      type: "kick-poll",
      ok: true,
      now: NOW + 1000,
      liveKnown: true,
      live: false,
      title: "Kick night",
      category: "Just Chatting",
      viewers: null,
      startedAt: "",
    });
    expect(offline.snapshot.values["kick.game"]).toBe("Just Chatting");
    expect(offline.snapshot.values["kick.live"]).toBe("false");
    expect(offline.snapshot.values).not.toHaveProperty("kick.viewers");
  });

  it("applies a Rumble poll with followers, latest events, a stale failure, and logout", () => {
    const rumble = applyLiveFact(emptyLiveFeed("rumble"), {
      type: "rumble-poll",
      ok: true,
      now: NOW,
      liveKnown: true,
      live: true,
      title: "Rumble night",
      category: "Gaming",
      viewers: 19,
      startedAt: "2026-12-07T02:00:00.000Z",
      followers: 165,
    });
    expect(rumble.snapshot.primaryPlatform).toBe("rumble");
    expect(rumble.snapshot.values["rumble.live"]).toBe("true");
    expect(rumble.snapshot.values["rumble.title"]).toBe("Rumble night");
    expect(rumble.snapshot.values["rumble.game"]).toBe("Gaming");
    expect(rumble.snapshot.values["rumble.viewers"]).toBe("19");
    expect(rumble.snapshot.values["rumble.uptime"]).toBe("1:00:00");
    expect(rumble.snapshot.values["rumble.followers"]).toBe("165");
    expect(rumble.snapshot.values.title).toBe("Rumble night");
    expect(rumble.snapshot.values.game).toBe("Gaming");

    let feed = applyLiveFact(rumble, {
      type: "event",
      kind: "follow",
      platform: "rumble",
      displayName: "Ada",
      amountDisplay: "",
      amountMinor: 0,
      count: 1,
    });
    expect(feed.snapshot.values["rumble.latestFollower"]).toBe("Ada");
    feed = applyLiveFact(feed, {
      type: "event",
      kind: "sub",
      platform: "rumble",
      displayName: "Cam",
      amountDisplay: "",
      amountMinor: 0,
      count: 1,
    });
    expect(feed.snapshot.values["rumble.latestSub"]).toBe("Cam");
    feed = applyLiveFact(feed, {
      type: "event",
      kind: "rant",
      platform: "rumble",
      displayName: "Bee",
      amountDisplay: "$5.00",
      amountMinor: 500,
      count: 1,
    });
    expect(feed.snapshot.values["rumble.latestRant"]).toBe("Bee");
    expect(feed.snapshot.values["rumble.latestRantAmount"]).toBe("$5.00");

    const stale = applyLiveFact(rumble, { type: "rumble-poll", ok: false, now: NOW + LIVE_STALE_MS });
    expect(stale.snapshot.values["rumble.game"]).toBe("Gaming");
    expect(stale.snapshot.values).not.toHaveProperty("rumble.live");
    expect(stale.snapshot.values).not.toHaveProperty("rumble.viewers");
    expect(stale.snapshot.values).not.toHaveProperty("rumble.followers");

    const gone = applyLiveFact(rumble, { type: "rumble-logout" });
    expect(gone.snapshot.values).not.toHaveProperty("rumble.title");
    expect(gone.snapshot.values).not.toHaveProperty("rumble.followers");
  });

  it("records OBS, a sound timer, and scrubbed event names without an actor id", () => {
    let feed = applyLiveFact(emptyLiveFeed(), { type: "obs-scene", scene: "Starting Soon" });
    feed = applyLiveFact(feed, { type: "obs-output", streaming: true, recording: false });
    expect(feed.snapshot.values["obs.scene"]).toBe("Starting Soon");
    expect(feed.snapshot.values["obs.streaming"]).toBe("true");
    expect(feed.snapshot.values["obs.recording"]).toBe("false");
    feed = applyLiveFact(feed, { type: "obs-clear" });
    expect(feed.snapshot.values).not.toHaveProperty("obs.scene");
    expect(feed.snapshot.values).not.toHaveProperty("obs.streaming");

    feed = applyLiveFact(feed, { type: "track", reported: true, name: "Raid horn" });
    expect(applyLiveTemplate("{soundtimers.track|silence}", feed.snapshot)).toBe("Raid horn");
    feed = applyLiveFact(feed, { type: "track", reported: true, name: "" });
    expect(feed.snapshot.values["soundtimers.track"]).toBe("");
    expect(applyLiveTemplate("{soundtimers.track|silence}", feed.snapshot)).toBe("");

    const event: StreamEvent = {
      v: 1,
      id: "follow:twitch::user-9",
      sourceId: "user-9",
      kind: "follow",
      platform: "twitch",
      provider: "",
      channel: "example",
      at: NOW,
      actor: { id: "user-9", login: "ace", displayName: "Ace" },
      amount: null,
      text: "",
      title: "",
      count: 1,
      test: false,
      origin: "live",
    };
    feed = applyLiveFact(feed, liveEventFact(event));
    expect(feed.snapshot.values["twitch.latestFollower"]).toBe("Ace");
    expect(JSON.stringify(feed.snapshot)).not.toContain("user-9");
    expect(JSON.stringify(feed.snapshot)).not.toContain("\"ace\"");

    feed = applyLiveFact(feed, {
      type: "event",
      kind: "cheer",
      platform: "twitch",
      displayName: "Ace",
      amountDisplay: "50 bits",
      amountMinor: 50,
      count: 1,
    });
    feed = applyLiveFact(feed, {
      type: "event",
      kind: "cheer",
      platform: "twitch",
      displayName: "Bee",
      amountDisplay: "20 bits",
      amountMinor: 20,
      count: 1,
    });
    expect(feed.snapshot.values["twitch.latestCheer"]).toBe("Bee");
    expect(feed.snapshot.values["twitch.topCheerer"]).toBe("Ace");
    expect(feed.snapshot.values["twitch.topCheerAmount"]).toBe("50 bits");
    feed = applyLiveFact(feed, {
      type: "event",
      kind: "stream.online",
      platform: "twitch",
      displayName: "",
      amountDisplay: "",
      amountMinor: 0,
      count: 1,
    });
    expect(feed.snapshot.values).not.toHaveProperty("twitch.topCheerer");
    expect(feed.snapshot.values["twitch.latestFollower"]).toBe("Ace");
  });

  it("substitutes label and goal text and inserts a placeholder without resolving it", () => {
    const live = poll();
    const labels = liveTextForWidgets([
      { id: "label-1", type: "builtin.label", settings: { text: "{twitch.game|Offline}" } },
      { id: "goal-1", type: "builtin.goal", settings: { label: "{twitch.viewers|0} viewers" } },
      { id: "chat-1", type: "builtin.chat", settings: { presetId: "default" } },
    ], live.snapshot);
    expect(labels).toEqual({
      "label-1": "Science & Technology",
      "goal-1": "12 viewers",
    });
    expect(previewLiveLine("{twitch.game|Offline}", {})).toBe("Offline");
    expect(previewLiveLine("{twitch.game|Offline}", live.snapshot.values)).toBe("Science & Technology");

    const inserted = insertLivePlaceholder("Live: ", "twitch.game", 6, 6, 200);
    expect(inserted).toEqual({ text: "Live: {twitch.game|}", caret: 19 });
    expect(insertLivePlaceholder("", "youtube.game", 0, 0, 200)).toBeNull();
    const youtube = LIVE_INSERT_GROUPS.find((group) => group.label === "YouTube");
    expect(youtube?.rows.find((row) => row.key === "youtube.game")).toEqual({
      key: "youtube.game",
      label: "YouTube has no category",
      insert: false,
    });
    expect(LIVE_INSERT_GROUPS.flatMap((group) => group.rows).some((row) => row.key === "twitch.subs" && row.insert)).toBe(true);
    expect(LIVE_INSERT_GROUPS.flatMap((group) => group.rows).some((row) => row.key === "youtube.members" && row.insert)).toBe(true);
    expect(LIVE_INSERT_GROUPS.flatMap((group) => group.rows).some((row) => row.key === "twitch.followers" && row.insert)).toBe(true);
    expect(LIVE_INSERT_GROUPS.flatMap((group) => group.rows).some((row) => row.key === "youtube.subscribers" && row.insert)).toBe(true);
    expect(LIVE_INSERT_GROUPS.flatMap((group) => group.rows).some((row) => row.key === "kick.followers")).toBe(false);
  });

  it("shows the follower total and clears it with viewers after the poll has been stopped for three minutes", () => {
    const body = {
      total: 8,
      data: [{ user_id: "11111", user_login: "userloginname", user_name: "UserDisplayName" }],
    };
    const live = applyLiveFact(emptyLiveFeed(), {
      type: "twitch-poll",
      ok: true,
      now: NOW,
      title: "Night raid",
      game: "Science & Technology",
      live: true,
      viewers: 12,
      startedAt: "2026-12-07T01:30:00.000Z",
      followers: body.total,
    });
    expect(previewLiveLine("{twitch.followers|0}", live.snapshot.values)).toBe("8");
    expect(JSON.stringify(live.snapshot)).not.toContain("11111");
    expect(JSON.stringify(live.snapshot)).not.toContain("userloginname");
    const kept = applyLiveFact(live, { type: "twitch-poll", ok: false, now: NOW + 60_000 });
    expect(kept.snapshot.values["twitch.followers"]).toBe("8");
    expect(kept.snapshot.values["twitch.game"]).toBe("Science & Technology");
    const stopped = applyLiveFact(live, { type: "twitch-poll", ok: false, now: NOW + LIVE_STALE_MS });
    expect(stopped.snapshot.values).not.toHaveProperty("twitch.followers");
    expect(stopped.snapshot.values).not.toHaveProperty("twitch.viewers");
    expect(stopped.snapshot.values["twitch.game"]).toBe("Science & Technology");
    expect(previewLiveLine("{twitch.followers|0}", stopped.snapshot.values)).toBe("0");
    const again = applyLiveFact(stopped, {
      type: "twitch-poll",
      ok: true,
      now: NOW + LIVE_STALE_MS + 1,
      title: "Night raid",
      game: "Science & Technology",
      live: true,
      viewers: 3,
      startedAt: "2026-12-07T01:30:00.000Z",
    });
    expect(again.snapshot.values).not.toHaveProperty("twitch.followers");
    const refreshed = applyLiveFact(again, { type: "twitch-followers", count: 9 });
    expect(refreshed.snapshot.values["twitch.followers"]).toBe("9");
    expect(followerRefreshDue(NOW, NOW + FOLLOWER_REFRESH_MS - 1)).toBe(false);
    expect(followerRefreshDue(NOW, NOW + FOLLOWER_REFRESH_MS)).toBe(true);
    expect(followerRefreshDue(null, NOW)).toBe(true);
  });

  it("keeps a YouTube title when viewers go stale and writes a subscriber count of zero", () => {
    let feed = applyLiveFact(emptyLiveFeed("youtube"), {
      type: "youtube",
      known: true,
      live: true,
      title: "Members only",
      viewers: null,
      now: NOW,
    });
    feed = applyLiveFact(feed, {
      type: "youtube-viewers",
      ok: true,
      now: NOW,
      count: 4,
      startedAt: "2026-12-07T02:00:00.000Z",
      ended: false,
    });
    feed = applyLiveFact(feed, { type: "youtube-subscribers", count: 0 });
    expect(feed.snapshot.values["youtube.subscribers"]).toBe("0");
    expect(feed.snapshot.values["youtube.viewers"]).toBe("4");
    const early = applyLiveFact(feed, { type: "youtube-viewers", ok: false, now: NOW + 60_000 });
    expect(early.snapshot.values["youtube.viewers"]).toBe("4");
    expect(early.snapshot.values["youtube.title"]).toBe("Members only");
    const stale = applyLiveFact(feed, { type: "youtube-viewers", ok: false, now: NOW + LIVE_STALE_MS });
    expect(stale.snapshot.values["youtube.title"]).toBe("Members only");
    expect(stale.snapshot.values).not.toHaveProperty("youtube.viewers");
    expect(stale.snapshot.values).not.toHaveProperty("youtube.uptime");
    expect(stale.snapshot.values).not.toHaveProperty("youtube.live");
    expect(stale.snapshot.values["youtube.subscribers"]).toBe("0");
    const status = applyLiveFact(feed, {
      type: "youtube",
      known: true,
      live: true,
      title: "Still live",
      viewers: 99,
      now: NOW + 1000,
    });
    expect(status.snapshot.values["youtube.viewers"]).toBe("4");
    expect(status.snapshot.values["youtube.subscribers"]).toBe("0");
    expect(status.snapshot.values["youtube.title"]).toBe("Still live");
    const offline = applyLiveFact(feed, {
      type: "youtube",
      known: true,
      live: false,
      title: "Members only",
      viewers: null,
      now: NOW + 1000,
    });
    expect(offline.snapshot.values["youtube.live"]).toBe("false");
    expect(offline.snapshot.values).not.toHaveProperty("youtube.title");
    expect(offline.snapshot.values).not.toHaveProperty("youtube.viewers");
    expect(offline.snapshot.values["youtube.subscribers"]).toBe("0");
    const refused = applyLiveFact(feed, { type: "youtube-subscribers", refused: true });
    expect(refused.snapshot.values).not.toHaveProperty("youtube.subscribers");
    expect(refused.snapshot.values["youtube.viewers"]).toBe("4");
    expect(JSON.stringify(refused.snapshot)).not.toContain("UCsecretchannelid0000001");
    expect(nextSubscriberWait(true)).toBeNull();
    expect(nextSubscriberWait(false)).toBe(SUBSCRIBER_POLL_MS);
    expect(SUBSCRIBER_POLL_MS).toBe(60 * 60 * 1000);
  });

  it("keeps an optional count across a viewer poll and drops it only when that count is cleared", () => {
    const subs = applyLiveFact(emptyLiveFeed(), { type: "twitch-subs", count: 0 });
    expect(subs.snapshot.values["twitch.subs"]).toBe("0");
    const polled = applyLiveFact(subs, {
      type: "twitch-poll",
      ok: true,
      now: NOW,
      title: "Desk",
      game: "Chat",
      live: true,
      viewers: 3,
      startedAt: "2026-12-07T02:00:00.000Z",
      followers: 2,
    });
    expect(polled.snapshot.values["twitch.subs"]).toBe("0");
    expect(polled.snapshot.values["twitch.viewers"]).toBe("3");
    const stale = applyLiveFact(polled, { type: "twitch-poll", ok: false, now: NOW + 3 * 60 * 1000 });
    expect(stale.snapshot.values["twitch.subs"]).toBe("0");
    expect(stale.snapshot.values).not.toHaveProperty("twitch.viewers");
    expect(stale.snapshot.values).not.toHaveProperty("twitch.followers");
    const cleared = applyLiveFact(stale, { type: "twitch-subs", clear: true });
    expect(cleared.snapshot.values).not.toHaveProperty("twitch.subs");
    expect(JSON.stringify(cleared.snapshot)).not.toContain("11111");

    const members = applyLiveFact(emptyLiveFeed(), { type: "youtube-members", count: 7 });
    const status = applyLiveFact(members, {
      type: "youtube",
      known: true,
      live: true,
      title: "Members only",
      viewers: 4,
      now: NOW,
    });
    expect(status.snapshot.values["youtube.members"]).toBe("7");
    expect(status.snapshot.values["youtube.title"]).toBe("Members only");
    const gone = applyLiveFact(status, { type: "youtube-members", clear: true });
    expect(gone.snapshot.values).not.toHaveProperty("youtube.members");
    expect(gone.snapshot.values["youtube.title"]).toBe("Members only");
  });

  it("does not add a subscriber or member scope to the login everyone already completes", () => {
    expect(REQUIRED_SCOPES).not.toContain("channel:read:subscriptions");
    expect(YOUTUBE_OAUTH_SCOPE).not.toContain("youtube.channel-memberships.creator");
    expect(YOUTUBE_OAUTH_SCOPE).toBe("https://www.googleapis.com/auth/youtube.force-ssl");
  });
});
