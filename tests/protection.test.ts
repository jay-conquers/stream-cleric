import { describe, expect, it } from "vitest";
import { defaultFilters } from "../packages/bot/src/model";
import type { BotFilters } from "../src/shared/bot-model";
import { PROTECTION_LEVELS, protectionPatch, protectionPresetOf, type ProtectionLevel } from "../src/shared/protection";

const ENABLED_LEVELS: ProtectionLevel[] = ["light", "standard", "strict"];

/** Merge a patch the way saveFilters does: each rule over the stored rule, so a field the patch omits (the exemption) survives. */
function applyPatch(filters: BotFilters, patch: ReturnType<typeof protectionPatch>): BotFilters {
  return {
    ...filters,
    links: { ...filters.links, ...patch.links },
    caps: { ...filters.caps, ...patch.caps },
    symbols: { ...filters.symbols, ...patch.symbols },
  };
}

describe("the protection preset", () => {
  it("offers Off, Light, Standard, and Strict, in that order", () => {
    expect(PROTECTION_LEVELS.map((level) => level.id)).toEqual(["off", "light", "standard", "strict"]);
  });

  it("derives each level back after applying its patch to the default filters", () => {
    for (const level of ENABLED_LEVELS) {
      const filters = applyPatch(defaultFilters(), protectionPatch(level, defaultFilters()));
      expect(protectionPresetOf(filters)).toBe(level);
    }
    const off = applyPatch(defaultFilters(), protectionPatch("off", defaultFilters()));
    expect(protectionPresetOf(off)).toBe("off");
  });

  it("reads Off whenever all three rules are disabled, whatever the other fields say", () => {
    const filters: BotFilters = {
      ...defaultFilters(),
      links: { enabled: false, action: "timeout", timeoutSec: 999, exemptRegulars: true },
      caps: { enabled: false, action: "timeout", timeoutSec: 999, minLength: 5, maxPercent: 100, exemptRegulars: true },
      symbols: { enabled: false, action: "delete", timeoutSec: 5, minLength: 200, maxPercent: 10, exemptRegulars: true },
    };
    expect(protectionPresetOf(filters)).toBe("off");
  });

  it("reads Custom when any owned field deviates by one", () => {
    const standard = applyPatch(defaultFilters(), protectionPatch("standard", defaultFilters()));
    expect(protectionPresetOf({ ...standard, caps: { ...standard.caps, maxPercent: standard.caps.maxPercent - 1 } })).toBe("custom");
    expect(protectionPresetOf({ ...standard, symbols: { ...standard.symbols, minLength: standard.symbols.minLength + 1 } })).toBe("custom");
    expect(protectionPresetOf({ ...standard, links: { ...standard.links, action: "delete" } })).toBe("custom");
    expect(protectionPresetOf({ ...standard, links: { ...standard.links, timeoutSec: standard.links.timeoutSec + 1 } })).toBe("custom");
    expect(protectionPresetOf({ ...standard, symbols: { ...standard.symbols, enabled: false } })).toBe("custom");
  });

  it("reads Custom for a mixed state: Light's links with Standard's caps", () => {
    const light = protectionPatch("light", defaultFilters());
    const standard = protectionPatch("standard", defaultFilters());
    const filters = {
      ...defaultFilters(),
      links: { ...defaultFilters().links, ...light.links },
      caps: { ...defaultFilters().caps, ...standard.caps },
      symbols: { ...defaultFilters().symbols, ...standard.symbols },
    };
    expect(protectionPresetOf(filters)).toBe("custom");
  });

  it("ignores presetDecided, permitSec, and platforms differences", () => {
    const light = applyPatch(defaultFilters(), protectionPatch("light", defaultFilters()));
    expect(protectionPresetOf({ ...light, presetDecided: true, permitSec: 300, platforms: "all" })).toBe("light");
    expect(protectionPresetOf({ ...light, presetDecided: false, permitSec: 5, platforms: "youtube" })).toBe("light");
  });

  it("turns only the three switches off, keeping the thresholds a streamer set", () => {
    const before = { ...applyPatch(defaultFilters(), protectionPatch("strict", defaultFilters())), permitSec: 45, platforms: "all" as const };
    const after = applyPatch(before, protectionPatch("off", before));
    expect(after.links).toEqual({ ...before.links, enabled: false });
    expect(after.caps).toEqual({ ...before.caps, enabled: false });
    expect(after.symbols).toEqual({ ...before.symbols, enabled: false });
    expect(after.permitSec).toBe(45);
    expect(after.platforms).toBe("all");
  });
});
