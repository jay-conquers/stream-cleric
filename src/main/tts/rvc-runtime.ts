/**
 * User-triggered install of the character-voice engine.
 *
 * Python, the pinned packages, and the two generic base models are staged in
 * a temp directory and renamed into place only after the checksums and a
 * helper startup check succeed. Cancel, a bad checksum, or a lost connection
 * deletes that staging directory. The voices folder is never part of it.
 */

import { createHash } from "node:crypto";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { chmodPrivate } from "../../shared/private-mode";
import { safeChildPath } from "../../shared/safe-archive";
import {
  RVC_BASE_MODELS,
  RVC_PYTHON,
  type RvcPlatformKey,
  characterDeviceFamily,
  chooseRvcInstall,
  describeGpuProbe,
  formatByteCount,
  loadHintForDevice,
  readyDeviceLabel,
  rvcPlanBytes,
  type RvcChoice,
  type RvcFilePin,
  type RvcHardware,
  type RvcVariantPin,
} from "../../shared/rvc-release";
import type { CharacterDevice, CharacterRuntimeDownload, CharacterVoicesPanel } from "../../shared/character-voice";
import { rvcHelperScript } from "./rvc-helper";
import {
  baseModelsFresh,
  baseModelsNeedRepair,
  hashFile,
  pathsOverlap,
  readInstalledRvc,
  recordBaseFiles,
  rvcPythonRelative,
  writeMarker,
  type RvcMarker,
} from "./rvc-installed";

const ATTEMPTS = 3;

export interface RvcCommand {
  kill(): void;
  done: Promise<number | null>;
}

export type RvcSpawn = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  hooks: { cwd: string; onStdout: (chunk: string) => void; onStderr: (chunk: string) => void },
) => RvcCommand | null;

export interface RvcRuntimeOptions {
  root: string;
  voicesDir?: () => string;
  preference?: () => CharacterDevice;
  hardware?: RvcHardware | (() => RvcHardware);
  fetchImpl?: typeof fetch;
  spawnImpl?: RvcSpawn;
  lockDir?: string;
  script?: string;
  selfTestMs?: number;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Test pins. Production uses the hashed releases. */
  pythonPins?: Partial<Record<RvcPlatformKey, RvcFilePin>>;
  baseModels?: readonly RvcFilePin[];
  /** Free bytes on the engine volume. Tests inject this. Production uses statfs. */
  freeBytes?: (dir: string) => number | null;
}

type RuntimeView = CharacterVoicesPanel["runtime"];

interface Live {
  phase: RuntimeView["phase"];
  message: string;
  received: number;
  total: number;
}

export class RvcRuntime {
  private readonly root: string;
  private readonly voicesDir: () => string;
  private readonly preference: () => CharacterDevice;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: RvcSpawn;
  private readonly lockDir: string;
  private readonly script: string;
  private readonly selfTestMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private hardwareCache: RvcHardware | null = null;
  private readonly hardwareSource: RvcHardware | (() => RvcHardware) | null;
  private live: Live = { phase: "idle", message: "", received: 0, total: 0 };
  private notice = "";
  private busy = false;
  private cancelled = false;
  private abort: AbortController | null = null;
  private child: RvcCommand | null = null;
  private pending: Promise<void> = Promise.resolve();
  private readonly pythons: Record<RvcPlatformKey, RvcFilePin>;
  private readonly baseModels: readonly RvcFilePin[];
  private readonly freeBytes: (dir: string) => number | null;

  constructor(options: RvcRuntimeOptions) {
    this.root = options.root;
    this.voicesDir = options.voicesDir ?? (() => "");
    this.preference = options.preference ?? (() => "auto");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.spawnImpl = options.spawnImpl ?? spawnRvcCommand;
    this.lockDir = options.lockDir ?? path.join(path.dirname(options.script ?? rvcHelperScript()), "locks");
    this.script = options.script ?? rvcHelperScript();
    this.selfTestMs = options.selfTestMs ?? 120_000;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.hardwareSource = options.hardware ?? null;
    this.pythons = { ...RVC_PYTHON, ...options.pythonPins };
    this.baseModels = options.baseModels ?? RVC_BASE_MODELS;
    this.freeBytes = options.freeBytes ?? freeBytesOn;
  }

