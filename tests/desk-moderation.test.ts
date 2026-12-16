import { describe, expect, it } from "vitest";
import { Runtime } from "../src/main/runtime";
import { YOUTUBE_OAUTH_SCOPE } from "../src/shared/platform/youtube-oauth";
import type { ChatMessage, ConnectionStatus } from "../src/shared/types";
import { bodyOf, fetchRouter, json, noContent, until, type FetchHandler } from "./helpers/fetch-router";
import { tempDir, writeJson } from "./helpers/bot";

const MESSAGE = "11111111-1111-1111-1111-111111111111";
const VIEWER = "UCviewer0000000000000001";
const OWNER = "UCexamplechannel00000001";

function desk(options: { scopes?: string[]; youtube?: boolean; handler?: FetchHandler } = {}) {
  const dir = tempDir("cleric-mod-");
  writeJson(dir, "settings.json", { twitchChannel: "examplechannel", youtubeChannelId: OWNER, twitchClientId: "client1234567890" });
  writeJson(dir, "tokens.json", {
    clientId: "client1234567890",
    accessToken: "desk-access-TESTTOKEN",
    refreshToken: "desk-refresh-TESTTOKEN",
    expiresAt: Date.now() + 24 * 3600_000,
    scopes: options.scopes ?? [
      "chat:read",
      "user:write:chat",
      "moderator:manage:chat_messages",
      "moderator:manage:banned_users",
      "moderator:manage:warnings",
      "moderator:read:chatters",
    ],
    userId: "42",
    login: "examplechannel",
  });
  if (options.youtube) {
    writeJson(dir, "youtube-tokens.json", {
      clientId: "google-client",
      accessToken: "ya29.youtube-TESTTOKEN",
      refreshToken: "youtube-refresh-TESTTOKEN",
      expiresAt: Date.now() + 24 * 3600_000,
      scopes: [YOUTUBE_OAUTH_SCOPE],
      channelId: OWNER,
      title: "Example",
    });
  }
  const { fetchImpl, calls } = fetchRouter(async (request) => {
    const handled = options.handler ? await options.handler(request) : undefined;
    if (handled) return handled;
    if (request.where.endsWith("/moderation/chat") && request.method === "DELETE") return noContent();
    if (request.where.endsWith("/moderation/warnings") && request.method === "POST") return json({ data: [{ user_id: "99" }] });
    if (request.where.endsWith("/moderation/bans") && request.method === "POST") return json({ data: [{ user_id: "99" }] });
    if (request.where.endsWith("/moderation/bans") && request.method === "DELETE") return noContent();
    if (request.where.endsWith("/chat/chatters")) {
      const after = request.query.get("after");
      if (!after) {
        return json({ data: [{ user_id: "1", user_login: "ace", user_name: "Ace" }], pagination: { cursor: "page-2" } });
      }
      return json({ data: [{ user_id: "2", user_login: "cedar", user_name: "Cedar" }], pagination: {} });
    }
    if (request.where.includes("/liveBroadcasts")) {
      return json({
        items: [{ id: "videoid123", snippet: { title: "Example live", liveChatId: "chat-9" }, status: { lifeCycleStatus: "live" } }],
      });
    }
    if (request.where.includes("/liveChat/bans") && request.method === "POST") return json({ id: "ban-9" });
    if (request.where.includes("/liveChat/bans") && request.method === "DELETE") return noContent();
    if (request.where.includes("/liveChat/messages") && request.method === "DELETE") return noContent();
    return undefined;
  });
  const runtime = new Runtime({ dir, version: "0.9.0", fetchImpl });
  const internals = runtime as unknown as {
    acceptChat(message: ChatMessage): void;
    refreshChatters(): Promise<void>;
    status: ConnectionStatus;
  };
  return { runtime, calls, internals };
}

function chat(patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: MESSAGE,
    platform: "twitch",
    channel: "examplechannel",
    username: "viewer",
    displayName: "Viewer",
    authorId: "99",
    color: "#ffffff",
    badges: [],
    segments: [{ type: "text", text: "hello" }],
    plainText: "hello",
    timestamp: Date.now(),
    kind: "chat",
    ...patch,
  };
}

