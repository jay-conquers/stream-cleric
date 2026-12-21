/**
 * Character voice ids, limits, and the Speech panel shape.
 *
 * This module stays free of Node so the window can import it. Scanning,
 * zip checks, and the folder watcher live in the main process. Nothing
 * here loads a model file. A .pth is a pickle; this app never unpickles one.
 */

import { clampInt } from "./values";

/** A voice model smaller than this is not a finished file. */
export const CHARACTER_PTH_MIN_BYTES = 1024;
/** A voice model larger than this is refused before it is read. */
export const CHARACTER_PTH_MAX_BYTES = 500 * 1024 * 1024;
/** An index larger than this is refused. There is no useful minimum above one byte. */
export const CHARACTER_INDEX_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Notes and small sidecars kept from a zip. Anything larger is refused. */
export const CHARACTER_TEXT_MAX_BYTES = 1024 * 1024;
/** How many entries a voice zip may contain, including ones we then skip. */
export const CHARACTER_ZIP_MAX_ENTRIES = 32;
/**
 * Uncompressed total for a voice zip: one model, one index, and a little text.
 * Declared sizes are checked before any entry is inflated.
 */
export const CHARACTER_ZIP_MAX_UNCOMPRESSED = CHARACTER_PTH_MAX_BYTES + CHARACTER_INDEX_MAX_BYTES + CHARACTER_TEXT_MAX_BYTES;
/** A file must sit unchanged for this long before it counts as finished. */
export const CHARACTER_STABLE_MS = 2_000;
/** Watcher events collapse into one scan after this pause. */
export const CHARACTER_WATCH_DEBOUNCE_MS = 500;
/**
 * How many voice models the helper keeps loaded at once, in use order. The
 * voices folder and its registry stay unlimited; a voice outside the pool
 * loads on its first line.
 */
export const CHARACTER_VOICE_POOL = 3;

const SEGMENT = /^[A-Za-z0-9._ -]{1,80}$/;

export type CharacterDevice = "auto" | "cpu" | "cuda" | "rocm" | "mps";

/** fp32 is the default. fp16 only applies to a CUDA/ROCm helper. */
export type CharacterPrecision = "fp32" | "fp16";

export type CharacterVoiceStatus = "ready" | "needs-setup" | "unsafe" | "unsupported" | "index-ignored" | "missing";

export type CharacterRuntimePhase = "idle" | "downloading" | "checking" | "extracting" | "installing" | "ready" | "error";

export interface CharacterVoiceView {
  id: string;
  label: string;
  status: CharacterVoiceStatus;
  note: string;
}

export interface CharacterRuntimeDownload {
  label: string;
  source: string;
  bytes: number;
}

export interface CharacterRuntimeChoice {
  id: CharacterDevice;
  label: string;
}

/** One pinned base-model file, checked against the bytes the app expects. */
export type CharacterBaseModelStatus = "verified" | "missing" | "mismatch";

export interface CharacterBaseModelCheck {
  label: string;
  dest: string;
  bytes: number;
  status: CharacterBaseModelStatus;
  /** Specific to this file: found and checked, not found, or the bytes differ. */
  note: string;
}

export interface CharacterVoicesPanel {
  folder: string;
  runtime: {
    phase: CharacterRuntimePhase;
    message: string;
    device: string;
    sizeMb: number;
    /** Why setup is hidden on this computer. Empty when setup is available. */
    unavailable?: string;
    installed?: boolean;
    baseModels?: "missing" | "ready";
    plan?: CharacterRuntimeDownload[];
    received?: number;
    total?: number;
    note?: string;
    /** One short line about CPU or GPU cost. Not a dialog. */
    loadHint?: string;
    choices?: CharacterRuntimeChoice[];
    /** The last folder check, one row per pinned base-model file. */
    baseChecks?: CharacterBaseModelCheck[];
    /** The underlying exception text for a setup failure, shown collapsed. */
    detail?: string;
    /** A failed install or repair, kept apart from the ready message. */
    failure?: string;
  };
  voices: CharacterVoiceView[];
  lastNote: string;
  /** Raw helper output behind lastNote, when there is one. */
  lastDetail?: string;
}

export const EMPTY_CHARACTER_VOICES: CharacterVoicesPanel = {
  folder: "",
  runtime: { phase: "idle", message: "", device: "", sizeMb: 0 },
  voices: [],
  lastNote: "",
};

