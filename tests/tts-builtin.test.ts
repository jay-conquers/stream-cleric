import { describe, expect, it } from "vitest";
import { checksumMatches } from "../src/shared/piper-release";
import { BuiltinQueue } from "../src/main/tts/builtin-queue";
import {
  DEFAULT_BUILTIN_TTS,
  normalizeBuiltinTts,
  normalizeCharacterLengthScale,
  resolvedCharacterLengthScale,
  ttsBadgeLabel,
  ttsCardLayout,
  ttsOverlayVolume,
  ttsSavePatch,
  addGift,
  applyPronunciations,
  giftLine,
  parseTtsChatCommand,
  piperArgs,
  piperReleaseAsset,
  readSpeakerMap,
  renderEventLine,
  screenTtsLine,
  amountAllows,
  shouldSpeakEvent,
  speakerIdForName,
} from "../src/shared/tts-builtin";

const voice = {
  ...DEFAULT_BUILTIN_TTS,
  mode: "builtin" as const,
  piperBin: "/opt/piper/piper",
  modelPath: "/voices/multi.onnx",
  speakerName: "Calm",
  lengthScale: 1.15,
  noiseScale: 0.3,
  noiseW: 0.3,
  sentenceSilence: 0.3,
  userCooldownMs: 0,
};

describe("built-in speech settings", () => {
  it("maps a speaker name and the Piper scales onto the program arguments", () => {
    const map = readSpeakerMap({ speaker_id_map: { Calm: 2, Bright: 4 } });
    expect(speakerIdForName(map, "calm")).toBe(2);
    expect(speakerIdForName(map, "missing")).toBeNull();
    expect(piperArgs(voice, 2, "/tmp/line.wav")).toEqual([
      "--model",
      "/voices/multi.onnx",
      "--output_file",
      "/tmp/line.wav",
      "--length_scale",
      "1.15",
      "--noise_scale",
      "0.3",
      "--noise_w",
      "0.3",
      "--sentence_silence",
      "0.3",
      "--quiet",
      "--speaker",
      "2",
    ]);
    const slower = piperArgs({ ...voice, lengthScale: 0.85 }, 2, "/tmp/line.wav");
    expect(slower[slower.indexOf("--length_scale") + 1]).toBe("0.85");
  });

  it("rejects a Piper archive whose checksum does not match", () => {
    expect(checksumMatches("piper_linux_x86_64.tar.gz", Buffer.from("not the archive"))).toBe(false);
  });

  it("names the Piper download for this computer and does not invent one for an unknown system", () => {
    expect(piperReleaseAsset("linux", "x64")?.archive).toBe("piper_linux_x86_64.tar.gz");
    expect(piperReleaseAsset("win32", "arm64")).toBeNull();
  });

  it("applies pronunciations and refuses lines that are too long, blocked, or commands", () => {
    expect(applyPronunciations("say gg now", [{ from: "gg", to: "good game" }])).toBe("say good game now");
    expect(screenTtsLine("hello", voice, { queueLength: 0, lastAcceptedAt: 0, nowMs: 1 }).ok).toBe(true);
    expect(screenTtsLine("!song", voice, { queueLength: 0, lastAcceptedAt: 0, nowMs: 1 })).toMatchObject({ ok: false, reason: "command" });
    expect(screenTtsLine("nope", { ...voice, blockedWords: ["nope"] }, { queueLength: 0, lastAcceptedAt: 0, nowMs: 1 })).toMatchObject({ ok: false, reason: "blocked" });
    expect(parseTtsChatCommand("!tts skip")).toEqual({ kind: "skip" });
    expect(parseTtsChatCommand("!tts clear")).toEqual({ kind: "clear" });
    expect(parseTtsChatCommand("!TTS hello there")).toEqual({ kind: "say", text: "hello there" });
    expect(parseTtsChatCommand("hello")).toBeNull();
  });
});

describe("character voice engine switch", () => {
  it("defaults on and only an explicit stored false disables it", () => {
    expect(DEFAULT_BUILTIN_TTS.characterVoiceEngineEnabled).toBe(true);
    expect(normalizeBuiltinTts({}).characterVoiceEngineEnabled).toBe(true);
    expect(normalizeBuiltinTts({ characterVoiceEngineEnabled: true }).characterVoiceEngineEnabled).toBe(true);
    expect(normalizeBuiltinTts({ characterVoiceEngineEnabled: false }).characterVoiceEngineEnabled).toBe(false);
    expect(normalizeBuiltinTts({ characterVoiceEngineEnabled: "false" }).characterVoiceEngineEnabled).toBe(true);
    expect(normalizeBuiltinTts({ characterVoiceEngineEnabled: 0 }).characterVoiceEngineEnabled).toBe(true);
  });

  it("writes the switch only when the form touched it", () => {
    expect(ttsSavePatch({ mode: "builtin", characterVoiceEngineEnabled: false }, ["characterVoiceEngineEnabled"])).toEqual({
      mode: "builtin",
      characterVoiceEngineEnabled: false,
    });
    expect(ttsSavePatch({ mode: "builtin", characterVoiceEngineEnabled: false }, [])).toEqual({ mode: "builtin" });
  });
});

