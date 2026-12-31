import type { Appearance } from "./appearance";
import type { OptionalCountNotices, OptionalCountSettings } from "./optional-counts";
import type { UpdateScreen } from "./app-update";
import type { FeedToggles, NoticeKind } from "./feed-toggles";
import type { SendTargets } from "./send-targets";
import type { ChatAlertSettings } from "./chat-alert";
import type { DashboardLayoutSettings } from "./dashboard";
import type { DeskNav } from "./desk-tabs";
import type { SoundTimersSnapshot } from "./sound-timers";
import type { PlatformSelection } from "./platform/selection";
import type { HighlightsSettings } from "./highlights";
import type { OverlayNoticeSettings } from "./overlay-notice";
import type { ThumbnailStyleProfile } from "./thumbnail-style";

export type { FeedToggles, NoticeKind } from "./feed-toggles";

export type Platform = "twitch" | "youtube" | "kick" | "rumble";

export type BadgeKind =
  | "mod"
  | "vip"
  | "sub"
  | "broadcaster"
  | "prime"
  | "turbo"
  | "bits"
  | "member"
  | "owner"
  | "other";

export interface ChatBadge {
  kind: BadgeKind;
  label: string;
  /** Subscriber months, when Twitch sent them. */
  detail?: string;
  /** Twitch badge set id, such as subscriber, bits, or broadcaster. */
  set?: string;
  /** Twitch badge version id from the IRC badges tag. */
  version?: string;
  /** YouTube badge image, when the chat payload included one. */
  imageUrl?: string;
}

export interface TextSegment {
  type: "text";
  text: string;
}

export interface EmoteSegment {
  type: "emote";
  text: string;
  url: string;
  source: "twitch" | "youtube" | "kick" | "bttv" | "ffz" | "7tv";
}

export type Segment = TextSegment | EmoteSegment;

export type MessageKind = "chat" | "action" | "system" | "superchat" | "membership";

export type ModActionKind =
  | "timeout"
  | "ban"
  | "unban"
  | "untimeout"
  | "delete"
  | "warn"
  | "clear"
  | "mode"
  | "mod"
  | "unmod"
  | "unban-request";

/** A moderation action. This stays in Stream Cleric's window. It is not a chat message. */
export interface ModAction {
  id: string;
  platform: Platform;
  channel: string;
  timestamp: number;
  action: ModActionKind;
  /** Display name of the moderator. Empty when the source did not name anyone. */
  actor: string;
  target: string;
  durationSeconds: number | null;
  reason: string;
  summary: string;
}

export interface ChatMessage {
  id: string;
  platform: Platform;
  channel: string;
  username: string;
  displayName: string;
  authorId?: string;
  color: string;
  badges: ChatBadge[];
  segments: Segment[];
  plainText: string;
  timestamp: number;
  kind: MessageKind;
  /** Twitch msg-id or EventSub notice_type, when this line is a notice. */
  noticeId?: string;
  /** Login of the message this one replies to. */
  replyLogin?: string;
  amount?: string;
  /** Twitch USERNOTICE system-msg, or a YouTube membership header. */
  notice?: string;
  /** Which Settings toggle hides this line. Absent on ordinary chat. */
  noticeKind?: NoticeKind;
  /**
   * Set on a cheer. EventSub channel.cheer is the source once bits:read is subscribed.
   * IRC cheers omit this, or set irc, and are the source only until that subscription is up.
   */
  cheerVia?: "irc" | "eventsub";
  /**
   * Shown in Stream Cleric's chat column only.
   * The chat overlay, alert overlay, and /api/chat/recent skip these.
   */
  deskOnly?: boolean;
  deleted?: boolean;
}

