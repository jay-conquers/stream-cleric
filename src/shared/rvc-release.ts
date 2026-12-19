/**
 * Pinned character-voice runtime. The app downloads these only after a click.
 *
 * Python is CPython 3.12.16 from python-build-standalone release 20261211.
 * The sha256 values are the GitHub release asset digests, checked against the
 * Linux archive on 2026-12-15. CPU, NVIDIA, Windows, and Mac are PyTorch
 * 2.10.0. The bump from 2.7.1 (CPU/NVIDIA) and 2.9.1 (AMD) remediates
 * CVE-2026-24747 (GHSA-63cw-57p8-fm3p, CVSS 8.8): a
 * torch.load(weights_only=True) bypass affecting every PyTorch release up to
 * 2.9.1, patched in 2.10.0. CUDA stays on the cu128 index. The Linux AMD
 * variant moved to the self-contained PyTorch 2.11.0+rocm7.2 wheel from
 * download.pytorch.org (issue #342): the repo.radeon.com lightweight (.lw)
 * wheel needs a system ROCm install (libroctx64.so.4) that stock desktops do
 * not have. Triton still comes from repo.radeon.com. The CVE-2026-24747 fix
 * still holds because 2.11.0 is newer than the patched 2.10.0. The AMD wheel
 * hashes were computed from the files themselves.
 *
 * Package sizes besides the PyTorch wheel are the sum of one CPython 3.12
 * wheel per locked package, taken from the package index file sizes on
 * 2026-12-16. They are not estimates. A higher manylinux tag wins when a
 * package publishes more than one matching wheel.
 *
 * The HuBERT and RMVPE weights are not downloaded. Re-checked 2026-12-16:
 * RVC WebUI issue #2506 is still open, and no maintainer has answered. The
 * supported path is the folder a person already has. Checksums still apply
 * to those files. The app does not fetch them.
 */

import type { CharacterDevice, CharacterRuntimeChoice, CharacterRuntimeDownload } from "./character-voice";

export const RVC_BASE_MODEL_LICENSE_TODO =
  "Re-checked 2026-12-16. RVC WebUI issue #2506 is still open and unanswered. Ship the manual folder only.";

/** Shown when the engine is installed and the base-model files are not. Not a download list. */
export const RVC_BASE_MODELS_MANUAL_NOTE =
  "Stream Cleric does not download the base models. Put the files you already have in place, or choose I already have them.";

export const RVC_PYTHON_VERSION = "3.12.16";
export const RVC_PYTHON_RELEASE = "20261211";

export type RvcPlatformKey = "linux-x64" | "win-x64" | "mac-arm64";
export type RvcVariantId = "cpu" | "cu128" | "rocm";

export interface RvcFilePin {
  label: string;
  url: string;
  sha256: string;
  bytes: number;
  /** Path under base-models/. Empty for Python and package rows. */
  dest: string;
}

export interface RvcVariantPin {
  id: RvcVariantId;
  /** Device the helper should prefer after this variant is installed. */
  device: "cpu" | "cuda" | "rocm" | "mps";
  lock: string;
  torch: RvcFilePin;
  /** Sum of the other locked wheels. The torch wheel is not included. */
  packagesBytes: number;
  packagesLabel: string;
  packagesSource: string;
}

const HF = "https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/e6d0c1a17da07c33557852f9dfa2bd44cc75737d";
const PBS = "https://github.com/astral-sh/python-build-standalone/releases/download/20261211";

export const RVC_BASE_MODELS: readonly RvcFilePin[] = [
  {
    label: "HuBERT config",
    url: `${HF}/hubert_base/config.json`,
    sha256: "0346950779dfb7f9316fa74ed846e2b8a22a08eedfdc5387b73f327cb1a4a7cf",
    bytes: 1492,
    dest: "hubert/config.json",
  },
  {
    label: "HuBERT preprocessor",
    url: `${HF}/hubert_base/preprocessor_config.json`,
    sha256: "7c1976a680fb7acc757cd36fb08eef878fa36c70b4c9d2d595df9c608bbbbf0e",
    bytes: 225,
    dest: "hubert/preprocessor_config.json",
  },
  {
    label: "HuBERT weights",
    url: `${HF}/hubert_base/pytorch_model.bin`,
    sha256: "cc8c20f4b90a520757260197a3ff2505705a7adbd20ad9eeaa4e1a9b38442ef5",
    bytes: 189206711,
    dest: "hubert/pytorch_model.bin",
  },
  {
    label: "RMVPE",
    url: `${HF}/rmvpe.pt`,
    sha256: "6d62215f4306e3ca278246188607209f09af3dc77ed4232efdd069798c4ec193",
    bytes: 181184272,
    dest: "rmvpe.pt",
  },
];

