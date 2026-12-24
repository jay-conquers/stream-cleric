/**
 * Stream title, category, and tags, plus the signed-in Kick card.
 * Twitch info is read again every 60 seconds while that login is on.
 * The poll does not run for YouTube or Kick.
 */

import { redactError } from "../shared/redact";
import { applyStreamEdits, commitKickChannel, commitYoutubeTitle, planStreamEdits, type PlatformStreamDraft, type StreamEditRequest, type StreamEditResult } from "../shared/stream-edit";
import type { AuthState, CategoryHit, StreamInfo, StreamUpdate } from "../shared/types";
import type { Logger } from "./logger";
import type { LiveFact } from "../shared/live-feed";

export interface StreamInfoDeps {
  twitchOn: () => boolean;
  youtubeOn: () => boolean;
  kickOn: () => boolean;
  enabledPlatforms: () => readonly string[];
  auth: () => AuthState;
  requireUser: () => { login: string; userId: string };
  searchTwitch: (query: string) => Promise<CategoryHit[]>;
  searchKick: (query: string) => Promise<CategoryHit[]>;
  updateTwitch: (userId: string, update: StreamUpdate) => Promise<void>;
  streamInfo: (userId: string) => Promise<StreamInfo>;
  followerTotal: (userId: string) => Promise<number | null>;
  stream: () => StreamInfo | null;
  setStream: (stream: StreamInfo) => void;
  noteFollowers: (total: number) => void;
  emit: (event: { type: "stream"; stream: StreamInfo } | { type: "toast"; tone: "ok"; text: string }) => void;
  pushTwitch: (stream: StreamInfo, now: number) => void;
  pushLive: (fact: LiveFact) => void;
  noteSoundTimers: () => void;
  log: Pick<Logger, "error">;
  timer: () => ReturnType<typeof setInterval> | null;
  setTimer: (timer: ReturnType<typeof setInterval> | null) => void;
  kickSnapshot: () => { userId: string | null };
  kickScopes: () => readonly string[];
  readKickChannel: () => Promise<{ title: string; categoryId: string; category: string; live: boolean }>;
  updateKick: (title: string, categoryId: string) => Promise<void>;
  youtubeLoggedIn: () => boolean;
  youtubeScopes: () => readonly string[];
  youtubeVideoId: () => string | undefined;
  updateYoutubeTitle: (title: string, videoId: string | undefined) => Promise<void>;
}

export class StreamInfoService {
  constructor(private readonly deps: StreamInfoDeps) {}

  searchCategories(query: string, platform: "twitch" | "kick" = "twitch"): Promise<CategoryHit[]> {
    if (platform === "kick") {
      if (!this.deps.kickOn()) throw new Error("Turn Kick on in Settings to edit stream info.");
      return this.deps.searchKick(query);
    }
    if (!this.deps.twitchOn()) throw new Error("Turn Twitch on in Settings to edit stream info.");
    this.deps.requireUser();
    return this.deps.searchTwitch(query);
  }

  async updateStreams(request: StreamEditRequest): Promise<StreamEditResult> {
    const drafts = planStreamEdits({ enabled: this.deps.enabledPlatforms(), request });
    if (drafts.length === 0) throw new Error("Turn a platform on in Settings to edit stream info.");
    const results = await applyStreamEdits(drafts, {
      twitch: (draft) => this.saveTwitch(draft),
      youtube: (draft) => this.saveYoutube(draft),
      kick: (draft) => this.saveKick(draft),
    });
    if (results.length > 0 && results.every((row) => row.ok)) {
      this.deps.emit({ type: "toast", tone: "ok", text: "Stream info saved." });
    }
    return { results, stream: this.deps.stream() };
  }

  /**
   * One read of the signed-in Kick channel for the stream form.
   * This does not poll, and it does not open the relay.
   */
  async kickStream(): Promise<{ title: string; categoryId: string; categoryName: string; live: boolean } | null> {
    if (!this.deps.kickOn()) return null;
    const snap = this.deps.kickSnapshot();
    if (!snap.userId && this.deps.kickScopes().length === 0) return null;
    try {
      const who = await this.deps.readKickChannel();
      return { title: who.title, categoryId: who.categoryId, categoryName: who.category, live: who.live };
    } catch (err) {
      this.deps.log.error("kick stream info failed", { message: redactError(err) });
      return null;
    }
  }

