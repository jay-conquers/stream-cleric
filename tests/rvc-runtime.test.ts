import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RvcHelper, type RvcSession } from "../src/main/tts/rvc-helper";
import { rvcPythonRelative } from "../src/main/tts/rvc-installed";
import { extractPythonArchive, RvcRuntime, type RvcCommand, type RvcSpawn } from "../src/main/tts/rvc-runtime";
import { DISK_FULL_COPY, downloadExact } from "../src/main/tts/rvc-install-support";
import { TtsView } from "../src/renderer/components/TtsView";
import {
  RVC_BASE_MODEL_LICENSE_TODO,
  RVC_BASE_MODELS,
  RVC_CPU_LOAD_HINT,
  RVC_CUDA_MIN_CAPABILITY,
  RVC_GPU_LOAD_HINT,
  RVC_PYTHON,
  RVC_ROCM72_GFX,
  RVC_TRITON_SHA256,
  RVC_VARIANTS,
  chooseRvcInstall,
  describeGpuProbe,
  gfxNameFromKfd,
  formatByteCount,
  type RvcFilePin,
  type RvcHardware,
} from "../src/shared/rvc-release";
import { characterSetupBlocker } from "../src/shared/character-voice";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel } from "../src/shared/tts";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("character voice runtime choice", () => {
  it("picks CPU, NVIDIA, AMD, and Apple, and explains an unsupported computer", () => {
    expect(chooseRvcInstall(hw("linux", "x64", false, false), "auto").ok && chooseRvcInstall(hw("linux", "x64", false, false), "auto")).toMatchObject({
      ok: true,
      variant: { id: "cpu" },
      device: "cpu",
    });
    expect(chooseRvcInstall(hw("linux", "x64", true, true), "auto")).toMatchObject({ ok: true, variant: { id: "cu128" }, device: "cuda" });
    const linuxCpu = chooseRvcInstall(hw("linux", "x64", false, false), "auto");
    expect(linuxCpu.ok && linuxCpu).toMatchObject({ ok: true, variant: { id: "cpu" }, device: "cpu" });
    if (linuxCpu.ok) expect(linuxCpu.plan.some((row) => /huggingface\.co/i.test(row.source))).toBe(false);
    expect(chooseRvcInstall(hw("linux", "x64", false, true), "auto")).toMatchObject({ ok: true, variant: { id: "rocm" }, device: "rocm" });
    expect(chooseRvcInstall(hw("win32", "x64", true, false), "auto")).toMatchObject({ ok: true, variant: { id: "cu128" }, device: "cuda", loadHint: RVC_GPU_LOAD_HINT });
    expect(chooseRvcInstall(hw("win32", "x64", false, true), "auto")).toMatchObject({ ok: true, variant: { id: "cpu" }, device: "cpu" });
    expect(chooseRvcInstall(hw("darwin", "arm64", false, false), "auto")).toMatchObject({ ok: true, variant: { id: "cpu" }, device: "mps" });
    expect(chooseRvcInstall(hw("darwin", "arm64", false, false), "cpu")).toMatchObject({ ok: true, device: "cpu" });
    const windowsAmd = chooseRvcInstall(hw("win32", "x64", false, true), "rocm");
    expect(windowsAmd.ok).toBe(true);
    if (windowsAmd.ok) {
      expect(windowsAmd.variant.id).toBe("cpu");
      expect(windowsAmd.note).toMatch(/Linux only/);
    }
    const intelMac = chooseRvcInstall(hw("darwin", "x64", false, false), "auto");
    expect(intelMac.ok).toBe(false);
    if (!intelMac.ok) expect(intelMac.reason).toMatch(/Apple Silicon/);
    const armLinux = chooseRvcInstall(hw("linux", "arm64", false, false), "auto");
    expect(armLinux.ok).toBe(false);
    if (!armLinux.ok) expect(armLinux.reason).toMatch(/x86/);
  });

  it("keeps the license check and the pinned hashes in the lock files", () => {
    expect(RVC_BASE_MODEL_LICENSE_TODO).toMatch(/#2506/);
    expect(RVC_BASE_MODEL_LICENSE_TODO).toMatch(/manual folder only/);
    expect(fs.readFileSync("docs/design/character-voices.md", "utf8")).toMatch(/## Release checklist[\s\S]*#2506/);
    for (const [platform, table] of Object.entries(RVC_VARIANTS)) {
      for (const pin of Object.values(table)) {
        if (!pin) continue;
        const text = fs.readFileSync(path.join("helper/rvc/locks", pin.lock), "utf8");
        expect(text, pin.lock).toContain(pin.torch.sha256);
        expect(text, pin.lock).not.toMatch(/parselmouth|fairseq|torchcrepe|pyworld|gradio/);
        expect(platform.length).toBeGreaterThan(0);
      }
    }
    expect(fs.readFileSync("helper/rvc/locks/lock-linux-x64-rocm.txt", "utf8")).toContain(RVC_TRITON_SHA256);
    expect(RVC_PYTHON["linux-x64"].bytes).toBe(31012386);
    expect(RVC_BASE_MODELS.map((pin) => pin.bytes)).toEqual([1492, 225, 189206711, 181184272]);
    expect([...RVC_ROCM72_GFX]).toEqual(["gfx1201", "gfx1200", "gfx1100", "gfx1101", "gfx1030"]);
    expect(RVC_CUDA_MIN_CAPABILITY).toBe(7.5);
    expect(gfxNameFromKfd(120001)).toBe("gfx1201");
    expect(gfxNameFromKfd(100306)).toBe("gfx1036");
    expect(gfxNameFromKfd(0)).toBeNull();
  });

  it("reads fake KFD and nvidia-smi output before choosing an engine", () => {
    const igpu = kfdNode({ cores: 0, simd: 4, gfx: 100306 });
    const dgpu = kfdNode({ cores: 0, simd: 256, gfx: 120001 });
    const cpu = kfdNode({ cores: 16, simd: 0, gfx: 0 });
    const both = describeGpuProbe(null, [cpu, igpu, dgpu]);
    expect(both).toMatchObject({ nvidia: false, amd: true, gpuNote: "" });
    expect(chooseRvcInstall(box(both), "auto")).toMatchObject({ ok: true, variant: { id: "rocm" }, device: "rocm" });

    const onlyIntegrated = describeGpuProbe(null, [cpu, igpu]);
    expect(onlyIntegrated.amd).toBe(false);
    const integratedChoice = chooseRvcInstall(box(onlyIntegrated), "auto");
    expect(integratedChoice).toMatchObject({ ok: true, variant: { id: "cpu" }, device: "cpu" });
    if (integratedChoice.ok) expect(integratedChoice.note).toMatch(/integrated/);

    const unsupportedAmd = describeGpuProbe(null, [kfdNode({ cores: 0, simd: 64, gfx: 110002 })]);
    const unsupportedAmdChoice = chooseRvcInstall(box(unsupportedAmd), "auto");
    expect(unsupportedAmdChoice).toMatchObject({ ok: true, variant: { id: "cpu" } });
    if (unsupportedAmdChoice.ok) expect(unsupportedAmdChoice.note).toMatch(/not supported/);

    const oldNvidia = describeGpuProbe("6.1, NVIDIA GeForce GTX 1080\n", []);
    const oldChoice = chooseRvcInstall(box(oldNvidia), "auto");
    expect(oldChoice).toMatchObject({ ok: true, variant: { id: "cpu" }, device: "cpu" });
    if (oldChoice.ok) expect(oldChoice.note).toMatch(/older/);

    const turing = describeGpuProbe("7.5, NVIDIA GeForce RTX 2080\n8.9, NVIDIA GeForce RTX 4090\n", [igpu]);
    expect(turing.nvidia).toBe(true);
    expect(chooseRvcInstall(box(turing), "auto")).toMatchObject({ ok: true, variant: { id: "cu128" }, device: "cuda", loadHint: RVC_GPU_LOAD_HINT });

    const manual = chooseRvcInstall(box(oldNvidia), "cuda");
    expect(manual).toMatchObject({ ok: true, variant: { id: "cu128" }, device: "cuda" });
    if (manual.ok) expect(manual.note).toMatch(/download is large/);
  });
});

describe("character voice runtime install", () => {
  it("stages a checked download, starts the helper with that Python, and can be removed", async () => {
    const fixture = makeFixture();
    const voices = path.join(fixture.root, "voices");
    fs.mkdirSync(voices);
    fs.writeFileSync(path.join(voices, "Narrator.pth"), "voice");
    const runtime = runtimeFor(fixture, voices);
    const result = await runtime.install("download");
    expect(result).toEqual({ ok: true });
    expect(runtime.view()).toMatchObject({ phase: "ready", installed: true, baseModels: "missing", device: "cpu" });
    expect(runtime.view().note).toMatch(/does not download the base models/);
    expect(fs.readFileSync(path.join(fixture.root, "rvc", "python", "bin", "python3"), "utf8")).toBe("py");
    expect(fs.existsSync(path.join(fixture.root, "rvc", "base-models", "hubert", "model.bin"))).toBe(false);
    expect(fs.existsSync(path.join(fixture.root, "rvc.partial"))).toBe(false);
    expect(fixture.commands.some((command) => command.includes("python3") && command.includes("pip"))).toBe(true);
    expect(fixture.commands.some((command) => command.includes("helper.py"))).toBe(true);
    const removed = await runtime.remove();
    expect(removed).toEqual({ ok: true });
    expect(fs.existsSync(path.join(fixture.root, "rvc"))).toBe(false);
    expect(fs.readFileSync(path.join(voices, "Narrator.pth"), "utf8")).toBe("voice");
  });

  it("finishes an NVIDIA install on CPU when that engine does not start", async () => {
    const fixture = makeFixture();
    const archive = gzipSync(Buffer.concat([
      tarHeader("python/python.exe", Buffer.from("py")),
    ]));
    const python = { ...fixture.python, sha256: sha256(archive), bytes: archive.length };
    fs.writeFileSync(path.join(fixture.root, "lock-win-x64-cu128.txt"), "# test lock\n");
    const runtime = new RvcRuntime({
      ...optionsFor(fixture, path.join(fixture.root, "voices")),
      platform: "win32",
      arch: "x64",
      hardware: hw("win32", "x64", true, false),
      preference: () => "cuda",
      pythonPins: { "win-x64": python },
      fetchImpl: (async (url: string) => {
        if (String(url).includes("python")) return new Response(new Uint8Array(archive));
        return new Response(new Uint8Array(fixture.weights));
      }) as typeof fetch,
    });
    expect(await runtime.install("download")).toEqual({ ok: true });
    expect(runtime.view()).toMatchObject({ installed: true, device: "cpu" });
    expect(runtime.view().note).toMatch(/NVIDIA was selected/);
  });

  it("rejects a bad checksum and an offline download without leaving a partial install", async () => {
    const bad = makeFixture();
    bad.fetch = async () => new Response(Uint8Array.from([1, 2, 3]));
    const checksum = runtimeFor(bad, path.join(bad.root, "voices"));
    const mismatch = await checksum.install("download");
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error).toMatch(/pinned checksum/);
    expect(fs.existsSync(path.join(bad.root, "rvc"))).toBe(false);
    expect(fs.existsSync(path.join(bad.root, "rvc.partial"))).toBe(false);

    const offline = makeFixture();
    offline.fetch = async () => {
      throw new Error("offline");
    };
    const disconnected = runtimeFor(offline, path.join(offline.root, "voices"));
    const lost = await disconnected.install("download");
    expect(lost.ok).toBe(false);
    if (!lost.ok) expect(lost.error).toMatch(/connection/);
    expect(fs.existsSync(path.join(offline.root, "rvc.partial"))).toBe(false);
  });

  it("cancels an in-progress download and leaves nothing behind", async () => {
    const fixture = makeFixture();
    fixture.fetch = ((url: string, init?: RequestInit) => {
      if (String(url).includes("python")) {
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            const abort = () => controller.error(Object.assign(new Error("aborted"), { name: "AbortError" }));
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort);
          },
        })));
      }
      return Promise.resolve(new Response(new Uint8Array(fixture.weights)));
    }) as typeof fetch;
    const runtime = runtimeFor(fixture, path.join(fixture.root, "voices"));
    const running = runtime.install("download");
    await new Promise((resolve) => setTimeout(resolve, 20));
    runtime.cancel();
    const result = await running;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/cancelled/);
    expect(fs.existsSync(path.join(fixture.root, "rvc"))).toBe(false);
    expect(fs.existsSync(path.join(fixture.root, "rvc.partial"))).toBe(false);
  });

  it("copies base models the person already has and does not delete that folder", async () => {
    const fixture = makeFixture();
    const runtime = runtimeFor(fixture, path.join(fixture.root, "voices"));
    expect(await runtime.install("skip")).toEqual({ ok: true });
    expect(runtime.view().baseModels).toBe("missing");
    const folder = path.join(fixture.root, "already");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "model.bin"), fixture.weights);
    const accepted = await runtime.acceptBaseModels(folder);
    expect(accepted).toEqual({ ok: true });
    expect(runtime.view().baseModels).toBe("ready");
    expect(fs.readFileSync(path.join(folder, "model.bin")).equals(fixture.weights)).toBe(true);
    fs.writeFileSync(path.join(folder, "model.bin"), Buffer.from("nope"));
    const refused = await runtime.acceptBaseModels(folder);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatch(/do not match/);
    expect(fs.readFileSync(path.join(fixture.root, "rvc", "base-models", "hubert", "model.bin")).equals(fixture.weights)).toBe(true);
  });

  it("refuses to copy base models when the engine volume is short on space", async () => {
    const fixture = makeFixture();
    let free: number | null = 5_000_000_000;
    const runtime = new RvcRuntime({
      ...optionsFor(fixture, path.join(fixture.root, "voices")),
      freeBytes: () => free,
    });
    expect(await runtime.install("skip")).toEqual({ ok: true });
    const folder = path.join(fixture.root, "already");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "model.bin"), fixture.weights);
    // One byte short of the models' pinned size: nothing may be copied.
    free = fixture.base.bytes - 1;
    expect(await runtime.acceptBaseModels(folder)).toEqual({ ok: false, error: DISK_FULL_COPY });
    expect(fs.existsSync(path.join(fixture.root, "rvc", "base-models.partial"))).toBe(false);
    expect(fs.existsSync(path.join(fixture.root, "rvc", "base-models"))).toBe(false);
    expect(runtime.view().baseModels).toBe("missing");
    // An unknown free-space answer must not block the copy.
    free = null;
    expect(await runtime.acceptBaseModels(folder)).toEqual({ ok: true });
    expect(runtime.view().baseModels).toBe("ready");
  });

  it("refuses to remove the engine when that would touch the voices folder", async () => {
    const fixture = makeFixture();
    const runtime = new RvcRuntime({
      ...optionsFor(fixture, path.join(fixture.root, "rvc")),
    });
    expect(await runtime.install("skip")).toEqual({ ok: true });
    fs.writeFileSync(path.join(fixture.root, "rvc", "Narrator.pth"), "voice");
    const removed = await runtime.remove();
    expect(removed.ok).toBe(false);
    expect(fs.readFileSync(path.join(fixture.root, "rvc", "Narrator.pth"), "utf8")).toBe("voice");
  });

  it("refuses to remove the engine when the voices folder is a symlink into it", async () => {
    const fixture = makeFixture();
    const engine = path.join(fixture.root, "rvc");
    const link = path.join(fixture.root, "voices-link");
    const runtime = new RvcRuntime({ ...optionsFor(fixture, link) });
    expect(await runtime.install("skip")).toEqual({ ok: true });
    fs.symlinkSync(engine, link, process.platform === "win32" ? "junction" : "dir");
    const removed = await runtime.remove();
    expect(removed.ok).toBe(false);
    expect(fs.existsSync(path.join(engine, "installed.json"))).toBe(true);
  });

  it("stops before downloading when free space is short", async () => {
    const fixture = makeFixture();
    let fetched = 0;
    const runtime = new RvcRuntime({
      ...optionsFor(fixture, path.join(fixture.root, "voices")),
      freeBytes: () => 0,
      fetchImpl: (async (url: string) => {
        fetched += 1;
        return fixture.fetch(url);
      }) as typeof fetch,
    });
    const result = await runtime.install("download");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/Not enough free space/);
      expect(result.error).toMatch(/0 bytes are free/);
    }
    expect(fetched).toBe(0);
    expect(fs.existsSync(path.join(fixture.root, "rvc"))).toBe(false);
  });

  it("says the disk is full when pip runs out of space", async () => {
    const fixture = makeFixture();
    const runtime = new RvcRuntime({
      ...optionsFor(fixture, path.join(fixture.root, "voices")),
      spawnImpl: (_command, args, _env, hooks) => {
        if (args.includes("install")) hooks.onStderr("ERROR: No space left on device\n");
        if (args.includes("helper.py")) hooks.onStdout('{"event":"ready","proto":1,"python":"3.12.16","torch":"0","devices":["cpu"],"device":"cpu"}\n');
        return { done: Promise.resolve(args.includes("install") ? 1 : 0), kill() { return undefined; } };
      },
    });
    const result = await runtime.install("skip");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/disk is full/);
      expect(result.error).not.toMatch(/connection/);
    }
    expect(fs.existsSync(path.join(fixture.root, "rvc"))).toBe(false);
  });

  it("restores an engine left in rvc.old at startup, and view() never does the surgery", async () => {
    const fixture = makeFixture();
    const voices = path.join(fixture.root, "voices");
    const runtime = runtimeFor(fixture, voices);
    expect(await runtime.install("skip")).toEqual({ ok: true });
    const engine = path.join(fixture.root, "rvc");
    const backup = path.join(fixture.root, "rvc.old");
    fs.cpSync(engine, backup, { recursive: true });
    // view() is a pure read: it leaves the leftover backup exactly as found.
    expect(runtime.view().installed).toBe(true);
    expect(fs.existsSync(backup)).toBe(true);
    fs.rmSync(backup, { recursive: true, force: true });
    fs.renameSync(engine, backup);
    // The interrupted tree is still not installed as far as view() can say,
    // and view() does not rename it back.
    expect(runtime.view().installed).toBe(false);
    expect(fs.existsSync(backup)).toBe(true);
    expect(fs.existsSync(engine)).toBe(false);
    // Construction (service startup) performs the recovery instead.
    const restarted = runtimeFor(fixture, voices);
    expect(restarted.view().installed).toBe(true);
    expect(fs.existsSync(path.join(engine, "installed.json"))).toBe(true);
    expect(fs.existsSync(backup)).toBe(false);
    // A leftover backup next to a healthy engine is also cleaned at startup.
    fs.cpSync(engine, backup, { recursive: true });
    const restartedAgain = runtimeFor(fixture, voices);
    expect(restartedAgain.view().installed).toBe(true);
    expect(fs.existsSync(backup)).toBe(false);
  });

  it("remove sweeps the backup and held base models, and view() stays not-installed", async () => {
    const fixture = makeFixture();
    const runtime = runtimeFor(fixture, path.join(fixture.root, "voices"));
    expect(await runtime.install("skip")).toEqual({ ok: true });
    const engine = path.join(fixture.root, "rvc");
    const backup = path.join(fixture.root, "rvc.old");
    const backupStamped = path.join(fixture.root, "rvc.old-12345");
    const hold = path.join(fixture.root, "rvc-base.hold");
    const holdStamped = path.join(fixture.root, "rvc-base.hold-12345");
    for (const dir of [backup, backupStamped, hold, holdStamped]) {
      fs.cpSync(engine, dir, { recursive: true });
    }
    const removed = await runtime.remove();
    expect(removed).toEqual({ ok: true });
    for (const dir of [engine, backup, backupStamped, hold, holdStamped]) {
      expect(fs.existsSync(dir)).toBe(false);
    }
    expect(runtime.view().installed).toBe(false);
  });

  it("closes the helper through the hook before install and remove mutate the tree", async () => {
    const fixture = makeFixture();
    const engine = path.join(fixture.root, "rvc");
    const staging = path.join(fixture.root, "rvc.partial");
    const seen: string[] = [];
    const runtime = new RvcRuntime({
      ...optionsFor(fixture, path.join(fixture.root, "voices")),
      onBeforeMutate: () => {
        seen.push(fs.existsSync(engine) ? "close:with-engine" : "close:no-engine");
        expect(fs.existsSync(staging)).toBe(false);
      },
    });
    expect(await runtime.install("skip")).toEqual({ ok: true });
    expect(seen).toEqual(["close:no-engine"]);
    expect(await runtime.remove()).toEqual({ ok: true });
    expect(seen).toEqual(["close:no-engine", "close:with-engine"]);
  });

  it("recovers a stranded rvc-base.hold on the next install without downloading the models", async () => {
    const fixture = makeFixture();
    const runtime = runtimeFor(fixture, path.join(fixture.root, "voices"));
    expect(await runtime.install("skip")).toEqual({ ok: true });
    const folder = path.join(fixture.root, "already");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "model.bin"), fixture.weights);
    expect(await runtime.acceptBaseModels(folder)).toEqual({ ok: true });
    expect(runtime.view().baseModels).toBe("ready");
    // Simulate a repair dying after the base models were held aside and
    // the engine tree was lost: the hold is the only copy left.
    const engine = path.join(fixture.root, "rvc");
    const hold = path.join(fixture.root, "rvc-base.hold");
    fs.renameSync(path.join(engine, "base-models"), hold);
    fs.rmSync(engine, { recursive: true, force: true });
    const restarted = runtimeFor(fixture, path.join(fixture.root, "voices"));
    expect(restarted.view().installed).toBe(false);
    expect(await restarted.install("download")).toEqual({ ok: true });
    const recovered = path.join(engine, "base-models", "hubert", "model.bin");
    expect(fs.readFileSync(recovered).equals(fixture.weights)).toBe(true);
    expect(restarted.view().baseModels).toBe("ready");
    expect(fs.existsSync(hold)).toBe(false);
  });

  it("sizes the free-space check from the selected GPU plan, not the CPU plan", async () => {
    const fixture = makeFixture();
    fs.writeFileSync(path.join(fixture.root, "lock-linux-x64-cu128.txt"), "# test lock\n");
    let fetched = 0;
    let free = Number.POSITIVE_INFINITY;
    const gpuRuntime = new RvcRuntime({
      ...optionsFor(fixture, path.join(fixture.root, "voices")),
      hardware: hw("linux", "x64", true, false),
      freeBytes: () => free,
      fetchImpl: (async (url: string) => {
        fetched += 1;
        return fixture.fetch(url);
      }) as typeof fetch,
    });
    const gpuPlanBytes = (gpuRuntime.view().plan ?? []).reduce((sum, row) => sum + row.bytes, 0);
    const cpuPlanBytes = (runtimeFor(fixture, path.join(fixture.root, "voices")).view().plan ?? []).reduce((sum, row) => sum + row.bytes, 0);
    expect(gpuPlanBytes).toBeGreaterThan(cpuPlanBytes);
    // More than the old 1.5x download-bytes requirement for this plan,
    // less than the installed-size requirement for a GPU tree.
    free = Math.ceil(gpuPlanBytes * 2);
    const result = await gpuRuntime.install("download");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/Not enough free space/);
    expect(fetched).toBe(0);
    expect(fs.existsSync(path.join(fixture.root, "rvc"))).toBe(false);
  });

  it("asks for repair when a base model changes and re-hashes it", async () => {
    const fixture = makeFixture();
    let modelFetches = 0;
    const runtime = new RvcRuntime({
      ...optionsFor(fixture, path.join(fixture.root, "voices")),
      fetchImpl: (async (url: string) => {
        if (String(url).includes("hubert")) modelFetches += 1;
        return fixture.fetch(url);
      }) as typeof fetch,
    });
    expect(await runtime.install("download")).toEqual({ ok: true });
    expect(runtime.view().baseModels).toBe("missing");
    const folder = path.join(fixture.root, "already");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "model.bin"), fixture.weights);
    expect(await runtime.acceptBaseModels(folder)).toEqual({ ok: true });
    expect(modelFetches).toBe(0);
    expect(runtime.view().baseModels).toBe("ready");
    const file = path.join(fixture.root, "rvc", "base-models", "hubert", "model.bin");
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(file, later, later);
    expect(runtime.view().baseModels).toBe("missing");
    expect(runtime.view().note).toMatch(/need repair/);
    modelFetches = 0;
    expect(await runtime.install("repair")).toEqual({ ok: true });
    expect(modelFetches).toBe(0);
    expect(fs.readFileSync(file).equals(fixture.weights)).toBe(true);
    expect(runtime.view().baseModels).toBe("ready");
    expect(runtime.view().note ?? "").not.toMatch(/need repair/);
    fs.writeFileSync(file, Buffer.alloc(fixture.weights.length, 7));
    expect(runtime.view().note).toMatch(/need repair/);
    expect(await runtime.install("repair")).toEqual({ ok: true });
    expect(modelFetches).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
    expect(runtime.view().baseModels).toBe("missing");
  });

  it("unpacks a contained link and refuses one that leaves the archive", () => {
    const root = tempDir();
    const kept = extractPythonArchive(gzipSync(Buffer.concat([
      tarHeader("python/bin/python3.12", Buffer.from("py")),
      tarLink("python/bin/python3", "python3.12"),
      tarLink("python/share/alias", "../bin/python3.12"),
    ])), path.join(root, "ok"));
    expect(kept).toEqual({ ok: true });
    const linked = (file: string) => fs.readlinkSync(file).replace(/\\/g, "/");
    expect(linked(path.join(root, "ok", "python", "bin", "python3"))).toBe("python3.12");
    expect(linked(path.join(root, "ok", "python", "share", "alias"))).toBe("../bin/python3.12");
    const escaped = extractPythonArchive(gzipSync(tarLink("python/bin/escape", "../../../outside")), path.join(root, "no"));
    expect(escaped.ok).toBe(false);
    expect(fs.existsSync(path.join(root, "no"))).toBe(false);
    expect(fs.existsSync(path.join(root, "outside"))).toBe(false);
  });
});

