import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { clearRumbleApi, loadRumbleApi, saveRumbleApi } from "../src/main/rumble/files";
import { Runtime } from "../src/main/runtime";
import type { LiveFact } from "../src/shared/live-feed";
import { parseRumblePayload, rumbleApiUrlError } from "../src/shared/rumble/api";
import { RUMBLE_LIVE_POLL_MS, RUMBLE_OFFLINE_POLL_MS, RUMBLE_RESPONSE_MAX_BYTES, RUMBLE_RETRY_MS, RumblePoller, type RumblePollDeps } from "../src/shared/rumble/poll";
import { tempDir, writeJson } from "./helpers/bot";
import { SECRET_FILE_NAMES } from "../src/shared/secret-vault";
import type { StreamEvent } from "../src/shared/stream-event";
import type { ChatMessage } from "../src/shared/types";

/** The documented sample shape from Rumble's help article, with fixture values. */
function samplePayload(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    now: 1695059500,
    type: "user",
    user_id: "fixture-user",
    channel_id: null,
    since: null,
    max_num_results: 50,
    followers: {
      num_followers: 165,
      num_followers_total: 362,
      latest_follower: { username: "UserNameA", followed_on: "2023-09-17T20:43:56-04:00" },
      recent_followers: [{ username: "UserNameA", followed_on: "2023-09-17T20:43:56-04:00" }],
    },
    subscribers: {
      num_subscribers: 5,
      latest_subscriber: { username: "UserNameD", user: "UserNameD", amount_cents: 500, amount_dollars: 5, subscribed_on: "2023-09-15T21:03:05+00:00" },
      recent_subscribers: [
        { user: "UserNameD", username: "UserNameD", amount_cents: 500, amount_dollars: 5, subscribed_on: "2023-09-15T21:03:05+00:00" },
      ],
    },
    gifted_subs: {
      num_gifted_subs: 1,
      latest_gifted_sub: { total_gifts: 1, gift_type: "rumble", remaining_gifts: 1, video_id: 31313131, purchased_by: "UsernameA" },
      recent_gifted_subs: [{ total_gifts: 1, gift_type: "rumble", remaining_gifts: 1, video_id: 31313131, purchased_by: "UsernameA" }],
    },
    livestreams: [
      {
        id: "fixture-stream",
        title: "Title of Live Stream",
        created_on: "2023-09-18T17:51:19+00:00",
        is_live: true,
        categories: { primary: { slug: "gaming", title: "Gaming" }, secondary: { slug: "simulators", title: "Simulators" } },
        stream_key: "FIXTURE-KEY-NOT-REAL",
        likes: 3,
        dislikes: 1,
        watching_now: 19,
        chat: {
          latest_message: { username: "UserNameH", badges: ["admin"], text: "test chat", created_on: "2023-09-18T17:51:08+00:00" },
          recent_messages: [{ username: "UserNameA", badges: ["premium"], text: "This is my chat message", created_on: "2023-09-18T17:51:08+00:00" }],
          latest_rant: { username: "UserNameB", badges: [], text: "Rant Message Goes Here", created_on: "2023-09-18T17:51:37+00:00", expires_on: "2023-09-18T17:53:37+00:00", amount_cents: 100, amount_dollars: 1 },
          recent_rants: [
            { username: "UserNameB", badges: [], text: "Rant Message Goes Here", created_on: "2023-09-18T17:51:37+00:00", expires_on: "2023-09-18T17:53:37+00:00", amount_cents: 100, amount_dollars: 1 },
          ],
        },
      },
    ],
    ...patch,
  };
}

