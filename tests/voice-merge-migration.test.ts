// @vitest-environment happy-dom
import { act } from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AskService, type AskServiceDeps } from "../src/main/ask-service";
import { SettingsStore } from "../src/main/settings";
import { loadTtsSettings, saveTtsSettings, ttsSettingsPath } from "../src/main/tts/settings-file";
import { App } from "../src/renderer/App";
import { AskView } from "../src/renderer/components/AskView";
import { EMPTY_TTS_PANEL, TtsView } from "../src/renderer/components/TtsView";
import { resolveAskCharacterVoice, newAskProfile, type AskChatLine, type AskProfile } from "../src/shared/ask-ai";
import type { AskScreen } from "../src/shared/ask-desk";
import type { StreamClericApi, SettingsPatch } from "../src/shared/api";
import type { AppEvent, AppSnapshot, AuthState, ConnectionStatus } from "../src/shared/types";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import {
  parseNav,
  navFromPatch,
  rememberOnStream,
  resolveDeskView,
  viewForGroup,
  voiceTabFromView,
  type DeskNav,
  type VoiceTab,
} from "../src/shared/desk-tabs";
import { flushDurableWrites } from "../src/shared/durable-write";
import { defaultOptionalNotices } from "../src/shared/optional-counts";
import { overlayEndpoint } from "../src/shared/overlay-address";
import type { PlatformSelection } from "../src/shared/platform/selection";
import { DEFAULT_BUILTIN_TTS, type BuiltinTtsSettings } from "../src/shared/tts-builtin";
import { emptyTwitchPinState } from "../src/shared/twitch-pins";
import type { TtsPanel } from "../src/shared/tts";
import { tempDir as makeTemp, writeJson } from "./helpers/tmp";

/**
 * Speech and Ask are two tabs of one Voice area now. Neither config file
 * changed: tts.json is still the shared voice settings and ask.json v2 is still
 * the Ask commands. These pin what a file written before the change does: it
 * loads with nothing lost, a save writes the same values back, and nothing
 * that means "use the other value" is filled in on the way.
 *
 * Every file here is synthetic, built from the schemas. None comes from a
 * person's computer.
 */

const BOTH: PlatformSelection = { confirmed: true, enabled: ["twitch", "youtube"] };

const dirs: string[] = [];

