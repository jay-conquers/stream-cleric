import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { YoutubeBotTokens } from "../packages/bot/src/store";
import { youtubeDesk } from "../src/main/youtube/desk";
import { YoutubeDataApi } from "../src/shared/platform/youtube-api";
import { YOUTUBE_OAUTH_SCOPE } from "../src/shared/platform/youtube-oauth";
import { YoutubeQuotaMeter } from "../src/shared/platform/youtube-quota";
import {
  chooseConcurrentViewers,
  readChannelSubscriberCount,
  readConcurrentViewers,
  readLiveStreamingViewers,
} from "../src/shared/parsers/youtube";
import { YoutubeLive } from "../src/shared/youtube/page-reader";

const CHANNEL = "UCchannel00000000000000001";
const VIDEO = "livevideoli";

function player(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    videoDetails: { videoId: VIDEO, title: "Sunday stream", isLive: true, viewCount: "22", ...extra },
    playabilityStatus: { status: "OK" },
    microformat: {
      playerMicroformatRenderer: {
        liveBroadcastDetails: { concurrentViewers: "4" },
      },
    },
  });
}

function channelHtml(playerJson = player()): string {
  return `<html><title>Sunday stream - YouTube</title><script>var ytInitialPlayerResponse = ${playerJson};</script>
    "INNERTUBE_API_KEY":"AIzaSyTESTKEY1234567" "INNERTUBE_CLIENT_VERSION":"2.20261120.01.00"</html>`;
}

const CHAT_HTML = `<html><script>ytInitialData = {"contents":{"liveChatRenderer":{"continuations":[{"invalidationContinuationData":{"continuation":"BOOT_TOKEN_123456","timeoutMs":5000}}]}}};</script>
  "INNERTUBE_API_KEY":"AIzaSyTESTKEY1234567" "INNERTUBE_CLIENT_VERSION":"2.20261120.01.00"</html>`;

const LIVE_CHAT = JSON.stringify({
  continuationContents: {
    liveChatContinuation: {
      continuations: [{ invalidationContinuationData: { continuation: "NEXT_TOKEN_abcdef", timeoutMs: 5000 } }],
      actions: [],
    },
  },
});

describe("concurrent viewer parsing", () => {
  it("ignores the cumulative view count and keeps only a live concurrent count", () => {
    expect(readConcurrentViewers({ videoDetails: { isLive: true, viewCount: "22" } })).toBeNull();
    expect(readConcurrentViewers({ videoDetails: { isLive: true, viewCount: "1,234" } })).toBeNull();
    expect(
      readConcurrentViewers({
        videoDetails: { isLive: true, viewCount: "99999" },
        microformat: { playerMicroformatRenderer: { liveBroadcastDetails: { concurrentViewers: "1,234" } } },
      }),
    ).toBe(1234);
    expect(
      readConcurrentViewers({
        playabilityStatus: { status: "LIVE_STREAM_OFFLINE" },
        videoDetails: { isLive: true, viewCount: "22" },
        microformat: { playerMicroformatRenderer: { liveBroadcastDetails: { concurrentViewers: "4" } } },
      }),
    ).toBeNull();
    expect(
      readConcurrentViewers({
        videoDetails: { isLive: false, viewCount: "22" },
        microformat: { playerMicroformatRenderer: { liveBroadcastDetails: { concurrentViewers: "4", isLiveNow: false } } },
      }),
    ).toBeNull();
    expect(
      readConcurrentViewers({
        videoDetails: { videoId: "legacyvideo" },
        microformat: { playerMicroformatRenderer: { liveBroadcastDetails: { isLiveNow: true, concurrentViewers: 7 } } },
      }),
    ).toBe(7);
  });

  it("reads videos.list liveStreamingDetails and treats an end time as ended", () => {
    expect(readLiveStreamingViewers({ liveStreamingDetails: { concurrentViewers: "22" } })).toEqual({
      count: 22,
      ended: false,
      startedAt: null,
    });
    expect(readLiveStreamingViewers({ liveStreamingDetails: { concurrentViewers: 0 } })).toEqual({
      count: 0,
      ended: false,
      startedAt: null,
    });
    expect(readLiveStreamingViewers({ liveStreamingDetails: { actualStartTime: "2026-11-29T00:00:00Z" } })).toEqual({
      count: null,
      ended: false,
      startedAt: "2026-11-29T00:00:00Z",
    });
    expect(
      readLiveStreamingViewers({
        liveStreamingDetails: { concurrentViewers: "22", actualEndTime: "2026-11-29T02:00:00Z", actualStartTime: "2026-11-29T00:00:00Z" },
      }),
    ).toEqual({ count: null, ended: true, startedAt: "2026-11-29T00:00:00Z" });
    expect(readLiveStreamingViewers({ id: VIDEO })).toEqual({ count: null, ended: false, startedAt: null });
    expect(chooseConcurrentViewers({ api: { count: 9, ended: false }, page: 4 })).toBe(9);
    expect(chooseConcurrentViewers({ api: { count: null, ended: true }, page: 4 })).toBeNull();
    expect(chooseConcurrentViewers({ api: { count: null, ended: false }, page: 4 })).toBe(4);
    expect(chooseConcurrentViewers({ api: null, page: 4 })).toBe(4);
    expect(chooseConcurrentViewers({ api: null, page: null })).toBeNull();
    expect(chooseConcurrentViewers({ api: { count: 0, ended: false }, page: 4 })).toBe(0);
  });
});