describe("pinned download", () => {
  it("aborts as soon as the body exceeds the pinned size and leaves no file behind", async () => {
    const root = tempDir();
    const dest = path.join(root, "python.tar.gz");
    const body = Buffer.from("weights");
    const fetchImpl = (async () => new Response(new Uint8Array(body))) as typeof fetch;
    const result = await downloadExact(
      "https://example.test/python.tar.gz",
      dest,
      sha256(body),
      body.length - 1,
      fetchImpl,
      new AbortController().signal,
      () => undefined,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("size");
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(`${dest}.partial`)).toBe(false);
  });
});

describe("base model checklist and setup states", () => {
  it("reports all four pinned files as verified, missing, or hash-mismatched", async () => {
    const pins = baseFixturePins();
    const fixture = makeFixture();
    const runtime = new RvcRuntime({
      ...optionsFor(fixture, path.join(fixture.root, "voices")),
      baseModels: pins.map((item) => item.pin),
    });
    expect(await runtime.install("skip")).toEqual({ ok: true });

    const all = path.join(fixture.root, "all");
    writeBaseModels(all, pins);
    expect(await runtime.acceptBaseModels(all)).toEqual({ ok: true });
    expect(runtime.view().baseChecks?.map((check) => check.status)).toEqual(["verified", "verified", "verified", "verified"]);

    const broken = path.join(fixture.root, "broken");
    writeBaseModels(broken, pins, { missing: pins[1]?.pin.dest, wrong: pins[3]?.pin.dest });
    const refused = await runtime.acceptBaseModels(broken);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error).toContain(pins[1]?.pin.dest);
      expect(refused.error).toContain(pins[3]?.pin.dest);
      expect(refused.error).toMatch(/do not match/);
    }
    const checks = runtime.view().baseChecks ?? [];
    expect(checks.find((check) => check.dest === pins[1]?.pin.dest)?.status).toBe("missing");
    expect(checks.find((check) => check.dest === pins[3]?.pin.dest)?.status).toBe("mismatch");
    expect(checks.filter((check) => check.status === "verified")).toHaveLength(2);
    expect(checks.find((check) => check.dest === pins[1]?.pin.dest)?.note).toMatch(/Not found/);
    expect(checks.find((check) => check.dest === pins[3]?.pin.dest)?.note).toMatch(/checksum does not match/);

    const panel = speechPanel(runtime.view());
    panel.characters.folder = broken;
    const html = renderToStaticMarkup(createElement(TtsView, { panel }));
    expect(html).toContain('data-testid="character-base-model-checks"');
    expect(html).toContain('data-status="verified"');
    expect(html).toContain('data-status="missing"');
    expect(html).toContain('data-status="mismatch"');
    expect(html).toContain("hash mismatch");
    expect(html).toContain(pins[3]?.pin.dest ?? "");
  });

  it("surfaces received and total bytes from the runtime while downloading", async () => {
    const fixture = makeFixture();
    let push: (chunk: Uint8Array) => void = () => undefined;
    fixture.fetch = ((url: string, init?: RequestInit) => {
      if (String(url).includes("python")) {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            push = (chunk) => controller.enqueue(chunk);
            const abort = () => controller.error(Object.assign(new Error("aborted"), { name: "AbortError" }));
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort);
          },
        });
        return Promise.resolve(new Response(body, { headers: { "content-length": String(fixture.python.bytes) } }));
      }
      return Promise.resolve(new Response(new Uint8Array(fixture.weights)));
    }) as typeof fetch;
    const runtime = runtimeFor(fixture, path.join(fixture.root, "voices"));
    const running = runtime.install("download");
    await waitFor(() => runtime.view().phase === "downloading", "the download stage");
    const half = fixture.archive.subarray(0, Math.max(1, Math.floor(fixture.archive.length / 2)));
    push(half);
    await waitFor(() => (runtime.view().received ?? 0) === half.length, "byte progress");
    const view = runtime.view();
    expect(view.received).toBe(half.length);
    expect(view.total).toBe(fixture.python.bytes);

    const panel = speechPanel(view);
    const html = renderToStaticMarkup(createElement(TtsView, { panel }));
    expect(html).toContain('data-testid="character-runtime-progress"');
    expect(html).toContain('data-testid="character-runtime-progress-text"');
    const percent = Math.round((half.length / fixture.python.bytes) * 100);
    expect(html).toContain(`${percent}%`);
    expect(html).toContain(`${formatByteCount(half.length)} of ${formatByteCount(fixture.python.bytes)}`);

    runtime.cancel();
    const result = await running;
    expect(result.ok).toBe(false);
  });

  it("renders an install failure and its exception detail in the card", () => {
    const panel = speechPanel({
      phase: "idle",
      message: "The pinned packages did not install. Check the connection and try again. Nothing was installed.",
      failure: "The pinned packages did not install. Check the connection and try again. Nothing was installed.",
      device: "cpu",
      sizeMb: 1,
      installed: false,
      baseModels: "missing",
      plan: [{ label: "Python 3.12.16", source: "https://example.test/python.tar.gz", bytes: 12 }],
      loadHint: RVC_CPU_LOAD_HINT,
      detail: "ModuleNotFoundError: No module named 'configs'",
    });
    panel.characters.lastNote = "That character voice could not be read.";
    panel.characters.lastDetail = "ModuleNotFoundError: No module named 'configs'";
    const html = renderToStaticMarkup(createElement(TtsView, { panel }));
    expect(html).toContain('data-testid="character-runtime-failure"');
    expect(html).toContain("The engine is not installed. The installer starts over");
    expect(html).toContain('data-testid="character-error-details"');
    expect(html).toContain('data-testid="character-note-details"');
    expect(html).toContain("ModuleNotFoundError: No module named &#x27;configs&#x27;");
  });

  it("names the real blocker beside the disabled voice control", () => {
    expect(characterSetupBlocker(undefined)).toBe("Set up character voices to use this.");
    expect(characterSetupBlocker({ phase: "idle" })).toMatch(/Waiting on the voice engine/);
    expect(characterSetupBlocker({ phase: "ready", installed: true, baseModels: "missing" })).toMatch(/Waiting on base models/);
    expect(characterSetupBlocker({ phase: "downloading", installed: true, baseModels: "ready" })).toMatch(/install to finish/);
    expect(characterSetupBlocker({ phase: "ready", installed: true, baseModels: "ready" })).toBe("");

    const engineMissing = speechPanel({ phase: "idle", message: "", device: "", sizeMb: 0 });
    const engineHtml = renderToStaticMarkup(createElement(TtsView, { panel: engineMissing }));
    expect(engineHtml).toContain('data-testid="character-setup-hint"');
    expect(engineHtml).toContain("Waiting on the voice engine");

    const baseMissing = speechPanel({
      phase: "ready",
      message: "Ready — running on CPU.",
      device: "cpu",
      sizeMb: 0,
      installed: true,
      baseModels: "missing",
    });
    const baseHtml = renderToStaticMarkup(createElement(TtsView, { panel: baseMissing }));
    expect(baseHtml).toContain("Waiting on base models");
    expect(baseHtml).toMatch(/data-state="done" data-testid="character-step-engine"/);
    expect(baseHtml).toMatch(/data-state="current" data-testid="character-step-base-models"/);

    const ready = speechPanel({
      phase: "ready",
      message: "Ready — running on CPU.",
      device: "cpu",
      sizeMb: 0,
      installed: true,
      baseModels: "ready",
      choices: [{ id: "auto", label: "This computer" }, { id: "cpu", label: "CPU" }],
    });
    const readyHtml = renderToStaticMarkup(createElement(TtsView, { panel: ready }));
    expect(readyHtml).not.toContain('data-testid="character-setup-hint"');
    expect(readyHtml).toContain('data-testid="character-step-hear"');
  });
});