afterEach(async () => {
  await flushDurableWrites().catch(() => undefined);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(prefix = "cleric-voice-merge-"): string {
  const dir = makeTemp(prefix);
  dirs.push(dir);
  return dir;
}

describe("fixture A: a tts.json written before Voice", () => {
  /**
   * Built from the BuiltinTtsSettings schema: only the fields a person set are
   * in the file, the way the app writes it.
   */
  const FIXTURE_A = {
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
  };

  const EXPECTED: Record<keyof typeof FIXTURE_A, unknown> = { ...FIXTURE_A };

  it("loads, and every value is present and exact in the shared voice settings", () => {
    const dir = tempDir();
    const file = ttsSettingsPath(dir);
    fs.writeFileSync(file, JSON.stringify(FIXTURE_A));
    const before = fs.readFileSync(file, "utf8");
    const loaded = loadTtsSettings(file);

    expect(loaded.mode).toBe(EXPECTED.mode);
    expect(loaded.piperBin).toBe(EXPECTED.piperBin);
    expect(loaded.modelPath).toBe(EXPECTED.modelPath);
    expect(loaded.speakerName).toBe(EXPECTED.speakerName);
    expect(loaded.lengthScale).toBe(EXPECTED.lengthScale);
    expect(loaded.characterVoice).toBe(EXPECTED.characterVoice);
    expect(loaded.characterPitch).toBe(EXPECTED.characterPitch);
    expect(loaded.characterLengthScale).toBe(EXPECTED.characterLengthScale);
    expect(loaded.characterIndexRate).toBe(EXPECTED.characterIndexRate);
    expect(loaded.characterDevice).toBe(EXPECTED.characterDevice);
    expect(loaded.characterVoicesDir).toBe(EXPECTED.characterVoicesDir);
    expect(loaded.characterVoiceEngineEnabled).toBe(EXPECTED.characterVoiceEngineEnabled);
    expect(loaded.characterVoicePrecision).toBe(EXPECTED.characterVoicePrecision);
    expect(loaded.outputDeviceId).toBe(EXPECTED.outputDeviceId);
    // Field by field, so a miss names the field.
    for (const [key, value] of Object.entries(EXPECTED) as [keyof BuiltinTtsSettings, unknown][]) {
      expect(loaded[key], key).toBe(value);
    }
    // A load only reads.
    expect(fs.readFileSync(file, "utf8")).toBe(before);
  });

  it("keeps every value across a save, in the settings, in the file, and on a reload", async () => {
    const dir = tempDir();
    const file = ttsSettingsPath(dir);
    fs.writeFileSync(file, JSON.stringify(FIXTURE_A));
    const loaded = loadTtsSettings(file);
    const saved = await saveTtsSettings(file, loaded);
    const onDisk = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const reloaded = loadTtsSettings(file);
    for (const [key, value] of Object.entries(EXPECTED) as [keyof BuiltinTtsSettings, unknown][]) {
      expect(saved[key], `saved ${key}`).toBe(value);
      expect(onDisk[key], `file ${key}`).toBe(value);
      expect(reloaded[key], `reloaded ${key}`).toBe(value);
    }
    // The file is still the same shape: the settings object, with no field moved into another.
    expect(Object.keys(onDisk).sort()).toEqual(Object.keys(loaded).sort());
    expect(saved).toEqual(loaded);
    expect(reloaded).toEqual(loaded);
  });
});

describe("fixture B: an ask.json v2 written before Voice", () => {
  /** Built from the AskFile schema: one command, two characters. */
  const FIXTURE_B = {
    v: 2,
    profiles: [
      {
        id: "askjeeves",
        enabled: true,
        command: "ask",
        preset: "custom",
        baseUrl: "https://example.test/v1",
        model: "example-model",
        output: "audio",
        chatBackup: true,
        chatBackupAfterSec: 90,
        personas: [
          { id: "narrator", name: "Narrator", prompt: "You are the narrator.", characterVoice: "Narrator", characterPitch: -10, characterLengthScale: 0.92 },
          { id: "jeeves", name: "Jeeves", prompt: "You are Jeeves.", characterVoice: "", characterPitch: null, characterLengthScale: null },
        ],
      },
    ],
  };

  function askService(dir: string, patch: Partial<AskServiceDeps> = {}): { service: AskService; spoken: string[]; posts: string[] } {
    const spoken: string[] = [];
    const posts: string[] = [];
    const deps: AskServiceDeps = {
      dir,
      now: () => Date.now(),
      random: () => 0,
      live: () => ({}),
      blockedWords: () => [],
      voices: () => [],
      fetchCompletion: async () => ({
        status: 200,
        json: { choices: [{ message: { content: "The dragon is east." }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, reasoning_tokens: 0 } },
        timedOut: false,
      }),
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => clip.spoken));
          onDone();
        },
      },
      chat: {
        post: async (text) => {
          posts.push(text);
        },
      },
      conflicts: () => ({ hooks: [], actions: [] }),
      ...patch,
    };
    return { service: new AskService(deps), spoken, posts };
  }

  function writeFixtureB(dir: string): string {
    const file = path.join(dir, "ask.json");
    fs.writeFileSync(file, JSON.stringify(FIXTURE_B));
    return file;
  }

  function askFile(dir: string): { v: number; profiles: { personas: Record<string, unknown>[]; [key: string]: unknown }[] } {
    return JSON.parse(fs.readFileSync(path.join(dir, "ask.json"), "utf8")) as { v: number; profiles: { personas: Record<string, unknown>[]; [key: string]: unknown }[] };
  }

  it("loads, with the command's fields exact", () => {
    const dir = tempDir();
    writeFixtureB(dir);
    const { service } = askService(dir);
    const screen = service.screen();
    expect(screen.message).toBe("");
    expect(screen.profiles).toHaveLength(1);
    const profile = screen.profiles[0]?.profile;
    if (!profile) throw new Error("the fixture's command did not load");
    expect(profile.id).toBe("askjeeves");
    expect(profile.preset).toBe("custom");
    expect(profile.baseUrl).toBe("https://example.test/v1");
    expect(profile.model).toBe("example-model");
    expect(profile.output).toBe("audio");
    expect(profile.chatBackup).toBe(true);
    expect(profile.chatBackupAfterSec).toBe(90);
    expect(profile.personas.map((persona) => persona.id)).toEqual(["narrator", "jeeves"]);
  });

  it("keeps each character's own values exact, and never fills in a value that means use the shared one", async () => {
    const dir = tempDir();
    writeFixtureB(dir);
    const { service } = askService(dir);
    const profile = service.screen().profiles[0]?.profile;
    if (!profile) throw new Error("the fixture's command did not load");
    const [p1, p2] = profile.personas;
    if (!p1 || !p2) throw new Error("the fixture's characters did not load");

    // P1 sets each value.
    expect(p1.characterVoice).toBe("Narrator");
    expect(p1.characterPitch).toBe(-10);
    expect(p1.characterLengthScale).toBe(0.92);
    expect(p1.prompt).toBe("You are the narrator.");
    // P2 follows the shared setup for each one. Empty, null, and null stay exactly that after a load.
    expect(p2.characterVoice).toBe("");
    expect(p2.characterPitch).toBeNull();
    expect(p2.characterLengthScale).toBeNull();
    expect(p2.prompt).toBe("You are Jeeves.");

    // A save writes the command back as it was: no marker has become a number or a voice.
    await service.save(profile);
    await flushDurableWrites();
    const [f1, f2] = askFile(dir).profiles[0]?.personas ?? [];
    expect(f1?.characterVoice).toBe("Narrator");
    expect(f1?.characterPitch).toBe(-10);
    expect(f1?.characterLengthScale).toBe(0.92);
    expect(f2?.characterVoice).toBe("");
    expect(f2?.characterPitch).toBeNull();
    expect(f2?.characterLengthScale).toBeNull();
    // The markers are written as the file always wrote them: an empty string and two nulls, not omitted keys.
    expect(Object.keys(f2 ?? {}).sort()).toEqual(Object.keys(f1 ?? {}).sort());
    expect(askFile(dir).v).toBe(2);

    // A reload from the saved file reads the same values again.
    const again = askService(dir).service.screen().profiles[0]?.profile;
    const [r1, r2] = again?.personas ?? [];
    expect(r1?.characterVoice).toBe("Narrator");
    expect(r1?.characterPitch).toBe(-10);
    expect(r1?.characterLengthScale).toBe(0.92);
    expect(r2?.characterVoice).toBe("");
    expect(r2?.characterPitch).toBeNull();
    expect(r2?.characterLengthScale).toBeNull();
    expect(again).toEqual(profile);
  });

  it("leaves the shared setup's values out of a character that follows it", () => {
    // The shared voice settings name a voice, a pitch, and a scale. They are the shared setup's, not a character's.
    const shared: BuiltinTtsSettings = { ...DEFAULT_BUILTIN_TTS, characterVoice: "Narrator", characterPitch: 4, characterLengthScale: 1.4 };
    const following = { characterVoice: "", characterPitch: null, characterLengthScale: null };
    expect(resolveAskCharacterVoice(following, shared)).toEqual({ voiceId: "Narrator", pitch: 4 });
    // Resolving for one answer does not write anything back into the character.
    expect(following).toEqual({ characterVoice: "", characterPitch: null, characterLengthScale: null });
  });
});

