/** Built-in speech. An external TTS service over HTTP stays available as the other mode. */

import {
  normalizeCharacterDevice,
  normalizeCharacterIndexRate,
  normalizeCharacterPitch,
  normalizeCharacterPrecision,
  normalizeCharacterVoiceId,
  normalizeCharacterVoicesDir,
  type CharacterDevice,
  type CharacterPrecision,
} from "./character-voice";
import { fontIdOf } from "./font-file";
import { clampInt } from "./values";
import type { TtsMotionStyle, TtsShadowStyle, TtsWidthMode } from "./tts-card-style";

export interface Pronunciation {
  from: string;
  to: string;
}

export type TtsNameLayout = "name-above" | "name-message" | "message";
export type { TtsMotionStyle, TtsShadowStyle, TtsWidthMode };

export interface BuiltinTtsSettings {
  mode: "builtin" | "external";
  piperBin: string;
  modelPath: string;
  /** Name from the voice file's speaker_id_map. Empty uses the model's default speaker. */
  speakerName: string;
  lengthScale: number;
  noiseScale: number;
  noiseW: number;
  sentenceSilence: number;
  /** Installed font id for the on-stream text card. Empty uses the system font. */
  cardFontId: string;
  /** On by default. Off asks the overlay for an integer size and no smoothing. */
  cardSmoothing: boolean;
  /** Image used as the speech card. Empty keeps the plain text line. */
  cardImagePath: string;
  /** Horizontal anchor of the card on the 1920×1080 overlay. 50 is centered. */
  cardX: number;
  /** Top of the card, as a percent of the overlay height. */
  cardY: number;
  /** Card width as a percent of the overlay width. */
  cardWidth: number;
  /** Text size in pixels. */
  cardFontSize: number;
  /** Text color. `#ffffff` is the plain white line. */
  cardColor: string;
  cardAlign: "left" | "center" | "right";
  /** Text anchor on a custom card image, as a percent of that image. */
  cardTextX: number;
  cardTextY: number;
  /** Text width as a percent of the card image. */
  cardTextWidth: number;
  /** Draw the speech card on /overlay. Audio still plays when this is off. */
  cardShow: boolean;
  /** Name above the message, "Name: message", or the message alone. */
  cardNameLayout: TtsNameLayout;
  /** A missing saved value starts from the body color so an existing line does not change color. */
  cardNameColor: string;
  /** A missing saved value starts from the body size so an existing line does not change size. */
  cardNameSize: number;
  /** Colored plate behind the words. Also shows through a transparent card image. */
  cardPlate: boolean;
  cardPlateFill: string;
  cardPlateBorder: string;
  cardPlateBorderWidth: number;
  cardPlatePadding: number;
  /** Max width of the plate, in pixels. About 560 matches a compact top card. */
  cardPlateMaxWidth: number;
  /** 1 keeps the fill solid. Lower values leave the border and the words solid. */
  cardPlateOpacity: number;
  /** Corner radius in pixels. 0 is a sharp corner. 8 is the rounded plate. */
  cardPlateRadius: number;
  /** fixed stays at full width. fit shrinks to the line, up to that width. */
  cardWidthMode: TtsWidthMode;
  /** Outer line around the border. Off leaves the card unchanged. */
  cardOutline: boolean;
  cardOutlineColor: string;
  cardOutlineWidth: number;
  /** Line inside the border. Off leaves the card unchanged. */
  cardInset: boolean;
  cardInsetColor: string;
  cardInsetWidth: number;
  /** soft is the blurred text shadow. hard is a flat offset. none removes it. */
  cardShadow: TtsShadowStyle;
  cardShadowColor: string;
  cardShadowOffset: number;
  cardBadge: boolean;
  cardBadgeTwitch: string;
  cardBadgeYoutube: string;
  cardBadgeKick: string;
  cardBadgeTest: string;
  /** Badge text size in pixels. */
  cardBadgeSize: number;
  /** Badge text color. */
  cardBadgeColor: string;
  cardProgress: boolean;
  cardProgressFill: string;
  cardProgressTrack: string;
  cardProgressHeight: number;
  /** Message line height. */
  cardLineHeight: number;
  /** Short fade and slide when the card appears and hides. */
  cardMotion: boolean;
  /** smooth eases the fade and slide. stepped jumps that same move. */
  cardMotionStyle: TtsMotionStyle;
  /** Desktop playback device. Empty plays only through the overlay browser source. */
  outputDeviceId: string;
  pronunciations: Pronunciation[];
  maxChars: number;
  /** Cap for thank-you and alert lines. Chat lines use maxChars. */
  alertMaxChars: number;
  maxQueue: number;
  cooldownMs: number;
  userCooldownMs: number;
  maxAgeSec: number;
  maxPlaySec: number;
  broadcasterExempt: boolean;
  volume: number;
  gainDb: number;
  commandAudience: "everyone" | "subs" | "vips" | "mods";
  bitsMin: number;
  superChatMin: number;
  giftWindowSec: number;
  raidDelaySec: number;
  alertPerMinute: number;
  blockedWords: string[];
  blockedUsers: string[];
  /** Speak follow, sub, raid, cheer, redeem, and Super Chat lines. */
  /** Which thank-you lines are on. Empty means none, even if events is set. */
  eventKinds: string[];
  events: boolean;
  /** Include the subscriber's own message when one was sent. */
  readSubMessage: boolean;
  /** One-time prompt when an external service was already configured. */
  dismissedBuiltinBanner: boolean;
  engine: "piper" | "system" | "espeak";
  /** True once a person has saved the sliders. A new install takes the voice file's defaults. */
  scalesCustom: boolean;
  templates: TtsTemplates;
  triggerPlatforms: Record<TtsTrigger, PlatformFlags>;
  /** Character voice id, or empty for the plain voice. A missing file still loads. */
  characterVoice: string;
  /** Semitones, from −12 to +12. */
  characterPitch: number;
  /** Piper lengthScale for character lines. Null follows the base lengthScale. */
  characterLengthScale: number | null;
  /** How strongly the index pulls the conversion. Hidden until the voice engine exists. */
  characterIndexRate: number;
  /** auto, cpu, cuda, rocm, or mps. The engine is not installed by this field. */
  characterDevice: CharacterDevice;
  /** Empty uses the per-OS folder beside the sounds folder. */
  characterVoicesDir: string;
  /** On by default. Off stops the helper and sends character-voiced Ask answers to chat text. */
  characterVoiceEngineEnabled: boolean;
  /**
   * fp32 by default. fp16 asks the helper for half precision, which only a
   * CUDA or ROCm helper can use; CPU and MPS run fp32 whatever this says.
   */
  characterVoicePrecision: CharacterPrecision;
}