export const RVC_BASE_MODEL_COMMIT = "e6d0c1a17da07c33557852f9dfa2bd44cc75737d";

export interface RvcBaseModelLayout {
  title: string;
  paths: string[];
}

/**
 * Accepted folder layouts, derived from the pinned `dest` fields rather than
 * written out a second time. Extra files in the folder are ignored.
 */
export function rvcBaseModelLayouts(): RvcBaseModelLayout[] {
  const dests = RVC_BASE_MODELS.map((pin) => pin.dest);
  const hubert = dests.filter((dest) => dest.startsWith("hubert/"));
  const rmvpe = dests.find((dest) => dest.split("/").pop() === "rmvpe.pt") ?? "";
  const rmvpeInFolder = rmvpe ? `rmvpe/${rmvpe.split("/").pop()}` : "";
  const root = dests.map((dest) => dest.split("/").pop() ?? dest);
  const hubertBase = hubert.map((dest) => `hubert_base/${dest.split("/").pop() ?? dest}`);
  const layouts: RvcBaseModelLayout[] = [
    { title: "The pinned layout", paths: dests },
    { title: "Files from the RVC WebUI folder", paths: [...hubertBase, rmvpe].filter(Boolean) },
    { title: "RMVPE in its own folder", paths: [...hubert, rmvpeInFolder].filter(Boolean) },
    { title: "Everything at the folder root", paths: root },
  ];
  const seen = new Set<string>();
  return layouts.filter((layout) => {
    const key = layout.paths.join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return layout.paths.length > 0;
  });
}

/** Total pinned size of the four base-model files. Derived, never a second copy. */
export function rvcBaseModelsBytes(): number {
  return RVC_BASE_MODELS.reduce((sum, pin) => sum + pin.bytes, 0);
}

const PYPI = "https://pypi.org/simple";

export const RVC_PYTHON: Record<RvcPlatformKey, RvcFilePin> = {
  "linux-x64": {
    label: "Python 3.12.16",
    url: `${PBS}/cpython-3.12.16%2B20261211-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz`,
    sha256: "cd332a11067f6b347839bc5f88a350b0bc00437a1e1db7629d66e03a7d4fba56",
    bytes: 31012386,
    dest: "",
  },
  "win-x64": {
    label: "Python 3.12.16",
    url: `${PBS}/cpython-3.12.16%2B20261211-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`,
    sha256: "7e10570ab4d0c7b21560f86ddf8b2214f4192a9ec4428c57b8250adab68755cd",
    bytes: 22405108,
    dest: "",
  },
  "mac-arm64": {
    label: "Python 3.12.16",
    url: `${PBS}/cpython-3.12.16%2B20261211-aarch64-apple-darwin-install_only_stripped.tar.gz`,
    sha256: "3bd0bed8be496ce15ab7cd4e6d0426a43d72c238c3e101a618f078b8204ce937",
    bytes: 22738866,
    dest: "",
  },
};

