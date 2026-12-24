import path from "node:path";
import { chatBoxRect, customChatBox, resolvePreset, type ChatOverlayFile } from "../shared/chat-overlay";
import { defaultConfigGuard, type ConfigGuard } from "../shared/config-guard";
import { duplicatePlan, resizeLayoutCanvas } from "../shared/overlay-editor";
import {
  MAX_LAYOUTS,
  MAX_PACKAGE_WIDGETS,
  MAX_WIDGETS,
  buildAdoptedLayout,
  canvasSizeProblem,
  cardPercentsFromSpeech,
  duplicateLayout,
  readCanvasSize,
  setLayoutPrimary,
  layoutFrame,
  layoutIdForScene,
  layoutMessage,
  normalizeOverlayLayout,
  positionSharedWidget,
  resolveLayout,
  sceneLayoutMessage,
  speechTransformFromCard,
  useSharedPositionOnEveryLayout,
  type LayoutWidget,
  type OverlayCanvasPatch,
  type OverlayLayout,
  type OverlayLayoutFile,
  type OverlayLayoutScreen,
  type ResolvedWidget,
  type SceneBinding,
  type WidgetTransform,
} from "../shared/overlay-layout";
import {
  addWidgetProblem,
  applyGoalEvent,
  defaultWidgetSize,
  freshLibrarySettings,
  isLibraryWidget,
  libraryWidgetName,
  placePollWidget,
  placeWidgetBox,
  type GoalEventInput,
} from "../shared/overlay-widgets";
import { applyFieldSettings, fieldDefaults } from "../shared/widget-package";
import { listInstalledPackages, readInstalledPackageIds } from "./widget-packages";
import { writePrivateJson } from "../shared/private-file";
import type { BuiltinTtsSettings } from "../shared/tts-builtin";

/**
 * Read and save `overlay-layout.json` beside the other config files.
 * A missing file stays missing. `GET /overlay` uses the layout shell only
 * when this read returns ready.
 */

const USING = "the current overlay";

export function overlayLayoutPath(dir: string): string {
  return path.join(dir, "overlay-layout.json");
}

export type OverlayLayoutLoad =
  | { status: "missing" }
  | { status: "ready"; file: OverlayLayoutFile }
  | { status: "refused"; notice: string };

export function readOverlayLayout(dir: string, guard: ConfigGuard = defaultConfigGuard): OverlayLayoutLoad {
  const file = overlayLayoutPath(dir);
  const read = guard.readUserJson(file, { using: USING });
  if (read.kind === "missing") return { status: "missing" };
  if (read.kind !== "ok") return { status: "refused", notice: read.notice };
  const normalized = normalizeOverlayLayout(read.value);
  if (!normalized.ok) {
    guard.protectFile(file, normalized.message);
    return { status: "refused", notice: normalized.message };
  }
  return { status: "ready", file: normalized.file };
}

export async function saveOverlayLayout(
  dir: string,
  value: unknown,
  guard: ConfigGuard = defaultConfigGuard,
): Promise<OverlayLayoutFile> {
  const file = overlayLayoutPath(dir);
  guard.assertCanReplace(file);
  const current = guard.readUserJson(file, { using: USING });
  if (current.kind === "blocked") throw new Error(current.notice);
  if (current.kind === "ok") {
    const onDisk = normalizeOverlayLayout(current.value);
    if (!onDisk.ok) {
      guard.protectFile(file, onDisk.message);
      throw new Error(onDisk.message);
    }
  }
  const next = normalizeOverlayLayout(value);
  if (!next.ok) throw new Error(next.message);
  await writePrivateJson(file, next.file);
  guard.markReplaced(file);
  return next.file;
}

/** True only for a version-1 layout the desk can show. A missing or newer file is not active. */
export function overlayLayoutActive(dir: string, guard: ConfigGuard = defaultConfigGuard): boolean {
  return readOverlayLayout(dir, guard).status === "ready";
}

/** The open layout's size, or null while the layout editor is off. */
export function activeLayoutCanvas(dir: string, guard: ConfigGuard = defaultConfigGuard): { width: number; height: number } | null {
  const loaded = readOverlayLayout(dir, guard);
  if (loaded.status !== "ready") return null;
  const layout = loaded.file.layouts.find((item) => item.id === loaded.file.activeId);
  if (!layout) return null;
  return { width: layout.width, height: layout.height };
}

export interface OverlayLayoutDeps {
  dir: string;
  guard: ConfigGuard;
  broadcast: (frame: unknown) => void;
  /** Desk preview only. A drag with live updates off does not reach the stream. */
  preview: (frame: unknown) => void;
  sendTo: (id: string, frame: unknown) => void;
  chatFile: () => ChatOverlayFile;
  writeChat: (file: ChatOverlayFile) => Promise<ChatOverlayFile>;
  speech: () => BuiltinTtsSettings;
  writeSpeech: (patch: Partial<BuiltinTtsSettings>) => Promise<void>;
  pushSpeechStyle: () => void;
  /** Caption font for the alerts page. Optional so older callers stay valid. */
  pushAlertCaption?: () => void;
  /** The saved layout changed. The desk tells the editor. Absent callers stay quiet. */
  onChange?: () => void;
}

