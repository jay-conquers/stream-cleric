/**
 * Provisioning of the whisper Python environment, and the model-presence check.
 *
 * At setup time the app downloads a pinned CPython standalone archive and the
 * pinned faster-whisper / CTranslate2 wheel set, verifies every sha256, unpacks
 * the interpreter, installs the wheels from the local directory only, and
 * swaps the finished tree into `<userData>/whisper/env/`. The marker
 * (`installed.json`) records the pinned versions; a missing or stale marker is
 * treated as not installed and re-provisioned, never spawned blindly. Every
 * failure is a structured code (unsupported / offline / checksum / install)
 * with a plain-language message.
 *
 * The model weights are resolved at setup time too (`--fetch-model`). Job time
 * is offline: `whisperModelPresent` answers from the local cache layout and the
 * runner refuses to start a transcribe step without it.
 *
 * This module imports no Electron, so a later headless seam can reuse it.
 */

import fs from "node:fs";
import path from "node:path";
import { electronUserDataDir } from "../../shared/paths";
import { chmodPrivate } from "../../shared/private-mode";
import { jsonObject, parseJsonOrNull } from "../../shared/record";
import {
  CTRANSLATE2_VERSION,
  FASTER_WHISPER_VERSION,
  isWhisperModel,
  PYAV_VERSION,
  WHISPER_PINS,
  WHISPER_PYTHON_VERSION,
  type WhisperFilePin,
  type WhisperModelName,
  type WhisperPlatformKey,
  type WhisperPlatformPins,
  whisperPlatformKey,
  whisperReleaseAsset,
  whisperUnsupportedReason,
} from "../../shared/whisper-release";
import { patchCtranslate2ExecStack } from "./whisper-execstack";
import { WHISPER_PYTHON_DIR, whisperPythonRelative } from "./whisper-paths";
import { extractPythonArchive } from "../tts/rvc-archive";
import {
  commandEnv,
  downloadExact,
  makeRunnable,
  replaceDir,
  spawnRvcCommand,
  type RvcCommand,
} from "../tts/rvc-install-support";

/** Directory under `<userData>` that holds the environment and the models. */
export function whisperRuntimeRoot(): string {
  return path.join(electronUserDataDir(), "whisper");
}

/** The environment tree inside the install root. Models live beside it. */
export const WHISPER_ENV_DIR = "env";
export const WHISPER_INSTALL_MARKER = "installed.json";

/** The interpreter inside the environment tree. Layout lives in `whisper-paths`. */
export { whisperPythonRelative } from "./whisper-paths";

export function whisperInterpreterPath(root: string, platform: NodeJS.Platform = process.platform): string {
  return path.join(root, WHISPER_ENV_DIR, whisperPythonRelative(platform));
}

export interface WhisperMarker {
  version: 1;
  python: string;
  pythonSha256: string;
  fasterWhisper: string;
  ctranslate2: string;
  /** PyAV pin. A marker without it predates the #464 repin and is stale. */
  pyav: string;
  platform: WhisperPlatformKey;
  wheels: string[];
}

export type WhisperInstallCode = "unsupported" | "offline" | "checksum" | "install";

export interface WhisperInstallFailure {
  ok: false;
  code: WhisperInstallCode;
  message: string;
}

export type WhisperInstallPhase = "download-python" | "download-packages" | "unpack" | "install" | "done";

export interface WhisperInstallProgress {
  phase: WhisperInstallPhase;
  message: string;
  received?: number;
  total?: number;
}

export type WhisperProgressHandler = (progress: WhisperInstallProgress) => void | Promise<void>;

export type WhisperSpawn = (
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  hooks: { cwd: string; onStdout: (chunk: string) => void; onStderr: (chunk: string) => void },
) => RvcCommand | null;

export interface WhisperRuntimeOptions {
  /** Install root. Empty uses `whisperRuntimeRoot()`. */
  root?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: WhisperSpawn;
  /** Test pins. Production uses the hashed releases. */
  pins?: WhisperPlatformPins;
  /** App log for a non-fatal provisioning repair (the execstack patch). */
  log?: (message: string) => void;
}

const OFFLINE = "Could not download the transcription runtime. Check the connection and try again. Nothing was installed.";
const CHECKSUM = "A transcription runtime download did not match its pinned checksum. Nothing was installed.";
const INSTALL_FAILED = "The transcription runtime could not be installed. Nothing was installed.";

const FIXED: Record<WhisperInstallCode, string> = {
  unsupported: "Transcription is not available for this computer.",
  offline: OFFLINE,
  checksum: CHECKSUM,
  install: INSTALL_FAILED,
};