  view(): RuntimeView {
    if (this.live.phase === "idle") this.recoverReplacedInstall();
    const choice = this.choice();
    const found = this.live.phase === "idle" ? readInstalledRvc(this.dir(), this.platform) : null;
    if (this.live.phase !== "idle") {
      return this.frame(choice, {
        phase: this.live.phase,
        message: this.live.message,
        received: this.live.received,
        total: this.live.total,
        installed: false,
        baseModels: "missing",
      });
    }
    if (found) {
      const drift = this.lockDrift(found.marker);
      const fresh = baseModelsFresh(this.dir(), found.marker, this.baseModels);
      const repair = baseModelsNeedRepair(this.dir(), found.marker, this.baseModels) ? "The base models need repair." : "";
      return this.frame(choice, {
        phase: "ready",
        message: readyDeviceLabel(found.marker.device),
        device: found.marker.device,
        installed: true,
        baseModels: fresh ? "ready" : "missing",
        note: [found.marker.note, drift, repair].filter(Boolean).join(" "),
        loadHint: loadHintForDevice(found.marker.device),
        plan: fresh ? [] : this.basePlan(),
      });
    }
    if (!choice.ok) {
      return {
        phase: "idle",
        message: this.notice,
        device: "",
        sizeMb: 0,
        unavailable: choice.reason,
        installed: false,
        baseModels: "missing",
        plan: [],
        choices: [],
        note: "",
        received: 0,
        total: 0,
      };
    }
    return this.frame(choice, {
      phase: "idle",
      message: this.notice,
      installed: false,
      baseModels: "missing",
    });
  }