export interface Settings {
  twitchClientId: string;
  twitchChannel: string;
  youtubeChannelId: string;
  /** WebSocket address of a relay. The shared secret is not stored here. */
  kickRelayUrl: string;
  overlayPort: number;
  alwaysOnTop: boolean;
  /**
   * Kept so older settings files round-trip. Startup no longer reads a Firebot folder.
   * The key is still written by Save so an existing file is not reshaped.
   */
  autoImportFirebot: boolean;
  /** Emote providers and per-notice visibility. Missing keys stay on, except stream start and end, which stay off. */
  feed: FeedToggles;
  /** Chat-box platforms. A new install is Twitch only. Offline does not clear these. */
  sendTargets: SendTargets;
  /** Optional chime for new viewer messages. Off until turned on. */
  chatAlert: ChatAlertSettings;
  /** Platforms the desk shows and connects. Logins stay saved when one is turned off. */
  platforms: PlatformSelection;
  /** Desk appearance. Dark is the navy default. System follows the OS. */
  appearance: Appearance;
  /**
   * When true, the packaged app checks GitHub Releases once at startup.
   * Missing on an older file, which stays on. This is not a feed URL.
   */
  updateCheck: boolean;
  /**
   * Optional subscriber and member counts. Both off until the streamer turns one on.
   * Turning one on does not start a login.
   */
  optionalCounts: OptionalCountSettings;
  /**
   * The dashboard's panel order and which panels are turned off.
   * Missing on older files, which use the default layout. Turning a
   * panel off does not stop its feature; the chat column is not a panel
   * and always shows.
   */
  dashboardLayout: DashboardLayoutSettings;
  /**
   * Automatic-highlights settings. Additive: absent keys fill in from the
   * defaults, and no existing key changes meaning. This wave stores the source
   * folder and whisper model only.
   */
  highlights: HighlightsSettings;
  /**
   * The first-run migration notice for keyed overlay URLs (SA-4). Missing on
   * every pre-SA install, which is what makes the notice show once for them.
   */
  overlayNotice: OverlayNoticeSettings;
  /**
   * The streamer's Reel thumbnail style profile (#965). Null means no profile
   * for reels, and reel generation keeps the legacy recipe byte-for-byte. It
   * holds user file paths, so it never crosses the MCP settings surface.
   */
  reelThumbnailStyle: ThumbnailStyleProfile | null;
  /**
   * The streamer's VOD thumbnail style profile (#965). Null means no profile
   * for VODs, and VOD generation keeps the legacy recipe byte-for-byte. It is
   * independent of the Reel profile. It never crosses the MCP settings surface.
   */
  vodThumbnailStyle: ThumbnailStyleProfile | null;
  /**
   * Last page opened from a top-bar group. Missing opens Overlay for On stream.
   * Older files omit this. A saved Channel points name is read as Events.
   */
  nav?: DeskNav;
  windowBounds?: { x: number; y: number; width: number; height: number };
}

export interface AuthState {
  loggedIn: boolean;
  login: string | null;
  userId: string | null;
  scopes: string[];
  missingScopes: string[];
  clientIdSet: boolean;
}

export interface LoginPrompt {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  message?: string;
}

export interface ConnectionSide {
  state: "idle" | "connecting" | "connected" | "offline" | "live" | "reconnecting" | "error";
  detail: string;
  /** Concurrent viewers while that channel is live. Null when offline or unknown. */
  viewers?: number | null;
}

export interface ConnectionStatus {
  twitch: ConnectionSide;
  youtube: ConnectionSide & {
    videoId?: string;
    title?: string;
    canSend?: boolean;
    sendAccount?: string | null;
    sendHint?: string;
    /** Which YouTube setup step is still missing. Null when sending can run. */
    sendGap?: "client" | "account" | "permission" | null;
    /** Signed-in YouTube channel. Used to refuse moderating that channel's own account. */
    accountChannelId?: string | null;
    /** Set only when the saved YouTube login has to be renewed. Absent while the channel is simply offline. */
    reconnectMessage?: string | null;
  };
  kick: ConnectionSide & {
    viewers?: number | null;
    account?: string | null;
  };
  /** Read-only: Rumble's official API serves data but takes no actions. */
  rumble: ConnectionSide & {
    viewers?: number | null;
    account?: string | null;
    /** Current livestream title and primary category, from the latest poll. */
    title?: string;
    category?: string;
  };
  overlay: {
    listening: boolean;
    host: string;
    port: number;
    /** Combined, alerts, and chat pages. Supplied by the desk, not built in the window. */
    urls: { combined: string; alerts: string; chat: string };
  };
}

export interface CategoryHit {
  id: string;
  name: string;
  boxArtUrl: string;
}

export interface StreamInfo {
  title: string;
  gameId: string;
  gameName: string;
  tags: string[];
  language: string;
  live: boolean;
  viewerCount: number | null;
  startedAt: string | null;
  /** The live stream's Twitch stream id, or null when Get Streams has no row. */
  streamId?: string | null;
}

export interface StreamUpdate {
  title: string;
  gameId: string;
  tags: string[];
}

/** Omit does not distribute over a union, so this keeps each event's own fields. */
export type WithoutSeq<T> = T extends unknown ? Omit<T, "seq"> : never;

