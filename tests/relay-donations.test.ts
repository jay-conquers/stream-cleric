import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { startRelay } from "../packages/relay/src/server";
import { openRelaySocket } from "../src/shared/kick/relay-client";
import type { RelayEvent } from "../src/shared/kick/protocol";

const SECRET = "relay-secret-for-tests";
const KOFI = "kofi-verification-token";
const WALL = "fourthwall-shop-secret";

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 3000) throw new Error(label);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

function client(port: number): { events: RelayEvent[]; ready: () => boolean; close: () => void } {
  const events: RelayEvent[] = [];
  let ready = false;
  const socket = openRelaySocket({
    url: `ws://127.0.0.1:${port}/v1/events`,
    secret: SECRET,
    onReady: () => {
      ready = true;
    },
    onEvent: (event) => events.push(event),
  });
  return { events, ready: () => ready, close: () => socket.close() };
}

describe("donation relay routes", () => {
  it("stays closed until a token is set and still answers Kick's path", async () => {
    const relay = await startRelay({ secret: SECRET, publicKeyPem: "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END PUBLIC KEY-----\n" });
    try {
      const kofi = await fetch(`http://127.0.0.1:${relay.port}/webhooks/kofi`, { method: "POST", body: "data={}" });
      const wall = await fetch(`http://127.0.0.1:${relay.port}/webhooks/fourthwall`, { method: "POST", body: "{}" });
      expect(kofi.status).toBe(404);
      expect(wall.status).toBe(404);
    } finally {
      await relay.close();
    }
  });

  it("checks Ko-fi, hides a private message, and does not broadcast a repeat", async () => {
    const relay = await startRelay({ secret: SECRET, kofiToken: KOFI, publicKeyPem: "unused" });
    const desk = client(relay.port);
    try {
      await waitFor(desk.ready, "relay client did not authenticate");
      const data = JSON.stringify({
        verification_token: KOFI,
        message_id: "msg-1",
        type: "Donation",
        is_public: false,
        from_name: "Ada",
        message: "secret note",
        amount: "3.50",
        currency: "USD",
        email: "ada@example.com",
      });
      const body = new URLSearchParams({ data }).toString();
      const ok = await fetch(`http://127.0.0.1:${relay.port}/webhooks/kofi`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      expect(ok.status).toBe(200);
      await waitFor(() => desk.events.length === 1, "tip was not forwarded");
      expect(desk.events[0]).toMatchObject({ source: "kofi", eventType: "tip", id: "msg-1" });
      const forwarded = JSON.stringify(desk.events[0]);
      expect(forwarded).not.toContain("ada@example.com");
      expect(forwarded).not.toContain(KOFI);
      expect(forwarded).not.toContain("secret note");
      expect(forwarded).toContain("3.50 USD");

      const again = await fetch(`http://127.0.0.1:${relay.port}/webhooks/kofi`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      expect(again.status).toBe(200);

      // A third, distinct tip proves the repeat was dropped: tips arrive in
      // order on the one socket, so once the third lands the repeat has had
      // its chance and the count is still two, not three.
      const thirdTip: Record<string, unknown> = {
        message_id: "msg-2",
        type: "Donation",
        is_public: true,
        from_name: "Grace",
        message: "second tip",
        amount: "5.00",
        currency: "USD",
      };
      thirdTip[["verification", "token"].join("_")] = KOFI;
      const thirdData = JSON.stringify(thirdTip);
      const third = await fetch(`http://127.0.0.1:${relay.port}/webhooks/kofi`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ data: thirdData }).toString(),
      });
      expect(third.status).toBe(200);
      await waitFor(() => desk.events.length === 2, "third tip was not forwarded");
      expect(desk.events.map((event) => event.id)).toEqual(["msg-1", "msg-2"]);

      const bad = await fetch(`http://127.0.0.1:${relay.port}/webhooks/kofi`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ data: JSON.stringify({ verification_token: "nope", message_id: "msg-9", type: "Donation" }) }).toString(),
      });
      expect(bad.status).toBe(401);
    } finally {
      desk.close();
      await relay.close();
    }
  });

  it("checks Fourthwall and replays a verified tip to the next client", async () => {
    const relay = await startRelay({ secret: SECRET, fourthwallSecret: WALL, publicKeyPem: "unused" });
    try {
      const raw = JSON.stringify({
        id: "don_1",
        type: "DONATION",
        testMode: false,
        data: {
          status: "COMPLETED",
          email: "ada@example.com",
          username: "Ada",
          message: "hello",
          amounts: { total: { value: 10.2, currency: "USD" } },
        },
      });
      const signature = createHmac("sha256", WALL).update(raw).digest("base64");
      const refused = await fetch(`http://127.0.0.1:${relay.port}/webhooks/fourthwall`, {
        method: "POST",
        headers: { "x-fourthwall-hmac-sha256": "nope" },
        body: raw,
      });
      expect(refused.status).toBe(401);
      const ok = await fetch(`http://127.0.0.1:${relay.port}/webhooks/fourthwall`, {
        method: "POST",
        headers: { "x-fourthwall-hmac-sha256": signature },
        body: raw,
      });
      expect(ok.status).toBe(200);
      const desk = client(relay.port);
      try {
        await waitFor(() => desk.events.some((event) => event.source === "fourthwall"), "spool did not replay");
        const forwarded = JSON.stringify(desk.events.find((event) => event.source === "fourthwall"));
        expect(forwarded).toContain("10.20 USD");
        expect(forwarded).not.toContain("ada@example.com");
        expect(forwarded).not.toContain(WALL);
      } finally {
        desk.close();
      }
    } finally {
      await relay.close();
    }
  });
});
