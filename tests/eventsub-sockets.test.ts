import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { AlertSubscriptions } from "../src/shared/alerts";
import { NoticeSocket } from "../src/main/twitch/notices";
import { EventSubClient } from "../src/main/redeems/eventsub";
import { defaultFeed } from "../src/shared/feed-toggles";
import { MODERATE_READ_SCOPES } from "../src/shared/scopes";
import type { HypeTrainView } from "../src/shared/hype-train";
import type { ChatMessage, ModAction } from "../src/shared/types";
import type { UnbanRequest } from "../src/shared/unban-requests";
import { FakeSocket, notificationFrame, welcomeFrame } from "./helpers/fake-socket";

const DEFAULT_URL = "wss://eventsub.wss.twitch.tv/ws";

function logSink() {
  const lines: string[] = [];
  return { lines, info: (message: string) => lines.push(`info ${message}`), error: (message: string) => lines.push(`error ${message}`) };
}

async function flush(): Promise<void> {
  // The welcome handler subscribes sequentially; each subscription costs a
  // few microtask rounds, so flush generously.
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeSocket.reset();
});

type Subscribe = (type: string, version: string, condition: Record<string, string>, sessionId: string) => Promise<void>;

describe("desk notice socket", () => {
  function notices(
    scopes: readonly string[] = [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers"],
    subscribe: Mock<Subscribe> = vi.fn<Subscribe>(async () => undefined),
    actionsEnabled?: () => boolean,
    layoutActive?: () => boolean,
    alertSubs?: () => AlertSubscriptions,
  ) {
    const chats: ChatMessage[] = [];
    const actions: ModAction[] = [];
    const problems: string[] = [];
    const updates: { title: string; category: string }[] = [];
    const trains: Array<HypeTrainView | null> = [];
    const unbanCreated: UnbanRequest[] = [];
    const unbanResolved: { id: string; status: string }[] = [];
    const shieldUpdates: { active: boolean; moderatorName: string; at: number }[] = [];
    let subscribedCount = 0;
    const log = logSink();
    let channel = "examplechannel";
    const socket = new NoticeSocket({
      auth: () => ({ userId: "42", login: "examplechannel", scopes: [...scopes] }),
      channel: () => channel,
      feed: () => defaultFeed(),
      broadcasterId: async (login) => (login === "otherchannel" ? "77" : "42"),
      subscribe,
      emotes: () => new Map(),
      onChat: (message) => chats.push(message),
      onModAction: (action) => actions.push(action),
      onScopeProblem: (text) => problems.push(text),
      actionsEnabled,
      layoutActive,
      alertSubs,
      onChannelUpdate: (update) => updates.push(update),
      onHypeTrain: (view) => trains.push(view),
      onUnbanRequest: (request) => unbanCreated.push(request),
      onUnbanRequestResolved: (resolution, action) => {
        unbanResolved.push(resolution);
        if (action) actions.push(action);
      },
      onShieldMode: (update) => shieldUpdates.push(update),
      onSubscribed: () => (subscribedCount += 1),
      log,
    });
    return { socket, subscribe, chats, actions, problems, updates, trains, unbanCreated, unbanResolved, shieldUpdates, log, setChannel: (next: string) => (channel = next), subscribedCount: () => subscribedCount };
  }

  it("subscribes to moderation, notices, and follows for the chat channel after the welcome", async () => {
    const { socket, subscribe } = notices();
    socket.start();
    expect(FakeSocket.latest().url).toBe(DEFAULT_URL);
    FakeSocket.latest().receive(welcomeFrame("sess-1"));
    await flush();
    expect(subscribe.mock.calls).toEqual([
      ["channel.moderate", "2", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-1"],
      ["channel.warning.send", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-1"],
      ["channel.warning.acknowledge", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-1"],
      ["channel.unban_request.create", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-1"],
      ["channel.unban_request.resolve", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-1"],
      ["channel.chat.notification", "1", { broadcaster_user_id: "42", user_id: "42" }, "sess-1"],
      ["channel.follow", "2", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-1"],
    ]);
    socket.stop();
  });

  it("tracks hype trains whenever the scope is granted, even with every alert off, and clears on end", async () => {
    const scopes = [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers", "channel:read:hype_train"];
    const noAlerts: AlertSubscriptions = { hype: false, goals: false, charity: false, kick: false, stream: false, tip: false };
    const { socket, subscribe, trains, problems } = notices(scopes, vi.fn<Subscribe>(async () => undefined), () => false, undefined, () => noAlerts);
    socket.start();
    const live = FakeSocket.latest();
    live.receive(welcomeFrame("sess-hype"));
    for (let i = 0; i < 6; i += 1) await flush();
    expect(subscribe.mock.calls.map((call) => call[0])).toEqual([
      "channel.moderate",
      "channel.warning.send",
      "channel.warning.acknowledge",
      "channel.unban_request.create",
      "channel.unban_request.resolve",
      "channel.chat.notification",
      "channel.follow",
      "channel.hype_train.begin",
      "channel.hype_train.progress",
      "channel.hype_train.end",
    ]);
    expect(subscribe.mock.calls.slice(7)).toEqual([
      ["channel.hype_train.begin", "2", { broadcaster_user_id: "42" }, "sess-hype"],
      ["channel.hype_train.progress", "2", { broadcaster_user_id: "42" }, "sess-hype"],
      ["channel.hype_train.end", "2", { broadcaster_user_id: "42" }, "sess-hype"],
    ]);
    live.receive(notificationFrame("channel.hype_train.begin", { id: "train-1", broadcaster_user_login: "examplechannel", level: 1, all_time_high_level: 2 }));
    await flush();
    expect(trains).toEqual([{ id: "train-1", level: 1, allTimeHigh: 2, record: false }]);
    live.receive(notificationFrame("channel.hype_train.progress", { id: "train-1", level: 3 }));
    await flush();
    expect(trains.at(-1)).toEqual({ id: "train-1", level: 3, allTimeHigh: 2, record: true });
    live.receive(notificationFrame("channel.hype_train.progress", { id: "train-1", level: 3 }));
    await flush();
    expect(trains).toHaveLength(2);
    live.receive(notificationFrame("channel.hype_train.end", { id: "train-1", level: 3 }));
    await flush();
    expect(trains.at(-1)).toBeNull();
    expect(problems.some((text) => /hype_train/i.test(text))).toBe(false);
    socket.stop();
  });

  it("flags a record for a train joined mid-flight from the progress payload's all-time high", async () => {
    const scopes = [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers", "channel:read:hype_train"];
    const { socket, trains } = notices(scopes);
    socket.start();
    const live = FakeSocket.latest();
    live.receive(welcomeFrame("sess-mid"));
    await flush();
    // No begin was ever seen: the app connected while the train was running.
    live.receive(notificationFrame("channel.hype_train.progress", { id: "train-mid", level: 3, all_time_high_level: 2 }));
    await flush();
    expect(trains.at(-1)).toEqual({ id: "train-mid", level: 3, allTimeHigh: 2, record: true });
    socket.stop();
  });

  it("emits the view when a begin after progress changes only the all-time high", async () => {
    const scopes = [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers", "channel:read:hype_train"];
    const { socket, trains } = notices(scopes);
    socket.start();
    const live = FakeSocket.latest();
    live.receive(welcomeFrame("sess-late-begin"));
    await flush();
    live.receive(notificationFrame("channel.hype_train.progress", { id: "train-1", level: 3 }));
    await flush();
    expect(trains).toEqual([{ id: "train-1", level: 3, allTimeHigh: null, record: false }]);
    live.receive(notificationFrame("channel.hype_train.begin", { id: "train-1", broadcaster_user_login: "examplechannel", level: 1, all_time_high_level: 4 }));
    await flush();
    expect(trains).toEqual([
      { id: "train-1", level: 3, allTimeHigh: null, record: false },
      { id: "train-1", level: 3, allTimeHigh: 4, record: false },
    ]);
    socket.stop();
  });

  it("clears the hype train view when the chat channel changes", async () => {
    const scopes = [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers", "channel:read:hype_train"];
    const { socket, trains, setChannel } = notices(scopes);
    socket.start();
    const live = FakeSocket.latest();
    live.receive(welcomeFrame("sess-retarget"));
    await flush();
    live.receive(notificationFrame("channel.hype_train.begin", { id: "train-1", broadcaster_user_login: "examplechannel", level: 2, all_time_high_level: 5 }));
    await flush();
    expect(trains.at(-1)).toEqual({ id: "train-1", level: 2, allTimeHigh: 5, record: false });
    setChannel("otherchannel");
    socket.retarget();
    expect(trains.at(-1)).toBeNull();
    socket.stop();
  });

  it("subscribes the unban topics with only the unban scope, while warnings degrade", async () => {
    const scopes = ["moderator:manage:unban_requests", "user:read:chat", "moderator:read:followers"];
    const { socket, subscribe, log, subscribedCount } = notices(scopes);
    socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-unban-only"));
    await flush();
    const types = subscribe.mock.calls.map((call) => call[0]);
    expect(types).toContain("channel.unban_request.create");
    expect(types).toContain("channel.unban_request.resolve");
    expect(types).not.toContain("channel.moderate");
    expect(types).not.toContain("channel.warning.send");
    expect(types).not.toContain("channel.warning.acknowledge");
    // onSubscribed still fires, so the runtime's Helix unban seed runs; it
    // accepts the read or manage unban-requests scope on its own.
    expect(subscribedCount()).toBe(1);
    expect(log.lines).toContain("info eventsub topic skipped: missing scope");
    socket.stop();
  });

  it("subscribes the warning topics with only the warnings scope, while the unban queue degrades", async () => {
    const scopes = ["moderator:read:warnings", "user:read:chat", "moderator:read:followers"];
    const { socket, subscribe, log } = notices(scopes);
    socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-warn-only"));
    await flush();
    const types = subscribe.mock.calls.map((call) => call[0]);
    expect(types).toContain("channel.warning.send");
    expect(types).toContain("channel.warning.acknowledge");
    expect(types).not.toContain("channel.moderate");
    expect(types).not.toContain("channel.unban_request.create");
    expect(types).not.toContain("channel.unban_request.resolve");
    expect(log.lines).toContain("info eventsub topic skipped: missing scope");
    socket.stop();
  });

  it("subscribes to channel.update v2 only while a layout file is on", async () => {
    const off = notices();
    off.socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-off"));
    await flush();
    expect(off.subscribe.mock.calls.map((call) => call[0])).not.toContain("channel.update");
    off.socket.stop();

    const on = notices(
      [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers"],
      vi.fn<Subscribe>(async () => undefined),
      undefined,
      () => true,
    );
    on.socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-layout"));
    await flush();
    expect(on.subscribe.mock.calls).toContainEqual([
      "channel.update",
      "2",
      { broadcaster_user_id: "42" },
      "sess-layout",
    ]);
    FakeSocket.latest().receive(notificationFrame("channel.update", {
      broadcaster_user_id: "42",
      broadcaster_user_login: "examplechannel",
      title: "Night",
      category_id: "509670",
      category_name: "Science & Technology",
    }));
    await flush();
    expect(on.updates).toEqual([{ title: "Night", category: "Science & Technology" }]);
    expect(JSON.stringify(on.updates)).not.toContain("42");
    expect(JSON.stringify(on.updates)).not.toContain("509670");
    expect(on.problems.some((text) => /channel update/i.test(text))).toBe(false);
    on.socket.stop();
  });

  it("adds stream start and end only while actions are on", async () => {
    const scopes = [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers"];
    const off = notices(scopes, vi.fn<Subscribe>(async () => undefined), () => false);
    off.socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-off"));
    await flush();
    expect(off.subscribe.mock.calls.map((call) => call[0])).toEqual([
      "channel.moderate",
      "channel.warning.send",
      "channel.warning.acknowledge",
      "channel.unban_request.create",
      "channel.unban_request.resolve",
      "channel.chat.notification",
      "channel.follow",
    ]);
    off.socket.stop();

    const on = notices(scopes, vi.fn<Subscribe>(async () => undefined), () => true);
    on.socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-on"));
    for (let i = 0; i < 4; i += 1) await flush();
    expect(on.subscribe.mock.calls).toEqual([
      ["channel.moderate", "2", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-on"],
      ["channel.warning.send", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-on"],
      ["channel.warning.acknowledge", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-on"],
      ["channel.unban_request.create", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-on"],
      ["channel.unban_request.resolve", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-on"],
      ["channel.chat.notification", "1", { broadcaster_user_id: "42", user_id: "42" }, "sess-on"],
      ["channel.follow", "2", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-on"],
      ["stream.online", "1", { broadcaster_user_id: "42" }, "sess-on"],
      ["stream.offline", "1", { broadcaster_user_id: "42" }, "sess-on"],
    ]);
    const live = FakeSocket.latest();
    live.receive(notificationFrame("stream.online", { id: "9001", broadcaster_user_id: "42", broadcaster_user_login: "examplechannel", broadcaster_user_name: "ExampleChannel", type: "live", started_at: "2026-06-01T18:00:00Z" }));
    live.receive(notificationFrame("stream.online", { id: "9002", broadcaster_user_id: "42", broadcaster_user_login: "examplechannel", broadcaster_user_name: "ExampleChannel", type: "premiere", started_at: "2026-06-01T18:00:00Z" }));
    live.receive(notificationFrame("stream.online", { broadcaster_user_id: "42", type: "live" }));
    live.receive(notificationFrame("stream.offline", { id: "9001", broadcaster_user_id: "42", broadcaster_user_login: "examplechannel", broadcaster_user_name: "ExampleChannel" }));
    await flush();
    expect(on.chats.map((message) => message.noticeKind)).toEqual(["stream-online", "stream-offline"]);
    expect(on.problems.some((text) => /log in again/i.test(text) && /stream/i.test(text))).toBe(false);
    on.socket.stop();
  });

  it("adds stream start and end while a stream alert is on, even if actions are off", async () => {
    const scopes = [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers"];
    const quiet: AlertSubscriptions = { hype: false, goals: false, charity: false, kick: false, stream: true, tip: false };
    const { socket, subscribe } = notices(scopes, vi.fn<Subscribe>(async () => undefined), () => false, undefined, () => quiet);
    socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-alert"));
    for (let i = 0; i < 4; i += 1) await flush();
    expect(subscribe.mock.calls.map((call) => call[0])).toEqual([
      "channel.moderate",
      "channel.warning.send",
      "channel.warning.acknowledge",
      "channel.unban_request.create",
      "channel.unban_request.resolve",
      "channel.chat.notification",
      "channel.follow",
      "stream.online",
      "stream.offline",
    ]);
    socket.stop();
  });

  it("names missing scopes and skips the subscriptions that need them", async () => {
    const { socket, subscribe, problems } = notices(["user:read:chat"]);
    socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-1"));
    await flush();
    expect(subscribe.mock.calls.map((callArgs) => callArgs[0])).toEqual(["channel.chat.notification"]);
    expect(problems).toEqual([
      "Log in again to grant the moderator read scopes for the private mod log; moderator:read:followers for new follows; bits:read for cheer events. Chat keeps working until you do.",
    ]);
    socket.stop();
  });

  it("turns notifications into chat lines and mod log rows", async () => {
    const { socket, chats, actions, problems } = notices();
    socket.start();
    const live = FakeSocket.latest();
    live.receive(welcomeFrame("sess-1"));
    await flush();
    live.receive(notificationFrame("channel.moderate", { moderator_user_name: "Mod", action: "timeout", timeout: { user_name: "Troll", expires_at: new Date(Date.now() + 600_000).toISOString() } }, { message_id: "m-1" }));
    live.receive(notificationFrame("channel.follow", { user_id: "9", user_login: "ace", user_name: "Ace", followed_at: "2026-11-23T18:00:00Z" }));
    live.receive(notificationFrame("channel.chat.notification", { notice_type: "sub", message_id: "n-1", chatter_user_login: "ace", chatter_user_name: "Ace", system_message: "Ace subscribed", message: { text: "", fragments: [] } }));
    live.receive({ metadata: { message_type: "revocation" } });
    await flush();
    expect(actions.map((action) => action.id)).toEqual(["mod-m-1"]);
    expect(chats.map((message) => message.noticeKind)).toEqual(["follow", "sub"]);
    expect(problems).toEqual([
      "Log in again to grant bits:read for cheer events. Chat keeps working until you do.",
      "Twitch revoked a chat or moderation subscription. Log in again to grant it.",
    ]);
    socket.stop();
  });

  it("turns warning send and acknowledge notifications into mod log rows", async () => {
    const { socket, actions } = notices();
    socket.start();
    const live = FakeSocket.latest();
    live.receive(welcomeFrame("sess-1"));
    await flush();
    live.receive(
      notificationFrame(
        "channel.warning.send",
        { broadcaster_user_login: "examplechannel", moderator_user_name: "Mod", user_name: "Troll", reason: "be kind", chat_rules_cited: ["no slurs"] },
        { message_id: "w-1" },
      ),
    );
    live.receive(
      notificationFrame(
        "channel.warning.acknowledge",
        { broadcaster_user_login: "examplechannel", moderator_user_name: "Mod", user_name: "Troll" },
        { message_id: "w-2" },
      ),
    );
    await flush();
    expect(actions.map((action) => action.id)).toEqual(["mod-w-1", "mod-w-2"]);
    expect(actions[0]).toMatchObject({ action: "warn", actor: "Mod", target: "Troll", reason: "be kind" });
    expect(actions[0]?.summary).toBe("Mod warned Troll. Reason: be kind Rules: no slurs");
    expect(actions[1]?.summary).toBe("Troll acknowledged the warning from Mod.");
    socket.stop();
  });

  it("routes unban request creates and resolves to the queue, and notes when subscriptions finish", async () => {
    const { socket, actions, unbanCreated, unbanResolved, subscribedCount } = notices();
    socket.start();
    const live = FakeSocket.latest();
    live.receive(welcomeFrame("sess-1"));
    await flush();
    expect(subscribedCount()).toBe(1);
    live.receive(
      notificationFrame("channel.unban_request.create", {
        id: "req-1",
        broadcaster_user_login: "examplechannel",
        user_id: "99",
        user_login: "troll",
        user_name: "Troll",
        text: "sorry, my brother did it",
        created_at: "2026-06-01T18:00:00Z",
      }),
    );
    live.receive(
      notificationFrame("channel.unban_request.resolve", {
        id: "req-1",
        broadcaster_user_login: "examplechannel",
        moderator_user_name: "Mod",
        user_name: "Troll",
        status: "approved",
        resolution_text: "welcome back",
        resolved_at: "2026-06-01T19:00:00Z",
      }),
    );
    await flush();
    expect(unbanCreated).toEqual([
      { id: "req-1", userId: "99", userLogin: "troll", userName: "Troll", text: "sorry, my brother did it", createdAt: Date.parse("2026-06-01T18:00:00Z") },
    ]);
    expect(unbanResolved).toEqual([{ id: "req-1", status: "approved" }]);
    expect(actions).toEqual([
      expect.objectContaining({
        id: "unban-resolve-req-1",
        action: "unban-request",
        actor: "Mod",
        target: "Troll",
        reason: "welcome back",
        summary: "Mod approved Troll's unban request. Note: welcome back",
      }),
    ]);
    socket.stop();
  });

  it("subscribes to shield mode only with a shield scope, and routes its flips", async () => {
    const scopes = [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers", "moderator:manage:shield_mode"];
    const { socket, subscribe, shieldUpdates } = notices(scopes);
    socket.start();
    const live = FakeSocket.latest();
    live.receive(welcomeFrame("sess-1"));
    await flush();
    expect(subscribe.mock.calls.map((call) => call[0])).toEqual([
      "channel.moderate",
      "channel.warning.send",
      "channel.warning.acknowledge",
      "channel.unban_request.create",
      "channel.unban_request.resolve",
      "channel.chat.notification",
      "channel.follow",
      "channel.shield_mode.begin",
      "channel.shield_mode.end",
    ]);
    expect(subscribe.mock.calls.slice(-2)).toEqual([
      ["channel.shield_mode.begin", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-1"],
      ["channel.shield_mode.end", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }, "sess-1"],
    ]);
    live.receive(
      notificationFrame("channel.shield_mode.begin", {
        broadcaster_user_login: "examplechannel",
        moderator_user_name: "Mod",
        started_at: "2026-06-01T18:00:00Z",
      }),
    );
    live.receive(
      notificationFrame("channel.shield_mode.end", {
        broadcaster_user_login: "examplechannel",
        moderator_user_name: "Mod",
        ended_at: "2026-06-01T19:00:00Z",
      }),
    );
    await flush();
    expect(shieldUpdates).toEqual([
      { active: true, moderatorName: "Mod", at: Date.parse("2026-06-01T18:00:00Z") },
      { active: false, moderatorName: "Mod", at: Date.parse("2026-06-01T19:00:00Z") },
    ]);
    socket.stop();
  });

  it("follows a Twitch reconnect url, ignores any other host, and reopens after a missed keepalive", async () => {
    const { socket, log } = notices();
    socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-1", 10));
    await flush();
    FakeSocket.latest().receive({ metadata: { message_type: "session_reconnect" }, payload: { session: { reconnect_url: "wss://evil.example/ws" } } });
    expect(FakeSocket.instances).toHaveLength(1);
    expect(log.lines).toContain("error ignored eventsub reconnect url");
    FakeSocket.latest().receive({ metadata: { message_type: "session_reconnect" }, payload: { session: { reconnect_url: "wss://eventsub.wss.twitch.tv/ws?id=next" } } });
    expect(FakeSocket.latest().url).toBe("wss://eventsub.wss.twitch.tv/ws?id=next");
    expect(FakeSocket.instances[0]?.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.latest().receive(welcomeFrame("sess-2", 10));
    await flush();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(FakeSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.latest().url).toBe(DEFAULT_URL);
    expect(log.lines).toContain("error notice eventsub keepalive missed");
    socket.stop();
  });

  it("retries a dropped socket with backoff, retargets a new channel, and stays down after stop", async () => {
    const { socket, setChannel } = notices();
    socket.start();
    FakeSocket.latest().drop();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.latest().drop();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(FakeSocket.instances).toHaveLength(3);
    socket.retarget();
    expect(FakeSocket.instances).toHaveLength(3);
    setChannel("otherchannel");
    socket.retarget();
    expect(FakeSocket.instances).toHaveLength(4);
    socket.stop();
    expect(FakeSocket.latest().closed).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.instances).toHaveLength(4);
  });

  it("reports a refused subscription and ignores one that already exists", async () => {
    const subscribe = vi.fn<Subscribe>(async (type) => {
      if (type === "channel.moderate") throw new Error("Twitch returned HTTP 409. subscription already exists");
      if (type === "channel.follow") throw new Error("403 Forbidden");
    });
    const { socket, problems } = notices(undefined, subscribe);
    socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-1"));
    await flush();
    expect(problems).toEqual([
      "Log in again to grant bits:read for cheer events. Chat keeps working until you do.",
      "Log in again to grant moderator:read:followers so new follows show in chat.",
    ]);
    socket.stop();
  });

  it("subscribes to channel.cheer version 1 only when bits:read is granted", async () => {
    const scopes = [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers", "bits:read"];
    const { socket, subscribe, chats, problems } = notices(scopes);
    socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-1"));
    await flush();
    expect(subscribe.mock.calls.map((callArgs) => callArgs.slice(0, 3))).toEqual([
      ["channel.moderate", "2", { broadcaster_user_id: "42", moderator_user_id: "42" }],
      ["channel.warning.send", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }],
      ["channel.warning.acknowledge", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }],
      ["channel.unban_request.create", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }],
      ["channel.unban_request.resolve", "1", { broadcaster_user_id: "42", moderator_user_id: "42" }],
      ["channel.chat.notification", "1", { broadcaster_user_id: "42", user_id: "42" }],
      ["channel.follow", "2", { broadcaster_user_id: "42", moderator_user_id: "42" }],
      ["channel.cheer", "1", { broadcaster_user_id: "42" }],
    ]);
    expect(problems).toEqual([]);
    FakeSocket.latest().receive(notificationFrame("channel.cheer", {
      is_anonymous: false,
      user_id: "9",
      user_login: "ace",
      user_name: "Ace",
      message: "hello",
      bits: 100,
    }));
    FakeSocket.latest().receive(notificationFrame("channel.cheer", { type: "power_up", bits: 50, message: "nope", user_id: "9" }));
    FakeSocket.latest().receive(notificationFrame("channel.bits.use", { type: "cheer", bits: 10, user_id: "9" }));
    await flush();
    expect(chats.map((message) => message.noticeKind)).toEqual(["cheer"]);
    expect(chats[0]).toMatchObject({ cheerVia: "eventsub", amount: "100 bits", authorId: "9" });
    socket.stop();
  });

  it("keeps the other subscriptions when channel.cheer is refused", async () => {
    const scopes = [...MODERATE_READ_SCOPES, "user:read:chat", "moderator:read:followers", "bits:read"];
    const subscribe = vi.fn<Subscribe>(async (type) => {
      if (type === "channel.cheer") throw new Error("403 Forbidden");
    });
    const active: boolean[] = [];
    const chats: ChatMessage[] = [];
    const log = logSink();
    const socket = new NoticeSocket({
      auth: () => ({ userId: "42", login: "examplechannel", scopes }),
      channel: () => "examplechannel",
      feed: () => defaultFeed(),
      broadcasterId: async () => "42",
      subscribe,
      emotes: () => new Map(),
      onChat: (message) => chats.push(message),
      onModAction: () => undefined,
      onScopeProblem: () => undefined,
      onCheerActive: (value) => active.push(value),
      log,
    });
    socket.start();
    FakeSocket.latest().receive(welcomeFrame("sess-1"));
    for (let i = 0; i < 4; i += 1) await flush();
    expect(subscribe.mock.calls.map((callArgs) => callArgs[0])).toEqual([
      "channel.moderate",
      "channel.warning.send",
      "channel.warning.acknowledge",
      "channel.unban_request.create",
      "channel.unban_request.resolve",
      "channel.chat.notification",
      "channel.follow",
      "channel.cheer",
    ]);
    expect(active).toEqual([false]);
    socket.stop();
    expect(active).toEqual([false, false]);
  });
});

describe("redemption socket", () => {
  function redemptions(subscribe = vi.fn(async (_sessionId: string) => undefined)) {
    const statuses: string[] = [];
    const redeemed: string[] = [];
    const log = logSink();
    const client = new EventSubClient({
      subscribe,
      onRedemption: (redemption) => redeemed.push(`${redemption.rewardTitle}:${redemption.userName}:${redemption.userLogin}:${redemption.userId}`),
      onStatus: (detail) => statuses.push(detail),
      log,
    });
    return { client, subscribe, statuses, redeemed, log };
  }

  it("subscribes after the welcome and hands redemptions to the engine", async () => {
    const { client, subscribe, statuses, redeemed, log } = redemptions();
    client.start();
    FakeSocket.latest().receive(welcomeFrame("sess-9"));
    await flush();
    expect(subscribe).toHaveBeenCalledWith("sess-9");
    expect(statuses).toEqual(["Listening for redemptions"]);
    expect(log.lines).toContain("info eventsub redemption subscription ready");
    FakeSocket.latest().receive(
      notificationFrame("channel.channel_points_custom_reward_redemption.add", {
        id: "r-1",
        user_id: "77",
        user_login: "ace",
        user_name: "Ace",
        user_input: "please",
        reward: { id: "rw", title: "Hydrate", cost: 50 },
      }),
    );
    FakeSocket.latest().receive({ metadata: { message_type: "revocation" } });
    expect(redeemed).toEqual(["Hydrate:Ace:ace:77"]);
    expect(statuses.at(-1)).toBe("Twitch revoked channel point access. Log in again.");
    client.stop();
  });

  it("shows a refused subscription and retries a dropped socket", async () => {
    const { client, statuses, log } = redemptions(vi.fn(async () => {
      throw new Error("Missing scope channel:read:redemptions");
    }));
    client.start();
    FakeSocket.latest().receive(welcomeFrame("sess-9"));
    await flush();
    expect(statuses).toEqual(["Listening for redemptions", "Missing scope channel:read:redemptions"]);
    expect(log.lines).toContain("error eventsub subscribe failed");
    FakeSocket.latest().drop();
    expect(statuses.at(-1)).toBe("Channel points disconnected. Retrying in 2s.");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.latest().receive(welcomeFrame("sess-10", 5));
    await flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeSocket.instances).toHaveLength(3);
    expect(log.lines).toContain("error eventsub keepalive missed");
    client.stop();
  });
});