export const RVC_VARIANTS: Record<RvcPlatformKey, Partial<Record<RvcVariantId, RvcVariantPin>>> = {
  "linux-x64": {
    cpu: variant("cpu", "cpu", "lock-linux-x64-cpu.txt", "PyTorch 2.10.0 for CPU", "https://download.pytorch.org/whl/cpu", "ee40b8a4b4b2cf0670c6fd4f35a7ef23871af956fecb238fbf5da15a72650b1d", 188943803, "Other pinned packages", PYPI, 181817119),
    cu128: variant("cu128", "cuda", "lock-linux-x64-cu128.txt", "PyTorch 2.10.0 for NVIDIA GPUs (CUDA 12.8)", "https://download.pytorch.org/whl/cu128", "628e89bd5110ced7debee2a57c69959725b7fbc64eab81a39dd70e46c7e28ba5", 916856347, "Other pinned packages, including NVIDIA libraries", PYPI, 3384304591),
    rocm: variant("rocm", "rocm", "lock-linux-x64-rocm.txt", "PyTorch 2.11.0 for AMD GPUs (ROCm 7.2)", "https://download.pytorch.org/whl/rocm7.2/torch-2.11.0%2Brocm7.2-cp312-cp312-manylinux_2_28_x86_64.whl", "8f02a36213288ab5921e277e13f5954cc62afe7cfa899b79d739d4ef2be6510b", 6221326904, "Other pinned packages, including Triton", "https://pypi.org/simple and https://download.pytorch.org/whl/rocm7.2/", 782937017),
  },
  "win-x64": {
    cpu: variant("cpu", "cpu", "lock-win-x64-cpu.txt", "PyTorch 2.10.0 for CPU", "https://download.pytorch.org/whl/cpu", "21cb5436978ef47c823b7a813ff0f8c2892e266cfe0f1d944879b5fba81bf4e1", 113671330, "Other pinned packages", PYPI, 150726316),
    cu128: variant("cu128", "cuda", "lock-win-x64-cu128.txt", "PyTorch 2.10.0 for NVIDIA GPUs (CUDA 12.8)", "https://download.pytorch.org/whl/cu128", "fbde8f6a9ec8c76979a0d14df21c10b9e5cab6f0d106a73ca73e2179bc597cae", 2867409626, "Other pinned packages", PYPI, 150726316),
  },
  "mac-arm64": {
    cpu: variant("cpu", "cpu", "lock-mac-arm64-cpu.txt", "PyTorch 2.10.0 for Apple Silicon", "https://download.pytorch.org/whl/cpu", "358bd7125cbec6e692d60618a5eec7f55a51b29e3652a849fd42af021d818023", 79404660, "Other pinned packages", PYPI, 121599884),
  },
};

export const RVC_TRITON_SHA256 = "8ba82af0d6f9a891f0edcd9a717de844c70e57c6836517d832172eb12f905260";

/**
 * Discrete GPUs the pinned ROCm 7.2 Radeon wheel can target.
 * From AMD's ROCm 7.2 Radeon Linux matrix (gfx1201, gfx1200, gfx1100, gfx1101)
 * plus gfx1030, which the ROCm 7.2 Linux GPU table lists for the PRO W6800 and V620.
 * gfx1102 (RX 7600) is not on that matrix. Integrated Ryzen graphics are not either.
 * Instinct parts are on the ROCm matrix, but this pin is the Radeon wheel, so they stay off the auto list.
 */
export const RVC_ROCM72_GFX = ["gfx1201", "gfx1200", "gfx1100", "gfx1101", "gfx1030"] as const;

/**
 * PyTorch 2.7.1 CUDA 12.8 wheels are built for 7.5, 8.0, 8.6, 9.0, 10.0, and 12.0+PTX
 * (`pytorch` v2.7.1 `.ci/manywheel/build_cuda.sh`). Same-major cubins cover 8.9 (Ada) and 8.7.
 * Anything below 7.5 (Volta, Pascal, Maxwell) is not in that build.
 */
export const RVC_CUDA_MIN_CAPABILITY = 7.5;

/** KFD gfx versions that are Ryzen integrated graphics, not a discrete card. */
const RVC_AMD_IGPU_GFX = new Set([
  "gfx1036",
  "gfx1103",
  "gfx1150",
  "gfx1151",
  "gfx1152",
  "gfx1153",
  "gfx1154",
]);

export const RVC_GPU_LOAD_HINT = "Uses your graphics card while converting voices, which may affect game or stream performance.";
export const RVC_CPU_LOAD_HINT = "No supported GPU, so voices convert on the CPU. This uses a lot of CPU while speaking and can affect your game or stream.";