describe("desk moderation", () => {
  it("deletes, times out, bans, and unbans through Helix and writes the mod log", async () => {
    const { runtime, calls, internals } = desk();
    internals.acceptChat(chat());
    await runtime.moderate({ action: "delete", messageId: MESSAGE });
    await runtime.moderate({ action: "timeout", messageId: MESSAGE, seconds: 45 });
    await runtime.moderate({ action: "ban", messageId: MESSAGE });
    await runtime.moderate({ action: "unban", messageId: MESSAGE });

    const deleted = calls.find((call) => call.where.endsWith("/moderation/chat"));
    expect(deleted?.method).toBe("DELETE");
    expect(deleted?.query.get("broadcaster_id")).toBe("42");
    expect(deleted?.query.get("moderator_id")).toBe("42");
    expect(deleted?.query.get("message_id")).toBe(MESSAGE);
    expect(bodyOf(deleted)).toBeUndefined();

    const bans = calls.filter((call) => call.where.endsWith("/moderation/bans") && call.method === "POST");
    expect(bodyOf(bans[0])).toEqual({ data: { user_id: "99", duration: 45 } });
    expect(bodyOf(bans[1])).toEqual({ data: { user_id: "99" } });
    const unban = calls.find((call) => call.where.endsWith("/moderation/bans") && call.method === "DELETE");
    expect(unban?.query.get("user_id")).toBe("99");

    const log = runtime.snapshot().modLog;
    expect(log.map((entry) => entry.action)).toEqual(["delete", "timeout", "ban", "unban"]);
    expect(log[1]).toMatchObject({ actor: "examplechannel", target: "Viewer", durationSeconds: 45, platform: "twitch" });
    expect(log[1]?.summary).toBe("examplechannel timed out Viewer for 45s on Twitch.");
    expect(runtime.snapshot().messages[0]?.deleted).toBe(true);
    const leaked = calls.some((call) => `${call.url}\n${call.body}`.includes("desk-access-TESTTOKEN"));
    expect(leaked).toBe(false);
  });

  it("warns through Helix with the reason and writes the mod log", async () => {
    const { runtime, calls, internals } = desk();
    internals.acceptChat(chat());
    await runtime.moderate({ action: "warn", messageId: MESSAGE, reason: "be kind" });
    const warn = calls.find((call) => call.where.endsWith("/moderation/warnings"));
    expect(warn?.method).toBe("POST");
    expect(warn?.query.get("broadcaster_id")).toBe("42");
    expect(warn?.query.get("moderator_id")).toBe("42");
    expect(bodyOf(warn)).toEqual({ data: { user_id: "99", reason: "be kind" } });
    const log = runtime.snapshot().modLog;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: "warn", actor: "examplechannel", target: "Viewer", reason: "be kind" });
    expect(log[0]?.summary).toBe("examplechannel warned Viewer on Twitch. Reason: be kind");

    const limited = desk({ scopes: ["chat:read", "user:write:chat", "moderator:manage:chat_messages", "moderator:manage:banned_users"] });
    limited.internals.acceptChat(chat());
    await expect(limited.runtime.moderate({ action: "warn", messageId: MESSAGE, reason: "be kind" })).rejects.toThrow(
      /moderator:manage:warnings/,
    );
    expect(limited.calls.filter((call) => call.where.includes("/moderation/warnings"))).toEqual([]);
    expect(limited.runtime.snapshot().modLog).toEqual([]);
  });

  it("seeds the unban queue from Helix, resolves through a PATCH, and writes the mod log", async () => {
    const unbanHandler: FetchHandler = async (request) => {
      if (request.where.endsWith("/moderation/unban_requests") && request.method === "GET") {
        return json({
          data: [
            {
              id: "req-1",
              user_id: "99",
              user_login: "troll",
              user_name: "Troll",
              text: "sorry, my brother did it",
              created_at: "2026-06-01T18:00:00Z",
              status: "pending",
            },
          ],
          pagination: {},
        });
      }
      if (request.where.endsWith("/moderation/unban_requests") && request.method === "PATCH") {
        return json({ data: [{ id: "req-1", status: "approved" }] });
      }
      return undefined;
    };
    const scopes = [
      "chat:read",
      "user:write:chat",
      "moderator:manage:chat_messages",
      "moderator:manage:banned_users",
      "moderator:manage:warnings",
      "moderator:manage:unban_requests",
      "moderator:read:chatters",
    ];
    const { runtime, calls } = desk({ scopes, handler: unbanHandler });
    await runtime.refreshUnbanRequests();
    expect(runtime.snapshot().unbanRequests).toEqual([
      { id: "req-1", userId: "99", userLogin: "troll", userName: "Troll", text: "sorry, my brother did it", createdAt: Date.parse("2026-06-01T18:00:00Z") },
    ]);
    const list = calls.find((call) => call.where.endsWith("/moderation/unban_requests"));
    expect(list?.method).toBe("GET");
    expect(list?.query.get("status")).toBe("pending");
    expect(list?.query.get("broadcaster_id")).toBe("42");
    expect(list?.query.get("moderator_id")).toBe("42");

    await runtime.resolveUnbanRequest("req-1", "approved", "welcome back");
    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.where.endsWith("/moderation/unban_requests")).toBe(true);
    expect(patch?.query.get("unban_request_id")).toBe("req-1");
    expect(patch?.query.get("status")).toBe("approved");
    expect(patch?.query.get("resolution_text")).toBe("welcome back");
    expect(runtime.snapshot().unbanRequests).toEqual([]);
    const log = runtime.snapshot().modLog;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ id: "unban-resolve-req-1", action: "unban-request", actor: "examplechannel", target: "Troll", reason: "welcome back" });
    expect(log[0]?.summary).toBe("examplechannel approved Troll's unban request. Note: welcome back");

    await expect(runtime.resolveUnbanRequest("req-1", "denied")).rejects.toThrow(/no longer pending/);

    const readOnly = desk({ scopes: [...scopes.filter((scope) => scope !== "moderator:manage:unban_requests"), "moderator:read:unban_requests"], handler: unbanHandler });
    await readOnly.runtime.refreshUnbanRequests();
    expect(readOnly.runtime.snapshot().unbanRequests).toHaveLength(1);
    await expect(readOnly.runtime.resolveUnbanRequest("req-1", "denied")).rejects.toThrow(/moderator:manage:unban_requests/);
    expect(readOnly.calls.filter((call) => call.method === "PATCH")).toEqual([]);

    const noScope = desk({ scopes: scopes.filter((scope) => !scope.includes("unban_requests")), handler: unbanHandler });
    await noScope.runtime.refreshUnbanRequests();
    expect(noScope.runtime.snapshot().unbanRequests).toEqual([]);
    expect(noScope.calls.filter((call) => call.where.includes("unban_requests"))).toEqual([]);
  });

  it("reads chat settings back after a save, and flips Shield Mode the same way", async () => {
    let shieldOn = false;
    const current = {
      broadcaster_id: "42",
      slow_mode: false,
      slow_mode_wait_time: null as number | null,
      follower_mode: false,
      follower_mode_duration: null as number | null,
      subscriber_mode: false,
      emote_mode: false,
      unique_chat_mode: false,
      non_moderator_chat_delay: false,
      non_moderator_chat_delay_duration: null as number | null,
    };
    const settingsHandler: FetchHandler = async (request) => {
      if (request.where.endsWith("/chat/settings") && request.method === "GET") return json({ data: [current] });
      if (request.where.endsWith("/chat/settings") && request.method === "PATCH") {
        const body = bodyOf(request) as Record<string, unknown>;
        if (body.slow_mode !== undefined) current.slow_mode = body.slow_mode as boolean;
        if (body.slow_mode_wait_time !== undefined) current.slow_mode_wait_time = body.slow_mode_wait_time as number;
        if (body.emote_mode !== undefined) current.emote_mode = body.emote_mode as boolean;
        // Twitch's PATCH answer is not what the pane shows; the read-back is.
        return json({ data: [{ ...current, slow_mode_wait_time: 999 }] });
      }
      if (request.where.endsWith("/moderation/shield_mode") && request.method === "GET") {
        return json({
          data: [
            {
              is_active: shieldOn,
              moderator_name: shieldOn ? "Example" : "",
              moderator_login: shieldOn ? "examplechannel" : "",
              last_activated_at: shieldOn ? "2026-06-01T18:00:00Z" : "",
            },
          ],
        });
      }
      if (request.where.endsWith("/moderation/shield_mode") && request.method === "PUT") {
        shieldOn = (bodyOf(request) as { is_active: boolean }).is_active;
        return json({ data: [{ is_active: shieldOn, moderator_name: "Example", moderator_login: "examplechannel", last_activated_at: "2026-06-01T18:00:00Z" }] });
      }
      return undefined;
    };
    const scopes = [
      "chat:read",
      "user:write:chat",
      "moderator:manage:chat_messages",
      "moderator:manage:banned_users",
      "moderator:manage:chat_settings",
      "moderator:manage:shield_mode",
      "moderator:read:chat_settings",
      "moderator:read:chatters",
    ];
    const { runtime, calls } = desk({ scopes, handler: settingsHandler });
    await runtime.refreshChatSettings();
    expect(runtime.snapshot().chatSettings).toMatchObject({ slowMode: false, slowModeWaitSeconds: null, emoteMode: false });
    expect(runtime.snapshot().shieldMode).toEqual({ active: false, moderatorName: "", lastActivatedAt: null });

    await runtime.updateChatSettings({ slowMode: true, slowModeWaitSeconds: 45, emoteMode: true });
    const patch = calls.find((call) => call.method === "PATCH" && call.where.endsWith("/chat/settings"));
    expect(bodyOf(patch)).toEqual({ slow_mode: true, slow_mode_wait_time: 45, emote_mode: true });
    // The snapshot shows the GET read-back (45), not the PATCH response (999).
    expect(runtime.snapshot().chatSettings).toMatchObject({ slowMode: true, slowModeWaitSeconds: 45, emoteMode: true });
    const patchIndex = calls.indexOf(patch!);
    expect(calls.slice(patchIndex + 1).some((call) => call.method === "GET" && call.where.endsWith("/chat/settings"))).toBe(true);

    await expect(runtime.updateChatSettings({ slowModeWaitSeconds: 10 })).rejects.toThrow(/slow mode on/i);
    await expect(runtime.updateChatSettings({})).rejects.toThrow(/Change a setting/);

    await runtime.setShieldMode(true);
    const put = calls.find((call) => call.method === "PUT");
    expect(put?.where.endsWith("/moderation/shield_mode")).toBe(true);
    expect(bodyOf(put)).toEqual({ is_active: true });
    expect(runtime.snapshot().shieldMode?.active).toBe(true);

    const readOnly = desk({
      scopes: scopes.filter((scope) => !scope.includes("manage:chat_settings") && !scope.includes("manage:shield_mode")),
      handler: settingsHandler,
    });
    await readOnly.runtime.refreshChatSettings();
    expect(readOnly.runtime.snapshot().chatSettings).not.toBeNull();
    await expect(readOnly.runtime.updateChatSettings({ emoteMode: true })).rejects.toThrow(/moderator:manage:chat_settings/);
    await expect(readOnly.runtime.setShieldMode(true)).rejects.toThrow(/moderator:manage:shield_mode/);
    expect(readOnly.calls.filter((call) => call.method === "PATCH" || call.method === "PUT")).toEqual([]);
  });

  it("seeds blocked terms from Helix, adds and removes with a re-read each time", async () => {
    const stored = new Map<string, { id: string; text: string }>([["term-1", { id: "term-1", text: "apple" }]]);
    const termsHandler: FetchHandler = async (request) => {
      if (!request.where.endsWith("/moderation/blocked_terms")) return undefined;
      if (request.method === "GET") {
        return json({
          data: [...stored.values()].map((term) => ({ ...term, created_at: "2026-06-01T18:00:00Z", expires_at: null })),
          pagination: {},
        });
      }
      if (request.method === "POST") {
        const text = (bodyOf(request) as { text: string }).text;
        stored.set("term-2", { id: "term-2", text });
        return json({ data: [{ id: "term-2", text, created_at: "2026-06-01T19:00:00Z", expires_at: null }] });
      }
      if (request.method === "DELETE") {
        stored.delete(request.query.get("id") ?? "");
        return noContent();
      }
      return undefined;
    };
    const scopes = [
      "chat:read",
      "user:write:chat",
      "moderator:manage:chat_messages",
      "moderator:manage:banned_users",
      "moderator:manage:blocked_terms",
      "moderator:read:chatters",
    ];
    const { runtime, calls } = desk({ scopes, handler: termsHandler });
    await runtime.refreshBlockedTerms();
    expect(runtime.snapshot().blockedTerms.map((term) => term.text)).toEqual(["apple"]);

    await runtime.addBlockedTerm("zebra phrase");
    const post = calls.find((call) => call.method === "POST" && call.where.endsWith("/moderation/blocked_terms"));
    expect(bodyOf(post)).toEqual({ text: "zebra phrase" });
    expect(runtime.snapshot().blockedTerms.map((term) => term.text)).toEqual(["apple", "zebra phrase"]);

    await runtime.removeBlockedTerm("term-1");
    const del = calls.find((call) => call.method === "DELETE" && call.where.endsWith("/moderation/blocked_terms"));
    expect(del?.query.get("id")).toBe("term-1");
    expect(runtime.snapshot().blockedTerms.map((term) => term.text)).toEqual(["zebra phrase"]);

    await expect(runtime.addBlockedTerm("x")).rejects.toThrow(/at least 2/);

    const readOnly = desk({
      scopes: [...scopes.filter((scope) => scope !== "moderator:manage:blocked_terms"), "moderator:read:blocked_terms"],
      handler: termsHandler,
    });
    await readOnly.runtime.refreshBlockedTerms();
    expect(readOnly.runtime.snapshot().blockedTerms.length).toBeGreaterThan(0);
    await expect(readOnly.runtime.addBlockedTerm("another term")).rejects.toThrow(/moderator:manage:blocked_terms/);
    await expect(readOnly.runtime.removeBlockedTerm("term-2")).rejects.toThrow(/moderator:manage:blocked_terms/);
    expect(readOnly.calls.filter((call) => call.method === "POST" || call.method === "DELETE")).toEqual([]);
  });

  it("does not call Twitch for the broadcaster or for a login missing the manage scopes", async () => {
    const blocked = desk();
    blocked.internals.acceptChat(chat({ username: "examplechannel", displayName: "Example", authorId: "42" }));
    await expect(blocked.runtime.moderate({ action: "ban", messageId: MESSAGE })).rejects.toThrow(/broadcaster/);
    await expect(blocked.runtime.moderate({ action: "delete", messageId: MESSAGE })).rejects.toThrow(/broadcaster/);
    expect(blocked.calls.filter((call) => call.where.includes("/moderation/"))).toEqual([]);

    const limited = desk({ scopes: ["chat:read", "user:write:chat"] });
    limited.internals.acceptChat(chat({ id: MESSAGE }));
    await expect(limited.runtime.moderate({ action: "timeout", messageId: MESSAGE, seconds: 60 })).rejects.toThrow(
      /moderator:manage:banned_users/,
    );
    await expect(limited.runtime.moderate({ action: "delete", messageId: MESSAGE })).rejects.toThrow(/moderator:manage:chat_messages/);
    expect(limited.calls.filter((call) => call.where.includes("/moderation/"))).toEqual([]);
    expect(limited.runtime.snapshot().auth.missingScopes).toEqual(
      expect.arrayContaining(["moderator:manage:chat_messages", "moderator:manage:banned_users", "moderator:read:chatters"]),
    );
  });

  it("shows the Helix error inline when the request fails", async () => {
    const { runtime, internals } = desk({
      handler: (request) =>
        request.where.endsWith("/moderation/chat")
          ? json({ message: "You may not delete another moderator's messages." }, 400)
          : undefined,
    });
    internals.acceptChat(chat());
    await expect(runtime.moderate({ action: "delete", messageId: MESSAGE })).rejects.toThrow(/another moderator/);
    expect(runtime.snapshot().modLog).toEqual([]);
  });

  it("times out and unbans on YouTube with a temporary ban id, and will not act on the channel", async () => {
    const { runtime, calls, internals } = desk({ youtube: true });
    internals.status.youtube = { ...internals.status.youtube, state: "live" };
    internals.acceptChat(
      chat({
        id: "LCC.Emessage01",
        platform: "youtube",
        username: "Viewer",
        displayName: "Viewer",
        authorId: VIEWER,
      }),
    );
    await expect(runtime.moderate({ action: "unban", messageId: "LCC.Emessage01" })).rejects.toThrow(/created in this session/);
    await runtime.moderate({ action: "timeout", messageId: "LCC.Emessage01", seconds: 60 });
    await runtime.moderate({ action: "delete", messageId: "LCC.Emessage01" });
    await runtime.moderate({ action: "unban", messageId: "LCC.Emessage01" });

    const ban = calls.find((call) => call.where.includes("/liveChat/bans") && call.method === "POST");
    expect(bodyOf(ban)).toEqual({
      snippet: {
        liveChatId: "chat-9",
        type: "temporary",
        banDurationSeconds: 60,
        bannedUserDetails: { channelId: VIEWER },
      },
    });
    const removed = calls.find((call) => call.where.includes("/liveChat/bans") && call.method === "DELETE");
    expect(removed?.query.get("id")).toBe("ban-9");
    const deleted = calls.find((call) => call.where.includes("/liveChat/messages") && call.method === "DELETE");
    expect(deleted?.query.get("id")).toBe("LCC.Emessage01");
    expect(runtime.snapshot().modLog.map((entry) => entry.summary)).toEqual([
      "Example timed out Viewer for 1m on YouTube.",
      "Example deleted a message from Viewer on YouTube.",
      "Example unbanned Viewer on YouTube.",
    ]);

    internals.acceptChat(
      chat({
        id: "LCC.Eowner0001",
        platform: "youtube",
        username: "Example",
        displayName: "Example",
        authorId: OWNER,
        badges: [{ kind: "owner", label: "OWNER" }],
      }),
    );
    await expect(runtime.moderate({ action: "ban", messageId: "LCC.Eowner0001" })).rejects.toThrow(/broadcaster/);
  });
});