describe("rumble payload parsing", () => {
  it("maps the documented sample and never carries the stream key anywhere", () => {
    const payload = parseRumblePayload(samplePayload());
    expect(payload).not.toBeNull();
    expect(payload?.userId).toBe("fixture-user");
    expect(payload?.followerTotal).toBe(165);
    expect(payload?.subscriberTotal).toBe(5);
    expect(payload?.follows).toEqual([{ username: "UserNameA", followedOn: "2023-09-17T20:43:56-04:00", at: Date.parse("2023-09-17T20:43:56-04:00") }]);
    expect(payload?.subs[0]).toMatchObject({ username: "UserNameD", amountCents: 500 });
    expect(payload?.gifts[0]).toMatchObject({ purchasedBy: "UsernameA", totalGifts: 1, videoId: "31313131" });
    expect(payload?.livestream).toMatchObject({ title: "Title of Live Stream", isLive: true, category: "Gaming", watchingNow: 19 });
    expect(payload?.livestream?.chat).toHaveLength(1);
    expect(payload?.livestream?.rants[0]).toMatchObject({ username: "UserNameB", amountCents: 100 });
    expect(JSON.stringify(payload)).not.toContain("FIXTURE-KEY-NOT-REAL");
  });

  it("rejects bodies that are not the documented shape", () => {
    expect(parseRumblePayload(null)).toBeNull();
    expect(parseRumblePayload("nope")).toBeNull();
    expect(parseRumblePayload({ hello: "world" })).toBeNull();
    const offline = parseRumblePayload(samplePayload({ livestreams: [] }));
    expect(offline?.livestream).toBeNull();
  });

  it("validates the pasted API URL", () => {
    expect(rumbleApiUrlError("https://rumble.com/-livestream-api/get-data?key=FIXTURE")).toBeNull();
    expect(rumbleApiUrlError("")).toMatch(/Paste/);
    expect(rumbleApiUrlError("not a url")).toMatch(/does not look like a URL/);
    expect(rumbleApiUrlError("http://rumble.com/-livestream-api/get-data?key=FIXTURE")).toMatch(/https/);
    expect(rumbleApiUrlError("https://example.com/-livestream-api/get-data?key=FIXTURE")).toMatch(/not on rumble\.com/);
  });
});

interface Harness {
  poller: RumblePoller;
  chats: ChatMessage[];
  events: StreamEvent[];
  statuses: { state: string; detail: string }[];
  setPayload: (body: unknown) => void;
  failNext: () => void;
  fetchCount: () => number;
  lastInit: () => RequestInit | undefined;
}

