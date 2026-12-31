import { appearanceFrom } from "../shared/appearance";
import type { SettingsPatch } from "../shared/api";
import { asRecord } from "../shared/record";

/** Arguments for `app:update-settings`. Unknown keys are dropped. */
export function asSettingsPatch(value: unknown): SettingsPatch {
  const row = asRecord(value);
  if (!row) throw new Error("Settings were incomplete.");
  const patch: SettingsPatch = {};
  if (typeof row.twitchClientId === "string") patch.twitchClientId = row.twitchClientId;
  if (typeof row.twitchChannel === "string") patch.twitchChannel = row.twitchChannel;
  if (typeof row.youtubeChannelId === "string") patch.youtubeChannelId = row.youtubeChannelId;
  if (typeof row.kickRelayUrl === "string") patch.kickRelayUrl = row.kickRelayUrl;
  if (typeof row.overlayPort === "number") patch.overlayPort = row.overlayPort;
  if (typeof row.alwaysOnTop === "boolean") patch.alwaysOnTop = row.alwaysOnTop;
  if (typeof row.autoImportFirebot === "boolean") patch.autoImportFirebot = row.autoImportFirebot;
  if (row.feed && typeof row.feed === "object") patch.feed = row.feed as SettingsPatch["feed"];
  if (row.sendTargets && typeof row.sendTargets === "object") patch.sendTargets = row.sendTargets as SettingsPatch["sendTargets"];
  if (row.chatAlert && typeof row.chatAlert === "object") patch.chatAlert = row.chatAlert as SettingsPatch["chatAlert"];
  if (row.platforms && typeof row.platforms === "object") patch.platforms = row.platforms as SettingsPatch["platforms"];
  if (row.dashboardLayout && typeof row.dashboardLayout === "object" && !Array.isArray(row.dashboardLayout)) {
    patch.dashboardLayout = row.dashboardLayout as SettingsPatch["dashboardLayout"];
  }
  if (row.nav && typeof row.nav === "object" && !Array.isArray(row.nav)) patch.nav = row.nav as SettingsPatch["nav"];
  // The Highlights page saves through this key alone; the store merges it field by field.
  if (row.highlights && typeof row.highlights === "object" && !Array.isArray(row.highlights)) {
    patch.highlights = row.highlights as SettingsPatch["highlights"];
  }
  if (row.appearance === "dark" || row.appearance === "light" || row.appearance === "system") {
    patch.appearance = appearanceFrom(row.appearance);
  }
  if (row.optionalCounts && typeof row.optionalCounts === "object") {
    patch.optionalCounts = row.optionalCounts as SettingsPatch["optionalCounts"];
  }
  if (row.overlayNotice && typeof row.overlayNotice === "object" && !Array.isArray(row.overlayNotice)) {
    patch.overlayNotice = row.overlayNotice as SettingsPatch["overlayNotice"];
  }
  // The profiles hold user file paths. A null clears one type's profile; an
  // object is allowlisted here and rebuilt field by field in the store's
  // normalizer, the same way every other slice is sanitized. The retired
  // single `thumbnailStyle` key is not read here, so an old patch cannot
  // re-create the Reel/VOD coupling.
  for (const key of ["reelThumbnailStyle", "vodThumbnailStyle"] as const) {
    const value = row[key];
    if (value === null) {
      patch[key] = null;
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      patch[key] = value as SettingsPatch[typeof key];
    }
  }
  return patch;
}

/**
 * Optional install label for `app:cantrip-begin-connect`. The window normally
 * sends nothing and the service uses the machine's hostname. Anything else is
 * dropped or refused here, before it reaches the control plane.
 */
export function asCantripInstallLabel(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error("That install name cannot be used.");
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 80) throw new Error("That install name is too long.");
  return trimmed;
}

/**
 * Arguments for `app:cantrip-prepare-hosted`. Recording file paths and/or
 * archived session ids, in the order the person chose them. Anything else is
 * refused here, before the orchestrator or the control plane sees it.
 */
export function asHostedPrepareInput(value: unknown): { recordings: string[]; sessions: string[]; poolEntryIds?: string[]; confirmDuplicateVod: boolean } {
  const row = asRecord(value);
  const recordings = row?.recordings;
  const sessions = row?.sessions;
  const poolEntryIds = row?.poolEntryIds;
  if (recordings !== undefined && !Array.isArray(recordings)) throw new Error("That recording cannot be used for a hosted run.");
  if (sessions !== undefined && !Array.isArray(sessions)) throw new Error("That past stream cannot be used for a hosted run.");
  if (poolEntryIds !== undefined && !Array.isArray(poolEntryIds)) throw new Error("Those saved moments cannot be used for a hosted run.");
  const paths = stringList(recordings, "That recording cannot be used for a hosted run.");
  const sessionIds = stringList(sessions, "That past stream cannot be used for a hosted run.");
  const entryIds = stringList(poolEntryIds, "Those saved moments cannot be used for a hosted run.");
  if (paths.length === 0 && sessionIds.length === 0 && entryIds.length === 0) throw new Error("Choose at least one stream to process on Cantrip.");
  if (paths.length + sessionIds.length + entryIds.length > 24) throw new Error("A hosted run can process at most 24 streams.");
  return {
    recordings: paths,
    sessions: sessionIds,
    ...(entryIds.length > 0 ? { poolEntryIds: entryIds } : {}),
    confirmDuplicateVod: row?.confirmDuplicateVod === true,
  };
}

function stringList(value: unknown, message: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(message);
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new Error(message);
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

/** Arguments for `app:cantrip-confirm-hosted` and `app:cantrip-abandon-hosted`. */
export function asHostedRunId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("That hosted run could not be found.");
  return value.trim();
}

/** Arguments for `app:send-chat`. A missing object sends nowhere extra; the runtime then defaults Twitch on. */
export function asDestinations(value: unknown): { twitch?: boolean; youtube?: boolean; kick?: boolean } | undefined {
  const row = asRecord(value);
  if (!row) return undefined;
  const destinations: { twitch?: boolean; youtube?: boolean; kick?: boolean } = {};
  if (typeof row.twitch === "boolean") destinations.twitch = row.twitch;
  if (typeof row.youtube === "boolean") destinations.youtube = row.youtube;
  if (typeof row.kick === "boolean") destinations.kick = row.kick;
  return destinations;
}
