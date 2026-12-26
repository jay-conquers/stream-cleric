import { describe, expect, it } from "vitest";
import { NOTICE_KINDS } from "../src/shared/feed-toggles";
import {
  TIMEOUT_PRESETS,
  describeDeskMod,
  deletableMessageId,
  duplicateWarning,
  isWarningAcknowledgement,
  warningAlreadyLogged,
  moderationOffer,
  offerHint,
  parseModerationCommand,
  parseTimeoutDuration,
  youtubeModLogConnected,
  type ModerationContext,
  type ModerationSubject,
} from "../src/shared/moderation";
import { REQUIRED_SCOPES, missingScopes, twitchLoginMissesReadScopes } from "../src/shared/scopes";
import { ScopeProblemLatch } from "../src/shared/scope-problems";
import type { ModAction } from "../src/shared/types";

const viewer: ModerationSubject = {
  platform: "twitch",
  id: "11111111-1111-1111-1111-111111111111",
  username: "viewer",
  displayName: "Viewer",
  authorId: "99",
  badges: [],
};

function ctx(patch: Partial<ModerationContext> = {}): ModerationContext {
  return {
    twitch: {
      loggedIn: true,
      scopes: [...REQUIRED_SCOPES],
      login: "examplechannel",
      userId: "42",
      channelLogin: "examplechannel",
      broadcasterId: "42",
      ...patch.twitch,
    },
    youtube: {
      canModerate: false,
      live: false,
      channelId: "",
      accountChannelId: null,
      ...patch.youtube,
    },
  };
}

describe("scope detection", () => {
  it("flags the new moderation and chatter scopes until a token includes them", () => {
    expect(REQUIRED_SCOPES).toEqual(
      expect.arrayContaining([
        "moderator:manage:chat_messages",
        "moderator:manage:banned_users",
        "moderator:manage:warnings",
        "moderator:read:chatters",
      ]),
    );
    const previous = REQUIRED_SCOPES.filter(
      (scope) =>
        scope !== "moderator:manage:chat_messages" &&
        scope !== "moderator:manage:banned_users" &&
        scope !== "moderator:manage:warnings" &&
        scope !== "moderator:read:chatters",
    );
    expect(missingScopes(previous)).toEqual([
      "moderator:read:chatters",
      "moderator:manage:chat_messages",
      "moderator:manage:banned_users",
      "moderator:manage:warnings",
    ]);
    expect(missingScopes(REQUIRED_SCOPES)).toEqual([]);
    expect(twitchLoginMissesReadScopes({ loggedIn: false, missingScopes: ["moderator:read:chat_messages"] })).toBe(false);
    expect(twitchLoginMissesReadScopes({ loggedIn: true, missingScopes: ["moderator:read:banned_users"] })).toBe(true);
    expect(twitchLoginMissesReadScopes({ loggedIn: true, missingScopes: ["moderator:manage:banned_users"] })).toBe(false);
    expect(twitchLoginMissesReadScopes({ loggedIn: true, missingScopes: [] })).toBe(false);
  });

  it("adds the clips scope to the broadcaster login", () => {
    expect(REQUIRED_SCOPES).toContain("channel:manage:clips");
    expect(missingScopes([])).toContain("channel:manage:clips");
    expect(missingScopes(REQUIRED_SCOPES)).toEqual([]);
  });
});

describe("timeout parsing", () => {
  it("accepts the presets and written durations, and rejects anything past 14 days", () => {
    expect(TIMEOUT_PRESETS.map((preset) => preset.seconds)).toEqual([60, 600, 3600, 86_400]);
    expect(parseTimeoutDuration("90")).toBe(90);
    expect(parseTimeoutDuration("90s")).toBe(90);
    expect(parseTimeoutDuration("10 min")).toBe(600);
    expect(parseTimeoutDuration("1 hour")).toBe(3600);
    expect(parseTimeoutDuration("24 hours")).toBe(86_400);
    expect(parseTimeoutDuration("2d")).toBe(172_800);
    expect(parseTimeoutDuration("15d")).toBeNull();
    expect(parseTimeoutDuration("0")).toBeNull();
    expect(parseTimeoutDuration("")).toBeNull();
    expect(parseTimeoutDuration("1.5m")).toBeNull();
    expect(parseModerationCommand({ action: "timeout", messageId: "m", seconds: "5m" })).toEqual({
      action: "timeout",
      messageId: "m",
      seconds: 300,
    });
    expect(() => parseModerationCommand({ action: "timeout", messageId: "m", seconds: 0 })).toThrow(/14 days/);
    expect(() => parseModerationCommand({ action: "clear", messageId: "m" })).toThrow(/not supported/);
  });
});