export interface PlatformFlags {
  twitch: boolean;
  youtube: boolean;
  kick: boolean;
}

export const TTS_TRIGGERS = ["command", "follow", "sub", "resub", "subgift", "raid", "cheer", "redemption", "superchat", "stream-online", "stream-offline"] as const;

export type TtsTrigger = (typeof TTS_TRIGGERS)[number];

export type TtsTemplateKey = "follow" | "sub" | "resub" | "subgift" | "subgiftGroup" | "raid" | "cheer" | "superchat" | "redemption" | "stream-online" | "stream-offline";

export type TtsTemplates = Record<TtsTemplateKey, string>;

export const DEFAULT_TEMPLATES: TtsTemplates = {
  follow: "{name} followed.",
  sub: "{name} subscribed. {message}",
  resub: "{name} subscribed for {months} months. {message}",
  subgift: "{name} gifted a sub.",
  subgiftGroup: "{name} gifted {count} subs.",
  raid: "{name} raided with {count} viewers.",
  cheer: "{name} cheered {count}.",
  superchat: "{name} sent a Super Chat. {message}",
  redemption: "{name} redeemed {message}.",
  "stream-online": "Stream started.",
  "stream-offline": "Stream ended.",
};

export function defaultTriggerPlatforms(): Record<TtsTrigger, PlatformFlags> {
  return {
    command: { twitch: true, youtube: true, kick: true },
    follow: { twitch: true, youtube: true, kick: true },
    sub: { twitch: true, youtube: true, kick: true },
    resub: { twitch: true, youtube: true, kick: true },
    subgift: { twitch: true, youtube: true, kick: true },
    raid: { twitch: true, youtube: true, kick: true },
    cheer: { twitch: true, youtube: true, kick: true },
    redemption: { twitch: true, youtube: true, kick: true },
    superchat: { twitch: true, youtube: true, kick: true },
    "stream-online": { twitch: true, youtube: true, kick: false },
    "stream-offline": { twitch: true, youtube: true, kick: false },
  };
}

/** Home of the speech card. Ask uses this place unless a character saves another one. */
export const SPEECH_CARD_HOME = { x: 50, y: 8 } as const;

/** Piper's lengthScale range. The base voice and a character's own pace share it. */
export const LENGTH_SCALE_MIN = 0.5;
export const LENGTH_SCALE_MAX = 2;

export const DEFAULT_BUILTIN_TTS: BuiltinTtsSettings = {
  mode: "builtin",
  piperBin: "",
  modelPath: "",
  speakerName: "",
  lengthScale: 1.15,
  noiseScale: 0.3,
  noiseW: 0.3,
  sentenceSilence: 0.3,
  cardFontId: "",
  cardSmoothing: true,
  cardImagePath: "",
  cardX: SPEECH_CARD_HOME.x,
  cardY: SPEECH_CARD_HOME.y,
  cardWidth: 70,
  cardFontSize: 42,
  cardColor: "#ffffff",
  cardAlign: "center",
  cardTextX: 50,
  cardTextY: 50,
  cardTextWidth: 90,
  cardShow: true,
  cardNameLayout: "name-message",
  cardNameColor: "#ffffff",
  cardNameSize: 42,
  cardPlate: true,
  cardPlateFill: "#1c1c1f",
  cardPlateBorder: "#3a3a40",
  cardPlateBorderWidth: 2,
  cardPlatePadding: 16,
  cardPlateMaxWidth: 560,
  cardPlateOpacity: 1,
  cardPlateRadius: 8,
  cardWidthMode: "fixed",
  cardOutline: false,
  cardOutlineColor: "#000000",
  cardOutlineWidth: 2,
  cardInset: false,
  cardInsetColor: "#ffffff",
  cardInsetWidth: 2,
  cardShadow: "soft",
  cardShadowColor: "#000000",
  cardShadowOffset: 4,
  cardBadge: true,
  cardBadgeTwitch: "#9146ff",
  cardBadgeYoutube: "#ff0000",
  cardBadgeKick: "#53fc18",
  cardBadgeTest: "#7a7a80",
  cardBadgeSize: 12,
  cardBadgeColor: "#111111",
  cardProgress: true,
  cardProgressFill: "#e6e6e6",
  cardProgressTrack: "#4a4a52",
  cardProgressHeight: 6,
  cardLineHeight: 1.25,
  cardMotion: true,
  cardMotionStyle: "smooth",
  outputDeviceId: "",
  pronunciations: [],
  maxChars: 200,
  alertMaxChars: 600,
  maxQueue: 20,
  cooldownMs: 0,
  userCooldownMs: 15_000,
  maxAgeSec: 120,
  maxPlaySec: 30,
  broadcasterExempt: true,
  volume: 100,
  gainDb: 0,
  commandAudience: "everyone",
  bitsMin: 0,
  superChatMin: 0,
  giftWindowSec: 4,
  raidDelaySec: 0,
  alertPerMinute: 8,
  blockedWords: [],
  blockedUsers: [],
  eventKinds: [],
  events: false,
  readSubMessage: true,
  dismissedBuiltinBanner: false,
  engine: "piper",
  scalesCustom: false,
  templates: { ...DEFAULT_TEMPLATES },
  triggerPlatforms: defaultTriggerPlatforms(),
  characterVoice: "",
  characterPitch: 0,
  characterLengthScale: null,
  characterIndexRate: 0.5,
  characterDevice: "auto",
  characterVoicesDir: "",
  characterVoiceEngineEnabled: true,
  characterVoicePrecision: "fp32",
};

