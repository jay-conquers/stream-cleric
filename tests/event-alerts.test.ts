import { describe, expect, it } from "vitest";
import { EventAlerts } from "../src/main/event-alerts";
import type { AlertMedia } from "../src/main/alert-media";
import { tempDir } from "./helpers/tmp";
import {
  addAlertGift,
  alertMatches,
  alertSubscriptions,
  chatThankMovedToAlerts,
  defaultAlertsFile,
  fillAlertTemplate,
  migrateReactions,
  migrateThankYous,
  normalizeAlerts,
  flushAlertGifts,
  retireMovedSpeechKinds,
  sampleAlertEvent,
  thankYouMovedToAlerts,
  withAlertsMuted,
} from "../src/shared/alerts";
import { defaultThanks } from "../src/shared/bot-model";
import { hypeTrainView, noteHypeBegin, noteHypeEnd, noteHypeProgress } from "../src/shared/hype-train";
import { PresentationLock } from "../src/shared/presentation-lock";
import {
  eventFromCharity,
  eventFromChatMessage,
  eventFromGoalBegin,
  eventFromGoalEnd,
  eventFromHypeBegin,
  hypeProgress,
} from "../src/shared/stream-event";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { ChatMessage } from "../src/shared/types";

function line(patch: Partial<ChatMessage>): ChatMessage {
  return {
    id: "m-1",
    platform: "twitch",
    channel: "example",
    username: "ace",
    displayName: "Ace",
    authorId: "7",
    color: "#fff",
    badges: [],
    segments: [],
    plainText: "Ace subscribed",
    timestamp: 1,
    kind: "system",
    ...patch,
  };
}

describe("alert mute", () => {
  it("reads an older file as not muted and leaves every enabled flag alone", () => {
    const file = normalizeAlerts({
      version: 1,
      migratedThankYous: true,
      migratedReactions: true,
      alerts: [{ kind: "follow", enabled: true }, { kind: "sub", enabled: false }],
    });
    expect(file.muted).toBe(false);
    expect(file.alerts.find((alert) => alert.kind === "follow")?.enabled).toBe(true);
    expect(file.alerts.find((alert) => alert.kind === "sub")?.enabled).toBe(false);
    expect(file.alerts.find((alert) => alert.kind === "raid")?.enabled).toBe(false);
    const muted = withAlertsMuted(file, true);
    expect(muted.muted).toBe(true);
    expect(muted.alerts).toBe(file.alerts);
  });
});

