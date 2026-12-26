// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { VoiceView } from "../src/renderer/components/VoiceView";
import { newAskProfile, type AskProfile } from "../src/shared/ask-ai";
import type { AskScreen } from "../src/shared/ask-desk";
import type { StreamClericApi } from "../src/shared/api";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel, TtsVoiceChoice } from "../src/shared/tts";

function voice(patch: Partial<TtsVoiceChoice> & Pick<TtsVoiceChoice, "id" | "name">): TtsVoiceChoice {
  return { language: "en_US", languageName: "English", quality: "medium", speakers: ["amy"], ...patch };
}

const AMY = voice({ id: "en-amy", name: "Amy" });
const RYAN = voice({ id: "en-ryan", name: "Ryan", quality: "high", speakers: ["ryan", "tom"] });
const catalog = [AMY, RYAN];

/** A built-in Speech panel: the character engine installed with one voice, the catalogue loaded, Amy installed. */
function speechPanel(builtin: Partial<typeof DEFAULT_BUILTIN_TTS> = {}): TtsPanel {
  return {
    baseUrl: "http://127.0.0.1:17761",
    ok: true,
    error: "",
    state: null,
    shortcuts: { enabled: false, supported: true, detail: "" },
    mode: "builtin",
    // A saved Piper path keeps the install effect from firing.
    builtin: { ...DEFAULT_BUILTIN_TTS, piperBin: "/usr/local/bin/piper", ...builtin },
    speakers: ["lessac"],
    library: { phase: "idle", received: 0, total: 0, message: "", installed: [{ id: "en-amy", label: "Amy", path: "/voices/en-amy/en_US-amy-medium.onnx" }] },
    catalog,
    characters: {
      folder: "/voices/characters",
      runtime: { phase: "ready", message: "Ready — running on CPU.", device: "cpu", sizeMb: 1, installed: true, baseModels: "ready", loadHint: "" },
      voices: [{ id: "Narrator", label: "Narrator", status: "ready", note: "" }],
      lastNote: "",
    },
  };
}

function askScreen(profile: AskProfile = newAskProfile("ask")): AskScreen {
  return {
    profiles: [{ profile, keySaved: false, hookSaved: false, voiceNote: "", spend: { spent: 0, remaining: null, warn: false }, status: "", recall: { exchanges: 0, facts: [] } }],
    voices: [],
    message: "",
  };
}

interface Bridge {
  ops: string[][];
  saves: unknown[];
  askSaves: AskProfile[];
}

/** A bridge that records every speech call the Voice area makes. Every speech call answers with the panel. */
function bridge(panel: () => TtsPanel, answer?: (patch: Record<string, unknown>) => TtsPanel): Bridge {
  const record: Bridge = { ops: [], saves: [], askSaves: [] };
  window.streamCleric = {
    capabilities: { filePicker: true, alwaysOnTop: true, localTts: true, botLink: true },
    ttsState: async () => panel(),
    ttsLibrary: async (op: string, id = "") => {
      record.ops.push([op, id]);
      return panel();
    },
    characterVoice: async (op: string) => {
      record.ops.push([`character:${op}`]);
      return panel();
    },
    saveTtsSettings: async (patch: Record<string, unknown>) => {
      record.saves.push(patch);
      return answer ? answer(patch) : panel();
    },
    askScreen: async () => askScreen(),
    askSave: async (profile: AskProfile) => {
      record.askSaves.push(profile);
      return askScreen(profile);
    },
    askMemory: async () => askScreen(),
    blockedWords: async () => null,
  } as unknown as StreamClericApi;
  return record;
}

/** The Voice area holding its own tab, the way the desk holds it. */
function Area({ initial = "speech", speech }: { initial?: "speech" | "ask"; speech: () => TtsPanel }) {
  const [tab, setTab] = useState<"speech" | "ask">(initial);
  return createElement(VoiceView, { tab, onTab: setTab, panel: speech() });
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  unmount();
});

function unmount(): void {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  delete window.streamCleric;
}

