/**
 * Shoutout clip rules: who can ask, which clip plays, and how the queue waits.
 * Twitch's response shapes live in shoutout-clip.ts.
 */

import type { ShoutoutAudience } from "./bot-model";
import type { TwitchClip } from "./shoutout-clip";
import { readClipPlacement, type ClipPlacement } from "./shoutout-box";

export type { ClipPlacement };

export type { ShoutoutAudience };

export const CLIP_QUEUE_LIMIT = 5;
export const CLIP_WAIT_MS = 15 * 60 * 1000;

export type ClipChoice = "random" | "views" | "latest" | "featured";
export type ClipPlayerPreference = "clean" | "official";
export type ClipSource = "command" | "raid" | "test";

export interface ShoutoutClipState extends ShoutoutClipSettings {
  volume: number;
}

export interface ShoutoutClipSettings {
  version: 1;
  player: ClipPlayerPreference;
  choice: ClipChoice;
  maxSeconds: number;
  cooldownSec: number;
  raidEnabled: boolean;
  raidMinViewers: number;
  /** Clean video is leveled while it plays. Missing means on. */
  normalizeLoudness: boolean;
  /**
   * `default` keeps the built-in top-center spot.
   * A box is used when the layout has no Shoutout clip widget.
   */
  placement: ClipPlacement;
}

export function defaultShoutoutClips(): ShoutoutClipSettings {
  return {
    version: 1,
    player: "clean",
    choice: "random",
    maxSeconds: 60,
    cooldownSec: 60,
    raidEnabled: false,
    raidMinViewers: 0,
    normalizeLoudness: true,
    placement: { kind: "default" },
  };
}

export function normalizeShoutoutClips(value: unknown): ShoutoutClipSettings {
  const base = defaultShoutoutClips();
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    version: 1,
    player: row.player === "official" ? "official" : "clean",
    choice: choiceOf(row.choice),
    maxSeconds: clamp(row.maxSeconds, 5, 180, base.maxSeconds),
    cooldownSec: clamp(row.cooldownSec, 0, 3600, base.cooldownSec),
    raidEnabled: row.raidEnabled === true,
    raidMinViewers: clamp(row.raidMinViewers, 0, 1_000_000, base.raidMinViewers),
    normalizeLoudness: row.normalizeLoudness !== false,
    placement: readClipPlacement(row.placement),
  };
}

export type ShoutoutCommand =
  | { kind: "play"; login: string }
  | { kind: "stop" }
  | { kind: "usage" }
  | { kind: "none" };

const CHANNEL = /(?:^|\s)(?:https?:\/\/(?:www\.)?twitch\.tv\/|twitch\.tv\/)([a-z0-9_]+)/i;

/** `!so`, `!shoutout`, and `!stopclip`. A bare `!so` uses the replied-to login. */
export function parseShoutoutCommand(text: string, replyLogin = ""): ShoutoutCommand {
  const trimmed = text.trim();
  if (!trimmed.startsWith("!")) return { kind: "none" };
  const space = trimmed.search(/\s/);
  const name = (space === -1 ? trimmed : trimmed.slice(0, space)).replace(/^!+/, "").toLowerCase();
  const args = space === -1 ? "" : trimmed.slice(space + 1).trim();
  if (name === "stopclip") return { kind: "stop" };
  if (name !== "so" && name !== "shoutout") return { kind: "none" };
  const login = channelLogin(args) || loginOf(replyLogin);
  if (!login) return { kind: "usage" };
  return { kind: "play", login };
}

export function defaultShoutoutAudience(): ShoutoutAudience {
  return { mods: true, vips: false, subscribers: false, followers: false, everyone: false };
}

/**
 * A saved file from the VIP checkbox: `allowVips: true` is Mods and VIPs.
 * An `audience` object wins, and an unchecked box stays off.
 */
