import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { DeskHost } from "../src/main/desk-host";
import { RedeemEngine } from "../src/main/redeems/engine";
import { OverlayServer, type OverlayServerAuth } from "../src/main/server";
import { OverlayAuthStore } from "../src/main/overlay-auth";
import { createTicketSigner, SOCKET_SESSION_CAP_S, SOCKET_TICKET_TTL_S, type TicketSigner } from "../src/main/overlay-tickets";
import { registerAlertOverlayConnection } from "../src/main/alert-overlay-log";
import { ShoutoutClips } from "../src/main/shoutout-clips";
import { setDurablePerformer, flushDurableWrites } from "../src/shared/durable-write";
import { Logger } from "../src/shared/logger";
import type { AppContext } from "../src/main/stages/types";
import type { AppEvent, WithoutSeq } from "../src/shared/types";
import { RawWs, clientFrame, rawExchange } from "./helpers/raw-ws";
import { until } from "./helpers/fetch-router";
import { expectPrivateMode } from "./expect-mode";
import { testAuth } from "./helpers/overlay-auth";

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
  setDurablePerformer(null);
});

function tmpdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sa1-"));
  dirs.push(dir);
  return dir;
}

function signer(key: Buffer = KEY, nowSeconds?: () => number): TicketSigner {
  return createTicketSigner(key, nowSeconds ? { nowSeconds } : {});
}

/** Sign a raw JSON payload text into a token, so tests can mint malformed claims. */
function rawToken(payloadText: string, key: Buffer = KEY): string {
  const payload = Buffer.from(payloadText, "utf8").toString("base64url");
  const sig = createHmac("sha256", key).update(`v1.${payload}`).digest("base64url");
  return `v1.${payload}.${sig}`;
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
    const server = enforcingServer({ signer: () => s });
    const port = await server.start(0);
    const now = Math.floor(Date.now() / 1000);
    const tickets = {
      missing: "",
      malformed: "v1.not-base64!!",
      "bad-signature": signer(OTHER_KEY).mintSocketTicket("chat"),
      expired: rawToken(JSON.stringify({ v: 1, scp: "chat", exp: now - 10 })),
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
    const server = enforcingServer({ signer: () => s });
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
    const server = enforcingServer({ signer: () => s });
    const port = await server.start(0);
    const result = await upgrade(port, "/ws/unknown?ticket=garbage");
    expect(result.status).toBe(404);
  });

  it("rejects a bad ticket with 401 even when the global cap is full", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s });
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
    const server = enforcingServer({ signer: () => s });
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
    const server = enforcingServer({ signer: () => s });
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
    const server = enforcingServer({ signer: () => s });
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
    const server = enforcingServer({ signer: () => s }, { nowMs: () => nowSec * 1000, livenessMs: 40 });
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
    const server = enforcingServer({ signer: () => s }, { nowMs: () => nowSec * 1000, livenessMs: 40 });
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

