import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  eventFromDeskLine,
  eventFromIrcCheer,
  eventFromRedeem,
  eventFromRumbleFollow,
  eventFromRumbleGift,
  eventFromRumbleRant,
  eventFromRumbleSub,
  eventFromTwitchFollow,
  eventFromTwitchNotice,
  eventFromYoutubeNotice,
  sanitizeEventText,
} from "../src/shared/stream-event";

const now = Date.parse("2026-11-29T12:00:00.000Z");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return full.endsWith(".ts") || full.endsWith(".tsx") ? [full] : [];
  });
}

describe("stream event text", () => {
  it("strips control characters and keeps a bounded plain string", () => {
    expect(sanitizeEventText("a\nb\u0000c", 10)).toBe("abc");
    expect(sanitizeEventText(12, 10)).toBe("");
    expect([...sanitizeEventText("ééééé", 3)].length).toBe(3);
  });
});

describe("rumble events", () => {
  const actor = { login: "Ace", displayName: "Ace" };

  it("maps a follow, a sub, and a gift onto the shared kinds", () => {
    const follow = eventFromRumbleFollow({ sourceId: "ace:2026-11-29T11:00:00Z", actor, at: now }, now);
    expect(follow).toMatchObject({ kind: "follow", platform: "rumble", actor: { login: "ace", displayName: "Ace" } });
    const sub = eventFromRumbleSub({ sourceId: "ace:2026-11-29T11:05:00Z", actor, at: now, amountCents: 500 }, now);
    expect(sub).toMatchObject({ kind: "sub", platform: "rumble", amount: { minor: 500, currency: "USD", display: "$5.00" } });
    const gift = eventFromRumbleGift({ sourceId: "ace:31313131:3", actor, at: now, count: 3 }, now);
    expect(gift).toMatchObject({ kind: "gift", platform: "rumble", count: 3 });
  });

  it("maps a rant with its dollar amount, and drops a rant with no amount", () => {
    const rant = eventFromRumbleRant(
      { sourceId: "ace:2026-11-29T11:10:00Z:100", actor, at: now, text: "Great stream", amountCents: 100 },
      now,
    );
    expect(rant).toMatchObject({ kind: "rant", platform: "rumble", text: "Great stream", amount: { minor: 100, currency: "USD", display: "$1.00" } });
    expect(eventFromRumbleRant({ sourceId: "x", actor, at: now, amountCents: 0 }, now)).toBeNull();
    expect(eventFromRumbleRant({ sourceId: "x", actor, at: now }, now)).toBeNull();
  });

  it("drops rumble events with no identity", () => {
    expect(eventFromRumbleFollow({ sourceId: "x", actor: {}, at: now }, now)).toBeNull();
    expect(eventFromRumbleSub({ sourceId: "x", actor: {}, at: now, amountCents: 500 }, now)).toBeNull();
    expect(eventFromRumbleGift({ sourceId: "x", actor: {}, at: now }, now)).toBeNull();
  });
});

describe("twitch notice events", () => {
  const actor = { id: "7", login: "Ace", displayName: "Ace" };

  it("maps a follow to one event", () => {
    const event = eventFromTwitchFollow(
      { actor, channel: "example", followedAt: "2026-11-29T12:00:00Z", at: now },
      now,
    );
    expect(event).toMatchObject({
      v: 1,
      kind: "follow",
      platform: "twitch",
      provider: "",
      sourceId: "7:2026-11-29T12:00:00Z",
      origin: "live",
      actor: { id: "7", login: "ace", displayName: "Ace" },
    });
  });

  it("drops a follow with no identity", () => {
    expect(eventFromTwitchFollow({ actor: {}, followedAt: "2026-11-29T12:00:00Z" }, now)).toBeNull();
  });

  it("maps a sub and a raid, and drops shared chat, unraid, and charity", () => {
    expect(eventFromTwitchNotice({ noticeType: "sub", sourceId: "m1", actor, at: now }, now)?.kind).toBe("sub");
    expect(eventFromTwitchNotice({ noticeType: "prime_paid_upgrade", sourceId: "m2", actor }, now)?.kind).toBe("sub");
    const raid = eventFromTwitchNotice({ noticeType: "raid", sourceId: "m3", actor, viewers: 12 }, now);
    expect(raid).toMatchObject({ kind: "raid", count: 12 });
    expect(eventFromTwitchNotice({ noticeType: "shared_chat_raid", sourceId: "m4", actor }, now)).toBeNull();
    expect(eventFromTwitchNotice({ noticeType: "unraid", sourceId: "m5", actor }, now)).toBeNull();
    expect(eventFromTwitchNotice({ noticeType: "charity_donation", sourceId: "m6", actor }, now)).toBeNull();
    expect(eventFromTwitchNotice({ noticeType: "bits_badge_tier", sourceId: "m7", actor }, now)).toBeNull();
    expect(eventFromTwitchNotice({ noticeType: "watch_streak", sourceId: "m8", actor }, now)).toBeNull();
  });

  it("maps an IRC bits tag to one cheer and ignores a line without bits", () => {
    const cheer = eventFromIrcCheer(
      { sourceId: "cheer-1", bits: "100", actor, text: "Kappa\n100", channel: "example", at: now },
      now,
    );
    expect(cheer).toMatchObject({
      kind: "cheer",
      sourceId: "cheer-1",
      text: "Kappa100",
      amount: { minor: 100, currency: "BITS", display: "100 bits" },
    });
    expect(eventFromIrcCheer({ sourceId: "plain-1", bits: 0, actor }, now)).toBeNull();
    expect(eventFromIrcCheer({ sourceId: "plain-2", actor }, now)).toBeNull();
  });

  it("names an anonymous cheer someone and keeps the bit count", () => {
    const cheer = eventFromIrcCheer({ sourceId: "anon-1", bits: 50, anonymous: true, actor: { displayName: "secret" } }, now);
    expect(cheer?.actor).toEqual({ id: "", login: "", displayName: "someone" });
    expect(cheer?.amount?.minor).toBe(50);
  });
});