describe("desk mentions", () => {
  it("merges paged Twitch chatters with session names and skips a platform that is not enabled", async () => {
    const { runtime, calls, internals } = desk();
    internals.status.twitch = { ...internals.status.twitch, state: "connected" };
    internals.status.youtube = { ...internals.status.youtube, state: "live" };
    internals.acceptChat(chat({ id: "22222222-2222-2222-2222-222222222222", username: "bee", displayName: "Bee", authorId: "8" }));
    internals.acceptChat(
      chat({
        id: "LCC.Emessage02",
        platform: "youtube",
        username: "Dee",
        displayName: "Dee",
        authorId: VIEWER,
      }),
    );
    await internals.refreshChatters();
    expect(calls.filter((call) => call.where.endsWith("/chat/chatters")).map((call) => call.query.get("after") ?? "")).toEqual([
      "",
      "page-2",
    ]);
    const open = runtime.mentions("");
    expect(open.active.map((platform) => platform.id)).toEqual(["twitch"]);
    expect(open.suggestions.map((hit) => hit.name)).toEqual(expect.arrayContaining(["Bee", "Ace", "Cedar"]));
    expect(open.suggestions.some((hit) => hit.name === "Dee")).toBe(false);

    await runtime.updateSettings({ sendTargets: { twitch: true, youtube: true } });
    const both = runtime.mentions("d");
    expect(both.active.map((platform) => platform.id)).toEqual(["twitch", "youtube"]);
    expect(both.suggestions).toEqual([{ platform: "youtube", label: "YouTube", name: "Dee" }]);
    expect(runtime.mentions("ac").suggestions.map((hit) => hit.name)).toEqual(["Ace"]);
  });

  it("does not call Get Chatters when the login is missing moderator:read:chatters", async () => {
    const { runtime, calls, internals } = desk({ scopes: ["chat:read"] });
    internals.status.twitch = { ...internals.status.twitch, state: "connected" };
    await internals.refreshChatters();
    expect(calls.filter((call) => call.where.endsWith("/chat/chatters"))).toEqual([]);
    internals.acceptChat(chat({ username: "bee", displayName: "Bee", authorId: "8" }));
    expect(runtime.mentions("be").suggestions).toEqual([{ platform: "twitch", label: "Twitch", name: "Bee" }]);
  });
});

