import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatFromStreamStatus } from "../src/shared/parsers/eventsub-events";
import { mapKickFollowEvent, mapKickGiftEvent, mapKickSubscriptionEvent } from "../src/shared/kick/events";
import { kickNoticeMessage } from "../src/shared/kick/chat";
import { parseYoutubeLiveBroadcast, YoutubeApiError, YoutubeDataApi } from "../src/shared/platform/youtube-api";
import { YOUTUBE_QUOTA_COSTS, YoutubeQuotaMeter } from "../src/shared/platform/youtube-quota";
import { chatFromYoutubeBroadcast, emptyYoutubeLiveMemory, stepYoutubeLive, YoutubeLiveWatch, youtubeLivePollDelay, YOUTUBE_LIVE_BACKOFF_MS, YOUTUBE_LIVE_POLL_MS } from "../src/shared/platform/youtube-live";
import { eventFromDeskLine } from "../src/shared/stream-event";
import { renderEventLine } from "../src/shared/tts-builtin";

const now = Date.parse("2026-06-01T18:05:00Z");

function fixture(name: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "events", name), "utf8")) as unknown;
}

describe("live event fixtures", () => {
  it("maps a Twitch live stream and drops a premiere or a payload with no stream id", () => {
    const online = chatFromStreamStatus({ event: fixture("twitch-stream-online.json") }, "stream.online", "fallback", now);
    expect(online).toMatchObject({
      id: "stream-online-9001",
      platform: "twitch",
      channel: "examplechannel",
      username: "examplechannel",
      displayName: "ExampleChannel",
      authorId: "1337",
      noticeKind: "stream-online",
      notice: "Stream started",
      plainText: "Stream started",
      deskOnly: true,
      timestamp: Date.parse("2026-06-01T18:00:00Z"),
    });
    const offline = chatFromStreamStatus({ event: fixture("twitch-stream-offline.json") }, "stream.offline", "fallback", now);
    expect(offline).toMatchObject({
      id: "stream-offline-9001",
      noticeKind: "stream-offline",
      notice: "Stream ended",
      timestamp: now,
      deskOnly: true,
    });
    expect(chatFromStreamStatus({ event: fixture("twitch-stream-premiere.json") }, "stream.online", "fallback", now)).toBeNull();
    expect(chatFromStreamStatus({ event: { broadcaster_user_id: "1337", type: "live" } }, "stream.online", "fallback", now)).toBeNull();
    expect(eventFromDeskLine({
      platform: "twitch",
      noticeKind: online?.noticeKind,
      sourceId: online?.id,
      channel: online?.channel,
      text: online?.plainText,
      actor: { id: online?.authorId, login: online?.username, displayName: online?.displayName },
    })?.kind).toBe("stream.online");
  });

  it("maps Kick follows, new subs, renewals, and one gift event per webhook", () => {
    const follow = mapKickFollowEvent(fixture("kick-follow.json"), "msg-follow", now);
    const sub = mapKickSubscriptionEvent(fixture("kick-subscription-new.json"), "msg-sub", "sub", now);
    const resub = mapKickSubscriptionEvent(fixture("kick-subscription-renewal.json"), "msg-resub", "resub", now);
    const gifts = mapKickGiftEvent(fixture("kick-subscription-gifts.json"), "msg-gifts", now);
    const anonymous = mapKickGiftEvent(fixture("kick-subscription-gifts-anonymous.json"), "msg-anon", now);
    expect(follow).toMatchObject({
      id: "msg-follow",
      noticeKind: "follow",
      channelSlug: "examplechannel",
      userId: "987654321",
      login: "viewer_one",
      displayName: "viewer_one",
      anonymous: false,
    });
    expect(sub).toMatchObject({ noticeKind: "sub", amount: "1 mo", userId: "987654321" });
    expect(resub).toMatchObject({ noticeKind: "resub", amount: "3 mo" });
    expect(gifts).toMatchObject({ noticeKind: "subgift", amount: "2", count: 2, login: "viewer_one" });
    expect(anonymous).toMatchObject({ noticeKind: "subgift", amount: "1", count: 1, userId: "", login: "", displayName: "someone", anonymous: true });
    const rendered = [follow, sub, resub, gifts, anonymous].map((line) => JSON.stringify(line));
    expect(rendered.join("\n")).not.toContain("profile_picture");
    expect(rendered.join("\n")).not.toContain("example.com");
    expect(mapKickFollowEvent({}, "msg-empty", now)).toBeNull();
    expect(mapKickGiftEvent(fixture("kick-subscription-gifts.json"), "  ", now)).toBeNull();
    const giftMessage = kickNoticeMessage(gifts!);
    expect(giftMessage).toMatchObject({
      platform: "kick",
      noticeKind: "subgift",
      amount: "2",
      plainText: "viewer_one gifted 2",
      deskOnly: false,
    });
    expect(kickNoticeMessage(follow!).deskOnly).toBe(true);
    expect(kickNoticeMessage(anonymous!).username).toBe("");
    expect(kickNoticeMessage(anonymous!).authorId).toBeUndefined();
  });

  it("seeds YouTube broadcasts that are already live, then reports later starts and ends", () => {
    const live = parseYoutubeLiveBroadcast(fixture("youtube-live-broadcast.json"));
    const testing = parseYoutubeLiveBroadcast(fixture("youtube-live-broadcast-testing.json"));
    expect(live).toEqual({
      id: "broadcast-live-1",
      title: "Evening stream",
      channelId: "UCexamplechannel00000001",
      life: "live",
      actualStartTime: "2026-06-01T18:00:00Z",
      actualEndTime: "",
    });
    expect(JSON.stringify(live)).not.toContain("thumb.jpg");
    expect(JSON.stringify(live)).not.toContain("etag");
    expect(testing?.life).toBe("testing");
    const seeded = stepYoutubeLive(emptyYoutubeLiveMemory(), [live!, testing!], now, "Example channel");
    expect(seeded.messages).toEqual([]);
    expect(seeded.memory.seeded).toBe(true);
    expect(Object.keys(seeded.memory.live)).toEqual(["broadcast-live-1"]);
    const started = stepYoutubeLive(seeded.memory, [live!, { ...live!, id: "broadcast-live-2", title: "Second hour" }], now, "Example channel");
    expect(started.messages).toHaveLength(1);
    expect(started.messages[0]).toMatchObject({
      noticeKind: "stream-online",
      deskOnly: true,
      displayName: "Example channel",
      plainText: "Second hour",
      channel: "UCexamplechannel00000001",
    });
    const ended = stepYoutubeLive(started.memory, [], now, "Example channel");
    expect(ended.messages.map((message) => message.noticeKind).sort()).toEqual(["stream-offline", "stream-offline"]);
    expect(ended.messages.every((message) => message.plainText === "Evening stream" || message.plainText === "Second hour")).toBe(true);
    const again = stepYoutubeLive(ended.memory, [live!], now, "Example channel");
    expect(again.messages.map((message) => message.id)).toEqual([
      chatFromYoutubeBroadcast({
        phase: "started",
        id: live!.id,
        title: live!.title,
        channelId: live!.channelId,
        startedAt: live!.actualStartTime,
        channelName: "Example channel",
      }, now)?.id,
    ]);
  });

  it("waits out a low YouTube quota and stretches after errors", async () => {
    expect(youtubeLivePollDelay({ remaining: 10_000, paused: false, errors: 0 })).toBe(YOUTUBE_LIVE_POLL_MS);
    expect(youtubeLivePollDelay({ remaining: 799, paused: false, errors: 0 })).toBe(YOUTUBE_LIVE_BACKOFF_MS);
    expect(youtubeLivePollDelay({ remaining: 10_000, paused: true, errors: 0 })).toBe(YOUTUBE_LIVE_BACKOFF_MS);
    expect(youtubeLivePollDelay({ remaining: 10_000, paused: false, errors: 1 })).toBe(YOUTUBE_LIVE_POLL_MS * 2);
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (url) => {
      calls.push(String(url));
      return Response.json({ items: [fixture("youtube-live-broadcast.json"), fixture("youtube-live-broadcast-testing.json")] });
    };
    const meter = new YoutubeQuotaMeter();
    const listed = await new YoutubeDataApi({ token: async () => "token", fetchImpl, meter }).listOwnLiveBroadcasts();
    const listedUrl = new URL(calls[0] ?? "https://www.googleapis.com/youtube/v3/liveBroadcasts");
    expect(listedUrl.pathname).toBe("/youtube/v3/liveBroadcasts");
    expect(listedUrl.searchParams.get("part")).toBe("snippet,status");
    expect(listedUrl.searchParams.get("broadcastStatus")).toBe("active");
    expect(listedUrl.searchParams.get("mine")).toBeNull();
    expect(listedUrl.searchParams.get("id")).toBeNull();
    expect(listedUrl.searchParams.get("maxResults")).toBe("10");
    expect(listed.map((row) => row.id)).toEqual(["broadcast-live-1", "broadcast-testing-1"]);
    expect(meter.usedUnits).toBe(YOUTUBE_QUOTA_COSTS.liveBroadcastsList);
    expect(renderEventLine("stream-online", { user: "Example channel", amount: "", text: "Evening stream" })).toBe("Stream started.");
    expect(renderEventLine("stream-offline", { user: "Example channel", amount: "", text: "" })).toBe("Stream ended.");
  });
});