describe("youtube and redeem events", () => {
  it("maps a Super Chat and ignores ordinary chat", () => {
    const event = eventFromYoutubeNotice(
      {
        noticeKind: "superchat",
        sourceId: "yt-1",
        actor: { id: "UC1", login: "ada", displayName: "Ada" },
        text: "hello",
        at: now,
      },
      now,
    );
    expect(event).toMatchObject({ kind: "superchat", platform: "youtube", sourceId: "yt-1" });
    expect(eventFromYoutubeNotice({ noticeKind: "gifted-membership", sourceId: "yt-2" }, now)?.kind).toBe("gift-membership");
    expect(eventFromYoutubeNotice({ noticeKind: "chat", sourceId: "yt-3" }, now)).toBeNull();
    expect(eventFromYoutubeNotice({ sourceId: "yt-4" }, now)).toBeNull();
  });

  it("maps one redemption from its id, title, and viewer", () => {
    const event = eventFromRedeem(
      {
        sourceId: "red-1",
        actor: { id: "77", login: "Ace", displayName: "Ace" },
        title: "Hydrate",
        text: "with ice",
        channel: "example",
        at: now,
      },
      now,
    );
    expect(event).toMatchObject({
      kind: "redeem",
      platform: "twitch",
      sourceId: "red-1",
      id: "redeem:twitch::red-1",
      title: "Hydrate",
      text: "with ice",
      actor: { id: "77", login: "ace", displayName: "Ace" },
    });
  });
});

describe("desk lines", () => {
  it("maps a notice, a command, and skips a redeem copy and ordinary chat", () => {
    expect(eventFromDeskLine({ platform: "twitch", noticeKind: "follow", sourceId: "f1", actor: { login: "ada" } })?.kind).toBe("follow");
    expect(eventFromDeskLine({ platform: "twitch", noticeKind: "stream-online", sourceId: "s1" })?.kind).toBe("stream.online");
    expect(eventFromDeskLine({ platform: "youtube", noticeKind: "stream-offline", sourceId: "s2" })?.kind).toBe("stream.offline");
    expect(eventFromDeskLine({ platform: "twitch", noticeKind: "subgift", sourceId: "g1" })?.kind).toBe("gift");
    expect(eventFromDeskLine({ platform: "youtube", noticeKind: "gifted-membership", sourceId: "m1" })?.kind).toBe("gift-membership");
    expect(eventFromDeskLine({ platform: "twitch", text: "!ask please", sourceId: "c1" })?.kind).toBe("chat.command");
    expect(eventFromDeskLine({ platform: "twitch", noticeKind: "redemption", text: "Hydrate", sourceId: "r1" })).toBeNull();
    expect(eventFromDeskLine({ platform: "kick", text: "hello", sourceId: "h1" })).toBeNull();
  });
});

describe("stream event callers", () => {
  it("the renderer, the bot, and the relay do not import the module", () => {
    for (const file of [...walk("src/renderer"), ...walk("src/preload"), ...walk("packages/bot/src"), ...walk("packages/relay/src")]) {
      expect(readFileSync(file, "utf8"), file).not.toContain("stream-event");
    }
  });
});
