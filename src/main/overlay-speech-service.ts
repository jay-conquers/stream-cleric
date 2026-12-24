/**
 * Overlay layout, speech, and background sounds.
 * The chat overlay engine owns layout, packages, fonts, OBS, and speech.
 * Sound timers use their own engine. A missing engine throws before a promise starts,
 * except a speech save, which is async and rejects, and a sound-timer snapshot, which stays idle.
 * Opening the layout screen and saving a widget still refresh the hourly counts.
 */

import type { ChatOverlayFile } from "../shared/chat-overlay";
import type { ObsConnectionPublic } from "../shared/obs-connection";
import type { LayoutWidget, OverlayCanvasPatch, OverlayLayoutScreen, SceneBinding, WidgetTransform } from "../shared/overlay-layout";
import { idleSoundTimersSnapshot, type SoundTimerInput, type SoundTimersSnapshot } from "../shared/sound-timers";
import type { TtsPanel } from "../shared/tts";
import type { BuiltinTtsSettings } from "../shared/tts-builtin";
import type { SoundTimerEngine } from "./sound-timers/engine";
import type { ChatOverlayEngine, ShortcutHooks } from "./stages/chat";

type OverlayDesk = Pick<
  ChatOverlayEngine,
  | "listFonts"
  | "installFont"
  | "savePreset"
  | "createPreset"
  | "deletePreset"
  | "overlayLayoutState"
  | "adoptOverlayLayout"
  | "overlayLayoutScreen"
  | "commitOverlayWidget"
  | "previewOverlayWidget"
  | "settleOverlayDrag"
  | "patchOverlayWidget"
  | "saveOverlayStack"
  | "setOverlayCanvas"
  | "duplicateOverlayWidget"
  | "addOverlayWidget"
  | "removeOverlayWidget"
  | "restoreOverlayWidget"
  | "saveOverlayWidgetSettings"
  | "resetOverlayGoal"
  | "commandOverlayTimer"
  | "previewOverlayTest"
  | "previewOverlayAudio"
  | "pressOverlayWidgetButton"
  | "overlayWidgetLogs"
  | "importOverlayMedia"
  | "inspectOverlayPackageBytes"
  | "inspectOverlayPackageDirectory"
  | "inspectOverlayPackageUrl"
  | "checkOverlayRegistries"
  | "reviewOverlayRegistryPackage"
  | "acceptOverlayPackage"
  | "cancelOverlayPackage"
  | "addOverlayPackage"
  | "exportOverlayWidgetPackage"
  | "layoutExportFonts"
  | "exportOverlayLayoutPackage"
  | "showOverlayLayout"
  | "copyOverlayLayout"
  | "duplicateOverlayLayout"
  | "createOverlayLayout"
  | "renameOverlayLayout"
  | "deleteOverlayLayout"
  | "saveOverlayScenes"
  | "setOverlayPrimary"
  | "useOverlayPositionEverywhere"
  | "obsConnection"
  | "saveObsConnection"
  | "panel"
  | "command"
  | "inject"
  | "libraryOp"
  | "characterVoices"
  | "previewCharacterVoice"
  | "importCharacterVoices"
  | "installCharacterVoices"
  | "cancelCharacterVoiceInstall"
  | "removeCharacterVoiceRuntime"
  | "acceptCharacterBaseModels"
  | "saveTts"
  | "cardImage"
>;

type SoundDesk = Pick<SoundTimerEngine, "snapshot" | "saveTimer" | "deleteTimer" | "saveAudio" | "test">;

export interface OverlaySpeechDeps {
  chat: () => OverlayDesk | null;
  soundTimers: () => SoundDesk | null;
  setShortcuts: (hooks: ShortcutHooks | null) => void;
  syncOptionalCounts: () => void;
}

export class OverlaySpeechService {
  constructor(private readonly deps: OverlaySpeechDeps) {}

  listFonts(): Promise<{ id: string; family: string; format: string }[]> {
    return this.overlay().listFonts();
  }

  installFont(file: string): Promise<{ id: string; family: string; format: string }> {
    return this.overlay().installFont(file);
  }

  saveChatPreset(preset: unknown): Promise<ChatOverlayFile> {
    return this.overlay().savePreset(preset);
  }

  createChatPreset(name: string, basedOnId: string): Promise<ChatOverlayFile> {
    return this.overlay().createPreset(name, basedOnId);
  }

  deleteChatPreset(id: string): Promise<ChatOverlayFile> {
    return this.overlay().deletePreset(id);
  }