describe("videos.list concurrent viewers", () => {
  it("asks for liveStreamingDetails with the OAuth token and spends one quota unit", async () => {
    const calls: string[] = [];
    const meter = new YoutubeQuotaMeter();
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push(String(input));
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer ya29.SECRETTOKEN");
      return json({
        items: [{ id: VIDEO, liveStreamingDetails: { concurrentViewers: "22", actualStartTime: "2026-11-29T00:00:00Z" } }],
      });
    };
    const api = new YoutubeDataApi({ token: async () => "ya29.SECRETTOKEN", fetchImpl, meter });
    await expect(api.concurrentViewers(VIDEO)).resolves.toEqual({
      count: 22,
      ended: false,
      startedAt: "2026-11-29T00:00:00Z",
    });
    expect(calls[0]).toContain("/videos?");
    expect(calls[0]).toContain("part=liveStreamingDetails");
    expect(calls[0]).toContain(`id=${VIDEO}`);
    expect(calls[0]).not.toContain("viewCount");
    expect(meter.usedUnits).toBe(1);
    const ended = new YoutubeDataApi({
      token: async () => "ya29.SECRETTOKEN",
      fetchImpl: async () =>
        json({ items: [{ liveStreamingDetails: { concurrentViewers: "22", actualEndTime: "2026-11-29T02:00:00Z" } }] }),
    });
    await expect(ended.concurrentViewers(VIDEO)).resolves.toEqual({ count: null, ended: true, startedAt: null });
  });

  it("uses the desk login and returns null when the login cannot answer", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-yt-viewers-"));
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      urls.push(String(input));
      return json({ items: [{ id: VIDEO, liveStreamingDetails: { concurrentViewers: "15" } }] });
    };
    const signedOut = youtubeDesk(dir, { fetchImpl });
    await expect(signedOut.concurrentViewers(VIDEO)).resolves.toBeNull();
    expect(urls).toEqual([]);

    const signedIn = youtubeDesk(fs.mkdtempSync(path.join(os.tmpdir(), "cleric-yt-viewers-in-")), { fetchImpl });
    signedIn.replace(tokens());
    await expect(signedIn.concurrentViewers(VIDEO)).resolves.toEqual({ count: 15, ended: false, startedAt: null });
    expect(urls.some((url) => url.includes("part=liveStreamingDetails"))).toBe(true);

    const failing = youtubeDesk(fs.mkdtempSync(path.join(os.tmpdir(), "cleric-yt-viewers-err-")), {
      fetchImpl: async () => json({ error: { code: 403, message: "forbidden", errors: [{ reason: "forbidden", message: "forbidden" }] } }, 403),
    });
    failing.replace(tokens());
    await expect(failing.concurrentViewers(VIDEO)).resolves.toBeNull();
  });

  it("does not call videos.list when the quota meter is low, backing off, or used up", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      return json({ items: [{ liveStreamingDetails: { concurrentViewers: "9" } }] });
    };
    const low = new YoutubeQuotaMeter();
    low.usedUnits = 9_600;
    const backingOff = new YoutubeQuotaMeter();
    backingOff.fail(false);
    const exhausted = new YoutubeQuotaMeter();
    exhausted.fail(true);
    for (const meter of [low, backingOff, exhausted]) {
      const api = new YoutubeDataApi({ token: async () => "ya29.SECRETTOKEN", fetchImpl, meter });
      await expect(api.concurrentViewers(VIDEO)).resolves.toMatchObject({ skipped: true, count: null });
      expect(meter.usedUnits).toBe(meter === low ? 9_600 : 0);
    }
    expect(calls).toEqual([]);
    expect(low.snapshot().state).toBe("low");
    expect(backingOff.snapshot().state).toBe("backoff");
    expect(exhausted.snapshot().state).toBe("exhausted");
  });
});

