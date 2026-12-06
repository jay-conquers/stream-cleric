import path from "node:path";
import { defaultConfigGuard, type ConfigGuard } from "../../shared/config-guard";
import { writePrivateJson } from "../../shared/private-file";
import { jsonObject } from "../../shared/record";
import {
  defaultSoundTimersConfig,
  normalizeSoundTimers,
  type SoundTimersConfig,
} from "../../shared/sound-timers";

const NEWER = "These sound timers were saved by a newer Stream Cleric. They were left unchanged.";

export function soundTimersFile(dir: string): string {
  return path.join(dir, "sound-timers.json");
}

export interface SoundTimersDisk {
  config: SoundTimersConfig;
  refused: boolean;
  message: string;
}

export function readSoundTimers(dir: string, guard: ConfigGuard = defaultConfigGuard): SoundTimersDisk {
  const file = soundTimersFile(dir);
  const read = guard.readUserJson(file, { using: "no sound timers" });
  if (read.kind === "missing") return { config: defaultSoundTimersConfig(), refused: false, message: "" };
  if (read.kind === "blocked") return { config: defaultSoundTimersConfig(), refused: true, message: read.notice };
  if (read.kind === "corrupt") return { config: defaultSoundTimersConfig(), refused: true, message: read.notice };
  if (newer(read.value)) {
    guard.protectFile(file, NEWER);
    return { config: defaultSoundTimersConfig(), refused: true, message: NEWER };
  }
  const parsed = normalizeSoundTimers(read.value);
  if (!parsed.ok) return { config: defaultSoundTimersConfig(), refused: true, message: parsed.message };
  return { config: parsed.config, refused: false, message: "" };
}

export function writeSoundTimers(dir: string, config: SoundTimersConfig, guard: ConfigGuard = defaultConfigGuard): Promise<SoundTimersDisk> {
  const file = soundTimersFile(dir);
  const current = guard.readUserJson(file, { using: "no sound timers" });
  if (current.kind === "blocked" || current.kind === "corrupt") {
    throw new Error(current.notice);
  }
  if (current.kind === "ok" && newer(current.value)) throw new Error(NEWER);
  return writePrivateJson(file, config).then(() => {
    guard.markReplaced(file);
    return readSoundTimers(dir, guard);
  });
}

function newer(raw: unknown): boolean {
  const row = jsonObject(raw);
  if (!row || !("version" in row)) return false;
  return typeof row.version !== "number" || !Number.isInteger(row.version) || row.version > 1;
}