describe("SA-1 session cap (#778)", () => {
  it("pins the absolute session cap at 24 hours (Jay's ruling, not the old 12-hour bound)", () => {
    // The ruled bound is encoded as a literal, not the code's constant, so the
    // test fails against the pre-ruling 12-hour cap (43_200) and passes at 24 h.
    expect(SOCKET_SESSION_CAP_S).toBe(24 * 60 * 60);
    expect(SOCKET_SESSION_CAP_S).toBe(86_400);
  });

  it("stamps a fresh socket mint with a session origin of now", () => {
    let nowSec = 1_000_000;
    const s = signer(KEY, () => nowSec);
    const claims = s.verify(s.mintSocketTicket("chat"));
    expect(claims?.orig).toBe(nowSec);
  });

  it("carries an existing origin through a refresh mint unchanged", () => {
    let nowSec = 1_000_000;
    const s = signer(KEY, () => nowSec);
    const origin = s.verify(s.mintSocketTicket("chat"))?.orig;
    expect(origin).toBe(1_000_000);
    nowSec = 1_000_600; // a later refresh
    const refreshed = s.verify(s.mintSocketTicket("chat", { preset: "p-1" }, origin));
    expect(refreshed?.orig).toBe(1_000_000); // unchanged, not 1_000_600
    expect(refreshed?.exp).toBe(1_001_200);
  });

  it("treats a malformed origin as absent rather than failing the ticket", () => {
    const s = signer();
    const now = Math.floor(Date.now() / 1000);
    const malformed: Array<[string, unknown]> = [
      ["a string", "123"],
      ["negative", -5],
      ["far future", now + 10_000],
    ];
    for (const [label, orig] of malformed) {
      const token = rawToken(JSON.stringify({ v: 1, scp: "chat", exp: now + 600, orig }), KEY);
      const claims = s.verify(token);
      expect(claims, label).not.toBeNull();
      expect(claims?.orig, label).toBeUndefined();
    }
    // A valid origin round-trips.
    const ok = rawToken(JSON.stringify({ v: 1, scp: "chat", exp: now + 600, orig: now }), KEY);
    expect(s.verify(ok)?.orig).toBe(now);
  });

  it("refuses to refresh a session at the absolute cap", async () => {
    let nowSec = 9_000_000;
    const s = signer(KEY, () => nowSec);
    const server = enforcingServer({ signer: () => s }, { nowMs: () => nowSec * 1000, livenessMs: 40 });
    const port = await server.start(0);
    // A ticket expiring within the refresh window, but whose signed origin is
    // already exactly the cap ago: the refresh must be refused.
    const origin = nowSec - SOCKET_SESSION_CAP_S;
    const ticket = s.mint({ v: 1, scp: "chat", exp: nowSec + 5, orig: origin });
    const ws = await RawWs.connect(port, `/ws/chat?ticket=${ticket}`);
    const stopPings = answerPings(ws);
    try {
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(textFrames(ws).filter((frame) => frame.type === "ticket-refresh")).toEqual([]);
    } finally {
      stopPings();
      ws.destroy();
    }
  });

  it("refreshes a session just before the cap and preserves its origin", async () => {
    let nowSec = 9_000_000;
    const s = signer(KEY, () => nowSec);
    const server = enforcingServer({ signer: () => s }, { nowMs: () => nowSec * 1000, livenessMs: 40 });
    const port = await server.start(0);
    const origin = nowSec - SOCKET_SESSION_CAP_S + 30;
    const ticket = s.mint({ v: 1, scp: "chat", exp: nowSec + 5, orig: origin });
    const ws = await RawWs.connect(port, `/ws/chat?ticket=${ticket}`);
    const stopPings = answerPings(ws);
    try {
      await until(() => textFrames(ws).some((frame) => frame.type === "ticket-refresh"), "the pre-cap refresh");
      const refresh = textFrames(ws).find((frame) => frame.type === "ticket-refresh");
      const refreshed = typeof refresh?.ticket === "string" ? s.verify(refresh.ticket) : null;
      expect(refreshed?.orig).toBe(origin);
    } finally {
      stopPings();
      ws.destroy();
    }
  });

  it("anchors a legacy ticket's origin at exp − TTL on refresh", async () => {
    let nowSec = 7_000_000;
    const s = signer(KEY, () => nowSec);
    const server = enforcingServer({ signer: () => s }, { nowMs: () => nowSec * 1000, livenessMs: 40 });
    const port = await server.start(0);
    const mintAt = nowSec;
    const legacy = s.mint({ v: 1, scp: "chat", exp: mintAt + SOCKET_TICKET_TTL_S }); // no `orig`
    const ws = await RawWs.connect(port, `/ws/chat?ticket=${legacy}`);
    const stopPings = answerPings(ws);
    try {
      nowSec = mintAt + SOCKET_TICKET_TTL_S - 30; // within the 60 s refresh window
      await until(() => textFrames(ws).some((frame) => frame.type === "ticket-refresh"), "the refresh");
      const refresh = textFrames(ws).find((frame) => frame.type === "ticket-refresh");
      const refreshed = typeof refresh?.ticket === "string" ? s.verify(refresh.ticket) : null;
      expect(refreshed?.orig).toBe(mintAt); // inferred first mint: exp − TTL
    } finally {
      stopPings();
      ws.destroy();
    }
  });
});

