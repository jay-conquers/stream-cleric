import type { BotAccountMode, BotCommand, BotFile, BotFilters, BotTimer, ModLogEntry } from "./bot-model.ts";
import type { PlatformCapabilities } from "./platform/types.ts";
import type { QuotaSnapshot } from "./platform/youtube-quota.ts";

export interface BotLoginPrompt {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
}

export interface PlatformSection {
  id: string;
  label: string;
  connected: boolean;
  status: string;
  account: string | null;
  accountMode: BotAccountMode;
  separateAccount: string | null;
  capabilities: PlatformCapabilities;
  quota: QuotaSnapshot | null;
  /** True: the bot account moderates this channel (or posts as the broadcaster).
   *  False: checked, and it does not. Null: cannot tell, not applicable, or not checked yet. */
  moderator: boolean | null;
}

/**
 * The part of a config change the desk reads. These unions mirror the bot
 * package's change record (`packages/bot/src/change-log.ts`); the desk gets a
 * projection of a `BotChangeEntry` without what the change read or left, the
 * way `log` below is a projection of the moderation log.
 */
export type BotChangeArea = "commands" | "timers" | "filters" | "hooks" | "accounts" | "platforms" | "import" | "extras" | "regulars";
export type BotChangeOp = "add" | "update" | "delete" | "replace";
export type BotChangeVia = "api" | "portal" | "desk" | "import";

/**
 * One config change as the desk's Activity view reads it. It is deliberately
 * only what a person needs to see the edit: never `before`/`after`, which can
 * carry hook secrets and whole config objects. The bot keeps those in its own
 * change record, the same way the full moderation log stays in the bot.
 */
export interface BotChangeRow {
  t: number;
  area: BotChangeArea;
  op: BotChangeOp;
  name: string;
  via: BotChangeVia;
}

/** What the bot page shows. The window receives this over IPC. The bot builds it. */
export interface BotSnapshot {
  connected: boolean;
  status: string;
  botLogin: string | null;
  channelLogin: string;
  broadcasterId: string;
  portalUrl: string;
  redirectUri: string;
  login: BotLoginPrompt | null;
  commands: BotCommand[];
  timers: BotTimer[];
  filters: BotFilters;
  quotes: BotFile["quotes"];
  thanks: BotFile["thanks"];
  shoutout: BotFile["shoutout"];
  hooks: BotFile["hooks"];
  regulars: string[];
  log: ModLogEntry[];
  changes: BotChangeRow[];
  seJwtSet: boolean;
  platforms: PlatformSection[];
  youtubeLogin: BotLoginPrompt | null;
  youtubeRedirectUri: string;
  googleClientId: string;
  googleClientSecretSet: boolean;
  googleClientFromEnv: boolean;
  youtubeApiPoll: boolean;
  portalModeratorWrites: boolean;
}
