import { defaultAssetFolder, type PathHost } from "../../shared/paths";
import { clampVolume, collectSoundFiles, normalizePlacement, type HiddenReward, type RedeemMapping } from "../../shared/redeems";
import { defaultConfigGuard, type ConfigGuard } from "../../shared/config-guard";
import { writePrivateJson } from "../../shared/private-file";

export interface RedeemFile {
  soundFolder: string;
  mappings: RedeemMapping[];
  /** Omitted when empty so an older redeems.json still round-trips. */
  hidden?: HiddenReward[];
}

/** Default only. A non-empty `soundFolder` already stored in the file is kept by `loadRedeemFile`. */
export function defaultSoundFolder(host?: PathHost): string {
  return defaultAssetFolder(host);
}

export function loadRedeemFile(file: string, soundFolder: string, files: ConfigGuard = defaultConfigGuard): RedeemFile {
  const read = files.readUserJson(file, { using: "no saved channel-point alerts" });
  const root = read.kind === "ok" ? (read.value as Partial<RedeemFile>) : {};
  const mappings = Array.isArray(root.mappings) ? root.mappings.map(normalizeMapping).filter((item) => item.title) : [];
  const hidden = normalizeHidden(root.hidden);
  return {
    soundFolder: typeof root.soundFolder === "string" && root.soundFolder.trim() ? root.soundFolder : soundFolder,
    mappings,
    ...(hidden.length > 0 ? { hidden } : {}),
  };
}

export function saveRedeemFile(file: string, data: RedeemFile, files: ConfigGuard = defaultConfigGuard): Promise<void> {
  files.assertCanReplace(file);
  const hidden = normalizeHidden(data.hidden);
  return writePrivateJson(file, {
    soundFolder: data.soundFolder,
    mappings: data.mappings.map(normalizeMapping),
    ...(hidden.length > 0 ? { hidden } : {}),
  }).then(() => {
    files.markReplaced(file);
  });
}

export function normalizeHidden(value: unknown): HiddenReward[] {
  if (!Array.isArray(value)) return [];
  const hidden: HiddenReward[] = [];
  for (const item of value) {
    const row = item && typeof item === "object" ? (item as Partial<HiddenReward>) : null;
    const id = typeof row?.id === "string" ? row.id.trim() : "";
    const title = typeof row?.title === "string" ? row.title.trim() : "";
    if (!id || id.length > 80 || !title || title.length > 80) continue;
    if (hidden.some((entry) => entry.id === id)) continue;
    hidden.push({ id, title });
    if (hidden.length >= 200) break;
  }
  return hidden;
}

export function normalizeMapping(value: unknown): RedeemMapping {
  const row = value && typeof value === "object" ? (value as Partial<RedeemMapping> & { filePaths?: unknown }) : {};
  const action = row.action === "video" || row.action === "sound" || row.action === "tts" || row.action === "none" ? row.action : "none";
  const max = typeof row.maxDurationMs === "number" && row.maxDurationMs > 0 ? Math.round(row.maxDurationMs) : null;
  const rawPath = typeof row.filePath === "string" ? row.filePath : "";
  const sounds = action === "sound" ? collectSoundFiles(rawPath, Array.isArray(row.filePaths) ? row.filePaths : undefined) : [];
  return {
    rewardId: typeof row.rewardId === "string" ? row.rewardId : "",
    title: typeof row.title === "string" ? row.title.trim() : "",
    action,
    filePath: action === "sound" ? (sounds[0] ?? "") : rawPath,
    ...(sounds.length > 1 ? { filePaths: sounds } : {}),
    volume: clampVolume(row.volume),
    maxDurationMs: max,
    enabled: row.enabled !== false,
    placement: normalizePlacement(row.placement),
  };
}