describe("SA-1 side doors", () => {
  it("401s the alerts done/log POSTs without a header and leaves state alone", async () => {    const dir = tmpdir();
    writeRedeemRig(dir);
    const s = signer();
    const server = enforcingServer({ signer: () => s });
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
    const server = enforcingServer({ signer: () => s });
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
    const server = enforcingServer({ signer: () => s });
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
    const server = enforcingServer({ signer: () => store.signer() });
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
    const server = enforcingServer({ signer: () => s });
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

describe("SA-1 auth always wired (#884)", () => {
  it("refuses a ticketless upgrade — there is no unwired server", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    servers.push(server);
    const port = await server.start(0);
    const result = await upgrade(port, "/ws/chat");
    expect(result.status).toBe(401);
    expect(server.clientCount("/ws/chat")).toBe(0);
  });
});

describe("SA-1 secret file permissions (#847)", () => {
  it("tightens a loose overlay-auth.json to 0o600 on load and keeps its secret", () => {
    const dir = tmpdir();
    const secret = "A".repeat(43); // a valid 43-char base64url root secret
    const file = path.join(dir, "overlay-auth.json");
    fs.writeFileSync(file, JSON.stringify({ version: 1, secret }), { mode: 0o644 });
    const store = new OverlayAuthStore(dir);
    expectPrivateMode(file, 0o600);
    expect(store.rootSecret()).toBe(secret);
  });
});

describe("SA-1 rotation write queue", () => {
  it("fails closed on a write error, then the next rotate succeeds and persists", async () => {
    const dir = tmpdir();
    const store = new OverlayAuthStore(dir);
    await store.rotate(); // settle the initial persist plus one clean rotation
    const before = store.rootSecret();
    const beforeKey = store.signingKey();

    setDurablePerformer(() => Promise.reject(new Error("disk full")));
    await expect(store.rotate()).rejects.toThrow("disk full");
    // Fail-closed: the in-memory secret and signing key are unchanged.
    expect(store.rootSecret()).toBe(before);
    expect(store.signingKey().equals(beforeKey)).toBe(true);

    setDurablePerformer(null);
    await store.rotate();
    const after = store.rootSecret();
    expect(after).not.toBe(before);
    // A fresh store over the same dir loads the rotated root.
    expect(new OverlayAuthStore(dir).rootSecret()).toBe(after);
  });

  it("recovers a failed initial persist on the next rotation, with a secret-free warning", async () => {
    const dir = tmpdir();
    const log = new Logger(null);
    setDurablePerformer(() => Promise.reject(new Error("no disk")));
    const store = new OverlayAuthStore(dir, log);
    const before = store.rootSecret();
    await until(() => log.lines.some((line) => line.includes("could not be persisted")), "the initial-persist warning");
    // The warning carries no secret material.
    expect(log.lines.some((line) => line.includes(before))).toBe(false);

    setDurablePerformer(null);
    await store.rotate();
    const after = store.rootSecret();
    expect(after).not.toBe(before);
    expect(new OverlayAuthStore(dir).rootSecret()).toBe(after);
  });

  it("serializes concurrent rotates so both resolve and the last writer wins", async () => {
    const dir = tmpdir();
    const store = new OverlayAuthStore(dir);
    await store.rotate(); // settle the initial persist
    const written: string[] = [];
    setDurablePerformer(async (request) => {
      written.push(request.data.toString("utf8"));
    });
    await Promise.all([store.rotate(), store.rotate()]);
    const lastSecret = (JSON.parse(written[written.length - 1] ?? "{}") as { secret?: string }).secret;
    expect(written.length).toBe(2);
    expect(lastSecret).toBeDefined();
    // Final root is the second (last-queued) rotation's secret.
    expect(store.rootSecret()).toBe(lastSecret);
  });
});

describe("SA-1 canonical ticket encoding", () => {
  it("rejects padded, whitespace-bearing, and standard-alphabet signatures", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s });
    const port = await server.start(0);
    const now = Math.floor(Date.now() / 1000);
    const ticket = s.mint({ v: 1, scp: "chat", exp: now + 600 });
    const [ver, payload, sig] = ticket.split(".");

    const rejected = [
      `${ver}.${payload}.${sig}=`,
      `${ver}.${payload}.${sig}==`,
      `${ver}.${payload}.${sig} `,
      `${ver}.${payload}. ${sig}`,
    ];
    for (const bad of rejected) {
      const result = await upgrade(port, `/ws/chat?ticket=${encodeURIComponent(bad)}`);
      expect(result.status, bad).toBe(401);
    }

    // A standard-alphabet (base64) rendering of the same signature decodes to the
    // same bytes but is not the canonical base64url form, so it is rejected.
    let standard = "";
    for (let i = 0; i < 40 && !standard; i += 1) {
      const t = s.mint({ v: 1, scp: "chat", exp: now + 600 + i });
      const candidate = (t.split(".")[2] ?? "").replace(/-/g, "+").replace(/_/g, "/");
      if (candidate !== (t.split(".")[2] ?? "")) standard = `${t.split(".")[0]}.${t.split(".")[1]}.${candidate}`;
    }
    expect(standard).not.toBe("");
    const stdResult = await upgrade(port, `/ws/chat?ticket=${encodeURIComponent(standard)}`);
    expect(stdResult.status).toBe(401);
  });

  it("rejects a token longer than 1024 chars before any HMAC work", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s });
    const port = await server.start(0);
    // Well-shaped segments (valid base64url payload + 43-char sig) but over the cap.
    const over = `v1.${"A".repeat(1100)}.${"B".repeat(43)}`;
    const result = await upgrade(port, `/ws/chat?ticket=${encodeURIComponent(over)}`);
    expect(result.status).toBe(401);
  });
});

