/**
 * User-triggered install of the character-voice engine.
 *
 * Python and the pinned packages are staged in a temp directory and renamed
 * into place only after the checksums and a helper startup check succeed.
 * The two generic base models are not downloaded. A person who already has
 * them points the app at that folder. Cancel, a bad checksum, or a lost
 * connection deletes the staging directory. The voices folder is never part of it.
 */

import fs from "node:fs";
import path from "node:path";
import {
  RVC_BASE_MODELS,
  RVC_BASE_MODELS_MANUAL_NOTE,
  RVC_PYTHON,
  type RvcPlatformKey,
  characterDeviceFamily,
  chooseRvcInstall,
  formatByteCount,
  loadHintForDevice,
  readyDeviceLabel,
  rvcPlanBytes,
  type RvcChoice,
  type RvcFilePin,
  type RvcHardware,
  type RvcVariantPin,
} from "../../shared/rvc-release";
import type { CharacterBaseModelCheck, CharacterDevice, CharacterVoicesPanel } from "../../shared/character-voice";
import { extractPythonArchive } from "./rvc-archive";
import { rvcHelperScript } from "./rvc-helper";
import {
  commandEnv,
  DISK_FULL,
  DISK_FULL_COPY,
  detectRvcHardware,
  deviceNote,
  diskFullText,
  downloadExact,
  existingDir,
  fail,
  findProvided,
  freeBytesOn,
  hashText,
  makeRunnable,
  readyDevice,
  replaceDir,
  spawnRvcCommand,
  stagingTmp,
  stopOf,
  type RvcCommand,
} from "./rvc-install-support";
import {
  baseModelsFresh,
  baseModelsNeedRepair,
  hashFile,
  pathsOverlap,
  readInstalledRvc,
  recordBaseFiles,
  rvcPythonRelative,
  writeMarker,
  type InstalledRvc,
  type RvcMarker,
} from "./rvc-installed";

export { extractPythonArchive } from "./rvc-archive";
export { detectRvcHardware, spawnRvcCommand, type RvcCommand } from "./rvc-install-support";