describe("alert templates and conditions", () => {
  it("fills the on-screen line and keeps a membership off the subscription alert", () => {
    const file = defaultAlertsFile();
    const follow = file.alerts.find((alert) => alert.kind === "follow");
    const sub = file.alerts.find((alert) => alert.kind === "sub");
    expect(follow?.template).toBe("{user} followed.");
    expect(follow?.enabled).toBe(false);
    const event = { ...sampleAlertEvent("follow"), test: false, actor: { id: "1", login: "ace", displayName: "Ace" } };
    expect(fillAlertTemplate("{user} followed.", event)).toBe("Ace followed.");
    const enabled = { ...sub!, enabled: true };
    expect(alertMatches(enabled, { ...sampleAlertEvent("sub"), test: false })).toBe(true);
    expect(alertMatches(enabled, { ...sampleAlertEvent("membership"), test: false, kind: "membership" })).toBe(false);
  });

  it("matches Rumble follows and rants only when the Rumble flag is on", () => {
    const file = defaultAlertsFile();
    const follow = { ...file.alerts.find((alert) => alert.kind === "follow")!, enabled: true };
    expect(follow.platforms.rumble).toBe(true);
    const rumbleFollow = { ...sampleAlertEvent("follow"), test: false, platform: "rumble" as const };
    expect(alertMatches(follow, rumbleFollow)).toBe(true);
    expect(alertMatches({ ...follow, platforms: { ...follow.platforms, rumble: false } }, rumbleFollow)).toBe(false);

    const rant = { ...file.alerts.find((alert) => alert.kind === "rant")!, enabled: true };
    expect(rant.platforms).toEqual({ twitch: false, youtube: false, kick: false, rumble: true });
    const rantEvent = { ...sampleAlertEvent("rant"), test: false };
    expect(rantEvent.platform).toBe("rumble");
    expect(alertMatches(rant, rantEvent)).toBe(true);
    const gated = { ...rant, minAmount: 10 };
    expect(alertMatches(gated, rantEvent)).toBe(false);
    expect(alertMatches(gated, { ...rantEvent, amount: { minor: 1000, currency: "USD", display: "$10.00" } })).toBe(true);
  });

  it("drops a cheer under the minimum and keeps a larger one", () => {
    const cheer = { ...defaultAlertsFile().alerts.find((alert) => alert.kind === "cheer")!, enabled: true, minAmount: 100 };
    const small = { ...sampleAlertEvent("cheer"), test: false, amount: { minor: 50, currency: "BITS", display: "50 bits" } };
    const large = { ...sampleAlertEvent("cheer"), test: false, amount: { minor: 100, currency: "BITS", display: "100 bits" } };
    expect(alertMatches(cheer, small)).toBe(false);
    expect(alertMatches(cheer, large)).toBe(true);
  });

  it("copies an existing spoken thank-you and does not turn a membership into a sub", () => {
    const tts = {
      ...DEFAULT_BUILTIN_TTS,
      events: true,
      eventKinds: ["follow", "sub"],
      templates: { ...DEFAULT_BUILTIN_TTS.templates, follow: "Welcome {name}." },
      bitsMin: 50,
      readSubMessage: false,
    };
    const migrated = migrateThankYous(defaultAlertsFile(), tts);
    const follow = migrated.alerts.find((alert) => alert.kind === "follow");
    const sub = migrated.alerts.find((alert) => alert.kind === "sub");
    const member = migrated.alerts.find((alert) => alert.kind === "membership");
    expect(follow).toMatchObject({ enabled: true, speak: true, speakTemplate: "Welcome {name}." });
    expect(sub?.speakTemplate).not.toContain("{message}");
    expect(member?.enabled).toBe(false);
    expect(migrated.alerts.find((alert) => alert.kind === "cheer")?.minAmount).toBe(50);
    expect(thankYouMovedToAlerts("follow")).toBe(true);
    expect(thankYouMovedToAlerts("membership")).toBe(false);
    expect(migrated.alerts.find((alert) => alert.kind === "cheer")?.enabled).toBe(false);
    expect(migrateThankYous(migrated, tts).alerts.find((alert) => alert.kind === "raid")?.enabled).toBe(false);
  });

  it("copies saved thank-you wording but leaves every alert off when speech events are off", () => {
    const templates = {
      ...DEFAULT_BUILTIN_TTS.templates,
      follow: "Thanks for the follow, {name}.",
      sub: "Thanks for the sub, {name}.",
      cheer: "Thanks for the bits, {name}.",
    };
    const switchedOff = migrateThankYous(defaultAlertsFile(), {
      ...DEFAULT_BUILTIN_TTS,
      events: false,
      eventKinds: ["follow", "sub", "cheer"],
      templates,
    });
    const noneSelected = migrateThankYous(defaultAlertsFile(), {
      ...DEFAULT_BUILTIN_TTS,
      events: true,
      eventKinds: [],
      templates,
    });
    for (const migrated of [switchedOff, noneSelected]) {
      for (const alert of migrated.alerts) {
        expect(alert.enabled, alert.kind).toBe(false);
        expect(alert.speak, alert.kind).toBe(false);
      }
      expect(migrated.alerts.find((alert) => alert.kind === "follow")?.speakTemplate).toBe("Thanks for the follow, {name}.");
      expect(migrated.alerts.find((alert) => alert.kind === "sub")?.speakTemplate).toBe("Thanks for the sub, {name}.");
      expect(migrated.alerts.find((alert) => alert.kind === "cheer")?.speakTemplate).toBe("Thanks for the bits, {name}.");
    }
    const followOnly = migrateThankYous(defaultAlertsFile(), {
      ...DEFAULT_BUILTIN_TTS,
      events: true,
      eventKinds: ["follow"],
      templates,
    });
    expect(followOnly.alerts.find((alert) => alert.kind === "follow")).toMatchObject({ enabled: true, speak: true });
    expect(followOnly.alerts.find((alert) => alert.kind === "sub")).toMatchObject({ enabled: false, speak: false, speakTemplate: "Thanks for the sub, {name}." });
  });

  it("copies bot chat thank-yous and the remaining speech lines once, without turning chat into an on-screen alert", () => {
    const thanks = defaultThanks();
    thanks.follow = { enabled: true, template: "Hey {user}" };
    thanks.raid = { enabled: false, template: "Welcome {user} raiders" };
    thanks.redemption = { enabled: true, template: "Thanks for spending points, {user}!" };
    const tts = {
      ...DEFAULT_BUILTIN_TTS,
      events: true,
      eventKinds: ["stream-online", "redemption", "follow"],
      templates: {
        ...DEFAULT_BUILTIN_TTS.templates,
        "stream-online": "We are live.",
        redemption: "{name} redeemed {message}.",
      },
      triggerPlatforms: {
        ...DEFAULT_BUILTIN_TTS.triggerPlatforms,
        "stream-online": { twitch: true, youtube: false, kick: false },
      },
    };
    const once = migrateReactions(defaultAlertsFile(), tts, thanks);
    expect(once.migratedReactions).toBe(true);
    expect(once.alerts.find((alert) => alert.kind === "follow")).toMatchObject({
      enabled: false,
      chat: true,
      chatTemplate: "Hey {user}",
    });
    expect(once.alerts.find((alert) => alert.kind === "raid")).toMatchObject({
      chat: false,
      chatTemplate: "Welcome {user} raiders",
    });
    expect(once.alerts.find((alert) => alert.kind === "stream.online")).toMatchObject({
      enabled: true,
      speak: true,
      speakTemplate: "We are live.",
      platforms: { twitch: true, youtube: false, kick: false },
    });
    expect(once.alerts.find((alert) => alert.kind === "redeem")).toMatchObject({
      enabled: true,
      speak: true,
      speakTemplate: "{name} redeemed {message}.",
      chat: true,
      chatTemplate: "Thanks for spending points, {user}!",
    });
    expect(once.alerts.find((alert) => alert.kind === "stream.offline")?.enabled).toBe(false);
    const changed = {
      ...tts,
      templates: { ...tts.templates, "stream-online": "CHANGED" },
    };
    const again = migrateReactions(once, changed, { ...thanks, follow: { enabled: false, template: "nope" } });
    expect(again).toBe(once);
    expect(thankYouMovedToAlerts("stream-online")).toBe(true);
    expect(thankYouMovedToAlerts("redemption")).toBe(true);
    expect(thankYouMovedToAlerts("follow")).toBe(true);
    expect(chatThankMovedToAlerts("follow")).toBe(true);
    expect(chatThankMovedToAlerts("redemption")).toBe(true);
    expect(chatThankMovedToAlerts("superchat")).toBe(false);
    const retired = retireMovedSpeechKinds(tts);
    expect(retired.eventKinds).toEqual([]);
    expect(retired.events).toBe(false);
    expect(retireMovedSpeechKinds(retired)).toBe(retired);
  });

  it("matches tip, kick, milestone, and stream start and end alerts", () => {
    const file = defaultAlertsFile();
    const arm = (kind: string) => ({ ...file.alerts.find((alert) => alert.kind === kind)!, enabled: true });
    const tip = { ...sampleAlertEvent("tip"), test: false };
    expect(tip.kind).toBe("tip");
    expect(tip.platform).toBe("donation");
    expect(alertMatches(arm("tip"), tip)).toBe(true);
    expect(alertMatches({ ...arm("tip"), minAmount: 10 }, { ...tip, amount: { minor: 100, currency: "USD", display: "1.00 USD" } })).toBe(false);
    const kicks = { ...sampleAlertEvent("kicks"), test: false };
    expect(alertMatches(arm("kicks"), kicks)).toBe(true);
    expect(alertMatches(arm("kicks"), { ...kicks, platform: "twitch" })).toBe(false);
    const milestone = { ...sampleAlertEvent("milestone"), test: false };
    expect(alertMatches(arm("milestone"), milestone)).toBe(true);
    expect(alertMatches(arm("milestone"), { ...milestone, platform: "twitch" })).toBe(false);
    expect(alertMatches(arm("stream.online"), { ...sampleAlertEvent("stream.online"), test: false })).toBe(true);
    expect(alertMatches(arm("stream.offline"), { ...sampleAlertEvent("stream.offline"), test: false })).toBe(true);
    const chatOnly = { ...arm("follow"), enabled: false, chat: true };
    expect(alertMatches(chatOnly, { ...sampleAlertEvent("follow"), test: false })).toBe(true);
    const subs = alertSubscriptions({
      ...file,
      alerts: file.alerts.map((alert) => alert.kind === "tip" || alert.kind === "stream.online" ? { ...alert, enabled: true } : alert),
    });
    expect(subs.tip).toBe(true);
    expect(subs.stream).toBe(true);
    expect(eventFromChatMessage(line({ platform: "youtube", noticeKind: "milestone", plainText: "12 months" }))?.kind).toBe("milestone");
    expect(eventFromChatMessage(line({ noticeKind: "stream-online", plainText: "Evening stream" }))?.kind).toBe("stream.online");
    expect(eventFromChatMessage(line({ noticeKind: "stream-offline", plainText: "Stream ended" }))?.kind).toBe("stream.offline");
    const redeem = eventFromChatMessage(line({ noticeKind: "redemption", notice: "Hydrate", amount: "50 pts", plainText: "Ace redeemed Hydrate" }));
    expect(redeem?.kind).toBe("redeem");
    expect(redeem?.text).toBe("50 pts");
  });
});

