import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Logger } from "../src/shared/logger";
import type { LiveValueKey } from "../src/shared/live-snapshot";
import type { ChatMessage } from "../src/shared/types";
import {
  createHostedOverlayServer,
  createHostedSigner,
  type HostedOverlayConfig,
} from "../src/main/overlay-hosted";
import { registerOverlaySurface, type OverlayProducerSource } from "../src/main/overlay-surface";
import { createTicketSigner } from "../src/main/overlay-tickets";
import { RuntimeCore } from "../src/main/runtime-core";
import type { OverlayServer } from "../src/main/server";
import { chatBoxRect, defaultPreset } from "../src/shared/chat-overlay";
import { buildAdoptedLayout } from "../src/shared/overlay-layout";
import { testSigner } from "./helpers/overlay-auth";
import { until } from "./helpers/fetch-router";
import { rawExchange, RawWs } from "./helpers/raw-ws";

const HOSTNAME = "tenant-alpha.overlay.cantriplabs.com";
const TENANT = "tenant-alpha";
const KEY = Buffer.from("hosted-surface-test-signing-key-01", "utf8");

const servers: OverlayServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-f1-surface-"));
  dirs.push(dir);
  return dir;
}

function hostedConfig(over: { tenantId?: string; key?: Buffer; epoch?: number } = {}): HostedOverlayConfig {
  const tenantId = over.tenantId ?? TENANT;
  const key = over.key ?? KEY;
  let epoch = over.epoch ?? 3;
  return {
    tenantId,
    signingKey: () => Buffer.from(key),
    claimEpoch: () => epoch,
    setClaimEpoch: (n: number) => {
      if (Number.isSafeInteger(n) && n >= 0 && n > epoch) epoch = n;
    },
    bind: "127.0.0.1",
    hostname: HOSTNAME,
  };
}

function claimFor(config: HostedOverlayConfig): string {
  const signer = createHostedSigner(config);
  return signer.mint({ v: 1, scp: "doc", exp: signer.nowSeconds() + 3600 });
}

function payloadOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
}

/** The page's embedded `var scTickets = {...};` set. */
function ticketsFrom(html: string): Record<string, string> {
  const match = html.match(/var scTickets[^=]*= (\{[^;]*\});/);
  if (!match?.[1]) throw new Error("the page carried no scTickets set");
  return JSON.parse(match[1]) as Record<string, string>;
}

async function rawHttp(
  port: number,
  target: string,
  headers: Record<string, string> = {},
  method = "GET",
): Promise<{ status: number; body: string }> {
  const lines = Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\r\n");
  const { data } = await rawExchange(
    port,
    `${method} ${target} HTTP/1.1\r\nHost: ${HOSTNAME}\r\nOrigin: https://${HOSTNAME}\r\n${lines}\r\nConnection: close\r\n\r\n`,
  );
  const text = data.toString("utf8");
  const status = Number((text.split("\r\n")[0] ?? "").split(" ")[1] ?? 0);
  return { status, body: text.slice(text.indexOf("\r\n\r\n") + 4) };
}

async function rawUpgrade(port: number, target: string): Promise<number> {
  const { data } = await rawExchange(
    port,
    `GET ${target} HTTP/1.1\r\nHost: ${HOSTNAME}\r\nOrigin: https://${HOSTNAME}\r\n` +
      "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
  );
  const text = data.toString("utf8");
  return Number((text.split("\r\n")[0] ?? "").split(" ")[1] ?? 0);
}

function textFrames(ws: RawWs): Record<string, unknown>[] {
  return ws
    .frames()
    .filter((frame) => frame.opcode === 0x1)
    .map((frame) => JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>);
}

