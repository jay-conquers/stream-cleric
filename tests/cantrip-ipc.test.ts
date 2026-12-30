import { describe, expect, it } from "vitest";
import { asCantripInstallLabel } from "../src/main/ipc-args";

describe("cantrip IPC arguments", () => {
  it("keeps a trimmed install label", () => {
    expect(asCantripInstallLabel("  Studio PC  ")).toBe("Studio PC");
  });

  it("treats missing, null, and blank labels as no label", () => {
    expect(asCantripInstallLabel(undefined)).toBeUndefined();
    expect(asCantripInstallLabel(null)).toBeUndefined();
    expect(asCantripInstallLabel("   ")).toBeUndefined();
  });

  it("refuses a non-string label", () => {
    expect(() => asCantripInstallLabel(12)).toThrow("That install name cannot be used.");
    expect(() => asCantripInstallLabel({ label: "Studio PC" })).toThrow("That install name cannot be used.");
  });

  it("refuses a label longer than the control plane should see", () => {
    expect(() => asCantripInstallLabel("x".repeat(81))).toThrow("That install name is too long.");
    expect(asCantripInstallLabel("x".repeat(80))).toHaveLength(80);
  });
});
