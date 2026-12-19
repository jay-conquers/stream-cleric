// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel } from "../src/shared/tts";
import { TtsView } from "../src/renderer/components/TtsView";

function panel(): TtsPanel {
  return {
    baseUrl: "http://127.0.0.1:17761",
    ok: true,
    error: "",
    state: null,
    shortcuts: { enabled: false, supported: true, detail: "" },
    mode: "builtin",
    // A saved Piper path keeps the install effect from firing with no bridge.
    builtin: { ...DEFAULT_BUILTIN_TTS, piperBin: "/usr/local/bin/piper" },
    speakers: [],
    library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
    catalog: [],
    characters: {
      folder: "/voices",
      runtime: { phase: "ready", message: "", device: "cpu", sizeMb: 1, installed: true, baseModels: "ready", loadHint: "" },
      voices: [{ id: "Narrator", label: "Narrator", status: "ready", note: "" }],
      lastNote: "",
    },
  };
}

describe("Speech page sections", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  async function render(): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(TtsView, { panel: panel() }));
    });
    return host;
  }

  it("renders every section as a closed expander with a stable id", async () => {
    const page = await render();
    const sections: [string, string][] = [
      ["tts-sec-voice", "Voice"],
      ["tts-sec-character", "Character voices"],
      ["tts-sec-output", "Output & engine"],
      ["tts-sec-overlay", "On the overlay"],
      ["tts-sec-pronunciations", "Pronunciations"],
      ["tts-sec-filters", "Skip lines"],
      ["tts-sec-events", "Events"],
      ["tts-sec-audience", "Who can use !tts"],
    ];
    for (const [id, summary] of sections) {
      const details = page.querySelector<HTMLDetailsElement>(`#${id}`);
      expect(details, id).not.toBeNull();
      expect(details?.tagName).toBe("DETAILS");
      expect(details?.open, id).toBe(false);
      expect(details?.querySelector("summary")?.textContent, id).toBe(summary);
    }
  });

  it("boxes the character-voice block as a sub-panel inside its section", async () => {
    const page = await render();
    const section = page.querySelector<HTMLDetailsElement>("#tts-sec-character");
    const block = page.querySelector("[data-testid='character-voices']");
    expect(section?.contains(block)).toBe(true);
    expect(block?.classList.contains("sub-panel")).toBe(true);
  });

  it("keeps every section independent", async () => {
    const page = await render();
    const voice = page.querySelector<HTMLDetailsElement>("#tts-sec-voice");
    const audience = page.querySelector<HTMLDetailsElement>("#tts-sec-audience");
    await act(async () => {
      voice?.setAttribute("open", "");
    });
    expect(voice?.open).toBe(true);
    expect(audience?.open).toBe(false);
  });
});
