import { describe, expect, it } from "vitest";
import { normalizeFilters } from "../packages/bot/src/config";
import { clampInt, commandName, isYoutubeChannelId } from "../src/shared/values";

describe("shared clampInt (the bot's rule)", () => {
  it("coerces numeric strings, because hand-edited config files rely on it", () => {
    expect(clampInt("5", 0, 10, 3)).toBe(5);
    expect(clampInt("30", 1, 120, 60)).toBe(30);
    expect(clampInt(" 7 ", 0, 10, 3)).toBe(7);
  });

  it("falls back for anything that is not a number or a numeric string", () => {
    expect(clampInt(null, 0, 10, 3)).toBe(3);
    expect(clampInt(undefined, 0, 10, 3)).toBe(3);
    expect(clampInt(true, 0, 10, 3)).toBe(3);
    expect(clampInt([5], 0, 10, 3)).toBe(3);
    expect(clampInt({}, 0, 10, 3)).toBe(3);
    expect(clampInt("soon", 0, 10, 3)).toBe(3);
    expect(clampInt(Number.NaN, 0, 10, 3)).toBe(3);
    expect(clampInt(Number.POSITIVE_INFINITY, 0, 10, 3)).toBe(3);
  });

  it("rounds and clamps", () => {
    expect(clampInt(5.5, 0, 10, 3)).toBe(6);
    expect(clampInt(5.4, 0, 10, 3)).toBe(5);
    expect(clampInt(-2, 0, 10, 3)).toBe(0);
    expect(clampInt(99, 0, 10, 3)).toBe(10);
    expect(clampInt("", 1, 10, 3)).toBe(1);
  });
});

describe("shared commandName (delete invalid characters, do not stop at them)", () => {
  it("pins the cases the old copies disagreed on", () => {
    expect(commandName("my-cmd")).toBe("mycmd");
    expect(commandName("h-i")).toBe("hi");
    expect(commandName("abc def")).toBe("abcdef");
    expect(commandName("!HI")).toBe("hi");
    expect(commandName("!!shout!")).toBe("shout");
    expect(commandName("  Padded_Name  ")).toBe("padded_name");
    expect(commandName("café")).toBe("caf");
    expect(commandName("!!!")).toBe("");
    expect(commandName("a".repeat(50))).toBe("a".repeat(40));
  });
});

describe("shared isYoutubeChannelId (exactly UC plus 22)", () => {
  it("accepts only the 24-character shape", () => {
    expect(isYoutubeChannelId("UC1234567890abcdefghijkl")).toBe(true);
    expect(isYoutubeChannelId(" UC1234567890abcdefghijkl ")).toBe(true);
    expect(isYoutubeChannelId("UC1234567890abcdefghij")).toBe(false);
    expect(isYoutubeChannelId("UC1234567890abcdefghijklm")).toBe(false);
    expect(isYoutubeChannelId("uc1234567890abcdefghijkl")).toBe(false);
    expect(isYoutubeChannelId("UCshort")).toBe(false);
    expect(isYoutubeChannelId(null)).toBe(false);
    expect(isYoutubeChannelId(42)).toBe(false);
    expect(isYoutubeChannelId(undefined)).toBe(false);
  });
});

describe("bot blacklist through the shared blocked-word parser", () => {
  it("accepts a plain-string entry, which the bot's old parser dropped", () => {
    const filters = normalizeFilters({ blacklist: ["badword"] });
    expect(filters.blacklist).toEqual([{ word: "badword", action: "delete", timeoutSec: 60 }]);
  });

  it("keeps a /regex/ word and a one-letter plain word is still refused", () => {
    const filters = normalizeFilters({ blacklist: [{ word: "/spam+/" }, { word: "a" }] });
    expect(filters.blacklist).toEqual([{ word: "/spam+/", action: "delete", timeoutSec: 60 }]);
  });

  it("caps a word at 40 characters and collapses inner whitespace", () => {
    const filters = normalizeFilters({ blacklist: [{ word: ` ${"x".repeat(50)} ` }, { word: "two   words" }] });
    expect(filters.blacklist[0]?.word).toBe("x".repeat(40));
    expect(filters.blacklist[1]?.word).toBe("two words");
  });

  it("no longer coerces a string timeoutSec; a non-number gets the 60 default", () => {
    const filters = normalizeFilters({ blacklist: [{ word: "badword", action: "timeout", timeoutSec: "30" }] });
    expect(filters.blacklist).toEqual([{ word: "badword", action: "timeout", timeoutSec: 60 }]);
  });
});
