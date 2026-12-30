import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CLAIM_TICKET_MAX_TTL_S,
  createTicketSigner,
  MAX_TICKET_TTL_S,
  TICKET_EXPIRY_LEEWAY_S,
  type TicketClaims,
  type TicketSigner,
} from "../src/main/overlay-tickets";

const KEY = Buffer.from("hosted-ticket-test-signing-key-0123", "utf8");
const OTHER_KEY = Buffer.from("hosted-ticket-other-signing-key-0123", "utf8");
const TENANT = "tenant-alpha";
const NOW = 1_000_000;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

/** A hosted signer over a live epoch cell and a mutable clock, for identity/time tests. */
function hosted(over: { tenantId?: string; epoch?: number; now?: number; key?: Buffer } = {}) {
  let epoch = over.epoch ?? 7;
  let now = over.now ?? NOW;
  const signer = createTicketSigner(over.key ?? KEY, {
    nowSeconds: () => now,
    hosted: { tenantId: over.tenantId ?? TENANT, epoch: () => epoch },
  });
  return {
    signer,
    epoch: () => epoch,
    setEpoch: (n: number) => {
      epoch = n;
    },
    now: () => now,
    setNow: (n: number) => {
      now = n;
    },
  };
}

/** A desktop signer over the same key and a mutable clock. */
function desktop(now = NOW, key: Buffer = KEY): { signer: TicketSigner; setNow: (n: number) => void } {
  let clock = now;
  const signer = createTicketSigner(key, { nowSeconds: () => clock });
  return {
    signer,
    setNow: (n: number) => {
      clock = n;
    },
  };
}

function rawToken(payload: Record<string, unknown>, key: Buffer = KEY): string {
  const payloadText = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", key).update(`v1.${payloadText}`).digest("base64url");
  return `v1.${payloadText}.${sig}`;
}