export interface RvcHardware {
  platform: NodeJS.Platform;
  arch: string;
  /** A NVIDIA GPU whose compute capability the cu128 wheel includes. */
  nvidia: boolean;
  /** A discrete AMD GPU whose gfx target the ROCm 7.2 wheel includes. */
  amd: boolean;
  /** Why auto did not pick a GPU that is present. Empty when there is nothing to add. */
  gpuNote?: string;
}

export interface RvcChoice {
  ok: true;
  platform: RvcPlatformKey;
  variant: RvcVariantPin;
  /** What the helper is asked to use. cpu when the person forced CPU on a Mac. */
  device: "cpu" | "cuda" | "rocm" | "mps";
  note: string;
  /** One muted line about CPU or GPU cost. */
  loadHint: string;
  choices: CharacterRuntimeChoice[];
  plan: CharacterRuntimeDownload[];
}

export interface RvcRefusal {
  ok: false;
  reason: string;
}

function variant(
  id: RvcVariantId,
  device: RvcVariantPin["device"],
  lock: string,
  torchLabel: string,
  torchSource: string,
  torchSha256: string,
  torchBytes: number,
  packagesLabel: string,
  packagesSource: string,
  packagesBytes: number,
): RvcVariantPin {
  return {
    id,
    device,
    lock,
    torch: { label: torchLabel, url: torchSource, sha256: torchSha256, bytes: torchBytes, dest: "" },
    packagesBytes,
    packagesLabel,
    packagesSource,
  };
}

export function rvcPlatformKey(platform: NodeJS.Platform, arch: string): RvcPlatformKey | null {
  if (arch !== "x64" && arch !== "arm64") return null;
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "win32" && arch === "x64") return "win-x64";
  if (platform === "darwin" && arch === "arm64") return "mac-arm64";
  return null;
}

export function rvcUnsupportedReason(platform: NodeJS.Platform, arch: string): string {
  if (platform === "linux" && arch === "arm64") return "Character voices need a 64-bit x86 Linux PC. This one uses a different processor.";
  if (platform === "darwin" && arch !== "arm64") return "Character voices need an Apple Silicon Mac. This Mac is Intel.";
  if (arch === "ia32" || arch === "arm") return "Character voices need a 64-bit system.";
  if (platform === "win32" && arch === "arm64") return "Character voices need 64-bit Windows on an Intel or AMD processor.";
  return "Character voices are not available on this computer.";
}

export function formatByteCount(bytes: number): string {
  const digits = Math.max(0, Math.floor(bytes)).toString();
  return `${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")} bytes`;
}

export function rvcPlan(platform: RvcPlatformKey, pin: RvcVariantPin, includeBaseModels: boolean): CharacterRuntimeDownload[] {
  const python = RVC_PYTHON[platform];
  const rows: CharacterRuntimeDownload[] = [
    { label: python.label, source: python.url, bytes: python.bytes },
    { label: pin.torch.label, source: pin.torch.url, bytes: pin.torch.bytes },
    { label: pin.packagesLabel, source: pin.packagesSource, bytes: pin.packagesBytes },
  ];
  if (includeBaseModels) {
    for (const file of RVC_BASE_MODELS) rows.push({ label: file.label, source: file.url, bytes: file.bytes });
  }
  return rows;
}

export function rvcPlanBytes(rows: readonly CharacterRuntimeDownload[]): number {
  return rows.reduce((sum, row) => sum + row.bytes, 0);
}

/** Which engine a computer can install. A missing GPU build falls back to CPU. */
export function chooseRvcInstall(hardware: RvcHardware, preference: CharacterDevice): RvcChoice | RvcRefusal {
  const key = rvcPlatformKey(hardware.platform, hardware.arch);
  if (!key) return { ok: false, reason: rvcUnsupportedReason(hardware.platform, hardware.arch) };
  const table = RVC_VARIANTS[key];
  const choices = choiceList(key);
  const cpu = table.cpu;
  if (!cpu) return { ok: false, reason: rvcUnsupportedReason(hardware.platform, hardware.arch) };
  const wanted = preference === "auto" ? autoVariant(key, hardware) : preference;
  const picked = resolveVariant(cpu, table, key, wanted, hardware);
  const fellBack = picked.installCpu;
  const device = fellBack
    ? "cpu"
    : picked.pin.device === "cuda" || picked.pin.device === "rocm"
      ? picked.pin.device
      : key === "mac-arm64" && preference !== "cpu"
        ? "mps"
        : "cpu";
  return {
    ok: true,
    platform: key,
    variant: picked.pin,
    device,
    note: picked.note,
    loadHint: loadHintFor(device, preference, hardware),
    choices,
    plan: rvcPlan(key, picked.pin, false),
  };
}