/** Under the dropdown. The app does not fetch character voices. */
export const CHARACTER_RIGHTS_NOTE = "Character voices are converted on your computer from files you add. You are responsible for having the right to use every voice you load. Stream Cleric does not provide, search for, or download character voices.";

/** The calm graphics-card line in the character-voice block. Not a popup or banner. */
export const CHARACTER_GPU_NOTE = "Character voices run on your graphics card. Leave it some headroom. If your game or stream starts to stutter, switch the engine off and those characters will answer in chat text instead.";

/** The shorter version beside the dashboard engine switch. */
export const CHARACTER_GPU_SHORT_NOTE = "Runs on your graphics card. If your game or stream stutters, switch the engine off.";

/** Beside the dropdown until the engine and base models are ready. */
export const CHARACTER_SETUP_HINT = "Set up character voices to use this.";

/** The saved engine switch is off, so nothing reaches the helper or the plain voice. */
export const CHARACTER_ENGINE_OFF_NOTE = "The character voice engine is off. Turn it back on to use character voices.";

/** A saved voice id whose file is no longer in the folder. The plain voice plays. */
export const CHARACTER_VOICE_MISSING_NOTE = "That character voice file is not in your voices folder. The plain voice is used.";

/** The engine is installed, the base models are in place, and setup is not mid-download. */
export function characterEngineReady(runtime: { installed?: boolean; baseModels?: string; phase?: string } | undefined): boolean {
  if (!runtime?.installed || runtime.baseModels !== "ready") return false;
  return runtime.phase === "ready";
}

/**
 * The sentence beside a disabled character-voice control. It names the real
 * blocker instead of the generic setup line, so the person knows which step
 * clears it. Empty when the control is usable.
 */
export function characterSetupBlocker(runtime: {
  unavailable?: string;
  installed?: boolean;
  baseModels?: string;
  phase?: string;
  message?: string;
} | undefined): string {
  if (!runtime) return CHARACTER_SETUP_HINT;
  if (runtime.unavailable) return runtime.unavailable;
  if (runtime.phase === "downloading" || runtime.phase === "extracting" || runtime.phase === "installing" || runtime.phase === "checking") {
    return "Waiting on the voice engine install to finish.";
  }
  if (!runtime.installed) return "Waiting on the voice engine. Install it in step 1.";
  if (runtime.baseModels !== "ready") return "Waiting on base models. Add them in step 2.";
  if (runtime.phase !== "ready") return "Waiting on the voice engine to start.";
  return "";
}

/** Hear it, while the helper process is still starting. */
export const CHARACTER_STARTING_NOTE = "Starting the voice engine…";

/** Shown when a graphics-card conversion had to run on the CPU. */
export const CHARACTER_CPU_SWITCH_NOTE = "Switched to CPU for this line.";

/** A thrown conversion. The plain voice still plays. */
export const CHARACTER_ENGINE_FAILED = "The voice engine failed.";

/** The engine is installed and the generic base models are not. */
export const CHARACTER_BASE_MODELS_NOTE = "Base models missing.";

/** Hear it, and the Piper preview, speak this sentence. */
export const CHARACTER_PREVIEW_LINE = "This is how this voice sounds.";

export interface VoiceFileRef {
  stem: string;
  name: string;
}

/** One path segment of a voice id. `.` and `..` are refused even though the pattern allows dots. */
export function isCharacterVoiceSegment(part: string): boolean {
  if (part !== part.trim()) return false;
  if (part === "." || part === "..") return false;
  return SEGMENT.test(part);
}

/**
 * Voice id from a `.pth` path relative to the voices folder.
 * `Name.pth` and `Folder/Name.pth` are the only shapes. Deeper paths are refused.
 */
export function characterVoiceIdFromRelative(relativePth: string): string | null {
  const normalized = relativePth.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized.toLowerCase().endsWith(".pth")) return null;
  const without = normalized.slice(0, -4);
  if (!without || without.endsWith("/")) return null;
  const parts = without.split("/");
  if (parts.length > 2 || parts.some((part) => !isCharacterVoiceSegment(part))) return null;
  return parts.join("/");
}

/** A saved id, or empty when the value is not one. */
export function normalizeCharacterVoiceId(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!text) return "";
  const parts = text.split("/");
  if (parts.length > 2 || parts.some((part) => !isCharacterVoiceSegment(part))) return "";
  return parts.join("/");
}

