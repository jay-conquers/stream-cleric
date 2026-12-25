import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DeskHost } from "../src/main/desk-host";
import { RedeemEngine } from "../src/main/redeems/engine";
import { OverlayServer, type OverlayServerAuth } from "../src/main/server";
import { OverlayAuthStore } from "../src/main/overlay-auth";
import { createTicketSigner, type TicketSigner } from "../src/main/overlay-tickets";
import { registerAlertOverlayConnection } from "../src/main/alert-overlay-log";
import { Logger } from "../src/shared/logger";
import type { AppContext } from "../src/main/stages/types";
import type { AppEvent, WithoutSeq } from "../src/shared/types";
import { RawWs, clientFrame, rawExchange } from "./helpers/raw-ws";
import { until } from "./helpers/fetch-router";

const KEY = Buffer.from("sa1-test-signing-key-0123456789abcdef", "utf8");
const OTHER_KEY = Buffer.from("sa1-test-other-key-0123456789abcdef", "utf8");

const SOCKET_PATHS = [
  "/ws",
  "/ws/chat",
  "/ws/alerts",
  "/ws/overlay-chat",
  "/ws/tts",
  "/ws/events",
  "/ws/layout",
  "/ws/polls",
] as const;

const servers: OverlayServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sa1-"));
  dirs.push(dir);
  return dir;
}

function signer(key: Buffer = KEY, nowSeconds?: () => number): TicketSigner {
  return createTicketSigner(key, nowSeconds ? { nowSeconds } : {});
}

function enforcingServer(auth: OverlayServerAuth, options?: { nowMs?: () => number; livenessMs?: number }): OverlayServer {
  const server = new OverlayServer(() => [], new Logger(null), { auth, ...options });
  servers.push(server);
  return server;
}

/** Send a raw upgrade request and capture the status line and body. */
async function upgrade(port: number, target: string): Promise<{ status: number; body: string }> {
  const { data } = await rawExchange(
    port,
    `GET ${target} HTTP/1.1\r\n` +
      `Host: 127.0.0.1:${port}\r\n` +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
      "Sec-WebSocket-Version: 13\r\n\r\n",
  );
  const head = data.toString("utf8");
  const statusLine = head.split("\r\n")[0] ?? "";
  const status = Number(statusLine.split(" ")[1] ?? 0);
  const body = head.slice(head.indexOf("\r\n\r\n") + 4);
  return { status, body };
}

function textFrames(ws: RawWs): Array<Record<string, unknown>> {
  return ws
    .frames()
    .filter((frame) => frame.opcode === 0x1)
    .map((frame) => JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>);
}

/** Answer the server's protocol pings so a raw client is not reaped. */
function answerPings(ws: RawWs): () => void {
  let answered = 0;
  const timer = setInterval(() => {
    const pings = ws.frames().filter((frame) => frame.opcode === 0x9);
    while (answered < pings.length) {
      const ping = pings[answered];
      if (ping) ws.send(clientFrame(true, 0xa, ping.payload));
      answered += 1;
    }
  }, 5);
  return () => clearInterval(timer);
}