describe("character voice runtime card", () => {
  it("shows the download confirmation and hides setup on an unsupported computer", () => {
    const panel = speechPanel({
      phase: "idle",
      message: "",
      device: "cpu",
      sizeMb: 1,
      unavailable: "",
      installed: false,
      baseModels: "missing",
      plan: [{ label: "Python 3.12.16", source: "https://example.test/python.tar.gz", bytes: 12 }],
      loadHint: RVC_CPU_LOAD_HINT,
      choices: [{ id: "auto", label: "This computer" }, { id: "cpu", label: "CPU" }],
    });
    const html = renderToStaticMarkup(createElement(TtsView, { panel }));
    expect(html).toContain('data-testid="character-runtime-setup"');
    expect(html).toContain("Download and install");
    expect(html).toContain("I already have the base models");
    expect(html).toContain("12 bytes");
    expect(html).toContain("https://example.test/python.tar.gz");
    expect(html).toContain(RVC_CPU_LOAD_HINT);
    expect(html).not.toContain("Hear it");
    const ready = speechPanel({
      phase: "ready",
      message: "Ready — running on CPU.",
      device: "cpu",
      sizeMb: 1,
      installed: true,
      baseModels: "ready",
      loadHint: RVC_CPU_LOAD_HINT,
      plan: [],
    });
    ready.characters.voices = [{ id: "Narrator", label: "Narrator", status: "needs-setup", note: "Needs setup" }];
    const using = renderToStaticMarkup(createElement(TtsView, { panel: ready }));
    expect(using).toContain("None (plain voice)");
    expect(using).toContain(">Narrator<");
    expect(using).toContain("Hear it");
    expect(using).toContain('data-testid="character-pitch"');
    expect(using).toContain("Add character voice");
    expect(using).toContain("Rescan");
    expect(using).toContain("having the right to use every voice you load");
    expect(using).toContain(RVC_CPU_LOAD_HINT);
    expect(using).toContain("a lot of CPU");
    const gpu = speechPanel({
      phase: "ready",
      message: "Ready — running on an NVIDIA GPU.",
      device: "cuda",
      sizeMb: 1,
      installed: true,
      baseModels: "ready",
      loadHint: RVC_GPU_LOAD_HINT,
      plan: [],
    });
    const gpuHtml = renderToStaticMarkup(createElement(TtsView, { panel: gpu }));
    expect(gpuHtml).toContain(RVC_GPU_LOAD_HINT);
    expect(gpuHtml).not.toContain("a lot of CPU");
    const section = using.slice(using.indexOf('data-testid="character-voices"'));
    expect(section).not.toContain('class="banner"');
    const voices = html.slice(html.indexOf('data-testid="character-voices"'));
    expect(voices).not.toContain('class="banner"');
    const blocked = renderToStaticMarkup(createElement(TtsView, {
      panel: speechPanel({ phase: "idle", message: "", device: "", sizeMb: 0, unavailable: "Character voices need an Apple Silicon Mac.", installed: false, plan: [] }),
    }));
    expect(blocked).toContain("Apple Silicon");
    expect(blocked).not.toContain('data-testid="character-runtime-setup"');
  });
});