describe("moderation offer", () => {
  it("disables actions the login cannot perform and never offers the broadcaster", () => {
    const ready = moderationOffer(viewer, ctx());
    expect(ready.delete.enabled).toBe(true);
    expect(ready.timeout.enabled).toBe(true);
    expect(ready.ban.enabled).toBe(true);
    expect(ready.unban.enabled).toBe(true);
    expect(ready.warn.enabled).toBe(true);

    const unread = moderationOffer(viewer, ctx({ twitch: { ...ctx().twitch, scopes: ["chat:read"] } }));
    expect(unread.delete.enabled).toBe(false);
    expect(unread.delete.reason).toContain("moderator:manage:chat_messages");
    expect(unread.ban.enabled).toBe(false);
    expect(unread.ban.reason).toContain("moderator:manage:banned_users");
    expect(unread.timeout.enabled).toBe(false);
    expect(unread.warn.enabled).toBe(false);
    expect(unread.warn.reason).toContain("moderator:manage:warnings");

    const loggedOut = moderationOffer(viewer, ctx({ twitch: { ...ctx().twitch, loggedIn: false, scopes: [] } }));
    expect(loggedOut.delete.reason).toMatch(/Log in with Twitch/);

    const broadcaster = moderationOffer({ ...viewer, username: "examplechannel", authorId: "42", badges: [{ kind: "broadcaster" }] }, ctx());
    expect(broadcaster.ban.enabled).toBe(false);
    expect(broadcaster.delete.enabled).toBe(false);
    expect(broadcaster.warn.enabled).toBe(false);
    expect(broadcaster.ban.reason).toMatch(/broadcaster/);

    const byLogin = moderationOffer({ ...viewer, username: "ExampleChannel", authorId: "100" }, ctx());
    expect(byLogin.timeout.enabled).toBe(false);

    expect(deletableMessageId("twitch", viewer.id)).toBe(true);
    expect(deletableMessageId("twitch", "redeem-1")).toBe(false);
    expect(moderationOffer({ ...viewer, id: "redeem-1" }, ctx()).delete.enabled).toBe(false);
    expect(moderationOffer({ ...viewer, authorId: undefined }, ctx()).timeout.enabled).toBe(false);
  });

  it("uses the YouTube account only when that chat is live", () => {
    const message: ModerationSubject = {
      platform: "youtube",
      id: "LCC.Emessage01",
      username: "Viewer",
      displayName: "Viewer",
      authorId: "UCviewer0000000000000001",
      badges: [],
    };
    const offline = moderationOffer(message, ctx({ youtube: { canModerate: true, live: false, channelId: "UCbroadcaster000000000001", accountChannelId: "UCbroadcaster000000000001" } }));
    expect(offline.delete.reason).toMatch(/not live/);
    const live = moderationOffer(message, ctx({ youtube: { canModerate: true, live: true, channelId: "UCbroadcaster000000000001", accountChannelId: "UCmod0000000000000000001" } }));
    expect(live.delete.enabled).toBe(true);
    expect(live.timeout.enabled).toBe(true);
    const owner = moderationOffer(
      { ...message, authorId: "UCbroadcaster000000000001", badges: [{ kind: "owner" }] },
      ctx({ youtube: { canModerate: true, live: true, channelId: "UCbroadcaster000000000001", accountChannelId: "UCbroadcaster000000000001" } }),
    );
    expect(owner.ban.enabled).toBe(false);
    const disconnected = moderationOffer(message, ctx());
    expect(disconnected.delete.reason).toMatch(/Connect a YouTube account/);
  });

  it("denies every action on Rumble with the read-only reason", () => {
    const message: ModerationSubject = {
      platform: "rumble",
      id: "rumble-1",
      username: "Viewer",
      displayName: "Viewer",
      badges: [],
    };
    const offer = moderationOffer(message, ctx());
    for (const action of [offer.delete, offer.timeout, offer.ban, offer.unban, offer.warn]) {
      expect(action.enabled).toBe(false);
      expect(action.reason).toMatch(/read-only/);
    }
    expect(offerHint(offer)).toMatch(/read-only/);
    expect(describeDeskMod({ platform: "rumble", actor: "Example", target: "Viewer", action: "ban", durationSeconds: null })).toContain("on Rumble");
  });

  it("writes who, what, target, duration, and platform into the mod log summary", () => {
    expect(
      describeDeskMod({ platform: "twitch", actor: "Example", target: "Viewer", action: "timeout", durationSeconds: 600 }),
    ).toBe("Example timed out Viewer for 10m on Twitch.");
    expect(describeDeskMod({ platform: "youtube", actor: "Example", target: "Viewer", action: "ban", durationSeconds: null })).toBe(
      "Example banned Viewer on YouTube.",
    );
    expect(describeDeskMod({ platform: "twitch", actor: "Example", target: "Viewer", action: "delete", durationSeconds: null })).toContain(
      "deleted a message from Viewer",
    );
    expect(describeDeskMod({ platform: "youtube", actor: "Example", target: "Viewer", action: "unban", durationSeconds: null })).toContain(
      "unbanned Viewer on YouTube",
    );
    expect(
      describeDeskMod({ platform: "twitch", actor: "Example", target: "Viewer", action: "warn", durationSeconds: null, reason: "be kind" }),
    ).toBe("Example warned Viewer on Twitch. Reason: be kind");
  });
});

