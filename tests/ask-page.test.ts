// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AskImportPanel } from "../src/renderer/components/AskImportPanel";
import { AskView } from "../src/renderer/components/AskView";
import { VoiceView } from "../src/renderer/components/VoiceView";
import { ASK_BASE_VOICE_WARNING, newAskProfile, SAMPLE_PERSONA, type AskProfile } from "../src/shared/ask-ai";
import { ASK_AGENT_LAPSE_NOTE, ASK_AGENT_LATENCY_NOTE, type AskImportView, type AskScreen } from "../src/shared/ask-desk";
import type { StreamClericApi } from "../src/shared/api";
import { CHARACTER_RIGHTS_NOTE, CHARACTER_VOICE_MISSING_NOTE, characterSetupBlocker } from "../src/shared/character-voice";
import { RVC_CPU_LOAD_HINT } from "../src/shared/rvc-release";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel } from "../src/shared/tts";

const SECRET = "xai-secret-value-should-not-leak";

function viewOf(profile: AskProfile, keySaved = false, hookSaved = false): AskScreen {
  return {
    profiles: [{
      profile,
      keySaved,
      hookSaved,
      voiceNote: "",
      spend: { spent: 0, remaining: null, warn: false },
      status: "",
      recall: { exchanges: 0, facts: [] },
    }],
    voices: [],
    message: "",
  };
}