describe("installed character voice python", () => {
  it("launches the helper with the installed interpreter and base models", async () => {
    const root = tempDir();
    const python = path.join(root, rvcPythonRelative(process.platform));
    fs.mkdirSync(path.dirname(python), { recursive: true });
    fs.writeFileSync(python, "py");
    fs.mkdirSync(path.join(root, "base-models", "hubert"), { recursive: true });
    fs.writeFileSync(path.join(root, "base-models", "rmvpe.pt"), "pitch");
    fs.writeFileSync(path.join(root, "installed.json"), JSON.stringify({
      version: 1,
      variant: "cpu",
      device: "cpu",
      pythonSha256: "a".repeat(64),
      lock: cpuLockName(process.platform),
      lockSha256: "b".repeat(64),
      baseModels: "missing",
      note: "",
    }));
    const voices = path.join(root, "voices");
    const model = path.join(voices, "Narrator.pth");
    fs.mkdirSync(voices);
    fs.writeFileSync(model, "voice");
    let command = "";
    let hubert = "";
    let rmvpe = "";
    const helper = new RvcHelper({
      engineRoot: root,
      voicesDir: () => voices,
      tmpDir: () => root,
      open: (cmd, args) => {
        command = cmd;
        hubert = args[args.indexOf("--hubert") + 1] ?? "";
        rmvpe = args[args.indexOf("--rmvpe") + 1] ?? "";
        return readySession();
      },
    });
    await helper.inspect(model, "", 1000);
    expect(command).toBe(python);
    expect(hubert).toBe(path.join(root, "base-models", "hubert"));
    expect(rmvpe).toBe(path.join(root, "base-models", "rmvpe.pt"));
    helper.close();
  });

  it("finds the engine when wired the way production wires it (audit H1)", async () => {
    // Production (src/main/stages/chat.ts) builds the helper from the Electron
    // user-data dir. RvcRuntime gets that dir's "tts" folder as its root and
    // installs the engine into "rvc" under it, so installed.json and python/
    // live directly under <userData>/tts/rvc. Lay a fake install out exactly
    // that way, then construct the helper with the same path expression
    // production uses (userData -> "tts" -> "rvc"). The pre-fix wiring passed
    // the "tts" parent as the root, readInstalledRvc found no marker there,
    // and the helper fell back to system python3 — this test fails on that.
    const userData = tempDir();
    const engineRoot = path.join(userData, "tts", "rvc");
    const python = path.join(engineRoot, rvcPythonRelative(process.platform));
    fs.mkdirSync(path.dirname(python), { recursive: true });
    fs.writeFileSync(python, "py");
    fs.mkdirSync(path.join(engineRoot, "base-models", "hubert"), { recursive: true });
    fs.writeFileSync(path.join(engineRoot, "base-models", "rmvpe.pt"), "pitch");
    fs.writeFileSync(path.join(engineRoot, "installed.json"), JSON.stringify({
      version: 1,
      variant: "cpu",
      device: "cpu",
      pythonSha256: "a".repeat(64),
      lock: cpuLockName(process.platform),
      lockSha256: "b".repeat(64),
      baseModels: "missing",
      note: "",
    }));
    const voices = path.join(userData, "voices");
    const model = path.join(voices, "Narrator.pth");
    fs.mkdirSync(voices);
    fs.writeFileSync(model, "voice");
    let command = "";
    let hubert = "";
    let rmvpe = "";
    const helper = new RvcHelper({
      engineRoot: path.join(userData, "tts", "rvc"),
      voicesDir: () => voices,
      tmpDir: () => userData,
      open: (cmd, args) => {
        command = cmd;
        hubert = args[args.indexOf("--hubert") + 1] ?? "";
        rmvpe = args[args.indexOf("--rmvpe") + 1] ?? "";
        return readySession();
      },
    });
    await helper.inspect(model, "", 1000);
    expect(command).toBe(python);
    expect(hubert).toBe(path.join(engineRoot, "base-models", "hubert"));
    expect(rmvpe).toBe(path.join(engineRoot, "base-models", "rmvpe.pt"));
    helper.close();
    // Pin the production call site to the same expression, so the wiring
    // cannot drift back to the parent folder while this test stays green.
    const chatSource = fs.readFileSync(path.join("src", "main", "stages", "chat.ts"), "utf8");
    expect(chatSource).toContain('engineRoot: path.join(electronUserDataDir(), "tts", "rvc")');
  });
});