describe("gift grouping", () => {
  it("keeps the same display name on different platforms separate, and still groups on one platform", () => {
    const twitchGift = {
      ...sampleAlertEvent("gift", 1_000),
      test: false,
      platform: "twitch" as const,
      count: 2,
      actor: { id: "1", login: "sam-twitch", displayName: "Sam" },
    };
    const rumbleGift = {
      ...sampleAlertEvent("gift", 1_500),
      test: false,
      id: "rumble-gift-1",
      sourceId: "rumble-gift-1",
      platform: "rumble" as const,
      count: 3,
      actor: { id: "9", login: "sam-rumble", displayName: "Sam" },
    };
    let grouped = addAlertGift([], twitchGift, 1_000, 4_000);
    grouped = addAlertGift(grouped.holds, rumbleGift, 1_500, 4_000);
    expect(grouped.holds).toHaveLength(2);
    expect(grouped.ready).toEqual([]);
    const separate = flushAlertGifts(grouped.holds);
    expect(separate.map((event) => [event.platform, event.count])).toEqual([["twitch", 2], ["rumble", 3]]);

    // The same Sam gifting again on Twitch inside the window still groups.
    grouped = addAlertGift(grouped.holds, { ...twitchGift, id: "twitch-gift-2", sourceId: "twitch-gift-2", count: 4 }, 2_000, 4_000);
    expect(grouped.holds).toHaveLength(2);
    const merged = flushAlertGifts(grouped.holds);
    expect(merged.map((event) => [event.platform, event.count])).toEqual([["twitch", 6], ["rumble", 3]]);
  });
});