export function normalizeBuiltinTts(value: unknown): BuiltinTtsSettings {
  const row = value && typeof value === "object" ? (value as Partial<BuiltinTtsSettings>) : {};
  return {
    mode: row.mode === "external" ? "external" : "builtin",
    piperBin: cleanPath(row.piperBin),
    modelPath: cleanPath(row.modelPath),
    speakerName: cleanLabel(row.speakerName, 80),
    lengthScale: clampNum(row.lengthScale, LENGTH_SCALE_MIN, LENGTH_SCALE_MAX, DEFAULT_BUILTIN_TTS.lengthScale),
    noiseScale: clampNum(row.noiseScale, 0, 1, DEFAULT_BUILTIN_TTS.noiseScale),
    noiseW: clampNum(row.noiseW, 0, 1, DEFAULT_BUILTIN_TTS.noiseW),
    sentenceSilence: clampNum(row.sentenceSilence, 0, 2, DEFAULT_BUILTIN_TTS.sentenceSilence),
    cardFontId: fontIdOf(row.cardFontId),
    cardSmoothing: row.cardSmoothing !== false,
    cardImagePath: cleanPath(row.cardImagePath),
    cardX: clampInt(row.cardX, 0, 100, DEFAULT_BUILTIN_TTS.cardX),
    cardY: clampInt(row.cardY, 0, 90, DEFAULT_BUILTIN_TTS.cardY),
    cardWidth: clampInt(row.cardWidth, 10, 100, DEFAULT_BUILTIN_TTS.cardWidth),
    cardFontSize: clampInt(row.cardFontSize, 12, 160, DEFAULT_BUILTIN_TTS.cardFontSize),
    cardColor: cleanColor(row.cardColor),
    cardAlign: row.cardAlign === "left" || row.cardAlign === "right" ? row.cardAlign : "center",
    cardTextX: clampInt(row.cardTextX, 0, 100, DEFAULT_BUILTIN_TTS.cardTextX),
    cardTextY: clampInt(row.cardTextY, 0, 100, DEFAULT_BUILTIN_TTS.cardTextY),
    cardTextWidth: clampInt(row.cardTextWidth, 10, 100, DEFAULT_BUILTIN_TTS.cardTextWidth),
    cardShow: row.cardShow !== false,
    cardNameLayout: row.cardNameLayout === "name-above" || row.cardNameLayout === "message" ? row.cardNameLayout : "name-message",
    cardNameColor: row.cardNameColor == null || row.cardNameColor === "" ? bodyColor(row) : cleanColor(row.cardNameColor, bodyColor(row)),
    cardNameSize: row.cardNameSize == null ? bodySize(row) : clampInt(row.cardNameSize, 12, 160, bodySize(row)),
    cardPlate: row.cardPlate !== false,
    cardPlateFill: cleanColor(row.cardPlateFill, DEFAULT_BUILTIN_TTS.cardPlateFill),
    cardPlateBorder: cleanColor(row.cardPlateBorder, DEFAULT_BUILTIN_TTS.cardPlateBorder),
    cardPlateBorderWidth: clampInt(row.cardPlateBorderWidth, 0, 24, DEFAULT_BUILTIN_TTS.cardPlateBorderWidth),
    cardPlatePadding: clampInt(row.cardPlatePadding, 0, 80, DEFAULT_BUILTIN_TTS.cardPlatePadding),
    cardPlateMaxWidth: clampInt(row.cardPlateMaxWidth, 160, 1600, DEFAULT_BUILTIN_TTS.cardPlateMaxWidth),
    cardPlateOpacity: clampNum(row.cardPlateOpacity, 0, 1, DEFAULT_BUILTIN_TTS.cardPlateOpacity),
    cardPlateRadius: clampInt(row.cardPlateRadius, 0, 64, DEFAULT_BUILTIN_TTS.cardPlateRadius),
    cardWidthMode: row.cardWidthMode === "fit" ? "fit" : "fixed",
    cardOutline: row.cardOutline === true,
    cardOutlineColor: cleanColor(row.cardOutlineColor, DEFAULT_BUILTIN_TTS.cardOutlineColor),
    cardOutlineWidth: clampInt(row.cardOutlineWidth, 0, 24, DEFAULT_BUILTIN_TTS.cardOutlineWidth),
    cardInset: row.cardInset === true,
    cardInsetColor: cleanColor(row.cardInsetColor, DEFAULT_BUILTIN_TTS.cardInsetColor),
    cardInsetWidth: clampInt(row.cardInsetWidth, 0, 24, DEFAULT_BUILTIN_TTS.cardInsetWidth),
    cardShadow: row.cardShadow === "hard" || row.cardShadow === "none" ? row.cardShadow : "soft",
    cardShadowColor: cleanColor(row.cardShadowColor, DEFAULT_BUILTIN_TTS.cardShadowColor),
    cardShadowOffset: clampInt(row.cardShadowOffset, 0, 48, DEFAULT_BUILTIN_TTS.cardShadowOffset),
    cardBadge: row.cardBadge !== false,
    cardBadgeTwitch: cleanColor(row.cardBadgeTwitch, DEFAULT_BUILTIN_TTS.cardBadgeTwitch),
    cardBadgeYoutube: cleanColor(row.cardBadgeYoutube, DEFAULT_BUILTIN_TTS.cardBadgeYoutube),
    cardBadgeKick: cleanColor(row.cardBadgeKick, DEFAULT_BUILTIN_TTS.cardBadgeKick),
    cardBadgeTest: cleanColor(row.cardBadgeTest, DEFAULT_BUILTIN_TTS.cardBadgeTest),
    cardBadgeSize: clampInt(row.cardBadgeSize, 10, 28, DEFAULT_BUILTIN_TTS.cardBadgeSize),
    cardBadgeColor: cleanColor(row.cardBadgeColor, DEFAULT_BUILTIN_TTS.cardBadgeColor),
    cardProgress: row.cardProgress !== false,
    cardProgressFill: cleanColor(row.cardProgressFill, DEFAULT_BUILTIN_TTS.cardProgressFill),
    cardProgressTrack: cleanColor(row.cardProgressTrack, DEFAULT_BUILTIN_TTS.cardProgressTrack),
    cardProgressHeight: clampInt(row.cardProgressHeight, 2, 24, DEFAULT_BUILTIN_TTS.cardProgressHeight),
    cardLineHeight: clampNum(row.cardLineHeight, 1, 2, DEFAULT_BUILTIN_TTS.cardLineHeight),
    cardMotion: row.cardMotion !== false,
    cardMotionStyle: row.cardMotionStyle === "stepped" ? "stepped" : "smooth",
    outputDeviceId: cleanLabel(row.outputDeviceId, 200),
    pronunciations: readPronunciations(row.pronunciations),
    maxChars: clampInt(row.maxChars, 20, 1000, DEFAULT_BUILTIN_TTS.maxChars),
    alertMaxChars: clampInt(row.alertMaxChars, 20, 1000, DEFAULT_BUILTIN_TTS.alertMaxChars),
    maxQueue: clampInt(row.maxQueue, 1, 100, DEFAULT_BUILTIN_TTS.maxQueue),
    cooldownMs: clampInt(row.cooldownMs, 0, 120_000, DEFAULT_BUILTIN_TTS.cooldownMs),
    userCooldownMs: clampInt(row.userCooldownMs, 0, 120_000, DEFAULT_BUILTIN_TTS.userCooldownMs),
    maxAgeSec: clampInt(row.maxAgeSec, 5, 3600, DEFAULT_BUILTIN_TTS.maxAgeSec),
    maxPlaySec: clampInt(row.maxPlaySec, 1, 120, DEFAULT_BUILTIN_TTS.maxPlaySec),
    broadcasterExempt: row.broadcasterExempt !== false,
    volume: clampInt(row.volume, 0, 100, DEFAULT_BUILTIN_TTS.volume),
    gainDb: clampNum(row.gainDb, -20, 20, DEFAULT_BUILTIN_TTS.gainDb),
    commandAudience: row.commandAudience === "subs" || row.commandAudience === "vips" || row.commandAudience === "mods" ? row.commandAudience : "everyone",
    bitsMin: clampInt(row.bitsMin, 0, 100_000, DEFAULT_BUILTIN_TTS.bitsMin),
    superChatMin: clampNum(row.superChatMin, 0, 1000, DEFAULT_BUILTIN_TTS.superChatMin),
    giftWindowSec: clampInt(row.giftWindowSec, 1, 60, DEFAULT_BUILTIN_TTS.giftWindowSec),
    raidDelaySec: clampInt(row.raidDelaySec, 0, 120, DEFAULT_BUILTIN_TTS.raidDelaySec),
    alertPerMinute: clampInt(row.alertPerMinute, 1, 60, DEFAULT_BUILTIN_TTS.alertPerMinute),
    blockedWords: readWords(row.blockedWords),
    blockedUsers: readWords(row.blockedUsers),
    eventKinds: readWords(row.eventKinds).filter((kind) => kind in EVENT_TEMPLATES || kind === "subgift"),
    events: row.events === true,
    readSubMessage: row.readSubMessage !== false,
    dismissedBuiltinBanner: row.dismissedBuiltinBanner === true,
    engine: row.engine === "system" || row.engine === "espeak" ? row.engine : "piper",
    scalesCustom: scalesWereSaved(row),
    templates: readTemplates(row.templates),
    triggerPlatforms: readTriggerPlatforms(row.triggerPlatforms),
    characterVoice: normalizeCharacterVoiceId(row.characterVoice),
    characterPitch: normalizeCharacterPitch(row.characterPitch),
    characterLengthScale: normalizeCharacterLengthScale(row.characterLengthScale),
    characterIndexRate: normalizeCharacterIndexRate(row.characterIndexRate),
    characterDevice: normalizeCharacterDevice(row.characterDevice),
    characterVoicesDir: normalizeCharacterVoicesDir(row.characterVoicesDir),
    // Additive field: only an explicit stored false disables the engine.
    characterVoiceEngineEnabled: row.characterVoiceEngineEnabled !== false,
    // Additive field: only an exact "fp16" is half precision; anything else is fp32.
    characterVoicePrecision: normalizeCharacterPrecision(row.characterVoicePrecision),
  };
}

