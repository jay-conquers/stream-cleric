import { describe, expect, it } from "vitest";
import { asSettingsPatch } from "../src/main/ipc-args";
import { SettingsStore } from "../src/main/settings";
import {
  THUMBNAIL_STYLE_VERSION,
  defaultThumbnailStyleProfile,
  sanitizeThumbnailStyleProfile,
  thumbnailStyleFromPatch,
  thumbnailStylePresets,
} from "../src/shared/thumbnail-style";
import { tempDir } from "./helpers/tmp";

describe("thumbnail style profile", () => {
  it("starts with no Reel or VOD profile with a complete default profile available for the designer", () => {
    const store = new SettingsStore(tempDir("cleric-thumb-style-"));
    expect(store.load().reelThumbnailStyle).toBeNull();
    expect(store.load().vodThumbnailStyle).toBeNull();
    expect(defaultThumbnailStyleProfile().version).toBe(THUMBNAIL_STYLE_VERSION);
  });

  it("persists a profile across an unrelated save and keeps a cleared profile cleared", async () => {
    const dir = tempDir("cleric-thumb-style-persist-");
    const store = new SettingsStore(dir);
    const profile = thumbnailStylePresets()[1]?.profile;
    if (!profile) throw new Error("expected the Panel preset");

    await store.update(asSettingsPatch({ reelThumbnailStyle: profile }), { commit: true });
    await store.update(asSettingsPatch({ appearance: "light" }), { commit: true });

    const reloaded = new SettingsStore(dir).load();
    expect(reloaded.appearance).toBe("light");
    expect(reloaded.reelThumbnailStyle).toEqual(profile);
    expect(reloaded.vodThumbnailStyle).toBeNull();

    await store.update(asSettingsPatch({ reelThumbnailStyle: null }), { commit: true });
    await store.update(asSettingsPatch({ appearance: "dark" }), { commit: true });
    const cleared = new SettingsStore(dir).load();
    expect(cleared.appearance).toBe("dark");
    expect(cleared.reelThumbnailStyle).toBeNull();
  });

  it("sanitizes bad colours, out-of-range numbers, unknown enums, and unknown keys", () => {
    const kept = sanitizeThumbnailStyleProfile({
      version: 99,
      font: { kind: "bundled", id: "comic-sans" },
      text: { fill: "red", accent: 123, outline: "#12345", outlineWidth: 99, shadow: "yes" },
      logo: { path: "   ", alwaysShow: "yes", corner: "middle", sizePercent: 0, opacity: 101, inset: -4 },
      reel: {
        panel: { enabled: "yes", side: "diagonal", fill: { kind: "color", color: "blue" }, divider: { enabled: true, color: "#abc" } },
        lines: { title: { show: "yes", position: "middle", sizeMode: "fit", size: 999 }, subtitle: {} },
        logoCorner: "nope",
        extra: 1,
      },
      vod: {},
      unknown: true,
    });
    const defaults = defaultThumbnailStyleProfile();

    expect(kept.version).toBe(THUMBNAIL_STYLE_VERSION);
    expect(kept.font).toEqual(defaults.font);
    expect(kept.text).toEqual({ fill: "#ffffff", accent: null, outline: "#000000", outlineWidth: 20, shadow: true });
    expect(kept.logo).toEqual({ path: null, alwaysShow: false, corner: "top-right", sizePercent: 1, opacity: 100, inset: 0, anchor: null, offsetX: 0, offsetY: 0 });
    expect(kept.reel.panel).toEqual({
      enabled: false,
      side: "right",
      fill: { kind: "color", color: "#0b1220" },
      divider: { enabled: true, color: "#ffd166" },
    });
    expect(kept.reel.lines.title).toEqual({ show: true, position: "bottom-left", sizeMode: "fixed", size: 200, offsetX: 0, offsetY: 0 });
    expect(kept.reel.logoCorner).toBe("top-right");
    expect(kept.vod).toEqual(defaults.vod);
    expect("unknown" in kept).toBe(false);
    expect("extra" in kept.reel).toBe(false);
  });

  it("keeps a partial patch over the current profile and clears only on null", () => {
    const current = thumbnailStylePresets()[2]?.profile;
    if (!current) throw new Error("expected the Full-bleed bold preset");
    const kept = thumbnailStyleFromPatch({ text: { fill: "#00FF00" } }, current);
    expect(kept?.text.fill).toBe("#00ff00");
    expect(kept?.font).toEqual(current.font);
    expect(thumbnailStyleFromPatch(undefined, current)).toEqual(current);
    expect(thumbnailStyleFromPatch(null, current)).toBeNull();
  });

  it("field-merges a partial patch through the real store instead of resetting the rest", async () => {
    const dir = tempDir("cleric-thumb-style-partial-");
    const store = new SettingsStore(dir);
    const current = thumbnailStylePresets()[2]?.profile;
    if (!current) throw new Error("expected the Full-bleed bold preset");
    await store.update(asSettingsPatch({ reelThumbnailStyle: current }), { commit: true });
    await store.update(asSettingsPatch({ reelThumbnailStyle: { text: { accent: "#00ff00" } } }), { commit: true });
    const reloaded = new SettingsStore(dir).load().reelThumbnailStyle;
    expect(reloaded?.text.accent).toBe("#00ff00");
    expect(reloaded?.font).toEqual(current.font);
    expect(reloaded?.reel).toEqual(current.reel);
  });

  it("never writes an invalid object raw", async () => {
    const dir = tempDir("cleric-thumb-style-invalid-");
    const store = new SettingsStore(dir);
    const patch = asSettingsPatch({
      reelThumbnailStyle: {
        version: 1,
        text: { fill: "#ffffff", outline: "#000000", outlineWidth: 999 },
        logo: { path: "/private/logo.png", opacity: 500, sizePercent: 500 },
        extra: "do not store",
      },
    });
    await store.update(patch, { commit: true });
    const saved = new SettingsStore(dir).load().reelThumbnailStyle;
    expect(saved).not.toBeNull();
    expect(saved?.text.outlineWidth).toBe(20);
    expect(saved?.logo.opacity).toBe(100);
    expect(saved?.logo.sizePercent).toBe(100);
    expect(saved && "extra" in saved).toBe(false);
    // A valid path is a user file reference and is kept; it never reaches MCP.
    expect(saved?.logo.path).toBe("/private/logo.png");
  });

  it("drops an invalid typed patch and never revives the retired single-profile key", () => {
    expect(asSettingsPatch({ reelThumbnailStyle: "preset" })).toEqual({});
    expect(asSettingsPatch({ vodThumbnailStyle: [defaultThumbnailStyleProfile()] })).toEqual({});
    expect(asSettingsPatch({ thumbnailStyle: defaultThumbnailStyleProfile() })).toEqual({});
  });

  it("rebuilds a profile from its own sanitizer without changing it", () => {
    for (const preset of thumbnailStylePresets()) {
      expect(sanitizeThumbnailStyleProfile(preset.profile)).toEqual(preset.profile);
    }
  });
});
