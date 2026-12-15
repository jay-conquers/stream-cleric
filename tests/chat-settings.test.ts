import { describe, expect, it } from "vitest";
import {
  canManageChatSettings,
  canManageShieldMode,
  canReadShieldMode,
  chatSettingsFromRecord,
  chatSettingsPatchBody,
  chatSettingsPatchProblem,
  readChatSettingsPatch,
  shieldModeFromRecord,
} from "../src/shared/chat-settings";
import { shieldModeFromEvent } from "../src/shared/parsers/eventsub-events";

describe("chat settings records", () => {
  it("parses a Helix chat settings row, keeping null durations null", () => {
    expect(
      chatSettingsFromRecord({
        broadcaster_id: "42",
        slow_mode: true,
        slow_mode_wait_time: 30,
        follower_mode: false,
        follower_mode_duration: null,
        subscriber_mode: true,
        emote_mode: false,
        unique_chat_mode: true,
        non_moderator_chat_delay: true,
        non_moderator_chat_delay_duration: 5,
      }),
    ).toEqual({
      slowMode: true,
      slowModeWaitSeconds: 30,
      followerMode: false,
      followerModeDurationMinutes: null,
      subscriberMode: true,
      emoteMode: false,
      uniqueChatMode: true,
      nonModeratorChatDelay: true,
      nonModeratorChatDelaySeconds: 5,
    });
    expect(chatSettingsFromRecord(null)).toBeNull();
    expect(chatSettingsFromRecord({})?.slowModeWaitSeconds).toBeNull();
  });

  it("parses Shield Mode status, treating empty strings as never on", () => {
    expect(
      shieldModeFromRecord({ is_active: true, moderator_name: "Cool Mod", moderator_login: "coolmod", last_activated_at: "2026-11-23T18:00:00.000Z" }),
    ).toEqual({ active: true, moderatorName: "Cool Mod", lastActivatedAt: Date.parse("2026-11-23T18:00:00.000Z") });
    expect(shieldModeFromRecord({ is_active: false, moderator_name: "", moderator_login: "", last_activated_at: "" })).toEqual({
      active: false,
      moderatorName: "",
      lastActivatedAt: null,
    });
    expect(shieldModeFromRecord(null)).toBeNull();
  });

  it("reads the shield EventSub topics into flips", () => {
    const begin = shieldModeFromEvent(
      { metadata: { message_timestamp: "2026-11-23T18:00:00.000Z" }, payload: { event: { moderator_user_name: "Cool Mod", started_at: "2026-11-23T18:00:05.000Z" } } },
      "channel.shield_mode.begin",
      999,
    );
    expect(begin).toEqual({ active: true, moderatorName: "Cool Mod", at: Date.parse("2026-11-23T18:00:05.000Z") });
    const end = shieldModeFromEvent(
      { payload: { event: { moderator_user_login: "coolmod", ended_at: "2026-11-23T19:00:00.000Z" } } },
      "channel.shield_mode.end",
      999,
    );
    expect(end).toEqual({ active: false, moderatorName: "coolmod", at: Date.parse("2026-11-23T19:00:00.000Z") });
    expect(shieldModeFromEvent({ payload: {} }, "channel.shield_mode.begin", 999)).toBeNull();
  });
});

describe("chat settings patches", () => {
  it("keeps only known, well-typed fields from an untrusted patch", () => {
    expect(
      readChatSettingsPatch({ slowMode: true, slowModeWaitSeconds: 45, emoteMode: "yes", uniqueChatMode: false, extra: 1 }),
    ).toEqual({ slowMode: true, slowModeWaitSeconds: 45, uniqueChatMode: false });
    expect(readChatSettingsPatch(null)).toEqual({});
    expect(readChatSettingsPatch("nope")).toEqual({});
  });

  it("builds the PATCH body with only the changed fields, in Twitch's names", () => {
    expect(chatSettingsPatchBody({ slowMode: true, slowModeWaitSeconds: 45, emoteMode: true })).toEqual({
      slow_mode: true,
      slow_mode_wait_time: 45,
      emote_mode: true,
    });
    expect(chatSettingsPatchBody({})).toEqual({});
  });

  it("refuses durations without their mode, and out-of-range values", () => {
    expect(chatSettingsPatchProblem({ slowModeWaitSeconds: 30 })).toMatch(/slow mode on/i);
    expect(chatSettingsPatchProblem({ slowMode: true, slowModeWaitSeconds: 2 })).toMatch(/3 to 120/);
    expect(chatSettingsPatchProblem({ slowMode: true, slowModeWaitSeconds: 121 })).toMatch(/3 to 120/);
    expect(chatSettingsPatchProblem({ slowMode: true, slowModeWaitSeconds: 30 })).toBeNull();
    expect(chatSettingsPatchProblem({ followerModeDurationMinutes: 10 })).toMatch(/follower-only on/i);
    expect(chatSettingsPatchProblem({ followerMode: true, followerModeDurationMinutes: 129_601 })).toMatch(/129600/);
    expect(chatSettingsPatchProblem({ followerMode: true, followerModeDurationMinutes: 0 })).toBeNull();
    expect(chatSettingsPatchProblem({ emoteMode: true })).toBeNull();
  });

  it("reads the manage scopes, with the manage shield scope covering reads", () => {
    expect(canManageChatSettings(["moderator:manage:chat_settings"])).toBe(true);
    expect(canManageChatSettings(["moderator:read:chat_settings"])).toBe(false);
    expect(canManageShieldMode(["moderator:manage:shield_mode"])).toBe(true);
    expect(canManageShieldMode(["moderator:read:shield_mode"])).toBe(false);
    expect(canReadShieldMode(["moderator:read:shield_mode"])).toBe(true);
    expect(canReadShieldMode(["moderator:manage:shield_mode"])).toBe(true);
    expect(canReadShieldMode([])).toBe(false);
    expect(canReadShieldMode(undefined)).toBe(false);
  });
});