describe("warning commands", () => {
  it("requires a trimmed reason within Twitch's cap", () => {
    expect(parseModerationCommand({ action: "warn", messageId: "m-1", reason: "  be kind  " })).toEqual({
      action: "warn",
      messageId: "m-1",
      reason: "be kind",
    });
    expect(() => parseModerationCommand({ action: "warn", messageId: "m-1" })).toThrow(/reason/);
    expect(() => parseModerationCommand({ action: "warn", messageId: "m-1", reason: "   " })).toThrow(/reason/);
    expect(() => parseModerationCommand({ action: "warn", messageId: "m-1", reason: "x".repeat(501) })).toThrow(/reason/);
  });

  it("folds the desk, moderate, and warning.send reports of one warning into one entry", () => {
    const base: ModAction = {
      id: "desk-warn-1",
      platform: "twitch",
      channel: "examplechannel",
      timestamp: 100_000,
      action: "warn",
      actor: "Example",
      target: "Viewer",
      durationSeconds: null,
      reason: "be kind",
      summary: "Example warned Viewer on Twitch. Reason: be kind",
    };
    expect(duplicateWarning(base, { ...base, id: "mod-2", timestamp: 110_000 })).toBe(true);
    expect(duplicateWarning(base, { ...base, id: "mod-3", actor: "example", target: "viewer", timestamp: 129_999 })).toBe(true);
    expect(duplicateWarning(base, { ...base, id: "mod-4", timestamp: 131_000 })).toBe(false);
    expect(duplicateWarning(base, { ...base, id: "mod-5", reason: "no slurs", timestamp: 110_000 })).toBe(false);
    expect(duplicateWarning(base, { ...base, id: "mod-6", actor: "Other Mod", timestamp: 110_000 })).toBe(false);
    // An acknowledgement carries no reason and never folds into the warning.
    expect(duplicateWarning(base, { ...base, id: "mod-7", reason: "", timestamp: 105_000 })).toBe(false);
    expect(duplicateWarning({ ...base, reason: "" }, { ...base, id: "mod-8", timestamp: 105_000 })).toBe(false);
    // Other actions never fold.
    expect(duplicateWarning({ ...base, action: "ban" }, { ...base, id: "mod-9", action: "ban", timestamp: 110_000 })).toBe(false);
  });

  it("folds reports whose reasons differ only in case or whitespace", () => {
    const base: ModAction = {
      id: "desk-warn-1",
      platform: "twitch",
      channel: "examplechannel",
      timestamp: 100_000,
      action: "warn",
      actor: "Example",
      target: "Viewer",
      durationSeconds: null,
      reason: "be kind",
      summary: "Example warned Viewer on Twitch. Reason: be kind",
    };
    expect(duplicateWarning(base, { ...base, id: "mod-2", reason: "  BE   KIND ", timestamp: 110_000 })).toBe(true);
    expect(duplicateWarning(base, { ...base, id: "mod-3", reason: "Be Kind", timestamp: 110_000 })).toBe(true);
    // A genuinely different reason still does not fold, however it is cased.
    expect(duplicateWarning(base, { ...base, id: "mod-4", reason: "NO SLURS", timestamp: 110_000 })).toBe(false);
  });

  it("gives two EventSub reports the long window, and a desk pairing only the short one", () => {
    const eventsub: ModAction = {
      id: "mod-env-1",
      platform: "twitch",
      channel: "examplechannel",
      timestamp: 100_000,
      action: "warn",
      actor: "Example",
      target: "Viewer",
      durationSeconds: null,
      reason: "be kind",
      summary: "Example warned Viewer. Reason: be kind",
    };
    // A delivery delayed two minutes by a socket replay still folds.
    expect(duplicateWarning(eventsub, { ...eventsub, id: "mod-env-2", timestamp: 220_000 })).toBe(true);
    // Ten minutes apart is two warnings, not one delayed report.
    expect(duplicateWarning(eventsub, { ...eventsub, id: "mod-env-3", timestamp: 700_001 })).toBe(false);
    // The desk record is stamped on a different clock; the pair keeps 30 s.
    expect(duplicateWarning({ ...eventsub, id: "desk-warn-1" }, { ...eventsub, id: "mod-env-4", timestamp: 220_000 })).toBe(false);
  });

  it("logs a fresh warning after the viewer acknowledged the first one", () => {
    const first: ModAction = {
      id: "mod-env-1",
      platform: "twitch",
      channel: "examplechannel",
      timestamp: 100_000,
      action: "warn",
      actor: "Example",
      target: "Viewer",
      durationSeconds: null,
      reason: "be kind",
      summary: "Example warned Viewer. Reason: be kind",
    };
    const ack: ModAction = {
      ...first,
      id: "mod-env-ack",
      timestamp: 110_000,
      reason: "",
      summary: "Viewer acknowledged the warning from Example.",
    };
    const second: ModAction = { ...first, id: "mod-env-2", timestamp: 120_000 };
    expect(isWarningAcknowledgement(ack)).toBe(true);
    expect(isWarningAcknowledgement(first)).toBe(false);
    // No acknowledgement between the reports: the second is a repeat report.
    expect(warningAlreadyLogged([first], second)).toBe(true);
    // The acknowledgement ended the first warning, so the second is new.
    expect(warningAlreadyLogged([first, ack], second)).toBe(false);
    // An acknowledgement for a different viewer is not a barrier.
    expect(warningAlreadyLogged([first, { ...ack, id: "mod-env-ack-2", target: "Someone Else" }], second)).toBe(true);
    // The acknowledgement entry itself never folds into its warning.
    expect(warningAlreadyLogged([first], ack)).toBe(false);
  });
});

