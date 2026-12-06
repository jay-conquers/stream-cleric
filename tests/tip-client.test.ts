import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { TipClient } from "../src/main/actions/tip-client";
import { tipSeenFile } from "../src/main/actions/tip-seen";
import { fillActionPlaceholders, normalizeActions, considerEvent, emptyActionMemory, emptyQueue } from "../src/shared/actions";
import type { RelayEvent } from "../src/shared/kick/protocol";
import { openRelaySocket } from "../src/shared/kick/relay-client";
import type { StreamEvent } from "../src/shared/stream-event";
import { flushDurableWrites } from "../src/shared/durable-write";
import { tempDir } from "./helpers/bot";

const SECRET = "relay-secret-for-tests";

function harness(dir: string, options?: { enabled?: boolean; url?: string; secret?: string }) {
  const tips: StreamEvent[] = [];
  const logs: string[] = [];
  const waits: number[] = [];
  const pending: Array<() => void> = [];
  let opened = 0;
  let current: Parameters<typeof openRelaySocket>[0] | null = null;
  const client = new TipClient({
    dir,
    relayUrl: () => options?.url ?? "ws://127.0.0.1:8790/v1/events",
    relaySecret: () => options?.secret ?? SECRET,
    actionsEnabled: () => options?.enabled !== false,
    onTip: (event) => tips.push(event),
    log: {
      info: (message, fields) => logs.push(`${message} ${JSON.stringify(fields ?? {})}`),
      error: (message, fields) => logs.push(`${message} ${JSON.stringify(fields ?? {})}`),
    },
    now: () => 1_700_000_000_000,
    open: (input) => {
      opened += 1;
      current = input;
      return { close: () => input.onClose?.("closed") };
    },
    schedule: (fn, ms) => {
      waits.push(ms);
      pending.push(fn);
      return setTimeout(() => undefined, 60_000);
    },
  });
  return {
    client,
    tips,
    logs,
    waits,
    pending,
    opened: () => opened,
    current: () => current,
  };
}

function tip(id = "msg-1", extra: Record<string, unknown> = {}): RelayEvent {
  return {
    type: "event",
    source: "kofi",
    id,
    eventType: "tip",
    version: "1",
    body: {
      v: 1,
      sourceId: id,
      provider: "kofi",
      displayName: "Ada",
      text: "hello",
      currency: "USD",
      minor: 350,
      display: "3.50 USD",
      test: false,
      email: "ada@example.com",
      ...extra,
    },
  };
}

describe("desktop tip client", () => {
  it("stays closed until actions and the relay are both set", () => {
    const dir = tempDir("cleric-tip-client-");
    const off = harness(dir, { enabled: false });
    off.client.sync();
    expect(off.opened()).toBe(0);
    off.client.stop();

    const bare = harness(dir, { secret: "" });
    bare.client.sync();
    expect(bare.opened()).toBe(0);
    bare.client.stop();
  });

  it("hands one tip to the runner and drops a repeat, a Kick event, and an email", async () => {
    const dir = tempDir("cleric-tip-client-");
    const desk = harness(dir);
    desk.client.sync();
    const socket = desk.current();
    expect(socket).toBeTruthy();
    socket?.onEvent(tip());
    socket?.onEvent(tip());
    socket?.onEvent({ ...tip("kick-1"), source: "kick", eventType: "chat.message.sent", body: { text: "nope" } });
    expect(desk.tips).toHaveLength(1);
    expect(desk.tips[0]).toMatchObject({
      kind: "tip",
      platform: "donation",
      provider: "kofi",
      amount: { minor: 350, currency: "USD", display: "3.50 USD" },
    });
    expect(desk.tips[0]?.actor.displayName).toBe("Ada");
    expect(desk.tips[0]?.text).toBe("hello");
    expect(JSON.stringify(desk.tips)).not.toContain("ada@example.com");
    expect(desk.logs.join(" ")).not.toContain(SECRET);
    expect(fillActionPlaceholders("Thanks {user} {amount} {text}", desk.tips[0]!)).toBe("Thanks Ada 3.50 USD hello");

    await flushDurableWrites();
    const saved = JSON.parse(fs.readFileSync(tipSeenFile(dir), "utf8"));
    expect(saved.seen.map((item: { id: string }) => item.id)).toEqual(["kofi:msg-1"]);
    desk.client.stop();
  });

  it("reconnects with backoff and leaves a newer memory file alone", () => {
    const dir = tempDir("cleric-tip-client-");
    const desk = harness(dir);
    desk.client.sync();
    desk.current()?.onClose?.("closed");
    expect(desk.waits).toEqual([1000]);
    desk.pending[0]?.();
    desk.current()?.onClose?.("closed");
    expect(desk.waits).toEqual([1000, 2000]);
    desk.client.stop();

    fs.writeFileSync(tipSeenFile(dir), JSON.stringify({ version: 9, seen: [{ id: "keep", at: 1 }], secret: "stay" }));
    const again = harness(dir);
    again.client.sync();
    again.current()?.onEvent(tip("msg-2"));
    expect(again.tips).toHaveLength(1);
    const raw = fs.readFileSync(tipSeenFile(dir), "utf8");
    expect(raw).toContain("stay");
    expect(raw).not.toContain("msg-2");
    again.client.stop();
  });

  it("matches a tip rule by minor units", () => {
    const loaded = normalizeActions({
      version: 1,
      enabled: true,
      rules: [{
        id: "thanks",
        name: "Thanks",
        enabled: true,
        kinds: ["tip"],
        currency: "USD",
        minMinor: 300,
        steps: [{ id: "say", type: "chat", text: "Thanks {user}" }],
      }],
    });
    expect(loaded.status).toBe("ready");
    if (loaded.status !== "ready") return;
    const event = {
      v: 1 as const,
      id: "tip:donation:kofi:msg-1",
      sourceId: "msg-1",
      kind: "tip" as const,
      platform: "donation" as const,
      provider: "kofi" as const,
      channel: "",
      at: 1,
      actor: { id: "", login: "", displayName: "Ada" },
      amount: { minor: 350, currency: "USD", display: "3.50 USD" },
      text: "hello",
      title: "",
      count: 1,
      test: false,
      origin: "live" as const,
    };
    expect(considerEvent(loaded.config, event, emptyActionMemory(), emptyQueue(), 1).type).toBe("enqueue");
    const small = { ...event, id: "tip:donation:kofi:msg-2", sourceId: "msg-2", amount: { minor: 200, currency: "USD", display: "2.00 USD" } };
    expect(considerEvent(loaded.config, small, emptyActionMemory(), emptyQueue(), 1).type).toBe("none");
  });
});