export function normalizeCharacterPitch(value: unknown): number {
  return clampInt(value, -12, 12, 0);
}

export function normalizeCharacterIndexRate(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return 0.5;
  return Math.round(Math.max(0, Math.min(1, numeric)) * 100) / 100;
}

export function normalizeCharacterDevice(value: unknown): CharacterDevice {
  if (value === "cpu" || value === "cuda" || value === "rocm" || value === "mps") return value;
  return "auto";
}

/** Only the exact stored string "fp16" asks for half precision; anything else is the fp32 default. */
export function normalizeCharacterPrecision(value: unknown): CharacterPrecision {
  return value === "fp16" ? "fp16" : "fp32";
}

/** The note beside the precision control when this computer cannot run fp16. */
export const CHARACTER_PRECISION_CPU_NOTE = "fp16 needs a CUDA or ROCm graphics card. Elsewhere the voice engine runs fp32.";

/**
 * Whether the saved device choice and the engine's chosen device can run fp16.
 * fp16 needs a CUDA or ROCm GPU; a CPU or MPS helper always runs fp32. An
 * unknown device (empty) is not treated as CPU: the helper's ready reply
 * reports the precision that actually loaded.
 */
export function characterPrecisionAvailable(preference: CharacterDevice, runtimeDevice: string): boolean {
  if (preference === "cpu") return false;
  return runtimeDevice !== "cpu" && runtimeDevice !== "mps";
}

export function normalizeCharacterVoicesDir(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text || text.length > 500 || text.includes("\0")) return "";
  return text;
}

export function characterVoiceStatusLabel(status: CharacterVoiceStatus): string {
  switch (status) {
    case "ready":
      return "Ready";
    case "needs-setup":
      return "Needs setup";
    case "unsafe":
      return "Unsafe format";
    case "unsupported":
      return "Unsupported";
    case "index-ignored":
      return "Index ignored";
    case "missing":
      return "Missing";
  }
}

/** Chrome and partial-copy names. The scanner pretends these files are not there. */
export function isPartialDownloadName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".crdownload") || lower.endsWith(".part");
}

export function voiceFileStem(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? name;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

export type VoiceBundleKind = "pth" | "index" | "txt" | "json";

/** Extensions a voice zip is allowed to keep. Anything else is skipped, not extracted. */
export function voiceBundleKind(name: string): VoiceBundleKind | null {
  if (name.endsWith("/")) return null;
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  const lower = base.toLowerCase();
  if (lower.endsWith(".pth")) return "pth";
  if (lower.endsWith(".index")) return "index";
  if (lower.endsWith(".txt")) return "txt";
  if (lower.endsWith(".json")) return "json";
  return null;
}

/** True when a zip member is the pickle payload. The bytes are never loaded as a pickle. */
export function zipHasPickleMember(names: readonly string[]): boolean {
  return names.some((name) => {
    const normalized = name.replace(/\\/g, "/");
    return normalized === "data.pkl" || normalized.endsWith("/data.pkl");
  });
}

/**
 * Pair models with indexes.
 * The folder root pairs by stem only. A subfolder uses the same stem, then the
 * single leftover index when exactly one model is still unpaired. Two leftover
 * indexes, or one index and two models, pair with nothing.
 */
export function pairVoiceFiles(
  pths: readonly VoiceFileRef[],
  indexes: readonly VoiceFileRef[],
  sameStemOnly: boolean,
): { pth: string; index: string }[] {
  const used = new Set<string>();
  const paired: { pth: string; index: string }[] = [];
  const unmatched: VoiceFileRef[] = [];
  const ordered = [...pths].sort((a, b) => a.name.localeCompare(b.name));
  for (const pth of ordered) {
    const match = indexes.find((index) => index.stem === pth.stem && !used.has(index.name));
    if (match) {
      used.add(match.name);
      paired.push({ pth: pth.name, index: match.name });
    } else {
      unmatched.push(pth);
    }
  }
  const leftover = indexes.filter((index) => !used.has(index.name));
  if (!sameStemOnly && unmatched.length === 1 && leftover.length === 1) {
    const only = unmatched[0];
    const index = leftover[0];
    if (only && index) paired.push({ pth: only.name, index: index.name });
    return paired.sort((a, b) => a.pth.localeCompare(b.pth));
  }
  for (const pth of unmatched) paired.push({ pth: pth.name, index: "" });
  return paired.sort((a, b) => a.pth.localeCompare(b.pth));
}
