import { describe, expect, it } from "vitest";
import {
  CTRANSLATE2_VERSION,
  FASTER_WHISPER_VERSION,
  PYAV_VERSION,
  WHISPER_PINS,
  WHISPER_PYTHON_VERSION,
  type WhisperPlatformKey,
  whisperPlatformKey,
  whisperPlanBytes,
  whisperReleaseAsset,
  whisperUnsupportedReason,
} from "../src/shared/whisper-release";

const KEYS: readonly WhisperPlatformKey[] = ["linux-x64", "win-x64", "mac-arm64"];

describe("whisper release pins", () => {
  it("pins a CPython archive and the full faster-whisper wheel set for each platform", () => {
    for (const key of KEYS) {
      const pins = WHISPER_PINS[key];
      expect(pins.python.label, key).toContain(WHISPER_PYTHON_VERSION);
      expect(pins.python.bytes, key).toBeGreaterThan(0);
      expect(pins.wheels.length, key).toBeGreaterThan(20);
      const labels = pins.wheels.map((wheel) => wheel.label);
      expect(labels, key).toContain(`faster-whisper ${FASTER_WHISPER_VERSION}`);
      expect(labels, key).toContain(`ctranslate2 ${CTRANSLATE2_VERSION}`);
      expect(labels, key).toContain(`av ${PYAV_VERSION}`);
      // One wheel per package, no duplicate filenames.
      const files = pins.wheels.map((wheel) => wheel.url.split("/").pop());
      expect(new Set(files).size, key).toBe(files.length);
      // No source distributions: every entry is a wheel.
      for (const file of files) expect(file, key).toMatch(/\.whl$/);
    }
  });

  it("records a well-formed sha256 and a stable URL for every pinned file", () => {
    for (const key of KEYS) {
      const pins = WHISPER_PINS[key];
      for (const file of [pins.python, ...pins.wheels]) {
        expect(file.sha256, `${key} ${file.label}`).toMatch(/^[a-f0-9]{64}$/);
        expect(file.bytes, `${key} ${file.label}`).toBeGreaterThan(0);
        expect(file.url, `${key} ${file.label}`).toMatch(/^https:\/\//);
        expect(file.url, `${key} ${file.label}`).not.toMatch(/\/latest\//);
      }
    }
  });

  it("keeps the real python-build-standalone digests for CPython 3.12.16", () => {
    expect(WHISPER_PINS["linux-x64"].python.sha256).toBe("cd332a11067f6b347839bc5f88a350b0bc00437a1e1db7629d66e03a7d4fba56");
    expect(WHISPER_PINS["linux-x64"].python.bytes).toBe(31012386);
    expect(WHISPER_PINS["win-x64"].python.sha256).toBe("7e10570ab4d0c7b21560f86ddf8b2214f4192a9ec4428c57b8250adab68755cd");
    expect(WHISPER_PINS["win-x64"].python.bytes).toBe(22405108);
    expect(WHISPER_PINS["mac-arm64"].python.sha256).toBe("3bd0bed8be496ce15ab7cd4e6d0426a43d72c238c3e101a618f078b8204ce937");
    expect(WHISPER_PINS["mac-arm64"].python.bytes).toBe(22738866);
  });

  it("pins PyAV 12.3.0 with its real per-platform wheel digests", () => {
    expect(PYAV_VERSION).toBe("12.3.0");
    const expected: Record<WhisperPlatformKey, { file: string; sha256: string; bytes: number }> = {
      "linux-x64": {
        file: "av-12.3.0-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl",
        sha256: "32f3eef56b2df289db6105f9fe2ebc9a8134a8adbd62190daeb8e22c4ff47794",
        bytes: 34746451,
      },
      "win-x64": {
        file: "av-12.3.0-cp312-cp312-win_amd64.whl",
        sha256: "62d036ee8321d67190887012c3dbcd1ad83248603cc29ea75fbb75835b8d6e6e",
        bytes: 25977611,
      },
      "mac-arm64": {
        file: "av-12.3.0-cp312-cp312-macosx_11_0_arm64.whl",
        sha256: "028d8b40308536f740dace3efd0178eb96825b414897c9594fb74136532901cb",
        bytes: 19928928,
      },
    };
    for (const key of KEYS) {
      const av = WHISPER_PINS[key].wheels.find((wheel) => wheel.label === `av ${PYAV_VERSION}`);
      expect(av, key).toBeTruthy();
      expect(av?.url.split("/").pop(), key).toBe(expected[key].file);
      expect(av?.sha256, key).toBe(expected[key].sha256);
      expect(av?.bytes, key).toBe(expected[key].bytes);
    }
  });

  it("maps the supported platforms and refuses the rest with a structured reason", () => {
    expect(whisperPlatformKey("linux", "x64")).toBe("linux-x64");
    expect(whisperPlatformKey("win32", "x64")).toBe("win-x64");
    expect(whisperPlatformKey("darwin", "arm64")).toBe("mac-arm64");
    expect(whisperPlatformKey("linux", "arm64")).toBeNull();
    expect(whisperPlatformKey("win32", "arm64")).toBeNull();
    expect(whisperPlatformKey("darwin", "x64")).toBeNull();
    expect(whisperPlatformKey("freebsd", "x64")).toBeNull();

    expect(whisperReleaseAsset("linux", "x64")).toBe(WHISPER_PINS["linux-x64"]);
    expect(whisperReleaseAsset("win32", "x64")).toBe(WHISPER_PINS["win-x64"]);
    expect(whisperReleaseAsset("darwin", "arm64")).toBe(WHISPER_PINS["mac-arm64"]);
    expect(whisperReleaseAsset("linux", "arm64")).toBeNull();
    expect(whisperReleaseAsset("darwin", "x64")).toBeNull();
    expect(whisperReleaseAsset("freebsd", "x64")).toBeNull();

    expect(whisperUnsupportedReason("linux", "arm64")).toMatch(/not available for this computer/i);
    expect(whisperUnsupportedReason("darwin", "x64")).toMatch(/not available for this computer/i);
    expect(whisperUnsupportedReason("freebsd", "x64")).toMatch(/not available for this computer/i);
    expect(whisperUnsupportedReason("win32", "ia32")).toMatch(/not available for this computer/i);
  });

  it("sizes the plan from the pinned downloads, not an estimate", () => {
    for (const key of KEYS) {
      const pins = WHISPER_PINS[key];
      const expected = pins.python.bytes + pins.wheels.reduce((sum, wheel) => sum + wheel.bytes, 0);
      expect(whisperPlanBytes(pins), key).toBe(expected);
      expect(expected, key).toBeGreaterThan(pins.python.bytes);
    }
  });
});