/**
 * Adopt, dual-write, and `/ws/layout`.
 * A widget move writes the layout and the legacy file. If the second write
 * fails, the first file is written back and nothing is broadcast.
 */
export class OverlayLayouts {
  constructor(private readonly deps: OverlayLayoutDeps) {}

  active(): boolean {
    return overlayLayoutActive(this.deps.dir, this.deps.guard);
  }

  screen(): OverlayLayoutScreen {
    const loaded = readOverlayLayout(this.deps.dir, this.deps.guard);
    if (loaded.status === "ready") return screenFrom(loaded.file, this.deps.dir);
    if (loaded.status === "refused") return { active: false, notice: loaded.notice, layout: null, layouts: [], scenes: null, packages: [] };
    return { active: false, layout: null, layouts: [], scenes: null, packages: [] };
  }

  /**
   * Save one widget and dual-write chat or speech.
   * Alerts stay full canvas. The write happens on pointer-up, not on every move.
   */
  async commitWidget(widgetId: string, transform: WidgetTransform): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const widget = this.widgetById(loaded, widgetId);
    if (widget.type === "builtin.alerts") throw new Error("Alerts stays full canvas.");
    if (widget.locked) throw new Error("Unlock the widget before moving it.");
    if (widget.type === "builtin.chat") await this.moveChat(transform);
    else if (widget.type === "builtin.speech") await this.moveSpeech(transform);
    else return this.persist(withWidgetTransform(loaded, loaded.activeId, widget.id, transform));
    return this.screen();
  }

  /**
   * Paint a drag. Live drag sends it to every layout client.
   * Otherwise only the editor preview hears it, and nothing is written.
   */
  previewWidget(widgetId: string, transform: WidgetTransform, live: boolean): void {
    const loaded = this.ready();
    const widget = this.widgetById(loaded, widgetId);
    if (widget.locked || widget.type === "builtin.alerts") return;
    const next = withWidgetTransform(loaded, loaded.activeId, widget.id, transform);
    let frame;
    try {
      frame = frameFor(this.deps.dir, next);
    } catch {
      return;
    }
    const message = { ...frame, dragging: widget.id };
    if (live) this.deps.broadcast(message);
    else this.deps.preview(message);
  }

  /** Lock and hide. Alerts stays locked. The picture hides and its audio keeps playing. */
  async patchPresence(widgetId: string, patch: { locked?: boolean; hidden?: boolean }): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    this.widgetById(loaded, widgetId);
    const next = structuredClone(loaded);
    const target = mutableWidget(next, widgetId);
    if (!target) throw new Error("That widget is not on this layout.");
    if (typeof patch.hidden === "boolean") target.hidden = patch.hidden;
    if (typeof patch.locked === "boolean" && target.type !== "builtin.alerts") target.locked = patch.locked;
    return this.persist(next);
  }

  async saveStack(order: { id: string; z: number }[]): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const next = structuredClone(loaded);
    for (const row of order) {
      if (typeof row.id !== "string" || !Number.isFinite(row.z)) throw new Error("Missing a layer order.");
      const target = mutableWidget(next, row.id);
      if (!target) throw new Error("That widget is not on this layout.");
      target.z = Math.round(row.z);
    }
    return this.persist(next);
  }

  async setPrimary(layoutId: string, platform: OverlayLayout["primaryPlatform"]): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    return this.persist(setLayoutPrimary(loaded, layoutId, platform));
  }

  async setCanvas(patch: OverlayCanvasPatch): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const draft = structuredClone(loaded);
    const layout = draft.layouts.find((item) => item.id === draft.activeId);
    if (!layout) throw new Error("The layout file has no active layout.");
    if (typeof patch.snap === "boolean") layout.snap = patch.snap;
    if (typeof patch.guides === "boolean") layout.guides = patch.guides;
    const resizing = patch.width !== undefined || patch.height !== undefined || patch.widgets !== undefined;
    if (!resizing) return this.persist(draft);
    const problem = canvasSizeProblem(patch.width, patch.height);
    if (problem) throw new Error(problem);
    const size = readCanvasSize(patch.width, patch.height);
    const resized = patch.widgets
      ? resizeLayoutCanvas(draft, draft.activeId, size, { widgets: patch.widgets })
      : patch.fit === "scale" || patch.fit === "keep"
        ? resizeLayoutCanvas(draft, draft.activeId, size, { fit: patch.fit })
        : null;
    if (!resized) throw new Error("Choose scale widgets or keep pixel positions.");
    await this.persist(resized);
    try {
      await this.dualWriteCanvas(loaded, resized);
    } catch (err) {
      await this.persist(loaded).catch(() => undefined);
      throw err;
    }
    return this.screen();
  }

  duplicate(widgetId: string): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const widget = this.widgetById(loaded, widgetId);
    const plan = duplicatePlan(widget);
    if (!plan.ok) throw new Error(plan.message);
    const resolved = resolveLayout(loaded, loaded.activeId);
    if (!resolved) throw new Error("The layout file has no active layout.");
    if (resolved.widgets.length >= MAX_WIDGETS) throw new Error("This layout already has 32 widgets.");
    if (widget.packageId && resolved.widgets.filter((item) => item.packageId).length >= MAX_PACKAGE_WIDGETS) {
      throw new Error("This layout already has 8 package widgets.");
    }
    const next = structuredClone(loaded);
    const layout = next.layouts.find((item) => item.id === next.activeId);
    const source = mutableWidget(loaded, widgetId);
    if (!layout) throw new Error("The layout file has no active layout.");
    layout.widgets.push({
      id: crypto.randomUUID(),
      type: widget.type,
      name: plan.name,
      z: plan.z,
      locked: false,
      hidden: widget.hidden,
      opacity: widget.opacity,
      transform: plan.transform,
      settings: structuredClone(source?.settings ?? widget.settings),
      packageId: widget.packageId,
    });
    return this.persist(next);
  }

  async addWidget(type: string): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const resolved = resolveLayout(loaded, loaded.activeId);
    if (!resolved) throw new Error("The layout file has no active layout.");
    const problem = addWidgetProblem(type, resolved.widgets.length);
    if (problem) throw new Error(problem);
    if (type === "builtin.shoutout" && resolved.widgets.some((item) => item.type === "builtin.shoutout")) {
      throw new Error("This layout already has a shoutout clip.");
    }
    if (!isLibraryWidget(type)) throw new Error("That widget is not in this library.");
    const next = structuredClone(loaded);
    const layout = next.layouts.find((item) => item.id === next.activeId);
    if (!layout) throw new Error("The layout file has no active layout.");
    const id = crypto.randomUUID();
    const canvas = { width: resolved.width, height: resolved.height };
    const existing = resolved.widgets.map((item) => item.transform);
    layout.widgets.push({
      id,
      type,
      name: libraryWidgetName(type, resolved.widgets.map((item) => item.name)),
      z: resolved.widgets.reduce((max, item) => Math.max(max, item.z), 0) + 1,
      locked: false,
      hidden: false,
      opacity: 1,
      transform: type === "builtin.poll"
        ? placePollWidget(canvas, existing)
        : placeWidgetBox(canvas, defaultWidgetSize(type), existing),
      settings: freshLibrarySettings(type),
      packageId: null,
    });
    const saved = await this.persist(next);
    if (!saved.layout?.widgets.some((item) => item.id === id)) throw new Error("That widget did not fit on this layout.");
    return saved;
  }

  async removeWidget(widgetId: string): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const widget = this.widgetById(loaded, widgetId);
    if (!isLibraryWidget(widget.type) && !widget.packageId) throw new Error("Chat, alerts, and speech stay on the layout.");
    return this.persist(withoutWidget(loaded, widgetId));
  }

  async restoreWidget(widget: LayoutWidget): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const resolved = resolveLayout(loaded, loaded.activeId);
    if (!resolved) throw new Error("The layout file has no active layout.");
    if (resolved.widgets.some((item) => item.id === widget.id)) return this.screen();
    if (!isLibraryWidget(widget.type) && !widget.packageId) throw new Error("Chat, alerts, and speech stay on the layout.");
    if (resolved.widgets.length >= MAX_WIDGETS) throw new Error("This layout already has 32 widgets.");
    if (widget.packageId && resolved.widgets.filter((item) => item.packageId).length >= MAX_PACKAGE_WIDGETS) {
      throw new Error("This layout already has 8 package widgets.");
    }
    const next = structuredClone(loaded);
    const layout = next.layouts.find((item) => item.id === next.activeId);
    if (!layout) throw new Error("The layout file has no active layout.");
    if (next.sharedWidgets.some((item) => item.id === widget.id)) {
      layout.sharedIds.push(widget.id);
    } else {
      layout.widgets.push({
        id: widget.id,
        type: widget.type,
        name: widget.name,
        z: widget.z,
        locked: widget.locked,
        hidden: widget.hidden,
        opacity: widget.opacity,
        transform: widget.transform,
        settings: structuredClone(widget.settings),
        packageId: widget.packageId,
      });
    }
    return this.persist(next);
  }

  async addPackageWidget(packageId: string, version: string, settings?: Record<string, unknown>): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const installedIds = readInstalledPackageIds(this.deps.dir);
    const resolved = resolveLayout(loaded, loaded.activeId, { installedPackageIds: installedIds });
    if (!resolved) throw new Error("The layout file has no active layout.");
    if (resolved.widgets.length >= MAX_WIDGETS) throw new Error("This layout already has 32 widgets.");
    if (resolved.widgets.filter((item) => item.packageId).length >= MAX_PACKAGE_WIDGETS) {
      throw new Error("This layout already has 8 package widgets.");
    }
    const summary = listInstalledPackages(this.deps.dir).find((item) => item.id === packageId && item.version === version);
    if (!summary) throw new Error("That package is not installed.");
    const next = structuredClone(loaded);
    const layout = next.layouts.find((item) => item.id === next.activeId);
    if (!layout) throw new Error("The layout file has no active layout.");
    const id = crypto.randomUUID();
    const names = resolved.widgets.map((item) => item.name);
    layout.widgets.push({
      id,
      type: summary.id,
      name: uniquePackageName(summary.name, names),
      z: resolved.widgets.reduce((max, item) => Math.max(max, item.z), 0) + 1,
      locked: false,
      hidden: false,
      opacity: 1,
      transform: placeWidgetBox(
        { width: resolved.width, height: resolved.height },
        { width: 320, height: 180 },
        resolved.widgets.map((item) => item.transform),
      ),
      settings: settings
        ? applyFieldSettings(summary.fields, settings, summary.version)
        : fieldDefaults(summary.fields, summary.version),
      packageId: summary.id,
    });
    const saved = await this.persist(next);
    if (!saved.layout?.widgets.some((item) => item.id === id)) throw new Error("That widget did not fit on this layout.");
    return saved;
  }

  async importLayout(layout: OverlayLayout): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    if (loaded.layouts.length >= MAX_LAYOUTS) throw new Error("This file already has 32 layouts.");
    const next = structuredClone(loaded);
    const id = uniqueLayoutSlug(next, layout.name);
    next.layouts.push({ ...layout, id });
    next.activeId = id;
    return this.persist(next);
  }

  async saveSettings(widgetId: string, settings: Record<string, unknown>): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const widget = this.widgetById(loaded, widgetId);
    if (widget.packageId) {
      const installed = listInstalledPackages(this.deps.dir).filter((item) => item.id === widget.packageId);
      if (installed.length === 0) throw new Error("That package is not installed.");
      const requested = typeof settings.packageVersion === "string" ? settings.packageVersion : "";
      const current = typeof widget.settings.packageVersion === "string" ? widget.settings.packageVersion : "";
      const version = requested || current;
      const match = installed.find((item) => item.version === version);
      if (!match) throw new Error(`That version is not installed: ${version || "missing"}.`);
      const next = structuredClone(loaded);
      const target = mutableWidget(next, widgetId);
      if (!target) throw new Error("That widget is not on this layout.");
      target.settings = applyFieldSettings(match.fields, { ...target.settings, ...settings }, match.version);
      return this.persist(next);
    }
    if (widget.type === "builtin.chat" || widget.type === "builtin.speech") {
      throw new Error("Chat and speech keep their own settings.");
    }
    if (!isLibraryWidget(widget.type) && widget.type !== "builtin.alerts") {
      throw new Error("That widget keeps its own settings.");
    }
    const next = structuredClone(loaded);
    const target = mutableWidget(next, widgetId);
    if (!target) throw new Error("That widget is not on this layout.");
    const patch = { ...settings };
    if (Object.prototype.hasOwnProperty.call(settings, "fontId")) patch.missingFont = "";
    target.settings = { ...target.settings, ...patch };
    return this.persist(next);
  }

  resetGoal(widgetId: string): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const widget = this.widgetById(loaded, widgetId);
    if (widget.type !== "builtin.goal") throw new Error("That widget is not a goal.");
    return this.saveSettings(widgetId, { current: 0 });
  }

  /** Follow, sub, cheer, and tip goals, plus a reset when the stream starts. */
  async noteGoal(event: GoalEventInput): Promise<void> {
    let loaded: OverlayLayoutFile;
    try {
      loaded = this.ready();
    } catch {
      return;
    }
    const applied = applyGoalEvent(loaded, event);
    if (!applied) return;
    await this.persist(applied.file);
    this.deps.broadcast({ type: "goals", rows: applied.rows });
  }

  /** Drop a drag that did not commit, so will-change clears on open pages. */
  settle(): void {
    const loaded = readOverlayLayout(this.deps.dir, this.deps.guard);
    if (loaded.status !== "ready") return;
    try {
      this.deps.broadcast(frameFor(this.deps.dir, loaded.file));
    } catch {
      // An oversized frame is not sent. The page keeps the layout it has.
    }
  }

  send(id: string, pin = ""): void {
    const loaded = readOverlayLayout(this.deps.dir, this.deps.guard);
    if (loaded.status !== "ready") return;
    const requested = pin.trim();
    const layoutId = requested
      ? (resolveLayout(loaded.file, requested) ? requested : loaded.file.scenes.defaultLayoutId)
      : loaded.file.activeId;
    try {
      const message = layoutMessage(loaded.file, layoutId, { installedPackageIds: readInstalledPackageIds(this.deps.dir) });
      if (message) this.deps.sendTo(id, message);
    } catch {
      // An oversized frame is not sent. The page keeps the layout it has.
    }
  }

  /**
   * Program scene changed. Preview scene changes do not call this.
   * The same layout sends nothing, so in-flight audio is not replayed.
   * A disconnect does not call this, so the source stays on the last layout.
   */
  async applyProgramScene(scene: { sceneUuid?: string; sceneName?: string }): Promise<void> {
    let loaded: OverlayLayoutFile;
    try {
      loaded = this.ready();
    } catch {
      return;
    }
    if (!sceneLayoutMessage(loaded, scene, loaded.activeId)) return;
    const next = structuredClone(loaded);
    next.activeId = layoutIdForScene(loaded, scene);
    await this.persist(next);
  }

  async showLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    if (!resolveLayout(loaded, layoutId)) throw new Error("That layout is not in this file.");
    if (loaded.activeId === layoutId) return this.screen();
    const next = structuredClone(loaded);
    next.activeId = layoutId;
    return this.persist(next);
  }

  async copyLayout(): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const next = duplicateLayout(loaded, loaded.activeId);
    await saveOverlayLayout(this.deps.dir, next, this.deps.guard);
    return this.screen();
  }

  /**
   * Copy any saved layout under a fresh id and a derived name. The copy is not
   * made active: the layout that is showing stays where it is.
   */
  async duplicateLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const source = loaded.layouts.find((item) => item.id === layoutId);
    if (!source) throw new Error("That layout is not in this file.");
    return this.copyNamed(loaded, layoutId, uniqueLayoutName(`${source.name} copy`, loaded.layouts.map((item) => item.name)));
  }

  /** Create a layout from a saved source and give it the caller's name. It is not made active. */
  async createLayout(sourceLayoutId: string, name: string): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    if (!loaded.layouts.some((item) => item.id === sourceLayoutId)) throw new Error("That layout is not in this file.");
    return this.copyNamed(loaded, sourceLayoutId, layoutName(name));
  }

  /** Rename a saved layout. The layout that is showing may be renamed. */
  async renameLayout(layoutId: string, name: string): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const wanted = layoutName(name);
    const layout = loaded.layouts.find((item) => item.id === layoutId);
    if (!layout) throw new Error("That layout is not in this file.");
    if (layout.name === wanted) return this.screen();
    const next = structuredClone(loaded);
    const target = next.layouts.find((item) => item.id === layoutId);
    if (!target) throw new Error("That layout is not in this file.");
    target.name = wanted;
    return this.saveLayout(next);
  }

  /**
   * Delete a saved layout and everything that pointed at it: its scene
   * bindings, and the default when that pointed at it too. The layout that is
   * showing and the last remaining layout are refused, so the file always
   * keeps a layout and an active id that exists.
   */
  async deleteLayout(layoutId: string): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    if (!loaded.layouts.some((item) => item.id === layoutId)) throw new Error("That layout is not in this file.");
    if (loaded.layouts.length <= 1) throw new Error("The last layout cannot be deleted.");
    if (loaded.activeId === layoutId) throw new Error("That layout is showing. Show a different layout first.");
    const next = structuredClone(loaded);
    next.layouts = next.layouts.filter((item) => item.id !== layoutId);
    // A binding or a default that names a layout that is gone is a corrupt
    // file, so they leave in the same save as the layout itself.
    next.scenes.map = next.scenes.map.filter((row) => row.layoutId !== layoutId);
    if (next.scenes.defaultLayoutId === layoutId) next.scenes.defaultLayoutId = next.activeId || next.layouts[0]?.id || "";
    return this.saveLayout(next);
  }

  async saveScenes(patch: { defaultLayoutId?: string; transition?: "cut" | "fade"; fadeMs?: number; map?: SceneBinding[] }): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const next = structuredClone(loaded);
    if (typeof patch.defaultLayoutId === "string") next.scenes.defaultLayoutId = patch.defaultLayoutId;
    if (patch.transition === "cut" || patch.transition === "fade") next.scenes.transition = patch.transition;
    if (typeof patch.fadeMs === "number") next.scenes.fadeMs = patch.fadeMs;
    if (Array.isArray(patch.map)) next.scenes.map = patch.map;
    const normalized = normalizeOverlayLayout(next);
    if (!normalized.ok) throw new Error(normalized.message);
    await saveOverlayLayout(this.deps.dir, normalized.file, this.deps.guard);
    return this.screen();
  }

  async renameScene(sceneUuid: string, sceneName: string): Promise<void> {
    let loaded: OverlayLayoutFile;
    try {
      loaded = this.ready();
    } catch {
      return;
    }
    if (!loaded.scenes.map.some((row) => row.sceneUuid === sceneUuid)) return;
    const next = structuredClone(loaded);
    for (const row of next.scenes.map) {
      if (row.sceneUuid === sceneUuid) row.sceneName = sceneName;
    }
    const normalized = normalizeOverlayLayout(next);
    if (!normalized.ok) return;
    await saveOverlayLayout(this.deps.dir, normalized.file, this.deps.guard);
    this.changed();
  }

  /** Clear per-layout overrides and write this widget's box as the shared transform. */
  async useEverywhere(widgetId: string): Promise<OverlayLayoutScreen> {
    const loaded = this.ready();
    const widget = this.widgetById(loaded, widgetId);
    if (!widget.shared) throw new Error("That widget is not shared.");
    if (widget.type === "builtin.alerts") throw new Error("Alerts stays full canvas.");
    const next = useSharedPositionOnEveryLayout(loaded, loaded.activeId, widgetId);
    frameFor(this.deps.dir, next);
    if (widget.type === "builtin.chat") await this.writeSharedChat(loaded, next, widget.transform);
    else if (widget.type === "builtin.speech") await this.writeSharedSpeech(loaded, next, widget.transform);
    else {
      await saveOverlayLayout(this.deps.dir, next, this.deps.guard);
      this.deps.broadcast(frameFor(this.deps.dir, next));
    }
    return this.screen();
  }

  async adopt(presetId: string): Promise<OverlayLayoutFile> {
    const current = readOverlayLayout(this.deps.dir, this.deps.guard);
    if (current.status === "ready") throw new Error("The layout editor is already on.");
    if (current.status === "refused") throw new Error(current.notice);
    const chat = this.deps.chatFile();
    const preset = resolvePreset(chat, presetId);
    const rect = chatBoxRect(preset.box);
    const speech = this.deps.speech();
    const built = buildAdoptedLayout({
      presetId: preset.id,
      chatRect: rect,
      cardX: speech.cardX,
      cardY: speech.cardY,
      cardWidth: speech.cardWidth,
    });
    const frame = frameFor(this.deps.dir, built);
    const saved = await saveOverlayLayout(this.deps.dir, built, this.deps.guard);
    this.deps.broadcast(frame);
    return saved;
  }

  /** Move the chat widget on the open layout and write that preset's box in pixels. */
  async moveChat(transform: WidgetTransform): Promise<void> {
    const loaded = this.ready();
    const widget = this.widget(loaded, "builtin.chat");
    const next = withWidgetTransform(loaded, loaded.activeId, widget.id, transform);
    frameFor(this.deps.dir, next);
    const chat = this.deps.chatFile();
    const presetId = typeof widget.settings.presetId === "string" ? widget.settings.presetId : "default";
    const preset = chat.presets.find((item) => item.id === presetId) ?? resolvePreset(chat, presetId);
    const nextChat: ChatOverlayFile = {
      ...chat,
      presets: chat.presets.map((item) => (item.id === preset.id ? { ...item, box: customChatBox({
        left: transform.x,
        top: transform.y,
        width: transform.width,
        height: transform.height,
      }) } : item)),
    };
    await saveOverlayLayout(this.deps.dir, next, this.deps.guard);
    try {
      await this.deps.writeChat(nextChat);
    } catch (err) {
      await saveOverlayLayout(this.deps.dir, loaded, this.deps.guard).catch(() => undefined);
      if (this.deps.chatFile() !== chat) await this.deps.writeChat(chat).catch(() => undefined);
      throw err;
    }
    this.deps.broadcast(frameFor(this.deps.dir, next));
  }

  /** Move the speech widget and write cardX, cardY, and cardWidth. */
  async moveSpeech(transform: WidgetTransform): Promise<void> {
    const loaded = this.ready();
    const widget = this.widget(loaded, "builtin.speech");
    const layout = resolveLayout(loaded, loaded.activeId);
    const canvasWidth = layout?.width ?? 1920;
    const canvasHeight = layout?.height ?? 1080;
    const percents = cardPercentsFromSpeech(transform, canvasWidth, canvasHeight);
    const next = withWidgetTransform(loaded, loaded.activeId, widget.id, transform);
    frameFor(this.deps.dir, next);
    const before = this.deps.speech();
    await this.deps.writeSpeech(percents);
    try {
      await saveOverlayLayout(this.deps.dir, next, this.deps.guard);
    } catch (err) {
      await this.deps.writeSpeech({
        cardX: before.cardX,
        cardY: before.cardY,
        cardWidth: before.cardWidth,
      }).catch(() => undefined);
      throw err;
    }
    this.deps.broadcast(frameFor(this.deps.dir, next));
    this.deps.pushSpeechStyle();
  }

  /** The chat form saved a preset. Move the matching widget and leave the box as saved. */
  async followChat(presetId: string): Promise<void> {
    const loaded = readOverlayLayout(this.deps.dir, this.deps.guard);
    if (loaded.status !== "ready") return;
    const preset = this.deps.chatFile().presets.find((item) => item.id === presetId);
    if (!preset) return;
    const resolved = resolveLayout(loaded.file, loaded.file.activeId);
    const widget = resolved?.widgets.find((item) => item.type === "builtin.chat" && item.settings.presetId === presetId);
    if (!widget || !resolved) return;
    const rect = chatBoxRect(preset.box, { width: resolved.width, height: resolved.height });
    const transform: WidgetTransform = {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      rotation: widget.transform.rotation,
    };
    if (sameBox(widget.transform, transform)) return;
    const next = withWidgetTransform(loaded.file, loaded.file.activeId, widget.id, transform);
    const frame = frameFor(this.deps.dir, next);
    await saveOverlayLayout(this.deps.dir, next, this.deps.guard);
    this.deps.broadcast(frame);
  }

  /** The speech form saved card percents. Move the speech widget to match. */
  async followSpeech(): Promise<void> {
    const loaded = readOverlayLayout(this.deps.dir, this.deps.guard);
    if (loaded.status !== "ready") return;
    const resolved = resolveLayout(loaded.file, loaded.file.activeId);
    const widget = resolved?.widgets.find((item) => item.type === "builtin.speech");
    if (!widget || !resolved) return;
    const speech = this.deps.speech();
    const transform = {
      ...speechTransformFromCard({
        cardX: speech.cardX,
        cardY: speech.cardY,
        cardWidth: speech.cardWidth,
        canvasWidth: resolved.width,
        canvasHeight: resolved.height,
        height: widget.transform.height,
      }),
      rotation: widget.transform.rotation,
    };
    if (sameBox(widget.transform, transform)) return;
    const next = withWidgetTransform(loaded.file, loaded.file.activeId, widget.id, transform);
    const frame = frameFor(this.deps.dir, next);
    await saveOverlayLayout(this.deps.dir, next, this.deps.guard);
    this.deps.broadcast(frame);
  }

  private ready(): OverlayLayoutFile {
    const loaded = readOverlayLayout(this.deps.dir, this.deps.guard);
    if (loaded.status === "ready") return loaded.file;
    if (loaded.status === "refused") throw new Error(loaded.notice);
    throw new Error("The layout editor is off.");
  }

  private widget(file: OverlayLayoutFile, type: "builtin.chat" | "builtin.speech") {
    const resolved = resolveLayout(file, file.activeId);
    const widget = resolved?.widgets.find((item) => item.type === type);
    if (!widget) throw new Error(type === "builtin.chat" ? "This layout has no chat widget." : "This layout has no speech widget.");
    return widget;
  }

  /**
   * Copy one saved layout, name the copy, and save. The file the shared
   * helper returns is already normalized; the name is set after the copy is
   * found so a uniquified name can be chosen from the saved names.
   */
  private async copyNamed(loaded: OverlayLayoutFile, sourceId: string, name: string): Promise<OverlayLayoutScreen> {
    const before = new Set(loaded.layouts.map((item) => item.id));
    const next = duplicateLayout(loaded, sourceId);
    const added = next.layouts.find((item) => !before.has(item.id));
    if (!added) throw new Error("The copy could not be made.");
    added.name = name;
    return this.saveLayout(next);
  }

  /**
   * Normalize, write, and answer with the screen. Nothing about the layout
   * that is showing changes in these calls, so no frame is broadcast.
   */
  private async saveLayout(file: OverlayLayoutFile): Promise<OverlayLayoutScreen> {
    const normalized = normalizeOverlayLayout(file);
    if (!normalized.ok) throw new Error(normalized.message);
    await saveOverlayLayout(this.deps.dir, normalized.file, this.deps.guard);
    this.changed();
    return screenFrom(normalized.file, this.deps.dir);
  }

  private async persist(file: OverlayLayoutFile): Promise<OverlayLayoutScreen> {
    const normalized = normalizeOverlayLayout(file);
    if (!normalized.ok) throw new Error(normalized.message);
    const frame = frameFor(this.deps.dir, normalized.file);
    await saveOverlayLayout(this.deps.dir, normalized.file, this.deps.guard);
    this.deps.broadcast(frame);
    this.deps.pushAlertCaption?.();
    this.changed();
    return screenFrom(normalized.file, this.deps.dir);
  }

  private changed(): void {
    try {
      this.deps.onChange?.();
    } catch {
      // The file is already saved. The desk listener reports its own failure.
    }
  }

  private async writeSharedChat(previous: OverlayLayoutFile, next: OverlayLayoutFile, transform: WidgetTransform): Promise<void> {
    const widget = this.widget(previous, "builtin.chat");
    const chat = this.deps.chatFile();
    const presetId = typeof widget.settings.presetId === "string" ? widget.settings.presetId : "default";
    const preset = chat.presets.find((item) => item.id === presetId) ?? resolvePreset(chat, presetId);
    const nextChat: ChatOverlayFile = {
      ...chat,
      presets: chat.presets.map((item) => (item.id === preset.id ? { ...item, box: customChatBox({
        left: transform.x,
        top: transform.y,
        width: transform.width,
        height: transform.height,
      }) } : item)),
    };
    await saveOverlayLayout(this.deps.dir, next, this.deps.guard);
    try {
      await this.deps.writeChat(nextChat);
    } catch (err) {
      await saveOverlayLayout(this.deps.dir, previous, this.deps.guard).catch(() => undefined);
      throw err;
    }
    this.deps.broadcast(frameFor(this.deps.dir, next));
  }

  private async writeSharedSpeech(previous: OverlayLayoutFile, next: OverlayLayoutFile, transform: WidgetTransform): Promise<void> {
    const layout = resolveLayout(previous, previous.activeId);
    const percents = cardPercentsFromSpeech(transform, layout?.width ?? 1920, layout?.height ?? 1080);
    const before = this.deps.speech();
    await this.deps.writeSpeech(percents);
    try {
      await saveOverlayLayout(this.deps.dir, next, this.deps.guard);
    } catch (err) {
      await this.deps.writeSpeech({ cardX: before.cardX, cardY: before.cardY, cardWidth: before.cardWidth }).catch(() => undefined);
      throw err;
    }
    this.deps.broadcast(frameFor(this.deps.dir, next));
    this.deps.pushSpeechStyle();
  }

  /** Chat pixels and speech percents follow the open layout. Other layouts are left alone. */
  private async dualWriteCanvas(previous: OverlayLayoutFile, next: OverlayLayoutFile): Promise<void> {
    const before = resolveLayout(previous, previous.activeId);
    const after = resolveLayout(next, next.activeId);
    if (!before || !after) return;
    const beforeChat = before.widgets.find((widget) => widget.type === "builtin.chat");
    const afterChat = after.widgets.find((widget) => widget.type === "builtin.chat");
    const chatBefore = this.deps.chatFile();
    const speechBefore = this.deps.speech();
    try {
      if (beforeChat && afterChat && !sameBox(beforeChat.transform, afterChat.transform)) {
        const presetId = typeof afterChat.settings.presetId === "string" ? afterChat.settings.presetId : "default";
        const preset = chatBefore.presets.find((item) => item.id === presetId) ?? resolvePreset(chatBefore, presetId);
        await this.deps.writeChat({
          ...chatBefore,
          presets: chatBefore.presets.map((item) => (item.id === preset.id ? { ...item, box: customChatBox({
            left: afterChat.transform.x,
            top: afterChat.transform.y,
            width: afterChat.transform.width,
            height: afterChat.transform.height,
          }) } : item)),
        });
      }
      const afterSpeech = after.widgets.find((widget) => widget.type === "builtin.speech");
      if (afterSpeech) {
        const percents = cardPercentsFromSpeech(afterSpeech.transform, after.width, after.height);
        if (speechBefore.cardX !== percents.cardX || speechBefore.cardY !== percents.cardY || speechBefore.cardWidth !== percents.cardWidth) {
          await this.deps.writeSpeech(percents);
          this.deps.pushSpeechStyle();
        }
      }
    } catch (err) {
      await this.deps.writeChat(chatBefore).catch(() => undefined);
      await this.deps.writeSpeech({
        cardX: speechBefore.cardX,
        cardY: speechBefore.cardY,
        cardWidth: speechBefore.cardWidth,
      }).catch(() => undefined);
      throw err;
    }
  }

  private widgetById(file: OverlayLayoutFile, widgetId: string): ResolvedWidget {
    const resolved = resolveLayout(file, file.activeId);
    const widget = resolved?.widgets.find((item) => item.id === widgetId);
    if (!widget) throw new Error("That widget is not on this layout.");
    return widget;
  }
}