describe("fixture C: the character-voice engine switched off", () => {
  function desk(dir: string, shared: BuiltinTtsSettings, personas: AskProfile["personas"], patch: Partial<AskProfile> = {}) {
    const spoken: string[] = [];
    const posts: string[] = [];
    /**
     * The engine switch and each character's voice, wired the way the desk wires
     * them for the service: both read the one shared voice setting.
     */
    const characterEngine = {
      enabled: () => shared.characterVoiceEngineEnabled !== false,
      voiceFor: (persona: Parameters<typeof resolveAskCharacterVoice>[0]) => resolveAskCharacterVoice(persona, shared).voiceId,
    };
    const deps: AskServiceDeps = {
      dir,
      now: () => Date.now(),
      random: () => 0,
      live: () => ({}),
      blockedWords: () => [],
      voices: () => [],
      characterEngine,
      fetchCompletion: async () => ({
        status: 200,
        json: { choices: [{ message: { content: "The dragon is east." }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, reasoning_tokens: 0 } },
        timedOut: false,
      }),
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => clip.spoken));
          onDone();
        },
      },
      chat: {
        post: async (text) => {
          posts.push(text);
        },
      },
      conflicts: () => ({ hooks: [], actions: [] }),
    };
    const service = new AskService(deps);
    const profile: AskProfile = { ...newAskProfile("ask"), cooldownMs: 0, userCooldownMs: 0, personas, ...patch };
    return { service, profile, spoken, posts };
  }

  function line(user: string, text: string): AskChatLine {
    return { platform: "twitch", text, displayName: user, login: user, userId: user, roles: [], echo: false };
  }

  async function answer(box: ReturnType<typeof desk>, user: string, question: string): Promise<void> {
    await box.service.save(box.profile);
    await box.service.setKey(box.profile.id, "synthetic-test-key");
    await box.service.offer(line(user, question));
    await box.service.flush();
  }

  const narrators = [
    { id: "narrator", name: "Narrator", characterVoice: "Narrator", characterPitch: -10, characterLengthScale: 0.92 },
    { id: "plain", name: "Plain", characterVoice: "-", characterPitch: null, characterLengthScale: null },
    { id: "following", name: "Following", characterVoice: "", characterPitch: null, characterLengthScale: null },
  ].map((persona) => ({ ...newAskProfile("ask").personas[0]!, ...persona }));

  it("sends a character voiced answer to chat text, and speaks nothing", async () => {
    const shared: BuiltinTtsSettings = { ...DEFAULT_BUILTIN_TTS, characterVoiceEngineEnabled: false };
    const box = desk(tempDir(), shared, narrators);
    await answer(box, "ada", "!ask narrator where is the dragon");
    // Text only: the answer is posted to chat and never handed to speech.
    expect(box.posts).toEqual(['Narrator: "The dragon is east."']);
    expect(box.spoken).toEqual([]);
    expect(box.service.screen().activity?.[0]).toMatchObject({ outcome: "posted", reason: "engine off", persona: "Narrator" });
  });

  it("does not classify a character set to the plain voice as text only, whatever the engine state", async () => {
    const shared: BuiltinTtsSettings = { ...DEFAULT_BUILTIN_TTS, characterVoiceEngineEnabled: false };
    const box = desk(tempDir(), shared, narrators);
    await answer(box, "ada", "!ask plain where is the dragon");
    expect(box.posts).toEqual([]);
    expect(box.spoken.join(" ")).toContain("The dragon is east.");
  });

  it("lets a character with no setting follow the shared setup: its voice when one is chosen, the plain voice otherwise", async () => {
    // The shared setup is on the plain voice, so a character that follows it is on the plain voice too.
    const plainSetup: BuiltinTtsSettings = { ...DEFAULT_BUILTIN_TTS, characterVoiceEngineEnabled: false };
    const plainBox = desk(tempDir(), plainSetup, narrators);
    await answer(plainBox, "ada", "!ask following where is the dragon");
    expect(plainBox.posts).toEqual([]);
    expect(plainBox.spoken.join(" ")).toContain("The dragon is east.");

    // The shared setup names a voice. A character that follows it is on that voice, so with the engine off it is text only.
    const voicedSetup: BuiltinTtsSettings = { ...DEFAULT_BUILTIN_TTS, characterVoice: "Narrator", characterVoiceEngineEnabled: false };
    const voicedBox = desk(tempDir(), voicedSetup, narrators);
    await answer(voicedBox, "ada", "!ask following where is the dragon");
    expect(voicedBox.posts).toEqual(['Following: "The dragon is east."']);
    expect(voicedBox.spoken).toEqual([]);
  });

  it("speaks the character voice again once the shared switch is on", async () => {
    const shared: BuiltinTtsSettings = { ...DEFAULT_BUILTIN_TTS, characterVoiceEngineEnabled: false };
    const box = desk(tempDir(), shared, narrators);
    await answer(box, "ada", "!ask narrator where is the dragon");
    expect(box.spoken).toEqual([]);
    expect(box.posts).toHaveLength(1);

    // The one field is the one switch. Flipping it is all it takes.
    shared.characterVoiceEngineEnabled = true;
    await answer(box, "bea", "!ask narrator where is the tower");
    expect(box.spoken.join(" ")).toContain("The dragon is east.");
    expect(box.posts).toHaveLength(1);
  });

  it("keeps the chat-backup switch in charge of whether an Out loud answer is posted", async () => {
    // Without the backup there is nowhere for a text-only answer to go. It is not spoken in the plain voice either.
    const shared: BuiltinTtsSettings = { ...DEFAULT_BUILTIN_TTS, characterVoiceEngineEnabled: false };
    const box = desk(tempDir(), shared, narrators, { chatBackup: false });
    await answer(box, "ada", "!ask narrator where is the dragon");
    expect(box.posts).toEqual([]);
    expect(box.spoken).toEqual([]);
    expect(box.service.screen().activity?.[0]).toMatchObject({ outcome: "rejected", reason: "no chat backup" });
  });
});