export type AppEvent =
  | { seq: number; type: "chat"; message: ChatMessage }
  | { seq: number; type: "chat-replace"; message: ChatMessage }
  | { seq: number; type: "chat-delete"; id: string }
  | { seq: number; type: "chat-clear"; platform: Platform; username?: string }
  | { seq: number; type: "status"; status: ConnectionStatus }
  | { seq: number; type: "auth"; auth: AuthState }
  | { seq: number; type: "login"; login: LoginPrompt | null }
  | { seq: number; type: "stream"; stream: StreamInfo | null }
  | { seq: number; type: "redeems"; redeems: import("./redeems").RedeemSnapshot }
  | { seq: number; type: "mod-log"; action: ModAction }
  | { seq: number; type: "mod-log-clear" }
  | { seq: number; type: "obs-health"; health: import("./obs-connection").ObsStreamHealth | null }
  | { seq: number; type: "hype-train"; train: import("./hype-train").HypeTrainView | null }
  | { seq: number; type: "unban-requests"; requests: import("./unban-requests").UnbanRequest[] }
  | { seq: number; type: "chat-settings"; settings: import("./chat-settings").ChatSettingsView | null }
  | { seq: number; type: "shield-mode"; shield: import("./chat-settings").ShieldModeView | null }
  | { seq: number; type: "blocked-terms"; terms: import("./blocked-terms").BlockedTerm[] }
  | { seq: number; type: "twitch-pin"; pin: import("./twitch-pins").TwitchPinState }
  | { seq: number; type: "toast"; tone: "error" | "ok"; text: string }
  | { seq: number; type: "external-open-failed"; url: string }
  | { seq: number; type: "tts-play-local"; deviceId: string; wavBase64: string }
  | { seq: number; type: "chat-alert" }
  | { seq: number; type: "sound-timers"; soundTimers: SoundTimersSnapshot }
  | { seq: number; type: "sound-timer-play"; volume: number; mime: string; audioBase64: string }
  | { seq: number; type: "sound-timer-stop" }
  | { seq: number; type: "app-update"; screen: UpdateScreen }
  | { seq: number; type: "optional-counts"; notices: OptionalCountNotices }
  | { seq: number; type: "actions"; screen: import("./api").ActionsScreen }
  | { seq: number; type: "event-alerts"; screen: import("./alerts").AlertsFile }
  | { seq: number; type: "alert-overlay"; connected: boolean; count: number }
  | { seq: number; type: "bot"; snapshot: import("./bot-snapshot").BotSnapshot }
  | { seq: number; type: "youtube-desk"; desk: import("./youtube/desk-state").YoutubeDeskState }
  | { seq: number; type: "overlay-screen"; screen: import("./overlay-layout").OverlayLayoutScreen }
  | { seq: number; type: "polls"; screen: import("./polls").PollScreen }
  | { seq: number; type: "overlay-live"; liveValues: Partial<Record<import("./live-snapshot").LiveValueKey, string>> }
  | { seq: number; type: "obs-connection"; obs: import("./obs-connection").ObsConnectionPublic }
  | { seq: number; type: "widget-logs"; logs: { id: string; level: "info" | "warn" | "error"; message: string }[] };

export interface AppSnapshot {
  seq: number;
  messages: ChatMessage[];
  /** Private mod log. Never included in overlay frames. */
  modLog: ModAction[];
  /** OBS stream health for the dashboard. Null while OBS is not connected. */
  obsHealth: import("./obs-connection").ObsStreamHealth | null;
  hypeTrain: import("./hype-train").HypeTrainView | null;
  /** Pending Twitch unban requests. Private; never included in overlay frames. */
  unbanRequests: import("./unban-requests").UnbanRequest[];
  /** Twitch chat settings as last read back from Helix. Null until the first read lands. */
  chatSettings: import("./chat-settings").ChatSettingsView | null;
  /** Twitch Shield Mode status as last read back or reported by EventSub. Null until known. */
  shieldMode: import("./chat-settings").ShieldModeView | null;
  /** The channel's non-private Twitch blocked terms. Private; never included in overlay frames. */
  blockedTerms: import("./blocked-terms").BlockedTerm[];
  /** The channel's current Twitch pin and whether this login can read or change it. */
  twitchPin: import("./twitch-pins").TwitchPinState;
  status: ConnectionStatus;
  auth: AuthState;
  settings: Settings;
  stream: StreamInfo | null;
  login: LoginPrompt | null;
  redeems: import("./redeems").RedeemSnapshot;
  chatOverlay: import("./chat-overlay").ChatOverlayFile;
  version: string;
  /** Plain-language notes when a saved file could not be read. Empty when every file loaded. */
  fileNotices: string[];
  /** False when no OS key store was available at startup, so logins are kept as private files only. */
  cipherAvailable: boolean;
  /** Editor notes for the optional counts. Absent values stay on the fallback. */
  optionalCountNotices: OptionalCountNotices;
}