function screenFrom(file: OverlayLayoutFile, dir: string): OverlayLayoutScreen {
  const packages = listInstalledPackages(dir);
  return {
    active: true,
    layout: resolveLayout(file, file.activeId, { installedPackageIds: [...new Set(packages.map((item) => item.id))] }),
    layouts: file.layouts.map((layout) => ({ id: layout.id, name: layout.name })),
    scenes: file.scenes,
    packages,
  };
}

function frameFor(dir: string, file: OverlayLayoutFile): ReturnType<typeof layoutFrame> {
  return layoutFrame(file, { installedPackageIds: readInstalledPackageIds(dir) });
}

/** A layout name the way the normalizer keeps one: trimmed, control characters dropped, capped at 80. Empty is refused. */
function layoutName(value: string): string {
  let clean = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) continue;
    clean += char;
  }
  const trimmed = clean.trim();
  if (!trimmed) throw new Error("Every layout needs a name.");
  return trimmed.slice(0, 80);
}

/** A name no saved layout uses, the way package widget names are uniquified: the base, then " 2", " 3", and so on. */
function uniqueLayoutName(base: string, used: readonly string[]): string {
  const clipped = base.trim().slice(0, 80) || "Layout";
  if (!used.includes(clipped)) return clipped;
  for (let n = 2; n < 100; n += 1) {
    const name = `${clipped.slice(0, 76)} ${n}`;
    if (!used.includes(name)) return name;
  }
  return clipped;
}

