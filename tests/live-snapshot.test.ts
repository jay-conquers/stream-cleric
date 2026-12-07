import { describe, expect, it } from "vitest";
import {
  LIVE_STALE_MS,
  LIVE_VALUE_KEYS,
  applyLiveTemplate,
  buildLiveSnapshot,
  forgetPlatform,
  isLiveValueKey,
  noteFailedPoll,
  readLiveValues,
  type LiveSnapshotDraft,
} from "../src/shared/live-snapshot";

const NOW = 1_700_000_000_000;

function draft(overrides: LiveSnapshotDraft = {}): LiveSnapshotDraft {
  return {
    twitch: {
      live: true,
      title: "Evening desk",
      game: "Science & Technology",
      viewers: 12,
      uptime: "1:02:03",
      followers: 40,
      latestFollower: "Ada",
    },
    polledAt: { twitch: NOW },
    ...overrides,
  };
}

describe("live snapshot", () => {
  it("parses subscriber and member templates and leaves both values absent", () => {
    expect(isLiveValueKey("twitch.subs")).toBe(true);
    expect(isLiveValueKey("youtube.members")).toBe(true);
    expect(LIVE_VALUE_KEYS).toContain("twitch.subs");
    expect(LIVE_VALUE_KEYS).toContain("youtube.members");
    const snapshot = buildLiveSnapshot(draft());
    expect(snapshot.values["twitch.subs"]).toBeUndefined();
    expect(snapshot.values["youtube.members"]).toBeUndefined();
    expect(snapshot.values["youtube.game"]).toBeUndefined();
    expect(snapshot.values["kick.followers"]).toBeUndefined();
    expect(applyLiveTemplate("{twitch.subs|—}", snapshot)).toBe("—");
    expect(applyLiveTemplate("{youtube.members}", snapshot)).toBe("");
  });

  it("writes a subscriber and member total, including zero, and keeps it when viewers go stale", () => {
    const snapshot = buildLiveSnapshot(draft({
      twitch: { live: true, viewers: 3, followers: 2, subs: 0 },
      youtube: { live: true, viewers: 1, members: 0 },
      polledAt: { twitch: NOW, youtube: NOW },
    }));
    expect(snapshot.values["twitch.subs"]).toBe("0");
    expect(snapshot.values["youtube.members"]).toBe("0");
    expect(JSON.stringify(snapshot)).not.toContain("11111");
    const stale = noteFailedPoll(snapshot, "twitch", NOW + LIVE_STALE_MS);
    expect(stale.values["twitch.subs"]).toBe("0");
    expect(stale.values).not.toHaveProperty("twitch.viewers");
    expect(stale.values).not.toHaveProperty("twitch.followers");
    expect(stale.values["youtube.members"]).toBe("0");
  });

  it("substitutes a known value, an absent value, and a known empty track", () => {
    const snapshot = buildLiveSnapshot(draft({ soundtimersTrack: "" }));
    expect(applyLiveTemplate("Now {twitch.game|Offline}", snapshot)).toBe("Now Science & Technology");
    expect(applyLiveTemplate("{kick.game|Offline}", snapshot)).toBe("Offline");
    expect(applyLiveTemplate("{soundtimers.track|Nothing}", snapshot)).toBe("");
    const quiet = buildLiveSnapshot(draft());
    expect(applyLiveTemplate("{soundtimers.track|Nothing}", quiet)).toBe("Nothing");
  });

  it("keeps a zero and drops a value that scrubs to empty", () => {
    const snapshot = buildLiveSnapshot(draft({
      twitch: { live: true, title: "https://example.test/secret", game: "Chat", viewers: 0, latestFollower: "ada@example.test" },
    }));
    expect(snapshot.values["twitch.viewers"]).toBe("0");
    expect(applyLiveTemplate("{twitch.viewers|none}", snapshot)).toBe("0");
    expect(snapshot.values["twitch.title"]).toBeUndefined();
    expect(applyLiveTemplate("{twitch.title|Untitled}", snapshot)).toBe("Untitled");
    expect(snapshot.values["twitch.latestFollower"]).toBeUndefined();
    expect(JSON.stringify(readLiveValues(snapshot))).not.toMatch(/example\.test|token|userId|secret/);
  });

  it("leaves an unknown key's fallback, a literal brace, a second pipe, and a long fallback", () => {
    const snapshot = buildLiveSnapshot(draft());
    expect(applyLiveTemplate("{nope.nope|Hi}", snapshot)).toBe("Hi");
    expect(applyLiveTemplate("See \\{twitch.game\\}", snapshot)).toBe("See {twitch.game}");
    expect(applyLiveTemplate("{twitch.game|a|b}", snapshot)).toBe("{twitch.game|a|b}");
    const long = "x".repeat(81);
    expect(applyLiveTemplate(`{twitch.game|${long}}`, snapshot)).toBe(`{twitch.game|${long}}`);
    expect(applyLiveTemplate("{twitch.game|line\nbreak}", snapshot)).toBe("{twitch.game|line\nbreak}");
    expect(applyLiveTemplate("{TWITCH.game|Hi}", snapshot)).toBe("{TWITCH.game|Hi}");
  });

  it("keeps the Twitch category while offline and clears viewers and uptime", () => {
    const snapshot = buildLiveSnapshot({
      twitch: { live: false, title: "Evening desk", game: "Science & Technology", viewers: 9, uptime: "1:00" },
    });
    expect(snapshot.values["twitch.live"]).toBe("false");
    expect(snapshot.values["twitch.game"]).toBe("Science & Technology");
    expect(snapshot.values["twitch.viewers"]).toBeUndefined();
    expect(snapshot.values["twitch.uptime"]).toBeUndefined();
    expect(snapshot.values.live).toBe("false");
    expect(snapshot.values.game).toBeUndefined();
  });

  it("uses the only live platform, then the primary, and skips YouTube's missing game", () => {
    const onlyKick = buildLiveSnapshot({
      primaryPlatform: "twitch",
      twitch: { live: false, game: "Just Chatting" },
      kick: { live: true, game: "IRL", title: "Kick show", viewers: 3 },
    });
    expect(onlyKick.values.game).toBe("IRL");
    expect(onlyKick.values.title).toBe("Kick show");
    expect(onlyKick.values.viewers).toBe("3");

    const both = buildLiveSnapshot({
      primaryPlatform: "kick",
      twitch: { live: true, game: "Science & Technology" },
      kick: { live: true, game: "IRL" },
    });
    expect(both.values.game).toBe("IRL");

    const youtube = buildLiveSnapshot({
      primaryPlatform: "youtube",
      youtube: { live: true, title: "Members lounge", viewers: 0 },
      twitch: { live: true, game: "Science & Technology" },
    });
    expect(youtube.values.game).toBeUndefined();
    expect(youtube.values.title).toBe("Members lounge");
    expect(youtube.values.viewers).toBe("0");
    expect(applyLiveTemplate("{game|Offline}", youtube)).toBe("Offline");

    const onlyYoutube = buildLiveSnapshot({
      youtube: { live: true, title: "Only there", viewers: 4 },
    });
    expect(onlyYoutube.values.game).toBeUndefined();
    expect(onlyYoutube.values.title).toBe("Only there");

    const twoOthers = buildLiveSnapshot({
      primaryPlatform: "youtube",
      youtube: { live: false, title: "Not live" },
      twitch: { live: true, game: "Science & Technology" },
      kick: { live: true, game: "IRL" },
    });
    expect(twoOthers.values.game).toBeUndefined();
    expect(twoOthers.values.live).toBe("true");
  });

  it("says live when any answered platform is live, and stays absent when none have answered", () => {
    expect(buildLiveSnapshot({}).values.live).toBeUndefined();
    const mixed = buildLiveSnapshot({
      twitch: { live: false, title: "Off" },
      youtube: { live: true, title: "On" },
    });
    expect(mixed.values.live).toBe("true");
    expect(mixed.values["youtube.title"]).toBe("On");
    const offlineYoutube = buildLiveSnapshot({ youtube: { live: false, title: "Saved title" } });
    expect(offlineYoutube.values["youtube.title"]).toBeUndefined();
  });

  it("drops a platform on logout and does not keep its category", () => {
    const snapshot = buildLiveSnapshot(draft({
      youtube: { live: true, title: "Other", viewers: 2 },
      primaryPlatform: "twitch",
    }));
    const next = forgetPlatform(snapshot, "twitch");
    expect(next.values["twitch.game"]).toBeUndefined();
    expect(next.values["twitch.live"]).toBeUndefined();
    expect(next.values["twitch.latestFollower"]).toBeUndefined();
    expect(next.values["youtube.title"]).toBe("Other");
    expect(next.values.game).toBeUndefined();
    expect(next.values.title).toBe("Other");
    expect(snapshot.values["twitch.game"]).toBe("Science & Technology");
  });

  it("keeps the title after a failed poll and clears viewers once three minutes have passed", () => {
    const snapshot = buildLiveSnapshot(draft());
    const fresh = noteFailedPoll(snapshot, "twitch", NOW + LIVE_STALE_MS - 1);
    expect(fresh.values["twitch.viewers"]).toBe("12");
    expect(fresh.values["twitch.title"]).toBe("Evening desk");
    const stale = noteFailedPoll(snapshot, "twitch", NOW + LIVE_STALE_MS);
    expect(stale.values["twitch.title"]).toBe("Evening desk");
    expect(stale.values["twitch.game"]).toBe("Science & Technology");
    expect(stale.values["twitch.viewers"]).toBeUndefined();
    expect(stale.values["twitch.uptime"]).toBeUndefined();
    expect(stale.values["twitch.live"]).toBeUndefined();
    expect(stale.values["twitch.followers"]).toBeUndefined();
    expect(stale.values["twitch.latestFollower"]).toBe("Ada");
    expect(stale.values.live).toBeUndefined();
    expect(stale.values.viewers).toBeUndefined();
  });

  it("does not put the poll clock or the primary platform into the values a widget reads", () => {
    const snapshot = buildLiveSnapshot(draft({ primaryPlatform: "kick" }));
    const values = readLiveValues(snapshot);
    expect(values).not.toHaveProperty("polledAt");
    expect(values).not.toHaveProperty("primaryPlatform");
    values["twitch.game"] = "changed";
    expect(snapshot.values["twitch.game"]).toBe("Science & Technology");
  });
});