function choiceList(key: RvcPlatformKey): CharacterRuntimeChoice[] {
  const choices: CharacterRuntimeChoice[] = [
    { id: "auto", label: "This computer" },
    { id: "cpu", label: "CPU" },
  ];
  if (RVC_VARIANTS[key].cu128) choices.push({ id: "cuda", label: "NVIDIA GPU" });
  if (RVC_VARIANTS[key].rocm) choices.push({ id: "rocm", label: "AMD GPU" });
  if (key === "mac-arm64") choices.push({ id: "mps", label: "Apple GPU" });
  return choices;
}

function autoVariant(key: RvcPlatformKey, hardware: RvcHardware): "cpu" | "cuda" | "rocm" | "mps" {
  if (hardware.nvidia && RVC_VARIANTS[key].cu128) return "cuda";
  if (!hardware.nvidia && hardware.amd && RVC_VARIANTS[key].rocm) return "rocm";
  if (key === "mac-arm64") return "mps";
  return "cpu";
}

function resolveVariant(
  cpu: RvcVariantPin,
  table: Partial<Record<RvcVariantId, RvcVariantPin>>,
  key: RvcPlatformKey,
  wanted: "cpu" | "cuda" | "rocm" | "mps",
  hardware: RvcHardware,
): { pin: RvcVariantPin; note: string; installCpu: boolean } {
  if (wanted === "cpu") {
    const note = key === "mac-arm64"
      ? "The Apple GPU will not be used. The engine runs on CPU."
      : hardware.gpuNote ?? "";
    return { pin: cpu, note, installCpu: true };
  }
  if (wanted === "cuda") {
    if (!table.cu128) return { pin: cpu, note: "This computer does not have an NVIDIA build, so the CPU engine will be installed.", installCpu: true };
    if (!hardware.nvidia) return { pin: table.cu128, note: "This NVIDIA card is not supported by that engine. The download is large and may still run on the CPU.", installCpu: false };
    return { pin: table.cu128, note: "", installCpu: false };
  }
  if (wanted === "rocm") {
    if (!table.rocm) return { pin: cpu, note: "AMD GPU engines install on Linux only, so the CPU engine will be installed.", installCpu: true };
    if (!hardware.amd) return { pin: table.rocm, note: "This AMD graphics chip is not supported by that engine. The download is large and may still run on the CPU.", installCpu: false };
    return { pin: table.rocm, note: "", installCpu: false };
  }
  if (key === "mac-arm64") return { pin: cpu, note: "", installCpu: false };
  return { pin: cpu, note: "Apple GPU engines install on Apple Silicon only, so the CPU engine will be installed.", installCpu: true };
}

function loadHintFor(device: "cpu" | "cuda" | "rocm" | "mps", preference: CharacterDevice, hardware: RvcHardware): string {
  if (device === "cuda" || device === "rocm" || device === "mps") return RVC_GPU_LOAD_HINT;
  if (preference === "cpu" && (hardware.nvidia || hardware.amd)) {
    return "Voices convert on the CPU. This uses a lot of CPU while speaking and can affect your game or stream.";
  }
  return RVC_CPU_LOAD_HINT;
}

/** Decode a KFD `gfx_target_version` into `gfx1201` form. Zero is not a GPU. */
export function gfxNameFromKfd(version: number): string | null {
  if (!Number.isInteger(version) || version <= 0) return null;
  const major = Math.floor(version / 10000);
  const minor = Math.floor(version / 100) % 100;
  const step = version % 100;
  if (major <= 0 || minor > 15 || step > 15) return null;
  return `gfx${major}${minor.toString(16)}${step.toString(16)}`;
}

export function cudaCapabilitySupported(capability: number): boolean {
  return Number.isFinite(capability) && capability + 1e-9 >= RVC_CUDA_MIN_CAPABILITY;
}

