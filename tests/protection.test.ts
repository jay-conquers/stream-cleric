import { describe, expect, it } from "vitest";
import { defaultFilters } from "../packages/bot/src/model";
import type { BotFilters } from "../src/shared/bot-model";
import { PROTECTION_LEVELS, protectionPatch, protectionPresetOf, type ProtectionLevel } from "../src/shared/protection";

const ENABLED_LEVELS: ProtectionLevel[] = ["light", "standard", "strict"];

describe("the protection preset", () => {
  it("offers Off, Light, Standard, and Strict, in that order", () => {
    expect(PROTECTION_LEVELS.map((level) => level.id)).toEqual(["off", "light", "standard", "strict"]);
  });

  it("derives each level back after applying its patch to the default filters", () => {
    for (const level of ENABLED_LEVELS) {
      const filters = { ...defaultFilters(), ...protectionPatch(level, defaultFilters()) };
      expect(protectionPresetOf(filters)).toBe(level);
    }
    const off = { ...defaultFilters(), ...protectionPatch("off", defaultFilters()) };
    expect(protectionPresetOf(off)).toBe("off");
  });

  it("reads Off whenever all three rules are disabled, whatever the other fields say", () => {
    const filters: BotFilters = {
      ...defaultFilters(),
      links: { enabled: false, action: "timeout", timeoutSec: 999 },
      caps: { enabled: false, action: "timeout", timeoutSec: 999, minLength: 5, maxPercent: 100 },
      symbols: { enabled: false, action: "delete", timeoutSec: 5, minLength: 200, maxPercent: 10 },
    };
    expect(protectionPresetOf(filters)).toBe("off");
  });

  it("reads Custom when any owned field deviates by one", () => {
    const standard = { ...defaultFilters(), ...protectionPatch("standard", defaultFilters()) };
    expect(protectionPresetOf({ ...standard, caps: { ...standard.caps, maxPercent: standard.caps.maxPercent - 1 } })).toBe("custom");
    expect(protectionPresetOf({ ...standard, symbols: { ...standard.symbols, minLength: standard.symbols.minLength + 1 } })).toBe("custom");
    expect(protectionPresetOf({ ...standard, links: { ...standard.links, action: "delete" } })).toBe("custom");
    expect(protectionPresetOf({ ...standard, links: { ...standard.links, timeoutSec: standard.links.timeoutSec + 1 } })).toBe("custom");
    expect(protectionPresetOf({ ...standard, symbols: { ...standard.symbols, enabled: false } })).toBe("custom");
  });

  it("reads Custom for a mixed state: Light's links with Standard's caps", () => {
    const light = protectionPatch("light", defaultFilters());
    const standard = protectionPatch("standard", defaultFilters());
    const filters = { ...defaultFilters(), links: light.links, caps: standard.caps, symbols: standard.symbols };
    expect(protectionPresetOf(filters)).toBe("custom");
  });

  it("ignores presetDecided, permitSec, and platforms differences", () => {
    const light = { ...defaultFilters(), ...protectionPatch("light", defaultFilters()) };
    expect(protectionPresetOf({ ...light, presetDecided: true, permitSec: 300, platforms: "all" })).toBe("light");
    expect(protectionPresetOf({ ...light, presetDecided: false, permitSec: 5, platforms: "youtube" })).toBe("light");
  });

  it("turns only the three switches off, keeping the thresholds a streamer set", () => {
    const before = { ...defaultFilters(), ...protectionPatch("strict", defaultFilters()), permitSec: 45, platforms: "all" as const };
    const after = { ...before, ...protectionPatch("off", before) };
    expect(after.links).toEqual({ ...before.links, enabled: false });
    expect(after.caps).toEqual({ ...before.caps, enabled: false });
    expect(after.symbols).toEqual({ ...before.symbols, enabled: false });
    expect(after.permitSec).toBe(45);
    expect(after.platforms).toBe("all");
  });
});