describe("scope problem latch", () => {
  it("shows each distinct problem once per grant state", () => {
    const latch = new ScopeProblemLatch();
    const grants = "in:chat:read";
    expect(latch.note("grant the moderator read scopes", grants)).toBe(true);
    expect(latch.note("grant the moderator read scopes", grants)).toBe(false);
    expect(latch.note("grant the moderator read scopes", grants)).toBe(false);
    // A different problem is not swallowed by the first one's latch.
    expect(latch.note("grant channel:read:goals", grants)).toBe(true);
    expect(latch.note("grant channel:read:goals", grants)).toBe(false);
  });

  it("shows a problem again after the grant state changes or the latch resets", () => {
    const latch = new ScopeProblemLatch();
    expect(latch.note("grant the moderator read scopes", "in:chat:read")).toBe(true);
    // Scopes were granted (the fingerprint moved on): the problem may show again.
    expect(latch.note("grant the moderator read scopes", "in:chat:read,moderator:read:warnings")).toBe(true);
    latch.reset();
    expect(latch.note("grant the moderator read scopes", "in:chat:read,moderator:read:warnings")).toBe(true);
  });
});

describe("mod log hints", () => {
  it("shows the YouTube note only while that chat is connected", () => {
    expect(youtubeModLogConnected("live")).toBe(true);
    expect(youtubeModLogConnected("reconnecting")).toBe(true);
    expect(youtubeModLogConnected("idle")).toBe(false);
    expect(youtubeModLogConnected("offline")).toBe(false);
    expect(NOTICE_KINDS.length).toBeGreaterThan(0);
  });
});