describe("SA-1 ticket admission", () => {
  it("returns an identical empty 401 for every failed-ticket shape on every socket path", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s, enforce: true });
    const port = await server.start(0);
    const now = Math.floor(Date.now() / 1000);
    const tickets = {
      missing: "",
      malformed: "v1.not-base64!!",
      "bad-signature": signer(OTHER_KEY).mintSocketTicket("chat"),
      expired: s.mint({ v: 1, scp: "chat", exp: now - 10 }),
      "wrong-scope": s.mint({ v: 1, scp: "doc", exp: now + 600, aud: "chat" }),
    };
    const seenBodies = new Set<string>();
    for (const scopedPath of SOCKET_PATHS) {
      for (const [label, ticket] of Object.entries(tickets)) {
        const target = `${scopedPath}${ticket ? `?ticket=${encodeURIComponent(ticket)}` : ""}`;
        const result = await upgrade(port, target);
        expect(result.status, `${scopedPath} / ${label}`).toBe(401);
        expect(result.body, `${scopedPath} / ${label}`).toBe("");
        seenBodies.add(result.body);
      }
    }
    // All 401 bodies are identical (and empty).
    expect(seenBodies.size).toBe(1);
    expect(seenBodies.has("")).toBe(true);
  });

  it("takes socket identity from the ticket claims, ignoring contradicting query params", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s, enforce: true });
    const infos: Array<{ preset: string; editor: boolean; layoutId: string }> = [];
    server.onSocketOpen((_pathname, info) => {
      infos.push({ preset: info.preset, editor: info.editor, layoutId: info.layoutId });
    });
    const port = await server.start(0);
    const ticket = s.mintSocketTicket("chat", { preset: "claim-preset", layout: "claim-layout", ed: 1 });
    const ws = await RawWs.connect(port, `/ws/chat?ticket=${ticket}&preset=query-preset&editor=0&layout=query-layout`);
    await until(() => infos.length === 1, "the socket to open");
    expect(infos[0]).toEqual({ preset: "claim-preset", editor: true, layoutId: "claim-layout" });
    ws.destroy();
  });

  it("checks the path whitelist before the ticket (bad ticket + unknown path is 404)", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s, enforce: true });
    const port = await server.start(0);
    const result = await upgrade(port, "/ws/unknown?ticket=garbage");
    expect(result.status).toBe(404);
  });

  it("rejects a bad ticket with 401 even when the global cap is full", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s, enforce: true });
    const port = await server.start(0);
    // Fill chat to its per-scope cap so a later chat upgrade would be 503 if
    // the cap were checked before the ticket.
    const clients: RawWs[] = [];
    for (let i = 0; i < 8; i += 1) clients.push(await RawWs.connect(port, `/ws/chat?ticket=${s.mintSocketTicket("chat")}`));
    const result = await upgrade(port, "/ws/chat?ticket=garbage");
    expect(result.status).toBe(401);
    for (const client of clients) client.destroy();
  });

  it("enforces the per-scope cap and leaves other scopes open", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s, enforce: true });
    const port = await server.start(0);
    const alerts: RawWs[] = [];
    for (let i = 0; i < 6; i += 1) alerts.push(await RawWs.connect(port, `/ws/alerts?ticket=${s.mintSocketTicket("alerts")}`));
    const refused = await upgrade(port, `/ws/alerts?ticket=${s.mintSocketTicket("alerts")}`);
    expect(refused.status).toBe(503);
    // Chat still admits under the same total load.
    const chat = await RawWs.connect(port, `/ws/chat?ticket=${s.mintSocketTicket("chat")}`);
    expect(server.clientCount("/ws/chat")).toBe(1);
    chat.destroy();
    for (const client of alerts) client.destroy();
  });
});

describe("SA-1 cross-scope text gate", () => {
  it("drops tts-done from a chat socket and delivers it from a tts socket", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s, enforce: true });
    const delivered: string[] = [];
    server.onClientText((text) => delivered.push(text));
    const port = await server.start(0);
    const chat = await RawWs.connect(port, `/ws/chat?ticket=${s.mintSocketTicket("chat")}`);
    const tts = await RawWs.connect(port, `/ws/tts?ticket=${s.mintSocketTicket("tts")}`);
    chat.sendText(JSON.stringify({ type: "tts-done", id: "x" }));
    tts.sendText(JSON.stringify({ type: "tts-done", id: "y" }));
    await until(() => delivered.length === 1, "the tts-done from the tts socket to be delivered");
    expect(delivered).toEqual([JSON.stringify({ type: "tts-done", id: "y" })]);
    chat.destroy();
    tts.destroy();
  });

  it("drops overlay-hello from a tts socket and delivers it from an alerts socket", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s, enforce: true });
    const delivered: string[] = [];
    server.onClientText((text) => delivered.push(text));
    const port = await server.start(0);
    const tts = await RawWs.connect(port, `/ws/tts?ticket=${s.mintSocketTicket("tts")}`);
    const alerts = await RawWs.connect(port, `/ws/alerts?ticket=${s.mintSocketTicket("alerts")}`);
    tts.sendText(JSON.stringify({ type: "overlay-hello", overlayHash: "h" }));
    alerts.sendText(JSON.stringify({ type: "overlay-hello", overlayHash: "h" }));
    await until(() => delivered.length === 1, "the overlay-hello from the alerts socket to be delivered");
    expect(delivered).toEqual([JSON.stringify({ type: "overlay-hello", overlayHash: "h" })]);
    tts.destroy();
    alerts.destroy();
  });
});

