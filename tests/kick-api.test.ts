import { describe, expect, it } from "vitest";
import { KickApi } from "../src/shared/kick/api";
import { createKickAuthRequest } from "../src/shared/kick/oauth";

describe("Kick API", () => {
  it("sends chat and moderates with Kick's ban, timeout, and delete calls", async () => {
    const calls: { url: string; method: string; body: string; authorization: string }[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : "",
        authorization: headers.get("authorization") ?? "",
      });
      return new Response(null, { status: init?.method === "DELETE" ? 204 : 200 });
    };
    const api = new KickApi({ token: async () => "kick-access", fetchImpl });
    await api.sendMessage("5", "hello");
    await api.deleteMessage("unique_message_id_123");
    await api.moderate("5", "9", 2, "spam");
    await api.moderate("5", "9", null, "");
    await api.unmoderate("5", "9");
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "POST /public/v1/chat",
      "DELETE /public/v1/chat/unique_message_id_123",
      "POST /public/v1/moderation/bans",
      "POST /public/v1/moderation/bans",
      "DELETE /public/v1/moderation/bans",
    ]);
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({ broadcaster_user_id: 5, content: "hello", type: "user" });
    expect(JSON.parse(calls[2]?.body ?? "")).toEqual({ broadcaster_user_id: 5, user_id: 9, reason: "spam", duration: 2 });
    expect(JSON.parse(calls[3]?.body ?? "")).toEqual({ broadcaster_user_id: 5, user_id: 9 });
    expect(calls.every((call) => call.authorization === "Bearer kick-access")).toBe(true);
    await expect(api.moderate("5", "9007199254740993", null, "")).rejects.toThrow(/numeric user id/);
    await expect(api.deleteMessage("")).rejects.toThrow(/message/);
  });

  it("adds follow and subscription webhooks one at a time and deletes only those", async () => {
    const calls: { method: string; url: string; body: string }[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      calls.push({
        method: init?.method ?? "GET",
        url: String(url),
        body: typeof init?.body === "string" ? init.body : "",
      });
      const path = new URL(String(url)).pathname;
      if ((init?.method ?? "GET") === "GET" && path.endsWith("/events/subscriptions")) {
        return Response.json({
          data: [
            { id: "sub-chat", event: "chat.message.sent" },
            { id: "sub-live", event: "livestream.status.updated" },
            { id: "sub-follow", event: "channel.followed" },
          ],
        });
      }
      if (init?.method === "POST") {
        const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as { events?: { name?: string }[] };
        if (body.events?.some((event) => event.name === "channel.subscription.gifts")) {
          throw new Error("Kick refused gifted subs");
        }
        return Response.json({ data: [{}] });
      }
      return new Response(null, { status: 204 });
    };
    const api = new KickApi({ token: async () => "kick-access", fetchImpl });
    const problem = await api.ensureSubscriptions([
      { name: "channel.followed", version: 1 },
      { name: "channel.subscription.new", version: 1 },
      { name: "channel.subscription.renewal", version: 1 },
      { name: "channel.subscription.gifts", version: 1 },
    ]);
    expect(problem).toMatch(/refused/);
    const posts = calls.filter((call) => call.method === "POST").map((call) => JSON.parse(call.body) as { events: { name: string }[] });
    expect(posts[0]?.events.map((event) => event.name)).toEqual(["moderation.banned"]);
    expect(posts.slice(1).map((body) => body.events.map((event) => event.name))).toEqual([
      ["channel.subscription.new"],
      ["channel.subscription.renewal"],
      ["channel.subscription.gifts"],
    ]);
    calls.length = 0;
    await api.releaseActionSubscriptions();
    const deleted = calls.find((call) => call.method === "DELETE");
    const params = new URL(deleted?.url ?? "https://api.kick.com/").searchParams.getAll("id");
    expect(params).toEqual(["sub-follow"]);
    expect(deleted?.url).not.toContain("sub-chat");
    expect(deleted?.url).not.toContain("sub-live");
  });

  it("builds an OAuth 2.1 authorize URL with PKCE and without the client secret", () => {
    const request = createKickAuthRequest({ clientId: "client12345", clientSecret: "super-secret-value" });
    const url = new URL(request.url);
    expect(url.origin + url.pathname).toBe("https://id.kick.com/oauth/authorize");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")?.length).toBeGreaterThan(20);
    expect(url.searchParams.get("scope")).toContain("channel:write");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:4801/kick/callback");
    expect(request.url).not.toContain("super-secret-value");
    expect(request.verifier.length).toBeGreaterThan(20);
  });
});