import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DeskHost } from "../src/main/desk-host";
import { applyPageTickets, authenticateDocument, mediaTicketAllowed, pageScopes } from "../src/main/overlay-documents";
import { createHostedSigner, type HostedOverlayConfig } from "../src/main/overlay-hosted";
import { createTicketSigner } from "../src/main/overlay-tickets";
import { RedeemEngine } from "../src/main/redeems/engine";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { OverlayServer, type OverlayServerAuth } from "../src/main/server";
import { ShoutoutClips } from "../src/main/shoutout-clips";
import { TWITCH_CLIP_GQL } from "../src/shared/shoutout-clip";
import { withDocTicket } from "../src/shared/media-ticket";
import { Logger } from "../src/shared/logger";
import type { AppContext } from "../src/main/stages/types";
import type { ChatMessage, AppEvent, WithoutSeq } from "../src/shared/types";
import { flushDurableWrites } from "../src/shared/durable-write";
import { testAuth } from "./helpers/overlay-auth";

const VERSION = "0.48.0";
const TENANT = "tenant-alpha";
const HOSTNAME = "tenant-alpha.overlay.cantriplabs.com";
const KEY = Buffer.from("w34-media-test-signing-key-32b", "utf8");

const servers: OverlayServer[] = [];
const sockets: WebSocket[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  await flushDurableWrites();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-w34-"));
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
    hosted: true,
  };
}

function claimFor(config: HostedOverlayConfig): string {
  const signer = createHostedSigner(config);
  return signer.mint({ v: 1, scp: "doc", exp: signer.nowSeconds() + 3600 });
}

function hostedServer(config: HostedOverlayConfig): OverlayServer {
  const server = new OverlayServer(() => [], new Logger(null), { auth: hostedAuth(config) });
  servers.push(server);
  return server;
}

function documentUrl(pathname: string, params: Record<string, string>): URL {
  const url = new URL(`http://127.0.0.1${pathname}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url;
}

function ticketSetFrom(html: string): Record<string, string> {
  const match = /scTickets\s*=\s*(\{[^\n]*\});/.exec(html);
  if (!match) throw new Error("the served page did not carry a ticket set");
  return JSON.parse(match[1] ?? "{}") as Record<string, string>;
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

function engineContext(dir: string, server: OverlayServer): AppContext {
  const events: WithoutSeq<AppEvent>[] = [];
  return {
    host: new DeskHost(),
    version: VERSION,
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
}

async function startRedeemMedia(server: OverlayServer, dir: string): Promise<number> {
  writeRedeemRig(dir);
  const engine = new RedeemEngine(engineContext(dir, server));
  await engine.start();
  return server.start(0);
}

// --- Shoutout harness -------------------------------------------------------

const CLIP_BYTES = Buffer.from("w34-clip-bytes");

function clipFetch(input: string | URL | Request): Promise<Response> {
  const url = String(input);
  if (url === TWITCH_CLIP_GQL) {
    return Promise.resolve(new Response(JSON.stringify({
      data: {
        clip: {
          playbackAccessToken: { signature: "sig", value: "tok" },
          videoQualities: [{ quality: "720", sourceURL: "https://cdn.example/clip.mp4" }],
        },
      },
    }), { status: 200, headers: { "content-type": "application/json" } }));
  }
  return Promise.resolve(new Response(CLIP_BYTES, {
    status: 200,
    headers: { "content-type": "video/mp4", "content-length": String(CLIP_BYTES.length) },
  }));
}

function soMessage(): ChatMessage {
  return {
    id: `so-${Date.now()}-${Math.random()}`,
    platform: "twitch",
    channel: "example",
    username: "coolmod",
    displayName: "CoolMod",
    authorId: "8",
    color: "#fff",
    badges: [{ kind: "mod", label: "mod" }],
    segments: [],
    plainText: "!so ace",
    timestamp: Date.now(),
    kind: "chat",
  };
}

interface ShoutoutHarness {
  clips: ShoutoutClips;
  port: number;
  plays: Array<Record<string, unknown>>;
}

async function startShoutouts(server: OverlayServer, dir: string): Promise<ShoutoutHarness> {
  const clips = new ShoutoutClips({
    dir: () => dir,
    helix: {
      async getUser(login: string) {
        return { id: "1", login, displayName: "Ace" };
      },
      async listClips() {
        return {
          data: [{
            id: "AceClipOne",
            title: "A raid clip",
            view_count: 4,
            created_at: "2024-01-02T00:00:00Z",
            duration: 12,
            is_featured: false,
          }],
        };
      },
    },
    server,
    log: new Logger(null),
    fetchImpl: clipFetch as typeof fetch,
    audience: () => ({ mods: true, vips: false, subscribers: false, followers: false, everyone: false }),
    follows: async () => "yes",
    raidDelaySec: () => 0,
    expectRaidSpeech: () => false,
    speechLock: () => null,
  });
  const port = await server.start(0);
  const plays: Array<Record<string, unknown>> = [];
  const ticket = server.overlayAuth.signer().mintSocketTicket("alerts");
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/alerts?ticket=${encodeURIComponent(ticket)}`);
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("overlay socket failed")));
  });
  socket.addEventListener("message", (event) => {
    const body = JSON.parse(String(event.data)) as Record<string, unknown>;
    if (body.type === "shoutout-play") plays.push(body);
  });
  await clips.save({ player: "clean", raidEnabled: true, maxSeconds: 30 });
  return { clips, port, plays };
}

