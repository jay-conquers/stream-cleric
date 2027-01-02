import { afterEach, describe, expect, it } from "vitest";
import { Logger } from "../src/shared/logger";
import type { BotEventFrame } from "../src/shared/bot-events";
import type { NormalizedChatMessage } from "../src/shared/platform/types";
import {
  OverlayProducer,
  overlayProducerConfig,
  type OverlayProducerOptions,
} from "../src/main/overlay-producer";
import { settle, until } from "./helpers/fetch-router";

const NOW = 1_700_000_000_000;
const producers: OverlayProducer[] = [];

afterEach(() => {
  for (const producer of producers.splice(0)) producer.stop();
});

class FakeFeed {
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  readonly response: Response;
  private readonly encoder = new TextEncoder();

  constructor() {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.controller = controller;
      },
    });
    this.response = new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }

  send(frame: BotEventFrame): void {
    this.controller.enqueue(this.encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
  }

  drop(): void {
    this.controller.close();
  }
}

function message(id: string, text: string, patch: Partial<NormalizedChatMessage> = {}): NormalizedChatMessage {
  return {
    platform: "twitch",
    messageId: id,
    channelId: "42",
    text,
    publishedAt: NOW,
    user: {
      id: "7",
      login: "ace",
      displayName: "Ace",
      roles: ["everyone"],
      badges: [],
    },
    ...patch,
  };
}

function producer(options: Partial<OverlayProducerOptions>): OverlayProducer {
  const instance = new OverlayProducer({
    url: "http://127.0.0.1:4788/api/events",
    credential: "test-bot-key",
    log: new Logger(null),
    now: () => NOW,
    maxMessages: 200,
    retryDelayMs: () => 1,
    ...options,
  });
  producers.push(instance);
  return instance;
}

