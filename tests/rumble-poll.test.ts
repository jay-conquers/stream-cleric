import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clearRumbleApi, loadRumbleApi, saveRumbleApi } from "../src/main/rumble/files";
import { parseRumblePayload, rumbleApiUrlError } from "../src/shared/rumble/api";
import { RUMBLE_LIVE_POLL_MS, RUMBLE_OFFLINE_POLL_MS, RumblePoller, type RumblePollDeps } from "../src/shared/rumble/poll";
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
}

function harness(url = "https://rumble.com/-livestream-api/get-data?key=FIXTURE"): Harness {
  const chats: ChatMessage[] = [];
  const events: StreamEvent[] = [];
  const statuses: { state: string; detail: string }[] = [];
  let body: unknown = samplePayload();
  let fail = false;
  let fetches = 0;
  const deps: RumblePollDeps = {
    apiUrl: () => url,
    fetchImpl: (async () => {
      fetches++;
      if (fail) {
        fail = false;
        throw new Error("network down");
      }
      return { ok: true, status: 200, json: async () => body } as Response;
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
