import type { NormalizedChatMessage } from "./platform/types";

/**
 * The bot-to-overlay live-data bridge wire (Wave D, chat slice).
 *
 * The bot's SSE feed at `GET /api/events` speaks these frames. A snapshot is
 * always the first frame on a connection; chat and stream frames follow. The
 * message payload is the bot's own `NormalizedChatMessage`, so the feed taps
 * the chat pipeline rather than inventing a parallel shape. The overlay
 * producer translates it into the desktop chat stage's `OverlayLine` shape.
 *
 * Stream state carries only what the bot actually knows. A field the bot has
 * not observed is absent, never a placeholder: `live` is omitted while the
 * platform has not answered, viewers are absent because the bot does not track
 * them, and title/category appear only after a platform read.
 */
export type BotEventPlatform = "twitch" | "youtube" | "kick";

export interface BotStreamState {
  platform: BotEventPlatform;
  /** Omitted while the platform has not said whether the channel is live. */
  live?: boolean;
  title?: string;
  category?: string;
  /** Reserved for a later slice: the bot does not read a viewer count today. */
  viewers?: number;
}

export interface BotEventSnapshot {
  type: "snapshot";
  messages: NormalizedChatMessage[];
  /** Omitted when the bot knows nothing about the current stream state. */
  stream?: BotStreamState;
}

export type BotEventFrame =
  | BotEventSnapshot
  | { type: "chat"; message: NormalizedChatMessage }
  | { type: "stream"; state: BotStreamState };