function cpuLockName(platform: NodeJS.Platform): string {
  if (platform === "win32") return "lock-win-x64-cpu.txt";
  if (platform === "darwin") return "lock-mac-arm64-cpu.txt";
  return "lock-linux-x64-cpu.txt";
}

function hw(platform: NodeJS.Platform, arch: string, nvidia: boolean, amd: boolean): RvcHardware {
  return { platform, arch, nvidia, amd };
}

function box(facts: { nvidia: boolean; amd: boolean; gpuNote: string }): RvcHardware {
  return { platform: "linux", arch: "x64", ...facts };
}

function kfdNode(node: { cores: number; simd: number; gfx: number }): string {
  return `cpu_cores_count ${node.cores}\nsimd_count ${node.simd}\ngfx_target_version ${node.gfx}\n`;
}

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-rvc-runtime-"));
  dirs.push(dir);
  return dir;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

interface Fixture {
  root: string;
  archive: Buffer;
  weights: Buffer;
  python: RvcFilePin;
  base: RvcFilePin;
  fetch: typeof fetch;
  commands: string[];
  spawn: RvcSpawn;
}

function baseFixturePins(): { pin: RvcFilePin; bytes: Buffer }[] {
  return RVC_BASE_MODELS.map((pin, index) => {
    const bytes = Buffer.from(`base model fixture ${index} ${pin.dest}`);
    return { pin: { ...pin, bytes: bytes.length, sha256: sha256(bytes) }, bytes };
  });
}

