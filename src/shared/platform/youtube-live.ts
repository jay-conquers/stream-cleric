import { colorForName } from "../emote-url";
import { redactError } from "../redact";
import type { ChatMessage } from "../types";
import { isYoutubeNotLive, type YoutubeLiveSnapshot } from "./youtube-api";
import { createRepeatGate, YOUTUBE_REPEAT_LOG_MS } from "../repeat-gate";

/**
 * YouTube has no push for "broadcast started" or "broadcast ended".
 * liveBroadcasts.list costs 1 unit. This watch calls it only while actions are on,
 * at most once every 3 minutes, and stops while the session quota estimate is low
 * so chat, bans, and title edits keep their units.
 * The first successful list is a baseline, including an empty list when nothing is live.
 * A stream that is already live does not fire. A broadcast that appears on a later list does.
 * A not-live error is that same quiet state: it is not logged, it does not back off, and the
 * first one records that nothing is live so a later broadcast is noticed. After a baseline,
 * that error keeps the last successful snapshot so one rejection does not announce an ending.
 */

export const YOUTUBE_LIVE_POLL_MS = 180_000;
export const YOUTUBE_LIVE_IDLE_MS = 60_000;
export const YOUTUBE_LIVE_BACKOFF_MS = 15 * 60_000;
/** Leave this many units for sends, bans, and title edits before the live watch pauses. */
export const YOUTUBE_LIVE_QUOTA_RESERVE = 800;

export interface YoutubeLiveMemory {
  seeded: boolean;
  live: Record<string, { startedAt: string; title: string; channelId: string }>;
}

export function emptyYoutubeLiveMemory(): YoutubeLiveMemory {
  return { seeded: false, live: {} };
}

export function youtubeLivePollDelay(input: { remaining: number; paused: boolean; errors: number }): number {
  if (input.paused || input.remaining < YOUTUBE_LIVE_QUOTA_RESERVE) return YOUTUBE_LIVE_BACKOFF_MS;
  if (input.errors > 0) {
    return Math.min(YOUTUBE_LIVE_BACKOFF_MS, YOUTUBE_LIVE_POLL_MS * 2 ** Math.min(input.errors, 3));
  }
  return YOUTUBE_LIVE_POLL_MS;
}

export function chatFromYoutubeBroadcast(
  input: {
    phase: "started" | "ended";
    id: string;
    title: string;
    channelId: string;
    startedAt: string;
    channelName: string;
  },
  now = Date.now(),
): ChatMessage | null {
  const id = input.id.trim();
  if (!id) return null;
  const started = input.phase === "started";
  const notice = started ? "Stream started" : "Stream ended";
  const title = input.title.trim();
  const name = input.channelName.trim() || "Channel";
  const stamp = input.startedAt.trim() || (started ? "live" : "end");
  return {
    id: `yt-stream-${started ? "online" : "offline"}-${id}-${stamp}`.slice(0, 180),
    platform: "youtube",
    channel: input.channelId.trim(),
    username: input.channelId.trim().toLowerCase() || "youtube",
    displayName: name,
    authorId: input.channelId.trim() || undefined,
    color: colorForName(name),
    badges: [],
    segments: title ? [{ type: "text", text: title.slice(0, 200) }] : [],
    plainText: title || notice,
    timestamp: now,
    kind: "system",
    noticeKind: started ? "stream-online" : "stream-offline",
    notice,
    deskOnly: true,
  };
}

/**
 * Edge-detect `life === "live"`. The first snapshot records what is already live and emits nothing.
 * A later new id is stream started. An id that leaves the live set is stream ended.
 */
export function stepYoutubeLive(
  memory: YoutubeLiveMemory,
  rows: readonly YoutubeLiveSnapshot[],
  now = Date.now(),
  channelName = "",
): { memory: YoutubeLiveMemory; messages: ChatMessage[] } {
  const live: YoutubeLiveMemory["live"] = {};
  for (const row of rows) {
    if (row.life !== "live" || !row.id) continue;
    const previous = memory.live[row.id];
    live[row.id] = {
      startedAt: row.actualStartTime || previous?.startedAt || "",
      title: row.title || previous?.title || "",
      channelId: row.channelId || previous?.channelId || "",
    };
  }
  if (!memory.seeded) return { memory: { seeded: true, live }, messages: [] };
  const messages: ChatMessage[] = [];
  for (const [id, row] of Object.entries(live)) {
    if (memory.live[id]) continue;
    const message = chatFromYoutubeBroadcast({ phase: "started", id, ...row, channelName }, now);
    if (message) messages.push(message);
  }
  for (const [id, row] of Object.entries(memory.live)) {
    if (live[id]) continue;
    const message = chatFromYoutubeBroadcast({ phase: "ended", id, ...row, channelName }, now);
    if (message) messages.push(message);
  }
  return { memory: { seeded: true, live }, messages };
}

