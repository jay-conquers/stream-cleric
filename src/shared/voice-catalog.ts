import type { TtsVoiceChoice } from "./tts";

/** How many catalog rows a voice picker shows at once. */
export const VOICE_LIST_LIMIT = 40;

export interface VoiceCatalogFacets {
  languages: string[];
  qualities: string[];
}

/** Language and quality menus for a voice catalog. */
export function voiceCatalogFacets(catalog: readonly TtsVoiceChoice[]): VoiceCatalogFacets {
  return {
    languages: [...new Set(catalog.map((voice) => voice.language))].sort(),
    qualities: [...new Set(catalog.map((voice) => voice.quality))].sort(),
  };
}

/** Spoken language name for a language code, or the code when the catalog has none. */
export function voiceLanguageName(catalog: readonly TtsVoiceChoice[], code: string): string {
  return catalog.find((voice) => voice.language === code)?.languageName || code;
}

/**
 * Voices that match the search, language, and quality.
 * The search looks at the name, the language name, the language code, and the id.
 */
export function filterVoiceCatalog(
  catalog: readonly TtsVoiceChoice[],
  query: string,
  language: string,
  quality: string,
): TtsVoiceChoice[] {
  const needle = query.trim().toLowerCase();
  return catalog.filter((voice) => {
    if (language && voice.language !== language) return false;
    if (quality && voice.quality !== quality) return false;
    if (!needle) return true;
    return `${voice.name} ${voice.languageName} ${voice.language} ${voice.id}`.toLowerCase().includes(needle);
  }).slice(0, VOICE_LIST_LIMIT);
}