describe("character voice precision", () => {
  it("defaults to fp32 and only an exact stored fp16 asks for half precision", () => {
    expect(DEFAULT_BUILTIN_TTS.characterVoicePrecision).toBe("fp32");
    expect(normalizeBuiltinTts({}).characterVoicePrecision).toBe("fp32");
    expect(normalizeBuiltinTts({ characterVoicePrecision: "fp16" }).characterVoicePrecision).toBe("fp16");
    expect(normalizeBuiltinTts({ characterVoicePrecision: "fp32" }).characterVoicePrecision).toBe("fp32");
    // Garbage never reaches the helper as fp16.
    expect(normalizeBuiltinTts({ characterVoicePrecision: "FP16" }).characterVoicePrecision).toBe("fp32");
    expect(normalizeBuiltinTts({ characterVoicePrecision: " fp16" }).characterVoicePrecision).toBe("fp32");
    expect(normalizeBuiltinTts({ characterVoicePrecision: "half" }).characterVoicePrecision).toBe("fp32");
    expect(normalizeBuiltinTts({ characterVoicePrecision: 16 }).characterVoicePrecision).toBe("fp32");
    expect(normalizeBuiltinTts({ characterVoicePrecision: true }).characterVoicePrecision).toBe("fp32");
    expect(normalizeBuiltinTts({ characterVoicePrecision: null }).characterVoicePrecision).toBe("fp32");
  });

  it("writes the precision only when the form touched it", () => {
    expect(ttsSavePatch({ mode: "builtin", characterVoicePrecision: "fp16" }, ["characterVoicePrecision"])).toEqual({
      mode: "builtin",
      characterVoicePrecision: "fp16",
    });
    expect(ttsSavePatch({ mode: "builtin", characterVoicePrecision: "fp16" }, [])).toEqual({ mode: "builtin" });
    expect(ttsSavePatch({ mode: "builtin", characterVoicePrecision: "fp32" }, ["characterVoicePrecision", "characterPitch"])).toEqual({
      mode: "builtin",
      characterVoicePrecision: "fp32",
    });
  });
});

describe("character length scale", () => {
  it("round-trips the Speech character scale and loads a missing one as null", () => {
    expect(DEFAULT_BUILTIN_TTS.characterLengthScale).toBeNull();
    expect(normalizeBuiltinTts({}).characterLengthScale).toBeNull();
    expect(normalizeBuiltinTts({ characterLengthScale: 0.85 }).characterLengthScale).toBe(0.85);
    expect(normalizeBuiltinTts({ characterLengthScale: "" }).characterLengthScale).toBeNull();
    expect(normalizeBuiltinTts({ characterLengthScale: "nope" }).characterLengthScale).toBeNull();
    expect(normalizeBuiltinTts({ characterLengthScale: 99 }).characterLengthScale).toBe(2);
    expect(normalizeBuiltinTts({ characterLengthScale: 0.1 }).characterLengthScale).toBe(0.5);
    expect(ttsSavePatch({ mode: "builtin", characterLengthScale: null }, ["characterLengthScale"])).toEqual({
      mode: "builtin",
      characterLengthScale: null,
    });
    expect(ttsSavePatch({ mode: "builtin", characterLengthScale: null }, [])).toEqual({ mode: "builtin" });
    expect(normalizeCharacterLengthScale("0.75")).toBe(0.75);
  });

  it("resolves persona, then the Speech character scale, then the base scale", () => {
    const base = { lengthScale: 1.15, characterLengthScale: null };
    expect(resolvedCharacterLengthScale(base)).toBe(1.15);
    expect(resolvedCharacterLengthScale({ ...base, characterLengthScale: 0.9 })).toBe(0.9);
    expect(resolvedCharacterLengthScale({ ...base, characterLengthScale: 0.9 }, 0.75)).toBe(0.75);
    expect(resolvedCharacterLengthScale({ ...base, characterLengthScale: 0.9 }, null)).toBe(0.9);
    expect(resolvedCharacterLengthScale({ ...base, characterLengthScale: 0.9 }, 8)).toBe(2);
  });
});

