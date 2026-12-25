import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  WHISPER_INSTALL_MARKER,
  WHISPER_ENV_DIR,
  WHISPER_MODEL_MIN_BYTES,
  WhisperRuntime,
  provisionedWhisperPython,
  whisperInterpreterPath,
  whisperInstalledAt,
  whisperModelPresent,
  whisperPythonRelative,
  type WhisperRuntimeOptions,
  type WhisperSpawn,
} from "../src/main/highlights/whisper-runtime";
import type { WhisperPlatformPins } from "../src/shared/whisper-release";
import { PYAV_VERSION, WHISPER_PINS } from "../src/shared/whisper-release";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-whisper-runtime-"));
  dirs.push(dir);
  return dir;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

interface Fixture {
  root: string;
  platform: NodeJS.Platform;
  arch: string;
  archive: Buffer;
  pins: WhisperPlatformPins;
  wheelBytes: Buffer[];
  fetchCount: number;
  commands: string[];
  fetchImpl: typeof fetch;
  spawnImpl: WhisperSpawn;
  respondWith: (url: string) => Promise<Response>;
}

function makeFixture(platform: NodeJS.Platform = "linux", arch = "x64"): Fixture {
  const root = tempDir();
  const interpreter = whisperPythonRelative(platform);
  const archive = gzipSync(Buffer.concat([tarHeader(interpreter, Buffer.from("py"))]));
  const wheelBytes = [Buffer.from("wheel-a"), Buffer.from("wheel-b")];
  const pins: WhisperPlatformPins = {
    python: {
      label: "Test Python",
      url: "https://example.test/python.tar.gz",
      sha256: sha256(archive),
      bytes: archive.length,
    },
    wheels: [
      { label: "wheel-a 1.0", url: "https://example.test/wheel_a-1.0-py3-none-any.whl", sha256: sha256(wheelBytes[0]), bytes: wheelBytes[0].length },
      { label: "wheel-b 1.0", url: "https://example.test/wheel_b-1.0-py3-none-any.whl", sha256: sha256(wheelBytes[1]), bytes: wheelBytes[1].length },
    ],
  };
  const commands: string[] = [];
  const fixture = {
    root,
    platform,
    arch,
    archive,
    pins,
    wheelBytes,
    fetchCount: 0,
    commands,
    fetchImpl: null as unknown as typeof fetch,
    spawnImpl: ((command, args) => {
      commands.push([command, ...args].join(" "));
      return { done: Promise.resolve(0), kill() { return undefined; } };
    }) as WhisperSpawn,
    respondWith: null as unknown as (url: string) => Promise<Response>,
  };
  fixture.respondWith = async (url: string): Promise<Response> => {
    if (url === pins.python.url) return new Response(new Uint8Array(archive));
    const index = pins.wheels.findIndex((wheel) => wheel.url === url);
    if (index >= 0) return new Response(new Uint8Array(wheelBytes[index]));
    return new Response(null, { status: 404 });
  };
  fixture.fetchImpl = (async (input: string) => {
    fixture.fetchCount += 1;
    return fixture.respondWith(String(input));
  }) as typeof fetch;
  return fixture;
}

function runtimeFor(fixture: Fixture, overrides: Partial<WhisperRuntimeOptions> = {}): WhisperRuntime {
  return new WhisperRuntime({
    root: fixture.root,
    platform: fixture.platform,
    arch: fixture.arch,
    pins: fixture.pins,
    fetchImpl: fixture.fetchImpl,
    spawnImpl: fixture.spawnImpl,
    ...overrides,
  });
}

function markerPath(root: string): string {
  return path.join(root, WHISPER_INSTALL_MARKER);
}

/** Writes the Hugging Face cache layout faster-whisper creates for one model. */
function writeModelCache(root: string, model: "small" | "base", sizeBytes: number, revision = "b6c4a9d1f0e2"): void {
  const repo = path.join(root, `models--Systran--faster-whisper-${model}`);
  fs.mkdirSync(path.join(repo, "refs"), { recursive: true });
  fs.mkdirSync(path.join(repo, "snapshots", revision), { recursive: true });
  fs.writeFileSync(path.join(repo, "refs", "main"), revision);
  const file = path.join(repo, "snapshots", revision, "model.bin");
  fs.writeFileSync(file, "");
  fs.truncateSync(file, sizeBytes);
}