  async install(mode: "download" | "skip" | "repair" = "download"): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.busy) return { ok: false, error: "already" };
    this.recoverReplacedInstall();
    const choice = this.choice();
    if (!choice.ok) return { ok: false, error: choice.reason };
    const existing = readInstalledRvc(this.dir(), this.platform);
    const models = existing ? baseModelsFresh(this.dir(), existing.marker, this.baseModels) : false;
    if (mode !== "repair" && existing && (mode === "skip" || models)) return { ok: true };
    this.busy = true;
    this.cancelled = false;
    this.notice = "";
    let release = (): void => undefined;
    this.pending = new Promise((resolve) => {
      release = resolve;
    });
    try {
      if (mode === "download" && existing && !models) {
        this.assertFreeSpace(rvcPlanBytes(this.basePlan()));
        await this.installBaseModels(this.dir(), "pinned");
        this.live = { phase: "idle", message: "", received: 0, total: 0 };
        return { ok: true };
      }
      const keepModels = mode === "repair" && existing ? await this.rehashBaseModels(this.dir()) : false;
      const downloadModels = mode !== "skip" && !keepModels;
      this.assertFreeSpace(this.planBytes(choice, downloadModels));
      const held = keepModels ? await this.holdBaseModels() : "";
      try {
        await this.installAll(choice, downloadModels, held);
      } catch (err) {
        if (held) await this.restoreHeldBaseModels(held);
        throw err;
      }
      if (held && existing) await this.restoreHeldBaseModels(held, existing.marker.baseModels === "folder" ? "folder" : "pinned");
      return { ok: true };
    } catch (err) {
      const stop = stopOf(err);
      this.notice = stop.message;
      this.live = { phase: "idle", message: "", received: 0, total: 0 };
      return { ok: false, error: stop.message };
    } finally {
      this.busy = false;
      this.abort = null;
      this.child = null;
      release();
    }
  }

  cancel(): void {
    this.cancelled = true;
    this.abort?.abort();
    this.child?.kill();
  }

  async remove(): Promise<{ ok: true } | { ok: false; error: string }> {
    this.cancel();
    await this.pending;
    const voices = this.voicesDir();
    if (pathsOverlap(voices, this.dir()) || pathsOverlap(voices, this.staging())) {
      return { ok: false, error: "The voice engine was not removed because it overlaps the voices folder." };
    }
    await fs.promises.rm(this.staging(), { recursive: true, force: true });
    await fs.promises.rm(this.dir(), { recursive: true, force: true });
    this.notice = "";
    this.live = { phase: "idle", message: "", received: 0, total: 0 };
    return { ok: true };
  }

  /**
   * Copy base models the person already has. Their folder is only read.
   * A checksum miss deletes the copy and leaves their files where they were.
   */
  async acceptBaseModels(folder: string): Promise<{ ok: true } | { ok: false; error: string }> {
    if (this.busy) return { ok: false, error: "already" };
    this.busy = true;
    let release = (): void => undefined;
    this.pending = new Promise((resolve) => {
      release = resolve;
    });
    try {
      return await this.copyBaseModels(folder);
    } finally {
      this.busy = false;
      release();
    }
  }

  private async copyBaseModels(folder: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const existing = readInstalledRvc(this.dir(), this.platform);
    if (!existing) return { ok: false, error: "Set up the voice engine first." };
    const located: { pin: RvcFilePin; file: string }[] = [];
    for (const pin of this.baseModels) {
      const file = findProvided(folder, pin.dest);
      if (!file) return { ok: false, error: "That folder does not contain the pinned base models." };
      let digest = "";
      try {
        digest = await hashFile(file);
      } catch {
        return { ok: false, error: "That folder does not contain the pinned base models." };
      }
      if (digest !== pin.sha256) return { ok: false, error: "Those files do not match the pinned base models." };
      located.push({ pin, file });
    }
    const partial = path.join(this.dir(), "base-models.partial");
    await fs.promises.rm(partial, { recursive: true, force: true });
    try {
      for (const item of located) {
        const dest = path.join(partial, item.pin.dest);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        await fs.promises.copyFile(item.file, dest);
      }
      const finalDir = path.join(this.dir(), "base-models");
      await replaceDir(partial, finalDir);
      writeMarker(this.dir(), {
        ...existing.marker,
        baseModels: "folder",
        baseFiles: recordBaseFiles(this.dir(), this.baseModels),
        note: existing.marker.note,
      });
      return { ok: true };
    } catch (err) {
      await fs.promises.rm(partial, { recursive: true, force: true });
      return { ok: false, error: stopOf(err).message };
    }
  }

  private async installAll(choice: RvcChoice, withBaseModels: boolean, held = ""): Promise<void> {
    const staging = this.staging();
    await fs.promises.rm(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    let committed = false;
    try {
      this.step("downloading", `Downloading ${choice.variant.torch.label} will follow Python…`, 0, 0);
      await this.downloadPython(staging, choice);
      this.step("installing", "Installing the pinned packages…", 0, 0);
      await this.pipInstall(staging, choice.variant);
      if (withBaseModels) await this.installBaseModels(staging, "pinned");
      else if (held) fs.cpSync(held, path.join(staging, "base-models"), { recursive: true });
      this.step("checking", "Starting the voice engine…", 0, 0);
      const started = await this.selfTest(
        path.join(staging, rvcPythonRelative(this.platform)),
        path.join(staging, "base-models", "hubert"),
        path.join(staging, "base-models", "rmvpe.pt"),
        choice.device === "cpu" ? "cpu" : "auto",
      );
      const note = deviceNote(choice.device, started);
      const marker: RvcMarker = {
        version: 1,
        variant: choice.variant.id,
        device: characterDeviceFamily(started),
        pythonSha256: this.pythons[choice.platform].sha256,
        lock: choice.variant.lock,
        lockSha256: hashText(fs.readFileSync(this.lockPath(choice.variant), "utf8")),
        baseModels: withBaseModels ? "pinned" : "missing",
        baseFiles: withBaseModels ? recordBaseFiles(staging, this.baseModels) : [],
        note,
      };
      writeMarker(staging, marker);
      await replaceDir(staging, this.dir());
      committed = true;
      this.live = { phase: "idle", message: "", received: 0, total: 0 };
    } catch (err) {
      if (!committed) await fs.promises.rm(staging, { recursive: true, force: true });
      throw err;
    }
  }

  private async installBaseModels(root: string, how: "pinned" | "folder"): Promise<void> {
    const partial = path.join(root, "base-models.partial");
    await fs.promises.rm(partial, { recursive: true, force: true });
    fs.mkdirSync(partial, { recursive: true });
    try {
      for (const pin of this.baseModels) {
        this.throwIfCancelled();
        const dest = path.join(partial, pin.dest);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        await this.downloadPin(pin, dest);
      }
      await replaceDir(partial, path.join(root, "base-models"));
      const existing = readInstalledRvc(root, this.platform);
      if (existing) writeMarker(root, { ...existing.marker, baseModels: how, baseFiles: recordBaseFiles(root, this.baseModels) });
    } catch (err) {
      await fs.promises.rm(partial, { recursive: true, force: true });
      throw err;
    }
  }

  private async downloadPython(staging: string, choice: RvcChoice): Promise<void> {
    const pin = this.pythons[choice.platform];
    const archive = path.join(staging, "python.tar.gz");
    await this.downloadPin(pin, archive);
    this.step("extracting", "Unpacking Python…", pin.bytes, pin.bytes);
    const extracted = extractPythonArchive(new Uint8Array(fs.readFileSync(archive)), staging);
    await fs.promises.rm(archive, { force: true });
    if (!extracted.ok) throw fail(extracted.error);
    const bin = path.join(staging, rvcPythonRelative(this.platform));
    if (!fs.existsSync(bin)) throw fail("The Python archive did not contain the interpreter. Nothing was installed.");
    if (this.platform !== "win32") makeRunnable(path.join(staging, "python", "bin"));
  }

  private async downloadPin(pin: RvcFilePin, dest: string): Promise<void> {
    let last = fail("Could not download the voice engine. Check the connection and try again.");
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      this.throwIfCancelled();
      this.step("downloading", attempt === 1 ? `Downloading ${pin.label}…` : `Trying the ${pin.label} download again…`, 0, pin.bytes);
      const result = await downloadExact(pin.url, dest, pin.sha256, this.fetchImpl, this.beginAbort(), (received, total) => {
        this.step("downloading", this.live.message, received, total || pin.bytes);
      });
      if (result.ok) return;
      last = fail(result.message);
      if (result.code === "cancel") throw last;
      await fs.promises.rm(dest, { force: true });
      await fs.promises.rm(`${dest}.partial`, { force: true });
    }
    throw last;
  }

  private async pipInstall(staging: string, variant: RvcVariantPin): Promise<void> {
    const python = path.join(staging, rvcPythonRelative(this.platform));
    const lock = this.lockPath(variant);
    if (!fs.existsSync(lock)) throw fail("The voice engine package list is missing. Nothing was installed.");
    const version = await this.run(python, ["-I", "-m", "pip", "--version"], staging);
    if (version.code !== 0) {
      const ensured = await this.run(python, ["-I", "-m", "ensurepip", "--upgrade"], staging);
      if (ensured.code !== 0) throw fail("The Python install did not include pip. Nothing was installed.");
    }
    const installed = await this.run(python, ["-I", "-m", "pip", "install", "--require-hashes", "--no-cache-dir", "--disable-pip-version-check", "--no-warn-script-location", "-r", lock], staging);
    if (this.cancelled) throw fail("The install was cancelled. Nothing was installed.");
    if (installed.code !== 0) {
      if (diskFullText(installed.stderr)) throw fail(DISK_FULL);
      throw fail("The pinned packages did not install. Check the connection and try again. Nothing was installed.");
    }
  }

  private async selfTest(python: string, hubert: string, rmvpe: string, prefer: string): Promise<string> {
    let text = "";
    let notify: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => {
      notify = resolve;
    });
    const voices = this.voicesDir();
    const voiceRoot = voices && fs.existsSync(voices) ? voices : stagingTmp(this.staging());
    const child = this.spawnImpl(python, [
      this.script,
      "--parent-pid",
      String(process.pid),
      "--device",
      prefer,
      "--voices",
      voiceRoot,
      "--tmp",
      stagingTmp(this.staging()),
      "--hubert",
      hubert,
      "--rmvpe",
      rmvpe,
    ], commandEnv({
      HF_HUB_OFFLINE: "1",
      TRANSFORMERS_OFFLINE: "1",
      HF_HUB_DISABLE_TELEMETRY: "1",
      HF_DATASETS_OFFLINE: "1",
      PYTORCH_ENABLE_MPS_FALLBACK: "1",
    }), {
      cwd: this.staging(),
      onStdout: (chunk) => {
        text += chunk;
        if (text.includes("\n")) notify();
      },
      onStderr: () => undefined,
    });
    if (!child) throw fail("The voice engine did not start. Nothing was installed.");
    this.child = child;
    const timer = setTimeout(notify, this.selfTestMs);
    if (!text.includes("\n")) await Promise.race([arrived, child.done.then(() => undefined)]);
    clearTimeout(timer);
    if (this.cancelled) {
      child.kill();
      throw fail("The install was cancelled. Nothing was installed.");
    }
    const line = text.split("\n")[0] ?? "";
    const device = readyDevice(line);
    child.kill();
    if (!device) throw fail("The voice engine did not start. Nothing was installed.");
    return device;
  }

  private async run(command: string, args: string[], cwd: string): Promise<{ code: number | null; stderr: string }> {
    this.throwIfCancelled();
    let stderr = "";
    const child = this.spawnImpl(command, args, commandEnv(), {
      cwd,
      onStdout: () => undefined,
      onStderr: (chunk) => {
        stderr = `${stderr}${chunk}`.slice(-8192);
      },
    });
    if (!child) return { code: null, stderr };
    this.child = child;
    const code = await child.done;
    this.child = null;
    return { code, stderr };
  }

  /** True when every installed base-model file still matches its pinned sha256. */
  private async rehashBaseModels(root: string): Promise<boolean> {
    for (const pin of this.baseModels) {
      let digest = "";
      try {
        digest = await hashFile(path.join(root, "base-models", pin.dest));
      } catch {
        return false;
      }
      if (digest !== pin.sha256) return false;
    }
    return this.baseModels.length > 0;
  }

  private async holdBaseModels(): Promise<string> {
    const held = path.join(this.root, "rvc-base.hold");
    await fs.promises.rm(held, { recursive: true, force: true });
    await fs.promises.rename(path.join(this.dir(), "base-models"), held);
    return held;
  }

  private async restoreHeldBaseModels(held: string, how?: "pinned" | "folder"): Promise<void> {
    const destRoot = fs.existsSync(this.dir()) ? this.dir() : fs.existsSync(`${this.dir()}.old`) ? `${this.dir()}.old` : "";
    if (!destRoot || !fs.existsSync(held)) return;
    await replaceDir(held, path.join(destRoot, "base-models"));
    if (!how) return;
    const installed = readInstalledRvc(destRoot, this.platform);
    if (!installed) return;
    writeMarker(destRoot, {
      ...installed.marker,
      baseModels: how,
      baseFiles: recordBaseFiles(destRoot, this.baseModels),
    });
  }

  private planBytes(choice: RvcChoice, downloadModels: boolean): number {
    const total = rvcPlanBytes(choice.plan);
    if (downloadModels) return total;
    return Math.max(0, total - this.baseModels.reduce((sum, pin) => sum + pin.bytes, 0));
  }

  private assertFreeSpace(bytes: number): void {
    const needed = Math.ceil(bytes * 1.5);
    const free = this.freeBytes(existingDir(this.dir()));
    if (free == null || free >= needed) return;
    throw fail(`Not enough free space for the voice engine. It needs ${formatByteCount(needed)} and ${formatByteCount(Math.max(0, Math.floor(free)))} are free. Nothing was installed.`);
  }

  private recoverReplacedInstall(): void {
    const dest = this.dir();
    const backup = `${dest}.old`;
    const current = readInstalledRvc(dest, this.platform);
    if (!current && !fs.existsSync(dest) && readInstalledRvc(backup, this.platform)) {
      try {
        fs.renameSync(backup, dest);
      } catch {
        return;
      }
      return;
    }
    if (current && fs.existsSync(backup)) fs.rmSync(backup, { recursive: true, force: true });
  }

  private choice(): RvcChoice | { ok: false; reason: string } {
    return chooseRvcInstall(this.hardware(), this.preference());
  }

  private hardware(): RvcHardware {
    if (this.hardwareCache) return this.hardwareCache;
    const source = this.hardwareSource;
    this.hardwareCache = typeof source === "function" ? source() : source ?? detectRvcHardware(this.platform, this.arch);
    return this.hardwareCache;
  }

  private lockPath(variant: RvcVariantPin): string {
    if (!/^[a-z0-9.-]+$/.test(variant.lock)) return "";
    return path.join(this.lockDir, variant.lock);
  }

  private lockDrift(marker: RvcMarker): string {
    try {
      const digest = hashText(fs.readFileSync(path.join(this.lockDir, marker.lock), "utf8"));
      if (digest === marker.lockSha256) return "";
    } catch {
      return "The package list for this engine is missing.";
    }
    return "The engine pins changed. Repair installs the current ones.";
  }

  private frame(choice: RvcChoice | { ok: false; reason: string }, patch: Partial<RuntimeView> & { phase: RuntimeView["phase"]; message: string }): RuntimeView {
    const plan = patch.plan ?? (choice.ok ? choice.plan : []);
    const bytes = rvcPlanBytes(plan);
    return {
      phase: patch.phase,
      message: patch.message,
      device: patch.device ?? (choice.ok ? choice.device : ""),
      sizeMb: bytes > 0 ? Math.round(bytes / 1_000_000) : 0,
      unavailable: "",
      installed: patch.installed ?? false,
      baseModels: patch.baseModels ?? "missing",
      plan,
      received: patch.received ?? 0,
      total: patch.total ?? 0,
      note: patch.note ?? (choice.ok ? choice.note : ""),
      loadHint: patch.loadHint ?? (choice.ok ? choice.loadHint : ""),
      choices: choice.ok ? choice.choices : [],
    };
  }

  private step(phase: Live["phase"], message: string, received: number, total: number): void {
    this.live = { phase, message, received, total };
  }

  private beginAbort(): AbortSignal {
    this.abort = new AbortController();
    return this.abort.signal;
  }

  private throwIfCancelled(): void {
    if (this.cancelled) throw fail("The install was cancelled. Nothing was installed.");
  }

  private basePlan(): CharacterRuntimeDownload[] {
    return this.baseModels.map((pin) => ({ label: pin.label, source: pin.url, bytes: pin.bytes }));
  }

  private dir(): string {
    return path.join(this.root, "rvc");
  }

  private staging(): string {
    return path.join(this.root, "rvc.partial");
  }
}

