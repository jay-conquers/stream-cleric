/**
 * The Bot page's protection preset. A preset is only a batch of ordinary
 * filter writes: it owns the enabled/action/timeout fields of the three rules
 * (and the two thresholds on caps and symbols), and never touches the word
 * lists, the permit time, the platform target, or any later per-filter
 * exemption. Every owned field stays editable underneath the preset.
 */
import type { BotFilters } from "./bot-model.ts";

export type ProtectionLevel = "off" | "light" | "standard" | "strict";

/** The level the rules currently match, or `custom` when they match none. */
export type ProtectionPreset = ProtectionLevel | "custom";

export interface ProtectionLevelDefinition {
  id: ProtectionLevel;
  label: string;
  /**
   * The rules this level writes. `off` is null because it writes only the
   * three `enabled` flags and leaves every other field as it is.
   */
  rules: Pick<BotFilters, "links" | "caps" | "symbols"> | null;
}

export const PROTECTION_LEVELS: readonly ProtectionLevelDefinition[] = [
  { id: "off", label: "Off", rules: null },
  {
    id: "light",
    label: "Light",
    rules: {
      links: { enabled: true, action: "delete", timeoutSec: 30 },
      caps: { enabled: true, action: "delete", timeoutSec: 30, minLength: 20, maxPercent: 90 },
      symbols: { enabled: true, action: "delete", timeoutSec: 30, minLength: 20, maxPercent: 80 },
    },
  },
  {
    id: "standard",
    label: "Standard",
    rules: {
      links: { enabled: true, action: "timeout", timeoutSec: 120 },
      caps: { enabled: true, action: "timeout", timeoutSec: 60, minLength: 16, maxPercent: 80 },
      symbols: { enabled: true, action: "timeout", timeoutSec: 60, minLength: 16, maxPercent: 70 },
    },
  },
  {
    id: "strict",
    label: "Strict",
    rules: {
      links: { enabled: true, action: "timeout", timeoutSec: 300 },
      caps: { enabled: true, action: "timeout", timeoutSec: 120, minLength: 10, maxPercent: 70 },
      symbols: { enabled: true, action: "timeout", timeoutSec: 120, minLength: 10, maxPercent: 60 },
    },
  },
];

/**
 * The level the stored rules match, derived from the owned fields only.
 * A rule's word lists, permit time, platform target, the `presetDecided` flag,
 * and any other setting never change the answer: two installs with the same
 * three rules read the same level.
 */
export function protectionPresetOf(filters: BotFilters): ProtectionPreset {
  // Every rule off is Off whatever the other fields say, including a state
  // whose leftover thresholds happen to match one of the levels.
  if (!filters.links.enabled && !filters.caps.enabled && !filters.symbols.enabled) return "off";
  for (const level of PROTECTION_LEVELS) {
    if (level.rules && sameOwnedFields(filters, level.rules)) return level.id;
  }
  return "custom";
}

/**
 * The rule objects to write for a level. `off` needs the current filters so
 * it can flip only the three switches and keep the thresholds a streamer may
 * turn back on later.
 */
export function protectionPatch(
  level: ProtectionLevel,
  filters: BotFilters,
): Pick<BotFilters, "links" | "caps" | "symbols"> {
  const definition = PROTECTION_LEVELS.find((item) => item.id === level);
  if (!definition?.rules) {
    return {
      links: { ...filters.links, enabled: false },
      caps: { ...filters.caps, enabled: false },
      symbols: { ...filters.symbols, enabled: false },
    };
  }
  return {
    links: { ...definition.rules.links },
    caps: { ...definition.rules.caps },
    symbols: { ...definition.rules.symbols },
  };
}

/** True when every field a level owns is exactly what the filters hold. */
function sameOwnedFields(
  filters: BotFilters,
  rules: Pick<BotFilters, "links" | "caps" | "symbols">,
): boolean {
  return (
    sameLinkFields(filters.links, rules.links) &&
    sameRatioFields(filters.caps, rules.caps) &&
    sameRatioFields(filters.symbols, rules.symbols)
  );
}

function sameLinkFields(rule: BotFilters["links"], level: BotFilters["links"]): boolean {
  return rule.enabled === level.enabled && rule.action === level.action && rule.timeoutSec === level.timeoutSec;
}

function sameRatioFields(rule: BotFilters["caps"], level: BotFilters["caps"]): boolean {
  return (
    sameLinkFields(rule, level) &&
    rule.minLength === level.minLength &&
    rule.maxPercent === level.maxPercent
  );
}