async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting for the shoutout clip");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// --- Tests ------------------------------------------------------------------

describe("W3.4 hosted media credential", () => {
  it("serves redeem media with a valid doc ticket and refuses every other shape", async () => {
    const config = hostedConfig();
    const signer = createHostedSigner(config);
    const server = hostedServer(config);
    const dir = tmpdir();
    const port = await startRedeemMedia(server, dir);
    const doc = signer.mintDocTicket("alerts");

    const ok = await fetch(`http://127.0.0.1:${port}/overlay/media/reward-1?job=job-1&doc=${encodeURIComponent(doc)}`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("RIFF....WAVE");

    // Parameter order is not part of the check.
    const reordered = await fetch(`http://127.0.0.1:${port}/overlay/media/reward-1?doc=${encodeURIComponent(doc)}&job=job-1`);
    expect(reordered.status).toBe(200);

    // Both page audiences the media routes serve are accepted: the standalone
    // alerts page and the combined page that embeds it.
    const combinedDoc = signer.mintDocTicket("combined");
    const combined = await fetch(`http://127.0.0.1:${port}/overlay/media/reward-1?doc=${encodeURIComponent(combinedDoc)}`);
    expect(combined.status).toBe(200);

    const now = Math.floor(Date.now() / 1000);
    const refused = {
      missing: "",
      garbage: "v1.not-a-token",
      otherTenant: createHostedSigner(hostedConfig({ tenantId: "tenant-beta" })).mintDocTicket("alerts"),
      expired: createHostedSigner(config, { nowSeconds: () => now - 7200 }).mintDocTicket("alerts"),
      socketScope: signer.mintSocketTicket("alerts"),
      // W3.5/F7: a doc ticket minted for another page's audience is foreign.
      foreignAudience: signer.mintDocTicket("chat"),
      // A doc ticket with no audience at all is not a media credential. The
      // binding keeps it out of the claim-ticket shape, so it reaches the doc
      // branch and fails the audience check rather than verifying as a claim.
      missingAudience: signer.mint({ v: 1, scp: "doc", exp: now + 600, preset: "default" }),
    };
    const bodies = new Set<string>();
    for (const [label, ticket] of Object.entries(refused)) {
      const target = `http://127.0.0.1:${port}/overlay/media/reward-1${ticket ? `?doc=${encodeURIComponent(ticket)}` : ""}`;
      const res = await fetch(target);
      expect(res.status, label).toBe(401);
      expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
      bodies.add(await res.text());
    }
    // The refusal does not leak file existence and is one identical response.
    const missingId = await fetch(`http://127.0.0.1:${port}/overlay/media/no-such-reward`);
    expect(missingId.status).toBe(401);
    bodies.add(await missingId.text());
    expect(bodies.size).toBe(1);
  });

  it("admits a valid claim ticket as ?doc= and routes claim-shaped tokens through the claim verifier", async () => {
    const config = hostedConfig();
    const signer = createHostedSigner(config);
    const server = hostedServer(config);
    const dir = tmpdir();
    const port = await startRedeemMedia(server, dir);
    const now = Math.floor(Date.now() / 1000);

    // A claim ticket presented as the media credential verifies through
    // verifyClaimTicket, not the ordinary doc branch.
    const claim = claimFor(config);
    const ok = await fetch(`http://127.0.0.1:${port}/overlay/media/reward-1?doc=${encodeURIComponent(claim)}`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("RIFF....WAVE");

    const refused = {
      // Claim-shaped, but another tenant: the claim verifier refuses it, and it
      // cannot fall through to the doc branch (no aud).
      wrongTenant: createHostedSigner(hostedConfig({ tenantId: "tenant-beta" })).mint({ v: 1, scp: "doc", exp: now + 3600 }),
      // Claim-shaped with the wrong scope: verifyClaimTicket refuses it.
      wrongScope: signer.mint({ v: 1, scp: "chat", exp: now + 3600 }),
      // Claim-shaped, expired beyond the leeway.
      expired: createHostedSigner(config, { nowSeconds: () => now - 100 }).mint({ v: 1, scp: "doc", exp: now - 50 }),
    };
    const bodies = new Set<string>();
    for (const [label, ticket] of Object.entries(refused)) {
      const res = await fetch(`http://127.0.0.1:${port}/overlay/media/reward-1?doc=${encodeURIComponent(ticket)}`);
      expect(res.status, label).toBe(401);
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
  });

  it("applies the hosted 30 s expiry leeway to media credentials", async () => {
    const config = hostedConfig();
    const server = hostedServer(config);
    const dir = tmpdir();
    const port = await startRedeemMedia(server, dir);
    const now = Math.floor(Date.now() / 1000);

    const insideLeeway = createHostedSigner(config, { nowSeconds: () => now - 35 }).mint({ v: 1, scp: "doc", exp: now - 5, aud: "alerts" });
    expect((await fetch(`http://127.0.0.1:${port}/overlay/media/reward-1?doc=${encodeURIComponent(insideLeeway)}`)).status).toBe(200);

    const pastLeeway = createHostedSigner(config, { nowSeconds: () => now - 70 }).mint({ v: 1, scp: "doc", exp: now - 40, aud: "alerts" });
    expect((await fetch(`http://127.0.0.1:${port}/overlay/media/reward-1?doc=${encodeURIComponent(pastLeeway)}`)).status).toBe(401);
  });

  it("serves a shoutout clip with a valid doc ticket and refuses every other shape", async () => {
    const config = hostedConfig();
    const signer = createHostedSigner(config);
    const server = hostedServer(config);
    const dir = tmpdir();
    const harness = await startShoutouts(server, dir);
    const now = Math.floor(Date.now() / 1000);

    // A missing credential is refused before any id lookup: the same 401 for a
    // real-looking id and for one that cannot exist.
    const bodies = new Set<string>();
    for (const id of ["a".repeat(32), "not-an-id"]) {
      const res = await fetch(`http://127.0.0.1:${harness.port}/overlay/shoutout-clip/${id}`);
      expect(res.status).toBe(401);
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);

    // A held clip exists by now: offer one and wait for its local id.
    harness.clips.offer(soMessage());
    await waitFor(() => harness.plays.length === 1);
    const id = String(harness.plays[0]?.id ?? "");
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    const doc = signer.mintDocTicket("alerts");
    const ok = await fetch(`http://127.0.0.1:${harness.port}/overlay/shoutout-clip/${id}?doc=${encodeURIComponent(doc)}`);
    expect(ok.status).toBe(200);
    expect(Buffer.from(await ok.arrayBuffer())).toEqual(CLIP_BYTES);

    const refused = {
      garbage: "v1.not-a-token",
      otherTenant: createHostedSigner(hostedConfig({ tenantId: "tenant-beta" })).mintDocTicket("alerts"),
      expired: createHostedSigner(config, { nowSeconds: () => now - 7200 }).mintDocTicket("alerts"),
      socketScope: signer.mintSocketTicket("alerts"),
      foreignAudience: signer.mintDocTicket("chat"),
      missingAudience: signer.mint({ v: 1, scp: "doc", exp: now + 600, preset: "default" }),
    };
    for (const [label, ticket] of Object.entries(refused)) {
      const res = await fetch(`http://127.0.0.1:${harness.port}/overlay/shoutout-clip/${id}?doc=${encodeURIComponent(ticket)}`);
      expect(res.status, label).toBe(401);
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
    harness.clips.stop();
  });
});

describe("W3.4 page credential", () => {
  it("mints a doc ticket into the hosted alerts and combined pages, and appends it to media URLs", () => {
    const config = hostedConfig();
    const signer = createHostedSigner(config);
    const claim = claimFor(config);
    const auth = { overlayAuth: hostedAuth(config) };

    const alerts = authenticateDocument({ server: auth, url: documentUrl("/overlay/alerts", { claim }), page: "alerts", dir: tmpdir() });
    expect(alerts.ok).toBe(true);
    expect(Object.keys(alerts.tickets)).toEqual(["alerts", "doc"]);
    const alertsDoc = signer.verify(alerts.tickets.doc ?? "");
    expect(alertsDoc).toMatchObject({ scp: "doc", aud: "alerts", tnt: TENANT, ep: 3 });

    const page = buildAlertsPage(VERSION).html;
    const html = applyPageTickets(page, alerts.tickets);
    const set = ticketSetFrom(html);
    expect(set.doc).toBe(alerts.tickets.doc);
    expect(withDocTicket("/overlay/media/reward-1?job=job-1", set)).toBe(
      `/overlay/media/reward-1?job=job-1&doc=${encodeURIComponent(alerts.tickets.doc ?? "")}`,
    );
    expect(withDocTicket(`/overlay/shoutout-clip/${"b".repeat(32)}`, set)).toBe(
      `/overlay/shoutout-clip/${"b".repeat(32)}?doc=${encodeURIComponent(alerts.tickets.doc ?? "")}`,
    );

    // The script builds redeem-media URLs through the helper and gives the
    // shoutout player the page ticket set; no ticket means no credential.
    expect(page).toContain('const url = withDocTicket("/overlay/media/" + encodeURIComponent(job.rewardId) + "?job=" + encodeURIComponent(job.id), scTickets);');
    expect(page).toContain("clipUrl = withDocTicket(options.clipPrefix + id, options.tickets ? options.tickets() : null);");
    expect(page).toContain("tickets: function() {");
    expect(page).toContain("return scTickets;");
    expect(withDocTicket("/overlay/media/reward-1?job=job-1", {})).toBe("/overlay/media/reward-1?job=job-1");

    const combined = authenticateDocument({ server: auth, url: documentUrl("/overlay", { claim }), page: "combined", dir: tmpdir() });
    expect(combined.ok).toBe(true);
    expect(Object.keys(combined.tickets)).toContain("doc");
    expect(signer.verify(combined.tickets.doc ?? "")?.scp).toBe("doc");

    expect(pageScopes("alerts", true)).toEqual(["alerts", "doc"]);
    expect(pageScopes("combined", true)).toContain("doc");
    expect(pageScopes("chat", true)).not.toContain("doc");
    expect(pageScopes("tts", true)).not.toContain("doc");
    expect(pageScopes("alerts")).toEqual(["alerts"]);
    expect(pageScopes("combined")).toEqual(["chat", "alerts", "tts", "polls", "layout"]);
  });

  it("desktop pages carry no doc ticket and desktop media serves bare, exactly as before", async () => {
    const signer = createTicketSigner(KEY);
    const dir = tmpdir();
    const alerts = authenticateDocument({
      server: { overlayAuth: { signer: () => signer, verifyRootKey: () => true } },
      url: documentUrl("/overlay/alerts", { key: "desktop-key" }),
      page: "alerts",
      dir,
    });
    expect(alerts.ok).toBe(true);
    expect(Object.keys(alerts.tickets)).toEqual(["alerts"]);
    expect(ticketSetFrom(applyPageTickets(buildAlertsPage(VERSION).html, alerts.tickets))).not.toHaveProperty("doc");
    expect(withDocTicket("/overlay/media/reward-1?job=job-1", alerts.tickets)).toBe("/overlay/media/reward-1?job=job-1");

    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    servers.push(server);
    const mediaDir = tmpdir();
    const port = await startRedeemMedia(server, mediaDir);
    const media = await fetch(`http://127.0.0.1:${port}/overlay/media/reward-1`);
    expect(media.status).toBe(200);
    expect(await media.text()).toBe("RIFF....WAVE");
    expect(mediaTicketAllowed(server.overlayAuth, new URL(`http://127.0.0.1:${port}/overlay/media/reward-1`))).toBe(true);
  });

  it("serves desktop shoutout clips with no ticket, exactly as before", async () => {
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    servers.push(server);
    const harness = await startShoutouts(server, tmpdir());
    harness.clips.offer(soMessage());
    await waitFor(() => harness.plays.length === 1);
    const id = String(harness.plays[0]?.id ?? "");
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    const res = await fetch(`http://127.0.0.1:${harness.port}/overlay/shoutout-clip/${id}`);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(CLIP_BYTES);
    harness.clips.stop();
  });
});
