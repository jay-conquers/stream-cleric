import path from "node:path";
import {
  DEFAULT_OVERLAY_PORT,
  DEFAULT_TWITCH_CHANNEL,
  DEFAULT_YOUTUBE_CHANNEL_ID,
} from "../shared/defaults";
import { defaultFeed, mergeFeed } from "../shared/feed-toggles";
import { defaultSendTargets, mergeSendTargets } from "../shared/send-targets";
import { defaultChatAlert, mergeChatAlert } from "../shared/chat-alert";
import { dashboardLayoutFromPatch, defaultDashboardLayout } from "../shared/dashboard";
import { navFromPatch, parseLegacyTabs, resolveLegacyNav } from "../shared/desk-tabs";
import { normalizeRelayUrl } from "../shared/kick/protocol";
import { overlayPortError } from "../shared/overlay-address";
import {
  defaultPlatformSelection,
  migrateFromSetup,
  resolvePlatformSelection,
  selectionFromPatch,
} from "../shared/platform/selection";
import { appearanceFrom } from "../shared/appearance";
import { defaultOptionalCounts, optionalCountsFrom } from "../shared/optional-counts";
import { defaultHighlights, highlightsFromPatch, type HighlightsPatch } from "../shared/highlights";
import { defaultOverlayNotice, overlayNoticeFrom } from "../shared/overlay-notice";
import { thumbnailStyleFromPatch } from "../shared/thumbnail-style";
import type { Settings } from "../shared/types";
import { readPlatformSetup } from "./platform-setup";
import { defaultConfigGuard, type ConfigGuard } from "../shared/config-guard";
import { tightenFile, writePrivateJson } from "../shared/private-file";
import { SettingsHistory, type SettingsChangeSource } from "./settings-history";

export const DEFAULT_SETTINGS: Settings = {
  twitchClientId: "",
  twitchChannel: DEFAULT_TWITCH_CHANNEL,
  youtubeChannelId: DEFAULT_YOUTUBE_CHANNEL_ID,
  kickRelayUrl: "",
  overlayPort: DEFAULT_OVERLAY_PORT,
  alwaysOnTop: false,
  autoImportFirebot: true,
  feed: defaultFeed(),
  sendTargets: defaultSendTargets(),
  chatAlert: defaultChatAlert(),
  platforms: defaultPlatformSelection(),
  dashboardLayout: defaultDashboardLayout(),
  appearance: "dark",
  updateCheck: true,
  optionalCounts: defaultOptionalCounts(),
  highlights: defaultHighlights(),
  overlayNotice: defaultOverlayNotice(),
  reelThumbnailStyle: null,
  vodThumbnailStyle: null,
};

/**
 * A settings update. Scalar fields take whole values. `highlights` is a patch
 * the store merges field by field, so a Highlights control can save the one
 * field it changed (#455).
 */
export type SettingsUpdate = Partial<Omit<Settings, "highlights">> & { highlights?: HighlightsPatch };

export class SettingsStore {
  readonly file: string;
  /** What each save of this file changed, at which keys, from where (#482). A side record only: a save never waits on it and never fails for it. */
  readonly history: SettingsHistory;
  /** In-memory settings while the file on disk is unreadable. */
  private recovered: Settings | null = null;
  /** Newest settings while a save of this file is still queued or in flight. */
  private latest: Settings | null = null;
  private notice = "";

  constructor(
    dir: string,
    private readonly files: ConfigGuard = defaultConfigGuard,
  ) {
    this.file = path.join(dir, "settings.json");
    tightenFile(this.file);
    this.history = new SettingsHistory(dir);
  }

