import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bundledFontDir, bundledFontPath } from "../src/main/highlights/bundled-fonts";
import { BUNDLED_THUMBNAIL_FONTS } from "../src/shared/thumbnail-style";

describe("bundled thumbnail fonts (#913)", () => {
  it("ships every font with a real file and its own verified OFL licence", () => {
    const dir = bundledFontDir();
    expect(dir).not.toBeNull();
    if (!dir) return;
    for (const font of BUNDLED_THUMBNAIL_FONTS) {
      const file = bundledFontPath(font.id);
      expect(file, font.id).not.toBeNull();
      if (!file) continue;
      expect(fs.statSync(file).size).toBeGreaterThan(10_000);
      const license = path.join(dir, font.licenseFile);
      expect(fs.existsSync(license), font.licenseFile).toBe(true);
      const text = fs.readFileSync(license, "utf8");
      expect(text, font.licenseFile).toMatch(/SIL OPEN FONT LICENSE/i);
    }
  });

  it("keeps the FONTS.md audit table in step with the shipped list", () => {
    const dir = bundledFontDir();
    expect(dir).not.toBeNull();
    if (!dir) return;
    const audit = fs.readFileSync(path.join(dir, "FONTS.md"), "utf8");
    for (const font of BUNDLED_THUMBNAIL_FONTS) {
      expect(audit, font.id).toContain(font.family);
      expect(audit, font.id).toContain(font.file);
      expect(audit, font.id).toContain(font.licenseFile);
    }
  });
});