/** Null means the base voice. A real number is clamped to the same range as lengthScale. */
export function normalizeCharacterLengthScale(value: unknown): number | null {
  if (value == null || value === "") return null;
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(numeric)) return null;
  return clampNum(numeric, LENGTH_SCALE_MIN, LENGTH_SCALE_MAX, DEFAULT_BUILTIN_TTS.lengthScale);
}

/**
 * The lengthScale one character line uses before conversion. A persona override
 * wins, then the Speech page's character scale, then the base scale. Lines
 * without a character voice use the base scale and never call this.
 */
export function resolvedCharacterLengthScale(
  settings: Pick<BuiltinTtsSettings, "lengthScale" | "characterLengthScale">,
  personaLengthScale: number | null = null,
): number {
  const value = personaLengthScale ?? settings.characterLengthScale ?? settings.lengthScale;
  return clampNum(value, LENGTH_SCALE_MIN, LENGTH_SCALE_MAX, settings.lengthScale);
}

/** speaker_id_map values are Piper speaker indexes. Names are the keys. */
export function readSpeakerMap(value: unknown): Record<string, number> {
  const row = value && typeof value === "object" ? (value as { speaker_id_map?: unknown }).speaker_id_map : undefined;
  const map = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
  const speakers: Record<string, number> = {};
  for (const [name, id] of Object.entries(map)) {
    const label = name.trim();
    if (!label || label.length > 80) continue;
    const numeric = typeof id === "number" ? id : Number(id);
    if (!Number.isInteger(numeric) || numeric < 0 || numeric > 999) continue;
    speakers[label] = numeric;
  }
  return speakers;
}