describe("SA-1 claim validation", () => {
  it("rejects every malformed-claim shape at upgrade with 401", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s });
    const port = await server.start(0);
    const future = Math.floor(Date.now() / 1000) + 600;
    const long = "p".repeat(129);
    const cases: Array<[string, string]> = [
      ["ed: 2", rawToken(`{"v":1,"scp":"chat","exp":${future},"ed":2}`)],
      ['ed: "1"', rawToken(`{"v":1,"scp":"chat","exp":${future},"ed":"1"}`)],
      ["129-char preset", rawToken(`{"v":1,"scp":"chat","exp":${future},"preset":"${long}"}`)],
      ["129-char layout", rawToken(`{"v":1,"scp":"chat","exp":${future},"layout":"${long}"}`)],
      ["unknown scp", rawToken(`{"v":1,"scp":"bogus","exp":${future}}`)],
      ["v: 2", rawToken(`{"v":2,"scp":"chat","exp":${future}}`)],
      ["string exp", rawToken(`{"v":1,"scp":"chat","exp":"${future}"}`)],
      ["exp 1e999 (Infinity)", rawToken(`{"v":1,"scp":"chat","exp":1e999}`)],
      ["missing exp", rawToken(`{"v":1,"scp":"chat"}`)],
      ["non-object payload", rawToken(`"hello"`)],
      ["extra unknown claim", rawToken(`{"v":1,"scp":"chat","exp":${future},"extra":"x"}`)],
    ];
    for (const [label, token] of cases) {
      const result = await upgrade(port, `/ws/chat?ticket=${encodeURIComponent(token)}`);
      expect(result.status, label).toBe(401);
    }
  });
});