function harness(url = "https://rumble.com/-livestream-api/get-data?key=FIXTURE"): Harness {
  const chats: ChatMessage[] = [];
  const events: StreamEvent[] = [];
  const statuses: { state: string; detail: string }[] = [];
  let body: unknown = samplePayload();
  let fail = false;
  let fetches = 0;
  let init: RequestInit | undefined;
  const deps: RumblePollDeps = {
    apiUrl: () => url,
    fetchImpl: (async (_input, nextInit) => {
      fetches++;
      init = nextInit;
      if (fail) {
        fail = false;
        throw new Error("network down");
      }
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch,
    onChat: (message) => chats.push(message),
    onEvent: (event) => events.push(event),
    onStatus: (state, detail) => statuses.push({ state, detail }),
    onSnapshot: () => {},
  };
  return {
    poller: new RumblePoller(deps),
    chats,
    events,
    statuses,
    setPayload: (next) => {
      body = next;
    },
    failNext: () => {
      fail = true;
    },
    fetchCount: () => fetches,
    lastInit: () => init,
  };
}

describe("rumble poller", () => {
  it("seeds on the first poll: chat shows, no alerts fire, live state lands", async () => {
    const h = harness();
    const delay = await h.poller.pollOnce();
    expect(delay).toBe(RUMBLE_LIVE_POLL_MS);
    expect(h.events).toEqual([]);
    expect(h.chats.map((message) => message.plainText)).toEqual(["This is my chat message", "Rant Message Goes Here"]);
    const rantLine = h.chats.find((message) => message.kind === "superchat");
    expect(rantLine).toMatchObject({ platform: "rumble", amount: "$1.00" });
    expect(h.chats.every((message) => message.platform === "rumble")).toBe(true);
    expect(h.poller.snapshot()).toMatchObject({ liveKnown: true, live: true, title: "Title of Live Stream", category: "Gaming", viewers: 19 });
    expect(h.statuses.at(-1)?.state).toBe("live");
  });

  it("emits nothing twice for the same window, then fires only what is new", async () => {
    const h = harness();
    await h.poller.pollOnce();
    await h.poller.pollOnce();
    expect(h.chats).toHaveLength(2);
    expect(h.events).toEqual([]);

    const next = samplePayload();
    const followers = next.followers as { recent_followers: unknown[] };
    followers.recent_followers = [
      { username: "NewFan", followed_on: "2023-09-18T18:00:00+00:00" },
      { username: "UserNameA", followed_on: "2023-09-17T20:43:56-04:00" },
    ];
    const streams = next.livestreams as { chat: { recent_messages: unknown[]; recent_rants: unknown[] } }[];
    streams[0]!.chat.recent_messages = [
      { username: "UserNameA", badges: [], text: "This is my chat message", created_on: "2023-09-18T17:51:08+00:00" },
      { username: "NewFan", badges: [], text: "hello from a new fan", created_on: "2023-09-18T18:00:30+00:00" },
      { username: "UserNameB", badges: [], text: "Rant Message Goes Here", created_on: "2023-09-18T17:51:37+00:00" },
    ];
    streams[0]!.chat.recent_rants = [
      { username: "UserNameB", badges: [], text: "Rant Message Goes Here", created_on: "2023-09-18T17:51:37+00:00", expires_on: "2023-09-18T17:53:37+00:00", amount_cents: 100, amount_dollars: 1 },
      { username: "UserNameC", badges: [], text: "A fresh rant", created_on: "2023-09-18T18:01:00+00:00", expires_on: "2023-09-18T18:03:00+00:00", amount_cents: 500, amount_dollars: 5 },
    ];
    h.setPayload(next);
    await h.poller.pollOnce();

    expect(h.events.map((event) => event.kind)).toEqual(["follow", "rant"]);
    expect(h.events[0]).toMatchObject({ platform: "rumble", actor: { login: "newfan" } });
    expect(h.events[1]).toMatchObject({ platform: "rumble", amount: { minor: 500, currency: "USD", display: "$5.00" } });
    const texts = h.chats.map((message) => message.plainText);
    expect(texts).toEqual(["This is my chat message", "Rant Message Goes Here", "hello from a new fan", "A fresh rant"]);
    // The old rant reappearing in the message window is not shown twice.
    expect(texts.filter((text) => text === "Rant Message Goes Here")).toHaveLength(1);
  });

  it("goes quiet and slow when offline, and backs off on errors", async () => {
    const h = harness();
    h.setPayload(samplePayload({ livestreams: [] }));
    expect(await h.poller.pollOnce()).toBe(RUMBLE_OFFLINE_POLL_MS);
    expect(h.poller.snapshot()).toMatchObject({ liveKnown: true, live: false, viewers: null });
    expect(h.statuses.at(-1)?.state).toBe("connected");

    h.failNext();
    expect(await h.poller.pollOnce()).toBe(30_000);
    expect(h.statuses.at(-1)?.state).toBe("error");
    h.failNext();
    expect(await h.poller.pollOnce()).toBe(60_000);
  });

  it("does not fetch at all without a saved URL", async () => {
    const h = harness("");
    expect(await h.poller.pollOnce()).toBe(RUMBLE_OFFLINE_POLL_MS);
    expect(h.fetchCount()).toBe(0);
    expect(h.statuses.at(-1)).toMatchObject({ state: "idle" });
  });

  it("parses a normal response", async () => {
    const h = harness();
    expect(await h.poller.pollOnce()).toBe(RUMBLE_LIVE_POLL_MS);
    expect(h.lastInit()?.redirect).toBe("manual");
    expect(h.poller.snapshot()).toMatchObject({ liveKnown: true, live: true, title: "Title of Live Stream", category: "Gaming", viewers: 19 });
    expect(h.chats.map((message) => message.plainText)).toEqual(["This is my chat message", "Rant Message Goes Here"]);
  });
});

const SECRET_URL = "https://rumble.com/-livestream-api/get-data?key=FIXTURE-SECRET";

function watched(fetchImpl: typeof fetch, url = SECRET_URL): { poller: RumblePoller; logs: string[]; statuses: { state: string; detail: string }[] } {
  const logs: string[] = [];
  const statuses: { state: string; detail: string }[] = [];
  const poller = new RumblePoller({
    apiUrl: () => url,
    fetchImpl,
    onChat: () => {},
    onEvent: () => {},
    onStatus: (state, detail) => statuses.push({ state, detail }),
    onSnapshot: () => {},
    log: (_level, message) => logs.push(message),
  });
  return { poller, logs, statuses };
}

function expectSecretKept(logs: string[], statuses: { state: string; detail: string }[]): void {
  const record = JSON.stringify({ logs, statuses });
  expect(record).not.toContain("FIXTURE-SECRET");
  expect(record).not.toContain("evil.example");
  expect(logs).toEqual(["Rumble poll failed."]);
  expect(statuses.at(-1)?.state).toBe("error");
}

describe("rumble poll fetch bounds", () => {
  it("refuses an off-site redirect and does not request or log it", async () => {
    const locations = [
      "https://evil.example/collect?key=FIXTURE-SECRET",
      "https://rumble.com.evil.example/steal",
      "https://not-rumble.com/x",
      "https://rumble.com@evil.example/steal",
      "http://rumble.com/downgrade",
      "http://api.rumble.com/downgrade",
      "//evil.example/steal",
    ];
    for (const location of locations) {
      const seen: string[] = [];
      const fetchImpl: typeof fetch = async (input, init) => {
        seen.push(String(input));
        expect(init?.redirect).toBe("manual");
        return new Response(null, { status: 302, headers: { location } });
      };
      const { poller, logs, statuses } = watched(fetchImpl);
      expect(await poller.pollOnce()).toBe(30_000);
      expect(seen).toEqual([SECRET_URL]);
      expectSecretKept(logs, statuses);
    }
  });

  it("follows a redirect that stays on https rumble.com and still parses", async () => {
    const locations = ["https://rumble.com/next", "https://api.rumble.com/live", "/next"];
    for (const location of locations) {
      const seen: string[] = [];
      const inits: (RequestInit | undefined)[] = [];
      const fetchImpl: typeof fetch = async (input, init) => {
        seen.push(String(input));
        inits.push(init);
        if (seen.length === 1) return new Response(null, { status: 302, headers: { location } });
        return new Response(JSON.stringify(samplePayload()), { status: 200, headers: { "content-type": "application/json" } });
      };
      const chats: ChatMessage[] = [];
      const poller = new RumblePoller({
        apiUrl: () => SECRET_URL,
        fetchImpl,
        onChat: (message) => chats.push(message),
        onEvent: () => {},
        onStatus: () => {},
        onSnapshot: () => {},
        log: () => {},
      });
      expect(await poller.pollOnce()).toBe(RUMBLE_LIVE_POLL_MS);
      expect(seen).toHaveLength(2);
      expect(seen[1]).toBe(new URL(location, SECRET_URL).href);
      expect(seen[1]).not.toContain("FIXTURE-SECRET");
      expect(inits.every((init) => init?.redirect === "manual")).toBe(true);
      expect(poller.snapshot()).toMatchObject({ live: true, title: "Title of Live Stream", viewers: 19 });
      expect(chats.map((message) => message.plainText)).toEqual(["This is my chat message", "Rant Message Goes Here"]);
    }
  });

  it("follows two rumble redirects and refuses a third", async () => {
    const allowed = ["https://www.rumble.com/step", "https://rumble.com/landed"];
    const seenOk: string[] = [];
    let step = 0;
    const allowedFetch: typeof fetch = async (input) => {
      seenOk.push(String(input));
      const location = allowed[step];
      step += 1;
      if (location) return new Response(null, { status: 302, headers: { location } });
      return new Response(JSON.stringify(samplePayload()), { status: 200, headers: { "content-type": "application/json" } });
    };
    const ok = new RumblePoller({
      apiUrl: () => SECRET_URL,
      fetchImpl: allowedFetch,
      onChat: () => {},
      onEvent: () => {},
      onStatus: () => {},
      onSnapshot: () => {},
    });
    expect(await ok.pollOnce()).toBe(RUMBLE_LIVE_POLL_MS);
    expect(seenOk).toEqual([SECRET_URL, allowed[0], allowed[1]]);
    expect(ok.snapshot()).toMatchObject({ live: true, title: "Title of Live Stream" });

    const hops = ["https://rumble.com/hop-1", "https://rumble.com/hop-2", "https://rumble.com/hop-3"];
    let index = 0;
    const seen: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      seen.push(String(input));
      const location = hops[index];
      index += 1;
      if (!location) return new Response(JSON.stringify(samplePayload()), { status: 200 });
      return new Response(null, { status: 302, headers: { location } });
    };
    const { poller, logs, statuses } = watched(fetchImpl);
    expect(await poller.pollOnce()).toBe(30_000);
    expect(seen).toEqual([SECRET_URL, hops[0], hops[1]]);
    expectSecretKept(logs, statuses);
  });

  it("rejects an oversized body before parsing it", async () => {
    // The bytes are a valid payload. A declared length over the cap must fail
    // the poll anyway, and must not keep reading the stream to parse it.
    let declaredPulls = 0;
    const payloadBytes = new TextEncoder().encode(JSON.stringify(samplePayload()));
    const declaredStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        declaredPulls += 1;
        if (declaredPulls > 2) {
          controller.error(new Error("kept reading"));
          return;
        }
        controller.enqueue(payloadBytes);
      },
    });
    const declared: typeof fetch = async (_input, init) => {
      expect(init?.redirect).toBe("manual");
      return new Response(declaredStream, {
        status: 200,
        headers: { "content-type": "application/json", "content-length": String(RUMBLE_RESPONSE_MAX_BYTES + 1) },
      });
    };
    const declaredPoll = watched(declared);
    expect(await declaredPoll.poller.pollOnce()).toBe(30_000);
    expect(declaredPoll.poller.snapshot().liveKnown).toBe(false);
    // One pull can be queued when the Response is built, before the length check runs.
    expect(declaredPulls).toBeLessThanOrEqual(1);
    expectSecretKept(declaredPoll.logs, declaredPoll.statuses);

    let streamedPulls = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const streamedBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        streamedPulls += 1;
        if (streamedPulls > 6) {
          controller.error(new Error("kept reading"));
          return;
        }
        controller.enqueue(chunk);
      },
    });
    const streamed: typeof fetch = async () => new Response(streamedBody, { status: 200, headers: { "content-type": "application/json" } });
    const streamedPoll = watched(streamed);
    expect(await streamedPoll.poller.pollOnce()).toBe(30_000);
    expect(streamedPoll.poller.snapshot().liveKnown).toBe(false);
    // The cap is 4 MB and each chunk is 1 MB. One extra pull can already be queued.
    expect(streamedPulls).toBeLessThanOrEqual(6);
    expectSecretKept(streamedPoll.logs, streamedPoll.statuses);
  });

  it("does not log a fetch error that quotes the secret URL", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error(`connect failed ${SECRET_URL}`);
    };
    const { poller, logs, statuses } = watched(fetchImpl);
    expect(await poller.pollOnce()).toBe(30_000);
    expectSecretKept(logs, statuses);
  });
});