/**
 * Read nvidia-smi CSV (`compute_cap,name`) and KFD topology property files.
 * Integrated graphics and unsupported chips do not count as a GPU engine.
 */
export function describeGpuProbe(nvidiaCsv: string | null, kfdNodes: readonly string[]): { nvidia: boolean; amd: boolean; gpuNote: string } {
  const caps = parseNvidiaCaps(nvidiaCsv);
  const nodes = kfdNodes.map(classifyKfdNode).filter((node): node is KfdGpu => node !== null);
  const nvidia = caps.some((cap) => cudaCapabilitySupported(cap));
  const amd = nodes.some((node) => node.kind === "supported");
  return { nvidia, amd, gpuNote: gpuNoteFor(caps, nodes, nvidia, amd) };
}

interface KfdGpu {
  kind: "supported" | "integrated" | "unsupported";
  gfx: string;
}

function classifyKfdNode(text: string): KfdGpu | null {
  const fields = kfdFields(text);
  const simd = fields.simd_count ?? 0;
  const gfxVersion = fields.gfx_target_version ?? 0;
  if (simd <= 0 || gfxVersion <= 0) return null;
  const gfx = gfxNameFromKfd(gfxVersion);
  if (!gfx) return null;
  const cores = fields.cpu_cores_count ?? 0;
  if (cores > 0 || RVC_AMD_IGPU_GFX.has(gfx)) return { kind: "integrated", gfx };
  if ((RVC_ROCM72_GFX as readonly string[]).includes(gfx)) return { kind: "supported", gfx };
  return { kind: "unsupported", gfx };
}

function kfdFields(text: string): Record<string, number> {
  const fields: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const value = Number(parts[1]);
    if (Number.isFinite(value)) fields[parts[0] ?? ""] = value;
  }
  return fields;
}

function parseNvidiaCaps(text: string | null): number[] {
  if (!text) return [];
  const caps: number[] = [];
  for (const line of text.split("\n")) {
    const cell = line.split(",")[0]?.trim() ?? "";
    if (!cell || cell.toLowerCase() === "[n/a]" || cell.toLowerCase() === "n/a") continue;
    const value = Number(cell);
    if (Number.isFinite(value)) caps.push(value);
  }
  return caps;
}

function gpuNoteFor(caps: number[], nodes: KfdGpu[], nvidia: boolean, amd: boolean): string {
  if (nvidia || amd) return "";
  const oldNvidia = caps.some((cap) => !cudaCapabilitySupported(cap));
  const integrated = nodes.some((node) => node.kind === "integrated");
  const unsupported = nodes.some((node) => node.kind === "unsupported");
  if (integrated && !unsupported && !oldNvidia) return "The AMD graphics here are integrated, so the CPU engine will be installed.";
  if (oldNvidia && !unsupported && !integrated) return "This NVIDIA card is older than the engine supports, so the CPU engine will be installed.";
  if (unsupported && !oldNvidia && !integrated) return "This AMD graphics card is not supported by the ROCm 7.2 engine, so the CPU engine will be installed.";
  if (oldNvidia || unsupported || integrated) return "No supported GPU was found, so the CPU engine will be installed.";
  return "";
}

/** A running engine's device, without the `auto` preference. `cuda:0` is `cuda`. */
export type RvcDeviceFamily = "cpu" | "cuda" | "rocm" | "mps";

export function characterDeviceFamily(device: string): RvcDeviceFamily {
  if (device === "cuda" || device.startsWith("cuda")) return "cuda";
  if (device === "rocm" || device.startsWith("rocm")) return "rocm";
  if (device === "mps") return "mps";
  return "cpu";
}

export function loadHintForDevice(device: string): string {
  if (!device) return "";
  return characterDeviceFamily(device) === "cpu" ? RVC_CPU_LOAD_HINT : RVC_GPU_LOAD_HINT;
}

export function readyDeviceLabel(device: string): string {
  const family = characterDeviceFamily(device);
  if (family === "cuda") return "Ready — running on an NVIDIA GPU.";
  if (family === "rocm") return "Ready — running on an AMD GPU.";
  if (family === "mps") return "Ready — running on an Apple GPU.";
  return "Ready — running on CPU.";
}
