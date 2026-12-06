import { describe, expect, it } from "vitest";
import { brand, readBrandEnv, readBrandEnvFlag } from "../src/shared/brand";

const currentKey = `${brand.envPrefix}_BOT_API_KEY`;
const previousKey = `${brand.legacy.envPrefix}_BOT_API_KEY`;
const currentFlag = `${brand.envPrefix}_HOOK_PRIVATE_HTTP`;
const previousFlag = `${brand.legacy.envPrefix}_HOOK_PRIVATE_HTTP`;

describe("brand environment", () => {
  it("prefers the current prefix and falls back when it is missing or empty", () => {
    expect(readBrandEnv("BOT_API_KEY", { [currentKey]: "new-value", [previousKey]: "old-value" })).toBe("new-value");
    expect(readBrandEnv("BOT_API_KEY", { [currentKey]: "", [previousKey]: "old-value" })).toBe("old-value");
    expect(readBrandEnv("BOT_API_KEY", { [previousKey]: "old-value" })).toBe("old-value");
    expect(readBrandEnv("BOT_API_KEY", { [currentKey]: "", [previousKey]: "" })).toBeUndefined();
    expect(readBrandEnv("BOT_API_KEY", {})).toBeUndefined();
  });

  it("treats the flag as on only when the winning value is 1", () => {
    expect(readBrandEnvFlag("HOOK_PRIVATE_HTTP", { [currentFlag]: "0", [previousFlag]: "1" })).toBe(false);
    expect(readBrandEnvFlag("HOOK_PRIVATE_HTTP", { [currentFlag]: "", [previousFlag]: "1" })).toBe(true);
    expect(readBrandEnvFlag("HOOK_PRIVATE_HTTP", { [previousFlag]: "1" })).toBe(true);
    expect(readBrandEnvFlag("HOOK_PRIVATE_HTTP", { [currentFlag]: "1" })).toBe(true);
    expect(readBrandEnvFlag("HOOK_PRIVATE_HTTP", {})).toBe(false);
  });
});