describe("overlay bot feed producer", () => {
  it("uses the hosted loopback and bot key by default, without new wiring", () => {
    expect(overlayProducerConfig({ STREAMCLERIC_BOT_API_KEY: "test-bot-key" })).toEqual({
      url: "http://127.0.0.1:4788/api/events",
      credential: "test-bot-key",
    });
    expect(overlayProducerConfig({ STREAMCLERIC_BOT_PORT: "5000", STREAMCLERIC_BOT_API_KEY: "test-bot-key" })).toEqual({
      url: "http://127.0.0.1:5000/api/events",
      credential: "test-bot-key",
    });
    expect(
      overlayProducerConfig({ STREAMCLERIC_OVERLAY_BOT_URL: "http://127.0.0.1:6000", STREAMCLERIC_BOT_API_KEY: "test-bot-key" }),
    ).toEqual({ url: "http://127.0.0.1:6000/api/events", credential: "test-bot-key" });
    expect(
      overlayProducerConfig({
        STREAMCLERIC_OVERLAY_BOT_URL: "http://127.0.0.1:6000/api/events",
        STREAMCLERIC_BOT_API_KEY: "test-bot-key",
      }),
    ).toEqual({ url: "http://127.0.0.1:6000/api/events", credential: "test-bot-key" });
  });

  it("stays inert when no bot key is configured", async () => {
    let calls = 0;
    const instance = producer({
      credential: "",
      fetchImpl: async () => {
        calls += 1;
        return new FakeFeed().response;
      },
    });
    instance.start();
    await settle(20);
    expect(calls).toBe(0);
    expect(instance.recent()).toEqual([]);
    expect(instance.live()).toEqual({});
  });

  it("translates bot messages into desktop chat lines with the recents cap and order", async () => {
    const feed = new FakeFeed();
    let fetched = 0;
    const instance = producer({
      maxMessages: 3,
      fetchImpl: async () => {
        fetched += 1;
        return feed.response;
      },
    });
    instance.start();
    await until(() => fetched === 1, "the feed connection");

    feed.send({
      type: "snapshot",
      messages: [message("a", "first"), message("b", "second")],
    });
    await until(() => instance.recent().length === 2, "the snapshot history");
    feed.send({
      type: "chat",
      message: message("c", "third", {
        user: {
          id: "8",
          login: "coolmod",
          displayName: "CoolMod",
          roles: ["everyone", "mod"],
          badges: [{ id: "moderator", label: "Moderator" }],
        },
      }),
    });
    feed.send({ type: "chat", message: message("d", "fourth") });
    await until(() => instance.recent().at(-1)?.id === "d", "the newest chat line");
    await until(() => instance.recent().length === 3, "the recents cap");

    expect(instance.recent().map((row) => row.id)).toEqual(["b", "c", "d"]);
    expect(instance.recent()[1]).toMatchObject({
      id: "c",
      platform: "twitch",
      channel: "42",
      username: "coolmod",
      displayName: "CoolMod",
      authorId: "8",
      color: "",
      kind: "chat",
      plainText: "third",
      segments: [{ type: "text", text: "third" }],
      timestamp: NOW,
      badges: [{ kind: "mod", label: "Moderator" }],
    });

    const lines = instance.lines();
    expect(lines.map((line) => line.id)).toEqual(["b", "c", "d"]);
    expect(lines[0]).toMatchObject({
      id: "b",
      platform: "twitch",
      name: "Ace",
      nameColor: "#ffffff",
      badges: [],
      parts: [{ type: "text", text: "second" }],
      action: false,
      opacity: 1,
    });
  });

  it("updates live() from stream frames and omits fields the bot has not observed", async () => {
    const feed = new FakeFeed();
    let fetched = 0;
    const instance = producer({
      fetchImpl: async () => {
        fetched += 1;
        return feed.response;
      },
    });
    instance.start();
    await until(() => fetched === 1, "the feed connection");

    feed.send({
      type: "snapshot",
      messages: [],
      stream: { platform: "twitch", live: true, title: "Ranked grind", category: "Valorant" },
    });
    await until(() => instance.live().live === "true", "the live snapshot");
    expect(instance.live()).toEqual({
      "twitch.live": "true",
      live: "true",
      "twitch.title": "Ranked grind",
      title: "Ranked grind",
      "twitch.game": "Valorant",
      game: "Valorant",
    });

    feed.send({ type: "stream", state: { platform: "twitch", live: false, title: "Away" } });
    await until(() => instance.live().live === "false", "the offline stream frame");
    // An offline channel keeps its title for the platform key; the combined
    // keys only exist while a source is live, as buildLiveSnapshot does.
    expect(instance.live()).toEqual({
      "twitch.live": "false",
      live: "false",
      "twitch.title": "Away",
    });

    feed.send({ type: "stream", state: { platform: "twitch", title: "Live is unknown" } });
    await until(() => instance.live()["twitch.title"] === "Live is unknown", "the unknown-live stream frame");
    expect(instance.live()).toEqual({ "twitch.title": "Live is unknown" });
  });

  it("replaces history on a reconnect snapshot, so already-seen lines never duplicate", async () => {
    const first = new FakeFeed();
    const second = new FakeFeed();
    let fetched = 0;
    const instance = producer({
      maxMessages: 10,
      fetchImpl: async () => {
        fetched += 1;
        return fetched === 1 ? first.response : second.response;
      },
    });
    instance.start();
    await until(() => fetched === 1, "the first feed connection");
    first.send({ type: "snapshot", messages: [message("a", "first")] });
    first.send({ type: "chat", message: message("b", "second") });
    await until(() => instance.recent().map((row) => row.id).join(",") === "a,b", "the first history");

    first.drop();
    await until(() => fetched === 2, "the reconnect", 3_000);
    // The reconnect snapshot is authoritative: it already contains a and b.
    second.send({ type: "snapshot", messages: [message("a", "first"), message("b", "second")] });
    second.send({ type: "chat", message: message("c", "third") });
    await until(() => instance.recent().map((row) => row.id).join(",") === "a,b,c", "the resumed history");
    expect(instance.recent().map((row) => row.id)).toEqual(["a", "b", "c"]);

    // A repeated chat frame for a line the snapshot already carried is ignored.
    second.send({ type: "chat", message: message("b", "second") });
    await settle(20);
    expect(instance.recent().map((row) => row.id)).toEqual(["a", "b", "c"]);
  });
});