class WhisperStop extends Error {
  readonly code: WhisperInstallCode;

  constructor(code: WhisperInstallCode, message?: string) {
    super(message || FIXED[code]);
    this.name = "WhisperStop";
    this.code = code;
  }
}

/**
 * True when the marker is present and valid for these pins and the interpreter
 * binary exists inside the environment tree. A marker without a working
 * interpreter is not an install.
 */
export function whisperInstalledAt(
  root: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  pins?: WhisperPlatformPins,
): boolean {
  const key = whisperPlatformKey(platform, arch);
  if (!key && !pins) return false;
  const marker = readWhisperMarker(path.join(root, WHISPER_INSTALL_MARKER));
  if (!marker) return false;
  if (key && marker.platform !== key) return false;
  if (marker.python !== WHISPER_PYTHON_VERSION) return false;
  if (marker.fasterWhisper !== FASTER_WHISPER_VERSION) return false;
  if (marker.ctranslate2 !== CTRANSLATE2_VERSION) return false;
  if (marker.pyav !== PYAV_VERSION) return false;
  const expectedPython = pins?.python.sha256 ?? (key ? WHISPER_PINS[key].python.sha256 : "");
  if (!expectedPython || marker.pythonSha256 !== expectedPython) return false;
  const interpreter = whisperInterpreterPath(root, platform);
  return fileInside(path.join(root, WHISPER_ENV_DIR), interpreter);
}

/**
 * The provisioned interpreter, or null when the environment is not installed.
 * The helper uses this to choose where to run; it never guesses a system Python.
 */
export function provisionedWhisperPython(options: {
  root?: string;
  platform?: NodeJS.Platform;
  arch?: string;
} = {}): string | null {
  const root = options.root ?? whisperRuntimeRoot();
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  return whisperInstalledAt(root, platform, arch) ? whisperInterpreterPath(root, platform) : null;
}

/**
 * The smallest `model.bin` that can be a real faster-whisper model. The actual
 * files are ~145 MB (base) and ~485 MB (small); a stalled download leaves a
 * few megabytes behind. 50 MB sits far above any stub and far below either.
 */
export const WHISPER_MODEL_MIN_BYTES = 50 * 1024 * 1024;

/**
 * True when the weights for `model` are already under `root`, in the Hugging
 * Face cache layout faster-whisper writes:
 *
 *   models--Systran--faster-whisper-<model>/refs/main  -> revision
 *   models--Systran--faster-whisper-<model>/snapshots/<revision>/model.bin
 *
 * The snapshot file may be a symlink into the same root's `blobs` folder (the
 * POSIX layout). It counts only when it resolves inside `root`, is a regular
 * file, and is at least `WHISPER_MODEL_MIN_BYTES`. Anything unreadable is
 * false. Local filesystem only: this never touches the network.
 */
export function whisperModelPresent(root: string, model: WhisperModelName): boolean {
  if (!isWhisperModel(model)) return false;
  try {
    const repo = path.join(root, `models--Systran--faster-whisper-${model}`);
    const revision = fs.readFileSync(path.join(repo, "refs", "main"), "utf8").trim();
    // A ref is one revision name, never a path.
    if (!revision || revision.length > 200 || /[\\/]/.test(revision) || revision.includes("..")) return false;
    const snapshot = path.join(repo, "snapshots", revision, "model.bin");
    if (!fileInside(root, snapshot)) return false;
    return fs.statSync(snapshot).size >= WHISPER_MODEL_MIN_BYTES;
  } catch {
    return false;
  }
}

export class WhisperRuntime {
  private readonly root: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: WhisperSpawn;
  private readonly pinOverride: WhisperPlatformPins | null;
  private readonly log: (message: string) => void;

  constructor(options: WhisperRuntimeOptions = {}) {
    this.root = options.root ?? whisperRuntimeRoot();
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.spawnImpl = options.spawnImpl ?? spawnRvcCommand;
    this.pinOverride = options.pins ?? null;
    this.log = options.log ?? (() => undefined);
  }

  /** The install root, exposed for diagnostics and tests. */
  rootDir(): string {
    return this.root;
  }

  isInstalled(): boolean {
    return whisperInstalledAt(this.root, this.platform, this.arch, this.pinOverride ?? undefined);
  }

  /** True when this root already holds the weights for `model`. Local only. */
  modelPresent(model: WhisperModelName): boolean {
    return whisperModelPresent(this.root, model);
  }