export function extractPythonArchive(bytes: Uint8Array, destDir: string): { ok: true } | { ok: false; error: string } {
  let raw: Buffer;
  try {
    raw = gunzipSync(bytes);
  } catch {
    return { ok: false, error: "The Python archive could not be read. Nothing was installed." };
  }
  const planned: { dest: string; bytes: Uint8Array; link: string }[] = [];
  let offset = 0;
  let longName = "";
  while (offset + 512 <= raw.length) {
    const header = raw.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((byte) => byte === 0)) break;
    const size = parseOctal(header.subarray(124, 136));
    if (size == null || size > raw.length) return { ok: false, error: "The Python archive could not be read. Nothing was installed." };
    const type = header[156] ?? 0;
    const prefix = tarText(header.subarray(345, 500));
    const name = longName || (prefix ? `${prefix}/${tarText(header.subarray(0, 100))}` : tarText(header.subarray(0, 100)));
    longName = "";
    const data = raw.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (type === 76) {
      longName = new TextDecoder().decode(data).replace(/\0+$/, "");
      continue;
    }
    if (type === 53 || !name) continue;
    const dest = safeChildPath(destDir, name);
    if (!dest) return { ok: false, error: "The Python archive contains a path that leaves the destination." };
    if (type === 50) {
      const link = tarText(header.subarray(157, 257));
      if (!archiveLinkOk(name, link)) return { ok: false, error: "The Python archive contains a link that leaves the destination." };
      planned.push({ dest, bytes: new Uint8Array(), link });
      continue;
    }
    if (type !== 0 && type !== 48) continue;
    planned.push({ dest, bytes: data, link: "" });
  }
  fs.mkdirSync(destDir, { recursive: true });
  try {
    for (const file of planned) {
      fs.mkdirSync(path.dirname(file.dest), { recursive: true });
      if (file.link) fs.symlinkSync(file.link, file.dest);
      else fs.writeFileSync(file.dest, file.bytes);
    }
  } catch {
    fs.rmSync(destDir, { recursive: true, force: true });
    return { ok: false, error: "The Python archive could not be unpacked. Nothing was installed." };
  }
  return { ok: true };
}

