import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DeskHost } from "../src/main/desk-host";
import { RedeemEngine } from "../src/main/redeems/engine";
import { RuntimeCore } from "../src/main/runtime-core";
import { BuiltinSpeech } from "../src/main/tts/builtin";
import { Logger } from "../src/shared/logger";
import { OverlayServer } from "../src/main/server";
import type { Scope } from "../src/main/overlay-tickets";
import type { AppContext } from "../src/main/stages/types";
import { PresentationLock } from "../src/shared/presentation-lock";
import type { AppEvent, ChatMessage, Platform, WithoutSeq } from "../src/shared/types";
import { RawWs, clientFrame } from "./helpers/raw-ws";
import { flushDurableWrites } from "../src/shared/durable-write";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

const servers: OverlayServer[] = [];
const engines: RedeemEngine[] = [];
const dirs: string[] = [];

afterEach(async () => {
  while (engines.length > 0) await engines.pop()?.stop();
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  // No persist may be in flight when the dirs are deleted below: the RuntimeCore
  // constructor's OverlayAuthStore fires a durable write that, under a slow fs
  // (coverage), can still be mid-rename when rmSync removes the dir. Flush first
  // so a genuine write failure surfaces loudly instead of as an ENOENT chmod.
  await flushDurableWrites();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface WireFrame {
  type?: string;
  messages?: Array<Record<string, unknown>>;
  message?: Record<string, unknown>;
  id?: string;
  username?: string;
  platform?: string;
}

function wire(ws: RawWs): WireFrame[] {
  return ws
    .frames()
    .filter((frame) => frame.opcode === 0x1)
    .map((frame) => JSON.parse(frame.payload.toString("utf8")) as WireFrame);
}

function chatMessage(index: number, over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: `m${index}`,
    platform: "twitch",
    channel: "examplechannel",
    username: "ace-login",
    displayName: "Ace",
    authorId: "author-123",
    color: "#ffffff",
    badges: [{ kind: "sub", label: "Sub" }],
    segments: [{ type: "text", text: `line ${index}` }],
    plainText: `line ${index}`,
    timestamp: 1_700_000_000_000 + index,
    kind: "chat",
    ...over,
  };
}

describe("#627 snapshot frame redaction", () => {
  it("serializes the last 200 chronological lines in the redacted shape", async () => {
    const messages = [
      ...Array.from({ length: 205 }, (_, index) => chatMessage(index)),
      chatMessage(999, { deskOnly: true, plainText: "desk only line" }),
      chatMessage(998, { deleted: true, plainText: "deleted line" }),
    ];
    const server = new OverlayServer(() => messages, new Logger(null), { auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    try {
      const snapshot = () => wire(ws).find((frame) => frame.type === "snapshot");
      await ws.until(() => snapshot() !== undefined, 4000);
      const frame = snapshot();
      const text = JSON.stringify(frame);
      expect(text).not.toContain("desk only line");
      expect(text).not.toContain("deleted line");
      expect(text).not.toContain("authorId");
      expect(text).not.toContain("author-123");
      expect(text).not.toContain("username");
      expect(text).not.toContain("ace-login");
      expect(text).not.toContain("plainText");
      expect(text).not.toContain("segments");
      expect(text).not.toContain("badges");
      expect(text).not.toContain("examplechannel");

      const rows = frame?.messages ?? [];
      expect(rows).toHaveLength(200);
      expect(rows[0]).toEqual({
        id: "m5",
        platform: "twitch",
        displayName: "Ace",
        text: "line 5",
        timestamp: 1_700_000_000_005,
      });
      expect(rows.at(-1)?.id).toBe("m204");
      expect(Object.keys(rows[0] ?? {}).sort()).toEqual(["displayName", "id", "platform", "text", "timestamp"]);
    } finally {
      ws.destroy();
    }
  });
});

class ChatProbe extends RuntimeCore {
  get overlay(): OverlayServer {
    return this.server;
  }

  feed(message: ChatMessage): void {
    this.bus.push(message);
  }

  remove(id: string): void {
    this.bus.delete(id);
  }

  clear(platform: Platform, username: string): void {
    this.bus.clearUser(platform, username);
  }

  ticket(scope: Scope): string {
    return this.overlayAuth.signer().mintSocketTicket(scope);
  }
}

describe("#627 live chat redaction and audience", () => {
  it("redacts chat and keeps chat/delete/clear on the /ws aliases only", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-fw6-runtime-"));
    dirs.push(dir);
    const runtime = new ChatProbe({ dir, version: "0.40.0" });
    const server = runtime.overlay;
    servers.push(server);
    const port = await server.start(0);
    const events: AppEvent[] = [];
    runtime.attachSender((event) => events.push(event));

    const ws = await RawWs.connect(port, `/ws?ticket=${encodeURIComponent(runtime.ticket("chat"))}`);
    const alias = await RawWs.connect(port, `/ws/chat?ticket=${encodeURIComponent(runtime.ticket("chat"))}`);
    const polls = await RawWs.connect(port, `/ws/polls?ticket=${encodeURIComponent(runtime.ticket("polls"))}`);
    try {
      runtime.feed(chatMessage(1));
      runtime.feed(chatMessage(2, { id: "m2", username: "bob-login", displayName: "Bob", authorId: "author-bob", plainText: "line 2" }));
      runtime.feed(chatMessage(3, { id: "m3", username: "carol-login", displayName: "Carol", authorId: "author-carol", plainText: "line 3" }));

      const chats = () => wire(ws).filter((frame) => frame.type === "chat");
      await until(() => chats().length === 3, 4000, "three live chat frames");
      for (const socket of [ws, alias]) {
        const rows = wire(socket).filter((frame) => frame.type === "chat");
        expect(rows.map((frame) => frame.message?.id)).toEqual(["m1", "m2", "m3"]);
        expect(rows[0]?.message).toEqual({
          id: "m1",
          platform: "twitch",
          displayName: "Ace",
          text: "line 1",
          timestamp: 1_700_000_000_001,
        });
        expect(JSON.stringify(rows)).not.toContain("authorId");
        expect(JSON.stringify(rows)).not.toContain("author-123");
        expect(JSON.stringify(rows)).not.toContain("username");
        expect(JSON.stringify(rows)).not.toContain("ace-login");
        expect(JSON.stringify(rows)).not.toContain("plainText");
      }
      expect(wire(polls).filter((frame) => frame.type === "chat")).toEqual([]);

      runtime.remove("m2");
      runtime.clear("twitch", "carol-login");
      for (const socket of [ws, alias]) {
        await until(
          () =>
            wire(socket).some((frame) => frame.type === "chat-delete" && frame.id === "m2") &&
            wire(socket).some((frame) => frame.type === "chat-clear" && frame.username === "carol-login"),
          4000,
          "chat-delete and chat-clear on a chat alias",
        );
      }
      expect(wire(polls).filter((frame) => ["chat", "chat-delete", "chat-clear"].includes(frame.type ?? ""))).toEqual([]);

      // The desk/renderer event path still carries the full ChatMessage.
      const deskChat = events.find((event) => event.type === "chat" && (event as { message?: ChatMessage }).message?.id === "m1");
      expect((deskChat as { message?: ChatMessage } | undefined)?.message).toMatchObject({
        id: "m1",
        authorId: "author-123",
        username: "ace-login",
        plainText: "line 1",
      });
      expect(events.some((event) => event.type === "chat-delete" && (event as { id?: string }).id === "m2")).toBe(true);
      expect(
        events.some(
          (event) => event.type === "chat-clear" && (event as { username?: string }).username === "carol-login",
        ),
      ).toBe(true);
    } finally {
      ws.destroy();
      alias.destroy();
      polls.destroy();
    }
  });
});

describe("#629 TTS done-signal id matching", () => {
  it("an empty or mismatched id leaves the line speaking and the lock held", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-fw6-tts-"));
    dirs.push(dir);
    const lock = new PresentationLock();
    const speech = new BuiltinSpeech(
      dir,
      {
        broadcast() {},
        overlayCount: () => 1,
        holdWav() {},
        playLocal() {},
        audioPath: () => "/overlay/tts-audio/1",
      },
      () => 1,
      null,
      async () => ({ wav: Buffer.alloc(44), engine: "espeak" }),
      lock,
    );
    expect(speech.offer({ platform: "test", user: "viewer", text: "hello", exempt: true }).ok).toBe(true);
    await until(() => speech.queue.speaking() !== null && lock.holder() === "speech", 4000, "the speaking line and lock");
    const id = speech.queue.speaking()?.id ?? "";
    expect(id).not.toBe("");

    speech.done("");
    expect(speech.queue.speaking()?.id).toBe(id);
    expect(lock.holder()).toBe("speech");

    speech.done("some-other-line");
    expect(speech.queue.speaking()?.id).toBe(id);
    expect(lock.holder()).toBe("speech");

    speech.done(id);
    await until(() => speech.queue.speaking() === null && lock.holder() === null, 4000, "the matching id to release");
  });
});

interface RedeemRig {
  dir: string;
  engine: RedeemEngine;
  server: OverlayServer;
  port: number;
}

async function openRedeemRig(): Promise<RedeemRig> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-fw6-redeem-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, "tone.wav"), "RIFF....WAVE");
  fs.writeFileSync(
    path.join(dir, "redeems.json"),
    JSON.stringify({
      soundFolder: dir,
      mappings: [{
        rewardId: "reward-1",
        title: "Hydrate",
        action: "sound",
        filePath: path.join(dir, "tone.wav"),
        volume: 100,
        maxDurationMs: null,
        enabled: true,
      }],
    }),
  );
  const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
  servers.push(server);
  const events: WithoutSeq<AppEvent>[] = [];
  const ctx = {
    host: new DeskHost(),
    version: "0.40.0",
    log: new Logger(null),
    settings: {
      file: path.join(dir, "settings.json"),
      load: () => ({
        platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false },
        twitchChannel: "examplechannel",
      }),
    },
    auth: {
      state: () => ({ loggedIn: false, userId: "", login: "", scopes: [], missingScopes: [] }),
      addListener: () => () => {},
    },
    helix: {},
    server,
    emit: (event: WithoutSeq<AppEvent>) => {
      events.push(event);
    },
  } as unknown as AppContext;
  const engine = new RedeemEngine(ctx);
  engines.push(engine);
  await engine.start();
  const port = await server.start(0);
  return { dir, engine, server, port };
}

