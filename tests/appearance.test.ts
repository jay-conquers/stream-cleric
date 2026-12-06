import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SettingsStore, mergeSettings, DEFAULT_SETTINGS } from "../src/main/settings";
import { themeSourceFor, windowBackground } from "../src/main/appearance";
import { asSettingsPatch } from "../src/main/ipc-args";
import { applyDocumentTheme } from "../src/renderer/appearance";
import { appearanceFrom, resolveAppearance } from "../src/shared/appearance";
import { lightTheme, theme } from "../src/shared/theme";

describe("appearance", () => {
  it("defaults to dark and only accepts dark, light, or system", () => {
    expect(appearanceFrom(undefined)).toBe("dark");
    expect(appearanceFrom("nope")).toBe("dark");
    expect(appearanceFrom("LIGHT")).toBe("dark");
    expect(appearanceFrom("light")).toBe("light");
    expect(appearanceFrom("system")).toBe("system");
    expect(DEFAULT_SETTINGS.appearance).toBe("dark");
    expect(resolveAppearance("dark", false)).toBe("dark");
    expect(resolveAppearance("light", true)).toBe("light");
    expect(resolveAppearance("system", true)).toBe("dark");
    expect(resolveAppearance("system", false)).toBe("light");
  });

  it("keeps a saved choice and ignores a value that is not one of the three", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-appearance-"));
    const store = new SettingsStore(dir);
    expect(store.load().appearance).toBe("dark");
    expect((await store.update({ appearance: "system" })).appearance).toBe("system");
    const file = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as { appearance: string };
    expect(file.appearance).toBe("system");
    expect(new SettingsStore(dir).load().appearance).toBe("system");
    expect(mergeSettings(store.load(), {}).appearance).toBe("system");
    expect(mergeSettings(store.load(), { appearance: "light" }).appearance).toBe("light");
    expect(mergeSettings(store.load(), { appearance: "nope" as "dark" }).appearance).toBe("dark");

    const legacy = path.join(dir, "legacy.json");
    fs.writeFileSync(legacy, JSON.stringify({ twitchChannel: "examplechannel" }));
    const legacyStore = new SettingsStore(path.dirname(legacy));
    fs.writeFileSync(legacyStore.file, JSON.stringify({ twitchChannel: "examplechannel" }));
    expect(legacyStore.load().appearance).toBe("dark");
    expect(legacyStore.load().twitchChannel).toBe("examplechannel");
  });

  it("paints the document from the saved choice and the OS preference", () => {
    const root = { dataset: {} as { theme?: string } };
    expect(applyDocumentTheme("system", false, root)).toBe("light");
    expect(root.dataset.theme).toBe("light");
    expect(applyDocumentTheme("system", true, root)).toBe("dark");
    expect(root.dataset.theme).toBe("dark");
    expect(applyDocumentTheme("light", true, root)).toBe("light");
  });

  it("maps the choice onto the window theme source and backing color", () => {
    expect(themeSourceFor("dark")).toBe("dark");
    expect(themeSourceFor("light")).toBe("light");
    expect(themeSourceFor("system")).toBe("system");
    expect(windowBackground(true)).toBe(theme.bg);
    expect(windowBackground(false)).toBe(lightTheme.bg);
    expect(asSettingsPatch({ appearance: "light" }).appearance).toBe("light");
    expect(asSettingsPatch({ appearance: "system" }).appearance).toBe("system");
    expect(asSettingsPatch({ appearance: "nope" }).appearance).toBeUndefined();
  });
});