  /**
   * Download, verify, and install the pinned environment. Idempotent once the
   * marker and interpreter are present. On any failure nothing is swapped into
   * place; a previous good environment (if one existed) is left untouched.
   */
  async ensureInstalled(onProgress?: WhisperProgressHandler): Promise<{ ok: true; python: string } | WhisperInstallFailure> {
    const pins = this.pins();
    if (!pins) {
      return { ok: false, code: "unsupported", message: whisperUnsupportedReason(this.platform, this.arch) };
    }
    if (this.isInstalled()) return { ok: true, python: this.pythonPath() };

    const staging = this.staging();
    await fs.promises.rm(staging, { recursive: true, force: true });
    try {
      fs.mkdirSync(staging, { recursive: true });

      await this.report(onProgress, {
        phase: "download-python",
        message: `Downloading ${pins.python.label}…`,
        total: pins.python.bytes,
      });
      const archive = path.join(staging, "python.tar.gz");
      await this.download(pins.python, archive);

      await this.report(onProgress, { phase: "unpack", message: "Unpacking Python…" });
      const extracted = extractPythonArchive(await fs.promises.readFile(archive), staging);
      await fs.promises.rm(archive, { force: true });
      if (!extracted.ok) throw new WhisperStop("install", extracted.error);
      const staged = path.join(staging, whisperPythonRelative(this.platform));
      if (!fileInside(staging, staged)) {
        throw new WhisperStop("install", "The Python archive did not contain the interpreter. Nothing was installed.");
      }
      if (this.platform !== "win32") makeRunnable(path.join(staging, WHISPER_PYTHON_DIR, "bin"));

      await this.report(onProgress, {
        phase: "download-packages",
        message: `Downloading ${pins.wheels.length} pinned packages…`,
        total: pins.wheels.reduce((sum, wheel) => sum + wheel.bytes, 0),
      });
      const wheelDir = path.join(staging, "wheels");
      fs.mkdirSync(wheelDir, { recursive: true });
      for (const wheel of pins.wheels) {
        await this.report(onProgress, {
          phase: "download-packages",
          message: `Downloading ${wheel.label}…`,
          total: wheel.bytes,
        });
        await this.download(wheel, path.join(wheelDir, fileNameOf(wheel.url)));
      }

      await this.report(onProgress, { phase: "install", message: "Installing the pinned packages…" });
      await this.pipInstall(staging, staged, wheelDir);
      // The wheels were only needed for this install; keeping them would add
      // roughly another 100 MB to every provisioned environment.
      await fs.promises.rm(wheelDir, { recursive: true, force: true });

      await replaceDir(staging, this.envDir());
      // ctranslate2 4.5.0's Linux library requests an executable stack, which
      // current kernels refuse. Clearing the ELF flag is a repair: a failure
      // is logged and never fails the install.
      patchCtranslate2ExecStack({
        envDir: this.envDir(),
        platform: this.platform,
        pythonVersion: WHISPER_PYTHON_VERSION,
        log: this.log,
      });
      writeMarker(this.root, {
        version: 1,
        python: WHISPER_PYTHON_VERSION,
        pythonSha256: pins.python.sha256,
        fasterWhisper: FASTER_WHISPER_VERSION,
        ctranslate2: CTRANSLATE2_VERSION,
        pyav: PYAV_VERSION,
        platform: whisperPlatformKey(this.platform, this.arch) ?? "linux-x64",
        wheels: pins.wheels.map((wheel) => fileNameOf(wheel.url)),
      });
      await this.report(onProgress, { phase: "done", message: "Transcription is ready." });
      return { ok: true, python: this.pythonPath() };
    } catch (err) {
      await fs.promises.rm(staging, { recursive: true, force: true });
      const stop = stopOf(err);
      return { ok: false, code: stop.code, message: stop.message };
    }
  }

  private async download(pin: WhisperFilePin, dest: string): Promise<void> {
    const result = await downloadExact(pin.url, dest, pin.sha256, pin.bytes, this.fetchImpl, new AbortController().signal, () => undefined);
    if (result.ok) return;
    if (result.code === "checksum" || result.code === "size") throw new WhisperStop("checksum");
    if (result.code === "offline") throw new WhisperStop("offline");
    throw new WhisperStop("install");
  }

