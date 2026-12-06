import type { ChatBadge, WithoutSeq, AppEvent } from "../../shared/types";
import type { ChatBus } from "../chat-bus";
import type { Logger } from "../logger";
import type { OverlayServer } from "../server";
import type { SettingsStore } from "../settings";
import type { TokenStore } from "../tokens";
import type { TwitchAuth } from "../twitch/oauth";
import type { Helix } from "../twitch/helix";
import type { DeskHost } from "../desk-host";

/**
 * Context handed to later stages. Stage 1 constructs it and then loads
 * whatever modules are listed in stages/index.ts.
 */
export interface AppContext {
  /** Engines and file notices for this desk only. */
  host: DeskHost;
  log: Logger;
  settings: SettingsStore;
  tokens: TokenStore;
  chat: ChatBus;
  server: OverlayServer;
  helix: Helix;
  auth: TwitchAuth;
  emit: (event: WithoutSeq<AppEvent>) => void;
  version: string;
  badgeImage: (badge: ChatBadge) => string | null;
  /** Lets the bot tell the desk that a YouTube account changed. */
  youtubeAuthChanged?: () => void;
  /** Chat notices, including redeems. The runtime applies toggles and keeps desk-only lines off overlays. */
  acceptChat?: (message: import("../../shared/types").ChatMessage) => void;
  /** A live channel-point redemption, separate from the chat-column copy. */
  offerRedeem?: (redemption: {
    redemptionId: string;
    rewardTitle: string;
    userName: string;
    userLogin: string;
    userId: string;
    userInput: string;
  }) => void;
  /** Cached emote URL for the loopback overlay, or null to keep the https CDN URL. */
  emoteForOverlay?: (url: string) => string | null;
  /** OBS stream and record status. Null when the socket is down. */
  noteObsOutput?: (output: { streaming: boolean; recording: boolean } | null) => void;
}

export interface StageModule {
  id: string;
  start(ctx: AppContext): Promise<void> | void;
  stop?(ctx: AppContext): Promise<void> | void;
}
