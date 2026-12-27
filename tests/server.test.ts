import http from "node:http";
import { describe, expect, it } from "vitest";
import { Logger } from "../src/shared/logger";
import { OverlayServer } from "../src/main/server";
import type { ChatMessage } from "../src/shared/types";
import { RawWs, clientFrame, rawExchange } from "./helpers/raw-ws";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

const sample: ChatMessage = {
  id: "m1",
  platform: "twitch",
  channel: "examplechannel",
  username: "ace",
  displayName: "Ace",
  color: "#ffffff",
  badges: [],
  segments: [{ type: "text", text: "hi" }],
  plainText: "hi",
  timestamp: 1,
  kind: "chat",
};

describe("overlay server", () => {
  it("serves health, refuses recent chat without a guard, a stage route, and websocket events on loopback", async () => {
    const server = new OverlayServer(() => [sample], new Logger(null), { auth: testAuth() });
    server.registerRoute("GET", "/overlays/redeem", (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("stage2");
    });
    const port = await server.start(0);
    expect(port).toBeGreaterThan(0);

    const health = await fetch(`http://127.0.0.1:${port}/health`).then((res) => res.json());
    expect(health).toMatchObject({ ok: true, service: "stream-cleric", stage: 1 });

    const recent = await fetch(`http://127.0.0.1:${port}/api/chat/recent`);
    expect(recent.status).toBe(401);
    expect(await recent.json()).toEqual({ error: "Unauthorized" });

    const slot = await fetch(`http://127.0.0.1:${port}/overlays/redeem`).then((res) => res.text());
    expect(slot).toBe("stage2");

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    const received: string[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("message", (event) => {
        received.push(String(event.data));
        if (received.some((line) => line.includes("\"type\":\"ping\""))) resolve();
      });
      ws.addEventListener("error", () => reject(new Error("websocket failed")));
      ws.addEventListener("open", () => server.broadcast({ type: "ping", ok: true }));
    });
    expect(received.some((line) => line.includes("\"stage\":1"))).toBe(true);
    expect(received.some((line) => line.includes("\"type\":\"snapshot\""))).toBe(true);
    ws.close();
    await server.stop();
  });

  it("delivers a fragmented message that stays under the size cap", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const texts: string[] = [];
    server.onClientText((text) => texts.push(text));
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    ws.send(clientFrame(false, 0x1, Buffer.from("fra")));
    ws.send(clientFrame(false, 0x0, Buffer.from("gmen")));
    ws.send(clientFrame(true, 0x0, Buffer.from("ted")));
    await ws.until(() => texts.length > 0);
    expect(texts).toEqual(["fragmented"]);
    ws.destroy();
    await server.stop();
  });

  it("closes a client whose fragments pass the size cap and keeps serving", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    // Twenty 60 KB fragments assemble to 1.2 MB. No single frame is too big,
    // so only the per-message cap can stop it.
    const fragment = Buffer.alloc(60_000, 0x61);
    for (let i = 0; i < 20; i++) {
      ws.send(clientFrame(i === 19, i === 0 ? 0x1 : 0x0, fragment));
    }
    await ws.until(() => ws.frames().some((frame) => frame.opcode === 0x8));
    const close = ws.frames().find((frame) => frame.opcode === 0x8);
    expect(close?.payload.readUInt16BE(0)).toBe(1009);
    await ws.closed;
    const health = await fetch(`http://127.0.0.1:${port}/health`).then((res) => res.status);
    expect(health).toBe(200);
    ws.destroy();
    await server.stop();
  });

  it("destroys a malformed upgrade request and keeps serving", async () => {
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    const port = await server.start(0);
    const { data, closed } = await rawExchange(
      port,
      "GET //[::1 HTTP/1.1\r\n" +
        `Host: 127.0.0.1:${port}\r\n` +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
    );
    expect(closed).toBe(true);
    expect(data.toString("utf8")).not.toContain("101");
    expect(log.lines.some((line) => line.includes("overlay upgrade failed"))).toBe(true);
    const health = await fetch(`http://127.0.0.1:${port}/health`).then((res) => res.status);
    expect(health).toBe(200);
    await server.stop();
  });

  it("stops promptly while a keep-alive client holds its socket open", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    const agent = new http.Agent({ keepAlive: true });
    await new Promise<void>((resolve, reject) => {
      const req = http.get({ host: "127.0.0.1", port, path: "/health", agent }, (res) => {
        res.resume();
        res.on("end", () => resolve());
      });
      req.on("error", reject);
    });
    // The response is done, but the agent keeps the socket open for reuse,
    // the way an OBS browser source holds its connection between refreshes.
    const started = Date.now();
    await server.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
    agent.destroy();
  });

  it("stops promptly while a request is still waiting for its answer", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    let sawRequest: () => void = () => undefined;
    const requested = new Promise<void>((resolve) => {
      sawRequest = resolve;
    });
    server.registerRoute("GET", "/never-answers", () => {
      sawRequest();
      return new Promise<void>(() => undefined);
    });
    const port = await server.start(0);
    const pending = fetch(`http://127.0.0.1:${port}/never-answers`).then(
      () => "answered",
      () => "cut off",
    );
    await requested;
    const started = Date.now();
    await server.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
    await expect(pending).resolves.toBe("cut off");
  });
});