export function speakerIdForName(map: Record<string, number>, name: string): number | null {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  for (const [label, id] of Object.entries(map)) {
    if (label.toLowerCase() === wanted) return id;
  }
  return null;
}

export function piperArgs(settings: BuiltinTtsSettings, speakerId: number | null, outputFile: string): string[] {
  const args = [
    "--model",
    settings.modelPath,
    "--output_file",
    outputFile,
    "--length_scale",
    String(settings.lengthScale),
    "--noise_scale",
    String(settings.noiseScale),
    "--noise_w",
    String(settings.noiseW),
    "--sentence_silence",
    String(settings.sentenceSilence),
    "--quiet",
  ];
  if (speakerId != null) args.push("--speaker", String(speakerId));
  return args;
}

export function espeakArgs(outputFile: string): string[] {
  return ["-w", outputFile, "--"];
}

/** Official Piper release assets. The app does not ship the binary. */
export function piperReleaseAsset(platform: NodeJS.Platform, arch: string): { url: string; archive: string } | null {
  const name =
    platform === "linux" && arch === "x64"
      ? "piper_linux_x86_64.tar.gz"
      : platform === "linux" && arch === "arm64"
        ? "piper_linux_aarch64.tar.gz"
        : platform === "win32" && arch === "x64"
          ? "piper_windows_amd64.zip"
          : platform === "darwin" && arch === "arm64"
            ? "piper_macos_aarch64.tar.gz"
            : platform === "darwin" && arch === "x64"
              ? "piper_macos_x64.tar.gz"
              : "";
  if (!name) return null;
  return {
    archive: name,
    url: `https://github.com/rhasspy/piper/releases/download/2023.11.14-2/${name}`,
  };
}

export function applyPronunciations(text: string, rules: readonly Pronunciation[]): string {
  let next = text;
  for (const rule of rules) {
    if (!rule.from) continue;
    const pattern = new RegExp(`\\b${escapeRegExp(rule.from)}\\b`, "gi");
    next = next.replace(pattern, rule.to);
  }
  return next;
}

export function screenTtsLine(
  text: string,
  settings: BuiltinTtsSettings,
  now: {
    queueLength: number;
    lastAcceptedAt: number;
    nowMs: number;
    lastUserAt?: number;
    exempt?: boolean;
    alert?: boolean;
  },
): { ok: true; text: string; display: string } | { ok: false; reason: string } {
  const prepared = prepareTtsText(text, settings, now.alert === true);
  if ("reason" in prepared) return prepared;
  if (!now.exempt && now.queueLength >= settings.maxQueue) return { ok: false, reason: "queue full" };
  if (!now.exempt && settings.cooldownMs > 0 && now.lastAcceptedAt > 0 && now.nowMs - now.lastAcceptedAt < settings.cooldownMs) {
    return { ok: false, reason: "cooldown" };
  }
  if (!now.exempt && settings.userCooldownMs > 0 && (now.lastUserAt ?? 0) > 0 && now.nowMs - (now.lastUserAt ?? 0) < settings.userCooldownMs) {
    return { ok: false, reason: "cooldown" };
  }
  return { ok: true, text: prepared.spoken, display: prepared.display };
}

/** On-screen text stays as written. Only the spoken copy is respelled. */
export function prepareTtsText(
  text: string,
  settings: BuiltinTtsSettings,
  alert = false,
): { display: string; spoken: string } | { ok: false; reason: string } {
  let display = stripReply(text).replace(/\s+/g, " ").trim();
  if (!display) return { ok: false, reason: "empty" };
  if (display.startsWith("!")) return { ok: false, reason: "command" };
  if (hasLink(display)) return { ok: false, reason: "link" };
  display = collapseRepeats(display, 3);
  const cap = alert ? settings.alertMaxChars : settings.maxChars;
  if (display.length > cap) return { ok: false, reason: "too long" };
  if (matchesBlock(display, settings.blockedWords)) return { ok: false, reason: "blocked" };
  return { display, spoken: applyPronunciations(display, settings.pronunciations) };
}

export function matchesBlock(text: string, words: readonly string[]): boolean {
  const plain = text.toLowerCase();
  const compact = plain.replace(/[^a-z0-9]+/g, "");
  for (const word of words) {
    const rule = word.trim();
    if (!rule) continue;
    if (rule.startsWith("/") && rule.endsWith("/") && rule.length > 2) {
      try {
        if (new RegExp(rule.slice(1, -1), "i").test(text)) return true;
      } catch {
        continue;
      }
      continue;
    }
    const needle = rule.toLowerCase();
    if (plain.includes(needle)) return true;
    const tight = needle.replace(/[^a-z0-9]+/g, "");
    if (tight && compact.includes(tight)) return true;
  }
  return false;
}

export type TtsChatCommand = { kind: "skip" } | { kind: "clear" } | { kind: "say"; text: string } | { kind: "ignore" };