describe("SA-1 socket-status probe oracle (#848)", () => {
  async function probe(port: number, pathname: string, ticket?: string): Promise<number> {
    const url = new URL(`http://127.0.0.1:${port}/overlay/socket-status`);
    url.searchParams.set("path", pathname);
    if (ticket) url.searchParams.set("ticket", ticket);
    const res = await fetch(url.toString());
    return res.status;
  }

  it("collapses an unknown path to 401, not 404", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s });
    const port = await server.start(0);
    expect(await probe(port, "/ws/unknown")).toBe(401);
    expect(await probe(port, "/ws/unknown", s.mintSocketTicket("chat"))).toBe(401);
  });

  it("returns 204 for a valid ticket and 401 for every failed shape", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s });
    const port = await server.start(0);
    expect(await probe(port, "/ws/chat", s.mintSocketTicket("chat"))).toBe(204);
    expect(await probe(port, "/ws/chat")).toBe(401);
    expect(await probe(port, "/ws/chat", "garbage")).toBe(401);
    expect(await probe(port, "/ws/chat", s.mintSocketTicket("alerts"))).toBe(401); // wrong scope
  });

  it("returns 401 for a valid-ticket probe past the per-path budget", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s });
    const port = await server.start(0);
    for (let i = 0; i < 30; i += 1) {
      expect(await probe(port, "/ws/chat", s.mintSocketTicket("chat"))).toBe(204);
    }
    expect(await probe(port, "/ws/chat", s.mintSocketTicket("chat"))).toBe(401);
  });

  it("still answers 503 for an at-cap scope within budget", async () => {
    const s = signer();
    const server = enforcingServer({ signer: () => s });
    const port = await server.start(0);
    const clients: RawWs[] = [];
    for (let i = 0; i < 8; i += 1) clients.push(await RawWs.connect(port, `/ws/chat?ticket=${s.mintSocketTicket("chat")}`));
    expect(await probe(port, "/ws/chat", s.mintSocketTicket("chat"))).toBe(503);
    for (const client of clients) client.destroy();
  });
});

