import { describe, expect, it } from "vitest";
import { brand, readBrandEnv, readBrandEnvFlag } from "../src/shared/brand";

const currentKey = `${brand.envPrefix}_BOT_API_KEY`;
const currentFlag = `${brand.envPrefix}_HOOK_PRIVATE_HTTP`;

describe("brand environment", () => {
  it("reads the current prefix and treats an empty value as unset", () => {
    expect(readBrandEnv("BOT_API_KEY", { [currentKey]: "new-value" })).toBe("new-value");
    expect(readBrandEnv("BOT_API_KEY", { [currentKey]: "" })).toBeUndefined();
    expect(readBrandEnv("BOT_API_KEY", {})).toBeUndefined();
  });

  it("treats the flag as on only when the value is 1", () => {
    expect(readBrandEnvFlag("HOOK_PRIVATE_HTTP", { [currentFlag]: "0" })).toBe(false);
    expect(readBrandEnvFlag("HOOK_PRIVATE_HTTP", { [currentFlag]: "" })).toBe(false);
    expect(readBrandEnvFlag("HOOK_PRIVATE_HTTP", { [currentFlag]: "1" })).toBe(true);
    expect(readBrandEnvFlag("HOOK_PRIVATE_HTTP", {})).toBe(false);
  });
});
