import http from "node:http";
import { describe, expect, it } from "vitest";
import { Logger } from "../src/shared/logger";
import { OverlayServer } from "../src/main/server";
import { until } from "./helpers/fetch-router";
import { RawWs, clientFrame, rawExchange } from "./helpers/raw-ws";
import { testAuth, testSigner } from "./helpers/overlay-auth";

const authSigner = testSigner();

describe("overlay server routes", () => {
  it("answers an unknown route with a 404 and a plain error body", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    const res = await fetch(`http://127.0.0.1:${port}/no-such-page`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    await server.stop();
  });
});

describe("overlay server broadcasts", () => {
  it("delivers one broadcast to every connected client", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    const first = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    const second = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    expect(server.clientCount("/ws")).toBe(2);
    server.broadcast({ type: "roll-call", n: 1 });
    const heard = (ws: RawWs) =>
      ws.frames().some((frame) => frame.opcode === 0x1 && frame.payload.toString("utf8").includes("\"type\":\"roll-call\""));
    await first.until(() => heard(first));
    await second.until(() => heard(second));
    first.destroy();
    second.destroy();
    await server.stop();
  });

  it("keeps broadcasting to the survivors when one client dies mid-stream", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    const survivor = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    const casualty = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    expect(server.clientCount("/ws")).toBe(2);
    // No close frame, no warning: the socket just vanishes, like a killed OBS.
    casualty.destroy();
    server.broadcast({ type: "after-crash", n: 2 });
    await survivor.until(() =>
      survivor.frames().some((frame) => frame.opcode === 0x1 && frame.payload.toString("utf8").includes("\"type\":\"after-crash\"")),
    );
    const health = await fetch(`http://127.0.0.1:${port}/health`).then((res) => res.status);
    expect(health).toBe(200);
    survivor.destroy();
    await server.stop();
  });

  it("forgets a client that half-closes its socket without a close frame", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    expect(server.clientCount("/ws")).toBe(1);
    // A killed OBS can leave the TCP connection half-open: FIN arrives
    // ("end") but the socket never fully closes, so "close" never fires.
    ws.end();
    await until(() => server.clientCount("/ws") === 0);
    expect(server.clientCount("/ws")).toBe(0);
    await server.stop();
  });
});

describe("overlay server frame handling", () => {
  it("ignores a frame with a reserved opcode and keeps the connection usable", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const texts: string[] = [];
    server.onClientText((text) => texts.push(text));
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    ws.send(clientFrame(true, 0x3, Buffer.from("nonsense")));
    ws.sendText("still here");
    await until(() => texts.length > 0, "text after the bad frame");
    expect(texts).toEqual(["still here"]);
    ws.destroy();
    await server.stop();
  });

  it("closes a client that declares a frame over the size cap, with 1009", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    // A 64-bit length header announcing 2 MB. The server must refuse on the
    // header alone, without waiting for the payload to arrive.
    const header = Buffer.alloc(14);
    header[0] = 0x81;
    header[1] = 0xff;
    header.writeBigUInt64BE(BigInt(2_000_000), 2);
    ws.send(header);
    await ws.until(() => ws.frames().some((frame) => frame.opcode === 0x8));
    const close = ws.frames().find((frame) => frame.opcode === 0x8);
    expect(close?.payload.readUInt16BE(0)).toBe(1009);
    await ws.closed;
    ws.destroy();
    await server.stop();
  });

  it("closes a client whose fragments assemble past the size cap, with 1009", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    const fragment = Buffer.alloc(60_000, 0x62);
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
});

describe("overlay server speech socket", () => {
  it("answers a speech ping and logs speech overlay connect and disconnect with counts", async () => {
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    const texts: string[] = [];
    server.onClientText((text) => texts.push(text));
    const port = await server.start(0);
    const ws = await RawWs.connect(port, `/ws/tts?ticket=${authSigner.mintSocketTicket("tts")}`);
    await until(() => log.lines.some((line) => line.includes("speech overlay connected") && line.includes("\"clients\":1")));
    ws.sendText(JSON.stringify({ type: "tts-ping" }));
    await ws.until((data) => data.toString("utf8").includes("\"type\":\"tts-pong\""));
    // The application ping must not reach the generic text listeners.
    expect(texts).toEqual([]);
    ws.destroy();
    await until(() => log.lines.some((line) => line.includes("speech overlay disconnected") && line.includes("\"clients\":0")));
    await server.stop();
  });
});

describe("overlay server lifecycle", () => {
  it("stops and restarts on the same port", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    await server.stop();
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
    const again = await server.start(port);
    expect(again).toBe(port);
    const health = await fetch(`http://127.0.0.1:${port}/health`).then((res) => res.status);
    expect(health).toBe(200);
    const ws = await RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`);
    expect(server.clientCount("/ws")).toBe(1);
    ws.destroy();
    await server.stop();
  });

  it("refuses new upgrades once stop has begun", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    const port = await server.start(0);
    const stopping = server.stop();
    await expect(RawWs.connect(port, `/ws?ticket=${authSigner.mintSocketTicket("chat")}`)).rejects.toThrow();
    await stopping;
    expect(server.clientCount("/ws")).toBe(0);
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
});

describe("W3.5 hosted port strictness (F14)", () => {
  function occupy(): Promise<{ blocker: http.Server; port: number }> {
    return new Promise((resolve) => {
      const blocker = http.createServer();
      blocker.listen(0, "127.0.0.1", () => {
        const address = blocker.address();
        resolve({ blocker, port: typeof address === "object" && address ? address.port : 0 });
      });
    });
  }

  function release(blocker: http.Server): Promise<void> {
    return new Promise((resolve) => blocker.close(() => resolve()));
  }

  it("throws on a busy strict port instead of falling through", async () => {
    const { blocker, port } = await occupy();
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth(), strictPort: true });
    try {
      await expect(server.start(port)).rejects.toMatchObject({ code: "EADDRINUSE" });
    } finally {
      await server.stop();
      await release(blocker);
    }
  });

  it("keeps the desktop port … port+10 fallback", async () => {
    const { blocker, port } = await occupy();
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    try {
      const actual = await server.start(port);
      expect(actual).toBeGreaterThan(port);
      expect(actual).toBeLessThanOrEqual(port + 11);
    } finally {
      await server.stop();
      await release(blocker);
    }
  });
});