describe("SA-1 side doors (scope matrix)", () => {
  it("401s all four side doors with wrong-scope, expired, and bad-signature tickets", async () => {
    const dir = tmpdir();
    writeRedeemRig(dir);
    const s = signer();
    const server = enforcingServer({ signer: () => s });
    const log = new Logger(null);
    const engine = new RedeemEngine(engineContext(dir, server, log));
    await engine.start();
    registerAlertOverlayConnection(server, log);
    makeShoutoutClips(dir, server, log);
    const port = await server.start(0);
    await engine.test("reward-1");
    const before = engine.snapshot().queue.current?.id ?? "";

    const now = Math.floor(Date.now() / 1000);
    const tickets = {
      "wrong-scope": s.mintSocketTicket("chat"),
      expired: rawToken(JSON.stringify({ v: 1, scp: "alerts", exp: now - 10 })),
      "bad-signature": signer(OTHER_KEY).mintSocketTicket("alerts"),
    };

    const posts: Array<[string, string, string]> = [
      ["/overlay/alerts/done", JSON.stringify({ id: before }), "done"],
      ["/overlay/alerts/log", JSON.stringify({ overlayHash: "x", jobId: "y" }), "log"],
      ["/overlay/alerts/connection", JSON.stringify({ event: "open", attempt: 1, code: 1006, reason: "" }), "connection"],
      ["/overlay/shoutout-clip/done", JSON.stringify({ id: "" }), "shoutout"],
    ];

    const logLineCount = log.lines.length;
    for (const [route, body, label] of posts) {
      for (const [kind, ticket] of Object.entries(tickets)) {
        const res = await fetch(`http://127.0.0.1:${port}${route}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-overlay-ticket": ticket },
          body,
        });
        expect(res.status, `${label} / ${kind}`).toBe(401);
        expect(await res.json(), `${label} / ${kind}`).toEqual({ error: "Unauthorized" });
      }
    }
    // No state change: queue unchanged, no stale latch, no log line added.
    expect(engine.snapshot().queue.current?.id).toBe(before);
    expect(engine.snapshot().staleOverlay).toBe(false);
    expect(log.lines.length).toBe(logLineCount);
    await engine.stop();
  });

  it("passes /log, /connection, and shoutout DONE with a valid alerts header (as today)", async () => {
    const dir = tmpdir();
    writeRedeemRig(dir);
    const s = signer();
    const server = enforcingServer({ signer: () => s });
    const log = new Logger(null);
    const engine = new RedeemEngine(engineContext(dir, server, log));
    await engine.start();
    registerAlertOverlayConnection(server, log);
    makeShoutoutClips(dir, server, log);
    const port = await server.start(0);
    const header = { "content-type": "application/json", "x-overlay-ticket": s.mintSocketTicket("alerts") };

    const logRes = await fetch(`http://127.0.0.1:${port}/overlay/alerts/log`, {
      method: "POST",
      headers: header,
      body: JSON.stringify({ overlayHash: "x", jobId: "y" }),
    });
    expect(logRes.status).toBe(204);
    expect(engine.snapshot().staleOverlay).toBe(true);
    expect(log.lines.some((line) => line.includes("overlay missing placement box"))).toBe(true);

    const connRes = await fetch(`http://127.0.0.1:${port}/overlay/alerts/connection`, {
      method: "POST",
      headers: header,
      body: JSON.stringify({ event: "open", attempt: 1, code: 1006, reason: "" }),
    });
    expect(connRes.status).toBe(204);
    expect(log.lines.some((line) => line.includes("alert overlay socket"))).toBe(true);

    const shoutRes = await fetch(`http://127.0.0.1:${port}/overlay/shoutout-clip/done`, {
      method: "POST",
      headers: header,
      body: JSON.stringify({ id: "" }),
    });
    expect(shoutRes.status).toBe(204);
    await engine.stop();
  });

  it("admits a push-refreshed alerts ticket presented after the initial expiry", async () => {
    const dir = tmpdir();
    writeRedeemRig(dir);
    let nowSec = 4_000_000;
    const s = signer(KEY, () => nowSec);
    const server = enforcingServer({ signer: () => s }, { nowMs: () => nowSec * 1000, livenessMs: 40 });
    const log = new Logger(null);
    const engine = new RedeemEngine(engineContext(dir, server, log));
    await engine.start();
    const port = await server.start(0);

    const shortTicket = s.mint({ v: 1, scp: "alerts", exp: nowSec + 5 });
    const ws = await RawWs.connect(port, `/ws/alerts?ticket=${shortTicket}`);
    const stopPings = answerPings(ws);
    try {
      await until(() => textFrames(ws).some((frame) => frame.type === "ticket-refresh"), "the alerts ticket-refresh frame");
      const refresh = textFrames(ws).find((frame) => frame.type === "ticket-refresh");
      const refreshed = typeof refresh?.ticket === "string" ? refresh.ticket : "";
      expect(refreshed).not.toBe("");
      // Advance past the original expiry; the refreshed ticket must still admit the side door.
      nowSec += 100;
      const res = await fetch(`http://127.0.0.1:${port}/overlay/alerts/done`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-overlay-ticket": refreshed },
        body: JSON.stringify({ id: "" }),
      });
      expect(res.status).toBe(204);
    } finally {
      stopPings();
      ws.destroy();
      await engine.stop();
    }
  });
});