function uniquePackageName(base: string, used: readonly string[]): string {
  const clipped = base.trim().slice(0, 80) || "Package";
  if (!used.includes(clipped)) return clipped;
  for (let n = 2; n < 100; n += 1) {
    const name = `${clipped.slice(0, 76)} ${n}`;
    if (!used.includes(name)) return name;
  }
  return clipped;
}

function uniqueLayoutSlug(file: OverlayLayoutFile, preferred: string): string {
  const used = new Set(file.layouts.map((layout) => layout.id));
  const base = preferred.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32) || "layout";
  if (!used.has(base)) return base;
  for (let n = 2; n < 100; n += 1) {
    const id = `${base.slice(0, 28)}-${n}`;
    if (!used.has(id)) return id;
  }
  throw new Error("Could not name the new layout.");
}

function withoutWidget(file: OverlayLayoutFile, widgetId: string): OverlayLayoutFile {
  const next = structuredClone(file);
  for (const layout of next.layouts) {
    if (layout.id !== next.activeId) continue;
    layout.widgets = layout.widgets.filter((item) => item.id !== widgetId);
    layout.sharedIds = layout.sharedIds.filter((id) => id !== widgetId);
    layout.overrides = layout.overrides.filter((item) => item.id !== widgetId);
  }
  const referenced = new Set(next.layouts.flatMap((layout) => layout.sharedIds));
  next.sharedWidgets = next.sharedWidgets.filter((item) => item.id !== widgetId || referenced.has(item.id));
  return next;
}

function mutableWidget(file: OverlayLayoutFile, widgetId: string): LayoutWidget | null {
  const shared = file.sharedWidgets.find((widget) => widget.id === widgetId);
  if (shared) return shared;
  for (const layout of file.layouts) {
    const local = layout.widgets.find((widget) => widget.id === widgetId);
    if (local) return local;
  }
  return null;
}

function withWidgetTransform(
  file: OverlayLayoutFile,
  layoutId: string,
  widgetId: string,
  transform: WidgetTransform,
): OverlayLayoutFile {
  if (file.sharedWidgets.some((widget) => widget.id === widgetId)) {
    return positionSharedWidget(file, layoutId, widgetId, transform);
  }
  const next = structuredClone(file);
  const layout = next.layouts.find((item) => item.id === layoutId);
  const widget = layout?.widgets.find((item) => item.id === widgetId);
  if (!layout || !widget || widget.type === "builtin.alerts") return file;
  widget.transform = transform;
  const normalized = normalizeOverlayLayout(next);
  return normalized.ok ? normalized.file : file;
}

function sameBox(left: WidgetTransform, right: WidgetTransform): boolean {
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height && left.rotation === right.rotation;
}
