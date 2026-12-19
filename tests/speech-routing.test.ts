import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SPEECH_DOUBLE_PLAY_NOTE } from "../src/shared/audio-output";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel } from "../src/shared/tts";
import { TtsView } from "../src/renderer/components/TtsView";

function panelWithDevice(outputDeviceId: string): TtsPanel {
  return {
    baseUrl: "http://127.0.0.1:17761",
    ok: true,
    error: "",
    state: null,
    shortcuts: { enabled: false, supported: true, detail: "" },
    mode: "builtin",
    builtin: { ...DEFAULT_BUILTIN_TTS, outputDeviceId },
    speakers: [],
    library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
    catalog: [],
    characters: { folder: "", runtime: { phase: "idle", message: "", device: "", sizeMb: 0 }, voices: [], lastNote: "" },
  };
}

describe("Speech audio routing visibility", () => {
  it("shows the double-play warning when a local device is selected", () => {
    const html = renderToStaticMarkup(createElement(TtsView, { panel: panelWithDevice("headphones") }));
    expect(html).toContain('data-testid="speech-double-play"');
    expect(html).toContain(SPEECH_DOUBLE_PLAY_NOTE);
    expect(html).toContain('data-testid="speech-effective-output"');
  });

  it("shows no double-play warning when the system default is in use", () => {
    const html = renderToStaticMarkup(createElement(TtsView, { panel: panelWithDevice("") }));
    expect(html).not.toContain('data-testid="speech-double-play"');
    expect(html).not.toContain(SPEECH_DOUBLE_PLAY_NOTE);
    expect(html).toContain('data-testid="speech-output-routing"');
  });

  it("names the overlay strip's role in the Speech copy", () => {
    const html = renderToStaticMarkup(createElement(TtsView, { panel: panelWithDevice("") }));
    expect(html).toContain("Speech always plays through the overlay browser source (the overlay strip)");
  });
});