  async updateStream(update: StreamUpdate): Promise<StreamInfo> {
    if (!this.deps.twitchOn()) throw new Error("Turn Twitch on in Settings to edit stream info.");
    const user = this.deps.requireUser();
    await this.deps.updateTwitch(user.userId, update);
    await this.refresh(false);
    const stream = this.deps.stream();
    if (!stream) throw new Error("Saved, but Twitch did not return the channel.");
    this.deps.emit({ type: "toast", tone: "ok", text: "Stream info saved." });
    return stream;
  }

  /** Helix stream info. A logged-out or switched-off Twitch channel does not call, and does not touch sound timers. */
  async refresh(quiet: boolean): Promise<void> {
    if (!this.deps.twitchOn()) return;
    const state = this.deps.auth();
    if (!state.loggedIn || !state.userId) return;
    try {
      const stream = await this.deps.streamInfo(state.userId);
      this.deps.setStream(stream);
      this.deps.emit({ type: "stream", stream });
      try {
        const total = await this.deps.followerTotal(state.userId);
        if (typeof total === "number") this.deps.noteFollowers(total);
      } catch (followerErr) {
        this.deps.log.error("follower total failed", { message: redactError(followerErr) });
      }
      if (stream) this.deps.pushTwitch(stream, Date.now());
    } catch (err) {
      this.deps.log.error("stream info failed", { message: redactError(err) });
      this.deps.pushLive({ type: "twitch-poll", ok: false, now: Date.now() });
      if (!quiet) throw err;
    } finally {
      this.deps.noteSoundTimers();
    }
  }

  armPoll(): void {
    if (this.deps.timer()) return;
    this.deps.setTimer(setInterval(() => {
      void this.refresh(true);
    }, 60_000));
  }

  disarmPoll(): void {
    const timer = this.deps.timer();
    if (!timer) return;
    clearInterval(timer);
    this.deps.setTimer(null);
  }

  private async saveTwitch(draft: PlatformStreamDraft): Promise<void> {
    if (!this.deps.twitchOn()) throw new Error("Turn Twitch on in Settings to edit stream info.");
    const auth = this.deps.auth();
    if (!auth.loggedIn) throw new Error("Log in with Twitch to change the title and category.");
    if (auth.missingScopes.includes("channel:manage:broadcast")) {
      throw new Error("Re-login needed. This Twitch login is missing channel:manage:broadcast. Log in again to edit the title and category.");
    }
    const user = this.deps.requireUser();
    // A draft that omits tags keeps the saved tags (the plan's documented
    // intent, #613): `undefined` must not become `[]`, which would clear them.
    const tags = draft.tags ?? this.deps.stream()?.tags ?? [];
    await this.deps.updateTwitch(user.userId, { title: draft.title, gameId: draft.gameId ?? "", tags });
    await this.refresh(false);
  }

  private async saveYoutube(draft: PlatformStreamDraft): Promise<void> {
    if (!this.deps.youtubeOn()) throw new Error("Turn YouTube on in Settings to edit stream info.");
    await commitYoutubeTitle({
      loggedIn: this.deps.youtubeLoggedIn(),
      scopes: this.deps.youtubeScopes(),
      title: draft.title,
      preferredVideoId: this.deps.youtubeVideoId(),
      save: (title, videoId) => this.deps.updateYoutubeTitle(title, videoId),
    });
  }

  private async saveKick(draft: PlatformStreamDraft): Promise<void> {
    if (!this.deps.kickOn()) throw new Error("Turn Kick on in Settings to edit stream info.");
    const snap = this.deps.kickSnapshot();
    await commitKickChannel({
      loggedIn: Boolean(snap.userId) || this.deps.kickScopes().length > 0,
      scopes: this.deps.kickScopes(),
      title: draft.title,
      categoryId: draft.gameId,
      save: (title, categoryId) => this.deps.updateKick(title, categoryId),
    });
  }
}
