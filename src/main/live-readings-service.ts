/**
 * Public live readings that are not the optional hourly counts.
 * Follower refresh after a follow, the YouTube subscriber count, Twitch viewer
 * and chatter polls, and the OBS stream/record flags.
 * A 403 from YouTube subscribers stops that hourly timer until YouTube is turned off and on.
 */

import { streamLiveFlags, type StreamLiveFlags } from "../shared/app-update";
import { followerRefreshDue, nextSubscriberWait, type LiveFact } from "../shared/live-feed";
import { hasChatterScope } from "../shared/moderation";
import { nextObsBitrate, type ObsStreamHealth, type ObsStreamSample } from "../shared/obs-connection";
import type { ChatterName } from "../shared/mentions";
import type { ChannelSubscriberRead } from "../shared/platform/youtube-api";
import { redactError } from "../shared/redact";
import type { AuthState, ConnectionStatus, StreamInfo } from "../shared/types";
import type { Logger } from "./logger";

export interface LiveReadingsDeps {
  twitchOn: () => boolean;
  youtubeOn: () => boolean;
  auth: () => AuthState;
  chatChannel: () => string;
  broadcasterId: () => Promise<string>;
  viewerCount: (channel: string) => Promise<number | null>;
  followerTotal: (userId: string) => Promise<number | null>;
  listChatters: (broadcasterId: string, moderatorId: string) => Promise<ChatterName[]>;
  channelSubscribers: () => Promise<ChannelSubscriberRead | null>;
  stream: () => StreamInfo | null;
  setFollowers: (total: number) => void;
  status: () => ConnectionStatus;
  setStatus: (status: ConnectionStatus) => void;
  emitStatus: (status: ConnectionStatus) => void;
  pushTwitch: (stream: StreamInfo, now: number) => void;
  pushLive: (fact: LiveFact) => void;
  log: Pick<Logger, "error">;
  twitchLive: () => boolean;
  youtubeState: () => string;
  kickLive: () => boolean;
  onLive: () => void;
  /** The OBS health watchdog cleared a stale health read; the caller re-emits it. */
  onObsHealthStale?: () => void;
}

/**
 * How long the last OBS stream-status sample stays believable without a
 * fresh one: three 5 s GetStreamStatus poll cycles. Past that the socket
 * may be open but OBS has stopped answering, so the health read is
 * cleared instead of being extrapolated forever.
 */
export const OBS_HEALTH_STALE_MS = 15_000;