async function mount(element: ReturnType<typeof createElement>): Promise<HTMLElement> {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(element);
  });
  return host;
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function click(node: HTMLElement | null | undefined): Promise<void> {
  await act(async () => {
    node?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function button(scope: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll("button")].find((item) => item.textContent === label);
}

function toggle(scope: ParentNode): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll("button")].find((item) => item.textContent === "Show voices" || item.textContent === "Hide voices");
}

function rowNamed(scope: ParentNode, name: string): HTMLLIElement | undefined {
  return [...scope.querySelectorAll<HTMLLIElement>("ul.tts-list > li")].find((row) => row.querySelector(".tts-line span")?.textContent?.startsWith(name));
}

/** Sets a controlled input the way a typed change reaches React. */
function setControl(element: HTMLInputElement | HTMLSelectElement | null, value: string): void {
  const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element?.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

describe("the Voice area", () => {
  it("shows Speech and Ask as two tabs, with the tab in use marked, and tells the desk when the other one is picked", async () => {
    let panel = speechPanel();
    bridge(() => panel);
    const page = await mount(createElement(Area, { speech: () => panel }));

    const tabs = page.querySelector('[data-testid="voice-tabs"]');
    expect(tabs?.getAttribute("aria-label")).toBe("Voice");
    const speechTab = page.querySelector<HTMLButtonElement>('[data-testid="voice-tab-speech"]');
    const askTab = page.querySelector<HTMLButtonElement>('[data-testid="voice-tab-ask"]');
    expect(speechTab?.textContent).toBe("Speech");
    expect(askTab?.textContent).toBe("Ask");
    // Speech is the tab in use: the queue is on the page and the Ask characters are not.
    expect(speechTab?.className).toContain(" on");
    expect(speechTab?.getAttribute("aria-current")).toBe("page");
    expect(page.querySelector('[data-testid="tts-live-strip"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="ask-page"]')).toBeNull();

    await click(askTab);
    expect(page.querySelector('[data-testid="voice-tab-ask"]')?.className).toContain(" on");
    expect(page.querySelector('[data-testid="voice-tab-ask"]')?.getAttribute("aria-current")).toBe("page");
    expect(page.querySelector('[data-testid="voice-tab-speech"]')?.className).not.toContain(" on");
    expect(page.querySelector('[data-testid="ask-page"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="ask-add"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="tts-live-strip"]')).toBeNull();

    await click(page.querySelector('[data-testid="voice-tab-speech"]'));
    expect(page.querySelector('[data-testid="tts-live-strip"]')).not.toBeNull();
  });

  it("asks about a dirty Ask sheet before it leaves the Ask tab, and stays on it when the answer is to stay", async () => {
    let panel = speechPanel();
    const api = bridge(() => panel);
    const page = await mount(createElement(Area, { initial: "ask", speech: () => panel }));
    await click(page.querySelector<HTMLElement>("[data-testid='ask-edit-jeeves']"));
    await act(async () => {
      setControl(page.querySelector<HTMLInputElement>("[data-testid='ask-name']"), "Watson");
    });
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");

    // Leaving the tab for Speech is leaving the sheet. The desk asks first, and the tab does not change yet.
    await click(page.querySelector<HTMLElement>("[data-testid='voice-tab-speech']"));
    expect(page.textContent).toContain("Save changes before leaving?");
    expect(page.querySelector('[data-testid="voice-tab-ask"]')?.className).toContain(" on");
    expect(page.querySelector('[data-testid="ask-sheet"]')).not.toBeNull();

    // Stay: the dialog closes and nothing is saved.
    await click(page.querySelector<HTMLElement>("[data-testid='leave-cancel']"));
    expect(page.textContent).not.toContain("Save changes before leaving?");
    expect(page.querySelector('[data-testid="voice-tab-ask"]')?.className).toContain(" on");
    expect(api.askSaves).toEqual([]);

    // Leave again and discard: the Speech tab opens and the sheet's edit is gone, not saved.
    await click(page.querySelector<HTMLElement>("[data-testid='voice-tab-speech']"));
    await click(page.querySelector<HTMLElement>("[data-testid='leave-discard']"));
    expect(page.querySelector('[data-testid="voice-tab-speech"]')?.className).toContain(" on");
    expect(page.querySelector('[data-testid="tts-live-strip"]')).not.toBeNull();
    expect(api.askSaves).toEqual([]);
  });

  it("switches tabs at once when the Ask sheet has nothing unsaved", async () => {
    let panel = speechPanel();
    bridge(() => panel);
    const page = await mount(createElement(Area, { initial: "ask", speech: () => panel }));
    await click(page.querySelector<HTMLElement>("[data-testid='ask-edit-jeeves']"));
    await click(page.querySelector<HTMLElement>("[data-testid='voice-tab-speech']"));
    expect(page.textContent).not.toContain("Save changes before leaving?");
    expect(page.querySelector('[data-testid="voice-tab-speech"]')?.className).toContain(" on");
  });
});

describe("the Speech cooldown editors", () => {
  it("saves the two Voice cooldowns in milliseconds when their fields are left", async () => {
    let panel = speechPanel({ cooldownMs: 4_000, userCooldownMs: 25_000 });
    const api = bridge(() => panel, (patch) => {
      panel = { ...panel, builtin: { ...panel.builtin, ...patch } as typeof DEFAULT_BUILTIN_TTS };
      return panel;
    });
    const page = await mount(createElement(Area, { speech: () => panel }));

    const cooldown = page.querySelector<HTMLInputElement>("[data-testid='tts-cooldown']");
    const userCooldown = page.querySelector<HTMLInputElement>("[data-testid='tts-user-cooldown']");
    expect(cooldown?.value).toBe("4");
    expect(userCooldown?.value).toBe("25");

    await act(async () => {
      setControl(cooldown, "12");
      cooldown?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(api.saves).toEqual([{ cooldownMs: 12_000 }]);

    await act(async () => {
      setControl(userCooldown, "30");
      userCooldown?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(api.saves).toEqual([{ cooldownMs: 12_000 }, { userCooldownMs: 30_000 }]);
  });
});

describe("the shared character setup saves itself", () => {
  async function openSetup() {
    let panel = speechPanel();
    const api = bridge(() => panel, (patch) => {
      panel = { ...panel, builtin: { ...panel.builtin, ...patch } as typeof DEFAULT_BUILTIN_TTS };
      return panel;
    });
    const page = await mount(createElement(Area, { speech: () => panel }));
    await click(page.querySelector<HTMLDetailsElement>('[data-testid="tts-sec-character"] > summary'));
    return { page, api };
  }

  it("saves the character voice when it is picked", async () => {
    const { page, api } = await openSetup();
    expect(page.querySelector<HTMLSelectElement>("[data-testid='character-voice']")?.value).toBe("");
    await act(async () => {
      setControl(page.querySelector<HTMLSelectElement>("[data-testid='character-voice']"), "Narrator");
    });
    expect(api.saves).toEqual([{ characterVoice: "Narrator" }]);
    // The pick shows at once, and stays once the saved settings come back with it.
    expect(page.querySelector<HTMLSelectElement>("[data-testid='character-voice']")?.value).toBe("Narrator");
    await settle();
    expect(page.querySelector<HTMLSelectElement>("[data-testid='character-voice']")?.value).toBe("Narrator");
  });

  it("saves the pitch when the slider is let go, and not while it is being dragged", async () => {
    const { page, api } = await openSetup();
    const pitch = page.querySelector<HTMLInputElement>("[data-testid='character-pitch']");
    await act(async () => {
      setControl(pitch, "-4");
    });
    await act(async () => {
      setControl(pitch, "-10");
    });
    // Two moves of the slider, and nothing is saved yet.
    expect(api.saves).toEqual([]);
    expect(pitch?.value).toBe("-10");
    await act(async () => {
      pitch?.dispatchEvent(new Event("pointerup", { bubbles: true }));
    });
    expect(api.saves).toEqual([{ characterPitch: -10 }]);
  });

  it("saves the length scale when its box is left, as a number or as the empty follow-the-base-voice", async () => {
    const { page, api } = await openSetup();
    const scale = page.querySelector<HTMLInputElement>("[data-testid='character-length-scale']");
    expect(scale?.value).toBe("");
    await act(async () => {
      setControl(scale, "0.9");
    });
    await act(async () => {
      setControl(scale, "0.92");
    });
    expect(api.saves).toEqual([]);
    await act(async () => {
      scale?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(api.saves).toEqual([{ characterLengthScale: 0.92 }]);

    // Clearing it is the saved "follow the base voice".
    await act(async () => {
      setControl(scale, "");
    });
    await act(async () => {
      scale?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(api.saves).toEqual([{ characterLengthScale: 0.92 }, { characterLengthScale: null }]);
  });

  it("saves nothing when a commit lands on the value already saved", async () => {
    const { page, api } = await openSetup();
    const pitch = page.querySelector<HTMLInputElement>("[data-testid='character-pitch']");
    const scale = page.querySelector<HTMLInputElement>("[data-testid='character-length-scale']");
    // The controls are there to be let go of and left.
    expect(pitch).not.toBeNull();
    expect(scale).not.toBeNull();
    await act(async () => {
      pitch?.dispatchEvent(new Event("pointerup", { bubbles: true }));
    });
    await act(async () => {
      scale?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(api.saves).toEqual([]);
    // For contrast, a real change on the same control does save.
    await act(async () => {
      setControl(pitch, "3");
      pitch?.dispatchEvent(new Event("pointerup", { bubbles: true }));
    });
    expect(api.saves).toEqual([{ characterPitch: 3 }]);
  });

  it("saves the engine switch on the spot, as it always did", async () => {
    const { page, api } = await openSetup();
    await click(page.querySelector<HTMLElement>("input[data-testid='character-engine-enabled']"));
    expect(api.saves).toEqual([{ characterVoiceEngineEnabled: false }]);
  });

  it("leaves the character voice out of Save voice, which still saves the Speech voice", async () => {
    let panel = speechPanel();
    const api = bridge(() => panel);
    const page = await mount(createElement(Area, { speech: () => panel }));
    // Pick a character voice in the shared setup, then change the Speech speaker and save the Speech form.
    await click(page.querySelector<HTMLDetailsElement>('[data-testid="tts-sec-character"] > summary'));
    await act(async () => {
      setControl(page.querySelector<HTMLSelectElement>("[data-testid='character-voice']"), "Narrator");
    });
    await click(page.querySelector<HTMLDetailsElement>('[data-testid="tts-sec-voice"] > summary'));
    // The Speaker choice is the one with the voice file's speakers in it.
    const speaker = [...page.querySelectorAll<HTMLSelectElement>("select")].find((select) => [...select.options].some((option) => option.value === "lessac"));
    expect(speaker).toBeDefined();
    await act(async () => {
      setControl(speaker ?? null, "lessac");
    });
    await act(async () => {
      page.querySelector<HTMLFormElement>("form.tts-builtin")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    // The character voice was saved when it was picked. Save voice wrote the Speech speaker and nothing of the character's.
    expect(api.saves[0]).toEqual({ characterVoice: "Narrator" });
    const saveVoice = api.saves.at(-1) as Record<string, unknown>;
    expect(saveVoice).toMatchObject({ mode: "builtin", speakerName: "lessac" });
    expect(saveVoice).not.toHaveProperty("characterVoice");
    expect(saveVoice).not.toHaveProperty("characterPitch");
    expect(saveVoice).not.toHaveProperty("characterLengthScale");
  });
});

describe("the shared voice catalogue", () => {
  it("keeps what it was showing across a tab switch, and does not load the catalogue again", async () => {
    let panel = speechPanel();
    let loads = 0;
    const api = bridge(() => panel);
    window.streamCleric = {
      ...window.streamCleric,
      ttsLibrary: async (op: string, id = "") => {
        api.ops.push([op, id]);
        if (op === "catalog") loads += 1;
        return panel;
      },
    } as unknown as StreamClericApi;
    const page = await mount(createElement(Area, { speech: () => panel }));
    await click(toggle(page));
    // The catalogue was already loaded, so opening it fetches nothing.
    expect(loads).toBe(0);
    expect(rowNamed(page, "Amy")).not.toBeNull();
    // On the Speech tab a row offers the Speech voice download.
    expect(button(rowNamed(page, "Amy")!, "Use")).toBeUndefined();
    expect(button(rowNamed(page, "Amy")!, "Delete")).toBeDefined();

    await click(page.querySelector<HTMLElement>("[data-testid='voice-tab-ask']"));
    // The same catalogue is still open on the Ask tab. Nothing was loaded again.
    expect(toggle(page)?.textContent).toBe("Hide voices");
    expect(loads).toBe(0);
    expect(rowNamed(page, "Amy")).not.toBeNull();
    expect(button(rowNamed(page, "Amy")!, "Delete")).toBeUndefined();

    await click(page.querySelector<HTMLElement>("[data-testid='voice-tab-speech']"));
    expect(toggle(page)?.textContent).toBe("Hide voices");
    expect(button(rowNamed(page, "Amy")!, "Delete")).toBeDefined();
  });

  it("shows a failed request in the shared block and clears it when the next one works", async () => {
    let panel = speechPanel();
    let fail = true;
    window.streamCleric = {
      ttsState: async () => panel,
      characterVoice: async () => {
        if (fail) throw new Error("That character voice is not available.");
        return panel;
      },
    } as unknown as StreamClericApi;
    const page = await mount(createElement(Area, { speech: () => panel }));
    await click(page.querySelector<HTMLDetailsElement>('[data-testid="tts-sec-character"] > summary'));
    expect(page.querySelector("[data-testid='voice-error']")).toBeNull();
    await click(button(page, "Rescan"));
    expect(page.querySelector("[data-testid='voice-error']")?.textContent).toBe("That character voice is not available.");
    fail = false;
    await click(button(page, "Rescan"));
    expect(page.querySelector("[data-testid='voice-error']")).toBeNull();
  });

  it("forgets a fetched voice once the Ask sheet closes, so a later Use takes no file from it", async () => {
    let panel = speechPanel();
    const api = bridge(() => panel);
    const page = await mount(createElement(Area, { initial: "ask", speech: () => panel }));
    await click(page.querySelector<HTMLElement>("[data-testid='ask-edit-jeeves']"));
    await click(toggle(page));
    await click(button(rowNamed(page, "Ryan")!, "Download"));
    expect(api.ops).toEqual([["download-voice", "en-ryan"]]);

    // Close the sheet and open it again. The fetched voice is nobody's now.
    await click(button(page, "Characters"));
    expect(page.querySelector("[data-testid='ask-sheet']")).toBeNull();
    expect(button(rowNamed(page, "Ryan")!, "Use")).toBeUndefined();
    await click(page.querySelector<HTMLElement>("[data-testid='ask-edit-jeeves']"));
    await click(button(rowNamed(page, "Amy")!, "Use"));
    await click(page.querySelector<HTMLElement>("[data-testid='unsaved-save']"));
    const base = newAskProfile("ask");
    expect(api.askSaves).toEqual([{ ...base, personas: [{ ...base.personas[0], voice: "amy" }, ...base.personas.slice(1)] }]);
  });
});

/** The text of the option a select shows as chosen. React marks that option with `selected`. */
function chosenOption(options: string): string | undefined {
  const chosen = [...options.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].find((match) => /\bselected/.test(match[1] ?? ""));
  return chosen?.[2];
}

function selectedOption(html: string, testId: string): string | undefined {
  const select = new RegExp(`<select[^>]*data-testid="${testId}"[^>]*>([\\s\\S]*?)</select>`).exec(html);
  return chosenOption(select?.[1] ?? "");
}

/** The option a select shows as chosen, among the selects that offer the given option value. The first one is read. */
function selectShowing(html: string, optionValue: string): string | undefined {
  const select = [...html.matchAll(/<select[^>]*>([\s\S]*?)<\/select>/g)].find((match) => (match[1] ?? "").includes(`value="${optionValue}"`));
  return select ? chosenOption(select[1] ?? "") : undefined;
}

function staticArea(tab: "speech" | "ask", panel: TtsPanel): string {
  return renderToStaticMarkup(createElement(VoiceView, { tab, onTab: () => undefined, panel }));
}

describe("the Voice area from a saved tts.json", () => {
  /** The fields of a tts.json written before Voice, over the defaults. */
  const SAVED = {
    mode: "builtin",
    piperBin: "/opt/piper/piper",
    modelPath: "/voices/en_US-lessac-medium/en_US-lessac-medium.onnx",
    speakerName: "lessac",
    lengthScale: 1.15,
    characterVoice: "Narrator",
    characterPitch: -10,
    characterLengthScale: 0.92,
    characterIndexRate: 0.75,
    characterDevice: "rocm",
    characterVoicesDir: "/voices/characters",
    characterVoiceEngineEnabled: true,
    characterVoicePrecision: "fp32",
    outputDeviceId: "speakers/usb-headset-1",
  } as const;

  const savedPanel: TtsPanel = {
    ...speechPanel(SAVED as Partial<typeof DEFAULT_BUILTIN_TTS>),
    characters: {
      folder: "/voices/characters",
      runtime: {
        phase: "ready",
        message: "Ready — running on ROCm.",
        device: "rocm",
        sizeMb: 1,
        installed: true,
        baseModels: "ready",
        loadHint: "",
        choices: [
          { id: "auto", label: "This computer" },
          { id: "rocm", label: "ROCm" },
        ],
      },
      voices: [{ id: "Narrator", label: "Narrator", status: "ready", note: "" }],
      lastNote: "",
    },
  };

  it("shows the shared character setup filled from the file's values", () => {
    const html = staticArea("speech", savedPanel);
    // The base character voice, its pitch, and its length scale are the file's.
    expect(selectedOption(html, "character-voice")).toBe("Narrator");
    expect(html).toMatch(/<input[^>]*data-testid="character-pitch"[^>]*value="-10"/);
    expect(html).toMatch(/<input[^>]*data-testid="character-length-scale"[^>]*value="0.92"/);
    // The engine switch is on, the precision is fp32, and the engine device is rocm.
    expect(html).toMatch(/<input[^>]*data-testid="character-engine-enabled"[^>]*checked/);
    expect(selectedOption(html, "character-precision")).toBe("fp32 (best fidelity)");
    expect(selectShowing(html, "rocm")).toBe("ROCm");
  });

  it("has the shared setup once on each tab, below the tab row", () => {
    for (const tab of ["speech", "ask"] as const) {
      const html = staticArea(tab, savedPanel);
      expect(html.match(/data-testid="character-voices"/g), tab).toHaveLength(1);
      expect(html.match(/data-testid="character-engine-enabled"/g), tab).toHaveLength(1);
      expect(html.match(/data-testid="voice-catalog"/g), tab).toHaveLength(1);
      expect(html.match(/>Show voices</g), tab).toHaveLength(1);
      // The tab row is at the top; the switch is in the shared block below it,
      // not inside either tab's body.
      expect(html.indexOf('data-testid="voice-tabs"')).toBeLessThan(html.indexOf('data-testid="voice-shared"'));
      expect(html.indexOf('data-testid="voice-shared"')).toBeLessThan(html.indexOf('data-testid="character-engine-enabled"'));
    }
    // One output setting: the Speech tab has the one control, and the Ask tab has none of its own.
    expect(staticArea("speech", savedPanel).match(/data-testid="alert-output-device"/g)).toHaveLength(1);
    expect(staticArea("ask", savedPanel)).not.toContain("alert-output-device");
    // A character's own settings are the Ask sheet's. None of them is in the shared block.
    const ask = staticArea("ask", savedPanel);
    const block = ask.slice(ask.indexOf('data-testid="voice-shared"'), ask.indexOf('data-testid="ask-page"'));
    expect(block).not.toContain("ask-character-voice");
  });

  it("keeps the character setup inside built-in Speech mode, on both tabs", () => {
    const external: TtsPanel = { ...savedPanel, mode: "external" };
    expect(staticArea("speech", external)).not.toContain('data-testid="character-voices"');
    expect(staticArea("speech", external)).not.toContain('data-testid="voice-shared"');
    expect(staticArea("ask", external)).not.toContain('data-testid="character-voices"');
    // Ask always lists the catalogue: a character's voice file does not depend on the Speech mode.
    expect(staticArea("ask", external)).toContain('data-testid="voice-catalog"');
  });
});
