import { describe, expect, it } from "vitest";
import { Runtime } from "../src/main/runtime";
import { REQUIRED_SCOPES } from "../src/shared/scopes";
import { PIN_RECONNECT_TEXT, type PinnedChatMessage } from "../src/shared/twitch-pins";
import type { AppEvent } from "../src/shared/types";
import { fetchRouter, json, noContent, type FetchHandler } from "./helpers/fetch-router";
import { tempDir, writeJson } from "./helpers/bot";

const MESSAGE = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

const PIN_SCOPES = [
  "chat:read",
  "user:write:chat",
  "moderator:read:chat_messages",
  "moderator:manage:chat_messages",
];

function pinned(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    message_id: MESSAGE,
    broadcaster_id: "42",
    sender_user_id: "99",
    sender_user_login: "viewer",
    sender_user_name: "Viewer",
    pinned_by_user_id: "42",
    pinned_by_user_login: "examplechannel",
    pinned_by_user_name: "ExampleChannel",
    message: { text: "the pinned line", fragments: [] },
    starts_at: "2026-12-19T01:00:00Z",
    ends_at: null,
    updated_at: "2026-12-19T01:00:00Z",
    ...overrides,
  };
}

function desk(options: { scopes?: string[]; handler?: FetchHandler } = {}) {
  const dir = tempDir("cleric-pins-");
  writeJson(dir, "settings.json", { twitchChannel: "examplechannel", twitchClientId: "client1234567890" });
  writeJson(dir, "tokens.json", {
    clientId: "client1234567890",
    accessToken: "desk-access-TESTTOKEN",
    refreshToken: "desk-refresh-TESTTOKEN",
    expiresAt: Date.now() + 24 * 3600_000,
    scopes: options.scopes ?? PIN_SCOPES,
    userId: "42",
    login: "examplechannel",
  });
  const { fetchImpl, calls } = fetchRouter(async (request) => {
    const handled = options.handler ? await options.handler(request) : undefined;
    if (handled) return handled;
    if (request.where.endsWith("/chat/pins") && request.method === "GET") return json({ data: [] });
    if (request.where.endsWith("/chat/pins")) return noContent();
    return undefined;
  });
  const runtime = new Runtime({ dir, version: "0.9.0", fetchImpl });
  const events: AppEvent[] = [];
  runtime.attachSender((event) => events.push(event));
  return { runtime, calls, events };
}

describe("twitch pin scopes", () => {
  it("already requests both read and manage chat-message scopes", () => {
    expect(REQUIRED_SCOPES).toContain("moderator:read:chat_messages");
    expect(REQUIRED_SCOPES).toContain("moderator:manage:chat_messages");
  });
});

