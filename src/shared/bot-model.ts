/**
 * Saved bot file and the settings the window edits.
 * The desk and the bot both use these shapes. Neither imports the other's files for them.
 */
import type { PlatformTarget } from "./platform/target.ts";

export type { PlatformTarget };

export type UserLevel = "everyone" | "regular" | "sub" | "vip" | "mod" | "broadcaster";
export type FilterAction = "delete" | "timeout" | "ban";
export type BotAccountMode = "channel" | "bot";

export interface BotAccounts {
  twitch: BotAccountMode;
  youtube: BotAccountMode;
}

export interface BotCommand {
  id: string;
  name: string;
  response: string;
  enabled: boolean;
  cooldownSec: number;
  userCooldownSec: number;
  level: UserLevel;
  aliases: string[];
  /**
   * Words or phrases that fire this command inside a normal message.
   * Matched on a word boundary, ignoring case. A missing list matches nothing.
   */
  keywords?: string[];
  count: number;
  /**
   * When true this command is a counter, not a text command: its `count` is a
   * number viewers read and moderators adjust. Missing or false is a normal
   * text command whose count auto-increments on every use.
   */
  counter?: boolean;
  /** Missing or unknown values stay on Twitch, which is how older files behave. */
  platforms: PlatformTarget;
}

/** Who, besides the broadcaster, may use !so. Each box is independent. */
export interface ShoutoutAudience {
  mods: boolean;
  vips: boolean;
  subscribers: boolean;
  followers: boolean;
  everyone: boolean;
}

export interface ShoutoutSettings {
  template: string;
  /** Try Helix Send a Shoutout when the token has moderator:manage:shoutouts. */
  helix: boolean;
  /** Checked groups may use !so. The broadcaster always can. */
  audience: ShoutoutAudience;
}

export interface HelixLookup {
  kind: "followage" | "accountage" | "shoutout";
  login: string;
  /**
   * Chatter who must follow this channel before the shoutout runs.
   * Set only when no other checked group already includes them.
   */
  followerId?: string;
}

/** When a timer is allowed to post. "both" uses the live schedule and the offline schedule separately. */
export type TimerMode = "live" | "offline" | "both";
export type TimerPhase = "live" | "offline";

export interface BotTimer {
  id: string;
  name: string;
  enabled: boolean;
  /** Rotating lines. `message` is the one that will be sent next. */
  messages: string[];
  messageIndex: number;
  message: string;
  mode: TimerMode;
  intervalSec: number;
  minChatLines: number;
  linesSince: number;
  lastFiredAt: number;
  offlineIntervalSec: number;
  offlineMinChatLines: number;
  offlineLinesSince: number;
  offlineLastFiredAt: number;
  platforms: PlatformTarget;
}

export interface FilterWord {
  word: string;
  action: FilterAction;
  timeoutSec: number;
}

export interface BotFilters {
  blacklist: FilterWord[];
  whitelist: string[];
  links: { enabled: boolean; action: "delete" | "timeout"; timeoutSec: number; exemptRegulars: boolean };
  caps: { enabled: boolean; minLength: number; maxPercent: number; action: "delete" | "timeout"; timeoutSec: number; exemptRegulars: boolean };
  symbols: { enabled: boolean; minLength: number; maxPercent: number; action: "delete" | "timeout"; timeoutSec: number; exemptRegulars: boolean };
  permitSec: number;
  platforms: PlatformTarget;
  /** The blacklist section has no rule object, so one flag exempts it as a whole. */
  blacklistExemptRegulars: boolean;
  /**
   * True once the streamer has picked a protection level. Batch D's setup
   * checklist reads it; the filter rules always stay editable either way.
   */
  presetDecided: boolean;
}

export interface ModLogEntry {
  t: number;
  action: string;
  user: string;
  text: string;
  by: string;
}

export interface Quote {
  id: number;
  text: string;
  by: string;
  at: number;
}

export const THANK_KINDS = ["follow", "sub", "resub", "subgift", "cheer", "raid", "redemption"] as const;
export type ThankKind = (typeof THANK_KINDS)[number];

export interface ThankTemplate {
  enabled: boolean;
  template: string;
}