describe("speech card and save", () => {
  it("keeps an older file on the plain text line and does not blank paths the form did not change", () => {
    const loaded = normalizeBuiltinTts({
      piperBin: "/opt/piper/piper",
      modelPath: "/voices/multi.onnx",
      speakerName: "Calm",
      cardFontPath: "/fonts/card.ttf",
      cardFontId: "a".repeat(32),
    });
    expect(loaded.piperBin).toBe("/opt/piper/piper");
    expect(loaded.modelPath).toBe("/voices/multi.onnx");
    expect(loaded.speakerName).toBe("Calm");
    expect(loaded.cardFontId).toBe("a".repeat(32));
    expect("cardFontPath" in loaded).toBe(false);
    expect(loaded.cardImagePath).toBe("");
    expect(loaded.cardX).toBe(50);
    expect(loaded.cardY).toBe(8);
    expect(loaded.cardWidth).toBe(70);
    expect(loaded.cardFontSize).toBe(42);
    expect(loaded.cardColor).toBe("#ffffff");
    expect(loaded.cardNameColor).toBe("#ffffff");
    expect(loaded.cardNameSize).toBe(42);
    expect(loaded.cardShow).toBe(true);
    expect(loaded.cardPlate).toBe(true);
    expect(loaded.cardPlateFill).toBe("#1c1c1f");
    expect(loaded.cardPlateMaxWidth).toBe(560);
    expect(loaded.cardPlateOpacity).toBe(1);
    expect(loaded.cardPlateRadius).toBe(8);
    expect(loaded.cardWidthMode).toBe("fixed");
    expect(loaded.cardOutline).toBe(false);
    expect(loaded.cardInset).toBe(false);
    expect(loaded.cardShadow).toBe("soft");
    expect(loaded.cardBadgeSize).toBe(12);
    expect(loaded.cardBadgeColor).toBe("#111111");
    expect(loaded.cardLineHeight).toBe(1.25);
    expect(loaded.cardMotionStyle).toBe("smooth");
    expect(loaded.cardBadge).toBe(true);
    expect(loaded.cardBadgeTwitch).toBe("#9146ff");
    expect(loaded.cardBadgeYoutube).toBe("#ff0000");
    expect(loaded.cardBadgeKick).toBe("#53fc18");
    expect(loaded.cardBadgeTest).toBe("#7a7a80");
    expect(loaded.cardProgress).toBe(true);
    expect(loaded.cardProgressHeight).toBe(6);
    expect(loaded.cardMotion).toBe(true);
    expect(loaded.cardNameLayout).toBe("name-message");
    expect(loaded.characterVoice).toBe("");
    expect(loaded.characterPitch).toBe(0);
    expect(loaded.characterIndexRate).toBe(0.5);
    expect(loaded.characterDevice).toBe("auto");
    expect(loaded.characterVoicesDir).toBe("");
    expect(ttsCardLayout(loaded, false).legacy).toBe(false);
    expect(ttsCardLayout(loaded, false).plate).toBe(true);
    expect(ttsCardLayout(loaded, false).show).toBe(true);
    expect(ttsCardLayout({ ...loaded, cardImagePath: "/card.png" }, true).image).toBe(true);
    expect(ttsCardLayout({ ...loaded, cardY: 20 }, false).legacy).toBe(false);
    const plain = normalizeBuiltinTts({ cardPlate: false, cardBadge: false, cardProgress: false, cardMotion: false });
    expect(ttsCardLayout(plain, false).legacy).toBe(true);
    const colored = normalizeBuiltinTts({ cardColor: "#112233", cardFontSize: 30 });
    expect(colored.cardNameColor).toBe("#112233");
    expect(colored.cardNameSize).toBe(30);
    expect(normalizeBuiltinTts({ cardColor: "#112233", cardNameColor: "#abcdef", cardNameSize: 18 })).toMatchObject({
      cardNameColor: "#abcdef",
      cardNameSize: 18,
    });
    expect(ttsBadgeLabel("twitch")).toBe("TW");
    expect(ttsBadgeLabel("YouTube")).toBe("YT");
    expect(ttsBadgeLabel("kick")).toBe("Kick");
    expect(ttsBadgeLabel("test")).toBe("TEST");
    expect(ttsBadgeLabel("other")).toBe("");

    const wiped = ttsSavePatch({
      mode: "builtin",
      piperBin: "",
      modelPath: "",
      speakerName: "",
      cardFontId: "",
      cardImagePath: "",
      volume: 0,
    }, []);
    expect(wiped).toEqual({ mode: "builtin" });
    expect(ttsSavePatch({ mode: "builtin", piperBin: "", cardFontId: "a".repeat(32) }, ["piperBin"])).toEqual({
      mode: "builtin",
      piperBin: "",
    });
    expect(ttsSavePatch({ mode: "builtin", cardPlateFill: "#222222", piperBin: "", cardFontId: "" }, ["cardPlateFill"])).toEqual({
      mode: "builtin",
      cardPlateFill: "#222222",
    });
    expect(ttsSavePatch({
      mode: "builtin",
      piperBin: "",
      modelPath: "",
      cardFontId: "",
      cardImagePath: "",
      cardPlateOpacity: 0.4,
      cardLineHeight: 1.5,
      cardMotionStyle: "stepped",
    }, ["cardPlateOpacity"])).toEqual({
      mode: "builtin",
      cardPlateOpacity: 0.4,
    });
    expect(ttsSavePatch({ mode: "builtin", volume: 40, lengthScale: 1.2 }, ["volume", "lengthScale"])).toMatchObject({
      mode: "builtin",
      volume: 40,
      lengthScale: 1.2,
      scalesCustom: true,
    });
    expect(ttsOverlayVolume({ volume: 100, gainDb: 0 })).toBe(1);
    expect(ttsOverlayVolume({ volume: 50, gainDb: 0 })).toBe(0.5);
    expect(ttsOverlayVolume({ volume: 100, gainDb: 6 })).toBe(1);
  });
});