function fakeProducer(initial: ChatMessage[]): OverlayProducerSource & {
  started: boolean;
  stopped: boolean;
  messages: ChatMessage[];
  push: (line: ChatMessage) => void;
  setStream: (state: { live?: boolean; title?: string }) => void;
  emitStream: () => void;
} {
  const chatListeners = new Set<() => void>();
  const streamListeners = new Set<() => void>();
  let stream: { live?: boolean; title?: string } = { live: true, title: "Live now" };
  const state = {
    started: false,
    stopped: false,
    messages: [...initial],
    start(): void {
      state.started = true;
    },
    stop(): void {
      state.stopped = true;
    },
    recent(): ChatMessage[] {
      return state.messages.slice();
    },
    recents(): [] {
      return [];
    },
    lines() {
      return [];
    },
    live(): Partial<Record<LiveValueKey, string>> {
      const values: Partial<Record<LiveValueKey, string>> = {};
      if (stream.live !== undefined) {
        values.live = stream.live ? "true" : "false";
        values["twitch.live"] = stream.live ? "true" : "false";
      }
      if (stream.title) values.title = stream.title;
      return values;
    },
    onChat(listener: () => void): () => void {
      chatListeners.add(listener);
      return () => chatListeners.delete(listener);
    },
    onStream(listener: () => void): () => void {
      streamListeners.add(listener);
      return () => streamListeners.delete(listener);
    },
    push(line: ChatMessage): void {
      state.messages.push(line);
      for (const listener of chatListeners) listener();
    },
    setStream(next: { live?: boolean; title?: string }): void {
      stream = next;
    },
    emitStream(): void {
      for (const listener of streamListeners) listener();
    },
  };
  return state;
}

async function surface(config: HostedOverlayConfig): Promise<{ server: OverlayServer; port: number; dir: string }> {
  const dir = tmpdir();
  const server = createHostedOverlayServer(config, () => [], new Logger(null));
  registerOverlaySurface(server, { dir, log: new Logger(null), version: "0.0.0-test" });
  servers.push(server);
  const port = await server.start(0);
  return { server, port, dir };
}

describe("F1 shared hosted overlay construction", () => {
  it("binds the configured interface, guards the tenant hostname, and keeps the strict port", async () => {
    const config = hostedConfig();
    const dir = tmpdir();
    const runtime = new RuntimeCore({ dir, version: "0.0.0-test", hostedOverlay: config });
    const runtimeServer = (runtime as unknown as { server: OverlayServer }).server;
    // runtime-core's hosted branch and the shared helper must expose the same
    // observable wiring.
    expect(runtimeServer.host).toBe(config.bind);
    expect(runtimeServer.overlayAuth.hosted).toBe(true);
    expect(typeof runtimeServer.overlayAuth.verifyClaimTicket).toBe("function");
    expect(runtimeServer.overlayAuth.verifyRootKey).toBeUndefined();

    const server = createHostedOverlayServer(config, () => [], new Logger(null));
    servers.push(server);
    expect(server.host).toBe(config.bind);
    expect(server.overlayAuth.hosted).toBe(true);
    expect(typeof server.overlayAuth.verifyClaimTicket).toBe("function");
    expect(server.overlayAuth.verifyRootKey).toBeUndefined();
    expect(server.overlayAuth.signer().verifyClaimTicket(claimFor(config))).toMatchObject({ tnt: TENANT, ep: 3 });

    const port = await server.start(0);
    expect((await rawHttp(port, "/health")).status).toBe(200);
    const wrongHost = await rawExchange(port, "GET /health HTTP/1.1\r\nHost: evil.example.com\r\nConnection: close\r\n\r\n");
    expect(Number(((wrongHost.data.toString("utf8").split("\r\n")[0] ?? "").split(" ")[1] ?? 0))).toBe(403);

    // strictPort: a second hosted server on the same port must not walk to the
    // next one; it is a loud EADDRINUSE.
    const second = createHostedOverlayServer(config, () => [], new Logger(null));
    servers.push(second);
    await expect(second.start(port)).rejects.toMatchObject({ code: "EADDRINUSE" });
  });
});