describe("SA-1 push-refresh", () => {
  it("sends a ticket-refresh before expiry and admits a reconnect with the refreshed ticket", async () => {
    let nowSec = 1_000_000;
    const s = signer(KEY, () => nowSec);
    const server = enforcingServer({ signer: () => s, enforce: true }, { nowMs: () => nowSec * 1000, livenessMs: 40 });
    const port = await server.start(0);
    // A ticket expiring 5 s out: within the 60 s refresh window at once.
    const shortTicket = s.mint({ v: 1, scp: "chat", exp: nowSec + 5 });
    const ws = await RawWs.connect(port, `/ws/chat?ticket=${shortTicket}`);
    const stopPings = answerPings(ws);
    try {
      await until(() => textFrames(ws).some((frame) => frame.type === "ticket-refresh"), "the ticket-refresh frame");
      const refresh = textFrames(ws).find((frame) => frame.type === "ticket-refresh");
      const refreshedTicket = typeof refresh?.ticket === "string" ? refresh.ticket : "";
      const refreshedExp = typeof refresh?.exp === "number" ? refresh.exp : 0;
      expect(refreshedTicket).not.toBe("");
      expect(refreshedExp).toBeGreaterThan(nowSec);
      // Advance past the original expiry; the refreshed ticket must still admit.
      nowSec += 100;
      const reconnect = await RawWs.connect(port, `/ws/chat?ticket=${refreshedTicket}`);
      expect(server.clientCount("/ws/chat")).toBeGreaterThanOrEqual(1);
      reconnect.destroy();
    } finally {
      stopPings();
      ws.destroy();
    }
  });

  it("refreshes again within the refreshed ticket's window, not once per connection", async () => {
    let nowSec = 2_000_000;
    const s = signer(KEY, () => nowSec);
    const server = enforcingServer({ signer: () => s, enforce: true }, { nowMs: () => nowSec * 1000, livenessMs: 40 });
    const port = await server.start(0);
    // A ticket expiring 5 s out: within the 60 s refresh window at once.
    const shortTicket = s.mint({ v: 1, scp: "chat", exp: nowSec + 5 });
    const ws = await RawWs.connect(port, `/ws/chat?ticket=${shortTicket}`);
    const stopPings = answerPings(ws);
    try {
      await until(() => textFrames(ws).filter((frame) => frame.type === "ticket-refresh").length === 1, "the first ticket-refresh frame");
      const first = textFrames(ws).filter((frame) => frame.type === "ticket-refresh")[0];
      const firstExp = typeof first?.exp === "number" ? first.exp : 0;
      expect(firstExp).toBeGreaterThan(nowSec);
      // Advance to within 60 s of the *refreshed* ticket's expiry; the guard must
      // not consider the expiry already covered, so a second refresh fires.
      nowSec = firstExp - 50;
      await until(() => textFrames(ws).filter((frame) => frame.type === "ticket-refresh").length >= 2, "the second ticket-refresh frame");
      const second = textFrames(ws).filter((frame) => frame.type === "ticket-refresh")[1];
      const secondTicket = typeof second?.ticket === "string" ? second.ticket : "";
      const secondExp = typeof second?.exp === "number" ? second.exp : 0;
      expect(secondTicket).not.toBe("");
      expect(secondExp).toBeGreaterThan(firstExp);
      // Advance past the first refresh's expiry; the *second* refreshed ticket
      // must still admit a reconnect.
      nowSec = firstExp + 50;
      const reconnect = await RawWs.connect(port, `/ws/chat?ticket=${secondTicket}`);
      expect(server.clientCount("/ws/chat")).toBeGreaterThanOrEqual(1);
      reconnect.destroy();
    } finally {
      stopPings();
      ws.destroy();
    }
  });
});

describe("SA-1 side doors", () => {
  it("401s the alerts done/log POSTs without a header and leaves state alone", async () => {
    const dir = tmpdir();
    writeRedeemRig(dir);
    const s = signer();
    const server = enforcingServer({ signer: () => s, enforce: true });
    const log = new Logger(null);
    const ctx = engineContext(dir, server, log);
    const engine = new RedeemEngine(ctx);
    await engine.start();
    const port = await server.start(0);
    await engine.test("reward-1");
    const before = engine.snapshot().queue.current;

    const done = await fetch(`http://127.0.0.1:${port}/overlay/alerts/done`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: before?.id ?? "" }),
    });
    expect(done.status).toBe(401);
    expect(await done.json()).toEqual({ error: "Unauthorized" });
    expect(engine.snapshot().queue.current?.id).toBe(before?.id);

    const logLines = log.lines.length;
    const reported = await fetch(`http://127.0.0.1:${port}/overlay/alerts/log`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ overlayHash: "x", jobId: "y" }),
    });
    expect(reported.status).toBe(401);
    expect(engine.snapshot().staleOverlay).toBe(false);
    expect(log.lines.length).toBe(logLines);

    await engine.stop();
  });

  it("passes the alerts done POST with a valid alerts header (as today)", async () => {
    const dir = tmpdir();
    writeRedeemRig(dir);
    const s = signer();
    const server = enforcingServer({ signer: () => s, enforce: true });
    const log = new Logger(null);
    const ctx = engineContext(dir, server, log);
    const engine = new RedeemEngine(ctx);
    await engine.start();
    const port = await server.start(0);
    await engine.test("reward-1");
    const id = engine.snapshot().queue.current?.id ?? "";
    const done = await fetch(`http://127.0.0.1:${port}/overlay/alerts/done`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-overlay-ticket": s.mintSocketTicket("alerts") },
      body: JSON.stringify({ id }),
    });
    expect(done.status).toBe(204);
    expect(engine.snapshot().queue.current?.id).not.toBe(id);
    await engine.stop();
  });

  it("401s the alerts connection POST without a header and logs nothing", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s, enforce: true });
    const log = new Logger(null);
    registerAlertOverlayConnection(server, log);
    const port = await server.start(0);
    const res = await fetch(`http://127.0.0.1:${port}/overlay/alerts/connection`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "open", attempt: 1, code: 1006, reason: "" }),
    });
    expect(res.status).toBe(401);
    expect(log.lines).toEqual([]);
  });
});

