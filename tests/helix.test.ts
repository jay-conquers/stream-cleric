import { describe, expect, it } from "vitest";
import { buildChannelPatch, followerTotal, Helix, HelixHttpError, HelixPinError, parseTwitchDuration } from "../src/main/twitch/helix";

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

describe("helix clips and VODs", () => {
  const helixWith = (fetchImpl: typeof fetch) =>
    new Helix({
      clientId: () => "client1234567890",
      getToken: async () => "access-TESTTOKEN",
      refresh: async () => undefined,
      fetchImpl,
    });

  const clipInput = {
    editorId: "7",
    broadcasterId: "42",
    vodId: "vod-1",
    vodOffsetSec: 30,
    durationSec: 30,
    title: "Oops",
  };

  it("parses Twitch duration strings and refuses unparseable ones", () => {
    expect(parseTwitchDuration("1h0m5s")).toBe(3605);
    expect(parseTwitchDuration("45s")).toBe(45);
    expect(parseTwitchDuration("5m30s")).toBe(330);
    expect(parseTwitchDuration("2h3m4s")).toBe(7384);
    expect(parseTwitchDuration("nonsense")).toBeNull();
    expect(parseTwitchDuration("")).toBeNull();
  });

  it("reads archived videos and preserves null published_at and muted segments", async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "v1",
              stream_id: "s1",
              title: "One",
              created_at: "2026-12-01T18:00:00Z",
              published_at: null,
              duration: "1h0m5s",
              muted_segments: null,
            },
            {
              id: "v2",
              title: "Two",
              created_at: "2026-12-02T18:00:00Z",
              published_at: "2026-12-02T19:00:00Z",
              duration: "45s",
              muted_segments: [{ offset: 10, duration: 5 }],
            },
            {
              id: "v3",
              title: "Three",
              created_at: "2026-12-03T18:00:00Z",
              published_at: null,
              duration: "5m30s",
              muted_segments: [],
            },
          ],
        }),
        { status: 200 },
      );
    };
    const videos = await helixWith(fetchImpl).getArchivedVideos("42", 20);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/videos?");
    expect(urls[0]).toContain("user_id=42");
    expect(urls[0]).toContain("type=archive");
    expect(urls[0]).toContain("first=20");
    expect(videos[0]).toEqual({
      id: "v1",
      streamId: "s1",
      title: "One",
      createdAt: "2026-12-01T18:00:00Z",
      publishedAt: null,
      durationSec: 3605,
      mutedSegments: null,
    });
    expect(videos[1]).toMatchObject({
      durationSec: 45,
      publishedAt: "2026-12-02T19:00:00Z",
      mutedSegments: [{ offsetSec: 10, durationSec: 5 }],
    });
    expect(videos[2]?.mutedSegments).toEqual([]);
    expect(videos[2]?.durationSec).toBe(330);
  });

  it("drops a VOD row when muted_segments is non-null but not a clean list", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: "bad-shape", duration: "10s", muted_segments: "oops" },
            { id: "bad-entry", duration: "10s", muted_segments: [{ offset: "x", duration: 5 }] },
            { id: "good", duration: "10s", muted_segments: [{ offset: 1, duration: 2 }] },
            { id: "none", duration: "10s", muted_segments: null },
          ],
        }),
        { status: 200 },
      );
    const videos = await helixWith(fetchImpl).getArchivedVideos("42", 20);
    expect(videos.map((video) => video.id)).toEqual(["good", "none"]);
    expect(videos[0]?.mutedSegments).toEqual([{ offsetSec: 1, durationSec: 2 }]);
    expect(videos[1]?.mutedSegments).toBeNull();
  });

  it("keeps a missing VOD duration as null instead of zero", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ data: [{ id: "v1", title: "No duration" }] }), { status: 200 });
    const videos = await helixWith(fetchImpl).getArchivedVideos("42", 20);
    expect(videos).toHaveLength(1);
    expect(videos[0]?.durationSec).toBeNull();
  });

  it("follows the archive cursor past the first 100 videos to find an older VOD (#837)", async () => {
    const urls: string[] = [];
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      id: `new-${index}`,
      title: `New ${index}`,
      created_at: new Date(Date.parse("2026-12-25T00:00:00Z") - index * 60_000).toISOString(),
      published_at: "2026-12-25T01:00:00Z",
      duration: "1h0m0s",
      muted_segments: null,
    }));
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      urls.push(url);
      const after = new URL(url).searchParams.get("after");
      const data = after === "page-2"
        ? [{
          id: "older-match",
          title: "The older stream",
          created_at: "2026-11-01T00:00:00Z",
          published_at: "2026-11-01T01:00:00Z",
          duration: "2h0m0s",
          muted_segments: null,
        }]
        : firstPage;
      return new Response(JSON.stringify({ data, ...(after ? {} : { pagination: { cursor: "page-2" } }) }), { status: 200 });
    };
    const videos = await helixWith(fetchImpl).getArchivedVideos("42", 100);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain("after=page-2");
    expect(videos).toHaveLength(101);
    expect(videos.at(-1)?.id).toBe("older-match");
  });

  it("falls back to 20 when the archived-video page size is not finite", async () => {
    const urls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };
    await helixWith(fetchImpl).getArchivedVideos("42", Number.NaN);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("first=20");
  });

  it("creates a clip from a VOD at /videos/clips with whole-second offsets and a title", async () => {
    const seen: { url: string; method: string; body?: string }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      seen.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(JSON.stringify({ data: [{ id: "clip-1", edit_url: "https://clips.twitch.tv/edit/clip-1" }] }), {
        status: 202,
      });
    };
    const clip = await helixWith(fetchImpl).createClipFromVod({
      editorId: "7",
      broadcasterId: "42",
      vodId: "vod-1",
      vodOffsetSec: 125.6,
      durationSec: 30.7,
      title: "Nice play",
    });
    expect(clip).toEqual({ id: "clip-1", editUrl: "https://clips.twitch.tv/edit/clip-1" });
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.url).toContain("/helix/videos/clips");
    expect(seen[0]?.url).not.toContain("/helix/clips");
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({
      broadcaster_id: "42",
      editor_id: "7",
      vod_id: "vod-1",
      vod_offset: 126,
      duration: 31,
      title: "Nice play",
    });
  });

  it("refuses invalid create-clip input before any request", async () => {
    let calls = 0;
    const helix = helixWith(async () => {
      calls += 1;
      return new Response(JSON.stringify({ data: [{ id: "clip-1", edit_url: "https://clips.twitch.tv/edit/clip-1" }] }), {
        status: 202,
      });
    });
    type ClipInput = Parameters<Helix["createClipFromVod"]>[0];
    const cases: [ClipInput, RegExp][] = [
      [{ ...clipInput, title: "   " }, /Title/],
      [{ ...clipInput, editorId: "  " }, /Editor ID/],
      [{ ...clipInput, broadcasterId: "" }, /Broadcaster ID/],
      [{ ...clipInput, vodId: "" }, /VOD ID/],
      [{ ...clipInput, vodOffsetSec: Number.NaN }, /VOD offset/],
      [{ ...clipInput, durationSec: Number.POSITIVE_INFINITY }, /Duration/],
      [{ ...clipInput, durationSec: 4.4 }, /Duration/],
    ];
    for (const [input, pattern] of cases) {
      await expect(helix.createClipFromVod(input)).rejects.toThrow(pattern);
    }
    expect(calls).toBe(0);
  });

  it("surfaces create-clip 400 and 403 as HelixHttpError with the status and message", async () => {
    const failing = (status: number, message: string) =>
      helixWith(async () => new Response(JSON.stringify({ message }), { status }));

    const bad = await failing(400, "The VOD offset is invalid.").createClipFromVod(clipInput).catch((err: unknown) => err);
    expect(bad).toBeInstanceOf(HelixHttpError);
    expect(bad).toMatchObject({ status: 400 });
    expect((bad as Error).message).toBe("The VOD offset is invalid.");

    const forbidden = await failing(403, "Missing scope: channel:manage:clips").createClipFromVod(clipInput).catch((err: unknown) => err);
    expect(forbidden).toBeInstanceOf(HelixHttpError);
    expect(forbidden).toMatchObject({ status: 403 });
    expect((forbidden as Error).message).toBe("Missing scope: channel:manage:clips");
  });

  it("chunks Get Clips ids at 100 per call and maps typed rows", async () => {
    const calls: URLSearchParams[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const params = new URL(String(input)).searchParams;
      calls.push(params);
      const id = params.getAll("id")[0] ?? "";
      return new Response(
        JSON.stringify({
          data: [
            {
              id,
              video_id: "vod-1",
              duration: 30,
              url: `https://clips.twitch.tv/${id}`,
              created_at: "2026-12-01T18:00:00Z",
              view_count: 12,
              language: "en",
            },
          ],
        }),
        { status: 200 },
      );
    };
    const helix = helixWith(fetchImpl);
    const ids = Array.from({ length: 150 }, (_, index) => `clip-${index}`);
    const clips = await helix.getClipsById(ids);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.getAll("id")).toHaveLength(100);
    expect(calls[1]?.getAll("id")).toHaveLength(50);
    expect(clips[0]).toMatchObject({ id: "clip-0", vodId: "vod-1", durationSec: 30, viewCount: 12, language: "en" });
    await expect(helix.getClipsById([])).resolves.toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it("keeps absent or wrong-typed clip fields as null instead of coercing them", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: "only-id" },
            {
              id: "typed",
              video_id: "vod-1",
              vod_offset: 40,
              duration: 30,
              url: "https://clips.twitch.tv/typed",
              created_at: "2026-12-01T18:00:00Z",
              title: "My Clip",
              view_count: 12,
              language: "en",
            },
            {
              id: "wrong-typed",
              video_id: 7,
              vod_offset: "40",
              duration: "30",
              url: 5,
              created_at: 1,
              title: 9,
              view_count: "12",
              language: false,
            },
          ],
        }),
        { status: 200 },
      );
    const clips = await helixWith(fetchImpl).getClipsById(["only-id", "typed", "wrong-typed"]);
    expect(clips[0]).toEqual({
      id: "only-id",
      vodId: null,
      vodOffsetSec: null,
      durationSec: null,
      url: null,
      createdAt: null,
      title: null,
      viewCount: null,
      language: null,
      state: null,
    });
    expect(clips[1]).toEqual({
      id: "typed",
      vodId: "vod-1",
      vodOffsetSec: 40,
      durationSec: 30,
      url: "https://clips.twitch.tv/typed",
      createdAt: "2026-12-01T18:00:00Z",
      title: "My Clip",
      viewCount: 12,
      language: "en",
      state: null,
    });
    expect(clips[2]).toEqual({
      id: "wrong-typed",
      vodId: null,
      vodOffsetSec: null,
      durationSec: null,
      url: null,
      createdAt: null,
      title: null,
      viewCount: null,
      language: null,
      state: null,
    });
  });

  it("listClipsByBroadcaster follows the pagination cursor and returns clips from later pages", async () => {
    const calls: URLSearchParams[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const params = new URL(String(input)).searchParams;
      calls.push(params);
      if (params.get("after") === null) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "clip-0", video_id: "vod-1", vod_offset: 40, duration: 40, created_at: "2026-12-01T18:00:00Z" },
            ],
            pagination: { cursor: "cursor-1" },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            { id: "clip-1", video_id: "vod-1", vod_offset: 80, duration: 40, created_at: "2026-12-01T18:00:00Z" },
          ],
        }),
        { status: 200 },
      );
    };
    const helix = helixWith(fetchImpl);
    const clips = await helix.listClipsByBroadcaster({ broadcasterId: "42", startedAt: "2026-12-01T00:00:00Z" });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.get("after")).toBeNull();
    expect(calls[0]?.get("broadcaster_id")).toBe("42");
    expect(calls[0]?.get("first")).toBe("100");
    expect(calls[0]?.get("started_at")).toBe("2026-12-01T00:00:00Z");
    expect(calls[1]?.get("after")).toBe("cursor-1");
    expect(clips.map((clip) => clip.id)).toEqual(["clip-0", "clip-1"]);
  });

  it("listClipsByBroadcaster dedupes a clip repeated across pages", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const params = new URL(String(input)).searchParams;
      if (params.get("after") === null) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "clip-0", video_id: "vod-1", vod_offset: 40, duration: 40, created_at: "2026-12-01T18:00:00Z" },
            ],
            pagination: { cursor: "cursor-1" },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            { id: "clip-0", video_id: "vod-1", vod_offset: 40, duration: 40, created_at: "2026-12-01T18:00:00Z" },
            { id: "clip-1", video_id: "vod-1", vod_offset: 80, duration: 40, created_at: "2026-12-01T18:00:00Z" },
          ],
        }),
        { status: 200 },
      );
    };
    const helix = helixWith(fetchImpl);
    const clips = await helix.listClipsByBroadcaster({ broadcasterId: "42", startedAt: "2026-12-01T00:00:00Z" });
    expect(clips.map((clip) => clip.id)).toEqual(["clip-0", "clip-1"]);
  });

  it("listClipsByBroadcaster stops after 20 pages even when the cursor never ends", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response(
        JSON.stringify({ data: [{ id: `clip-${calls}` }], pagination: { cursor: `cursor-${calls}` } }),
        { status: 200 },
      );
    };
    const helix = helixWith(fetchImpl);
    const clips = await helix.listClipsByBroadcaster({ broadcasterId: "42", startedAt: "2026-12-01T00:00:00Z" });
    expect(calls).toBe(20);
    expect(clips).toHaveLength(20);
  });

  it("dedupes input ids before chunking in both clip lookups", async () => {
    const clipCalls: string[][] = [];
    const downloadCalls: string[][] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/clips/downloads")) {
        const ids = url.searchParams.getAll("clip_id");
        downloadCalls.push(ids);
        return new Response(
          JSON.stringify({
            data: ids.map((clipId) => ({
              clip_id: clipId,
              landscape_download_url: null,
              portrait_download_url: null,
            })),
          }),
          { status: 200 },
        );
      }
      const ids = url.searchParams.getAll("id");
      clipCalls.push(ids);
      return new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 });
    };
    const helix = helixWith(fetchImpl);

    const clips = await helix.getClipsById(["a", "a", "b", "a"]);
    expect(clipCalls).toEqual([["a", "b"]]);
    expect(clips.map((clip) => clip.id)).toEqual(["a", "b"]);

    const downloads = await helix.getClipDownloads({ editorId: "7", broadcasterId: "42", clipIds: ["x", "x", "y"] });
    expect(downloadCalls).toEqual([["x", "y"]]);
    expect(downloads.map((row) => row.clipId)).toEqual(["x", "y"]);
  });

  it("chunks clip downloads at 10 per call, keeps null URLs, and omits missing clips", async () => {
    const calls: URLSearchParams[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const params = new URL(String(input)).searchParams;
      calls.push(params);
      const clipId = params.getAll("clip_id")[0] ?? "";
      const row =
        clipId === "clip-10"
          ? { clip_id: clipId, landscape_download_url: null, portrait_download_url: null }
          : {
              clip_id: clipId,
              landscape_download_url: `https://downloads.twitch.tv/${clipId}/landscape.mp4`,
              portrait_download_url: `https://downloads.twitch.tv/${clipId}/portrait.mp4`,
            };
      return new Response(JSON.stringify({ data: [row] }), { status: 200 });
    };
    const helix = helixWith(fetchImpl);
    const clipIds = Array.from({ length: 25 }, (_, index) => `clip-${index}`);
    const rows = await helix.getClipDownloads({ editorId: "7", broadcasterId: "42", clipIds });
    expect(calls).toHaveLength(3);
    expect(calls.map((params) => params.getAll("clip_id").length)).toEqual([10, 10, 5]);
    expect(calls[0]?.get("editor_id")).toBe("7");
    expect(calls[0]?.get("broadcaster_id")).toBe("42");
    expect(rows.map((row) => row.clipId)).toEqual(["clip-0", "clip-10", "clip-20"]);
    expect(rows[0]).toEqual({
      clipId: "clip-0",
      landscapeUrl: "https://downloads.twitch.tv/clip-0/landscape.mp4",
      portraitUrl: "https://downloads.twitch.tv/clip-0/portrait.mp4",
    });
    expect(rows[1]).toEqual({ clipId: "clip-10", landscapeUrl: null, portraitUrl: null });
    await expect(helix.getClipDownloads({ editorId: "7", broadcasterId: "42", clipIds: [] })).resolves.toEqual([]);
    expect(calls).toHaveLength(3);
  });

  it("refuses clip downloads with an empty editor or broadcaster id before any request", async () => {
    let calls = 0;
    const helix = helixWith(async () => {
      calls += 1;
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    await expect(
      helix.getClipDownloads({ editorId: "  ", broadcasterId: "42", clipIds: ["clip-1"] }),
    ).rejects.toThrow(/Editor ID/);
    await expect(
      helix.getClipDownloads({ editorId: "7", broadcasterId: "", clipIds: ["clip-1"] }),
    ).rejects.toThrow(/Broadcaster ID/);
    expect(calls).toBe(0);
  });
});
