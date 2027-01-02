import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * #980: the decisions live in the Electron-free `window-lifecycle.ts`, and this
 * pins the wiring in the window file, which cannot be imported in a test.
 * Before the fix the file had no `activate` handler, no `closed` handler, and
 * a `second-instance` handler that called the window directly — these
 * assertions fail there.
 */
const main = readFileSync("src/main/index.ts", "utf8");

describe("window lifecycle wiring (#980)", () => {
  it("builds the main window lifecycle instead of handling the window inline", () => {
    expect(main).toContain("createMainWindowLifecycle");
    // The old `second-instance` body called the held window directly.
    expect(main).not.toContain("win.isMinimized()");
    expect(main).not.toContain("win.focus()");
  });

  it("registers both second-instance and activate on the shared reveal", () => {
    expect(main).toMatch(/app\.on\("second-instance", \(\) => \{\s*lifecycle\.reveal\(\);/);
    expect(main).toMatch(/app\.on\("activate", \(\) => \{\s*lifecycle\.reveal\(\);/);
  });

  it("clears the reference and closes the auxiliary windows when the main window closes", () => {
    expect(main).toMatch(/created\.on\("closed", \(\) => \{[\s\S]{0,200}?lifecycle\.handleClosed\(created\)/);
    expect(main).toContain("windows?.trackAuxiliary(hidden)");
    expect(main).toContain("windows?.trackAuxiliary(dialog)");
  });
});
