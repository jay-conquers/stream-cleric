// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import { CHARACTER_PRECISION_CPU_NOTE } from "../src/shared/character-voice";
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

function livePanel(): TtsPanel {
  const view = panel();
  view.state = {
    paused: false,
    hold: false,
    status: { twitch: "live", youtube: "", youtube_subs: "" },
    overlays_connected: 2,
    current: { id: "1", platform: "twitch", user: "viewer", text: "Now this" },
    queue: [],
    pending: [{ id: "7", platform: "twitch", user: "waiting", text: "Needs a mod" }],
    stats: { accepted: 1, blocked: 0, cooldown: 0, played: 1, skipped: 0, expired: 0, failed: 0 },
    recent: [],
  };
  return view;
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

  async function render(view: TtsPanel = panel()): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(TtsView, { panel: view }));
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

  it("shows the precision control with both options and the CPU gating note", async () => {
    // The fixture's runtime reports a CPU device, so fp16 cannot apply here.
    const page = await render();
    const precision = page.querySelector<HTMLSelectElement>("[data-testid='character-precision']");
    expect(precision).not.toBeNull();
    expect(precision?.disabled).toBe(true);
    expect([...(precision?.options ?? [])].map((option) => option.value)).toEqual(["fp32", "fp16"]);
    expect([...(precision?.options ?? [])].map((option) => option.textContent)).toEqual([
      "fp32 (best fidelity)",
      "fp16 (less VRAM, for GPU-heavy games)",
    ]);
    const note = page.querySelector("[data-testid='character-precision-cpu-note']");
    expect(note?.textContent).toBe(CHARACTER_PRECISION_CPU_NOTE);
    expect(CHARACTER_PRECISION_CPU_NOTE).toContain("CUDA or ROCm");
    expect(CHARACTER_PRECISION_CPU_NOTE).toContain("runs fp32");
  });

  it("enables the precision control on a CUDA or ROCm machine", async () => {
    const gpu = panel();
    gpu.builtin = { ...gpu.builtin, characterDevice: "cuda", characterVoicePrecision: "fp16" };
    gpu.characters = { ...gpu.characters, runtime: { ...gpu.characters.runtime, device: "cuda" } };
    const page = await render(gpu);
    const precision = page.querySelector<HTMLSelectElement>("[data-testid='character-precision']");
    expect(precision?.disabled).toBe(false);
    expect(precision?.value).toBe("fp16");
    expect(page.querySelector("[data-testid='character-precision-cpu-note']")).toBeNull();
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

  it("pins the live strip above every configuration section, outside any disclosure", async () => {
    const page = await render(livePanel());
    const strip = page.querySelector("[data-testid='tts-live-strip']");
    expect(strip).not.toBeNull();
    expect(strip?.closest("details")).toBeNull();
    const voice = page.querySelector("#tts-sec-voice");
    expect(voice).not.toBeNull();
    expect(strip!.compareDocumentPosition(voice!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(strip?.querySelector(".tts-now")?.textContent).toContain("Now playing");
    expect(strip?.querySelector(".tts-actions")).not.toBeNull();
    expect(strip?.querySelector(".tts-columns")).not.toBeNull();
  });

  it("leaves status and shortcuts in the disclosure renamed Shortcuts and status", async () => {
    const page = await render(livePanel());
    const summaries = [...page.querySelectorAll("details.more-disclosure > summary")];
    expect(summaries.map((node) => node.textContent)).toContain("Shortcuts and status");
    expect(summaries.map((node) => node.textContent)).not.toContain("Queue and shortcuts");
    const disclosure = summaries.find((node) => node.textContent === "Shortcuts and status")?.parentElement ?? null;
    expect(disclosure?.querySelector(".tts-status")).not.toBeNull();
    expect(disclosure?.textContent).not.toContain("Now playing");
  });

  it("shows the waiting note in the strip and no transport buttons when there is no state", async () => {
    const page = await render();
    const strip = page.querySelector("[data-testid='tts-live-strip']");
    expect(strip?.textContent).toContain("The queue, now playing, and recent log show up when the external service answers.");
    expect([...page.querySelectorAll("button")].some((button) => button.textContent?.trim() === "Skip")).toBe(false);
  });
});