  load(): Settings {
    if (this.latest) return this.latest;
    if (this.recovered) return this.recovered;
    const dir = path.dirname(this.file);
    const read = this.files.readUserJson(this.file, { using: "default settings" });
    if (read.kind === "missing") return this.fresh(dir);
    if (read.kind !== "ok") {
      this.notice = read.notice;
      this.recovered = this.fresh(dir);
      return this.recovered;
    }
    const record = read.value;
    const keyPresent = Object.prototype.hasOwnProperty.call(record, "platforms");
    // #965: the old single `thumbnailStyle` is copied once into both per-type
    // profiles below. The key itself is never carried forward.
    const legacyThumbnailStylePresent = Object.prototype.hasOwnProperty.call(record, "thumbnailStyle");
    try {
      const rest = { ...record };
      delete rest.platforms;
      delete rest.thumbnailStyle;
      const merged = mergeSettings(DEFAULT_SETTINGS, rest as Partial<Settings>);
      const selection = resolvePlatformSelection({
        fileExisted: true,
        keyPresent,
        saved: record.platforms,
        setup: readPlatformSetup(dir, merged),
      });
      const next = {
        ...merged,
        platforms: { confirmed: selection.confirmed, enabled: [...selection.enabled], kickAcknowledged: selection.kickAcknowledged },
      };
      if (legacyThumbnailStylePresent) {
        // Copy each missing per-type profile from the legacy shape, once. An
        // explicit null already saved under a new key is a real clear and is
        // never overwritten. After this load the two profiles are independent.
        if (!Object.prototype.hasOwnProperty.call(record, "reelThumbnailStyle")) {
          next.reelThumbnailStyle = thumbnailStyleFromPatch(record.thumbnailStyle, null);
        }
        if (!Object.prototype.hasOwnProperty.call(record, "vodThumbnailStyle")) {
          next.vodThumbnailStyle = thumbnailStyleFromPatch(record.thumbnailStyle, null);
        }
      }
      // Tab show/hide is retired. A file from an older build may still carry its list
      // of hidden panels (`tabs`). The list is read here, once, to move the remembered
      // On stream page off a panel that list had hidden. It is not carried into these
      // settings, so it hides nothing and the next save leaves the key out.
      if (Object.prototype.hasOwnProperty.call(record, "tabs")) {
        const nav = resolveLegacyNav(merged.nav, parseLegacyTabs(record.tabs));
        if (nav) next.nav = nav;
      }
      if (!keyPresent || legacyThumbnailStylePresent) {
        // The file already loaded. A slow or failed migration write must not turn that into a backup.
        // That write is the app's own change to the file, against what the file held as it was read.
        this.note(record, next);
        void this.keepLatest(next, writePrivateJson(this.file, next)).catch(() => undefined);
      }
      return next;
    } catch {
      this.notice = this.files.preserveUnusable(this.file, "default settings");
      this.recovered = { ...DEFAULT_SETTINGS, platforms: migrateFromSetup(readPlatformSetup(dir, {})) };
      return this.recovered;
    }
  }

  /**
   * Save settings writes the file. Other updates, such as remembering the window size,
   * stay in memory when the file on disk could not be read.
   *
   * A write is recorded in `history` as a side record: what changed against the
   * settings as they were, and `source`, where the change came from. An update
   * kept in memory is not a save, so it is not recorded.
   */
  update(patch: SettingsUpdate, options?: { commit?: boolean; source?: SettingsChangeSource }): Promise<Settings> {
    const before = this.load();
    const next = mergeSettings(before, patch);
    const hold = this.files.fileHold(this.file);
    if (hold === "blocked") {
      if (options?.commit) throw new Error(this.loadNotice());
      this.recovered = next;
      return Promise.resolve(next);
    }
    if (hold === "recover" && !options?.commit) {
      this.recovered = next;
      return Promise.resolve(next);
    }
    this.note(before, next, options?.source);
    return this.keepLatest(next, writePrivateJson(this.file, next)).then(() => {
      this.files.markReplaced(this.file);
      this.recovered = null;
      return next;
    });
  }

  /** Remember `next` until its save settles, then drop it if nothing newer replaced it. */
  private keepLatest(next: Settings, pending: Promise<void>): Promise<void> {
    this.latest = next;
    return pending.then(
      () => {
        this.files.markReplaced(this.file);
        if (this.latest === next) this.latest = null;
      },
      (err: unknown) => {
        if (this.latest === next) this.latest = null;
        return Promise.reject(err);
      },
    );
  }

  /** Keep the record of what a write changed. A failure to record must not fail the write. */
  private note(previous: unknown, next: unknown, source?: SettingsChangeSource): void {
    try {
      this.history.record(previous, next, source);
    } catch {
      // The settings are written either way.
    }
  }