describe("twitch pinned messages", () => {
  it("turns a missing manage scope into the reconnect state instead of throwing", async () => {
    const { runtime, calls, events } = desk({ scopes: ["chat:read", "moderator:read:chat_messages"] });
    const state = await runtime.pinTwitchMessage(MESSAGE, null);
    expect(state).toMatchObject({ pin: null, canRead: true, canManage: false, reconnect: PIN_RECONNECT_TEXT });
    expect(runtime.snapshot().twitchPin).toEqual(state);
    expect(calls.filter((call) => call.method === "PUT")).toEqual([]);
    expect(events.some((event) => event.type === "twitch-pin")).toBe(true);
  });

  it("hides quietly and makes no call when the token cannot read pins", async () => {
    const { runtime, calls } = desk({ scopes: ["chat:read"] });
    const state = await runtime.refreshTwitchPin();
    expect(state).toMatchObject({ pin: null, canRead: false, canManage: false });
    expect(calls.filter((call) => call.where.endsWith("/chat/pins"))).toEqual([]);
  });

  it("drives the banner from Get Pinned Chat Message and clears it on an empty read", async () => {
    let body: unknown = { data: [pinned()] };
    const { runtime, events } = desk({
      handler: (request) => (request.where.endsWith("/chat/pins") && request.method === "GET" ? json(body) : undefined),
    });
    const state = await runtime.refreshTwitchPin();
    expect(state.pin).toMatchObject({ messageId: MESSAGE, text: "the pinned line", authorName: "Viewer", endsAt: null });
    expect(runtime.snapshot().twitchPin.pin?.messageId).toBe(MESSAGE);
    expect(events.some((event) => event.type === "twitch-pin" && event.pin.pin?.messageId === MESSAGE)).toBe(true);

    body = { data: [] };
    const cleared = await runtime.refreshTwitchPin();
    expect(cleared.pin).toBeNull();
    expect(runtime.snapshot().twitchPin.pin).toBeNull();
  });

  it("pins with the chosen duration, replaces the banner, and clears it on unpin", async () => {
    let current: Record<string, unknown> | null = null;
    const { runtime, calls } = desk({
      handler: (request) => {
        if (!request.where.endsWith("/chat/pins")) return undefined;
        if (request.method === "PUT") {
          const id = request.query.get("message_id") ?? "";
          current = pinned({
            message_id: id,
            message: { text: id === OTHER ? "the replacement line" : "first line", fragments: [] },
          });
          return noContent();
        }
        if (request.method === "DELETE") {
          current = null;
          return noContent();
        }
        return json({ data: current ? [current] : [] });
      },
    });
    await runtime.pinTwitchMessage(MESSAGE, 300);
    const first = calls.find((call) => call.method === "PUT");
    expect(first?.query.get("broadcaster_id")).toBe("42");
    expect(first?.query.get("moderator_id")).toBe("42");
    expect(first?.query.get("message_id")).toBe(MESSAGE);
    expect(first?.query.get("duration_seconds")).toBe("300");
    expect(runtime.snapshot().twitchPin.pin?.text).toBe("first line");

    await runtime.pinTwitchMessage(OTHER, null);
    expect(runtime.snapshot().twitchPin.pin?.text).toBe("the replacement line");
    expect(runtime.snapshot().twitchPin.pin?.messageId).toBe(OTHER);

    await runtime.unpinTwitchMessage();
    expect(runtime.snapshot().twitchPin.pin).toBeNull();
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
  });

  it("treats an already-pinned 409 as success and refreshes the banner", async () => {
    const { runtime } = desk({
      handler: (request) => {
        if (!request.where.endsWith("/chat/pins")) return undefined;
        if (request.method === "PUT") return json({ message: "already pinned" }, 409);
        return json({ data: [pinned()] });
      },
    });
    const state = await runtime.pinTwitchMessage(MESSAGE, null);
    expect(state.pin?.messageId).toBe(MESSAGE);
  });

  it("maps a 403 pin attempt to the reconnect state instead of throwing", async () => {
    const { runtime } = desk({
      handler: (request) => (request.where.endsWith("/chat/pins") && request.method === "PUT" ? json({ message: "forbidden" }, 403) : undefined),
    });
    const state = await runtime.pinTwitchMessage(MESSAGE, null);
    expect(state).toMatchObject({ canManage: false, reconnect: PIN_RECONNECT_TEXT });
  });

  it("keeps the banner when unpin fails, and clears it before the read-back", async () => {
    let unpinFails = true;
    let current: Record<string, unknown> | null = pinned();
    const { runtime } = desk({
      handler: (request) => {
        if (!request.where.endsWith("/chat/pins")) return undefined;
        if (request.method === "DELETE") {
          if (unpinFails) return json({ message: "nope" }, 500);
          current = null;
          return noContent();
        }
        return json({ data: current ? [current] : [] });
      },
    });
    await runtime.refreshTwitchPin();
    expect(runtime.snapshot().twitchPin.pin?.messageId).toBe(MESSAGE);
    await expect(runtime.unpinTwitchMessage()).rejects.toThrow(/nope/);
    expect(runtime.snapshot().twitchPin.pin?.messageId).toBe(MESSAGE);

    unpinFails = false;
    await runtime.unpinTwitchMessage();
    expect(runtime.snapshot().twitchPin.pin).toBeNull();
  });
});

describe("pinned message parsing", () => {
  it("keeps an unavailable message as a pin with empty text", async () => {
    const { runtime } = desk({
      handler: (request) => (request.where.endsWith("/chat/pins") ? json({ data: [pinned({ message: null })] }) : undefined),
    });
    const state = await runtime.refreshTwitchPin();
    const pin: PinnedChatMessage | null = state.pin;
    expect(pin?.text).toBe("");
    expect(pin?.messageId).toBe(MESSAGE);
  });
});
