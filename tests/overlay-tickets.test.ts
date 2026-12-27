import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createTicketSigner,
  MAX_TICKET_TTL_S,
  type TicketClaims,
  type TicketSigner,
} from "../src/main/overlay-tickets";

const KEY = Buffer.from("ot-test-signing-key-32-bytes-0123", "utf8");
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

function signer(nowSeconds: number): TicketSigner {
  return createTicketSigner(KEY, { nowSeconds: () => nowSeconds });
}

const NOW = 1_000_000;

describe("mint claim validation (#845 / #849)", () => {
  it("throws on an exp more than MAX_TICKET_TTL_S in the future", () => {
    expect(() => signer(NOW).mint({ v: 1, scp: "chat", exp: NOW + 7200 })).toThrow(/exp/);
    expect(() => signer(NOW).mint({ v: 1, scp: "chat", exp: NOW + MAX_TICKET_TTL_S + 1 })).toThrow(/exp/);
  });

  it("throws on a string claim longer than 128 chars", () => {
    expect(() => signer(NOW).mint({ v: 1, scp: "chat", exp: NOW + 600, preset: "p".repeat(129) })).toThrow(/preset/);
    expect(() => signer(NOW).mint({ v: 1, scp: "chat", exp: NOW + 600, layout: "l".repeat(129) })).toThrow(/layout/);
  });

  it("throws on a claim key outside the allowlist", () => {
    const bad = { v: 1, scp: "chat", exp: NOW + 600, extra: "x" } as unknown as TicketClaims;
    expect(() => signer(NOW).mint(bad)).toThrow(/extra/);
  });

  it("throws on a past exp", () => {
    expect(() => signer(NOW).mint({ v: 1, scp: "chat", exp: NOW - 10 })).toThrow(/exp/);
  });

  it("throws on a bad scope or version", () => {
    expect(() => signer(NOW).mint({ v: 1, scp: "bogus" as never, exp: NOW + 600 })).toThrow(/scp/);
    expect(() => signer(NOW).mint({ v: 2, scp: "chat", exp: NOW + 600 } as unknown as TicketClaims)).toThrow(/v/);
  });

  it("the three mint* helpers still verify after validation", () => {
    const s = signer(NOW);
    const tokens = [
      s.mintSocketTicket("chat"),
      s.mintSocketTicket("chat", { preset: "vertical", ed: 1 }),
      s.mintDocTicket("chat", { preset: "default" }),
      s.mintWidgetTicket("inst-1", "conn-1"),
      s.mintWidgetDocTicket("inst-1"),
    ];
    for (const token of tokens) {
      expect(s.verify(token), token).not.toBeNull();
    }
  });
});

describe("signature trailing-bit malleability (#846)", () => {
  it("rejects a non-canonical final signature character that decodes to the same bytes", () => {
    const s = signer(NOW);
    const ticket = s.mintSocketTicket("chat");
    const [version, payload, sig] = ticket.split(".");
    const last = sig[sig.length - 1] ?? "";
    const idx = ALPHABET.indexOf(last);
    expect(idx & 3).toBe(0); // the canonical final char carries no spare bits
    // Flip one of the two spare low bits: a different char, same decoded bytes.
    const mutated = `${version}.${payload}.${sig.slice(0, -1)}${ALPHABET[idx ^ 1]}`;
    expect(mutated).not.toBe(ticket);
    expect(s.verify(mutated)).toBeNull();
  });

  it("rejects every spare-bit rendering of the final signature character", () => {
    const s = signer(NOW);
    const ticket = s.mintSocketTicket("chat");
    const [version, payload, sig] = ticket.split(".");
    const last = sig[sig.length - 1] ?? "";
    const idx = ALPHABET.indexOf(last);
    for (const spare of [1, 2, 3]) {
      const mutated = `${version}.${payload}.${sig.slice(0, -1)}${ALPHABET[idx ^ spare]}`;
      expect(s.verify(mutated), `spare=${spare}`).toBeNull();
    }
  });

  it("rejects a non-canonical final payload character (spare bits) with a valid signature", () => {
    // Find a claim whose JSON byte length leaves spare bits in the payload's
    // last base64url char, then sign the non-canonical payload with the real
    // key so the token is otherwise valid.
    const s = signer(NOW);
    let mutated: string | null = null;
    for (let n = 0; n < 20 && !mutated; n += 1) {
      const claims = { v: 1, scp: "chat", exp: NOW + 600, preset: "a".repeat(n) };
      const json = Buffer.from(JSON.stringify(claims), "utf8");
      if (json.length % 3 === 0) continue;
      const payload = json.toString("base64url");
      const last = payload[payload.length - 1] ?? "";
      const idx = ALPHABET.indexOf(last);
      const nonCanonical = payload.slice(0, -1) + ALPHABET[idx ^ 1];
      const sig = createHmac("sha256", KEY).update(`v1.${nonCanonical}`).digest("base64url");
      mutated = `v1.${nonCanonical}.${sig}`;
    }
    expect(mutated).not.toBeNull();
    expect(s.verify(mutated ?? "")).toBeNull();
  });
});