export function detectRvcHardware(platform: NodeJS.Platform = process.platform, arch: string = process.arch): RvcHardware {
  const facts = describeGpuProbe(queryNvidia(), readKfdNodes());
  return { platform, arch, ...facts };
}

export function spawnRvcCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  hooks: { cwd: string; onStdout: (chunk: string) => void; onStderr: (chunk: string) => void },
): RvcCommand | null {
  let child: ChildProcess;
  try {
    child = spawn(command, args, {
      cwd: hooks.cwd,
      env,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
  child.stdout?.on("data", (chunk: Buffer) => hooks.onStdout(chunk.toString("utf8")));
  child.stderr?.on("data", (chunk: Buffer) => hooks.onStderr(chunk.toString("utf8")));
  const done = new Promise<number | null>((resolve) => {
    child.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "ENOSPC") hooks.onStderr("ENOSPC\n");
    resolve(null);
  });
    child.on("close", (code) => resolve(code));
  });
  return {
    done,
    kill() {
      const pid = child.pid;
      if (pid && process.platform !== "win32") {
        try {
          process.kill(-pid, "SIGKILL");
          return;
        } catch {
          // The process was not a group leader, or it has already exited.
        }
      }
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    },
  };
}

function tarText(bytes: Uint8Array): string {
  const end = bytes.indexOf(0);
  const slice = end >= 0 ? bytes.subarray(0, end) : bytes;
  return new TextDecoder().decode(slice).trim();
}

