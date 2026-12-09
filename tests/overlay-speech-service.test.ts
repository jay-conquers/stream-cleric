import { describe, expect, it, vi } from "vitest";
import type { OverlayLayoutScreen } from "../src/shared/overlay-layout";
import type { TtsPanel } from "../src/shared/tts";
import { OverlaySpeechService, type OverlaySpeechDeps } from "../src/main/overlay-speech-service";

const SCREEN = { layouts: [] } as unknown as OverlayLayoutScreen;
const PANEL = { mode: "builtin" } as TtsPanel;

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