describe("raid and shared-chat guards", () => {
  it("does not make a raid event for unraid or a shared-chat raid", () => {
    expect(eventFromChatMessage(line({ noticeKind: "raid", noticeId: "unraid", plainText: "Ace raid ended" }))).toBeNull();
    expect(eventFromChatMessage(line({ noticeKind: "raid", noticeId: "shared_chat_raid", plainText: "Ace is raiding" }))).toBeNull();
    expect(eventFromChatMessage(line({ noticeKind: "raid", noticeId: "raid", amount: "12 viewers", plainText: "Ace is raiding" }))?.kind).toBe("raid");
  });
});

describe("new twitch events", () => {
  it("maps a hype train start and alerts once per new record level", () => {
    const begin = eventFromHypeBegin({
      id: "train-1",
      broadcaster_user_login: "example",
      level: 1,
      all_time_high_level: 2,
    });
    expect(begin?.kind).toBe("hype-train-begin");
    expect(begin?.fields?.all_time_high_level).toBe("2");
    expect(hypeProgress({ id: "train-1", level: 2 })).toEqual({ id: "train-1", level: 2 });
    const started = noteHypeBegin([], begin!);
    expect(started.record).toBeNull();
    const again = noteHypeProgress(started.trains, "train-1", 2);
    expect(again.record).toBeNull();
    const record = noteHypeProgress(again.trains, "train-1", 3);
    expect(record.record?.kind).toBe("hype-train-record");
    expect(record.record?.fields?.all_time_high_level).toBe("3");
    expect(noteHypeProgress(record.trains, "train-1", 3).record).toBeNull();
    expect(fillAlertTemplate("Level {all_time_high_level}.", record.record!)).toBe("Level 3.");
  });

  it("seeds the record from a mid-flight progress payload that carries the all-time high", () => {
    expect(hypeProgress({ id: "train-9", level: 3, all_time_high_level: 2 })).toEqual({ id: "train-9", level: 3, allTimeHighLevel: 2 });
    const joined = hypeProgress({ id: "train-9", level: 3, all_time_high_level: 2 })!;
    const noted = noteHypeProgress([], joined.id, joined.level, Date.now(), joined.allTimeHighLevel ?? null);
    expect(noted.record?.kind).toBe("hype-train-record");
    expect(hypeTrainView(noted.trains, "train-9")).toEqual({ id: "train-9", level: 3, allTimeHigh: 2, record: true });
    const below = hypeProgress({ id: "train-10", level: 2, all_time_high_level: 3 })!;
    const quiet = noteHypeProgress([], below.id, below.level, Date.now(), below.allTimeHighLevel ?? null);
    expect(quiet.record).toBeNull();
    expect(hypeTrainView(quiet.trains, "train-10")).toEqual({ id: "train-10", level: 2, allTimeHigh: 3, record: false });
    // A begin's high, once known, is not overwritten by a later progress payload.
    const begin = eventFromHypeBegin({ id: "train-11", broadcaster_user_login: "example", level: 1, all_time_high_level: 4 });
    const started = noteHypeBegin([], begin!);
    const progressed = noteHypeProgress(started.trains, "train-11", 2, Date.now(), 1);
    expect(hypeTrainView(progressed.trains, "train-11")?.allTimeHigh).toBe(4);
  });

  it("builds the dashboard hype train view and forgets the train when it ends", () => {
    const begin = eventFromHypeBegin({ id: "train-1", broadcaster_user_login: "example", level: 1, all_time_high_level: 2 });
    const started = noteHypeBegin([], begin!);
    expect(hypeTrainView(started.trains, "train-1")).toEqual({ id: "train-1", level: 1, allTimeHigh: 2, record: false });
    const progressed = noteHypeProgress(started.trains, "train-1", 3);
    expect(hypeTrainView(progressed.trains, "train-1")).toEqual({ id: "train-1", level: 3, allTimeHigh: 2, record: true });
    expect(hypeTrainView(progressed.trains, "someone-else")).toBeNull();
    expect(hypeTrainView(progressed.trains, null)).toBeNull();
    expect(noteHypeEnd(progressed.trains, "train-1")).toEqual([]);
    expect(noteHypeEnd(progressed.trains, "someone-else")).toHaveLength(1);
  });

  it("maps a goal start and only an achieved goal end", () => {
    const begin = eventFromGoalBegin({ id: "g-1", broadcaster_user_login: "example", type: "follow", description: "More follows", target_amount: 10 });
    expect(begin?.fields).toMatchObject({ goal_type: "followers", target_amount: "10" });
    expect(eventFromGoalEnd({ id: "g-1", is_achieved: false, type: "follow", target_amount: 10 })).toBeNull();
    expect(eventFromGoalEnd({ id: "g-1", is_achieved: true, type: "follow", target_amount: 10, broadcaster_user_login: "example" })?.kind).toBe("goal-end");
  });

  it("maps a charity donation", () => {
    const event = eventFromCharity({
      id: "don-1",
      broadcaster_user_login: "example",
      user_id: "9",
      user_login: "ace",
      user_name: "Ace",
      charity_name: "Example charity",
      amount: { value: 550, decimal_places: 2, currency: "USD" },
    });
    expect(event?.kind).toBe("charity");
    expect(event?.amount).toMatchObject({ minor: 550, currency: "USD", display: "5.50 USD" });
    expect(fillAlertTemplate("{username} donated {amount} to {charity_name}.", event!)).toBe("Ace donated 5.50 USD to Example charity.");
  });
});