/** `!tts <message>`, plus `!ttsskip` / `!skiptts` and `!ttsclear` / `!cleartts`. */
export function parseTtsChatCommand(text: string): TtsChatCommand | null {
  const trimmed = text.trim();
  if (/^!(?:ttsskip|skiptts)$/i.test(trimmed)) return { kind: "skip" };
  if (/^!(?:ttsclear|cleartts)$/i.test(trimmed)) return { kind: "clear" };
  const match = /^!tts\b\s*(.*)$/i.exec(trimmed);
  if (!match) return null;
  const rest = (match[1] ?? "").trim();
  if (/^skip$/i.test(rest)) return { kind: "skip" };
  if (/^clear$/i.test(rest)) return { kind: "clear" };
  if (!rest) return null;
  return { kind: "say", text: rest };
}

export function audienceAllows(audience: BuiltinTtsSettings["commandAudience"], kinds: readonly string[]): boolean {
  const staff = kinds.includes("mod") || kinds.includes("broadcaster") || kinds.includes("owner");
  if (audience === "mods") return staff;
  if (audience === "vips") return staff || kinds.includes("vip");
  if (audience === "subs") return staff || kinds.includes("vip") || kinds.includes("sub");
  return true;
}

function stripReply(text: string): string {
  return text.replace(/^@\S+\s*/, "");
}

function hasLink(text: string): boolean {
  return /\bhttps?:\/\/|www\.\S+/i.test(text);
}

function collapseRepeats(text: string, max: number): string {
  return text.replace(/(.)\1{2,}/g, (run, char: string) => char.repeat(Math.min(run.length, max)));
}

function scalesWereSaved(row: Partial<BuiltinTtsSettings>): boolean {
  if (row.scalesCustom === true) return true;
  if (row.scalesCustom === false) return false;
  return "lengthScale" in row || "noiseScale" in row || "noiseW" in row;
}

function readTemplates(value: unknown): TtsTemplates {
  const row = value && typeof value === "object" ? (value as Partial<TtsTemplates>) : {};
  const next = { ...DEFAULT_TEMPLATES };
  for (const key of Object.keys(DEFAULT_TEMPLATES) as TtsTemplateKey[]) {
    const text = cleanLabel(row[key], 240);
    if (text) next[key] = text;
  }
  return next;
}

function readTriggerPlatforms(value: unknown): Record<TtsTrigger, PlatformFlags> {
  const next = defaultTriggerPlatforms();
  const row = value && typeof value === "object" ? (value as Partial<Record<TtsTrigger, Partial<PlatformFlags>>>) : {};
  for (const key of TTS_TRIGGERS) {
    const flags = row[key];
    if (!flags || typeof flags !== "object") continue;
    next[key] = {
      twitch: flags.twitch !== false,
      youtube: flags.youtube !== false,
      kick: flags.kick !== false,
    };
  }
  return next;
}

function readPronunciations(value: unknown): Pronunciation[] {
  if (!Array.isArray(value)) return [];
  const rules: Pronunciation[] = [];
  for (const item of value) {
    const row = item && typeof item === "object" ? (item as Partial<Pronunciation>) : null;
    const from = cleanLabel(row?.from, 40);
    const to = cleanLabel(row?.to, 80);
    if (!from) continue;
    rules.push({ from, to });
    if (rules.length >= 200) break;
  }
  return rules;
}

function readWords(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const words: string[] = [];
  for (const item of value) {
    const word = cleanLabel(item, 40);
    if (!word) continue;
    words.push(word);
    if (words.length >= 100) break;
  }
  return words;
}

function cleanPath(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (!text || text.length > 500 || text.includes("\0")) return "";
  return text;
}

function cleanLabel(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanColor(value: unknown, fallback = DEFAULT_BUILTIN_TTS.cardColor): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(text)) return text;
  if (/^#[0-9a-f]{3}$/.test(text)) return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`;
  return fallback;
}

function bodyColor(row: Partial<BuiltinTtsSettings>): string {
  return cleanColor(row.cardColor, DEFAULT_BUILTIN_TTS.cardColor);
}

function bodySize(row: Partial<BuiltinTtsSettings>): number {
  return clampInt(row.cardFontSize, 12, 160, DEFAULT_BUILTIN_TTS.cardFontSize);
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, Math.round(numeric * 100) / 100));
}


/** Level written onto the overlay speech element. Gain is applied, then clamped to the element range. */
export function ttsOverlayVolume(settings: Pick<BuiltinTtsSettings, "volume" | "gainDb">): number {
  const gain = Math.pow(10, (Number.isFinite(settings.gainDb) ? settings.gainDb : 0) / 20);
  const level = (settings.volume / 100) * gain;
  if (!Number.isFinite(level)) return 0;
  return Math.max(0, Math.min(1, level));
}

export interface TtsCardLayout {
  /** True when the page should keep the original plain text line. */
  legacy: boolean;
  image: boolean;
  show: boolean;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  fontId: string;
  smoothing: boolean;
  color: string;
  align: "left" | "center" | "right";
  textX: number;
  textY: number;
  textWidth: number;
  nameLayout: TtsNameLayout;
  nameColor: string;
  nameSize: number;
  plate: boolean;
  plateFill: string;
  plateBorder: string;
  plateBorderWidth: number;
  platePadding: number;
  plateMaxWidth: number;
  plateOpacity: number;
  plateRadius: number;
  widthMode: TtsWidthMode;
  outline: boolean;
  outlineColor: string;
  outlineWidth: number;
  inset: boolean;
  insetColor: string;
  insetWidth: number;
  shadow: TtsShadowStyle;
  shadowColor: string;
  shadowOffset: number;
  badge: boolean;
  badgeTwitch: string;
  badgeYoutube: string;
  badgeKick: string;
  badgeTest: string;
  badgeSize: number;
  badgeColor: string;
  progress: boolean;
  progressFill: string;
  progressTrack: string;
  progressHeight: number;
  lineHeight: number;
  motion: boolean;
  motionStyle: TtsMotionStyle;
}

