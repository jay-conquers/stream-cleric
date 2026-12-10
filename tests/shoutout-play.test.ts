import { describe, expect, it } from "vitest";
import type { TwitchClip } from "../src/shared/shoutout-clip";
import {
  canStopClip,
  defaultShoutoutAudience,
  emptyClipQueue,
  FOLLOW_SCOPE_MESSAGE,
  shoutoutAudienceFrom,
  shoutoutFollowDecision,
  shoutoutGate,
  finishPlaying,
  mergeClips,
  normalizeShoutoutClips,
  offerClip,
  parseShoutoutCommand,
  parseViewerCount,
  raidClipAllowed,
  selectClip,
  stopQueue,
  takeNextClip,
  type ClipTicket,
} from "../src/shared/shoutout-play";

function clip(patch: Partial<TwitchClip> & Pick<TwitchClip, "id">): TwitchClip {
  return {
    title: patch.id,
    views: 10,
    createdAt: 1_000,
    durationSec: 20,
    featured: false,
    ...patch,
  };
}

function ticket(login: string, source: ClipTicket["source"] = "command", at = 0): ClipTicket {
  return { id: login, login, displayName: login, queuedAt: at, source, viewers: 0, expectSpeech: false };
}

describe("shoutout commands", () => {
  it("reads a name, a mention, a channel link, and a reply", () => {
    expect(parseShoutoutCommand("!so Cool_Mod")).toEqual({ kind: "play", login: "cool_mod" });
    expect(parseShoutoutCommand("!shoutout @Ace")).toEqual({ kind: "play", login: "ace" });
    expect(parseShoutoutCommand("!so https://www.twitch.tv/SomeChannel/about")).toEqual({ kind: "play", login: "somechannel" });
    expect(parseShoutoutCommand("!so twitch.tv/other")).toEqual({ kind: "play", login: "other" });
    expect(parseShoutoutCommand("!so", "Replied")).toEqual({ kind: "play", login: "replied" });
    expect(parseShoutoutCommand("!SO")).toEqual({ kind: "usage" });
    expect(parseShoutoutCommand("hello")).toEqual({ kind: "none" });
    expect(parseShoutoutCommand("!stopclip please")).toEqual({ kind: "stop" });
  });

  it("does not treat a clip page as a channel link", () => {
    expect(parseShoutoutCommand("!so https://clips.twitch.tv/SomeSlug")).toEqual({ kind: "usage" });
  });

  it("lets each checked group through on its own, and the broadcaster always", () => {
    const mods = defaultShoutoutAudience();
    expect(shoutoutGate(["mod"], mods)).toBe("allow");
    expect(shoutoutGate(["moderator"], mods)).toBe("allow");
    expect(shoutoutGate(["broadcaster"], mods)).toBe("allow");
    expect(shoutoutGate(["owner"], { ...mods, mods: false })).toBe("allow");
    expect(shoutoutGate(["vip"], mods)).toBe("deny");
    expect(shoutoutGate(["sub"], mods)).toBe("deny");
    expect(shoutoutGate(["everyone"], mods)).toBe("deny");

    expect(shoutoutGate(["vip"], { ...mods, vips: true })).toBe("allow");
    expect(shoutoutGate(["sub"], { ...mods, vips: true })).toBe("deny");

    expect(shoutoutGate(["sub"], { ...mods, mods: false, subscribers: true })).toBe("allow");
    expect(shoutoutGate(["founder"], { ...mods, mods: false, subscribers: true })).toBe("allow");
    expect(shoutoutGate(["vip"], { ...mods, mods: false, subscribers: true })).toBe("deny");

    expect(shoutoutGate(["everyone"], { ...mods, mods: false, followers: true })).toBe("follow");
    expect(shoutoutGate(["mod"], { ...mods, followers: true })).toBe("allow");

    expect(shoutoutGate(["everyone"], { ...mods, mods: false, everyone: true })).toBe("allow");
    expect(shoutoutGate(["vip"], { mods: false, vips: false, subscribers: false, followers: false, everyone: false })).toBe("deny");
    expect(shoutoutGate(["broadcaster"], { mods: false, vips: false, subscribers: false, followers: false, everyone: false })).toBe("allow");
    expect(canStopClip(["vip"])).toBe(false);
    expect(canStopClip(["mod"])).toBe(true);
  });

  it("maps a saved VIP checkbox to mods and VIPs, and does not treat a failed follow check as not following", () => {
    expect(shoutoutAudienceFrom({ allowVips: true })).toEqual({
      mods: true,
      vips: true,
      subscribers: false,
      followers: false,
      everyone: false,
    });
    expect(shoutoutAudienceFrom({ allowVips: false })).toEqual(defaultShoutoutAudience());
    expect(shoutoutAudienceFrom({ audience: { mods: false, followers: true } })).toEqual({
      mods: false,
      vips: false,
      subscribers: false,
      followers: true,
      everyone: false,
    });
    expect(shoutoutFollowDecision("yes")).toBe("allow");
    expect(shoutoutFollowDecision("no")).toBe("deny");
    expect(shoutoutFollowDecision("scope")).toBe("report-scope");
    expect(shoutoutFollowDecision("unknown")).toBe("report-unknown");
    expect(FOLLOW_SCOPE_MESSAGE).toContain("moderator:read:followers");
  });
});