function writeBaseModels(
  folder: string,
  pins: readonly { pin: RvcFilePin; bytes: Buffer }[],
  options: { missing?: string; wrong?: string } = {},
): void {
  fs.mkdirSync(folder, { recursive: true });
  for (const item of pins) {
    if (item.pin.dest === options.missing) continue;
    const dest = path.join(folder, item.pin.dest.split("/").join(path.sep));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, item.pin.dest === options.wrong ? Buffer.from("not the pinned bytes") : item.bytes);
  }
}

/**
 * Async I/O (the download stream) drives this, so a fake timer would not
 * advance it. Poll on a condition with a generous bound instead of a tight
 * wall-clock deadline; CI load must not turn a slow chunk into a failure.
 * Same intent as the fake-timer fix for #379 in PR #393.
 */
const ASYNC_WAIT_MS = 30_000;

async function waitFor(check: () => boolean, label: string, deadlineMs = ASYNC_WAIT_MS): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > deadlineMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function makeFixture(): Fixture {
  const root = tempDir();
  const archive = gzipSync(Buffer.concat([
    tarHeader("python/bin/python3", Buffer.from("py")),
  ]));
  const weights = Buffer.from("weights");
  const python: RvcFilePin = {
    label: "Python",
    url: "https://example.test/python.tar.gz",
    sha256: sha256(archive),
    bytes: archive.length,
    dest: "",
  };
  const base: RvcFilePin = {
    label: "HuBERT weights",
    url: "https://example.test/hubert",
    sha256: sha256(weights),
    bytes: weights.length,
    dest: "hubert/model.bin",
  };
  const commands: string[] = [];
  const spawn: RvcSpawn = (command, args, _env, hooks) => {
    commands.push([command, ...args].join(" "));
    if (args.includes("helper.py")) hooks.onStdout('{"event":"ready","proto":1,"python":"3.12.16","torch":"0","devices":["cpu"],"device":"cpu"}\n');
    const done = Promise.resolve(0);
    return { done, kill() { return undefined; } } satisfies RvcCommand;
  };
  const fixture: Fixture = {
    root,
    archive,
    weights,
    python,
    base,
    commands,
    spawn,
    fetch: (async (url: string) => {
      if (String(url).includes("python")) return new Response(new Uint8Array(archive));
      return new Response(new Uint8Array(weights));
    }) as typeof fetch,
  };
  fs.writeFileSync(path.join(root, "lock-linux-x64-cpu.txt"), "# test lock\n");
  return fixture;
}