describe("rumble poller re-enable", () => {
  it("re-seeds after a disable: what accumulated while off fires nothing, then new items fire again", async () => {
    const h = harness();
    await h.poller.pollOnce();
    expect(h.chats).toHaveLength(2);
    expect(h.events).toEqual([]);
    h.poller.stop();

    const whileOff = samplePayload();
    (whileOff.followers as { recent_followers: unknown[] }).recent_followers = [
      { username: "NewFan", followed_on: "2023-09-18T18:00:00+00:00" },
      { username: "UserNameA", followed_on: "2023-09-17T20:43:56-04:00" },
    ];
    const offStreams = whileOff.livestreams as { chat: { recent_messages: unknown[] } }[];
    offStreams[0]!.chat.recent_messages = [
      { username: "UserNameA", badges: [], text: "This is my chat message", created_on: "2023-09-18T17:51:08+00:00" },
      { username: "NewFan", badges: [], text: "posted while you were off", created_on: "2023-09-18T18:00:30+00:00" },
    ];
    h.setPayload(whileOff);
    h.poller.start();
    await h.poller.pollOnce();
    expect(h.events).toEqual([]);
    expect(h.chats).toHaveLength(2);

    const after = samplePayload();
    (after.followers as { recent_followers: unknown[] }).recent_followers = [
      { username: "AnotherFan", followed_on: "2023-09-18T19:00:00+00:00" },
      { username: "NewFan", followed_on: "2023-09-18T18:00:00+00:00" },
      { username: "UserNameA", followed_on: "2023-09-17T20:43:56-04:00" },
    ];
    const afterStreams = after.livestreams as { chat: { recent_messages: unknown[] } }[];
    afterStreams[0]!.chat.recent_messages = [
      { username: "UserNameA", badges: [], text: "This is my chat message", created_on: "2023-09-18T17:51:08+00:00" },
      { username: "NewFan", badges: [], text: "posted while you were off", created_on: "2023-09-18T18:00:30+00:00" },
      { username: "AnotherFan", badges: [], text: "back again", created_on: "2023-09-18T19:00:30+00:00" },
    ];
    h.setPayload(after);
    await h.poller.pollOnce();
    expect(h.events.map((event) => event.kind)).toEqual(["follow"]);
    expect(h.chats.map((message) => message.plainText)).toContain("back again");
    h.poller.stop();
  });
});

