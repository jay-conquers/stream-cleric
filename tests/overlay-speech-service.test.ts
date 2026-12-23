import { describe, expect, it, vi } from "vitest";
import type { OverlayLayoutScreen } from "../src/shared/overlay-layout";
import type { TtsPanel } from "../src/shared/tts";
import { DEFAULT_BUILTIN_TTS, DEFAULT_TEMPLATES, defaultTriggerPlatforms, type BuiltinTtsSettings } from "../src/shared/tts-builtin";
import { OverlaySpeechService, type OverlaySpeechDeps } from "../src/main/overlay-speech-service";

const SCREEN = { layouts: [] } as unknown as OverlayLayoutScreen;
const PANEL = { mode: "builtin" } as TtsPanel;

type BuiltinKey = keyof BuiltinTtsSettings;
type BuiltinValue = BuiltinTtsSettings[BuiltinKey];

/**
 * Builtin speech keys the sanitizer drops on purpose. None of them is in the
 * renderer's `saveTtsSettings` patch type, so the Speech page cannot change
 * them; they come from the stored file or the defaults. Keep this list honest:
 * a key the renderer can send must never be added here.
 */
const NOT_CARRIED: ReadonlySet<BuiltinKey> = new Set<BuiltinKey>([
  "alertMaxChars",
  "maxAgeSec",
  "maxPlaySec",
  "broadcasterExempt",
  "alertPerMinute",
]);

/** A valid, non-default value for every field, so a dropped key cannot hide behind its default. */
function alternate(key: BuiltinKey, value: BuiltinValue): unknown {
  switch (key) {
    case "mode": return "external";
    case "engine": return "system";
    case "cardAlign": return "left";
    case "cardNameLayout": return "name-above";
    case "cardWidthMode": return "fit";
    case "cardShadow": return "hard";
    case "cardMotionStyle": return "stepped";
    case "commandAudience": return "mods";
    case "characterDevice": return "cuda";
    case "characterVoicePrecision": return "fp16";
    case "characterLengthScale": return 0.75;
    case "pronunciations": return [{ from: "a", to: "b" }];
    case "templates": return { ...DEFAULT_TEMPLATES, follow: "Custom follow." };
    case "triggerPlatforms": return { ...defaultTriggerPlatforms(), raid: { twitch: false, youtube: true, kick: false } };
    default:
      if (Array.isArray(value)) return ["sample"];
      if (typeof value === "boolean") return !value;
      if (typeof value === "number") return value + 1;
      if (typeof value === "string") return value ? `${value}-changed` : "sample";
      return value;
  }
}

function harness(patch: Partial<OverlaySpeechDeps> = {}) {
  const syncOptionalCounts = vi.fn();
  const setShortcuts = vi.fn();
  const desk = new OverlaySpeechService({
    chat: () => null,
    soundTimers: () => null,
    setShortcuts,
    syncOptionalCounts,
    ...patch,
  });
  return { desk, syncOptionalCounts, setShortcuts };
}

function chatAs(value: object): OverlaySpeechDeps["chat"] {
  return () => value as unknown as NonNullable<ReturnType<OverlaySpeechDeps["chat"]>>;
}