describe("neither page carries the shared setup on its own", () => {
  const panel: TtsPanel = {
    ...EMPTY_TTS_PANEL,
    mode: "builtin",
    builtin: DEFAULT_BUILTIN_TTS,
    speakers: ["lessac"],
    characters: { folder: "/voices/characters", runtime: { phase: "ready", message: "Ready.", device: "cpu", sizeMb: 1, installed: true, baseModels: "ready", loadHint: "" }, voices: [{ id: "Narrator", label: "Narrator", status: "ready", note: "" }], lastNote: "" },
  };

  it("leaves the character setup, the engine switch, and the voice catalogue out of the Speech page", () => {
    const html = renderToStaticMarkup(createElement(TtsView, { panel }));
    expect(html).not.toContain('data-testid="character-voices"');
    expect(html).not.toContain('data-testid="character-engine-enabled"');
    expect(html).not.toContain("Show voices");
    // The Speech page keeps its own provider fields and its one output setting.
    expect(html).toContain('data-testid="tts-sec-voice"');
    expect(html).toContain('data-testid="alert-output-device"');
  });

  it("leaves the engine switch and the voice catalogue out of the Ask page, character sheet included", async () => {
    // With no character open, the page has none of them.
    const closed = renderToStaticMarkup(createElement(AskView));
    expect(closed).not.toContain('data-testid="character-engine-enabled"');
    expect(closed).not.toContain('data-testid="ask-character-engine-enabled"');
    expect(closed).not.toContain("Show voices");
    expect(closed).not.toContain("alert-output-device");

    // The old page showed them inside a character's sheet. Open one and look again.
    let host: HTMLDivElement | null = null;
    let root: Root | null = null;
    window.streamCleric = {
      ttsState: async () => panel,
      askScreen: async () => askScreen(),
    } as unknown as StreamClericApi;
    try {
      const page = document.createElement("div");
      host = page;
      document.body.append(page);
      root = createRoot(page);
      await act(async () => {
        root?.render(createElement(AskView));
      });
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        page.querySelector<HTMLButtonElement>("[data-testid='ask-edit-jeeves']")?.click();
        await Promise.resolve();
      });
      // The sheet is open, with the character's own settings in it, and none of the shared setup.
      expect(page.querySelector("[data-testid='ask-character-voice']")).not.toBeNull();
      expect(page.querySelector("[data-testid='ask-sheet']")).not.toBeNull();
      expect(page.querySelector("[data-testid='character-engine-enabled']")).toBeNull();
      expect(page.querySelector("[data-testid='ask-character-engine-enabled']")).toBeNull();
      expect([...page.querySelectorAll("button")].some((button) => button.textContent === "Show voices")).toBe(false);
      expect(page.querySelector("[data-testid='alert-output-device']")).toBeNull();
    } finally {
      act(() => root?.unmount());
      host?.remove();
      delete window.streamCleric;
    }
  });
});

