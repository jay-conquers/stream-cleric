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

export interface ImportPreview {
  source: ImportSource;
  commands: BotCommand[];
  timers: BotTimer[];
  effects: ImportedMapping[];
  twitchRewards: TwitchRewardDraft[];
  /** The imported filter set, or null when the source carried no filters. */
  filters: BotFilters | null;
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