/** `imageReady` is true only when a card file is on disk and safe to serve. */
export function ttsCardLayout(settings: BuiltinTtsSettings, imageReady: boolean): TtsCardLayout {
  const image = imageReady && settings.cardImagePath.length > 0;
  const layout: TtsCardLayout = {
    legacy: false,
    image,
    show: settings.cardShow,
    x: settings.cardX,
    y: settings.cardY,
    width: settings.cardWidth,
    fontSize: settings.cardFontSize,
    fontId: settings.cardFontId,
    smoothing: settings.cardSmoothing,
    color: settings.cardColor,
    align: settings.cardAlign,
    textX: settings.cardTextX,
    textY: settings.cardTextY,
    textWidth: settings.cardTextWidth,
    nameLayout: settings.cardNameLayout,
    nameColor: settings.cardNameColor,
    nameSize: settings.cardNameSize,
    plate: settings.cardPlate,
    plateFill: settings.cardPlateFill,
    plateBorder: settings.cardPlateBorder,
    plateBorderWidth: settings.cardPlateBorderWidth,
    platePadding: settings.cardPlatePadding,
    plateMaxWidth: settings.cardPlateMaxWidth,
    plateOpacity: settings.cardPlateOpacity,
    plateRadius: settings.cardPlateRadius,
    widthMode: settings.cardWidthMode,
    outline: settings.cardOutline,
    outlineColor: settings.cardOutlineColor,
    outlineWidth: settings.cardOutlineWidth,
    inset: settings.cardInset,
    insetColor: settings.cardInsetColor,
    insetWidth: settings.cardInsetWidth,
    shadow: settings.cardShadow,
    shadowColor: settings.cardShadowColor,
    shadowOffset: settings.cardShadowOffset,
    badge: settings.cardBadge,
    badgeTwitch: settings.cardBadgeTwitch,
    badgeYoutube: settings.cardBadgeYoutube,
    badgeKick: settings.cardBadgeKick,
    badgeTest: settings.cardBadgeTest,
    badgeSize: settings.cardBadgeSize,
    badgeColor: settings.cardBadgeColor,
    progress: settings.cardProgress,
    progressFill: settings.cardProgressFill,
    progressTrack: settings.cardProgressTrack,
    progressHeight: settings.cardProgressHeight,
    lineHeight: settings.cardLineHeight,
    motion: settings.cardMotion,
    motionStyle: settings.cardMotionStyle,
  };
  layout.legacy =
    !image &&
    !layout.plate &&
    !layout.badge &&
    !layout.progress &&
    !layout.motion &&
    layout.show &&
    layout.nameLayout === "name-message" &&
    layout.nameColor === layout.color &&
    layout.nameSize === layout.fontSize &&
    layout.x === DEFAULT_BUILTIN_TTS.cardX &&
    layout.y === DEFAULT_BUILTIN_TTS.cardY &&
    layout.width === DEFAULT_BUILTIN_TTS.cardWidth &&
    layout.fontSize === DEFAULT_BUILTIN_TTS.cardFontSize &&
    layout.color === DEFAULT_BUILTIN_TTS.cardColor &&
    layout.align === DEFAULT_BUILTIN_TTS.cardAlign &&
    layout.widthMode === "fixed" &&
    !layout.outline &&
    !layout.inset &&
    layout.shadow === "soft" &&
    layout.lineHeight === DEFAULT_BUILTIN_TTS.cardLineHeight;
  return layout;
}

/** Built-in chip labels. Anything else is left off the card. */
export function ttsBadgeLabel(platform: string): string {
  switch (platform.trim().toLowerCase()) {
    case "twitch":
      return "TW";
    case "youtube":
      return "YT";
    case "kick":
      return "Kick";
    case "test":
      return "TEST";
    default:
      return "";
  }
}

export function ttsBadgeColor(settings: Pick<BuiltinTtsSettings, "cardBadgeTwitch" | "cardBadgeYoutube" | "cardBadgeKick" | "cardBadgeTest">, platform: string): string {
  switch (platform.trim().toLowerCase()) {
    case "twitch":
      return settings.cardBadgeTwitch;
    case "youtube":
      return settings.cardBadgeYoutube;
    case "kick":
      return settings.cardBadgeKick;
    default:
      return settings.cardBadgeTest;
  }
}

/**
 * Fields the TTS form must not write unless the person changed them.
 * An empty box that was never cleared stays as it was saved.
 */
const TTS_TOUCH_KEYS = new Set<string>([
  "piperBin",
  "modelPath",
  "speakerName",
  "cardFontId",
  "cardSmoothing",
  "cardImagePath",
  "outputDeviceId",
  "cardX",
  "cardY",
  "cardWidth",
  "cardFontSize",
  "cardColor",
  "cardAlign",
  "cardTextX",
  "cardTextY",
  "cardTextWidth",
  "cardShow",
  "cardNameLayout",
  "cardNameColor",
  "cardNameSize",
  "cardPlate",
  "cardPlateFill",
  "cardPlateBorder",
  "cardPlateBorderWidth",
  "cardPlatePadding",
  "cardPlateMaxWidth",
  "cardPlateOpacity",
  "cardPlateRadius",
  "cardWidthMode",
  "cardOutline",
  "cardOutlineColor",
  "cardOutlineWidth",
  "cardInset",
  "cardInsetColor",
  "cardInsetWidth",
  "cardShadow",
  "cardShadowColor",
  "cardShadowOffset",
  "cardBadge",
  "cardBadgeTwitch",
  "cardBadgeYoutube",
  "cardBadgeKick",
  "cardBadgeTest",
  "cardBadgeSize",
  "cardBadgeColor",
  "cardProgress",
  "cardProgressFill",
  "cardProgressTrack",
  "cardProgressHeight",
  "cardLineHeight",
  "cardMotion",
  "cardMotionStyle",
  "pronunciations",
  "blockedWords",
  "templates",
  "lengthScale",
  "noiseScale",
  "noiseW",
  "sentenceSilence",
  "volume",
  "gainDb",
  "bitsMin",
  "superChatMin",
  "giftWindowSec",
  "raidDelaySec",
  "characterVoice",
  "characterPitch",
  "characterLengthScale",
  "characterIndexRate",
  "characterDevice",
  "characterVoicesDir",
  "characterVoiceEngineEnabled",
  "characterVoicePrecision",
]);