describe("navigation fixtures: the old Speech and Ask pages", () => {
  const saved: [string, VoiceTab][] = [
    ["tts", "speech"],
    ["speech", "speech"],
    ["ask", "ask"],
  ];

  it.each(saved)("a saved onStream of %s is the Voice page on the %s tab", (name, tab) => {
    const nav = parseNav({ onStream: name });
    expect(nav).toEqual({ onStream: "voice", voiceTab: tab });
    // The view name resolves the same way.
    expect(resolveDeskView(name, BOTH)).toBe("voice");
    expect(voiceTabFromView(name)).toBe(tab);
    // A patch carries it the same as a file does.
    expect(navFromPatch(undefined, { onStream: name })).toEqual({ onStream: "voice", voiceTab: tab });
    // With the page saved, On stream opens it.
    expect(viewForGroup("on-stream", ["events", "overlay", "voice"], nav)).toBe("voice");
    // Voice out of the bar is the only thing that sends the remembered page elsewhere.
    expect(viewForGroup("on-stream", ["events", "overlay"], nav)).toBe("chat");
  });

  it("reads a tab saved beside the page, and keeps the tab when another On stream page is the one remembered", () => {
    expect(parseNav({ onStream: "voice", voiceTab: "ask" })).toEqual({ onStream: "voice", voiceTab: "ask" });
    expect(parseNav({ onStream: "voice", voiceTab: "speech" })).toEqual({ onStream: "voice", voiceTab: "speech" });
    // No tab is Speech.
    expect(parseNav({ onStream: "voice" })).toEqual({ onStream: "voice" });
    expect(parseNav({ onStream: "voice", voiceTab: "nope" })).toEqual({ onStream: "voice" });
    expect(parseNav({ onStream: "voice", voiceTab: 7 })).toEqual({ onStream: "voice" });
    // The tab is kept whatever the page, so it is still there when Voice is opened again.
    expect(parseNav({ onStream: "events", voiceTab: "ask" })).toEqual({ onStream: "events", voiceTab: "ask" });
    expect(parseNav({ onStream: "overlay", voiceTab: "ask" })).toEqual({ onStream: "chat", voiceTab: "ask" });
    expect(navFromPatch({ onStream: "voice", voiceTab: "ask" }, undefined)).toEqual({ onStream: "voice", voiceTab: "ask" });
    expect(navFromPatch({ onStream: "voice", voiceTab: "ask" }, { onStream: "events" })).toEqual({ onStream: "events" });
    expect(navFromPatch({ onStream: "voice", voiceTab: "ask" }, { onStream: "events", voiceTab: "ask" })).toEqual({ onStream: "events", voiceTab: "ask" });
  });

  it("remembers the tab that was opened, and the tab that was left", () => {
    // Opening Voice by its bar button, with nothing remembered, is the Speech tab.
    expect(rememberOnStream(undefined, "voice")).toEqual({ onStream: "voice" });
    expect(rememberOnStream({ onStream: "events" }, "voice")).toEqual({ onStream: "voice" });
    // A tab switch is remembered with the page.
    expect(rememberOnStream({ onStream: "voice" }, "voice", "ask")).toEqual({ onStream: "voice", voiceTab: "ask" });
    expect(rememberOnStream(undefined, "voice", "ask")).toEqual({ onStream: "voice", voiceTab: "ask" });
    expect(rememberOnStream(undefined, "voice", "speech")).toEqual({ onStream: "voice", voiceTab: "speech" });
    // Opening Voice again, with no tab named, returns to the tab that was left.
    expect(rememberOnStream({ onStream: "events", voiceTab: "ask" }, "voice")).toEqual({ onStream: "voice", voiceTab: "ask" });
    expect(rememberOnStream({ onStream: "voice", voiceTab: "ask" }, "voice")).toEqual({ onStream: "voice", voiceTab: "ask" });
    // Remembering the same page and tab again changes nothing.
    expect(rememberOnStream({ onStream: "voice", voiceTab: "ask" }, "voice", "ask")).toEqual({ onStream: "voice", voiceTab: "ask" });
    // The tab is kept while another On stream page is the one remembered.
    expect(rememberOnStream({ onStream: "voice", voiceTab: "ask" }, "events")).toEqual({ onStream: "events", voiceTab: "ask" });
    // Pages outside On stream are not remembered, as before.
    expect(rememberOnStream({ onStream: "voice", voiceTab: "ask" }, "desk")).toEqual({ onStream: "voice", voiceTab: "ask" });
  });

  it("reads a saved page from a settings file as Voice on that tab, and keeps it across later saves", async () => {
    for (const [name, tab] of saved) {
      const dir = tempDir();
      writeJson(dir, "settings.json", { twitchChannel: "examplechannel", platforms: { confirmed: true, enabled: ["twitch"] }, nav: { onStream: name } });
      const before = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
      const store = new SettingsStore(dir);
      const loaded = store.load();
      expect(loaded.nav, name).toEqual({ onStream: "voice", voiceTab: tab });
      // A load only reads the file.
      expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8"), name).toBe(before);
      const savedSettings = await store.update({ alwaysOnTop: true });
      expect(savedSettings.nav, name).toEqual({ onStream: "voice", voiceTab: tab });
      expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"))).toMatchObject({ nav: { onStream: "voice", voiceTab: tab } });
      // A restart reads it the same way.
      expect(new SettingsStore(dir).load().nav, name).toEqual({ onStream: "voice", voiceTab: tab });
    }
  });

  it("keeps a tab saved beside the page across saves, and drops a broken one", async () => {
    const dir = tempDir();
    writeJson(dir, "settings.json", { platforms: { confirmed: true, enabled: ["twitch"] }, nav: { onStream: "voice", voiceTab: "ask" } });
    const store = new SettingsStore(dir);
    expect(store.load().nav).toEqual({ onStream: "voice", voiceTab: "ask" });
    expect((await store.update({ nav: { onStream: "voice", voiceTab: "speech" } })).nav).toEqual({ onStream: "voice", voiceTab: "speech" });
    expect((await store.update({ alwaysOnTop: true })).nav).toEqual({ onStream: "voice", voiceTab: "speech" });

    const broken = tempDir();
    writeJson(broken, "settings.json", { platforms: { confirmed: true, enabled: ["twitch"] }, nav: { onStream: "voice", voiceTab: "nope" } });
    expect(new SettingsStore(broken).load().nav).toEqual({ onStream: "voice" });
  });

  it("leaves the On stream landing alone for the other pages", () => {
    expect(parseNav(undefined)).toBeUndefined();
    expect(parseNav({ onStream: "nope" })).toBeUndefined();
    expect(viewForGroup("on-stream", ["events", "overlay", "voice"], undefined)).toBe("chat");
    expect(viewForGroup("on-stream", ["events", "overlay", "voice"], parseNav({ onStream: "overlay" }))).toBe("chat");
    expect(viewForGroup("on-stream", ["events", "overlay", "voice"], parseNav({ onStream: "redeems" }))).toBe("events");
    const legacy: DeskNav = { onStream: "voice", voiceTab: "ask" };
    expect(viewForGroup("bot", ["bot"], legacy)).toBe("bot");
  });
});

