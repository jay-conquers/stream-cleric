import { describe, expect, it } from "vitest";
import { buildChannelPatch, followerTotal, Helix, HelixPinError } from "../src/main/twitch/helix";

describe("helix stream info", () => {
  it("validates title, category, and tags before they are sent", () => {
    expect(buildChannelPatch({ title: "  Sunday  ", gameId: "509658", tags: ["Variety", "chill1"] })).toEqual({
      title: "Sunday",
      game_id: "509658",
      tags: ["Variety", "chill1"],
    });
    expect(() => buildChannelPatch({ title: "", gameId: "1", tags: [] })).toThrow(/empty/);
    expect(() => buildChannelPatch({ title: "x".repeat(141), gameId: "1", tags: [] })).toThrow(/140/);
    expect(() => buildChannelPatch({ title: "ok", gameId: "just chatting", tags: [] })).toThrow(/category/);
    expect(() => buildChannelPatch({ title: "ok", gameId: "1", tags: ["has space"] })).toThrow(/letters and numbers/);
  });

  it("sends a bearer token and redacts it if Twitch echoes it in an error", async () => {
    const seen: { authorization?: string; clientId?: string; body?: string }[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      seen.push({
        authorization: headers.get("authorization") ?? undefined,
        clientId: headers.get("client-id") ?? undefined,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(JSON.stringify({ message: "nope access_token=access-TESTTOKEN" }), { status: 500 });
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    await expect(helix.updateStream("99", { title: "Hello", gameId: "509658", tags: [] })).rejects.toThrow(
      /access_token=\[redacted\]/,
    );
    expect(seen[0]?.authorization).toBe("Bearer access-TESTTOKEN");
    expect(seen[0]?.clientId).toBe("client1234567890");
    expect(seen[0]?.body).toContain("\"title\":\"Hello\"");
    expect(String(seen[0]?.authorization)).not.toContain("SCHMOOPIIE");
  });

  it("refreshes once after a 401 and then reads channel plus stream", async () => {
    let calls = 0;
    let refreshCount = 0;
    const fetchImpl: typeof fetch = async (input) => {
      calls += 1;
      const url = String(input);
      if (calls === 1) return new Response(JSON.stringify({ message: "invalid token" }), { status: 401 });
      if (url.includes("/channels")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                title: "Boss fight",
                game_id: "1",
                game_name: "Just Chatting",
                tags: ["English"],
                broadcaster_language: "en",
              },
            ],
          }),
        );
      }
      return new Response(JSON.stringify({ data: [{ viewer_count: 12, started_at: "2026-11-21T03:00:00Z" }] }));
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => {
        refreshCount += 1;
      },
      fetchImpl,
    });
    const info = await helix.getStreamInfo("42");
    expect(refreshCount).toBe(1);
    expect(info).toMatchObject({ title: "Boss fight", live: true, viewerCount: 12, tags: ["English"] });
  });

  it("deletes one message by query id, and refuses to call Twitch without one", async () => {
    const seen: { url: string; method: string; body?: string }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(null, { status: 204 });
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    await expect(helix.deleteChatMessage("42", "42", "")).rejects.toThrow(/message/);
    expect(seen).toEqual([]);
    await helix.deleteChatMessage("42", "7", "11111111-1111-1111-1111-111111111111");
    expect(seen[0]?.method).toBe("DELETE");
    expect(seen[0]?.url).toContain("/moderation/chat?");
    expect(seen[0]?.url).toContain("broadcaster_id=42");
    expect(seen[0]?.url).toContain("moderator_id=7");
    expect(seen[0]?.url).toContain("message_id=11111111-1111-1111-1111-111111111111");
    expect(seen[0]?.body).toBeUndefined();
  });

  it("bans with a duration, bans without one, and unbans by user id", async () => {
    const seen: { url: string; method: string; body?: string }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if ((init?.method ?? "GET") === "POST") {
        return new Response(JSON.stringify({ data: [{ user_id: "99" }] }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    await helix.banUser("42", "7", "99", 600, "");
    await helix.banUser("42", "7", "99", null, "spam");
    await helix.unbanUser("42", "7", "99");
    expect(seen[0]?.url).toContain("/moderation/bans?");
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({ data: { user_id: "99", duration: 600 } });
    expect(JSON.parse(seen[1]?.body ?? "{}")).toEqual({ data: { user_id: "99", reason: "spam" } });
    expect(seen[2]?.method).toBe("DELETE");
    expect(seen[2]?.url).toContain("user_id=99");
    expect(seen[2]?.body).toBeUndefined();
  });

  it("warns with a required reason, and refuses an empty or over-long one", async () => {
    const seen: { url: string; method: string; body?: string }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(JSON.stringify({ data: [{ user_id: "99" }] }), { status: 200 });
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    await expect(helix.warnUser("42", "7", "99", "   ")).rejects.toThrow(/reason/);
    await expect(helix.warnUser("42", "7", "99", "x".repeat(501))).rejects.toThrow(/500/);
    expect(seen).toEqual([]);
    await helix.warnUser("42", "7", "99", "  be kind  ");
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.url).toContain("/moderation/warnings?");
    expect(seen[0]?.url).toContain("broadcaster_id=42");
    expect(seen[0]?.url).toContain("moderator_id=7");
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({ data: { user_id: "99", reason: "be kind" } });
  });

  it("lists pending unban requests across pages, oldest first", async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("after=cursor-1")) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "req-2", user_id: "98", user_login: "second", user_name: "Second", text: "please", created_at: "2026-06-01T19:00:00Z" },
            ],
            pagination: {},
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            { id: "req-1", user_id: "99", user_login: "first", user_name: "First", text: "sorry", created_at: "2026-06-01T18:00:00Z" },
          ],
          pagination: { cursor: "cursor-1" },
        }),
        { status: 200 },
      );
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    const pending = await helix.listUnbanRequests("42", "7");
    expect(pending.map((entry) => entry.id)).toEqual(["req-1", "req-2"]);
    expect(pending[0]).toMatchObject({ userId: "99", userName: "First", text: "sorry" });
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("/moderation/unban_requests?");
    expect(urls[0]).toContain("status=pending");
    expect(urls[0]).toContain("first=100");
    expect(urls[1]).toContain("after=cursor-1");
    await expect(helix.listUnbanRequests("abc", "7")).resolves.toEqual([]);
  });

  it("dedupes unban rows across pages and signals truncation at the page cap", async () => {
    const dupeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("after=cursor-1")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "req-1", user_id: "99", user_login: "first", user_name: "First", text: "sorry", created_at: "2026-06-01T18:00:00Z" }],
            pagination: {},
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          data: [{ id: "req-1", user_id: "99", user_login: "first", user_name: "First", text: "sorry", created_at: "2026-06-01T18:00:00Z" }],
          pagination: { cursor: "cursor-1" },
        }),
        { status: 200 },
      );
    };
    const dupeHelix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl: dupeFetch,
    });
    const deduped = await dupeHelix.listUnbanRequestsPaged("42", "7");
    expect(deduped.items.map((entry) => entry.id)).toEqual(["req-1"]);
    expect(deduped.truncated).toBe(false);

    let pages = 0;
    const endlessFetch: typeof fetch = async () => {
      pages += 1;
      return new Response(
        JSON.stringify({
          data: [{ id: `req-${pages}`, user_id: "99", user_login: "first", user_name: "First", text: "", created_at: "2026-06-01T18:00:00Z" }],
          pagination: { cursor: `cursor-${pages}` },
        }),
        { status: 200 },
      );
    };
    const endlessHelix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl: endlessFetch,
    });
    const capped = await endlessHelix.listUnbanRequestsPaged("42", "7");
    expect(pages).toBe(10);
    expect(capped.truncated).toBe(true);
    const cappedTerms = await endlessHelix.listBlockedTermsPaged("42", "7");
    expect(cappedTerms.truncated).toBe(true);
  });

  it("resolves an unban request with a PATCH of query parameters", async () => {
    const seen: { url: string; method: string }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), method: init?.method ?? "GET" });
      return new Response(JSON.stringify({ data: [{ id: "req-1", status: "denied" }] }), { status: 200 });
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    await expect(helix.resolveUnbanRequest("42", "7", "req-1", "denied", "x".repeat(501))).rejects.toThrow(/500/);
    expect(seen).toEqual([]);
    await helix.resolveUnbanRequest("42", "7", "req-1", "denied", "  not this time  ");
    expect(seen[0]?.method).toBe("PATCH");
    expect(seen[0]?.url).toContain("/moderation/unban_requests?");
    expect(seen[0]?.url).toContain("unban_request_id=req-1");
    expect(seen[0]?.url).toContain("status=denied");
    expect(seen[0]?.url).toContain("resolution_text=not+this+time");
    await helix.resolveUnbanRequest("42", "7", "req-2", "approved");
    expect(seen[1]?.url).toContain("status=approved");
    expect(seen[1]?.url).not.toContain("resolution_text");
  });

  it("reads and updates chat settings, and flips Shield Mode with a PUT", async () => {
    const seen: { url: string; method: string; body?: string }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
      const url = String(input);
      if (url.includes("/chat/settings")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                broadcaster_id: "42",
                slow_mode: true,
                slow_mode_wait_time: 45,
                follower_mode: false,
                follower_mode_duration: null,
                subscriber_mode: false,
                emote_mode: true,
                unique_chat_mode: false,
                non_moderator_chat_delay: false,
                non_moderator_chat_delay_duration: null,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ data: [{ is_active: true, moderator_name: "Example", moderator_login: "examplechannel", last_activated_at: "2026-06-01T18:00:00Z" }] }),
        { status: 200 },
      );
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    const settings = await helix.getChatSettings("42", "42");
    expect(settings).toMatchObject({ slowMode: true, slowModeWaitSeconds: 45, followerModeDurationMinutes: null, emoteMode: true });
    expect(seen[0]?.url).toContain("/chat/settings?");
    expect(seen[0]?.url).toContain("moderator_id=42");

    await expect(helix.updateChatSettings("42", "42", { slowModeWaitSeconds: 10 })).rejects.toThrow(/slow mode on/i);
    expect(seen).toHaveLength(1);
    const updated = await helix.updateChatSettings("42", "42", { slowMode: true, slowModeWaitSeconds: 45, emoteMode: true });
    const patch = seen.find((call) => call.method === "PATCH");
    expect(patch?.url).toContain("/chat/settings?");
    expect(JSON.parse(patch?.body ?? "{}")).toEqual({ slow_mode: true, slow_mode_wait_time: 45, emote_mode: true });
    expect(updated?.slowModeWaitSeconds).toBe(45);

    const shield = await helix.getShieldMode("42", "42");
    expect(shield).toEqual({ active: true, moderatorName: "Example", lastActivatedAt: Date.parse("2026-06-01T18:00:00Z") });
    await helix.setShieldMode("42", "42", false);
    const put = seen.find((call) => call.method === "PUT");
    expect(put?.url).toContain("/moderation/shield_mode?");
    expect(JSON.parse(put?.body ?? "{}")).toEqual({ is_active: false });
  });

  it("lists, adds, and removes blocked terms", async () => {
    const seen: { url: string; method: string; body?: string }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
      const url = String(input);
      if (url.includes("after=cursor-1")) {
        return new Response(
          JSON.stringify({ data: [{ id: "term-2", text: "zebra", created_at: "2026-06-01T19:00:00Z", expires_at: null }], pagination: {} }),
          { status: 200 },
        );
      }
      if ((init?.method ?? "GET") === "GET") {
        return new Response(
          JSON.stringify({
            data: [{ id: "term-1", text: "apple", created_at: "2026-06-01T18:00:00Z", expires_at: null }],
            pagination: { cursor: "cursor-1" },
          }),
          { status: 200 },
        );
      }
      if ((init?.method ?? "GET") === "POST") {
        return new Response(
          JSON.stringify({ data: [{ id: "term-3", text: "new phrase", created_at: "2026-06-01T20:00:00Z", expires_at: null }] }),
          { status: 200 },
        );
      }
      return new Response(null, { status: 204 });
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    const terms = await helix.listBlockedTerms("42", "7");
    expect(terms.map((term) => term.text)).toEqual(["apple", "zebra"]);
    expect(seen[0]?.url).toContain("/moderation/blocked_terms?");
    expect(seen[0]?.url).toContain("first=100");
    expect(seen[1]?.url).toContain("after=cursor-1");

    await expect(helix.addBlockedTerm("42", "7", "x")).rejects.toThrow(/at least 2/);
    const added = await helix.addBlockedTerm("42", "7", "  new phrase  ");
    expect(added).toMatchObject({ id: "term-3", text: "new phrase" });
    const post = seen.find((call) => call.method === "POST");
    expect(JSON.parse(post?.body ?? "{}")).toEqual({ text: "new phrase" });

    await helix.removeBlockedTerm("42", "7", "term-1");
    const del = seen.find((call) => call.method === "DELETE");
    expect(del?.url).toContain("/moderation/blocked_terms?");
    expect(del?.url).toContain("id=term-1");
  });

  it("pages through chatters until the cursor runs out", async () => {
    const cursors: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      cursors.push(url.searchParams.get("after") ?? "");
      const after = url.searchParams.get("after");
      if (!after) {
        return new Response(
          JSON.stringify({
            data: [{ user_id: "1", user_login: "ace", user_name: "Ace" }],
            pagination: { cursor: "page-2" },
            total: 2,
          }),
        );
      }
      return new Response(
        JSON.stringify({
          data: [{ user_id: "2", user_login: "cedar", user_name: "Cedar" }, { user_login: "" }],
          pagination: {},
          total: 2,
        }),
      );
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    await expect(helix.listChatters("nope", "7")).resolves.toEqual([]);
    const rows = await helix.listChatters("42", "7");
    expect(cursors).toEqual(["", "page-2"]);
    expect(rows).toEqual([
      { name: "Ace", login: "ace" },
      { name: "Cedar", login: "cedar" },
    ]);
    expect(rows).toHaveLength(2);
  });

  it("reads the follower total once and drops the follower row", async () => {
    const urls: string[] = [];
    const body = {
      total: 8,
      data: [{ user_id: "11111", user_login: "userloginname", user_name: "UserDisplayName", followed_at: "2022-05-24T22:22:08Z" }],
      pagination: { cursor: "next-page" },
    };
    const fetchImpl: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response(JSON.stringify(body));
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    const total = await helix.getFollowerTotal("42");
    expect(total).toBe(8);
    expect(JSON.stringify(total)).not.toContain("11111");
    expect(followerTotal(body)).toBe(8);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/channels/followers?");
    expect(urls[0]).toContain("broadcaster_id=42");
    expect(urls[0]).toContain("first=1");
    expect(urls[0]).not.toContain("after=");
    expect(followerTotal({ data: [{ user_id: "11111" }] })).toBeNull();
    expect(followerTotal({ total: 0, data: [{ user_id: "11111" }] })).toBe(0);
  });

  it("reads the subscriber total once, drops the subscriber row, and does not pass user_id", async () => {
    const urls: string[] = [];
    const body = {
      total: 4,
      data: [{ broadcaster_id: "42", broadcaster_login: "examplechannel", user_id: "11111", user_login: "userloginname", user_name: "UserDisplayName" }],
      pagination: { cursor: "next-page" },
    };
    const fetchImpl: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response(JSON.stringify(body));
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    const read = await helix.getSubscriberTotal("42");
    expect(read).toEqual({ kind: "ok", count: 4 });
    expect(JSON.stringify(read)).not.toContain("11111");
    expect(JSON.stringify(read)).not.toContain("userloginname");
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/subscriptions?");
    expect(urls[0]).toContain("broadcaster_id=42");
    expect(urls[0]).toContain("first=1");
    expect(urls[0]).not.toContain("user_id=");
    expect(urls[0]).not.toContain("after=");

    const missing = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl: async () => new Response(JSON.stringify({ data: [{ user_id: "11111" }] })),
    });
    await expect(missing.getSubscriberTotal("42")).resolves.toEqual({ kind: "absent" });

    const denied = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl: async () => new Response(JSON.stringify({ message: "forbidden" }), { status: 403 }),
    });
    await expect(denied.getSubscriberTotal("42")).resolves.toEqual({ kind: "absent" });

    const limited = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl: async () => new Response(JSON.stringify({ message: "slow" }), { status: 429 }),
    });
    await expect(limited.getSubscriberTotal("42")).resolves.toEqual({ kind: "retry" });

    const zero = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl: async () => new Response(JSON.stringify({ total: 0, data: [{ user_id: "11111" }] })),
    });
    await expect(zero.getSubscriberTotal("42")).resolves.toEqual({ kind: "ok", count: 0 });
  });

  it("pins with and without a duration, and treats already-pinned as success", async () => {
    const seen: { url: string; method: string; body?: string }[] = [];
    let status = 204;
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(null, { status });
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    const id = "11111111-1111-1111-1111-111111111111";
    await helix.pinChatMessage("42", "7", id);
    await helix.pinChatMessage("42", "7", id, 300);
    expect(seen[0]?.method).toBe("PUT");
    expect(seen[0]?.url).toContain("/chat/pins?");
    expect(seen[0]?.url).toContain("broadcaster_id=42");
    expect(seen[0]?.url).toContain("moderator_id=7");
    expect(seen[0]?.url).toContain(`message_id=${id}`);
    expect(seen[0]?.url).not.toContain("duration_seconds");
    expect(seen[1]?.url).toContain("duration_seconds=300");
    expect(seen[0]?.body).toBeUndefined();
    expect(seen[1]?.body).toBeUndefined();

    await expect(helix.pinChatMessage("42", "7", id, 5)).rejects.toThrow(/30 seconds to 30 minutes/);
    await expect(helix.pinChatMessage("42", "7", id, 1801)).rejects.toThrow(/30 seconds to 30 minutes/);
    expect(seen).toHaveLength(2);

    status = 409;
    await expect(helix.pinChatMessage("42", "7", id)).resolves.toBeUndefined();
  });

  it("reads the current pin, parses its message and sender, and clears on an empty list", async () => {
    let body: unknown = {
      data: [
        {
          message_id: "11111111-1111-1111-1111-111111111111",
          broadcaster_id: "42",
          sender_user_id: "99",
          sender_user_login: "viewer",
          sender_user_name: "Viewer",
          pinned_by_user_id: "7",
          pinned_by_user_login: "mod",
          pinned_by_user_name: "Mod",
          message: { text: "hello pinned", fragments: [] },
          starts_at: "2026-12-19T01:00:00Z",
          ends_at: null,
          updated_at: "2026-12-19T01:00:00Z",
        },
      ],
    };
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response(JSON.stringify(body), { status: 200 });
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    const pin = await helix.getPinnedChatMessage("42", "7");
    expect(urls[0]).toContain("/chat/pins?");
    expect(urls[0]).toContain("broadcaster_id=42");
    expect(urls[0]).toContain("moderator_id=7");
    expect(pin).toMatchObject({ messageId: "11111111-1111-1111-1111-111111111111", text: "hello pinned", authorName: "Viewer", endsAt: null });
    body = { data: [] };
    await expect(helix.getPinnedChatMessage("42", "7")).resolves.toBeNull();
  });

  it("unpins by query id, and maps 403, 404, and 429 to readable pin reasons", async () => {
    const seen: { url: string; method: string }[] = [];
    let status = 204;
    let message = "";
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), method: init?.method ?? "GET" });
      return new Response(message ? JSON.stringify({ message }) : null, { status });
    };
    const helix = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });
    await helix.unpinChatMessage("42", "7", "11111111-1111-1111-1111-111111111111");
    expect(seen[0]?.method).toBe("DELETE");
    expect(seen[0]?.url).toContain("broadcaster_id=42");
    expect(seen[0]?.url).toContain("moderator_id=7");
    expect(seen[0]?.url).toContain("message_id=11111111-1111-1111-1111-111111111111");

    status = 403;
    const denied = await helix.unpinChatMessage("42", "7", "11111111-1111-1111-1111-111111111111").catch((err: unknown) => err);
    expect(denied).toBeInstanceOf(HelixPinError);
    expect(denied).toMatchObject({ kind: "permission", status: 403 });
    expect((denied as Error).message).toMatch(/Reconnect Twitch to enable pinning/);

    status = 404;
    await expect(helix.unpinChatMessage("42", "7", "11111111-1111-1111-1111-111111111111")).resolves.toBeUndefined();

    status = 429;
    message = "slow down";
    const limited = await helix.pinChatMessage("42", "7", "11111111-1111-1111-1111-111111111111").catch((err: unknown) => err);
    expect(limited).toMatchObject({ kind: "rate", status: 429 });
    expect((limited as Error).message).toMatch(/rate limiting/);
  });

  it("reads one follower and does not treat a refused request as not following", async () => {
    const followed = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl: async () => new Response(JSON.stringify({ data: [{ followed_at: "2024-01-01T00:00:00Z", user_id: "9" }] })),
    });
    await expect(followed.userFollows("42", "9")).resolves.toBe("yes");
    const absent = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl: async () => new Response(JSON.stringify({ data: [] })),
    });
    await expect(absent.userFollows("42", "9")).resolves.toBe("no");
    const denied = new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl: async () => new Response(JSON.stringify({ message: "missing scope" }), { status: 401 }),
    });
    await expect(denied.userFollows("42", "9")).resolves.toBe("unknown");
  });
});
