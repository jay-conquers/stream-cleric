/**
 * Hourly Twitch subscriber total and YouTube member total.
 * The poll runs only when the control is on, or a layout or package lists the key,
 * and the saved token already has the scope. This does not start Allow.
 */

import type { ConfigGuard } from "../shared/config-guard";
import type { LiveFact } from "../shared/live-feed";
import {
  OPTIONAL_COUNT_MS,
  TWITCH_SUBS_SCOPE,
  YOUTUBE_MEMBERS_SCOPE,
  defaultOptionalCounts,
  defaultOptionalNotices,
  nextOptionalWait,
  optionalCountLog,
  optionalCountWanted,
  optionalFailuresClear,
  scopeGranted,
  type OptionalCountNotice,
  type OptionalCountNotices,
  type OptionalCountSettings,
} from "../shared/optional-counts";
import type { ChannelMemberRead } from "../shared/platform/youtube-api";
import { redactError } from "../shared/redact";
import type { AuthState } from "../shared/types";
import type { Logger } from "./logger";
import { readOverlayLayout } from "./overlay-layout";
import type { SubscriberTotalRead } from "./twitch/helix";
import { listInstalledPackages } from "./widget-packages";

export interface OptionalCountDeps {
  counts: () => OptionalCountSettings | undefined;
  twitchOn: () => boolean;
  youtubeOn: () => boolean;
  auth: () => AuthState;
  youtubeScopes: () => readonly string[];
  subscriberTotal: (userId: string) => Promise<SubscriberTotalRead>;
  channelMembers: () => Promise<ChannelMemberRead | null>;
  configDir: () => string;
  files: ConfigGuard;
  pushLive: (fact: LiveFact) => void;
  emitNotices: (notices: OptionalCountNotices) => void;
  log: Pick<Logger, "info" | "error">;
}

export class OptionalCountService {
  private countNotices: OptionalCountNotices = defaultOptionalNotices();
  private twitchSubsTimer: ReturnType<typeof setTimeout> | null = null;
  private twitchSubsArmed = false;
  private twitchSubsFailures = 0;
  private twitchSubsGeneration = 0;
  private youtubeMembersTimer: ReturnType<typeof setTimeout> | null = null;
  private youtubeMembersArmed = false;
  private youtubeMembersRefused = false;
  private youtubeMembersFailures = 0;
  private youtubeMembersGeneration = 0;
  private youtubeMembersSetting = false;

  constructor(private readonly deps: OptionalCountDeps) {}

  /** A login change can start a poll. It cannot start Allow. */
  note(): void {
    this.sync();
  }

  notices(): OptionalCountNotices {
    return this.countNotices;
  }

  /**
   * Starts or stops the hourly counts. This never starts a login.
   * The poll runs only while the control is on, or a layout or package lists the key, and the token already has the scope.
   */
  sync(): void {
    const counts = this.deps.counts() ?? defaultOptionalCounts();
    if (counts.youtubeMembers && !this.youtubeMembersSetting && this.youtubeMembersRefused) {
      this.youtubeMembersRefused = false;
      this.youtubeMembersArmed = false;
      if (this.youtubeMembersTimer) clearTimeout(this.youtubeMembersTimer);
      this.youtubeMembersTimer = null;
      this.youtubeMembersGeneration += 1;
    }
    this.youtubeMembersSetting = counts.youtubeMembers;
    const widgets = this.widgets();
    const packages = this.packages();
    const twitchWanted = this.deps.twitchOn() && optionalCountWanted({
      settingsOn: counts.twitchSubs,
      widgets,
      packagePermissions: packages,
      key: "twitch.subs",
    });
    const youtubeWanted = this.deps.youtubeOn() && optionalCountWanted({
      settingsOn: counts.youtubeMembers,
      widgets,
      packagePermissions: packages,
      key: "youtube.members",
    });
    const auth = this.deps.auth();
    const twitchGranted = auth.loggedIn && scopeGranted(auth.scopes, TWITCH_SUBS_SCOPE);
    const youtubeGranted = scopeGranted(this.deps.youtubeScopes(), YOUTUBE_MEMBERS_SCOPE);
    if (twitchWanted && twitchGranted) this.armTwitchSubs();
    else this.disarmTwitchSubs(!twitchWanted || !twitchGranted);
    if (youtubeWanted && youtubeGranted) this.armYoutubeMembers();
    else this.disarmYoutubeMembers(!youtubeWanted || !youtubeGranted);
  }