describe("F1 hosted overlay surface composition", () => {
  it("admits a valid claim on /overlay and embeds hosted page tickets", async () => {
    const config = hostedConfig();
    const { port } = await surface(config);
    const claim = claimFor(config);
    const page = await rawHttp(port, `/overlay?claim=${encodeURIComponent(claim)}`);
    expect(page.status).toBe(200);
    expect(page.body).not.toContain("__SC_TICKETS__");
    const tickets = ticketsFrom(page.body);
    expect(Object.keys(tickets).sort()).toEqual(["alerts", "chat", "doc", "layout", "polls", "tts"]);
    for (const token of Object.values(tickets)) {
      expect(payloadOf(token).tnt).toBe(TENANT);
      expect(payloadOf(token).ep).toBe(3);
    }
    expect(payloadOf(tickets.doc as string).aud).toBe("combined");
  });

  it("resolves the tenant's layout from the data dir and serves the layout shell", async () => {
    const config = hostedConfig();
    const { port, dir } = await surface(config);
    const file = buildAdoptedLayout({
      presetId: "default",
      chatRect: chatBoxRect(defaultPreset().box),
      cardX: 50,
      cardY: 8,
      cardWidth: 70,
      ids: {
        chat: "11111111-1111-4111-8111-111111111111",
        alerts: "22222222-2222-4222-8222-222222222222",
        speech: "33333333-3333-4333-8333-333333333333",
      },
    });
    fs.writeFileSync(path.join(dir, "overlay-layout.json"), `${JSON.stringify(file, null, 2)}\n`);

    const page = await rawHttp(port, `/overlay?claim=${encodeURIComponent(claimFor(config))}`);
    expect(page.status).toBe(200);
    expect(page.body).toContain("/ws/layout");
    expect(page.body).toContain("translate3d(1632px,0px,0)");
  });

  it("refuses a wrong tenant, a ticket missing tnt/ep, and a desktop ticket with one identical 401", async () => {
    const config = hostedConfig();
    const { port } = await surface(config);

    const sameKeyOtherTenant = createTicketSigner(config.signingKey(), {
      hosted: { tenantId: "tenant-beta", epoch: () => config.claimEpoch() },
    });
    const wrongTenant = sameKeyOtherTenant.mint({ v: 1, scp: "doc", exp: sameKeyOtherTenant.nowSeconds() + 3600 });
    const wrongTenantKeyConfig = hostedConfig({
      tenantId: "tenant-beta",
      key: Buffer.from("hosted-surface-other-tenant-key-1", "utf8"),
    });
    const wrongKeySigner = createHostedSigner(wrongTenantKeyConfig);
    const wrongTenantKey = wrongKeySigner.mint({ v: 1, scp: "doc", exp: wrongKeySigner.nowSeconds() + 3600 });
    const unhosted = createTicketSigner(config.signingKey());
    const missingClaims = unhosted.mintDocTicket("chat");
    const desktop = testSigner().mintDocTicket("chat");

    const refusals = await Promise.all(
      [wrongTenant, wrongTenantKey, missingClaims, desktop].map((token) =>
        rawHttp(port, `/overlay?claim=${encodeURIComponent(token)}`),
      ),
    );
    for (const refusal of refusals) expect(refusal.status).toBe(401);
    expect(new Set(refusals.map((refusal) => refusal.body)).size).toBe(1);
  });

  it("admits a page-minted socket ticket and refuses a claim ticket at the socket", async () => {
    const config = hostedConfig();
    const { server, port } = await surface(config);
    const signer = createHostedSigner(config);

    const good = await RawWs.connect(port, `/ws?ticket=${encodeURIComponent(signer.mintSocketTicket("chat"))}`, {
      host: HOSTNAME,
      origin: `https://${HOSTNAME}`,
    });
    expect(server.clientCount("/ws")).toBe(1);
    good.destroy();

    // A claim ticket is a `doc` credential; the socket path's scope is `chat`.
    const claim = claimFor(config);
    expect(await rawUpgrade(port, `/ws?ticket=${encodeURIComponent(claim)}`)).toBe(401);
  });

  it("gates producer-deferred media: 401 without a credential, 404 after verification", async () => {
    const config = hostedConfig();
    const { port } = await surface(config);
    const signer = createHostedSigner(config);
    const doc = signer.mintDocTicket("alerts");
    const tts = signer.mintSocketTicket("tts");
    const alerts = signer.mintSocketTicket("alerts");

    expect((await rawHttp(port, "/overlay/media/reward-1")).status).toBe(401);
    expect((await rawHttp(port, `/overlay/media/reward-1?doc=${encodeURIComponent(doc)}`)).status).toBe(404);
    expect((await rawHttp(port, "/overlay/shoutout-clip/abc123")).status).toBe(401);
    expect((await rawHttp(port, `/overlay/shoutout-clip/abc123?doc=${encodeURIComponent(doc)}`)).status).toBe(404);
    expect((await rawHttp(port, "/overlay/tts-audio/clip-1")).status).toBe(401);
    expect((await rawHttp(port, `/overlay/tts-audio/clip-1?ticket=${encodeURIComponent(tts)}`)).status).toBe(404);

    // A producer-deferred side door never fakes the engine's 204.
    expect((await rawHttp(port, "/overlay/alerts/done", {}, "POST")).status).toBe(401);
    expect(
      (await rawHttp(port, "/overlay/alerts/done", { "X-Overlay-Ticket": alerts }, "POST")).status,
    ).toBe(404);
  });

  it("serves the shared alerts connection side door", async () => {
    const config = hostedConfig();
    const { port } = await surface(config);
    const alerts = createHostedSigner(config).mintSocketTicket("alerts");
    const response = await rawHttp(port, "/overlay/alerts/connection", { "X-Overlay-Ticket": alerts }, "POST");
    expect(response.status).toBe(204);
  });
});