export function shoutoutAudienceFrom(value: unknown): ShoutoutAudience {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const audience = row.audience && typeof row.audience === "object" ? (row.audience as Record<string, unknown>) : null;
  if (audience) {
    return {
      mods: audience.mods === true,
      vips: audience.vips === true,
      subscribers: audience.subscribers === true,
      followers: audience.followers === true,
      everyone: audience.everyone === true,
    };
  }
  if (row.allowVips === true) {
    return { mods: true, vips: true, subscribers: false, followers: false, everyone: false };
  }
  return defaultShoutoutAudience();
}

export type ShoutoutGate = "allow" | "deny" | "follow";

/**
 * Allow when any checked group includes this viewer.
 * The broadcaster is always allowed. Everyone skips the other boxes.
 * Followers is not a badge, so the caller still has to ask Twitch.
 */
export function shoutoutGate(roles: readonly string[], audience: ShoutoutAudience): ShoutoutGate {
  if (roles.includes("broadcaster") || roles.includes("owner")) return "allow";
  if (audience.everyone) return "allow";
  if (audience.mods && (roles.includes("mod") || roles.includes("moderator"))) return "allow";
  if (audience.vips && roles.includes("vip")) return "allow";
  if (audience.subscribers && (roles.includes("sub") || roles.includes("subscriber") || roles.includes("founder"))) return "allow";
  if (audience.followers) return "follow";
  return "deny";
}

/** Helix Get Channel Followers for one user. `no` is an empty list, not an error. */
export type FollowCheck = "yes" | "no" | "scope" | "unknown";

export const FOLLOW_SCOPE_MESSAGE = "I can't check follows yet. Log in again and grant moderator:read:followers.";
export const FOLLOW_UNKNOWN_MESSAGE = "I couldn't check follows just now, so that shoutout was not sent.";

/** A missing scope or a failed request is not the same as "does not follow". */
export function shoutoutFollowDecision(status: FollowCheck): "allow" | "deny" | "report-scope" | "report-unknown" {
  if (status === "yes") return "allow";
  if (status === "no") return "deny";
  if (status === "scope") return "report-scope";
  return "report-unknown";
}

export function canStopClip(roles: readonly string[]): boolean {
  return roles.includes("broadcaster") || roles.includes("owner") || roles.includes("mod");
}

export function raidClipAllowed(input: {
  platform: string;
  noticeId: string;
  enabled: boolean;
  minViewers: number;
  viewers: number;
}): boolean {
  if (!input.enabled || input.platform !== "twitch" || input.noticeId !== "raid") return false;
  const min = Number.isFinite(input.minViewers) ? Math.max(0, input.minViewers) : 0;
  const viewers = Number.isFinite(input.viewers) ? Math.max(0, input.viewers) : 0;
  return viewers >= min;
}

/** Leading count from "12 viewers" or "12". Missing text is 0. */
export function parseViewerCount(amount: string | undefined): number {
  const match = /^(\d+)/.exec((amount ?? "").trim());
  if (!match) return 0;
  const count = Number(match[1]);
  return Number.isInteger(count) && count > 0 ? count : 0;
}

export function mergeClips(...lists: readonly TwitchClip[][]): TwitchClip[] {
  const byId = new Map<string, TwitchClip>();
  for (const list of lists) {
    for (const clip of list) {
      const current = byId.get(clip.id);
      if (!current || clip.views > current.views) byId.set(clip.id, clip);
    }
  }
  return [...byId.values()];
}

/** One clip, or null when the filters leave nothing. The last id is skipped when another remains. */
export function selectClip(
  clips: readonly TwitchClip[],
  options: { choice: ClipChoice; maxSeconds: number; lastId?: string },
  rng: () => number = Math.random,
): TwitchClip | null {
  const max = Number.isFinite(options.maxSeconds) ? options.maxSeconds : 60;
  let pool = clips.filter((clip) => clip.durationSec > 0 && clip.durationSec <= max);
  if (options.choice === "featured") pool = pool.filter((clip) => clip.featured);
  if (pool.length === 0) return null;
  const last = options.lastId ?? "";
  const fresh = last ? pool.filter((clip) => clip.id !== last) : pool;
  const choices = fresh.length > 0 ? fresh : pool;
  if (options.choice === "views") return [...choices].sort(byViews)[0] ?? null;
  if (options.choice === "latest") return [...choices].sort(byNewest)[0] ?? null;
  const index = Math.min(choices.length - 1, Math.max(0, Math.floor(rng() * choices.length)));
  return choices[index] ?? null;
}