  overlayLayoutState(): { active: boolean } {
    return this.overlay().overlayLayoutState();
  }

  adoptOverlayLayout(presetId: string): Promise<{ active: boolean }> {
    return this.overlay().adoptOverlayLayout(presetId).then(() => ({ active: true }));
  }

  overlayLayoutScreen(): OverlayLayoutScreen {
    this.deps.syncOptionalCounts();
    return this.overlay().overlayLayoutScreen();
  }

  commitOverlayWidget(widgetId: string, transform: WidgetTransform): Promise<OverlayLayoutScreen> {
    return this.overlay().commitOverlayWidget(widgetId, transform);
  }

  previewOverlayWidget(widgetId: string, transform: WidgetTransform, live: boolean): void {
    this.overlay().previewOverlayWidget(widgetId, transform, live);
  }

  settleOverlayDrag(): void {
    this.overlay().settleOverlayDrag();
  }

  patchOverlayWidget(widgetId: string, patch: { locked?: boolean; hidden?: boolean }): Promise<OverlayLayoutScreen> {
    return this.overlay().patchOverlayWidget(widgetId, patch);
  }

  saveOverlayStack(order: { id: string; z: number }[]): Promise<OverlayLayoutScreen> {
    return this.overlay().saveOverlayStack(order);
  }

  setOverlayCanvas(patch: OverlayCanvasPatch): Promise<OverlayLayoutScreen> {
    return this.overlay().setOverlayCanvas(patch);
  }

  duplicateOverlayWidget(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.overlay().duplicateOverlayWidget(widgetId);
  }

  addOverlayWidget(type: string): Promise<OverlayLayoutScreen> {
    return this.overlay().addOverlayWidget(type);
  }

  removeOverlayWidget(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.overlay().removeOverlayWidget(widgetId);
  }

  restoreOverlayWidget(widget: LayoutWidget): Promise<OverlayLayoutScreen> {
    return this.overlay().restoreOverlayWidget(widget);
  }

  saveOverlayWidgetSettings(widgetId: string, settings: Record<string, unknown>): Promise<OverlayLayoutScreen> {
    return this.overlay().saveOverlayWidgetSettings(widgetId, settings).then((screen) => {
      this.deps.syncOptionalCounts();
      return screen;
    });
  }

  resetOverlayGoal(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.overlay().resetOverlayGoal(widgetId);
  }

  commandOverlayTimer(widgetId: string, command: "start" | "pause" | "reset"): void {
    this.overlay().commandOverlayTimer(widgetId, command);
  }

  previewOverlayTest(kind: string, onStream: boolean): void {
    this.overlay().previewOverlayTest(kind, onStream);
  }

  previewOverlayAudio(on: boolean): void {
    this.overlay().previewOverlayAudio(on);
  }

  pressOverlayWidgetButton(widgetId: string, fieldId: string): void {
    this.overlay().pressOverlayWidgetButton(widgetId, fieldId);
  }

  overlayWidgetLogs(): { id: string; level: "info" | "warn" | "error"; message: string }[] {
    return this.overlay().overlayWidgetLogs();
  }

  importOverlayMedia(source: string, kind: "image" | "video" | "sound"): Promise<string> {
    return this.overlay().importOverlayMedia(source, kind);
  }

  inspectOverlayPackageBytes(bytes: Buffer, kind: "widget" | "layout" | "auto", expected?: string) {
    return this.overlay().inspectOverlayPackageBytes(bytes, kind, expected);
  }

  inspectOverlayPackageDirectory(root: string) {
    return this.overlay().inspectOverlayPackageDirectory(root);
  }

  inspectOverlayPackageUrl(url: string, expected: string) {
    return this.overlay().inspectOverlayPackageUrl(url, expected);
  }

  checkOverlayRegistries() {
    return this.overlay().checkOverlayRegistries();
  }

  reviewOverlayRegistryPackage(packageId: string) {
    return this.overlay().reviewOverlayRegistryPackage(packageId);
  }

  acceptOverlayPackage(token: string, acknowledged: boolean) {
    return this.overlay().acceptOverlayPackage(token, acknowledged);
  }

  cancelOverlayPackage(token: string): void {
    this.overlay().cancelOverlayPackage(token);
  }

  addOverlayPackage(packageId: string, version: string) {
    return this.overlay().addOverlayPackage(packageId, version);
  }

  exportOverlayWidgetPackage(widgetId: string) {
    return this.overlay().exportOverlayWidgetPackage(widgetId);
  }

  layoutExportFonts() {
    return this.overlay().layoutExportFonts();
  }