describe("whisper model presence", () => {
  it("is true for a complete snapshot layout with a real-size model.bin", () => {
    const root = tempDir();
    writeModelCache(root, "small", WHISPER_MODEL_MIN_BYTES);
    expect(whisperModelPresent(root, "small")).toBe(true);
  });

  it("is false when refs/main is missing", () => {
    const root = tempDir();
    writeModelCache(root, "small", WHISPER_MODEL_MIN_BYTES);
    fs.rmSync(path.join(root, "models--Systran--faster-whisper-small", "refs"), { recursive: true, force: true });
    expect(whisperModelPresent(root, "small")).toBe(false);
  });

  it("is false for a stub-size model.bin left by a stalled download", () => {
    const root = tempDir();
    writeModelCache(root, "small", 2_600_000);
    expect(whisperModelPresent(root, "small")).toBe(false);
    expect(whisperModelPresent(root, "base")).toBe(false);
  });

  it("is false when there is no model directory, and for a revision that is not a name", () => {
    const root = tempDir();
    expect(whisperModelPresent(root, "small")).toBe(false);
    writeModelCache(root, "base", WHISPER_MODEL_MIN_BYTES, "../../elsewhere");
    expect(whisperModelPresent(root, "base")).toBe(false);
  });

  it("counts the POSIX symlink layout only while it resolves inside the root", () => {
    const root = tempDir();
    const repo = path.join(root, "models--Systran--faster-whisper-base");
    fs.mkdirSync(path.join(repo, "refs"), { recursive: true });
    fs.mkdirSync(path.join(repo, "snapshots", "rev"), { recursive: true });
    fs.writeFileSync(path.join(repo, "refs", "main"), "rev");
    const blob = path.join(root, "blobs", "abc");
    fs.mkdirSync(path.dirname(blob), { recursive: true });
    fs.writeFileSync(blob, "");
    fs.truncateSync(blob, WHISPER_MODEL_MIN_BYTES);
    const link = path.join(repo, "snapshots", "rev", "model.bin");
    fs.symlinkSync(blob, link);
    expect(whisperModelPresent(root, "base")).toBe(true);

    fs.unlinkSync(link);
    const outside = path.join(tempDir(), "outside.bin");
    fs.writeFileSync(outside, "");
    fs.truncateSync(outside, WHISPER_MODEL_MIN_BYTES);
    fs.symlinkSync(outside, link);
    expect(whisperModelPresent(root, "base")).toBe(false);
  });

  it("answers the runtime's modelPresent through the same check", () => {
    const root = tempDir();
    const runtime = new WhisperRuntime({ root, platform: "linux", arch: "x64" });
    expect(runtime.modelPresent("small")).toBe(false);
    writeModelCache(root, "small", WHISPER_MODEL_MIN_BYTES);
    expect(runtime.modelPresent("small")).toBe(true);
  });
});