  /** Clears a YouTube 403 so the next Allow, or the next off-then-on, can try once. */
  resetYoutubeRefusal(): void {
    this.youtubeMembersRefused = false;
    this.youtubeMembersArmed = false;
    if (this.youtubeMembersTimer) clearTimeout(this.youtubeMembersTimer);
    this.youtubeMembersTimer = null;
    this.youtubeMembersGeneration += 1;
  }

  private widgets(): { settings?: unknown }[] {
    try {
      const loaded = readOverlayLayout(this.deps.configDir(), this.deps.files);
      if (loaded.status !== "ready") return [];
      const layout = loaded.file.layouts.find((item) => item.id === loaded.file.activeId);
      if (!layout) return [];
      const shared = new Map(loaded.file.sharedWidgets.map((widget) => [widget.id, widget]));
      const widgets = [...layout.widgets];
      for (const id of layout.sharedIds) {
        const widget = shared.get(id);
        if (widget) widgets.push(widget);
      }
      return widgets;
    } catch {
      return [];
    }
  }

  private packages(): string[][] {
    try {
      return listInstalledPackages(this.deps.configDir()).map((item) => item.permissions);
    } catch {
      return [];
    }
  }

  private armTwitchSubs(): void {
    if (this.twitchSubsArmed) return;
    this.twitchSubsArmed = true;
    void this.refreshTwitchSubs();
  }

  private disarmTwitchSubs(clear: boolean): void {
    const active = this.twitchSubsArmed || this.twitchSubsTimer !== null || this.countNotices.twitch !== "none";
    this.twitchSubsGeneration += 1;
    this.twitchSubsArmed = false;
    if (this.twitchSubsTimer) clearTimeout(this.twitchSubsTimer);
    this.twitchSubsTimer = null;
    this.twitchSubsFailures = 0;
    if (!clear || !active) return;
    this.deps.pushLive({ type: "twitch-subs", clear: true });
    this.setCountNotice("twitch", "none");
  }

  private scheduleTwitchSubs(): void {
    if (!this.twitchSubsArmed) return;
    if (this.twitchSubsTimer) clearTimeout(this.twitchSubsTimer);
    const generation = this.twitchSubsGeneration;
    const timer = setTimeout(() => {
      this.twitchSubsTimer = null;
      if (generation !== this.twitchSubsGeneration) return;
      void this.refreshTwitchSubs();
    }, nextOptionalWait(false) ?? OPTIONAL_COUNT_MS);
    timer.unref();
    this.twitchSubsTimer = timer;
  }

  private async refreshTwitchSubs(): Promise<void> {
    const generation = this.twitchSubsGeneration;
    const state = this.deps.auth();
    if (!this.twitchSubsArmed || !this.deps.twitchOn() || !state.loggedIn || !state.userId) return;
    if (!scopeGranted(state.scopes, TWITCH_SUBS_SCOPE)) return;
    try {
      const read = await this.deps.subscriberTotal(state.userId);
      if (generation !== this.twitchSubsGeneration) return;
      if (read.kind === "ok") {
        this.twitchSubsFailures = 0;
        this.setCountNotice("twitch", "none");
        this.deps.log.info("twitch subscriber count", optionalCountLog(read.count));
        this.deps.pushLive({ type: "twitch-subs", count: read.count });
      } else if (read.kind === "retry") {
        this.noteFailure("twitch");
      } else {
        this.twitchSubsFailures = 0;
        this.setCountNotice("twitch", "error");
        this.deps.pushLive({ type: "twitch-subs", clear: true });
        this.deps.log.info("twitch subscriber count", { status: "absent" });
      }
    } catch (err) {
      if (generation !== this.twitchSubsGeneration) return;
      this.noteFailure("twitch");
      this.deps.log.error("twitch subscriber count failed", { message: redactError(err) });
    }
    if (generation !== this.twitchSubsGeneration) return;
    this.scheduleTwitchSubs();
  }

  private armYoutubeMembers(): void {
    if (this.youtubeMembersRefused || this.youtubeMembersArmed) return;
    this.youtubeMembersArmed = true;
    void this.refreshYoutubeMembers();
  }

