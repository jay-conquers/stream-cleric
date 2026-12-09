import type { BotCommand, BotTimer } from "./bot-model.ts";
import type { ImportedMapping } from "./redeems.ts";

export type ImportSource = "nightbot" | "streamelements" | "firebot" | "stream-cleric" | "twitch" | "mixed" | "none";

export interface TwitchRewardDraft {
  id: string;
  title: string;
  cost: number;
  enabled: boolean;
}

export interface ImportPreview {
  source: ImportSource;
  commands: BotCommand[];
  timers: BotTimer[];
  effects: ImportedMapping[];
  twitchRewards: TwitchRewardDraft[];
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
  skipped: string[];
  error: string;
}