const AUTH: AuthState = { loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false };
const STATUS: ConnectionStatus = {
  twitch: { state: "idle", detail: "" },
  youtube: { state: "idle", detail: "" },
  kick: { state: "idle", detail: "Kick is off." },
  rumble: { state: "idle", detail: "Rumble is off." },
  overlay: overlayEndpoint(false, "127.0.0.1", 4777),
};

function askScreen(): AskScreen {
  const profile = newAskProfile("ask");
  return {
    profiles: [{ profile, keySaved: false, hookSaved: false, voiceNote: "", spend: { spent: 0, remaining: null, warn: false }, status: "", recall: { exchanges: 0, facts: [] } }],
    voices: [],
    message: "",
  };
}

/** A desk bridge whose settings are the store's, so a save in the desk writes the file. Speech and Ask answer with empty fixtures. */
function bridgeFor(store: SettingsStore): StreamClericApi {
  const listeners = new Set<(event: AppEvent) => void>();
  const snapshot = {
    seq: 0,
    messages: [],
    modLog: { actions: [], enabled: true, twitchMissingReadScopes: false, youtubeConnected: false },
    obsHealth: null,
    hypeTrain: null,
    unbanRequests: [],
    chatSettings: null,
    shieldMode: null,
    blockedTerms: [],
    twitchPin: emptyTwitchPinState(),
    status: STATUS,
    auth: AUTH,
    settings: store.load(),
    stream: null,
    login: null,
    redeems: null,
    chatOverlay: defaultChatOverlayFile(),
    version: "0.14.5",
    fileNotices: [],
    cipherAvailable: true,
    optionalCountNotices: defaultOptionalNotices(),
  } as unknown as AppSnapshot;
  return {
    getSnapshot: async () => snapshot,
    onEvent: (listener: (event: AppEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    actionsState: async () => null,
    eventAlerts: async () => null,
    pollsState: async () => null,
    updateScreen: async () => null,
    youtubeDeskState: async () => null,
    kickDeskState: async () => null,
    botState: async () => null,
    blockedWords: async () => null,
    botLink: async () => ({ mode: "embedded", serverUrl: "", tokenSet: false }),
    obsConnection: async () => null,
    mcpState: async () => Promise.reject(new Error("No assistant in this test.")),
    mcpAudit: async () => Promise.reject(new Error("No assistant in this test.")),
    ttsState: async () => EMPTY_TTS_PANEL,
    // The Speech tab's file fields offer the installed fonts, and the Overlay page reads its layout switch.
    listFonts: async () => [],
    overlayLayoutState: async () => ({}),
    askScreen: async () => askScreen(),
    askSave: async () => askScreen(),
    askMemory: async () => askScreen(),
    updateSettings: (patch: SettingsPatch) => store.update(patch),
  } as unknown as StreamClericApi;
}

describe("the old pages in the desk", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
    delete window.streamCleric;
  });

  function settingsFile(dir: string): string {
    return path.join(dir, "settings.json");
  }

  function savedFile(dir: string): Record<string, unknown> {
    return JSON.parse(fs.readFileSync(settingsFile(dir), "utf8")) as Record<string, unknown>;
  }

  /** A settings file from a desk that remembers `nav`. */
  function legacy(nav: Record<string, unknown>): { store: SettingsStore; dir: string } {
    const dir = tempDir();
    writeJson(dir, "settings.json", { twitchChannel: "examplechannel", platforms: { confirmed: true, enabled: ["twitch", "youtube"] }, nav });
    return { store: new SettingsStore(dir), dir };
  }

  async function openDesk(store: SettingsStore): Promise<HTMLDivElement> {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    window.streamCleric = bridgeFor(store);
    await act(async () => {
      root?.render(createElement(App));
    });
    // The desk's first snapshot is one IPC answer away.
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(host.querySelector('[data-testid="desk-tab-chat"]')).not.toBeNull();
    return host;
  }

  async function click(page: HTMLElement, testId: string): Promise<void> {
    await act(async () => {
      page.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)?.click();
      await flushDurableWrites();
      await Promise.resolve();
    });
  }

  function current(page: HTMLElement, testId: string): boolean {
    return page.querySelector(`[data-testid="${testId}"]`)?.className.includes(" on") === true;
  }

  it("shows Voice in place of Speech and Ask, and opens it on Speech; the tabs switch and the last one is saved", async () => {
    // A fresh start: platforms chosen, nothing remembered.
    const { store, dir } = legacy({});
    const page = await openDesk(store);

    await click(page, "desk-group-on-stream");
    // On stream's row is Alerts & Rewards, Overlay, and Voice. Speech and Ask are not on it.
    expect(current(page, "desk-tab-overlay")).toBe(true);
    for (const testId of ["desk-tab-events", "desk-tab-overlay", "desk-tab-voice"]) {
      expect(page.querySelector(`[data-testid="${testId}"]`), testId).not.toBeNull();
    }
    expect(page.querySelector('[data-testid="desk-tab-tts"]')).toBeNull();
    expect(page.querySelector('[data-testid="desk-tab-ask"]')).toBeNull();
    expect(page.querySelector('[data-testid="desk-sub"]')?.textContent).not.toContain("Speech");
    expect(page.querySelector('[data-testid="desk-sub"]')?.textContent).not.toContain("Ask");

    await click(page, "desk-tab-voice");
    expect(current(page, "desk-tab-voice")).toBe(true);
    // Voice opens on Speech: the tab row is there, Speech is the tab in use, and the queue is on the page.
    expect(page.querySelector('[data-testid="voice-page"]')).not.toBeNull();
    expect(current(page, "voice-tab-speech")).toBe(true);
    expect(current(page, "voice-tab-ask")).toBe(false);
    expect(page.querySelector('[data-testid="tts-live-strip"]')).not.toBeNull();
    // Opening the page remembers the page and names no tab: Speech is the default.
    expect(savedFile(dir)).toMatchObject({ nav: { onStream: "voice" } });
    expect(savedFile(dir).nav).not.toHaveProperty("voiceTab");

    // The Ask tab shows the characters.
    await click(page, "voice-tab-ask");
    expect(current(page, "voice-tab-ask")).toBe(true);
    expect(current(page, "voice-tab-speech")).toBe(false);
    expect(page.querySelector('[data-testid="ask-page"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="ask-add"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="tts-live-strip"]')).toBeNull();
    expect(savedFile(dir)).toMatchObject({ nav: { onStream: "voice", voiceTab: "ask" } });

    // Back to Speech, the queue is there again, and that is what is saved.
    await click(page, "voice-tab-speech");
    expect(current(page, "voice-tab-speech")).toBe(true);
    expect(page.querySelector('[data-testid="tts-live-strip"]')).not.toBeNull();
    expect(page.querySelector('[data-testid="ask-page"]')).toBeNull();
    expect(savedFile(dir)).toMatchObject({ nav: { onStream: "voice", voiceTab: "speech" } });
    expect(new SettingsStore(dir).load().nav).toEqual({ onStream: "voice", voiceTab: "speech" });
  });

  it.each([
    ["ask", "ask"],
    ["tts", "speech"],
    ["speech", "speech"],
  ])("opens a saved %s page as Voice on the %s tab, and saves it as that", async (name, tab) => {
    const { store, dir } = legacy({ onStream: name });
    const before = fs.readFileSync(settingsFile(dir), "utf8");
    const page = await openDesk(store);
    // The load reads the file and does not write it.
    expect(fs.readFileSync(settingsFile(dir), "utf8")).toBe(before);

    await click(page, "desk-group-on-stream");
    expect(current(page, "desk-tab-voice")).toBe(true);
    expect(current(page, "desk-tab-overlay")).toBe(false);
    expect(current(page, `voice-tab-${tab}`)).toBe(true);
    const wanted = tab === "speech" ? "tts-live-strip" : "ask-add";
    const other = tab === "speech" ? "ask-page" : "tts-live-strip";
    expect(page.querySelector(`[data-testid="${wanted}"]`)).not.toBeNull();
    expect(page.querySelector(`[data-testid="${other}"]`)).toBeNull();
    // Opening the page it already remembers saves nothing: the file is still the one written before.
    expect(fs.readFileSync(settingsFile(dir), "utf8")).toBe(before);
    // The page as it loaded is what any later save persists. A settings save is one.
    const saved = await store.update({ alwaysOnTop: true });
    expect(saved.nav).toEqual({ onStream: "voice", voiceTab: tab });
    expect(savedFile(dir)).toMatchObject({ nav: { onStream: "voice", voiceTab: tab }, alwaysOnTop: true });
    expect(new SettingsStore(dir).load().nav).toEqual({ onStream: "voice", voiceTab: tab });

    // Switching tabs in the desk saves the new tab the same way.
    const otherTab = tab === "speech" ? "ask" : "speech";
    await click(page, `voice-tab-${otherTab}`);
    expect(current(page, `voice-tab-${otherTab}`)).toBe(true);
    expect(savedFile(dir)).toMatchObject({ nav: { onStream: "voice", voiceTab: otherTab } });
  });

  it("returns to the Ask tab that was left after another On stream page", async () => {
    const { store } = legacy({ onStream: "overlay", voiceTab: "ask" });
    const page = await openDesk(store);
    await click(page, "desk-group-on-stream");
    expect(current(page, "desk-tab-overlay")).toBe(true);
    await click(page, "desk-tab-voice");
    expect(current(page, "voice-tab-ask")).toBe(true);
  });
});
