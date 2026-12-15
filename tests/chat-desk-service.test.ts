import { describe, expect, it, vi } from "vitest";
import { ChatDeskService, type ChatDeskDeps } from "../src/main/chat-desk-service";
import { KICK_CHAT_MAX } from "../src/shared/kick/events";
import type { AuthState, ChatMessage, ModAction } from "../src/shared/types";
import type { PlatformSelection } from "../src/shared/platform/selection";

const MESSAGE = "11111111-1111-1111-1111-111111111111";

const LOGGED_OUT: AuthState = {
  loggedIn: false,
  login: null,
  userId: null,
  scopes: [],
  missingScopes: [],
  clientIdSet: true,
};

function selection(enabled: string[]): PlatformSelection {
  return { confirmed: true, enabled };
}

function message(patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: MESSAGE,
    platform: "twitch",
    channel: "otherchannel",
    username: "viewer",
    displayName: "Viewer",
    authorId: "99",
    color: "#ffffff",
    badges: [],
    segments: [{ type: "text", text: "hello" }],
    plainText: "hello",
    timestamp: 1,
    kind: "chat",
    ...patch,
  };
}

function harness(patch: Partial<ChatDeskDeps> = {}) {
  let now = 10_000;
  const sent: { id: string; text: string }[] = [];
  const mods: ModAction[] = [];
  const forgotten: string[] = [];
  const messages = new Map<string, ChatMessage>();
  const deps: ChatDeskDeps = {
    now: () => now,
    settings: () => ({ platforms: selection(["twitch", "youtube", "kick"]), youtubeChannelId: "UCexamplechannel00000001" }),
    auth: () => ({
      ...LOGGED_OUT,
      loggedIn: true,
      login: "caster",
      userId: "42",
      scopes: ["moderator:manage:chat_messages", "moderator:manage:banned_users"],
    }),
    youtubeStatus: () => ({ state: "offline", canSend: false, videoId: undefined }),
    platforms: () => [],
    deliver: vi.fn(async (id, text) => {
      sent.push({ id, text });
      return "ok" as const;
    }),
    kickSnapshot: () => ({ userId: "7", account: "KickCaster" }),
    kickScopes: () => ["moderation:chat_message:manage", "moderation:ban"],
    kickBroadcasterUserId: () => "100",
    kickDeleteMessage: vi.fn(async () => undefined),
    kickBanUser: vi.fn(async () => undefined),
    kickTimeoutUser: vi.fn(async () => undefined),
    kickUnbanUser: vi.fn(async () => undefined),
    youtubeDesk: () => ({ connected: true, channelId: "UCexamplechannel00000001", account: "Tube" }),
    youtubeReady: () => ({ canSend: true }),
    youtubeDeleteMessage: vi.fn(async () => undefined),
    youtubeBanUser: vi.fn(async () => undefined),
    youtubeUnbanUser: vi.fn(async () => undefined),
    requireUser: () => ({ userId: "42" }),
    chatChannel: () => "otherchannel",
    broadcasterId: async () => "77",
    roomId: () => null,
    findMessage: (id) => messages.get(id),
    forgetMessage: (id) => {
      forgotten.push(id);
    },
    deleteChatMessage: vi.fn(async () => undefined),
    banUser: vi.fn(async () => undefined),
    unbanUser: vi.fn(async () => undefined),
    warnUser: vi.fn(async () => undefined),
    pushMod: (action) => {
      mods.push(action);
    },
    ...patch,
  };
  return {
    service: new ChatDeskService(deps),
    deps,
    sent,
    mods,
    forgotten,
    messages,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("chat desk send", () => {
  it("trims a message and sends it to the signed-in Twitch chat", async () => {
    const { service, sent } = harness();
    await expect(service.sendChat("   ")).rejects.toThrow("Message is empty.");
    await expect(service.sendChat("hi", { twitch: false, youtube: false, kick: false })).rejects.toThrow("Pick a platform.");
    await expect(service.sendChat("x".repeat(501))).rejects.toThrow("Twitch messages stop at 500 characters.");
    await service.sendChat("  hello\r\nchat  ");
    expect(sent).toEqual([{ id: "twitch", text: "hello\nchat" }]);
  });

  it("waits 800ms between sends and does not start that wait when a send fails", async () => {
    const sent: { id: string; text: string }[] = [];
    let calls = 0;
    const box = harness({
      deliver: vi.fn(async (id, text) => {
        calls += 1;
        if (calls === 2) throw new Error("blocked");
        sent.push({ id, text });
        return "ok" as const;
      }),
    });
    await box.service.sendChat("first");
    await expect(box.service.sendChat("second")).rejects.toThrow("Wait a moment before sending another message.");
    box.advance(800);
    await expect(box.service.sendChat("second")).rejects.toThrow("blocked");
    await box.service.sendChat("third");
    expect(sent.map((row) => row.text)).toEqual(["first", "third"]);
  });

  it("sends to each asked platform that can take a message, in Twitch, Kick, YouTube order", async () => {
    const { service, sent } = harness({
      youtubeStatus: () => ({ state: "live", canSend: true, videoId: "vid-1" }),
    });
    await service.sendChat("hi", { twitch: true, kick: true, youtube: true });
    expect(sent.map((row) => row.id)).toEqual(["twitch", "kick", "youtube"]);
  });

  it("keeps Kick and YouTube length checks on the platforms that will actually send", async () => {
    const kick = harness({ auth: () => LOGGED_OUT });
    await expect(kick.service.sendChat("x".repeat(KICK_CHAT_MAX + 1), { twitch: false, kick: true })).rejects.toThrow(
      `Kick messages stop at ${KICK_CHAT_MAX} characters.`,
    );
    const youtube = harness({
      auth: () => LOGGED_OUT,
      kickSnapshot: () => ({ userId: null, account: null }),
      youtubeStatus: () => ({ state: "live", canSend: true, videoId: "vid-1" }),
    });
    await expect(youtube.service.sendChat("x".repeat(201), { twitch: false, youtube: true })).rejects.toThrow(
      "YouTube live chat stops at 200 characters.",
    );
    expect(kick.sent).toEqual([]);
    expect(youtube.sent).toEqual([]);
  });

  it("wraps a Kick or YouTube failure when another chat already accepted the message", async () => {
    const kick = harness({
      deliver: vi.fn(async (id) => {
        if (id === "kick") throw new Error("Kick said no.");
        return "ok" as const;
      }),
    });
    await expect(kick.service.sendChat("hi", { twitch: true, kick: true })).rejects.toThrow("Sent on the other chats. Kick said no.");
    const alone = harness({
      auth: () => LOGGED_OUT,
      deliver: vi.fn(async () => {
        throw "nope";
      }),
    });
    await expect(alone.service.sendChat("hi", { twitch: false, kick: true })).rejects.toBe("nope");
    const youtube = harness({
      youtubeStatus: () => ({ state: "live", canSend: true, videoId: "vid-1" }),
      deliver: vi.fn(async (id) => {
        if (id === "youtube") throw new Error("too long for them");
        return "ok" as const;
      }),
    });
    await expect(youtube.service.sendChat("hi", { twitch: true, youtube: true })).rejects.toThrow("Sent on Twitch. too long for them");
  });

  it("leaves the send clock alone when YouTube says the broadcast is not live", async () => {
    const box = harness({
      auth: () => LOGGED_OUT,
      youtubeStatus: () => ({ state: "live", canSend: true, videoId: "vid-1" }),
      deliver: vi.fn(async () => "not-live" as const),
    });
    await box.service.sendChat("hi", { twitch: false, youtube: true });
    await box.service.sendChat("again", { twitch: false, youtube: true });
    expect(box.deps.deliver).toHaveBeenCalledTimes(2);
  });

  it("returns without posting when nobody can take the message", async () => {
    const loggedOut = harness({ auth: () => LOGGED_OUT, kickSnapshot: () => ({ userId: null, account: null }) });
    await expect(loggedOut.service.sendChat("hi")).resolves.toBeUndefined();
    await expect(loggedOut.service.sendChat("hi", { twitch: false, youtube: true })).resolves.toBeUndefined();
    const off = harness({ settings: () => ({ platforms: selection([]), youtubeChannelId: "" }) });
    await expect(off.service.sendChat("hi", { twitch: true, kick: true, youtube: true })).resolves.toBeUndefined();
    expect(loggedOut.sent).toEqual([]);
    expect(off.sent).toEqual([]);
  });
});

describe("chat desk mentions", () => {
  it("lists only chats whose mention list is open", () => {
    const { service } = harness({
      platforms: () => [
        { mentionsOpen: () => false, chatters: () => ({ id: "twitch", label: "Twitch", listed: [{ name: "Ace" }], session: [] }) },
        { chatters: () => ({ id: "closed", label: "Closed", listed: [{ name: "Bee" }], session: [] }) },
        {
          mentionsOpen: () => true,
          chatters: () => ({ id: "youtube", label: "YouTube", listed: [], session: [{ name: "Ace" }, { name: "Dot" }] }),
        },
      ],
    });
    expect(service.mentions("a")).toEqual({
      active: [{ id: "youtube", label: "YouTube" }],
      suggestions: [{ platform: "youtube", label: "YouTube", name: "Ace" }],
    });
  });
});

describe("chat desk moderation", () => {
  it("deletes a Twitch message, records it, and drops it from the feed", async () => {
    const box = harness();
    box.messages.set(MESSAGE, message());
    await box.service.moderate({ action: "delete", messageId: MESSAGE });
    expect(box.deps.deleteChatMessage).toHaveBeenCalledWith("77", "42", MESSAGE);
    expect(box.forgotten).toEqual([MESSAGE]);
    expect(box.mods).toEqual([
      expect.objectContaining({
        id: `desk-delete-${MESSAGE}-10000-0`,
        action: "delete",
        actor: "caster",
        target: "Viewer",
        durationSeconds: null,
        summary: "caster deleted a message from Viewer on Twitch.",
      }),
    ]);
  });

  it("does not record or drop a message when the platform call fails", async () => {
    const box = harness({
      deleteChatMessage: vi.fn(async () => {
        throw new Error("Twitch refused.");
      }),
    });
    box.messages.set(MESSAGE, message());
    await expect(box.service.moderate({ action: "delete", messageId: MESSAGE })).rejects.toThrow("Twitch refused.");
    expect(box.mods).toEqual([]);
    expect(box.forgotten).toEqual([]);
  });

  it("times out, bans, and unbans without removing the line", async () => {
    const box = harness();
    box.messages.set(MESSAGE, message());
    await box.service.moderate({ action: "timeout", messageId: MESSAGE, seconds: 45 });
    await box.service.moderate({ action: "ban", messageId: MESSAGE });
    await box.service.moderate({ action: "unban", messageId: MESSAGE });
    expect(box.deps.banUser).toHaveBeenNthCalledWith(1, "77", "42", "99", 45, "");
    expect(box.deps.banUser).toHaveBeenNthCalledWith(2, "77", "42", "99", null, "");
    expect(box.deps.unbanUser).toHaveBeenCalledWith("77", "42", "99");
    expect(box.forgotten).toEqual([]);
    expect(box.mods.map((row) => row.action)).toEqual(["timeout", "ban", "unban"]);
    expect(box.mods[0]?.durationSeconds).toBe(45);
    expect(box.mods.map((row) => row.id.slice(-1))).toEqual(["0", "1", "2"]);
  });

  it("warns a Twitch viewer with the reason and records it in the mod log", async () => {
    const box = harness({
      auth: () => ({
        ...LOGGED_OUT,
        loggedIn: true,
        login: "caster",
        userId: "42",
        scopes: ["moderator:manage:chat_messages", "moderator:manage:banned_users", "moderator:manage:warnings"],
      }),
    });
    box.messages.set(MESSAGE, message());
    await box.service.moderate({ action: "warn", messageId: MESSAGE, reason: "  be kind  " });
    expect(box.deps.warnUser).toHaveBeenCalledWith("77", "42", "99", "be kind");
    expect(box.mods).toEqual([
      expect.objectContaining({
        action: "warn",
        actor: "caster",
        target: "Viewer",
        reason: "be kind",
        summary: "caster warned Viewer on Twitch. Reason: be kind",
      }),
    ]);
    expect(box.forgotten).toEqual([]);
  });

  it("refuses a warning without the scope, without a reason, or on another platform", async () => {
    const box = harness();
    box.messages.set(MESSAGE, message());
    await expect(box.service.moderate({ action: "warn", messageId: MESSAGE, reason: "be kind" })).rejects.toThrow(
      /moderator:manage:warnings/,
    );
    await expect(box.service.moderate({ action: "warn", messageId: MESSAGE })).rejects.toThrow(/reason/);
    await expect(box.service.moderate({ action: "warn", messageId: MESSAGE, reason: "x".repeat(501) })).rejects.toThrow(/reason/);
    expect(box.deps.warnUser).not.toHaveBeenCalled();

    const youtube = harness({
      youtubeStatus: () => ({ state: "live", canSend: true, videoId: "vid-9" }),
    });
    const youtubeId = "LCC.Emessage01";
    youtube.messages.set(youtubeId, message({ id: youtubeId, platform: "youtube", authorId: "UCviewer0000000000000001" }));
    await expect(youtube.service.moderate({ action: "warn", messageId: youtubeId, reason: "be kind" })).rejects.toThrow(
      /YouTube has no warnings/,
    );
    expect(youtube.deps.warnUser).not.toHaveBeenCalled();
  });

  it("uses the Kick and YouTube calls for those chats", async () => {
    const kick = harness();
    const kickId = "kick_msg_01";
    kick.messages.set(kickId, message({ id: kickId, platform: "kick", authorId: "55" }));
    await kick.service.moderate({ action: "delete", messageId: kickId });
    await kick.service.moderate({ action: "timeout", messageId: kickId, seconds: 60 });
    expect(kick.deps.kickDeleteMessage).toHaveBeenCalledWith(kickId);
    expect(kick.deps.kickTimeoutUser).toHaveBeenCalledWith("55", 60, "");
    expect(kick.mods[0]?.actor).toBe("KickCaster");

    const youtube = harness({
      youtubeStatus: () => ({ state: "live", canSend: true, videoId: "vid-9" }),
    });
    const youtubeId = "LCC.Emessage01";
    youtube.messages.set(youtubeId, message({ id: youtubeId, platform: "youtube", authorId: "UCviewer0000000000000001" }));
    await youtube.service.moderate({ action: "ban", messageId: youtubeId });
    expect(youtube.deps.youtubeBanUser).toHaveBeenCalledWith("UCviewer0000000000000001", null, "vid-9");
    expect(youtube.mods[0]?.summary).toBe("Tube banned Viewer on YouTube.");
  });

  it("refuses a missing line, a switched-off platform, a protected account, and a missing scope", async () => {
    const box = harness();
    await expect(box.service.moderate({ action: "nope", messageId: MESSAGE })).rejects.toThrow("not supported");
    await expect(box.service.moderate({ action: "delete", messageId: MESSAGE })).rejects.toThrow("no longer in the chat");
    box.messages.set(MESSAGE, message());
    const off = harness({ settings: () => ({ platforms: selection([]), youtubeChannelId: "" }) });
    off.messages.set(MESSAGE, message());
    await expect(off.service.moderate({ action: "delete", messageId: MESSAGE })).rejects.toThrow("That platform is turned off.");
    box.messages.set(MESSAGE, message({ username: "otherchannel" }));
    await expect(box.service.moderate({ action: "ban", messageId: MESSAGE })).rejects.toThrow(/broadcaster/);
    const limited = harness({
      auth: () => ({ ...LOGGED_OUT, loggedIn: true, login: "caster", userId: "42", scopes: [] }),
    });
    limited.messages.set(MESSAGE, message());
    await expect(limited.service.moderate({ action: "delete", messageId: MESSAGE })).rejects.toThrow(/moderator:manage:chat_messages/);
    expect(box.deps.deleteChatMessage).not.toHaveBeenCalled();
  });
});
