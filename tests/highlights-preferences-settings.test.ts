// #633 — the AI preferences document is settings content: the app's own
// argument sanitizer and store merge carry it, cap it, and leave every other
// highlights field alone.
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { asSettingsPatch } from "../src/main/ipc-args";
import { SettingsStore } from "../src/main/settings";
import { flushDurableWrites } from "../src/shared/durable-write";
import { HIGHLIGHTS_AI_PREFERENCES_MAX } from "../src/shared/highlights";
import { tempDir } from "./helpers/tmp";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function store(): { dir: string; settings: SettingsStore } {
  const dir = tempDir("cleric-highlights-preferences-");
  dirs.push(dir);
  return { dir, settings: new SettingsStore(dir) };
}

describe("Highlights AI preferences round trip (#633)", () => {
  it("survives app:update-settings through the argument sanitizer and the store merge", async () => {
    const { dir, settings } = store();
    const guide = "Title every episode as 'Game — Moment'.\nKeep thumbnail lines under 50 characters.";
    const patch = asSettingsPatch({ highlights: { aiPreferences: guide } });
    await settings.update(patch, { commit: true });
    await flushDurableWrites();

    expect(settings.load().highlights.aiPreferences).toBe(guide);
    // A fresh store over the same folder is the next launch's read.
    expect(new SettingsStore(dir).load().highlights.aiPreferences).toBe(guide);
  });

  it("stores the document verbatim, without trimming its edges", async () => {
    const { settings } = store();
    const guide = "  keep the leading and trailing whitespace  \n";
    await settings.update(asSettingsPatch({ highlights: { aiPreferences: guide } }), { commit: true });
    await flushDurableWrites();
    expect(settings.load().highlights.aiPreferences).toBe(guide);
  });

  it("keeps the preferences when an unrelated highlights patch saves afterwards", async () => {
    const { settings } = store();
    const guide = "Series titles use the channel name first.";
    await settings.update(asSettingsPatch({ highlights: { aiPreferences: guide } }), { commit: true });
    await flushDurableWrites();
    await settings.update(asSettingsPatch({ highlights: { autoPrepare: true } }), { commit: true });
    await flushDurableWrites();

    expect(settings.load().highlights).toMatchObject({ aiPreferences: guide, autoPrepare: true });
  });

  it("still drops an unknown key inside the highlights object", async () => {
    const { settings } = store();
    await settings.update(asSettingsPatch({ highlights: { aiPreferences: "kept", surprise: "dropped" } }), { commit: true });
    await flushDurableWrites();
    const saved = settings.load().highlights as unknown as Record<string, unknown>;
    expect(saved.aiPreferences).toBe("kept");
    expect(saved).not.toHaveProperty("surprise");
  });

  it("stores a value longer than the cap at exactly 10,000 characters", async () => {
    const { settings } = store();
    const over = "x".repeat(HIGHLIGHTS_AI_PREFERENCES_MAX + 250);
    await settings.update(asSettingsPatch({ highlights: { aiPreferences: over } }), { commit: true });
    await flushDurableWrites();
    const saved = settings.load().highlights.aiPreferences;
    expect(saved).toHaveLength(HIGHLIGHTS_AI_PREFERENCES_MAX);
    expect(saved).toBe(over.slice(0, HIGHLIGHTS_AI_PREFERENCES_MAX));
  });
});
