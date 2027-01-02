import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeSocket } from "./helpers/fake-socket";
import { until } from "./helpers/fetch-router";
import { CLIENT_ID, connectTwitch, createBot, startHttp, twitchChat, type BotFixture } from "./helpers/bot";

interface FeedFrame {
  type?: string;
  [key: string]: unknown;
}

interface Feed {
  frames: FeedFrame[];
  close: () => void;
}

interface Reply {
  status: number;
  json: unknown;
}

const servers: { close: () => Promise<void> }[] = [];
const fixtures: BotFixture[] = [];
const feeds: Feed[] = [];

function get(port: number, pathname: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: pathname, headers: { Host: `localhost:${port}`, ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: unknown = undefined;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** A real SSE reader over the bot's HTTP server. */
function openFeed(port: number, headers: Record<string, string>): Feed {
  const frames: FeedFrame[] = [];
  const req = http.request(
    {
      host: "127.0.0.1",
      port,
      path: "/api/events",
      headers: { Host: `localhost:${port}`, Accept: "text/event-stream", ...headers },
    },
    (res) => {
      let buffer = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk.replace(/\r\n/g, "\n");
        let end = buffer.indexOf("\n\n");
        while (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          for (const line of block.split("\n")) {
            if (!line.startsWith("data:")) continue;
            try {
              frames.push(JSON.parse(line.slice("data:".length).trimStart()) as FeedFrame);
            } catch {
              // Ignore a malformed frame; the next one still arrives.
            }
          }
          end = buffer.indexOf("\n\n");
        }
      });
    },
  );
  req.end();
  const feed: Feed = {
    frames,
    close: () => {
      req.destroy();
    },
  };
  feeds.push(feed);
  return feed;
}

async function serve(bot: BotFixture): Promise<{ port: number; auth: Record<string, string> }> {
  const server = await startHttp(bot.service, {
    host: "127.0.0.1",
    port: 0,
    clientId: () => CLIENT_ID,
    fetchImpl: bot.fetchImpl,
  });
  servers.push(server);
  return { port: server.port, auth: { Authorization: `Bearer ${bot.service.apiKey()}` } };
}

afterEach(async () => {
  for (const feed of feeds.splice(0)) feed.close();
  for (const server of servers.splice(0)) await server.close();
  for (const fixture of fixtures.splice(0)) fixture.stop();
  vi.unstubAllGlobals();
  FakeSocket.reset();
});

describe("bot /api/events feed", () => {
  it("refuses an unauthenticated caller the same way every /api route does", async () => {
    const bot = createBot({ twitch: false });
    fixtures.push(bot);
    const { port } = await serve(bot);
    expect(await get(port, "/api/events")).toMatchObject({ status: 401, json: { error: "Missing bot API key." } });
    expect(await get(port, "/api/events", { Authorization: "Bearer wrong" })).toMatchObject({
      status: 401,
      json: { error: "Missing bot API key." },
    });
  });

  it("sends the snapshot first, then one chat frame per received message", async () => {
    const bot = createBot({ twitch: true });
    fixtures.push(bot);
    const socket = await connectTwitch(bot);
    const { port, auth } = await serve(bot);
    const feed = openFeed(port, auth);

    await until(() => feed.frames.length >= 1, "the snapshot frame");
    expect(feed.frames[0]).toEqual({ type: "snapshot", messages: [] });

    socket.receive(twitchChat({ login: "ace", userId: "7", text: "hello overlay" }));
    await until(() => feed.frames.some((frame) => frame.type === "chat"), "the chat frame");
    const chat = feed.frames.find((frame) => frame.type === "chat");
    expect(chat?.message).toMatchObject({
      platform: "twitch",
      text: "hello overlay",
      user: { id: "7", login: "ace", displayName: "ace" },
    });
  });

  it("puts the bot's recent history and known stream state in the snapshot", async () => {
    const bot = createBot({ twitch: true });
    fixtures.push(bot);
    const socket = await connectTwitch(bot);
    socket.receive(twitchChat({ login: "ace", userId: "7", text: "already here" }));
    // The bot's five-second tick is where Twitch's stream state refreshes.
    await bot.service.tick();
    const { port, auth } = await serve(bot);
    const feed = openFeed(port, auth);
    await until(() => feed.frames.length >= 1, "the snapshot frame");
    const snapshot = feed.frames[0];
    expect(snapshot).toMatchObject({
      type: "snapshot",
      stream: { platform: "twitch", live: true, title: "Ranked grind", category: "Valorant" },
    });
    const messages = snapshot?.messages as { text?: string }[];
    expect(messages.map((message) => message.text)).toContain("already here");
  });

  it("keeps accepting chat after a consumer disconnects", async () => {
    const bot = createBot({ twitch: true });
    fixtures.push(bot);
    const socket = await connectTwitch(bot);
    const { port, auth } = await serve(bot);
    const first = openFeed(port, auth);
    await until(() => first.frames.length >= 1, "the first snapshot");
    first.close();
    await new Promise((resolve) => setTimeout(resolve, 10));

    socket.receive(twitchChat({ login: "ace", userId: "7", text: "after the drop" }));
    await until(() => bot.service.eventSnapshot().messages.some((message) => message.text === "after the drop"), "the message in the bot history");

    const second = openFeed(port, auth);
    await until(() => second.frames.length >= 1, "the second snapshot");
    const messages = (second.frames[0]?.messages ?? []) as { text?: string }[];
    expect(messages.map((message) => message.text)).toContain("after the drop");
  });
});
