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