describe("YouTube live watch", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not announce a broadcast that is already live, and skips the list while quota is low", async () => {
    vi.useFakeTimers();
    const messages: { noticeKind?: string; plainText: string }[] = [];
    let rows = [parseYoutubeLiveBroadcast(fixture("youtube-live-broadcast.json"))].filter((row) => row !== null);
    let calls = 0;
    let active = true;
    let remaining = 10_000;
    const watch = new YoutubeLiveWatch({
      active: () => active,
      list: async () => {
        calls += 1;
        return rows;
      },
      onMessages: (next) => messages.push(...next),
      remaining: () => remaining,
      channelName: () => "Example channel",
      log: { info() {}, error() {} },
      now: () => now,
    });
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    expect(messages).toEqual([]);
    rows = [];
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS);
    expect(messages.map((message) => message.noticeKind)).toEqual(["stream-offline"]);
    remaining = 100;
    const before = calls;
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS);
    expect(calls).toBe(before);
    active = false;
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_BACKOFF_MS);
    rows = [parseYoutubeLiveBroadcast(fixture("youtube-live-broadcast.json"))].filter((row) => row !== null);
    remaining = 10_000;
    active = true;
    watch.poke();
    await vi.advanceTimersByTimeAsync(0);
    expect(messages.filter((message) => message.noticeKind === "stream-online")).toEqual([]);
    watch.stop();
  });

  it("stays quiet with no broadcast, then notices a stream that starts later", async () => {
    vi.useFakeTimers();
    const messages: { noticeKind?: string; plainText: string }[] = [];
    const errors: string[] = [];
    const urls: string[] = [];
    let phase: "empty" | "disabled" | "live" = "empty";
    const meter = new YoutubeQuotaMeter();
    const fetchImpl: typeof fetch = async (url) => {
      urls.push(String(url));
      if (phase === "disabled") {
        return Response.json({
          error: {
            errors: [{ reason: "liveStreamingNotEnabled", message: "The user is not enabled for live streaming." }],
            message: "The user is not enabled for live streaming.",
          },
        }, { status: 403 });
      }
      if (phase === "live") return Response.json({ items: [fixture("youtube-live-broadcast.json")] });
      return Response.json({ items: [] });
    };
    const watch = new YoutubeLiveWatch({
      active: () => true,
      list: () => new YoutubeDataApi({ token: async () => "token", fetchImpl, meter }).listOwnLiveBroadcasts(),
      onMessages: (next) => messages.push(...next),
      remaining: () => 10_000,
      channelName: () => "Example channel",
      log: { info() {}, error(_message, fields) { errors.push(String(fields?.message ?? "")); } },
      now: () => now,
    });
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toEqual([]);
    expect(messages).toEqual([]);
    expect(new URL(urls[0] ?? "https://www.googleapis.com").searchParams.get("broadcastStatus")).toBe("active");
    expect(new URL(urls[0] ?? "https://www.googleapis.com").searchParams.has("mine")).toBe(false);
    phase = "disabled";
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS);
    expect(urls).toHaveLength(2);
    expect(errors).toEqual([]);
    expect(messages).toEqual([]);
    phase = "live";
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS);
    expect(urls).toHaveLength(3);
    expect(errors).toEqual([]);
    expect(messages.map((message) => message.noticeKind)).toEqual(["stream-online"]);
    expect(messages[0]?.plainText).toBe("Evening stream");
    expect(meter.usedUnits).toBe(3 * YOUTUBE_QUOTA_COSTS.liveBroadcastsList);
    watch.stop();
  });

  it("uses a not-live error as the baseline, so the next live broadcast is noticed", async () => {
    vi.useFakeTimers();
    const messages: { noticeKind?: string }[] = [];
    const errors: string[] = [];
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return Response.json({
          error: { errors: [{ reason: "liveBroadcastNotFound", message: "Live broadcast not found." }], message: "Live broadcast not found." },
        }, { status: 404 });
      }
      return Response.json({ items: [fixture("youtube-live-broadcast.json")] });
    };
    const watch = new YoutubeLiveWatch({
      active: () => true,
      list: () => new YoutubeDataApi({ token: async () => "token", fetchImpl }).listOwnLiveBroadcasts(),
      onMessages: (next) => messages.push(...next),
      remaining: () => 10_000,
      channelName: () => "Example channel",
      log: { info() {}, error(_message, fields) { errors.push(String(fields?.message ?? "")); } },
      now: () => now,
    });
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    expect(messages).toEqual([]);
    expect(errors).toEqual([]);
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS);
    expect(calls).toBe(2);
    expect(errors).toEqual([]);
    expect(messages.map((message) => message.noticeKind)).toEqual(["stream-online"]);
    watch.stop();
  });

  it("does not announce an ending when a not-live error follows a live baseline", async () => {
    vi.useFakeTimers();
    const messages: { noticeKind?: string }[] = [];
    let phase: "live" | "missing" | "ended" = "live";
    const fetchImpl: typeof fetch = async () => {
      if (phase === "missing") {
        return Response.json({
          error: { errors: [{ reason: "liveBroadcastNotFound", message: "Live broadcast not found." }], message: "Live broadcast not found." },
        }, { status: 404 });
      }
      if (phase === "ended") return Response.json({ items: [] });
      return Response.json({ items: [fixture("youtube-live-broadcast.json")] });
    };
    const watch = new YoutubeLiveWatch({
      active: () => true,
      list: () => new YoutubeDataApi({ token: async () => "token", fetchImpl }).listOwnLiveBroadcasts(),
      onMessages: (next) => messages.push(...next),
      remaining: () => 10_000,
      channelName: () => "Example channel",
      log: { info() {}, error() {} },
      now: () => now,
    });
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(messages).toEqual([]);
    phase = "missing";
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS);
    expect(messages).toEqual([]);
    phase = "ended";
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS);
    expect(messages.map((message) => message.noticeKind)).toEqual(["stream-offline"]);
    watch.stop();
  });

  it("backs off after a rejected live list", async () => {
    vi.useFakeTimers();
    const errors: string[] = [];
    let calls = 0;
    const watch = new YoutubeLiveWatch({
      active: () => true,
      list: async () => {
        calls += 1;
        throw new YoutubeApiError(500, "backendError", "Backend Error");
      },
      onMessages: () => undefined,
      remaining: () => 10_000,
      channelName: () => "Example channel",
      log: { info() {}, error(_message, fields) { errors.push(String(fields?.message ?? "")); } },
      now: () => now,
    });
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    expect(errors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(YOUTUBE_LIVE_POLL_MS);
    expect(calls).toBe(2);
    watch.stop();
  });
});