export class LiveReadingsService {
  private followerReadAt: number | null = null;
  private viewerTimer: ReturnType<typeof setInterval> | null = null;
  private chatterTimer: ReturnType<typeof setInterval> | null = null;
  private listedTwitch: ChatterName[] = [];
  private subscriberTimer: ReturnType<typeof setTimeout> | null = null;
  private subscriberRefused = false;
  private subscriberArmed = false;
  private subscriberGeneration = 0;
  private subscribersHeld: number | null = null;
  private obsOutput: { streaming: boolean; recording: boolean } | null = null;
  private obsSample: { at: number; bytes: number } | null = null;
  private obsHealthNow: ObsStreamHealth | null = null;
  private obsHealthTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: LiveReadingsDeps) {}

  /** The Helix poll and a follow burst share this timestamp. */
  noteFollowerRead(at = Date.now()): void {
    this.followerReadAt = at;
  }

  clearFollowerRead(): void {
    this.followerReadAt = null;
  }

  /** One extra Get Channel Followers call after a follow, collapsed across a burst. */
  noteFollow(now = Date.now()): void {
    if (!this.deps.twitchOn() || !this.deps.auth().loggedIn) return;
    if (!followerRefreshDue(this.followerReadAt, now)) return;
    this.followerReadAt = now;
    void this.refreshFollowers();
  }

  async refreshFollowers(): Promise<void> {
    const state = this.deps.auth();
    if (!this.deps.twitchOn() || !state.loggedIn || !state.userId) return;
    try {
      const total = await this.deps.followerTotal(state.userId);
      if (typeof total !== "number") return;
      this.deps.setFollowers(total);
      this.followerReadAt = Date.now();
      const stream = this.deps.stream();
      if (stream) this.deps.pushTwitch(stream, Date.now());
      else this.deps.pushLive({ type: "twitch-followers", count: total });
    } catch (err) {
      this.deps.log.error("follower total failed", { message: redactError(err) });
    }
  }

  /** At most once an hour, and not again after a 403 until YouTube is turned off and on. */
  armSubscribers(): void {
    if (this.subscriberArmed || this.subscriberRefused) return;
    this.subscriberArmed = true;
    void this.refreshSubscribers();
  }

  disarmSubscribers(): void {
    this.subscriberGeneration += 1;
    this.subscriberArmed = false;
    if (this.subscriberTimer) clearTimeout(this.subscriberTimer);
    this.subscriberTimer = null;
    this.subscriberRefused = false;
    this.subscribersHeld = null;
  }

  /** Clears the replayed count only. A 403 refusal stays until disarm. */
  clearSubscribers(): void {
    this.subscribersHeld = null;
  }

  subscribersHeldCount(): number | null {
    return this.subscribersHeld;
  }

  async refreshViewers(): Promise<void> {
    if (!this.deps.twitchOn()) {
      this.setTwitchViewers(null);
      return;
    }
    if (!this.deps.auth().loggedIn) {
      this.setTwitchViewers(null);
      return;
    }
    const channel = this.deps.chatChannel();
    if (!channel) {
      this.setTwitchViewers(null);
      return;
    }
    try {
      this.setTwitchViewers(await this.deps.viewerCount(channel));
    } catch (err) {
      this.deps.log.error("viewer count failed", { message: redactError(err) });
    }
  }

  setTwitchViewers(count: number | null): void {
    const status = this.deps.status();
    if (status.twitch.viewers === count) return;
    const next = { ...status, twitch: { ...status.twitch, viewers: count } };
    this.deps.setStatus(next);
    this.deps.emitStatus(next);
  }

  setYoutubeViewers(count: number | null): void {
    const status = this.deps.status();
    if (status.youtube.viewers === count) return;
    const next = { ...status, youtube: { ...status.youtube, viewers: count } };
    this.deps.setStatus(next);
    this.deps.emitStatus(next);
  }

  armChatters(): void {
    if (this.chatterTimer) return;
    void this.refreshChatters();
    this.chatterTimer = setInterval(() => {
      void this.refreshChatters();
    }, 60_000);
  }

  disarmChatters(): void {
    if (this.chatterTimer) clearInterval(this.chatterTimer);
    this.chatterTimer = null;
    this.listedTwitch = [];
  }

  chatterPollOn(): boolean {
    return this.chatterTimer !== null;
  }

  listed(): ChatterName[] {
    return this.listedTwitch;
  }

  clearListed(): void {
    this.listedTwitch = [];
  }

  async refreshChatters(): Promise<void> {
    if (!this.deps.twitchOn()) return;
    const auth = this.deps.auth();
    if (!auth.loggedIn || !auth.userId || !hasChatterScope(auth.scopes)) return;
    if (!this.deps.chatChannel()) return;
    try {
      const broadcasterId = await this.deps.broadcasterId();
      this.listedTwitch = await this.deps.listChatters(broadcasterId, auth.userId);
    } catch (err) {
      this.deps.log.error("chatters refresh failed", { message: redactError(err) });
    }
  }

  armViewers(): void {
    if (this.viewerTimer) return;
    this.viewerTimer = setInterval(() => {
      void this.refreshViewers();
    }, 60_000);
  }

  disarmViewers(): void {
    if (!this.viewerTimer) return;
    clearInterval(this.viewerTimer);
    this.viewerTimer = null;
  }

  /** Twitch, YouTube, Kick, and a connected OBS stream or recording. */
  flags(): StreamLiveFlags {
    return streamLiveFlags({
      twitchLive: this.deps.twitchLive(),
      youtubeState: this.deps.youtubeState(),
      kickLive: this.deps.kickLive(),
      obs: this.obsOutput,
    });
  }

  obs(): { streaming: boolean; recording: boolean } | null {
    return this.obsOutput;
  }

  /** Stream health as the dashboard shows it. Null while OBS is not connected. */
  obsHealth(): ObsStreamHealth | null {
    return this.obsHealthNow;
  }

  /**
   * One stream-status sample from the OBS socket. Derives the smoothed
   * bitrate from byte deltas between samples. Returns true when the
   * health the renderer should show actually changed, so the caller
   * only emits then. A null sample (socket down) clears the health.
   */
  noteObsHealth(sample: ObsStreamSample | null): boolean {
    if (!sample) {
      this.clearObsHealthWatchdog();
      const changed = this.obsHealthNow !== null;
      this.obsHealthNow = null;
      this.obsSample = null;
      return changed;
    }
    this.armObsHealthWatchdog();
    let bitrateKbps: number | null = null;
    if (sample.active && sample.bytes !== null) {
      bitrateKbps = nextObsBitrate(this.obsSample, { at: sample.at, bytes: sample.bytes }, this.obsHealthNow?.bitrateKbps ?? null);
      this.obsSample = { at: sample.at, bytes: sample.bytes };
    } else if (!sample.active) {
      this.obsSample = null;
    } else {
      // Streaming but OBS reported no byte counter: keep the last read.
      bitrateKbps = this.obsHealthNow?.bitrateKbps ?? null;
    }
    const next: ObsStreamHealth = {
      at: sample.at,
      streaming: sample.active,
      reconnecting: sample.reconnecting,
      durationMs: sample.active ? sample.durationMs : null,
      bitrateKbps,
      skippedFrames: sample.skippedFrames,
      totalFrames: sample.totalFrames,
    };
    // `at` moves on every poll; it is not by itself a change worth emitting.
    const { at: _nextAt, ...nextRest } = next;
    const { at: _currentAt, ...currentRest } = this.obsHealthNow ?? { at: 0 };
    const changed = JSON.stringify(nextRest) !== JSON.stringify(currentRest);
    this.obsHealthNow = next;
    return changed;
  }

  /**
   * Every fresh sample re-arms the watchdog. If no sample arrives within
   * OBS_HEALTH_STALE_MS the last read is stale — OBS stopped answering
   * while the socket stayed open — so it is cleared and the caller is
   * told to re-emit, instead of the dashboard extrapolating it forever.
   */
  private armObsHealthWatchdog(): void {
    this.clearObsHealthWatchdog();
    const timer = setTimeout(() => {
      this.obsHealthTimer = null;
      if (this.noteObsHealth(null)) this.deps.onObsHealthStale?.();
    }, OBS_HEALTH_STALE_MS);
    timer.unref();
    this.obsHealthTimer = timer;
  }

  private clearObsHealthWatchdog(): void {
    if (!this.obsHealthTimer) return;
    clearTimeout(this.obsHealthTimer);
    this.obsHealthTimer = null;
  }

  /** The OBS socket reported stream and record status. Null means it is not connected. */
  noteObs(output: { streaming: boolean; recording: boolean } | null): void {
    const previous = this.obsOutput;
    this.obsOutput = output;
    this.deps.pushLive(output
      ? { type: "obs-output", streaming: output.streaming, recording: output.recording }
      : { type: "obs-clear" });
    if (previous?.streaming === output?.streaming && previous?.recording === output?.recording) return;
    this.deps.onLive();
  }

  private scheduleSubscribers(): void {
    if (this.subscriberTimer) clearTimeout(this.subscriberTimer);
    const wait = nextSubscriberWait(this.subscriberRefused);
    if (wait === null) {
      this.subscriberTimer = null;
      return;
    }
    const timer = setTimeout(() => {
      this.subscriberTimer = null;
      void this.refreshSubscribers();
    }, wait);
    timer.unref();
    this.subscriberTimer = timer;
  }

  private async refreshSubscribers(): Promise<void> {
    const generation = this.subscriberGeneration;
    if (!this.deps.youtubeOn() || this.subscriberRefused) return;
    let refused = false;
    try {
      const read = await this.deps.channelSubscribers();
      if (generation !== this.subscriberGeneration || !this.deps.youtubeOn()) return;
      if (read?.status === "refused") {
        refused = true;
        this.subscriberRefused = true;
        this.subscribersHeld = null;
        this.deps.pushLive({ type: "youtube-subscribers", refused: true });
      } else if (read?.status === "ok" && typeof read.count === "number") {
        this.subscribersHeld = read.count;
        this.deps.pushLive({ type: "youtube-subscribers", count: read.count });
      }
    } catch (err) {
      this.deps.log.error("youtube subscriber count failed", { message: redactError(err) });
    }
    if (generation !== this.subscriberGeneration || !this.deps.youtubeOn()) return;
    if (refused) this.subscriberRefused = true;
    this.scheduleSubscribers();
  }
}