const ATTEMPTS = 3;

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
  /**
   * Called before install/repair/remove mutate the engine tree, so the owner
   * can stop a helper process that is running from that tree. The runtime
   * does not own the helper; chat.ts supplies this hook.
   */
  onBeforeMutate?: () => void | Promise<void>;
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
  private detail = "";
  private baseChecks: CharacterBaseModelCheck[] = [];
  private busy = false;
  private cancelled = false;
  private abort: AbortController | null = null;
  private child: RvcCommand | null = null;
  private pending: Promise<void> = Promise.resolve();
  private readonly pythons: Record<RvcPlatformKey, RvcFilePin>;
  private readonly baseModels: readonly RvcFilePin[];
  private readonly freeBytes: (dir: string) => number | null;
  private readonly onBeforeMutate: (() => void | Promise<void>) | null;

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
    this.onBeforeMutate = options.onBeforeMutate ?? null;
    // Recovery from an interrupted install/repair runs here, once at
    // startup, and again at the start of install/remove — never in view(),
    // which the panel polls and which must stay a pure read.
    this.recoverReplacedInstall();
    this.discardStrandedHoldIfDuplicate();
  }

  view(): RuntimeView {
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
        note: [found.marker.note, drift, repair, fresh ? "" : RVC_BASE_MODELS_MANUAL_NOTE].filter(Boolean).join(" "),
        loadHint: loadHintForDevice(found.marker.device),
        plan: [],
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
        baseChecks: this.baseChecks,
        detail: this.detail,
        failure: this.notice || undefined,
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
    const choice = this.choice();
    if (!choice.ok) return { ok: false, error: choice.reason };
    const existing = readInstalledRvc(this.dir(), this.platform);
    if (mode !== "repair" && existing) return { ok: true };
    // Stop a helper running from the tree before anything below rotates,
    // replaces, or deletes it.
    await this.onBeforeMutate?.();
    this.recoverReplacedInstall();
    this.busy = true;
    this.cancelled = false;
    this.notice = "";
    this.detail = "";
    this.baseChecks = [];
    let release = (): void => undefined;
    this.pending = new Promise((resolve) => {
      release = resolve;
    });
    try {
      const keepModels = mode === "repair" && existing ? await this.rehashBaseModels(this.dir()) : false;
      this.assertFreeSpace(choice);
      let held = "";
      let heldHow: "pinned" | "folder" | undefined;
      if (keepModels && existing) {
        held = await this.holdBaseModels();
        heldHow = existing.marker.baseModels === "folder" ? "folder" : "pinned";
      } else {
        // A repair that died mid-swap can strand the only copy of the base
        // models in the hold directory. Reuse it instead of orphaning it.
        const stranded = await this.takeStrandedHold(existing);
        if (stranded) {
          held = stranded;
          heldHow = existing?.marker.baseModels === "folder" ? "folder" : "pinned";
        }
      }
      try {
        await this.installAll(choice, held, heldHow);
      } catch (err) {
        if (held) await this.restoreHeldBaseModels(held);
        throw err;
      }
      if (held && existing) await this.restoreHeldBaseModels(held, heldHow);
      else if (held) await fs.promises.rm(held, { recursive: true, force: true });
      return { ok: true };
    } catch (err) {
      const stop = stopOf(err);
      this.notice = stop.message;
      this.detail = stop.detail;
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
    // Remove takes every tree the installer can leave behind: the live
    // engine, its staging dir, the replaced-install backup, and any held
    // base models. Leaving the backup or the hold behind would let a later
    // recovery resurrect an engine the person asked to delete.
    const targets = [this.dir(), this.staging(), `${this.dir()}.old`, this.holdPath(), ...this.leftoverSiblings()];
    if (targets.some((target) => pathsOverlap(voices, target))) {
      return { ok: false, error: "The voice engine was not removed because it overlaps the voices folder." };
    }
    await this.onBeforeMutate?.();
    for (const target of targets) {
      await fs.promises.rm(target, { recursive: true, force: true });
    }
    this.notice = "";
    this.detail = "";
    this.baseChecks = [];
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
    this.notice = "";
    this.detail = "";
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

  private async checkBaseModels(folder: string): Promise<{ checks: CharacterBaseModelCheck[]; located: { pin: RvcFilePin; file: string }[] }> {
    const checks: CharacterBaseModelCheck[] = [];
    const located: { pin: RvcFilePin; file: string }[] = [];
    for (const pin of this.baseModels) {
      const file = findProvided(folder, pin.dest);
      if (!file) {
        checks.push({
          label: pin.label,
          dest: pin.dest,
          bytes: pin.bytes,
          status: "missing",
          note: `Not found. Look for ${pin.dest}.`,
        });
        continue;
      }
      let digest = "";
      try {
        digest = await hashFile(file);
      } catch {
        checks.push({
          label: pin.label,
          dest: pin.dest,
          bytes: pin.bytes,
          status: "missing",
          note: `Found ${pin.dest}, but it could not be read.`,
        });
        continue;
      }
      if (digest !== pin.sha256) {
        checks.push({
          label: pin.label,
          dest: pin.dest,
          bytes: pin.bytes,
          status: "mismatch",
          note: `Found ${pin.dest}, but its checksum does not match.`,
        });
        continue;
      }
      located.push({ pin, file });
      checks.push({
        label: pin.label,
        dest: pin.dest,
        bytes: pin.bytes,
        status: "verified",
        note: `Found and checked ${pin.dest}.`,
      });
    }
    return { checks, located };
  }

  private async copyBaseModels(folder: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const existing = readInstalledRvc(this.dir(), this.platform);
    if (!existing) return { ok: false, error: "Set up the voice engine first." };
    const { checks, located } = await this.checkBaseModels(folder);
    this.baseChecks = checks;
    const missing = checks.filter((check) => check.status === "missing");
    const mismatch = checks.filter((check) => check.status === "mismatch");
    if (missing.length > 0 || mismatch.length > 0) {
      const parts: string[] = [];
      if (missing.length > 0) parts.push(`That folder does not contain the pinned base models. Missing: ${missing.map((check) => check.dest).join(", ")}.`);
      if (mismatch.length > 0) parts.push(`Those files do not match the pinned base models: ${mismatch.map((check) => check.dest).join(", ")}.`);
      return { ok: false, error: parts.join(" ") };
    }
    // The copy is 1:1, so the requirement is the pinned size of the files
    // just verified. Like the install check, an unknown answer is not a no.
    const needed = located.reduce((sum, item) => sum + item.pin.bytes, 0);
    const free = this.freeBytes(existingDir(this.dir()));
    if (free != null && free < needed) return { ok: false, error: DISK_FULL_COPY };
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
      const stop = stopOf(err);
      this.detail = stop.detail;
      return { ok: false, error: stop.message };
    }
  }

  private async installAll(choice: RvcChoice, held = "", heldHow?: "pinned" | "folder"): Promise<void> {
    const staging = this.staging();
    await fs.promises.rm(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    let committed = false;
    try {
      this.step("downloading", `Downloading ${choice.variant.torch.label} will follow Python…`, 0, 0);
      await this.downloadPython(staging, choice);
      this.step("installing", "Installing the pinned packages…", 0, 0);
      await this.pipInstall(staging, choice.variant);
      if (held) fs.cpSync(held, path.join(staging, "base-models"), { recursive: true });
      this.step("checking", "Starting the voice engine…", 0, 0);
      const prefer = choice.device === "cpu" ? "cpu" : "auto";
      const started = await this.selfTest(
        path.join(staging, rvcPythonRelative(this.platform)),
        path.join(staging, "base-models", "hubert"),
        path.join(staging, "base-models", "rmvpe.pt"),
        prefer,
      );
      const note = deviceNote(choice.device, started);
      const marker: RvcMarker = {
        version: 1,
        variant: choice.variant.id,
        device: characterDeviceFamily(started),
        pythonSha256: this.pythons[choice.platform].sha256,
        lock: choice.variant.lock,
        lockSha256: hashText(fs.readFileSync(this.lockPath(choice.variant), "utf8")),
        // When held base models were copied into staging, say so in the
        // marker before the swap. If the process dies between the swap and
        // the restore step in install(), the new tree already reports the
        // models it actually contains instead of "missing".
        baseModels: held && heldHow ? heldHow : "missing",
        baseFiles: held ? recordBaseFiles(staging, this.baseModels) : [],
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
      const result = await downloadExact(pin.url, dest, pin.sha256, pin.bytes, this.fetchImpl, this.beginAbort(), (received, total) => {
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
      if (diskFullText(installed.stderr)) throw fail(DISK_FULL, installed.stderr.trim());
      throw fail("The pinned packages did not install. Check the connection and try again. Nothing was installed.", installed.stderr.trim());
    }
  }

  private async selfTest(python: string, hubert: string, rmvpe: string, prefer: string): Promise<string> {
    let text = "";
    let stderr = "";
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
      onStderr: (chunk) => {
        stderr = `${stderr}${chunk}`.slice(-4096);
      },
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
    if (!device) throw fail("The voice engine did not start. Nothing was installed.", stderr.trim());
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

  private holdPath(): string {
    return path.join(this.root, "rvc-base.hold");
  }

  private async holdBaseModels(): Promise<string> {
    const held = this.holdPath();
    await fs.promises.rm(held, { recursive: true, force: true });
    await fs.promises.rename(path.join(this.dir(), "base-models"), held);
    return held;
  }

  /** True when every base-model file inside a held directory still matches its pin. */
  private async rehashHeldDir(held: string): Promise<boolean> {
    for (const pin of this.baseModels) {
      let digest = "";
      try {
        digest = await hashFile(path.join(held, pin.dest));
      } catch {
        return false;
      }
      if (digest !== pin.sha256) return false;
    }
    return this.baseModels.length > 0;
  }

  /**
   * Claim a stranded hold directory for the install about to run. A hold
   * that duplicates a healthy installed tree, or whose files no longer
   * match their pins, is deleted; a valid one is returned so installAll
   * copies it into the new tree instead of leaving it orphaned.
   */
  private async takeStrandedHold(existing: InstalledRvc | null): Promise<string> {
    const held = this.holdPath();
    if (!fs.existsSync(held)) return "";
    if (existing && baseModelsFresh(this.dir(), existing.marker, this.baseModels)) {
      await fs.promises.rm(held, { recursive: true, force: true });
      return "";
    }
    if (await this.rehashHeldDir(held)) return held;
    await fs.promises.rm(held, { recursive: true, force: true });
    return "";
  }

  /** At startup, drop a hold that is only a duplicate of a healthy installed tree. */
  private discardStrandedHoldIfDuplicate(): void {
    const held = this.holdPath();
    if (!fs.existsSync(held)) return;
    const installed = readInstalledRvc(this.dir(), this.platform);
    if (installed && baseModelsFresh(this.dir(), installed.marker, this.baseModels)) {
      fs.rmSync(held, { recursive: true, force: true });
    }
  }

  /** Sibling trees left by an interrupted rotation or repair, including timestamped ones. */
  private leftoverSiblings(): string[] {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.root);
    } catch {
      return [];
    }
    return names
      .filter((name) => name.startsWith("rvc.old-") || name.startsWith("rvc-base.hold-"))
      .map((name) => path.join(this.root, name));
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

  private assertFreeSpace(choice: RvcChoice): void {
    // The plan rows are download (wheel/archive) bytes. Installed trees
    // unpack larger than that, and GPU wheels unpack far larger, so the
    // requirement is sized from the selected variant's plan with a
    // per-variant installed-size factor — never from another variant.
    const factor = choice.variant.id === "cpu" ? 1.5 : 2.5;
    const needed = Math.ceil(rvcPlanBytes(choice.plan) * factor);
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
      baseChecks: patch.baseChecks ?? this.baseChecks,
      detail: patch.detail ?? this.detail,
      failure: patch.failure ?? (this.notice || undefined),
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

  private dir(): string {
    return path.join(this.root, "rvc");
  }

  private staging(): string {
    return path.join(this.root, "rvc.partial");
  }
}
