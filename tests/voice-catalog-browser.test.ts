// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import fs from "node:fs";
import path from "node:path";
import { createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { CharacterEngineSwitch } from "../src/renderer/components/CharacterVoicePicker";
import { VoiceView } from "../src/renderer/components/VoiceView";
import { VoiceCatalogBrowser } from "../src/renderer/components/VoiceCatalogBrowser";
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
const THORSTEN = voice({ id: "de-thorsten", name: "Thorsten", language: "de_DE", languageName: "German" });
const catalog = [AMY, RYAN, THORSTEN];
const AMY_PATH = "/voices/en-amy/en_US-amy-medium.onnx";

/** A builtin Speech panel with the catalogue loaded and Amy already on this computer. */
function speechPanel(): TtsPanel {
  return {
    baseUrl: "http://127.0.0.1:17761",
    ok: true,
    error: "",
    state: null,
    shortcuts: { enabled: false, supported: true, detail: "" },
    mode: "builtin",
    // A saved Piper path keeps the install effect from firing.
    builtin: { ...DEFAULT_BUILTIN_TTS, piperBin: "/usr/local/bin/piper" },
    speakers: [],
    library: { phase: "idle", received: 0, total: 0, message: "", installed: [{ id: "en-amy", label: "Amy", path: AMY_PATH }] },
    catalog,
    characters: { folder: "", runtime: { phase: "idle", message: "", device: "", sizeMb: 0 }, voices: [], lastNote: "" },
  };
}

function askScreen(profile: AskProfile = newAskProfile("ask")): AskScreen {
  return {
    profiles: [{ profile, keySaved: false, hookSaved: false, voiceNote: "", spend: { spent: 0, remaining: null, warn: false }, status: "", recall: { exchanges: 0, facts: [] } }],
    voices: [],
    message: "",
  };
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

async function mount(element: ReactElement): Promise<HTMLElement> {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(element);
  });
  return host;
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

function rows(scope: ParentNode): HTMLLIElement[] {
  return [...scope.querySelectorAll<HTMLLIElement>("ul.tts-list > li")];
}

function rowNamed(scope: ParentNode, name: string): HTMLLIElement | undefined {
  return rows(scope).find((row) => row.querySelector(".tts-line span")?.textContent?.startsWith(name));
}

function names(scope: ParentNode): (string | undefined)[] {
  return rows(scope).map((row) => row.querySelector(".tts-line span")?.textContent ?? undefined);
}

function options(select: HTMLSelectElement | null): string[] {
  return [...(select?.options ?? [])].map((option) => option.textContent ?? "");
}

/** Sets a controlled input the way a typed change reaches React. */
function setControl(element: HTMLInputElement | HTMLSelectElement | null, value: string): void {
  const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element?.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

/**
 * A bridge that records every speech call a page makes. `ttsLibrary` and
 * `saveTtsSettings` both answer with the panel `speech()` returns.
 */
function fakeBridge(speech: () => TtsPanel, rest: Record<string, unknown> = {}): { ops: string[][]; saves: unknown[] } {
  const ops: string[][] = [];
  const saves: unknown[] = [];
  window.streamCleric = {
    ttsState: async () => speech(),
    ttsLibrary: async (op: string, id = "") => {
      ops.push([op, id]);
      return speech();
    },
    saveTtsSettings: async (patch: unknown) => {
      saves.push(patch);
      return speech();
    },
    ...rest,
  } as unknown as StreamClericApi;
  return { ops, saves };
}

/**
 * The Ask page on a bridge that records its speech calls and Ask saves. A
 * download lands in the installed list and nothing else changes, as in the app.
 */
function askBridge(saves: AskProfile[]): { ops: string[][]; ttsSaves: unknown[] } {
  let speech = speechPanel();
  const ops: string[][] = [];
  const ttsLibrary = async (op: string, id = ""): Promise<TtsPanel> => {
    ops.push([op, id]);
    if (op === "download-voice" && id && !speech.library.installed.some((item) => item.id === id)) {
      speech = { ...speech, library: { ...speech.library, installed: [...speech.library.installed, { id, label: id, path: `/voices/${id}/model.onnx` }] } };
    }
    return speech;
  };
  const base = fakeBridge(() => speech, {
    ttsLibrary,
    askScreen: async () => askScreen(),
    askSave: async (profile: AskProfile) => {
      saves.push(profile);
      return askScreen(profile);
    },
    askMemory: async () => askScreen(),
  });
  return { ops, ttsSaves: base.saves };
}

/** The Voice area on a tab. The catalogue and the engine switch are its shared block, above the tabs. */
function voiceArea(tab: "speech" | "ask"): ReactElement {
  return createElement(VoiceView, { tab, onTab: () => undefined });
}

/** The Voice area on the Ask tab with a character open and its voice catalogue showing. */
async function openCharacterVoiceBrowser(): Promise<HTMLElement> {
  const page = await mount(voiceArea("ask"));
  await click(page.querySelector<HTMLElement>("[data-testid='ask-edit-jeeves']"));
  await click(toggle(page));
  expect(toggle(page)?.textContent).toBe("Hide voices");
  return page;
}

describe("voice catalogue browser", () => {
  it("stays closed until opened, loads the catalogue once, and does not load it again when reopened", async () => {
    let loads = 0;
    const browser = (voices: readonly TtsVoiceChoice[]) => createElement(VoiceCatalogBrowser, {
      catalog: voices,
      busy: false,
      onLoadCatalog: () => {
        loads += 1;
      },
      renderActions: () => null,
    });
    const page = await mount(browser([]));

    expect(toggle(page)?.textContent).toBe("Show voices");
    expect(page.querySelector(".custom-offset")).toBeNull();
    expect(page.querySelector("ul.tts-list")).toBeNull();

    await click(toggle(page));
    expect(loads).toBe(1);
    expect(toggle(page)?.textContent).toBe("Hide voices");
    // The host's load has not answered yet: no list, and no "nothing matched" note either.
    expect(page.querySelector("ul.tts-list")).toBeNull();
    expect(page.textContent).not.toContain("No voices match that search.");

    await act(async () => {
      root?.render(browser(catalog));
    });
    expect(names(page)).toEqual(["Amy", "Ryan · 2 speakers", "Thorsten"]);

    await click(toggle(page));
    expect(toggle(page)?.textContent).toBe("Show voices");
    expect(page.querySelector("ul.tts-list")).toBeNull();

    await click(toggle(page));
    expect(loads).toBe(1);
    expect(toggle(page)?.textContent).toBe("Hide voices");
    expect(names(page)).toEqual(["Amy", "Ryan · 2 speakers", "Thorsten"]);
  });

  it("renders each voice's line followed by the row actions its page supplies", async () => {
    const page = await mount(createElement(VoiceCatalogBrowser, {
      catalog,
      busy: false,
      onLoadCatalog: () => undefined,
      renderActions: (item) => createElement("span", { "data-testid": `row-action-${item.id}` }, item.speakers[0]),
    }));
    await click(toggle(page));

    const lines = rows(page).map((row) => row.querySelector("p.tts-line"));
    expect(lines.map((line) => line?.className)).toEqual(["tts-line", "tts-line", "tts-line"]);
    expect(lines.map((line) => line?.querySelector("strong")?.textContent)).toEqual(["en_US · medium", "en_US · high", "de_DE · medium"]);
    expect(names(page)).toEqual(["Amy", "Ryan · 2 speakers", "Thorsten"]);
    // The actions come straight after the line, inside the same row.
    expect(rows(page).map((row) => [...row.children].map((child) => child.tagName))).toEqual([["P", "SPAN"], ["P", "SPAN"], ["P", "SPAN"]]);
    expect(rows(page).map((row) => row.querySelector("[data-testid^='row-action-']")?.textContent)).toEqual(["amy", "ryan", "amy"]);
  });

  it("offers the same search, language, and quality filters on either page", async () => {
    const page = await mount(createElement(VoiceCatalogBrowser, {
      catalog,
      busy: false,
      onLoadCatalog: () => undefined,
      renderActions: () => null,
    }));
    await click(toggle(page));

    const labels = [...page.querySelectorAll(".custom-offset > label")].map((label) => label.firstChild?.textContent);
    expect(labels).toEqual(["Search", "Language", "Quality"]);
    const [search, language, quality] = page.querySelectorAll(".custom-offset input, .custom-offset select");
    expect(options(language as HTMLSelectElement)).toEqual(["All", "German", "English"]);
    expect(options(quality as HTMLSelectElement)).toEqual(["All", "high", "medium"]);

    await act(async () => {
      setControl(search as HTMLInputElement, "thor");
    });
    expect(names(page)).toEqual(["Thorsten"]);

    await act(async () => {
      setControl(search as HTMLInputElement, "");
      setControl(language as HTMLSelectElement, "en_US");
    });
    expect(names(page)).toEqual(["Amy", "Ryan · 2 speakers"]);

    await act(async () => {
      setControl(quality as HTMLSelectElement, "high");
    });
    expect(names(page)).toEqual(["Ryan · 2 speakers"]);
  });

  it("says so when nothing matches, and only once there are voices to show", async () => {
    const page = await mount(createElement(VoiceCatalogBrowser, {
      catalog,
      busy: false,
      onLoadCatalog: () => undefined,
      renderActions: () => null,
    }));
    expect(page.textContent).not.toContain("No voices match that search.");
    await click(toggle(page));
    expect(page.textContent).not.toContain("No voices match that search.");

    await act(async () => {
      setControl(page.querySelector<HTMLInputElement>(".custom-offset input"), "zzz");
    });
    expect(rows(page)).toEqual([]);
    expect(page.querySelector("ul.tts-list")).not.toBeNull();
    expect([...page.querySelectorAll("p.form-note")].map((note) => note.textContent)).toEqual(["No voices match that search."]);
  });

  it("keeps the toggle disabled while its page is busy", async () => {
    const page = await mount(createElement(VoiceCatalogBrowser, {
      catalog,
      busy: true,
      onLoadCatalog: () => undefined,
      renderActions: () => null,
    }));
    expect(toggle(page)?.disabled).toBe(true);
    await click(toggle(page));
    expect(page.querySelector("ul.tts-list")).toBeNull();
  });
});

describe("character engine switch", () => {
  const props = { id: "character-engine-enabled", testId: "character-engine-enabled" };

  it("renders one labelled checkbox under the id and test id its page names", async () => {
    for (const id of ["character-engine-enabled", "ask-character-engine-enabled"]) {
      const page = await mount(createElement(CharacterEngineSwitch, { id, testId: `${id}-test`, checked: true, disabled: false, onToggle: () => undefined }));
      const input = page.querySelector<HTMLInputElement>("input[type='checkbox']");
      expect(input?.id, id).toBe(id);
      expect(input?.getAttribute("data-testid"), id).toBe(`${id}-test`);
      expect(page.querySelector("label.check-row")?.getAttribute("for"), id).toBe(id);
      expect(page.querySelector("label.check-row")?.textContent, id).toBe("Character voice engine");
      expect(input?.checked, id).toBe(true);
      expect(input?.disabled, id).toBe(false);
      unmount();
    }
  });

  it("hands the new on/off state to its page and stays quiet while disabled", async () => {
    const seen: boolean[] = [];
    const page = await mount(createElement(CharacterEngineSwitch, { ...props, checked: true, disabled: false, onToggle: (on: boolean) => seen.push(on) }));
    const input = page.querySelector<HTMLInputElement>("input[type='checkbox']");
    await click(input);
    // The page is told the new state. What is shown stays what the page says until it changes its mind.
    expect(seen).toEqual([false]);
    expect(input?.checked).toBe(true);

    await act(async () => {
      root?.render(createElement(CharacterEngineSwitch, { ...props, checked: false, disabled: true, onToggle: (on: boolean) => seen.push(on) }));
    });
    expect(input?.disabled).toBe(true);
    expect(input?.checked).toBe(false);
    await click(input);
    expect(seen).toEqual([false]);
    expect(input?.checked).toBe(false);
  });
});

describe("voice catalogue write contract", () => {
  it("keeps one catalogue row action set per tab: Use is offered on Ask only while a character is open", async () => {
    const saves: AskProfile[] = [];
    const api = askBridge(saves);
    const page = await mount(voiceArea("ask"));
    await click(toggle(page));
    // No character is open, so there is nobody to give a voice to. The row can still be heard and fetched.
    expect(button(rowNamed(page, "Amy")!, "Use")).toBeUndefined();
    expect(button(rowNamed(page, "Amy")!, "Download")).toBeDefined();
    expect(button(rowNamed(page, "Amy")!, "Delete")).toBeUndefined();

    await click(page.querySelector<HTMLElement>("[data-testid='ask-edit-jeeves']"));
    expect(button(rowNamed(page, "Amy")!, "Use")).toBeDefined();
    await click(button(rowNamed(page, "Amy")!, "Use"));
    expect(page.querySelector<HTMLSelectElement>("[data-testid='ask-persona-voice']")?.value).toBe("amy");
    expect(api.ops).toEqual([]);
    expect(api.ttsSaves).toEqual([]);
  });
  it("Speech: Download selects the voice for the whole Speech page and never only fetches it", async () => {
    const api = fakeBridge(speechPanel);
    const page = await mount(voiceArea("speech"));
    await click(toggle(page));
    expect(api.ops).toEqual([]);

    const ryan = rowNamed(page, "Ryan");
    expect(ryan).not.toBeUndefined();
    await click(button(ryan!, "Download"));
    expect(api.ops).toEqual([["use-voice", "en-ryan"]]);

    await click(button(ryan!, "Preview"));
    expect(api.ops).toEqual([["use-voice", "en-ryan"], ["preview", "en-ryan"]]);

    // Delete is offered only for a voice that is already on this computer.
    expect(button(ryan!, "Delete")).toBeUndefined();
    const amy = rowNamed(page, "Amy");
    await click(button(amy!, "Delete"));
    expect(api.ops).toEqual([["use-voice", "en-ryan"], ["preview", "en-ryan"], ["delete-voice", "en-amy"]]);

    expect(api.ops.map(([op]) => op)).not.toContain("download-voice");
    expect(button(amy!, "Use")).toBeUndefined();
  });

  it("Ask: Download only fetches the voice and never selects it for the Speech page", async () => {
    const saves: AskProfile[] = [];
    const api = askBridge(saves);
    const page = await openCharacterVoiceBrowser();

    await click(button(rowNamed(page, "Ryan")!, "Download"));
    expect(api.ops).toEqual([["download-voice", "en-ryan"]]);
    expect(api.ttsSaves).toEqual([]);
    expect(api.ops.map(([op]) => op)).not.toContain("use-voice");
    // The fetched voice is a candidate for this character, not a replacement for Speech's.
    expect(button(rowNamed(page, "Ryan")!, "Use")).toBeDefined();
    expect(button(rowNamed(page, "Ryan")!, "Delete")).toBeUndefined();
    expect(page.querySelector<HTMLSelectElement>("[data-testid='ask-persona-voice']")?.value).toBe("");
  });

  it("Ask: Preview only plays a sample of the voice", async () => {
    const saves: AskProfile[] = [];
    const api = askBridge(saves);
    const page = await openCharacterVoiceBrowser();

    await click(button(rowNamed(page, "Amy")!, "Preview"));
    expect(api.ops).toEqual([["preview", "en-amy"]]);
    expect(api.ttsSaves).toEqual([]);
    expect(saves).toEqual([]);
    expect(page.querySelector<HTMLSelectElement>("[data-testid='ask-persona-voice']")?.value).toBe("");
  });

  it("Ask: Use writes only that character's voice fields and makes no speech call", async () => {
    const saves: AskProfile[] = [];
    const api = askBridge(saves);
    const page = await openCharacterVoiceBrowser();

    await click(button(rowNamed(page, "Ryan")!, "Use"));
    // Picking a voice for a character is an edit on this page: nothing is fetched or saved elsewhere.
    expect(api.ops).toEqual([]);
    expect(page.querySelector<HTMLSelectElement>("[data-testid='ask-persona-voice']")?.value).toBe("ryan");

    await click(page.querySelector<HTMLElement>("[data-testid='unsaved-save']"));
    const base = newAskProfile("ask");
    expect(saves).toEqual([{ ...base, personas: [{ ...base.personas[0], voice: "ryan" }, ...base.personas.slice(1)] }]);
    expect(api.ttsSaves).toEqual([]);
  });

  it("Ask: Use takes the file of a voice it just downloaded, never the Speech page's saved voice", async () => {
    const saves: AskProfile[] = [];
    const api = askBridge(saves);
    const page = await openCharacterVoiceBrowser();

    await click(button(rowNamed(page, "Ryan")!, "Download"));
    await click(button(rowNamed(page, "Ryan")!, "Use"));
    await click(page.querySelector<HTMLElement>("[data-testid='unsaved-save']"));

    expect(api.ops).toEqual([["download-voice", "en-ryan"]]);
    const base = newAskProfile("ask");
    expect(saves).toEqual([{
      ...base,
      personas: [{ ...base.personas[0], voice: "ryan", voiceModel: "/voices/en-ryan/model.onnx" }, ...base.personas.slice(1)],
    }]);
    expect(api.ttsSaves).toEqual([]);
  });

  it("the one engine switch saves the one shared engine setting, from either tab", async () => {
    const speech = fakeBridge(speechPanel);
    const page = await mount(voiceArea("speech"));
    // Exactly one switch on the Speech tab, and it is the shared block's.
    expect(page.querySelectorAll("[data-testid='character-engine-enabled']")).toHaveLength(1);
    await click(page.querySelector<HTMLElement>("input[data-testid='character-engine-enabled']"));
    expect(speech.saves).toEqual([{ characterVoiceEngineEnabled: false }]);
    unmount();

    const ask = fakeBridge(speechPanel, {
      askScreen: async () => askScreen(),
      askSave: async (profile: AskProfile) => askScreen(profile),
      askMemory: async () => askScreen(),
    });
    const editor = await mount(voiceArea("ask"));
    await click(editor.querySelector<HTMLElement>("[data-testid='ask-edit-jeeves']"));
    // The Ask sheet has no engine switch of its own any more. The one switch is the shared block's, above the tabs.
    expect(editor.querySelector("[data-testid='ask-character-engine-enabled']")).toBeNull();
    const switches = editor.querySelectorAll("[data-testid='character-engine-enabled']");
    expect(switches).toHaveLength(1);
    expect(editor.querySelector("[data-testid='voice-shared']")?.contains(switches[0]!)).toBe(true);
    expect(editor.querySelector("[data-testid='ask-sheet']")?.contains(switches[0]!)).toBe(false);
    await click(switches[0] as HTMLElement);
    expect(ask.saves).toEqual([{ characterVoiceEngineEnabled: false }]);
    expect(ask.ops).toEqual([]);
  });
});

describe("one voice catalogue browser, one engine switch", () => {
  function sources(dir: string): string[] {
    return fs.readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) return sources(full);
      return /\.tsx?$/.test(name) ? [full.split(path.sep).join("/")] : [];
    });
  }

  it("renders the voice catalogue toggle in the shared browser only", () => {
    const files = sources("src/renderer").filter((file) => fs.readFileSync(file, "utf8").includes('"Show voices"'));
    expect(files).toEqual(["src/renderer/components/VoiceCatalogBrowser.tsx"]);
  });

  it("mounts the voice catalogue browser once, in the Voice area's shared block", () => {
    const files = sources("src/renderer/components").filter((file) => fs.readFileSync(file, "utf8").includes("<VoiceCatalogBrowser"));
    expect(files).toEqual(["src/renderer/components/VoiceView.tsx"]);
  });

  it("renders the engine switch through the shared switch, once in the Voice area", () => {
    const files = sources("src/renderer/components").filter((file) => fs.readFileSync(file, "utf8").includes("<CharacterEngineSwitch"));
    // The Voice area's one switch is the shared character setup's. The other is the dashboard's Tonight strip,
    // which reads and writes the same one setting from the dashboard.
    expect(files).toEqual(["src/renderer/components/CharacterVoiceSetup.tsx", "src/renderer/components/TonightStrip.tsx"]);
    for (const file of ["src/renderer/components/TtsView.tsx", "src/renderer/components/AskView.tsx", "src/renderer/components/CharacterVoiceSetup.tsx"]) {
      const text = fs.readFileSync(file, "utf8");
      // The label is the shared switch's; no page writes it out by hand.
      expect(text, file).not.toContain("Character voice engine");
    }
  });
});