describe("channels.list subscriber count", () => {
  it("reads subscriberCount, including zero, and drops the channel id", () => {
    const body = {
      items: [{ id: "UCsecretchannelid0000001", statistics: { subscriberCount: "1200", hiddenSubscriberCount: false } }],
    };
    expect(readChannelSubscriberCount(body)).toBe(1200);
    expect(JSON.stringify(readChannelSubscriberCount(body))).not.toContain("UCsecretchannelid0000001");
    expect(readChannelSubscriberCount({ items: [{ id: "UCsecretchannelid0000001", statistics: { subscriberCount: "0" } }] })).toBe(0);
    expect(readChannelSubscriberCount({ items: [{ id: "UCsecretchannelid0000001", statistics: {} }] })).toBeNull();
    expect(readChannelSubscriberCount({})).toBeNull();
  });

  it("spends one unit on statistics and leaves a 403 as a refusal", async () => {
    const calls: string[] = [];
    const meter = new YoutubeQuotaMeter();
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      return json({
        items: [{ id: "UCsecretchannelid0000001", statistics: { subscriberCount: "42" } }],
      });
    };
    const api = new YoutubeDataApi({ token: async () => "ya29.SECRETTOKEN", fetchImpl, meter });
    await expect(api.channelSubscriberCount()).resolves.toEqual({ status: "ok", count: 42 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("/channels?");
    expect(calls[0]).toContain("part=statistics");
    expect(calls[0]).toContain("mine=true");
    expect(calls[0]).not.toContain("snippet");
    expect(meter.usedUnits).toBe(1);

    const refused = new YoutubeDataApi({
      token: async () => "ya29.SECRETTOKEN",
      meter: new YoutubeQuotaMeter(),
      fetchImpl: async () =>
        json({ error: { code: 403, message: "forbidden", errors: [{ reason: "forbidden", message: "forbidden" }] } }, 403),
    });
    await expect(refused.channelSubscriberCount()).resolves.toEqual({ status: "refused" });

    const blocked = new YoutubeQuotaMeter();
    blocked.usedUnits = 9_600;
    let spent = 0;
    const skipped = new YoutubeDataApi({
      token: async () => "ya29.SECRETTOKEN",
      meter: blocked,
      fetchImpl: async () => {
        spent += 1;
        return json({ items: [] });
      },
    });
    await expect(skipped.channelSubscriberCount()).resolves.toEqual({ status: "skipped" });
    expect(spent).toBe(0);
    expect(blocked.usedUnits).toBe(9_600);
  });

  it("reads members.list totalResults, drops the member row, and does not retry a 403", async () => {
    const calls: string[] = [];
    const meter = new YoutubeQuotaMeter();
    const body = {
      pageInfo: { totalResults: 6, resultsPerPage: 1 },
      items: [{ snippet: { memberDetails: { channelId: "UCmembersecret000000001", displayName: "Member Name" } } }],
    };
    const api = new YoutubeDataApi({
      token: async () => "ya29.SECRETTOKEN",
      meter,
      fetchImpl: async (input) => {
        calls.push(String(input));
        return json(body);
      },
    });
    const read = await api.channelMemberCount();
    expect(read).toEqual({ status: "ok", count: 6 });
    expect(JSON.stringify(read)).not.toContain("UCmembersecret000000001");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("/members?");
    expect(calls[0]).toContain("part=snippet");
    expect(calls[0]).toContain("maxResults=1");
    expect(calls[0]).not.toContain("pageToken");
    expect(meter.usedUnits).toBe(1);

    const omitted = new YoutubeDataApi({
      token: async () => "ya29.SECRETTOKEN",
      meter: new YoutubeQuotaMeter(),
      fetchImpl: async () => json({ items: [{ snippet: { memberDetails: { channelId: "UCmembersecret000000001" } } }] }),
    });
    await expect(omitted.channelMemberCount()).resolves.toEqual({ status: "absent" });

    const zero = new YoutubeDataApi({
      token: async () => "ya29.SECRETTOKEN",
      meter: new YoutubeQuotaMeter(),
      fetchImpl: async () => json({ pageInfo: { totalResults: 0 }, items: [] }),
    });
    await expect(zero.channelMemberCount()).resolves.toEqual({ status: "ok", count: 0 });

    const refused = new YoutubeDataApi({
      token: async () => "ya29.SECRETTOKEN",
      meter: new YoutubeQuotaMeter(),
      fetchImpl: async () =>
        json({ error: { code: 403, message: "forbidden", errors: [{ reason: "forbidden", message: "forbidden" }] } }, 403),
    });
    await expect(refused.channelMemberCount()).resolves.toEqual({ status: "refused" });

    const disabled = new YoutubeDataApi({
      token: async () => "ya29.SECRETTOKEN",
      meter: new YoutubeQuotaMeter(),
      fetchImpl: async () =>
        json({ error: { code: 400, message: "memberships are off", errors: [{ reason: "membershipsNotEnabled", message: "memberships are off" }] } }, 400),
    });
    await expect(disabled.channelMemberCount()).resolves.toEqual({ status: "refused" });

    const blocked = new YoutubeQuotaMeter();
    blocked.usedUnits = 9_600;
    let spent = 0;
    const skipped = new YoutubeDataApi({
      token: async () => "ya29.SECRETTOKEN",
      meter: blocked,
      fetchImpl: async () => {
        spent += 1;
        return json({ pageInfo: { totalResults: 1 } });
      },
    });
    await expect(skipped.channelMemberCount()).resolves.toEqual({ status: "skipped" });
    expect(spent).toBe(0);
    expect(blocked.usedUnits).toBe(9_600);
  });
});

describe("youtube page reader viewer count", () => {
  it("shows the OAuth concurrent count and never the cumulative view count", async () => {
    const seen = await watch((push) => ({
      liveViewers: async () => {
        return { count: 9, ended: false };
      },
      onViewers: push,
    }));
    expect(seen[0]).toBe(9);
    expect(seen).not.toContain(22);
    expect(seen).not.toContain(4);
  });

  it("falls back to liveBroadcastDetails when the login has no concurrent count", async () => {
    const urls: string[] = [];
    const seen = await watch((push) => ({
      liveViewers: async () => null,
      onViewers: push,
      fetchImpl: fetchPages(urls),
    }));
    expect(seen[0]).toBe(4);
    expect(seen).not.toContain(22);
    expect(urls.some((url) => url.includes("/watch"))).toBe(false);
  });

  it("clears the count when the broadcast has ended, even if the page still has a number", async () => {
    const seen = await watch((push) => ({
      liveViewers: async () => ({ count: null, ended: true }),
      onViewers: push,
    }));
    expect(seen[0]).toBeNull();
    expect(seen).not.toContain(4);
    expect(seen).not.toContain(22);
  });

  it("clears a live page that only has the cumulative view count", async () => {
    const html = channelHtml(
      JSON.stringify({
        videoDetails: { videoId: VIDEO, title: "Sunday stream", isLive: true, viewCount: "22" },
        playabilityStatus: { status: "OK" },
      }),
    );
    const seen = await watch((push) => ({
      liveViewers: async () => null,
      onViewers: push,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes("/channel/")) return new Response(html, { status: 200 });
        if (url.includes("live_chat")) return new Response(CHAT_HTML, { status: 200 });
        if (url.includes("get_live_chat")) return new Response(LIVE_CHAT, { status: 200 });
        return new Response("no", { status: 404, ...init });
      },
    }));
    expect(seen[0]).toBeNull();
    expect(seen).not.toContain(22);
  });
});