describe("shoutout clip choice", () => {
  const clips = [
    clip({ id: "old", views: 5, createdAt: 1, durationSec: 90 }),
    clip({ id: "short", views: 50, createdAt: 2, durationSec: 30 }),
    clip({ id: "feature", views: 20, createdAt: 3, durationSec: 15, featured: true }),
    clip({ id: "new", views: 8, createdAt: 4, durationSec: 10 }),
  ];

  it("drops clips longer than the max and keeps the filters apart", () => {
    expect(selectClip(clips, { choice: "views", maxSeconds: 60 })?.id).toBe("short");
    expect(selectClip(clips, { choice: "latest", maxSeconds: 60 })?.id).toBe("new");
    expect(selectClip(clips, { choice: "featured", maxSeconds: 60 })?.id).toBe("feature");
    expect(selectClip(clips, { choice: "featured", maxSeconds: 10 })).toBeNull();
  });

  it("does not play the same clip twice in a row when another one fits", () => {
    expect(selectClip(clips, { choice: "views", maxSeconds: 60, lastId: "short" })?.id).toBe("feature");
    const only = [clip({ id: "solo", views: 1, durationSec: 12 })];
    expect(selectClip(only, { choice: "random", maxSeconds: 60, lastId: "solo" })?.id).toBe("solo");
  });

  it("picks at random from the clips that fit", () => {
    const sequence = [0.1, 0.9];
    let n = 0;
    const first = selectClip(clips, { choice: "random", maxSeconds: 60 }, () => sequence[n++] ?? 0);
    const second = selectClip(clips, { choice: "random", maxSeconds: 60 }, () => sequence[n++] ?? 0);
    expect(first?.id).toBe("short");
    expect(second?.id).toBe("new");
  });

  it("merges the all-time and recent lists by id", () => {
    const merged = mergeClips(
      [clip({ id: "a", views: 1 }), clip({ id: "b", views: 4 })],
      [clip({ id: "a", views: 9 }), clip({ id: "c", views: 2 })],
    );
    expect(merged.find((item) => item.id === "a")?.views).toBe(9);
    expect(merged.map((item) => item.id).sort()).toEqual(["a", "b", "c"]);
  });
});