describe("desk moderation audit fixes (02-M1/M4/L3-L6)", () => {
  const unbanScopes = [
    "chat:read",
    "user:write:chat",
    "moderator:manage:unban_requests",
    "moderator:read:chatters",
  ];
  function unbanRow(id: string, createdAt = "2026-06-01T18:00:00Z") {
    return { id, user_id: "99", user_login: `login-${id}`, user_name: `Name ${id}`, text: "", created_at: createdAt, status: "pending" };
  }

  it("propagates a 403 from a refresh instead of presenting stale state as truth (02-M4)", async () => {
    let fail = false;
    const handler: FetchHandler = async (request) => {
      if (request.where.endsWith("/moderation/unban_requests") && request.method === "GET") {
        if (fail) return json({ message: "the moderator scope is missing" }, 403);
        return json({ data: [unbanRow("req-1")], pagination: {} });
      }
      return undefined;
    };
    const { runtime } = desk({ scopes: unbanScopes, handler });
    await runtime.refreshUnbanRequests();
    expect(runtime.snapshot().unbanRequests).toHaveLength(1);
    fail = true;
    await expect(runtime.refreshUnbanRequests()).rejects.toThrow(/moderator scope is missing/);
    // The failed refresh does not clear the last good queue.
    expect(runtime.snapshot().unbanRequests).toHaveLength(1);
  });

  it("merges the unban seed: a live create during the fetch survives and a row resolved during it does not resurrect (02-M1)", async () => {
    let phase = 1;
    const box: { runtime?: Runtime } = {};
    const handler: FetchHandler = async (request) => {
      if (request.where.endsWith("/moderation/unban_requests") && request.method === "GET") {
        if (phase === 1) return json({ data: [unbanRow("req-old"), unbanRow("req-resolved"), unbanRow("req-gone")], pagination: {} });
        // While this fetch is in flight, a live create lands and req-resolved is resolved.
        const internals = box.runtime as unknown as { unbanRequests: unknown[] };
        internals.unbanRequests = [
          { id: "req-old", userId: "99", userLogin: "login-req-old", userName: "Name req-old", text: "", createdAt: Date.parse("2026-06-01T18:00:00Z") },
          { id: "req-gone", userId: "99", userLogin: "login-req-gone", userName: "Name req-gone", text: "", createdAt: Date.parse("2026-06-01T18:00:00Z") },
          { id: "req-live", userId: "97", userLogin: "live", userName: "Live", text: "", createdAt: Date.now() },
        ];
        return json({ data: [unbanRow("req-old"), unbanRow("req-resolved")], pagination: {} });
      }
      return undefined;
    };
    const { runtime } = desk({ scopes: unbanScopes, handler });
    box.runtime = runtime;
    await runtime.refreshUnbanRequests();
    // All three rows share a created_at, so the queue orders them by id.
    expect(runtime.snapshot().unbanRequests.map((entry) => entry.id)).toEqual(["req-gone", "req-old", "req-resolved"]);
    phase = 2;
    await runtime.refreshUnbanRequests();
    expect(runtime.snapshot().unbanRequests.map((entry) => entry.id)).toEqual(["req-old", "req-live"]);
  });

  it("runs a trailing blocked-terms refresh requested while one is in flight (02-L4)", async () => {
    let getCount = 0;
    let releaseFirst: () => void = () => undefined;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const handler: FetchHandler = async (request) => {
      if (request.where.endsWith("/moderation/blocked_terms") && request.method === "GET") {
        getCount += 1;
        if (getCount === 1) {
          await firstGate;
          return json({ data: [{ id: "term-1", text: "apple", created_at: "2026-06-01T18:00:00Z", expires_at: null }], pagination: {} });
        }
        return json({
          data: [
            { id: "term-1", text: "apple", created_at: "2026-06-01T18:00:00Z", expires_at: null },
            { id: "term-2", text: "zebra", created_at: "2026-06-01T19:00:00Z", expires_at: null },
          ],
          pagination: {},
        });
      }
      return undefined;
    };
    const scopes = ["chat:read", "moderator:manage:blocked_terms", "moderator:read:chatters"];
    const { runtime, calls } = desk({ scopes, handler });
    const first = runtime.refreshBlockedTerms();
    await until(() => calls.some((call) => call.where.endsWith("/moderation/blocked_terms")), "first blocked-terms GET");
    const second = runtime.refreshBlockedTerms();
    releaseFirst();
    await first;
    await second;
    expect(getCount).toBe(2);
    expect(runtime.snapshot().blockedTerms.map((term) => term.text)).toEqual(["apple", "zebra"]);
  });

  it("uses the write response when the re-read fails, and says saved-but-unreadable when neither answers (02-L5)", async () => {
    let failGets = false;
    let emptyPatchAnswer = false;
    const current = {
      broadcaster_id: "42",
      slow_mode: false,
      slow_mode_wait_time: null as number | null,
      follower_mode: false,
      follower_mode_duration: null as number | null,
      subscriber_mode: false,
      emote_mode: false,
      unique_chat_mode: false,
      non_moderator_chat_delay: false,
      non_moderator_chat_delay_duration: null as number | null,
    };
    const handler: FetchHandler = async (request) => {
      if (request.where.endsWith("/chat/settings") && request.method === "GET") {
        if (failGets) return json({ message: "boom" }, 500);
        return json({ data: [current] });
      }
      if (request.where.endsWith("/chat/settings") && request.method === "PATCH") {
        if (emptyPatchAnswer) return json({ data: [] });
        return json({ data: [{ ...current, slow_mode: true, slow_mode_wait_time: 45 }] });
      }
      if (request.where.endsWith("/moderation/shield_mode") && request.method === "GET") {
        if (failGets) return json({ message: "boom" }, 500);
        return json({ data: [{ is_active: false, moderator_name: "", moderator_login: "", last_activated_at: "" }] });
      }
      if (request.where.endsWith("/moderation/shield_mode") && request.method === "PUT") {
        return json({ data: [{ is_active: true, moderator_name: "Example", moderator_login: "examplechannel", last_activated_at: "2026-06-01T18:00:00Z" }] });
      }
      return undefined;
    };
    const scopes = ["chat:read", "moderator:manage:chat_settings", "moderator:manage:shield_mode", "moderator:read:chat_settings", "moderator:read:chatters"];
    const { runtime } = desk({ scopes, handler });
    failGets = true;
    await runtime.updateChatSettings({ slowMode: true, slowModeWaitSeconds: 45 });
    expect(runtime.snapshot().chatSettings).toMatchObject({ slowMode: true, slowModeWaitSeconds: 45 });
    await runtime.setShieldMode(true);
    expect(runtime.snapshot().shieldMode?.active).toBe(true);
    emptyPatchAnswer = true;
    await expect(runtime.updateChatSettings({ emoteMode: true })).rejects.toThrow(/were saved, but/);
  });

  it("keeps a blocked-term add/remove when the re-read fails, and says blocked-but-unreadable when neither answers (02-L5)", async () => {
    let failGets = false;
    let emptyPostAnswer = false;
    const stored = new Map<string, { id: string; text: string }>([["term-1", { id: "term-1", text: "apple" }]]);
    const handler: FetchHandler = async (request) => {
      if (!request.where.endsWith("/moderation/blocked_terms")) return undefined;
      if (request.method === "GET") {
        if (failGets) return json({ message: "boom" }, 500);
        return json({
          data: [...stored.values()].map((term) => ({ ...term, created_at: "2026-06-01T18:00:00Z", expires_at: null })),
          pagination: {},
        });
      }
      if (request.method === "POST") {
        if (emptyPostAnswer) return json({ data: [] });
        const text = (bodyOf(request) as { text: string }).text;
        stored.set("term-2", { id: "term-2", text });
        return json({ data: [{ id: "term-2", text, created_at: "2026-06-01T19:00:00Z", expires_at: null }] });
      }
      if (request.method === "DELETE") {
        stored.delete(request.query.get("id") ?? "");
        return noContent();
      }
      return undefined;
    };
    const scopes = ["chat:read", "moderator:manage:blocked_terms", "moderator:read:chatters"];
    const { runtime } = desk({ scopes, handler });
    await runtime.refreshBlockedTerms();
    expect(runtime.snapshot().blockedTerms.map((term) => term.text)).toEqual(["apple"]);

    failGets = true;
    // The POST applied on Twitch, so the add reports success from the write
    // response even though the re-read fails.
    await runtime.addBlockedTerm("zebra phrase");
    expect(runtime.snapshot().blockedTerms.map((term) => term.text)).toEqual(["apple", "zebra phrase"]);
    // Same for the DELETE: its known effect is applied locally.
    await runtime.removeBlockedTerm("term-1");
    expect(runtime.snapshot().blockedTerms.map((term) => term.text)).toEqual(["zebra phrase"]);

    // With no write response to fall back to, the add says blocked-but-unreadable.
    emptyPostAnswer = true;
    await expect(runtime.addBlockedTerm("mystery term")).rejects.toThrow(/was blocked, but/);
  });

  it("sends exactly one PATCH for two overlapping resolves of the same request (02-L6)", async () => {
    let patchCount = 0;
    let releasePatch: () => void = () => undefined;
    const patchGate = new Promise<void>((resolve) => { releasePatch = resolve; });
    const handler: FetchHandler = async (request) => {
      if (request.where.endsWith("/moderation/unban_requests") && request.method === "GET") {
        return json({ data: [unbanRow("req-1")], pagination: {} });
      }
      if (request.where.endsWith("/moderation/unban_requests") && request.method === "PATCH") {
        patchCount += 1;
        await patchGate;
        return json({ data: [{ id: "req-1", status: "approved" }] });
      }
      return undefined;
    };
    const { runtime, calls } = desk({ scopes: unbanScopes, handler });
    await runtime.refreshUnbanRequests();
    const first = runtime.resolveUnbanRequest("req-1", "approved");
    await until(() => calls.some((call) => call.method === "PATCH"), "first resolve PATCH");
    const second = runtime.resolveUnbanRequest("req-1", "approved");
    releasePatch();
    await first;
    await second;
    expect(patchCount).toBe(1);
    expect(runtime.snapshot().unbanRequests).toEqual([]);
    expect(runtime.snapshot().modLog).toHaveLength(1);
  });
});
