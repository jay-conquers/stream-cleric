import type { BotCommand, BotFilters, BotTimer } from "./bot-model.ts";
import type { ImportedMapping } from "./redeems.ts";

export type ImportSource = "nightbot" | "streamelements" | "firebot" | "stream-cleric" | "generic" | "twitch" | "mixed" | "none";

export interface TwitchRewardDraft {
  id: string;
  title: string;
  cost: number;
  enabled: boolean;
}

/** A quote before its local sequence id is assigned at apply. */
export interface ImportedQuote {
  text: string;
  by: string;
  at: number;
}

/** Names already present in the current bot file, filled by the desk annotation. */
export interface ImportCollisions {
  commands: string[];
  timers: string[];
  regulars: string[];
}

/**
 * What replacing the filters object does, in plain words. An import replaces
 * the whole spam-protection settings object, not just the rules it names, so
 * the preview names the consequences before the user confirms.
 */
export interface ImportFilterDisclosure {
  /** The whole filters object is replaced, not merged. */
  replaces: boolean;
  /** The consequences, one plain sentence per entry. */
  lines: string[];
  /** The import changes the blocked-word list. That list is shared with Speech and Ask. */
  blockedWordsChanged: boolean;
  /** Blocked words the import adds to the shared list. */
  blockedWordsAdded: string[];
  /** Blocked words the import removes from the shared list. */
  blockedWordsRemoved: string[];
}

export interface ImportPreview {
  source: ImportSource;
  commands: BotCommand[];
  timers: BotTimer[];
  effects: ImportedMapping[];
  twitchRewards: TwitchRewardDraft[];
  /** The imported filter set, or null when the source carried no filters. */
  filters: BotFilters | null;
  /** What the filter replace does, or null when no filters are imported. */
  filtersChange: ImportFilterDisclosure | null;
  /** Imported regular logins, normalized. */
  regulars: string[];
  /** Imported quotes; ids are assigned at apply. */
  quotes: ImportedQuote[];
  /** Names that already exist in the current bot file. The pure builders leave this empty. */
  collisions: ImportCollisions;
  skipped: string[];
  notes: string[];
  /** The Twitch login is missing both reward scopes. Nothing was requested. */
  needsReconnect: boolean;
  /**
   * Opaque handle the main process uses to re-derive the import from the
   * source at apply time. It is never a credential and carries no import
   * fields: the renderer can echo it back, but Apply ignores every derived
   * field the renderer sends.
   */
  importId?: string;
}

/**
 * The plain-word filter disclosure a pure builder can give without reading the
 * current bot file. The desk annotation adds the blocked-word diff.
 */
export function filterReplaceDisclosure(source: ImportSource, filters: BotFilters | null): ImportFilterDisclosure | null {
  if (!filters) return null;
  const reset = source === "nightbot" || source === "streamelements";
  const lines = reset
    ? [
        "Spam protection settings will be reset to defaults: the whitelist, the link-permit window, the platform scope, and the preset choice.",
        "Then the imported blocked words, link rule, caps rule, and symbols rule will apply.",
      ]
    : ["Spam protection settings will be replaced with the imported ones, including the blocked-word list, whitelist, link permits, caps, symbols, and platform scope."];
  return {
    replaces: true,
    lines,
    blockedWordsChanged: false,
    blockedWordsAdded: [],
    blockedWordsRemoved: [],
  };
}

export interface ImportApplyResult {
  commandsAdded: number;
  timersAdded: number;
  rewardsAdded: number;
  rewardsFilled: number;
  rewardsLeft: number;
  commandsReplaced: number;
  timersReplaced: number;
  regularsAdded: number;
  quotesAdded: number;
  filtersApplied: boolean;
  skipped: string[];
  error: string;
}

/** What the bot's append-with-overwrite apply reports back, before the desk folds it into ImportApplyResult. */
export interface BotImportAddResult {
  commandsAdded: number;
  timersAdded: number;
  commandsReplaced: number;
  timersReplaced: number;
  regularsAdded: number;
  quotesAdded: number;
  filtersApplied: boolean;
  skipped: string[];
}