function watch(
  setup: (push: (count: number | null) => void) => {
    liveViewers?: (videoId: string) => Promise<{ count: number | null; ended: boolean } | null>;
    onViewers: (count: number | null) => void;
    fetchImpl?: typeof fetch;
  },
): Promise<Array<number | null>> {
  const seen: Array<number | null> = [];
  let resolve: () => void = () => undefined;
  const done = new Promise<void>((resolveDone) => {
    resolve = resolveDone;
  });
  const options = setup((count) => {
    seen.push(count);
    resolve();
  });
  const urls: string[] = [];
  const live = new YoutubeLive({
    channelId: CHANNEL,
    onMessage: () => undefined,
    onDelete: () => undefined,
    onDeleteAuthor: () => undefined,
    onViewers: options.onViewers,
    onStatus: () => undefined,
    liveViewers: options.liveViewers,
    log: { info() {}, error() {} },
    fetchImpl: options.fetchImpl ?? fetchPages(urls),
    pollMs: 60_000,
  });
  live.start();
  return Promise.race([done, delay(2000)]).then(() => {
    live.stop();
    return seen;
  });
}

function fetchPages(urls: string[]): typeof fetch {
  return async (input) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/channel/")) return new Response(channelHtml(), { status: 200 });
    if (url.includes("/live_chat")) return new Response(CHAT_HTML, { status: 200 });
    if (url.includes("get_live_chat")) return new Response(LIVE_CHAT, { status: 200 });
    if (url.includes("/watch")) return new Response(channelHtml(), { status: 200 });
    return new Response("no", { status: 404 });
  };
}

function tokens(): YoutubeBotTokens {
  return {
    clientId: "client.apps.googleusercontent.com",
    accessToken: "ya29.DESKTOKEN",
    refreshToken: "refresh-token",
    expiresAt: Date.now() + 60 * 60 * 1000,
    scopes: [YOUTUBE_OAUTH_SCOPE],
    channelId: "UCbroadcaster000000000001",
    title: "Example",
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
