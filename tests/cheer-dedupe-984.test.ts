import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { EventAlerts } from "../src/main/event-alerts";
import type { AlertMedia } from "../src/main/alert-media";
import { NoticeSocket } from "../src/main/twitch/notices";
import { defaultAlertsFile } from "../src/shared/alerts";
import { chatFromCheer } from "../src/shared/parsers/eventsub-events";
import { defaultFeed } from "../src/shared/feed-toggles";
import { PresentationLock } from "../src/shared/presentation-lock";
import type { ChatMessage } from "../src/shared/types";
import { FakeSocket, notificationFrame, welcomeFrame } from "./helpers/fake-socket";
import { tempDir } from "./helpers/tmp";

const NOW = Date.parse("2026-12-31T20:00:00.000Z");

function ircCheer(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "irc-cheer-1",
    platform: "twitch",
    channel: "examplechannel",
    username: "ace",
    displayName: "Ace",
    authorId: "9",
    color: "#fff",
    badges: [],
    segments: [{ type: "text", text: "hello" }],
    plainText: "hello",
    timestamp: NOW,
    kind: "system",
    noticeKind: "cheer",
    amount: "100 bits",
    ...overrides,
  };
}

function eventsubCheer(messageId: string, at = NOW + 200): ChatMessage {
  const message = chatFromCheer(
    {
      metadata: { message_id: messageId, message_timestamp: new Date(at).toISOString() },
      payload: {
        event: {
          is_anonymous: false,
          user_id: "9",
          user_login: "ace",
          user_name: "Ace",
          message: "hello",
          bits: 100,
          broadcaster_user_login: "examplechannel",
        },
      },
    },
    "examplechannel",
    at,
  );
  if (!message) throw new Error("cheer fixture did not parse");
  return message;
}

function alertBox() {
  let spoken = 0;
  let frames = 0;
  const log: string[] = [];
  const alerts = new EventAlerts({
    dir: tempDir("cleric-cheer-984-"),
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
    broadcast: () => {
      frames += 1;
    },
    overlayCount: () => 1,
    say: () => undefined,
    log: {
      info: (message, extra) => log.push(`info ${message} ${JSON.stringify(extra ?? {})}`),
      error: (message, extra) => log.push(`error ${message} ${JSON.stringify(extra ?? {})}`),
    },
  });
  return { alerts, spoken: () => spoken, frames: () => frames, log };
}

async function cheersOn(alerts: EventAlerts): Promise<void> {
  const file = defaultAlertsFile();
  await alerts.save({
    ...file,
    migratedThankYous: true,
    migratedReactions: true,
    alerts: file.alerts.map((alert) =>
      alert.kind === "cheer"
        ? { ...alert, enabled: true, speak: true, chat: false, durationMs: 0, fade: false, minAmount: 0 }
        : { ...alert, enabled: false, speak: false, chat: false },
    ),
  });
}

async function settle(ms = 1_500): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("channel.cheer redelivery", () => {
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

  async function flush(): Promise<void> {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  }

  it("drops a redelivered notification by its EventSub message id", async () => {
    const chats: ChatMessage[] = [];
    const log: string[] = [];
    const subscribe: Mock<Subscribe> = vi.fn<Subscribe>(async () => undefined);
    const socket = new NoticeSocket({
      auth: () => ({ userId: "42", login: "examplechannel", scopes: ["user:read:chat", "bits:read"] }),
      channel: () => "examplechannel",
      feed: () => defaultFeed(),
      broadcasterId: async () => "42",
      subscribe,
      emotes: () => new Map(),
      onChat: (message) => chats.push(message),
      onModAction: () => undefined,
      onScopeProblem: () => undefined,
      log: { info: (message) => log.push(message), error: (message) => log.push(message) },
    });
    socket.start();
    const live = FakeSocket.latest();
    live.receive(welcomeFrame("sess-cheer"));
    await flush();

    const event = {
      is_anonymous: false,
      user_id: "9",
      user_login: "ace",
      user_name: "Ace",
      message: "hello",
      bits: 100,
      broadcaster_user_login: "examplechannel",
    };
    const frame = notificationFrame("channel.cheer", event, { message_id: "notice-dup-1" });
    live.receive(frame);
    live.receive(frame);
    await flush();

    expect(chats).toHaveLength(1);
    expect(log).toContain("eventsub notification duplicate dropped");
    expect(log.filter((line) => line === "cheer event received")).toHaveLength(1);
    socket.stop();
  });
});

describe("one spoken announcement per cheer event", () => {
  it("speaks once when EventSub redelivers the same cheer notification", async () => {
    const box = alertBox();
    await cheersOn(box.alerts);
    const cheer = eventsubCheer("msg-dup-1");
    box.alerts.offerChat(cheer);
    box.alerts.offerChat(cheer);
    await settle();
    expect(box.spoken()).toBe(1);
    expect(box.log.some((line) => line.includes("duplicate cheer alert dropped"))).toBe(true);
    expect(box.log.filter((line) => line.includes("alert speech enqueued"))).toHaveLength(1);
  });

  it("speaks once when one cheer arrives on both the IRC and EventSub routes", async () => {
    const box = alertBox();
    await cheersOn(box.alerts);
    box.alerts.offerChat(ircCheer());
    box.alerts.offerChat(eventsubCheer("msg-route-1"));
    await settle();
    expect(box.spoken()).toBe(1);
  });

  it("still speaks for two genuinely different cheers from the same user and amount", async () => {
    const box = alertBox();
    await cheersOn(box.alerts);
    box.alerts.offerChat(eventsubCheer("msg-a", NOW));
    box.alerts.offerChat(eventsubCheer("msg-b", NOW + 2_000));
    await settle(2_300);
    expect(box.spoken()).toBe(2);
  });
});