async function postDone(port: number, body: unknown): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${port}/overlay/alerts/done`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-overlay-ticket": authSigner.mintSocketTicket("alerts") },
    body: JSON.stringify(body),
  });
  await res.arrayBuffer();
  return res.status;
}

describe("#629 alerts done-signal pin", () => {
  it("leaves the current job alone for empty, wrong, and pending ids, and finishes it for the real id", async () => {
    const { engine, port } = await openRedeemRig();
    await engine.test("reward-1");
    await engine.test("reward-1");
    const first = engine.snapshot().queue.current;
    const pending = engine.snapshot().queue.pending[0];
    expect(first).not.toBeNull();
    expect(pending).toBeTruthy();

    expect(await postDone(port, {})).toBe(204);
    expect(await postDone(port, { id: "not-the-current-job" })).toBe(204);
    expect(await postDone(port, { id: pending?.id ?? "" })).toBe(204);
    expect(engine.snapshot().queue.current?.id).toBe(first?.id);

    expect(await postDone(port, { id: first?.id ?? "" })).toBe(204);
    expect(engine.snapshot().queue.current?.id).toBe(pending?.id);
  });
});

describe("#629 stale-overlay latch", () => {
  it("clears on a matching overlay-hello after a stale hash latched it", async () => {
    const { engine, port } = await openRedeemRig();
    const hash = engine.snapshot().overlayHash;
    expect(hash).not.toBe("");
    const ws = await RawWs.connect(port, `/ws/alerts?ticket=${authSigner.mintSocketTicket("alerts")}`);
    try {
      ws.sendText(JSON.stringify({ type: "overlay-hello", overlayHash: "stale-overlay-hash" }));
      await until(() => engine.snapshot().staleOverlay === true, 4000, "the stale latch to set");
      ws.sendText(JSON.stringify({ type: "overlay-hello", overlayHash: hash }));
      await until(() => engine.snapshot().staleOverlay === false, 4000, "the stale latch to clear");
    } finally {
      ws.destroy();
    }
  });
});

describe("#630 protocol liveness", () => {
  it("reaps non-ponging clients, frees the scope cap, and lets a fresh client connect", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { livenessMs: 1000, auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const clients: RawWs[] = [];
    // The chat scope cap is 8; a 9th ticket-bearing client is refused with 503.
    for (let index = 0; index < 8; index += 1) clients.push(await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`));
    expect(server.clientCount("/ws")).toBe(8);
    await expect(RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`)).rejects.toThrow(/503/);
    await until(() => server.clientCount("/ws") === 0, 6000, "the non-ponging clients to be reaped");
    const fresh = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    expect(server.clientCount("/ws")).toBe(1);
    fresh.destroy();
    for (const client of clients) client.destroy();
  });

  it("keeps a client that answers protocol pings", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { livenessMs: 60, auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws/alerts?ticket=${authSigner.mintSocketTicket("alerts")}`);
    let answered = 0;
    const timer = setInterval(() => {
      const pings = ws.frames().filter((frame) => frame.opcode === 0x9);
      while (answered < pings.length) {
        const ping = pings[answered];
        if (ping) ws.send(clientFrame(true, 0xa, ping.payload));
        answered += 1;
      }
    }, 5);
    try {
      await delay(400);
      expect(answered).toBeGreaterThan(1);
      expect(server.clientCount("/ws/alerts")).toBe(1);
    } finally {
      clearInterval(timer);
      ws.destroy();
    }
  });
});

async function until(check: () => boolean, ms = 4000, label = "the condition"): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${label}`);
    await delay(15);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
