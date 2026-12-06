import fs from "node:fs";
import path from "node:path";
import { writePrivateJson } from "../../shared/private-file";
import { normalizeBuiltinTts, type BuiltinTtsSettings } from "../../shared/tts-builtin";

export function ttsSettingsPath(dir: string): string {
  return path.join(dir, "tts.json");
}

export function loadTtsSettings(file: string): BuiltinTtsSettings {
  try {
    return normalizeBuiltinTts(JSON.parse(fs.readFileSync(file, "utf8")) as unknown);
  } catch {
    return normalizeBuiltinTts(null);
  }
}

export function saveTtsSettings(file: string, settings: BuiltinTtsSettings): Promise<BuiltinTtsSettings> {
  const next = normalizeBuiltinTts(settings);
  return writePrivateJson(file, next).then(() => next);
}