describe("Ask page", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  async function render(): Promise<HTMLDivElement> {
    return mount(createElement(AskView));
  }

  /** The Ask tab inside the Voice area, where the voice catalogue lives now: above the tabs, shared with Speech. */
  async function renderVoice(): Promise<HTMLDivElement> {
    return mount(createElement(VoiceView, { tab: "ask", onTab: () => undefined }));
  }

  async function mount(element: ReactElement): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(element);
    });
    return host;
  }

  function setControl(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null, value: string): void {
    const proto = element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
    element?.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  }

  it("lists Jeeves on a new install and saves a character before hearing it", async () => {
    let screen: AskScreen = { profiles: [], voices: [], message: "", missingFile: true };
    const saved: { profile: AskProfile | null } = { profile: null };
    const ops: string[] = [];
    let tested = "";
    window.streamCleric = {
      askScreen: async () => screen,
      askCreate: async () => {
        ops.push("create");
        screen = viewOf(newAskProfile("ask"));
        return screen;
      },
      askSave: async (profile: AskProfile) => {
        ops.push("save");
        saved.profile = profile;
        screen = viewOf(profile, screen.profiles[0]?.keySaved === true);
        return screen;
      },
      askDelete: async () => screen,
      askSetKey: async (_id: string, key: string) => {
        ops.push("key");
        expect(key).toBe(SECRET);
        screen = viewOf(saved.profile ?? newAskProfile("ask"), true);
        return screen;
      },
      askTest: async (_id: string, question: string) => {
        ops.push("test");
        tested = question;
        return screen;
      },
      askMemory: async () => screen,
    } as unknown as StreamClericApi;

    const page = await render();
    expect(ops).toEqual(["create"]);
    expect(page.textContent).toContain("Viewers type !ask, a name, and a question.");
    expect(page.textContent).toContain("If they leave the name off, your first character answers.");
    expect(page.querySelector('[data-testid="ask-ai-disclaimer"]')?.textContent).toContain("Ask needs an AI connection you provide");
    expect(page.querySelector('[data-testid="ask-ai-disclaimer"]')?.textContent).toContain("and does nothing without one.");
    expect(page.textContent).toContain("Jeeves");
    expect(page.textContent).toContain("!ask jeeves");
    expect(page.textContent).toContain("Answers when no name is given");
    expect(page.textContent).not.toContain("askjeeves");
    expect(page.textContent).not.toContain("New answer");
    expect(page.textContent).not.toContain("Add persona");

    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
    });
    const persona = page.querySelector<HTMLTextAreaElement>("[data-testid='ask-persona']");
    expect(persona?.value).toBe("");
    expect(persona?.placeholder).toBe(SAMPLE_PERSONA);
    expect(page.querySelector("[data-testid='ask-primary']")?.textContent).not.toContain("Card X");
    expect(page.querySelector("[data-testid='ask-sec-answer-card']")?.textContent).toContain("Card X");
    expect(page.textContent).not.toContain("twitch.game");
    expect(page.textContent).toContain("What you're playing");
    expect(page.textContent).not.toContain("Character budget");
    expect(page.textContent).not.toContain("about 200 tokens");
    expect(page.querySelector<HTMLTextAreaElement>("[data-testid='ask-prefilter']")?.value).toBe("");
    expect(page.textContent).not.toContain("sudo");
    expect(page.textContent).toContain("Add an xAI key to hear a line.");

    await act(async () => {
      setControl(persona, "You are a co-host who likes short answers.");
    });
    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-test-question']"), "where is the dragon");
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-hear']")?.click();
    });
    expect(ops).toEqual(["create", "save"]);
    expect(tested).toBe("");
    expect(saved.profile?.personas[0]?.prompt).toBe("You are a co-host who likes short answers.");

    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-key']"), SECRET);
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-hear']")?.click();
    });
    expect(ops).toEqual(["create", "save", "save", "key", "test"]);
    expect(tested).toBe("where is the dragon");
    expect(page.textContent).not.toContain(SECRET);
    expect(page.textContent).toContain("A key is saved.");
    expect(page.querySelector("[data-testid='ask-import-config']")).toBeNull();
  });

  it("previews an old answer config from Import", async () => {
    const imported: AskImportView = {
      found: true,
      command: "askjeeves",
      unknownKeys: ["extra_knob"],
      secretPresent: true,
      optInWasOn: true,
      hookCommand: "askjeeves",
      personaFile: "",
      hooks: ["Jeeves hook"],
      actions: [],
    };
    window.streamCleric = {
      askImportPreview: async (config: string) => {
        expect(config).toContain(SECRET);
        return imported;
      },
      askImportAccept: async () => ({ profiles: [], voices: [], message: "" }),
      askImportDiscard: async () => ({ profiles: [], voices: [], message: "" }),
      askPick: async () => `{\n  "command": "askjeeves",\n  "api_key": "${SECRET}"\n}\n`,
    } as unknown as StreamClericApi;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(createElement(AskImportPanel));
    });
    await act(async () => {
      host?.querySelector<HTMLButtonElement>("[data-testid='ask-import-config']")?.click();
    });
    expect(host?.textContent).toContain("Turn off the chat hook");
    expect(host?.textContent).toContain("Jeeves hook");
    expect(host?.textContent).toContain("extra_knob");
    expect(host?.textContent).not.toContain(SECRET);
  });

  it("clears the webhook secret and leaves it out of the page", async () => {
    const secret = "hook-secret-value-should-not-leak";
    let hooked = "";
    let screen: AskScreen = { profiles: [], voices: [], message: "" };
    window.streamCleric = {
      askScreen: async () => screen,
      askCreate: async () => {
        screen = viewOf(newAskProfile("ask"));
        return screen;
      },
      askSave: async (profile: AskProfile) => {
        screen = viewOf(profile, false, screen.profiles[0]?.hookSaved === true);
        return screen;
      },
      askDelete: async () => screen,
      askSetKey: async () => screen,
      askSetHook: async (_id: string, value: string) => {
        hooked = value;
        const profile = screen.profiles[0]?.profile ?? newAskProfile("ask");
        screen = viewOf(profile, false, true);
        return screen;
      },
      askTest: async () => screen,
      askImportPreview: async () => ({ found: false, command: "", unknownKeys: [], secretPresent: false, optInWasOn: false, hookCommand: "", personaFile: "", hooks: [], actions: [] }),
      askImportAccept: async () => screen,
      askImportDiscard: async () => screen,
      askPick: async () => null,
    } as unknown as StreamClericApi;
    const page = await render();
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-add']")?.click();
    });
    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-name']"), "Jeeves");
    });
    const answerer = page.querySelector<HTMLSelectElement>("[data-testid='ask-answerer']");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      setter?.call(answerer, "webhook");
      answerer?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(page.textContent).toContain("Wait for the answer");
    expect(page.textContent).toContain("No webhook secret yet.");
    const field = page.querySelector<HTMLInputElement>("[data-testid='ask-hook']");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(field, secret);
      field?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-done']")?.click();
    });
    expect(hooked).toBe(secret);
    expect(page.querySelector("[data-testid='ask-hook']")).toBeNull();
    expect(page.textContent).not.toContain(secret);
  });

  it("confirms delete, guards Escape, and reorders so the first character answers", async () => {
    const base = newAskProfile("ask");
    const jeeves = base.personas[0];
    if (!jeeves) throw new Error("missing persona");
    const jeff = { ...jeeves, id: "jeff", name: "Jeff", aliases: ["jeeves"] };
    let screen = viewOf({ ...base, personas: [jeeves, jeff], defaultPersonaId: "jeeves" });
    const saved: AskProfile[] = [];
    let deleted = "";
    window.streamCleric = {
      askScreen: async () => screen,
      askSave: async (profile: AskProfile) => {
        saved.push(profile);
        screen = viewOf(profile);
        return screen;
      },
      askDelete: async (id: string) => {
        deleted = id;
        screen = { profiles: [], voices: [], message: "" };
        return screen;
      },
      askMemory: async () => screen,
    } as unknown as StreamClericApi;
    const page = await render();
    expect(page.textContent).toContain("!ask jeeves");
    expect(page.querySelector("[data-testid='ask-first']")?.textContent).toContain("Answers when no name is given");

    await act(async () => {
      page.querySelector<HTMLButtonElement>("[aria-label='Move Jeeves down']")?.click();
    });
    expect(saved[0]?.personas.map((persona) => persona.id)).toEqual(["jeff", "jeeves"]);
    expect(saved[0]?.defaultPersonaId).toBe("jeff");
    expect(saved[0]?.personas[0]?.aliases).toEqual(["jeeves"]);

    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeff']")?.click();
    });
    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-name']"), "Geoff");
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(page.textContent).toContain("Save changes before leaving?");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-cancel']")?.click();
    });
    expect(page.querySelector("[data-testid='ask-name']")).not.toBeNull();

    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-delete']")?.click();
    });
    expect(page.textContent).toContain("Viewers will not be able to ask them.");
    await act(async () => {
      page.querySelector<HTMLButtonElement>(".modal .ghost")?.click();
    });
    expect(deleted).toBe("");

    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-delete']")?.click();
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='confirm-dialog-confirm']")?.click();
    });
    // The sheet is dirty (Geoff), so the delete goes through the leave guard
    // instead of saving the sheet as a side effect.
    expect(page.textContent).toContain("Save changes before leaving?");
    expect(saved.at(-1)?.personas.map((persona) => persona.name)).toEqual(["Jeff", "Jeeves"]);
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-discard']")?.click();
    });
    expect(deleted).toBe("");
    // Discard deleted Jeff from the last saved profile: the Geoff edit was
    // dropped, not persisted.
    expect(saved.at(-1)?.personas.map((persona) => persona.name)).toEqual(["Jeeves"]);
  });

  it("delete with unsaved changes: Save in the leave guard keeps the other edits, Cancel keeps the character", async () => {
    const base = newAskProfile("ask");
    const jeeves = base.personas[0];
    if (!jeeves) throw new Error("missing persona");
    const jeff = { ...jeeves, id: "jeff", name: "Jeff", aliases: ["jeeves"] };
    let screen = viewOf({ ...base, personas: [jeeves, jeff], defaultPersonaId: "jeeves" });
    const saved: AskProfile[] = [];
    window.streamCleric = {
      askScreen: async () => screen,
      askSave: async (profile: AskProfile) => {
        saved.push(profile);
        screen = viewOf(profile);
        return screen;
      },
      askDelete: async () => screen,
      askMemory: async () => screen,
    } as unknown as StreamClericApi;
    const page = await render();

    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeff']")?.click();
    });
    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-model']"), "grok-test");
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-delete']")?.click();
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='confirm-dialog-confirm']")?.click();
    });
    expect(page.textContent).toContain("Save changes before leaving?");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-cancel']")?.click();
    });
    // Cancel: nothing was saved or deleted, and the sheet is still open.
    expect(saved).toHaveLength(0);
    expect(page.querySelector("[data-testid='ask-name']")).not.toBeNull();

    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-delete']")?.click();
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='confirm-dialog-confirm']")?.click();
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='leave-save']")?.click();
    });
    // The guard's save persisted the model edit with both characters first;
    // the delete then removed Jeff from that saved profile.
    expect(saved[0]?.model).toBe("grok-test");
    expect(saved[0]?.personas.map((persona) => persona.name)).toEqual(["Jeeves", "Jeff"]);
    expect(saved.at(-1)?.model).toBe("grok-test");
    expect(saved.at(-1)?.personas.map((persona) => persona.name)).toEqual(["Jeeves"]);
    expect(page.querySelector("[data-testid='ask-name']")).toBeNull();
  });

  it("hears an unsaved character voice and points at setup until the engine is ready", async () => {
    const profile = newAskProfile("ask");
    profile.piperVoice = "Studio";
    const persona = profile.personas[0];
    if (!persona) throw new Error("missing character");
    profile.personas = [{ ...persona, voice: "", characterVoice: "Gone", characterPitch: null }];
    let screen = viewOf(profile, true);
    const previews: { voiceId?: string; pitch?: number; lengthScale?: number | null; voice?: string; modelPath?: string }[] = [];
    const saves: AskProfile[] = [];
    const ready: TtsPanel = {
      baseUrl: "http://127.0.0.1:17761",
      ok: true,
      error: "",
      state: null,
      shortcuts: { enabled: false, supported: true, detail: "" },
      mode: "builtin",
      builtin: { ...DEFAULT_BUILTIN_TTS, characterVoice: "Narrator", characterPitch: 2 },
      speakers: [],
      library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
      catalog: [],
      characters: {
        folder: "/voices",
        runtime: { phase: "ready", message: "", device: "cpu", sizeMb: 1, installed: true, baseModels: "ready", loadHint: RVC_CPU_LOAD_HINT },
        voices: [
          { id: "Narrator", label: "Narrator", status: "ready", note: "" },
          { id: "Robot", label: "Robot", status: "ready", note: "" },
        ],
        lastNote: "Character voice was too slow; the answer goes to chat as text.",
      },
    };
    window.streamCleric = {
      askScreen: async () => screen,
      askSave: async (next: AskProfile) => {
        saves.push(next);
        screen = viewOf(next, true);
        return screen;
      },
      askMemory: async () => screen,
      ttsState: async () => ready,
      characterVoice: async (_op: string, payload?: { voiceId?: string; pitch?: number; lengthScale?: number | null; voice?: string; modelPath?: string }) => {
        previews.push(payload ?? {});
        return ready;
      },
    } as unknown as StreamClericApi;

    const page = await render();
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const select = page.querySelector<HTMLSelectElement>("[data-testid='ask-character-voice']");
    expect(select?.options[0]?.textContent).toBe("Same as Speech page");
    expect(select?.options[1]?.textContent).toBe("Plain voice");
    expect(page.textContent).toContain("Character voices (experimental)");
    expect(page.textContent).toContain(CHARACTER_RIGHTS_NOTE);
    expect(page.textContent).toContain(RVC_CPU_LOAD_HINT);
    expect(page.textContent).toContain(CHARACTER_VOICE_MISSING_NOTE);
    expect(page.textContent).toContain("Gone (missing)");
    expect(page.textContent).toContain("Pitch follows the Speech page.");
    expect(page.textContent).toContain("Character voice was too slow; the answer goes to chat as text.");

    await act(async () => {
      setControl(select, "Robot");
    });
    const pitch = page.querySelector<HTMLInputElement>("[data-testid='ask-character-pitch']");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(pitch, "5");
      pitch?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const pace = page.querySelector<HTMLInputElement>("[data-testid='ask-character-length-scale']");
    expect(pace?.value).toBe("");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(pace, "0.8");
      pace?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-character-hear']")?.click();
    });
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Unsaved changes");
    expect(saves).toHaveLength(0);
    expect(previews.at(-1)).toEqual({ voiceId: "Robot", pitch: 5, lengthScale: 0.8, voice: "", profileVoice: "Studio", modelPath: "" });
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='unsaved-save']")?.click();
    });
    expect(saves.at(-1)?.personas[0]?.characterVoice).toBe("Robot");
    expect(saves.at(-1)?.personas[0]?.characterPitch).toBe(5);
    expect(saves.at(-1)?.personas[0]?.characterLengthScale).toBe(0.8);
    expect(page.querySelector("[data-testid='unsaved-status']")?.textContent).toBe("Saved");
    expect(page.textContent).not.toContain(CHARACTER_VOICE_MISSING_NOTE);

    const idle: TtsPanel = {
      ...ready,
      characters: {
        ...ready.characters,
        runtime: { phase: "idle", message: "", device: "", sizeMb: 0 },
        voices: [],
      },
    };
    window.streamCleric = {
      ...window.streamCleric,
      ttsState: async () => idle,
    } as unknown as StreamClericApi;
    await act(async () => { root?.unmount(); });
    host?.remove();
    const closed = await render();
    await act(async () => {
      closed.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const waiting = closed.querySelector<HTMLSelectElement>("[data-testid='ask-character-voice']");
    expect(waiting?.disabled).toBe(true);
    expect(closed.textContent).toContain(characterSetupBlocker(idle.characters.runtime));
    expect(closed.querySelector("[data-testid='ask-character-hear']")).toBeNull();
    expect(closed.textContent).not.toContain(RVC_CPU_LOAD_HINT);

    const external: TtsPanel = { ...ready, mode: "external" };
    window.streamCleric = {
      ...window.streamCleric,
      ttsState: async () => external,
    } as unknown as StreamClericApi;
    await act(async () => { root?.unmount(); });
    host?.remove();
    const hidden = await render();
    await act(async () => {
      hidden.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(hidden.querySelector("[data-testid='ask-character-voices']")).toBeNull();
  });

  it("prompts for a base voice when a character voice has none", async () => {
    const profile = newAskProfile("ask");
    profile.piperVoice = "";
    const persona = profile.personas[0];
    if (!persona) throw new Error("missing character");
    profile.personas = [{ ...persona, voice: "", voiceModel: "", characterVoice: "Robot" }];
    const ready: TtsPanel = {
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
      characters: {
        folder: "/voices",
        runtime: { phase: "ready", message: "", device: "cpu", sizeMb: 1, installed: true, baseModels: "ready", loadHint: "" },
        voices: [{ id: "Robot", label: "Robot", status: "ready", note: "" }],
        lastNote: "",
      },
    };
    window.streamCleric = {
      askScreen: async () => viewOf(profile, true),
      ttsState: async () => ready,
    } as unknown as StreamClericApi;

    const page = await render();
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const prompt = page.querySelector("[data-testid='ask-base-voice-prompt']");
    expect(prompt?.textContent).toContain(ASK_BASE_VOICE_WARNING);
    expect(prompt?.textContent).toContain("Choose a base voice");
    expect(page.querySelector<HTMLSelectElement>("[data-testid='ask-persona-voice']")?.value).toBe("");
  });

  it("collapses the character voice catalog without loading it again when reopened", async () => {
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
    let speech = empty;
    let catalogLoads = 0;
    window.streamCleric = {
      askScreen: async () => viewOf(newAskProfile("ask")),
      ttsState: async () => speech,
      ttsLibrary: async (op: string) => {
        if (op === "catalog") {
          catalogLoads += 1;
          speech = {
            ...speech,
            catalog: [{
              id: "en-amy",
              name: "Amy",
              language: "en_US",
              languageName: "English",
              quality: "medium",
              speakers: ["amy"],
            }],
          };
        }
        return speech;
      },
    } as unknown as StreamClericApi;

    const page = await renderVoice();
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const toggle = (): HTMLButtonElement | undefined =>
      [...page.querySelectorAll("button")].find((button) => button.textContent === "Show voices" || button.textContent === "Hide voices");

    expect(toggle()?.textContent).toBe("Show voices");
    expect(page.textContent).not.toContain("Amy");

    await act(async () => {
      toggle()?.click();
    });
    expect(catalogLoads).toBe(1);
    expect(toggle()?.textContent).toBe("Hide voices");
    expect(page.textContent).toContain("Amy");

    await act(async () => {
      toggle()?.click();
    });
    expect(toggle()?.textContent).toBe("Show voices");
    expect(page.textContent).not.toContain("Amy");

    await act(async () => {
      toggle()?.click();
    });
    expect(catalogLoads).toBe(1);
    expect(toggle()?.textContent).toBe("Hide voices");
    expect(page.textContent).toContain("Amy");
  });

  it("shows the chat backup controls only in Out loud mode, and keeps their values across modes", async () => {
    const screen = viewOf({ ...newAskProfile("ask"), chatBackup: false, chatBackupAfterSec: 37 });
    window.streamCleric = {
      askScreen: async () => screen,
      askSave: async () => screen,
      askDelete: async () => screen,
      askMemory: async () => screen,
    } as unknown as StreamClericApi;

    const page = await render();
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
    });

    const backup = (): HTMLInputElement | null => page.querySelector<HTMLInputElement>("[data-testid='ask-chat-backup']");
    const seconds = (): HTMLInputElement | null => page.querySelector<HTMLInputElement>("[data-testid='ask-chat-backup-sec']");
    expect(backup()?.checked).toBe(false);
    expect(seconds()?.value).toBe("37");
    expect(seconds()?.disabled).toBe(true);
    expect(page.textContent).toContain("Post in chat if the speech queue is backed up");
    expect(page.textContent).toContain("Backup after (seconds)");

    await act(async () => {
      backup()?.click();
    });
    expect(backup()?.checked).toBe(true);
    expect(seconds()?.disabled).toBe(false);

    for (const mode of ["chat", "both"]) {
      await act(async () => {
        setControl(page.querySelector("[data-testid='ask-output']"), mode);
      });
      expect(backup()).toBeNull();
      expect(seconds()).toBeNull();
      expect(page.textContent).not.toContain("Post in chat if the speech queue is backed up");
    }

    // Back to Out loud: the settings were kept while the controls were hidden.
    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-output']"), "audio");
    });
    expect(backup()?.checked).toBe(true);
    expect(seconds()?.value).toBe("37");
  });

  it("carries the latency warning where the agent answerer is chosen, and keeps the direct connection as the default", async () => {
    let screen = viewOf({ ...newAskProfile("ask") });
    const saved: AskProfile[] = [];
    window.streamCleric = {
      askScreen: async () => screen,
      askSave: async (profile: AskProfile) => {
        saved.push(profile);
        screen = viewOf(profile);
        return screen;
      },
      askDelete: async () => screen,
      askMemory: async () => screen,
    } as unknown as StreamClericApi;

    const page = await render();
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
    });

    const answerer = (): HTMLSelectElement | null => page.querySelector<HTMLSelectElement>("[data-testid='ask-answerer']");
    const latency = (): string | null => page.querySelector("[data-testid='ask-agent-latency-note']")?.textContent ?? null;
    const lapse = (): string | null => page.querySelector("[data-testid='ask-agent-lapse-note']")?.textContent ?? null;
    const choose = async (value: string): Promise<void> => {
      await act(async () => {
        setControl(answerer(), value);
      });
    };

    // A profile answers with a direct model connection until the streamer chooses otherwise, and nothing warns by default.
    expect(answerer()?.value).toBe("builtin");
    expect(Array.from(answerer()?.options ?? []).map((option) => option.value)).toEqual(["builtin", "agent", "mcp", "webhook"]);
    expect(answerer()?.selectedOptions[0]?.textContent).toBe("Stream Cleric asks the AI");
    expect(latency()).toBeNull();
    expect(lapse()).toBeNull();
    expect(page.textContent).not.toContain("30 seconds");

    // Choosing the agent shows the warning at the choice, in Jay's words.
    await choose("agent");
    expect(answerer()?.value).toBe("agent");
    expect(latency()).toBe("Answers route through your agent: expect roughly 30 seconds between question and spoken answer.");
    expect(latency()).toBe(ASK_AGENT_LATENCY_NOTE);
    expect(lapse()).toBe(ASK_AGENT_LAPSE_NOTE);
    expect(page.textContent).toContain("My agent answers");

    // Any other answerer is the choice without that warning.
    for (const other of ["mcp", "webhook", "builtin"]) {
      await choose(other);
      expect(latency(), other).toBeNull();
      expect(lapse(), other).toBeNull();
    }
    expect(page.textContent).not.toContain("30 seconds");

    // The choice is the streamer's own and is saved with the character. Nothing else on the profile changed for it.
    await choose("agent");
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-done']")?.click();
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]?.answerer).toBe("agent");
    expect(saved[0]?.webhookWait).toBe(newAskProfile("ask").webhookWait);
    expect(screen.profiles[0]?.profile.answerer).toBe("agent");
  });

  it("splits the old mega-expanders into eleven closed per-section expanders", async () => {
    window.streamCleric = {
      askScreen: async () => viewOf(newAskProfile("ask")),
    } as unknown as StreamClericApi;

    const page = await render();
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
    });

    const sections: [string, string][] = [
      ["ask-sec-who-can-ask", "Command & who can ask"],
      ["ask-sec-say-it", "Say it"],
      ["ask-sec-mentions", "What they can mention"],
      ["ask-sec-this-character", "This character"],
      ["ask-sec-who-answers", "Who answers"],
      ["ask-sec-provider", "Provider"],
      ["ask-sec-spend", "Spend"],
      ["ask-sec-filters", "Filters"],
      ["ask-sec-answer-card", "Answer card"],
      ["ask-sec-log", "Log"],
      ["ask-sec-limits", "Limits"],
    ];
    for (const [testId, summary] of sections) {
      const details = page.querySelector<HTMLDetailsElement>(`[data-testid='${testId}']`);
      expect(details, testId).not.toBeNull();
      expect(details?.open, testId).toBe(false);
      expect(details?.querySelector("summary")?.textContent, testId).toBe(summary);
    }

    // The old mega-expanders are gone, and their contents sit inside successors.
    expect(page.querySelector("[data-testid='ask-more']")).toBeNull();
    expect(page.querySelector("[data-testid='ask-even-more']")).toBeNull();
    const sayIt = page.querySelector("[data-testid='ask-sec-say-it']");
    expect(sayIt?.contains(page.querySelector("[data-testid='ask-output']"))).toBe(true);
    expect(sayIt?.contains(page.querySelector("[data-testid='ask-chat-backup']"))).toBe(true);
    const filters = page.querySelector("[data-testid='ask-sec-filters']");
    expect(filters?.contains(page.querySelector("[data-testid='ask-prefilter']"))).toBe(true);
    const card = page.querySelector("[data-testid='ask-sec-answer-card']");
    expect(card?.contains(page.querySelector("[data-testid='ask-card-x']"))).toBe(true);

    // No collapsible content leaked into the always-visible primary area.
    const primary = page.querySelector("[data-testid='ask-primary']");
    expect(primary?.querySelector("[data-testid='ask-output']")).toBeNull();
    expect(primary?.querySelector("[data-testid='ask-prefilter']")).toBeNull();

    // A character-level destructive action is discoverable without opening a
    // disclosure that is about something else. The command delete stays where
    // it is; this one now sits in the editor body's danger row.
    const deleteButton = page.querySelector("[data-testid='ask-delete']");
    expect(deleteButton).not.toBeNull();
    expect(deleteButton?.closest("details")).toBeNull();
    expect(page.querySelector("[data-testid='ask-sec-mentions']")?.contains(deleteButton)).toBe(false);
    expect(page.querySelector("[data-testid='ask-danger-row']")?.contains(deleteButton)).toBe(true);
    expect(page.querySelector("[data-testid='ask-sheet']")?.contains(deleteButton)).toBe(true);
  });

  it("boxes the character-voice block as a sub-panel in the primary area", async () => {
    const ready: TtsPanel = {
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
      characters: {
        folder: "/voices",
        runtime: { phase: "ready", message: "", device: "cpu", sizeMb: 1, installed: true, baseModels: "ready", loadHint: "" },
        voices: [{ id: "Narrator", label: "Narrator", status: "ready", note: "" }],
        lastNote: "",
      },
    };
    window.streamCleric = {
      askScreen: async () => viewOf(newAskProfile("ask")),
      ttsState: async () => ready,
    } as unknown as StreamClericApi;

    const page = await render();
    await act(async () => {
      page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const block = page.querySelector("[data-testid='ask-character-voices']");
    expect(block?.classList.contains("sub-panel")).toBe(true);
    expect(page.querySelector("[data-testid='ask-primary']")?.contains(block)).toBe(true);

    // The pitch and length-scale controls render inside the box, not the base form.
    await act(async () => {
      setControl(page.querySelector("[data-testid='ask-character-voice']"), "Narrator");
    });
    const pitch = page.querySelector("[data-testid='ask-character-pitch']");
    const pace = page.querySelector("[data-testid='ask-character-length-scale']");
    expect(block?.contains(pitch)).toBe(true);
    expect(block?.contains(pace)).toBe(true);
  });
});