describe("whisper runtime provisioning", () => {
  it("stages, verifies, unpacks, installs from local wheels, and writes the marker", async () => {
    const fixture = makeFixture();
    const runtime = runtimeFor(fixture);
    const phases: string[] = [];
    const result = await runtime.ensureInstalled((progress) => {
      phases.push(progress.phase);
    });

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.python).toBe(whisperInterpreterPath(fixture.root, fixture.platform));
    expect(fs.existsSync(whisperInterpreterPath(fixture.root, fixture.platform))).toBe(true);
    expect(fs.existsSync(markerPath(fixture.root))).toBe(true);
    expect(runtime.isInstalled()).toBe(true);
    expect(whisperInstalledAt(fixture.root, fixture.platform, fixture.arch, fixture.pins)).toBe(true);

    const marker = JSON.parse(fs.readFileSync(markerPath(fixture.root), "utf8")) as Record<string, unknown>;
    expect(marker).toMatchObject({
      version: 1,
      python: "3.12.16",
      pythonSha256: fixture.pins.python.sha256,
      fasterWhisper: "1.1.1",
      ctranslate2: "4.5.0",
      pyav: PYAV_VERSION,
      platform: "linux-x64",
    });
    expect(marker.wheels).toEqual(["wheel_a-1.0-py3-none-any.whl", "wheel_b-1.0-py3-none-any.whl"]);

    // Phases are reported at granularity, deduplicated to the distinct order.
    expect(phases.filter((phase, index) => index === 0 || phase !== phases[index - 1])).toEqual([
      "download-python",
      "unpack",
      "download-packages",
      "install",
      "done",
    ]);
    // Downloads went through fetch; pip ran with an argument array against the
    // local directory only.
    expect(fixture.fetchCount).toBe(1 + fixture.pins.wheels.length);
    const install = fixture.commands.find((command) => command.includes(" pip install "));
    expect(install).toBeTruthy();
    expect(install).toContain("--no-index");
    expect(install).toContain("--no-deps");
    expect(install).toContain("wheel_a-1.0-py3-none-any.whl");
    // Staging and the wheel cache are gone after the swap.
    expect(fs.existsSync(path.join(fixture.root, `${WHISPER_ENV_DIR}.staging`))).toBe(false);
    expect(fs.existsSync(path.join(fixture.root, WHISPER_ENV_DIR, "wheels"))).toBe(false);
  });

  it("uses the Windows interpreter layout when provisioning for Windows", async () => {
    const fixture = makeFixture("win32", "x64");
    const runtime = runtimeFor(fixture);
    expect(await runtime.ensureInstalled()).toMatchObject({ ok: true });
    expect(fs.existsSync(path.join(fixture.root, WHISPER_ENV_DIR, "python", "python.exe"))).toBe(true);
    expect(runtime.isInstalled()).toBe(true);
    const marker = JSON.parse(fs.readFileSync(markerPath(fixture.root), "utf8")) as Record<string, unknown>;
    expect(marker.platform).toBe("win-x64");
  });

  it("is a no-op on the second call once the marker and interpreter exist", async () => {
    const fixture = makeFixture();
    const runtime = runtimeFor(fixture);
    expect(await runtime.ensureInstalled()).toMatchObject({ ok: true });
    const fetches = fixture.fetchCount;
    const commands = fixture.commands.length;
    const again = await runtime.ensureInstalled();
    expect(again).toMatchObject({ ok: true });
    expect(fixture.fetchCount).toBe(fetches);
    expect(fixture.commands.length).toBe(commands);
  });

  it("installs nothing and reports checksum when the python archive does not match", async () => {
    const fixture = makeFixture();
    const runtime = runtimeFor(fixture, {
      pins: { ...fixture.pins, python: { ...fixture.pins.python, sha256: "0".repeat(64) } },
    });
    const result = await runtime.ensureInstalled();
    expect(result).toMatchObject({ ok: false, code: "checksum" });
    expect(fs.existsSync(path.join(fixture.root, WHISPER_ENV_DIR))).toBe(false);
    expect(fs.existsSync(markerPath(fixture.root))).toBe(false);
    expect(fs.existsSync(path.join(fixture.root, `${WHISPER_ENV_DIR}.staging`))).toBe(false);
    expect(runtime.isInstalled()).toBe(false);
  });

  it("installs nothing and reports checksum when a wheel does not match", async () => {
    const fixture = makeFixture();
    fixture.respondWith = async (url: string): Promise<Response> => {
      if (url === fixture.pins.python.url) return new Response(new Uint8Array(fixture.archive));
      return new Response(new Uint8Array(Buffer.from("tampered")));
    };
    fixture.fetchImpl = (async (input: string) => {
      fixture.fetchCount += 1;
      return fixture.respondWith(String(input));
    }) as typeof fetch;
    const runtime = runtimeFor(fixture);
    const result = await runtime.ensureInstalled();
    expect(result).toMatchObject({ ok: false, code: "checksum" });
    expect(fs.existsSync(path.join(fixture.root, WHISPER_ENV_DIR))).toBe(false);
    expect(fs.existsSync(markerPath(fixture.root))).toBe(false);
  });

  it("reports offline when the network is unavailable and leaves nothing behind", async () => {
    const fixture = makeFixture();
    const offline = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    const runtime = runtimeFor(fixture, { fetchImpl: offline });
    const result = await runtime.ensureInstalled();
    expect(result).toMatchObject({ ok: false, code: "offline" });
    expect(result.ok === false && result.message).toMatch(/connection/i);
    expect(fs.existsSync(path.join(fixture.root, WHISPER_ENV_DIR))).toBe(false);
    expect(fs.existsSync(markerPath(fixture.root))).toBe(false);
    expect(fs.existsSync(path.join(fixture.root, `${WHISPER_ENV_DIR}.staging`))).toBe(false);
  });

  it("reports install when pip fails and leaves nothing behind", async () => {
    const fixture = makeFixture();
    const failing: WhisperSpawn = (command, args) => {
      fixture.commands.push([command, ...args].join(" "));
      return { done: Promise.resolve(args.includes("install") ? 1 : 0), kill() { return undefined; } };
    };
    const runtime = runtimeFor(fixture, { spawnImpl: failing });
    const result = await runtime.ensureInstalled();
    expect(result).toMatchObject({ ok: false, code: "install" });
    expect(fs.existsSync(path.join(fixture.root, WHISPER_ENV_DIR))).toBe(false);
    expect(fs.existsSync(markerPath(fixture.root))).toBe(false);
  });

  it("treats a marker without an interpreter as not installed and re-provisions", async () => {
    const fixture = makeFixture();
    fs.mkdirSync(fixture.root, { recursive: true });
    fs.writeFileSync(
      markerPath(fixture.root),
      JSON.stringify({
        version: 1,
        python: "3.12.16",
        pythonSha256: fixture.pins.python.sha256,
        fasterWhisper: "1.1.1",
        ctranslate2: "4.5.0",
        pyav: PYAV_VERSION,
        platform: "linux-x64",
        wheels: [],
      }),
    );
    const runtime = runtimeFor(fixture);
    expect(runtime.isInstalled()).toBe(false);
    expect(whisperInstalledAt(fixture.root, fixture.platform, fixture.arch)).toBe(false);
    expect(await runtime.ensureInstalled()).toMatchObject({ ok: true });
    expect(runtime.isInstalled()).toBe(true);
  });

  it("treats a stale marker (pinned version changed) as not installed", async () => {
    const fixture = makeFixture();
    const runtime = runtimeFor(fixture);
    expect(await runtime.ensureInstalled()).toMatchObject({ ok: true });
    const marker = JSON.parse(fs.readFileSync(markerPath(fixture.root), "utf8")) as Record<string, unknown>;
    fs.writeFileSync(markerPath(fixture.root), JSON.stringify({ ...marker, fasterWhisper: "0.0.1" }));
    expect(runtime.isInstalled()).toBe(false);
    expect(await runtime.ensureInstalled()).toMatchObject({ ok: true });
    expect(runtime.isInstalled()).toBe(true);
  });

  it("treats a marker from before the PyAV repin as not installed", async () => {
    const fixture = makeFixture();
    const runtime = runtimeFor(fixture);
    expect(await runtime.ensureInstalled()).toMatchObject({ ok: true });
    const marker = JSON.parse(fs.readFileSync(markerPath(fixture.root), "utf8")) as Record<string, unknown>;
    const withoutPyav = { ...marker };
    delete withoutPyav.pyav;
    fs.writeFileSync(markerPath(fixture.root), JSON.stringify(withoutPyav));
    expect(runtime.isInstalled()).toBe(false);
    expect(await runtime.ensureInstalled()).toMatchObject({ ok: true });
    expect(runtime.isInstalled()).toBe(true);
  });

  it("reports the provisioned interpreter only for a real pinned install", () => {
    const root = tempDir();
    expect(provisionedWhisperPython({ root, platform: "linux", arch: "x64" })).toBeNull();
    const python = whisperInterpreterPath(root, "linux");
    fs.mkdirSync(path.dirname(python), { recursive: true });
    fs.writeFileSync(python, "py");
    fs.writeFileSync(
      markerPath(root),
      JSON.stringify({
        version: 1,
        python: "3.12.16",
        pythonSha256: WHISPER_PINS["linux-x64"].python.sha256,
        fasterWhisper: "1.1.1",
        ctranslate2: "4.5.0",
        pyav: PYAV_VERSION,
        platform: "linux-x64",
        wheels: [],
      }),
    );
    expect(provisionedWhisperPython({ root, platform: "linux", arch: "x64" })).toBe(python);
    expect(provisionedWhisperPython({ root, platform: "linux", arch: "arm64" })).toBeNull();
  });

  it("refuses an unsupported computer with a structured reason and no download", async () => {
    const fixture = makeFixture("linux", "arm64");
    const runtime = runtimeFor(fixture, { pins: undefined });
    const result = await runtime.ensureInstalled();
    expect(result).toMatchObject({ ok: false, code: "unsupported" });
    expect(result.ok === false && result.message).toMatch(/not available for this computer/i);
    expect(fixture.fetchCount).toBe(0);
    expect(fs.existsSync(path.join(fixture.root, WHISPER_ENV_DIR))).toBe(false);
  });
});

function tarHeader(name: string, data: Buffer): Buffer {
  const header = headerOnly(name, data.length, "0");
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header, data, Buffer.alloc(pad)]);
}

function headerOnly(name: string, size: number, type: string): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, Math.min(name.length, 100), "utf8");
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header[156] = type.charCodeAt(0);
  header.write("ustar\0", 257);
  header.write("00", 263);
  checksum(header);
  return header;
}

function checksum(header: Buffer): void {
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
}
