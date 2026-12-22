// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { VoiceView } from "../src/renderer/components/VoiceView";
import type { StreamClericApi } from "../src/shared/api";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel, TtsVoiceChoice } from "../src/shared/tts";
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

describe("Speech voice catalog toggle", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  it("collapses the loaded catalog without loading it again when reopened", async () => {
    const empty: TtsPanel = {
      baseUrl: "http://127.0.0.1:17761",
      ok: true,
      error: "",
      state: null,
      shortcuts: { enabled: false, supported: true, detail: "" },
      mode: "builtin",
      builtin: DEFAULT_BUILTIN_TTS,
      speakers: [],
      library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
      catalog: [],
      characters: { folder: "", runtime: { phase: "idle", message: "", device: "", sizeMb: 0 }, voices: [], lastNote: "" },
    };
    let panel = empty;
    let catalogLoads = 0;
    window.streamCleric = {
      ttsState: async () => panel,
      ttsLibrary: async (op: string) => {
        if (op === "catalog") {
          catalogLoads += 1;
          panel = { ...panel, catalog };
        }
        return panel;
      },
    } as unknown as StreamClericApi;

    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(VoiceView, { tab: "speech", onTab: () => undefined }));
    });
    const toggle = (): HTMLButtonElement | undefined =>
      [...(host?.querySelectorAll("button") ?? [])].find((button) => button.textContent === "Show voices" || button.textContent === "Hide voices");

    expect(toggle()?.textContent).toBe("Show voices");
    expect(host.textContent).not.toContain("Amy");

    await act(async () => {
      toggle()?.click();
    });
    expect(catalogLoads).toBe(1);
    expect(toggle()?.textContent).toBe("Hide voices");
    expect(host.textContent).toContain("Amy");

    await act(async () => {
      toggle()?.click();
    });
    expect(toggle()?.textContent).toBe("Show voices");
    expect(host.textContent).not.toContain("Amy");

    await act(async () => {
      toggle()?.click();
    });
    expect(catalogLoads).toBe(1);
    expect(toggle()?.textContent).toBe("Hide voices");
    expect(host.textContent).toContain("Amy");
  });
});