function payloadOf(token: string): Record<string, unknown> {
  const payload = token.split(".")[1] ?? "";
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

describe("W3.1 hosted signer stamps tnt/ep on every mint path", () => {
  it("stamps both claims on all five mint paths and never on a desktop signer", () => {
    const h = hosted();
    const minted: Array<Record<string, unknown>> = [
      payloadOf(h.signer.mint({ v: 1, scp: "alerts", exp: NOW + 600 })),
      payloadOf(h.signer.mintSocketTicket("chat")),
      payloadOf(h.signer.mintDocTicket("chat")),
      payloadOf(h.signer.mintWidgetTicket("inst-1", "conn-1")),
      payloadOf(h.signer.mintWidgetDocTicket("inst-1")),
    ];
    for (const claims of minted) {
      expect(claims.tnt).toBe(TENANT);
      expect(claims.ep).toBe(7);
    }

    const d = desktop();
    const desktopMinted = [
      payloadOf(d.signer.mintSocketTicket("chat")),
      payloadOf(d.signer.mintDocTicket("chat")),
      payloadOf(d.signer.mintWidgetTicket("inst-1", "conn-1")),
      payloadOf(d.signer.mintWidgetDocTicket("inst-1")),
    ];
    for (const claims of desktopMinted) {
      expect(claims).not.toHaveProperty("tnt");
      expect(claims).not.toHaveProperty("ep");
    }
  });

  it("rejects a caller-supplied tnt/ep that disagrees, and stamps matching ones", () => {
    const h = hosted();
    expect(() => h.signer.mint({ v: 1, scp: "chat", exp: NOW + 600, tnt: "other" })).toThrow(/"tnt"/);
    expect(() => h.signer.mint({ v: 1, scp: "chat", exp: NOW + 600, ep: 6 })).toThrow(/"ep"/);
    const matching = h.signer.mint({ v: 1, scp: "chat", exp: NOW + 600, tnt: TENANT, ep: 7 });
    expect(payloadOf(matching).tnt).toBe(TENANT);
  });

  it("desktop mint throws when asked to produce tnt or ep", () => {
    const d = desktop();
    expect(() => d.signer.mint({ v: 1, scp: "chat", exp: NOW + 600, tnt: TENANT })).toThrow(/"tnt"/);
    expect(() => d.signer.mint({ v: 1, scp: "chat", exp: NOW + 600, ep: 3 })).toThrow(/"ep"/);
  });
});

describe("W3.1 hosted verification identity and epoch", () => {
  it("accepts its own tenant at the current epoch", () => {
    const h = hosted();
    const token = h.signer.mintSocketTicket("chat");
    expect(h.signer.verify(token)?.tnt).toBe(TENANT);
  });

  it("rejects another tenant, a stale epoch, and missing tnt/ep", () => {
    const h = hosted();
    const otherTenant = rawToken({ v: 1, scp: "chat", exp: NOW + 600, tnt: "tenant-beta", ep: 7 });
    expect(h.signer.verify(otherTenant)).toBeNull();

    const token = h.signer.mintSocketTicket("chat");
    h.setEpoch(8);
    expect(h.signer.verify(token)).toBeNull();

    const missingTnt = rawToken({ v: 1, scp: "chat", exp: NOW + 600, ep: 7 });
    expect(h.signer.verify(missingTnt)).toBeNull();
    const missingEp = rawToken({ v: 1, scp: "chat", exp: NOW + 600, tnt: TENANT });
    expect(h.signer.verify(missingEp)).toBeNull();
  });
});

describe("W3.1 cross-mode negatives", () => {
  it("a hosted ticket fails a desktop verifier and a desktop ticket fails a hosted verifier (same key)", () => {
    const h = hosted();
    const d = desktop();
    expect(d.signer.verify(h.signer.mintSocketTicket("chat"))).toBeNull();
    expect(h.signer.verify(d.signer.mintSocketTicket("chat"))).toBeNull();
  });

  it("a desktop verifier rejects tnt/ep even when validly signed by the same key", () => {
    const d = desktop();
    expect(d.signer.verify(rawToken({ v: 1, scp: "chat", exp: NOW + 600, tnt: TENANT, ep: 7 }))).toBeNull();
    expect(d.signer.verify(rawToken({ v: 1, scp: "chat", exp: NOW + 600, tnt: TENANT }))).toBeNull();
  });
});

describe("W3.1 expiry leeway", () => {
  it("hosted verify accepts at exp + 29 and rejects at exp + 30", () => {
    const h = hosted();
    const token = h.signer.mintSocketTicket("chat");
    const exp = (h.signer.verify(token) as TicketClaims).exp;
    h.setNow(exp + TICKET_EXPIRY_LEEWAY_S - 1);
    expect(h.signer.verify(token)).not.toBeNull();
    h.setNow(exp + TICKET_EXPIRY_LEEWAY_S);
    expect(h.signer.verify(token)).toBeNull();
  });

  it("claim verify accepts at exp + 29 and rejects at exp + 30", () => {
    const h = hosted();
    const exp = NOW + 100;
    const token = rawToken({ v: 1, scp: "doc", exp, tnt: TENANT, ep: 7 });
    h.setNow(exp + TICKET_EXPIRY_LEEWAY_S - 1);
    expect(h.signer.verifyClaimTicket(token)).not.toBeNull();
    h.setNow(exp + TICKET_EXPIRY_LEEWAY_S);
    expect(h.signer.verifyClaimTicket(token)).toBeNull();
  });

  it("desktop verify still rejects at exp + 1 (strict posture unchanged)", () => {
    const d = desktop();
    const token = d.signer.mintSocketTicket("chat");
    const exp = (d.signer.verify(token) as TicketClaims).exp;
    d.setNow(exp - 1);
    expect(d.signer.verify(token)).not.toBeNull();
    d.setNow(exp + 1);
    expect(d.signer.verify(token)).toBeNull();
  });
});

describe("W3.1 claim tickets", () => {
  it("verifies a well-formed claim ticket", () => {
    const h = hosted();
    const token = h.signer.mint({ v: 1, scp: "doc", exp: NOW + 3600 });
    const claims = h.signer.verifyClaimTicket(token);
    expect(claims).toEqual({ v: 1, scp: "doc", exp: NOW + 3600, tnt: TENANT, ep: 7 });
  });

  it("rejects an extra claim key, aud, a binding claim, and the wrong scope", () => {
    const h = hosted();
    const base = { v: 1, scp: "doc", exp: NOW + 3600, tnt: TENANT, ep: 7 };
    expect(h.signer.verifyClaimTicket(rawToken({ ...base, extra: "x" }))).toBeNull();
    expect(h.signer.verifyClaimTicket(rawToken({ ...base, aud: "chat" }))).toBeNull();
    expect(h.signer.verifyClaimTicket(rawToken({ ...base, preset: "vertical" }))).toBeNull();
    expect(h.signer.verifyClaimTicket(rawToken({ ...base, scp: "chat" }))).toBeNull();
  });

  it("rejects the wrong tenant, a stale epoch, and a bad signature", () => {
    const h = hosted();
    expect(h.signer.verifyClaimTicket(rawToken({ v: 1, scp: "doc", exp: NOW + 3600, tnt: "tenant-beta", ep: 7 }))).toBeNull();
    expect(h.signer.verifyClaimTicket(rawToken({ v: 1, scp: "doc", exp: NOW + 3600, tnt: TENANT, ep: 6 }))).toBeNull();
    expect(h.signer.verifyClaimTicket(rawToken({ v: 1, scp: "doc", exp: NOW + 3600, tnt: TENANT, ep: 7 }, OTHER_KEY))).toBeNull();
  });

  it("accepts the claim bound plus leeway and rejects one second beyond, and one expired past the leeway", () => {
    const h = hosted();
    const atBound = rawToken({
      v: 1,
      scp: "doc",
      exp: NOW + CLAIM_TICKET_MAX_TTL_S + TICKET_EXPIRY_LEEWAY_S,
      tnt: TENANT,
      ep: 7,
    });
    expect(h.signer.verifyClaimTicket(atBound)).not.toBeNull();
    const pastBound = rawToken({
      v: 1,
      scp: "doc",
      exp: NOW + CLAIM_TICKET_MAX_TTL_S + TICKET_EXPIRY_LEEWAY_S + 1,
      tnt: TENANT,
      ep: 7,
    });
    expect(h.signer.verifyClaimTicket(pastBound)).toBeNull();
    const expired = rawToken({ v: 1, scp: "doc", exp: NOW - TICKET_EXPIRY_LEEWAY_S - 1, tnt: TENANT, ep: 7 });
    expect(h.signer.verifyClaimTicket(expired)).toBeNull();
  });

  it("rejects a non-canonical signature encoding", () => {
    const h = hosted();
    const token = h.signer.mint({ v: 1, scp: "doc", exp: NOW + 3600 });
    const [version, payload, sig] = token.split(".");
    const last = sig?.[sig.length - 1] ?? "";
    const idx = ALPHABET.indexOf(last);
    expect(idx & 3).toBe(0);
    const mutated = `${version}.${payload}.${sig?.slice(0, -1)}${ALPHABET[idx ^ 1]}`;
    expect(mutated).not.toBe(token);
    expect(h.signer.verifyClaimTicket(mutated)).toBeNull();
  });

  it("a desktop signer never admits a claim ticket", () => {
    const d = desktop();
    const token = rawToken({ v: 1, scp: "doc", exp: NOW + 3600, tnt: TENANT, ep: 7 });
    expect(d.signer.verifyClaimTicket(token)).toBeNull();
  });
});

describe("W3.5 hosted maximum-lifetime ceiling (F8)", () => {
  it("accepts a non-claim hosted ticket at MAX_TICKET_TTL_S + 30 and rejects one second beyond", () => {
    const h = hosted();
    const atBound = rawToken({
      v: 1,
      scp: "chat",
      exp: NOW + MAX_TICKET_TTL_S + TICKET_EXPIRY_LEEWAY_S,
      tnt: TENANT,
      ep: 7,
    });
    expect(h.signer.verify(atBound)).not.toBeNull();
    const pastBound = rawToken({
      v: 1,
      scp: "chat",
      exp: NOW + MAX_TICKET_TTL_S + TICKET_EXPIRY_LEEWAY_S + 1,
      tnt: TENANT,
      ep: 7,
    });
    expect(h.signer.verify(pastBound)).toBeNull();
  });

  it("leaves the desktop verifier without a maximum-lifetime ceiling", () => {
    const d = desktop();
    // A desktop token has no tnt/ep, and the hosted-only ceiling does not apply.
    const beyond = rawToken({ v: 1, scp: "chat", exp: NOW + MAX_TICKET_TTL_S + TICKET_EXPIRY_LEEWAY_S + 1 });
    expect(d.signer.verify(beyond)).not.toBeNull();
    // The strict expiry posture is still exactly as before.
    const expired = rawToken({ v: 1, scp: "chat", exp: NOW - 1 });
    expect(d.signer.verify(expired)).toBeNull();
  });
});
