import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Logger } from "../src/shared/logger";
import { authenticateDocument, sendDocumentRefusal } from "../src/main/overlay-documents";
import { createHostedSigner, type HostedOverlayConfig } from "../src/main/overlay-hosted";
import { createTicketSigner } from "../src/main/overlay-tickets";
import { RuntimeCore } from "../src/main/runtime-core";
import { OverlayServer, type OverlayServerAuth } from "../src/main/server";
import { testAuth, testSigner } from "./helpers/overlay-auth";
import { rawExchange, RawWs } from "./helpers/raw-ws";

const HOSTNAME = "tenant-alpha.overlay.cantriplabs.com";
const TENANT = "tenant-alpha";
const KEY = Buffer.from("hosted-server-test-signing-key-0123", "utf8");

const servers: OverlayServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-w31-"));
  dirs.push(dir);
  return dir;
}

/** A hosted config over a live epoch cell, matching the loader's shape. */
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

function hostedAuth(config: HostedOverlayConfig): OverlayServerAuth {
  const signer = createHostedSigner(config);
  return {
    signer: () => signer,
    verifyClaimTicket: (token) => signer.verifyClaimTicket(token),
  };
}

function claimFor(config: HostedOverlayConfig): string {
  const signer = createHostedSigner(config);
  return signer.mint({ v: 1, scp: "doc", exp: signer.nowSeconds() + 3600 });
}

function payloadOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
}

function url(pathname: string, params: Record<string, string> = {}): URL {
  const next = new URL(`http://${HOSTNAME}${pathname}`);
  for (const [name, value] of Object.entries(params)) next.searchParams.set(name, value);
  return next;
}

const auth = { overlayAuth: hostedAuth(hostedConfig()) };

async function rawHttp(
  port: number,
  pathname: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  const lines = Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\r\n");
  const { data } = await rawExchange(port, `GET ${pathname} HTTP/1.1\r\n${lines}\r\nConnection: close\r\n\r\n`);
  const text = data.toString("utf8");
  const status = Number((text.split("\r\n")[0] ?? "").split(" ")[1] ?? 0);
  return { status, body: text.slice(text.indexOf("\r\n\r\n") + 4) };
}

async function rawUpgrade(
  port: number,
  target: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  const lines = Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\r\n");
  const { data } = await rawExchange(
    port,
    `GET ${target} HTTP/1.1\r\n${lines}\r\n` +
      "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
  );
  const text = data.toString("utf8");
  const status = Number((text.split("\r\n")[0] ?? "").split(" ")[1] ?? 0);
  return { status, body: text.slice(text.indexOf("\r\n\r\n") + 4) };
}

function hostedServer(config: HostedOverlayConfig): { server: OverlayServer; dir: string } {
  const dir = tmpdir();
  const server = new OverlayServer(() => [], new Logger(null), {
    auth: hostedAuth(config),
    host: "127.0.0.1",
    guard: { mode: "hosted", publicHostname: config.hostname },
  });
  servers.push(server);
  return { server, dir };
}

describe("W3.1 document auth under hosted wiring", () => {
  it("denies a key fetch even with the correct desktop root secret value", () => {
    const result = authenticateDocument({ server: auth, url: url("/overlay/chat", { key: "any-root-secret" }), page: "chat", dir: tmpdir() });
    expect(result.ok).toBe(false);
  });

  it("admits a valid claim and substitutes tickets carrying tnt/ep", () => {
    const config = hostedConfig();
    const claim = claimFor(config);
    const result = authenticateDocument({ server: { overlayAuth: hostedAuth(config) }, url: url("/overlay/chat", { claim }), page: "chat", dir: tmpdir() });
    expect(result.ok).toBe(true);
    expect(Object.keys(result.tickets)).toEqual(["chat"]);
    const payload = payloadOf(result.tickets.chat as string);
    expect(payload.tnt).toBe(TENANT);
    expect(payload.ep).toBe(3);
  });

  it("denies another tenant's claim and does not fall through to a simultaneously present valid doc", () => {
    const config = hostedConfig();
    const alphaSigner = createHostedSigner(config);
    const validDoc = alphaSigner.mintDocTicket("chat");
    const betaSigner = createTicketSigner(config.signingKey(), {
      hosted: { tenantId: "tenant-beta", epoch: () => config.claimEpoch() },
    });
    const betaClaim = betaSigner.mint({ v: 1, scp: "doc", exp: betaSigner.nowSeconds() + 3600 });
    const result = authenticateDocument({
      server: { overlayAuth: hostedAuth(config) },
      url: url("/overlay/chat", { claim: betaClaim, doc: validDoc }),
      page: "chat",
      dir: tmpdir(),
    });
    expect(result.ok).toBe(false);
  });

  it("a claim ticket is denied by the ordinary doc branch and admitted by the claim branch", () => {
    const config = hostedConfig();
    const claim = claimFor(config);
    const docBranch = authenticateDocument({ server: { overlayAuth: hostedAuth(config) }, url: url("/overlay/chat", { doc: claim }), page: "chat", dir: tmpdir() });
    expect(docBranch.ok).toBe(false);
    const claimBranch = authenticateDocument({ server: { overlayAuth: hostedAuth(config) }, url: url("/overlay/chat", { claim }), page: "chat", dir: tmpdir() });
    expect(claimBranch.ok).toBe(true);
  });

  it("hosted wiring does not admit a ?ticket= parameter", () => {
    const config = hostedConfig();
    const result = authenticateDocument({
      server: { overlayAuth: hostedAuth(config) },
      url: url("/overlay/chat", { ticket: claimFor(config) }),
      page: "chat",
      dir: tmpdir(),
    });
    expect(result.ok).toBe(false);
  });

  it("desktop wiring ignores both ?ticket= and ?claim=", () => {
    for (const param of ["ticket", "claim"]) {
      const result = authenticateDocument({
        server: { overlayAuth: testAuth() },
        url: url("/overlay/chat", { [param]: testSigner().mintSocketTicket("chat") }),
        page: "chat",
        dir: tmpdir(),
      });
      expect(result.ok, param).toBe(false);
    }
  });
});

