import { describe, expect, it } from "vitest";
import {
  alertMatches,
  defaultAlertsFile,
  fillAlertTemplate,
  migrateThankYous,
  sampleAlertEvent,
  thankYouMovedToAlerts,
} from "../src/shared/alerts";
import { noteHypeBegin, noteHypeProgress } from "../src/shared/hype-train";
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