describe("rumble poll timeouts", () => {
  it("times out a fetch that never settles, counts an error, and keeps polling", async () => {
    let hang = true;
    const statuses: { state: string; detail: string }[] = [];
    const poller = new RumblePoller({
      apiUrl: () => "https://rumble.com/-livestream-api/get-data?key=FIXTURE",
      fetchTimeoutMs: 50,
      fetchImpl: ((_input: unknown, init?: RequestInit) => {
        if (hang) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          });
        }
        return Promise.resolve(new Response(JSON.stringify(samplePayload()), { status: 200, headers: { "content-type": "application/json" } }));
      }) as typeof fetch,
      onChat: () => {},
      onEvent: () => {},
      onStatus: (state, detail) => statuses.push({ state, detail }),
      onSnapshot: () => {},
    });
    expect(await poller.pollOnce()).toBe(30_000);
    expect(statuses.at(-1)?.state).toBe("error");
    expect(poller.snapshot().liveKnown).toBe(false);

    hang = false;
    expect(await poller.pollOnce()).toBe(RUMBLE_LIVE_POLL_MS);
    expect(poller.snapshot()).toMatchObject({ liveKnown: true, live: true });
  });

  it("times out a body that never finishes, counts an error, and keeps polling", async () => {
    let hang = true;
    const statuses: { state: string; detail: string }[] = [];
    const poller = new RumblePoller({
      apiUrl: () => "https://rumble.com/-livestream-api/get-data?key=FIXTURE",
      fetchTimeoutMs: 50,
      fetchImpl: (async () => {
        if (hang) {
          const body = new ReadableStream<Uint8Array>({
            pull: () => new Promise<void>(() => {}),
          });
          return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify(samplePayload()), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch,
      onChat: () => {},
      onEvent: () => {},
      onStatus: (state, detail) => statuses.push({ state, detail }),
      onSnapshot: () => {},
    });
    expect(await poller.pollOnce()).toBe(30_000);
    expect(statuses.at(-1)?.state).toBe("error");
    expect(poller.snapshot().liveKnown).toBe(false);

    hang = false;
    expect(await poller.pollOnce()).toBe(RUMBLE_LIVE_POLL_MS);
    expect(poller.snapshot()).toMatchObject({ liveKnown: true, live: true });
  });
});

describe("rumble poll generation guard", () => {
  it("drops a payload that lands after stop(): no callbacks fire", async () => {
    const resolvers: ((response: Response) => void)[] = [];
    const chats: ChatMessage[] = [];
    const events: StreamEvent[] = [];
    const statuses: { state: string; detail: string }[] = [];
    const snapshots: unknown[] = [];
    const poller = new RumblePoller({
      apiUrl: () => "https://rumble.com/-livestream-api/get-data?key=FIXTURE",
      fetchImpl: (() =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        })) as typeof fetch,
      onChat: (message) => chats.push(message),
      onEvent: (event) => events.push(event),
      onStatus: (state, detail) => statuses.push({ state, detail }),
      onSnapshot: (snapshot) => snapshots.push(snapshot),
    });
    const pending = poller.pollOnce();
    poller.stop();
    resolvers[0]?.(new Response(JSON.stringify(samplePayload()), { status: 200, headers: { "content-type": "application/json" } }));
    await pending;
    expect(chats).toEqual([]);
    expect(events).toEqual([]);
    expect(statuses).toEqual([]);
    expect(snapshots).toEqual([]);
    expect(poller.snapshot().liveKnown).toBe(false);
  });

  it("drops the old payload across a restart and retries promptly instead of waiting out the offline cadence", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const firstResolvers: ((response: Response) => void)[] = [];
      const chats: ChatMessage[] = [];
      const events: StreamEvent[] = [];
      const poller = new RumblePoller({
        apiUrl: () => "https://rumble.com/-livestream-api/get-data?key=FIXTURE",
        fetchImpl: (() => {
          calls++;
          if (calls === 1) {
            return new Promise<Response>((resolve) => {
              firstResolvers.push(resolve);
            });
          }
          return Promise.resolve(new Response(JSON.stringify(samplePayload()), { status: 200, headers: { "content-type": "application/json" } }));
        }) as typeof fetch,
        onChat: (message) => chats.push(message),
        onEvent: (event) => events.push(event),
        onStatus: () => {},
        onSnapshot: () => {},
      });
      poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toBe(1);

      poller.restart();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toBe(1);

      // The in-flight poll for the old state lands now: an offline payload
      // that must not be applied (it would mark live state known).
      firstResolvers[0]?.(new Response(JSON.stringify(samplePayload({ livestreams: [] })), { status: 200, headers: { "content-type": "application/json" } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(poller.snapshot().liveKnown).toBe(false);
      expect(chats).toEqual([]);
      expect(events).toEqual([]);
      expect(calls).toBe(1);

      // The restart's cycle retries after RUMBLE_RETRY_MS, not 60 s.
      await vi.advanceTimersByTimeAsync(RUMBLE_RETRY_MS);
      expect(calls).toBe(2);
      expect(poller.snapshot()).toMatchObject({ liveKnown: true, live: true });
      expect(chats.map((message) => message.plainText)).toEqual(["This is my chat message", "Rant Message Goes Here"]);
      poller.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("rumble poll failure reaching the live feed", () => {
  it("emits a rumble-poll ok:false live fact when the poller reports an error, and not otherwise", () => {
    const dir = tempDir("cleric-rumble-live-");
    writeJson(dir, "settings.json", { platforms: { confirmed: true, enabled: ["rumble"], kickAcknowledged: false } });
    const runtime = new Runtime({
      dir,
      version: "0.0.0",
      fetchImpl: (async () => {
        throw new Error("offline");
      }) as typeof fetch,
    });
    runtime.attachSender(() => {});
    const facts: LiveFact[] = [];
    const internals = runtime as unknown as {
      publishRumble: (state: "error" | "connected", detail: string) => void;
      pushLive: (fact: LiveFact) => void;
    };
    internals.pushLive = (fact) => facts.push(fact);
    internals.publishRumble("error", "Rumble check failed. Retrying — check the API URL in Settings if this keeps up.");
    expect(facts).toEqual([{ type: "rumble-poll", ok: false, now: expect.any(Number) }]);
    internals.publishRumble("connected", "Connected to Rumble. Not live right now.");
    expect(facts).toHaveLength(1);
  });
});

describe("rumble api file", () => {
  it("round-trips through the sealed secret file and validates on save", async () => {
    expect(SECRET_FILE_NAMES).toContain("rumble-api.json");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-rumble-"));
    expect(loadRumbleApi(dir).url).toBe("");
    await saveRumbleApi(dir, "https://rumble.com/-livestream-api/get-data?key=FIXTURE");
    expect(loadRumbleApi(dir).url).toBe("https://rumble.com/-livestream-api/get-data?key=FIXTURE");
    expect(() => saveRumbleApi(dir, "https://example.com/steal?key=FIXTURE")).toThrow(/not on rumble\.com/);
    clearRumbleApi(dir);
    expect(loadRumbleApi(dir).url).toBe("");
  });
});