describe("overlay speech service", () => {
  it("throws before a promise when the overlay has not started", () => {
    const { desk, syncOptionalCounts } = harness();
    expect(() => desk.listFonts()).toThrow("Chat overlay is still starting.");
    expect(syncOptionalCounts).not.toHaveBeenCalled();
    expect(() => desk.overlayLayoutScreen()).toThrow("Chat overlay is still starting.");
    expect(syncOptionalCounts).toHaveBeenCalledOnce();
  });

  it("rejects a speech save when the overlay has not started", async () => {
    const { desk } = harness();
    await expect(desk.saveTtsSettings({})).rejects.toThrow("Chat overlay is still starting.");
  });

  it("keeps an idle sound snapshot and throws when a timer is saved early", () => {
    const { desk } = harness();
    expect(desk.soundTimersState().timers).toEqual([]);
    expect(desk.soundTimersState().live).toBe(false);
    expect(() => desk.saveSoundTimer({ id: "missing" } as never)).toThrow("Sound timers are still starting.");
    expect(() => desk.testSoundTimer("missing")).toThrow("Sound timers are still starting.");
  });

  it("refreshes the hourly counts before the layout screen and after a widget save", async () => {
    const order: string[] = [];
    let finish: (screen: OverlayLayoutScreen) => void = () => undefined;
    const { desk } = harness({
      chat: chatAs({
        overlayLayoutScreen: () => {
          order.push("screen");
          return SCREEN;
        },
        saveOverlayWidgetSettings: () => new Promise<OverlayLayoutScreen>((resolve) => {
          order.push("save");
          finish = resolve;
        }),
      }),
      syncOptionalCounts: () => {
        order.push("sync");
      },
    });
    expect(desk.overlayLayoutScreen()).toBe(SCREEN);
    const pending = desk.saveOverlayWidgetSettings("goal", { label: "{twitch.subs}" });
    expect(order).toEqual(["sync", "screen", "save"]);
    finish(SCREEN);
    await expect(pending).resolves.toBe(SCREEN);
    expect(order).toEqual(["sync", "screen", "save", "sync"]);
  });

  it("keeps finite speech numbers and drops a mode the desk does not know", async () => {
    const saveTts = vi.fn(async () => ({}));
    const panel = vi.fn(async () => PANEL);
    const { desk } = harness({ chat: chatAs({ saveTts, panel }) });
    await expect(desk.saveTtsSettings({
      mode: "nope",
      lengthScale: 1.2,
      volume: Number.NaN,
      blockedWords: ["a", 1, "b"],
      engine: "piper",
      cardAlign: "center",
    })).resolves.toBe(PANEL);
    expect(saveTts).toHaveBeenCalledWith(expect.objectContaining({
      mode: undefined,
      lengthScale: 1.2,
      volume: undefined,
      blockedWords: ["a", "b"],
      engine: "piper",
      cardAlign: "center",
    }));
  });

  it("carries every builtin speech key the renderer can save through the sanitizer (#462)", async () => {
    const saveTts = vi.fn(async (_patch: Partial<BuiltinTtsSettings>) => ({}));
    const panel = vi.fn(async () => PANEL);
    const { desk } = harness({ chat: chatAs({ saveTts, panel }) });
    const sent: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(DEFAULT_BUILTIN_TTS) as [BuiltinKey, BuiltinValue][]) {
      sent[key] = alternate(key, value);
    }

    await desk.saveTtsSettings(sent);

    expect(saveTts).toHaveBeenCalledOnce();
    const saved = (saveTts.mock.calls[0]?.[0] ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(DEFAULT_BUILTIN_TTS) as BuiltinKey[]) {
      if (NOT_CARRIED.has(key)) {
        expect(saved[key], `${key} is intentionally not carried`).toBeUndefined();
      } else {
        expect(saved[key], `${key} must survive the sanitizer`).toEqual(sent[key]);
      }
    }
  });

  it("accepts only fp32 or fp16 for character voice precision", async () => {
    const saveTts = vi.fn(async (_patch: Partial<BuiltinTtsSettings>) => ({}));
    const panel = vi.fn(async () => PANEL);
    const { desk } = harness({ chat: chatAs({ saveTts, panel }) });

    await desk.saveTtsSettings({ characterVoicePrecision: "fp16" });
    expect(saveTts).toHaveBeenLastCalledWith(expect.objectContaining({ characterVoicePrecision: "fp16" }));

    await desk.saveTtsSettings({ characterVoicePrecision: "half" });
    expect(saveTts).toHaveBeenLastCalledWith(expect.objectContaining({ characterVoicePrecision: undefined }));
  });

  it("stores shortcut hooks and asks the caller to apply them", () => {
    const hooks = {
      status: () => ({ supported: true, detail: "" }),
      apply: () => ({ enabled: true, detail: "" }),
      clear: () => undefined,
    };
    const { desk, setShortcuts } = harness();
    desk.setShortcutHooks(hooks);
    expect(setShortcuts).toHaveBeenCalledWith(hooks);
  });
});