describe("shoutout queue", () => {
  it("cools a channel down, skips that wait for a raid, and refuses a second copy", () => {
    const first = offerClip(emptyClipQueue(), ticket("ace"), 60, 1_000);
    expect(first.accepted).toBe(true);
    const taken = takeNextClip(first.state, 1_000);
    expect(taken.ticket?.login).toBe("ace");
    const cooled = offerClip(finishPlaying(taken.state), ticket("ace"), 60, 2_000);
    expect(cooled.reason).toBe("cooldown");
    const raid = offerClip(cooled.state, ticket("ace", "raid"), 60, 2_000);
    expect(raid.accepted).toBe(true);
    const again = offerClip(raid.state, ticket("ace", "raid", 3_000), 60, 3_000);
    expect(again.reason).toBe("duplicate");
  });

  it("keeps at most five waiting and drops a clip that waited more than 15 minutes", () => {
    let state = emptyClipQueue();
    for (const login of ["a", "b", "c", "d", "e"]) {
      state = offerClip(state, ticket(login), 0, 0).state;
    }
    expect(offerClip(state, ticket("f"), 0, 0).reason).toBe("full");
    state = { ...state, waiting: state.waiting.map((item, index) => ({ ...item, queuedAt: index === 0 ? 0 : 20 * 60_000 })) };
    const next = takeNextClip(state, 16 * 60_000);
    expect(next.ticket?.login).toBe("b");
    expect(next.state.waiting).toHaveLength(3);
  });

  it("stops the playing clip and the ones still waiting", () => {
    const queued = offerClip(emptyClipQueue(), ticket("ace"), 0, 0).state;
    const playing = takeNextClip(queued, 0).state;
    expect(stopQueue(playing)).toMatchObject({ waiting: [], playing: "" });
  });
});

describe("raid clips", () => {
  it("plays an incoming raid when the viewer count clears the minimum", () => {
    expect(parseViewerCount("12 viewers")).toBe(12);
    expect(parseViewerCount("")).toBe(0);
    expect(raidClipAllowed({ platform: "twitch", noticeId: "raid", enabled: true, minViewers: 0, viewers: 0 })).toBe(true);
    expect(raidClipAllowed({ platform: "twitch", noticeId: "raid", enabled: true, minViewers: 10, viewers: 9 })).toBe(false);
    expect(raidClipAllowed({ platform: "twitch", noticeId: "raid", enabled: true, minViewers: 10, viewers: 10 })).toBe(true);
    expect(raidClipAllowed({ platform: "twitch", noticeId: "unraid", enabled: true, minViewers: 0, viewers: 40 })).toBe(false);
    expect(raidClipAllowed({ platform: "twitch", noticeId: "shared_chat_raid", enabled: true, minViewers: 0, viewers: 40 })).toBe(false);
    expect(raidClipAllowed({ platform: "kick", noticeId: "raid", enabled: true, minViewers: 0, viewers: 40 })).toBe(false);
    expect(raidClipAllowed({ platform: "twitch", noticeId: "raid", enabled: false, minViewers: 0, viewers: 40 })).toBe(false);
  });

  it("keeps neutral defaults", () => {
    expect(normalizeShoutoutClips(null)).toEqual({
      version: 1,
      player: "clean",
      choice: "random",
      maxSeconds: 60,
      cooldownSec: 60,
      raidEnabled: false,
      raidMinViewers: 0,
      normalizeLoudness: true,
      placement: { kind: "default" },
    });
    expect(normalizeShoutoutClips({ normalizeLoudness: false, placement: { kind: "box", x: 8, y: 12, width: 900, height: 500 } })).toMatchObject({
      normalizeLoudness: false,
      placement: { kind: "box", x: 8, y: 12, width: 900, height: 500 },
    });
    expect(normalizeShoutoutClips({ placement: { kind: "box", x: 1 } }).placement).toEqual({ kind: "default" });
    expect(normalizeShoutoutClips({ player: "official", choice: "latest", maxSeconds: 1, raidEnabled: true, raidMinViewers: 25 }).player).toBe("official");
    expect(normalizeShoutoutClips({ maxSeconds: 1 }).maxSeconds).toBe(5);
  });
});