describe("playback lock", () => {
  it("holds the next alert until speech finishes, and lets alert speech run inside the alert", async () => {
    const lock = new PresentationLock();
    const order: string[] = [];
    const speech = (async () => {
      await lock.acquire("speech");
      order.push("speech");
      await Promise.resolve();
      lock.release();
    })();
    const alert = (async () => {
      await lock.acquire("alert");
      order.push("alert");
      order.push("alert-speech");
      lock.release();
    })();
    await Promise.all([speech, alert]);
    expect(order).toEqual(["speech", "alert", "alert-speech"]);
  });
});

describe("event reaction playback", () => {
  it("posts a chat thank once and does not also speak when only the chat reply is on", async () => {
    const said: string[] = [];
    let spoken = 0;
    let frames = 0;
    const alerts = new EventAlerts({
      dir: tempDir("cleric-alert-chat-"),
      media: {} as AlertMedia,
      lock: new PresentationLock(),
      speech: { offer: () => { spoken += 1; return { ok: true }; } },
      holdClip: () => "",
      registerClips: () => undefined,
      broadcast: () => { frames += 1; },
      overlayCount: () => 1,
      say: (_platform, text) => said.push(text),
      log: { info() {}, error() {} },
    });
    const file = defaultAlertsFile();
    await alerts.save({
      ...file,
      migratedReactions: true,
      alerts: file.alerts.map((alert) => alert.kind === "follow" ? { ...alert, enabled: false, chat: true, chatTemplate: "Hey {user}" } : alert),
    });
    expect(chatThankMovedToAlerts("follow")).toBe(true);
    expect(thankYouMovedToAlerts("follow")).toBe(true);
    alerts.offer({ ...sampleAlertEvent("follow"), test: false });
    await until(() => said.length === 1);
    expect(said).toEqual(["Hey Test"]);
    expect(spoken).toBe(0);
    expect(frames).toBe(0);
  });

  it("never posts a chat thank for a Rumble event — read-only, and it must not leak onto Twitch", async () => {
    const said: { platform: string; text: string }[] = [];
    const alerts = new EventAlerts({
      dir: tempDir("cleric-alert-rumble-"),
      media: {} as AlertMedia,
      lock: new PresentationLock(),
      speech: { offer: () => ({ ok: true }) },
      holdClip: () => "",
      registerClips: () => undefined,
      broadcast: () => undefined,
      overlayCount: () => 1,
      say: (platform, text) => said.push({ platform, text }),
      log: { info() {}, error() {} },
    });
    const file = defaultAlertsFile();
    await alerts.save({
      ...file,
      migratedReactions: true,
      alerts: file.alerts.map((alert) => alert.kind === "follow" ? { ...alert, enabled: false, chat: true, chatTemplate: "Hey {user}" } : alert),
    });
    alerts.offer({ ...sampleAlertEvent("follow"), platform: "rumble", test: false });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(said).toEqual([]);
  });

  it("mutes the on-screen alert without turning saved alerts off, and still plays a test", async () => {
    let frames = 0;
    let spoken = 0;
    const said: string[] = [];
    const alerts = new EventAlerts({
      dir: tempDir("cleric-alert-mute-"),
      media: {} as AlertMedia,
      lock: new PresentationLock(),
      speech: {
        offer: (request) => {
          spoken += 1;
          request.onDone?.();
          return { ok: true };
        },
      },
      holdClip: () => "",
      registerClips: () => undefined,
      broadcast: () => { frames += 1; },
      overlayCount: () => 1,
      say: (_platform, text) => said.push(text),
      log: { info() {}, error() {} },
    });
    const file = defaultAlertsFile();
    const saved = await alerts.save({
      ...file,
      muted: true,
      migratedReactions: true,
      alerts: file.alerts.map((alert) => alert.kind === "follow"
        ? { ...alert, enabled: true, speak: true, chat: true, chatTemplate: "Hey {user}", durationMs: 1000, fade: false }
        : alert),
    });
    expect(saved.muted).toBe(true);
    expect(saved.alerts.find((alert) => alert.kind === "follow")?.enabled).toBe(true);
    expect(saved.alerts.find((alert) => alert.kind === "sub")?.enabled).toBe(false);
    alerts.offer({ ...sampleAlertEvent("follow"), test: false });
    await until(() => said.length === 1);
    expect(said).toEqual(["Hey Test"]);
    expect(frames).toBe(0);
    expect(spoken).toBe(0);
    expect(alerts.screen().alerts.find((alert) => alert.kind === "follow")?.enabled).toBe(true);
    await alerts.test(saved.alerts.find((alert) => alert.kind === "follow"));
    expect(frames).toBe(1);
    expect(spoken).toBe(1);
    expect(alerts.screen().muted).toBe(true);
    expect(alerts.screen().alerts.find((alert) => alert.kind === "sub")?.enabled).toBe(false);
  });
});

async function until(ready: () => boolean): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > 4_000) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}