  private disarmYoutubeMembers(clear: boolean): void {
    const active = this.youtubeMembersArmed || this.youtubeMembersTimer !== null || this.countNotices.youtube !== "none" || this.youtubeMembersRefused;
    this.youtubeMembersGeneration += 1;
    this.youtubeMembersArmed = false;
    if (this.youtubeMembersTimer) clearTimeout(this.youtubeMembersTimer);
    this.youtubeMembersTimer = null;
    this.youtubeMembersFailures = 0;
    if (!clear || !active) return;
    this.youtubeMembersRefused = false;
    this.deps.pushLive({ type: "youtube-members", clear: true });
    this.setCountNotice("youtube", "none");
  }

  private scheduleYoutubeMembers(): void {
    if (this.youtubeMembersTimer) clearTimeout(this.youtubeMembersTimer);
    const wait = nextOptionalWait(this.youtubeMembersRefused);
    if (wait === null || !this.youtubeMembersArmed) {
      this.youtubeMembersTimer = null;
      return;
    }
    const generation = this.youtubeMembersGeneration;
    const timer = setTimeout(() => {
      this.youtubeMembersTimer = null;
      if (generation !== this.youtubeMembersGeneration) return;
      void this.refreshYoutubeMembers();
    }, wait);
    timer.unref();
    this.youtubeMembersTimer = timer;
  }

  private async refreshYoutubeMembers(): Promise<void> {
    const generation = this.youtubeMembersGeneration;
    if (!this.youtubeMembersArmed || !this.deps.youtubeOn() || this.youtubeMembersRefused) return;
    if (!scopeGranted(this.deps.youtubeScopes(), YOUTUBE_MEMBERS_SCOPE)) return;
    let stop = false;
    try {
      const read = await this.deps.channelMembers();
      if (generation !== this.youtubeMembersGeneration) return;
      if (!read || read.status === "skipped") {
        // A blocked meter spends nothing and is not a failed read.
      } else if (read.status === "ok") {
        this.youtubeMembersFailures = 0;
        this.setCountNotice("youtube", "none");
        this.deps.log.info("youtube member count", optionalCountLog(read.count));
        this.deps.pushLive({ type: "youtube-members", count: read.count });
      } else if (read.status === "retry") {
        this.noteFailure("youtube");
      } else if (read.status === "refused") {
        stop = true;
        this.youtubeMembersRefused = true;
        this.youtubeMembersFailures = 0;
        this.setCountNotice("youtube", "error");
        this.deps.pushLive({ type: "youtube-members", clear: true });
        this.deps.log.info("youtube member count", { status: "refused" });
      } else {
        this.youtubeMembersFailures = 0;
        this.setCountNotice("youtube", "error");
        this.deps.pushLive({ type: "youtube-members", clear: true });
        this.deps.log.info("youtube member count", { status: "absent" });
      }
    } catch (err) {
      if (generation !== this.youtubeMembersGeneration) return;
      this.noteFailure("youtube");
      this.deps.log.error("youtube member count failed", { message: redactError(err) });
    }
    if (generation !== this.youtubeMembersGeneration) return;
    if (stop) this.youtubeMembersRefused = true;
    this.scheduleYoutubeMembers();
  }

  private noteFailure(which: "twitch" | "youtube"): void {
    if (which === "twitch") {
      this.twitchSubsFailures += 1;
      if (optionalFailuresClear(this.twitchSubsFailures)) {
        this.twitchSubsFailures = 0;
        this.setCountNotice("twitch", "none");
        this.deps.pushLive({ type: "twitch-subs", clear: true });
      } else this.setCountNotice("twitch", "stale");
      return;
    }
    this.youtubeMembersFailures += 1;
    if (optionalFailuresClear(this.youtubeMembersFailures)) {
      this.youtubeMembersFailures = 0;
      this.setCountNotice("youtube", "none");
      this.deps.pushLive({ type: "youtube-members", clear: true });
    } else this.setCountNotice("youtube", "stale");
  }

  private setCountNotice(which: "twitch" | "youtube", notice: OptionalCountNotice): void {
    if (this.countNotices[which] === notice) return;
    this.countNotices = { ...this.countNotices, [which]: notice };
    this.deps.emitNotices(this.countNotices);
  }
}