function parseOctal(bytes: Uint8Array): number | null {
  const text = tarText(bytes).replace(/\s/g, "");
  if (!text || !/^[0-7]+$/.test(text)) return null;
  const value = parseInt(text, 8);
  return Number.isFinite(value) ? value : null;
}

function archiveLinkOk(entryName: string, target: string): boolean {
  if (!target || target.includes("\0")) return false;
  const raw = target.replace(/\\/g, "/");
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return false;
  const dir = path.posix.dirname(entryName.replace(/\\/g, "/"));
  const resolved = path.posix.normalize(path.posix.join(dir, raw));
  return resolved.length > 0 && resolved !== ".." && !resolved.startsWith("../");
}

async function downloadExact(
  url: string,
  dest: string,
  expected: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  onProgress: (received: number, total: number) => void,
): Promise<{ ok: true } | { ok: false; code: "offline" | "checksum" | "cancel" | "disk"; message: string }> {
  const partial = `${dest}.partial`;
  await fs.promises.rm(partial, { force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let handle: fs.promises.FileHandle | null = null;
  try {
    const response = await fetchImpl(url, { signal });
    if (!response.ok || !response.body) return { ok: false, code: "offline", message: OFFLINE };
    const total = Number(response.headers.get("content-length") || 0);
    handle = await fs.promises.open(partial, "w", 0o600);
    const hash = createHash("sha256");
    const reader = response.body.getReader();
    let received = 0;
    for (;;) {
      if (signal.aborted) return { ok: false, code: "cancel", message: CANCELLED };
      const step = await reader.read();
      if (step.done) break;
      hash.update(step.value);
      await handle.write(step.value);
      received += step.value.length;
      onProgress(received, total);
    }
    await handle.close();
    handle = null;
    chmodPrivate(partial, 0o600);
    if (hash.digest("hex") !== expected) {
      await fs.promises.rm(partial, { force: true });
      return { ok: false, code: "checksum", message: CHECKSUM };
    }
    await fs.promises.rename(partial, dest);
    return { ok: true };
  } catch (err) {
    if (handle) await handle.close().catch(() => undefined);
    await fs.promises.rm(partial, { force: true });
    if (signal.aborted || (err instanceof Error && err.name === "AbortError")) return { ok: false, code: "cancel", message: CANCELLED };
    const code = typeof err === "object" && err && "code" in err ? String(err.code) : "";
    if (code === "ENOSPC") return { ok: false, code: "disk", message: DISK_FULL };
    return { ok: false, code: "offline", message: OFFLINE };
  }
}

async function replaceDir(staging: string, dest: string): Promise<void> {
  const backup = `${dest}.old`;
  await fs.promises.rm(backup, { recursive: true, force: true });
  if (fs.existsSync(dest)) await fs.promises.rename(dest, backup);
  try {
    await fs.promises.rename(staging, dest);
  } catch (err) {
    if (fs.existsSync(backup) && !fs.existsSync(dest)) await fs.promises.rename(backup, dest).catch(() => undefined);
    throw err;
  }
  await fs.promises.rm(backup, { recursive: true, force: true });
}

function findProvided(folder: string, dest: string): string | null {
  const base = path.basename(dest);
  const rels = [dest];
  if (dest.startsWith("hubert/")) rels.push(`hubert_base/${base}`);
  if (base === "rmvpe.pt") rels.push("rmvpe/rmvpe.pt");
  rels.push(base);
  const root = path.resolve(folder);
  for (const rel of rels) {
    const full = path.resolve(root, rel);
    const fromRoot = path.relative(root, full);
    if (fromRoot.startsWith("..") || path.isAbsolute(fromRoot)) continue;
    try {
      const stat = fs.lstatSync(full);
      if (!stat.isFile()) continue;
      return full;
    } catch {
      // The next layout is tried.
    }
  }
  return null;
}

function makeRunnable(bin: string): void {
  let names: string[] = [];
  try {
    names = fs.readdirSync(bin);
  } catch {
    return;
  }
  for (const name of names) {
    const full = path.join(bin, name);
    try {
      if (fs.lstatSync(full).isSymbolicLink()) continue;
      fs.chmodSync(full, 0o755);
    } catch {
      // A file that cannot be marked executable fails the startup check later.
    }
  }
}

function readyDevice(line: string): string | null {
  try {
    const msg = JSON.parse(line) as { event?: unknown; proto?: unknown; device?: unknown };
    if (msg.event !== "ready" || msg.proto !== 1 || typeof msg.device !== "string") return null;
    return msg.device;
  } catch {
    return null;
  }
}

function deviceNote(asked: string, reported: string): string {
  const got = characterDeviceFamily(reported);
  if (asked === got) return "";
  if (asked === "cuda") return "NVIDIA was selected, but the engine is running on CPU.";
  if (asked === "rocm") return "AMD was selected, but the engine is running on CPU.";
  if (asked === "mps") return "The Apple GPU was not available, so the engine is running on CPU.";
  return "";
}

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function stagingTmp(staging: string): string {
  const dir = path.join(staging, "tmp");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function commandEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PYTHONNOUSERSITE: "1", PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1", ...extra };
  for (const key of ["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LANG", "LC_ALL", "SSL_CERT_FILE", "SSL_CERT_DIR", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function queryNvidia(): string | null {
  const result = spawnSync("nvidia-smi", ["--query-gpu=compute_cap,name", "--format=csv,noheader"], {
    timeout: 1500,
    windowsHide: true,
    encoding: "utf8",
  });
  if (result.status !== 0 || typeof result.stdout !== "string") return null;
  return result.stdout;
}

function readKfdNodes(): string[] {
  const root = "/sys/class/kfd/kfd/topology/nodes";
  let names: string[] = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const nodes: string[] = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    try {
      nodes.push(fs.readFileSync(path.join(root, name, "properties"), "utf8"));
    } catch {
      // A node without a properties file is ignored.
    }
  }
  return nodes;
}

const DISK_FULL = "The disk is full. Nothing was installed.";
const OFFLINE = "Could not download the voice engine. Check the connection and try again. Nothing was installed.";
const CHECKSUM = "The download did not match the pinned checksum. Nothing was installed.";
const CANCELLED = "The install was cancelled. Nothing was installed.";

class InstallStop extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstallStop";
  }
}

function fail(message: string): InstallStop {
  return new InstallStop(message);
}

function diskFullText(stderr: string): boolean {
  return stderr.includes("ENOSPC") || /no space left on device/i.test(stderr);
}

function existingDir(dir: string): string {
  let probe = dir;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  return probe;
}

function freeBytesOn(dir: string): number | null {
  try {
    const stat = fs.statfsSync(dir);
    if (!Number.isFinite(stat.bavail) || !Number.isFinite(stat.bsize) || stat.bsize <= 0) return null;
    return stat.bavail * stat.bsize;
  } catch {
    return null;
  }
}

function stopOf(err: unknown): InstallStop {
  if (err instanceof InstallStop) return err;
  const code = typeof err === "object" && err && "code" in err ? String(err.code) : "";
  if (code === "ENOSPC") return fail(DISK_FULL);
  return fail("The voice engine could not be installed. Nothing was installed.");
}
