import fs from "node:fs";
import path from "node:path";
import { defaultConfigGuard, type ConfigGuard } from "../../shared/config-guard";
import { tightenFile, writePrivateJson } from "../../shared/private-file";
import { parseRumbleApi, rumbleApiUrlError, type RumbleApiFile } from "../../shared/rumble/api";

/**
 * The saved Rumble Live Stream API URL. It embeds the account's stream key,
 * so it lives in its own sealed secret file (see SECRET_FILE_NAMES) and is
 * never written to settings.json or a log.
 */

function file(dir: string): string {
  return path.join(dir, "rumble-api.json");
}

export function loadRumbleApi(dir: string, guard: ConfigGuard = defaultConfigGuard): RumbleApiFile {
  const target = file(dir);
  tightenFile(target);
  const read = guard.readUserJson(target, { using: "no saved Rumble API URL" });
  return parseRumbleApi(read.kind === "ok" ? read.value : null);
}

export function saveRumbleApi(dir: string, url: string, guard: ConfigGuard = defaultConfigGuard): Promise<void> {
  const trimmed = url.trim();
  const error = rumbleApiUrlError(trimmed);
  if (error) throw new Error(error);
  const target = file(dir);
  guard.assertCanReplace(target);
  return writePrivateJson(target, { url: trimmed }).then(() => {
    guard.markReplaced(target);
  });
}

export function clearRumbleApi(dir: string, guard: ConfigGuard = defaultConfigGuard): void {
  const target = file(dir);
  if (!guard.canDelete(target)) return;
  try {
    fs.rmSync(target);
  } catch {
    // Already gone.
  }
}