  private async pipInstall(staging: string, python: string, wheelDir: string): Promise<void> {
    const env = commandEnv({
      PYTHONNOUSERSITE: "1",
      PYTHONUTF8: "1",
      PYTHONDONTWRITEBYTECODE: "1",
      PIP_NO_INDEX: "1",
      PIP_DISABLE_PIP_VERSION_CHECK: "1",
      HF_HUB_OFFLINE: "1",
      TRANSFORMERS_OFFLINE: "1",
    });
    const version = await this.run(python, ["-I", "-m", "pip", "--version"], staging, env);
    if (version.code !== 0) {
      const ensured = await this.run(python, ["-I", "-m", "ensurepip", "--upgrade"], staging, env);
      if (ensured.code !== 0) throw new WhisperStop("install", "The Python install did not include pip. Nothing was installed.");
    }
    let wheels: string[] = [];
    try {
      wheels = fs.readdirSync(wheelDir).filter((name) => name.endsWith(".whl")).sort().map((name) => path.join(wheelDir, name));
    } catch {
      wheels = [];
    }
    if (wheels.length === 0) throw new WhisperStop("install", "The pinned transcription packages are missing. Nothing was installed.");
    const installed = await this.run(
      python,
      [
        "-I",
        "-m",
        "pip",
        "install",
        "--no-index",
        "--no-cache-dir",
        "--disable-pip-version-check",
        "--no-warn-script-location",
        "--no-deps",
        ...wheels,
      ],
      staging,
      env,
    );
    if (installed.code !== 0) {
      throw new WhisperStop("install", "The pinned transcription packages did not install. Nothing was installed.");
    }
  }

  private async run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; stderr: string }> {
    let stderr = "";
    let child: RvcCommand | null;
    try {
      child = this.spawnImpl(command, args, env, {
        cwd,
        onStdout: () => undefined,
        onStderr: (chunk) => {
          stderr = `${stderr}${chunk}`.slice(-4096);
        },
      });
    } catch {
      return { code: null, stderr };
    }
    if (!child) return { code: null, stderr };
    const code = await child.done;
    return { code, stderr };
  }

  private async report(onProgress: WhisperProgressHandler | undefined, progress: WhisperInstallProgress): Promise<void> {
    await onProgress?.(progress);
  }

  private pins(): WhisperPlatformPins | null {
    return this.pinOverride ?? whisperReleaseAsset(this.platform, this.arch);
  }

  private envDir(): string {
    return path.join(this.root, WHISPER_ENV_DIR);
  }

  private staging(): string {
    return path.join(this.root, `${WHISPER_ENV_DIR}.staging`);
  }

  private pythonPath(): string {
    return whisperInterpreterPath(this.root, this.platform);
  }
}

function stopOf(err: unknown): WhisperStop {
  if (err instanceof WhisperStop) return err;
  const text = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return new WhisperStop("install", text || INSTALL_FAILED);
}

function fileNameOf(url: string): string {
  const name = url.split("/").pop() ?? "";
  return name.split("?")[0] || "package.whl";
}

function writeMarker(root: string, marker: WhisperMarker): void {
  const file = path.join(root, WHISPER_INSTALL_MARKER);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(marker));
  chmodPrivate(file, 0o600);
}

/** Read and shape-check the install marker. Exported for the worker toolchain assert. */
export function readWhisperMarker(file: string): WhisperMarker | null {
  let row: ReturnType<typeof jsonObject>;
  try {
    row = jsonObject(parseJsonOrNull(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
  if (!row || row.version !== 1) return null;
  if (typeof row.python !== "string" || typeof row.pythonSha256 !== "string") return null;
  if (!/^[a-f0-9]{64}$/.test(row.pythonSha256)) return null;
  if (typeof row.fasterWhisper !== "string" || typeof row.ctranslate2 !== "string") return null;
  if (typeof row.pyav !== "string") return null;
  if (row.platform !== "linux-x64" && row.platform !== "win-x64" && row.platform !== "mac-arm64") return null;
  const wheels = readWheelNames(row.wheels);
  if (!wheels) return null;
  return {
    version: 1,
    python: row.python,
    pythonSha256: row.pythonSha256,
    fasterWhisper: row.fasterWhisper,
    ctranslate2: row.ctranslate2,
    pyav: row.pyav,
    platform: row.platform,
    wheels,
  };
}

function readWheelNames(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const names: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item || item.includes("/") || item.includes("\\") || item.includes("..")) return null;
    names.push(item);
  }
  return names;
}

/** A regular file (or a symlink resolving inside root), never a directory. */
function fileInside(root: string, file: string): boolean {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) {
      const target = fs.realpathSync(file);
      const base = fs.realpathSync(root);
      const rel = path.relative(base, target);
      return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    }
    return stat.isFile();
  } catch {
    return false;
  }
}