describe("thank-you lines", () => {
  it("fills templates, groups gifts, and reads a new YouTube member only while live", () => {
    expect(renderEventLine("raid", { user: "Ace", amount: "12", text: "" })).toBe("Ace raided with 12 viewers.");
    expect(renderEventLine("cheer", { user: "Ace", amount: "100", text: "" })).toBe("Ace cheered 100.");
    expect(shouldSpeakEvent({ kind: "membership", platform: "youtube", youtubeLive: true, enabled: true })).toBe(false);
    expect(amountAllows(0, "1")).toBe(true);
    expect(amountAllows(100, "50")).toBe(false);
    expect(amountAllows(100, "100")).toBe(true);
    expect(parseTtsChatCommand("!ttsskip")).toEqual({ kind: "skip" });
    expect(parseTtsChatCommand("!cleartts")).toEqual({ kind: "clear" });
    expect(screenTtsLine("b a d word", { ...voice, blockedWords: ["badword"] }, { queueLength: 0, lastAcceptedAt: 0, nowMs: 1 })).toMatchObject({ ok: false, reason: "blocked" });
    const pronounced = screenTtsLine("say gg", { ...voice, pronunciations: [{ from: "gg", to: "good game" }] }, { queueLength: 0, lastAcceptedAt: 0, nowMs: 1 });
    if (pronounced.ok) {
      expect(pronounced.display).toBe("say gg");
      expect(pronounced.text).toBe("say good game");
    }
    expect(shouldSpeakEvent({ kind: "raid", platform: "twitch", youtubeLive: false, enabled: true })).toBe(true);
    const first = addGift([], "Ace", 1000, 4000);
    const second = addGift(first.batches, "Ace", 2000, 4000);
    expect(second.ready).toEqual([]);
    expect(second.batches[0]?.count).toBe(2);
    const later = addGift(second.batches, "Bee", 7000, 4000);
    expect(later.ready.map((batch) => giftLine(batch))).toEqual(["Ace gifted 2 subs."]);
  });
});

describe("built-in speech queue", () => {
  it("speaks one line at a time and lets a mod skip or clear", () => {
    const queue = new BuiltinQueue(() => voice);
    expect(queue.offer({ platform: "twitch", user: "mod", text: "first" }, 1).ok).toBe(true);
    expect(queue.offer({ platform: "twitch", user: "mod", text: "second" }, 2).ok).toBe(true);
    expect(queue.speaking()?.text).toBe("first");
    queue.skip();
    expect(queue.speaking()?.text).toBe("second");
    queue.clear();
    expect(queue.speaking()).toBeNull();
    expect(queue.state(1).queue).toEqual([]);
    queue.setHold(true);
    const held = queue.offer({ platform: "twitch", user: "mod", text: "hold me" }, 10);
    const other = queue.offer({ platform: "twitch", user: "mod", text: "drop me" }, 11);
    expect(held.ok && other.ok).toBe(true);
    if (held.ok && other.ok) {
      expect(queue.approve(held.id)).toBe(true);
      expect(queue.speaking()?.id).toBe(held.id);
      expect(queue.reject(other.id)).toBe(true);
      expect(queue.state(0).pending.map((item) => item.id)).not.toContain(other.id);
    }
  });
});