function isQuotaFailure(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const row = err as { reason?: unknown; status?: unknown };
  return row.reason === "quotaExceeded" || row.status === 429;
}

function safeRemaining(read: () => number): number {
  try {
    const value = read();
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

/**
 * One in-flight list. Timers are unref'd so the watch does not keep the process open.
 * `list` returns null when no YouTube account is connected. That spends no quota.
 */
export class YoutubeLiveWatch {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private busy = false;
  private soon = false;
  private generation = 0;
  private memory = emptyYoutubeLiveMemory();
  private paused = false;
  private errors = 0;
  private notedSkip = false;
  private readonly repeat = createRepeatGate(YOUTUBE_REPEAT_LOG_MS);

  constructor(
    private readonly deps: {
      active: () => boolean;
      list: () => Promise<YoutubeLiveSnapshot[] | null>;
      onMessages: (messages: ChatMessage[]) => void;
      remaining: () => number;
      channelName: () => string;
      log: {
        info: (message: string, fields?: Record<string, unknown>) => void;
        error: (message: string, fields?: Record<string, unknown>) => void;
      };
      now?: () => number;
    },
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.generation += 1;
    this.arm(0);
  }

  stop(): void {
    this.stopped = true;
    this.generation += 1;
    this.soon = false;
    this.clear();
    this.memory = emptyYoutubeLiveMemory();
    this.paused = false;
    this.errors = 0;
    this.notedSkip = false;
  }

  /** Actions were toggled. The next check does not wait out a long pause. */
  poke(): void {
    if (this.stopped) return;
    if (this.busy) {
      this.soon = true;
      return;
    }
    this.clear();
    this.arm(0);
  }

  private clear(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  private arm(ms: number): void {
    if (this.stopped) return;
    this.clear();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, ms);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.busy) return;
    const generation = this.generation;
    this.busy = true;
    let delay = YOUTUBE_LIVE_IDLE_MS;
    try {
      if (!this.deps.active()) {
        this.memory = emptyYoutubeLiveMemory();
        this.errors = 0;
        this.paused = false;
        return;
      }
      const remaining = safeRemaining(this.deps.remaining);
      if (remaining < YOUTUBE_LIVE_QUOTA_RESERVE) {
        delay = YOUTUBE_LIVE_BACKOFF_MS;
        return;
      }
      this.paused = false;
      const rows = await this.readBroadcasts();
      if (this.stopped || generation !== this.generation) return;
      if (!this.deps.active()) {
        this.memory = emptyYoutubeLiveMemory();
        return;
      }
      if (rows === null) {
        if (!this.notedSkip) {
          this.deps.log.info("youtube live watch waiting", { reason: "account" });
          this.notedSkip = true;
        }
        delay = YOUTUBE_LIVE_IDLE_MS;
        return;
      }
      this.notedSkip = false;
      this.errors = 0;
      this.paused = false;
      const step = stepYoutubeLive(this.memory, rows, this.deps.now?.() ?? Date.now(), this.safeChannelName());
      this.memory = step.memory;
      if (step.messages.length > 0) this.deps.onMessages(step.messages);
      delay = youtubeLivePollDelay({ remaining: safeRemaining(this.deps.remaining), paused: false, errors: 0 });
    } catch (err) {
      if (this.stopped || generation !== this.generation) return;
      const quota = isQuotaFailure(err);
      this.errors += 1;
      if (quota) this.paused = true;
      const message = redactError(err);
      if (this.repeat.allow(`youtube live watch failed\n${message}`)) {
        this.deps.log.error("youtube live watch failed", { message });
      }
      delay = youtubeLivePollDelay({
        remaining: safeRemaining(this.deps.remaining),
        paused: this.paused,
        errors: this.errors,
      });
    } finally {
      this.busy = false;
      if (!this.stopped && generation === this.generation) {
        if (this.soon) {
          this.soon = false;
          this.arm(0);
        } else {
          this.arm(delay);
        }
      }
    }
  }

  /**
   * `null` means no YouTube account is connected. A not-live error becomes an empty list
   * until the first baseline exists, then the last snapshot, so the poll stays on its normal timer.
   */
  private async readBroadcasts(): Promise<YoutubeLiveSnapshot[] | null> {
    try {
      return await this.deps.list();
    } catch (err) {
      if (!isYoutubeNotLive(err)) throw err;
      if (!this.memory.seeded) return [];
      return Object.entries(this.memory.live).map(([id, row]) => ({
        id,
        title: row.title,
        channelId: row.channelId,
        life: "live",
        actualStartTime: row.startedAt,
        actualEndTime: "",
      }));
    }
  }

  private safeChannelName(): string {
    try {
      return this.deps.channelName();
    } catch {
      return "";
    }
  }
}