  private loadNotice(): string {
    return this.notice || "Your settings could not be read, so they were left unchanged.";
  }

  private fresh(dir: string): Settings {
    const setup = readPlatformSetup(dir, {});
    const selection = setup.twitch || setup.youtube ? migrateFromSetup(setup) : defaultPlatformSelection();
    return { ...DEFAULT_SETTINGS, platforms: selection };
  }
}

export function mergeSettings(current: Settings, patch: SettingsUpdate): Settings {
  const next: Settings = {
    twitchClientId: patch.twitchClientId !== undefined ? patch.twitchClientId.trim() : current.twitchClientId,
    twitchChannel:
      patch.twitchChannel !== undefined
        ? patch.twitchChannel.trim().replace(/^#/, "").toLowerCase()
        : current.twitchChannel,
    youtubeChannelId: patch.youtubeChannelId !== undefined ? patch.youtubeChannelId.trim() : current.youtubeChannelId,
    kickRelayUrl: patch.kickRelayUrl !== undefined ? normalizeRelayUrl(patch.kickRelayUrl) : current.kickRelayUrl,
    overlayPort: patch.overlayPort !== undefined ? Number(patch.overlayPort) : current.overlayPort,
    alwaysOnTop: patch.alwaysOnTop !== undefined ? Boolean(patch.alwaysOnTop) : current.alwaysOnTop,
    autoImportFirebot:
      patch.autoImportFirebot !== undefined ? Boolean(patch.autoImportFirebot) : current.autoImportFirebot,
    feed: mergeFeed(current.feed ?? defaultFeed(), patch.feed),
    sendTargets: mergeSendTargets(current.sendTargets, patch.sendTargets),
    chatAlert: mergeChatAlert(current.chatAlert, patch.chatAlert),
    platforms: selectionFromPatch(current.platforms ?? defaultPlatformSelection(), patch.platforms),
    dashboardLayout: dashboardLayoutFromPatch(current.dashboardLayout ?? defaultDashboardLayout(), patch.dashboardLayout),
    appearance: appearanceFrom(patch.appearance !== undefined ? patch.appearance : current.appearance),
    updateCheck: typeof patch.updateCheck === "boolean" ? patch.updateCheck : current.updateCheck !== false,
    optionalCounts: optionalCountsFrom(patch.optionalCounts, current.optionalCounts ?? defaultOptionalCounts()),
    highlights: highlightsFromPatch(current.highlights, patch.highlights),
    overlayNotice: overlayNoticeFrom(patch.overlayNotice, current.overlayNotice ?? defaultOverlayNotice()),
    reelThumbnailStyle: thumbnailStyleFromPatch(patch.reelThumbnailStyle, current.reelThumbnailStyle ?? null),
    vodThumbnailStyle: thumbnailStyleFromPatch(patch.vodThumbnailStyle, current.vodThumbnailStyle ?? null),
    windowBounds: patch.windowBounds !== undefined ? patch.windowBounds : current.windowBounds,
  };
  const nav = navFromPatch(current.nav, patch.nav);
  if (nav) next.nav = nav;
  if (next.twitchClientId && !/^[a-zA-Z0-9]{10,80}$/.test(next.twitchClientId)) {
    throw new Error("That client ID does not look like a Twitch client ID.");
  }
  if (next.twitchChannel && !/^[a-z0-9_]{3,25}$/.test(next.twitchChannel)) {
    throw new Error("Twitch channel should be the login name, like examplechannel.");
  }
  if (next.youtubeChannelId && !/^UC[\w-]{22}$/.test(next.youtubeChannelId)) {
    throw new Error("YouTube channel ID should look like UCxxxxxxxxxxxxxxxxxxxxxx.");
  }
  const portError = overlayPortError(next.overlayPort);
  if (portError) throw new Error(portError);
  if (next.windowBounds && !saneBounds(next.windowBounds)) next.windowBounds = current.windowBounds;
  return next;
}

function saneBounds(bounds: { x: number; y: number; width: number; height: number }): boolean {
  const { x, y, width, height } = bounds;
  if (![x, y, width, height].every((value) => Number.isFinite(value))) return false;
  return width >= 720 && height >= 520 && width <= 8000 && height <= 8000;
}