describe("F1 hosted overlay chat feed wiring", () => {
  it("feeds the shipped chat page from the producer and stops it on close", async () => {
    const config = hostedConfig();
    const dir = tmpdir();
    const line: ChatMessage = {
      id: "m1",
      platform: "twitch",
      channel: "42",
      username: "ace",
      displayName: "Ace",
      color: "#ff00aa",
      badges: [],
      segments: [{ type: "text", text: "hello" }],
      plainText: "hello",
      timestamp: Date.now(),
      kind: "chat",
    };
    const producer = fakeProducer([line]);
    const server = createHostedOverlayServer(config, () => [], new Logger(null));
    const surfaceHandle = registerOverlaySurface(server, {
      dir,
      log: new Logger(null),
      version: "0.0.0-test",
      producer,
    });
    servers.push(server);
    const port = await server.start(0);
    expect(producer.started).toBe(true);

    const ticket = createHostedSigner(config).mintSocketTicket("chat");
    const ws = await RawWs.connect(port, `/ws/overlay-chat?ticket=${encodeURIComponent(ticket)}&preset=default`, {
      host: HOSTNAME,
      origin: `https://${HOSTNAME}`,
    });
    await until(() => textFrames(ws).some((frame) => frame.type === "hello"), "the chat hello");
    await until(() => textFrames(ws).some((frame) => frame.type === "chat-frame"), "the first chat frame");
    const first = textFrames(ws).find((frame) => frame.type === "chat-frame");
    expect(((first?.lines ?? []) as { id: string }[]).map((row) => row.id)).toEqual(["m1"]);

    producer.push({
      ...line,
      id: "m2",
      plainText: "second",
      segments: [{ type: "text", text: "second" }],
    });
    await until(
      () => textFrames(ws).filter((frame) => frame.type === "chat-frame").length >= 2,
      "the second chat frame",
    );
    const frames = textFrames(ws).filter((frame) => frame.type === "chat-frame");
    expect(((frames.at(-1)?.lines ?? []) as { id: string }[]).map((row) => row.id)).toEqual(["m1", "m2"]);

    ws.destroy();
    surfaceHandle.close();
    expect(producer.stopped).toBe(true);
  });
});
