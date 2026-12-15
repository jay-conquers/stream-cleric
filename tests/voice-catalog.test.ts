import { describe, expect, it } from "vitest";
import type { TtsVoiceChoice } from "../src/shared/tts";
import { filterVoiceCatalog, voiceCatalogFacets, voiceLanguageName } from "../src/shared/voice-catalog";

function voice(patch: Partial<TtsVoiceChoice> & Pick<TtsVoiceChoice, "id" | "name">): TtsVoiceChoice {
  return {
    language: "en_US",
    languageName: "English",
    quality: "medium",
    speakers: ["amy"],
    ...patch,
  };
}

const catalog = [
  voice({ id: "en-amy", name: "Amy", quality: "medium" }),
  voice({ id: "en-ryan", name: "Ryan", quality: "high", speakers: ["ryan"] }),
  voice({ id: "de-thorsten", name: "Thorsten", language: "de_DE", languageName: "German", quality: "medium" }),
];

describe("voice catalog filter", () => {
  it("derives language and quality menus and filters the same way on both pages", () => {
    expect(voiceCatalogFacets(catalog)).toEqual({
      languages: ["de_DE", "en_US"],
      qualities: ["high", "medium"],
    });
    expect(voiceLanguageName(catalog, "de_DE")).toBe("German");
    expect(voiceLanguageName(catalog, "missing")).toBe("missing");
    expect(filterVoiceCatalog(catalog, "thor", "", "").map((item) => item.id)).toEqual(["de-thorsten"]);
    expect(filterVoiceCatalog(catalog, "en_US", "", "high").map((item) => item.id)).toEqual(["en-ryan"]);
    expect(filterVoiceCatalog(catalog, "", "en_US", "").map((item) => item.id)).toEqual(["en-amy", "en-ryan"]);
  });
});