describe("SA-1 stronger pins", () => {
  it("never logs a minted ticket or the root secret, in memory or on disk", async () => {
    const dir = tmpdir();
    const store = new OverlayAuthStore(dir);
    const secret = store.rootSecret();
    const ticket = store.signer().mintSocketTicket("chat");
    const logFile = path.join(dir, "logs", "stream-cleric.log");
    const log = new Logger(logFile);
    const server = new OverlayServer(() => [], log, { auth: { signer: () => store.signer() } });
    servers.push(server);
    const port = await server.start(0);

    // Auth success, then two failure shapes.
    await RawWs.connect(port, `/ws/chat?ticket=${ticket}`).then((ws) => ws.destroy());
    await upgrade(port, "/ws/chat?ticket=bad");
    await upgrade(port, "/ws/chat");
    // An error-log path carrying both secrets in prose.
    server.registerRoute("POST", "/planted", async () => {
      throw new Error(`overlay document fetch failed https://127.0.0.1:${port}/overlay?key=${secret}&ticket=${ticket}`);
    });
    await fetch(`http://127.0.0.1:${port}/planted`, { method: "POST" });
    await log.flush();
    await flushDurableWrites();

    expect(log.lines.some((line) => line.includes(secret))).toBe(false);
    expect(log.lines.some((line) => line.includes(ticket))).toBe(false);
    const onDisk = fs.readFileSync(logFile, "utf8");
    expect(onDisk.includes(secret)).toBe(false);
    expect(onDisk.includes(ticket)).toBe(false);
  });

  it("401s an old-root ticket and admits a new-root ticket at upgrade after rotation", async () => {
    const dir = tmpdir();
    const store = new OverlayAuthStore(dir);
    const server = enforcingServer({ signer: () => store.signer() });
    const port = await server.start(0);
    const oldTicket = store.signer().mintSocketTicket("chat");
    await store.rotate();
    const oldResult = await upgrade(port, `/ws/chat?ticket=${oldTicket}`);
    expect(oldResult.status).toBe(401);
    const ws = await RawWs.connect(port, `/ws/chat?ticket=${store.signer().mintSocketTicket("chat")}`);
    expect(server.clientCount("/ws/chat")).toBe(1);
    ws.destroy();
  });

  it("preserves bindings and the scope field in a push-refreshed ticket", async () => {
    let nowSec = 5_000_000;
    const s = signer(KEY, () => nowSec);
    const server = enforcingServer({ signer: () => s }, { nowMs: () => nowSec * 1000, livenessMs: 40 });
    const port = await server.start(0);
    const ticket = s.mint({ v: 1, scp: "chat", exp: nowSec + 5, preset: "p-1", layout: "l-1", ed: 1 });
    const ws = await RawWs.connect(port, `/ws/chat?ticket=${ticket}`);
    const stopPings = answerPings(ws);
    try {
      await until(() => textFrames(ws).some((frame) => frame.type === "ticket-refresh"), "the ticket-refresh frame");
      const refresh = textFrames(ws).find((frame) => frame.type === "ticket-refresh");
      expect(refresh?.scope).toBe("chat");
      const refreshed = typeof refresh?.ticket === "string" ? s.verify(refresh.ticket) : null;
      expect(refreshed?.preset).toBe("p-1");
      expect(refreshed?.layout).toBe("l-1");
      expect(refreshed?.ed).toBe(1);
    } finally {
      stopPings();
      ws.destroy();
    }
  });
});

function makeShoutoutClips(dir: string, server: OverlayServer, log: Logger): ShoutoutClips {
  return new ShoutoutClips({
    dir: () => dir,
    helix: {
      getUser: async () => null,
      listClips: async () => ({ data: [] }),
    },
    server,
    log,
    audience: () => ({ mods: true, vips: false, subscribers: false, followers: false, everyone: false }),
    follows: async () => "yes",
    raidDelaySec: () => 0,
    expectRaidSpeech: () => false,
    speechLock: () => null,
  });
}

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