  exportOverlayLayoutPackage(includeFonts = false) {
    return this.overlay().exportOverlayLayoutPackage(includeFonts);
  }

  showOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    return this.overlay().showOverlayLayout(layoutId);
  }

  copyOverlayLayout(): Promise<OverlayLayoutScreen> {
    return this.overlay().copyOverlayLayout();
  }

  duplicateOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    return this.overlay().duplicateOverlayLayout(layoutId);
  }

  createOverlayLayout(sourceLayoutId: string, name: string): Promise<OverlayLayoutScreen> {
    return this.overlay().createOverlayLayout(sourceLayoutId, name);
  }

  renameOverlayLayout(layoutId: string, name: string): Promise<OverlayLayoutScreen> {
    return this.overlay().renameOverlayLayout(layoutId, name);
  }

  deleteOverlayLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    return this.overlay().deleteOverlayLayout(layoutId);
  }

  saveOverlayScenes(patch: { defaultLayoutId?: string; transition?: "cut" | "fade"; fadeMs?: number; map?: SceneBinding[] }): Promise<OverlayLayoutScreen> {
    return this.overlay().saveOverlayScenes(patch);
  }

  setOverlayPrimary(layoutId: string, platform: "twitch" | "youtube" | "kick" | "rumble"): Promise<OverlayLayoutScreen> {
    return this.overlay().setOverlayPrimary(layoutId, platform);
  }

  useOverlayPositionEverywhere(widgetId: string): Promise<OverlayLayoutScreen> {
    return this.overlay().useOverlayPositionEverywhere(widgetId);
  }

  obsConnection(): ObsConnectionPublic {
    return this.overlay().obsConnection();
  }

  saveObsConnection(patch: { host?: string; port?: number; password?: string; connect?: boolean; allowRemote?: boolean }): Promise<ObsConnectionPublic> {
    return this.overlay().saveObsConnection(patch);
  }

  ttsPanel(): Promise<TtsPanel> {
    return this.overlay().panel();
  }

  ttsCommand(command: string, id?: string): Promise<TtsPanel> {
    return this.overlay().command(command, id);
  }

  ttsInject(payload: unknown): Promise<TtsPanel> {
    return this.overlay().inject(payload);
  }

  ttsLibrary(op: string, id = ""): Promise<TtsPanel> {
    return this.overlay().libraryOp(op, id);
  }

  characterVoices(op: "list" | "rescan" | "open-folder"): Promise<TtsPanel> {
    return this.overlay().characterVoices(op);
  }

  previewCharacterVoice(input: { voiceId: string; pitch: number; lengthScale?: number | null; text?: string; voice?: string; profileVoice?: string; modelPath?: string }): Promise<TtsPanel> {
    return this.overlay().previewCharacterVoice(input);
  }

  importCharacterVoices(paths: readonly string[], replace = false): Promise<TtsPanel> {
    const files = paths.filter((item): item is string => typeof item === "string");
    return this.overlay().importCharacterVoices(files, replace);
  }

  installCharacterVoices(mode: "download" | "skip" | "repair"): Promise<TtsPanel> {
    return this.overlay().installCharacterVoices(mode);
  }

  cancelCharacterVoiceInstall(): Promise<TtsPanel> {
    return this.overlay().cancelCharacterVoiceInstall();
  }

  removeCharacterVoiceRuntime(): Promise<TtsPanel> {
    return this.overlay().removeCharacterVoiceRuntime();
  }

  acceptCharacterBaseModels(folder: string): Promise<TtsPanel> {
    return this.overlay().acceptCharacterBaseModels(folder);
  }

  async saveTtsSettings(patch: unknown): Promise<TtsPanel> {
    const row = patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
    const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
    await this.overlay().saveTts({
      baseUrl: typeof row.baseUrl === "string" ? row.baseUrl : undefined,
      shortcuts: typeof row.shortcuts === "boolean" ? row.shortcuts : undefined,
      mode: row.mode === "builtin" || row.mode === "external" ? row.mode : undefined,
      piperBin: typeof row.piperBin === "string" ? row.piperBin : undefined,
      modelPath: typeof row.modelPath === "string" ? row.modelPath : undefined,
      speakerName: typeof row.speakerName === "string" ? row.speakerName : undefined,
      lengthScale: number(row.lengthScale),
      noiseScale: number(row.noiseScale),
      noiseW: number(row.noiseW),
      sentenceSilence: number(row.sentenceSilence),
      cardFontId: typeof row.cardFontId === "string" ? row.cardFontId : undefined,
      cardFontPath: typeof row.cardFontPath === "string" ? row.cardFontPath : undefined,
      cardSmoothing: typeof row.cardSmoothing === "boolean" ? row.cardSmoothing : undefined,
      cardImagePath: typeof row.cardImagePath === "string" ? row.cardImagePath : undefined,
      cardX: number(row.cardX),
      cardY: number(row.cardY),
      cardWidth: number(row.cardWidth),
      cardFontSize: number(row.cardFontSize),
      cardColor: typeof row.cardColor === "string" ? row.cardColor : undefined,
      cardAlign: row.cardAlign === "left" || row.cardAlign === "center" || row.cardAlign === "right" ? row.cardAlign : undefined,
      cardTextX: number(row.cardTextX),
      cardTextY: number(row.cardTextY),
      cardTextWidth: number(row.cardTextWidth),
      cardShow: typeof row.cardShow === "boolean" ? row.cardShow : undefined,
      cardNameLayout: row.cardNameLayout === "name-above" || row.cardNameLayout === "name-message" || row.cardNameLayout === "message" ? row.cardNameLayout : undefined,
      cardNameColor: typeof row.cardNameColor === "string" ? row.cardNameColor : undefined,
      cardNameSize: number(row.cardNameSize),
      cardPlate: typeof row.cardPlate === "boolean" ? row.cardPlate : undefined,
      cardPlateFill: typeof row.cardPlateFill === "string" ? row.cardPlateFill : undefined,
      cardPlateBorder: typeof row.cardPlateBorder === "string" ? row.cardPlateBorder : undefined,
      cardPlateBorderWidth: number(row.cardPlateBorderWidth),
      cardPlatePadding: number(row.cardPlatePadding),
      cardPlateMaxWidth: number(row.cardPlateMaxWidth),
      cardPlateOpacity: number(row.cardPlateOpacity),
      cardPlateRadius: number(row.cardPlateRadius),
      cardWidthMode: row.cardWidthMode === "fixed" || row.cardWidthMode === "fit" ? row.cardWidthMode : undefined,
      cardOutline: typeof row.cardOutline === "boolean" ? row.cardOutline : undefined,
      cardOutlineColor: typeof row.cardOutlineColor === "string" ? row.cardOutlineColor : undefined,
      cardOutlineWidth: number(row.cardOutlineWidth),
      cardInset: typeof row.cardInset === "boolean" ? row.cardInset : undefined,
      cardInsetColor: typeof row.cardInsetColor === "string" ? row.cardInsetColor : undefined,
      cardInsetWidth: number(row.cardInsetWidth),
      cardShadow: row.cardShadow === "soft" || row.cardShadow === "hard" || row.cardShadow === "none" ? row.cardShadow : undefined,
      cardShadowColor: typeof row.cardShadowColor === "string" ? row.cardShadowColor : undefined,
      cardShadowOffset: number(row.cardShadowOffset),
      cardBadge: typeof row.cardBadge === "boolean" ? row.cardBadge : undefined,
      cardBadgeTwitch: typeof row.cardBadgeTwitch === "string" ? row.cardBadgeTwitch : undefined,
      cardBadgeYoutube: typeof row.cardBadgeYoutube === "string" ? row.cardBadgeYoutube : undefined,
      cardBadgeKick: typeof row.cardBadgeKick === "string" ? row.cardBadgeKick : undefined,
      cardBadgeTest: typeof row.cardBadgeTest === "string" ? row.cardBadgeTest : undefined,
      cardBadgeSize: number(row.cardBadgeSize),
      cardBadgeColor: typeof row.cardBadgeColor === "string" ? row.cardBadgeColor : undefined,
      cardProgress: typeof row.cardProgress === "boolean" ? row.cardProgress : undefined,
      cardProgressFill: typeof row.cardProgressFill === "string" ? row.cardProgressFill : undefined,
      cardProgressTrack: typeof row.cardProgressTrack === "string" ? row.cardProgressTrack : undefined,
      cardProgressHeight: number(row.cardProgressHeight),
      cardLineHeight: number(row.cardLineHeight),
      cardMotion: typeof row.cardMotion === "boolean" ? row.cardMotion : undefined,
      cardMotionStyle: row.cardMotionStyle === "smooth" || row.cardMotionStyle === "stepped" ? row.cardMotionStyle : undefined,
      outputDeviceId: typeof row.outputDeviceId === "string" ? row.outputDeviceId : undefined,
      pronunciations: Array.isArray(row.pronunciations) ? row.pronunciations as { from: string; to: string }[] : undefined,
      maxChars: number(row.maxChars),
      maxQueue: number(row.maxQueue),
      cooldownMs: number(row.cooldownMs),
      blockedWords: Array.isArray(row.blockedWords) ? row.blockedWords.filter((item): item is string => typeof item === "string") : undefined,
      events: typeof row.events === "boolean" ? row.events : undefined,
      eventKinds: Array.isArray(row.eventKinds) ? row.eventKinds.filter((item): item is string => typeof item === "string") : undefined,
      readSubMessage: typeof row.readSubMessage === "boolean" ? row.readSubMessage : undefined,
      dismissedBuiltinBanner: typeof row.dismissedBuiltinBanner === "boolean" ? row.dismissedBuiltinBanner : undefined,
      bitsMin: number(row.bitsMin),
      superChatMin: number(row.superChatMin),
      giftWindowSec: number(row.giftWindowSec),
      raidDelaySec: number(row.raidDelaySec),
      volume: number(row.volume),
      gainDb: number(row.gainDb),
      userCooldownMs: number(row.userCooldownMs),
      commandAudience: row.commandAudience === "everyone" || row.commandAudience === "subs" || row.commandAudience === "vips" || row.commandAudience === "mods" ? row.commandAudience : undefined,
      engine: row.engine === "piper" || row.engine === "system" || row.engine === "espeak" ? row.engine : undefined,
      blockedUsers: Array.isArray(row.blockedUsers) ? row.blockedUsers.filter((item): item is string => typeof item === "string") : undefined,
      scalesCustom: typeof row.scalesCustom === "boolean" ? row.scalesCustom : undefined,
      templates: row.templates && typeof row.templates === "object" ? row.templates as BuiltinTtsSettings["templates"] : undefined,
      triggerPlatforms: row.triggerPlatforms && typeof row.triggerPlatforms === "object" ? row.triggerPlatforms as BuiltinTtsSettings["triggerPlatforms"] : undefined,
      characterVoice: typeof row.characterVoice === "string" ? row.characterVoice : undefined,
      characterPitch: number(row.characterPitch),
      characterLengthScale: typeof row.characterLengthScale === "number" && Number.isFinite(row.characterLengthScale) ? row.characterLengthScale : row.characterLengthScale === null ? null : undefined,
      characterIndexRate: number(row.characterIndexRate),
      characterDevice: row.characterDevice === "auto" || row.characterDevice === "cpu" || row.characterDevice === "cuda" || row.characterDevice === "rocm" || row.characterDevice === "mps" ? row.characterDevice : undefined,
      characterVoicesDir: typeof row.characterVoicesDir === "string" ? row.characterVoicesDir : undefined,
      characterVoiceEngineEnabled: typeof row.characterVoiceEngineEnabled === "boolean" ? row.characterVoiceEngineEnabled : undefined,
      characterVoicePrecision: row.characterVoicePrecision === "fp16" || row.characterVoicePrecision === "fp32" ? row.characterVoicePrecision : undefined,
    });
    return this.overlay().panel();
  }

  ttsCardImage(): Promise<{ mime: string; bytes: Buffer } | null> {
    return this.overlay().cardImage();
  }

  setShortcutHooks(hooks: ShortcutHooks | null): void {
    this.deps.setShortcuts(hooks);
  }

  soundTimersState(): SoundTimersSnapshot {
    return this.deps.soundTimers()?.snapshot() ?? idleSoundTimersSnapshot();
  }

  saveSoundTimer(input: SoundTimerInput): Promise<SoundTimersSnapshot> {
    const engine = this.deps.soundTimers();
    if (!engine) throw new Error("Sound timers are still starting.");
    return engine.saveTimer(input);
  }

  deleteSoundTimer(id: string): Promise<SoundTimersSnapshot> {
    const engine = this.deps.soundTimers();
    if (!engine) throw new Error("Sound timers are still starting.");
    return engine.deleteTimer(id);
  }

  saveSoundTimerAudio(patch: { volume?: unknown }): Promise<SoundTimersSnapshot> {
    const engine = this.deps.soundTimers();
    if (!engine) throw new Error("Sound timers are still starting.");
    return engine.saveAudio(patch);
  }

  testSoundTimer(id: string): Promise<void> {
    const engine = this.deps.soundTimers();
    if (!engine) throw new Error("Sound timers are still starting.");
    return engine.test(id);
  }

  private overlay(): OverlayDesk {
    const engine = this.deps.chat();
    if (!engine) throw new Error("Chat overlay is still starting.");
    return engine;
  }
}