export interface ClipTicket {
  id: string;
  login: string;
  displayName: string;
  queuedAt: number;
  source: ClipSource;
  /**
   * Login of the viewer who asked for this clip, for the log line only.
   * Set on a clip one viewer asked for and missing on a raid or a test,
   * which name the person another way or have nobody to name.
   */
  requester?: string;
  viewers: number;
  expectSpeech: boolean;
}

export interface ClipQueueState {
  waiting: ClipTicket[];
  playing: string;
  cooldownUntil: Record<string, number>;
}

export function emptyClipQueue(): ClipQueueState {
  return { waiting: [], playing: "", cooldownUntil: {} };
}

export function offerClip(
  state: ClipQueueState,
  ticket: ClipTicket,
  cooldownSec: number,
  now: number,
): { state: ClipQueueState; accepted: boolean; reason: "queued" | "duplicate" | "full" | "cooldown" } {
  const login = ticket.login.toLowerCase();
  if (!login) return { state, accepted: false, reason: "duplicate" };
  if (state.playing === login || state.waiting.some((item) => item.login === login)) {
    return { state, accepted: false, reason: "duplicate" };
  }
  if (state.waiting.length >= CLIP_QUEUE_LIMIT) return { state, accepted: false, reason: "full" };
  const skipsCooldown = ticket.source === "raid" || ticket.source === "test";
  const until = state.cooldownUntil[login] ?? 0;
  if (!skipsCooldown && until > now) return { state, accepted: false, reason: "cooldown" };
  const next: ClipQueueState = {
    waiting: [...state.waiting, { ...ticket, login }],
    playing: state.playing,
    cooldownUntil: { ...state.cooldownUntil },
  };
  if (!skipsCooldown && cooldownSec > 0) next.cooldownUntil[login] = now + cooldownSec * 1000;
  return { state: next, accepted: true, reason: "queued" };
}

/** Drops anything that has waited longer than 15 minutes, then takes the next ticket. */
export function takeNextClip(state: ClipQueueState, now: number): { state: ClipQueueState; ticket: ClipTicket | null } {
  const waiting = state.waiting.filter((item) => now - item.queuedAt <= CLIP_WAIT_MS);
  const ticket = waiting[0] ?? null;
  if (!ticket) return { state: { ...state, waiting }, ticket: null };
  return {
    state: { ...state, waiting: waiting.slice(1), playing: ticket.login },
    ticket,
  };
}

export function finishPlaying(state: ClipQueueState): ClipQueueState {
  if (!state.playing) return state;
  return { ...state, playing: "" };
}

export function stopQueue(state: ClipQueueState): ClipQueueState {
  return { ...state, waiting: [], playing: "" };
}

function byViews(left: TwitchClip, right: TwitchClip): number {
  return right.views - left.views || right.createdAt - left.createdAt;
}

function byNewest(left: TwitchClip, right: TwitchClip): number {
  return right.createdAt - left.createdAt || right.views - left.views;
}

function choiceOf(value: unknown): ClipChoice {
  if (value === "views" || value === "latest" || value === "featured") return value;
  return "random";
}

function channelLogin(args: string): string {
  const link = CHANNEL.exec(args);
  if (link?.[1]) return loginOf(link[1]);
  const token = args.split(/\s+/)[0] ?? "";
  if (/[:/.]/.test(token)) return "";
  return loginOf(token.replace(/^@+/, ""));
}

function loginOf(value: string): string {
  const login = value.trim().toLowerCase().replace(/[^a-z0-9_].*$/, "");
  return /^[a-z0-9_]{1,25}$/.test(login) ? login : "";
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.round(numeric)));
}