describe("W3.1 hosted server guard", () => {
  it("passes the tenant Host and https Origin to auth, which refuses without a ticket", async () => {
    const { server, dir } = hostedServer(hostedConfig());
    server.registerRoute("GET", "/overlay/chat", (_req, res, requestUrl) => {
      if (!authenticateDocument({ server, url: requestUrl, page: "chat", dir }).ok) {
        sendDocumentRefusal(res);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    const port = await server.start(0);
    const passed = await rawHttp(port, "/overlay/chat", {
      Host: HOSTNAME,
      Origin: `https://${HOSTNAME}`,
    });
    expect(passed.status).toBe(401);

    const withPort = await rawHttp(port, "/overlay/chat", { Host: `${HOSTNAME}:443` });
    expect(withPort.status).toBe(401);
  });

  it("admits a claim end-to-end through the hosted guard", async () => {
    const config = hostedConfig();
    const { server, dir } = hostedServer(config);
    server.registerRoute("GET", "/overlay/chat", (_req, res, requestUrl) => {
      const result = authenticateDocument({ server, url: requestUrl, page: "chat", dir });
      if (!result.ok) {
        sendDocumentRefusal(res);
        return;
      }
      const body = JSON.stringify(result.tickets);
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
    });
    const port = await server.start(0);
    const claim = claimFor(config);
    const allowed = await rawHttp(port, `/overlay/chat?claim=${encodeURIComponent(claim)}`, {
      Host: HOSTNAME,
      Origin: `https://${HOSTNAME}`,
    });
    expect(allowed.status).toBe(200);
    const tickets = JSON.parse(allowed.body) as Record<string, string>;
    expect(payloadOf(tickets.chat as string).tnt).toBe(TENANT);
  });

  it("rejects a wrong Host and a non-https Origin with the loopback guard's 403", async () => {
    const { server } = hostedServer(hostedConfig());
    const port = await server.start(0);
    const wrongHost = await rawHttp(port, "/health", { Host: "evil.example.com" });
    expect(wrongHost.status).toBe(403);
    const loopbackHost = await rawHttp(port, "/health", { Host: "127.0.0.1" });
    expect(loopbackHost.status).toBe(403);
    const httpOrigin = await rawHttp(port, "/health", { Host: HOSTNAME, Origin: `http://${HOSTNAME}` });
    expect(httpOrigin.status).toBe(403);
    const portOrigin = await rawHttp(port, "/health", { Host: HOSTNAME, Origin: `https://${HOSTNAME}:443` });
    expect(portOrigin.status).toBe(403);
  });

  it("admits a hosted socket upgrade and refuses a desktop ticket with the identical empty 401", async () => {
    const config = hostedConfig();
    const { server } = hostedServer(config);
    const port = await server.start(0);
    const hostedSigner = createHostedSigner(config);
    const good = await RawWs.connect(port, `/ws?ticket=${hostedSigner.mintSocketTicket("chat")}`, {
      host: HOSTNAME,
      origin: `https://${HOSTNAME}`,
    });
    expect(server.clientCount("/ws")).toBe(1);
    await good.until((data) => data.toString("utf8").includes("\"type\":\"hello\""));
    good.destroy();

    const desktopTicket = testSigner().mintSocketTicket("chat");
    const desktopAtHosted = await rawUpgrade(
      port,
      `/ws?ticket=${desktopTicket}`,
      { Host: HOSTNAME },
    );
    const missing = await rawUpgrade(port, "/ws", { Host: HOSTNAME });
    expect(desktopAtHosted.status).toBe(401);
    expect(missing.status).toBe(401);
    expect(desktopAtHosted.body).toBe("");
    expect(desktopAtHosted.body).toBe(missing.body);
  });

  it("rejects a desktop-host upgrade at the hosted guard", async () => {
    const { server } = hostedServer(hostedConfig());
    const port = await server.start(0);
    const hostedSigner = createHostedSigner(hostedConfig());
    const result = await rawUpgrade(port, `/ws?ticket=${hostedSigner.mintSocketTicket("chat")}`, {
      Host: `127.0.0.1:${port}`,
    });
    expect(result.status).toBe(403);
  });
});

describe("W3.1 hosted runtime construction", () => {
  it("writes no overlay-auth.json and refuses keyed URLs and desktop rotation", async () => {
    const dir = tmpdir();
    const runtime = new RuntimeCore({ dir, version: "0.0.0-test", hostedOverlay: hostedConfig() });
    expect(fs.existsSync(path.join(dir, "overlay-auth.json"))).toBe(false);
    expect(() => runtime.overlayKeyedUrls()).toThrow(/hosted mode/);
    await expect(runtime.rotateOverlayAuth()).rejects.toThrow(/control-plane/);
    const server = (runtime as unknown as { server: OverlayServer }).server;
    expect(server.host).toBe("127.0.0.1");
  });
});