export type ThanksSettings = Record<ThankKind, ThankTemplate>;

export interface ChatHook {
  id: string;
  name: string;
  enabled: boolean;
  /** Command name without the leading !. */
  trigger: string;
  keywords: string[];
  url: string;
  method: "POST";
  secret: string;
  /** True in the settings view when a secret is stored. The secret itself is not sent to the window. */
  secretSet?: boolean;
  /** True in the portal snapshot when a URL is stored. The URL itself is a credential and is not sent to the portal. */
  urlSet?: boolean;
  timeoutMs: number;
  cooldownSec: number;
  userCooldownSec: number;
  level: UserLevel;
  /** none posts nothing. chat posts a short reply when the service returns one. */
  reply: "none" | "chat";
  /** When true, the streamer's own chat lines can fire this hook. Default false. */
  allowBroadcaster: boolean;
  platforms: PlatformTarget;
}

export interface BotFile {
  channelLogin: string;
  broadcasterId: string;
  /** YouTube channel the bot watches when it is not the signed-in channel. */
  youtubeChannelId: string;
  portalPort: number;
  bindHost: string;
  publicUrl: string;
  accounts: BotAccounts;
  /** Spend Data API quota to poll live chat. Off unless the page reader keeps failing. */
  youtubeApiPoll: boolean;
  /** Portal moderators may author commands, timers, and filters. Off unless the owner turns it on. */
  portalModeratorWrites: boolean;
  commands: BotCommand[];
  timers: BotTimer[];
  filters: BotFilters;
  quotes: Quote[];
  thanks: ThanksSettings;
  shoutout: ShoutoutSettings;
  /** External chat services. Off until a streamer turns one on. */
  hooks: ChatHook[];
  /** Login names the streamer trusts in chat. Normalized on load and save. */
  regulars: string[];
}

export interface ChatLine {
  messageId: string;
  userId: string;
  login: string;
  displayName: string;
  text: string;
  roles: UserLevel[];
  /** Login of the message this one replies to, when Twitch sent one. */
  replyLogin?: string;
}

export interface BotDecision {
  say: string[];
  deleteMessage: boolean;
  timeoutSec: number | null;
  ban: boolean;
  unban: boolean;
  targetLogin: string;
  targetUserId: string;
  log: { action: string; user: string; text: string; by: string } | null;
  permitLogin: string | null;
  permitSec: number;
  countCommandId: string | null;
  chatLine: boolean;
  /** Filled in by the service with a Helix result before the line is sent. */
  lookup: HelixLookup | null;
  /** The quote list to save, when !quote add or !quote remove changed it. */
  quotes: Quote[] | null;
  /** A counter command's new value, set when a moderator adjusted it. The service persists it. */
  counterSet: { id: string; value: number } | null;
  /**
   * The adjustment a counter command asks for, kept so the serialized step can
   * compute the landed value from the saved count (#815). `counterSet` is the
   * decide-time provisional value, used only to render a template before the
   * step runs.
   */
  counterAdjust: { id: string; args: string } | null;
}

export interface ChannelFacts {
  title: string;
  game: string;
  uptime: string;
  followage: string;
}

const DEFAULT_TEMPLATES: Record<ThankKind, string> = {
  follow: "Thanks for the follow, {user}!",
  sub: "Thanks for subscribing, {user}!",
  resub: "Thanks for resubscribing, {user}! {amount}",
  subgift: "Thanks {user} for the gift!",
  cheer: "Thanks for the cheer, {user}! {amount}",
  raid: "Welcome raiders from {user}! {amount}",
  redemption: "Thanks for the redeem, {user}!",
};

export function defaultThanks(): ThanksSettings {
  const thanks = {} as ThanksSettings;
  for (const kind of THANK_KINDS) thanks[kind] = { enabled: false, template: DEFAULT_TEMPLATES[kind] };
  return thanks;
}

export function defaultShoutout(): ShoutoutSettings {
  return {
    template: "Go follow {target} at twitch.tv/{target}! They were last playing {game}.",
    helix: true,
    audience: { mods: true, vips: false, subscribers: false, followers: false, everyone: false },
  };
}
