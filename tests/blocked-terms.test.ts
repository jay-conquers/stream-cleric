import { describe, expect, it } from "vitest";
import {
  blockedTermFromRecord,
  blockedTermProblem,
  canManageBlockedTerms,
  canReadBlockedTerms,
  sortBlockedTerms,
  type BlockedTerm,
} from "../src/shared/blocked-terms";

describe("blocked terms", () => {
  it("parses Helix rows, with a null expiry for permanent terms", () => {
    expect(
      blockedTermFromRecord(
        { id: "term-1", text: "badword", created_at: "2026-11-23T18:00:00.000Z", expires_at: null },
        999,
      ),
    ).toEqual({ id: "term-1", text: "badword", createdAt: Date.parse("2026-11-23T18:00:00.000Z"), expiresAt: null });
    expect(
      blockedTermFromRecord({ id: "term-2", text: "temp phrase", created_at: "2026-11-23T18:00:00.000Z", expires_at: "2026-12-23T18:00:00.000Z" }, 999)
        ?.expiresAt,
    ).toBe(Date.parse("2026-12-23T18:00:00.000Z"));
    expect(blockedTermFromRecord({ text: "no id" }, 999)).toBeNull();
    expect(blockedTermFromRecord({ id: "term-3" }, 999)).toBeNull();
    expect(blockedTermFromRecord(null, 999)).toBeNull();
  });

  it("enforces Twitch's 2 to 500 character window", () => {
    expect(blockedTermProblem("")).toMatch(/at least 2/);
    expect(blockedTermProblem(" x ")).toMatch(/at least 2/);
    expect(blockedTermProblem("xy")).toBeNull();
    expect(blockedTermProblem("bad phrase *")).toBeNull();
    expect(blockedTermProblem("x".repeat(500))).toBeNull();
    expect(blockedTermProblem("x".repeat(501))).toMatch(/500/);
  });

  it("reads the scopes, with manage covering reads", () => {
    expect(canManageBlockedTerms(["moderator:manage:blocked_terms"])).toBe(true);
    expect(canManageBlockedTerms(["moderator:read:blocked_terms"])).toBe(false);
    expect(canReadBlockedTerms(["moderator:read:blocked_terms"])).toBe(true);
    expect(canReadBlockedTerms(["moderator:manage:blocked_terms"])).toBe(true);
    expect(canReadBlockedTerms(undefined)).toBe(false);
  });

  it("sorts alphabetically, case-insensitive", () => {
    const terms: BlockedTerm[] = [
      { id: "2", text: "zebra", createdAt: 2, expiresAt: null },
      { id: "1", text: "Apple", createdAt: 1, expiresAt: null },
      { id: "3", text: "mango phrase", createdAt: 3, expiresAt: null },
    ];
    expect(sortBlockedTerms(terms).map((term) => term.text)).toEqual(["Apple", "mango phrase", "zebra"]);
  });
});