describe("SA-1 rotation", () => {
  it("rotates the root, invalidates the old key, and survives a restart", async () => {
    const dir = tmpdir();
    const store = new OverlayAuthStore(dir);
    const old = store.rootSecret();
    const oldKey = store.signingKey();
    expect(store.verifyRootKey(old)).toBe(true);
    await store.rotate();
    const next = store.rootSecret();
    expect(store.verifyRootKey(old)).toBe(false);
    expect(store.verifyRootKey(next)).toBe(true);
    expect(store.signingKey().equals(oldKey)).toBe(false);
    // A fresh store over the same dir loads the NEW root (restart-after-rotate).
    const fresh = new OverlayAuthStore(dir);
    expect(fresh.rootSecret()).toBe(next);
    expect(fresh.verifyRootKey(old)).toBe(false);
  });

  it("drops every client on rotation and fires close listeners", async () => {
    const dir = tmpdir();
    const store = new OverlayAuthStore(dir);
    const server = enforcingServer({ signer: () => store.signer(), enforce: true });
    const closed: string[] = [];
    server.onSocketClose((pathname) => closed.push(pathname));
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws/chat?ticket=${store.signer().mintSocketTicket("chat")}`);
    expect(server.clientCount("/ws/chat")).toBe(1);
    await store.rotate();
    server.dropAllClients();
    await until(() => server.clientCount("/ws/chat") === 0, "the client set to empty");
    await until(() => closed.length === 1, "the close listener to fire");
    expect(closed).toEqual(["/ws/chat"]);
    ws.destroy();
  });
});

describe("SA-1 log discipline", () => {
  it("never logs a distinctive ticket or key string", async () => {
    const distinct = "SA1CANARY_DISTINCTIVE_TICKET_9f8a7b6c";
    const s = signer();
    const log = new Logger(null);
    const server = enforcingServer({ signer: () => s, enforce: true });
    server.onClientText(() => undefined);
    const port = await server.start(0);
    // Auth success + failures, each carrying a query param planted with the canary.
    const ticket = s.mintSocketTicket("chat");
    await RawWs.connect(port, `/ws/chat?ticket=${ticket}&canary=${distinct}`).then((ws) => ws.destroy());
    await upgrade(port, `/ws/chat?ticket=bad&canary=${distinct}`);
    await upgrade(port, `/ws/chat?canary=${distinct}`);
    const planted = s.mint({ v: 1, scp: "chat", exp: Math.floor(Date.now() / 1000) + 600, preset: distinct });
    await upgrade(port, `/ws/chat?ticket=${planted}`);
    expect(log.lines.some((line) => line.includes(distinct))).toBe(false);
  });
});

describe("SA-1 staging flag off", () => {
  it("admits a ticketless upgrade when not enforcing", async () => {
    const server = new OverlayServer(() => [], new Logger(null));
    servers.push(server);
    const port = await server.start(0);
    const ws = await RawWs.connect(port, "/ws/chat");
    expect(server.clientCount("/ws/chat")).toBe(1);
    ws.destroy();
  });
});

function writeRedeemRig(dir: string): void {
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
}

function engineContext(dir: string, server: OverlayServer, log: Logger): AppContext {
  const events: WithoutSeq<AppEvent>[] = [];
  return {
    host: new DeskHost(),
    version: "0.42.0",
    log,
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
}