export function ttsSavePatch(form: Partial<BuiltinTtsSettings>, edited: readonly string[]): Partial<BuiltinTtsSettings> {
  const touched = new Set(edited);
  const patch: Partial<BuiltinTtsSettings> = {};
  if (form.mode === "builtin" || form.mode === "external") patch.mode = form.mode;
  for (const [key, value] of Object.entries(form) as [keyof BuiltinTtsSettings, BuiltinTtsSettings[keyof BuiltinTtsSettings]][]) {
    if (key === "mode") continue;
    if (TTS_TOUCH_KEYS.has(key) && !touched.has(key)) continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    patch[key] = value as never;
  }
  if (touched.has("lengthScale") || touched.has("noiseScale") || touched.has("noiseW") || touched.has("sentenceSilence")) {
    patch.scalesCustom = true;
  }
  return patch;
}

export const EVENT_TEMPLATES: Record<string, string> = {
  follow: DEFAULT_TEMPLATES.follow,
  sub: DEFAULT_TEMPLATES.sub,
  resub: DEFAULT_TEMPLATES.resub,
  subgift: DEFAULT_TEMPLATES.subgift,
  raid: DEFAULT_TEMPLATES.raid,
  cheer: DEFAULT_TEMPLATES.cheer,
  superchat: DEFAULT_TEMPLATES.superchat,
  redemption: DEFAULT_TEMPLATES.redemption,
  "stream-online": DEFAULT_TEMPLATES["stream-online"],
  "stream-offline": DEFAULT_TEMPLATES["stream-offline"],
};

export function renderEventLine(
  kind: string,
  fields: { user: string; amount: string; text: string; months?: string },
  templates: Partial<TtsTemplates> = DEFAULT_TEMPLATES,
): string {
  const custom = templates[kind as TtsTemplateKey]?.trim();
  const template = custom || DEFAULT_TEMPLATES[kind as TtsTemplateKey] || "{name}.";
  const name = fields.user || "Someone";
  const count = fields.amount || "";
  const months = fields.months || fields.amount || "";
  const message = fields.text || "";
  return template
    .replaceAll("{name}", name)
    .replaceAll("{user}", name)
    .replaceAll("{count}", count)
    .replaceAll("{amount}", count)
    .replaceAll("{months}", months)
    .replaceAll("{message}", message)
    .replaceAll("{text}", message)
    .replace(/\s+/g, " ")
    .trim();
}

/** A minimum of 0 accepts any amount. A positive minimum drops smaller amounts. */
export function amountAllows(min: number, amount: string): boolean {
  if (!(min > 0)) return true;
  const value = Number(String(amount).replace(/[^\d.]/g, ""));
  return Number.isFinite(value) && value >= min;
}

export function shouldSpeakEvent(input: {
  kind: string;
  platform: string;
  youtubeLive: boolean;
  enabled: boolean;
  platforms?: PlatformFlags;
}): boolean {
  if (!input.enabled) return false;
  if (input.kind === "membership" || input.kind === "gifted-membership") return false;
  if (!EVENT_TEMPLATES[input.kind]) return false;
  if (!triggerAllowed(input.platforms, input.platform)) return false;
  if (input.platform === "youtube" && input.kind === "sub" && !input.youtubeLive) return false;
  return true;
}

export function triggerAllowed(flags: PlatformFlags | undefined, platform: string): boolean {
  if (!flags) return true;
  if (platform === "twitch") return flags.twitch;
  if (platform === "youtube") return flags.youtube;
  if (platform === "kick") return flags.kick;
  return false;
}

export function nextScales(
  settings: Pick<BuiltinTtsSettings, "lengthScale" | "noiseScale" | "noiseW" | "scalesCustom">,
  inference: { lengthScale: number; noiseScale: number; noiseW: number } | null,
  reset: boolean,
): { lengthScale: number; noiseScale: number; noiseW: number; scalesCustom: boolean } {
  if (!reset && settings.scalesCustom) {
    return { lengthScale: settings.lengthScale, noiseScale: settings.noiseScale, noiseW: settings.noiseW, scalesCustom: true };
  }
  if (!inference) {
    return { lengthScale: settings.lengthScale, noiseScale: settings.noiseScale, noiseW: settings.noiseW, scalesCustom: reset ? false : settings.scalesCustom };
  }
  return { lengthScale: inference.lengthScale, noiseScale: inference.noiseScale, noiseW: inference.noiseW, scalesCustom: false };
}

export interface GiftBatch {
  user: string;
  count: number;
  at: number;
}

/** Group gifted subs from the same person that arrive inside the window. */
export function addGift(batches: GiftBatch[], user: string, now: number, windowMs: number): { batches: GiftBatch[]; ready: GiftBatch[] } {
  const ready = batches.filter((batch) => now - batch.at >= windowMs);
  const open = batches.filter((batch) => now - batch.at < windowMs).map((batch) => ({ ...batch }));
  const existing = open.find((batch) => batch.user.toLowerCase() === user.toLowerCase());
  if (existing) existing.count += 1;
  else open.push({ user, count: 1, at: now });
  return { batches: open, ready };
}

export function giftLine(batch: GiftBatch, templates: Partial<TtsTemplates> = DEFAULT_TEMPLATES): string {
  const anonymous = !batch.user || /^anonymous$/i.test(batch.user);
  const kind = batch.count === 1 ? "subgift" : "subgiftGroup";
  return renderEventLine(kind, { user: anonymous ? "" : batch.user, amount: String(batch.count), text: "" }, templates);
}

export function redeemSpeechText(action: string, userInput: string): string | null {
  if (action !== "tts") return null;
  const text = userInput.trim();
  return text || null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