function optionsFor(fixture: Fixture, voices: string) {
  return {
    root: fixture.root,
    voicesDir: () => voices,
    hardware: hw("linux", "x64", false, false),
    platform: "linux" as const,
    arch: "x64",
    fetchImpl: fixture.fetch,
    spawnImpl: fixture.spawn,
    lockDir: fixture.root,
    script: "helper.py",
    pythonPins: { "linux-x64": fixture.python },
    baseModels: [fixture.base],
    selfTestMs: 1000,
  };
}

function runtimeFor(fixture: Fixture, voices: string): RvcRuntime {
  return new RvcRuntime(optionsFor(fixture, voices));
}

function speechPanel(runtime: TtsPanel["characters"]["runtime"]): TtsPanel {
  return {
    baseUrl: "http://127.0.0.1:17761",
    ok: true,
    error: "",
    state: null,
    shortcuts: { enabled: false, supported: true, detail: "" },
    mode: "builtin",
    builtin: DEFAULT_BUILTIN_TTS,
    speakers: [],
    library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
    catalog: [],
    characters: { folder: "/voices", runtime, voices: [], lastNote: "" },
  };
}

function readySession(): RvcSession {
  const lines = [JSON.stringify({ event: "ready", proto: 1, python: "3.12.16", torch: "0", devices: ["cpu"], device: "cpu" })];
  return {
    pid: null,
    logs: [],
    exited: false,
    write() { return undefined; },
    read() {
      return Promise.resolve(lines.shift() ?? null);
    },
    close() { return undefined; },
  };
}

function tarHeader(name: string, data: Buffer): Buffer {
  const header = headerOnly(name, data.length, "0");
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header, data, Buffer.alloc(pad)]);
}

function tarLink(name: string, target: string): Buffer {
  const header = headerOnly(name, 0, "2");
  header.write(target, 157, Math.min(target.length, 100), "utf8");
  checksum(header);
  return header;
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
