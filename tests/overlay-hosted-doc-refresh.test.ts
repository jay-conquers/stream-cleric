import { afterEach, describe, expect, it } from "vitest";
import { documentAudience, mediaTicketAllowed } from "../src/main/overlay-documents";
import { createHostedSigner, type HostedOverlayConfig } from "../src/main/overlay-hosted";
import { createTicketSigner, SOCKET_SESSION_CAP_S } from "../src/main/overlay-tickets";
import { OverlayServer, type OverlayServerAuth } from "../src/main/server";
import { applyTicketRefresh } from "../src/shared/page-tickets";
import { Logger } from "../src/shared/logger";
import { RawWs, clientFrame } from "./helpers/raw-ws";
import { settle, until } from "./helpers/fetch-router";

const HOSTNAME = "tenant-alpha.overlay.cantriplabs.com";
const TENANT = "tenant-alpha";
const KEY = Buffer.from("w35-doc-refresh-test-signing-key-0123", "utf8");

const servers: OverlayServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

function hostedConfig(): HostedOverlayConfig {
  let epoch = 3;
  return {
    tenantId: TENANT,
    signingKey: () => Buffer.from(KEY),
    claimEpoch: () => epoch,
    setClaimEpoch: (n: number) => {
      if (Number.isSafeInteger(n) && n >= 0 && n > epoch) epoch = n;
    },
    bind: "127.0.0.1",
    hostname: HOSTNAME,
  };
}

function textFrames(ws: RawWs): Array<Record<string, unknown>> {
  return ws
    .frames()
    .filter((frame) => frame.opcode === 0x1)
    .map((frame) => JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>);
}

function refreshFrames(ws: RawWs, scope: string): Array<Record<string, unknown>> {
  return textFrames(ws).filter((frame) => frame.type === "ticket-refresh" && frame.scope === scope);
}

/** Answer the server's protocol pings so the raw client is not reaped. */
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

function server(auth: OverlayServerAuth, nowMs: () => number, hosted = false): OverlayServer {
  const started = new OverlayServer(() => [], new Logger(null), {
    auth,
    nowMs,
    livenessMs: 40,
    ...(hosted ? { guard: { mode: "hosted" as const, publicHostname: HOSTNAME } } : {}),
  });
  servers.push(started);
  return started;
}

describe("W3.5 doc ticket push refresh (F15)", () => {
  it("refreshes the alerts page's doc credential on the socket's refresh cadence", async () => {
    let nowSec = 1_000_000;
    const config = hostedConfig();
    const signer = createHostedSigner(config, { nowSeconds: () => nowSec });
    const started = server({
      signer: () => signer,
      verifyClaimTicket: (token) => signer.verifyClaimTicket(token),
      hosted: true,
    }, () => nowSec * 1000, true);
    const port = await started.start(0);
    const short = signer.mint({ v: 1, scp: "alerts", exp: nowSec + 5 });
    const ws = await RawWs.connect(port, `/ws/alerts?ticket=${short}`, {
      host: HOSTNAME,
      origin: `https://${HOSTNAME}`,
    });
    const stopPings = answerPings(ws);
    try {
      await until(() => refreshFrames(ws, "alerts").length >= 1, "the alerts ticket-refresh");
      await until(() => refreshFrames(ws, "doc").length >= 1, "the doc ticket-refresh");

      const socketFrame = refreshFrames(ws, "alerts")[0];
      const docFrame = refreshFrames(ws, "doc")[0];
      expect(docFrame?.type).toBe("ticket-refresh");
      expect(docFrame?.scope).toBe("doc");
      expect(typeof docFrame?.ticket).toBe("string");
      expect(typeof docFrame?.exp).toBe("number");
      const claims = signer.verify(String(docFrame?.ticket));
      expect(claims).toMatchObject({ scp: "doc", aud: documentAudience("alerts"), tnt: TENANT, ep: 3 });
      expect(claims?.exp).toBe(docFrame?.exp);

      // The page-side refresh is scope-generic: it swaps the doc entry like any
      // other scope, and the media check accepts the refreshed ticket.
      const pageTickets: Record<string, string> = { alerts: "old" };
      expect(applyTicketRefresh(pageTickets, docFrame)).toBe(true);
      expect(pageTickets.doc).toBe(docFrame?.ticket);
      const mediaUrl = new URL(`http://overlay.local/overlay/media/reward-1?doc=${encodeURIComponent(String(docFrame?.ticket))}`);
      expect(mediaTicketAllowed(started.overlayAuth, mediaUrl)).toBe(true);

      // The next socket window mints a fresh doc ticket that differs from the
      // first, so an overlay open past the doc TTL keeps a live credential.
      const socketExp = Number(socketFrame?.exp ?? 0);
      nowSec = socketExp - 50;
      await until(() => refreshFrames(ws, "doc").length >= 2, "the second doc ticket-refresh");
      const docs = refreshFrames(ws, "doc");
      expect(docs[1]?.ticket).not.toBe(docs[0]?.ticket);
      expect(signer.verify(String(docs[1]?.ticket))?.scp).toBe("doc");
    } finally {
      stopPings();
      ws.destroy();
    }
  });

  it("sends no doc frame on a desktop alerts session", async () => {
    let nowSec = 2_000_000;
    const signer = createTicketSigner(KEY, { nowSeconds: () => nowSec });
    const started = server({ signer: () => signer }, () => nowSec * 1000);
    const port = await started.start(0);
    const short = signer.mint({ v: 1, scp: "alerts", exp: nowSec + 5 });
    const ws = await RawWs.connect(port, `/ws/alerts?ticket=${short}`);
    const stopPings = answerPings(ws);
    try {
      await until(() => refreshFrames(ws, "alerts").length >= 1, "the alerts ticket-refresh");
      await settle(120);
      expect(refreshFrames(ws, "doc")).toEqual([]);
    } finally {
      stopPings();
      ws.destroy();
    }
  });

  it("keeps the doc refresh behind the socket's original 24 h origin", async () => {
    let nowSec = 3_000_000;
    const config = hostedConfig();
    const signer = createHostedSigner(config, { nowSeconds: () => nowSec });
    const started = server({
      signer: () => signer,
      verifyClaimTicket: (token) => signer.verifyClaimTicket(token),
      hosted: true,
    }, () => nowSec * 1000, true);
    const port = await started.start(0);
    const atCap = signer.mint({ v: 1, scp: "alerts", exp: nowSec + 5, orig: nowSec - SOCKET_SESSION_CAP_S });
    const ws = await RawWs.connect(port, `/ws/alerts?ticket=${atCap}`, {
      host: HOSTNAME,
      origin: `https://${HOSTNAME}`,
    });
    const stopPings = answerPings(ws);
    try {
      await settle(160);
      expect(refreshFrames(ws, "alerts")).toEqual([]);
      expect(refreshFrames(ws, "doc")).toEqual([]);
    } finally {
      stopPings();
      ws.destroy();
    }
  });
});
